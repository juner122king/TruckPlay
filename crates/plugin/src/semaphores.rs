//! Traffic light semaphores around the truck: states and countdown timers read from game memory
//! by hooking `traffic_semaphore_actor_t` update.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use crate::mem::{ReadableRegionCache, heading_from_quat, insert_nearest};
use crate::navigation::Image;
use crate::{bridge, hooks, log};
use westplay_shared::{
    SEMAPHORE_KIND_LEFT_TURN, SEMAPHORE_KIND_RIGHT_TURN, SEMAPHORE_KIND_STANDARD, SEMAPHORES_MAX, Semaphore,
    SemaphoresBlock,
};

/// The start of `traffic_semaphore_actor_t` update state:
/// `push rbx; sub rsp, 20h; mov rax, [rcx+100h]; mov rbx, rcx; test rax, rax; je short; movsxd rdx, dword ptr [rax+70h]; mov [rsp+30h], rdi; movzx edi, byte ptr [rcx+108h]; cmp edx, 20h`
const SEMAPHORE_UPDATE: [Option<u8>; 40] = [
    Some(0x40),
    Some(0x53), // push rbx
    Some(0x48),
    Some(0x83),
    Some(0xec),
    Some(0x20), // sub rsp, 20h
    Some(0x48),
    Some(0x8b),
    Some(0x81),
    Some(0x00),
    Some(0x01),
    Some(0x00),
    Some(0x00), // mov rax, [rcx+100h]
    Some(0x48),
    Some(0x8b),
    Some(0xd9), // mov rbx, rcx
    Some(0x48),
    Some(0x85),
    Some(0xc0), // test rax, rax
    Some(0x74),
    None, // je short
    Some(0x48),
    Some(0x63),
    Some(0x50),
    Some(0x70), // movsxd rdx, dword ptr [rax+70h]
    Some(0x48),
    Some(0x89),
    Some(0x7c),
    Some(0x24),
    Some(0x30), // mov [rsp+30h], rdi
    Some(0x0f),
    Some(0xb6),
    Some(0xb9),
    Some(0x08),
    Some(0x01),
    Some(0x00),
    Some(0x00), // movzx edi, byte ptr [rcx+108h]
    Some(0x83),
    Some(0xfa),
    Some(0x20), // cmp edx, 20h
];

/// Dynamic actor sectors in Prism3D use 512.0m grid tiles.
const SECTOR_TILE_SIZE: f64 = 512.0;

type UpdateFn = unsafe extern "system" fn(*mut u8);
static ORIG_UPDATE: AtomicUsize = AtomicUsize::new(0);
static FRAME_COUNT: AtomicU64 = AtomicU64::new(0);
static PREV_PUBLISHED_COUNT: AtomicUsize = AtomicUsize::new(0);

struct TrackedSemaphore {
    model_ptr: usize,
    ctrl_ptr: usize,
    class: ModelClass,
    semaphore: Semaphore,
    last_frame: u64,
}

struct TrackedState {
    actors: HashMap<usize, TrackedSemaphore>,
    mem_frame: u64,
    mem: ReadableRegionCache,
}

impl Default for TrackedState {
    fn default() -> Self {
        Self { actors: HashMap::new(), mem_frame: u64::MAX, mem: ReadableRegionCache::new() }
    }
}

static TRACKED: LazyLock<Mutex<TrackedState>> = LazyLock::new(|| Mutex::new(TrackedState::default()));

const ACTOR_READ_LEN: usize = 0x109;
const CTRL_READ_LEN: usize = 0xbc;
const MODEL_DESC_READ_LEN: usize = 0x40;

static HOST_ALIVE_CACHE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

unsafe extern "system" fn detour_update(actor: *mut u8) {
    let original = ORIG_UPDATE.load(Ordering::Acquire);
    if original != 0 {
        // SAFETY: original function trampoline
        unsafe {
            let orig_fn: UpdateFn = std::mem::transmute(original);
            orig_fn(actor);
        }
    }
    // Check frame cadence and per-frame cached host liveness before touching GetTickCount64 or shared memory.
    let frame = FRAME_COUNT.load(Ordering::Relaxed);
    if (frame > 0 && !frame.is_multiple_of(4)) || !HOST_ALIVE_CACHE.load(Ordering::Relaxed) {
        return;
    }
    hooks::guarded(|| {
        // SAFETY: actor pointer was passed directly by the game engine
        unsafe { record_actor(actor, frame) };
    });
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ModelClass {
    Ignore,
    Standard,
    LeftTurn,
    RightTurn,
}

/// Classifies a `tr_semaphore_model_u::model_desc` path (already lowercased ASCII).
fn classify_model_desc(desc_lower: &str) -> ModelClass {
    const IGNORE_PATTERNS: &[&str] = &[
        "/mover/train/",
        "/sign/train/",
        "/level_crossing/",
        "/barrier/",
        "/tollgate/",
        "/gates/",
        "gate_bar",
        "gate_slide",
        "gate_rotate",
        "drawbridge",
        "swingbridge",
        "toll_semaphore",
        "toll_gate",
        "border_gate",
        "bridge_anim",
    ];
    if IGNORE_PATTERNS.iter().any(|p| desc_lower.contains(p)) {
        return ModelClass::Ignore;
    }

    // Protected left-turn signals in ATS / ETS2 (explicitly avoids roadside-mount standard poles like
    // ETS2 `city_left_*`, `duo_left_*` and ATS left-cantilever through signals `us_left_light*`).
    const LEFT_TURN_PATTERNS: &[&str] = &[
        "us_left_turn",
        "us_left_single",
        "us_cross_triple_turn",
        "us_cross_left_column",
        "left_turn",
        "turn_left",
        "arrow_left",
    ];
    if LEFT_TURN_PATTERNS.iter().any(|p| desc_lower.contains(p)) {
        return ModelClass::LeftTurn;
    }

    // Protected right-turn arrow signals (explicitly avoids standard right-side mounted poles like
    // `us_right_light*`, `city_right_*`, `duo_right_*`).
    const RIGHT_TURN_PATTERNS: &[&str] =
        &["us_right_turn", "us_right_single", "right_turn", "turn_right", "arrow_right"];
    if RIGHT_TURN_PATTERNS.iter().any(|p| desc_lower.contains(p)) {
        return ModelClass::RightTurn;
    }

    ModelClass::Standard
}

/// Reads `[model_ptr + 0x38]` (`tr_semaphore_model_u::model_desc`, a `prism::string_t` holding a C string
/// pointer) and classifies the semaphore model without heap allocations.
///
/// # Safety
/// `model_ptr` must be `0` or a pointer read from `actor + 0xc0`.
unsafe fn classify_model_ptr(model_ptr: usize, mem: &mut ReadableRegionCache) -> ModelClass {
    if !mem.is_readable(model_ptr, 8, MODEL_DESC_READ_LEN) {
        return ModelClass::Standard;
    }
    // SAFETY: `model_ptr` readable span verified via `ReadableRegionCache` above.
    let str_ptr = unsafe { ((model_ptr as *const u8).add(0x38) as *const usize).read_unaligned() };
    if !mem.is_readable(str_ptr, 1, 1) {
        return ModelClass::Standard;
    }
    let bytes = str_ptr as *const u8;
    let mut buf = [0u8; 160];
    let mut len = 0usize;
    while len < buf.len() {
        if !mem.is_readable(str_ptr + len, 1, 1) {
            return ModelClass::Standard;
        }
        // SAFETY: byte at `str_ptr + len` verified readable via `ReadableRegionCache`.
        let b = unsafe { *bytes.add(len) };
        if b == 0 {
            break;
        }
        if !b.is_ascii() {
            return ModelClass::Standard;
        }
        buf[len] = b.to_ascii_lowercase();
        len += 1;
    }
    if len == 0 {
        return ModelClass::Standard;
    }
    match std::str::from_utf8(&buf[..len]) {
        Ok(desc) => classify_model_desc(desc),
        Err(_) => ModelClass::Standard,
    }
}

/// Reads `(duration, countdown)` from the intersection controller at `ctrl_ptr`.
///
/// # Safety
/// `ctrl_ptr` must be a validated live semaphore controller pointer.
#[inline]
unsafe fn read_controller_timing(ctrl_ptr: usize) -> (f32, f32) {
    // Verified from Prism3D controller update (`phase_table = [8, 1, 2, 4]`):
    //   +0x80 = phase 8 (Green), +0x88 = phase 1 (Yellow), +0x90 = phase 2 (Red), +0x98 = phase 4 (Red+Amber).
    // SAFETY: `ctrl_ptr` was validated by the caller as a live controller object.
    unsafe {
        let ctrl = ctrl_ptr as *const u8;
        let cd_raw = (ctrl.add(0xb8) as *const f32).read_unaligned();
        let cd = if cd_raw.is_finite() && (0.0..=600.0).contains(&cd_raw) { cd_raw } else { 0.0 };

        let phase = (ctrl.add(0x70) as *const u32).read_unaligned();
        let dur = match phase {
            8 => ((ctrl.add(0x80) as *const u64).read_unaligned() as f32) / 1_000_000.0,
            1 => ((ctrl.add(0x88) as *const u64).read_unaligned() as f32) / 1_000_000.0,
            2 => ((ctrl.add(0x90) as *const u64).read_unaligned() as f32) / 1_000_000.0,
            4 => ((ctrl.add(0x98) as *const u64).read_unaligned() as f32) / 1_000_000.0,
            _ => cd,
        };
        let dur = if dur.is_finite() && dur > 0.0 && dur <= 600.0 { dur } else { cd };
        (dur, cd)
    }
}

/// Reads world `(x, y, z)` and validates that the actor isn't an unspawned template at world origin.
///
/// # Safety
/// `actor` must point to a live `traffic_semaphore_actor_t`.
#[inline]
unsafe fn read_actor_pos(actor: *mut u8) -> Option<(f64, f64, f64)> {
    // SAFETY: reads fixed placement coordinates within `traffic_semaphore_actor_t` (`+0x28..+0x38`).
    unsafe {
        let xo = (actor.add(0x28) as *const f32).read_unaligned();
        let yo = (actor.add(0x2c) as *const f32).read_unaligned();
        let zo = (actor.add(0x30) as *const f32).read_unaligned();
        let sx = (actor.add(0x34) as *const i16).read_unaligned();
        let sz = (actor.add(0x36) as *const i16).read_unaligned();
        if !xo.is_finite() || !zo.is_finite() {
            return None;
        }
        // Ignore unspawned prototype templates at world origin (sector 0, 0 with tiny offsets).
        if sx == 0 && sz == 0 && xo.abs() < 10.0 && zo.abs() < 10.0 {
            return None;
        }
        Some((sx as f64 * SECTOR_TILE_SIZE + xo as f64, yo as f64, sz as f64 * SECTOR_TILE_SIZE + zo as f64))
    }
}

#[inline]
fn same_actor_identity(tracked: &TrackedSemaphore, model_ptr: usize, ctrl_ptr: usize) -> bool {
    tracked.model_ptr == model_ptr && tracked.ctrl_ptr == ctrl_ptr
}

/// Reads the actor fields directly from game memory, reusing cached `(model_ptr, ModelClass)` and static pose
/// for already-tracked actors.
///
/// # Safety
/// `actor` must point to a live `traffic_semaphore_actor_t` instance.
unsafe fn record_actor(actor: *mut u8, frame: u64) {
    if actor.is_null() {
        return;
    }
    let key = actor as usize;

    let log_new: Option<Semaphore> = {
        let mut guard = TRACKED.lock().unwrap_or_else(|e| e.into_inner());
        if guard.mem_frame != frame {
            guard.mem.clear();
            guard.mem_frame = frame;
        }
        if !guard.mem.is_readable(key, 8, ACTOR_READ_LEN) {
            return;
        }
        // SAFETY: `actor` readable span `0..0x109` verified via `ReadableRegionCache`.
        let state = unsafe { *actor.add(0x108) };
        // State byte at +0x108: 0 = Yellow, 1 = Red, 2 = Red+Amber, 3 = Green, 4 = Off
        if state > 4 {
            return;
        }

        // Only intersection traffic lights have a live controller at +0x100; standalone actors without a controller
        // are animated gates / barriers (`gate_bar`, toll barriers, etc.).
        // SAFETY: `actor` readable span verified above; reads controller pointer at `+0x100`.
        let ctrl_ptr = unsafe { (actor.add(0x100) as *const usize).read_unaligned() };
        if !guard.mem.is_readable(ctrl_ptr, 8, CTRL_READ_LEN) {
            return;
        }

        // SAFETY: `actor` readable span verified above; reads model descriptor pointer at `+0xc0`.
        let model_ptr = unsafe { (actor.add(0xc0) as *const usize).read_unaligned() };

        let TrackedState { actors, mem, .. } = &mut *guard;
        // Key validity checks BOTH `model_ptr` AND `ctrl_ptr` so sector-unload address reuse of an actor slot
        // with the same shared model template never retains the old intersection's world pose.
        match actors.entry(key) {
            Entry::Occupied(mut occupied) if same_actor_identity(occupied.get(), model_ptr, ctrl_ptr) => {
                let item = occupied.get_mut();
                item.last_frame = frame;
                if item.class == ModelClass::Ignore {
                    return;
                }
                // SAFETY: `ctrl_ptr` readable span verified above.
                let (duration, countdown) = unsafe { read_controller_timing(ctrl_ptr) };
                item.semaphore.state = state;
                item.semaphore.countdown = countdown;
                item.semaphore.duration = duration;
                None
            }
            entry => {
                // SAFETY: `model_ptr` was read from `actor + 0xc0` and checked via `mem`.
                let class = unsafe { classify_model_ptr(model_ptr, mem) };
                if class == ModelClass::Ignore {
                    let ignored = TrackedSemaphore {
                        model_ptr,
                        ctrl_ptr,
                        class,
                        semaphore: Semaphore::default(),
                        last_frame: frame,
                    };
                    match entry {
                        Entry::Occupied(mut occ) => {
                            *occ.get_mut() = ignored;
                        }
                        Entry::Vacant(vac) => {
                            vac.insert(ignored);
                        }
                    }
                    return;
                }
                // SAFETY: `actor` readable span verified above.
                let Some((world_x, world_y, world_z)) = (unsafe { read_actor_pos(actor) }) else {
                    return;
                };
                // Orientation quaternion (w, x, y, z) at +0x38..+0x48
                // SAFETY: reads quaternion fields within verified `actor` span (`+0x38..+0x48`).
                let (rw, rx, ry, rz) = unsafe {
                    (
                        (actor.add(0x38) as *const f32).read_unaligned(),
                        (actor.add(0x3c) as *const f32).read_unaligned(),
                        (actor.add(0x40) as *const f32).read_unaligned(),
                        (actor.add(0x44) as *const f32).read_unaligned(),
                    )
                };
                let heading = heading_from_quat(rw, rx, ry, rz);
                // SAFETY: `ctrl_ptr` readable span verified above.
                let (duration, countdown) = unsafe { read_controller_timing(ctrl_ptr) };
                let kind = match class {
                    ModelClass::LeftTurn => SEMAPHORE_KIND_LEFT_TURN,
                    ModelClass::RightTurn => SEMAPHORE_KIND_RIGHT_TURN,
                    ModelClass::Standard | ModelClass::Ignore => SEMAPHORE_KIND_STANDARD,
                };
                let sem = Semaphore { x: world_x, y: world_y, z: world_z, heading, state, kind, countdown, duration };
                let tracked_item = TrackedSemaphore { model_ptr, ctrl_ptr, class, semaphore: sem, last_frame: frame };
                let is_new = match entry {
                    Entry::Occupied(mut occ) => {
                        *occ.get_mut() = tracked_item;
                        false
                    }
                    Entry::Vacant(vac) => {
                        vac.insert(tracked_item);
                        true
                    }
                };
                (is_new && state <= 3).then_some(sem)
            }
        }
    };

    if let Some(sem) = log_new {
        log!(
            "semaphores: tracked active actor {actor:p} state={} kind={} dur={:.1} cd={:.1} hdg={:.2} pos=({:.0}, {:.0})",
            sem.state,
            sem.kind,
            sem.duration,
            sem.countdown,
            sem.heading,
            sem.x,
            sem.z
        );
    }
}

/// Publishes active semaphores around the truck to the bridge shared memory.
pub fn publish(truck_x: f64, truck_z: f64) {
    let Some(bridge) = bridge::get() else {
        if HOST_ALIVE_CACHE.load(Ordering::Relaxed) {
            HOST_ALIVE_CACHE.store(false, Ordering::Relaxed);
        }
        return;
    };
    let alive = bridge::host_alive();
    if HOST_ALIVE_CACHE.load(Ordering::Relaxed) != alive {
        HOST_ALIVE_CACHE.store(alive, Ordering::Relaxed);
    }
    if !alive {
        if PREV_PUBLISHED_COUNT.load(Ordering::Relaxed) != 0 {
            let frame = FRAME_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
            let empty = SemaphoresBlock { frame, count: 0, semaphores: [Semaphore::default(); SEMAPHORES_MAX] };
            bridge.plugin.semaphores.write_active(&empty);
            PREV_PUBLISHED_COUNT.store(0, Ordering::Relaxed);
        }
        return;
    }

    // Align publishing cadence with `detour_update`'s 4-frame sampling tick (`prev_frame % 4 == 0` is the exact
    // frame `detour_update` just sampled).
    let prev_frame = FRAME_COUNT.fetch_add(1, Ordering::Relaxed);
    if !prev_frame.is_multiple_of(4) {
        return;
    }
    let frame = prev_frame + 1;

    // Keep the top `SEMAPHORES_MAX` nearest active semaphores within 600m using a fixed stack buffer
    // (zero per-frame heap allocations).
    const MAX_DISTANCE_SQ: f64 = 600.0 * 600.0;
    let mut nearest = [(f64::INFINITY, Semaphore::default()); SEMAPHORES_MAX];
    let mut count = 0usize;
    {
        let mut tracked = TRACKED.lock().unwrap_or_else(|e| e.into_inner());

        // Prune stale actors every 60 frames (~1 second; 60 is a multiple of 4).
        if prev_frame.is_multiple_of(60) {
            tracked.actors.retain(|_, item| frame.saturating_sub(item.last_frame) <= 180);
        }

        for item in tracked.actors.values() {
            // Only publish valid operational intersection signals (0..3: yellow, red, red+amber, green)
            if item.class == ModelClass::Ignore || item.semaphore.state > 3 {
                continue;
            }
            let dx = item.semaphore.x - truck_x;
            let dz = item.semaphore.z - truck_z;
            let dist_sq = dx * dx + dz * dz;
            if dist_sq > MAX_DISTANCE_SQ {
                continue;
            }
            insert_nearest(dist_sq, item.semaphore, &mut nearest, &mut count);
        }
    }

    static LAST_LOGGED_COUNT: AtomicUsize = AtomicUsize::new(usize::MAX);
    if LAST_LOGGED_COUNT.load(Ordering::Relaxed) != count {
        let prev = LAST_LOGGED_COUNT.swap(count, Ordering::Relaxed);
        if prev != count {
            log!("semaphores: publishing {count} traffic lights around truck ({truck_x:.0}, {truck_z:.0})");
        }
    }

    if count == 0 && PREV_PUBLISHED_COUNT.load(Ordering::Relaxed) == 0 {
        return;
    }
    PREV_PUBLISHED_COUNT.store(count, Ordering::Relaxed);

    let mut block = SemaphoresBlock { frame, count: count as u32, semaphores: [Semaphore::default(); SEMAPHORES_MAX] };
    for (i, (_, sem)) in nearest.iter().take(count).enumerate() {
        block.semaphores[i] = *sem;
    }

    bridge.plugin.semaphores.write_active(&block);
}

/// Finds the `traffic_semaphore_actor_t` update function and installs the MinHook hook.
///
/// # Safety
/// Called in the game's process during plugin initialization.
pub unsafe fn install() -> Result<(), String> {
    let image = Image::current_exe().ok_or_else(|| "Image::current_exe failed".to_string())?;

    let target = image
        .unique_masked(&SEMAPHORE_UPDATE)
        .ok_or_else(|| "semaphores: update function pattern not found or not unique".to_string())?;

    // SAFETY: target is valid function, detour matches signature
    unsafe {
        hooks::hook(target, detour_update as *mut c_void, &ORIG_UPDATE, "traffic_semaphore_update")?;
    }
    log!("semaphores: hooked traffic_semaphore_update at {target:#x}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{ModelClass, Semaphore, TrackedSemaphore, classify_model_desc, heading_from_quat, same_actor_identity};

    #[test]
    fn actor_address_reuse_invalidates_cached_pose_on_model_or_controller_change() {
        let tracked = TrackedSemaphore {
            model_ptr: 0x1000,
            ctrl_ptr: 0x2000,
            class: ModelClass::Standard,
            semaphore: Semaphore::default(),
            last_frame: 100,
        };
        assert!(same_actor_identity(&tracked, 0x1000, 0x2000));
        // Same shared model template reused at a different intersection controller -> must re-read world pose.
        assert!(!same_actor_identity(&tracked, 0x1000, 0x3000));
        // Same address reused with a different model descriptor -> must reclassify & re-read pose.
        assert!(!same_actor_identity(&tracked, 0x1800, 0x2000));
    }

    #[test]
    fn classifies_ats_left_turn_and_standard_and_barrier_models() {
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_left_turn.pmd"), ModelClass::LeftTurn);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_left_turn_short.pmd"), ModelClass::LeftTurn);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_left_single_only.pmd"), ModelClass::LeftTurn);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_cross_triple_turn.pmd"), ModelClass::LeftTurn);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_cross_left_column.pmd"), ModelClass::LeftTurn);
        assert_eq!(classify_model_desc("/model/traffic_light/city_arrow_left_de.pmd"), ModelClass::LeftTurn);

        // Protected right-turn arrow models
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_right_turn.pmd"), ModelClass::RightTurn);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_right_single_only.pmd"), ModelClass::RightTurn);
        assert_eq!(classify_model_desc("/model/traffic_light/city_arrow_right_de.pmd"), ModelClass::RightTurn);
        assert_eq!(classify_model_desc("/model/traffic_light/turn_right_signal.pmd"), ModelClass::RightTurn);

        // Standard ATS and ETS2 poles (including `us_left_light*` / `us_right_light*` cantilever through lights and ETS2 side-mounted poles)
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_left_light.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_left_light_var1_ca.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_right_light.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/sign/traffic_light/us_cross_double_short.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/traffic_light/city_left_lv.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/traffic_light/city_right_de.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/traffic_light/duo_left_fi.pmd"), ModelClass::Standard);
        assert_eq!(classify_model_desc("/model/traffic_light/duo_right_fi.pmd"), ModelClass::Standard);

        // Non-intersection barriers, railroad crossings, toll gates, drawbridges
        assert_eq!(classify_model_desc("/model/mover/train/rr_level1_left_2lines.pmd"), ModelClass::Ignore);
        assert_eq!(classify_model_desc("/asset/props/road/gate_bar_01_mov.pmd"), ModelClass::Ignore);
        assert_eq!(classify_model_desc("/prefab/level_crossing/level_left_anim_de.pmd"), ModelClass::Ignore);
        assert_eq!(classify_model_desc("/model2/barrier/animated/toll_gate_fr.pmd"), ModelClass::Ignore);
        assert_eq!(classify_model_desc("/prefab2/bridge/drawbridge_zijkanaalbrug_02_lux.pmd"), ModelClass::Ignore);
    }

    #[test]
    fn converts_y_axis_quaternions_to_prism_heading_turns() {
        for turns in [0.0f32, 0.25, 0.5, 0.75, 0.125, 0.875] {
            let half = turns * std::f32::consts::PI;
            let h = heading_from_quat(half.cos(), 0.0, half.sin(), 0.0);
            let diff = ((h - turns + 0.5).rem_euclid(1.0) - 0.5).abs();
            assert!(diff < 1e-5, "turns={turns}, got={h}");
        }
    }
}
