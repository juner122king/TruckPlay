//! Nearby single-player AI, convoy, and parked traffic vehicle reader for Tesla-style 3D Driver Assist.
//!
//! Scans the running game executable for Prism3D's `game_traffic_u` singleton pointer using the verified Windows
//! pattern and struct layout from `ETS2LA/plugin` (MIT license, ETS2/ATS 1.60–1.62). Every pointer dereference is
//! bounds-checked and wrapped in [`crate::hooks::guarded`]; if a future game update changes the binary signature or
//! offsets, traffic reading degrades cleanly to 0 vehicles without impacting the game or cluster.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use westplay_shared::cluster::{
    TRAFFIC_FLAG_BRAKING, TRAFFIC_FLAG_PARKED, TRAFFIC_FLAG_TRAILER, TRAFFIC_KIND_BUS, TRAFFIC_KIND_CAR,
    TRAFFIC_KIND_PARKED_CAR, TRAFFIC_KIND_PARKED_TRAILER, TRAFFIC_KIND_PARKED_TRUCK, TRAFFIC_KIND_TRAILER,
    TRAFFIC_KIND_TRUCK, TRAFFIC_KIND_VAN, TRAFFIC_MAX, TrafficBlock, TrafficVehicle,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;

use crate::navigation::Image;
use crate::{bridge, hooks, log};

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

/// `traffic_parked_actor_t` offsets.
const OFF_PARKED_SLAVE: usize = 0x0088;

/// Dynamic actor sector tile size in Prism3D (metres).
const SECTOR_TILE_SIZE: f64 = 512.0;

/// Maximum horizontal radius (metres) published to the 3D Driver Assist view.
const MAX_RANGE_SQ: f64 = 220.0 * 220.0;
const PARKED_RANGE_SQ: f64 = 150.0 * 150.0;
const MAX_SCAN_ARRAY: usize = 512;

static GAME_TRAFFIC_PTR_ADDR: AtomicUsize = AtomicUsize::new(0);
static FRAME_COUNT: AtomicU64 = AtomicU64::new(0);
static NEXT_UID: AtomicUsize = AtomicUsize::new(1);
static ACTOR_UIDS: LazyLock<Mutex<HashMap<usize, u32>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[inline]
fn is_valid_ptr(ptr: usize) -> bool {
    (0x10000..0x0000_7FFF_FFFF_0000).contains(&ptr) && ptr.is_multiple_of(8)
}

#[inline]
fn is_valid_byte_ptr(ptr: usize) -> bool {
    (0x10000..0x0000_7FFF_FFFF_0000).contains(&ptr)
}

/// Locates Prism3D's `game_traffic_u` singleton pointer in the game executable.
///
/// # Safety
/// Called in the game's process during plugin initialization.
pub unsafe fn locate() {
    let found = (|| {
        // SAFETY: current process executable module handle, valid for the life of the process.
        let base = unsafe { GetModuleHandleW(None) }.ok()?.0 as usize;
        // SAFETY: `base` is the mapped PE image of the game executable.
        let image = unsafe { Image::of(base) }?;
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
    let frame = FRAME_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
    // Sample every 2nd game frame (~30 Hz) to keep main-thread overhead negligible.
    if !frame.is_multiple_of(2) {
        return;
    }
    let ptr_addr = GAME_TRAFFIC_PTR_ADDR.load(Ordering::Acquire);
    if ptr_addr == 0 {
        return;
    }
    let Some(bridge) = bridge::get() else { return };

    let mut nearest = [(f64::INFINITY, TrafficVehicle::default()); TRAFFIC_MAX];
    let mut count = 0usize;

    hooks::guarded(|| {
        // SAFETY: `ptr_addr` is the static global pointer located in the game executable by `locate()`; all nested
        // pointers are validated before dereferencing.
        unsafe {
            let manager = *(ptr_addr as *const usize);
            if !is_valid_ptr(manager) {
                return;
            }
            let manager = manager as *const u8;
            read_spawned_list(manager.add(OFF_SPAWNED_1), truck_x, truck_z, &mut nearest, &mut count);
            read_spawned_list(manager.add(OFF_SPAWNED_2), truck_x, truck_z, &mut nearest, &mut count);
            read_parked_objects(manager.add(OFF_TRAFFIC_OBJECTS_1), truck_x, truck_z, &mut nearest, &mut count);
        }
    });

    // Periodically bound the UID cache so long driving sessions never accumulate unbounded keys.
    if frame.is_multiple_of(1800) {
        let mut map = ACTOR_UIDS.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 2048 {
            map.clear();
        }
    }

    let mut block = TrafficBlock { frame, count: count as u32, vehicles: [TrafficVehicle::default(); TRAFFIC_MAX] };
    for (i, (_, v)) in nearest.iter().take(count).enumerate() {
        block.vehicles[i] = *v;
    }
    bridge.plugin.traffic.write(&block);
}

fn uid_for(actor_addr: usize) -> u32 {
    let mut map = ACTOR_UIDS.lock().unwrap_or_else(|e| e.into_inner());
    *map.entry(actor_addr).or_insert_with(|| NEXT_UID.fetch_add(1, Ordering::Relaxed) as u32)
}

/// Inserts a candidate vehicle into the distance-sorted fixed stack buffer.
fn insert_nearest(
    dist_sq: f64,
    vehicle: TrafficVehicle,
    nearest: &mut [(f64, TrafficVehicle); TRAFFIC_MAX],
    count: &mut usize,
) {
    let limit = (*count).min(TRAFFIC_MAX);
    if limit == TRAFFIC_MAX && dist_sq >= nearest[TRAFFIC_MAX - 1].0 {
        return;
    }
    let mut pos = limit;
    while pos > 0 && dist_sq < nearest[pos - 1].0 {
        if pos < TRAFFIC_MAX {
            nearest[pos] = nearest[pos - 1];
        }
        pos -= 1;
    }
    if pos < TRAFFIC_MAX {
        nearest[pos] = (dist_sq, vehicle);
        if *count < TRAFFIC_MAX {
            *count += 1;
        }
    }
}

/// Reads an `array_dyn_t<T>` header (`vtable` at +0, `data` at +8, `size` at +16) on Win64.
///
/// # Safety
/// `array_ptr` must point to a readable `prism::array_dyn_t` instance.
unsafe fn read_array_header(array_ptr: *const u8) -> Option<(usize, usize)> {
    // SAFETY: caller guarantees `array_ptr` is within a valid `game_traffic_u` object.
    unsafe {
        let data = (array_ptr.add(0x08) as *const usize).read_unaligned();
        let size = (array_ptr.add(0x10) as *const u64).read_unaligned() as usize;
        if !is_valid_ptr(data) || size == 0 || size > MAX_SCAN_ARRAY {
            return None;
        }
        Some((data, size))
    }
}

/// Reads active AI vehicles (and their attached trailers) from `spawned_vehicles_*`.
///
/// # Safety
/// `array_ptr` must point to a `prism::array_dyn_t<spawned_vehicle_t>`.
unsafe fn read_spawned_list(
    array_ptr: *const u8,
    truck_x: f64,
    truck_z: f64,
    nearest: &mut [(f64, TrafficVehicle); TRAFFIC_MAX],
    count: &mut usize,
) {
    // SAFETY: array pointer and entries validated before dereferencing.
    unsafe {
        let Some((data, len)) = read_array_header(array_ptr) else { return };
        for i in 0..len {
            let entry = (data + i * 0x10) as *const usize;
            let vehicle_ptr = entry.read_unaligned();
            if !is_valid_ptr(vehicle_ptr) {
                continue;
            }
            let actor = vehicle_ptr as *const u8;
            let Some((cx, cy, cz, heading, width, height, length)) = read_actor_geometry(actor) else {
                continue;
            };
            let dx = cx - truck_x;
            let dz = cz - truck_z;
            let dist_sq = dx * dx + dz * dz;
            if dist_sq > MAX_RANGE_SQ || dist_sq < 0.25 {
                continue;
            }
            let (speed, accel) = read_ai_physics(actor).unwrap_or((0.0, 0.0));
            let kind = classify_ai_vehicle(actor, length, height);
            let mut flags = 0u8;
            if accel < -1.1 || (speed > 0.3 && accel < -0.6) {
                flags |= TRAFFIC_FLAG_BRAKING;
            }
            insert_nearest(
                dist_sq,
                TrafficVehicle {
                    id: uid_for(vehicle_ptr),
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

            // Follow attached AI trailer chain (max 3 segments to prevent cycles).
            let mut trailer_ptr = (actor.add(OFF_AI_TRAILER) as *const usize).read_unaligned();
            let mut depth = 0u8;
            while is_valid_ptr(trailer_ptr) && depth < 3 {
                depth += 1;
                let t_actor = trailer_ptr as *const u8;
                if let Some((tx, ty, tz, th, tw, tht, tl)) = read_actor_geometry(t_actor) {
                    let tdx = tx - truck_x;
                    let tdz = tz - truck_z;
                    let t_dist_sq = tdx * tdx + tdz * tdz;
                    if t_dist_sq <= MAX_RANGE_SQ {
                        insert_nearest(
                            t_dist_sq,
                            TrafficVehicle {
                                id: uid_for(trailer_ptr),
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
unsafe fn read_parked_objects(
    array_ptr: *const u8,
    truck_x: f64,
    truck_z: f64,
    nearest: &mut [(f64, TrafficVehicle); TRAFFIC_MAX],
    count: &mut usize,
) {
    // SAFETY: array header and actor pointers validated prior to reading.
    unsafe {
        let Some((data, len)) = read_array_header(array_ptr) else { return };
        for i in 0..len {
            let obj_ptr = ((data + i * 8) as *const usize).read_unaligned();
            if !is_valid_ptr(obj_ptr) {
                continue;
            }
            let actor = obj_ptr as *const u8;
            // Filter strictly to realistic vehicle bounding boxes (width 1.4..3.2m, length 2.8..18m, height 1.1..4.6m)
            // so semaphores, signs, and road barriers in `traffic_objects_1` are excluded safely without virtual calls.
            let Some((cx, cy, cz, heading, width, height, length)) = read_actor_geometry(actor) else {
                continue;
            };
            if !(1.45..=3.2).contains(&width) || !(2.8..=18.5).contains(&length) || !(1.1..=4.6).contains(&height) {
                continue;
            }
            let dx = cx - truck_x;
            let dz = cz - truck_z;
            let dist_sq = dx * dx + dz * dz;
            if dist_sq > PARKED_RANGE_SQ || dist_sq < 2.0 {
                continue;
            }
            let uid = uid_for(obj_ptr);
            if nearest.iter().take(*count).any(|(_, v)| v.id == uid) {
                continue;
            }
            let slave_ptr = (actor.add(OFF_PARKED_SLAVE) as *const usize).read_unaligned();
            let kind = if length >= 9.0 {
                TRAFFIC_KIND_PARKED_TRAILER
            } else if length >= 6.0 || height >= 2.7 {
                TRAFFIC_KIND_PARKED_TRUCK
            } else {
                TRAFFIC_KIND_PARKED_CAR
            };
            let flags = TRAFFIC_FLAG_PARKED | if kind == TRAFFIC_KIND_PARKED_TRAILER { TRAFFIC_FLAG_TRAILER } else { 0 };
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
            // If a parked tractor has a coupled parked trailer, ignore invalid pointers cleanly.
            let _ = slave_ptr;
        }
    }
}

/// Reads `placement_t` (`+0x28`) and `aabox_t` (`+0x48`) of a `traffic_actor_t`, returning world center coordinates,
/// heading (turns `0..1`), and `(width, height, length)`.
///
/// # Safety
/// `actor` must point to a valid readable `traffic_actor_t`.
unsafe fn read_actor_geometry(actor: *const u8) -> Option<(f64, f64, f64, f32, f32, f32, f32)> {
    // SAFETY: reads fixed fields within `traffic_actor_t` (`0x00..0x60`).
    unsafe {
        let p = actor.add(OFF_ACTOR_PLACEMENT);
        let px = (p.add(0x00) as *const f32).read_unaligned();
        let py = (p.add(0x04) as *const f32).read_unaligned();
        let pz = (p.add(0x08) as *const f32).read_unaligned();
        let cx = (p.add(0x0c) as *const i16).read_unaligned();
        let cz = (p.add(0x0e) as *const i16).read_unaligned();
        let rw = (p.add(0x10) as *const f32).read_unaligned();
        let rx = (p.add(0x14) as *const f32).read_unaligned();
        let ry = (p.add(0x18) as *const f32).read_unaligned();
        let rz = (p.add(0x1c) as *const f32).read_unaligned();

        if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
            return None;
        }
        let q_len = rw * rw + rx * rx + ry * ry + rz * rz;
        if !q_len.is_finite() || !(0.5..=1.5).contains(&q_len) {
            return None;
        }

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
        if !width.is_finite() || !height.is_finite() || !length.is_finite() || width < 0.4 || length < 0.8 || length > 30.0 {
            return None;
        }

        // Rotate local AABB center offset by quaternion (w, x, y, z) to compute true geometric center.
        let ox = sx + width * 0.5;
        let oy = sy + height * 0.5;
        let oz = sz + length * 0.5;
        let (rx_o, ry_o, rz_o) = rotate_by_quat(ox, oy, oz, rw, rx, ry, rz);

        let world_x = cx as f64 * SECTOR_TILE_SIZE + f64::from(px + rx_o);
        let world_y = f64::from(py + ry_o);
        let world_z = cz as f64 * SECTOR_TILE_SIZE + f64::from(pz + rz_o);
        let heading = heading_from_quat(rw, rx, ry, rz);
        Some((world_x, world_y, world_z, heading, width, height, length))
    }
}

/// Reads speed & acceleration from `traffic_ai_vehicle_t::physics`.
///
/// # Safety
/// `actor` must point to a valid `traffic_ai_vehicle_t`.
unsafe fn read_ai_physics(actor: *const u8) -> Option<(f32, f32)> {
    // SAFETY: validates physics pointer before reading speed & acceleration.
    unsafe {
        let phys_ptr = (actor.add(OFF_AI_PHYSICS) as *const usize).read_unaligned();
        if !is_valid_ptr(phys_ptr) {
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
/// `actor` must point to a valid `traffic_ai_vehicle_t`.
unsafe fn classify_ai_vehicle(actor: *const u8, length: f32, height: f32) -> u8 {
    // SAFETY: validates `string_dyn_t` pointer & length before reading ASCII bytes.
    let from_type = unsafe {
        let s = actor.add(OFF_AI_TYPE_NAME);
        let cstr = (s.add(0x08) as *const usize).read_unaligned();
        let len = (s.add(0x10) as *const u32).read_unaligned() as usize;
        if is_valid_byte_ptr(cstr) && len > 0 && len <= 48 {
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
            if ok {
                std::str::from_utf8(&buf[..len]).ok().and_then(classify_type_name)
            } else {
                None
            }
        } else {
            None
        }
    };
    from_type.unwrap_or_else(|| {
        if length >= 10.0 && height >= 2.8 {
            TRAFFIC_KIND_BUS
        } else if length >= 5.8 || height >= 2.6 {
            TRAFFIC_KIND_TRUCK
        } else if height >= 1.95 || length >= 4.9 {
            TRAFFIC_KIND_VAN
        } else {
            TRAFFIC_KIND_CAR
        }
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
    (
        x + qw * tx + (qy * tz - qz * ty),
        y + qw * ty + (qz * tx - qx * tz),
        z + qw * tz + (qx * ty - qy * tx),
    )
}

fn heading_from_quat(rw: f32, rx: f32, ry: f32, rz: f32) -> f32 {
    let siny_cosp = 2.0 * (rw * ry + rx * rz);
    let cosy_cosp = 1.0 - 2.0 * (rx * rx + ry * ry);
    let yaw = siny_cosp.atan2(cosy_cosp);
    (yaw / std::f32::consts::TAU).rem_euclid(1.0)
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
