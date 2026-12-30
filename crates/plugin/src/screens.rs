//! In-cabin screen takeover & unified D3D11 view/target dispatch.
//!
//! The WestPlay mod (`westplay_setup::game_mod`, built from the player's own game) patches the game's GPS UI scripts: each draws one full-screen
//! image, the *screen texture* of its layout (B8G8R8A8 sRGB, one mip), as the top layer of the script's
//! "screen on" group. The game renders it like any other UI image, through its own render-target pooling,
//! post-processing, flipping and mip generation, and switches the screen on and off with the truck's
//! electrics.
//!
//! Every layout (`crates/shared/screen_layouts.txt`) has its own texture, [`SCREEN_WIDTH`] wide and
//! [`SCREEN_HEIGHT`] plus the layout's index high, so its size tells which kind of screen the game is
//! drawing; we publish that for the app, which picks its screen profile by it. App frames are
//! [`SCREEN_WIDTH`] x [`SCREEN_HEIGHT`]; a texture's extra rows repeat the frame's bottom row.
//!
//! We never touch the game's render targets; we only keep the screen texture filled: when the game binds it
//! to draw a screen, we copy the newest app frame into it first.
//!
//! Every tracked texture (cabin screens, tablet, cab/parking marks, digital cluster overlays, and cluster
//! page-ID markers) is registered in a single compact kept-view table gated by a 64-bit pointer bloom filter,
//! while unrelated SRVs and RTVs are memoized in direct-mapped caches so >99.9% of `PSSetShaderResources` and
//! `OMSetRenderTargets` calls exit with zero COM calls.

use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use westplay_shared::cluster::{CLUSTER_WIDTH, cluster_page_for_mark, cluster_slot_for_texture};
use westplay_shared::{
    CAB_MARK_HEIGHT, PARKING_MARK_HEIGHT, SCREEN_HEIGHT, SCREEN_WIDTH, ScreenLayout, TABLET, TRUCK_SUPPORTED,
    TRUCK_UNSUPPORTED, screen_layout_for_texture, screen_layouts,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_RENDER_TARGET_VIEW_DESC,
    D3D11_RTV_DIMENSION_TEXTURE2D, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, ID3D11Device, ID3D11DeviceContext,
    ID3D11RenderTargetView, ID3D11Resource, ID3D11ShaderResourceView, ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_B8G8R8A8_TYPELESS, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_B8G8R8A8_UNORM_SRGB,
    DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_FORMAT_R8G8B8A8_UNORM_SRGB, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::IDXGISwapChain;
use windows::core::Interface;

use crate::frame::{FrameSource, copy_with_bottom_repeat};
use crate::{bridge, log, telemetry};

/// Screen textures the game has not drawn for this many frames are released (it reloads them e.g. when
/// the truck changes; we hold references, so without this they would accumulate).
const STALE_AFTER_FRAMES: u64 = 600;

/// `ScreenTexture::version` when the texture holds transparent pixels.
const TRANSPARENT: u64 = u64::MAX;

/// One loaded instance of the screen texture.
struct ScreenTexture {
    texture: ID3D11Texture2D,
    device: ID3D11Device,
    height: u32,
    /// Version of the app frame last copied into it, [`TRANSPARENT`], or 0 for the mod's initial content.
    version: u64,
    last_used: u64,
}

#[derive(Default)]
struct State {
    screens: Vec<ScreenTexture>,
    frames: FrameSource,
    /// All-zero texture copied in while WestPlay is off, as high as the highest screen texture.
    transparent: Option<ID3D11Texture2D>,
    /// Small `TYPELESS` scratch strip for exponential bottom-row extension (`extra > 4`).
    copy_strip: Option<ID3D11Texture2D>,
    /// The device `frames`, `transparent`, and `copy_strip` were made on (its address; 0 before any).
    device: usize,
}

impl State {
    /// Makes `device` (its address) the one this state's textures belong to: if the game has a new one (it
    /// recreated it), the old device's textures are let go, to be made again on the new one (a copy between
    /// two devices' textures is undefined). Holding them keeps the old device alive, so its address can't
    /// come back as the new one's meanwhile. Returns whether it changed.
    fn adopt_device(&mut self, device: usize) -> bool {
        if self.device == device {
            return false;
        }
        self.device = device;
        self.frames = FrameSource::default();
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
// SAFETY: its COM pointers are only used on the game's render thread, and only through the mutex it's kept in.
unsafe impl Send for Shared {}

static STATE: LazyLock<Mutex<Shared>> = LazyLock::new(|| Mutex::new(Shared(State::default())));
/// Lock-free mirror of the last synchronized cabin shared-texture `(generation, seq)` so idle `Present` calls
/// skip `GetDevice`/`GetImmediateContext` and mutex acquisition altogether.
static LAST_SYNCED_GEN: AtomicU32 = AtomicU32::new(0);
static LAST_SYNCED_SEQ: AtomicU64 = AtomicU64::new(0);
/// Set when `Present`'s swap chain device cannot be used to sync cabin frames (e.g. a D3D11/DXGI wrapper,
/// NVIDIA Smooth Motion, or D3D12 swap chain returns a different `ID3D11Device` pointer or no D3D11 device).
/// While set, `refresh()` syncs on the render thread at most once per game frame using the texture's own device.
static FALLBACK_SYNC_NEEDED: AtomicBool = AtomicBool::new(false);
static FALLBACK_SYNC_FRAME: AtomicU64 = AtomicU64::new(0);
static SYNC_MISMATCH_LOGGED: AtomicBool = AtomicBool::new(false);
/// Whether the bound render target looks like a screen UI target (worth inspecting the bound textures).
static CURRENT_IS_CANDIDATE: AtomicBool = AtomicBool::new(false);
/// Current game frame, advanced by `on_frame`.
static FRAME: AtomicU64 = AtomicU64::new(0);
/// Whether a screen the game draws is WestPlay's in the truck the player is in (`screen_supported`): the stock
/// GPS screen is shared by trucks WestPlay doesn't support. False until a screen is drawn.
static ON_SUPPORTED_TRUCK: AtomicBool = AtomicBool::new(false);
/// The frame a screen of WestPlay's in this truck was last drawn in (0: none since the truck changed). The
/// tablet is drawn beside the truck's own screen, which isn't WestPlay's there: the truck is WestPlay's while
/// either was drawn lately, not by whichever was drawn last.
static SUPPORTED_DRAWN: AtomicU64 = AtomicU64::new(0);
/// Whether the log has said this truck's screen isn't WestPlay's (once a truck: `truck_changed`).
static UNSUPPORTED_SAID: AtomicBool = AtomicBool::new(false);
/// Whether the log has said the cab's mark is drawn in this truck (once a truck: `truck_changed`): so whether the
/// camera system goes by it here, not by the tablet (which, a hookup on a dashboard set's toy spot, is drawn from
/// outside the cab too).
static CAB_MARK_SAID: AtomicBool = AtomicBool::new(false);
/// Whether the tablet stays blank in this truck (`westplay_shared::tablet_apart_file`: owner 2026-10-26, a hookup any
/// vehicle's set takes, kept from showing in those it mustn't), as the truck changes.
static TABLET_BLANK: AtomicBool = AtomicBool::new(false);
/// Whether the truck's own screen (not the tablet) has shown WestPlay since the truck changed: the tablet then stays
/// blank in it (owner 2026-10-27). Both showing, the page was laid out for one and then the other every frame (a
/// player's Scania S, its own screen and the tablet: 85 times a second, the page slowing and freezing).
static OWN_SCREEN_SEEN: AtomicBool = AtomicBool::new(false);
/// Whether the vehicle's own screen drawn since the vehicle changed is a bus's (`westplay_shared::bus_layout`): in a
/// bus the tablet takes WestPlay over from it once drawn (owner 2026-11-13: players find the buses' screens small).
static OWN_SCREEN_BUS: AtomicBool = AtomicBool::new(false);
/// Whether the tablet has taken WestPlay over in this bus: from then until the vehicle changes, the bus's own screen is
/// the game's again (held, so that looking away from the tablet doesn't hand WestPlay back to the bus's screen, the
/// page laid out for one and then the other).
static TABLET_TOOK_BUS: AtomicBool = AtomicBool::new(false);
/// The frame any screen of WestPlay's layouts (WestPlay's or not) was last drawn in, in this truck (0: none since the
/// truck changed).
static ANY_SCREEN_DRAWN: AtomicU64 = AtomicU64::new(0);
/// The frame the cab began being drawn with the electrics on and no such screen (0: it isn't).
static CAB_WITHOUT_SCREEN: AtomicU64 = AtomicU64::new(0);
/// How long the cab is drawn with the electrics on and no screen of WestPlay's layouts before its truck counts as
/// not WestPlay's (frames: a screen starts with the electrics in a frame or two).
const NO_SCREEN_FRAMES: u64 = 120;
/// How lately (frames) a screen of WestPlay's was drawn for the truck to still be WestPlay's when another is.
const SUPPORTED_LATELY: u64 = 30;

/// Unified compact table for all tracked SRV views (cabin screens, tablet, cab/parking marks, cluster overlays,
/// and cluster page-ID markers).
const MAX_KEPT_VIEWS: usize = 32;
static KEPT_ADDRS: [AtomicUsize; MAX_KEPT_VIEWS] = [const { AtomicUsize::new(0) }; MAX_KEPT_VIEWS];
/// Lightweight lock-free tag per kept slot so marks never acquire `KEPT`:
/// `0 = none`, `1 = CabMark`, `2 = ParkingMark`, `3 = Screen/Cluster`, `0x80 | page = ClusterPageMark(page)`.
static KEPT_TAGS: [AtomicU8; MAX_KEPT_VIEWS] = [const { AtomicU8::new(0) }; MAX_KEPT_VIEWS];
static KEPT_COUNT: AtomicUsize = AtomicUsize::new(0);
/// 128-bit 4-hash bloom filter over kept SRV addresses: keeps false-positive rate < 0.2% even with 20+ kept views.
static VIEW_BLOOM: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];

/// Direct-mapped negative cache of unrelated SRV pointers seen inside candidate render targets (zero COM calls
/// on repeat binds). Maintained by `on_view_created` and cleared only on device change / slot collision.
const NEG_SRV_SLOTS: usize = 1024;
static NEG_SRV_CACHE: [AtomicUsize; NEG_SRV_SLOTS] = [const { AtomicUsize::new(0) }; NEG_SRV_SLOTS];

/// Direct-mapped cache of `ID3D11RenderTargetView* -> (candidate << 63) | target_said`.
const RTV_CACHE_SLOTS: usize = 256;
static RTV_CACHE_KEY: [AtomicUsize; RTV_CACHE_SLOTS] = [const { AtomicUsize::new(0) }; RTV_CACHE_SLOTS];
static RTV_CACHE_VAL: [AtomicU64; RTV_CACHE_SLOTS] = [const { AtomicU64::new(0) }; RTV_CACHE_SLOTS];

/// Cached `tablet_apart*.txt` marks keyed by `(path, mtime)` to avoid repeated main-thread disk reads.
struct TabletApartCache {
    path: PathBuf,
    mtime: Option<SystemTime>,
    marks: Vec<u64>,
}
static TABLET_APART_CACHE: LazyLock<Mutex<Option<TabletApartCache>>> = LazyLock::new(|| Mutex::new(None));

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum KeptKind {
    Screen { layout: usize, height: u32 },
    CabMark,
    ParkingMark,
    Cluster { slot: usize, height: u32 },
    ClusterPageMark { page: u32 },
}

/// A view of a tracked texture, held (a reference of ours: its address can't be another's while kept), its texture
/// and its classified role.
struct KeptView {
    view: ID3D11ShaderResourceView,
    texture: ID3D11Texture2D,
    kind: KeptKind,
}

struct KeptViews(Vec<KeptView>);
// SAFETY: as `Shared`: used on the game's render thread (and `on_view_created`), through the mutex.
unsafe impl Send for KeptViews {}

static KEPT: LazyLock<Mutex<KeptViews>> = LazyLock::new(|| Mutex::new(KeptViews(Vec::new())));

fn kept_views() -> std::sync::MutexGuard<'static, KeptViews> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

#[inline]
fn view_bloom_bits(addr: usize) -> (u64, u64) {
    let x = (addr as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let y = (addr as u64).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    let lo = (1u64 << ((x >> 58) & 63)) | (1u64 << ((x >> 52) & 63));
    let hi = (1u64 << ((y >> 58) & 63)) | (1u64 << ((y >> 52) & 63));
    (lo, hi)
}

#[inline]
fn maybe_kept(addr: usize, b0: u64, b1: u64) -> bool {
    let (lo, hi) = view_bloom_bits(addr);
    (b0 & lo) == lo && (b1 & hi) == hi
}

#[inline]
fn kept_tag_for(kind: KeptKind) -> u8 {
    match kind {
        KeptKind::CabMark => 1,
        KeptKind::ParkingMark => 2,
        KeptKind::ClusterPageMark { page } => 0x80 | (page as u8),
        KeptKind::Screen { .. } | KeptKind::Cluster { .. } => 3,
    }
}

#[inline]
fn neg_srv_slot(addr: usize) -> usize {
    ((addr >> 4).wrapping_mul(0x9e37_79b9)) & (NEG_SRV_SLOTS - 1)
}

#[inline]
fn rtv_cache_slot(addr: usize) -> usize {
    ((addr >> 4).wrapping_mul(0x9e37_79b9)) & (RTV_CACHE_SLOTS - 1)
}

#[inline]
fn store_u32_if_changed(atom: &AtomicU32, value: u32) -> u32 {
    let prev = atom.load(Ordering::Relaxed);
    if prev != value {
        atom.store(value, Ordering::Release);
    }
    prev
}

#[inline]
fn store_bool_if_changed(atom: &AtomicBool, value: bool) -> bool {
    let prev = atom.load(Ordering::Relaxed);
    if prev != value {
        atom.store(value, Ordering::Release);
    }
    prev
}

/// Clears the SRV negative cache and RTV descriptor cache (called on D3D11 device change and every 300 frames).
pub fn invalidate_caches() {
    for slot in &NEG_SRV_CACHE {
        if slot.load(Ordering::Relaxed) != 0 {
            slot.store(0, Ordering::Relaxed);
        }
    }
    for key in &RTV_CACHE_KEY {
        if key.load(Ordering::Relaxed) != 0 {
            key.store(0, Ordering::Relaxed);
        }
    }
}

/// The render target last set ([`target_said`]: width, height and format; 0: none), for the log.
static CURRENT_TARGET: AtomicU64 = AtomicU64::new(0);
/// Whether the log has said a truck's screen was drawn into a target WestPlay doesn't look in (once a truck:
/// `truck_changed`).
static OTHER_TARGET_SAID: AtomicBool = AtomicBool::new(false);

/// A render target's width, height and format in one number, for [`CURRENT_TARGET`].
fn target_said(desc: &D3D11_TEXTURE2D_DESC) -> u64 {
    (desc.Width as u64 & 0xffff) << 32 | (desc.Height as u64 & 0xffff) << 16 | (desc.Format.0 as u64 & 0xffff)
}

/// Whether the truck's screen is one WestPlay shows on (see [`ON_SUPPORTED_TRUCK`]).
pub fn on_supported_truck() -> bool {
    ON_SUPPORTED_TRUCK.load(Ordering::Acquire)
}

/// Fast lock-free pre-check for `ps_set_shader_resources_hook` before entering `hooks::guarded`.
#[inline]
pub fn wants_srv_hook() -> bool {
    KEPT_COUNT.load(Ordering::Relaxed) != 0 || CURRENT_IS_CANDIDATE.load(Ordering::Relaxed)
}

/// Fast path when `OMSetRenderTargets*` binds no render target (`count == 0` or first RTV null).
#[inline]
pub fn clear_render_target() {
    if CURRENT_IS_CANDIDATE.load(Ordering::Relaxed) {
        CURRENT_IS_CANDIDATE.store(false, Ordering::Relaxed);
    }
    if CURRENT_TARGET.load(Ordering::Relaxed) != 0 {
        CURRENT_TARGET.store(0, Ordering::Relaxed);
    }
}

fn load_tablet_apart_marks() -> Option<Vec<u64>> {
    let file = westplay_shared::tablet_apart_file(crate::game_id());
    let path = crate::log::log_dir().parent()?.join(file);
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
    let mut cache = TABLET_APART_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = cache.as_ref()
        && entry.path == path
        && entry.mtime == mtime
    {
        return (!entry.marks.is_empty()).then(|| entry.marks.clone());
    }
    let marks = if mtime.is_some() {
        std::fs::read_to_string(&path).ok().map(|text| westplay_shared::read_marks(&text)).unwrap_or_default()
    } else {
        Vec::new()
    };
    let has = !marks.is_empty();
    *cache = Some(TabletApartCache { path, mtime, marks: marks.clone() });
    has.then_some(marks)
}

/// The player is in another truck (or the game told its truck again): whether WestPlay is on its screen is
/// known again only once the game draws a screen of WestPlay's in it. Until then, holding the interaction
/// key takes nothing from the game (a player's log, 2026-10-21: in a Mercedes Actros after a DAF 2021, the
/// key still took the mouse).
pub fn truck_changed(id: &str) {
    // The vehicles the tablet stays blank in, as setup last wrote them beside the mod (none: none). A truck with
    // no id (the game says one now and then while the player stays in theirs, as under TruckersMP, 2026-10-26)
    // leaves it as it was.
    if !id.is_empty() {
        let marks = load_tablet_apart_marks();
        let blank = marks.is_some_and(|marks| westplay_shared::vehicle_marked(id, &marks));
        if blank && !TABLET_BLANK.load(Ordering::Acquire) {
            log!("tablet: kept blank in this truck");
        }
        TABLET_BLANK.store(blank, Ordering::Release);
        // Another truck: its own screen not seen showing WestPlay yet, not known to be a bus's, the tablet not taken
        // over.
        OWN_SCREEN_SEEN.store(false, Ordering::Release);
        OWN_SCREEN_BUS.store(false, Ordering::Release);
        TABLET_TOOK_BUS.store(false, Ordering::Release);
    }
    SUPPORTED_DRAWN.store(0, Ordering::Release);
    UNSUPPORTED_SAID.store(false, Ordering::Release);
    CAB_MARK_SAID.store(false, Ordering::Release);
    OTHER_TARGET_SAID.store(false, Ordering::Release);
    ANY_SCREEN_DRAWN.store(0, Ordering::Release);
    CAB_WITHOUT_SCREEN.store(0, Ordering::Release);
    if let Some(bridge) = bridge::get() {
        bridge.plugin.truck_supported.store(0, Ordering::Release);
    }
    if ON_SUPPORTED_TRUCK.swap(false, Ordering::AcqRel) {
        log!("screen: another truck, WestPlay's screen not seen in it yet");
    }
    crate::cluster::truck_changed();
}

fn state() -> std::sync::MutexGuard<'static, Shared> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Lock-free fast path for `OMSetRenderTargets*`: returns `true` if `first_view` hit the RTV cache
/// so the hook can skip entering `hooks::guarded()`.
#[inline]
pub fn try_set_render_target_cached(first_view: *mut c_void) -> bool {
    let addr = first_view as usize;
    let slot = rtv_cache_slot(addr);
    if RTV_CACHE_KEY[slot].load(Ordering::Relaxed) != addr {
        return false;
    }
    let packed = RTV_CACHE_VAL[slot].load(Ordering::Relaxed);
    let candidate = (packed >> 63) != 0;
    let said = packed & ((1u64 << 48) - 1);
    if CURRENT_IS_CANDIDATE.load(Ordering::Relaxed) != candidate {
        CURRENT_IS_CANDIDATE.store(candidate, Ordering::Relaxed);
    }
    if CURRENT_TARGET.load(Ordering::Relaxed) != said {
        CURRENT_TARGET.store(said, Ordering::Relaxed);
    }
    true
}

/// Called at the start of `OMSetRenderTargets*` when `count` is in `1..=8` and `first_view` is non-null.
///
/// # Safety
/// From the `OMSetRenderTargets*` hooks, with a non-null live `ID3D11RenderTargetView*` on the game's render thread.
pub unsafe fn on_set_render_target(first_view: *mut c_void) {
    if try_set_render_target_cached(first_view) {
        return;
    }
    let addr = first_view as usize;
    let slot = rtv_cache_slot(addr);

    // SAFETY: `first_view` is a live `ID3D11RenderTargetView` on the game's render thread (caller's contract).
    let target = unsafe {
        ID3D11RenderTargetView::from_raw_borrowed(&first_view)
            .and_then(|view| view.GetResource().ok())
            .and_then(|res| res.cast::<ID3D11Texture2D>().ok())
            .map(|texture| {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                texture.GetDesc(&mut desc);
                desc
            })
    };
    let candidate = target.as_ref().is_some_and(is_screen_target);
    let said = target.as_ref().map_or(0, target_said);
    let packed = (u64::from(candidate) << 63) | (said & ((1u64 << 48) - 1));
    RTV_CACHE_VAL[slot].store(packed, Ordering::Relaxed);
    RTV_CACHE_KEY[slot].store(addr, Ordering::Relaxed);
    CURRENT_IS_CANDIDATE.store(candidate, Ordering::Relaxed);
    CURRENT_TARGET.store(said, Ordering::Relaxed);
}

/// Classifies a texture descriptor across all WestPlay tracked texture classes in a single check.
#[inline]
fn classify_texture(desc: &D3D11_TEXTURE2D_DESC) -> Option<KeptKind> {
    if (desc.Width != SCREEN_WIDTH && desc.Width != CLUSTER_WIDTH)
        || desc.MipLevels != 1
        || desc.ArraySize != 1
        || desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM_SRGB
    {
        return None;
    }
    if desc.Width == SCREEN_WIDTH {
        if desc.Height == CAB_MARK_HEIGHT {
            return Some(KeptKind::CabMark);
        }
        if desc.Height == PARKING_MARK_HEIGHT {
            return Some(KeptKind::ParkingMark);
        }
        screen_layout_for_texture(desc.Width, desc.Height)
            .map(|layout| KeptKind::Screen { layout, height: desc.Height })
    } else {
        if let Some(slot) = cluster_slot_for_texture(desc.Width, desc.Height) {
            return Some(KeptKind::Cluster { slot, height: desc.Height });
        }
        cluster_page_for_mark(desc.Width, desc.Height).map(|page| KeptKind::ClusterPageMark { page })
    }
}

/// Registers a tracked view in the unified compact kept-view table and clears any stale negative-cache entry.
fn register_kept_view(view: &ID3D11ShaderResourceView, texture: ID3D11Texture2D, kind: KeptKind) {
    let raw = view.as_raw() as usize;
    let neg_slot = neg_srv_slot(raw);
    if NEG_SRV_CACHE[neg_slot].load(Ordering::Relaxed) == raw {
        NEG_SRV_CACHE[neg_slot].store(0, Ordering::Relaxed);
    }

    let mut kept = kept_views();
    if kept.0.iter().any(|item| item.view.as_raw() as usize == raw) {
        return;
    }
    if kept.0.len() >= MAX_KEPT_VIEWS {
        log!("screen: more than {MAX_KEPT_VIEWS} tracked texture views at once, {kind:?} not kept");
        return;
    }
    let idx = kept.0.len();
    kept.0.push(KeptView { view: view.clone(), texture, kind });
    let (b0, b1) = view_bloom_bits(raw);
    KEPT_TAGS[idx].store(kept_tag_for(kind), Ordering::Release);
    KEPT_ADDRS[idx].store(raw, Ordering::Release);
    VIEW_BLOOM[0].fetch_or(b0, Ordering::Release);
    VIEW_BLOOM[1].fetch_or(b1, Ordering::Release);
    KEPT_COUNT.store(idx + 1, Ordering::Release);

    match kind {
        KeptKind::Screen { layout, .. } => {
            let id = screen_layouts()[layout].id;
            if id == TABLET {
                log!("tablet: its screen texture's view made ({} kept)", kept.0.len());
            } else {
                log!("screen: {id}'s texture view made ({} kept)", kept.0.len());
            }
        }
        KeptKind::Cluster { slot, .. } => {
            log!("cluster: slot {slot} texture view registered ({} kept)", kept.0.len());
        }
        KeptKind::ClusterPageMark { page } => {
            update_cluster_page_views(&kept.0);
            log!("cluster: page marker {page} view registered");
        }
        KeptKind::CabMark | KeptKind::ParkingMark => {}
    }
}

fn update_cluster_page_views(kept: &[KeptView]) {
    let mut mask = 0u8;
    for entry in kept {
        if let KeptKind::ClusterPageMark { page } = entry.kind
            && (1..=8).contains(&page)
        {
            mask |= 1 << (page - 1);
        }
    }
    if let Some(bridge) = bridge::get() {
        store_u32_if_changed(&bridge.plugin.cluster_page_views, mask.count_ones());
    }
}

/// Lock-free pre-filter for `PSSetShaderResources` run outside `hooks::guarded()` so >99.9% of
/// draw-call SRV binds exit with zero TLS access and zero `catch_unwind` overhead.
///
/// # Safety
/// `views` is non-null and readable for `count` pointers (`1..=128`).
#[inline]
pub unsafe fn needs_srv_guarded(count: u32, views: *const *mut c_void) -> bool {
    let kept_count = KEPT_COUNT.load(Ordering::Acquire);
    let candidate = CURRENT_IS_CANDIDATE.load(Ordering::Relaxed);
    if kept_count == 0 && !candidate {
        return false;
    }
    let b0 = VIEW_BLOOM[0].load(Ordering::Acquire);
    let b1 = VIEW_BLOOM[1].load(Ordering::Acquire);
    // SAFETY: caller guarantees `views` holds `count` readable pointers.
    let slice = unsafe { std::slice::from_raw_parts(views, count as usize) };
    for &bound in slice {
        if bound.is_null() {
            continue;
        }
        let addr = bound as usize;
        if kept_count != 0
            && maybe_kept(addr, b0, b1)
            && KEPT_ADDRS[..kept_count].iter().any(|a| a.load(Ordering::Relaxed) == addr)
        {
            return true;
        }
        if candidate && NEG_SRV_CACHE[neg_srv_slot(addr)].load(Ordering::Relaxed) != addr {
            return true;
        }
    }
    false
}

/// Called at the start of `PSSetShaderResources`, before the textures are bound. If the game is about
/// to draw any tracked texture (cabin screen, tablet, cluster overlay, or mark), handles it first.
///
/// # Safety
/// From the `PSSetShaderResources` hook, with the game's arguments (`views` non-null, `1..=128`), on its render thread.
pub unsafe fn on_set_shader_resources(context: *mut c_void, count: u32, views: *const *mut c_void) {
    // SAFETY: the game's own arguments to `PSSetShaderResources` (the caller's contract): `count` views
    // (`1..=128`), each a live view or null, and its live context.
    unsafe {
        if views.is_null() || count == 0 || count > 128 {
            return;
        }
        let kept_count = KEPT_COUNT.load(Ordering::Acquire);
        let b0 = VIEW_BLOOM[0].load(Ordering::Acquire);
        let b1 = VIEW_BLOOM[1].load(Ordering::Acquire);
        let candidate = CURRENT_IS_CANDIDATE.load(Ordering::Relaxed);
        if kept_count == 0 && !candidate {
            return;
        }
        let views = std::slice::from_raw_parts(views, count as usize);
        for &bound in views {
            if bound.is_null() {
                continue;
            }
            let addr = bound as usize;
            if kept_count != 0
                && maybe_kept(addr, b0, b1)
                && let Some(slot) = KEPT_ADDRS[..kept_count].iter().position(|a| a.load(Ordering::Relaxed) == addr)
            {
                let tag = KEPT_TAGS[slot].load(Ordering::Acquire);
                match tag {
                    1 => cab_drawn(),
                    2 => parking_drawn(),
                    t if t & 0x80 != 0 => crate::cluster::on_page_mark_drawn(u32::from(t & 0x7f)),
                    _ => handle_kept_view(context, bound),
                }
                continue;
            }
            if !candidate {
                continue;
            }
            // Candidate RT fallback for views created before hooks installed: skip known-unrelated SRVs with 0 COM calls.
            let neg_slot = neg_srv_slot(addr);
            if NEG_SRV_CACHE[neg_slot].load(Ordering::Relaxed) == addr {
                continue;
            }
            let Some(view) = ID3D11ShaderResourceView::from_raw_borrowed(&bound) else { continue };
            let Ok(resource) = view.GetResource() else {
                NEG_SRV_CACHE[neg_slot].store(addr, Ordering::Relaxed);
                continue;
            };
            let Ok(texture) = resource.cast::<ID3D11Texture2D>() else {
                NEG_SRV_CACHE[neg_slot].store(addr, Ordering::Relaxed);
                continue;
            };
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            match classify_texture(&desc) {
                Some(kind) => {
                    dispatch_kind(context, &texture, kind, false);
                    register_kept_view(view, texture, kind);
                }
                None => {
                    NEG_SRV_CACHE[neg_slot].store(addr, Ordering::Relaxed);
                }
            }
        }
    }
}

/// Whether a screen shows WestPlay itself: a layout WestPlay's in the truck (`supported`); the tablet not where it's
/// kept blank (`blank`: the vehicles set apart), nor once the truck's own screen has shown WestPlay (`own_seen`), but
/// in a bus (`bus`) it does, and the bus's own screen not once the tablet has taken over (`tablet_took`).
fn shows_here(tablet: bool, supported: bool, blank: bool, own_seen: bool, bus: bool, tablet_took: bool) -> bool {
    if tablet { supported && !blank && (!own_seen || bus) } else { supported && !(bus && tablet_took) }
}

/// Whether a screen of WestPlay's, last drawn in frame `drawn` (0: none since the truck changed), was drawn
/// lately at `frame`.
fn drawn_lately(drawn: u64, frame: u64) -> bool {
    drawn != 0 && frame.saturating_sub(drawn) <= SUPPORTED_LATELY
}

/// The game made a view (`view`) of `resource`: single `cast` + `GetDesc` classifies every WestPlay tracked
/// texture (cabin screens, tablet, cab/parking marks, cluster overlays, cluster page markers) and updates the
/// SRV negative cache for unrelated textures.
///
/// # Safety
/// From the `CreateShaderResourceView` hook, with the resource the game gave and the live view it just made.
pub unsafe fn on_view_created(resource: *mut c_void, view: *mut c_void) {
    // SAFETY: the game's own resource and the view the device just made of it (the caller's contract), both live
    // in this call; the view kept is a reference of ours.
    unsafe {
        let view_addr = view as usize;
        let neg_slot = neg_srv_slot(view_addr);
        let Some(resource) = ID3D11Resource::from_raw_borrowed(&resource) else { return };
        let Ok(texture) = resource.cast::<ID3D11Texture2D>() else {
            NEG_SRV_CACHE[neg_slot].store(view_addr, Ordering::Relaxed);
            return;
        };
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        let Some(kind) = classify_texture(&desc) else {
            NEG_SRV_CACHE[neg_slot].store(view_addr, Ordering::Relaxed);
            return;
        };
        let Some(view) = ID3D11ShaderResourceView::from_raw_borrowed(&view) else { return };
        register_kept_view(view, texture, kind);
    }
}

/// Dispatches a matched kept view after releasing `KEPT` so GPU copies and `OpenSharedResourceByName`
/// never stall `CreateShaderResourceView` on asset-streaming worker threads.
///
/// # Safety
/// As [`on_set_shader_resources`]: `context` is the game's live immediate context.
unsafe fn handle_kept_view(context: *mut c_void, bound: *mut c_void) {
    let matched = {
        let kept = kept_views();
        kept.0.iter().find(|k| k.view.as_raw() == bound).map(|entry| (entry.texture.clone(), entry.kind))
    };
    let Some((texture, kind)) = matched else { return };
    // SAFETY: `context` is the game's live context and `texture` is an owned clone kept alive for this call.
    unsafe { dispatch_kind(context, &texture, kind, true) };
}

/// # Safety
/// `context` is the game's live immediate context and `texture` is live on the render thread.
unsafe fn dispatch_kind(context: *mut c_void, texture: &ID3D11Texture2D, kind: KeptKind, from_kept: bool) {
    // SAFETY: caller guarantees live context and texture on the render thread.
    unsafe {
        match kind {
            KeptKind::Screen { layout, height } => {
                if from_kept
                    && layout != westplay_shared::tablet_layout()
                    && !CURRENT_IS_CANDIDATE.load(Ordering::Relaxed)
                    && !OTHER_TARGET_SAID.swap(true, Ordering::AcqRel)
                {
                    let target = CURRENT_TARGET.load(Ordering::Relaxed);
                    log!(
                        "screen: {} drawn into a {}x{} target (format {}), not a screen target's: refreshed by its view",
                        screen_layouts()[layout].id,
                        target >> 32,
                        (target >> 16) & 0xffff,
                        target & 0xffff
                    );
                }
                if let Some(ctx) = ID3D11DeviceContext::from_raw_borrowed(&context) {
                    refresh(ctx, texture, height, layout);
                }
            }
            KeptKind::CabMark => cab_drawn(),
            KeptKind::ParkingMark => parking_drawn(),
            KeptKind::Cluster { slot, height } => {
                if let Some(ctx) = ID3D11DeviceContext::from_raw_borrowed(&context) {
                    crate::cluster::refresh(ctx, texture, height, slot);
                }
            }
            KeptKind::ClusterPageMark { page } => crate::cluster::on_page_mark_drawn(page),
        }
    }
}

/// Lets go of the kept views the game holds no more (only ours left), compacting the address table and bloom mask.
fn release_views() {
    let mut kept = kept_views();
    let old_len = kept.0.len();
    if old_len == 0 {
        return;
    }
    kept.0.retain(|kept| {
        // SAFETY: our own reference to the view keeps it live: its count read by taking one more and giving it
        // back (IUnknown's first slots, as every COM object's).
        let others = unsafe {
            let raw = kept.view.as_raw();
            let vtable = *(raw as *const *const windows::core::IUnknown_Vtbl);
            ((*vtable).AddRef)(raw);
            ((*vtable).Release)(raw) > 1
        };
        if !others && let KeptKind::Screen { layout, .. } = kept.kind {
            let id = screen_layouts()[layout].id;
            if id == TABLET {
                log!("tablet: a view of its screen let go");
            } else {
                log!("screen: a view of {id}'s texture let go");
            }
        }
        others
    });
    let new_len = kept.0.len();
    if new_len != old_len {
        let mut b0 = 0u64;
        let mut b1 = 0u64;
        for (i, entry) in kept.0.iter().enumerate() {
            let addr = entry.view.as_raw() as usize;
            KEPT_TAGS[i].store(kept_tag_for(entry.kind), Ordering::Release);
            KEPT_ADDRS[i].store(addr, Ordering::Release);
            let (lo, hi) = view_bloom_bits(addr);
            b0 |= lo;
            b1 |= hi;
        }
        for i in new_len..old_len {
            KEPT_ADDRS[i].store(0, Ordering::Release);
            KEPT_TAGS[i].store(0, Ordering::Release);
        }
        KEPT_COUNT.store(new_len, Ordering::Release);
        VIEW_BLOOM[0].store(b0, Ordering::Release);
        VIEW_BLOOM[1].store(b1, Ordering::Release);
        update_cluster_page_views(&kept.0);
    }
}

/// # Safety
/// On the game's render thread, with its live context and a screen texture of its.
unsafe fn refresh(context: &ID3D11DeviceContext, texture: &ID3D11Texture2D, height: u32, layout: usize) {
    // SAFETY: the game's live context and screen texture (the caller's contract); copies stay within both
    // textures (whole frames, or the box of the screen's height).
    unsafe {
        let frame = FRAME.load(Ordering::Relaxed);
        let mut state = state();
        let state = &mut state.0;
        let index = match state.screens.iter().position(|s| s.texture.as_raw() == texture.as_raw()) {
            Some(index) => index,
            None => {
                let Ok(device) = texture.GetDevice() else { return };
                let id = screen_layouts()[layout].id;
                log!("screen texture loaded: {id} ({} in use)", state.screens.len() + 1);
                state.screens.push(ScreenTexture {
                    texture: texture.clone(),
                    device,
                    height,
                    version: 0,
                    last_used: frame,
                });
                state.screens.len() - 1
            }
        };
        state.screens[index].last_used = frame;

        let device_addr = state.screens[index].device.as_raw() as usize;
        if state.adopt_device(device_addr) {
            if state.device != 0 {
                log!("screens: on device {:#x}", state.device);
            }
            invalidate_caches();
        }

        let bridge = bridge::get();
        let tablet = layout == westplay_shared::tablet_layout();
        let supported = telemetry::layout_supported(layout);
        // A bus: its own screen's layout says so, the tablet beside it is told by that.
        let bus = if tablet {
            OWN_SCREEN_BUS.load(Ordering::Acquire)
        } else {
            let bus = westplay_shared::bus_layout(layout);
            if bus {
                store_bool_if_changed(&OWN_SCREEN_BUS, true);
            }
            bus
        };
        if supported && !tablet && !store_bool_if_changed(&OWN_SCREEN_SEEN, true) {
            let id = screen_layouts()[layout].id;
            if bus {
                log!("screen: {id} shows WestPlay in this bus, until a WestPlay tablet in it is drawn");
            } else {
                log!("screen: {id} shows WestPlay in this truck: the tablet kept blank in it");
            }
        }
        let tablet_took = TABLET_TOOK_BUS.load(Ordering::Acquire);
        let here = shows_here(
            tablet,
            supported,
            TABLET_BLANK.load(Ordering::Acquire),
            OWN_SCREEN_SEEN.load(Ordering::Acquire),
            bus,
            tablet_took,
        );
        if tablet && here && bus && !store_bool_if_changed(&TABLET_TOOK_BUS, true) {
            log!("tablet: shows WestPlay in this bus, the bus's own screen the game's again");
            // A parking camera the bus's screen showed is over WestPlay no more.
            if let Some(bridge) = bridge {
                bridge.plugin.parking_frame.store(0, Ordering::Release);
            }
        }
        // The bus's own screen, the tablet having taken over: the game's, and only telling that the cab is drawn.
        let given_up = !tablet && bus && tablet_took;
        let lately = drawn_lately(SUPPORTED_DRAWN.load(Ordering::Acquire), frame);
        if here {
            SUPPORTED_DRAWN.store(frame.max(1), Ordering::Release);
        }
        // WestPlay's truck while one of its screens was drawn lately (the tablet, beside the truck's own), and the bus
        // whose tablet took WestPlay over from its own screen.
        let supported = here || lately || given_up;
        let was = store_bool_if_changed(&ON_SUPPORTED_TRUCK, supported);
        ANY_SCREEN_DRAWN.store(frame.max(1), Ordering::Release);
        // Said for the app (the companion says a truck isn't WestPlay's): WestPlay's once a screen of WestPlay's has
        // been drawn in it at all (the tablet, left out as the player looks away from it, beside a truck's own screen
        // that isn't WestPlay's), until the truck changes.
        if let Some(bridge) = bridge {
            let ever = SUPPORTED_DRAWN.load(Ordering::Acquire) != 0;
            let said = if here || ever { TRUCK_SUPPORTED } else { TRUCK_UNSUPPORTED };
            store_u32_if_changed(&bridge.plugin.truck_supported, said);
        }
        // Said once a truck (or as it stops being WestPlay's): a truck first seen unsupported was said nothing
        // (a player's Actros MP4, 2026-10-24: the log never said why WestPlay didn't show).
        if !supported && (was || !store_bool_if_changed(&UNSUPPORTED_SAID, true)) {
            let truck = telemetry::truck_id();
            log!("screen: {} isn't WestPlay's in {truck}, the game's own shows", screen_layouts()[layout].id);
        }
        // Reverse in a vehicle with a native camera: clear only our texture so the game's parking display
        // shows through. The page keeps running and its previous screen returns when reverse ends.
        let enabled = here
            && !bridge::native_camera_active()
            && bridge.is_some_and(|b| b.host.screen_enabled.load(Ordering::Acquire) == 1);
        // Fallback render-pass sync when `Present` could not sync (e.g. wrapped/D3D12 swap chain): runs at most
        // once per game frame on the render thread using the exact D3D11 device & context that own this texture.
        if enabled
            && FALLBACK_SYNC_NEEDED.load(Ordering::Acquire)
            && FALLBACK_SYNC_FRAME.load(Ordering::Relaxed) != frame
            && let Some(bridge) = bridge
        {
            let host = &bridge.host;
            let cabin_gen = host.frame_generation.load(Ordering::Acquire);
            let cabin_seq = host.frame_seq.load(Ordering::Acquire);
            if cabin_gen != 0
                && (cabin_gen != LAST_SYNCED_GEN.load(Ordering::Relaxed)
                    || cabin_seq != LAST_SYNCED_SEQ.load(Ordering::Relaxed))
            {
                FALLBACK_SYNC_FRAME.store(frame, Ordering::Relaxed);
                state.frames.sync(&state.screens[index].device, context);
                let (g, s) = state.frames.synced_version();
                LAST_SYNCED_GEN.store(g, Ordering::Release);
                LAST_SYNCED_SEQ.store(s, Ordering::Release);
            }
        }
        let screen = &mut state.screens[index];
        let latest = if enabled { state.frames.latest() } else { None };
        let strip_max_rows = (screen_layouts().len().saturating_sub(1) as u32).max(16);
        match latest {
            Some((latest, version)) => {
                if screen.version != version {
                    copy_with_bottom_repeat(
                        context,
                        &screen.device,
                        &screen.texture,
                        latest,
                        SCREEN_WIDTH,
                        SCREEN_HEIGHT,
                        screen.height,
                        &mut state.copy_strip,
                        strip_max_rows,
                    );
                    screen.version = version;
                }
            }
            None => {
                if screen.version != TRANSPARENT {
                    if state.transparent.is_none() {
                        state.transparent = create_transparent(&screen.device, context);
                    }
                    if let Some(transparent) = &state.transparent {
                        let all = D3D11_BOX {
                            left: 0,
                            top: 0,
                            front: 0,
                            right: SCREEN_WIDTH,
                            bottom: screen.height,
                            back: 1,
                        };
                        context.CopySubresourceRegion(&screen.texture, 0, 0, 0, 0, transparent, 0, Some(&all));
                        screen.version = TRANSPARENT;
                    }
                }
            }
        }

        // The screen WestPlay is on, said for the app (not the truck's own beside the tablet, nor a bus's own screen
        // the tablet took over from: WestPlay stays laid out for the tablet as the player looks away from it).
        if let Some(bridge) = bridge {
            let plugin = &bridge.plugin;
            let on_it = (here || !lately) && !given_up;
            if on_it {
                let published = layout as u32 + 1;
                if store_u32_if_changed(&plugin.screen_layout, published) != published {
                    log!("screen layout: {}", screen_layouts()[layout].id);
                }
            }
            // The cab drawn, for the camera system: not by the tablet in a truck whose cab has its mark (the tablet
            // is drawn from outside the cab too, as a hookup on a set's toy spot); by a bus's own screen still, drawn
            // only from inside.
            if (on_it && !(tablet && CAB_MARK_SAID.load(Ordering::Acquire))) || given_up {
                plugin.screen_frame.store(plugin.heartbeat.load(Ordering::Relaxed), Ordering::Release);
            }
        }
    }
}

/// # Safety
/// The game's live device and immediate context, on its render thread.
unsafe fn create_transparent(device: &ID3D11Device, context: &ID3D11DeviceContext) -> Option<ID3D11Texture2D> {
    // SAFETY: created on `device` and cleared on the GPU with zero CPU heap allocation.
    unsafe {
        let height = ScreenLayout::texture_height(screen_layouts().len() - 1);
        let desc = D3D11_TEXTURE2D_DESC {
            Width: SCREEN_WIDTH,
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
            log!("cannot create transparent screen texture: {e}");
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
            log!("cannot create transparent screen RTV: {e}");
            return None;
        }
        if let Some(rtv) = rtv {
            context.ClearRenderTargetView(&rtv, &[0.0, 0.0, 0.0, 0.0]);
        }
        Some(tex)
    }
}

/// Synchronizes both cabin and cluster shared frame textures at the `Present` boundary so mid-frame draws never
/// acquire cross-process keyed mutexes or trigger implicit D3D11 flushes.
///
/// # Safety
/// `swapchain` is the game's live swap chain on its render thread inside `Present`.
pub unsafe fn sync_shared_frames(swapchain: *mut c_void) {
    if !bridge::host_alive() || swapchain.is_null() {
        return;
    }
    let Some(bridge) = bridge::get() else { return };
    let host = &bridge.host;
    let cabin_gen = host.frame_generation.load(Ordering::Acquire);
    let cabin_seq = host.frame_seq.load(Ordering::Acquire);
    let want_cabin = host.screen_enabled.load(Ordering::Acquire) == 1
        && !bridge::native_camera_active()
        && cabin_gen != 0
        && (cabin_gen != LAST_SYNCED_GEN.load(Ordering::Relaxed)
            || cabin_seq != LAST_SYNCED_SEQ.load(Ordering::Relaxed));
    let want_cluster = host.cluster_enabled.load(Ordering::Acquire) == 1
        && telemetry::electric_enabled()
        && crate::cluster::needs_sync(host);
    if !want_cabin && !want_cluster {
        return;
    }
    // SAFETY: `swapchain` is live for the duration of `Present` (caller's contract); `from_raw_borrowed` does not
    // alter its refcount.
    unsafe {
        let Some(sc) = IDXGISwapChain::from_raw_borrowed(&swapchain) else { return };
        let device = match sc.GetDevice::<ID3D11Device>() {
            Ok(device) => device,
            Err(e) => {
                if !SYNC_MISMATCH_LOGGED.swap(true, Ordering::AcqRel) {
                    log!("screens: swap chain device is not D3D11 ({e}); falling back to render-pass frame sync");
                }
                FALLBACK_SYNC_NEEDED.store(true, Ordering::Release);
                crate::cluster::enable_fallback_sync();
                return;
            }
        };
        let Ok(context) = device.GetImmediateContext() else { return };
        let device_addr = device.as_raw() as usize;
        if want_cabin {
            let mut guard = state();
            if !guard.0.screens.is_empty() {
                if guard.0.device == device_addr {
                    if FALLBACK_SYNC_NEEDED.load(Ordering::Relaxed) {
                        FALLBACK_SYNC_NEEDED.store(false, Ordering::Release);
                    }
                    guard.0.frames.sync(&device, &context);
                    let (g, s) = guard.0.frames.synced_version();
                    LAST_SYNCED_GEN.store(g, Ordering::Release);
                    LAST_SYNCED_SEQ.store(s, Ordering::Release);
                } else if guard.0.device != 0 {
                    if !SYNC_MISMATCH_LOGGED.swap(true, Ordering::AcqRel) {
                        log!(
                            "screens: swap chain device {device_addr:#x} differs from screen texture device {:#x}; \
                             falling back to render-pass frame sync",
                            guard.0.device
                        );
                    }
                    FALLBACK_SYNC_NEEDED.store(true, Ordering::Release);
                }
            }
        }
        if want_cluster {
            crate::cluster::sync_frame(&device, &context, device_addr);
        }
    }
}

/// The parking camera's mark drawn: the game's camera over WestPlay's screen, this frame, said for the app (whose
/// screen takes no clicks under it). Logged as it starts showing, after a while without. Not once the tablet has
/// taken WestPlay over in a bus: the camera shows on the bus's own screen then, not over WestPlay.
fn parking_drawn() {
    if TABLET_TOOK_BUS.load(Ordering::Acquire) {
        return;
    }
    let Some(bridge) = bridge::get() else { return };
    let plugin = &bridge.plugin;
    let frame = plugin.heartbeat.load(Ordering::Relaxed);
    let last = plugin.parking_frame.swap(frame, Ordering::AcqRel);
    if !westplay_shared::parking_camera_shown(last, frame) {
        log!("screen: the parking camera shown over WestPlay's screen");
    }
}

/// The cab's mark drawn into a dashboard's screen: the camera in the cab, this frame, said for the app.
fn cab_drawn() {
    let Some(bridge) = bridge::get() else { return };
    let plugin = &bridge.plugin;
    plugin.cab_frame.store(plugin.heartbeat.load(Ordering::Relaxed), Ordering::Release);
    if !store_bool_if_changed(&CAB_MARK_SAID, true) {
        log!("cab: the dashboard's mark drawn: the camera in the cab is told by it");
    }
    // A truck with no screen of WestPlay's layouts at all (a mod truck's own GPS screen): its cab drawn a while with
    // the electrics on (with them off, no screen is drawn in any truck) and no such screen, not WestPlay's.
    let frame = FRAME.load(Ordering::Relaxed);
    let electrics = telemetry::electric_enabled();
    // Never once a screen of WestPlay's has been drawn in this truck (its tablet, looked away from).
    if !electrics
        || SUPPORTED_DRAWN.load(Ordering::Acquire) != 0
        || drawn_lately(ANY_SCREEN_DRAWN.load(Ordering::Acquire), frame)
    {
        if CAB_WITHOUT_SCREEN.load(Ordering::Relaxed) != 0 {
            CAB_WITHOUT_SCREEN.store(0, Ordering::Release);
        }
        return;
    }
    let since = CAB_WITHOUT_SCREEN.load(Ordering::Acquire);
    if since == 0 {
        CAB_WITHOUT_SCREEN.store(frame.max(1), Ordering::Release);
    } else if frame.saturating_sub(since) > NO_SCREEN_FRAMES
        && store_u32_if_changed(&plugin.truck_supported, TRUCK_UNSUPPORTED) != TRUCK_UNSUPPORTED
    {
        log!("screen: no screen of WestPlay's layouts in this truck: not WestPlay's");
    }
}

/// Screen UI targets are small single-sample RGBA8 render targets that can also be sampled.
fn is_screen_target(desc: &D3D11_TEXTURE2D_DESC) -> bool {
    let rt_and_srv = (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32;
    desc.BindFlags & rt_and_srv == rt_and_srv
        && desc.ArraySize == 1
        && desc.SampleDesc.Count == 1
        && desc.Width <= 2048
        && desc.Height <= 2048
        && (desc.Format == DXGI_FORMAT_R8G8B8A8_UNORM_SRGB || desc.Format == DXGI_FORMAT_R8G8B8A8_UNORM)
}

/// Called once per presented game frame.
pub fn on_frame(frame: u64, game_shown: bool) {
    FRAME.store(frame, Ordering::Relaxed);
    crate::cluster::on_frame(frame, game_shown);
    if !frame.is_multiple_of(300) {
        return;
    }
    invalidate_caches();
    release_views();
    let mut state = state();
    let before = state.0.screens.len();
    state.0.screens.retain(|s| frame.saturating_sub(s.last_used) < STALE_AFTER_FRAMES);
    if state.0.screens.len() != before {
        log!("released {} unused screen textures, {} in use", before - state.0.screens.len(), state.0.screens.len());
        // None drawn for a while: not on WestPlay's screen any more, whatever truck this is.
        if state.0.screens.is_empty() {
            ON_SUPPORTED_TRUCK.store(false, Ordering::Release);
        }
    }
}

pub fn log_stats() {
    log!("screen textures in use: {}", state().0.screens.len());
}

/// Drops all held D3D11 COM references and resets view caches on plugin unload / `sdk reload`.
pub fn on_unload() {
    *state() = Shared(State::default());
    {
        let mut kept = kept_views();
        kept.0.clear();
        KEPT_COUNT.store(0, Ordering::Release);
        for addr in &KEPT_ADDRS {
            addr.store(0, Ordering::Relaxed);
        }
        for tag in &KEPT_TAGS {
            tag.store(0, Ordering::Relaxed);
        }
        VIEW_BLOOM[0].store(0, Ordering::Release);
        VIEW_BLOOM[1].store(0, Ordering::Release);
    }
    invalidate_caches();
    LAST_SYNCED_GEN.store(0, Ordering::Release);
    LAST_SYNCED_SEQ.store(0, Ordering::Release);
    FALLBACK_SYNC_NEEDED.store(false, Ordering::Release);
    FALLBACK_SYNC_FRAME.store(0, Ordering::Release);
    SYNC_MISMATCH_LOGGED.store(false, Ordering::Release);
    CURRENT_IS_CANDIDATE.store(false, Ordering::Release);
    CURRENT_TARGET.store(0, Ordering::Release);
    ON_SUPPORTED_TRUCK.store(false, Ordering::Release);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_truck_is_not_on_westplays_screen_until_one_is_drawn_in_it() {
        ON_SUPPORTED_TRUCK.store(true, Ordering::Release);
        truck_changed("scania.s_2016");
        assert!(!on_supported_truck());
        // Told again with nothing to clear: still not.
        truck_changed("scania.s_2016");
        assert!(!on_supported_truck());
    }

    #[test]
    fn the_tablet_keeps_the_truck_westplays_beside_its_own_screen() {
        // The tablet drawn in frame 100; the truck's own screen (not WestPlay's) in the same frame, the next, or
        // half a second on at 60 fps: the truck is still WestPlay's.
        for frame in [100, 101, 130] {
            assert!(drawn_lately(100, frame), "{frame}");
        }
        // No tablet for longer (the camera outside, the tablet taken off), or none since the truck changed.
        assert!(!drawn_lately(100, 131));
        assert!(!drawn_lately(0, 10));
        // Drawn after it in the same frame order: as lately as can be.
        assert!(drawn_lately(101, 100));
    }

    #[test]
    fn the_tablet_is_blank_once_the_trucks_own_screen_shows_westplay() {
        // A truck's own screen of WestPlay's shows it; one that isn't WestPlay's in the truck doesn't.
        assert!(shows_here(false, true, false, true, false, false));
        assert!(!shows_here(false, false, false, false, false, false));
        // The tablet shows it in a truck whose own screen hasn't (none of WestPlay's, or not seen yet)...
        assert!(shows_here(true, true, false, false, false, false));
        // ...but not once it has, nor in the vehicles it's kept blank in.
        assert!(!shows_here(true, true, false, true, false, false));
        assert!(!shows_here(true, true, true, false, false, false));
    }

    #[test]
    fn in_a_bus_the_tablet_takes_westplay_over_from_its_own_screen() {
        // The bus's own screen shows WestPlay until the tablet has taken over, then not.
        assert!(shows_here(false, true, false, true, true, false));
        assert!(!shows_here(false, true, false, true, true, true));
        // The tablet in a bus shows it though the bus's own screen has.
        assert!(shows_here(true, true, false, true, true, false));
        assert!(shows_here(true, true, false, true, true, true));
        // Not where it's kept blank, bus or not.
        assert!(!shows_here(true, true, true, true, true, false));
        // A truck's own screen keeps WestPlay whatever the tablet does.
        assert!(shows_here(false, true, false, true, false, true));
    }

    #[test]
    fn a_real_truck_change_forgets_the_own_screen_an_unnamed_one_doesnt() {
        OWN_SCREEN_SEEN.store(true, Ordering::Release);
        // TruckersMP's now-and-then truck with no id, the player still in theirs.
        truck_changed("");
        assert!(OWN_SCREEN_SEEN.load(Ordering::Acquire));
        truck_changed("scania.s_2016");
        assert!(!OWN_SCREEN_SEEN.load(Ordering::Acquire));
    }

    #[test]
    fn says_a_targets_size_and_format_in_one_number() {
        // The player's log's 2880 x 2160 sRGB target, read back as the log line does.
        let desc = D3D11_TEXTURE2D_DESC {
            Width: 2880,
            Height: 2160,
            Format: DXGI_FORMAT_R8G8B8A8_UNORM_SRGB,
            ..Default::default()
        };
        let said = target_said(&desc);
        assert_eq!((said >> 32, (said >> 16) & 0xffff, said & 0xffff), (2880, 2160, 29));
        assert!(!is_screen_target(&desc));
    }

    #[test]
    fn lets_the_old_devices_textures_go_when_the_game_has_a_new_device() {
        let mut state = State::default();
        assert!(state.adopt_device(0x1000));
        // The same device: kept.
        assert!(!state.adopt_device(0x1000));
        // A new one: everything made on the old one goes.
        state.frames = FrameSource::default();
        assert!(state.adopt_device(0x2000));
        assert_eq!(state.device, 0x2000);
        assert!(state.transparent.is_none());
        assert!(state.copy_strip.is_none());
    }

    #[test]
    fn on_unload_resets_caches_and_sync_state_for_sdk_reload() {
        LAST_SYNCED_GEN.store(7, Ordering::Release);
        LAST_SYNCED_SEQ.store(99, Ordering::Release);
        FALLBACK_SYNC_NEEDED.store(true, Ordering::Release);
        FALLBACK_SYNC_FRAME.store(42, Ordering::Release);
        SYNC_MISMATCH_LOGGED.store(true, Ordering::Release);
        CURRENT_IS_CANDIDATE.store(true, Ordering::Release);
        CURRENT_TARGET.store(0x1234, Ordering::Release);
        ON_SUPPORTED_TRUCK.store(true, Ordering::Release);
        VIEW_BLOOM[0].store(0xdead_beef, Ordering::Release);
        KEPT_COUNT.store(2, Ordering::Release);

        on_unload();

        assert_eq!(LAST_SYNCED_GEN.load(Ordering::Acquire), 0);
        assert_eq!(LAST_SYNCED_SEQ.load(Ordering::Acquire), 0);
        assert!(!FALLBACK_SYNC_NEEDED.load(Ordering::Acquire));
        assert_eq!(FALLBACK_SYNC_FRAME.load(Ordering::Acquire), 0);
        assert!(!SYNC_MISMATCH_LOGGED.load(Ordering::Acquire));
        assert!(!CURRENT_IS_CANDIDATE.load(Ordering::Acquire));
        assert_eq!(CURRENT_TARGET.load(Ordering::Acquire), 0);
        assert!(!ON_SUPPORTED_TRUCK.load(Ordering::Acquire));
        assert_eq!(VIEW_BLOOM[0].load(Ordering::Acquire), 0);
        assert_eq!(KEPT_COUNT.load(Ordering::Acquire), 0);
    }
}
