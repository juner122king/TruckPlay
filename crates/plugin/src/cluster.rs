//! Digital instrument cluster takeover & universal in-game display-mode switch key detection.
//!
//! Full-LCD vanilla dashboards patched by `westplay_setup::cluster_mod` bind two disjoint texture classes:
//! - **Cluster overlay** (`1600 x (600 + slot)`): receives live frames from `Local\WestPlay.Cluster.v1.{gen}` when
//!   enabled and the truck's electrics are on; otherwise filled with transparent pixels so the native dashboard shows
//!   through untouched.
//! - **Page-ID markers** (`1600 x 1..=8`): tiny transparent markers placed inside each display page group (`id: 100`
//!   through `id: 800`). Observing the bound page marker transition from `prev` to `next` detects every press of the
//!   game's Dashboard Display Mode key (`display`) regardless of whether it is bound to keyboard `I`, a steering wheel
//!   button, or a gamepad — with zero game-version memory coupling.
//! - For rare single-page full-LCD vehicles (only `id: 100` present), a lightweight fallback polls `host.display_key_vk`
//!   (parsed from `controls.sii`, defaulting to `VK_I`).

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use westplay_shared::cluster::{
    CLUSTER_HEIGHT, CLUSTER_SUPPORTED, CLUSTER_UNSUPPORTED, CLUSTER_WIDTH, DEFAULT_DISPLAY_KEY_VK, MAX_CLUSTER_SLOTS,
    cluster_page_for_mark, cluster_slot_for_texture, cluster_texture_height,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_SUBRESOURCE_DATA, D3D11_TEXTURE2D_DESC, D3D11_USAGE_IMMUTABLE,
    ID3D11Device, ID3D11DeviceContext, ID3D11Resource, ID3D11ShaderResourceView, ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_TYPELESS, DXGI_FORMAT_B8G8R8A8_UNORM_SRGB, DXGI_SAMPLE_DESC};
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::core::Interface;

use crate::frame::{FrameSource, StreamKind};
use crate::{bridge, input, log, typing};

const STALE_AFTER_FRAMES: u64 = 600;
const TRANSPARENT: u64 = u64::MAX;
const KEPT_CLUSTER_VIEWS: usize = 16;
const PAGE_SETTLE_FRAMES: u64 = 25;
const NO_CLUSTER_FRAMES: u64 = 120;

struct ClusterTexture {
    texture: ID3D11Texture2D,
    height: u32,
    version: u64,
    last_used: u64,
}

struct State {
    textures: Vec<ClusterTexture>,
    frames: FrameSource,
    transparent: Option<ID3D11Texture2D>,
    device: usize,
}

impl Default for State {
    fn default() -> Self {
        Self {
            textures: Vec::new(),
            frames: FrameSource::for_stream(StreamKind::Cluster),
            transparent: None,
            device: 0,
        }
    }
}

impl State {
    fn adopt_device(&mut self, device: usize) -> bool {
        if self.device == device {
            return false;
        }
        self.device = device;
        self.frames = FrameSource::for_stream(StreamKind::Cluster);
        self.transparent = None;
        true
    }
}

struct Shared(State);
// SAFETY: COM pointers inside `State` are only accessed on the game's render thread under this mutex.
unsafe impl Send for Shared {}

static STATE: LazyLock<Mutex<Shared>> = LazyLock::new(|| Mutex::new(Shared(State::default())));

#[derive(Clone, Copy, PartialEq, Eq)]
enum ViewRole {
    Cluster { slot: usize, height: u32 },
    PageMark { page: u32 },
}

struct KeptClusterView {
    view: ID3D11ShaderResourceView,
    texture: ID3D11Texture2D,
    role: ViewRole,
}

struct KeptClusterViews(Vec<KeptClusterView>);
// SAFETY: accessed only on the game's render thread under `KEPT`.
unsafe impl Send for KeptClusterViews {}

static KEPT: LazyLock<Mutex<KeptClusterViews>> = LazyLock::new(|| Mutex::new(KeptClusterViews(Vec::new())));
static VIEW_ADDRESSES: [AtomicUsize; KEPT_CLUSTER_VIEWS] = [const { AtomicUsize::new(0) }; KEPT_CLUSTER_VIEWS];

static FRAME: AtomicU64 = AtomicU64::new(0);
static LAST_CLUSTER_FRAME: AtomicU64 = AtomicU64::new(0);
static LAST_PAGE: AtomicU32 = AtomicU32::new(0);
static OBSERVED_PAGE_MASK: AtomicU32 = AtomicU32::new(0);
static SETTLE_UNTIL_FRAME: AtomicU64 = AtomicU64::new(0);
static WAS_ELECTRICS: AtomicBool = AtomicBool::new(false);
static FALLBACK_KEY_DOWN: AtomicBool = AtomicBool::new(false);
static LAST_CYCLE_FRAME: AtomicU64 = AtomicU64::new(0);
static CAB_WITHOUT_CLUSTER: AtomicU64 = AtomicU64::new(0);

fn state() -> std::sync::MutexGuard<'static, Shared> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn kept_views() -> std::sync::MutexGuard<'static, KeptClusterViews> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Resets per-truck cluster detection & page tracking whenever the player switches vehicles.
pub fn truck_changed() {
    let frame = FRAME.load(Ordering::Relaxed);
    LAST_CLUSTER_FRAME.store(0, Ordering::Release);
    LAST_PAGE.store(0, Ordering::Release);
    OBSERVED_PAGE_MASK.store(0, Ordering::Release);
    SETTLE_UNTIL_FRAME.store(frame.saturating_add(PAGE_SETTLE_FRAMES), Ordering::Release);
    CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);
    if let Some(bridge) = bridge::get() {
        bridge.plugin.cluster_layout.store(0, Ordering::Release);
        bridge.plugin.cluster_supported.store(0, Ordering::Release);
        bridge.plugin.cluster_page.store(0, Ordering::Release);
    }
}

/// Inspects a newly created `ID3D11ShaderResourceView` and tracks it by address if it belongs to a digital cluster
/// texture or page-ID marker.
///
/// # Safety
/// Called from the `CreateShaderResourceView` hook with the game's live resource and newly created view.
pub unsafe fn on_view_created(resource: *mut c_void, view: *mut c_void) {
    // SAFETY: caller guarantees `resource` and `view` are live COM interfaces during this hook call.
    unsafe {
        let Some(resource) = ID3D11Resource::from_raw_borrowed(&resource) else { return };
        let Ok(texture) = resource.cast::<ID3D11Texture2D>() else { return };
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        let Some(role) = classify_desc(&desc) else { return };
        let Some(view) = ID3D11ShaderResourceView::from_raw_borrowed(&view) else { return };
        let mut kept = kept_views();
        if kept.0.iter().any(|item| item.view.as_raw() == view.as_raw()) {
            return;
        }
        let Some(slot) = VIEW_ADDRESSES.iter().find(|addr| addr.load(Ordering::Acquire) == 0) else {
            log!("cluster: more than {KEPT_CLUSTER_VIEWS} cluster views active at once");
            return;
        };
        kept.0.push(KeptClusterView { view: view.clone(), texture, role });
        slot.store(view.as_raw() as usize, Ordering::Release);
        match role {
            ViewRole::Cluster { slot, .. } => log!("cluster: slot {slot} texture view registered ({} kept)", kept.0.len()),
            ViewRole::PageMark { page } => log!("cluster: page marker {page} view registered"),
        }
    }
}

/// Refreshes any kept cluster textures and observes bound page-ID markers before `PSSetShaderResources` binds them.
///
/// # Safety
/// Called from the `PSSetShaderResources` hook with the game's live device context and valid view pointer slice.
pub unsafe fn on_set_shader_resources(context: *mut c_void, views: &[*mut c_void]) {
    if !VIEW_ADDRESSES.iter().any(|addr| addr.load(Ordering::Relaxed) != 0) {
        return;
    }
    // SAFETY: views are only matched by address against our held references; `context` is the game's live context.
    unsafe {
        for &bound in views {
            if bound.is_null() || !is_kept(bound) {
                continue;
            }
            let found = kept_views()
                .0
                .iter()
                .find(|k| k.view.as_raw() == bound)
                .map(|k| (k.texture.clone(), k.role));
            let Some((texture, role)) = found else { continue };
            match role {
                ViewRole::Cluster { slot, height } => {
                    if let Some(ctx) = ID3D11DeviceContext::from_raw_borrowed(&context) {
                        refresh(ctx, texture, height, slot);
                    }
                }
                ViewRole::PageMark { page } => {
                    on_page_mark_drawn(page);
                }
            }
        }
    }
}

/// Also inspects non-kept shader resource views inside screen render targets (fallback if a view was created before
/// our hook installed).
///
/// # Safety
/// Called on the game's render thread with live `context` and `texture`.
pub unsafe fn try_handle_texture(
    context: *mut c_void,
    texture: &ID3D11Texture2D,
    desc: &D3D11_TEXTURE2D_DESC,
) -> bool {
    let Some(role) = classify_desc(desc) else { return false };
    match role {
        ViewRole::Cluster { slot, height } => {
            // SAFETY: caller guarantees `context` is the game's live D3D11 immediate context.
            if let Some(ctx) = unsafe { ID3D11DeviceContext::from_raw_borrowed(&context) } {
                // SAFETY: `ctx` and `texture` are live on the game's render thread.
                unsafe { refresh(ctx, texture.clone(), height, slot) };
            }
        }
        ViewRole::PageMark { page } => on_page_mark_drawn(page),
    }
    true
}

fn classify_desc(desc: &D3D11_TEXTURE2D_DESC) -> Option<ViewRole> {
    if desc.MipLevels != 1 || desc.ArraySize != 1 || desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM_SRGB {
        return None;
    }
    if let Some(slot) = cluster_slot_for_texture(desc.Width, desc.Height) {
        return Some(ViewRole::Cluster { slot, height: desc.Height });
    }
    cluster_page_for_mark(desc.Width, desc.Height).map(|page| ViewRole::PageMark { page })
}

fn is_kept(view: *mut c_void) -> bool {
    VIEW_ADDRESSES.iter().any(|addr| addr.load(Ordering::Relaxed) == view as usize)
}

fn on_page_mark_drawn(page: u32) {
    let frame = FRAME.load(Ordering::Relaxed);
    let Some(bridge) = bridge::get() else { return };
    let electrics = bridge.plugin.telemetry.read().is_some_and(|t| t.electric_enabled);
    if !electrics {
        LAST_PAGE.store(0, Ordering::Release);
        return;
    }
    if (1..=8).contains(&page) {
        OBSERVED_PAGE_MASK.fetch_or(1u32 << (page - 1), Ordering::AcqRel);
    }
    bridge.plugin.cluster_page.store(page, Ordering::Release);
    let prev = LAST_PAGE.swap(page, Ordering::AcqRel);
    if prev != 0 && prev != page && frame >= SETTLE_UNTIL_FRAME.load(Ordering::Acquire) {
        // Debounce rapid duplicate transitions within 6 frames (~100 ms).
        let last_cycle = LAST_CYCLE_FRAME.load(Ordering::Acquire);
        if frame.saturating_sub(last_cycle) >= 6 {
            LAST_CYCLE_FRAME.store(frame, Ordering::Release);
            let total = bridge.plugin.cluster_cycle_presses.fetch_add(1, Ordering::AcqRel) + 1;
            log!("cluster: in-game display page switched ({prev} -> {page}), cycle #{total}");
        }
    }
}

/// # Safety
/// Called on the game's render thread with its live `context` and a loaded cluster texture.
unsafe fn refresh(context: &ID3D11DeviceContext, texture: ID3D11Texture2D, height: u32, slot: usize) {
    // SAFETY: `context` and `texture` are live game D3D11 objects on the render thread; all subresource boxes are
    // bounded by `(CLUSTER_WIDTH, height)` and `(CLUSTER_WIDTH, CLUSTER_HEIGHT)`.
    unsafe {
        let frame = FRAME.load(Ordering::Relaxed);
        let mut guard = state();
        let state = &mut guard.0;
        let idx = match state.textures.iter().position(|t| t.texture.as_raw() == texture.as_raw()) {
            Some(i) => i,
            None => {
                log!("cluster: slot {slot} texture loaded ({} in use)", state.textures.len() + 1);
                state.textures.push(ClusterTexture { texture, height, version: 0, last_used: frame });
                state.textures.len() - 1
            }
        };
        state.textures[idx].last_used = frame;
        let Ok(device) = state.textures[idx].texture.GetDevice() else { return };
        if state.adopt_device(device.as_raw() as usize) && state.device != 0 {
            log!("cluster: adopted D3D11 device {:#x}", state.device);
        }

        LAST_CLUSTER_FRAME.store(frame.max(1), Ordering::Release);
        CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);

        let electrics = bridge::get()
            .and_then(|b| b.plugin.telemetry.read())
            .is_some_and(|t| t.electric_enabled);
        let enabled = electrics
            && bridge::get().is_some_and(|b| b.host.cluster_enabled.load(Ordering::Acquire) == 1);

        let latest = if enabled { state.frames.update(&device, context) } else { None };
        let target = &mut state.textures[idx];
        match latest {
            Some((src, version)) => {
                if target.version != version {
                    copy_cluster_frame(context, &target.texture, target.height, &src);
                    target.version = version;
                }
            }
            None => {
                if target.version != TRANSPARENT {
                    if state.transparent.is_none() {
                        state.transparent = create_transparent(&device);
                    }
                    if let Some(transparent) = &state.transparent {
                        let all = D3D11_BOX {
                            left: 0,
                            top: 0,
                            front: 0,
                            right: CLUSTER_WIDTH,
                            bottom: target.height,
                            back: 1,
                        };
                        context.CopySubresourceRegion(&target.texture, 0, 0, 0, 0, transparent, 0, Some(&all));
                        target.version = TRANSPARENT;
                    }
                }
            }
        }

        if let Some(bridge) = bridge::get() {
            let published = slot as u32 + 1;
            if bridge.plugin.cluster_layout.swap(published, Ordering::AcqRel) != published {
                log!("cluster: active slot changed to {slot}");
            }
            bridge.plugin.cluster_supported.store(CLUSTER_SUPPORTED, Ordering::Release);
            bridge
                .plugin
                .cluster_frame
                .store(bridge.plugin.heartbeat.load(Ordering::Relaxed), Ordering::Release);
        }
    }
}

/// # Safety
/// `context`, `dst`, and `src` are live D3D11 resources of the same device; `src` is `CLUSTER_WIDTH x CLUSTER_HEIGHT`
/// and `dst` is `CLUSTER_WIDTH x height` with `height >= CLUSTER_HEIGHT`.
unsafe fn copy_cluster_frame(
    context: &ID3D11DeviceContext,
    dst: &ID3D11Texture2D,
    height: u32,
    src: &ID3D11Texture2D,
) {
    // SAFETY: caller guarantees dimensions and live device context.
    unsafe {
        context.CopySubresourceRegion(dst, 0, 0, 0, 0, src, 0, None);
        let bottom_row = D3D11_BOX {
            left: 0,
            top: CLUSTER_HEIGHT - 1,
            front: 0,
            right: CLUSTER_WIDTH,
            bottom: CLUSTER_HEIGHT,
            back: 1,
        };
        for row in CLUSTER_HEIGHT..height {
            context.CopySubresourceRegion(dst, 0, 0, row, 0, src, 0, Some(&bottom_row));
        }
    }
}

/// # Safety
/// `device` is the game's live D3D11 device on its render thread.
unsafe fn create_transparent(device: &ID3D11Device) -> Option<ID3D11Texture2D> {
    // SAFETY: `zeros` covers the full `CLUSTER_WIDTH x max_height` texture and stays live through `CreateTexture2D`.
    unsafe {
        let height = cluster_texture_height(MAX_CLUSTER_SLOTS - 1);
        let desc = D3D11_TEXTURE2D_DESC {
            Width: CLUSTER_WIDTH,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_TYPELESS,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_IMMUTABLE,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let zeros = vec![0u8; (CLUSTER_WIDTH * height * 4) as usize];
        let initial = D3D11_SUBRESOURCE_DATA {
            pSysMem: zeros.as_ptr() as *const c_void,
            SysMemPitch: CLUSTER_WIDTH * 4,
            SysMemSlicePitch: 0,
        };
        let mut texture = None;
        match device.CreateTexture2D(&desc, Some(&initial), Some(&mut texture)) {
            Ok(()) => texture,
            Err(e) => {
                log!("cluster: cannot create transparent texture: {e}");
                None
            }
        }
    }
}

fn release_views() {
    let mut kept = kept_views();
    kept.0.retain(|kept| {
        // SAFETY: our held COM reference keeps `kept.view` alive; `AddRef` + `Release` reads external refcount.
        let others = unsafe {
            let raw = kept.view.as_raw();
            let vtable = *(raw as *const *const windows::core::IUnknown_Vtbl);
            ((*vtable).AddRef)(raw);
            ((*vtable).Release)(raw) > 1
        };
        if !others {
            let addr = kept.view.as_raw() as usize;
            for slot in &VIEW_ADDRESSES {
                let _ = slot.compare_exchange(addr, 0, Ordering::AcqRel, Ordering::Acquire);
            }
        }
        others
    });
}

/// Called once per presented game frame from `screens::on_frame`.
pub fn on_frame(frame: u64) {
    FRAME.store(frame, Ordering::Relaxed);

    if let Some(bridge) = bridge::get() {
        let electrics = bridge.plugin.telemetry.read().is_some_and(|t| t.electric_enabled);
        let was_electrics = WAS_ELECTRICS.swap(electrics, Ordering::AcqRel);
        if electrics && !was_electrics {
            // Ignore initial dashboard page hydration right after ignition turns on.
            LAST_PAGE.store(0, Ordering::Release);
            SETTLE_UNTIL_FRAME.store(frame.saturating_add(PAGE_SETTLE_FRAMES), Ordering::Release);
        }

        // Track whether the current vehicle lacks a full-LCD cluster (cab mark drawn with electrics on, no cluster).
        let last_cluster = LAST_CLUSTER_FRAME.load(Ordering::Acquire);
        let cluster_recent = last_cluster != 0 && frame.saturating_sub(last_cluster) <= 30;
        let cab_recent = {
            let cab = bridge.plugin.cab_frame.load(Ordering::Acquire);
            let hb = bridge.plugin.heartbeat.load(Ordering::Acquire);
            cab != 0 && hb.saturating_sub(cab) <= 30
        };
        if electrics && cab_recent && !cluster_recent {
            let since = CAB_WITHOUT_CLUSTER.load(Ordering::Acquire);
            if since == 0 {
                CAB_WITHOUT_CLUSTER.store(frame.max(1), Ordering::Release);
            } else if frame.saturating_sub(since) > NO_CLUSTER_FRAMES {
                bridge.plugin.cluster_supported.store(CLUSTER_UNSUPPORTED, Ordering::Release);
            }
        } else {
            CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);
        }

        // Fallback for rare single-page full-LCD vehicles (only id: 100 exists, so page-marker transitions cannot
        // fire): poll the profile's `mix display` keyboard VK (default `I`).
        let multi_page_seen = OBSERVED_PAGE_MASK.load(Ordering::Acquire).count_ones() >= 2;
        if cluster_recent
            && !multi_page_seen
            && electrics
            && bridge.host.cluster_enabled.load(Ordering::Acquire) == 1
            && crate::d3d::game_shown()
            && !crate::telemetry::paused()
            && !typing::typing()
        {
            let vk = match bridge.host.display_key_vk.load(Ordering::Acquire) {
                0 => DEFAULT_DISPLAY_KEY_VK,
                code => code,
            };
            // SAFETY: `GetAsyncKeyState` is a plain Win32 query with no pointer arguments.
            let down = unsafe { GetAsyncKeyState(vk as i32) } as u16 & 0x8000 != 0;
            if input::newly_down(&FALLBACK_KEY_DOWN, down) && frame.saturating_sub(LAST_CYCLE_FRAME.load(Ordering::Acquire)) >= 6 {
                LAST_CYCLE_FRAME.store(frame, Ordering::Release);
                let total = bridge.plugin.cluster_cycle_presses.fetch_add(1, Ordering::AcqRel) + 1;
                log!("cluster: single-page fallback display key ({vk:#x}) pressed, cycle #{total}");
            }
        } else {
            FALLBACK_KEY_DOWN.store(false, Ordering::Release);
        }
    }

    if !frame.is_multiple_of(300) {
        return;
    }
    release_views();
    let mut guard = state();
    let before = guard.0.textures.len();
    guard.0.textures.retain(|t| frame.saturating_sub(t.last_used) < STALE_AFTER_FRAMES);
    if guard.0.textures.len() != before {
        log!("cluster: released {} unused cluster textures, {} in use", before - guard.0.textures.len(), guard.0.textures.len());
    }
}
