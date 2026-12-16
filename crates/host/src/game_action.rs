//! Coordinates in-game action requests from the cabin Phone app (`GameActionBlock` in the shared bridge)
//! and parses player keybindings from the active profile's `controls.sii`.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use westplay_shared::{
    GAME_ACTION_FLAG_AUTO_CONFIRM, GAME_ACTION_KEY_COUNT, GameAction, GameActionAnswer, GameActionBlock,
};

/// How long the plugin has to answer an action request before the UI receives `"noAnswer"`.
const ANSWER_WITHIN: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct GameActions {
    pending: Option<Pending>,
}

struct Pending {
    request: u32,
    id: u32,
    sent: Instant,
}

impl GameActions {
    /// Sends a game action request to the plugin through the bridge. Returns a `"noAnswer"` message for an
    /// earlier request overtaken by this one, if any.
    pub fn ask(
        &mut self,
        block: &GameActionBlock,
        id: u32,
        action: GameAction,
        auto_confirm: bool,
        key_vks: &[u32; GAME_ACTION_KEY_COUNT],
        now: Instant,
    ) -> Option<String> {
        let overtaken = self.pending.take().map(|pending| answer_message(pending.id, None));
        block.action.store(action as u32, Ordering::Relaxed);
        block.flags.store(if auto_confirm { GAME_ACTION_FLAG_AUTO_CONFIRM } else { 0 }, Ordering::Relaxed);
        for (slot, &vk) in block.key_vks.iter().zip(key_vks) {
            slot.store(vk, Ordering::Relaxed);
        }
        let request = block.request.load(Ordering::Relaxed).wrapping_add(1);
        block.request.store(request, Ordering::Release);
        self.pending = Some(Pending { request, id, sent: now });
        overtaken
    }

    /// Returns the plugin's answer to the pending request once answered or timed out.
    pub fn answer(&mut self, block: &GameActionBlock, now: Instant) -> Option<String> {
        let pending = self.pending.as_ref()?;
        let message = if block.answered.load(Ordering::Acquire) == pending.request {
            answer_message(pending.id, GameActionAnswer::from_code(block.answer.load(Ordering::Relaxed)))
        } else if now.duration_since(pending.sent) >= ANSWER_WITHIN {
            answer_message(pending.id, None)
        } else {
            return None;
        };
        self.pending = None;
        Some(message)
    }
}

fn answer_message(id: u32, answer: Option<GameActionAnswer>) -> String {
    let answer = match answer {
        Some(GameActionAnswer::Done) => "done",
        Some(GameActionAnswer::GamePaused) => "gamePaused",
        Some(GameActionAnswer::NotInGame) => "notInGame",
        Some(GameActionAnswer::Busy) => "busy",
        Some(GameActionAnswer::Unsupported) => "unsupported",
        Some(GameActionAnswer::KeyUnbound) => "keyUnbound",
        None => "noAnswer",
    };
    serde_json::json!({ "type": "gameActionAnswer", "id": id, "answer": answer }).to_string()
}

/// Builds an immediate `gameActionAnswer` JSON message (for example when `quicksave` is unbound in `controls.sii`).
pub fn immediate_answer_message(id: u32, answer: GameActionAnswer) -> String {
    answer_message(id, Some(answer))
}

/// Parses keyboard bindings from a profile's `controls.sii` text for the 6 in-game actions:
/// `[0] = advpage3` (F7), `[1] = activate` (Enter), `[2] = flasher4way` (F), `[3] = gar_man` (G),
/// `[4] = menu` (Esc), `[5] = quicksave` (0 = unbound; never assumes a fallback key).
pub fn parse_controls_keybinds(text: &str) -> [u32; GAME_ACTION_KEY_COUNT] {
    let mut out = [0u32; GAME_ACTION_KEY_COUNT];

    for line in text.lines() {
        let Some((_, rhs)) = line.split_once(':') else { continue };
        let inner = rhs.trim().trim_matches('"');
        let Some(rest) = inner.strip_prefix("mix ") else { continue };
        let Some((name, expr)) = rest.split_once('`') else { continue };
        let slot = match name.trim() {
            "advpage3" => 0,
            "activate" => 1,
            "flasher4way" => 2,
            "gar_man" => 3,
            "menu" => 4,
            "quicksave" | "quick_save" => 5,
            _ => continue,
        };
        let expr = expr.split('`').next().unwrap_or("");
        if let Some(vk) = first_keyboard_vk(expr) {
            out[slot] = vk;
        }
    }
    out
}

/// Parses the keyboard virtual-key code bound to the game's Dashboard Display Mode action (`mix display`) in
/// `controls.sii`. Returns `0` when absent or bound only to a wheel/gamepad (so the plugin falls back to `VK_I`).
pub fn parse_display_keybind(text: &str) -> u32 {
    for line in text.lines() {
        let Some((_, rhs)) = line.split_once(':') else { continue };
        let inner = rhs.trim().trim_matches('"');
        let Some(rest) = inner.strip_prefix("mix ") else { continue };
        let Some((name, expr)) = rest.split_once('`') else { continue };
        if name.trim() != "display" {
            continue;
        }
        let expr = expr.split('`').next().unwrap_or("");
        if let Some(vk) = first_keyboard_vk(expr) {
            return vk;
        }
    }
    0
}

/// Maximum number of `joy`..`joy6` slots supported by ETS2/ATS `controls.sii`.
pub const MAX_JOY_SLOTS: usize = 6;

/// Hardware device identifier parsed from `device joy`..`device joy6` in `controls.sii`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct JoyDeviceSpec {
    /// DirectInput 8 instance GUID bytes (Windows `GUID` memory layout).
    pub di8_instance: Option<[u8; 16]>,
    /// DirectInput 8 product GUID bytes (Windows `GUID` memory layout).
    pub di8_product: Option<[u8; 16]>,
    /// XInput controller index (`0..=3`) when bound via `xinput.<n>`.
    pub xinput_slot: Option<u8>,
}

/// 8-way POV hat direction for DirectInput `pov1_*`..`pov4_*` bindings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PovDir {
    Up,
    UpRight,
    Right,
    DownRight,
    Down,
    DownLeft,
    Left,
    UpLeft,
}

/// A single physical input source that can trigger `mix display` or a custom modifier (`mix cstm_mod_1..6`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisplayInput {
    /// Windows virtual-key code (`VK_*`).
    Keyboard(u32),
    /// Mouse button virtual-key code (`VK_LBUTTON`, `VK_RBUTTON`, `VK_MBUTTON`, `VK_XBUTTON1`, `VK_XBUTTON2`).
    MouseButton(u32),
    /// DirectInput joystick/wheel button (`slot` `0..6` for `joy`..`joy6`, 0-based `button` `0..128` for `b1..b128`).
    JoyButton { slot: u8, button: u8 },
    /// DirectInput joystick/wheel POV hat (`slot` `0..6`, 0-based `pov` `0..4` for `pov1..pov4`).
    JoyPov { slot: u8, pov: u8, dir: PovDir },
    /// XInput gamepad button (`slot` `0..4`, bitmask matching `XINPUT_GAMEPAD_*`).
    XInputButton { slot: u8, mask: u16 },
}

/// Press timing mode for a `mix display` branch in `controls.sii`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PressMode {
    Immediate,
    ShortPress,
    LongPress,
}

/// Modifier condition wrapping a `mix display` branch in `controls.sii`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModifierCond {
    None,
    NoCustomModifiers,
    CustomModifier(u8),
    Input(DisplayInput),
}

/// One parsed trigger branch from `mix display` in `controls.sii`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayBranch {
    pub input: DisplayInput,
    pub mode: PressMode,
    pub modifier: ModifierCond,
}

/// Complete `mix display` binding set parsed from `controls.sii` (keyboard, mouse, DirectInput wheels, XInput gamepads).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DisplayBindings {
    pub devices: [JoyDeviceSpec; MAX_JOY_SLOTS],
    pub custom_modifiers: [Vec<DisplayInput>; MAX_JOY_SLOTS],
    pub branches: Vec<DisplayBranch>,
}

impl Default for DisplayBindings {
    fn default() -> Self {
        Self {
            devices: Default::default(),
            custom_modifiers: Default::default(),
            branches: vec![DisplayBranch {
                input: DisplayInput::Keyboard(0x49), // VK_I
                mode: PressMode::Immediate,
                modifier: ModifierCond::None,
            }],
        }
    }
}

impl DisplayBindings {
    pub fn uses_dinput(&self) -> bool {
        self.branches.iter().any(|b| matches!(b.input, DisplayInput::JoyButton { .. } | DisplayInput::JoyPov { .. }))
            || self
                .custom_modifiers
                .iter()
                .flatten()
                .any(|i| matches!(i, DisplayInput::JoyButton { .. } | DisplayInput::JoyPov { .. }))
    }

    pub fn uses_xinput(&self) -> bool {
        self.branches.iter().any(|b| matches!(b.input, DisplayInput::XInputButton { .. }))
            || self.custom_modifiers.iter().flatten().any(|i| matches!(i, DisplayInput::XInputButton { .. }))
    }

    /// Compact human-readable summary of all parsed `mix display` branches for diagnostics.
    pub fn summary(&self) -> String {
        if self.branches.is_empty() {
            return "none".to_owned();
        }
        self.branches
            .iter()
            .map(|b| {
                let input = match b.input {
                    DisplayInput::Keyboard(vk) => {
                        vk_display_name(vk).map_or_else(|| format!("vk({vk:#x})"), |n| format!("key({n})"))
                    }
                    DisplayInput::MouseButton(vk) => format!("mouse({vk:#x})"),
                    DisplayInput::JoyButton { slot, button } => {
                        format!("{}.b{}", joy_slot_name(slot), button + 1)
                    }
                    DisplayInput::JoyPov { slot, pov, dir } => {
                        format!("{}.pov{}_{dir:?}", joy_slot_name(slot), pov + 1)
                    }
                    DisplayInput::XInputButton { slot, mask } => format!("xinput{slot}({mask:#x})"),
                };
                match (b.modifier, b.mode) {
                    (ModifierCond::None, PressMode::Immediate) => input,
                    (ModifierCond::NoCustomModifiers, mode) => format!("no_cstm_mod+{mode:?}({input})"),
                    (ModifierCond::CustomModifier(idx), mode) => format!("cstm_mod_{idx}+{mode:?}({input})"),
                    (ModifierCond::Input(m), mode) => format!("{m:?}+{mode:?}({input})"),
                    (ModifierCond::None, mode) => format!("{mode:?}({input})"),
                }
            })
            .collect::<Vec<_>>()
            .join(" | ")
    }
}

fn joy_slot_name(slot: u8) -> &'static str {
    match slot {
        0 => "joy",
        1 => "joy2",
        2 => "joy3",
        3 => "joy4",
        4 => "joy5",
        5 => "joy6",
        _ => "joy?",
    }
}

/// Parses `device joy`..`device joy6`, `mix cstm_mod_1`..`6`, and `mix display` from `controls.sii`.
/// Falls back to default `VK_I` when `mix display` is absent.
pub fn parse_display_bindings(text: &str) -> DisplayBindings {
    let mut devices: [JoyDeviceSpec; MAX_JOY_SLOTS] = Default::default();
    let mut custom_modifiers: [Vec<DisplayInput>; MAX_JOY_SLOTS] = Default::default();
    let mut display_expr: Option<&str> = None;

    for line in text.lines() {
        let Some((_, rhs)) = line.split_once(':') else { continue };
        let inner = rhs.trim().trim_matches('"');
        if let Some(rest) = inner.strip_prefix("device ") {
            let Some((name, expr)) = rest.split_once('`') else { continue };
            let expr = expr.split('`').next().unwrap_or("");
            if let Some(slot) = parse_joy_slot_name(name.trim()) {
                devices[slot as usize] = parse_joy_device_spec(expr);
            }
            continue;
        }
        let Some(rest) = inner.strip_prefix("mix ") else { continue };
        let Some((name, expr)) = rest.split_once('`') else { continue };
        let expr = expr.split('`').next().unwrap_or("");
        let name = name.trim();
        if name == "display" {
            display_expr = Some(expr);
        } else if let Some(idx) = name.strip_prefix("cstm_mod_").and_then(|s| s.parse::<usize>().ok())
            && (1..=MAX_JOY_SLOTS).contains(&idx)
        {
            custom_modifiers[idx - 1] = parse_modifier_inputs(expr, &devices);
        }
    }

    let branches = match display_expr {
        Some(expr) => parse_display_expr(expr, &devices),
        None => DisplayBindings::default().branches,
    };

    DisplayBindings { devices, custom_modifiers, branches }
}

fn parse_joy_slot_name(name: &str) -> Option<u8> {
    match name {
        "joy" => Some(0),
        "joy2" => Some(1),
        "joy3" => Some(2),
        "joy4" => Some(3),
        "joy5" => Some(4),
        "joy6" => Some(5),
        _ => None,
    }
}

fn parse_joy_device_spec(expr: &str) -> JoyDeviceSpec {
    let mut spec = JoyDeviceSpec::default();
    for part in expr.split('|').map(str::trim) {
        if let Some(rest) = part.strip_prefix("di8.") {
            let trimmed = rest.trim_matches('\'').trim();
            if let Some(sep) = trimmed.find("}-{").or_else(|| trimmed.find("}-{")) {
                let inst = &trimmed[..=sep];
                let prod = &trimmed[sep + 2..];
                spec.di8_instance = parse_guid_bytes(inst);
                spec.di8_product = parse_guid_bytes(prod);
            } else if let Some(guid) = parse_guid_bytes(trimmed) {
                spec.di8_instance = Some(guid);
            }
        } else if let Some(rest) = part.strip_prefix("xinput.")
            && let Ok(idx) = rest.trim().parse::<u8>()
            && idx < 4
        {
            spec.xinput_slot = Some(idx);
        }
    }
    spec
}

fn parse_guid_bytes(s: &str) -> Option<[u8; 16]> {
    let s = s.trim().strip_prefix('{')?.strip_suffix('}')?;
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() != 5
        || parts[0].len() != 8
        || parts[1].len() != 4
        || parts[2].len() != 4
        || parts[3].len() != 4
        || parts[4].len() != 12
    {
        return None;
    }
    let d1 = u32::from_str_radix(parts[0], 16).ok()?;
    let d2 = u16::from_str_radix(parts[1], 16).ok()?;
    let d3 = u16::from_str_radix(parts[2], 16).ok()?;
    let d4_hi = u16::from_str_radix(parts[3], 16).ok()?;
    let d4_lo = u64::from_str_radix(parts[4], 16).ok()?;
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&d1.to_le_bytes());
    out[4..6].copy_from_slice(&d2.to_le_bytes());
    out[6..8].copy_from_slice(&d3.to_le_bytes());
    out[8..10].copy_from_slice(&d4_hi.to_be_bytes());
    out[10..16].copy_from_slice(&d4_lo.to_be_bytes()[2..8]);
    Some(out)
}

fn split_top_level_or(expr: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let bytes = expr.as_bytes();
    let mut depth = 0usize;
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b'|' if depth == 0 => {
                out.push(expr[start..i].trim());
                if i + 1 < bytes.len() && bytes[i + 1] == b'|' {
                    i += 1;
                }
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    if start <= expr.len() {
        out.push(expr[start..].trim());
    }
    out
}

fn parse_modifier_inputs(expr: &str, devices: &[JoyDeviceSpec; MAX_JOY_SLOTS]) -> Vec<DisplayInput> {
    split_top_level_or(expr)
        .into_iter()
        .filter_map(|part| parse_single_input(part, devices))
        .collect()
}

fn parse_display_expr(expr: &str, devices: &[JoyDeviceSpec; MAX_JOY_SLOTS]) -> Vec<DisplayBranch> {
    let mut branches = Vec::new();
    for raw in split_top_level_or(expr) {
        if raw.is_empty() || raw.starts_with("semantical.") || raw.starts_with("unbound") {
            continue;
        }
        if let Some(branch) = parse_display_branch(raw, devices) {
            branches.push(branch);
        }
    }
    branches
}

fn parse_display_branch(raw: &str, devices: &[JoyDeviceSpec; MAX_JOY_SLOTS]) -> Option<DisplayBranch> {
    let s = raw.trim();
    if let Some(inner) = strip_call(s, "modifier") {
        let (cond_str, arg_str) = split_top_level_comma(inner)?;
        let modifier = parse_modifier_cond(cond_str, devices);
        let mut branch = parse_display_branch(arg_str, devices)?;
        branch.modifier = modifier;
        return Some(branch);
    }
    if let Some(inner) = strip_call(s, "short_press") {
        let input = parse_single_input(inner, devices)?;
        return Some(DisplayBranch { input, mode: PressMode::ShortPress, modifier: ModifierCond::None });
    }
    if let Some(inner) = strip_call(s, "long_press") {
        let input = parse_single_input(inner, devices)?;
        return Some(DisplayBranch { input, mode: PressMode::LongPress, modifier: ModifierCond::None });
    }
    let input = parse_single_input(s, devices)?;
    Some(DisplayBranch { input, mode: PressMode::Immediate, modifier: ModifierCond::None })
}

fn strip_call<'a>(s: &'a str, name: &str) -> Option<&'a str> {
    let rest = s.trim().strip_prefix(name)?.trim_start();
    let inner = rest.strip_prefix('(')?.strip_suffix(')')?;
    Some(inner.trim())
}

fn split_top_level_comma(s: &str) -> Option<(&str, &str)> {
    let mut depth = 0usize;
    for (idx, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => return Some((s[..idx].trim(), s[idx + 1..].trim())),
            _ => {}
        }
    }
    None
}

fn parse_modifier_cond(cond: &str, devices: &[JoyDeviceSpec; MAX_JOY_SLOTS]) -> ModifierCond {
    let cond = cond.trim();
    if cond.starts_with("no_cstm_mod") || cond.starts_with("no_modifier") {
        return ModifierCond::NoCustomModifiers;
    }
    // `cstm_mod_1?0 & (! cstm_mod_2?0) & ...` -> find the positive `cstm_mod_N` outside `!`
    for segment in cond.split('&').map(str::trim) {
        let clean = segment.trim_matches(|c: char| c == '(' || c == ')' || c.is_whitespace());
        if clean.starts_with('!') {
            continue;
        }
        let token = clean.split('?').next().unwrap_or("").trim();
        if let Some(idx) = token.strip_prefix("cstm_mod_").and_then(|n| n.parse::<u8>().ok())
            && (1..=MAX_JOY_SLOTS as u8).contains(&idx)
        {
            return ModifierCond::CustomModifier(idx);
        }
        if let Some(input) = parse_single_input(clean, devices) {
            return ModifierCond::Input(input);
        }
    }
    ModifierCond::None
}

fn parse_single_input(raw: &str, devices: &[JoyDeviceSpec; MAX_JOY_SLOTS]) -> Option<DisplayInput> {
    let token = raw.trim().split('?').next()?.trim();
    if let Some(key_name) = token.strip_prefix("keyboard.") {
        return scs_key_to_vk(key_name).map(DisplayInput::Keyboard);
    }
    if let Some(btn) = token.strip_prefix("mouse.") {
        let vk = match btn {
            "button_left" | "left" => 0x01,
            "button_right" | "right" => 0x02,
            "button_middle" | "middle" => 0x04,
            "button_4" | "xbutton1" => 0x05,
            "button_5" | "xbutton2" => 0x06,
            _ => return None,
        };
        return Some(DisplayInput::MouseButton(vk));
    }
    let (dev, control) = token.split_once('.')?;
    let slot = parse_joy_slot_name(dev)?;
    if let Some(num) = control.strip_prefix('b').and_then(|n| n.parse::<u8>().ok())
        && (1..=128).contains(&num)
    {
        return Some(DisplayInput::JoyButton { slot, button: num - 1 });
    }
    if let Some(rest) = control.strip_prefix("pov")
        && let Some((pov_str, dir_str)) = rest.split_once('_')
        && let Ok(pov) = pov_str.parse::<u8>()
        && (1..=4).contains(&pov)
    {
        let dir = match dir_str {
            "up" => PovDir::Up,
            "upright" => PovDir::UpRight,
            "right" => PovDir::Right,
            "downright" => PovDir::DownRight,
            "down" => PovDir::Down,
            "downleft" => PovDir::DownLeft,
            "left" => PovDir::Left,
            "upleft" => PovDir::UpLeft,
            _ => return None,
        };
        return Some(DisplayInput::JoyPov { slot, pov: pov - 1, dir });
    }
    let xinput_mask = match control {
        "a" => Some(0x1000),
        "b" => Some(0x2000),
        "x" => Some(0x4000),
        "y" => Some(0x8000),
        "lb" => Some(0x0100),
        "rb" => Some(0x0200),
        "back" => Some(0x0020),
        "start" => Some(0x0010),
        "ls" => Some(0x0040),
        "rs" => Some(0x0080),
        "dpad_up" => Some(0x0001),
        "dpad_down" => Some(0x0002),
        "dpad_left" => Some(0x0004),
        "dpad_right" => Some(0x0008),
        _ => None,
    }?;
    let xinput_slot = devices[slot as usize].xinput_slot.unwrap_or(slot.min(3));
    Some(DisplayInput::XInputButton { slot: xinput_slot, mask: xinput_mask })
}

fn first_keyboard_vk(expr: &str) -> Option<u32> {
    let mut cursor = expr;
    while let Some(pos) = cursor.find("keyboard.") {
        let after = &cursor[pos + "keyboard.".len()..];
        let token_len = after.find(|c: char| !c.is_ascii_alphanumeric() && c != '_').unwrap_or(after.len());
        let token = &after[..token_len];
        if let Some(vk) = scs_key_to_vk(token) {
            return Some(vk);
        }
        cursor = &after[token_len..];
    }
    None
}

fn scs_key_to_vk(name: &str) -> Option<u32> {
    if name.len() == 1 {
        let b = name.as_bytes()[0];
        if b.is_ascii_lowercase() {
            return Some(u32::from(b.to_ascii_uppercase()));
        }
        if b.is_ascii_digit() {
            return Some(u32::from(b));
        }
    }
    match name {
        "f1" => Some(0x70),
        "f2" => Some(0x71),
        "f3" => Some(0x72),
        "f4" => Some(0x73),
        "f5" => Some(0x74),
        "f6" => Some(0x75),
        "f7" => Some(0x76),
        "f8" => Some(0x77),
        "f9" => Some(0x78),
        "f10" => Some(0x79),
        "f11" => Some(0x7A),
        "f12" => Some(0x7B),
        "return" | "enter" | "numenter" => Some(0x0D),
        "esc" | "escape" => Some(0x1B),
        "space" => Some(0x20),
        "tab" => Some(0x09),
        "backspace" => Some(0x08),
        "lshift" => Some(0xA0),
        "rshift" => Some(0xA1),
        "lctrl" | "lcontrol" => Some(0xA2),
        "rctrl" | "rcontrol" => Some(0xA3),
        "lalt" => Some(0xA4),
        "ralt" => Some(0xA5),
        "up" | "uarrow" => Some(0x26),
        "down" | "darrow" => Some(0x28),
        "left" | "larrow" => Some(0x25),
        "right" | "rarrow" => Some(0x27),
        "key1" => Some(0x31),
        "key2" => Some(0x32),
        "key3" => Some(0x33),
        "key4" => Some(0x34),
        "key5" => Some(0x35),
        "key6" => Some(0x36),
        "key7" => Some(0x37),
        "key8" => Some(0x38),
        "key9" => Some(0x39),
        "key0" => Some(0x30),
        "scroll" | "scrolllock" | "slock" => Some(0x91),
        "pause" => Some(0x13),
        "ins" | "insert" => Some(0x2D),
        "del" | "delete" => Some(0x2E),
        "home" => Some(0x24),
        "end" => Some(0x23),
        "pgup" | "pageup" => Some(0x21),
        "pgdn" | "pagedown" => Some(0x22),
        "num0" => Some(0x60),
        "num1" => Some(0x61),
        "num2" => Some(0x62),
        "num3" => Some(0x63),
        "num4" => Some(0x64),
        "num5" => Some(0x65),
        "num6" => Some(0x66),
        "num7" => Some(0x67),
        "num8" => Some(0x68),
        "num9" => Some(0x69),
        "nummultiply" => Some(0x6A),
        "numplus" => Some(0x6B),
        "numminus" => Some(0x6D),
        "numperiod" | "numdel" => Some(0x6E),
        "numdivide" => Some(0x6F),
        "grave" | "tilde" => Some(0xC0),
        "minus" => Some(0xBD),
        "equal" | "equals" => Some(0xBB),
        "lbracket" => Some(0xDB),
        "rbracket" => Some(0xDD),
        "semicolon" => Some(0xBA),
        "apostrophe" => Some(0xDE),
        "comma" => Some(0xBC),
        "period" => Some(0xBE),
        "slash" => Some(0xBF),
        "backslash" => Some(0xDC),
        _ => None,
    }
}

/// Human-readable label for a Windows virtual-key code (used to show the bound Quick Save key in Freight Market).
pub fn vk_display_name(vk: u32) -> Option<String> {
    if vk == 0 || vk > 0xFE {
        return None;
    }
    if (0x41..=0x5A).contains(&vk) || (0x30..=0x39).contains(&vk) {
        return Some((vk as u8 as char).to_string());
    }
    if (0x70..=0x7B).contains(&vk) {
        return Some(format!("F{}", vk - 0x6F));
    }
    if (0x60..=0x69).contains(&vk) {
        return Some(format!("Num {}", vk - 0x60));
    }
    let label = match vk {
        0x91 => "Scroll Lock",
        0x13 => "Pause",
        0x2D => "Insert",
        0x2E => "Delete",
        0x24 => "Home",
        0x23 => "End",
        0x21 => "PgUp",
        0x22 => "PgDn",
        0x0D => "Enter",
        0x20 => "Space",
        0x09 => "Tab",
        0x08 => "Backspace",
        0xC0 => "`",
        0xBD => "-",
        0xBB => "=",
        0xDB => "[",
        0xDD => "]",
        0xBA => ";",
        0xDE => "'",
        0xBC => ",",
        0xBE => ".",
        0xBF => "/",
        0xDC => "\\",
        _ => return None,
    };
    Some(label.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicI32, AtomicU32};

    fn block() -> GameActionBlock {
        GameActionBlock {
            action: AtomicU32::new(0),
            flags: AtomicU32::new(0),
            key_vks: Default::default(),
            request: AtomicU32::new(10),
            answered: AtomicU32::new(10),
            answer: AtomicI32::new(0),
        }
    }

    #[test]
    fn sends_request_and_returns_plugin_answer_or_timeout() {
        let (block, mut actions, now) = (block(), GameActions::default(), Instant::now());
        let keys = [0x76, 0x0D, 0x46, 0x47, 0x1B, 0x91];
        assert_eq!(actions.ask(&block, 3, GameAction::RoadsideTowToService, true, &keys, now), None);
        assert_eq!(block.action.load(Ordering::Relaxed), GameAction::RoadsideTowToService as u32);
        assert_eq!(block.flags.load(Ordering::Relaxed), GAME_ACTION_FLAG_AUTO_CONFIRM);
        assert_eq!(block.request.load(Ordering::Relaxed), 11);
        assert_eq!(actions.answer(&block, now), None);

        block.answer.store(GameActionAnswer::Done as i32, Ordering::Relaxed);
        block.answered.store(11, Ordering::Release);
        assert_eq!(
            actions.answer(&block, now).as_deref(),
            Some(r#"{"answer":"done","id":3,"type":"gameActionAnswer"}"#)
        );
        assert_eq!(actions.answer(&block, now), None);

        actions.ask(&block, 4, GameAction::ToggleHazardLights, false, &keys, now);
        assert_eq!(
            actions.answer(&block, now + ANSWER_WITHIN).as_deref(),
            Some(r#"{"answer":"noAnswer","id":4,"type":"gameActionAnswer"}"#)
        );
        assert_eq!(
            immediate_answer_message(9, GameActionAnswer::KeyUnbound),
            r#"{"answer":"keyUnbound","id":9,"type":"gameActionAnswer"}"#
        );
    }

    #[test]
    fn parses_controls_sii_keyboard_mix_lines() {
        let controls = r#"
 config_lines[10]: "mix advpage3 `keyboard.f8?0 | joy.b7?0`"
 config_lines[11]: "mix activate `keyboard.return?0 | joy.b1?0`"
 config_lines[12]: "mix flasher4way `keyboard.h?0`"
 config_lines[13]: "mix gar_man `keyboard.g?0`"
 config_lines[14]: "mix menu `keyboard.esc?0`"
 config_lines[15]: "mix display `keyboard.o?0 | joy.b9?0`"
 config_lines[16]: "mix quicksave `keyboard.scroll?0 | semantical.quicksave?0`"
"#;
        assert_eq!(parse_controls_keybinds(controls), [0x77, 0x0D, 0x48, 0x47, 0x1B, 0x91]);
        assert_eq!(parse_display_keybind(controls), 0x4F);
        assert_eq!(vk_display_name(0x91).as_deref(), Some("Scroll Lock"));
        assert_eq!(vk_display_name(0x74).as_deref(), Some("F5"));
        assert_eq!(vk_display_name(0), None);
    }

    #[test]
    fn parses_display_bindings_with_wheel_secondary_pov_and_modifiers() {
        let controls = r#"
 config_lines[2]: "device joy `di8.'{11223344-5566-7788-99AA-BBCCDDEEFF00}-{AABBCCDD-1122-3344-5566-778899AABBCC}'`"
 config_lines[4]: "device joy2 `xinput.0`"
 config_lines[109]: "mix cstm_mod_1 `unbound?0 | joy.lb?0`"
 config_lines[436]: "mix display `keyboard.i?0 || joy.b9?0 || modifier(no_cstm_mod?0, short_press(joy.pov1_left?0)) || modifier(cstm_mod_1?0 & (! cstm_mod_2?0), long_press(joy2.b?0)) | semantical.display?0`"
"#;
        let parsed = parse_display_bindings(controls);
        assert!(parsed.devices[0].di8_instance.is_some());
        assert!(parsed.devices[0].di8_product.is_some());
        assert_eq!(parsed.devices[1].xinput_slot, Some(0));
        assert_eq!(parsed.custom_modifiers[0], vec![DisplayInput::XInputButton { slot: 0, mask: 0x0100 }]);
        assert_eq!(
            parsed.branches,
            vec![
                DisplayBranch {
                    input: DisplayInput::Keyboard(0x49),
                    mode: PressMode::Immediate,
                    modifier: ModifierCond::None,
                },
                DisplayBranch {
                    input: DisplayInput::JoyButton { slot: 0, button: 8 },
                    mode: PressMode::Immediate,
                    modifier: ModifierCond::None,
                },
                DisplayBranch {
                    input: DisplayInput::JoyPov { slot: 0, pov: 0, dir: PovDir::Left },
                    mode: PressMode::ShortPress,
                    modifier: ModifierCond::NoCustomModifiers,
                },
                DisplayBranch {
                    input: DisplayInput::XInputButton { slot: 0, mask: 0x2000 },
                    mode: PressMode::LongPress,
                    modifier: ModifierCond::CustomModifier(1),
                },
            ]
        );
        assert!(parsed.uses_dinput());
        assert!(parsed.uses_xinput());
    }
}
