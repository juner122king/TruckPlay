//! The player's keybinds (the app's settings, through the bridge): volume up, volume down, play/pause,
//! screen brightness down and up, and previous/next track.
//!
//! Each press of a bound key, in the game with WestPlay on its screen, is counted immediately for the app,
//! which acts on it. A binding with the interaction key counts only while the player uses the screen (the key
//! held, or toggled on); one without it counts whenever, but not while the player types into WestPlay. A bound
//! key pressed while its binding counts is kept from the game, the whole press to its release (the `keyboard`
//! module asks [`take_message`] and [`taken`]), so the game never acts on it too. A mouse button bound is left
//! to the game: it reads the mouse through DirectInput, and leaves its side buttons unbound.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use westplay_shared::{KEYBIND_COUNT, Keybind, keybind_of};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    VIRTUAL_KEY, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_SHIFT,
    VK_XBUTTON2,
};

use crate::{bridge, input, keyboard, log, typing};

/// Whether each binding's key was down at the last frame.
static WAS_DOWN: [AtomicBool; KEYBIND_COUNT] = [const { AtomicBool::new(false) }; KEYBIND_COUNT];

/// 256-bit mask of non-mouse virtual-key codes currently bound in `bridge.host.keybinds`, refreshed each frame so
/// [`counts_now`] rejects unbound keys with a single atomic load.
static BOUND_VK_MASK: [AtomicU64; 4] = [const { AtomicU64::new(0) }; 4];
static BOUND_VK_MASK_READY: AtomicBool = AtomicBool::new(false);

/// Once a frame: counts each new press of a bound key whose binding counts, for the app.
pub fn on_frame(in_game: bool) {
    let Some(bridge) = bridge::get() else { return };
    // A press of WestPlay's whose release never came as a message (the window lost the keyboard): over once
    // the key is up. Empty on 99.9% of frames: exits in 4 atomic loads instead of scanning 256 slots.
    for (chunk, word) in PRESSED_FOR_WESTPLAY.iter().enumerate() {
        let mut bits = word.load(Ordering::Acquire);
        while bits != 0 {
            let tz = bits.trailing_zeros();
            let key = (chunk as u32) * 64 + tz;
            bits &= bits - 1;
            if keyboard::raw_async_key_state(key as i32) as u16 & 0x8000 == 0 {
                word.fetch_and(!(1u64 << tz), Ordering::AcqRel);
            }
        }
    }

    let host_alive = bridge::host_alive();
    let poll_keys = in_game && host_alive;
    let mut bound_mask = [0u64; 4];
    for keybind in Keybind::ALL {
        let i = keybind as usize;
        let Some((key, with_interaction_key)) = keybind_of(bridge.host.keybinds[i].load(Ordering::Acquire)) else {
            if WAS_DOWN[i].load(Ordering::Relaxed) {
                WAS_DOWN[i].store(false, Ordering::Release);
            }
            continue;
        };
        if !is_mouse_button(key) && key < 256 {
            bound_mask[(key >> 6) as usize] |= 1u64 << (key & 63);
        }
        if !poll_keys {
            if WAS_DOWN[i].load(Ordering::Relaxed) {
                WAS_DOWN[i].store(false, Ordering::Release);
            }
            continue;
        }
        let down = keyboard::raw_async_key_state(key as i32) as u16 & 0x8000 != 0;
        // First: every frame's key state is kept, whether the press counts or not.
        if input::newly_down(&WAS_DOWN[i], down) && counts(with_interaction_key) {
            bridge.plugin.keybind_presses[i].fetch_add(1, Ordering::AcqRel);
            log!("keybind {keybind:?} pressed");
        }
    }
    for (atom, bits) in BOUND_VK_MASK.iter().zip(bound_mask) {
        if atom.load(Ordering::Relaxed) != bits {
            atom.store(bits, Ordering::Release);
        }
    }
    if !BOUND_VK_MASK_READY.load(Ordering::Relaxed) {
        BOUND_VK_MASK_READY.store(true, Ordering::Release);
    }
}

/// Whether a binding counts now: with WestPlay on the screen, and either the screen in use (one with the
/// interaction key — `interaction_active` already checks `screen_on`) or the player not typing into WestPlay.
fn counts(with_interaction_key: bool) -> bool {
    if with_interaction_key { input::interaction_active() } else { bridge::screen_on() && !typing::typing() }
}

/// 256-bit mask of bound keys whose press is WestPlay's, by virtual-key code: down while their binding counted,
/// until let go. The game is kept from all of that press, not only its going down: its release and its state as
/// it's held too, however the binding counts meanwhile (the interaction key let go first). In ATS 1.62 Alt+1
/// left the cab's camera: the 1's release, or its state once Alt was up, still reached the game.
static PRESSED_FOR_WESTPLAY: [AtomicU64; 4] = [const { AtomicU64::new(0) }; 4];

#[inline]
fn pressed_get(key: u32) -> bool {
    key < 256 && (PRESSED_FOR_WESTPLAY[(key >> 6) as usize].load(Ordering::Acquire) & (1u64 << (key & 63))) != 0
}

#[inline]
fn pressed_set(key: u32) {
    if key < 256 {
        let word = &PRESSED_FOR_WESTPLAY[(key >> 6) as usize];
        let bit = 1u64 << (key & 63);
        if (word.load(Ordering::Relaxed) & bit) == 0 {
            word.fetch_or(bit, Ordering::AcqRel);
        }
    }
}

#[inline]
fn pressed_take(key: u32) -> bool {
    if key >= 256 {
        return false;
    }
    let word = &PRESSED_FOR_WESTPLAY[(key >> 6) as usize];
    let bit = 1u64 << (key & 63);
    if (word.load(Ordering::Relaxed) & bit) == 0 {
        return false;
    }
    (word.fetch_and(!bit, Ordering::AcqRel) & bit) != 0
}

#[inline]
fn bound_mask_has(key: u32) -> bool {
    key < 256 && (BOUND_VK_MASK[(key >> 6) as usize].load(Ordering::Relaxed) & (1u64 << (key & 63))) != 0
}

/// A key message's verdict (`key` its side's virtual-key code, `down` whether it's a key going down): whether
/// the game is kept from it. Going down while its binding counts, the press becomes WestPlay's
/// ([`PRESSED_FOR_WESTPLAY`]) and every message of it after is kept too; going up, it's WestPlay's no more.
pub fn take_message(key: u32, down: bool) -> bool {
    if key >= 256 {
        return false;
    }
    if !down {
        return pressed_take(key);
    }
    if pressed_get(key) {
        return true;
    }
    if counts_now(key) {
        pressed_set(key);
        return true;
    }
    false
}

/// Whether the game is kept from `key` (a virtual-key code; the generic Shift, Ctrl and Alt stand for both
/// sides) now, as its polling asks: a keyboard key bound whose binding counts, or whose press is WestPlay's.
pub fn taken(key: u32) -> bool {
    let sides = sides(key);
    let ours = pressed_get(sides[0]) || (sides[1] != sides[0] && pressed_get(sides[1]));
    ours || counts_now_sides(sides)
}

/// Whether `key` (as [`taken`] takes it) is a keyboard key bound whose binding counts now.
fn counts_now(key: u32) -> bool {
    counts_now_sides(sides(key))
}

fn counts_now_sides(sides: [u32; 2]) -> bool {
    if BOUND_VK_MASK_READY.load(Ordering::Acquire) {
        let hit = bound_mask_has(sides[0]) || (sides[1] != sides[0] && bound_mask_has(sides[1]));
        if !hit {
            return false;
        }
    }
    let Some(bridge) = bridge::get() else { return false };
    bridge.host.keybinds.iter().filter_map(|value| keybind_of(value.load(Ordering::Acquire))).any(
        |(bound, with_interaction_key)| {
            !is_mouse_button(bound) && sides.contains(&bound) && counts(with_interaction_key)
        },
    )
}

/// The keys `key` stands for: both sides for the generic Shift, Ctrl and Alt, else itself.
fn sides(key: u32) -> [u32; 2] {
    match key {
        k if k == vk(VK_SHIFT) => [vk(VK_LSHIFT), vk(VK_RSHIFT)],
        k if k == vk(VK_CONTROL) => [vk(VK_LCONTROL), vk(VK_RCONTROL)],
        k if k == vk(VK_MENU) => [vk(VK_LMENU), vk(VK_RMENU)],
        k => [k, k],
    }
}

/// The side of a key message's Shift, Ctrl or Alt (its `wParam` is the generic one), from its `lParam`:
/// right Ctrl and Alt are extended keys, right Shift has its own scan code. Any other key as it is.
pub fn sided(key: u32, lparam: isize) -> u32 {
    let extended = (lparam >> 24) & 1 != 0;
    let scancode = (lparam >> 16) & 0xff;
    match key {
        k if k == vk(VK_SHIFT) => vk(if scancode == 0x36 { VK_RSHIFT } else { VK_LSHIFT }),
        k if k == vk(VK_CONTROL) => vk(if extended { VK_RCONTROL } else { VK_LCONTROL }),
        k if k == vk(VK_MENU) => vk(if extended { VK_RMENU } else { VK_LMENU }),
        k => k,
    }
}

fn vk(key: VIRTUAL_KEY) -> u32 {
    u32::from(key.0)
}

/// Mouse buttons' virtual-key codes: left, right, (cancel,) middle, back, forward.
fn is_mouse_button(key: u32) -> bool {
    (1..=vk(VK_XBUTTON2)).contains(&key) && key != 3
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_messages_shift_ctrl_and_alt_get_their_side() {
        // Right Alt (AltGr) and right Ctrl are extended keys.
        assert_eq!(sided(0x12, 1 << 24 | 0x38 << 16), 0xa5);
        assert_eq!(sided(0x12, 0x38 << 16), 0xa4);
        assert_eq!(sided(0x11, 1 << 24 | 0x1d << 16), 0xa3);
        assert_eq!(sided(0x10, 0x36 << 16), 0xa1);
        assert_eq!(sided(0x10, 0x2a << 16), 0xa0);
        // Any other key as it is.
        assert_eq!(sided(0x31, 0x02 << 16), 0x31);
    }

    #[test]
    fn the_generic_modifiers_stand_for_both_sides() {
        assert_eq!(sides(0x11), [0xa2, 0xa3]);
        assert_eq!(sides(0x31), [0x31, 0x31]);
    }

    #[test]
    fn a_press_of_westplays_is_kept_from_the_game_to_its_release() {
        // No bridge here, so no binding counts: a press of 2 isn't WestPlay's, the game gets it.
        assert!(!take_message(0x32, true) && !take_message(0x32, false));
        // A press of 1 that went down as WestPlay's: its repeats, its state and its release are kept too, the
        // binding counting or not by then; after its release, nothing.
        pressed_set(0x31);
        assert!(take_message(0x31, true));
        assert!(taken(0x31));
        assert!(take_message(0x31, false));
        assert!(!taken(0x31) && !take_message(0x31, false) && !take_message(0x31, true));
    }

    #[test]
    fn tells_mouse_buttons_from_keys() {
        assert!(is_mouse_button(0x05) && is_mouse_button(0x06) && is_mouse_button(0x04));
        assert!(!is_mouse_button(0x03) && !is_mouse_button(0x31) && !is_mouse_button(0xa4));
    }
}
