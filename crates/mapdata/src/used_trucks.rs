//! Used-truck specification enrichment from game/DLC/mod `/def/vehicle/truck/...` archives.
//!
//! Parses each offered vehicle's `data.sii`, engine, transmission, chassis, cabin, and accessory prices
//! lazily with per-path caching so save refreshes stay fast even with large mod load orders. When a
//! definition file is absent or unreadable (e.g. encrypted/missing mod), falls back to deterministic
//! path-convention inference (`from_def: false`).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use crate::archive::Archive;
use crate::files::{FileError, GameFiles, Mount};
use crate::locale::Strings;
use crate::save::{UsedTruckOffer, UsedTruckSpec};
use crate::sii::{self, Unit};

/// Brand display labels for vanilla ETS2 / ATS manufacturers.
const BRAND_NAMES: &[(&str, &str)] = &[
    ("daf", "DAF"),
    ("iveco", "Iveco"),
    ("man", "MAN"),
    ("mb", "Mercedes-Benz"),
    ("mercedes", "Mercedes-Benz"),
    ("renault", "Renault Trucks"),
    ("scania", "Scania"),
    ("volvo", "Volvo"),
    ("freightliner", "Freightliner"),
    ("international", "International"),
    ("kenworth", "Kenworth"),
    ("mack", "Mack"),
    ("peterbilt", "Peterbilt"),
    ("westernstar", "Western Star"),
];

#[derive(Clone, Debug, Default)]
struct CachedAccessoryDef {
    price: Option<i64>,
    brand_id: Option<String>,
    brand_name: Option<String>,
    name: Option<String>,
    horsepower: Option<u32>,
    torque_nm: Option<u32>,
    gears: Option<u32>,
    retarder: bool,
    axle_config: Option<String>,
    tank_liters: Option<u32>,
}

/// Cached resolver holding mounted game/mod def archives, localization strings, and parsed accessory defs.
pub struct UsedTruckDefResolver {
    files: GameFiles,
    strings: Strings,
    cache: HashMap<String, Option<CachedAccessoryDef>>,
}

impl UsedTruckDefResolver {
    pub fn load(game_dir: &Path, mod_files: &[PathBuf], language: Option<&str>) -> Result<Self, FileError> {
        let files = mount_used_truck_files(game_dir, mod_files)?;
        let strings = load_locale(&files, language);
        Ok(Self { files, strings, cache: HashMap::new() })
    }

    #[cfg(test)]
    pub fn from_files(files: GameFiles, strings: Strings) -> Self {
        Self { files, strings, cache: HashMap::new() }
    }

    /// Populates `offer.spec` for each offer in `offers`, using cached `.sii` definitions with path fallback.
    pub fn enrich_offers(&mut self, offers: &mut [UsedTruckOffer]) {
        for offer in offers {
            offer.spec = Some(self.resolve_spec(&offer.model, &offer.accessory_paths));
        }
    }

    fn resolve_spec(&mut self, model: &str, accessory_paths: &[String]) -> UsedTruckSpec {
        let fallback = infer_spec_from_paths(model, accessory_paths);
        let mut spec = fallback.clone();
        let mut reference_price = 0i64;
        let mut priced_count = 0usize;
        let mut resolved_any_def = false;

        for path in accessory_paths {
            let def = self.lookup_accessory(path).cloned();
            let Some(def) = def else { continue };
            resolved_any_def = true;
            if let Some(p) = def.price
                && p > 0
            {
                reference_price += p;
                priced_count += 1;
            }
            let lower = path.to_ascii_lowercase();
            if lower.ends_with("/data.sii") {
                if def.brand_id.is_some() {
                    spec.brand_id = def.brand_id;
                }
                if def.brand_name.is_some() {
                    spec.brand_name = def.brand_name;
                }
                if def.name.is_some() {
                    spec.display_name = def.name;
                }
            } else if lower.contains("/engine/") {
                if def.name.is_some() {
                    spec.engine_name = def.name;
                }
                if def.horsepower.is_some() {
                    spec.horsepower = def.horsepower;
                }
                if def.torque_nm.is_some() {
                    spec.torque_nm = def.torque_nm;
                }
            } else if lower.contains("/transmission/") {
                if def.name.is_some() {
                    spec.transmission_name = def.name;
                }
                if def.gears.is_some() {
                    spec.gears = def.gears;
                }
                if def.retarder {
                    spec.retarder = true;
                }
            } else if lower.contains("/chassis/") {
                if def.name.is_some() {
                    spec.chassis_name = def.name;
                }
                if def.axle_config.is_some() {
                    spec.axle_config = def.axle_config;
                }
                if def.tank_liters.is_some() {
                    spec.tank_liters = def.tank_liters;
                }
            } else if lower.contains("/cabin/") && def.name.is_some() {
                spec.cabin_name = def.name;
            }
        }

        // Compose a clean full display name when data.sii gave only model or localized string.
        if let Some(display) = spec.display_name.clone() {
            if let Some(brand) = spec.brand_name.as_deref()
                && !display.to_ascii_lowercase().starts_with(&brand.to_ascii_lowercase())
            {
                spec.display_name = Some(format!("{brand} {display}"));
            }
        }
        // Only expose reference price when enough parts resolved to represent a real new-truck configuration.
        if priced_count >= 3 && reference_price > 0 {
            spec.reference_price = Some(reference_price);
        }
        spec.from_def = resolved_any_def;
        spec
    }

    fn lookup_accessory(&mut self, path: &str) -> Option<&CachedAccessoryDef> {
        let key = path.trim().to_owned();
        if !self.cache.contains_key(&key) {
            let parsed = sii::read_units(&self.files, &key)
                .ok()
                .and_then(|units| units.into_iter().find(|u| !u.class.is_empty()))
                .map(|unit| parse_accessory_unit(&key, &unit, &self.strings));
            self.cache.insert(key.clone(), parsed);
        }
        self.cache.get(&key).and_then(Option::as_ref)
    }
}

fn load_locale(files: &GameFiles, language: Option<&str>) -> Strings {
    let mut candidates = Vec::new();
    if let Some(lang) = language.filter(|l| !l.trim().is_empty()) {
        candidates.push(lang.trim());
    }
    if !candidates.contains(&"en_gb") {
        candidates.push("en_gb");
    }
    if !candidates.contains(&"en_us") {
        candidates.push("en_us");
    }
    for lang in candidates {
        if let Ok(strings) = Strings::load(files, lang)
            && !strings.is_empty()
        {
            return strings;
        }
    }
    Strings::default()
}

fn resolve_text(raw: &str, strings: &Strings) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Some ETS2/ATS names mix literal text and `@@token@@` segments, e.g. "730 @@hp@@ (537 @@kw@@)".
    if !trimmed.contains("@@") {
        return Some(trimmed.to_owned());
    }
    if let Some(whole) = strings.resolve(trimmed) {
        return Some(whole.to_owned());
    }
    let mut out = String::new();
    let mut rest = trimmed;
    while let Some(start) = rest.find("@@") {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 2..];
        if let Some(end) = after_start.find("@@") {
            let key = &after_start[..end];
            let token = format!("@@{key}@@");
            if let Some(val) = strings.resolve(&token) {
                out.push_str(val);
            } else {
                out.push_str(key);
            }
            rest = &after_start[end + 2..];
        } else {
            out.push_str("@@");
            rest = after_start;
        }
    }
    out.push_str(rest);
    let cleaned = out.trim().to_owned();
    (!cleaned.is_empty()).then_some(cleaned)
}

fn parse_i64_attr(val: &str) -> Option<i64> {
    val.trim().parse::<i64>().ok().or_else(|| val.trim().parse::<f64>().ok().map(|f| f.round() as i64))
}

fn parse_u32_attr(val: &str) -> Option<u32> {
    val.trim()
        .parse::<u32>()
        .ok()
        .or_else(|| val.trim().parse::<f64>().ok().filter(|f| *f >= 0.0).map(|f| f.round() as u32))
}

fn parse_accessory_unit(path: &str, unit: &Unit, strings: &Strings) -> CachedAccessoryDef {
    let mut def = CachedAccessoryDef::default();
    def.price = unit.get("price").and_then(parse_i64_attr).filter(|&p| p >= 0);
    def.name = unit.get("name").and_then(|s| resolve_text(s, strings));

    let lower = path.to_ascii_lowercase();
    if lower.ends_with("/data.sii") || unit.class == "accessory_truck_data" {
        let brand_raw = unit.get("brand_id").or_else(|| unit.get("brand")).map(str::trim);
        if let Some(b) = brand_raw.filter(|b| !b.is_empty()) {
            let clean_id = b
                .strip_prefix("@@brand_")
                .and_then(|s| s.strip_suffix("@@"))
                .unwrap_or(b)
                .to_ascii_lowercase();
            def.brand_id = Some(clean_id.clone());
            def.brand_name = unit
                .get("brand")
                .and_then(|s| resolve_text(s, strings))
                .or_else(|| known_brand_name(&clean_id).map(str::to_owned));
        }
    } else if lower.contains("/engine/") || unit.class == "accessory_engine_data" {
        def.torque_nm = unit.get("torque").and_then(parse_u32_attr).filter(|&t| t > 0);
        def.horsepower = extract_horsepower_from_unit(unit, strings, path);
    } else if lower.contains("/transmission/") || unit.class == "accessory_transmission_data" {
        let forward_gears = unit.all("ratios_forward").count() as u32;
        if forward_gears > 0 {
            def.gears = Some(forward_gears);
        } else {
            def.gears = extract_gears_from_text(def.name.as_deref().unwrap_or(path));
        }
        def.retarder = unit.get("retarder").and_then(parse_u32_attr).is_some_and(|r| r > 0);
    } else if lower.contains("/chassis/") || unit.class == "accessory_chassis_data" {
        def.tank_liters = unit.get("tank_size").and_then(parse_u32_attr).filter(|&v| v > 0);
        def.axle_config = def
            .name
            .as_deref()
            .and_then(extract_axle_config)
            .or_else(|| extract_axle_config(path));
    }
    def
}

fn extract_horsepower_from_unit(unit: &Unit, strings: &Strings, path: &str) -> Option<u32> {
    // 1. Prefer `info[]` lines (ETS2/ATS display lines e.g. "@@hp@@ 730" or "730 @@hp@@ (537 @@kw@@)").
    for line in unit.all("info") {
        let resolved = resolve_text(line, strings).unwrap_or_else(|| line.to_owned());
        if let Some(hp) = extract_hp_number(&resolved) {
            return Some(hp);
        }
    }
    // 2. Fallback to `name` field.
    if let Some(name) = unit.get("name").and_then(|s| resolve_text(s, strings))
        && let Some(hp) = extract_hp_number(&name)
    {
        return Some(hp);
    }
    // 3. Fallback to `data_path` filename convention (e.g. `dc16_730.sii`, `d13k500.sii`).
    extract_hp_from_path(path)
}

fn extract_hp_number(text: &str) -> Option<u32> {
    let lower = text.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    // Look for `<num> hp/ps/bhp/马力` or `hp <num>`.
    for pair in tokens.windows(2) {
        if matches!(pair[1], "hp" | "ps" | "bhp" | "cv" | "ch")
            && let Ok(v) = pair[0].parse::<u32>()
            && (200..=1500).contains(&v)
        {
            return Some(v);
        }
        if matches!(pair[0], "hp" | "ps" | "bhp")
            && let Ok(v) = pair[1].parse::<u32>()
            && (200..=1500).contains(&v)
        {
            return Some(v);
        }
    }
    // Inline glued tokens like `730hp` or `500ps`.
    for tok in &tokens {
        for suffix in ["bhp", "hp", "ps"] {
            if let Some(num) = tok.strip_suffix(suffix)
                && let Ok(v) = num.parse::<u32>()
                && (200..=1500).contains(&v)
            {
                return Some(v);
            }
        }
    }
    // Fallback: kW -> HP (`537 kw` -> `730 hp`).
    for pair in tokens.windows(2) {
        if pair[1] == "kw"
            && let Ok(kw) = pair[0].parse::<f32>()
            && (150.0..=1100.0).contains(&kw)
        {
            return Some((kw * 1.35962).round() as u32);
        }
    }
    None
}

fn extract_hp_from_path(path: &str) -> Option<u32> {
    let file = path.rsplit('/').next()?.trim_end_matches(".sii").to_ascii_lowercase();
    let mut digits = String::new();
    let mut candidates = Vec::new();
    for ch in file.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if !digits.is_empty() {
            if let Ok(v) = digits.parse::<u32>()
                && (280..=900).contains(&v)
            {
                candidates.push(v);
            }
            digits.clear();
        }
    }
    if !digits.is_empty()
        && let Ok(v) = digits.parse::<u32>()
        && (280..=900).contains(&v)
    {
        candidates.push(v);
    }
    candidates.last().copied()
}

fn extract_gears_from_text(text: &str) -> Option<u32> {
    let lower = text.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    for tok in tokens {
        if let Ok(v) = tok.parse::<u32>()
            && matches!(v, 6 | 8 | 10 | 12 | 13 | 14 | 16 | 18)
        {
            return Some(v);
        }
        if let Some(num) = tok.strip_suffix("spd").or_else(|| tok.strip_suffix('s'))
            && let Ok(v) = num.parse::<u32>()
            && matches!(v, 6 | 8 | 10 | 12 | 13 | 14 | 16 | 18)
        {
            return Some(v);
        }
    }
    None
}

fn extract_axle_config(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    for pattern in ["8x4", "8x6", "6x2/4", "6x2*4", "6x2_4", "6x4", "6x2", "4x2"] {
        if lower.contains(pattern) {
            return Some(pattern.replace('_', "/").replace('*', "×"));
        }
    }
    None
}

fn known_brand_name(id: &str) -> Option<&'static str> {
    let key = id.to_ascii_lowercase();
    BRAND_NAMES.iter().find(|(k, _)| *k == key).map(|(_, name)| *name)
}

/// Deterministic fallback specification inferred solely from `model` and accessory `data_path` conventions.
pub fn infer_spec_from_paths(model: &str, accessory_paths: &[String]) -> UsedTruckSpec {
    let brand_id = model.split('.').next().filter(|s| !s.is_empty()).map(|s| s.to_ascii_lowercase());
    let brand_name = brand_id.as_deref().and_then(known_brand_name).map(str::to_owned);
    let mut horsepower = None;
    let mut gears = None;
    let mut retarder = false;
    let mut axle_config = None;

    for path in accessory_paths {
        let lower = path.to_ascii_lowercase();
        if lower.contains("/engine/") && horsepower.is_none() {
            horsepower = extract_hp_from_path(path);
        } else if lower.contains("/transmission/") {
            if gears.is_none() {
                gears = extract_gears_from_text(path);
            }
            if lower.contains("_r.") || lower.contains("_retarder") || lower.contains("retarder") {
                retarder = true;
            }
        } else if lower.contains("/chassis/") && axle_config.is_none() {
            axle_config = extract_axle_config(path);
        }
    }

    UsedTruckSpec {
        brand_id,
        brand_name,
        display_name: None,
        engine_name: None,
        horsepower,
        torque_nm: None,
        transmission_name: None,
        gears,
        retarder,
        chassis_name: None,
        axle_config,
        tank_liters: None,
        cabin_name: None,
        reference_price: None,
        from_def: false,
    }
}

/// Mounts `def.scs`, `locale.scs`, `dlc_*.scs`, and any active mods touching `/def/vehicle/truck` or `/locale`.
pub fn mount_used_truck_files(game_dir: &Path, mod_files: &[PathBuf]) -> Result<GameFiles, FileError> {
    let mut mounts = Vec::new();
    let open_archive = |path: &Path| -> Result<Mount, FileError> {
        Archive::open(path).map(Mount::Archive).map_err(|error| FileError {
            path: String::new(),
            mount: path.to_owned(),
            error,
        })
    };

    if game_dir.join("def.scs").is_file() {
        for base in ["def.scs", "locale.scs"] {
            let path = game_dir.join(base);
            if path.is_file() {
                mounts.push(open_archive(&path)?);
            }
        }
        let mut dlcs: Vec<PathBuf> = std::fs::read_dir(game_dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.is_file()
                    && path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("dlc_") && n.ends_with(".scs"))
            })
            .collect();
        dlcs.sort();
        for dlc in dlcs {
            if let Ok(mount) = open_archive(&dlc) {
                mounts.push(mount);
            }
        }
    } else if game_dir.is_dir() && (game_dir.join("def").is_dir() || game_dir.join("locale").is_dir()) {
        mounts.push(Mount::Folder(game_dir.to_owned()));
    }

    let mut files = GameFiles::new(mounts);
    let mut seen_mods = HashSet::new();
    for path in mod_files {
        if !seen_mods.insert(path.clone()) {
            continue;
        }
        if path.is_dir() {
            if path.join("def/vehicle/truck").is_dir() || path.join("locale").is_dir() {
                files.mount(Mount::Folder(path.clone()));
            }
            continue;
        }
        let Ok(archive) = Archive::open(path) else { continue };
        let relevant = archive.list("def/vehicle/truck").ok().flatten().is_some()
            || archive.list("locale").ok().flatten().is_some();
        if relevant {
            files.mount(Mount::Archive(archive));
        }
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TempDir;

    #[test]
    fn enriches_used_truck_spec_from_def_files() {
        let dir = TempDir::new();
        let truck_dir = dir.path.join("def/vehicle/truck/scania.s_2016");
        std::fs::create_dir_all(truck_dir.join("engine")).unwrap();
        std::fs::create_dir_all(truck_dir.join("transmission")).unwrap();
        std::fs::create_dir_all(truck_dir.join("chassis")).unwrap();
        std::fs::write(
            truck_dir.join("data.sii"),
            "SiiNunit\n{\naccessory_truck_data : vehicle.scania.s_2016\n{\n brand: \"Scania\"\n brand_id: scania\n name: \"S Highline\"\n price: 10000\n}\n}\n",
        )
        .unwrap();
        std::fs::write(
            truck_dir.join("engine/dc16_730.sii"),
            "SiiNunit\n{\naccessory_engine_data : dc16_730.scania.s_2016.engine\n{\n name: \"DC16 108 730 Euro 6\"\n price: 29500\n info[]: \"730 @@hp@@ (537 @@kw@@)\"\n torque: 3500\n}\n}\n",
        )
        .unwrap();
        std::fs::write(
            truck_dir.join("transmission/12_speed_ret.sii"),
            "SiiNunit\n{\naccessory_transmission_data : grso925r.scania.s_2016.transmission\n{\n name: \"Opticruise GRSO925R\"\n price: 14000\n retarder: 5\n ratios_forward[]: 11.32\n ratios_forward[]: 9.16\n ratios_forward[]: 7.19\n ratios_forward[]: 5.82\n ratios_forward[]: 4.63\n ratios_forward[]: 3.75\n ratios_forward[]: 3.02\n ratios_forward[]: 2.44\n ratios_forward[]: 1.92\n ratios_forward[]: 1.55\n ratios_forward[]: 1.24\n ratios_forward[]: 1.0\n}\n}\n",
        )
        .unwrap();
        std::fs::write(
            truck_dir.join("chassis/6x4.sii"),
            "SiiNunit\n{\naccessory_chassis_data : 6x4.scania.s_2016.chassis\n{\n name: \"Long 6x4\"\n price: 48000\n tank_size: 800\n}\n}\n",
        )
        .unwrap();

        let files = GameFiles::new(vec![Mount::Folder(dir.path.clone())]);
        let mut resolver = UsedTruckDefResolver::from_files(files, Strings::default());
        let mut offers = vec![UsedTruckOffer {
            id: "offer.1".into(),
            model: "scania.s_2016".into(),
            price: 68_000,
            accessory_paths: vec![
                "/def/vehicle/truck/scania.s_2016/data.sii".into(),
                "/def/vehicle/truck/scania.s_2016/engine/dc16_730.sii".into(),
                "/def/vehicle/truck/scania.s_2016/transmission/12_speed_ret.sii".into(),
                "/def/vehicle/truck/scania.s_2016/chassis/6x4.sii".into(),
            ],
            ..Default::default()
        }];

        resolver.enrich_offers(&mut offers);
        let spec = offers[0].spec.as_ref().unwrap();
        assert!(spec.from_def);
        assert_eq!(spec.brand_id.as_deref(), Some("scania"));
        assert_eq!(spec.brand_name.as_deref(), Some("Scania"));
        assert_eq!(spec.display_name.as_deref(), Some("Scania S Highline"));
        assert_eq!(spec.horsepower, Some(730));
        assert_eq!(spec.torque_nm, Some(3500));
        assert_eq!(spec.gears, Some(12));
        assert!(spec.retarder);
        assert_eq!(spec.axle_config.as_deref(), Some("6x4"));
        assert_eq!(spec.tank_liters, Some(800));
        assert_eq!(spec.reference_price, Some(101_500));
    }

    #[test]
    fn falls_back_to_path_inference_when_defs_missing() {
        let spec = infer_spec_from_paths(
            "daf.2021",
            &[
                "/def/vehicle/truck/daf.2021/engine/mx13_390.sii".into(),
                "/def/vehicle/truck/daf.2021/transmission/12_speed_r.sii".into(),
                "/def/vehicle/truck/daf.2021/chassis/4x2.sii".into(),
            ],
        );
        assert!(!spec.from_def);
        assert_eq!(spec.brand_name.as_deref(), Some("DAF"));
        assert_eq!(spec.horsepower, Some(390));
        assert_eq!(spec.gears, Some(12));
        assert!(spec.retarder);
        assert_eq!(spec.axle_config.as_deref(), Some("4x2"));
    }
}
