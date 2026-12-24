//! Nearby single-player AI, convoy, and parked traffic vehicle reader for Tesla-style 3D Driver Assist.
//!
//! Scans the running game executable for Prism3D's `game_traffic_u` singleton pointer using the verified Windows
//! pattern and struct layout from `ETS2LA/plugin` (MIT license, ETS2/ATS 1.60–1.62). Every pointer dereference is
//! bounds-checked and wrapped in [`crate::hooks::guarded`]; if a future game update changes the binary signature or
//! offsets, traffic reading degrades cleanly to 0 vehicles without impacting the game or cluster.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use crate::mem::{ReadableRegionCache, heading_from_quat, insert_nearest};
use crate::navigation::Image;
use crate::{bridge, hooks, log};
use westplay_shared::cluster::{
    TRAFFIC_FLAG_BRAKING, TRAFFIC_FLAG_PARKED, TRAFFIC_FLAG_TRAILER, TRAFFIC_KIND_BUS, TRAFFIC_KIND_CAR,
    TRAFFIC_KIND_PARKED_CAR, TRAFFIC_KIND_PARKED_TRAILER, TRAFFIC_KIND_PARKED_TRUCK, TRAFFIC_KIND_TRAILER,
    TRAFFIC_KIND_TRUCK, TRAFFIC_KIND_VAN, TRAFFIC_MAX, TrafficBlock, TrafficVehicle,
};

/// Pattern for `game_traffic_u` singleton pointer load (`mov rbx, rcx; mov rcx, [rip+X]; test rcx, rcx; je short;
/// mov rax, [rbx+...]; test rax, rax`), RIP-relative displacement at +6.
const GAME_TRAFFIC_PATTERN: &[Option<u8>] = &[
    Some(0x48),
    Some(0x8b),
    Some(0xd9),
    Some(0x48),
    Some(0x8b),
    Some(0x0d),
    None,
    None,
    None,
    None,
    Some(0x48),
    Some(0x85),
    Some(0xc9),
    Some(0x74),
    None,
    Some(0x48),
    Some(0x8b),
    Some(0x83),
    None,
    None,
    None,
    None,
    Some(0x48),
    Some(0x85),
    Some(0xc0),
];

/// Win64 `game_traffic_u` (`traffic_u`) field offsets (ETS2/ATS 1.60–1.62).
const OFF_SPAWNED_1: usize = 0x00F0; // array_dyn_t<spawned_vehicle_t> (stride 0x10, ptr at +0x00)
const OFF_SPAWNED_2: usize = 0x0120; // convoy AI vehicles
const OFF_TRAFFIC_OBJECTS_1: usize = 0x01E8; // array_dyn_t<traffic_object_t*>

/// `traffic_actor_t` base offsets.
const OFF_ACTOR_PLACEMENT: usize = 0x0028; // placement_t: pos(3*f32), cx(i16), cz(i16), rot(w,x,y,z: 4*f32)
const OFF_ACTOR_AABOX: usize = 0x0048; // aabox_t: start(3*f32), end(3*f32)

/// `traffic_ai_vehicle_t` offsets (Win64).
const OFF_AI_PHYSICS: usize = 0x0238; // traffic_vehicle_physics_object_t (0x218) + physics ptr (0x20)
const OFF_AI_TRAILER: usize = 0x0418; // traffic_ai_trailer_t*
const OFF_AI_TYPE_NAME: usize = 0x0530; // string_dyn_t (c_str at +0x08, len at +0x10)

/// `traffic_ai_trailer_t` offsets (Win64).
const OFF_TRAILER_SLAVE: usize = 0x02F8;

/// `traffic_chassis_physics_t` offsets (Win64).
const OFF_PHYS_SPEED: usize = 0x0070;
const OFF_PHYS_ACCEL: usize = 0x0074;

/// Dynamic actor sector tile size in Prism3D (metres).
const SECTOR_TILE_SIZE: f64 = 512.0;

/// Maximum horizontal radius (metres) published to the 3D Driver Assist view.
const MAX_RANGE_SQ: f64 = 220.0 * 220.0;
const PARKED_RANGE_SQ: f64 = 150.0 * 150.0;
/// Coarse axis-aligned bounds including generous margin for rotated AABB half-extents (<= 25m).
const COARSE_AI_LIMIT: f64 = 245.0;
const COARSE_PARKED_LIMIT: f64 = 175.0;
const MAX_SCAN_ARRAY: usize = 512;

struct ActorCacheEntry {
    uid: u32,
    kind: Option<u8>,
    type_cstr_ptr: usize,
    last_seen_frame: u64,
}

static GAME_TRAFFIC_PTR_ADDR: AtomicUsize = AtomicUsize::new(0);
static FRAME_COUNT: AtomicU64 = AtomicU64::new(0);
static PREV_COUNT: AtomicUsize = AtomicUsize::new(0);
static NEXT_UID: AtomicUsize = AtomicUsize::new(1);
static ACTOR_CACHE: LazyLock<Mutex<HashMap<usize, ActorCacheEntry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Minimum readable span of `game_traffic_u` needed to read all 3 array headers.
const MANAGER_READ_LEN: usize = OFF_TRAFFIC_OBJECTS_1 + 0x18;
/// Minimum readable span of `traffic_actor_t` (placement + AABB).
const ACTOR_BASE_READ_LEN: usize = OFF_ACTOR_AABOX + 0x18;
/// Minimum readable span of `traffic_ai_vehicle_t` (up through `vehicle_type_name` len).
const AI_VEHICLE_READ_LEN: usize = OFF_AI_TYPE_NAME + 0x14;
/// Minimum readable span of `traffic_ai_trailer_t` (up through slave trailer pointer).
const AI_TRAILER_READ_LEN: usize = OFF_TRAILER_SLAVE + size_of::<usize>();
/// Minimum readable span of `traffic_chassis_physics_t` (speed + accel).
const PHYSICS_READ_LEN: usize = OFF_PHYS_ACCEL + 0x04;

/// Locates Prism3D's `game_traffic_u` singleton pointer in the game executable.
///
/// # Safety
/// Called in the game's process during plugin initialization.
pub unsafe fn locate() {
    let found = (|| {
        let image = Image::current_exe()?;
        let base = image.base();
        let hit = image.unique_masked(GAME_TRAFFIC_PATTERN)?;
        let disp_at = hit + 6;
        // SAFETY: `disp_at` lies within the matched instruction inside the mapped `.text` section.
        let disp = i32::from_le_bytes(unsafe { *(disp_at as *const [u8; 4]) });
        let target = (disp_at + 4).wrapping_add_signed(disp as isize);
        log!("traffic: found game_traffic pointer at +{:#x}", target.saturating_sub(base));
        Some(target)
    })();
    if found.is_none() {
        log!("traffic: game_traffic pattern not found for this game version; 3D assist will run without SP AI cars");
    }
    GAME_TRAFFIC_PTR_ADDR.store(found.unwrap_or(0), Ordering::Release);
}

/// Samples nearby AI, convoy, and parked traffic vehicles around `(truck_x, truck_z)` and publishes them to the bridge.
pub fn publish(truck_x: f64, truck_z: f64) {
    let ptr_addr = GAME_TRAFFIC_PTR_ADDR.load(Ordering::Acquire);
    if ptr_addr == 0 {
        return;
    }
    let Some(bridge) = bridge::get() else { return };

    // Skip all scanning when the host isn't running, the digital cluster is disabled/unallocated, or the game is paused.
    let active = bridge::host_alive()
        && bridge.host.cluster_enabled.load(Ordering::Acquire) == 1
        && bridge.host.cluster_generation.load(Ordering::Acquire) != 0
        && !crate::telemetry::paused();
    if !active {
        if PREV_COUNT.load(Ordering::Relaxed) != 0 {
            let frame = FRAME_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
            let empty = TrafficBlock { frame, count: 0, vehicles: [TrafficVehicle::default(); TRAFFIC_MAX] };
            bridge.plugin.traffic.write_active(&empty);
            PREV_COUNT.store(0, Ordering::Relaxed);
        }
        return;
    }

    let frame = FRAME_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
    // Sample every 2nd game frame (~30 Hz) to keep main-thread overhead negligible.
    if !frame.is_multiple_of(2) {
        return;
    }

    let mut nearest = [(f64::INFINITY, TrafficVehicle::default()); TRAFFIC_MAX];
    let mut count = 0usize;

    hooks::guarded(|| {
        // SAFETY: `ptr_addr` is the static global pointer located in the game executable by `locate()`; every nested
        // pointer dereference is verified against OS VAD memory protections via `ReadableRegionCache` for this frame.
        unsafe {
            let mut mem = ReadableRegionCache::new();
            if !mem.is_readable(ptr_addr, 8, size_of::<usize>()) {
                return;
            }
            let manager_addr = *(ptr_addr as *const usize);
            if !mem.is_readable(manager_addr, 8, MANAGER_READ_LEN) {
                return;
            }
            let manager = manager_addr as *const u8;
            let mut cache = ACTOR_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            read_spawned_list(
                manager.add(OFF_SPAWNED_1),
                truck_x,
                truck_z,
                frame,
                &mut mem,
                &mut nearest,
                &mut count,
                &mut cache,
            );
            read_spawned_list(
                manager.add(OFF_SPAWNED_2),
                truck_x,
                truck_z,
                frame,
                &mut mem,
                &mut nearest,
                &mut count,
                &mut cache,
            );
            read_parked_objects(
                manager.add(OFF_TRAFFIC_OBJECTS_1),
                truck_x,
                truck_z,
                frame,
                &mut mem,
                &mut nearest,
                &mut count,
                &mut cache,
            );
            // Evict only stale entries so active AI vehicles keep stable UIDs without flickering.
            if frame.is_multiple_of(1800) && cache.len() > 2048 {
                cache.retain(|_, entry| frame.saturating_sub(entry.last_seen_frame) <= 300);
            }
        }
    });

    if count == 0 && PREV_COUNT.load(Ordering::Relaxed) == 0 {
        return;
    }
    PREV_COUNT.store(count, Ordering::Relaxed);

    let mut block = TrafficBlock { frame, count: count as u32, vehicles: [TrafficVehicle::default(); TRAFFIC_MAX] };
    for (i, (_, v)) in nearest.iter().take(count).enumerate() {
        block.vehicles[i] = *v;
    }
    bridge.plugin.traffic.write_active(&block);
}

#[inline]
fn next_uid() -> u32 {
    NEXT_UID.fetch_add(1, Ordering::Relaxed) as u32
}

#[inline]
fn uid_for(cache: &mut HashMap<usize, ActorCacheEntry>, actor_addr: usize, frame: u64) -> u32 {
    let entry = cache.entry(actor_addr).or_insert_with(|| ActorCacheEntry {
        uid: next_uid(),
        kind: None,
        type_cstr_ptr: 0,
        last_seen_frame: frame,
    });
    entry.last_seen_frame = frame;
    entry.uid
}

#[inline]
fn will_fit(dist_sq: f64, nearest: &[(f64, TrafficVehicle); TRAFFIC_MAX], count: usize) -> bool {
    count < TRAFFIC_MAX || dist_sq < nearest[TRAFFIC_MAX - 1].0
}

/// Reads an `array_dyn_t<T>` header (`vtable` at +0, `data` at +8, `size` at +16) on Win64.
///
/// # Safety
/// `array_ptr` must point to a readable `prism::array_dyn_t` instance.
unsafe fn read_array_header(
    array_ptr: *const u8,
    stride: usize,
    mem: &mut ReadableRegionCache,
) -> Option<(usize, usize)> {
    // SAFETY: caller verified `game_traffic_u` readable span covering `array_ptr..array_ptr+0x18`.
    unsafe {
        let data = (array_ptr.add(0x08) as *const usize).read_unaligned();
        let size = (array_ptr.add(0x10) as *const u64).read_unaligned() as usize;
        if size == 0 || size > MAX_SCAN_ARRAY {
            return None;
        }
        let bytes = size.checked_mul(stride)?;
        if !mem.is_readable(data, 8, bytes) {
            return None;
        }
        Some((data, size))
    }
}

/// Reads raw placement position `(px, py, pz, cx, cz)` and checks coarse axis-aligned distance against `limit`.
///
/// # Safety
/// `actor` must point to a valid readable `traffic_actor_t`.
#[inline]
unsafe fn read_coarse_placement(
    actor: *const u8,
    truck_x: f64,
    truck_z: f64,
    limit: f64,
) -> Option<(f32, f32, f32, i16, i16)> {
    // SAFETY: reads fixed fields within `traffic_actor_t::placement` (`+0x28..+0x38`).
    unsafe {
        let p = actor.add(OFF_ACTOR_PLACEMENT);
        let px = (p.add(0x00) as *const f32).read_unaligned();
        let py = (p.add(0x04) as *const f32).read_unaligned();
        let pz = (p.add(0x08) as *const f32).read_unaligned();
        let cx = (p.add(0x0c) as *const i16).read_unaligned();
        let cz = (p.add(0x0e) as *const i16).read_unaligned();
        if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
            return None;
        }
        let coarse_x = cx as f64 * SECTOR_TILE_SIZE + f64::from(px);
        let coarse_z = cz as f64 * SECTOR_TILE_SIZE + f64::from(pz);
        if (coarse_x - truck_x).abs() > limit || (coarse_z - truck_z).abs() > limit {
            return None;
        }
        Some((px, py, pz, cx, cz))
    }
}

/// Reads `aabox_t` (`+0x48`) of a `traffic_actor_t`, returning `(sx, sy, sz, width, height, length)`.
///
/// # Safety
/// `actor` must point to a valid readable `traffic_actor_t`.
#[inline]
unsafe fn read_actor_aabb(actor: *const u8) -> Option<(f32, f32, f32, f32, f32, f32)> {
    // SAFETY: reads fixed fields within `traffic_actor_t::aabox` (`+0x48..+0x60`).
    unsafe {
        let b = actor.add(OFF_ACTOR_AABOX);
        let sx = (b.add(0x00) as *const f32).read_unaligned();
        let sy = (b.add(0x04) as *const f32).read_unaligned();
        let sz = (b.add(0x08) as *const f32).read_unaligned();
        let ex = (b.add(0x0c) as *const f32).read_unaligned();
        let ey = (b.add(0x10) as *const f32).read_unaligned();
        let ez = (b.add(0x14) as *const f32).read_unaligned();

        let width = (ex - sx).abs();
        let height = (ey - sy).abs();
        let length = (ez - sz).abs();
        if !width.is_finite()
            || !height.is_finite()
            || !length.is_finite()
            || width < 0.4
            || length < 0.8
            || length > 30.0
        {
            return None;
        }
        Some((sx, sy, sz, width, height, length))
    }
}

/// Reads placement quaternion `(rw, rx, ry, rz)` (`+0x38..+0x48`) and computes rotated world center `(world_x, world_y, world_z)`.
///
/// # Safety
/// `actor` must point to a valid readable `traffic_actor_t`.
#[inline]
unsafe fn read_quat_and_center(
    actor: *const u8,
    placement: (f32, f32, f32, i16, i16),
    aabb: (f32, f32, f32, f32, f32, f32),
) -> Option<(f64, f64, f64, f32, f32, f32, f32)> {
    // SAFETY: reads fixed quaternion fields within `traffic_actor_t::placement` (`+0x38..+0x48`).
    unsafe {
        let p = actor.add(OFF_ACTOR_PLACEMENT);
        let rw = (p.add(0x10) as *const f32).read_unaligned();
        let rx = (p.add(0x14) as *const f32).read_unaligned();
        let ry = (p.add(0x18) as *const f32).read_unaligned();
        let rz = (p.add(0x1c) as *const f32).read_unaligned();

        let q_len = rw * rw + rx * rx + ry * ry + rz * rz;
        if !q_len.is_finite() || !(0.5..=1.5).contains(&q_len) {
            return None;
        }

        let (px, py, pz, cx, cz) = placement;
        let (sx, sy, sz, width, height, length) = aabb;
        let ox = sx + width * 0.5;
        let oy = sy + height * 0.5;
        let oz = sz + length * 0.5;
        let (rx_o, ry_o, rz_o) = rotate_by_quat(ox, oy, oz, rw, rx, ry, rz);

        let world_x = cx as f64 * SECTOR_TILE_SIZE + f64::from(px + rx_o);
        let world_y = f64::from(py + ry_o);
        let world_z = cz as f64 * SECTOR_TILE_SIZE + f64::from(pz + rz_o);
        Some((world_x, world_y, world_z, rw, rx, ry, rz))
    }
}

/// Reads active AI vehicles (and their attached trailers) from `spawned_vehicles_*`.
///
/// # Safety
/// `array_ptr` must point to a `prism::array_dyn_t<spawned_vehicle_t>`.
#[allow(clippy::too_many_arguments)]
unsafe fn read_spawned_list(
    array_ptr: *const u8,
    truck_x: f64,
    truck_z: f64,
    frame: u64,
    mem: &mut ReadableRegionCache,
    nearest: &mut [(f64, TrafficVehicle); TRAFFIC_MAX],
    count: &mut usize,
    cache: &mut HashMap<usize, ActorCacheEntry>,
) {
    // SAFETY: array pointer and entries verified against `ReadableRegionCache` before dereferencing.
    unsafe {
        let Some((data, len)) = read_array_header(array_ptr, 0x10, mem) else { return };
        for i in 0..len {
            let entry = (data + i * 0x10) as *const usize;
            let vehicle_ptr = entry.read_unaligned();
            if !mem.is_readable(vehicle_ptr, 8, AI_VEHICLE_READ_LEN) {
                continue;
            }
            let actor = vehicle_ptr as *const u8;
            // 1. Coarse position prune before touching AABB, quaternion, physics, or strings.
            let Some(placement) = read_coarse_placement(actor, truck_x, truck_z, COARSE_AI_LIMIT) else {
                continue;
            };
            // 2. Validate AABB dimensions.
            let Some(aabb) = read_actor_aabb(actor) else {
                continue;
            };
            // 3. Rotate AABB center and compute exact distance.
            let Some((cx, cy, cz, rw, rx, ry, rz)) = read_quat_and_center(actor, placement, aabb) else {
                continue;
            };
            let dx = cx - truck_x;
            let dz = cz - truck_z;
            let dist_sq = dx * dx + dz * dz;
            if dist_sq > MAX_RANGE_SQ || dist_sq < 0.25 {
                continue;
            }

            let mut physics: Option<(f32, f32, u8)> = None;
            if will_fit(dist_sq, nearest, *count) {
                let (speed, accel) = read_ai_physics(actor, mem).unwrap_or((0.0, 0.0));
                let mut flags = 0u8;
                if accel < -1.1 || (speed > 0.3 && accel < -0.6) {
                    flags |= TRAFFIC_FLAG_BRAKING;
                }
                physics = Some((speed, accel, flags));
                let (_, _, _, width, height, length) = aabb;
                let (uid, kind) = uid_and_kind_for_ai(cache, vehicle_ptr, actor, length, height, frame, mem);
                let heading = heading_from_quat(rw, rx, ry, rz);
                insert_nearest(
                    dist_sq,
                    TrafficVehicle {
                        id: uid,
                        x: cx,
                        y: cy,
                        z: cz,
                        heading,
                        speed,
                        acceleration: accel,
                        width,
                        height,
                        length,
                        kind,
                        flags,
                        _pad: [0; 2],
                    },
                    nearest,
                    count,
                );
            }

            // Follow attached AI trailer chain (max 3 segments to prevent cycles).
            let mut trailer_ptr = (actor.add(OFF_AI_TRAILER) as *const usize).read_unaligned();
            let mut depth = 0u8;
            while mem.is_readable(trailer_ptr, 8, AI_TRAILER_READ_LEN) && depth < 3 {
                depth += 1;
                let t_actor = trailer_ptr as *const u8;
                if let Some(t_placement) = read_coarse_placement(t_actor, truck_x, truck_z, COARSE_AI_LIMIT)
                    && let Some(t_aabb) = read_actor_aabb(t_actor)
                    && let Some((tx, ty, tz, trw, trx, try_, trz)) = read_quat_and_center(t_actor, t_placement, t_aabb)
                {
                    let tdx = tx - truck_x;
                    let tdz = tz - truck_z;
                    let t_dist_sq = tdx * tdx + tdz * tdz;
                    if t_dist_sq <= MAX_RANGE_SQ && will_fit(t_dist_sq, nearest, *count) {
                        let (speed, accel, flags) = *physics.get_or_insert_with(|| {
                            let (speed, accel) = read_ai_physics(actor, mem).unwrap_or((0.0, 0.0));
                            let mut flags = 0u8;
                            if accel < -1.1 || (speed > 0.3 && accel < -0.6) {
                                flags |= TRAFFIC_FLAG_BRAKING;
                            }
                            (speed, accel, flags)
                        });
                        let (_, _, _, tw, tht, tl) = t_aabb;
                        let th = heading_from_quat(trw, trx, try_, trz);
                        insert_nearest(
                            t_dist_sq,
                            TrafficVehicle {
                                id: uid_for(cache, trailer_ptr, frame),
                                x: tx,
                                y: ty,
                                z: tz,
                                heading: th,
                                speed,
                                acceleration: accel,
                                width: tw,
                                height: tht,
                                length: tl,
                                kind: TRAFFIC_KIND_TRAILER,
                                flags: (flags & TRAFFIC_FLAG_BRAKING) | TRAFFIC_FLAG_TRAILER,
                                _pad: [0; 2],
                            },
                            nearest,
                            count,
                        );
                    }
                }
                trailer_ptr = (t_actor.add(OFF_TRAILER_SLAVE) as *const usize).read_unaligned();
            }
        }
    }
}

/// Reads nearby parked roadside vehicles from `traffic_objects_1` (filtering strictly by valid actor geometry and
/// distinguishing them from moving AI vehicles).
///
/// # Safety
/// `array_ptr` must point to a `prism::array_dyn_t<traffic_object_t*>`.
#[allow(clippy::too_many_arguments)]
unsafe fn read_parked_objects(
    array_ptr: *const u8,
    truck_x: f64,
    truck_z: f64,
    frame: u64,
    mem: &mut ReadableRegionCache,
    nearest: &mut [(f64, TrafficVehicle); TRAFFIC_MAX],
    count: &mut usize,
    cache: &mut HashMap<usize, ActorCacheEntry>,
) {
    // SAFETY: array header and actor pointers verified via `ReadableRegionCache` prior to reading.
    unsafe {
        let Some((data, len)) = read_array_header(array_ptr, 8, mem) else { return };
        for i in 0..len {
            let obj_ptr = ((data + i * 8) as *const usize).read_unaligned();
            if !mem.is_readable(obj_ptr, 8, ACTOR_BASE_READ_LEN) {
                continue;
            }
            let actor = obj_ptr as *const u8;
            // 1. Coarse position prune first.
            let Some(placement) = read_coarse_placement(actor, truck_x, truck_z, COARSE_PARKED_LIMIT) else {
                continue;
            };
            // 2. Filter strictly to realistic vehicle bounding boxes (width 1.45..3.2m, length 2.8..18.5m,
            // height 1.1..4.6m) BEFORE reading quaternion or calling trig so semaphores, signs, and road
            // barriers in `traffic_objects_1` are rejected cheaply.
            let Some(aabb) = read_actor_aabb(actor) else {
                continue;
            };
            let (_, _, _, width, height, length) = aabb;
            if !(1.45..=3.2).contains(&width) || !(2.8..=18.5).contains(&length) || !(1.1..=4.6).contains(&height) {
                continue;
            }
            // 3. Rotate AABB center and compute exact distance.
            let Some((cx, cy, cz, rw, rx, ry, rz)) = read_quat_and_center(actor, placement, aabb) else {
                continue;
            };
            let dx = cx - truck_x;
            let dz = cz - truck_z;
            let dist_sq = dx * dx + dz * dz;
            if dist_sq > PARKED_RANGE_SQ || dist_sq < 2.0 {
                continue;
            }
            // 4. Top-48 eviction before heading (`atan2`) and UID lookup.
            if !will_fit(dist_sq, nearest, *count) {
                continue;
            }
            let uid = uid_for(cache, obj_ptr, frame);
            if nearest.iter().take(*count).any(|(_, v)| v.id == uid) {
                continue;
            }
            let heading = heading_from_quat(rw, rx, ry, rz);
            let kind = if length >= 9.0 {
                TRAFFIC_KIND_PARKED_TRAILER
            } else if length >= 6.0 || height >= 2.7 {
                TRAFFIC_KIND_PARKED_TRUCK
            } else {
                TRAFFIC_KIND_PARKED_CAR
            };
            let flags =
                TRAFFIC_FLAG_PARKED | if kind == TRAFFIC_KIND_PARKED_TRAILER { TRAFFIC_FLAG_TRAILER } else { 0 };
            insert_nearest(
                dist_sq,
                TrafficVehicle {
                    id: uid,
                    x: cx,
                    y: cy,
                    z: cz,
                    heading,
                    speed: 0.0,
                    acceleration: 0.0,
                    width,
                    height,
                    length,
                    kind,
                    flags,
                    _pad: [0; 2],
                },
                nearest,
                count,
            );
        }
    }
}

/// Returns `(uid, kind)` for an AI vehicle, caching classification keyed by `(actor_addr, type_cstr_ptr)` so
/// repeated ticks skip string lowercasing and substring matching.
///
/// # Safety
/// `actor` must point to a valid `traffic_ai_vehicle_t`.
unsafe fn uid_and_kind_for_ai(
    cache: &mut HashMap<usize, ActorCacheEntry>,
    vehicle_ptr: usize,
    actor: *const u8,
    length: f32,
    height: f32,
    frame: u64,
    mem: &mut ReadableRegionCache,
) -> (u32, u8) {
    // SAFETY: `actor` is a validated `traffic_ai_vehicle_t`; reads its `string_dyn_t::c_str` pointer field.
    let cstr = unsafe { (actor.add(OFF_AI_TYPE_NAME + 0x08) as *const usize).read_unaligned() };
    let entry = cache.entry(vehicle_ptr).or_insert_with(|| ActorCacheEntry {
        uid: next_uid(),
        kind: None,
        type_cstr_ptr: 0,
        last_seen_frame: frame,
    });
    entry.last_seen_frame = frame;
    if entry.type_cstr_ptr == cstr
        && let Some(kind) = entry.kind
    {
        return (entry.uid, kind);
    }
    // SAFETY: `actor` is a validated `traffic_ai_vehicle_t`.
    let kind = unsafe { classify_ai_vehicle(actor, cstr, length, height, mem) };
    entry.type_cstr_ptr = cstr;
    entry.kind = Some(kind);
    (entry.uid, kind)
}

/// Reads speed & acceleration from `traffic_ai_vehicle_t::physics`.
///
/// # Safety
/// `actor` must point to a valid `traffic_ai_vehicle_t`.
unsafe fn read_ai_physics(actor: *const u8, mem: &mut ReadableRegionCache) -> Option<(f32, f32)> {
    // SAFETY: verifies physics pointer readable span before reading speed & acceleration.
    unsafe {
        let phys_ptr = (actor.add(OFF_AI_PHYSICS) as *const usize).read_unaligned();
        if !mem.is_readable(phys_ptr, 8, PHYSICS_READ_LEN) {
            return None;
        }
        let phys = phys_ptr as *const u8;
        let speed = (phys.add(OFF_PHYS_SPEED) as *const f32).read_unaligned();
        let accel = (phys.add(OFF_PHYS_ACCEL) as *const f32).read_unaligned();
        if !speed.is_finite() || !accel.is_finite() || speed.abs() > 120.0 {
            return None;
        }
        Some((speed, accel))
    }
}

/// Classifies a `traffic_ai_vehicle_t` by its `vehicle_type_name` string, falling back to bounding box dimensions.
///
/// # Safety
/// `actor` must point to a valid `traffic_ai_vehicle_t` and `cstr` is its `string_dyn_t::c_str` pointer.
unsafe fn classify_ai_vehicle(
    actor: *const u8,
    cstr: usize,
    length: f32,
    height: f32,
    mem: &mut ReadableRegionCache,
) -> u8 {
    // SAFETY: validates `string_dyn_t` pointer & length via `ReadableRegionCache` before reading ASCII bytes.
    let from_type = unsafe {
        let len = (actor.add(OFF_AI_TYPE_NAME + 0x10) as *const u32).read_unaligned() as usize;
        if len > 0 && len <= 48 && mem.is_readable(cstr, 1, len) {
            let mut buf = [0u8; 48];
            let ptr = cstr as *const u8;
            let mut ok = true;
            for (i, slot) in buf[..len].iter_mut().enumerate() {
                let b = *ptr.add(i);
                if b == 0 || !b.is_ascii() {
                    ok = false;
                    break;
                }
                *slot = b.to_ascii_lowercase();
            }
            if ok { std::str::from_utf8(&buf[..len]).ok().and_then(classify_type_name) } else { None }
        } else {
            None
        }
    };
    from_type.unwrap_or(if length >= 10.0 && height >= 2.8 {
        TRAFFIC_KIND_BUS
    } else if length >= 5.8 || height >= 2.6 {
        TRAFFIC_KIND_TRUCK
    } else if height >= 1.95 || length >= 4.9 {
        TRAFFIC_KIND_VAN
    } else {
        TRAFFIC_KIND_CAR
    })
}

fn classify_type_name(name: &str) -> Option<u8> {
    if name.contains("bus") || name.contains("coach") {
        Some(TRAFFIC_KIND_BUS)
    } else if name.contains("truck") || name.contains("tractor") || name.contains("semi") {
        Some(TRAFFIC_KIND_TRUCK)
    } else if name.contains("van") || name.contains("suv") || name.contains("pickup") || name.contains("police") {
        Some(TRAFFIC_KIND_VAN)
    } else if name.contains("car") {
        Some(TRAFFIC_KIND_CAR)
    } else {
        None
    }
}

fn rotate_by_quat(x: f32, y: f32, z: f32, qw: f32, qx: f32, qy: f32, qz: f32) -> (f32, f32, f32) {
    let tx = 2.0 * (qy * z - qz * y);
    let ty = 2.0 * (qz * x - qx * z);
    let tz = 2.0 * (qx * y - qy * x);
    (x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_traffic_vehicle_type_names() {
        assert_eq!(classify_type_name("truck"), Some(TRAFFIC_KIND_TRUCK));
        assert_eq!(classify_type_name("bus_city"), Some(TRAFFIC_KIND_BUS));
        assert_eq!(classify_type_name("car_van"), Some(TRAFFIC_KIND_VAN));
        assert_eq!(classify_type_name("car"), Some(TRAFFIC_KIND_CAR));
        assert_eq!(classify_type_name("unknown"), None);
    }

    #[test]
    fn rotates_aabb_offset_by_y_axis_quaternion() {
        let half = std::f32::consts::FRAC_PI_4; // 90 deg CCW around Y
        let (rx, ry, rz) = rotate_by_quat(0.0, 1.0, 2.0, half.cos(), 0.0, half.sin(), 0.0);
        assert!((rx - 2.0).abs() < 1e-4 && (ry - 1.0).abs() < 1e-4 && rz.abs() < 1e-4);
    }
}
