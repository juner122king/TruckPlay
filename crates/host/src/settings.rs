//! WestPlay's settings: one store the app keeps on disk, read and changed by the companion window (and, later,
//! the in-cabin Settings app), applied live by the host.
//!
//! Saved as JSON with a version number (`settings.json` in the app's config folder). Loading is forgiving, so
//! the app always starts: unknown fields are ignored, a missing or invalid value takes its default, and an
//! unreadable file is set aside as `settings.json.bad`. Files from older versions are migrated in [`migrate`].

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use westplay_shared::{KEYBIND_COUNT, Keybind, keybind_value};

/// Version of the settings file format. Bump it, and teach [`migrate`] the step, when a setting's meaning
/// or shape changes (adding a setting needs neither: it takes its default).
pub const SETTINGS_VERSION: u32 = 2;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    #[serde(deserialize_with = "lenient")]
    pub interaction: InteractionSettings,
    #[serde(deserialize_with = "lenient")]
    pub keybinds: Keybinds,
    #[serde(deserialize_with = "lenient")]
    pub screen: ScreenSettings,
    #[serde(deserialize_with = "lenient")]
    pub look: LookSettings,
    #[serde(deserialize_with = "lenient")]
    pub graphics: GraphicsSettings,
    #[serde(deserialize_with = "lenient")]
    pub sound: SoundSettings,
    #[serde(deserialize_with = "lenient")]
    pub map: MapSettings,
    #[serde(deserialize_with = "lenient")]
    pub window: WindowSettings,
    #[serde(deserialize_with = "lenient")]
    pub cluster: ClusterSettings,
    #[serde(deserialize_with = "lenient")]
    pub mobile_web_ui: bool,
    /// The language WestPlay speaks, in the cab and the companion (the companion's Setup page): one of the
    /// game's, by its code (`tr_tr`), or `None`: the game's own (owner 2026-11-03).
    #[serde(deserialize_with = "lenient")]
    pub language: Option<LanguageCode>,
}

/// Companion window behavior options: starting minimized to taskbar and keeping alive in the system tray.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowSettings {
    #[serde(deserialize_with = "lenient")]
    pub start_minimized: bool,
    #[serde(deserialize_with = "lenient")]
    pub keep_in_tray: bool,
}

/// One of the 5 consolidated digital instrument cluster designs (cycled via the in-game Dashboard Display Mode key).
/// Legacy 9-view identifiers (`mapDials`, `service`, `trip`, `job`, `music`) are transparently migrated on load.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClusterDesign {
    Assist,
    #[default]
    #[serde(alias = "mapDials")]
    Dials,
    Map,
    Bars,
    #[serde(alias = "service", alias = "trip", alias = "job", alias = "music")]
    Info,
}

impl ClusterDesign {
    pub const ALL: [Self; 5] = [Self::Assist, Self::Dials, Self::Map, Self::Bars, Self::Info];
}

/// Digital cluster background / wallpaper theme.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClusterBackground {
    None,
    #[default]
    Glow,
    Aurora,
    Sunset,
    Ocean,
    Forest,
    Midnight,
    Ember,
    Carbon,
    Mesh,
    Grid,
    Horizon,
}

/// Center column widget shown in the Round Dials layout.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClusterCenter {
    Speed,
    Gear,
    #[default]
    Navigation,
    Map,
    Trip,
    Job,
    Music,
}

/// Visual rendering style for the circular speedometer & tachometer gauges.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClusterGaugeStyle {
    #[default]
    Sport,
    Classic,
    Minimal,
    Flat,
    Arc,
    Ring,
}

/// Bottom telemetry bar layout density.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClusterBarStyle {
    #[default]
    Full,
    Minimal,
}

/// Whether the digital cluster draws turn-signal arrows (Auto hides them on trucks with physical blinker LEDs).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClusterIndicatorsMode {
    #[default]
    Auto,
    On,
    Off,
}

/// Digital Instrument Cluster (CabPlay Ultra-style) configuration, persisted in `settings.json` and edited live from
/// the in-cabin Cluster app or the Companion window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterSettings {
    pub enabled: bool,
    pub active_design: ClusterDesign,
    pub enabled_designs: Vec<ClusterDesign>,
    pub background: ClusterBackground,
    pub accent_color: String,
    pub auto_brand_accent: bool,
    pub center_content: ClusterCenter,
    pub gauge_style: ClusterGaugeStyle,
    pub bar_style: ClusterBarStyle,
    pub indicators_mode: ClusterIndicatorsMode,
    pub show_startup: bool,
    pub show_speed_limit: bool,
    pub show_warnings: bool,
    pub show_notifications: bool,
    pub show_gear: bool,
    pub show_assist_buildings: bool,
    pub show_assist_traffic_lights: bool,
    pub show_assist_ldw: bool,
    pub night_dimming: bool,
    /// Global safe-area inset adjustment in percentage points (`-2..=6`), applied uniformly on top of per-truck insets.
    pub safe_inset_adjust: i8,
}

const DEFAULT_CLUSTER_ACCENT: &str = "#38BDF8";
pub const MIN_SAFE_INSET_ADJUST: i8 = -2;
pub const MAX_SAFE_INSET_ADJUST: i8 = 6;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawClusterSettings {
    #[serde(deserialize_with = "lenient")]
    enabled: bool,
    #[serde(default)]
    active_design: serde_json::Value,
    #[serde(deserialize_with = "lenient_designs")]
    enabled_designs: Vec<ClusterDesign>,
    #[serde(deserialize_with = "lenient")]
    background: ClusterBackground,
    #[serde(deserialize_with = "lenient_accent")]
    accent_color: String,
    #[serde(deserialize_with = "lenient")]
    auto_brand_accent: bool,
    #[serde(default)]
    center_content: Option<serde_json::Value>,
    #[serde(deserialize_with = "lenient")]
    gauge_style: ClusterGaugeStyle,
    #[serde(deserialize_with = "lenient")]
    bar_style: ClusterBarStyle,
    #[serde(deserialize_with = "lenient")]
    indicators_mode: ClusterIndicatorsMode,
    #[serde(deserialize_with = "lenient_true")]
    show_startup: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_speed_limit: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_warnings: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_notifications: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_gear: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_assist_buildings: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_assist_traffic_lights: bool,
    #[serde(deserialize_with = "lenient_true")]
    show_assist_ldw: bool,
    #[serde(deserialize_with = "lenient_true")]
    night_dimming: bool,
    #[serde(deserialize_with = "lenient_inset_adjust")]
    safe_inset_adjust: i8,
}

impl Default for RawClusterSettings {
    fn default() -> Self {
        let d = ClusterSettings::default();
        Self {
            enabled: d.enabled,
            active_design: serde_json::Value::Null,
            enabled_designs: d.enabled_designs,
            background: d.background,
            accent_color: d.accent_color,
            auto_brand_accent: d.auto_brand_accent,
            center_content: None,
            gauge_style: d.gauge_style,
            bar_style: d.bar_style,
            indicators_mode: d.indicators_mode,
            show_startup: d.show_startup,
            show_speed_limit: d.show_speed_limit,
            show_warnings: d.show_warnings,
            show_notifications: d.show_notifications,
            show_gear: d.show_gear,
            show_assist_buildings: d.show_assist_buildings,
            show_assist_traffic_lights: d.show_assist_traffic_lights,
            show_assist_ldw: d.show_assist_ldw,
            night_dimming: d.night_dimming,
            safe_inset_adjust: d.safe_inset_adjust,
        }
    }
}

impl<'de> Deserialize<'de> for ClusterSettings {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = RawClusterSettings::deserialize(deserializer)?;
        let was_map_dials = raw.active_design.as_str() == Some("mapDials");
        let active_design = ClusterDesign::deserialize(raw.active_design).unwrap_or_default();
        let explicit_center = raw.center_content.and_then(|v| ClusterCenter::deserialize(v).ok());
        let center_content = match explicit_center {
            Some(ClusterCenter::Navigation) | None if was_map_dials => ClusterCenter::Map,
            Some(c) => c,
            None => ClusterCenter::default(),
        };
        Ok(Self {
            enabled: raw.enabled,
            active_design,
            enabled_designs: raw.enabled_designs,
            background: raw.background,
            accent_color: raw.accent_color,
            auto_brand_accent: raw.auto_brand_accent,
            center_content,
            gauge_style: raw.gauge_style,
            bar_style: raw.bar_style,
            indicators_mode: raw.indicators_mode,
            show_startup: raw.show_startup,
            show_speed_limit: raw.show_speed_limit,
            show_warnings: raw.show_warnings,
            show_notifications: raw.show_notifications,
            show_gear: raw.show_gear,
            show_assist_buildings: raw.show_assist_buildings,
            show_assist_traffic_lights: raw.show_assist_traffic_lights,
            show_assist_ldw: raw.show_assist_ldw,
            night_dimming: raw.night_dimming,
            safe_inset_adjust: raw.safe_inset_adjust.clamp(MIN_SAFE_INSET_ADJUST, MAX_SAFE_INSET_ADJUST),
        }
        .normalized())
    }
}

impl Default for ClusterSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            active_design: ClusterDesign::Dials,
            enabled_designs: ClusterDesign::ALL.to_vec(),
            background: ClusterBackground::Glow,
            accent_color: DEFAULT_CLUSTER_ACCENT.to_owned(),
            auto_brand_accent: false,
            center_content: ClusterCenter::Navigation,
            gauge_style: ClusterGaugeStyle::Sport,
            bar_style: ClusterBarStyle::Full,
            indicators_mode: ClusterIndicatorsMode::Auto,
            show_startup: true,
            show_speed_limit: true,
            show_warnings: true,
            show_notifications: true,
            show_gear: true,
            show_assist_buildings: true,
            show_assist_traffic_lights: true,
            show_assist_ldw: true,
            night_dimming: true,
            safe_inset_adjust: 0,
        }
    }
}

impl ClusterSettings {
    /// Returns the next design in `enabled_designs` (wrapping around), falling back to `ClusterDesign::ALL` if empty.
    pub fn next_design(&self) -> ClusterDesign {
        let list: &[ClusterDesign] =
            if self.enabled_designs.is_empty() { &ClusterDesign::ALL } else { &self.enabled_designs };
        match list.iter().position(|&d| d == self.active_design) {
            Some(idx) => list[(idx + 1) % list.len()],
            None => list[0],
        }
    }

    /// Returns the previous design in `enabled_designs` (wrapping around), falling back to `ClusterDesign::ALL` if empty.
    pub fn prev_design(&self) -> ClusterDesign {
        let list: &[ClusterDesign] =
            if self.enabled_designs.is_empty() { &ClusterDesign::ALL } else { &self.enabled_designs };
        match list.iter().position(|&d| d == self.active_design) {
            Some(idx) => list[(idx + list.len() - 1) % list.len()],
            None => list[list.len() - 1],
        }
    }

    /// Normalizes invalid accent colors, inset bounds, or empty design cycle lists before persisting.
    pub fn normalized(mut self) -> Self {
        if !is_hex_color(&self.accent_color) {
            self.accent_color = DEFAULT_CLUSTER_ACCENT.to_owned();
        }
        self.safe_inset_adjust = self.safe_inset_adjust.clamp(MIN_SAFE_INSET_ADJUST, MAX_SAFE_INSET_ADJUST);
        let mut deduped = Vec::with_capacity(self.enabled_designs.len());
        for d in self.enabled_designs {
            if !deduped.contains(&d) {
                deduped.push(d);
            }
        }
        if deduped.is_empty() {
            deduped = ClusterDesign::ALL.to_vec();
        }
        self.enabled_designs = deduped;
        self
    }
}

fn is_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

fn lenient_true<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(bool::deserialize(value).unwrap_or(true))
}

fn lenient_inset_adjust<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i8, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(i8::deserialize(value).unwrap_or(0).clamp(MIN_SAFE_INSET_ADJUST, MAX_SAFE_INSET_ADJUST))
}

fn lenient_accent<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(String::deserialize(value).ok().filter(|s| is_hex_color(s)).unwrap_or_else(|| DEFAULT_CLUSTER_ACCENT.to_owned()))
}

fn lenient_designs<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<ClusterDesign>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    let Some(array) = value.as_array() else {
        return Ok(ClusterDesign::ALL.to_vec());
    };
    let mut out = Vec::new();
    for item in array {
        if let Ok(design) = ClusterDesign::deserialize(item)
            && !out.contains(&design)
        {
            out.push(design);
        }
    }
    if out.is_empty() { Ok(ClusterDesign::ALL.to_vec()) } else { Ok(out) }
}

/// One of the game's language codes, as its `config.cfg` writes them (`tr_tr`, `pt_br`): two letters, `_`, two.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct LanguageCode(String);

impl LanguageCode {
    pub fn new(code: &str) -> Option<Self> {
        let bytes = code.as_bytes();
        let letters = |part: &[u8]| part.iter().all(u8::is_ascii_lowercase);
        (bytes.len() == 5 && bytes[2] == b'_' && letters(&bytes[..2]) && letters(&bytes[3..]))
            .then(|| Self(code.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for LanguageCode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let code = String::deserialize(deserializer)?;
        Self::new(&code).ok_or_else(|| serde::de::Error::custom(format!("not a language: {code}")))
    }
}

/// The cab's map (the companion's Map page): whether its buildings rise from it, and its bridges and ramps; and
/// how the maps are prepared.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MapSettings {
    pub buildings: bool,
    pub roads: bool,
    /// Prepare Maps Faster: a build on every processor thread, drawing more at once while it has taken less than
    /// four fifths of the PC's memory (`westplay_mapdata::threads::FULL_SHARE`), for PCs with plenty of both
    /// (owner 2026-11-06). Off: half the processor, the memory kept low.
    pub fast: bool,
    pub maintenance: MapMaintenance,
}

impl Default for MapSettings {
    fn default() -> Self {
        Self { buildings: true, roads: true, fast: false, maintenance: MapMaintenance::default() }
    }
}

/// Opt-in maintenance. Target keys are game kind + normalized profile directory (+ TMP variant).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MapMaintenance {
    pub games: std::collections::BTreeMap<String, bool>,
    pub profiles: std::collections::BTreeMap<String, bool>,
}
impl MapMaintenance {
    pub fn enabled(&self, kind: westplay_setup::game::Kind, target: &str) -> bool {
        let game = match kind {
            westplay_setup::game::Kind::Ets2 => "ets2",
            westplay_setup::game::Kind::Ats => "ats",
        };
        self.games.get(game).copied().unwrap_or(false) && self.profiles.get(target).copied().unwrap_or(false)
    }
}

/// The sound the players play: its tone (the cab's Settings › Equalizer), the same in every truck. As iOS's
/// AirPods have it (owner 2026-10-22): Recommended, the speakers as tuned, or Custom, the player's own curve
/// (kept while Recommended plays).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SoundSettings {
    /// The player's own curve.
    #[serde(deserialize_with = "lenient")]
    pub equalizer: crate::speakers::Equalizer,
    /// Custom chosen: the curve plays (otherwise flat).
    #[serde(deserialize_with = "lenient")]
    pub custom: bool,
    /// Which of a coach's speakers play (the companion's Truck Screen page).
    #[serde(deserialize_with = "lenient")]
    pub coach: CoachSpeakers,
}

/// Which of a coach's speakers play (owner 2026-11-13: a setting of the companion's, not the cab's, as real coaches
/// have a cockpit system and a passengers' one): the driver's, round the seat, or the passengers', every overhead unit
/// along the aisle heard from the seat (up to 28 at once: a weak processor feels it, the companion says so).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CoachSpeakers {
    #[default]
    Driver,
    Passengers,
}

impl SoundSettings {
    /// The tone the players play: the curve if Custom is chosen, flat if Recommended.
    pub fn playing(&self) -> crate::speakers::Equalizer {
        if self.custom { self.equalizer.clamped() } else { crate::speakers::Equalizer::default() }
    }
}

/// Performance profile for the in-cab UI and map renderer: `Auto` adapts to integrated/software GPUs or
/// sustained GPU contention, `Lite` caps capture and map rendering at 30 FPS with reduced glass/WebGL load,
/// and `Quality` keeps full 60 FPS capture and full visual effects.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PerformanceMode {
    #[default]
    Auto,
    Lite,
    Quality,
}

/// Which GPU the cab is drawn on (the companion's Truck Screen): one the player chose, by its id
/// (`graphics::Adapter::id`), or (`None`) the one WestPlay picks. A chosen GPU that's gone (an external one
/// unplugged) leaves WestPlay picking.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphicsSettings {
    #[serde(deserialize_with = "lenient")]
    pub gpu: Option<String>,
    #[serde(deserialize_with = "lenient")]
    pub performance: PerformanceMode,
}

/// How the screen looks: its wallpaper (chosen in the cab's Settings or the companion's Customize) and its
/// icons (the companion's Customize).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LookSettings {
    /// A wallpaper's id: one of WestPlay's (`plain`) or the player's (`custom:…`, `customize`). None:
    /// the cabin page's own default.
    #[serde(deserialize_with = "lenient")]
    pub wallpaper: Option<String>,
    /// One of the player's icon sets, by name. None: WestPlay's own icons.
    #[serde(deserialize_with = "lenient")]
    pub icon_set: Option<String>,
    /// Light or dark icons, or (`auto`) as the screen is.
    #[serde(deserialize_with = "lenient")]
    pub icon_style: IconStyle,
}

/// Which of an icon's looks the screen shows: as the screen is (light or dark), or always one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IconStyle {
    #[default]
    Auto,
    Light,
    Dark,
}

/// Using the truck screen: hold the interaction key (or press it, toggled), and the mouse moves a cursor on
/// the screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct InteractionSettings {
    #[serde(deserialize_with = "lenient")]
    pub key: KeyCode,
    #[serde(deserialize_with = "lenient")]
    pub mode: InteractionMode,
    #[serde(deserialize_with = "lenient")]
    pub sensitivity: Sensitivity,
}

/// How the interaction key is used: held while using the screen, or pressed once to start and again to stop
/// (owner 2026-10-21: a player's suggestion, a switch in the companion).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InteractionMode {
    #[default]
    Hold,
    Toggle,
}

/// A key of the keyboard or a button of the mouse, as Windows numbers it (its virtual-key code: 0x05 the
/// mouse's back button, 0x31 the 1 key, 0xA4 Left Alt). Every keybind is any of them (owner 2026-10-21); the
/// first versions offered four, by name, which still read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(into = "u32")]
pub struct KeyCode(u32);

impl KeyCode {
    /// Left Alt: free in the game's default controls and comfortable to hold while driving. (Not Right Alt:
    /// on many layouts, Turkish among them, it is AltGr, which also sends a Ctrl press, a gearbox key for
    /// many players.)
    pub const LEFT_ALT: Self = Self(0xa4);

    /// A virtual-key code, if it's one (1 to 254).
    pub fn new(code: u32) -> Option<Self> {
        (1..=0xfe).contains(&code).then_some(Self(code))
    }

    /// The Windows virtual-key code the plugin checks.
    pub fn virtual_key(self) -> u32 {
        self.0
    }

    /// A keyboard key's name as Windows gives it for the player's keyboard ("Right Ctrl", "Num 4", "Q"):
    /// the companion's keybinds. `None` for a mouse button, or a key Windows has no name for.
    pub fn name(code: u32) -> Option<String> {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyNameTextW, MAPVK_VK_TO_VSC_EX, MapVirtualKeyW};
        if let Some(media) = Self::media_key_name(code) {
            return Some(media.to_owned());
        }
        // SAFETY: plain queries; the buffer is a local the call writes within its length.
        unsafe {
            // The scan code, 0xE0xx for an extended key (right Ctrl and Alt, the arrows, Insert...).
            let scancode = MapVirtualKeyW(code, MAPVK_VK_TO_VSC_EX);
            if scancode == 0 {
                return None;
            }
            let extended = i32::from(scancode & 0xff00 == 0xe000);
            let lparam = ((scancode & 0xff) as i32) << 16 | extended << 24;
            let mut name = [0u16; 64];
            let length = usize::try_from(GetKeyNameTextW(lparam, &mut name)).ok().filter(|&n| n > 0)?;
            Some(String::from_utf16_lossy(&name[..length]))
        }
    }

    /// Friendly names for multimedia virtual keys that `MapVirtualKeyW` has no scan-code name for.
    fn media_key_name(code: u32) -> Option<&'static str> {
        Some(match code {
            0xad => "Volume Mute",
            0xae => "Volume Down",
            0xaf => "Volume Up",
            0xb0 => "Media Next",
            0xb1 => "Media Previous",
            0xb2 => "Media Stop",
            0xb3 => "Media Play/Pause",
            _ => return None,
        })
    }

    /// The four keys the first versions offered, by the names they saved.
    fn named(name: &str) -> Option<Self> {
        Some(Self(match name {
            "leftAlt" => 0xa4,
            "rightCtrl" => 0xa3,
            "mouseBack" => 0x05,
            "mouseForward" => 0x06,
            _ => return None,
        }))
    }
}

impl Default for KeyCode {
    fn default() -> Self {
        Self::LEFT_ALT
    }
}

impl From<KeyCode> for u32 {
    fn from(key: KeyCode) -> Self {
        key.0
    }
}

impl<'de> Deserialize<'de> for KeyCode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        let key = match &value {
            serde_json::Value::Number(code) => code.as_u64().and_then(|code| Self::new(u32::try_from(code).ok()?)),
            serde_json::Value::String(name) => Self::named(name),
            _ => None,
        };
        key.ok_or_else(|| serde::de::Error::custom(format!("not a key: {value}")))
    }
}

/// The keys for what WestPlay does from the game (owner 2026-10-21: every keybind customizable in the
/// companion): the playing app's volume up and down a step, play or pause it, screen brightness down and up,
/// and previous or next track.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Keybinds {
    pub volume_up: Binding,
    pub volume_down: Binding,
    pub play_pause: Binding,
    pub brightness_down: Binding,
    pub brightness_up: Binding,
    pub previous_track: Binding,
    pub next_track: Binding,
}

impl<'de> Deserialize<'de> for Keybinds {
    /// Each binding read on its own, one that doesn't fit falling back to its own default (as `lenient`, but
    /// a binding has no default of its own: each keybind's is another key).
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let file = serde_json::Value::deserialize(deserializer)?;
        let defaults = Self::default();
        let binding = |name: &str, default: Binding| {
            file.get(name).and_then(|value| Binding::deserialize(value).ok()).unwrap_or(default)
        };
        Ok(Self {
            volume_up: binding("volumeUp", defaults.volume_up),
            volume_down: binding("volumeDown", defaults.volume_down),
            play_pause: binding("playPause", defaults.play_pause),
            brightness_down: binding("brightnessDown", defaults.brightness_down),
            brightness_up: binding("brightnessUp", defaults.brightness_up),
            previous_track: binding("previousTrack", defaults.previous_track),
            next_track: binding("nextTrack", defaults.next_track),
        })
    }
}

impl Default for Keybinds {
    /// The interaction key with 1, 2 and 3 (as promised to the players who asked: Alt+1, Alt+2, Alt+3), in a
    /// row as on a stereo (owner 2026-10-21): volume down, play/pause between, volume up; then the screen's
    /// brightness down and up with 4 and 5 (owner 2026-11-13); then previous and next track with 6 and 7.
    fn default() -> Self {
        let with_key = |code| Binding { key: KeyCode(code), with_interaction_key: true };
        Self {
            volume_down: with_key(0x31),
            play_pause: with_key(0x32),
            volume_up: with_key(0x33),
            brightness_down: with_key(0x34),
            brightness_up: with_key(0x35),
            previous_track: with_key(0x36),
            next_track: with_key(0x37),
        }
    }
}

impl Keybinds {
    /// Each keybind as the bridge carries it ([`westplay_shared::keybind_value`]), in [`Keybind::ALL`]'s order. One
    /// pressed as one before it is (a player's own Alt+4 or Alt+6 for an earlier keybind, from before newer
    /// defaults took those keys) is left unbound (0): the player's own keeps the key, and one press never does
    /// two things.
    pub fn bridge_values(&self) -> [u32; KEYBIND_COUNT] {
        let values = Keybind::ALL.map(|keybind| {
            let binding = match keybind {
                Keybind::VolumeUp => self.volume_up,
                Keybind::VolumeDown => self.volume_down,
                Keybind::PlayPause => self.play_pause,
                Keybind::BrightnessDown => self.brightness_down,
                Keybind::BrightnessUp => self.brightness_up,
                Keybind::PreviousTrack => self.previous_track,
                Keybind::NextTrack => self.next_track,
            };
            keybind_value(binding.key.virtual_key(), binding.with_interaction_key)
        });
        std::array::from_fn(|i| if values[..i].contains(&values[i]) { 0 } else { values[i] })
    }
}

/// A key for one of WestPlay's actions, pressed alone or while holding the interaction key (while using the
/// screen, toggled).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    pub key: KeyCode,
    pub with_interaction_key: bool,
}

/// How WestPlay sits on the truck's screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScreenSettings {
    #[serde(deserialize_with = "lenient")]
    pub truck_strip: TruckStrip,
}

/// The truck's own strip beside WestPlay (the Scania Smart Dash's, the DAF's status bar): kept where the
/// truck has one, or WestPlay takes the whole screen. The cabin page applies it (`oemMode` there), and its
/// Settings can change it (Appearance › Vehicle Bar), as the companion's Controls can.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TruckStrip {
    #[default]
    Auto,
    Off,
}

/// How fast the cursor moves: a multiplier on its whole speed curve. Always within [`Self::MIN`] and
/// [`Self::MAX`]: values from a file or the companion window are corrected on the way in.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(from = "f32", into = "f32")]
pub struct Sensitivity(f32);

impl Sensitivity {
    pub const MIN: f32 = 0.5;
    pub const MAX: f32 = 3.0;

    /// Out-of-range values are clamped; anything that isn't a number is the default.
    pub fn new(value: f32) -> Self {
        if value.is_finite() { Self(value.clamp(Self::MIN, Self::MAX)) } else { Self::default() }
    }

    pub fn get(self) -> f32 {
        self.0
    }
}

impl From<f32> for Sensitivity {
    fn from(value: f32) -> Self {
        Self::new(value)
    }
}

impl From<Sensitivity> for f32 {
    fn from(sensitivity: Sensitivity) -> Self {
        sensitivity.0
    }
}

impl Default for Sensitivity {
    fn default() -> Self {
        Self(1.0)
    }
}

/// Deserializes a field, falling back to its default when the stored value doesn't fit (a typo, or a value
/// a newer version of WestPlay wrote), instead of failing the whole file.
fn lenient<'de, D: Deserializer<'de>, T: DeserializeOwned + Default>(deserializer: D) -> Result<T, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(T::deserialize(value).unwrap_or_default())
}

/// The file's content: the version, then the settings.
#[derive(Serialize)]
struct FileContent<'a> {
    version: u32,
    #[serde(flatten)]
    settings: &'a Settings,
}

/// Brings settings written by an older version up to [`SETTINGS_VERSION`].
fn migrate(mut file: serde_json::Value, version: u32) -> serde_json::Value {
    // 2: the interaction key a virtual-key code (any key), not one of four names.
    if version < 2
        && let Some(key) = file.pointer_mut("/interaction/key")
        && let Some(named) = key.as_str().and_then(KeyCode::named)
    {
        *key = serde_json::Value::from(named.virtual_key());
    }
    file
}

/// Reads settings from the JSON of a settings file.
pub fn parse(json: &str) -> Result<Settings, serde_json::Error> {
    let file: serde_json::Value = serde_json::from_str(json)?;
    let version = file.get("version").and_then(serde_json::Value::as_u64).unwrap_or(0) as u32;
    serde_json::from_value(migrate(file, version))
}

pub fn to_json(settings: &Settings) -> String {
    let content = FileContent { version: SETTINGS_VERSION, settings };
    serde_json::to_string_pretty(&content).expect("settings always serialize")
}

/// The settings file on disk.
pub struct SettingsFile {
    path: PathBuf,
}

impl SettingsFile {
    pub fn in_dir(dir: &Path) -> Self {
        Self { path: dir.join("settings.json") }
    }

    /// The saved settings, or the defaults when there are none. A file that can't be read is set aside.
    pub fn load(&self) -> Settings {
        let json = match std::fs::read_to_string(&self.path) {
            Ok(json) => json,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Settings::default(),
            Err(e) => {
                log!("cannot read {}: {e}", self.path.display());
                return Settings::default();
            }
        };
        parse(&json).unwrap_or_else(|e| {
            let aside = self.path.with_extension("json.bad");
            log!("{} is not valid ({e}); moved to {}", self.path.display(), aside.display());
            let _ = std::fs::rename(&self.path, aside);
            Settings::default()
        })
    }

    /// Writes the settings atomically; serialized across threads with a unique temp filename and Windows
    /// sharing-violation retry so concurrent saves from the companion and cabin never clobber or race on rename.
    pub fn save(&self, settings: &Settings) -> io::Result<()> {
        use std::sync::Mutex;
        static SAVE_LOCK: Mutex<()> = Mutex::new(());
        static SAVE_SEQ: AtomicU64 = AtomicU64::new(0);

        let _guard = SAVE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let seq = SAVE_SEQ.fetch_add(1, Ordering::Relaxed);
        let partial = self.path.with_extension(format!("json.{}.{seq}.partial", std::process::id()));
        if let Err(err) = std::fs::write(&partial, to_json(settings)) {
            let _ = std::fs::remove_file(&partial);
            return Err(err);
        }
        let mut last_err = None;
        for attempt in 0..8 {
            match std::fs::rename(&partial, &self.path) {
                Ok(()) => return Ok(()),
                Err(err) if matches!(err.raw_os_error(), Some(5 | 32)) && attempt < 7 => {
                    last_err = Some(err);
                    std::thread::sleep(std::time::Duration::from_millis(10 * (attempt as u64 + 1)));
                }
                Err(err) => {
                    let _ = std::fs::remove_file(&partial);
                    return Err(err);
                }
            }
        }
        let _ = std::fs::remove_file(&partial);
        Err(last_err.unwrap_or_else(|| io::Error::other("rename failed")))
    }
}

/// The current settings, shared between the app (which changes them) and the host thread (which applies
/// them). The generation tells the host something changed.
#[derive(Default)]
pub struct SharedSettings {
    current: RwLock<Arc<Settings>>,
    generation: AtomicU64,
}

impl SharedSettings {
    pub fn new(settings: Settings) -> Self {
        Self { current: RwLock::new(Arc::new(settings)), generation: AtomicU64::new(1) }
    }

    /// Atomically mutates the current settings under the write lock and returns the updated snapshot,
    /// eliminating read-modify-write lost updates between the companion and cabin threads.
    pub fn update(&self, mutate: impl FnOnce(&mut Settings)) -> Settings {
        let mut guard = self.current.write().unwrap_or_else(|e| e.into_inner());
        let mut next = (**guard).clone();
        mutate(&mut next);
        *guard = Arc::new(next.clone());
        self.generation.fetch_add(1, Ordering::Release);
        next
    }

    pub fn get_arc(&self) -> Arc<Settings> {
        Arc::clone(&self.current.read().unwrap_or_else(|e| e.into_inner()))
    }

    pub fn get(&self) -> Settings {
        (*self.get_arc()).clone()
    }

    pub fn set(&self, settings: Settings) {
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(settings);
        self.generation.fetch_add(1, Ordering::AcqRel);
    }

    /// Changes whenever the settings do.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_have_windows_names_and_mouse_buttons_none() {
        // The names are the keyboard layout's, so only that there's one.
        assert!(KeyCode::name(0x31).is_some_and(|name| !name.is_empty()));
        assert!(KeyCode::name(0xa3).is_some());
        assert_eq!(KeyCode::name(0xb0).as_deref(), Some("Media Next"));
        assert_eq!(KeyCode::name(0xb1).as_deref(), Some("Media Previous"));
        assert_eq!(KeyCode::name(0x05), None);
    }

    #[test]
    fn round_trips_through_the_file_format() {
        let settings = Settings {
            interaction: InteractionSettings {
                key: KeyCode::new(0x05).unwrap(),
                mode: InteractionMode::Toggle,
                sensitivity: Sensitivity::new(1.6),
            },
            keybinds: Keybinds {
                volume_up: Binding { key: KeyCode::new(0x6b).unwrap(), with_interaction_key: false },
                previous_track: Binding { key: KeyCode::new(0xb1).unwrap(), with_interaction_key: false },
                next_track: Binding { key: KeyCode::new(0xb0).unwrap(), with_interaction_key: false },
                ..Keybinds::default()
            },
            screen: ScreenSettings { truck_strip: TruckStrip::Off },
            look: LookSettings {
                wallpaper: Some("custom:Dusk".into()),
                icon_set: Some("Retro".into()),
                icon_style: IconStyle::Dark,
            },
            graphics: GraphicsSettings {
                gpu: Some("10de:2702:00000000:161".into()),
                performance: PerformanceMode::Lite,
            },
            sound: SoundSettings {
                equalizer: crate::speakers::Equalizer { bass: -3, mid: 1, treble: 2 },
                custom: true,
                coach: CoachSpeakers::Passengers,
            },
            map: MapSettings { buildings: false, roads: false, fast: true, maintenance: MapMaintenance::default() },
            window: WindowSettings { start_minimized: true, keep_in_tray: true },
            cluster: ClusterSettings::default(),
            mobile_web_ui: true,
            language: LanguageCode::new("pt_br"),
        };
        let json = to_json(&settings);
        assert!(json.contains("\"coach\": \"passengers\""), "{json}");
        assert!(json.contains("\"version\": 2"), "{json}");
        assert!(json.contains("\"key\": 5"), "{json}");
        assert!(json.contains("\"mode\": \"toggle\""), "{json}");
        assert!(json.contains("\"truckStrip\": \"off\""), "{json}");
        assert!(json.contains("\"startMinimized\": true"), "{json}");
        assert!(json.contains("\"keepInTray\": true"), "{json}");
        assert!(json.contains("\"language\": \"pt_br\""), "{json}");
        assert_eq!(parse(&json).unwrap(), settings);
    }

    #[test]
    fn missing_settings_take_their_defaults() {
        assert_eq!(parse(r#"{"version": 1}"#).unwrap(), Settings::default());
        let partial = parse(r#"{"version": 1, "interaction": {"sensitivity": 2.0}}"#).unwrap();
        assert_eq!(partial.interaction.key, KeyCode::LEFT_ALT);
        assert_eq!(partial.interaction.mode, InteractionMode::Hold);
        assert_eq!(partial.interaction.sensitivity.get(), 2.0);
        // From before the keybinds: the interaction key with 1 (down), 2 (play/pause) and 3 (up).
        assert_eq!(partial.keybinds, Keybinds::default());
        let with_key = |code| Binding { key: KeyCode::new(code).unwrap(), with_interaction_key: true };
        assert_eq!(
            [partial.keybinds.volume_down, partial.keybinds.play_pause, partial.keybinds.volume_up],
            [with_key(0x31), with_key(0x32), with_key(0x33)]
        );
        // And from before the brightness keys: the interaction key with 4 (down) and 5 (up).
        assert_eq!(
            [partial.keybinds.brightness_down, partial.keybinds.brightness_up],
            [with_key(0x34), with_key(0x35)]
        );
        // And from before the previous/next track keys: the interaction key with 6 (previous) and 7 (next).
        assert_eq!([partial.keybinds.previous_track, partial.keybinds.next_track], [with_key(0x36), with_key(0x37)]);
        // Files from before the truck strip was a setting keep it on Auto.
        assert_eq!(partial.screen.truck_strip, TruckStrip::Auto);
        // And from before the GPU was: WestPlay picks it.
        assert_eq!(partial.graphics.gpu, None);
        // And from before the map's buildings and roads could be switched: they stay on.
        assert!(partial.map.buildings && partial.map.roads);
        assert!(!partial.map.fast, "old settings must not opt into accelerated builds");
        // And from before the language could be chosen: the game's.
        assert_eq!(partial.language, None);
    }

    #[test]
    fn mobile_webui_is_opt_in_and_persists() {
        assert!(!parse("{}").unwrap().mobile_web_ui);
        assert!(!parse(r#"{"mobileWebUi":"true"}"#).unwrap().mobile_web_ui);
        let enabled = Settings { mobile_web_ui: true, ..Default::default() };
        assert!(parse(&to_json(&enabled)).unwrap().mobile_web_ui);
    }

    #[test]
    fn window_options_default_off_and_fall_back_leniently() {
        assert_eq!(parse("{}").unwrap().window, WindowSettings { start_minimized: false, keep_in_tray: false });
        let bad = parse(r#"{"window": {"startMinimized": "yes", "keepInTray": true}}"#).unwrap();
        assert!(!bad.window.start_minimized);
        assert!(bad.window.keep_in_tray);
    }

    #[test]
    fn cluster_settings_default_disabled_and_cycle_cleanly() {
        let defaults = parse("{}").unwrap().cluster;
        assert!(!defaults.enabled);
        assert_eq!(defaults.active_design, ClusterDesign::Dials);
        assert_eq!(defaults.enabled_designs.len(), 5);
        assert_eq!(defaults.enabled_designs, ClusterDesign::ALL.to_vec());
        assert_eq!(defaults.next_design(), ClusterDesign::Map);
        assert!(!defaults.auto_brand_accent);
        assert!(defaults.show_assist_ldw);
        assert_eq!(defaults.safe_inset_adjust, 0);

        let custom = parse(
            r#"{"cluster":{"enabled":true,"activeDesign":"map","enabledDesigns":["dials","map","assist","invalid"],"accentColor":"bad","autoBrandAccent":true,"showAssistLdw":false,"safeInsetAdjust":99}}"#,
        )
        .unwrap()
        .cluster;
        assert!(custom.enabled);
        assert_eq!(custom.accent_color, "#38BDF8");
        assert!(custom.auto_brand_accent);
        assert!(!custom.show_assist_ldw);
        assert_eq!(custom.safe_inset_adjust, MAX_SAFE_INSET_ADJUST);
        assert_eq!(custom.enabled_designs, vec![ClusterDesign::Dials, ClusterDesign::Map, ClusterDesign::Assist]);
        assert_eq!(custom.next_design(), ClusterDesign::Assist);
    }

    #[test]
    fn cluster_settings_migrates_legacy_nine_designs_to_five() {
        let migrated = parse(
            r#"{"cluster":{"activeDesign":"mapDials","enabledDesigns":["dials","bars","music","map","mapDials","service","trip","job","assist"]}}"#,
        )
        .unwrap()
        .cluster;
        assert_eq!(migrated.active_design, ClusterDesign::Dials);
        assert_eq!(migrated.center_content, ClusterCenter::Map);
        assert_eq!(
            migrated.enabled_designs,
            vec![
                ClusterDesign::Dials,
                ClusterDesign::Bars,
                ClusterDesign::Info,
                ClusterDesign::Map,
                ClusterDesign::Assist
            ]
        );

        let migrated_info = parse(r#"{"cluster":{"activeDesign":"service"}}"#).unwrap().cluster;
        assert_eq!(migrated_info.active_design, ClusterDesign::Info);
        assert_eq!(migrated_info.center_content, ClusterCenter::Navigation);
    }

    #[test]
    fn a_language_is_one_of_the_games_codes_or_the_games_own() {
        assert_eq!(parse(r#"{"language": "de_de"}"#).unwrap().language, LanguageCode::new("de_de"));
        for bad in [r#""de""#, r#""DE_DE""#, r#""de-de""#, r#""de_de&x""#, "7", "null"] {
            let settings = parse(&format!(r#"{{"language": {bad}, "map": {{"roads": false}}}}"#)).unwrap();
            assert_eq!(settings.language, None, "{bad}");
            assert!(!settings.map.roads, "{bad}");
        }
    }

    #[test]
    fn a_bad_value_falls_back_to_its_default_without_losing_the_others() {
        let settings = parse(r#"{"version": 1, "interaction": {"key": "capsLock", "sensitivity": 2.0}}"#).unwrap();
        assert_eq!(settings.interaction.key, KeyCode::LEFT_ALT);
        assert_eq!(settings.interaction.sensitivity.get(), 2.0);
        let settings = parse(r#"{"interaction": {"key": "rightCtrl", "sensitivity": "fast"}}"#).unwrap();
        assert_eq!(settings.interaction.key.virtual_key(), 0xa3);
        assert_eq!(settings.interaction.sensitivity, Sensitivity::default());
        let settings = parse(r#"{"screen": {"truckStrip": "sideways"}, "interaction": {"key": "rightCtrl"}}"#).unwrap();
        assert_eq!(settings.screen.truck_strip, TruckStrip::Auto);
        assert_eq!(settings.interaction.key.virtual_key(), 0xa3);
        // A key no keyboard has, and a binding missing its key: their defaults.
        let settings =
            parse(r#"{"version": 2, "interaction": {"key": 999}, "keybinds": {"volumeUp": {"key": 300}}}"#).unwrap();
        assert_eq!(settings.interaction.key, KeyCode::LEFT_ALT);
        assert_eq!(settings.keybinds.volume_up, Keybinds::default().volume_up);
        // Each broken binding its own default, never another keybind's key.
        let settings = parse(
            r#"{"version": 2, "keybinds": {"volumeDown": {"key": 300}, "playPause": "f9", "volumeUp": {"key": 107, "withInteractionKey": false}}}"#,
        )
        .unwrap();
        let defaults = Keybinds::default();
        assert_eq!(settings.keybinds.volume_down, defaults.volume_down);
        assert_eq!(settings.keybinds.play_pause, defaults.play_pause);
        assert_eq!(
            settings.keybinds.volume_up,
            Binding { key: KeyCode::new(107).unwrap(), with_interaction_key: false }
        );
        // Not an object at all: every default.
        assert_eq!(parse(r#"{"version": 2, "keybinds": 4}"#).unwrap().keybinds, defaults);
    }

    #[test]
    fn a_keybind_pressed_as_one_before_it_is_left_unbound() {
        let with_key = |code| keybind_value(code, true);
        let defaults = Keybinds::default();
        // Volume up, Volume down, Play/Pause, Brightness down, Brightness up, Previous track, Next track.
        assert_eq!(
            defaults.bridge_values(),
            [
                with_key(0x33),
                with_key(0x31),
                with_key(0x32),
                with_key(0x34),
                with_key(0x35),
                with_key(0x36),
                with_key(0x37),
            ]
        );
        // A player's own Alt+4 for Volume up (from before the brightness keys): theirs keeps it.
        let own = Binding { key: KeyCode::new(0x34).unwrap(), with_interaction_key: true };
        let keybinds = Keybinds { volume_up: own, ..defaults };
        assert_eq!(
            keybinds.bridge_values(),
            [with_key(0x34), with_key(0x31), with_key(0x32), 0, with_key(0x35), with_key(0x36), with_key(0x37)]
        );
        // A player's own Alt+6 for Play/Pause (from before the track keys): theirs keeps it, PreviousTrack is 0.
        let own_track = Binding { key: KeyCode::new(0x36).unwrap(), with_interaction_key: true };
        let keybinds = Keybinds { play_pause: own_track, ..defaults };
        assert_eq!(
            keybinds.bridge_values(),
            [with_key(0x33), with_key(0x31), with_key(0x36), with_key(0x34), with_key(0x35), 0, with_key(0x37)]
        );
        // 4 alone is another keybind than Alt+4.
        let alone = Binding { key: KeyCode::new(0x34).unwrap(), with_interaction_key: false };
        let keybinds = Keybinds { volume_up: alone, ..defaults };
        assert_eq!(keybinds.bridge_values()[3], with_key(0x34));
    }

    #[test]
    fn the_first_versions_keys_by_name_become_their_codes() {
        for (name, code) in [("leftAlt", 0xa4), ("rightCtrl", 0xa3), ("mouseBack", 0x05), ("mouseForward", 0x06)] {
            let json = format!(r#"{{"version": 1, "interaction": {{"key": "{name}"}}}}"#);
            assert_eq!(parse(&json).unwrap().interaction.key.virtual_key(), code, "{name}");
        }
        // Any key now, by its code.
        let settings = parse(r#"{"version": 2, "interaction": {"key": 192, "mode": "toggle"}}"#).unwrap();
        assert_eq!(settings.interaction.key.virtual_key(), 192);
        assert_eq!(settings.interaction.mode, InteractionMode::Toggle);
    }

    #[test]
    fn sensitivity_stays_in_range() {
        assert_eq!(Sensitivity::new(10.0).get(), Sensitivity::MAX);
        assert_eq!(Sensitivity::new(0.0).get(), Sensitivity::MIN);
        assert_eq!(Sensitivity::new(f32::NAN), Sensitivity::default());
        let stored = parse(r#"{"interaction": {"sensitivity": 99}}"#).unwrap();
        assert_eq!(stored.interaction.sensitivity.get(), Sensitivity::MAX);
    }

    #[test]
    fn unknown_fields_are_ignored() {
        assert_eq!(parse(r#"{"version": 9, "futureThing": [1, 2]}"#).unwrap(), Settings::default());
    }

    #[test]
    fn an_unreadable_file_is_set_aside() {
        let dir = std::env::temp_dir().join(format!("westplay-settings-test-{}", std::process::id()));
        let file = SettingsFile::in_dir(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), "{ not json").unwrap();
        assert_eq!(file.load(), Settings::default());
        assert!(dir.join("settings.json.bad").exists());

        let settings = Settings {
            interaction: InteractionSettings {
                key: KeyCode::new(0xa3).unwrap(),
                sensitivity: Sensitivity::new(2.0),
                ..InteractionSettings::default()
            },
            ..Settings::default()
        };
        file.save(&settings).unwrap();
        assert_eq!(file.load(), settings);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn shared_settings_count_changes() {
        let shared = SharedSettings::new(Settings::default());
        let before = shared.generation();
        let mut changed = Settings::default();
        changed.interaction.key = KeyCode::new(0x06).unwrap();
        shared.set(changed.clone());
        assert_ne!(shared.generation(), before);
        assert_eq!(shared.get(), changed);
    }

    #[test]
    fn concurrent_settings_saves_leave_valid_file_and_no_partials() {
        let dir = std::env::temp_dir().join(format!("westplay-settings-concurrent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let shared = std::sync::Arc::new(SharedSettings::new(Settings::default()));
        let mut handles = Vec::new();
        for t in 0..4u32 {
            let dir = dir.clone();
            let shared = shared.clone();
            handles.push(std::thread::spawn(move || {
                let file = SettingsFile::in_dir(&dir);
                for i in 0..10u32 {
                    let next = shared.update(|s| {
                        s.look.wallpaper = Some(format!("wp-{t}-{i}"));
                    });
                    file.save(&next).unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let loaded = SettingsFile::in_dir(&dir).load();
        assert!(loaded.look.wallpaper.as_deref().is_some_and(|w| w.starts_with("wp-")));
        let partials: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".partial"))
            .collect();
        assert!(partials.is_empty(), "leftover partial files: {partials:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
