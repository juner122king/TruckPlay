//! Game economy definitions (`/def/economy_data.sii`, `/def/cargo*.sii`, `/def/company*.sii`, `/def/city*.sii`)
//! and job market pricing engine for ETS2 and ATS.
//!
//! Reads the player's actual base `def.scs`, `locale.scs`, DLCs, and relevant active mods so modded economies,
//! modded cargoes, and localized city/company/cargo names are priced and rendered accurately.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::archive::Archive;
use crate::files::{FileError, GameFiles, Mount};
use crate::locale::Strings;
use crate::save::{PlayerSkills, RawJobMarket, RawJobOffer};
use crate::sii::{self, Unit};

/// Economy parameters loaded from `/def/economy_data.sii` (with vanilla ETS2/ATS defaults).
#[derive(Clone, Debug, PartialEq)]
pub struct EconomyRules {
    pub is_ats: bool,
    pub fixed_revenue: f64,
    pub quick_job_fixed_revenue: f64,
    pub revenue_coef_per_km: f64,
    pub cargo_market_revenue_coef_per_km: f64,
    pub driver_revenue_coef_per_km: f64,
    pub revenue_per_km_base: f64,
    /// Per-skill-point bonus fraction for Long Distance deliveries (default 0.05 = 5% / pt).
    pub reward_bonus_long_dist: f64,
    /// Per-skill-point bonus fraction for High-Value cargo (default 0.05 = 5% / pt).
    pub reward_bonus_valuable: f64,
    /// Per-skill-point bonus fraction for Fragile cargo (default 0.05 = 5% / pt).
    pub reward_bonus_fragile: f64,
    /// Per-skill-point bonus fraction for Just-in-Time (Important / Urgent) deliveries (default 0.05 / pt).
    pub reward_bonus_urgent: f64,
    /// Base urgency delivery bonus for `[normal, important, urgent]` (e.g. `[0.0, 0.20, 0.30]`).
    pub urgency_base_bonus: [f64; 3],
    /// Proficiency bonus fraction per player level (default 0.015 in ETS2, 0.01 in ATS).
    pub reward_bonus_level: f64,
    /// Maximum proficiency bonus multiplier (default 1.0 = +100%).
    pub reward_bonus_level_cap: f64,
    /// Distance thresholds (km) for Long Distance skill levels `0..=5`.
    pub skill_distance: [u32; 6],
    /// Optional explicit cumulative XP table if present in `economy_data.sii`.
    pub level_xp: Vec<u64>,
}

impl EconomyRules {
    pub fn defaults(is_ats: bool) -> Self {
        Self {
            is_ats,
            fixed_revenue: 600.0,
            quick_job_fixed_revenue: 350.0,
            revenue_coef_per_km: 0.9,
            cargo_market_revenue_coef_per_km: 1.0,
            driver_revenue_coef_per_km: 0.67,
            revenue_per_km_base: 15.0,
            reward_bonus_long_dist: 0.05,
            reward_bonus_valuable: 0.05,
            reward_bonus_fragile: 0.05,
            reward_bonus_urgent: 0.05,
            urgency_base_bonus: [0.0, 0.20, 0.30],
            reward_bonus_level: if is_ats { 0.01 } else { 0.015 },
            reward_bonus_level_cap: 1.0,
            skill_distance: [250, 350, 550, 850, 1100, 1500],
            level_xp: Vec::new(),
        }
    }

    pub fn from_units(units: &[Unit], is_ats: bool) -> Self {
        let mut rules = Self::defaults(is_ats);
        let Some(unit) = units.iter().find(|u| u.class == "economy_data") else {
            return rules;
        };
        let get_f64 = |key: &str| unit.get(key).and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| v.is_finite());
        let get_bonus = |key: &str| -> Option<f64> {
            let vals: Vec<f64> = unit
                .all(key)
                .filter_map(|v| v.trim().parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0 && *v <= 5.0)
                .collect();
            vals.first().copied()
        };

        if let Some(v) = get_f64("fixed_revenue") {
            rules.fixed_revenue = v.max(0.0);
        }
        if let Some(v) = get_f64("driver_fixed_revenue").or_else(|| get_f64("quick_job_fixed_revenue")) {
            rules.quick_job_fixed_revenue = v.max(0.0);
        } else {
            // Keep vanilla 350/600 ratio when an economy mod scales `fixed_revenue`.
            rules.quick_job_fixed_revenue = (rules.fixed_revenue * (350.0 / 600.0)).round();
        }
        if let Some(v) = get_f64("revenue_coef_per_km") {
            rules.revenue_coef_per_km = v.max(0.0);
        }
        if let Some(v) = get_f64("cargo_market_revenue_coef_per_km") {
            rules.cargo_market_revenue_coef_per_km = v.max(0.0);
        }
        if let Some(v) = get_f64("driver_revenue_coef_per_km") {
            rules.driver_revenue_coef_per_km = v.max(0.0);
        }
        if let Some(v) = get_f64("revenue_per_km_base") {
            rules.revenue_per_km_base = v.max(0.0);
        }
        if let Some(v) = get_bonus("reward_bonus_long_dist") {
            rules.reward_bonus_long_dist = v;
        }
        if let Some(v) = get_bonus("reward_bonus_valuable") {
            rules.reward_bonus_valuable = v;
        }
        if let Some(v) = get_bonus("reward_bonus_fragile") {
            rules.reward_bonus_fragile = v;
        }
        if let Some(v) = get_bonus("reward_bonus_urgent") {
            rules.reward_bonus_urgent = v;
        }
        if let Some(v) = get_f64("reward_bonus_level") {
            rules.reward_bonus_level = v.max(0.0);
        }

        let skill_dist: Vec<u32> = unit
            .all("skill_distance")
            .filter_map(|v| v.trim().parse::<f64>().ok().filter(|n| *n > 0.0).map(|n| n.round() as u32))
            .collect();
        if skill_dist.len() >= 6 {
            rules.skill_distance.copy_from_slice(&skill_dist[..6]);
        }

        let level_xp: Vec<u64> = unit.all("level_xp").filter_map(|v| v.trim().parse::<u64>().ok()).collect();
        if !level_xp.is_empty() {
            rules.level_xp = level_xp;
        }

        // Optional delivery window urgency bonus overrides if present in economy_data.sii.
        let win_coefs: Vec<f64> = unit
            .all("delivery_window_coefs")
            .filter_map(|v| v.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 1.0)
            .collect();
        if win_coefs.len() >= 3 {
            rules.urgency_base_bonus =
                [(win_coefs[0] - 1.0).max(0.0), (win_coefs[1] - 1.0).max(0.0), (win_coefs[2] - 1.0).max(0.0)];
        }

        rules
    }

    /// Computes driver level from total experience points (`economy.experience_points`).
    pub fn level_for_xp(&self, xp: u64) -> u32 {
        if !self.level_xp.is_empty() {
            let mut level = 0u32;
            for &threshold in &self.level_xp {
                if xp >= threshold {
                    level += 1;
                } else {
                    break;
                }
            }
            return level;
        }
        // Vanilla ETS2/ATS XP progression:
        // Lv 0->1: 200, Lv 1->2: +500, Lv 2->3: +700, Lv 3->4: +900, ... (+200 per level until +5700 at Lv 28+),
        // then flat +5700 per level (matches vanilla ETS2/ATS level milestones: Lv 5 = 3400, Lv 10 = 12900, Lv 25 = 78400).
        let mut level = 0u32;
        let mut acc = 0u64;
        loop {
            let step = match level {
                0 => 200,
                n if n < 28 => 500 + u64::from(n - 1) * 200,
                _ => 5700,
            };
            if acc.saturating_add(step) > xp {
                return level;
            }
            acc = acc.saturating_add(step);
            level = level.saturating_add(1);
            if level >= 500 {
                return level;
            }
        }
    }
}

/// Cargo metadata loaded from `/def/cargo*.sii`.
#[derive(Clone, Debug, PartialEq)]
pub struct CargoDef {
    pub name: String,
    pub raw_name: String,
    /// Kilograms per cargo unit.
    pub mass_per_unit: f32,
    /// Base monetary reward per unit per km.
    pub unit_reward_per_km: f32,
    pub fragility: f32,
    pub fragile: bool,
    pub valuable: bool,
    pub adr_class: u8,
    pub overweight: bool,
    pub heavy: bool,
}

/// City names (native & localized) loaded from `/def/city*.sii`.
#[derive(Clone, Debug, PartialEq)]
pub struct CityName {
    pub native: String,
    pub localized: String,
}

/// Lightweight definition catalog cached per `(game_dir, mod_files, language)`.
#[derive(Clone, Debug)]
pub struct EconomyCatalog {
    pub rules: EconomyRules,
    pub cargoes: HashMap<String, CargoDef>,
    pub companies: HashMap<String, String>,
    pub cities: HashMap<String, CityName>,
}

/// Breakdown of a single job's payout for transparent cockpit display.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PayoutBreakdown {
    pub fixed_revenue: i64,
    pub base_revenue: i64,
    pub level_bonus: i64,
    pub skill_bonus: i64,
    pub urgency_bonus: i64,
    pub total_reward: i64,
    pub unit_price_per_km: f32,
}

/// Priced and localized job market offer serialized to the cabin UI.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobMarketOffer {
    pub id: String,
    pub source_company_id: String,
    pub source_company_name: String,
    pub source_city_id: String,
    pub source_city_name: String,
    pub source_city_native: String,
    pub dest_company_id: String,
    pub dest_company_name: String,
    pub dest_city_id: String,
    pub dest_city_name: String,
    pub dest_city_native: String,
    pub cargo_id: String,
    pub cargo_name: String,
    pub cargo_mass_kg: u32,
    pub units_count: u32,
    pub distance_km: u32,
    pub urgency: u8,
    pub expiration_time: u32,
    pub ferry_time: u32,
    pub ferry_price: u32,
    pub adr_class: u8,
    pub fragile: bool,
    pub valuable: bool,
    pub heavy: bool,
    pub overweight: bool,
    pub is_articulated: bool,
    pub has_company_truck: bool,
    pub company_truck: Option<String>,
    pub trailer_definition: Option<String>,
    pub source_discovered: bool,
    pub dest_discovered: bool,
    pub skill_unlocked: bool,
    pub estimated: bool,
    pub freight: PayoutBreakdown,
    pub quick: Option<PayoutBreakdown>,
}

/// Metadata attached by the host watcher when producing a [`JobMarketSnapshot`].
#[derive(Clone, Debug, Default)]
pub struct SnapshotMeta {
    pub save_timestamp_ms: u64,
    pub save_slot: String,
    pub quick_save_bound: bool,
    pub quick_save_key_label: Option<String>,
}

/// Complete job market snapshot pushed to the cabin Freight app.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobMarketSnapshot {
    pub save_timestamp_ms: u64,
    pub save_game_time: u32,
    pub save_slot: String,
    pub quick_save_bound: bool,
    pub quick_save_key_label: Option<String>,
    pub player_level: u32,
    pub skills: PlayerSkills,
    pub offers: Vec<JobMarketOffer>,
}

/// Mounts only the lightweight archives needed for economy, cargo, company, city, and localization definitions
/// (`def.scs`, `locale.scs`, `dlc_*.scs`, and active mods that touch `/def` or `/locale`).
pub fn mount_economy_files(game_dir: &Path, mod_files: &[PathBuf]) -> Result<GameFiles, FileError> {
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
    } else {
        // Extracted archive folders (`<game>/def/def/...`) or plain game root (`<game>/def/...`).
        for base in ["def", "locale"] {
            let path = game_dir.join(base);
            if path.join(base).is_dir() {
                mounts.push(Mount::Folder(path));
            }
        }
        if game_dir.is_dir() && (game_dir.join("def").is_dir() || game_dir.join("locale").is_dir()) {
            mounts.push(Mount::Folder(game_dir.to_owned()));
        }
    }

    let mut files = GameFiles::new(mounts);
    for path in mod_files {
        if path.is_dir() {
            if path.join("def").is_dir() || path.join("locale").is_dir() {
                files.mount(Mount::Folder(path.clone()));
            }
            continue;
        }
        let Ok(archive) = Archive::open(path) else { continue };
        let relevant = archive.contains("def/economy_data.sii")
            || archive.list("def/cargo").ok().flatten().is_some()
            || archive.list("def/company").ok().flatten().is_some()
            || archive.list("def/city").ok().flatten().is_some()
            || archive.list("def").ok().flatten().is_some_and(|listing| {
                listing.files.iter().any(|n| {
                    n == "economy_data.sii"
                        || n.starts_with("cargo")
                        || n.starts_with("company")
                        || n.starts_with("city")
                }) || listing.dirs.iter().any(|d| matches!(d.as_str(), "cargo" | "company" | "city"))
            })
            || archive.list("locale").ok().flatten().is_some();
        if relevant {
            files.mount(Mount::Archive(archive));
        }
    }
    Ok(files)
}

impl EconomyCatalog {
    /// Default fallback catalog when game installation files are unavailable.
    pub fn fallback(is_ats: bool) -> Self {
        Self {
            rules: EconomyRules::defaults(is_ats),
            cargoes: HashMap::new(),
            companies: HashMap::new(),
            cities: HashMap::new(),
        }
    }

    /// Loads economy rules, cargo definitions, companies, cities, and localization tables from `files`.
    pub fn load(files: &GameFiles, language: Option<&str>, is_ats: bool) -> Self {
        let primary = language.and_then(|lang| Strings::load(files, lang).ok()).unwrap_or_default();
        let english = if language == Some("en_us") {
            Strings::default()
        } else {
            Strings::load(files, "en_us").ok().unwrap_or_default()
        };
        let resolve = |raw: &str| -> String {
            if let Some(s) = primary.resolve(raw)
                && !s.starts_with("@@")
            {
                return s.to_owned();
            }
            if let Some(s) = english.resolve(raw)
                && !s.starts_with("@@")
            {
                return s.to_owned();
            }
            raw.trim_matches('@').to_owned()
        };

        let econ_units = sii::read_units(files, "/def/economy_data.sii").unwrap_or_default();
        let rules = EconomyRules::from_units(&econ_units, is_ats);

        let mut cargoes = HashMap::new();
        for unit in sii::read_family(files, "/def", "cargo").unwrap_or_default() {
            let Some(id) = unit.name.strip_prefix("cargo.") else { continue };
            if id.is_empty() {
                continue;
            }
            let raw_name = unit.get("name").unwrap_or(id).to_owned();
            let name = resolve(&raw_name);
            let mass_per_unit = unit.number("mass").filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0);
            let unit_reward_per_km =
                unit.number("unit_reward_per_km").filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0);
            let fragility = unit.number("fragility").filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(0.0);
            let groups: Vec<String> = unit.all("group").map(|g| g.trim().to_ascii_lowercase()).collect();
            let fragile = fragility >= 0.7 || groups.iter().any(|g| g == "fragile");
            let valuable = unit.get("valuable") == Some("true") || groups.iter().any(|g| g == "valuable");
            let adr_class = unit.get("adr_class").and_then(|v| v.trim().parse::<u8>().ok()).unwrap_or(0);
            let overweight = unit.get("overweight") == Some("true") || groups.iter().any(|g| g == "oversize");
            let heavy =
                overweight || groups.iter().any(|g| matches!(g.as_str(), "heavy" | "machinery" | "construction"));

            cargoes.insert(
                id.to_owned(),
                CargoDef {
                    name,
                    raw_name,
                    mass_per_unit,
                    unit_reward_per_km,
                    fragility,
                    fragile,
                    valuable,
                    adr_class,
                    overweight,
                    heavy,
                },
            );
        }

        let mut companies = HashMap::new();
        for unit in sii::read_family(files, "/def", "company").unwrap_or_default() {
            if let (Some(id), Some(name)) = (unit.name.strip_prefix("company.permanent."), unit.get("name")) {
                companies.insert(id.to_owned(), resolve(name));
            }
        }

        let mut cities = HashMap::new();
        for unit in sii::read_family(files, "/def", "city").unwrap_or_default() {
            if let (Some(id), Some(native)) = (unit.name.strip_prefix("city."), unit.get("city_name")) {
                let localized = unit
                    .get("city_name_localized")
                    .map(resolve)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| native.to_owned());
                cities.insert(id.to_owned(), CityName { native: native.to_owned(), localized });
            }
        }

        Self { rules, cargoes, companies, cities }
    }

    /// Converts raw save-game job offers into a priced, localized [`JobMarketSnapshot`].
    pub fn build_job_market(&self, raw: &RawJobMarket, meta: SnapshotMeta) -> JobMarketSnapshot {
        let player_level = self.rules.level_for_xp(raw.skills.experience_points);
        let mut offers = Vec::with_capacity(raw.offers.len());

        for offer in &raw.offers {
            // Skip offers already expired at save time (live gameTime filtering also happens in the cabin UI).
            if raw.save_game_time > 0 && offer.expiration_time > 0 && offer.expiration_time <= raw.save_game_time {
                continue;
            }
            offers.push(self.price_offer(offer, &raw.skills, player_level, &raw.visited_cities));
        }

        // Default initial ordering: highest Freight Market unit price first, then total reward.
        offers.sort_by(|a, b| {
            b.freight
                .unit_price_per_km
                .total_cmp(&a.freight.unit_price_per_km)
                .then_with(|| b.freight.total_reward.cmp(&a.freight.total_reward))
                .then_with(|| a.id.cmp(&b.id))
        });

        JobMarketSnapshot {
            save_timestamp_ms: meta.save_timestamp_ms,
            save_game_time: raw.save_game_time,
            save_slot: meta.save_slot,
            quick_save_bound: meta.quick_save_bound,
            quick_save_key_label: meta.quick_save_key_label,
            player_level,
            skills: raw.skills.clone(),
            offers,
        }
    }

    fn price_offer(
        &self,
        offer: &RawJobOffer,
        skills: &PlayerSkills,
        player_level: u32,
        visited_cities: &HashSet<String>,
    ) -> JobMarketOffer {
        let cargo = self.cargoes.get(&offer.cargo_id);
        let estimated = cargo.is_none_or(|c| c.unit_reward_per_km <= 0.0);

        let cargo_name = cargo.map(|c| c.name.clone()).unwrap_or_else(|| prettify_id(&offer.cargo_id));
        let cargo_mass_kg = cargo
            .filter(|c| c.mass_per_unit > 0.0)
            .map(|c| (f64::from(c.mass_per_unit) * f64::from(offer.units_count.max(1))).round() as u32)
            .unwrap_or(0);

        let adr_class = cargo.map_or(0, |c| c.adr_class);
        let fragile = cargo.is_some_and(|c| c.fragile);
        let valuable = cargo.is_some_and(|c| c.valuable);
        let overweight = cargo.is_some_and(|c| c.overweight);
        let heavy = cargo.is_some_and(|c| c.heavy) || cargo_mass_kg >= 25_000;

        let base_rate_per_km = match cargo {
            Some(c) if c.unit_reward_per_km > 0.0 => {
                f64::from(offer.units_count.max(1)) * f64::from(c.unit_reward_per_km)
            }
            _ => self.rules.revenue_per_km_base,
        };

        let freight = self.compute_breakdown(
            offer.shortest_distance_km,
            base_rate_per_km,
            self.rules.fixed_revenue,
            self.rules.revenue_coef_per_km,
            offer.urgency,
            fragile,
            valuable,
            skills,
            player_level,
        );

        let has_company_truck = offer.company_truck.is_some();
        let quick = has_company_truck.then(|| {
            self.compute_breakdown(
                offer.shortest_distance_km,
                base_rate_per_km,
                self.rules.quick_job_fixed_revenue,
                self.rules.driver_revenue_coef_per_km,
                offer.urgency,
                fragile,
                valuable,
                skills,
                player_level,
            )
        });

        let skill_unlocked =
            is_skill_unlocked(&self.rules, skills, offer.shortest_distance_km, adr_class, offer.urgency);

        let source_company_name = self
            .companies
            .get(&offer.source_company_id)
            .cloned()
            .unwrap_or_else(|| prettify_id(&offer.source_company_id));
        let dest_company_name =
            self.companies.get(&offer.dest_company_id).cloned().unwrap_or_else(|| prettify_id(&offer.dest_company_id));

        let (source_city_name, source_city_native) =
            self.cities.get(&offer.source_city_id).map(|c| (c.localized.clone(), c.native.clone())).unwrap_or_else(
                || {
                    let p = prettify_id(&offer.source_city_id);
                    (p.clone(), p)
                },
            );
        let (dest_city_name, dest_city_native) =
            self.cities.get(&offer.dest_city_id).map(|c| (c.localized.clone(), c.native.clone())).unwrap_or_else(
                || {
                    let p = prettify_id(&offer.dest_city_id);
                    (p.clone(), p)
                },
            );

        JobMarketOffer {
            id: offer.id.clone(),
            source_company_id: offer.source_company_id.clone(),
            source_company_name,
            source_city_id: offer.source_city_id.clone(),
            source_city_name,
            source_city_native,
            dest_company_id: offer.dest_company_id.clone(),
            dest_company_name,
            dest_city_id: offer.dest_city_id.clone(),
            dest_city_name,
            dest_city_native,
            cargo_id: offer.cargo_id.clone(),
            cargo_name,
            cargo_mass_kg,
            units_count: offer.units_count,
            distance_km: offer.shortest_distance_km,
            urgency: offer.urgency,
            expiration_time: offer.expiration_time,
            ferry_time: offer.ferry_time,
            ferry_price: offer.ferry_price,
            adr_class,
            fragile,
            valuable,
            heavy,
            overweight,
            is_articulated: offer.is_articulated,
            has_company_truck,
            company_truck: offer.company_truck.clone(),
            trailer_definition: offer.trailer_definition.clone(),
            source_discovered: offer.source_discovered,
            dest_discovered: visited_cities.contains(&offer.dest_city_id),
            skill_unlocked,
            estimated,
            freight,
            quick,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn compute_breakdown(
        &self,
        distance_km: u32,
        base_rate_per_km: f64,
        fixed_revenue: f64,
        market_coef: f64,
        urgency: u8,
        fragile: bool,
        valuable: bool,
        skills: &PlayerSkills,
        player_level: u32,
    ) -> PayoutBreakdown {
        let dist = f64::from(distance_km.max(1));
        let base = base_rate_per_km * dist * market_coef;

        let level_ratio =
            (f64::from(player_level) * self.rules.reward_bonus_level).min(self.rules.reward_bonus_level_cap);
        let level_bonus = base * level_ratio;

        let mut skill_ratio = 0.0;
        if distance_km >= self.rules.skill_distance[0] && skills.long_dist > 0 {
            skill_ratio += f64::from(skills.long_dist.min(6)) * self.rules.reward_bonus_long_dist;
        }
        if valuable && skills.heavy > 0 {
            skill_ratio += f64::from(skills.heavy.min(6)) * self.rules.reward_bonus_valuable;
        }
        if fragile && skills.fragile > 0 {
            skill_ratio += f64::from(skills.fragile.min(6)) * self.rules.reward_bonus_fragile;
        }
        if urgency >= 1 && skills.urgent > 0 {
            skill_ratio += f64::from(skills.urgent.min(6)) * self.rules.reward_bonus_urgent;
        }
        let skill_bonus = base * skill_ratio;

        let urgency_ratio = self.rules.urgency_base_bonus[usize::from(urgency.min(2))];
        let urgency_bonus = base * urgency_ratio;

        let total = (fixed_revenue + base + level_bonus + skill_bonus + urgency_bonus).round().max(0.0) as i64;
        let unit_price_per_km = ((total as f64 / dist) * 10.0).round() as f32 / 10.0;

        PayoutBreakdown {
            fixed_revenue: fixed_revenue.round() as i64,
            base_revenue: base.round() as i64,
            level_bonus: level_bonus.round() as i64,
            skill_bonus: skill_bonus.round() as i64,
            urgency_bonus: urgency_bonus.round() as i64,
            total_reward: total,
            unit_price_per_km,
        }
    }
}

/// Whether the player's current skills unlock a job with `distance_km`, `adr_class`, and `urgency`.
pub fn is_skill_unlocked(
    rules: &EconomyRules,
    skills: &PlayerSkills,
    distance_km: u32,
    adr_class: u8,
    urgency: u8,
) -> bool {
    if !adr_class_unlocked(skills.adr, adr_class) {
        return false;
    }
    if skills.long_dist < 6 && distance_km > rules.skill_distance[skills.long_dist as usize] {
        return false;
    }
    if urgency >= 2 && skills.urgent < 2 {
        return false;
    }
    if urgency == 1 && skills.urgent < 1 {
        return false;
    }
    true
}

fn adr_class_unlocked(adr_mask: u32, adr_class: u8) -> bool {
    match adr_class {
        0 => true,
        1 => (adr_mask & (1 << 0)) != 0,
        2 => (adr_mask & (1 << 1)) != 0,
        3 => (adr_mask & (1 << 2)) != 0,
        4 => (adr_mask & (1 << 3)) != 0,
        6 => (adr_mask & (1 << 4)) != 0,
        8 => (adr_mask & (1 << 5)) != 0,
        c if c <= 6 => (adr_mask & (1 << (c - 1))) != 0,
        _ => adr_mask != 0,
    }
}

fn prettify_id(id: &str) -> String {
    id.split(['_', '.'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TempDir;

    fn sample_catalog() -> EconomyCatalog {
        let dir = TempDir::new();
        std::fs::create_dir_all(dir.path.join("def/cargo")).unwrap();
        std::fs::create_dir_all(dir.path.join("def/company")).unwrap();
        std::fs::create_dir_all(dir.path.join("def/city")).unwrap();
        std::fs::create_dir_all(dir.path.join("locale/zh_cn")).unwrap();

        std::fs::write(
            dir.path.join("def/economy_data.sii"),
            r#"SiiNunit
{
economy_data : economy.data.storage
{
    fixed_revenue: 600
    revenue_coef_per_km: 0.9
    driver_revenue_coef_per_km: 0.67
    reward_bonus_long_dist: 0.05
    reward_bonus_valuable: 0.05
    reward_bonus_fragile: 0.05
    reward_bonus_urgent: 0.05
    reward_bonus_level: 0.015
    skill_distance[0]: 250
    skill_distance[1]: 350
    skill_distance[2]: 550
    skill_distance[3]: 850
    skill_distance[4]: 1100
    skill_distance[5]: 1500
}
}
"#,
        )
        .unwrap();
        std::fs::write(
            dir.path.join("def/cargo.sii"),
            r#"SiiNunit
{
@include "cargo/medical_eq.sui"
@include "cargo/fuel_oil.sui"
}
"#,
        )
        .unwrap();
        std::fs::write(
            dir.path.join("def/cargo/medical_eq.sui"),
            r#"cargo_data: cargo.medical_eq
{
    name: "@@cn_medical_eq@@"
    mass: 300
    unit_reward_per_km: 0.8
    fragility: 0.85
    valuable: true
    adr_class: 0
}
"#,
        )
        .unwrap();
        std::fs::write(
            dir.path.join("def/cargo/fuel_oil.sui"),
            r#"cargo_data: cargo.fuel_oil
{
    name: "@@cn_fuel_oil@@"
    mass: 210
    unit_reward_per_km: 0.5
    fragility: 0.1
    valuable: false
    adr_class: 3
}
"#,
        )
        .unwrap();
        std::fs::write(
            dir.path.join("def/company.sii"),
            r#"SiiNunit
{
company_permanent: company.permanent.itcc
{
    name: "ITCC"
}
company_permanent: company.permanent.eurogoodies
{
    name: "EuroGoodies"
}
}
"#,
        )
        .unwrap();
        std::fs::write(
            dir.path.join("def/city.sii"),
            r#"SiiNunit
{
city_data: city.berlin
{
    city_name: "Berlin"
    city_name_localized: "@@berlin@@"
}
city_data: city.hamburg
{
    city_name: "Hamburg"
    city_name_localized: "@@hamburg@@"
}
}
"#,
        )
        .unwrap();
        std::fs::write(
            dir.path.join("locale/zh_cn/local.sii"),
            r#"SiiNunit
{
localization_db : .localization
{
    key[]: "cn_medical_eq"
    val[]: "医疗设备"
    key[]: "cn_fuel_oil"
    val[]: "燃料油"
    key[]: "berlin"
    val[]: "柏林"
    key[]: "hamburg"
    val[]: "汉堡"
}
}
"#,
        )
        .unwrap();

        let files = GameFiles::new(vec![Mount::Folder(dir.path.clone())]);
        EconomyCatalog::load(&files, Some("zh_cn"), false)
    }

    #[test]
    fn prices_freight_and_quick_jobs_with_skills_and_localization() {
        let catalog = sample_catalog();
        assert_eq!(catalog.rules.level_for_xp(0), 0);
        assert_eq!(catalog.rules.level_for_xp(200), 1);
        assert_eq!(catalog.rules.level_for_xp(3400), 5);

        let raw = RawJobMarket {
            save_game_time: 10_000,
            skills: PlayerSkills {
                experience_points: 12_900, // Level 10 -> +15%
                adr: 1 << 2,               // ADR class 3 unlocked only
                long_dist: 3,              // up to 850 km
                heavy: 4,                  // valuable +20%
                fragile: 2,                // fragile +10%
                urgent: 2,                 // urgent +10%
                mechanical: 1,
            },
            visited_cities: ["berlin".into()].into(),
            offers: vec![
                RawJobOffer {
                    id: "_nameless.1".into(),
                    source_company_id: "itcc".into(),
                    source_city_id: "berlin".into(),
                    dest_company_id: "eurogoodies".into(),
                    dest_city_id: "hamburg".into(),
                    cargo_id: "medical_eq".into(),
                    shortest_distance_km: 500,
                    units_count: 25,
                    fill_ratio: 1.0,
                    urgency: 2,
                    expiration_time: 11_000,
                    ferry_time: 0,
                    ferry_price: 0,
                    company_truck: Some("scania_4x2".into()),
                    trailer_variant: None,
                    trailer_definition: None,
                    is_articulated: false,
                    is_cargo_market_job: false,
                    source_discovered: true,
                },
                // Expired offer is skipped automatically.
                RawJobOffer {
                    id: "_nameless.expired".into(),
                    source_company_id: "itcc".into(),
                    source_city_id: "berlin".into(),
                    dest_company_id: "eurogoodies".into(),
                    dest_city_id: "hamburg".into(),
                    cargo_id: "fuel_oil".into(),
                    shortest_distance_km: 300,
                    units_count: 50,
                    fill_ratio: 1.0,
                    urgency: 0,
                    expiration_time: 9_999,
                    ferry_time: 0,
                    ferry_price: 0,
                    company_truck: None,
                    trailer_variant: None,
                    trailer_definition: None,
                    is_articulated: false,
                    is_cargo_market_job: false,
                    source_discovered: true,
                },
                // Locked by long_dist > 850 km.
                RawJobOffer {
                    id: "_nameless.far".into(),
                    source_company_id: "itcc".into(),
                    source_city_id: "berlin".into(),
                    dest_company_id: "eurogoodies".into(),
                    dest_city_id: "hamburg".into(),
                    cargo_id: "fuel_oil".into(),
                    shortest_distance_km: 1200,
                    units_count: 50,
                    fill_ratio: 1.0,
                    urgency: 0,
                    expiration_time: 12_000,
                    ferry_time: 0,
                    ferry_price: 0,
                    company_truck: None,
                    trailer_variant: None,
                    trailer_definition: None,
                    is_articulated: false,
                    is_cargo_market_job: false,
                    source_discovered: true,
                },
            ],
        };

        let snap = catalog.build_job_market(
            &raw,
            SnapshotMeta {
                save_timestamp_ms: 1_700_000_000_000,
                save_slot: "quicksave".into(),
                quick_save_bound: true,
                quick_save_key_label: Some("F5".into()),
            },
        );
        assert_eq!(snap.player_level, 10);
        assert_eq!(snap.offers.len(), 2);

        let med = snap.offers.iter().find(|o| o.cargo_id == "medical_eq").unwrap();
        assert_eq!(med.cargo_name, "医疗设备");
        assert_eq!(med.source_city_name, "柏林");
        assert_eq!(med.dest_city_name, "汉堡");
        assert_eq!(med.cargo_mass_kg, 7500);
        assert!(med.fragile);
        assert!(med.valuable);
        assert!(med.skill_unlocked);
        assert!(!med.estimated);
        // base = 25 * 0.8 * 500 * 0.9 = 9000
        // level = 9000 * 0.15 = 1350
        // skills = 9000 * (0.15 long_dist + 0.20 valuable + 0.10 fragile + 0.10 urgent) = 4950
        // urgency(2) = 9000 * 0.30 = 2700
        // total = 600 + 9000 + 1350 + 4950 + 2700 = 18600
        assert_eq!(med.freight.base_revenue, 9000);
        assert_eq!(med.freight.level_bonus, 1350);
        assert_eq!(med.freight.skill_bonus, 4950);
        assert_eq!(med.freight.urgency_bonus, 2700);
        assert_eq!(med.freight.total_reward, 18600);
        assert!((med.freight.unit_price_per_km - 37.2).abs() < 0.05);

        let quick = med.quick.as_ref().expect("quick job payout computed");
        assert!(quick.total_reward < med.freight.total_reward);

        let far = snap.offers.iter().find(|o| o.id == "_nameless.far").unwrap();
        assert!(!far.skill_unlocked, "1200 km exceeds long_dist level 3 threshold of 850 km");
        assert_eq!(far.adr_class, 3);
        assert!(far.quick.is_none());
    }

    #[test]
    fn marks_dest_discovered_from_visited_cities() {
        let catalog = sample_catalog();
        let make_raw_offer = |id: &str, dest_city_id: &str| RawJobOffer {
            id: id.into(),
            source_company_id: "itcc".into(),
            source_city_id: "berlin".into(),
            dest_company_id: "eurogoodies".into(),
            dest_city_id: dest_city_id.into(),
            cargo_id: "fuel_oil".into(),
            shortest_distance_km: 300,
            units_count: 20,
            fill_ratio: 1.0,
            urgency: 0,
            expiration_time: 12_000,
            ferry_time: 0,
            ferry_price: 0,
            company_truck: None,
            trailer_variant: None,
            trailer_definition: None,
            is_articulated: false,
            is_cargo_market_job: false,
            source_discovered: true,
        };
        let raw = RawJobMarket {
            save_game_time: 10_000,
            skills: PlayerSkills::default(),
            visited_cities: ["berlin".into(), "munich".into()].into(),
            offers: vec![
                make_raw_offer("_nameless.visited", "munich"),
                make_raw_offer("_nameless.unvisited", "hamburg"),
            ],
        };
        let snap = catalog.build_job_market(&raw, SnapshotMeta::default());
        let visited = snap.offers.iter().find(|o| o.id == "_nameless.visited").unwrap();
        let unvisited = snap.offers.iter().find(|o| o.id == "_nameless.unvisited").unwrap();
        assert!(visited.dest_discovered);
        assert!(!unvisited.dest_discovered);
    }

    #[test]
    fn adr_class_bitmask_checks_all_six_scs_classes() {
        assert!(adr_class_unlocked(0, 0));
        assert!(!adr_class_unlocked(0, 1));
        assert!(adr_class_unlocked(1 << 0, 1));
        assert!(adr_class_unlocked(1 << 1, 2));
        assert!(adr_class_unlocked(1 << 2, 3));
        assert!(adr_class_unlocked(1 << 3, 4));
        assert!(adr_class_unlocked(1 << 4, 6));
        assert!(adr_class_unlocked(1 << 5, 8));
        assert!(!adr_class_unlocked(1 << 4, 8));
    }

    /// Local-PC calibration test against real ETS2/ATS `def.scs` and latest `game.sii`:
    /// `WESTPLAY_GAME_DIR="<game dir>" WESTPLAY_SAVE_FILE="<game.sii>" cargo test -p westplay-mapdata -- --ignored --nocapture calibrate_job_market_payouts`
    #[test]
    #[ignore = "inspects local game installation and save game when WESTPLAY_GAME_DIR & WESTPLAY_SAVE_FILE are set"]
    fn calibrate_job_market_payouts() {
        let game_dir = PathBuf::from(std::env::var("WESTPLAY_GAME_DIR").expect("WESTPLAY_GAME_DIR"));
        let save_file = PathBuf::from(std::env::var("WESTPLAY_SAVE_FILE").expect("WESTPLAY_SAVE_FILE"));
        let is_ats = game_dir.to_string_lossy().to_ascii_lowercase().contains("american");
        let files = mount_economy_files(&game_dir, &[]).expect("mount economy files");
        let catalog = EconomyCatalog::load(&files, Some("zh_cn"), is_ats);
        println!(
            "loaded economy rules: fixed={}, rev_km={}, drv_km={}, lvl={}, cargos={}, companies={}, cities={}",
            catalog.rules.fixed_revenue,
            catalog.rules.revenue_coef_per_km,
            catalog.rules.driver_revenue_coef_per_km,
            catalog.rules.reward_bonus_level,
            catalog.cargoes.len(),
            catalog.companies.len(),
            catalog.cities.len(),
        );
        let bytes = std::fs::read(&save_file).expect("read save");
        let units = crate::save::read(&bytes).expect("decode save");
        let raw = crate::save::raw_job_market(&units);
        let snap = catalog.build_job_market(&raw, SnapshotMeta::default());
        println!(
            "save game_time={}, level={}, skills={:?}, raw_offers={}, active_offers={}",
            snap.save_game_time,
            snap.player_level,
            snap.skills,
            raw.offers.len(),
            snap.offers.len()
        );
        for offer in snap.offers.iter().take(10) {
            println!(
                "  {} ({} kg) {}({}) -> {}({}) | {} km | total={} | rate={}/km | urg={} adr={} frag={} val={} est={}",
                offer.cargo_name,
                offer.cargo_mass_kg,
                offer.source_city_name,
                offer.source_company_name,
                offer.dest_city_name,
                offer.dest_company_name,
                offer.distance_km,
                offer.freight.total_reward,
                offer.freight.unit_price_per_km,
                offer.urgency,
                offer.adr_class,
                offer.fragile,
                offer.valuable,
                offer.estimated,
            );
        }
        assert!(!catalog.cargoes.is_empty());
    }
}
