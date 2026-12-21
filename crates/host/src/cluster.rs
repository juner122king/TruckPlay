//! Secondary offscreen WebView2 + Windows Graphics Capture host for the Digital Instrument Cluster.
//!
//! Designed for zero overhead when unused:
//! - Lazily spawned only when `settings.cluster.enabled` is true AND a full-LCD vehicle is active (or in debug
//!   builds / when `WESTPLAY_DEV_CLUSTER=1` is set for live desktop previewing).
//! - Shares the cabin host's STA thread, `Compositor`, `ICoreWebView2Environment`, and `Gpu` adapter.
//! - Uses a lightweight WGC capture loop (no cursor compositing or under-cursor luminance readback) that
//!   publishes directly to `Local\WestPlay.Cluster.v1.{gen}` and dims smoothly with the truck's dashboard backlight.
//! - Automatically hibernates (releases its WebView2, WGC session, and shared texture) after 5 seconds off a full-LCD
//!   vehicle or immediately when disabled.

use std::cell::Cell;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use westplay_setup::game::Kind;
use westplay_shared::BridgeMapping;
use westplay_shared::cluster::{
    CLUSTER_HEIGHT, CLUSTER_WIDTH, ClusterLayoutMeta, SafeInsets, clamp_mobile_aspect, cluster_layouts_file,
    cluster_page_place, cluster_texture_name, quirks_for_vehicle,
};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::UI::Composition::Visual;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, ID3D11DeviceContext,
    ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::core::{IInspectable, Interface, Result as WinResult};

use crate::Content;
use crate::brightness::{self, Dimmer};
use crate::capture::{LITE_FPS, MAX_FPS};
use crate::dev_window::{DevWindow, DevWindowOptions};
use crate::gpu::{Gpu, Lock, SharedFrame};
use crate::webview::{Error, Failure, OffscreenWebView, Stage};

const POOL_FRAMES: i32 = 3;
const FRAME_JITTER: Duration = Duration::from_micros(1_500);
const HIBERNATE_AFTER: Duration = Duration::from_secs(5);
const LAYOUTS_RETRY_AFTER: Duration = Duration::from_secs(30);

struct ClusterMailbox {
    has_frame: AtomicBool,
    slot: Mutex<Slot>,
}

struct Slot {
    frame: Option<Direct3D11CaptureFrame>,
    due: Instant,
    interval: Duration,
}

impl ClusterMailbox {
    fn new(now: Instant, fps: u32) -> Self {
        Self {
            has_frame: AtomicBool::new(false),
            slot: Mutex::new(Slot {
                frame: None,
                due: now,
                interval: Duration::from_micros(1_000_000 / u64::from(fps.clamp(15, MAX_FPS))),
            }),
        }
    }

    fn set_fps(&self, fps: u32) {
        let mut s = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        s.interval = Duration::from_micros(1_000_000 / u64::from(fps.clamp(15, MAX_FPS)));
    }

    fn put(&self, frame: Direct3D11CaptureFrame) -> Option<Direct3D11CaptureFrame> {
        let mut s = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let old = s.frame.replace(frame);
        self.has_frame.store(true, Ordering::Release);
        old
    }

    fn next_due(&self) -> Option<Instant> {
        if !self.has_frame.load(Ordering::Acquire) {
            return None;
        }
        let s = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        s.frame.is_some().then_some(s.due)
    }

    fn take_due(&self, now: Instant) -> Option<Direct3D11CaptureFrame> {
        if !self.has_frame.load(Ordering::Acquire) {
            return None;
        }
        let mut s = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if now + FRAME_JITTER < s.due {
            return None;
        }
        let frame = s.frame.take();
        self.has_frame.store(false, Ordering::Release);
        frame
    }

    fn published(&self, now: Instant) {
        let mut s = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let interval = s.interval;
        s.due = if now >= s.due + interval { now + interval } else { s.due + interval };
    }

    fn put_back(&self, frame: Direct3D11CaptureFrame) -> Option<Direct3D11CaptureFrame> {
        let mut s = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if s.frame.is_some() {
            return Some(frame);
        }
        s.frame = Some(frame);
        self.has_frame.store(true, Ordering::Release);
        None
    }
}

struct ClusterCapture {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    mailbox: Arc<ClusterMailbox>,
    context: ID3D11DeviceContext,
    shared: Arc<SharedFrame>,
    bridge: Arc<BridgeMapping>,
    clean: ID3D11Texture2D,
    has_clean: Cell<bool>,
    clean_seq: Cell<u64>,
    dimmer: Option<Dimmer>,
    light: Cell<f32>,
    drawn_light: Cell<f32>,
    dim_failed: Cell<bool>,
    frames: Arc<AtomicU64>,
    abandoned: AtomicBool,
}

impl ClusterCapture {
    fn start(
        gpu: &Gpu,
        visual: &Visual,
        shared: Arc<SharedFrame>,
        bridge: Arc<BridgeMapping>,
        fps: u32,
    ) -> WinResult<Self> {
        let item = GraphicsCaptureItem::CreateFromVisual(visual)?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &gpu.winrt_device,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            POOL_FRAMES,
            item.Size()?,
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        let _ = session.SetIsCursorCaptureEnabled(false);

        let mailbox = Arc::new(ClusterMailbox::new(Instant::now(), fps));
        pool.FrameArrived(&TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new({
            let mailbox = mailbox.clone();
            move |pool, _| {
                let Some(pool) = pool.as_ref() else { return Ok(()) };
                let frame = pool.TryGetNextFrame()?;
                drop(mailbox.put(frame));
                Ok(())
            }
        }))?;
        session.StartCapture()?;

        let clean = create_clean_texture(gpu, shared.width, shared.height)?;
        let dimmer = Dimmer::new(gpu, &clean, &shared.texture).ok();
        Ok(Self {
            pool,
            session,
            mailbox,
            context: gpu.context.clone(),
            shared,
            bridge,
            clean,
            has_clean: Cell::new(false),
            clean_seq: Cell::new(0),
            dimmer,
            light: Cell::new(1.0),
            drawn_light: Cell::new(1.0),
            dim_failed: Cell::new(false),
            frames: Arc::new(AtomicU64::new(0)),
            abandoned: AtomicBool::new(false),
        })
    }

    fn set_max_fps(&self, fps: u32) {
        self.mailbox.set_fps(fps);
    }

    fn set_light(&self, light: f32) {
        self.light.set(if light.is_finite() { light.clamp(brightness::LEAST_LIGHT, 1.0) } else { 1.0 });
    }

    fn broken(&self) -> bool {
        self.abandoned.load(Ordering::Relaxed)
    }

    fn frame_count(&self) -> u64 {
        self.frames.load(Ordering::Relaxed)
    }

    fn next_due(&self) -> Option<Instant> {
        self.mailbox.next_due()
    }

    fn flush(&self, now: Instant) {
        if self.broken() {
            return;
        }
        let mut sent_fresh = false;
        if let Some(frame) = self.mailbox.take_due(now) {
            let texture: WinResult<ID3D11Texture2D> = frame
                .Surface()
                // SAFETY: `frame` is a live WGC capture frame whose surface backs a D3D11 texture.
                .and_then(|surface| unsafe { surface.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface() });
            let sent = match texture {
                Ok(tex) => match self.publish(&tex) {
                    Lock::Held => true,
                    Lock::Busy => false,
                    Lock::Abandoned => {
                        self.abandoned.store(true, Ordering::Relaxed);
                        true
                    }
                },
                Err(_) => true,
            };
            if sent {
                self.mailbox.published(now);
                drop(frame);
                sent_fresh = true;
                self.mark_sent();
            } else {
                drop(self.mailbox.put_back(frame));
            }
        }
        if !sent_fresh && self.has_clean.get() && (self.light.get() - self.drawn_light.get()).abs() > 0.005 {
            match self.compose() {
                Lock::Held => self.mark_sent(),
                Lock::Busy => {}
                Lock::Abandoned => self.abandoned.store(true, Ordering::Relaxed),
            }
        }
    }

    fn mark_sent(&self) {
        self.bridge.bridge().host.cluster_seq.fetch_add(1, Ordering::Release);
        self.frames.fetch_add(1, Ordering::Relaxed);
        self.drawn_light.set(self.light.get());
    }

    /// Samples the latest clean cluster frame directly when LAN viewers are attached (no DXGI KeyedMutex contention).
    fn mirror(&self, tap: &crate::lan::Tap, now: Instant) {
        let seq = self.clean_seq.get();
        if !self.broken() && self.has_clean.get() && seq != 0 {
            tap.try_capture(&self.context, &self.clean, seq, now);
        }
    }

    fn publish(&self, frame: &ID3D11Texture2D) -> Lock {
        let lock = self.shared.try_lock();
        if lock != Lock::Held {
            return lock;
        }
        // SAFETY: `frame` and `self.clean` are live textures on the same device; `region` is clamped to both.
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            frame.GetDesc(&mut desc);
            let region = D3D11_BOX {
                left: 0,
                top: 0,
                front: 0,
                right: desc.Width.min(self.shared.width),
                bottom: desc.Height.min(self.shared.height),
                back: 1,
            };
            self.context.CopySubresourceRegion(&self.clean, 0, 0, 0, 0, frame, 0, Some(&region));
        }
        self.has_clean.set(true);
        self.clean_seq.set(self.clean_seq.get().wrapping_add(1));
        self.compose_locked()
    }

    fn compose(&self) -> Lock {
        let lock = self.shared.try_lock();
        if lock != Lock::Held {
            return lock;
        }
        self.compose_locked()
    }

    fn compose_locked(&self) -> Lock {
        let light = self.light.get();
        let dimmed = light < 0.995
            && self.dimmer.as_ref().is_some_and(|dimmer| match dimmer.draw(light) {
                Ok(()) => true,
                Err(e) => {
                    if !self.dim_failed.replace(true) {
                        log!("cluster: night dimmer failed: {e}");
                    }
                    false
                }
            });
        if !dimmed {
            // SAFETY: `self.shared.texture` is locked via keyed mutex and matches `self.clean` size & format.
            unsafe { self.context.CopyResource(&self.shared.texture, &self.clean) };
        }
        self.shared.unlock();
        Lock::Held
    }
}

impl Drop for ClusterCapture {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

fn create_clean_texture(gpu: &Gpu, width: u32, height: u32) -> WinResult<ID3D11Texture2D> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
        CPUAccessFlags: 0,
        MiscFlags: 0,
    };
    let mut texture = None;
    // SAFETY: `gpu.device` is live; `desc` is a local struct.
    unsafe { gpu.device.CreateTexture2D(&desc, None, Some(&mut texture))? };
    texture.ok_or_else(windows::core::Error::empty)
}

struct RunningCluster {
    stage: Stage,
    webview: OffscreenWebView,
    capture: ClusterCapture,
    _dev_window: Option<DevWindow>,
    gpu_luid: (u32, i32),
    page_place: westplay_shared::PagePlace,
}

/// Events drained from `cluster.html` via `chrome.webview.postMessage`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ClusterPageEvents {
    pub ready: bool,
    pub cycle: bool,
    pub cycle_prev: bool,
}

/// Manages the secondary Digital Instrument Cluster WebView2 + capture lifecycle on the host STA thread.
pub struct ClusterHost {
    running: Option<RunningCluster>,
    generation_counter: u32,
    layouts: Vec<ClusterLayoutMeta>,
    layouts_game: Option<Kind>,
    layouts_attempted: Option<(Kind, Instant)>,
    last_active: Option<Instant>,
    last_frames: u64,
    last_slot: u32,
    last_truck_id: String,
    last_in_game_active: bool,
    last_mobile_aspect: Option<f64>,
    current_aspect: f64,
    profile_message: Option<String>,
    dev_window_wanted: bool,
}

impl Default for ClusterHost {
    fn default() -> Self {
        Self {
            running: None,
            generation_counter: 0,
            layouts: Vec::new(),
            layouts_game: None,
            layouts_attempted: None,
            last_active: None,
            last_frames: 0,
            last_slot: 0,
            last_truck_id: String::new(),
            last_in_game_active: false,
            last_mobile_aspect: None,
            current_aspect: f64::from(CLUSTER_WIDTH) / f64::from(CLUSTER_HEIGHT),
            profile_message: None,
            dev_window_wanted: dev_window_enabled(),
        }
    }
}

fn dev_window_enabled() -> bool {
    parse_dev_cluster_flag(std::env::var("WESTPLAY_DEV_CLUSTER").ok().as_deref(), cfg!(debug_assertions))
}

fn parse_dev_cluster_flag(env_value: Option<&str>, debug_default: bool) -> bool {
    match env_value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => !matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "off" | "no"),
        None => debug_default,
    }
}

impl ClusterHost {
    pub fn is_running(&self) -> bool {
        self.running.is_some()
    }

    pub fn dev_window_wanted(&self) -> bool {
        self.dev_window_wanted
    }

    pub fn profile_message(&self) -> Option<&str> {
        self.profile_message.as_deref()
    }

    /// Loads `cluster_layouts(_ats).json` when the active game changes, with 30s backoff when missing.
    pub fn ensure_layouts(&mut self, game: Option<Kind>, now: Instant) {
        let kind = game.unwrap_or(Kind::Ets2);
        if self.layouts_game == Some(kind) && !self.layouts.is_empty() {
            return;
        }
        if let Some((attempted_kind, at)) = self.layouts_attempted
            && attempted_kind == kind
            && now.saturating_duration_since(at) < LAYOUTS_RETRY_AFTER
        {
            return;
        }
        self.layouts_game = Some(kind);
        self.layouts_attempted = Some((kind, now));
        let game_id = match kind {
            Kind::Ets2 => "eut2",
            Kind::Ats => "ats",
        };
        let Some(dir) = westplay_setup::places::westplay_documents() else { return };
        let path = dir.join(cluster_layouts_file(game_id));
        match std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Vec<ClusterLayoutMeta>>(&text).ok())
        {
            Some(list) => {
                log!("cluster: loaded {} layout profiles from {}", list.len(), path.display());
                self.layouts = list;
            }
            None => {
                self.layouts.clear();
            }
        }
    }

    /// Starts or rebuilds the cluster WebView2 + WGC pipeline on `gpu` when needed.
    #[allow(clippy::too_many_arguments)]
    pub fn sync_lifecycle(
        &mut self,
        should_be_active: bool,
        hibernate_immediately: bool,
        parent_stage: &Stage,
        cabin_webview: &OffscreenWebView,
        content: &Content,
        maps_dir: &Path,
        customize_dir: &Path,
        gpu: Option<&Gpu>,
        bridge: &Arc<BridgeMapping>,
        lite: bool,
    ) -> bool {
        let now = Instant::now();
        if !should_be_active {
            if self.running.is_some()
                && (hibernate_immediately
                    || self.last_active.is_none_or(|at| now.saturating_duration_since(at) >= HIBERNATE_AFTER))
            {
                self.hibernate(bridge);
            }
            return false;
        }
        self.last_active = Some(now);

        let Some(gpu) = gpu else { return false };
        let gpu_luid = (gpu.luid.LowPart, gpu.luid.HighPart);
        let needs_rebuild = match &self.running {
            None => true,
            Some(r) => r.capture.broken() || r.gpu_luid != gpu_luid,
        };
        if !needs_rebuild {
            return false;
        }

        // Tear down stale pipeline before building a fresh generation.
        self.hibernate(bridge);
        match self.start(parent_stage, cabin_webview, content, maps_dir, customize_dir, gpu, bridge, lite) {
            Ok(started) => {
                self.running = Some(started);
                self.last_frames = 0;
                true
            }
            Err(e) => {
                log!("cluster: couldn't start cluster pipeline: {e}");
                false
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn start(
        &mut self,
        parent_stage: &Stage,
        cabin_webview: &OffscreenWebView,
        content: &Content,
        maps_dir: &Path,
        customize_dir: &Path,
        gpu: &Gpu,
        bridge: &Arc<BridgeMapping>,
        lite: bool,
    ) -> Result<RunningCluster, Error> {
        let stage = Stage::with_compositor(parent_stage.compositor(), CLUSTER_WIDTH, CLUSTER_HEIGHT)?;
        let webview = OffscreenWebView::in_environment(
            &stage,
            CLUSTER_WIDTH,
            CLUSTER_HEIGHT,
            cabin_webview.environment().clone(),
        )?;
        let _ = webview.log_as("cluster");
        stage.add(&webview, true)?;

        let dev_window = if self.dev_window_wanted {
            let options = DevWindowOptions {
                title: "WestPlay Cluster (Live In-Game Sync) - F12: DevTools | F5: Reload | I: Cycle View",
                offset: (0, 200),
                forward_cluster_keys: true,
            };
            match DevWindow::open_with(&stage, &webview, CLUSTER_WIDTH, CLUSTER_HEIGHT, options) {
                Ok(win) => {
                    log!("cluster: opened live desktop dev window (F12: DevTools, F5: Reload, I: Cycle View)");
                    Some(win)
                }
                Err(e) => {
                    log!("cluster: couldn't open dev window: {e}");
                    None
                }
            }
        } else {
            None
        };

        webview.map_folder_to_any_page("westplay.maps", maps_dir)?;
        webview.map_folder_to_any_page("westplay.customize", customize_dir)?;
        match content {
            Content::Url(url) => {
                let cluster_url = cluster_url_from(url);
                webview.navigate(&cluster_url)?;
            }
            Content::Html(html) => webview.navigate_to_string(html)?,
            Content::Folder { root, .. } => {
                webview.map_folder("westplay.cabin", root)?;
                webview.navigate("https://westplay.cabin/cluster.html")?;
            }
        }

        self.generation_counter = self.generation_counter.wrapping_add(1).max(1);
        let generation = ((std::process::id() & 0x00ff_ffff) << 8) | (self.generation_counter & 0xff);
        let shared =
            Arc::new(SharedFrame::new_named(gpu, CLUSTER_WIDTH, CLUSTER_HEIGHT, &cluster_texture_name(generation))?);
        let fps = if lite { LITE_FPS } else { MAX_FPS };
        let capture = ClusterCapture::start(gpu, &stage.visual()?, shared, bridge.clone(), fps)?;

        let host = &bridge.bridge().host;
        host.cluster_width.store(CLUSTER_WIDTH, Ordering::Relaxed);
        host.cluster_height.store(CLUSTER_HEIGHT, Ordering::Relaxed);
        host.cluster_generation.store(generation, Ordering::Release);
        log!("cluster: pipeline started ({CLUSTER_WIDTH}x{CLUSTER_HEIGHT}, gen {generation:#x})");

        let page_place = westplay_shared::PagePlace {
            left: 0,
            top: 0,
            width: CLUSTER_WIDTH,
            rows: CLUSTER_HEIGHT,
            height: CLUSTER_HEIGHT,
        };
        Ok(RunningCluster {
            stage,
            webview,
            capture,
            _dev_window: dev_window,
            gpu_luid: (gpu.luid.LowPart, gpu.luid.HighPart),
            page_place,
        })
    }

    pub fn hibernate(&mut self, bridge: &BridgeMapping) {
        bridge.bridge().host.cluster_generation.store(0, Ordering::Release);
        if self.running.take().is_some() {
            log!("cluster: pipeline hibernated");
        }
        self.profile_message = None;
        self.last_mobile_aspect = None;
        self.last_frames = 0;
    }

    pub fn mirror(&self, tap: &crate::lan::Tap, now: Instant) {
        if let Some(running) = &self.running {
            running.capture.mirror(tap, now);
        }
    }

    pub fn current_aspect(&self) -> f64 {
        self.current_aspect
    }

    /// Returns when the next queued cluster frame becomes due, if any.
    pub fn next_deadline(&self) -> Option<Instant> {
        self.running.as_ref().and_then(|r| r.capture.next_due())
    }

    /// Flushes captured frames and recovers from page renderer crashes.
    pub fn flush(&mut self, bridge: &BridgeMapping, now: Instant) {
        let Some(running) = &mut self.running else { return };
        running.capture.flush(now);
        match running.webview.take_failure() {
            Some(Failure::Page) => {
                log!("cluster: WebView page failed, reloading");
                let _ = running.webview.reload();
            }
            Some(Failure::Browser) => {
                log!("cluster: WebView browser failed, hibernating for rebuild");
                self.hibernate(bridge);
            }
            None => {}
        }
    }

    pub fn set_max_fps(&self, lite: bool) {
        self.set_capture_fps(lite, false);
    }

    /// Adjusts cluster WGC publish cadence (`15 fps` while game is paused, `LITE_FPS` in lite mode, `MAX_FPS` live).
    pub fn set_capture_fps(&self, lite: bool, paused: bool) {
        if let Some(running) = &self.running {
            let fps = if paused {
                15
            } else if lite {
                LITE_FPS
            } else {
                MAX_FPS
            };
            running.capture.set_max_fps(fps);
        }
    }

    /// Applies night dimming driven by the truck's `dashboard_backlight` (0..1).
    pub fn set_night_dimming(&self, enabled: bool, backlight: f32, low_beam: bool) {
        let Some(running) = &self.running else { return };
        let light = if !enabled {
            1.0
        } else if low_beam {
            // Smooth curve from 0.28 (minimum night backlight) to 0.92 (bright backlight)
            let b = if backlight.is_finite() { backlight.clamp(0.0, 1.0) } else { 0.7 };
            brightness::light(0.32 + b * 0.62)
        } else {
            1.0
        };
        running.capture.set_light(light);
    }

    /// Updates stage aspect ratio & sends `clusterProfile` to `cluster.html` whenever slot, vehicle, display mode,
    /// or mobile viewport aspect changes. Returns the active display aspect ratio (`width / height`).
    pub fn apply_layout(&mut self, slot: u32, truck_id: &str, in_game_active: bool, mobile_aspect: Option<f64>) -> f64 {
        let normalized_mobile = (!in_game_active).then_some(mobile_aspect).flatten().map(clamp_mobile_aspect);
        let same_mobile = match (self.last_mobile_aspect, normalized_mobile) {
            (None, None) => true,
            (Some(a), Some(b)) => (a - b).abs() <= 0.002,
            _ => false,
        };
        if slot == self.last_slot
            && truck_id == self.last_truck_id
            && in_game_active == self.last_in_game_active
            && same_mobile
            && self.profile_message.is_some()
        {
            return self.current_aspect;
        }
        self.last_slot = slot;
        self.last_truck_id = truck_id.to_owned();
        self.last_in_game_active = in_game_active;
        self.last_mobile_aspect = normalized_mobile;

        let resolved = resolve_cluster_layout(&self.layouts, slot, truck_id, in_game_active, normalized_mobile);
        let place = cluster_page_place(resolved.aspect);
        self.current_aspect = resolved.aspect;

        if let Some(running) = &mut self.running
            && running.page_place != place
        {
            running.page_place = place;
            let _ = running.stage.set_page_place(place);
            let _ = running.webview.place(0.0, 0.0, place.width, place.height);
            log!(
                "cluster: laid out {}x{} (aspect {:.2}, {}) for {}",
                place.width,
                place.height,
                resolved.aspect,
                if in_game_active { "in-game" } else { "mobile-only" },
                if truck_id.is_empty() { "default" } else { truck_id }
            );
        }

        let msg = serde_json::json!({
            "type": "clusterProfile",
            "slot": resolved.slot_out,
            "vehicleId": truck_id,
            "aspect": resolved.aspect,
            "width": place.width,
            "height": place.height,
            "pageCount": resolved.page_count,
            "insets": resolved.insets,
            "physicalBlinkers": resolved.physical_blinkers,
            "electric": resolved.electric,
        })
        .to_string();
        self.post_json(&msg);
        self.profile_message = Some(msg);
        resolved.aspect
    }

    pub fn post_json(&self, json: &str) {
        if let Some(running) = &self.running {
            let _ = running.webview.post_raw(json);
        }
    }

    /// Drains messages posted by `cluster.html` (ready handshake and dev-window view cycling).
    pub fn take_events(&self) -> ClusterPageEvents {
        let mut events = ClusterPageEvents::default();
        let Some(running) = &self.running else { return events };
        for msg in running.webview.take_page_messages() {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&msg) {
                match val.get("type").and_then(|t| t.as_str()) {
                    Some("ready") => events.ready = true,
                    Some("clusterCycle") => events.cycle = true,
                    Some("clusterCyclePrev") => events.cycle_prev = true,
                    _ => {}
                }
            }
        }
        events
    }

    /// Samples frames sent in the last second (called once per second from host stats).
    pub fn sample_fps(&mut self) -> u64 {
        let Some(running) = &self.running else {
            self.last_frames = 0;
            return 0;
        };
        let total = running.capture.frame_count();
        let fps = total.saturating_sub(self.last_frames);
        self.last_frames = total;
        fps
    }
}

struct ResolvedClusterLayout {
    slot_out: Option<u32>,
    aspect: f64,
    insets: SafeInsets,
    physical_blinkers: bool,
    electric: bool,
    page_count: u8,
}

fn resolve_cluster_layout(
    layouts: &[ClusterLayoutMeta],
    slot: u32,
    truck_id: &str,
    in_game_active: bool,
    mobile_aspect: Option<f64>,
) -> ResolvedClusterLayout {
    let quirks = quirks_for_vehicle(truck_id);
    if in_game_active {
        let meta = slot.checked_sub(1).and_then(|idx| layouts.iter().find(|m| m.slot == idx));
        let aspect = meta
            .map(|m| m.aspect_ratio)
            .or(quirks.aspect_override)
            .unwrap_or(f64::from(CLUSTER_WIDTH) / f64::from(CLUSTER_HEIGHT));
        ResolvedClusterLayout {
            slot_out: slot.checked_sub(1),
            aspect,
            insets: meta.map_or(quirks.safe_insets, |m| m.safe_insets),
            physical_blinkers: meta.map_or(quirks.has_physical_blinkers, |m| m.has_physical_blinkers),
            electric: meta.map_or(quirks.is_electric, |m| m.is_electric || quirks.is_electric),
            page_count: meta.map_or(1, |m| m.page_count),
        }
    } else {
        // Mobile-only mode (analog truck, in-game cluster disabled, or game closed): adapt to the phone's
        // landscape aspect ratio when connected, keeping EV drivetrain detection and on-screen blinkers.
        let aspect =
            mobile_aspect.map(clamp_mobile_aspect).unwrap_or(f64::from(CLUSTER_WIDTH) / f64::from(CLUSTER_HEIGHT));
        ResolvedClusterLayout {
            slot_out: None,
            aspect,
            insets: SafeInsets::default(),
            physical_blinkers: false,
            electric: quirks.is_electric,
            page_count: 1,
        }
    }
}

fn cluster_url_from(cabin_url: &str) -> String {
    if let Some(prefix) = cabin_url.strip_suffix("cabin.html") {
        format!("{prefix}cluster.html")
    } else if let Some(idx) = cabin_url.rfind('/') {
        format!("{}/cluster.html", &cabin_url[..idx])
    } else {
        "cluster.html".to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::{cluster_url_from, parse_dev_cluster_flag, resolve_cluster_layout};

    #[test]
    fn resolves_in_game_vs_mobile_aspect_arbitration() {
        // In-game digital cluster active -> truck physical aspect wins over phone aspect.
        let scania_in_game = resolve_cluster_layout(&[], 1, "vehicle.scania.s_2016", true, Some(16.0 / 9.0));
        assert!((scania_in_game.aspect - 2.40).abs() < 1e-6);
        assert_eq!(scania_in_game.slot_out, Some(0));

        // Mobile-only -> phone landscape aspect wins (preserving EV detection).
        let mobile_ev = resolve_cluster_layout(&[], 0, "vehicle.scania.s_2024e", false, Some(19.5 / 9.0));
        assert!((mobile_ev.aspect - (19.5 / 9.0)).abs() < 1e-6);
        assert!(mobile_ev.electric);
        assert!(!mobile_ev.physical_blinkers);
        assert_eq!(mobile_ev.slot_out, None);

        // Mobile-only with no phone connected (desktop dev window) -> 1600/600 default.
        let dev_default = resolve_cluster_layout(&[], 0, "", false, None);
        assert!((dev_default.aspect - (1600.0 / 600.0)).abs() < 1e-6);
    }

    #[test]
    fn derives_cluster_url_from_cabin_url() {
        assert_eq!(cluster_url_from("http://localhost:5173/cabin.html"), "http://localhost:5173/cluster.html");
        assert_eq!(cluster_url_from("https://westplay.cabin/cabin.html"), "https://westplay.cabin/cluster.html");
    }

    #[test]
    fn parses_dev_cluster_env_flag_with_debug_fallback() {
        assert!(parse_dev_cluster_flag(None, true));
        assert!(!parse_dev_cluster_flag(None, false));
        assert!(parse_dev_cluster_flag(Some(""), true));
        assert!(!parse_dev_cluster_flag(Some("0"), true));
        assert!(!parse_dev_cluster_flag(Some("false"), true));
        assert!(!parse_dev_cluster_flag(Some("OFF"), true));
        assert!(parse_dev_cluster_flag(Some("1"), false));
        assert!(parse_dev_cluster_flag(Some("true"), false));
    }
}
