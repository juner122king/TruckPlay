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

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use westplay_shared::cluster::{
    CLUSTER_HEIGHT, CLUSTER_SUPPORTED, CLUSTER_UNSUPPORTED, CLUSTER_WIDTH, MAX_CLUSTER_SLOTS, cluster_texture_height,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_RENDER_TARGET_VIEW_DESC,
    D3D11_RTV_DIMENSION_TEXTURE2D, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, ID3D11Device, ID3D11DeviceContext,
    ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_B8G8R8A8_TYPELESS, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::core::Interface;

use crate::frame::{FrameSource, StreamKind, copy_with_bottom_repeat};
use crate::{bridge, log, telemetry};

const STALE_AFTER_FRAMES: u64 = 600;
const TRANSPARENT: u64 = u64::MAX;
const PAGE_SETTLE_FRAMES: u64 = 25;
const NO_CLUSTER_FRAMES: u64 = 120;
const COPY_STRIP_ROWS: u32 = (MAX_CLUSTER_SLOTS as u32).div_ceil(2);

struct ClusterTexture {
    texture: ID3D11Texture2D,
    device: ID3D11Device,
    height: u32,
    version: u64,
    last_used: u64,
}

struct State {
    textures: Vec<ClusterTexture>,
    frames: FrameSource,
    transparent: Option<ID3D11Texture2D>,
    copy_strip: Option<ID3D11Texture2D>,
    device: usize,
}

impl Default for State {
    fn default() -> Self {
        Self {
            textures: Vec::new(),
            frames: FrameSource::for_stream(StreamKind::Cluster),
            transparent: None,
            copy_strip: None,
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
        self.copy_strip = None;
        LAST_SYNCED_GEN.store(0, Ordering::Release);
        LAST_SYNCED_SEQ.store(0, Ordering::Release);
        FALLBACK_SYNC_NEEDED.store(false, Ordering::Release);
        FALLBACK_SYNC_FRAME.store(0, Ordering::Release);
        SYNC_MISMATCH_LOGGED.store(false, Ordering::Release);
        true
    }
}

struct Shared(State);
// SAFETY: COM pointers inside `State` are only accessed on the game's render thread under this mutex.
unsafe impl Send for Shared {}

static STATE: LazyLock<Mutex<Shared>> = LazyLock::new(|| Mutex::new(Shared(State::default())));
static LAST_SYNCED_GEN: AtomicU32 = AtomicU32::new(0);
static LAST_SYNCED_SEQ: AtomicU64 = AtomicU64::new(0);
static FALLBACK_SYNC_NEEDED: AtomicBool = AtomicBool::new(false);
static FALLBACK_SYNC_FRAME: AtomicU64 = AtomicU64::new(0);
static SYNC_MISMATCH_LOGGED: AtomicBool = AtomicBool::new(false);

/// Enables render-pass frame sync fallback when `Present`'s swap chain device cannot be used.
pub fn enable_fallback_sync() {
    FALLBACK_SYNC_NEEDED.store(true, Ordering::Release);
}

/// Fast lock-free check used at `Present` boundary before acquiring any D3D11 COM objects or locks.
#[inline]
pub fn needs_sync(host: &westplay_shared::HostBlock) -> bool {
    let generation = host.cluster_generation.load(Ordering::Acquire);
    if generation == 0 {
        return false;
    }
    generation != LAST_SYNCED_GEN.load(Ordering::Relaxed)
        || host.cluster_seq.load(Ordering::Acquire) != LAST_SYNCED_SEQ.load(Ordering::Relaxed)
}

static FRAME: AtomicU64 = AtomicU64::new(0);
static LAST_CLUSTER_FRAME: AtomicU64 = AtomicU64::new(0);
static LAST_PAGE: AtomicU32 = AtomicU32::new(0);
static SETTLE_UNTIL_FRAME: AtomicU64 = AtomicU64::new(0);
static WAS_ELECTRICS: AtomicBool = AtomicBool::new(false);
static LAST_CYCLE_MS: AtomicU64 = AtomicU64::new(0);
static CAB_WITHOUT_CLUSTER: AtomicU64 = AtomicU64::new(0);

fn state() -> std::sync::MutexGuard<'static, Shared> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

#[inline]
fn store_u32_if_changed(atom: &AtomicU32, value: u32) -> u32 {
    let prev = atom.load(Ordering::Relaxed);
    if prev != value {
        atom.store(value, Ordering::Release);
    }
    prev
}

/// Resets per-truck cluster detection & page tracking whenever the player switches vehicles.
pub fn truck_changed() {
    let frame = FRAME.load(Ordering::Relaxed);
    LAST_CLUSTER_FRAME.store(0, Ordering::Release);
    LAST_PAGE.store(0, Ordering::Release);
    SETTLE_UNTIL_FRAME.store(frame.saturating_add(PAGE_SETTLE_FRAMES), Ordering::Release);
    CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);
    if let Some(bridge) = bridge::get() {
        bridge.plugin.cluster_layout.store(0, Ordering::Release);
        bridge.plugin.cluster_supported.store(0, Ordering::Release);
        bridge.plugin.cluster_page.store(0, Ordering::Release);
        bridge.plugin.cluster_page_frame.store(0, Ordering::Release);
    }
}

/// Records an observed digital cluster page-ID marker draw (`1..=8`).
pub fn on_page_mark_drawn(page: u32) {
    let frame = FRAME.load(Ordering::Relaxed);
    let Some(bridge) = bridge::get() else { return };
    if !telemetry::electric_enabled() {
        if LAST_PAGE.load(Ordering::Relaxed) != 0 {
            LAST_PAGE.store(0, Ordering::Release);
        }
        return;
    }
    bridge.plugin.cluster_page_frame.store(bridge.plugin.heartbeat.load(Ordering::Relaxed), Ordering::Release);
    store_u32_if_changed(&bridge.plugin.cluster_page, page);
    let prev = store_u32_if_changed(&LAST_PAGE, page);
    if prev != 0 && prev != page && frame >= SETTLE_UNTIL_FRAME.load(Ordering::Acquire) {
        // Time-based debounce (120 ms) across frame rates to avoid double-triggers.
        let now_ms = bridge::tick_count_ms();
        let last_cycle = LAST_CYCLE_MS.load(Ordering::Acquire);
        if now_ms.saturating_sub(last_cycle) >= 120 {
            LAST_CYCLE_MS.store(now_ms, Ordering::Release);
            let total = bridge.plugin.cluster_cycle_presses.fetch_add(1, Ordering::AcqRel) + 1;
            log!("cluster: in-game display page switched ({prev} -> {page}), cycle #{total}");
        }
    }
}

/// Refreshes a bound cluster overlay texture with the latest shared cluster frame or transparent pixels.
///
/// # Safety
/// Called on the game's render thread with its live `context` and a loaded cluster texture.
pub unsafe fn refresh(context: &ID3D11DeviceContext, texture: &ID3D11Texture2D, height: u32, slot: usize) {
    // SAFETY: `context` and `texture` are live game D3D11 objects on the render thread; all subresource boxes are
    // bounded by `(CLUSTER_WIDTH, height)` and `(CLUSTER_WIDTH, CLUSTER_HEIGHT)`.
    unsafe {
        let frame = FRAME.load(Ordering::Relaxed);
        let mut guard = state();
        let state = &mut guard.0;
        let idx = match state.textures.iter().position(|t| t.texture.as_raw() == texture.as_raw()) {
            Some(i) => i,
            None => {
                let Ok(device) = texture.GetDevice() else { return };
                log!("cluster: slot {slot} texture loaded ({} in use)", state.textures.len() + 1);
                state.textures.push(ClusterTexture {
                    texture: texture.clone(),
                    device,
                    height,
                    version: 0,
                    last_used: frame,
                });
                state.textures.len() - 1
            }
        };
        state.textures[idx].last_used = frame;
        let device_addr = state.textures[idx].device.as_raw() as usize;
        if state.adopt_device(device_addr) {
            if state.device != 0 {
                log!("cluster: adopted D3D11 device {:#x}", state.device);
            }
            crate::screens::invalidate_caches();
        }

        LAST_CLUSTER_FRAME.store(frame.max(1), Ordering::Release);
        if CAB_WITHOUT_CLUSTER.load(Ordering::Relaxed) != 0 {
            CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);
        }

        let bridge = bridge::get();
        let enabled = telemetry::electric_enabled()
            && bridge.is_some_and(|b| b.host.cluster_enabled.load(Ordering::Acquire) == 1);
        if enabled
            && FALLBACK_SYNC_NEEDED.load(Ordering::Acquire)
            && FALLBACK_SYNC_FRAME.load(Ordering::Relaxed) != frame
            && let Some(bridge) = bridge
        {
            let host = &bridge.host;
            let cluster_gen = host.cluster_generation.load(Ordering::Acquire);
            let cluster_seq = host.cluster_seq.load(Ordering::Acquire);
            if cluster_gen != 0
                && (cluster_gen != LAST_SYNCED_GEN.load(Ordering::Relaxed)
                    || cluster_seq != LAST_SYNCED_SEQ.load(Ordering::Relaxed))
            {
                FALLBACK_SYNC_FRAME.store(frame, Ordering::Relaxed);
                state.frames.sync(&state.textures[idx].device, context);
                let (g, s) = state.frames.synced_version();
                LAST_SYNCED_GEN.store(g, Ordering::Release);
                LAST_SYNCED_SEQ.store(s, Ordering::Release);
            }
        }

        let target = &mut state.textures[idx];
        let latest = if enabled { state.frames.latest() } else { None };
        match latest {
            Some((src, version)) => {
                if target.version != version {
                    copy_with_bottom_repeat(
                        context,
                        &target.device,
                        &target.texture,
                        src,
                        CLUSTER_WIDTH,
                        CLUSTER_HEIGHT,
                        target.height,
                        &mut state.copy_strip,
                        COPY_STRIP_ROWS,
                    );
                    target.version = version;
                }
            }
            None => {
                if target.version != TRANSPARENT {
                    if state.transparent.is_none() {
                        state.transparent = create_transparent(&target.device, context);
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

        if let Some(bridge) = bridge {
            let published = slot as u32 + 1;
            if store_u32_if_changed(&bridge.plugin.cluster_layout, published) != published {
                log!("cluster: active slot changed to {slot}");
            }
            store_u32_if_changed(&bridge.plugin.cluster_supported, CLUSTER_SUPPORTED);
            bridge.plugin.cluster_frame.store(bridge.plugin.heartbeat.load(Ordering::Relaxed), Ordering::Release);
        }
    }
}

/// Synchronizes the cluster shared frame texture at the `Present` boundary.
///
/// # Safety
/// On the game's render thread with its live `device` and immediate `context`.
pub unsafe fn sync_frame(device: &ID3D11Device, context: &ID3D11DeviceContext, device_addr: usize) {
    let mut guard = state();
    if guard.0.textures.is_empty() {
        return;
    }
    if guard.0.device == device_addr {
        if FALLBACK_SYNC_NEEDED.load(Ordering::Relaxed) {
            FALLBACK_SYNC_NEEDED.store(false, Ordering::Release);
        }
        // SAFETY: caller guarantees live device/context on the render thread matching `guard.0.device`.
        unsafe { guard.0.frames.sync(device, context) };
        let (g, s) = guard.0.frames.synced_version();
        LAST_SYNCED_GEN.store(g, Ordering::Release);
        LAST_SYNCED_SEQ.store(s, Ordering::Release);
    } else if guard.0.device != 0 {
        if !SYNC_MISMATCH_LOGGED.swap(true, Ordering::AcqRel) {
            log!(
                "cluster: swap chain device {device_addr:#x} differs from cluster texture device {:#x}; \
                 falling back to render-pass frame sync",
                guard.0.device
            );
        }
        FALLBACK_SYNC_NEEDED.store(true, Ordering::Release);
    }
}

/// Drops all held D3D11 cluster COM references and resets sync tracking on plugin unload / `sdk reload`.
pub fn on_unload() {
    *state() = Shared(State::default());
    LAST_SYNCED_GEN.store(0, Ordering::Release);
    LAST_SYNCED_SEQ.store(0, Ordering::Release);
    FALLBACK_SYNC_NEEDED.store(false, Ordering::Release);
    FALLBACK_SYNC_FRAME.store(0, Ordering::Release);
    SYNC_MISMATCH_LOGGED.store(false, Ordering::Release);
    LAST_CLUSTER_FRAME.store(0, Ordering::Release);
    LAST_PAGE.store(0, Ordering::Release);
    CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);
}

/// # Safety
/// `device` and `context` are the game's live D3D11 device/context on its render thread.
unsafe fn create_transparent(device: &ID3D11Device, context: &ID3D11DeviceContext) -> Option<ID3D11Texture2D> {
    // SAFETY: created on `device` and cleared on the GPU with zero CPU heap allocation.
    unsafe {
        let height = cluster_texture_height(MAX_CLUSTER_SLOTS - 1);
        let desc = D3D11_TEXTURE2D_DESC {
            Width: CLUSTER_WIDTH,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_TYPELESS,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let mut texture = None;
        if let Err(e) = device.CreateTexture2D(&desc, None, Some(&mut texture)) {
            log!("cluster: cannot create transparent texture: {e}");
            return None;
        }
        let tex = texture?;
        let rtv_desc = D3D11_RENDER_TARGET_VIEW_DESC {
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            ViewDimension: D3D11_RTV_DIMENSION_TEXTURE2D,
            ..Default::default()
        };
        let mut rtv = None;
        if let Err(e) = device.CreateRenderTargetView(&tex, Some(&rtv_desc), Some(&mut rtv)) {
            log!("cluster: cannot create transparent RTV: {e}");
            return None;
        }
        if let Some(rtv) = rtv {
            context.ClearRenderTargetView(&rtv, &[0.0, 0.0, 0.0, 0.0]);
        }
        Some(tex)
    }
}

/// Called once per presented game frame from `screens::on_frame`.
pub fn on_frame(frame: u64, _game_shown: bool) {
    FRAME.store(frame, Ordering::Relaxed);

    if let Some(bridge) = bridge::get() {
        let electrics = telemetry::electric_enabled();
        let was_electrics = WAS_ELECTRICS.load(Ordering::Relaxed);
        if was_electrics != electrics {
            WAS_ELECTRICS.store(electrics, Ordering::Release);
            if electrics {
                // Ignore initial dashboard page hydration right after ignition turns on.
                LAST_PAGE.store(0, Ordering::Release);
                SETTLE_UNTIL_FRAME.store(frame.saturating_add(PAGE_SETTLE_FRAMES), Ordering::Release);
            }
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
                store_u32_if_changed(&bridge.plugin.cluster_supported, CLUSTER_UNSUPPORTED);
            }
        } else if CAB_WITHOUT_CLUSTER.load(Ordering::Relaxed) != 0 {
            CAB_WITHOUT_CLUSTER.store(0, Ordering::Release);
        }
    }

    if !frame.is_multiple_of(300) {
        return;
    }
    let mut guard = state();
    let before = guard.0.textures.len();
    guard.0.textures.retain(|t| frame.saturating_sub(t.last_used) < STALE_AFTER_FRAMES);
    if guard.0.textures.len() != before {
        log!(
            "cluster: released {} unused cluster textures, {} in use",
            before - guard.0.textures.len(),
            guard.0.textures.len()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn on_unload_resets_fallback_sync_state() {
        LAST_SYNCED_GEN.store(3, Ordering::Release);
        LAST_SYNCED_SEQ.store(15, Ordering::Release);
        enable_fallback_sync();
        FALLBACK_SYNC_FRAME.store(88, Ordering::Release);
        SYNC_MISMATCH_LOGGED.store(true, Ordering::Release);

        on_unload();

        assert_eq!(LAST_SYNCED_GEN.load(Ordering::Acquire), 0);
        assert_eq!(LAST_SYNCED_SEQ.load(Ordering::Acquire), 0);
        assert!(!FALLBACK_SYNC_NEEDED.load(Ordering::Acquire));
        assert_eq!(FALLBACK_SYNC_FRAME.load(Ordering::Acquire), 0);
        assert!(!SYNC_MISMATCH_LOGGED.load(Ordering::Acquire));
    }
}
