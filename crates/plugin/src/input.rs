//! Screen interaction: DirectInput hooks.
//!
//! The game reads the mouse through DirectInput 8. While the player holds the interaction key, these hooks
//! take it away from the game: it sees no mouse movement or buttons, so the head view stays on the screen
//! (but a button it saw go down still comes up for it: none stays held). The mouse goes to the app through
//! the bridge's pointer block instead, which drives the WestPlay screen with it. (The keyboard is the
//! `keyboard` module's when the game reads it from window messages, its profile's `device keyboard
//! \`sys.keyboard\``. A profile can read it through DirectInput instead, `di8.keyboard` (the owner's ATS one,
//! 2026-11-04): it's then kept from the same keys here, while the player types into WestPlay, and a key bound to
//! WestPlay from its press to its release, as the `keyboard` module keeps its messages ([`keybinds::taken`]).
//! Without that, ATS's Alt+1 still switched its camera: the game read the 1 from DirectInput.)
//!
//! Both ways DirectInput reports input are covered: immediate (`GetDeviceState`) and buffered
//! (`GetDeviceData`). A mouse read both ways reports each movement to both, so while one is read buffered its
//! movement is taken from there alone (under TruckersMP, which reads ETS2's mouse immediately as the game
//! reads it buffered, the cursor went twice as far). The functions hooked are those of a mouse and a keyboard
//! made through the `DirectInput8Create` the game itself gets (a DLL in the game's folder can stand in for
//! dinput8.dll and hand out devices of its own: Snowy Moon's does), each different one hooked; each device is
//! classified once by its capabilities. Only the outermost of these calls on a thread is looked at (one device's
//! function may call another's, all hooked): it's what the game gets. The game reads the mouse in its
//! own data format, so where each axis and button sits in it is asked from DirectInput rather than assumed
//! (see [`MouseLayout`]).

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use westplay_shared::{DEFAULT_INTERACTION_KEY, PointerBlock};
use windows::Win32::Devices::HumanInterfaceDevice::{
    DI8DEVTYPE_KEYBOARD, DI8DEVTYPE_MOUSE, DIDEVCAPS, DIDEVICEOBJECTDATA, DIDEVICEOBJECTINSTANCEA,
    DIDEVICEOBJECTINSTANCEW, DIGDD_PEEK, DIPH_BYOFFSET, DIRECTINPUT_VERSION, DirectInput8Create, GUID_Button,
    GUID_SysKeyboard, GUID_SysMouse, GUID_XAxis, GUID_YAxis, GUID_ZAxis, IDirectInput8A, IDirectInput8W,
    IDirectInputDevice8A, IDirectInputDevice8W,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, MAPVK_VSC_TO_VK_EX, MapVirtualKeyW};
use windows::core::{GUID, HRESULT, Interface};

use crate::hooks::{guarded, hook, vtable_entry};
use crate::{bridge, game_action, keybinds, keyboard, log, typing};

// IDirectInputDevice8 vtable slots (IUnknown = 0..2).
const VTBL_GET_DEVICE_STATE: usize = 9;
const VTBL_GET_DEVICE_DATA: usize = 10;

/// Offsets probed for objects in a mouse's data format. DirectInput's mouse formats are 16 or 20 bytes, but a
/// game may read its mouse in a bigger one: ETS2 uses a joystick-style format with the buttons past byte 64
/// (`DIJOYSTATE2` is 272 bytes).
const MAX_MOUSE_FORMAT_SIZE: u32 = 512;
/// Mouse buttons WestPlay uses: left, right, middle.
const MOUSE_BUTTONS: usize = 3;
/// `DIDFT_PSHBUTTON | DIDFT_TGLBUTTON`: the object is a button.
const DIDFT_BUTTON: u32 = 0x0c;

/// An object of a data format: its offset, type (`GUID_XAxis`, `GUID_Button`, ...) and `dwType`.
type FormatObject = (u32, GUID, u32);
const KEYBOARD_STATE_SIZE: u32 = 256;

type GetDeviceStateFn = unsafe extern "system" fn(*mut c_void, u32, *mut c_void) -> HRESULT;
type GetDeviceDataFn = unsafe extern "system" fn(*mut c_void, u32, *mut DIDEVICEOBJECTDATA, *mut u32, u32) -> HRESULT;

/// The different `GetDeviceState`s and `GetDeviceData`s there can be: the ANSI and Unicode interfaces', each a
/// mouse's and a keyboard's (they may share them or not; each different one gets its own hook).
const HOOK_SLOTS: usize = 4;
static ORIG_GET_DEVICE_STATE: [AtomicUsize; HOOK_SLOTS] = [const { AtomicUsize::new(0) }; HOOK_SLOTS];
static ORIG_GET_DEVICE_DATA: [AtomicUsize; HOOK_SLOTS] = [const { AtomicUsize::new(0) }; HOOK_SLOTS];
const STATE_DETOURS: [GetDeviceStateFn; HOOK_SLOTS] =
    [get_device_state_slot::<0>, get_device_state_slot::<1>, get_device_state_slot::<2>, get_device_state_slot::<3>];
const DATA_DETOURS: [GetDeviceDataFn; HOOK_SLOTS] =
    [get_device_data_slot::<0>, get_device_data_slot::<1>, get_device_data_slot::<2>, get_device_data_slot::<3>];

thread_local! {
    /// How deep this thread is in hooked DirectInput calls: only the outermost's result is looked at.
    static DIRECTINPUT_DEPTH: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
    /// Thread-local 256-entry `DIK -> VK` lookup table keyed by `GetKeyboardLayout(0)`, avoiding per-frame
    /// `MapVirtualKeyW` calls while holding W/A/S/D.
    static DIK_VK_CACHE: std::cell::RefCell<(Option<isize>, [u16; 256])> =
        const { std::cell::RefCell::new((None, [0; 256])) };
}

/// Runs `call` (a hooked DirectInput function's original), saying whether it's the outermost on this thread.
/// Uses an RAII guard so `DIRECTINPUT_DEPTH` is restored even if `call` unwinds.
fn outermost<T>(call: impl FnOnce() -> T) -> (T, bool) {
    struct DepthGuard(u32);
    impl Drop for DepthGuard {
        fn drop(&mut self) {
            DIRECTINPUT_DEPTH.with(|d| d.set(self.0));
        }
    }
    let depth = DIRECTINPUT_DEPTH.with(|depth| depth.replace(depth.get() + 1));
    let _guard = DepthGuard(depth);
    let result = call();
    (result, depth == 0)
}

/// 256-bit mask of DirectInput keyboard keys (`DIK_` codes) whose press the game is kept from until their
/// release: down while bound to WestPlay and its binding counting ([`keybinds::taken`]).
static DIK_TAKEN: [AtomicU64; 4] = [const { AtomicU64::new(0) }; 4];

#[inline]
fn dik_taken_get(code: u32) -> bool {
    code < KEYBOARD_STATE_SIZE && (DIK_TAKEN[(code >> 6) as usize].load(Ordering::Acquire) & (1u64 << (code & 63))) != 0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DeviceKind {
    Mouse(MouseLayout),
    Keyboard,
    Other,
}

/// Where a mouse's objects sit in the data format the game set for it: offsets into its device state, which
/// are also the `dwOfs` of its buffered events. Axes are 4-byte relative counts, buttons one byte (pressed
/// = 0x80).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct MouseLayout {
    x: Option<u32>,
    y: Option<u32>,
    wheel: Option<u32>,
    buttons: [Option<u32>; MOUSE_BUTTONS],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MouseObject {
    X,
    Y,
    Wheel,
    Button(usize),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ProbeInterface {
    Unknown,
    Unicode,
    Ansi,
}

impl MouseLayout {
    /// The object at this offset of the data format, if it's one WestPlay uses.
    fn object(&self, offset: u32) -> Option<MouseObject> {
        let at = Some(offset);
        if at == self.x {
            Some(MouseObject::X)
        } else if at == self.y {
            Some(MouseObject::Y)
        } else if at == self.wheel {
            Some(MouseObject::Wheel)
        } else {
            self.buttons.iter().position(|button| *button == at).map(MouseObject::Button)
        }
    }

    /// Asks DirectInput what the device's current data format holds at each offset. Locks onto the first
    /// succeeding COM interface (Unicode or ANSI) so empty offsets don't trigger ~500 failed fallback calls.
    ///
    /// # Safety
    /// `device` is a live DirectInput device (the game's, as its own call passed it).
    unsafe fn probe(device: *mut c_void) -> Self {
        // SAFETY: a live DirectInput device (the caller's contract).
        unsafe {
            let mut iface = ProbeInterface::Unknown;
            let mut objects: Vec<FormatObject> = Vec::new();
            for offset in 0..MAX_MOUSE_FORMAT_SIZE {
                if let Some((kind, object_type)) = object_at(device, offset, &mut iface) {
                    objects.push((offset, kind, object_type));
                }
            }
            log!(
                "mouse data format: {}",
                objects
                    .iter()
                    .map(|(offset, kind, t)| format!("{offset}: {kind:?} {t:#x}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            Self::from_objects(&objects)
        }
    }

    /// The layout of a data format holding these objects. Buttons are told apart by their order: DirectInput
    /// numbers a mouse's objects in one sequence (the system mouse's buttons come after its three axes), so
    /// the lowest-numbered button is the left one, then right, then middle.
    fn from_objects(objects: &[FormatObject]) -> Self {
        let mut layout = Self::default();
        let mut buttons = Vec::new();
        for &(offset, kind, object_type) in objects {
            match kind {
                kind if kind == GUID_XAxis => layout.x = Some(offset),
                kind if kind == GUID_YAxis => layout.y = Some(offset),
                kind if kind == GUID_ZAxis => layout.wheel = Some(offset),
                kind if kind == GUID_Button || object_type & DIDFT_BUTTON != 0 => {
                    // DIDFT_GETINSTANCE: the object's number.
                    buttons.push(((object_type >> 8) & 0xffff, offset));
                }
                _ => {}
            }
        }
        buttons.sort_unstable();
        for (slot, (_, offset)) in layout.buttons.iter_mut().zip(buttons) {
            *slot = Some(offset);
        }
        layout
    }
}

/// The type (`GUID_XAxis`, `GUID_Button`, ...) and `dwType` of the object at `offset` of the device's data
/// format. The Unicode and ANSI interfaces take differently sized structures; once one succeeds, `iface` pins it.
///
/// # Safety
/// As [`MouseLayout::probe`].
unsafe fn object_at(device: *mut c_void, offset: u32, iface: &mut ProbeInterface) -> Option<(GUID, u32)> {
    // SAFETY: a live DirectInput device (the caller's contract); the infos are locals with their sizes set, as
    // the calls require (all zeros is valid for them).
    unsafe {
        if *iface != ProbeInterface::Ansi {
            let unicode = IDirectInputDevice8W::from_raw_borrowed(&device)?;
            let mut info: DIDEVICEOBJECTINSTANCEW = std::mem::zeroed();
            info.dwSize = size_of::<DIDEVICEOBJECTINSTANCEW>() as u32;
            if unicode.GetObjectInfo(&mut info, offset, DIPH_BYOFFSET).is_ok() {
                *iface = ProbeInterface::Unicode;
                return Some((info.guidType, info.dwType));
            }
            if *iface == ProbeInterface::Unicode {
                return None;
            }
        }
        let ansi = IDirectInputDevice8A::from_raw_borrowed(&device)?;
        let mut info: DIDEVICEOBJECTINSTANCEA = std::mem::zeroed();
        info.dwSize = size_of::<DIDEVICEOBJECTINSTANCEA>() as u32;
        ansi.GetObjectInfo(&mut info, offset, DIPH_BYOFFSET).ok()?;
        *iface = ProbeInterface::Ansi;
        Some((info.guidType, info.dwType))
    }
}

/// Packs [`DeviceKind`] into a single `u64` for lock-free inline caching (tag in bits 60..62, 6x 10-bit offsets
/// in bits 0..60 with `0x3ff` = `None`).
const PACK_NONE: u64 = 0x3ff;
const PACK_TAG_OTHER: u64 = 1 << 60;
const PACK_TAG_KEYBOARD: u64 = 2 << 60;
const PACK_TAG_MOUSE: u64 = 3 << 60;

fn pack_device_kind(kind: DeviceKind) -> u64 {
    let enc = |opt: Option<u32>| opt.filter(|&v| v < 0x3ff).map_or(PACK_NONE, u64::from);
    match kind {
        DeviceKind::Other => PACK_TAG_OTHER,
        DeviceKind::Keyboard => PACK_TAG_KEYBOARD,
        DeviceKind::Mouse(l) => {
            PACK_TAG_MOUSE
                | enc(l.x)
                | (enc(l.y) << 10)
                | (enc(l.wheel) << 20)
                | (enc(l.buttons[0]) << 30)
                | (enc(l.buttons[1]) << 40)
                | (enc(l.buttons[2]) << 50)
        }
    }
}

fn unpack_device_kind(packed: u64) -> DeviceKind {
    let dec = |shift: u32| {
        let v = (packed >> shift) & 0x3ff;
        (v != PACK_NONE).then_some(v as u32)
    };
    match packed & (3 << 60) {
        PACK_TAG_KEYBOARD => DeviceKind::Keyboard,
        PACK_TAG_MOUSE => DeviceKind::Mouse(MouseLayout {
            x: dec(0),
            y: dec(10),
            wheel: dec(20),
            buttons: [dec(30), dec(40), dec(50)],
        }),
        _ => DeviceKind::Other,
    }
}

const DEV_CACHE_SLOTS: usize = 8;
static DEV_CACHE_ADDR: [AtomicUsize; DEV_CACHE_SLOTS] = [const { AtomicUsize::new(0) }; DEV_CACHE_SLOTS];
static DEV_CACHE_KIND: [AtomicU64; DEV_CACHE_SLOTS] = [const { AtomicU64::new(0) }; DEV_CACHE_SLOTS];
static DEVICE_KINDS: LazyLock<Mutex<HashMap<usize, DeviceKind>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Lock-free inline cache for `GAME_HELD` (typically 1 mouse device), with `HashMap` fallback for >4 mice.
const MOUSE_CACHE_SLOTS: usize = 4;
static GAME_HELD_ADDR: [AtomicUsize; MOUSE_CACHE_SLOTS] = [const { AtomicUsize::new(0) }; MOUSE_CACHE_SLOTS];
static GAME_HELD_BITS: [AtomicU8; MOUSE_CACHE_SLOTS] = [const { AtomicU8::new(0) }; MOUSE_CACHE_SLOTS];
static GAME_HELD: LazyLock<Mutex<HashMap<usize, u8>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

static ACTIVE: AtomicBool = AtomicBool::new(false);

/// When each mouse was last read buffered for real (not peeked), as a `GetTickCount64().max(1)` timestamp:
/// its movement and wheel are then taken from those reads alone, its immediate reads giving only its buttons.
static BUFFERED_ADDR: [AtomicUsize; MOUSE_CACHE_SLOTS] = [const { AtomicUsize::new(0) }; MOUSE_CACHE_SLOTS];
static BUFFERED_MS: [AtomicU64; MOUSE_CACHE_SLOTS] = [const { AtomicU64::new(0) }; MOUSE_CACHE_SLOTS];
static BUFFERED_READ: LazyLock<Mutex<HashMap<usize, u64>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// How recently (ms) a buffered read leaves a mouse's immediate movement out (the game reads it every frame).
const BUFFERED_RECENT_MS: u64 = 500;

/// Whether a mouse's immediate read moves the screen's cursor: not while it's read buffered too (each way
/// reports every movement).
fn immediate_moves(last_buffered_ms: Option<u64>, now_ms: u64) -> bool {
    last_buffered_ms.is_none_or(|at| now_ms.saturating_sub(at) >= BUFFERED_RECENT_MS)
}

fn note_buffered_read(addr: usize, now_ms: u64) {
    let ts = now_ms.max(1);
    for i in 0..MOUSE_CACHE_SLOTS {
        let cur = BUFFERED_ADDR[i].load(Ordering::Acquire);
        if cur == addr {
            BUFFERED_MS[i].store(ts, Ordering::Release);
            return;
        }
        if cur == 0 && BUFFERED_ADDR[i].compare_exchange(0, addr, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            BUFFERED_MS[i].store(ts, Ordering::Release);
            return;
        }
    }
    BUFFERED_READ.lock().unwrap_or_else(|e| e.into_inner()).insert(addr, ts);
}

fn last_buffered_read(addr: usize) -> Option<u64> {
    for i in 0..MOUSE_CACHE_SLOTS {
        let cur = BUFFERED_ADDR[i].load(Ordering::Acquire);
        if cur == addr {
            let ts = BUFFERED_MS[i].load(Ordering::Acquire);
            return (ts != 0).then_some(ts);
        }
        if cur == 0 {
            return None;
        }
    }
    BUFFERED_READ.lock().unwrap_or_else(|e| e.into_inner()).get(&addr).copied()
}

fn game_held_load(addr: usize) -> (Option<usize>, u8) {
    for i in 0..MOUSE_CACHE_SLOTS {
        let cur = GAME_HELD_ADDR[i].load(Ordering::Acquire);
        if cur == addr {
            return (Some(i), GAME_HELD_BITS[i].load(Ordering::Acquire));
        }
        if cur == 0 && GAME_HELD_ADDR[i].compare_exchange(0, addr, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            return (Some(i), GAME_HELD_BITS[i].load(Ordering::Acquire));
        }
    }
    let val = *GAME_HELD.lock().unwrap_or_else(|e| e.into_inner()).entry(addr).or_default();
    (None, val)
}

fn game_held_store(slot: Option<usize>, addr: usize, bits: u8) {
    if let Some(i) = slot {
        if GAME_HELD_BITS[i].load(Ordering::Relaxed) != bits {
            GAME_HELD_BITS[i].store(bits, Ordering::Release);
        }
    } else {
        GAME_HELD.lock().unwrap_or_else(|e| e.into_inner()).insert(addr, bits);
    }
}

/// # Safety
/// In the game's process, before the hooks are switched on ([`crate::hooks::enable_all`]).
pub unsafe fn install() -> Result<(), String> {
    // SAFETY: throwaway DirectInput objects made here, only to read where their functions are: dinput8.dll's
    // own, hooked with detours of their exact signatures (below), and valid after the objects go.
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandleW: {e}"))?;
        let mut unicode: Option<IDirectInput8W> = None;
        DirectInput8Create(
            instance.into(),
            DIRECTINPUT_VERSION,
            &IDirectInput8W::IID,
            &mut unicode as *mut _ as _,
            None,
        )
        .map_err(|e| format!("DirectInput8Create (W): {e}"))?;
        let mut ansi: Option<IDirectInput8A> = None;
        DirectInput8Create(instance.into(), DIRECTINPUT_VERSION, &IDirectInput8A::IID, &mut ansi as *mut _ as _, None)
            .map_err(|e| format!("DirectInput8Create (A): {e}"))?;
        let (Some(unicode), Some(ansi)) = (unicode, ansi) else {
            return Err("DirectInput8Create returned null".into());
        };

        // A mouse and a keyboard of each interface: where their functions are (DirectInput's own, or those of
        // whatever stands in for it in the game's folder), valid after these throwaway objects are released.
        let mut found: Vec<(usize, usize, String)> = Vec::new();
        for (device, name) in [(GUID_SysMouse, "mouse"), (GUID_SysKeyboard, "keyboard")] {
            let mut device_w: Option<IDirectInputDevice8W> = None;
            unicode.CreateDevice(&device, &mut device_w, None).map_err(|e| format!("CreateDevice {name} (W): {e}"))?;
            let mut device_a: Option<IDirectInputDevice8A> = None;
            ansi.CreateDevice(&device, &mut device_a, None).map_err(|e| format!("CreateDevice {name} (A): {e}"))?;
            let (Some(device_w), Some(device_a)) = (device_w, device_a) else {
                return Err(format!("CreateDevice {name} returned null"));
            };
            for (raw, interface) in [(device_w.as_raw(), "W"), (device_a.as_raw(), "A")] {
                let (state, data) = (vtable_entry(raw, VTBL_GET_DEVICE_STATE), vtable_entry(raw, VTBL_GET_DEVICE_DATA));
                found.push((state, data, format!("IDirectInputDevice8{interface} ({name})")));
            }
        }
        let (mut states, mut datas): (Vec<usize>, Vec<usize>) = (Vec::new(), Vec::new());
        for (state, data, name) in &found {
            if !states.contains(state) {
                let slot = states.len();
                states.push(*state);
                let name = format!("{name}::GetDeviceState");
                hook(*state, STATE_DETOURS[slot] as *mut c_void, &ORIG_GET_DEVICE_STATE[slot], &name)?;
            }
            if !datas.contains(data) {
                let slot = datas.len();
                datas.push(*data);
                let name = format!("{name}::GetDeviceData");
                hook(*data, DATA_DETOURS[slot] as *mut c_void, &ORIG_GET_DEVICE_DATA[slot], &name)?;
            }
        }
        Ok(())
    }
}

/// # Safety
/// Called in place of the `GetDeviceState` hooked in slot `N`, with its arguments.
unsafe extern "system" fn get_device_state_slot<const N: usize>(
    device: *mut c_void,
    size: u32,
    data: *mut c_void,
) -> HRESULT {
    // SAFETY: as `get_device_state` asks: its own trampoline, and the game's arguments.
    unsafe { get_device_state(&ORIG_GET_DEVICE_STATE[N], device, size, data) }
}

/// # Safety
/// Called in place of the `GetDeviceData` hooked in slot `N`, with its arguments.
unsafe extern "system" fn get_device_data_slot<const N: usize>(
    device: *mut c_void,
    object_size: u32,
    data: *mut DIDEVICEOBJECTDATA,
    count: *mut u32,
    flags: u32,
) -> HRESULT {
    // SAFETY: as `get_device_data` asks: its own trampoline, and the game's arguments.
    unsafe { get_device_data(&ORIG_GET_DEVICE_DATA[N], device, object_size, data, count, flags) }
}

/// # Safety
/// `original` holds a `GetDeviceState` trampoline; the rest are the game's arguments to it.
unsafe fn get_device_state(original: &AtomicUsize, device: *mut c_void, size: u32, data: *mut c_void) -> HRESULT {
    // SAFETY: the trampoline was stored before the hooks were switched on (`install`, then `enable_all`), so it's
    // the original function, called with the caller's arguments as they came. The state is looked at only once
    // it's filled (`data` set).
    unsafe {
        let original: GetDeviceStateFn = std::mem::transmute(original.load(Ordering::Acquire));
        let (result, outermost) = outermost(|| original(device, size, data));
        if outermost && result.is_ok() && !data.is_null() {
            guarded(|| on_device_state(device, size, data as *mut u8));
        }
        result
    }
}

/// # Safety
/// `original` holds a `GetDeviceData` trampoline; the rest are the game's arguments to it.
unsafe fn get_device_data(
    original: &AtomicUsize,
    device: *mut c_void,
    object_size: u32,
    data: *mut DIDEVICEOBJECTDATA,
    count: *mut u32,
    flags: u32,
) -> HRESULT {
    // SAFETY: the trampoline was stored before the hooks were switched on (`install`, then `enable_all`), so it's
    // the original function, called with the caller's arguments as they came. The events are looked at only
    // once counted (`count` set).
    unsafe {
        let capacity = if !count.is_null() { *count } else { 0 };
        let original: GetDeviceDataFn = std::mem::transmute(original.load(Ordering::Acquire));
        let (result, outermost) = outermost(|| original(device, object_size, data, count, flags));
        if outermost && result.is_ok() && !count.is_null() {
            guarded(|| on_device_data(device, object_size, data, count, capacity, flags));
        }
        result
    }
}

/// Immediate input: the device's whole current state.
///
/// # Safety
/// `state` is `size` bytes of `device`'s state, just filled by the original `GetDeviceState`.
unsafe fn on_device_state(device: *mut c_void, size: u32, state: *mut u8) {
    // SAFETY: `state` is `size` bytes the original call just filled; every read and write stays within them
    // (each axis and button checked against `size`).
    unsafe {
        let kind = device_kind(device);
        match kind {
            DeviceKind::Keyboard => {
                if size == KEYBOARD_STATE_SIZE {
                    let hidden_dik = game_action::hidden_dik();
                    if typing::typing() {
                        for code in 0..KEYBOARD_STATE_SIZE {
                            let key = state.add(code as usize);
                            let typed = !typing::stays_the_games_scancode(code);
                            if typed || dik_taken(code, *key & 0x80 != 0) || (hidden_dik != 0 && code == hidden_dik) {
                                *key = 0;
                            }
                        }
                    } else {
                        // Fast 64-bit chunk scan: skips all 8-key groups with no pressed keys and no taken bits.
                        // Query `GetKeyboardLayout(0)` once per poll instead of per held key.
                        let mut hkl: Option<isize> = None;
                        for chunk in 0..32usize {
                            let keys_word = (state.add(chunk * 8) as *const u64).read_unaligned();
                            let taken_word = DIK_TAKEN[chunk / 8].load(Ordering::Relaxed);
                            let taken_byte = (taken_word >> ((chunk % 8) * 8)) as u8;
                            if (keys_word & 0x8080_8080_8080_8080) == 0 && taken_byte == 0 {
                                continue;
                            }
                            let base = chunk * 8;
                            for bit in 0..8usize {
                                let code = (base + bit) as u32;
                                let key = state.add(base + bit);
                                if dik_taken_with_layout(code, *key & 0x80 != 0, &mut hkl) {
                                    *key = 0;
                                }
                            }
                        }
                        if hidden_dik != 0 && hidden_dik < KEYBOARD_STATE_SIZE {
                            *state.add(hidden_dik as usize) = 0;
                        }
                    }
                    game_action::apply_dinput_state(std::slice::from_raw_parts_mut(state, size as usize));
                }
            }
            DeviceKind::Other => {}
            DeviceKind::Mouse(layout) => {
                if !interaction_active() {
                    return;
                }
                let axis = |offset: Option<u32>| match offset {
                    Some(offset) if offset + 4 <= size => (state.add(offset as usize) as *const i32).read_unaligned(),
                    _ => 0,
                };
                let (x, y) = (axis(layout.x), axis(layout.y));
                let buffered = last_buffered_read(device as usize);
                let moves = immediate_moves(buffered, bridge::tick_count_ms());
                SOURCES.state(x, y, moves);
                if moves {
                    take_mouse(x, y, axis(layout.wheel));
                }
                let mut buttons = 0;
                for (index, offset) in layout.buttons.iter().enumerate() {
                    if let Some(offset) = *offset
                        && offset < size
                        && *state.add(offset as usize) & 0x80 != 0
                    {
                        buttons |= 1 << index;
                    }
                }
                set_buttons(buttons);
                std::ptr::write_bytes(state, 0, size as usize);
            }
        }
    }
}

/// Buffered input: events since the last read. While interacting, the mouse's go to the screen, and the
/// game gets none of them but the releases of buttons it saw go down; while the player types into WestPlay, a
/// keyboard's lose every key but the game's own.
///
/// # Safety
/// The game's arguments after the original `GetDeviceData` filled them: `count` set, and `data` (if
/// any) holding that many events of `object_size` bytes.
unsafe fn on_device_data(
    device: *mut c_void,
    object_size: u32,
    data: *mut DIDEVICEOBJECTDATA,
    count: *mut u32,
    capacity: u32,
    flags: u32,
) {
    // SAFETY: `count` events of `object_size` bytes each are what the original call just wrote into `data`
    // (their size checked to hold an event's head); only those are read, and fewer kept.
    unsafe {
        let kind = device_kind(device);
        let peek = flags & DIGDD_PEEK != 0;
        match kind {
            DeviceKind::Other => {}
            DeviceKind::Mouse(layout) => {
                if !peek {
                    note_buffered_read(device as usize, bridge::tick_count_ms());
                }
                let interacting = interaction_active();
                if data.is_null() || (object_size as usize) < EVENT_HEAD {
                    if interacting {
                        *count = 0;
                    }
                    return;
                }
                let event_count = *count as usize;
                if event_count == 0 {
                    return;
                }
                let events = std::slice::from_raw_parts_mut(data as *mut u8, event_count * object_size as usize);
                let (slot, mut now_held) = game_held_load(device as usize);
                if interacting && !peek {
                    SOURCES.buffered_read();
                }
                let mut batch_dx = 0i32;
                let mut batch_dy = 0i32;
                let mut batch_wheel = 0i32;
                let mut batch_move_events = 0u64;
                let mut batch_move_counts = 0u64;
                let kept = retain_events(events, object_size as usize, |offset, value| {
                    let object = layout.object(offset);
                    if interacting && !peek {
                        match object {
                            Some(MouseObject::X) => {
                                let d = value as i32;
                                batch_dx = batch_dx.wrapping_add(d);
                                batch_move_events += 1;
                                batch_move_counts += u64::from(d.unsigned_abs());
                            }
                            Some(MouseObject::Y) => {
                                let d = value as i32;
                                batch_dy = batch_dy.wrapping_add(d);
                                batch_move_events += 1;
                                batch_move_counts += u64::from(d.unsigned_abs());
                            }
                            Some(MouseObject::Wheel) => {
                                batch_wheel = batch_wheel.wrapping_add(value as i32);
                            }
                            Some(MouseObject::Button(index)) => {
                                if let Some(pointer) = pointer_block() {
                                    if value & 0x80 != 0 {
                                        pointer.buttons.fetch_or(1 << index, Ordering::AcqRel);
                                    } else {
                                        pointer.buttons.fetch_and(!(1 << index), Ordering::AcqRel);
                                    }
                                }
                            }
                            None => {}
                        }
                    }
                    game_gets(object, value & 0x80 != 0, interacting, &mut now_held)
                });
                if interacting && !peek {
                    if batch_move_events > 0 {
                        SOURCES.buffered_events.fetch_add(batch_move_events, Ordering::Relaxed);
                        SOURCES.buffered_counts.fetch_add(batch_move_counts, Ordering::Relaxed);
                    }
                    if batch_dx != 0 || batch_dy != 0 || batch_wheel != 0 {
                        take_mouse(batch_dx, batch_dy, batch_wheel);
                    }
                }
                if !peek {
                    game_held_store(slot, device as usize, now_held);
                }
                *count = kept as u32;
            }
            DeviceKind::Keyboard => {
                if data.is_null() || (object_size as usize) < EVENT_HEAD {
                    return;
                }
                let event_count = *count as usize;
                let mut kept = if event_count == 0 {
                    0
                } else {
                    let events = std::slice::from_raw_parts_mut(data as *mut u8, event_count * object_size as usize);
                    let typing = typing::typing();
                    let hidden_dik = game_action::hidden_dik();
                    let mut hkl: Option<isize> = None;
                    retain_events(events, object_size as usize, |offset, value| {
                        let typed = typing && !typing::stays_the_games_scancode(offset);
                        // A peek is looked at again when it's read: it doesn't press or release anything yet.
                        let taken = offset < KEYBOARD_STATE_SIZE
                            && if peek {
                                dik_taken_get(offset)
                                    || (value & 0x80 != 0 && keybinds::taken(vk_of_dik(offset, &mut hkl)))
                            } else {
                                dik_taken(offset, value & 0x80 != 0)
                            };
                        !typed && !taken && !(hidden_dik != 0 && offset == hidden_dik)
                    })
                };
                if !peek
                    && capacity != u32::MAX
                    && (object_size as usize) >= size_of::<DIDEVICEOBJECTDATA>()
                    && kept < capacity as usize
                {
                    let room = (capacity as usize) - kept;
                    let injected = game_action::drain_dinput_events(room);
                    for (dik, down, seq) in injected {
                        let dst = (data as *mut u8).add(kept * object_size as usize);
                        std::ptr::write_bytes(dst, 0, object_size as usize);
                        let ev = &mut *(dst as *mut DIDEVICEOBJECTDATA);
                        ev.dwOfs = u32::from(dik);
                        ev.dwData = if down { 0x80 } else { 0 };
                        ev.dwSequence = seq;
                        kept += 1;
                    }
                }
                *count = kept as u32;
            }
        }
    }
}

/// Whether the game is kept from the DirectInput keyboard's key `code` (a `DIK_` code) now, it being `down` or
/// not: a press of a key bound to WestPlay while its binding counts is WestPlay's until the key is up again, its
/// release included (as the `keyboard` module keeps a message's whole press from the game).
fn dik_taken(code: u32, down: bool) -> bool {
    let mut hkl = None;
    dik_taken_with_layout(code, down, &mut hkl)
}

fn dik_taken_with_layout(code: u32, down: bool, hkl_cache: &mut Option<isize>) -> bool {
    if code >= KEYBOARD_STATE_SIZE {
        return false;
    }
    let word = &DIK_TAKEN[(code >> 6) as usize];
    let bit = 1u64 << (code & 63);
    if !down {
        if (word.load(Ordering::Relaxed) & bit) == 0 {
            return false;
        }
        return (word.fetch_and(!bit, Ordering::AcqRel) & bit) != 0;
    }
    if (word.load(Ordering::Acquire) & bit) == 0 {
        if keybinds::taken(vk_of_dik(code, hkl_cache)) {
            word.fetch_or(bit, Ordering::AcqRel);
            return true;
        }
        return false;
    }
    true
}

/// The virtual-key code of the DirectInput keyboard's key `code`: its scan code (`DIK_` codes are scan codes,
/// 0x80 set for an extended key), cached per active thread keyboard layout (`GetKeyboardLayout(0)`).
fn vk_of_dik(code: u32, hkl_cache: &mut Option<isize>) -> u32 {
    if code >= KEYBOARD_STATE_SIZE {
        return 0;
    }
    // SAFETY: `GetKeyboardLayout(0)` queries the calling thread's active keyboard layout handle.
    let hkl = *hkl_cache.get_or_insert_with(|| unsafe { GetKeyboardLayout(0) }.0 as isize);
    DIK_VK_CACHE.with(|cell| {
        let mut cache = cell.borrow_mut();
        if cache.0 != Some(hkl) {
            for dik in 0..KEYBOARD_STATE_SIZE {
                let scancode = (dik & 0x7f) | if dik & 0x80 != 0 { 0xe000 } else { 0 };
                // SAFETY: a plain lookup, no pointers.
                cache.1[dik as usize] = unsafe { MapVirtualKeyW(scancode, MAPVK_VSC_TO_VK_EX) } as u16;
            }
            cache.0 = Some(hkl);
        }
        u32::from(cache.1[code as usize])
    })
}

/// The bytes of a buffered event read: its object's offset and its value, the fields every version of the
/// struct starts with (it may be DirectX 3's shorter one).
const EVENT_HEAD: usize = 8;

/// Keeps the buffered events `keep` says yes to (given each one's object offset and value), packed at the
/// front of `events` in their order (each `size` bytes, at least [`EVENT_HEAD`]); returns how many.
fn retain_events(events: &mut [u8], size: usize, mut keep: impl FnMut(u32, u32) -> bool) -> usize {
    let mut kept = 0;
    for index in 0..events.len() / size {
        let at = index * size;
        let word =
            |from: usize| u32::from_le_bytes([events[from], events[from + 1], events[from + 2], events[from + 3]]);
        let (offset, value) = (word(at), word(at + 4));
        if keep(offset, value) {
            if kept != index {
                events.copy_within(at..at + size, kept * size);
            }
            kept += 1;
        }
    }
    kept
}

/// Whether a mouse event goes to the game, keeping track in `held` of the buttons it has seen go down: all
/// of them while the player isn't using the screen; while they are, only the release of a button it holds.
fn game_gets(object: Option<MouseObject>, pressed: bool, interacting: bool, held: &mut u8) -> bool {
    match object {
        Some(MouseObject::Button(index)) => {
            let bit = 1 << index;
            if !interacting {
                if pressed {
                    *held |= bit
                } else {
                    *held &= !bit
                }
                true
            } else if !pressed && *held & bit != 0 {
                *held &= !bit;
                true
            } else {
                false
            }
        }
        _ => !interacting,
    }
}

/// Where the screen's mouse movement came from while the player used the screen, logged when they stop: the
/// immediate reads (`GetDeviceState`) and the buffered ones (`GetDeviceData`), how many and how much movement
/// (mouse counts, x and y added up unsigned), and the immediate movement left out, the mouse being read
/// buffered too ([`immediate_moves`]).
struct MouseSources {
    state_reads: AtomicU64,
    state_moving: AtomicU64,
    state_counts: AtomicU64,
    state_left_out: AtomicU64,
    buffered_reads: AtomicU64,
    buffered_events: AtomicU64,
    buffered_counts: AtomicU64,
}

static SOURCES: MouseSources = MouseSources {
    state_reads: AtomicU64::new(0),
    state_moving: AtomicU64::new(0),
    state_counts: AtomicU64::new(0),
    state_left_out: AtomicU64::new(0),
    buffered_reads: AtomicU64::new(0),
    buffered_events: AtomicU64::new(0),
    buffered_counts: AtomicU64::new(0),
};

impl MouseSources {
    fn state(&self, x: i32, y: i32, taken: bool) {
        self.state_reads.fetch_add(1, Ordering::Relaxed);
        if x != 0 || y != 0 {
            let counts = u64::from(x.unsigned_abs() + y.unsigned_abs());
            self.state_moving.fetch_add(1, Ordering::Relaxed);
            self.state_counts.fetch_add(counts, Ordering::Relaxed);
            if !taken {
                self.state_left_out.fetch_add(counts, Ordering::Relaxed);
            }
        }
    }

    fn buffered_read(&self) {
        self.buffered_reads.fetch_add(1, Ordering::Relaxed);
    }

    /// Logs what came since the last time, and starts again.
    fn log_and_reset(&self) {
        let take = |counter: &AtomicU64| counter.swap(0, Ordering::Relaxed);
        log!(
            "mouse while interacting: immediate reads {} ({} with movement, {} counts, {} left out), buffered reads {} ({} movement events, {} counts)",
            take(&self.state_reads),
            take(&self.state_moving),
            take(&self.state_counts),
            take(&self.state_left_out),
            take(&self.buffered_reads),
            take(&self.buffered_events),
            take(&self.buffered_counts)
        );
    }
}

/// Whether the player is using the screen: WestPlay is on it and the interaction key (the player's choice,
/// through the bridge) is held, or toggled on. Publishes changes to the app. Without WestPlay on the screen,
/// the key takes nothing from the game.
pub fn interaction_active() -> bool {
    // Never while the game is paused: its menu and its map are used with the mouse (owner 2026-10-21: toggled
    // on, the menu couldn't be used).
    let active = bridge::screen_on() && !crate::telemetry::paused() && interaction_key_held();
    if ACTIVE.load(Ordering::Relaxed) != active && ACTIVE.swap(active, Ordering::AcqRel) != active {
        log!("screen interaction {}", if active { "on" } else { "off" });
        if !active {
            SOURCES.log_and_reset();
        }
        if let Some(pointer) = pointer_block() {
            if !active {
                pointer.buttons.store(0, Ordering::Release);
            }
            pointer.active.store(active as u32, Ordering::Release);
        }
    }
    active
}

/// Whether the interaction key says the screen is used, whether or not WestPlay is on it: held, or (the
/// player's choice) toggled on.
fn interaction_key_held() -> bool {
    if toggle_mode() { TOGGLED.load(Ordering::Acquire) } else { interaction_key_down() }
}

/// Whether the interaction key is down.
fn interaction_key_down() -> bool {
    let key = match bridge::get().map(|bridge| bridge.host.interaction_key.load(Ordering::Acquire)) {
        Some(key) if key != 0 => key,
        _ => DEFAULT_INTERACTION_KEY,
    };
    keyboard::raw_async_key_state(key as i32) as u16 & 0x8000 != 0
}

/// Whether the interaction key is pressed once to use the screen and again to stop, rather than held.
fn toggle_mode() -> bool {
    bridge::get().is_some_and(|bridge| bridge.host.interaction_toggle.load(Ordering::Acquire) == 1)
}

/// In toggle mode: whether the player has turned using the screen on.
static TOGGLED: AtomicBool = AtomicBool::new(false);
/// Whether the interaction key was down at the last frame.
static KEY_WAS_DOWN: AtomicBool = AtomicBool::new(false);

/// Turns off toggle-mode screen interaction immediately (e.g. before injecting a game UI action).
pub fn cancel_toggle() {
    TOGGLED.store(false, Ordering::Release);
}

/// Once a frame: in toggle mode, each press of the interaction key turns using the screen on or off. It's
/// off whenever WestPlay isn't on the screen, and as the game pauses.
pub fn on_frame() {
    if !toggle_mode() {
        if TOGGLED.load(Ordering::Relaxed) && TOGGLED.swap(false, Ordering::AcqRel) {
            log!("screen use toggled off: held mode");
        }
        return;
    }
    let pressed = newly_down(&KEY_WAS_DOWN, interaction_key_down());
    let off = if !bridge::screen_on() {
        Some("WestPlay not on the screen")
    } else if crate::telemetry::paused() {
        // Its menu wants the mouse; back in the game, a press uses the screen again.
        Some("the game paused")
    } else {
        None
    };
    if let Some(why) = off {
        if TOGGLED.load(Ordering::Relaxed) && TOGGLED.swap(false, Ordering::AcqRel) {
            log!("screen use toggled off: {why}");
        }
        return;
    }
    if pressed {
        TOGGLED.fetch_xor(true, Ordering::AcqRel);
    }
}

/// Whether a key is down now and wasn't at the last look (`was_down`, which takes `down` for the next). The
/// last look is kept whatever it was: kept only while the key was down (`down && !was_down.swap(down)`, the
/// swap skipped while it's up), the first release was never seen, and no press counted after the first
/// (owner 2026-10-21: toggled on, the key couldn't toggle off).
pub fn newly_down(was_down: &AtomicBool, down: bool) -> bool {
    let before = was_down.load(Ordering::Relaxed);
    if before == down {
        return false;
    }
    let prev = was_down.swap(down, Ordering::AcqRel);
    down && !prev
}

fn take_mouse(dx: i32, dy: i32, wheel: i32) {
    if let Some(pointer) = pointer_block() {
        if dx != 0 {
            pointer.dx.fetch_add(dx, Ordering::AcqRel);
        }
        if dy != 0 {
            pointer.dy.fetch_add(dy, Ordering::AcqRel);
        }
        if wheel != 0 {
            pointer.wheel.fetch_add(wheel, Ordering::AcqRel);
        }
    }
}

fn set_buttons(bits: u32) {
    if let Some(pointer) = pointer_block() {
        pointer
            .buttons
            .store(bits & (PointerBlock::LEFT | PointerBlock::RIGHT | PointerBlock::MIDDLE), Ordering::Release);
    }
}

fn pointer_block() -> Option<&'static PointerBlock> {
    bridge::get().map(|bridge| &bridge.plugin.pointer)
}

/// What kind of device this is, from its capabilities (looked up once per device and cached lock-free).
///
/// # Safety
/// `device` is a live DirectInput device (the game's, as its own call passed it).
unsafe fn device_kind(device: *mut c_void) -> DeviceKind {
    let addr = device as usize;
    for i in 0..DEV_CACHE_SLOTS {
        let cached = DEV_CACHE_ADDR[i].load(Ordering::Acquire);
        if cached == addr {
            return unpack_device_kind(DEV_CACHE_KIND[i].load(Ordering::Acquire));
        }
        if cached == 0 {
            break;
        }
    }
    // SAFETY: a live DirectInput device (the caller's contract); `caps` is a local with its size set.
    unsafe {
        let mut kinds = DEVICE_KINDS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(kind) = kinds.get(&addr) {
            return *kind;
        }
        // GetCapabilities has the same slot and signature on the ANSI and Unicode interfaces.
        let mut caps = DIDEVCAPS { dwSize: size_of::<DIDEVCAPS>() as u32, ..Default::default() };
        let kind = match IDirectInputDevice8W::from_raw_borrowed(&device).map(|d| d.GetCapabilities(&mut caps)) {
            Some(Ok(())) => match caps.dwDevType & 0xff {
                DI8DEVTYPE_MOUSE => DeviceKind::Mouse(MouseLayout::probe(device)),
                DI8DEVTYPE_KEYBOARD => DeviceKind::Keyboard,
                _ => DeviceKind::Other,
            },
            _ => DeviceKind::Other,
        };
        log!(
            "dinput device {device:p}: {kind:?} (type {:#x}, {} axes, {} buttons)",
            caps.dwDevType,
            caps.dwAxes,
            caps.dwButtons
        );
        kinds.insert(addr, kind);
        // Publish into the first free inline cache slot (kind first, then addr with Release).
        for i in 0..DEV_CACHE_SLOTS {
            if DEV_CACHE_ADDR[i].load(Ordering::Relaxed) == 0 {
                DEV_CACHE_KIND[i].store(pack_device_kind(kind), Ordering::Release);
                DEV_CACHE_ADDR[i].store(addr, Ordering::Release);
                break;
            }
        }
        kind
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The DirectInput keyboard's keys by their `DIK_` codes as key messages name them: the 1 (DIK_1), and Alt
    /// by its side (DIK_LMENU, DIK_RMENU: an extended key, 0x80 set).
    #[test]
    fn a_directinput_key_is_the_messages_key() {
        let mut hkl = None;
        assert_eq!(vk_of_dik(0x02, &mut hkl), 0x31);
        assert_eq!(vk_of_dik(0x38, &mut hkl), 0xa4);
        assert_eq!(vk_of_dik(0xb8, &mut hkl), 0xa5);
    }

    /// A DirectInput press that's WestPlay's is kept from the game until its release, the release too; then the
    /// key is the game's again. A key not bound is never kept.
    #[test]
    fn a_directinput_press_of_westplays_is_kept_to_its_release() {
        assert!(!dik_taken(0x03, true), "not bound, not WestPlay's");
        assert!(!dik_taken(0x03, false));
        DIK_TAKEN[0].fetch_or(1u64 << 0x04, Ordering::AcqRel);
        assert!(dik_taken(0x04, true), "held");
        assert!(dik_taken(0x04, false), "its release kept too");
        assert!(!dik_taken(0x04, false) && !dik_taken(0x04, true), "the game's again");
    }

    #[test]
    fn every_press_counts_once_however_many_frames_it_lasts() {
        let was_down = AtomicBool::new(false);
        let frames = [false, true, true, false, false, true, false, true, true, true, false];
        let presses: Vec<bool> = frames.iter().map(|&down| newly_down(&was_down, down)).collect();
        assert_eq!(presses.iter().filter(|&&pressed| pressed).count(), 3);
        assert_eq!(presses, [false, true, false, false, false, true, false, true, false, false, false]);
    }

    #[test]
    fn a_mouse_read_buffered_too_moves_the_cursor_from_there_alone() {
        let now = 10_000u64;
        // Never read buffered (a game reading it immediately only): its immediate reads move the cursor.
        assert!(immediate_moves(None, now));
        // Read buffered a frame ago (ETS2, while TruckersMP reads it immediately): left out.
        assert!(!immediate_moves(Some(now - 16), now));
        // Not read buffered for a while (the game stopped reading it so): taken again.
        assert!(immediate_moves(Some(now - BUFFERED_RECENT_MS), now));
    }

    #[test]
    fn orders_buttons_by_their_number_wherever_numbering_starts() {
        // ETS2's mouse: axes at 0/4/8 numbered 0-2, buttons in a joystick-style format numbered from 3.
        let button = |offset, number: u32| (offset, GUID_Button, (number << 8) | 0x04);
        let objects = [
            (0, GUID_XAxis, 0x001),
            (4, GUID_YAxis, 0x101),
            (8, GUID_ZAxis, 0x201),
            button(49, 4),
            button(48, 3),
            button(50, 5),
            button(51, 6),
        ];
        let layout = MouseLayout::from_objects(&objects);
        assert_eq!((layout.x, layout.y, layout.wheel), (Some(0), Some(4), Some(8)));
        assert_eq!(layout.buttons, [Some(48), Some(49), Some(50)]);
    }

    /// Buffered events as DirectInput lays them out: offset, value, then (in the full struct) the time, a
    /// sequence number and app data.
    fn events(list: &[(u32, u32)], size: usize) -> Vec<u8> {
        let mut bytes = vec![0xee; list.len() * size];
        for (index, (offset, value)) in list.iter().enumerate() {
            bytes[index * size..index * size + 4].copy_from_slice(&offset.to_le_bytes());
            bytes[index * size + 4..index * size + 8].copy_from_slice(&value.to_le_bytes());
            // Tag the rest so a moved event can be checked whole.
            for byte in &mut bytes[index * size + 8..(index + 1) * size] {
                *byte = index as u8;
            }
        }
        bytes
    }

    #[test]
    fn keeps_the_events_wanted_packed_in_order_whole() {
        for size in [16, 20, 24] {
            let mut data = events(&[(0, 5), (12, 0x80), (4, 7), (12, 0)], size);
            let kept = retain_events(&mut data, size, |offset, _| offset == 12);
            assert_eq!(kept, 2);
            // The two button events, moved to the front with the rest of their struct.
            assert_eq!(&data[0..8], &[12, 0, 0, 0, 0x80, 0, 0, 0]);
            assert!(data[8..size].iter().all(|&byte| byte == 1));
            assert_eq!(&data[size..size + 8], &[12, 0, 0, 0, 0, 0, 0, 0]);
            assert!(data[size + 8..2 * size].iter().all(|&byte| byte == 3));
        }
        let mut none = events(&[(0, 1)], 16);
        assert_eq!(retain_events(&mut none, 16, |_, _| false), 0);
        assert_eq!(retain_events(&mut [], 16, |_, _| true), 0);
    }

    #[test]
    fn a_button_held_before_using_the_screen_still_comes_up_for_the_game() {
        let left = Some(MouseObject::Button(0));
        let mut held = 0;
        // Driving: the game gets everything, and sees the left button go down.
        assert!(game_gets(Some(MouseObject::X), false, false, &mut held));
        assert!(game_gets(left, true, false, &mut held));
        // Then the interaction key: movement and new presses are the screen's...
        assert!(!game_gets(Some(MouseObject::X), false, true, &mut held));
        assert!(!game_gets(Some(MouseObject::Button(1)), true, true, &mut held));
        // ...but the left button's release still reaches the game, once.
        assert!(game_gets(left, false, true, &mut held));
        assert!(!game_gets(left, true, true, &mut held));
        assert!(!game_gets(left, false, true, &mut held));
        // The right button went down on the screen: its release is the screen's too.
        assert!(!game_gets(Some(MouseObject::Button(1)), false, true, &mut held));
        assert_eq!(held, 0);
    }

    #[test]
    fn recognises_buttons_by_type_when_the_format_names_no_guid() {
        let layout = MouseLayout::from_objects(&[(12, GUID::zeroed(), 0x0c)]);
        assert_eq!(layout.buttons, [Some(12), None, None]);
    }

    #[test]
    fn finds_objects_wherever_the_data_format_puts_them() {
        // A format with the buttons first and the axes after them, unlike DirectInput's own.
        let layout = MouseLayout { x: Some(8), y: Some(12), wheel: Some(16), buttons: [Some(0), Some(1), None] };
        assert_eq!(layout.object(8), Some(MouseObject::X));
        assert_eq!(layout.object(16), Some(MouseObject::Wheel));
        assert_eq!(layout.object(1), Some(MouseObject::Button(1)));
        assert_eq!(layout.object(2), None);
        assert_eq!(MouseLayout::default().object(0), None);
    }

    #[test]
    fn packs_and_unpacks_device_kinds_losslessly() {
        let layout = MouseLayout { x: Some(0), y: Some(4), wheel: Some(8), buttons: [Some(48), Some(49), None] };
        for kind in [DeviceKind::Other, DeviceKind::Keyboard, DeviceKind::Mouse(layout)] {
            assert_eq!(unpack_device_kind(pack_device_kind(kind)), kind);
        }
    }
}
