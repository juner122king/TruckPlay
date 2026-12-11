//! Upcoming speed limits along an active GPS route, derived from SCS country speed tables, road looks,
//! prefab navigation curve rules, traffic-rule areas, and roadside speed signs.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::files::{FileError, GameFiles};
use crate::geometry::{self, Point};
use crate::junctions::RouteNode;
use crate::sector::{ItemData, Node};
use crate::sii;
use crate::token::string_to_token;
use crate::world::{Map, Prefabs};

/// Vehicle speed class matching `/def/country/<country>/speed_limits*.sii`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum VehicleClass {
    #[default]
    Truck,
    Car,
    Bus,
}

impl VehicleClass {
    fn from_sii(value: &str) -> Option<Self> {
        match value.trim() {
            "truck" => Some(Self::Truck),
            "car" => Some(Self::Car),
            "bus" => Some(Self::Bus),
            _ => None,
        }
    }

    fn matches_rule_target(self, target: &str) -> bool {
        let t = target.trim();
        match self {
            Self::Truck => matches!(t, "truck" | "truck_all" | "truck_heavy" | "road"),
            Self::Car => matches!(t, "car" | "car_all" | "road"),
            Self::Bus => matches!(t, "bus" | "bus_all" | "road"),
        }
    }
}

/// Lane speed class matching `/def/world/traffic_lane*.sii` and `speed_limits*.sii`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum LaneSpeedClass {
    SlowRoad,
    #[default]
    LocalRoad,
    DividedRoad,
    Expressway,
    Motorway,
    Freeway,
}

impl LaneSpeedClass {
    fn from_sii(value: &str) -> Option<Self> {
        match value.trim() {
            "slow_road" => Some(Self::SlowRoad),
            "local_road" => Some(Self::LocalRoad),
            "divided_road" => Some(Self::DividedRoad),
            "expressway" => Some(Self::Expressway),
            "motorway" => Some(Self::Motorway),
            "freeway" => Some(Self::Freeway),
            _ => None,
        }
    }

    fn rank(self) -> u8 {
        match self {
            Self::SlowRoad => 1,
            Self::LocalRoad => 2,
            Self::DividedRoad => 3,
            Self::Expressway => 4,
            Self::Motorway | Self::Freeway => 5,
        }
    }
}

/// A point along the active navigation route where the legal speed limit changes.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct SpeedLimitChange {
    /// Route span index (`nodes[span] -> nodes[span + 1]`).
    pub span: usize,
    /// Normalized position along `span` in `[0.0, 1.0]`.
    pub t: f32,
    /// World coordinates `(x, z)` in metres.
    pub x: f32,
    pub z: f32,
    /// Target speed limit in m/s (consistent with `telemetry.navigationSpeedLimit`).
    pub limit_mps: f32,
    /// Original speed limit integer value in its native country unit (prevents double-rounding).
    pub native_value: u16,
    /// Whether `native_value` is in mph (`true`) rather than km/h (`false`).
    pub native_mph: bool,
}

#[derive(Clone, Copy, Debug, Default)]
struct SpeedRuleEntry {
    limit: u16,
    urban_limit: u16,
    max_limit: u16,
}

#[derive(Clone, Debug, Default)]
struct CountryRules {
    imperial_units: bool,
    leftside_traffic: bool,
    table: HashMap<(VehicleClass, LaneSpeedClass), SpeedRuleEntry>,
}

#[derive(Clone, Copy, Debug, Default)]
struct RoadLookLanes {
    left: Option<LaneSpeedClass>,
    right: Option<LaneSpeedClass>,
}

#[derive(Clone, Debug, PartialEq)]
enum RuleAction {
    SetLimit { value: u16, exclude: bool, targets: Vec<String> },
    ResetLimit,
    SetUrban { active: bool, area_scoped: bool },
    SetLaneClass(Option<LaneSpeedClass>),
    NoPlayerLimit,
}

impl RuleAction {
    fn applies_limit_to(&self, vehicle: VehicleClass) -> Option<u16> {
        let Self::SetLimit { value, exclude, targets } = self else { return None };
        if targets.is_empty() {
            return Some(*value);
        }
        let matched = targets.iter().any(|t| vehicle.matches_rule_target(t));
        if (*exclude && !matched) || (!*exclude && matched) { Some(*value) } else { None }
    }
}

/// Loaded speed-limit rules catalog from `/def/country`, `/def/world`, and `/def/sign`.
#[derive(Default)]
pub struct SpeedLimitCatalog {
    countries: HashMap<u8, CountryRules>,
    road_looks: HashMap<u64, RoadLookLanes>,
    rules_by_token: HashMap<u64, Vec<RuleAction>>,
    sign_model_rules: HashMap<u64, Vec<RuleAction>>,
    template_rules: HashMap<String, Vec<RuleAction>>,
}

impl SpeedLimitCatalog {
    /// Loads all speed-limit definitions from `files`, falling back gracefully on unreadable mod files.
    pub fn load(files: &GameFiles) -> Self {
        match Self::try_load(files) {
            Ok(catalog) => catalog,
            Err(error) => {
                files.note_unread("/def/country", &error);
                Self::default()
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.countries.is_empty() && self.rules_by_token.is_empty()
    }

    fn try_load(files: &GameFiles) -> Result<Self, FileError> {
        let countries = load_countries(files)?;
        let lanes = load_traffic_lanes(files)?;
        let road_looks = load_road_looks(files, &lanes)?;
        let (rules_by_name, rules_by_token) = load_traffic_rules(files)?;
        let sign_model_rules = load_sign_models(files, &rules_by_name)?;
        let template_rules = load_sign_templates(files, &rules_by_name)?;
        Ok(Self { countries, road_looks, rules_by_token, sign_model_rules, template_rules })
    }

    /// Computes ordered speed-limit change points along `nodes`.
    /// `junctions_by_span` supplies precomputed world-space polylines for prefab spans (`Junction::path`).
    pub fn along_route(
        &self,
        nodes: &[RouteNode],
        map: &Map,
        junctions_by_span: &HashMap<usize, &[Point]>,
        prefabs: &mut Prefabs,
        prefabs_at: &HashMap<u64, Vec<usize>>,
        vehicle: VehicleClass,
    ) -> Vec<SpeedLimitChange> {
        if nodes.len() < 2 || self.countries.is_empty() {
            return Vec::new();
        }

        // Index road items by unordered endpoint pair + traversal direction.
        let mut roads: HashMap<(u64, u64), (usize, bool)> = HashMap::new();
        for (idx, item) in map.items.iter().enumerate() {
            if let ItemData::Road { start_node, end_node, .. } = &item.data {
                roads.insert((*start_node, *end_node), (idx, true));
                roads.insert((*end_node, *start_node), (idx, false));
            }
        }

        let area_items = collect_area_rules(map, &self.rules_by_token);
        let roadside_items = collect_roadside_rules(map, &self.sign_model_rules, &self.template_rules);

        let initial_country = seed_country(nodes, map, &roads);
        let mut last_road_lane_class = self.seed_lane_class(nodes, map, &roads, initial_country);
        let mut state = LimitState { country_id: initial_country, ..Default::default() };
        let mut active_areas: HashSet<usize> = HashSet::new();
        let mut consumed_signs: HashSet<u64> = HashSet::new();
        let mut raw_events: Vec<RawLimitEvent> = Vec::new();
        let mut route_cum_m = 0.0f32;

        for (span, pair) in nodes.windows(2).enumerate() {
            let (from, to) = (pair[0], pair[1]);
            let mut geom = build_span_geometry(span, from, to, map, junctions_by_span, &roads);
            geom.start_cum_m = route_cum_m;
            route_cum_m += geom.total_len;
            let span_country = country_of_span(from.uid, to.uid, map, &roads).unwrap_or(state.country_id);
            if span_country != 0 && span_country != state.country_id {
                state.country_id = span_country;
                state.explicit_limit = None;
                state.road_class_override = None;
                state.no_player_limit = false;
            }

            let lane_class = if let Some(cls) = self.road_lane_class(from.uid, to.uid, map, &roads, state.country_id) {
                if cls != last_road_lane_class {
                    state.explicit_limit = None;
                    state.road_class_override = None;
                }
                last_road_lane_class = cls;
                cls
            } else {
                // Prefab spans (interchanges, forks, toll gates, bridges) and unknown mod road looks
                // inherit the current road class instead of dropping to `LocalRoad`; genuine prefab
                // restrictions still apply via NavCurve traffic rules, area rules, or roadside signs.
                last_road_lane_class
            };

            // Emit baseline change at span entry (or when country/lane class shifts at t = 0).
            record_eval(&mut raw_events, self, &state, (lane_class, vehicle), (span, 0.0, &geom, 0.0));

            // Collect intra-span rule triggers sorted by normalized parameter t in [0, 1].
            let mut triggers: Vec<(f32, TriggerKind)> = Vec::new();

            // 1) Prefab NavCurve traffic rules along the matched lane chain.
            if !junctions_by_span.is_empty()
                && let Some(items) = prefabs_at.get(&from.uid)
            {
                collect_prefab_triggers(items, from.uid, to.uid, map, prefabs, &self.rules_by_token, &mut triggers);
            }

            // 2) Road item `sides` tokens (e.g. `on_ramp`, `no_pl_limit`).
            if let Some(&(item_idx, _)) = roads.get(&(from.uid, to.uid))
                && let ItemData::Road { sides, .. } = &map.items[item_idx].data
            {
                for &tok in sides {
                    if tok != 0
                        && let Some(actions) = self.rules_by_token.get(&tok)
                    {
                        triggers.push((0.02, TriggerKind::Actions(actions)));
                    }
                }
            }

            // 3) TrafficRule items (polygons / circles / gates) crossed by this span.
            collect_area_triggers(&area_items, &geom, &mut active_areas, &mut triggers);

            // 4) RoadSide sign items placed near and facing this span.
            collect_sign_triggers(&roadside_items, &geom, &mut consumed_signs, &mut triggers);

            triggers.sort_by(|a, b| a.0.total_cmp(&b.0));

            let mut last_t = 0.0f32;
            for (t, kind) in triggers {
                let t = t.clamp(last_t, 1.0);
                last_t = t;
                match kind {
                    TriggerKind::Actions(actions) => state.apply(actions, vehicle),
                    TriggerKind::EnterArea(actions) => state.apply_area(actions, vehicle),
                    TriggerKind::ExitArea(actions) => state.unapply_area(actions),
                }
                record_eval(&mut raw_events, self, &state, (lane_class, vehicle), (span, t, &geom, t * geom.total_len));
            }
        }

        coalesce_changes(raw_events)
    }

    fn road_lane_class(
        &self,
        from_uid: u64,
        to_uid: u64,
        map: &Map,
        roads: &HashMap<(u64, u64), (usize, bool)>,
        country_id: u8,
    ) -> Option<LaneSpeedClass> {
        let &(item_idx, along) = roads.get(&(from_uid, to_uid))?;
        let ItemData::Road { look, .. } = &map.items[item_idx].data else { return None };
        let look_lanes = self.road_looks.get(look)?;
        let leftside = self.countries.get(&country_id).is_some_and(|c| c.leftside_traffic);
        let use_right = along != leftside;
        if use_right { look_lanes.right.or(look_lanes.left) } else { look_lanes.left.or(look_lanes.right) }
    }

    fn seed_lane_class(
        &self,
        nodes: &[RouteNode],
        map: &Map,
        roads: &HashMap<(u64, u64), (usize, bool)>,
        initial_country: u8,
    ) -> LaneSpeedClass {
        for pair in nodes.windows(2) {
            let country = country_of_span(pair[0].uid, pair[1].uid, map, roads).unwrap_or(initial_country);
            if let Some(cls) = self.road_lane_class(pair[0].uid, pair[1].uid, map, roads, country) {
                return cls;
            }
        }
        LaneSpeedClass::LocalRoad
    }
}

#[derive(Default)]
struct LimitState {
    country_id: u8,
    urban: bool,
    urban_area: bool,
    road_class_override: Option<LaneSpeedClass>,
    explicit_limit: Option<u16>,
    area_limit: Option<u16>,
    no_player_limit: bool,
    area_no_player_limit: bool,
}

impl LimitState {
    fn apply(&mut self, actions: &[RuleAction], vehicle: VehicleClass) {
        for action in actions {
            if let Some(val) = action.applies_limit_to(vehicle) {
                self.explicit_limit = Some(val);
            }
            match action {
                RuleAction::ResetLimit => {
                    self.explicit_limit = None;
                }
                RuleAction::SetUrban { active, area_scoped } => {
                    if *area_scoped {
                        self.urban_area = *active;
                    } else {
                        self.urban = *active;
                    }
                }
                RuleAction::SetLaneClass(class) => {
                    self.road_class_override = *class;
                }
                RuleAction::NoPlayerLimit => {
                    self.no_player_limit = true;
                }
                RuleAction::SetLimit { .. } => {}
            }
        }
    }

    fn apply_area(&mut self, actions: &[RuleAction], vehicle: VehicleClass) {
        for action in actions {
            if let Some(val) = action.applies_limit_to(vehicle) {
                self.area_limit = Some(val);
            }
            match action {
                RuleAction::SetUrban { .. } => self.urban_area = true,
                RuleAction::SetLaneClass(class) => self.road_class_override = *class,
                RuleAction::NoPlayerLimit => self.area_no_player_limit = true,
                RuleAction::ResetLimit => {
                    self.explicit_limit = None;
                    self.area_limit = None;
                }
                RuleAction::SetLimit { .. } => {}
            }
        }
    }

    fn unapply_area(&mut self, actions: &[RuleAction]) {
        for action in actions {
            match action {
                RuleAction::SetUrban { .. } => self.urban_area = false,
                RuleAction::SetLimit { .. } => self.area_limit = None,
                RuleAction::SetLaneClass(_) => self.road_class_override = None,
                RuleAction::NoPlayerLimit => self.area_no_player_limit = false,
                RuleAction::ResetLimit => {}
            }
        }
    }

    fn effective_limit(
        &self,
        catalog: &SpeedLimitCatalog,
        span_lane: LaneSpeedClass,
        vehicle: VehicleClass,
    ) -> Option<(u16, bool)> {
        if self.no_player_limit || self.area_no_player_limit {
            return None;
        }
        let country = catalog.countries.get(&self.country_id)?;
        let lane = self.road_class_override.unwrap_or(span_lane);
        let entry = lookup_country_entry(&country.table, vehicle, lane);
        let urban = self.urban || self.urban_area;
        let national = if urban && entry.urban_limit > 0 { entry.urban_limit } else { entry.limit };
        let min_limit = min_plausible_limit(country.imperial_units);
        let override_limit =
            self.area_limit.filter(|&v| v >= min_limit).or_else(|| self.explicit_limit.filter(|&v| v >= min_limit));
        let mut raw = override_limit.unwrap_or(national);
        if entry.max_limit > 0 && raw > 0 {
            raw = raw.min(entry.max_limit);
        }
        (raw >= min_limit).then_some((raw, country.imperial_units))
    }
}

/// Minimum plausible legal road speed limit (`15 km/h` metric, `10 mph` imperial).
/// Filters out AI-only crawl rules (e.g. `4`, `5`, `7` km/h at city gates/crosswalks/depots).
fn min_plausible_limit(imperial: bool) -> u16 {
    if imperial { 10 } else { 15 }
}

fn lookup_country_entry(
    table: &HashMap<(VehicleClass, LaneSpeedClass), SpeedRuleEntry>,
    vehicle: VehicleClass,
    lane: LaneSpeedClass,
) -> SpeedRuleEntry {
    table
        .get(&(vehicle, lane))
        .or_else(|| {
            if lane == LaneSpeedClass::Freeway {
                table.get(&(vehicle, LaneSpeedClass::Motorway))
            } else if lane == LaneSpeedClass::Motorway {
                table.get(&(vehicle, LaneSpeedClass::Freeway))
            } else if lane == LaneSpeedClass::DividedRoad {
                table.get(&(vehicle, LaneSpeedClass::Expressway))
            } else if lane == LaneSpeedClass::Expressway {
                table.get(&(vehicle, LaneSpeedClass::DividedRoad))
            } else {
                None
            }
        })
        .or_else(|| table.get(&(vehicle, LaneSpeedClass::LocalRoad)))
        .copied()
        .unwrap_or_default()
}

struct RawLimitEvent {
    span: usize,
    t: f32,
    x: f32,
    z: f32,
    native_value: u16,
    native_mph: bool,
    dist_from_route_start: f32,
}

fn record_eval(
    out: &mut Vec<RawLimitEvent>,
    catalog: &SpeedLimitCatalog,
    state: &LimitState,
    ctx: (LaneSpeedClass, VehicleClass),
    pos: (usize, f32, &SpanGeometry, f32),
) {
    let (lane_class, vehicle) = ctx;
    let (span, t, geom, span_offset_m) = pos;
    let Some((native_value, native_mph)) = state.effective_limit(catalog, lane_class, vehicle) else { return };
    let [x, z] = geom.point_at(t);
    out.push(RawLimitEvent {
        span,
        t,
        x,
        z,
        native_value,
        native_mph,
        dist_from_route_start: geom.start_cum_m + span_offset_m,
    });
}

/// Filters consecutive duplicates and short round-trip blips (`< 35 m`), emitting only true transitions after start.
fn coalesce_changes(events: Vec<RawLimitEvent>) -> Vec<SpeedLimitChange> {
    const MIN_HOLD_M: f32 = 35.0;
    let mut cleaned: Vec<RawLimitEvent> = Vec::with_capacity(events.len());
    for ev in events {
        if let Some(prev) = cleaned.last()
            && prev.native_value == ev.native_value
            && prev.native_mph == ev.native_mph
        {
            continue;
        }
        // If previous regime lasted less than MIN_HOLD_M and this event returns to the one before it, drop the blip.
        if cleaned.len() >= 2 {
            let prev_len = ev.dist_from_route_start - cleaned[cleaned.len() - 1].dist_from_route_start;
            let prev2 = &cleaned[cleaned.len() - 2];
            if prev_len < MIN_HOLD_M && prev2.native_value == ev.native_value && prev2.native_mph == ev.native_mph {
                cleaned.pop();
                continue;
            }
        }
        cleaned.push(ev);
    }

    // First entry establishes initial active speed limit on the starting segment; only emit actual changes ahead.
    cleaned
        .into_iter()
        .skip(1)
        .map(|ev| SpeedLimitChange {
            span: ev.span,
            t: ev.t,
            x: ev.x,
            z: ev.z,
            limit_mps: native_to_mps(ev.native_value, ev.native_mph),
            native_value: ev.native_value,
            native_mph: ev.native_mph,
        })
        .collect()
}

fn native_to_mps(value: u16, mph: bool) -> f32 {
    if mph { f32::from(value) * 0.44704 } else { f32::from(value) / 3.6 }
}

// ---------------------------------------------------------------------------
// SII Definition Loaders
// ---------------------------------------------------------------------------

fn load_countries(files: &GameFiles) -> Result<HashMap<u8, CountryRules>, FileError> {
    let mut country_paths: Vec<String> = files
        .list("/def/country")?
        .into_iter()
        .filter(|name| name.ends_with(".sui") || name.ends_with(".sii"))
        .map(|name| format!("/def/country/{name}"))
        .collect();
    country_paths.extend(
        files
            .list("/def")?
            .into_iter()
            .filter(|name| name.starts_with("country.") && name.ends_with(".sii"))
            .map(|name| format!("/def/{name}")),
    );
    country_paths.sort();

    let mut folder_tables: HashMap<String, HashMap<(VehicleClass, LaneSpeedClass), SpeedRuleEntry>> = HashMap::new();
    for dir in files.dirs("/def/country")? {
        let dir_clean = dir.trim_matches('/');
        if dir_clean.is_empty() {
            continue;
        }
        let units = sii::read_family_or_note(files, &format!("/def/country/{dir_clean}"), "speed_limits");
        if units.is_empty() {
            continue;
        }
        let mut table = HashMap::new();
        for unit in units {
            if unit.class != "country_speed_limit" {
                continue;
            }
            let Some(vclass) = unit.get("vehicle_speed_class").and_then(VehicleClass::from_sii) else { continue };
            let lane_classes: Vec<&str> = unit.all("lane_speed_class").collect();
            let limits: Vec<u16> = unit.all("limit").filter_map(parse_u16_floor).collect();
            let urban_limits: Vec<u16> = unit.all("urban_limit").filter_map(parse_u16_floor).collect();
            let max_limits: Vec<u16> = unit.all("max_limit").filter_map(parse_u16_floor).collect();
            for (idx, lane_name) in lane_classes.into_iter().enumerate() {
                let Some(lclass) = LaneSpeedClass::from_sii(lane_name) else { continue };
                let entry = SpeedRuleEntry {
                    limit: limits.get(idx).copied().unwrap_or(0),
                    urban_limit: urban_limits.get(idx).copied().unwrap_or(0),
                    max_limit: max_limits.get(idx).copied().unwrap_or(0),
                };
                table.insert((vclass, lclass), entry);
            }
        }
        if !table.is_empty() {
            folder_tables.insert(dir_clean.to_ascii_lowercase(), table);
        }
    }

    let mut countries = HashMap::new();
    for path in country_paths {
        let stem = path
            .rsplit('/')
            .next()
            .and_then(|file| file.strip_suffix(".sui").or_else(|| file.strip_suffix(".sii")))
            .unwrap_or_default()
            .to_ascii_lowercase();
        for unit in sii::read_units(files, &path).unwrap_or_default() {
            if unit.class != "country_data" {
                continue;
            }
            let Some(id_num) = unit.number("country_id") else { continue };
            let country_id = id_num.round() as i64;
            if !(1..=255).contains(&country_id) {
                continue;
            }
            let folder_key = unit
                .name
                .strip_prefix("country.data.")
                .map(str::to_ascii_lowercase)
                .filter(|k| folder_tables.contains_key(k))
                .or_else(|| folder_tables.contains_key(&stem).then_some(stem.clone()))
                .or_else(|| unit.get("name").map(str::to_ascii_lowercase).filter(|k| folder_tables.contains_key(k)));
            let table = folder_key.and_then(|k| folder_tables.get(&k)).cloned().unwrap_or_default();
            countries.insert(
                country_id as u8,
                CountryRules {
                    imperial_units: unit.get("imperial_units") == Some("true"),
                    leftside_traffic: unit.get("leftside_traffic") == Some("true"),
                    table,
                },
            );
        }
    }
    Ok(countries)
}

fn load_traffic_lanes(files: &GameFiles) -> Result<HashMap<String, LaneSpeedClass>, FileError> {
    let mut lanes = HashMap::new();
    for unit in sii::read_family_or_note(files, "/def/world", "traffic_lane") {
        if let Some(class_str) = unit.get("speed_class")
            && let Some(class) = LaneSpeedClass::from_sii(class_str)
        {
            lanes.insert(unit.name, class);
        }
    }
    Ok(lanes)
}

fn load_road_looks(
    files: &GameFiles,
    lanes: &HashMap<String, LaneSpeedClass>,
) -> Result<HashMap<u64, RoadLookLanes>, FileError> {
    let mut looks = HashMap::new();
    let pick_class = |iter: &[&str]| -> Option<LaneSpeedClass> {
        iter.iter().filter_map(|name| lanes.get(*name).copied()).max_by_key(|c| c.rank())
    };
    for unit in sii::read_family_or_note(files, "/def/world", "road_look") {
        let Some(token) = unit.name.strip_prefix("road.").and_then(string_to_token) else { continue };
        let left_names: Vec<&str> = unit.all("lanes_left").collect();
        let right_names: Vec<&str> = unit.all("lanes_right").collect();
        let left = pick_class(&left_names);
        let right = pick_class(&right_names);
        if left.is_some() || right.is_some() {
            looks.insert(token, RoadLookLanes { left, right });
        }
    }
    Ok(looks)
}

struct RawRule {
    rule: Option<String>,
    num_params: Vec<f32>,
    str_params: Vec<String>,
    additional: Vec<String>,
}

type RuleNameMap = HashMap<String, Vec<RuleAction>>;
type RuleTokenMap = HashMap<u64, Vec<RuleAction>>;

fn load_traffic_rules(files: &GameFiles) -> Result<(RuleNameMap, RuleTokenMap), FileError> {
    let mut raw: HashMap<String, RawRule> = HashMap::new();
    for unit in sii::read_family_or_note(files, "/def/world", "traffic_rules") {
        if unit.class != "traffic_rule_data" {
            continue;
        }
        raw.insert(
            unit.name.clone(),
            RawRule {
                rule: unit.get("rule").map(str::to_owned),
                num_params: unit.all("num_params").filter_map(|v| v.parse().ok()).collect(),
                str_params: unit.all("str_params").map(str::to_owned).collect(),
                additional: unit.all("additional_rules").map(str::to_owned).collect(),
            },
        );
    }

    let mut by_name = HashMap::new();
    let mut by_token = HashMap::new();
    for name in raw.keys() {
        let mut actions = Vec::new();
        let mut seen = HashSet::new();
        expand_rule(name, &raw, &mut seen, &mut actions);
        if actions.is_empty() {
            continue;
        }
        if let Some(tok) = name.strip_prefix("traffic_rule.").and_then(string_to_token) {
            by_token.insert(tok, actions.clone());
        }
        by_name.insert(name.clone(), actions);
    }
    Ok((by_name, by_token))
}

fn expand_rule(name: &str, raw: &HashMap<String, RawRule>, seen: &mut HashSet<String>, out: &mut Vec<RuleAction>) {
    if seen.len() >= 16 || !seen.insert(name.to_owned()) {
        return;
    }
    let Some(entry) = raw.get(name) else { return };
    if let Some(kind) = entry.rule.as_deref() {
        match kind {
            "speed_limit" => {
                let speed = entry.num_params.first().copied().unwrap_or(0.0);
                if speed <= 0.0 {
                    out.push(RuleAction::ResetLimit);
                } else if speed.round() as u16 >= 10 {
                    // Values below 10 are below both 10 mph and 15 km/h (AI crawl / barrier / crosswalk rules)
                    // and must never overwrite the player's road speed limit.
                    let exclude = entry.num_params.get(1).copied().unwrap_or(0.0) as i32 == 1;
                    out.push(RuleAction::SetLimit {
                        value: speed.round() as u16,
                        exclude,
                        targets: entry.str_params.clone(),
                    });
                }
            }
            "lane" => {
                let target = entry.str_params.first().map(String::as_str).unwrap_or_default();
                let mode = entry.str_params.get(1).map(String::as_str).unwrap_or_default();
                match (target, mode) {
                    ("urban_area", "start") => out.push(RuleAction::SetUrban { active: true, area_scoped: false }),
                    ("urban_area", "end") => out.push(RuleAction::SetUrban { active: false, area_scoped: false }),
                    ("urban_area", "area") => out.push(RuleAction::SetUrban { active: true, area_scoped: true }),
                    (lane_name, "start") => {
                        if let Some(lc) = LaneSpeedClass::from_sii(lane_name) {
                            out.push(RuleAction::SetLaneClass(Some(lc)));
                        }
                    }
                    (lane_name, "end") if LaneSpeedClass::from_sii(lane_name).is_some() => {
                        out.push(RuleAction::SetLaneClass(None));
                    }
                    _ => {}
                }
            }
            "property" if entry.num_params.first().copied().map(|v| v.round() as i32) == Some(30) => {
                out.push(RuleAction::NoPlayerLimit);
            }
            _ => {}
        }
    }
    for next in &entry.additional {
        expand_rule(next, raw, seen, out);
    }
}

fn load_sign_models(
    files: &GameFiles,
    rules_by_name: &HashMap<String, Vec<RuleAction>>,
) -> Result<HashMap<u64, Vec<RuleAction>>, FileError> {
    let mut models = HashMap::new();
    for unit in sii::read_family_or_note(files, "/def/world", "sign") {
        if unit.class != "sign_model" {
            continue;
        }
        let Some(token) = unit.name.strip_prefix("sign.").and_then(string_to_token) else { continue };
        let Some(rule_name) = unit.get("traffic_rule") else { continue };
        if let Some(actions) = rules_by_name.get(rule_name) {
            models.insert(token, actions.clone());
        }
    }
    Ok(models)
}

fn load_sign_templates(
    files: &GameFiles,
    rules_by_name: &HashMap<String, Vec<RuleAction>>,
) -> Result<HashMap<String, Vec<RuleAction>>, FileError> {
    let mut templates = HashMap::new();
    for unit in sii::read_family_or_note(files, "/def/sign", "templates") {
        let Some(path) = unit.get("path") else { continue };
        let Ok(tpl_units) = sii::read_units(files, path) else { continue };
        for tpl in tpl_units {
            let Some(rule_name) = tpl.get("traffic_rule") else { continue };
            let Some(actions) = rules_by_name.get(rule_name) else { continue };
            if !unit.name.is_empty() {
                templates.insert(unit.name.clone(), actions.clone());
            }
            if let Some(tname) = tpl.get("template_name")
                && !tname.is_empty()
            {
                templates.insert(tname.to_owned(), actions.clone());
            }
        }
    }
    Ok(templates)
}

fn parse_u16_floor(raw: &str) -> Option<u16> {
    raw.trim().parse::<f32>().ok().filter(|v| v.is_finite() && *v >= 0.0).map(|v| v.round() as u16)
}

// ---------------------------------------------------------------------------
// Route Geometry & Trigger Evaluation
// ---------------------------------------------------------------------------

enum TriggerKind<'a> {
    Actions(&'a [RuleAction]),
    EnterArea(&'a [RuleAction]),
    ExitArea(&'a [RuleAction]),
}

struct AreaRuleItem<'a> {
    item_idx: usize,
    poly: Vec<Point>,
    avg_y: f32,
    range: f32,
    bounds: [f32; 4],
    actions: &'a [RuleAction],
}

struct RoadsideRuleItem<'a> {
    uid: u64,
    pos: [f32; 3],
    fwd: Point,
    actions: &'a [RuleAction],
}

struct SpanGeometry {
    points: Vec<Point>,
    heights: Vec<f32>,
    cum_len: Vec<f32>,
    total_len: f32,
    start_cum_m: f32,
}

impl SpanGeometry {
    fn point_at(&self, t: f32) -> Point {
        if self.points.len() == 1 || self.total_len <= 1e-4 {
            return self.points[0];
        }
        let target = t.clamp(0.0, 1.0) * self.total_len;
        let seg_idx =
            self.cum_len.windows(2).position(|w| target <= w[1] + 1e-4).unwrap_or(self.points.len().saturating_sub(2));
        let d0 = self.cum_len[seg_idx];
        let d1 = self.cum_len[seg_idx + 1];
        let u = if d1 > d0 + 1e-5 { ((target - d0) / (d1 - d0)).clamp(0.0, 1.0) } else { 0.0 };
        let a = self.points[seg_idx];
        let b = self.points[seg_idx + 1];
        [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
    }

    fn height_at(&self, t: f32) -> f32 {
        let y0 = *self.heights.first().unwrap_or(&0.0);
        let y1 = *self.heights.last().unwrap_or(&y0);
        y0 + (y1 - y0) * t.clamp(0.0, 1.0)
    }

    fn project(&self, p: Point) -> Option<(f32, f32, Point)> {
        let mut best: Option<(f32, f32, Point)> = None;
        for i in 0..self.points.len().saturating_sub(1) {
            let a = self.points[i];
            let b = self.points[i + 1];
            let dx = b[0] - a[0];
            let dz = b[1] - a[1];
            let len2 = dx * dx + dz * dz;
            if len2 <= 1e-6 {
                continue;
            }
            let len = len2.sqrt();
            let u = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2).clamp(0.0, 1.0);
            let qx = a[0] + dx * u;
            let qz = a[1] + dz * u;
            let dist = (p[0] - qx).hypot(p[1] - qz);
            let s_m = self.cum_len[i] + u * len;
            let t = if self.total_len > 1e-4 { s_m / self.total_len } else { 0.0 };
            let dir = [dx / len, dz / len];
            if best.is_none_or(|(bd, _, _)| dist < bd) {
                best = Some((dist, t, dir));
            }
        }
        best
    }
}

fn build_span_geometry(
    span: usize,
    from: RouteNode,
    to: RouteNode,
    map: &Map,
    junctions_by_span: &HashMap<usize, &[Point]>,
    roads: &HashMap<(u64, u64), (usize, bool)>,
) -> SpanGeometry {
    let mut points: Vec<Point> = if let Some(path) = junctions_by_span.get(&span)
        && path.len() >= 2
    {
        path.to_vec()
    } else if let Some(&(idx, along)) = roads.get(&(from.uid, to.uid))
        && let ItemData::Road { start_node, end_node, .. } = &map.items[idx].data
        && let (Some(n0), Some(n1)) = (map.nodes.get(start_node), map.nodes.get(end_node))
    {
        let mut pts = geometry::road_curve(n0, n1);
        if !along {
            pts.reverse();
        }
        pts
    } else {
        vec![from.position, to.position]
    };

    if points.len() < 2 {
        points = vec![from.position, to.position];
    }

    let y0 = map.nodes.get(&from.uid).map_or(0.0, |n| n.position[1]);
    let y1 = map.nodes.get(&to.uid).map_or(y0, |n| n.position[1]);

    let mut cum_len = Vec::with_capacity(points.len());
    cum_len.push(0.0);
    let mut total = 0.0f32;
    for w in points.windows(2) {
        total += (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]);
        cum_len.push(total);
    }

    SpanGeometry { points, heights: vec![y0, y1], cum_len, total_len: total, start_cum_m: 0.0 }
}

fn seed_country(nodes: &[RouteNode], map: &Map, roads: &HashMap<(u64, u64), (usize, bool)>) -> u8 {
    for pair in nodes.windows(2) {
        if let Some(c) = country_of_span(pair[0].uid, pair[1].uid, map, roads)
            && c != 0
        {
            return c;
        }
    }
    0
}

fn country_of_span(from_uid: u64, to_uid: u64, map: &Map, roads: &HashMap<(u64, u64), (usize, bool)>) -> Option<u8> {
    let country_pair = |n: &Node| ((n.flags >> 8) as u8, (n.flags >> 16) as u8);
    if let Some(&(_, along)) = roads.get(&(from_uid, to_uid))
        && let Some(node) = map.nodes.get(&from_uid)
    {
        let (fwd, bwd) = country_pair(node);
        let c = if along { fwd } else { bwd };
        if c != 0 {
            return Some(c);
        }
    }
    for uid in [from_uid, to_uid] {
        if let Some(node) = map.nodes.get(&uid) {
            let (fwd, bwd) = country_pair(node);
            if fwd != 0 {
                return Some(fwd);
            }
            if bwd != 0 {
                return Some(bwd);
            }
        }
    }
    None
}

fn collect_area_rules<'a>(map: &Map, rules_by_token: &'a HashMap<u64, Vec<RuleAction>>) -> Vec<AreaRuleItem<'a>> {
    let mut out = Vec::new();
    for (idx, item) in map.items.iter().enumerate() {
        let ItemData::TrafficRule { nodes, rule, range } = &item.data else { continue };
        let Some(actions) = rules_by_token.get(rule) else { continue };
        let mut poly = Vec::with_capacity(nodes.len());
        let mut y_sum = 0.0f32;
        let mut y_cnt = 0usize;
        for uid in nodes {
            if let Some(n) = map.nodes.get(uid) {
                poly.push([n.position[0], n.position[2]]);
                y_sum += n.position[1];
                y_cnt += 1;
            }
        }
        if poly.is_empty() || y_cnt == 0 {
            continue;
        }
        let mut min_x = f32::INFINITY;
        let mut min_z = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_z = f32::NEG_INFINITY;
        for &[x, z] in &poly {
            min_x = min_x.min(x);
            min_z = min_z.min(z);
            max_x = max_x.max(x);
            max_z = max_z.max(z);
        }
        let pad = range.abs().max(8.0);
        out.push(AreaRuleItem {
            item_idx: idx,
            poly,
            avg_y: y_sum / y_cnt as f32,
            range: *range,
            bounds: [min_x - pad, min_z - pad, max_x + pad, max_z + pad],
            actions,
        });
    }
    out
}

fn collect_roadside_rules<'a>(
    map: &Map,
    sign_model_rules: &'a HashMap<u64, Vec<RuleAction>>,
    template_rules: &'a HashMap<String, Vec<RuleAction>>,
) -> Vec<RoadsideRuleItem<'a>> {
    let mut out = Vec::new();
    for item in &map.items {
        let ItemData::RoadSide { sign_model, node, template, .. } = &item.data else { continue };
        let actions = template
            .as_deref()
            .and_then(|t| {
                template_rules.get(t).or_else(|| t.strip_prefix("sign_templ.").and_then(|s| template_rules.get(s)))
            })
            .or_else(|| sign_model_rules.get(sign_model));
        let Some(actions) = actions else { continue };
        let Some(n) = map.nodes.get(node) else { continue };
        out.push(RoadsideRuleItem { uid: item.uid, pos: n.position, fwd: geometry::node_forward(n), actions });
    }
    out
}

fn collect_prefab_triggers<'a>(
    items: &[usize],
    from_uid: u64,
    to_uid: u64,
    map: &Map,
    prefabs: &mut Prefabs,
    rules_by_token: &'a HashMap<u64, Vec<RuleAction>>,
    triggers: &mut Vec<(f32, TriggerKind<'a>)>,
) {
    for &idx in items {
        let ItemData::Prefab { model, nodes: ends, origin, .. } = &map.items[idx].data else { continue };
        let (Some(a), Some(b)) = (ends.iter().position(|&u| u == from_uid), ends.iter().position(|&u| u == to_uid))
        else {
            continue;
        };
        let Some(prefab) = prefabs.get(*model) else { continue };
        let count = prefab.nodes.len();
        let own = |w: usize| geometry::prefab_own_node(w, *origin as usize, count);
        let Some((chain, total)) = prefab.lanes(own(a), own(b)) else { continue };
        let total = total.max(1.0);
        let mut acc = 0.0f32;
        for curve_idx in chain {
            let Some(curve) = prefab.curves.get(curve_idx) else { continue };
            let t_mid = ((acc + curve.length * 0.5) / total).clamp(0.0, 1.0);
            if let Some(tok) = curve.traffic_rule
                && let Some(actions) = rules_by_token.get(&tok)
            {
                triggers.push((t_mid, TriggerKind::Actions(actions)));
            }
            acc += curve.length;
        }
        let _ = (from_uid, to_uid);
        break;
    }
}

fn collect_area_triggers<'a>(
    areas: &[AreaRuleItem<'a>],
    geom: &SpanGeometry,
    active_areas: &mut HashSet<usize>,
    triggers: &mut Vec<(f32, TriggerKind<'a>)>,
) {
    let samples = ((geom.total_len / 12.0).ceil() as usize).clamp(2, 24);
    for area in areas {
        // Quick span bounding-box overlap check.
        let mut s_min_x = f32::INFINITY;
        let mut s_min_z = f32::INFINITY;
        let mut s_max_x = f32::NEG_INFINITY;
        let mut s_max_z = f32::NEG_INFINITY;
        for &[x, z] in &geom.points {
            s_min_x = s_min_x.min(x);
            s_min_z = s_min_z.min(z);
            s_max_x = s_max_x.max(x);
            s_max_z = s_max_z.max(z);
        }
        let overlaps = s_max_x >= area.bounds[0]
            && s_min_x <= area.bounds[2]
            && s_max_z >= area.bounds[1]
            && s_min_z <= area.bounds[3];
        if !overlaps && !active_areas.contains(&area.item_idx) {
            continue;
        }

        for s in 0..=samples {
            let t = s as f32 / samples as f32;
            let p = geom.point_at(t);
            let y = geom.height_at(t);
            let inside = (y - area.avg_y).abs() <= 14.0 && point_in_area(p, area);
            let was_inside = active_areas.contains(&area.item_idx);
            if inside && !was_inside {
                active_areas.insert(area.item_idx);
                triggers.push((t, TriggerKind::EnterArea(area.actions)));
            } else if !inside && was_inside {
                active_areas.remove(&area.item_idx);
                triggers.push((t, TriggerKind::ExitArea(area.actions)));
            }
        }
    }
}

fn point_in_area(p: Point, area: &AreaRuleItem<'_>) -> bool {
    match area.poly.len() {
        0 => false,
        1 => (p[0] - area.poly[0][0]).hypot(p[1] - area.poly[0][1]) <= area.range.max(8.0),
        2 => {
            let [a, b] = [area.poly[0], area.poly[1]];
            let pad = area.range.max(6.0);
            dist_to_segment(p, a, b) <= pad
        }
        _ => point_in_polygon(p, &area.poly),
    }
}

fn point_in_polygon(p: Point, poly: &[Point]) -> bool {
    let mut inside = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let a = poly[i];
        let b = poly[j];
        let crosses = (a[1] > p[1]) != (b[1] > p[1]);
        if crosses && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn dist_to_segment(p: Point, a: Point, b: Point) -> f32 {
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    let len2 = dx * dx + dz * dz;
    if len2 <= 1e-6 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    let u = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2).clamp(0.0, 1.0);
    (p[0] - (a[0] + dx * u)).hypot(p[1] - (a[1] + dz * u))
}

fn collect_sign_triggers<'a>(
    signs: &[RoadsideRuleItem<'a>],
    geom: &SpanGeometry,
    consumed_signs: &mut HashSet<u64>,
    triggers: &mut Vec<(f32, TriggerKind<'a>)>,
) {
    const MAX_SIGN_LATERAL_M: f32 = 12.0;
    const MAX_SIGN_HEIGHT_DIFF_M: f32 = 6.5;
    // Empirically verified on ATS & ETS2 sectors: SCS places roadside signs with their local `-Z`
    // (`node_forward`) aligned with the direction of traffic they regulate (`dot >= 0.95`), while
    // opposite-carriageway signs have `dot ≈ -1.0`. Requiring `dot >= 0.65` (~49 deg) keeps curved
    // ramp signs while rejecting parallel/angled side-road signs and oncoming-direction signs.
    const MIN_FACING_DOT: f32 = 0.65;

    for sign in signs {
        if consumed_signs.contains(&sign.uid) {
            continue;
        }
        let Some((lat_dist, t, dir)) = geom.project([sign.pos[0], sign.pos[2]]) else { continue };
        if lat_dist > MAX_SIGN_LATERAL_M {
            continue;
        }
        if (sign.pos[1] - geom.height_at(t)).abs() > MAX_SIGN_HEIGHT_DIFF_M {
            continue;
        }
        let dot = sign.fwd[0] * dir[0] + sign.fwd[1] * dir[1];
        if dot < MIN_FACING_DOT {
            continue;
        }
        consumed_signs.insert(sign.uid);
        triggers.push((t, TriggerKind::Actions(sign.actions)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sector::{Item, item_type};
    use crate::test_dir::TempDir;
    use std::fs;

    fn write_file(root: &std::path::Path, rel: &str, text: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    fn node(uid: u64, x: f32, z: f32, flags: u32, yaw_rad: f32) -> Node {
        let (sin, cos) = (yaw_rad * 0.5).sin_cos();
        Node { uid, position: [x, 0.0, z], rotation: [cos, 0.0, sin, 0.0], backward_item: 0, forward_item: 0, flags }
    }

    fn road_item(uid: u64, look: u64, start_node: u64, end_node: u64, sides: [u64; 8]) -> Item {
        Item {
            uid,
            item_type: item_type::ROAD,
            bounds: [0.0; 4],
            data: ItemData::Road {
                flags: Default::default(),
                look,
                start_node,
                end_node,
                relief: Default::default(),
                railings: [0; 6],
                sides,
                looks: [0; 3],
                length: 100.0,
                city_sidewalks: None,
            },
        }
    }

    fn test_catalog() -> (TempDir, GameFiles, SpeedLimitCatalog) {
        let dir = TempDir::new();
        let root = &dir.path;
        write_file(
            root,
            "def/country/germany.sui",
            r#"
country_data : country.data.germany {
    country_id: 1
}
"#,
        );
        write_file(
            root,
            "def/country/germany/speed_limits.sii",
            r#"SiiNunit {
country_speed_limit : .speed_limit.truck {
    vehicle_speed_class: truck
    lane_speed_class[]: local_road
    limit[]: 60
    urban_limit[]: 50
    max_limit[]: 60
    lane_speed_class[]: motorway
    limit[]: 80
    urban_limit[]: 60
    max_limit[]: 80
}
country_speed_limit : .speed_limit.car {
    vehicle_speed_class: car
    lane_speed_class[]: local_road
    limit[]: 100
    urban_limit[]: 50
    lane_speed_class[]: motorway
    limit[]: 130
    urban_limit[]: 80
}
}"#,
        );
        write_file(
            root,
            "def/country/uk.sui",
            r#"
country_data : country.data.uk {
    country_id: 10
    imperial_units: true
    leftside_traffic: true
}
"#,
        );
        write_file(
            root,
            "def/country/uk/speed_limits.sii",
            r#"SiiNunit {
country_speed_limit : .speed_limit.truck {
    vehicle_speed_class: truck
    lane_speed_class[]: local_road
    limit[]: 40
    urban_limit[]: 30
    max_limit[]: 60
    lane_speed_class[]: motorway
    limit[]: 60
    urban_limit[]: 40
    max_limit[]: 60
}
}"#,
        );
        write_file(
            root,
            "def/country/california.sui",
            r#"
country_data : country.data.california {
    country_id: 5
    imperial_units: true
}
"#,
        );
        write_file(
            root,
            "def/country/california/speed_limits.sii",
            r#"SiiNunit {
country_speed_limit : .speed_limit.truck {
    vehicle_speed_class: truck
    lane_speed_class[]: local_road
    limit[]: 55
    urban_limit[]: 25
    max_limit[]: 55
    lane_speed_class[]: freeway
    limit[]: 55
    urban_limit[]: 55
    max_limit[]: 55
}
country_speed_limit : .speed_limit.car {
    vehicle_speed_class: car
    lane_speed_class[]: freeway
    limit[]: 70
    urban_limit[]: 65
}
}"#,
        );
        write_file(
            root,
            "def/world/traffic_lane.sii",
            r#"SiiNunit {
traffic_lane_data : traffic_lane.road.local {
    speed_class: local_road
}
traffic_lane_data : traffic_lane.road.motorway {
    speed_class: motorway
}
traffic_lane_data : traffic_lane.road.freeway {
    speed_class: freeway
}
}"#,
        );
        write_file(
            root,
            "def/world/road_look.sii",
            r#"SiiNunit {
road_look : road.local1 {
    lanes_left[]: traffic_lane.road.local
    lanes_right[]: traffic_lane.road.local
}
road_look : road.mw1 {
    lanes_left[]: traffic_lane.road.motorway
    lanes_right[]: traffic_lane.road.motorway
}
road_look : road.fw1 {
    lanes_left[]: traffic_lane.road.freeway
    lanes_right[]: traffic_lane.road.freeway
}
}"#,
        );
        write_file(
            root,
            "def/world/traffic_rules.sii",
            r#"SiiNunit {
traffic_rule_data : traffic_rule.limit_40 {
    rule: "speed_limit"
    num_params[]: 40
}
traffic_rule_data : traffic_rule.limit_65_55 {
    rule: "speed_limit"
    num_params[]: 65
    num_params[]: 1
    str_params[]: "truck_all"
    additional_rules[]: traffic_rule.limit_55_t
}
traffic_rule_data : traffic_rule.limit_55_t {
    rule: "speed_limit"
    num_params[]: 55
    str_params[]: "truck_all"
}
traffic_rule_data : traffic_rule.limit_end {
    rule: "speed_limit"
    num_params[]: 0
}
traffic_rule_data : traffic_rule.urban_start {
    rule: "lane"
    str_params[]: "urban_area"
    str_params[]: "start"
}
traffic_rule_data : traffic_rule.urban_end {
    rule: "lane"
    str_params[]: "urban_area"
    str_params[]: "end"
}
traffic_rule_data : traffic_rule.city_start {
    additional_rules[]: traffic_rule.urban_start
    additional_rules[]: traffic_rule.limit_end
}
traffic_rule_data : traffic_rule.city_end {
    additional_rules[]: traffic_rule.urban_end
    additional_rules[]: traffic_rule.limit_end
}
}"#,
        );
        write_file(
            root,
            "def/world/sign.sii",
            r#"SiiNunit {
sign_model : sign.spd40 {
    traffic_rule: traffic_rule.limit_40
}
sign_model : sign.city_in {
    traffic_rule: traffic_rule.city_start
}
sign_model : sign.city_out {
    traffic_rule: traffic_rule.city_end
}
sign_model : sign.ca65_55 {
    traffic_rule: traffic_rule.limit_65_55
}
}"#,
        );
        let files = GameFiles::new(vec![crate::files::Mount::Folder(root.clone())]);
        let catalog = SpeedLimitCatalog::load(&files);
        (dir, files, catalog)
    }

    #[test]
    fn predicts_truck_speed_drops_and_rises_across_motorway_city_and_signs() {
        let (_dir, files, catalog) = test_catalog();
        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let prefabs_at = HashMap::new();

        let mw_look = string_to_token("mw1").unwrap();
        let local_look = string_to_token("local1").unwrap();
        let de_flags = 1u32 << 8;

        // Route North along -z from z=0 -> z=-300:
        // Span 0: motorway (80 km/h) -> Span 1: local_road (60 km/h) -> city_start sign at z=-150 (50 km/h) -> city_end at z=-250 (60 km/h)
        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, de_flags, 0.0));
        nodes_map.insert(2, node(2, 0.0, -100.0, de_flags, 0.0));
        nodes_map.insert(3, node(3, 0.0, -200.0, de_flags, 0.0));
        nodes_map.insert(4, node(4, 0.0, -300.0, de_flags, 0.0));
        // Signs regulating northbound (-z) travel have local `-Z` aligned with travel (yaw = 0);
        // opposite carriageway signs face south (+z, yaw = PI) and must be ignored.
        nodes_map.insert(10, node(10, 6.0, -150.0, 0, 0.0));
        nodes_map.insert(11, node(11, -6.0, -175.0, 0, std::f32::consts::PI));
        nodes_map.insert(12, node(12, 6.0, -250.0, 0, 0.0));

        let map = Map {
            items: vec![
                road_item(100, mw_look, 1, 2, [0; 8]),
                road_item(101, local_look, 2, 3, [0; 8]),
                road_item(102, local_look, 3, 4, [0; 8]),
                Item {
                    uid: 200,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("city_in").unwrap(),
                        node: 10,
                        template: None,
                    },
                },
                Item {
                    uid: 201,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("spd40").unwrap(),
                        node: 11,
                        template: None,
                    },
                },
                Item {
                    uid: 202,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("city_out").unwrap(),
                        node: 12,
                        template: None,
                    },
                },
            ],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };

        let route = [
            RouteNode { uid: 1, position: [0.0, 0.0] },
            RouteNode { uid: 2, position: [0.0, -100.0] },
            RouteNode { uid: 3, position: [0.0, -200.0] },
            RouteNode { uid: 4, position: [0.0, -300.0] },
        ];
        let juncs = HashMap::new();
        let changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        let vals: Vec<_> = changes.iter().map(|c| (c.span, c.native_value, c.native_mph)).collect();
        assert_eq!(vals, vec![(1, 60, false), (1, 50, false), (2, 60, false)]);
    }

    #[test]
    fn respects_uk_imperial_and_california_truck_vs_car_split_limits() {
        let (_dir, files, catalog) = test_catalog();
        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let prefabs_at = HashMap::new();

        let fw_look = string_to_token("fw1").unwrap();
        let ca_flags = 5u32 << 8;
        let uk_flags = 10u32 << 8;

        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, ca_flags, 0.0));
        // Real border node: backward road is CA (bits 16..23), forward road is UK (bits 8..15).
        nodes_map.insert(2, node(2, 0.0, -100.0, uk_flags | (5u32 << 16), 0.0));
        nodes_map.insert(3, node(3, 0.0, -200.0, uk_flags, 0.0));
        nodes_map.insert(10, node(10, 5.0, -50.0, 0, 0.0));

        let map = Map {
            items: vec![
                road_item(100, fw_look, 1, 2, [0; 8]),
                road_item(101, string_to_token("local1").unwrap(), 2, 3, [0; 8]),
                Item {
                    uid: 200,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("ca65_55").unwrap(),
                        node: 10,
                        template: None,
                    },
                },
            ],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };
        let route = [
            RouteNode { uid: 1, position: [0.0, 0.0] },
            RouteNode { uid: 2, position: [0.0, -100.0] },
            RouteNode { uid: 3, position: [0.0, -200.0] },
        ];
        let juncs = HashMap::new();
        // California truck starts at 55 mph; split sign keeps 55; entering UK local_road drops to 40 mph!
        let truck_changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        assert_eq!(truck_changes.iter().map(|c| (c.native_value, c.native_mph)).collect::<Vec<_>>(), vec![(40, true)]);
        // Car in California freeway starts at 70 mph; split sign 65/55 drops car to 65 mph!
        let car_changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Car);
        assert_eq!(car_changes[0].native_value, 65);
        assert!(car_changes[0].native_mph);
    }

    #[test]
    fn handles_nav_curve_cross_end_reset_traffic_rule_polygon_and_overpass_height() {
        let (_dir, files, mut catalog) = test_catalog();
        // Extend catalog rules in memory to include `impl_reset`, `cross_end`, and `city_area`.
        catalog.rules_by_token.insert(string_to_token("impl_reset").unwrap(), vec![RuleAction::ResetLimit]);
        catalog.rules_by_token.insert(string_to_token("cross_end").unwrap(), vec![RuleAction::ResetLimit]);
        catalog.rules_by_token.insert(
            string_to_token("city_area").unwrap(),
            vec![RuleAction::SetUrban { active: true, area_scoped: true }],
        );

        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let local_look = string_to_token("local1").unwrap();
        let de_flags = 1u32 << 8;

        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, de_flags, 0.0));
        nodes_map.insert(2, node(2, 0.0, -100.0, de_flags, 0.0));
        nodes_map.insert(3, node(3, 0.0, -150.0, de_flags, 0.0));
        nodes_map.insert(4, node(4, 0.0, -250.0, de_flags, 0.0));
        // Bridge sign 15 m above the road at (5, 15, -50): must be rejected by elevation filter.
        nodes_map.insert(
            10,
            Node {
                uid: 10,
                position: [5.0, 15.0, -50.0],
                rotation: [1.0, 0.0, 0.0, 0.0],
                backward_item: 0,
                forward_item: 0,
                flags: 0,
            },
        );
        // city_area polygon covering z in [-240, -160], x in [-40, 40]
        nodes_map.insert(20, node(20, -40.0, -160.0, 0, 0.0));
        nodes_map.insert(21, node(21, 40.0, -160.0, 0, 0.0));
        nodes_map.insert(22, node(22, 40.0, -240.0, 0, 0.0));
        nodes_map.insert(23, node(23, -40.0, -240.0, 0, 0.0));

        // Ground-level 40 km/h sign at z=-60, then cross_end rule attached to road.sides at z=-100..=-150
        nodes_map.insert(11, node(11, 5.0, -60.0, 0, 0.0));

        let mut cross_sides = [0u64; 8];
        cross_sides[0] = string_to_token("cross_end").unwrap();

        let map = Map {
            items: vec![
                road_item(100, local_look, 1, 2, [0; 8]),
                road_item(101, local_look, 2, 3, cross_sides),
                road_item(102, local_look, 3, 4, [0; 8]),
                Item {
                    uid: 200,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("spd40").unwrap(),
                        node: 10,
                        template: None,
                    },
                },
                Item {
                    uid: 201,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("spd40").unwrap(),
                        node: 11,
                        template: None,
                    },
                },
                Item {
                    uid: 300,
                    item_type: item_type::TRAFFIC_RULE,
                    bounds: [-40.0, -240.0, 40.0, -160.0],
                    data: ItemData::TrafficRule {
                        nodes: vec![20, 21, 22, 23],
                        rule: string_to_token("city_area").unwrap(),
                        range: 0.0,
                    },
                },
            ],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };
        let route = [
            RouteNode { uid: 1, position: [0.0, 0.0] },
            RouteNode { uid: 2, position: [0.0, -100.0] },
            RouteNode { uid: 3, position: [0.0, -150.0] },
            RouteNode { uid: 4, position: [0.0, -250.0] },
        ];
        let juncs = HashMap::new();
        let prefabs_at = HashMap::new();
        let changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        // Span 0: drops from 60 -> 40 at z=-60 (bridge sign ignored); Span 1: cross_end resets to 60;
        // Span 2: enters city_area (50) then exits city_area (60)!
        let vals: Vec<_> = changes.iter().map(|c| (c.span, c.native_value)).collect();
        assert_eq!(vals, vec![(0, 40), (1, 60), (2, 50), (2, 60)]);
    }

    #[test]
    fn prefab_span_inherits_motorway_class_without_false_drop_and_recovery() {
        let (_dir, files, catalog) = test_catalog();
        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let prefabs_at = HashMap::new();

        let mw_look = string_to_token("mw1").unwrap();
        let de_flags = 1u32 << 8;

        // Span 0: motorway road (z=0 -> -100)
        // Span 1: motorway interchange prefab (z=-100 -> -200, not present in `roads`)
        // Span 2: motorway road (z=-200 -> -300)
        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, de_flags, 0.0));
        nodes_map.insert(2, node(2, 0.0, -100.0, de_flags, 0.0));
        nodes_map.insert(3, node(3, 0.0, -200.0, de_flags, 0.0));
        nodes_map.insert(4, node(4, 0.0, -300.0, de_flags, 0.0));

        let map = Map {
            items: vec![road_item(100, mw_look, 1, 2, [0; 8]), road_item(102, mw_look, 3, 4, [0; 8])],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };
        let route = [
            RouteNode { uid: 1, position: [0.0, 0.0] },
            RouteNode { uid: 2, position: [0.0, -100.0] },
            RouteNode { uid: 3, position: [0.0, -200.0] },
            RouteNode { uid: 4, position: [0.0, -300.0] },
        ];
        let juncs = HashMap::new();
        let changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        assert!(changes.is_empty(), "straight motorway prefab must not emit false 60->80 transitions: {changes:?}");
    }

    #[test]
    fn ignores_parallel_exit_ramp_angled_and_overpass_signs() {
        let (_dir, files, catalog) = test_catalog();
        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let prefabs_at = HashMap::new();

        let mw_look = string_to_token("mw1").unwrap();
        let de_flags = 1u32 << 8;

        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, de_flags, 0.0));
        nodes_map.insert(2, node(2, 0.0, -200.0, de_flags, 0.0));
        // 1) Parallel exit ramp sign 13.5m laterally away (> 12m threshold)
        nodes_map.insert(10, node(10, 13.5, -50.0, 0, 0.0));
        // 2) Angled side-road sign rotated 60 deg (dot = 0.5 < 0.65 threshold)
        nodes_map.insert(11, node(11, 6.0, -100.0, 0, std::f32::consts::FRAC_PI_3));
        // 3) Overpass sign 7.5m above the road (> 6.5m threshold)
        nodes_map.insert(
            12,
            Node {
                uid: 12,
                position: [5.0, 7.5, -150.0],
                rotation: [1.0, 0.0, 0.0, 0.0],
                backward_item: 0,
                forward_item: 0,
                flags: 0,
            },
        );

        let sign_item = |uid: u64, n: u64| Item {
            uid,
            item_type: item_type::ROAD_SIDE,
            bounds: [0.0; 4],
            data: ItemData::RoadSide {
                dlc_guard: 0,
                sign_model: string_to_token("spd40").unwrap(),
                node: n,
                template: None,
            },
        };
        let map = Map {
            items: vec![
                road_item(100, mw_look, 1, 2, [0; 8]),
                sign_item(200, 10),
                sign_item(201, 11),
                sign_item(202, 12),
            ],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };
        let route = [RouteNode { uid: 1, position: [0.0, 0.0] }, RouteNode { uid: 2, position: [0.0, -200.0] }];
        let juncs = HashMap::new();
        let changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        assert!(changes.is_empty(), "off-road ramp/angled/overpass signs should be ignored: {changes:?}");
    }

    #[test]
    fn clears_explicit_limit_when_entering_new_road_class() {
        let (_dir, files, catalog) = test_catalog();
        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let prefabs_at = HashMap::new();

        let local_look = string_to_token("local1").unwrap();
        let mw_look = string_to_token("mw1").unwrap();
        let de_flags = 1u32 << 8;

        // Span 0: local_road (60) with a 40 sign at z=-50 (no explicit ResetLimit sign before motorway)
        // Span 1: motorway (80) — entering motorway clears stale explicit_limit=40 and restores 80
        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, de_flags, 0.0));
        nodes_map.insert(2, node(2, 0.0, -100.0, de_flags, 0.0));
        nodes_map.insert(3, node(3, 0.0, -200.0, de_flags, 0.0));
        nodes_map.insert(10, node(10, 5.0, -50.0, 0, 0.0));

        let map = Map {
            items: vec![
                road_item(100, local_look, 1, 2, [0; 8]),
                road_item(101, mw_look, 2, 3, [0; 8]),
                Item {
                    uid: 200,
                    item_type: item_type::ROAD_SIDE,
                    bounds: [0.0; 4],
                    data: ItemData::RoadSide {
                        dlc_guard: 0,
                        sign_model: string_to_token("spd40").unwrap(),
                        node: 10,
                        template: None,
                    },
                },
            ],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };
        let route = [
            RouteNode { uid: 1, position: [0.0, 0.0] },
            RouteNode { uid: 2, position: [0.0, -100.0] },
            RouteNode { uid: 3, position: [0.0, -200.0] },
        ];
        let juncs = HashMap::new();
        let changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        let vals: Vec<_> = changes.iter().map(|c| (c.span, c.native_value)).collect();
        assert_eq!(vals, vec![(0, 40), (1, 80)]);
    }

    #[test]
    fn ignores_implausible_low_city_ai_crawl_speed_rules() {
        let (_dir, files, mut catalog) = test_catalog();
        // Simulate city AI-only crawl rules (e.g. 4 km/h or 10 km/h in metric countries).
        catalog.rules_by_token.insert(
            string_to_token("ai_crawl_4").unwrap(),
            vec![RuleAction::SetLimit { value: 4, exclude: false, targets: vec![] }],
        );
        catalog.rules_by_token.insert(
            string_to_token("ai_crawl_10").unwrap(),
            vec![RuleAction::SetLimit { value: 10, exclude: false, targets: vec![] }],
        );

        let defs = crate::world::Definitions::default();
        let mut prefabs = Prefabs::new(&files, &defs);
        let prefabs_at = HashMap::new();
        let local_look = string_to_token("local1").unwrap();
        let de_flags = 1u32 << 8;

        let mut nodes_map = HashMap::new();
        nodes_map.insert(1, node(1, 0.0, 0.0, de_flags, 0.0));
        nodes_map.insert(2, node(2, 0.0, -100.0, de_flags, 0.0));
        nodes_map.insert(3, node(3, 0.0, -200.0, de_flags, 0.0));

        let mut crawl_4_sides = [0u64; 8];
        crawl_4_sides[0] = string_to_token("ai_crawl_4").unwrap();
        let mut crawl_10_sides = [0u64; 8];
        crawl_10_sides[0] = string_to_token("ai_crawl_10").unwrap();

        let map = Map {
            items: vec![
                road_item(100, local_look, 1, 2, crawl_4_sides),
                road_item(101, local_look, 2, 3, crawl_10_sides),
            ],
            nodes: nodes_map,
            road_terrain: HashMap::new(),
            prefab_data: HashMap::new(),
            models: Vec::new(),
            walls: Vec::new(),
        };
        let route = [
            RouteNode { uid: 1, position: [0.0, 0.0] },
            RouteNode { uid: 2, position: [0.0, -100.0] },
            RouteNode { uid: 3, position: [0.0, -200.0] },
        ];
        let juncs = HashMap::new();
        let changes = catalog.along_route(&route, &map, &juncs, &mut prefabs, &prefabs_at, VehicleClass::Truck);
        assert!(changes.is_empty(), "sub-15 km/h AI crawl rules must not emit speed limit changes: {changes:?}");
    }

    #[test]
    #[ignore]
    fn smoke_test_real_game_files_load_and_sign_facing() {
        for (name, dir, map_name) in [
            ("ATS", r"D:\Program Files (x86)\Steam\steamapps\common\American Truck Simulator", "usa"),
            ("ETS2", r"D:\Program Files (x86)\Steam\steamapps\common\Euro Truck Simulator 2", "europe"),
        ] {
            let files = GameFiles::open(std::path::Path::new(dir)).unwrap();
            let catalog = SpeedLimitCatalog::load(&files);
            eprintln!(
                "{}: countries={}, looks={}, rules={}, sign_models={}, templates={}",
                name,
                catalog.countries.len(),
                catalog.road_looks.len(),
                catalog.rules_by_token.len(),
                catalog.sign_model_rules.len(),
                catalog.template_rules.len(),
            );
            assert!(!catalog.countries.is_empty(), "{name} countries empty");
            assert!(!catalog.road_looks.is_empty(), "{name} road_looks empty");
            assert!(!catalog.rules_by_token.is_empty(), "{name} rules empty");
            let all_secs: Vec<String> =
                files.list(&format!("/map/{map_name}")).unwrap().into_iter().filter(|s| s.ends_with(".base")).collect();
            let mut coords = std::collections::BTreeSet::new();
            for s in all_secs.iter().skip(all_secs.len() / 2).take(15) {
                let raw = s.strip_prefix("sec").unwrap().strip_suffix(".base").unwrap();
                let sx: i32 = raw[0..5].parse().unwrap();
                let sz: i32 = raw[5..10].parse().unwrap();
                coords.insert((sx, sz));
            }
            let map = crate::world::load_sectors(&files, map_name, &coords).unwrap();
            let mut sign_dots = Vec::new();
            for item in &map.items {
                if let ItemData::RoadSide { sign_model, node, template, .. } = &item.data {
                    let has_rule = template.as_deref().is_some_and(|t| {
                        catalog.template_rules.contains_key(t)
                            || t.strip_prefix("sign_templ.").is_some_and(|s| catalog.template_rules.contains_key(s))
                    }) || catalog.sign_model_rules.contains_key(sign_model);
                    if !has_rule {
                        continue;
                    }
                    let Some(snode) = map.nodes.get(node) else { continue };
                    let sfwd = geometry::node_forward(snode);
                    // Find nearest road segment.
                    let mut best: Option<(f32, f32, f32)> = None;
                    for r in &map.items {
                        if let ItemData::Road { start_node, end_node, .. } = r.data
                            && let (Some(n0), Some(n1)) = (map.nodes.get(&start_node), map.nodes.get(&end_node))
                        {
                            let mx = 0.5 * (n0.position[0] + n1.position[0]);
                            let mz = 0.5 * (n0.position[2] + n1.position[2]);
                            let d = (snode.position[0] - mx).hypot(snode.position[2] - mz);
                            if best.is_none_or(|(bd, _, _)| d < bd) {
                                let rx = n1.position[0] - n0.position[0];
                                let rz = n1.position[2] - n0.position[2];
                                let rl = rx.hypot(rz).max(1.0);
                                let ux = rx / rl;
                                let uz = rz / rl;
                                let lat_r = (snode.position[0] - n0.position[0]) * (-uz)
                                    + (snode.position[2] - n0.position[2]) * ux;
                                let dot = sfwd[0] * ux + sfwd[1] * uz;
                                best = Some((d, lat_r, dot));
                            }
                        }
                    }
                    if let Some((d, lat_r, dot)) = best
                        && d < 40.0
                    {
                        sign_dots.push((d, lat_r, dot, template.clone()));
                    }
                }
            }
            eprintln!(
                "{} sampled rule signs ({} hits): {:?}",
                name,
                sign_dots.len(),
                &sign_dots[..sign_dots.len().min(10)]
            );
        }
    }
}
