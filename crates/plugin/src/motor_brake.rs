//! Engine brake (motor brake) stage and display-state reader from Prism3D game memory.
//!
//! The public SCS Telemetry SDK only exposes `truck.brake.motor` as a boolean (`manual || toggle`), omitting both
//! the active engine brake position (`0..=engine_brake_positions`) and automatic engine brake activation. This
//! module locates the game's own Route Advisor / truck-physics code via masked instruction patterns so all struct
//! offsets are read from the running executable (ETS2 & ATS 1.62+):
//! - `core_global -> player_truck` (`+0x31b0` in 1.62)
//! - `player_truck`: manual hold (`u8`), toggle (`u8`), active level (`u32`), physics pointer
//! - `physics`: auto motor brake intensity (`f32`), engine handle -> engine data -> `engine_brake_positions` (`u32`)
//!
//! If a future game update changes any instruction shape or offset, [`locate`] logs the mismatch and [`read`]
//! returns `None`, degrading cleanly to the SCS SDK boolean without a stage number.

use std::sync::OnceLock;

use windows::Win32::System::LibraryLoader::GetModuleHandleW;

use crate::log;
use crate::navigation::Image;

/// Route Advisor HUD engine-brake block (`mov rcx, [rdi+?]; cmp [rcx+manual], r13b; jne; cmp [rcx+toggle], r13b;
/// jne; mov rax, [rdi+?]; comiss xmm8, [rax+auto]; jb; xor sil, sil; jmp; mov sil, 1; mov r9d, [rcx+level]`).
const ROUTE_ADVISOR_MOTOR_BRAKE: [Option<u8>; 51] = [
    Some(0x48),
    Some(0x8b),
    Some(0x4f),
    None,
    Some(0x44),
    Some(0x38),
    Some(0xa9),
    None,
    None,
    Some(0x00),
    Some(0x00),
    Some(0x75),
    None,
    Some(0x44),
    Some(0x38),
    Some(0xa9),
    None,
    None,
    Some(0x00),
    Some(0x00),
    Some(0x75),
    None,
    Some(0x48),
    Some(0x8b),
    Some(0x47),
    None,
    Some(0x44),
    Some(0x0f),
    Some(0x2f),
    Some(0x80),
    None,
    None,
    Some(0x00),
    Some(0x00),
    Some(0x72),
    None,
    Some(0x40),
    Some(0x32),
    Some(0xf6),
    Some(0xeb),
    None,
    Some(0x40),
    Some(0xb6),
    Some(0x01),
    Some(0x44),
    Some(0x8b),
    Some(0x89),
    None,
    None,
    Some(0x00),
    Some(0x00),
];

/// Player truck telemetry initialization wrapper (`mov rbx, [rip+core]; mov rdi, rcx; mov rbx, [rbx+truck];
/// test rbx, rbx; je; mov eax, [rbx+8]; shr eax, 1fh; test al, al; je; mov rcx, rbx; call; mov rdx, [rbx+physics]`).
const PLAYER_TRUCK: [Option<u8>; 54] = [
    Some(0x48),
    Some(0x89),
    Some(0x5c),
    Some(0x24),
    Some(0x08),
    Some(0x57),
    Some(0x48),
    Some(0x83),
    Some(0xec),
    Some(0x20),
    Some(0x48),
    Some(0x8b),
    Some(0x1d),
    None,
    None,
    None,
    None,
    Some(0x48),
    Some(0x8b),
    Some(0xf9),
    Some(0x48),
    Some(0x8b),
    Some(0x9b),
    None,
    None,
    Some(0x00),
    Some(0x00),
    Some(0x48),
    Some(0x85),
    Some(0xdb),
    Some(0x74),
    None,
    Some(0x8b),
    Some(0x43),
    Some(0x08),
    Some(0xc1),
    Some(0xe8),
    Some(0x1f),
    Some(0x84),
    Some(0xc0),
    Some(0x74),
    None,
    Some(0x48),
    Some(0x8b),
    Some(0xcb),
    Some(0xe8),
    None,
    None,
    None,
    None,
    Some(0x48),
    Some(0x8b),
    Some(0x53),
    None,
];

/// Engine brake level setter (`mov rax, [rcx+physics]; ... mov rcx, [rax+eng_handle]; call get_engine_data; ...
/// lea r11, [rax+positions]; cmp ebx, [r11]`).
const SET_MOTOR_BRAKE_LEVEL: [Option<u8>; 53] = [
    Some(0x48),
    Some(0x89),
    Some(0x5c),
    Some(0x24),
    Some(0x08),
    Some(0x89),
    Some(0x54),
    Some(0x24),
    Some(0x10),
    Some(0x57),
    Some(0x48),
    Some(0x83),
    Some(0xec),
    Some(0x50),
    Some(0x48),
    Some(0x8b),
    Some(0x41),
    None,
    Some(0x48),
    Some(0x8b),
    Some(0xf9),
    Some(0x8b),
    Some(0xda),
    Some(0x48),
    Some(0x8b),
    Some(0x88),
    None,
    None,
    Some(0x00),
    Some(0x00),
    Some(0xe8),
    None,
    None,
    None,
    None,
    Some(0x4c),
    Some(0x8d),
    Some(0x44),
    Some(0x24),
    Some(0x68),
    Some(0x0f),
    Some(0x57),
    Some(0xd2),
    Some(0x4c),
    Some(0x8d),
    Some(0x98),
    None,
    None,
    Some(0x00),
    Some(0x00),
    Some(0x41),
    Some(0x3b),
    Some(0x1b),
];

/// Prologue of `get_engine_data`: `mov [rsp+10h], rbx; push rdi; sub rsp, 20h; mov rax, [rcx+off_eng_ptr]`.
const GET_ENGINE_DATA_PREFIX: [u8; 13] = [0x48, 0x89, 0x5c, 0x24, 0x10, 0x57, 0x48, 0x83, 0xec, 0x20, 0x48, 0x8b, 0x41];

/// Snapshot of the player truck's engine brake display state from game memory.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MotorBrakeState {
    pub active: bool,
    pub level: u32,
    pub steps: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Layout {
    core_global: usize,
    off_truck: usize,
    off_physics: usize,
    off_manual: usize,
    off_toggle: usize,
    off_level: usize,
    off_auto: usize,
    off_eng_handle: usize,
    off_eng_ptr: usize,
    off_positions: usize,
}

static LAYOUT: OnceLock<Option<Layout>> = OnceLock::new();

#[inline]
fn is_valid_ptr(ptr: usize) -> bool {
    (0x10000..0x0000_7FFF_FFFF_0000).contains(&ptr) && ptr.is_multiple_of(8)
}

#[inline]
fn u32_le(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
}

#[inline]
fn i32_le(bytes: &[u8], at: usize) -> isize {
    i32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as isize
}

fn find(image: &Image) -> Option<Layout> {
    let ra_hit = image.unique_masked(&ROUTE_ADVISOR_MOTOR_BRAKE)?;
    let ra = image.code_at(ra_hit, ROUTE_ADVISOR_MOTOR_BRAKE.len())?;
    let off_manual = u32_le(ra, 7);
    let off_toggle = u32_le(ra, 16);
    let off_auto = u32_le(ra, 30);
    let off_level = u32_le(ra, 47);

    let pt_hit = image.unique_masked(&PLAYER_TRUCK)?;
    let pt = image.code_at(pt_hit, PLAYER_TRUCK.len())?;
    let core_global = (pt_hit + 17).wrapping_add_signed(i32_le(pt, 13));
    let off_truck = u32_le(pt, 23);
    let off_physics = usize::from(pt[53]);

    let set_hit = image.unique_masked(&SET_MOTOR_BRAKE_LEVEL)?;
    let set = image.code_at(set_hit, 0x58)?;
    let set_off_physics = usize::from(set[17]);
    if set_off_physics != off_physics {
        return None;
    }
    let off_eng_handle = u32_le(set, 26);
    let get_eng_fn = (set_hit + 35).wrapping_add_signed(i32_le(set, 31));
    let off_positions = u32_le(set, 46);

    // Cross-validate that `set_motor_brake_level` writes to the same `off_level` (`mov [rdi + off_level], r9d`).
    let level_bytes = (off_level as u32).to_le_bytes();
    let writes_same_level =
        set[SET_MOTOR_BRAKE_LEVEL.len()..].windows(7).any(|w| w[0..3] == [0x44, 0x89, 0x8f] && w[3..7] == level_bytes);
    if !writes_same_level {
        return None;
    }

    let eng = image.code_at(get_eng_fn, 16)?;
    if !eng.starts_with(&GET_ENGINE_DATA_PREFIX) {
        return None;
    }
    let off_eng_ptr = usize::from(eng[13]);

    if off_manual >= 0x1000
        || off_toggle >= 0x1000
        || off_level >= 0x1000
        || off_auto >= 0x10000
        || off_positions >= 0x2000
    {
        return None;
    }

    Some(Layout {
        core_global,
        off_truck,
        off_physics,
        off_manual,
        off_toggle,
        off_level,
        off_auto,
        off_eng_handle,
        off_eng_ptr,
        off_positions,
    })
}

/// Locates the engine brake state & position offsets in the running game's executable; logs whether it did.
///
/// # Safety
/// In the game's process (the plugin is loaded in it).
pub unsafe fn locate() {
    let found = LAYOUT.get_or_init(|| {
        // SAFETY: no name: the game's own executable, mapped for the process's life.
        let base = unsafe { GetModuleHandleW(None) }.ok()?.0 as usize;
        // SAFETY: `base` is the game's executable, as mapped.
        let image = unsafe { Image::of(base) }?;
        let layout = find(&image)?;
        log!(
            "motor_brake: located core +{:#x}, truck +{:#x}, level +{:#x}, auto +{:#x}, positions +{:#x}",
            layout.core_global.saturating_sub(base),
            layout.off_truck,
            layout.off_level,
            layout.off_auto,
            layout.off_positions,
        );
        Some(layout)
    });
    if found.is_none() {
        log!("motor_brake: pattern not found for this game version; engine brake stage will not be shown");
    }
}

/// Reads the player truck's current engine brake display state (`active`, `level`, `steps`) from game memory.
pub fn read() -> Option<MotorBrakeState> {
    let layout = (*LAYOUT.get()?)?;
    // SAFETY: `layout` offsets were validated against the running executable; every pointer is checked before
    // dereferencing, and reads are unaligned on valid Prism3D objects.
    unsafe {
        let core = (layout.core_global as *const usize).read_unaligned();
        if !is_valid_ptr(core) {
            return None;
        }
        let truck = ((core + layout.off_truck) as *const usize).read_unaligned();
        if !is_valid_ptr(truck) {
            return None;
        }
        let flags = ((truck + 8) as *const u32).read_unaligned();
        if (flags >> 31) == 0 {
            return None;
        }

        let manual = ((truck + layout.off_manual) as *const u8).read_unaligned() != 0;
        let toggle = ((truck + layout.off_toggle) as *const u8).read_unaligned() != 0;
        let level = ((truck + layout.off_level) as *const u32).read_unaligned();

        let mut auto_active = false;
        let mut steps = 0u32;
        let physics = ((truck + layout.off_physics) as *const usize).read_unaligned();
        if is_valid_ptr(physics) {
            let auto_val = ((physics + layout.off_auto) as *const f32).read_unaligned();
            auto_active = auto_val.is_finite() && auto_val > 0.0;

            let eng_handle = ((physics + layout.off_eng_handle) as *const usize).read_unaligned();
            if is_valid_ptr(eng_handle) {
                let eng_data = ((eng_handle + layout.off_eng_ptr) as *const usize).read_unaligned();
                if is_valid_ptr(eng_data) {
                    let eng_flags = ((eng_data + 8) as *const u32).read_unaligned();
                    if (eng_flags >> 31) != 0 {
                        steps = ((eng_data + layout.off_positions) as *const u32).read_unaligned();
                        if steps > 16 {
                            steps = 0;
                        }
                    }
                }
            }
        }

        Some(MotorBrakeState { active: manual || toggle || auto_active, level: level.min(16), steps })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::game_exes;

    #[test]
    #[ignore = "needs game executables: WESTPLAY_GAME_EXES"]
    fn finds_motor_brake_offsets_in_each_game_build() {
        for (exe, image) in game_exes() {
            let base = image.as_ptr() as usize;
            // SAFETY: `image` is laid out as a mapped PE image, alive through the search.
            let found = unsafe { Image::of(base) }.as_ref().and_then(find);
            println!("{exe}: {found:?}");
            let layout = found.unwrap_or_else(|| panic!("{exe}: motor brake pattern not found"));
            assert_eq!(layout.off_manual, 0x1cd);
            assert_eq!(layout.off_toggle, 0x1ce);
            assert_eq!(layout.off_level, 0x1d0);
            assert_eq!(layout.off_auto, 0x14a4);
            assert_eq!(layout.off_positions, 0x274);
        }
    }
}
