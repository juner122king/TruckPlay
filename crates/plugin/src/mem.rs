//! Safe-guarded native memory inspection & geometry helpers shared across `plugin` scanners (`traffic`,
//! `semaphores`, `hooks`, `motor_brake`, `truckersmp`).

use std::ffi::c_void;

use windows::Win32::System::Memory::{
    MEM_COMMIT, MEMORY_BASIC_INFORMATION, PAGE_EXECUTE_READ, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY,
    PAGE_GUARD, PAGE_NOACCESS, PAGE_READONLY, PAGE_READWRITE, PAGE_WRITECOPY, VirtualQuery,
};

const MIN_USER_ADDR: usize = 0x10000;
const MAX_USER_ADDR: usize = 0x0000_7FFF_FFFF_0000;

const READABLE_PROTECT_MASK: u32 = PAGE_READONLY.0
    | PAGE_READWRITE.0
    | PAGE_WRITECOPY.0
    | PAGE_EXECUTE_READ.0
    | PAGE_EXECUTE_READWRITE.0
    | PAGE_EXECUTE_WRITECOPY.0;

/// Fast coarse check that `ptr` is in the 64-bit user-mode virtual address range and 8-byte aligned.
#[inline]
pub fn is_valid_ptr(ptr: usize) -> bool {
    (MIN_USER_ADDR..MAX_USER_ADDR).contains(&ptr) && ptr.is_multiple_of(8)
}

/// Queries Windows virtual memory metadata to verify `[ptr, ptr + len)` lies inside a single committed,
/// non-guard readable region. Returns the verified `(region_base, region_end)` on success.
fn query_readable_region(ptr: usize, len: usize) -> Option<(usize, usize)> {
    let end = ptr.checked_add(len)?;
    if ptr < MIN_USER_ADDR || end > MAX_USER_ADDR || len == 0 {
        return None;
    }
    let mut mbi = MEMORY_BASIC_INFORMATION::default();
    // SAFETY: `VirtualQuery` reads OS VAD metadata without touching user memory; `mbi` is a valid stack struct.
    let written = unsafe { VirtualQuery(Some(ptr as *const c_void), &mut mbi, size_of::<MEMORY_BASIC_INFORMATION>()) };
    if written < size_of::<MEMORY_BASIC_INFORMATION>() {
        return None;
    }
    let protect = mbi.Protect.0;
    if mbi.State != MEM_COMMIT
        || (protect & (PAGE_GUARD.0 | PAGE_NOACCESS.0)) != 0
        || (protect & READABLE_PROTECT_MASK) == 0
    {
        return None;
    }
    let base = mbi.BaseAddress as usize;
    let region_end = base.checked_add(mbi.RegionSize)?;
    (ptr >= base && end <= region_end).then_some((base, region_end))
}

/// Verifies that `[ptr, ptr + len)` is committed readable memory (uncached; for infrequent checks such as hooks).
#[inline]
pub fn is_readable_bytes(ptr: usize, len: usize) -> bool {
    query_readable_region(ptr, len).is_some()
}

/// Small per-frame stack cache of `VirtualQuery`-verified readable `(base, end)` ranges.
///
/// Created fresh each scan frame (so freed/unmapped pages are never stale across frames) and amortizes repeated
/// pointer checks inside the same Prism3D heap allocation block to ~1 ns.
pub struct ReadableRegionCache {
    entries: [(usize, usize); 32],
    len: usize,
    next_evict: usize,
}

impl Default for ReadableRegionCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ReadableRegionCache {
    pub const fn new() -> Self {
        Self { entries: [(0, 0); 32], len: 0, next_evict: 0 }
    }

    pub fn clear(&mut self) {
        self.len = 0;
        self.next_evict = 0;
    }

    /// Returns `true` iff `ptr` is `align`-aligned and `[ptr, ptr + len)` lies in a verified readable region.
    #[inline]
    pub fn is_readable(&mut self, ptr: usize, align: usize, len: usize) -> bool {
        let Some(end) = ptr.checked_add(len) else {
            return false;
        };
        if ptr < MIN_USER_ADDR || end > MAX_USER_ADDR || len == 0 || (align > 1 && !ptr.is_multiple_of(align)) {
            return false;
        }
        for &(base, region_end) in &self.entries[..self.len] {
            if ptr >= base && end <= region_end {
                return true;
            }
        }
        let Some(range) = query_readable_region(ptr, len) else {
            return false;
        };
        if self.len < self.entries.len() {
            self.entries[self.len] = range;
            self.len += 1;
        } else {
            self.entries[self.next_evict] = range;
            self.next_evict = (self.next_evict + 1) % self.entries.len();
        }
        true
    }
}

/// Converts a Prism3D orientation quaternion `(w, x, y, z)` to the game's heading in turns `0..1`
/// (`0` = north `-z`, turning west `-x`, matching `telemetry.heading`). Returns `0.0` on non-finite input.
#[inline]
pub fn heading_from_quat(rw: f32, rx: f32, ry: f32, rz: f32) -> f32 {
    if rw.is_finite() && rx.is_finite() && ry.is_finite() && rz.is_finite() {
        let siny_cosp = 2.0 * (rw * ry + rx * rz);
        let cosy_cosp = 1.0 - 2.0 * (rx * rx + ry * ry);
        let yaw = siny_cosp.atan2(cosy_cosp);
        (yaw / std::f32::consts::TAU).rem_euclid(1.0)
    } else {
        0.0
    }
}

/// Inserts `(dist_sq, item)` into a fixed-capacity ascending distance-sorted stack buffer.
#[inline]
pub fn insert_nearest<T: Copy, const N: usize>(dist_sq: f64, item: T, nearest: &mut [(f64, T); N], count: &mut usize) {
    let limit = (*count).min(N);
    if limit == N && dist_sq >= nearest[N - 1].0 {
        return;
    }
    let mut pos = limit;
    while pos > 0 && dist_sq < nearest[pos - 1].0 {
        if pos < N {
            nearest[pos] = nearest[pos - 1];
        }
        pos -= 1;
    }
    if pos < N {
        nearest[pos] = (dist_sq, item);
        if *count < N {
            *count += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readable_region_cache_accepts_live_memory_and_rejects_invalid_addresses() {
        let mut cache = ReadableRegionCache::new();
        let data = [42u64; 16];
        let ptr = data.as_ptr() as usize;
        assert!(cache.is_readable(ptr, 8, size_of_val(&data)));
        // Second check hits the cached range.
        assert!(cache.is_readable(ptr + 8, 8, 8));
        // Unaligned pointer rejected when align=8, accepted when align=1.
        assert!(!cache.is_readable(ptr + 1, 8, 8));
        assert!(cache.is_readable(ptr + 1, 1, 8));
        // Null and unmapped low addresses rejected.
        assert!(!cache.is_readable(0, 8, 8));
        assert!(!cache.is_readable(0x1000, 8, 8));
        assert!(!cache.is_readable(0x1234_0000, 8, 8));
    }

    #[test]
    fn heading_from_quat_handles_identity_and_non_finite() {
        assert!((heading_from_quat(1.0, 0.0, 0.0, 0.0)).abs() < 1e-6);
        assert_eq!(heading_from_quat(f32::NAN, 0.0, 0.0, 0.0), 0.0);
        assert_eq!(heading_from_quat(1.0, f32::INFINITY, 0.0, 0.0), 0.0);
    }

    #[test]
    fn insert_nearest_keeps_k_smallest_sorted() {
        let mut buf = [(f64::INFINITY, 0u32); 3];
        let mut count = 0;
        for (d, id) in [(50.0, 1), (10.0, 2), (30.0, 3), (5.0, 4), (40.0, 5), (20.0, 6)] {
            insert_nearest(d, id, &mut buf, &mut count);
        }
        assert_eq!(count, 3);
        assert_eq!(buf.map(|(_, id)| id), [4, 2, 6]);
    }
}
