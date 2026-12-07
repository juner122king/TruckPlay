//! Engine RPM & torque parameters parsed from a vehicle's fitted `accessory_engine_data` `.sii` definition.
//!
//! Derives the tachometer's optimal RPM band (`eco_rpm`) and redline (`redline_rpm`) from the engine's
//! `torque_curve[]` peak torque plateau, falling back to `rpm_range_high_gear` / `rpm_range_low_gear` and
//! finally `rpm_limit` ratios when a definition omits them.

use serde::{Deserialize, Serialize};

use crate::sii::Unit;

/// Default idle RPM in ETS2/ATS when `rpm_idle` is omitted from `accessory_engine_data`.
pub const DEFAULT_RPM_IDLE: f32 = 550.0;
/// Default governed RPM limit in ETS2/ATS when `rpm_limit` is omitted from `accessory_engine_data`.
pub const DEFAULT_RPM_LIMIT: f32 = 2500.0;

/// Which `accessory_engine_data` attribute produced [`EngineProfile::eco_rpm`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineBandSource {
    TorqueCurve,
    HighGearRange,
    LowGearRange,
    RpmLimitFallback,
}

/// Engine configuration parameters forwarded to the digital instrument cluster for dynamic tachometer scaling.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineProfile {
    /// Vehicle model id as reported by the SDK (e.g. `vehicle.scania.s_2016`), used to guard against stale profiles.
    pub vehicle_id: String,
    /// Fitted engine definition path in game/mod files (e.g. `/def/vehicle/truck/scania.s_2016/engine/dc16_730.sii`).
    pub data_path: String,
    /// Peak torque in Nm (`torque:` attribute), if present.
    pub torque: Option<f32>,
    /// Idle RPM (`rpm_idle:`, defaults to 550).
    pub rpm_idle: f32,
    /// Governed maximum RPM (`rpm_limit:`, defaults to 2500).
    pub rpm_limit: f32,
    /// Optimal / eco RPM range `[low, high]` in RPM.
    pub eco_rpm: [f32; 2],
    /// Redline start RPM.
    pub redline_rpm: f32,
    /// Low-gear automatic shift range `(downshift, upshift)` from `rpm_range_low_gear`, if defined.
    pub rpm_range_low_gear: Option<[f32; 2]>,
    /// High-gear automatic shift range `(downshift, upshift)` from `rpm_range_high_gear`, if defined.
    pub rpm_range_high_gear: Option<[f32; 2]>,
    /// Power-mode shift range `(downshift, upshift)` from `rpm_range_power`, if defined.
    pub rpm_range_power: Option<[f32; 2]>,
    /// How `eco_rpm` was derived.
    pub source: EngineBandSource,
}

/// Parses an [`EngineProfile`] from the first `accessory_engine_data` unit (or the first non-empty unit) in `units`.
pub fn from_units(units: &[Unit], vehicle_id: &str, data_path: &str) -> Option<EngineProfile> {
    let unit = units
        .iter()
        .find(|u| u.class == "accessory_engine_data")
        .or_else(|| units.iter().find(|u| !u.class.is_empty()))?;
    Some(from_unit(unit, vehicle_id, data_path))
}

/// Derives an [`EngineProfile`] from a single `accessory_engine_data` SII unit.
pub fn from_unit(unit: &Unit, vehicle_id: &str, data_path: &str) -> EngineProfile {
    let rpm_limit = unit
        .get("rpm_limit")
        .and_then(parse_sii_float)
        .filter(|&v| v.is_finite() && v > 800.0)
        .unwrap_or(DEFAULT_RPM_LIMIT);
    let rpm_idle = unit
        .get("rpm_idle")
        .and_then(parse_sii_float)
        .filter(|&v| v.is_finite() && v >= 200.0 && v < rpm_limit * 0.6)
        .unwrap_or(DEFAULT_RPM_IDLE);
    let torque = unit.get("torque").and_then(parse_sii_float).filter(|&v| v.is_finite() && v > 0.0);

    let rpm_range_low_gear = unit.get("rpm_range_low_gear").and_then(|s| parse_rpm_range(s, rpm_limit));
    let rpm_range_high_gear = unit.get("rpm_range_high_gear").and_then(|s| parse_rpm_range(s, rpm_limit));
    let rpm_range_power = unit.get("rpm_range_power").and_then(|s| parse_rpm_range(s, rpm_limit));

    let mut curve: Vec<(f32, f32)> = unit
        .all("torque_curve")
        .filter_map(parse_float2)
        .filter(|&(rpm, factor)| rpm.is_finite() && factor.is_finite() && rpm >= 0.0 && factor >= 0.0)
        .collect();
    curve.sort_by(|a, b| a.0.total_cmp(&b.0));

    let (eco_rpm, source) = derive_eco_band(&curve, rpm_idle, rpm_limit, rpm_range_high_gear, rpm_range_low_gear);
    let redline_rpm = derive_redline(eco_rpm[1], rpm_limit, rpm_range_power);

    EngineProfile {
        vehicle_id: vehicle_id.to_owned(),
        data_path: data_path.to_owned(),
        torque,
        rpm_idle,
        rpm_limit,
        eco_rpm,
        redline_rpm,
        rpm_range_low_gear,
        rpm_range_high_gear,
        rpm_range_power,
        source,
    }
}

fn derive_eco_band(
    curve: &[(f32, f32)],
    rpm_idle: f32,
    rpm_limit: f32,
    high_gear: Option<[f32; 2]>,
    low_gear: Option<[f32; 2]>,
) -> ([f32; 2], EngineBandSource) {
    let min_low = (rpm_idle + 150.0).max(rpm_limit * 0.25);
    let max_high = rpm_limit * 0.85;

    if let Some(span) = eco_from_torque_curve(curve, min_low, max_high) {
        return (span, EngineBandSource::TorqueCurve);
    }
    if let Some([lo, hi]) = high_gear {
        let low = round_25(lo.max(rpm_idle + 100.0));
        let high = round_25(hi.min(rpm_limit * 0.88));
        if high - low >= 100.0 {
            return ([low, high], EngineBandSource::HighGearRange);
        }
    }
    if let Some([lo, hi]) = low_gear {
        let low = round_25(lo.max(rpm_idle + 200.0));
        let high = round_25(hi.min(rpm_limit * 0.88));
        if high - low >= 100.0 {
            return ([low, high], EngineBandSource::LowGearRange);
        }
    }
    ([round_25(rpm_limit * 0.42), round_25(rpm_limit * 0.62)], EngineBandSource::RpmLimitFallback)
}

fn eco_from_torque_curve(curve: &[(f32, f32)], min_low: f32, max_high: f32) -> Option<[f32; 2]> {
    if curve.len() < 2 || max_high <= min_low + 100.0 {
        return None;
    }
    let peak = curve.iter().map(|&(_, f)| f).fold(0.0f32, f32::max);
    if peak <= 0.0 {
        return None;
    }
    // Primary: >= 95% peak torque plateau. If the peak is very sharp (< 150 RPM wide), relax to 90%.
    let mut raw = peak_interval_above(curve, peak * 0.95, peak)?;
    if raw[1] - raw[0] < 150.0
        && let Some(wider) = peak_interval_above(curve, peak * 0.90, peak)
    {
        raw = wider;
    }
    // Reject curves whose peak falls entirely outside plausible operating RPMs.
    if raw[1] <= min_low || raw[0] >= max_high {
        return None;
    }
    let low = round_25(raw[0].clamp(min_low, max_high - 100.0));
    let high = round_25(raw[1].clamp(low + 100.0, max_high));
    (high - low >= 100.0).then_some([low, high])
}

/// Finds the contiguous RPM interval where the piecewise-linear curve is `>= threshold` and contains a peak point.
fn peak_interval_above(curve: &[(f32, f32)], threshold: f32, peak: f32) -> Option<[f32; 2]> {
    let mut intervals: Vec<[f32; 2]> = Vec::new();
    let mut push_segment = |a: f32, b: f32| {
        if let Some(last) = intervals.last_mut()
            && a <= last[1] + 1e-3
        {
            last[1] = last[1].max(b);
            return;
        }
        intervals.push([a, b]);
    };

    for pair in curve.windows(2) {
        let (r0, f0) = pair[0];
        let (r1, f1) = pair[1];
        if (r1 - r0).abs() <= f32::EPSILON {
            if f0 >= threshold || f1 >= threshold {
                push_segment(r0, r1);
            }
            continue;
        }
        match (f0 >= threshold, f1 >= threshold) {
            (true, true) => push_segment(r0, r1),
            (false, true) => {
                let t = (threshold - f0) / (f1 - f0);
                let cross = r0 + t * (r1 - r0);
                push_segment(cross, r1);
            }
            (true, false) => {
                let t = (f0 - threshold) / (f0 - f1);
                let cross = r0 + t * (r1 - r0);
                push_segment(r0, cross);
            }
            (false, false) => {}
        }
    }

    let peak_rpms: Vec<f32> =
        curve.iter().filter(|&&(_, f)| (peak - f).abs() <= 1e-4 * peak).map(|&(r, _)| r).collect();
    intervals
        .into_iter()
        .filter(|&[lo, hi]| peak_rpms.iter().any(|&r| r >= lo - 1e-2 && r <= hi + 1e-2))
        .max_by(|a, b| (a[1] - a[0]).total_cmp(&(b[1] - b[0])))
}

fn derive_redline(eco_high: f32, rpm_limit: f32, power_range: Option<[f32; 2]>) -> f32 {
    let max_red = rpm_limit * 0.92;
    let min_red = (eco_high + 150.0).min(max_red);
    let raw = match power_range {
        Some([_, p_hi]) if p_hi < rpm_limit * 0.95 => p_hi.max(rpm_limit * 0.82),
        _ => rpm_limit * 0.85,
    };
    round_25(raw.clamp(min_red, max_red))
}

fn round_25(rpm: f32) -> f32 {
    (rpm / 25.0).round() * 25.0
}

fn parse_rpm_range(raw: &str, rpm_limit: f32) -> Option<[f32; 2]> {
    let (lo, hi) = parse_float2(raw)?;
    if !lo.is_finite() || !hi.is_finite() || lo < 300.0 || hi <= lo + 50.0 || lo >= rpm_limit {
        return None;
    }
    Some([lo, hi.min(rpm_limit)])
}

/// Parses an SII `float2` pair such as `(1000, 1.0)` or `(&447a0000, &3f800000)`.
pub fn parse_float2(raw: &str) -> Option<(f32, f32)> {
    let trimmed = raw.trim().trim_start_matches('(').trim_end_matches(')');
    let (left, right) = trimmed.split_once(',')?;
    Some((parse_sii_float(left)?, parse_sii_float(right)?))
}

/// Parses an SII float literal, supporting both decimal (`1000.0`) and SCS hex IEEE-754 (`&447a0000`).
pub fn parse_sii_float(raw: &str) -> Option<f32> {
    let s = raw.trim();
    if let Some(hex) = s.strip_prefix('&') {
        let bits = u32::from_str_radix(hex.trim(), 16).ok()?;
        let val = f32::from_bits(bits);
        return val.is_finite().then_some(val);
    }
    let val = s.parse::<f32>().ok()?;
    val.is_finite().then_some(val)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sii;

    fn parse_engine(sii_text: &str, vehicle_id: &str, path: &str) -> EngineProfile {
        let units = sii::parse(sii_text);
        from_units(&units, vehicle_id, path).expect("engine unit parsed")
    }

    #[test]
    fn derives_scania_v8_eco_and_redline_from_torque_curve() {
        let text = r#"SiiNunit
{
accessory_engine_data : dc16_730.scania.s_2016.engine
{
    torque: 3500
    torque_curve[]: (300, 0)
    torque_curve[]: (440, 0.5)
    torque_curve[]: (1000, 1)
    torque_curve[]: (1400, 1)
    torque_curve[]: (1900, 0.77)
    torque_curve[]: (2400, 0.5)
    torque_curve[]: (2600, 0)
    rpm_idle: 550
    rpm_limit: 2500
    rpm_range_low_gear: (700, 1500)
    rpm_range_high_gear: (1000, 1500)
    rpm_range_power: (1550, 1950)
}
}
"#;
        let profile =
            parse_engine(text, "vehicle.scania.s_2016", "/def/vehicle/truck/scania.s_2016/engine/dc16_730.sii");
        assert_eq!(profile.source, EngineBandSource::TorqueCurve);
        assert_eq!(profile.torque, Some(3500.0));
        assert_eq!(profile.rpm_limit, 2500.0);
        assert_eq!(profile.eco_rpm, [950.0, 1500.0]);
        assert_eq!(profile.redline_rpm, 2050.0);
        assert_eq!(profile.rpm_range_low_gear, Some([700.0, 1500.0]));
        assert_eq!(profile.rpm_range_high_gear, Some([1000.0, 1500.0]));
        assert_eq!(profile.rpm_range_power, Some([1550.0, 1950.0]));
    }

    #[test]
    fn derives_daf_ngd_low_rpm_band() {
        let text = r#"SiiNunit
{
accessory_engine_data : mx13_390.daf.2021.engine
{
    torque: 2550
    torque_curve[]: (300, 0)
    torque_curve[]: (600, 0.6)
    torque_curve[]: (900, 1.0)
    torque_curve[]: (1125, 1.0)
    torque_curve[]: (1450, 0.9)
    torque_curve[]: (1600, 0.85)
    torque_curve[]: (2100, 0.5)
    rpm_idle: 550
    rpm_limit: 2100
    rpm_range_high_gear: (900, 1300)
    rpm_range_power: (1400, 1800)
}
}
"#;
        let profile = parse_engine(text, "vehicle.daf.2021", "/def/vehicle/truck/daf.2021/engine/mx13_390.sii");
        assert_eq!(profile.source, EngineBandSource::TorqueCurve);
        assert_eq!(profile.eco_rpm, [875.0, 1300.0]);
        assert_eq!(profile.redline_rpm, 1800.0);
    }

    #[test]
    fn derives_high_revving_mod_engine_band() {
        let text = r#"SiiNunit
{
accessory_engine_data : v8_gas.car.engine
{
    torque: 650
    torque_curve[]: (800, 0.4)
    torque_curve[]: (2800, 0.95)
    torque_curve[]: (4500, 1.0)
    torque_curve[]: (5500, 0.85)
    torque_curve[]: (6500, 0.5)
    rpm_idle: 750
    rpm_limit: 6500
}
}
"#;
        let profile = parse_engine(text, "vehicle.car.mod", "/def/vehicle/truck/car.mod/engine/v8_gas.sii");
        assert_eq!(profile.source, EngineBandSource::TorqueCurve);
        assert_eq!(profile.eco_rpm, [2800.0, 4825.0]);
        assert_eq!(profile.redline_rpm, 5525.0);
    }

    #[test]
    fn relaxes_threshold_for_sharp_single_point_peak() {
        let text = r#"SiiNunit
{
accessory_engine_data : sharp.test.engine
{
    torque_curve[]: (800, 0.5)
    torque_curve[]: (1200, 0.92)
    torque_curve[]: (1250, 1.0)
    torque_curve[]: (1300, 0.92)
    torque_curve[]: (1800, 0.5)
    rpm_limit: 2400
}
}
"#;
        let profile = parse_engine(text, "vehicle.test", "/def/vehicle/truck/test/engine/sharp.sii");
        assert_eq!(profile.source, EngineBandSource::TorqueCurve);
        // At 0.95 width is only ~62 RPM (< 150), so 0.90 relaxation widens it cleanly.
        assert!(profile.eco_rpm[1] - profile.eco_rpm[0] >= 125.0, "{:?}", profile.eco_rpm);
        assert!(profile.eco_rpm[0] < 1250.0 && profile.eco_rpm[1] > 1250.0);
    }

    #[test]
    fn falls_back_to_high_gear_range_then_rpm_limit() {
        let with_high_gear = r#"SiiNunit
{
accessory_engine_data : legacy.truck.engine
{
    rpm_limit: 2200
    rpm_range_high_gear: (1000, 1450)
}
}
"#;
        let p1 = parse_engine(with_high_gear, "vehicle.legacy", "/def/vehicle/truck/legacy/engine/std.sii");
        assert_eq!(p1.source, EngineBandSource::HighGearRange);
        assert_eq!(p1.eco_rpm, [1000.0, 1450.0]);
        assert_eq!(p1.redline_rpm, 1875.0);

        let minimal = r#"SiiNunit
{
accessory_engine_data : bare.truck.engine
{
    rpm_limit: 2000
}
}
"#;
        let p2 = parse_engine(minimal, "vehicle.bare", "/def/vehicle/truck/bare/engine/bare.sii");
        assert_eq!(p2.source, EngineBandSource::RpmLimitFallback);
        assert_eq!(p2.eco_rpm, [850.0, 1250.0]);
        assert_eq!(p2.redline_rpm, 1700.0);
    }

    #[test]
    fn parses_scs_hex_floats_and_ignores_malformed_entries() {
        // 1000.0 = 0x447a0000, 1.0 = 0x3f800000, 1400.0 = 0x44af0000
        assert_eq!(parse_float2("(&447a0000, &3f800000)"), Some((1000.0, 1.0)));
        assert_eq!(parse_float2("not_a_tuple"), None);
        let text = r#"SiiNunit
{
accessory_engine_data : hex.engine
{
    torque_curve[]: (&447a0000, &3f800000)
    torque_curve[]: (&44af0000, &3f800000)
    torque_curve[]: (bad, pair)
    rpm_limit: 2400
}
}
"#;
        let p = parse_engine(text, "vehicle.hex", "/def/vehicle/truck/hex/engine/hex.sii");
        assert_eq!(p.source, EngineBandSource::TorqueCurve);
        assert_eq!(p.eco_rpm, [1000.0, 1400.0]);
    }
}
