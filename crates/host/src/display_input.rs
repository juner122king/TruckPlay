//! Out-of-process `mix display` input watcher for the Host.
//!
//! Covers vehicles and setups where D3D11 page-ID markers (`cluster_page_1..=8`) are unavailable or inactive:
//! third-party mod trucks, single-page dashboards, unpatched `.scs` archives, or exterior views.
//!
//! Uses non-exclusive background DirectInput8 (`DISCL_BACKGROUND | DISCL_NONEXCLUSIVE`) for steering wheels / button
//! boxes, `XInputGetState` for XInput gamepads, and `GetAsyncKeyState` for keyboard / mouse buttons — never touching
//! the game process's DirectInput hooks or force-feedback state.

use std::ffi::c_void;
use std::time::{Duration, Instant};

use windows::Win32::Devices::HumanInterfaceDevice::{
    DI8DEVCLASS_GAMECTRL, DIDATAFORMAT, DIDEVICEINSTANCEW, DIDFT_ANYINSTANCE, DIDFT_BUTTON, DIDFT_POV, DIDF_ABSAXIS,
    DIEDFL_ATTACHEDONLY, DIENUM_CONTINUE, DIOBJECTDATAFORMAT, DIRECTINPUT_VERSION, DISCL_BACKGROUND, DISCL_NONEXCLUSIVE,
    DirectInput8Create, GUID_Button, GUID_POV, IDirectInput8W, IDirectInputDevice8W,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::Input::XboxController::{XINPUT_STATE, XInputGetState};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, GetForegroundWindow, GetWindowThreadProcessId, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW,
};
use windows::core::{BOOL, GUID, Interface, w};

use crate::game_action::{
    DisplayBindings, DisplayInput, JoyDeviceSpec, MAX_JOY_SLOTS, ModifierCond, PovDir, PressMode,
};

const DIDFT_OPTIONAL: u32 = 0x8000_0000;

const LONG_PRESS_DURATION: Duration = Duration::from_millis(400);
const RECONNECT_BACKOFF: Duration = Duration::from_secs(5);
const JOY_POVS: usize = 4;
const JOY_BUTTONS: usize = 128;

#[repr(C)]
#[derive(Clone, Copy)]
struct JoyState {
    povs: [u32; JOY_POVS],
    buttons: [u8; JOY_BUTTONS],
}

impl Default for JoyState {
    fn default() -> Self {
        Self { povs: [u32::MAX; JOY_POVS], buttons: [0; JOY_BUTTONS] }
    }
}

fn joy_object_formats() -> [DIOBJECTDATAFORMAT; JOY_POVS + JOY_BUTTONS] {
    let pov_type = DIDFT_POV | DIDFT_ANYINSTANCE | DIDFT_OPTIONAL;
    let btn_type = DIDFT_BUTTON | DIDFT_ANYINSTANCE | DIDFT_OPTIONAL;
    let mut entries = [DIOBJECTDATAFORMAT::default(); JOY_POVS + JOY_BUTTONS];
    for (i, entry) in entries[..JOY_POVS].iter_mut().enumerate() {
        *entry = DIOBJECTDATAFORMAT {
            pguid: &GUID_POV as *const GUID,
            dwOfs: (i * size_of::<u32>()) as u32,
            dwType: pov_type,
            dwFlags: 0,
        };
    }
    for (i, entry) in entries[JOY_POVS..].iter_mut().enumerate() {
        *entry = DIOBJECTDATAFORMAT {
            pguid: &GUID_Button as *const GUID,
            dwOfs: (JOY_POVS * size_of::<u32>() + i) as u32,
            dwType: btn_type,
            dwFlags: 0,
        };
    }
    entries
}

#[derive(Clone, Debug, Default)]
struct BranchTracker {
    prev_down: bool,
    pressed_at: Option<Instant>,
    long_fired: bool,
}

impl BranchTracker {
    fn eval(&mut self, down: bool, modifier_ok: bool, mode: PressMode, now: Instant) -> bool {
        let was_down = self.prev_down;
        self.prev_down = down;
        match mode {
            PressMode::Immediate => {
                self.pressed_at = None;
                self.long_fired = false;
                down && !was_down && modifier_ok
            }
            PressMode::ShortPress => {
                if down && !was_down && modifier_ok {
                    self.pressed_at = Some(now);
                    false
                } else if !down && was_down {
                    self.pressed_at
                        .take()
                        .is_some_and(|at| now.saturating_duration_since(at) < LONG_PRESS_DURATION)
                } else {
                    if !down {
                        self.pressed_at = None;
                    }
                    false
                }
            }
            PressMode::LongPress => {
                if down && !was_down && modifier_ok {
                    self.pressed_at = Some(now);
                    self.long_fired = false;
                    false
                } else if down && !self.long_fired {
                    if self.pressed_at.is_some_and(|at| now.saturating_duration_since(at) >= LONG_PRESS_DURATION) {
                        self.long_fired = true;
                        true
                    } else {
                        false
                    }
                } else {
                    if !down {
                        self.pressed_at = None;
                        self.long_fired = false;
                    }
                    false
                }
            }
        }
    }

    fn sync(&mut self, down: bool) {
        self.prev_down = down;
        self.pressed_at = None;
        self.long_fired = false;
    }
}

struct EnumDevice {
    instance: GUID,
    product: GUID,
}

struct DirectInputBackend {
    di: IDirectInput8W,
    hwnd: HWND,
    slots: [Option<IDirectInputDevice8W>; MAX_JOY_SLOTS],
    last_resolve_at: Option<Instant>,
    devices_signature: [JoyDeviceSpec; MAX_JOY_SLOTS],
}

impl Drop for DirectInputBackend {
    fn drop(&mut self) {
        for slot in &mut self.slots {
            *slot = None;
        }
        if !self.hwnd.is_invalid() {
            // SAFETY: `self.hwnd` was created by this backend on the host STA thread.
            unsafe {
                let _ = DestroyWindow(self.hwnd);
            }
        }
    }
}

impl DirectInputBackend {
    fn new() -> Option<Self> {
        // SAFETY: creates a hidden `STATIC` window for background non-exclusive DirectInput cooperative level.
        unsafe {
            let instance = GetModuleHandleW(None).ok()?;
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("westplay-display-input"),
                WS_OVERLAPPEDWINDOW,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance.into()),
                None,
            )
            .ok()?;
            let mut di: Option<IDirectInput8W> = None;
            if DirectInput8Create(
                instance.into(),
                DIRECTINPUT_VERSION,
                &IDirectInput8W::IID,
                &mut di as *mut _ as *mut *mut c_void,
                None,
            )
            .is_err()
            {
                let _ = DestroyWindow(hwnd);
                return None;
            }
            let di = di?;
            Some(Self {
                di,
                hwnd,
                slots: Default::default(),
                last_resolve_at: None,
                devices_signature: Default::default(),
            })
        }
    }

    fn ensure_devices(&mut self, specs: &[JoyDeviceSpec; MAX_JOY_SLOTS], needed_slots: [bool; MAX_JOY_SLOTS], now: Instant) {
        let specs_changed = self.devices_signature != *specs;
        let missing_needed = needed_slots.iter().enumerate().any(|(i, &need)| need && self.slots[i].is_none());
        if !specs_changed && !missing_needed {
            return;
        }
        if !specs_changed
            && self.last_resolve_at.is_some_and(|at| now.saturating_duration_since(at) < RECONNECT_BACKOFF)
        {
            return;
        }
        self.devices_signature = specs.clone();
        self.last_resolve_at = Some(now);

        let enumerated = self.enumerate_controllers();
        for (slot_idx, (&need, spec)) in needed_slots.iter().zip(specs.iter()).enumerate() {
            if !need {
                self.slots[slot_idx] = None;
                continue;
            }
            if !specs_changed && self.slots[slot_idx].is_some() {
                continue;
            }
            self.slots[slot_idx] = self.open_slot(slot_idx, spec, &enumerated);
        }
    }

    fn enumerate_controllers(&self) -> Vec<EnumDevice> {
        let mut found: Vec<EnumDevice> = Vec::new();
        unsafe extern "system" fn callback(inst: *mut DIDEVICEINSTANCEW, ctx: *mut c_void) -> BOOL {
            // SAFETY: `inst` is provided by DirectInput and `ctx` is `&mut Vec<EnumDevice>` for this call.
            unsafe {
                if let (Some(inst), Some(list)) = (inst.as_ref(), ctx.cast::<Vec<EnumDevice>>().as_mut()) {
                    list.push(EnumDevice { instance: inst.guidInstance, product: inst.guidProduct });
                }
            }
            BOOL(DIENUM_CONTINUE as i32)
        }
        // SAFETY: `callback` only pushes to `found` during synchronous `EnumDevices`.
        unsafe {
            let _ = self.di.EnumDevices(
                DI8DEVCLASS_GAMECTRL,
                Some(callback),
                (&raw mut found).cast(),
                DIEDFL_ATTACHEDONLY,
            );
        }
        found
    }

    fn open_slot(
        &self,
        slot_idx: usize,
        spec: &JoyDeviceSpec,
        enumerated: &[EnumDevice],
    ) -> Option<IDirectInputDevice8W> {
        let matched = spec
            .di8_instance
            .and_then(|bytes| {
                let g = guid_from_bytes(bytes);
                enumerated.iter().find(|d| d.instance == g)
            })
            .or_else(|| {
                spec.di8_product.and_then(|bytes| {
                    let g = guid_from_bytes(bytes);
                    enumerated.iter().find(|d| d.product == g)
                })
            })
            .or_else(|| {
                if spec.di8_instance.is_none() && spec.di8_product.is_none() {
                    enumerated.get(slot_idx)
                } else {
                    None
                }
            })?;

        // SAFETY: creates and configures a non-exclusive background DirectInput device for polling.
        unsafe {
            let mut dev: Option<IDirectInputDevice8W> = None;
            if self.di.CreateDevice(&matched.instance, &mut dev, None).is_err() {
                return None;
            }
            let dev = dev?;
            let mut obj_formats = joy_object_formats();
            let mut fmt = DIDATAFORMAT {
                dwSize: size_of::<DIDATAFORMAT>() as u32,
                dwObjSize: size_of::<DIOBJECTDATAFORMAT>() as u32,
                dwFlags: DIDF_ABSAXIS,
                dwDataSize: size_of::<JoyState>() as u32,
                dwNumObjs: obj_formats.len() as u32,
                rgodf: obj_formats.as_mut_ptr(),
            };
            if dev.SetDataFormat(&raw mut fmt).is_err() {
                return None;
            }
            if dev.SetCooperativeLevel(self.hwnd, DISCL_BACKGROUND | DISCL_NONEXCLUSIVE).is_err() {
                return None;
            }
            let _ = dev.Acquire();
            log!("cluster: attached DirectInput controller slot {} for display key fallback", slot_idx + 1);
            Some(dev)
        }
    }

    fn read_slots(&mut self, needed_slots: [bool; MAX_JOY_SLOTS]) -> [Option<JoyState>; MAX_JOY_SLOTS] {
        let mut out = [None; MAX_JOY_SLOTS];
        for (idx, &need) in needed_slots.iter().enumerate() {
            if !need {
                continue;
            }
            let Some(dev) = &self.slots[idx] else { continue };
            // SAFETY: `state` is `JoyState` matching `joy_data_format()` (144 bytes).
            unsafe {
                if dev.Poll().is_err() {
                    let _ = dev.Acquire();
                    let _ = dev.Poll();
                }
                let mut state = JoyState::default();
                if dev.GetDeviceState(size_of::<JoyState>() as u32, (&raw mut state).cast()).is_ok() {
                    out[idx] = Some(state);
                } else {
                    let _ = dev.Acquire();
                    if dev.Poll().is_ok()
                        && dev.GetDeviceState(size_of::<JoyState>() as u32, (&raw mut state).cast()).is_ok()
                    {
                        out[idx] = Some(state);
                    } else {
                        self.slots[idx] = None;
                    }
                }
            }
        }
        out
    }
}

fn guid_from_bytes(bytes: [u8; 16]) -> GUID {
    GUID {
        data1: u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
        data2: u16::from_le_bytes([bytes[4], bytes[5]]),
        data3: u16::from_le_bytes([bytes[6], bytes[7]]),
        data4: [bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]],
    }
}

#[derive(Default)]
struct PolledSnapshot {
    joy: [Option<JoyState>; MAX_JOY_SLOTS],
    xinput: [Option<u16>; 4],
}

impl PolledSnapshot {
    fn is_down(&self, input: DisplayInput) -> bool {
        match input {
            DisplayInput::Keyboard(vk) | DisplayInput::MouseButton(vk) => {
                // SAFETY: plain Win32 async key state query.
                unsafe { GetAsyncKeyState(vk as i32) as u16 & 0x8000 != 0 }
            }
            DisplayInput::JoyButton { slot, button } => self
                .joy
                .get(slot as usize)
                .and_then(|s| s.as_ref())
                .is_some_and(|s| s.buttons.get(button as usize).is_some_and(|&v| v & 0x80 != 0)),
            DisplayInput::JoyPov { slot, pov, dir } => self
                .joy
                .get(slot as usize)
                .and_then(|s| s.as_ref())
                .and_then(|s| s.povs.get(pov as usize))
                .is_some_and(|&raw| pov_matches(raw, dir)),
            DisplayInput::XInputButton { slot, mask } => {
                self.xinput.get(slot as usize).and_then(|s| *s).is_some_and(|buttons| (buttons & mask) != 0)
            }
        }
    }
}

/// Checks whether a DirectInput POV hat value (in hundredths of a degree, `0..36000`) matches `dir`.
pub fn pov_matches(raw_pov: u32, dir: PovDir) -> bool {
    if (raw_pov & 0xFFFF) == 0xFFFF {
        return false;
    }
    let deg = raw_pov % 36000;
    match dir {
        PovDir::Up => !(2250..=33750).contains(&deg),
        PovDir::UpRight => (2250..=6750).contains(&deg),
        PovDir::Right => (6750..=11250).contains(&deg),
        PovDir::DownRight => (11250..=15750).contains(&deg),
        PovDir::Down => (15750..=20250).contains(&deg),
        PovDir::DownLeft => (20250..=24750).contains(&deg),
        PovDir::Left => (24750..=29250).contains(&deg),
        PovDir::UpLeft => (29250..=33750).contains(&deg),
    }
}

/// Returns `true` when `game_pid` owns the current foreground window.
pub fn game_is_foreground(game_pid: u32) -> bool {
    if game_pid == 0 {
        return false;
    }
    // SAFETY: queries the foreground window's owning process ID.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&raw mut pid));
        pid == game_pid
    }
}

/// Host-side watcher for `mix display` keyboard, mouse, DirectInput wheel, and XInput gamepad bindings.
pub struct DisplayInputWatcher {
    bindings: DisplayBindings,
    trackers: Vec<BranchTracker>,
    dinput: Option<DirectInputBackend>,
    dinput_failed: bool,
    needs_resync: bool,
}

impl Default for DisplayInputWatcher {
    fn default() -> Self {
        let bindings = DisplayBindings::default();
        let trackers = vec![BranchTracker::default(); bindings.branches.len()];
        Self { bindings, trackers, dinput: None, dinput_failed: false, needs_resync: true }
    }
}

impl DisplayInputWatcher {
    pub fn set_bindings(&mut self, bindings: DisplayBindings) {
        if self.bindings == bindings {
            return;
        }
        self.bindings = bindings;
        self.trackers = vec![BranchTracker::default(); self.bindings.branches.len()];
        self.needs_resync = true;
    }

    /// Polls all configured `mix display` branches and returns how many view-cycle triggers occurred this tick.
    pub fn poll(&mut self, now: Instant) -> u32 {
        if self.bindings.branches.is_empty() {
            return 0;
        }
        let snapshot = self.sample(now);
        // After an idle period (game unfocused, paused, cluster off, or Layer A live), re-align baselines
        // once without firing a spurious edge trigger.
        if self.needs_resync {
            self.needs_resync = false;
            for (branch, tracker) in self.bindings.branches.iter().zip(self.trackers.iter_mut()) {
                tracker.sync(snapshot.is_down(branch.input));
            }
            return 0;
        }
        let custom_active = self.eval_custom_modifiers(&snapshot);
        let mut triggers = 0u32;
        for (branch, tracker) in self.bindings.branches.iter().zip(self.trackers.iter_mut()) {
            let down = snapshot.is_down(branch.input);
            let mod_ok = modifier_satisfied(branch.modifier, &custom_active, |i| snapshot.is_down(i));
            if tracker.eval(down, mod_ok, branch.mode, now) {
                triggers += 1;
            }
        }
        triggers
    }

    /// Marks input baselines stale so the next active `poll` re-syncs without firing a spurious edge.
    /// Avoids polling DirectInput, XInput, or `GetAsyncKeyState` while paused, unfocused, or idle.
    pub fn sync_idle(&mut self, _now: Instant) {
        self.needs_resync = true;
    }

    fn eval_custom_modifiers(&self, snapshot: &PolledSnapshot) -> [bool; MAX_JOY_SLOTS] {
        let mut active = [false; MAX_JOY_SLOTS];
        for (i, inputs) in self.bindings.custom_modifiers.iter().enumerate() {
            active[i] = inputs.iter().any(|&input| snapshot.is_down(input));
        }
        active
    }

    fn sample(&mut self, now: Instant) -> PolledSnapshot {
        let mut snapshot = PolledSnapshot::default();
        if self.bindings.uses_dinput() {
            let needed = self.needed_dinput_slots();
            if self.dinput.is_none() && !self.dinput_failed {
                self.dinput = DirectInputBackend::new();
                if self.dinput.is_none() {
                    self.dinput_failed = true;
                    log!("cluster: couldn't initialize DirectInput8 for display key fallback");
                }
            }
            if let Some(di) = &mut self.dinput {
                di.ensure_devices(&self.bindings.devices, needed, now);
                snapshot.joy = di.read_slots(needed);
            }
        }
        if self.bindings.uses_xinput() {
            for (slot, dst) in snapshot.xinput.iter_mut().enumerate() {
                if self.uses_xinput_slot(slot as u8) {
                    let mut state = XINPUT_STATE::default();
                    // SAFETY: `state` is a valid `XINPUT_STATE` out-parameter.
                    if unsafe { XInputGetState(slot as u32, &raw mut state) } == 0 {
                        *dst = Some(state.Gamepad.wButtons.0);
                    }
                }
            }
        }
        snapshot
    }

    fn needed_dinput_slots(&self) -> [bool; MAX_JOY_SLOTS] {
        let mut needed = [false; MAX_JOY_SLOTS];
        let mut mark = |input: DisplayInput| match input {
            DisplayInput::JoyButton { slot, .. } | DisplayInput::JoyPov { slot, .. }
                if (slot as usize) < MAX_JOY_SLOTS =>
            {
                needed[slot as usize] = true;
            }
            _ => {}
        };
        for branch in &self.bindings.branches {
            mark(branch.input);
            if let ModifierCond::Input(m) = branch.modifier {
                mark(m);
            }
        }
        for input in self.bindings.custom_modifiers.iter().flatten() {
            mark(*input);
        }
        needed
    }

    fn uses_xinput_slot(&self, target: u8) -> bool {
        let matches_slot = |input: DisplayInput| {
            matches!(input, DisplayInput::XInputButton { slot, .. } if slot == target)
        };
        self.bindings.branches.iter().any(|b| {
            matches_slot(b.input) || matches!(b.modifier, ModifierCond::Input(m) if matches_slot(m))
        }) || self.bindings.custom_modifiers.iter().flatten().any(|&i| matches_slot(i))
    }
}

fn modifier_satisfied(
    cond: ModifierCond,
    custom_active: &[bool; MAX_JOY_SLOTS],
    input_down: impl Fn(DisplayInput) -> bool,
) -> bool {
    match cond {
        ModifierCond::None => true,
        ModifierCond::NoCustomModifiers => custom_active.iter().all(|&a| !a),
        ModifierCond::CustomModifier(idx) => {
            idx >= 1 && (idx as usize) <= MAX_JOY_SLOTS && custom_active[idx as usize - 1]
        }
        ModifierCond::Input(input) => input_down(input),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn immediate_triggers_once_on_rising_edge() {
        let mut tracker = BranchTracker::default();
        let t0 = Instant::now();
        assert!(!tracker.eval(false, true, PressMode::Immediate, t0));
        assert!(tracker.eval(true, true, PressMode::Immediate, t0 + Duration::from_millis(16)));
        assert!(!tracker.eval(true, true, PressMode::Immediate, t0 + Duration::from_millis(32)));
        assert!(!tracker.eval(false, true, PressMode::Immediate, t0 + Duration::from_millis(48)));
        assert!(tracker.eval(true, true, PressMode::Immediate, t0 + Duration::from_millis(64)));
    }

    #[test]
    fn short_press_triggers_on_release_under_threshold_and_long_press_at_threshold() {
        let t0 = Instant::now();
        let mut short_t = BranchTracker::default();
        assert!(!short_t.eval(true, true, PressMode::ShortPress, t0));
        assert!(!short_t.eval(true, true, PressMode::ShortPress, t0 + Duration::from_millis(150)));
        assert!(short_t.eval(false, true, PressMode::ShortPress, t0 + Duration::from_millis(200)));

        // Held past 400ms: short_press must NOT fire on release.
        assert!(!short_t.eval(true, true, PressMode::ShortPress, t0 + Duration::from_millis(300)));
        assert!(!short_t.eval(false, true, PressMode::ShortPress, t0 + Duration::from_millis(800)));

        let mut long_t = BranchTracker::default();
        assert!(!long_t.eval(true, true, PressMode::LongPress, t0));
        assert!(!long_t.eval(true, true, PressMode::LongPress, t0 + Duration::from_millis(350)));
        assert!(long_t.eval(true, true, PressMode::LongPress, t0 + Duration::from_millis(420)));
        assert!(!long_t.eval(true, true, PressMode::LongPress, t0 + Duration::from_millis(600)));
        assert!(!long_t.eval(false, true, PressMode::LongPress, t0 + Duration::from_millis(650)));
    }

    #[test]
    fn sync_idle_absorbs_held_buttons_without_false_trigger() {
        let t0 = Instant::now();
        let mut tracker = BranchTracker::default();
        tracker.sync(true);
        assert!(!tracker.eval(true, true, PressMode::Immediate, t0));
    }

    #[test]
    fn pov_directions_cover_all_eight_sectors_and_ignore_centered() {
        assert!(!pov_matches(u32::MAX, PovDir::Up));
        assert!(!pov_matches(0x0000_FFFF, PovDir::Up));
        assert!(pov_matches(0, PovDir::Up));
        assert!(pov_matches(35000, PovDir::Up));
        assert!(pov_matches(4500, PovDir::UpRight));
        assert!(pov_matches(9000, PovDir::Right));
        assert!(pov_matches(13500, PovDir::DownRight));
        assert!(pov_matches(18000, PovDir::Down));
        assert!(pov_matches(22500, PovDir::DownLeft));
        assert!(pov_matches(27000, PovDir::Left));
        assert!(pov_matches(31500, PovDir::UpLeft));
        assert!(!pov_matches(9000, PovDir::Left));
    }
}
