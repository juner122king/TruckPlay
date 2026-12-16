//! Digital instrument cluster (TruckPlay Ultra) shared constants, layout metadata, per-vehicle hardware quirks,
//! and AI/parked traffic snapshot structs carried across the shared-memory [`crate::Bridge`].

use crate::{PagePlace, Plain};

/// Base dimensions of the host's digital instrument cluster frames (2.67:1 ultra-wide canvas).
/// Disjoint from the main cabin screen (`SCREEN_WIDTH = 1280`) so D3D11 hooks can distinguish them by size alone.
pub const CLUSTER_WIDTH: u32 = 1600;
pub const CLUSTER_HEIGHT: u32 = 600;

/// Default landscape aspect ratio (`19.5:9`) used for mobile-only cluster sessions before a client reports
/// its exact viewport ratio.
pub const DEFAULT_MOBILE_ASPECT: f64 = 19.5 / 9.0;
/// Minimum landscape aspect ratio allowed for mobile cluster presentation (strictly forbids portrait).
pub const MIN_MOBILE_ASPECT: f64 = 1.60;
/// Maximum aspect ratio (`1600x600`) allowed for mobile cluster presentation.
pub const MAX_MOBILE_ASPECT: f64 = CLUSTER_WIDTH as f64 / CLUSTER_HEIGHT as f64;

/// Clamps a client-reported mobile landscape aspect ratio to mainstream wide/landscape phone bounds.
pub fn clamp_mobile_aspect(aspect_ratio: f64) -> f64 {
    if aspect_ratio.is_finite() {
        aspect_ratio.clamp(MIN_MOBILE_ASPECT, MAX_MOBILE_ASPECT)
    } else {
        DEFAULT_MOBILE_ASPECT
    }
}

/// Maximum number of distinct full-LCD cluster texture slots supported simultaneously in one game build.
pub const MAX_CLUSTER_SLOTS: usize = 64;

/// Transparent page-ID marker textures placed inside each display page group (`id: 100..=800`) of a patched
/// full-LCD dashboard script. Width is [`CLUSTER_WIDTH`] and height is `1..=8` (the 1-based page index), completely
/// disjoint from `CAB_MARK` (`1280x1`), `PARKING_MARK` (`1280x2`), center screens (`1280x720+`), and cluster screens
/// (`1600x600+`).
pub const CLUSTER_PAGE_MARK_WIDTH: u32 = CLUSTER_WIDTH;
pub const CLUSTER_PAGE_MARK_MIN_HEIGHT: u32 = 1;
pub const CLUSTER_PAGE_MARK_MAX_HEIGHT: u32 = 8;

/// Default Windows virtual-key code for the game's Dashboard Display Mode action (`I`), used as a fallback when a
/// full-LCD dashboard script has only a single page group (`id: 100`) and `controls.sii` does not specify another key.
pub const DEFAULT_DISPLAY_KEY_VK: u32 = 0x49;

/// [`crate::PluginBlock::cluster_supported`]: active truck has a full-LCD digital cluster patched by WestPlay.
pub const CLUSTER_SUPPORTED: u32 = 1;
/// [`crate::PluginBlock::cluster_supported`]: active truck has analog gauges or no full-LCD cluster.
pub const CLUSTER_UNSUPPORTED: u32 = 2;

/// Height of the cluster screen texture for slot `slot`: [`CLUSTER_HEIGHT`] plus `slot`, repeating the bottom row in
/// the extra rows so the plugin identifies the slot by texture dimensions alone.
pub const fn cluster_texture_height(slot: usize) -> u32 {
    CLUSTER_HEIGHT + slot as u32
}

/// Slot index (`0..MAX_CLUSTER_SLOTS`) if `(width, height)` matches a cluster screen texture.
pub fn cluster_slot_for_texture(width: u32, height: u32) -> Option<usize> {
    if width != CLUSTER_WIDTH {
        return None;
    }
    let slot = height.checked_sub(CLUSTER_HEIGHT)? as usize;
    (slot < MAX_CLUSTER_SLOTS).then_some(slot)
}

/// 1-based page index (`1..=8`) if `(width, height)` matches a cluster page-ID marker texture.
pub fn cluster_page_for_mark(width: u32, height: u32) -> Option<u32> {
    (width == CLUSTER_PAGE_MARK_WIDTH
        && (CLUSTER_PAGE_MARK_MIN_HEIGHT..=CLUSTER_PAGE_MARK_MAX_HEIGHT).contains(&height))
    .then_some(height)
}

/// Name of the shared D3D11 texture carrying digital instrument cluster frames.
pub fn cluster_texture_name(generation: u32) -> String {
    format!("Local\\WestPlay.Cluster.v1.{generation}")
}

/// Sidecar JSON manifest written beside the game mod (`westplay.scs` / `westplay_ats.scs`) describing every
/// discovered full-LCD digital cluster slot and its physical display geometry.
pub fn cluster_layouts_file(game_id: &str) -> &'static str {
    match game_id {
        "ats" => "cluster_layouts_ats.json",
        _ => "cluster_layouts.json",
    }
}

/// Computes the cluster page layout on the [`CLUSTER_WIDTH`] x [`CLUSTER_HEIGHT`] shared frame for a physical display
/// with aspect ratio `aspect_ratio` (`width_cm / height_cm`). Laying out at `CLUSTER_WIDTH x (CLUSTER_WIDTH / R)` and
/// vertically squeezing into `CLUSTER_HEIGHT` rows ensures circular gauges render as true circles once the game
/// stretches the texture onto the cab mesh.
pub fn cluster_page_place(aspect_ratio: f64) -> PagePlace {
    let ratio = if aspect_ratio.is_finite() { aspect_ratio.clamp(1.25, 3.6) } else { 2.5 };
    let height = (f64::from(CLUSTER_WIDTH) / ratio).round().clamp(444.0, 1280.0) as u32;
    PagePlace { left: 0, top: 0, width: CLUSTER_WIDTH, rows: CLUSTER_HEIGHT, height }
}

/// Fractional safe-area insets (`0.0..=0.25`) keeping corner HUD elements away from slanted/rounded bezels
/// (such as the MAN TGX 2020 and MAN Lion's Coach display housings).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "camelCase", default))]
pub struct SafeInsets {
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
}

/// Known per-vehicle hardware quirks layered over automatically extracted `.pmd`/`.pmg` geometry.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ClusterQuirks {
    pub safe_insets: SafeInsets,
    /// True when the cab has physical green turn-signal LEDs beside the LCD display so "Auto" indicator mode hides
    /// duplicate arrows on screen.
    pub has_physical_blinkers: bool,
    /// True for battery-electric vehicles (renders kW power/regen gauge & battery % instead of RPM & AdBlue).
    pub is_electric: bool,
    /// Optional fallback aspect ratio when a vehicle's mesh cannot be measured cleanly.
    pub aspect_override: Option<f64>,
}

/// Returns calibrated hardware quirks for a vanilla ETS2/ATS vehicle model id (with or without `vehicle.` prefix).
pub fn quirks_for_vehicle(model_id: &str) -> ClusterQuirks {
    let model = model_id.strip_prefix("vehicle.").unwrap_or(model_id);
    match model {
        // MAN TGX 2020 & MAN Lion's Coach 2024: slanted bottom/side bezel frame + dedicated physical blinker LEDs.
        "man.tgx_2020" | "man.lions_24" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.03, bottom: 0.11, left: 0.055, right: 0.055 },
            has_physical_blinkers: true,
            is_electric: false,
            aspect_override: Some(2.45),
        },
        // DAF NGD (XF/XG/XG+ 2021) & DAF XD: physical indicator lamps beside the 12" display.
        "daf.2021" | "daf.xd" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: true,
            is_electric: false,
            aspect_override: Some(2.40),
        },
        "daf.xf_electric" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: true,
            is_electric: true,
            aspect_override: Some(2.40),
        },
        // Iveco S-Way: physical turn indicator lamps outside the digital cluster.
        "iveco.sway" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.02, right: 0.02 },
            has_physical_blinkers: true,
            is_electric: false,
            aspect_override: Some(2.40),
        },
        // Volvo FH5 (2021), FH6 (2024) & FH Electric: clean wide 12" full-LCD cluster.
        "volvo.fh_2021" | "volvo.fh_2024" | "volvo.fh_2024_aero" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.025, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: false,
            aspect_override: Some(2.65),
        },
        "volvo.fh_2024e" | "volvo.fh_electric" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.025, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: true,
            aspect_override: Some(2.65),
        },
        // Scania S/R 2016/2024 Smart Dash & S BEV: 12.9" crisp rectangular full-LCD cluster.
        "scania.s_2016" | "scania.r_2016" | "scania.s_2024" | "scania.r_2024" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.025, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: false,
            aspect_override: Some(2.40),
        },
        "scania.s_2024e" | "scania.r_2024e" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.025, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: true,
            aspect_override: Some(2.40),
        },
        // Mercedes-Benz New Actros MP5 / Actros L Multimedia Cockpit: 12" rectangular full-LCD cluster.
        "mercedes.actros2019" | "mercedes.actros_2019" | "mercedes.actros_l" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.025, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: false,
            aspect_override: Some(2.35),
        },
        "mercedes.eactros" | "mercedes.eactros_600" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.025, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: true,
            aspect_override: Some(2.35),
        },
        // Renault T 2024 & E-Tech T.
        "renault.t" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: false,
            is_electric: false,
            aspect_override: Some(2.35),
        },
        "renault.etech_t" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: false,
            is_electric: true,
            aspect_override: Some(2.35),
        },
        // ATS Kenworth T680 (2022): 15" digital display with separate indicator lamps.
        "kenworth.t680_2022" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.02, right: 0.02 },
            has_physical_blinkers: true,
            is_electric: false,
            aspect_override: Some(2.45),
        },
        // ATS Volvo VNL (2025) & VNR Electric: physical indicator lamps beside LCD.
        "volvo.vnl2025" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.02, right: 0.02 },
            has_physical_blinkers: true,
            is_electric: false,
            aspect_override: Some(2.55),
        },
        "volvo.vnr_e" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.02, right: 0.02 },
            has_physical_blinkers: true,
            is_electric: true,
            aspect_override: Some(2.55),
        },
        // ATS Freightliner Cascadia 2019/2024 digital & eCascadia & Western Star 49X/57X & Mack Pioneer.
        "freightliner.cascadia2019"
        | "freightliner.cascadia2024"
        | "westernstar.49x"
        | "westernstar.57x"
        | "mack.pioneer" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: false,
            is_electric: false,
            aspect_override: Some(2.40),
        },
        "freightliner.ecascadia" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: false,
            is_electric: true,
            aspect_override: Some(2.40),
        },
        // ATS Road Trip Ford F-150 (2023) & Ford Bronco (2024).
        "ford.f150_23" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.02, right: 0.02 },
            has_physical_blinkers: false,
            is_electric: false,
            aspect_override: Some(2.30),
        },
        "ford.bronco_24" => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.02, right: 0.02 },
            has_physical_blinkers: true,
            is_electric: false,
            aspect_override: Some(2.25),
        },
        // Generic fallback for any newly added SCS full-LCD truck/bus/car DLC.
        _ => ClusterQuirks {
            safe_insets: SafeInsets { top: 0.02, bottom: 0.03, left: 0.025, right: 0.025 },
            has_physical_blinkers: false,
            is_electric: model.contains("electric") || model.ends_with("_e") || model.ends_with("24e"),
            aspect_override: None,
        },
    }
}

/// Metadata for one discovered full-LCD digital cluster layout, written to [`cluster_layouts_file`] by `westplay-setup`
/// and read by `westplay-host`.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "camelCase"))]
pub struct ClusterLayoutMeta {
    pub slot: u32,
    pub script: String,
    pub vehicles: Vec<String>,
    pub aspect_ratio: f64,
    pub safe_insets: SafeInsets,
    pub has_physical_blinkers: bool,
    pub page_count: u8,
    pub is_electric: bool,
}

/// Maximum number of nearby single-player AI / parked / convoy vehicles carried per frame for 3D Driver Assist.
pub const TRAFFIC_MAX: usize = 48;

pub const TRAFFIC_KIND_CAR: u8 = 0;
pub const TRAFFIC_KIND_VAN: u8 = 1;
pub const TRAFFIC_KIND_TRUCK: u8 = 2;
pub const TRAFFIC_KIND_BUS: u8 = 3;
pub const TRAFFIC_KIND_TRAILER: u8 = 4;
pub const TRAFFIC_KIND_PARKED_CAR: u8 = 5;
pub const TRAFFIC_KIND_PARKED_TRUCK: u8 = 6;
pub const TRAFFIC_KIND_PARKED_TRAILER: u8 = 7;

pub const TRAFFIC_FLAG_BRAKING: u8 = 1 << 0;
pub const TRAFFIC_FLAG_PARKED: u8 = 1 << 1;
pub const TRAFFIC_FLAG_TRAILER: u8 = 1 << 2;
pub const TRAFFIC_FLAG_LEFT_BLINKER: u8 = 1 << 3;
pub const TRAFFIC_FLAG_RIGHT_BLINKER: u8 = 1 << 4;

/// One nearby traffic vehicle (moving AI, attached AI trailer, convoy vehicle, or parked vehicle) extracted from
/// Prism3D's `game_traffic_u` manager by the plugin.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "camelCase"))]
pub struct TrafficVehicle {
    pub id: u32,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Orientation heading in turns `0..1` (`0` = north `-z`, turning west `-x`, matching `Telemetry::heading`).
    pub heading: f32,
    /// Forward speed in m/s.
    pub speed: f32,
    /// Longitudinal acceleration in m/s².
    pub acceleration: f32,
    /// Bounding box dimensions in metres.
    pub width: f32,
    pub height: f32,
    pub length: f32,
    /// Vehicle classification (`TRAFFIC_KIND_*`).
    pub kind: u8,
    /// Status bitflags (`TRAFFIC_FLAG_*`).
    pub flags: u8,
    pub _pad: [u8; 2],
}

/// Snapshot of nearby AI & parked traffic vehicles published by the plugin.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct TrafficBlock {
    pub frame: u64,
    pub count: u32,
    pub vehicles: [TrafficVehicle; TRAFFIC_MAX],
}

impl Default for TrafficBlock {
    fn default() -> Self {
        Self { frame: 0, count: 0, vehicles: [TrafficVehicle::default(); TRAFFIC_MAX] }
    }
}

impl TrafficBlock {
    pub fn vehicles(&self) -> &[TrafficVehicle] {
        &self.vehicles[..(self.count as usize).min(TRAFFIC_MAX)]
    }
}

// SAFETY: `TrafficVehicle` and `TrafficBlock` consist solely of plain numeric primitives (`u8`, `u32`, `u64`, `f32`,
// `f64`) with `#[repr(C)]` layout, and `TrafficBlock::vehicles()` bounds `count` by `TRAFFIC_MAX`.
unsafe impl Plain for TrafficVehicle {}
// SAFETY: see `TrafficVehicle` above.
unsafe impl Plain for TrafficBlock {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CAB_MARK_HEIGHT, CAB_MARK_WIDTH, PARKING_MARK_HEIGHT, PARKING_MARK_WIDTH, SCREEN_HEIGHT, SCREEN_WIDTH,
    };

    #[test]
    fn cluster_texture_dimensions_never_overlap_center_screens_or_marks() {
        assert_ne!(CLUSTER_WIDTH, SCREEN_WIDTH);
        assert_ne!(CLUSTER_WIDTH, CAB_MARK_WIDTH);
        assert_ne!(CLUSTER_WIDTH, PARKING_MARK_WIDTH);
        for slot in 0..MAX_CLUSTER_SLOTS {
            let h = cluster_texture_height(slot);
            assert_eq!(cluster_slot_for_texture(CLUSTER_WIDTH, h), Some(slot));
            assert_eq!(cluster_page_for_mark(CLUSTER_WIDTH, h), None);
        }
        assert_eq!(cluster_slot_for_texture(CLUSTER_WIDTH, cluster_texture_height(MAX_CLUSTER_SLOTS)), None);
        assert_eq!(cluster_slot_for_texture(SCREEN_WIDTH, SCREEN_HEIGHT), None);
        for page in CLUSTER_PAGE_MARK_MIN_HEIGHT..=CLUSTER_PAGE_MARK_MAX_HEIGHT {
            assert_eq!(cluster_page_for_mark(CLUSTER_PAGE_MARK_WIDTH, page), Some(page));
            assert_eq!(cluster_slot_for_texture(CLUSTER_PAGE_MARK_WIDTH, page), None);
        }
        assert_eq!(cluster_page_for_mark(CLUSTER_PAGE_MARK_WIDTH, 0), None);
        assert_eq!(cluster_page_for_mark(CLUSTER_PAGE_MARK_WIDTH, 9), None);
        assert_eq!(cluster_page_for_mark(CAB_MARK_WIDTH, CAB_MARK_HEIGHT), None);
        assert_eq!(cluster_page_for_mark(PARKING_MARK_WIDTH, PARKING_MARK_HEIGHT), None);
    }

    #[test]
    fn cluster_page_place_matches_physical_aspect_ratio() {
        let wide = cluster_page_place(2.6667);
        assert_eq!((wide.width, wide.rows, wide.height), (1600, 600, 600));
        let phone_21_9 = cluster_page_place(21.0 / 9.0);
        assert_eq!((phone_21_9.width, phone_21_9.rows, phone_21_9.height), (1600, 600, 686));
        let phone_20_9 = cluster_page_place(20.0 / 9.0);
        assert_eq!((phone_20_9.width, phone_20_9.rows, phone_20_9.height), (1600, 600, 720));
        let phone_19_5_9 = cluster_page_place(DEFAULT_MOBILE_ASPECT);
        assert_eq!((phone_19_5_9.width, phone_19_5_9.rows, phone_19_5_9.height), (1600, 600, 738));
        let phone_16_9 = cluster_page_place(16.0 / 9.0);
        assert_eq!((phone_16_9.width, phone_16_9.rows, phone_16_9.height), (1600, 600, 900));
        // Invalid/extreme ratios are clamped safely.
        assert_eq!(cluster_page_place(f64::NAN).height, 640);
        // Mobile clamp strictly forbids portrait (< 1.60) and invalid inputs.
        assert!((clamp_mobile_aspect(0.5) - MIN_MOBILE_ASPECT).abs() < 1e-6);
        assert!((clamp_mobile_aspect(f64::NAN) - DEFAULT_MOBILE_ASPECT).abs() < 1e-6);
        assert!((clamp_mobile_aspect(3.5) - MAX_MOBILE_ASPECT).abs() < 1e-6);
    }

    #[test]
    fn vehicle_quirks_cover_physical_blinkers_bezel_insets_and_evs() {
        let man = quirks_for_vehicle("vehicle.man.tgx_2020");
        assert!(man.has_physical_blinkers);
        assert!(man.safe_insets.bottom >= 0.10);
        assert!(quirks_for_vehicle("daf.2021").has_physical_blinkers);
        assert!(quirks_for_vehicle("vehicle.daf.xf_electric").is_electric);
        assert!(quirks_for_vehicle("scania.s_2024e").is_electric);
        assert!(!quirks_for_vehicle("volvo.fh_2024").has_physical_blinkers);
        assert_eq!(quirks_for_vehicle("vehicle.mercedes.actros2019").aspect_override, Some(2.35));
        assert!(quirks_for_vehicle("mercedes.eactros_600").is_electric);
        assert!(quirks_for_vehicle("vehicle.volvo.fh_2024e").is_electric);
        assert_eq!(quirks_for_vehicle("vehicle.scania.s_2024").aspect_override, Some(2.40));
        assert_eq!(quirks_for_vehicle("vehicle.mack.pioneer").aspect_override, Some(2.40));
    }
}
