//! The road network as a route planner sees it, and WestPlay's own planner (PLAN.md: Navigation plan, B):
//! the routes offered before Go, the one picked then handed to the game's GPS.
//!
//! The graph is written beside the map's tiles when the map is built, from what the map is drawn from:
//!
//! - a road is a way between its two nodes, both ways. Which way its traffic runs isn't needed: every road
//!   leads to junctions, and a junction's lanes only lead in where traffic enters and out where it leaves,
//!   so a road can't be joined against its traffic;
//! - a junction (a prefab) is its own lanes from end to end, one way each, as the game's GPS takes them
//!   ([`Prefab::lanes`]): turns it has no lane for aren't in the graph;
//! - a ferry or train crossing joins its two ports (`def/ferry/connection`), with its time.
//!
//! The search goes from way to way, never straight back along the way it came (no U-turn on a road, no
//! leaving a junction back into it): a U-turn is only where a junction has a lane for it (a roundabout).
//! Secret roads (on the map only once driven) are left out, as the map leaves them out.
//!
//! Private roads (every lane `traffic_lane.no_vehicles`, the game's `traffic_rule.private_area`: what joins a depot, a
//! hotel or a service area to the road) only lead to what's on them: a route may leave one it starts on and go into one
//! it ends on, and never goes through one on its way ([`Stage`]).

use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, HashMap};
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::archive::{HashMap64, IdentityBuildHasher};
use crate::files::{FileError, GameFiles};
use crate::geometry;
use crate::sector::ItemData;
use crate::sii;
use crate::token::string_to_token;
use crate::world::{Definitions, Map, Prefabs, RoadClass};

/// The graph's file, beside the map's tiles.
pub const FILE: &str = "route-graph.bin";
const MAGIC: &[u8; 4] = b"WPRG";
const VERSION: u32 = 2;
const LEGACY_VERSION: u32 = 1;

/// Which map-scale regime applies to a road or junction segment, matching the game's `Node.flags` / `slow_time` rules.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum ScaleKind {
    /// Intercity scale (`map/<map>.mbd` normal scale: 19.0 in ETS2, 20.0 in ATS).
    #[default]
    Normal = 0,
    /// Urban / slow-time scale (`Node.flags` bit 25 or `slow_time: true`: 3.0).
    City = 1,
    /// United Kingdom scale on the ETS2 `europe` map (`country_id == 10`: 15.0).
    Uk = 2,
}

/// A place the graph's ways meet: a map node.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Node {
    pub uid: u64,
    /// Metres: x east, z south.
    pub x: f32,
    pub z: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Road,
    Junction,
    Ferry,
}

/// A way from one node to another, one direction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Way {
    pub from: u32,
    pub to: u32,
    /// The map item it is part of: a road's two directions share it, as a junction's lanes do.
    pub item: u32,
    /// Metres (a crossing's: none).
    pub length: f32,
    pub class: RoadClass,
    pub kind: Kind,
    /// A crossing's time, minutes (the game's).
    pub minutes: f32,
    /// Not a road piece the player sees: a road the game doesn't show (its look's `invisible`) or a join to a
    /// ferry's boarding point made here. Routes may go along it; a waypoint never goes on it.
    pub invisible: bool,
    /// A private road: only a route that starts or ends on it goes along it ([`Stage`]); a waypoint never goes on it.
    pub private: bool,
    /// Which distance/time scale regime the game applies to this segment.
    pub scale_kind: ScaleKind,
}

pub struct Graph {
    pub nodes: Vec<Node>,
    pub ways: Vec<Way>,
    /// The ways leaving each node: `leaving[start[n]..start[n + 1]]`.
    start: Vec<u32>,
    leaving: Vec<u32>,
    by_uid: HashMap64<u32>,
    /// The ways arriving at each node, as `start`/`leaving` are for those leaving: made when first needed.
    arriving: std::sync::OnceLock<(Vec<u32>, Vec<u32>)>,
    /// Spatial grid index of nodes with at least one leaving way, built lazily for O(1) [`Graph::nearest`].
    spatial: std::sync::OnceLock<SpatialGrid>,
    /// How many times faster the game's clock runs than the map's ground is driven between towns: its crossings' times
    /// are in its clock ([`Graph::with_scale`]).
    scale: f32,
    /// Urban / slow-time scale (`Node.flags` bit 25, typically 3.0).
    city_scale: f32,
    /// United Kingdom scale on the `europe` map (`country_id == 10`, 15.0).
    uk_scale: f32,
    /// The least each plan can cost a metre in a straight line, by [`Plan::index`]: A*'s estimate (made when first
    /// needed).
    least: std::sync::OnceLock<[f32; 4]>,
}

const SPATIAL_CELL: f32 = 2000.0;

struct SpatialGrid {
    cells: HashMap<(i32, i32), Vec<u32>>,
    min_cx: i32,
    max_cx: i32,
    min_cz: i32,
    max_cz: i32,
}

impl SpatialGrid {
    fn build(nodes: &[Node], start: &[u32]) -> Self {
        let mut cells: HashMap<(i32, i32), Vec<u32>> = HashMap::new();
        let (mut min_cx, mut max_cx) = (i32::MAX, i32::MIN);
        let (mut min_cz, mut max_cz) = (i32::MAX, i32::MIN);
        for (n, node) in nodes.iter().enumerate() {
            if start[n + 1] <= start[n] || !node.x.is_finite() || !node.z.is_finite() {
                continue;
            }
            let cx = (node.x / SPATIAL_CELL).floor() as i32;
            let cz = (node.z / SPATIAL_CELL).floor() as i32;
            min_cx = min_cx.min(cx);
            max_cx = max_cx.max(cx);
            min_cz = min_cz.min(cz);
            max_cz = max_cz.max(cz);
            cells.entry((cx, cz)).or_default().push(n as u32);
        }
        Self { cells, min_cx, max_cx, min_cz, max_cz }
    }

    fn nearest(&self, nodes: &[Node], start: &[u32], x: f32, z: f32) -> Option<u32> {
        if self.cells.is_empty() {
            return None;
        }
        let qx = (x / SPATIAL_CELL).floor() as i32;
        let qz = (z / SPATIAL_CELL).floor() as i32;
        let clamped_x = qx.clamp(self.min_cx, self.max_cx);
        let clamped_z = qz.clamp(self.min_cz, self.max_cz);
        // Far outside the map bounds (rare): fall back directly to linear scan of active nodes.
        if (qx - clamped_x).abs().max((qz - clamped_z).abs()) > 8 {
            return (0..nodes.len())
                .filter(|&n| start[n + 1] > start[n])
                .min_by(|&a, &b| {
                    let dist = |n: usize| (nodes[n].x - x).powi(2) + (nodes[n].z - z).powi(2);
                    dist(a).total_cmp(&dist(b))
                })
                .map(|n| n as u32);
        }

        let max_ring = (qx - self.min_cx)
            .abs()
            .max((self.max_cx - qx).abs())
            .max((qz - self.min_cz).abs())
            .max((self.max_cz - qz).abs());
        let mut best: Option<(u32, f32)> = None;
        let check_cell = |cx: i32, cz: i32, best: &mut Option<(u32, f32)>| {
            let Some(bucket) = self.cells.get(&(cx, cz)) else { return };
            for &n in bucket {
                let node = &nodes[n as usize];
                let d2 = (node.x - x).powi(2) + (node.z - z).powi(2);
                let better = match *best {
                    None => true,
                    Some((best_n, best_d2)) => match d2.total_cmp(&best_d2) {
                        std::cmp::Ordering::Less => true,
                        std::cmp::Ordering::Equal => n < best_n,
                        std::cmp::Ordering::Greater => false,
                    },
                };
                if better {
                    *best = Some((n, d2));
                }
            }
        };

        for r in 0..=max_ring {
            if let Some((_, best_d2)) = best {
                // Any point in ring `>= r` around `(qx, qz)` is at least `(r - 1) * SPATIAL_CELL` away from `(x, z)`.
                let min_ring_dist = (r.saturating_sub(1) as f32) * SPATIAL_CELL;
                if min_ring_dist * min_ring_dist > best_d2 {
                    break;
                }
            }
            if r == 0 {
                check_cell(qx, qz, &mut best);
            } else {
                let (x0, x1) = (qx - r, qx + r);
                let (z0, z1) = (qz - r, qz + r);
                for cx in x0..=x1 {
                    check_cell(cx, z0, &mut best);
                    check_cell(cx, z1, &mut best);
                }
                for cz in (z0 + 1)..z1 {
                    check_cell(x0, cz, &mut best);
                    check_cell(x1, cz, &mut best);
                }
            }
        }
        best.map(|(n, _)| n)
    }
}

/// A map's scale between towns where its own isn't known ([`Graph::with_scale`]): ETS2's, as the cab takes it.
pub const DEFAULT_SCALE: f32 = 19.0;
/// Urban / slow-time scale used inside cities and rest/service areas.
pub const DEFAULT_CITY_SCALE: f32 = 3.0;
/// United Kingdom scale used on ETS2's `europe` map (`country_id == 10`).
pub const UK_SCALE: f32 = 15.0;
/// SCS `country_id` for United Kingdom (`def/country/uk.sui`).
pub const UK_COUNTRY_ID: u8 = 10;

impl Graph {
    pub fn new(nodes: Vec<Node>, ways: Vec<Way>) -> Self {
        let mut counts = vec![0u32; nodes.len() + 1];
        for way in &ways {
            counts[way.from as usize + 1] += 1;
        }
        for n in 0..nodes.len() {
            counts[n + 1] += counts[n];
        }
        let mut next = counts.clone();
        let mut leaving = vec![0u32; ways.len()];
        for (index, way) in ways.iter().enumerate() {
            leaving[next[way.from as usize] as usize] = index as u32;
            next[way.from as usize] += 1;
        }
        let mut by_uid = HashMap64::with_capacity_and_hasher(nodes.len(), IdentityBuildHasher);
        for (index, node) in nodes.iter().enumerate() {
            by_uid.insert(node.uid, index as u32);
        }
        let (arriving, spatial, least) =
            (std::sync::OnceLock::new(), std::sync::OnceLock::new(), std::sync::OnceLock::new());
        Self {
            nodes,
            ways,
            start: counts,
            leaving,
            by_uid,
            arriving,
            spatial,
            scale: DEFAULT_SCALE,
            city_scale: DEFAULT_CITY_SCALE,
            uk_scale: UK_SCALE,
            least,
        }
    }

    /// The graph of a map whose scale between towns is `scale` (its `.mbd`'s, as export.rs reads it: ETS2's 19,
    /// ATS's 20; the game's telemetry calls it the local scale, real seconds to the game's outside cities): its
    /// crossings' times, in the game's clock, on its ground. (It was 17, a guess: the review of 2026-11-11, minor 16.)
    pub fn with_scale(mut self, scale: f32) -> Self {
        self.scale = scale;
        self.least = std::sync::OnceLock::new();
        self
    }

    /// Sets the intercity, urban (`slow_time` / bit 25), and UK (`country_id == 10`) map scales.
    pub fn with_scales(mut self, normal: f32, city: f32, uk: f32) -> Self {
        self.scale = normal;
        self.city_scale = city;
        self.uk_scale = uk;
        self.least = std::sync::OnceLock::new();
        self
    }

    /// The configured `(normal, city, uk)` map scales.
    pub fn scales(&self) -> (f32, f32, f32) {
        (self.scale, self.city_scale, self.uk_scale)
    }

    /// The game-world scale multiplier for `way`.
    pub fn way_scale(&self, way: &Way) -> f32 {
        match way.scale_kind {
            ScaleKind::Normal => self.scale,
            ScaleKind::City => self.city_scale,
            ScaleKind::Uk => self.uk_scale,
        }
    }

    /// Game-scaled length of `way` in metres (ferry/train crossings contribute `0.0`, matching GPS `navigation.distance`).
    pub fn way_game_length(&self, way: &Way) -> f32 {
        if way.kind == Kind::Ferry { 0.0 } else { way.length * self.way_scale(way) }
    }

    /// Game-clock travel time of `way` in seconds (crossings use `way.minutes * 60.0`; roads/junctions scale physical time).
    pub fn way_game_seconds(&self, way: &Way) -> f32 {
        if way.kind == Kind::Ferry { way.minutes * 60.0 } else { seconds(way, self.scale) * self.way_scale(way) }
    }

    /// Typical physical speed of `way` on the map's ground (metres per second).
    pub fn way_speed(way: &Way) -> f32 {
        speed(way)
    }

    /// Effective scale at `node` from its incident non-ferry ways (`city_scale` if any urban way touches it, else `uk_scale` / `normal`).
    pub fn node_scale(&self, node: u32) -> f32 {
        let mut found_uk = false;
        for &way_idx in self.leaving(node).iter().chain(self.arriving(node)) {
            let way = &self.ways[way_idx as usize];
            if way.kind == Kind::Ferry {
                continue;
            }
            match way.scale_kind {
                ScaleKind::City => return self.city_scale,
                ScaleKind::Uk => found_uk = true,
                ScaleKind::Normal => {}
            }
        }
        if found_uk { self.uk_scale } else { self.scale }
    }

    /// The node of a map node uid.
    pub fn node(&self, uid: u64) -> Option<u32> {
        self.by_uid.get(&uid).copied()
    }

    /// The node nearest `(x, z)` (metres), with a way leaving it.
    pub fn nearest(&self, x: f32, z: f32) -> Option<u32> {
        let grid = self.spatial.get_or_init(|| SpatialGrid::build(&self.nodes, &self.start));
        grid.nearest(&self.nodes, &self.start, x, z)
    }

    /// Whether the node is on road pieces alone, the only place a waypoint goes (owner 2026-10-22): every way
    /// arriving at it and leaving it a road the player sees. Not a junction's edge, either side (lanes only
    /// arrive at a junction's way out, so the ways leaving alone don't tell: they took junction exits for
    /// roads), nor an invisible road, nor a private one.
    pub fn road_piece(&self, node: u32) -> bool {
        let piece = |&way: &u32| {
            let way = &self.ways[way as usize];
            way.kind == Kind::Road && !way.invisible && !way.private
        };
        let (leaving, arriving) = (self.leaving(node), self.arriving(node));
        !leaving.is_empty() && !arriving.is_empty() && leaving.iter().all(piece) && arriving.iter().all(piece)
    }

    fn leaving(&self, node: u32) -> &[u32] {
        &self.leaving[self.start[node as usize] as usize..self.start[node as usize + 1] as usize]
    }
}

/// Determines the game's per-segment scale regime from `item.nodes[0]` flags and `slow_time` definitions.
fn scale_kind_of(node0: Option<&crate::sector::Node>, slow_time: bool, uk_enabled: bool) -> ScaleKind {
    let flags = node0.map_or(0, |n| n.flags);
    if slow_time || (flags & (1 << 25)) != 0 {
        ScaleKind::City
    } else if uk_enabled && ((flags >> 8) & 0xff) as u8 == UK_COUNTRY_ID {
        ScaleKind::Uk
    } else {
        ScaleKind::Normal
    }
}

/// Builds the graph of `map` (its junctions' lanes from `prefabs`, its crossings from the game's files).
pub fn build(
    map: &Map,
    definitions: &Definitions,
    prefabs: &mut Prefabs,
    files: &GameFiles,
) -> Result<Graph, FileError> {
    build_telling_for_map(map, definitions, prefabs, files, false, &mut |_| {})
}

/// [`build`], telling how far it has gone through the map's items (0 to 1) as it goes.
pub fn build_telling(
    map: &Map,
    definitions: &Definitions,
    prefabs: &mut Prefabs,
    files: &GameFiles,
    progress: &mut dyn FnMut(f32),
) -> Result<Graph, FileError> {
    build_telling_for_map(map, definitions, prefabs, files, false, progress)
}

/// [`build_telling`], with `uk_enabled` indicating whether `country_id == 10` (UK) uses the 1:15 scale (`europe` map).
pub fn build_telling_for_map(
    map: &Map,
    definitions: &Definitions,
    prefabs: &mut Prefabs,
    files: &GameFiles,
    uk_enabled: bool,
    progress: &mut dyn FnMut(f32),
) -> Result<Graph, FileError> {
    build_telling_for_map_cancellable(map, definitions, prefabs, files, uk_enabled, None, progress)
        .map(|g| g.expect("uncancellable build always produces a graph"))
}

/// [`build_telling_for_map`], returning `Ok(None)` promptly if `stop` is triggered during the scan.
pub fn build_telling_for_map_cancellable(
    map: &Map,
    definitions: &Definitions,
    prefabs: &mut Prefabs,
    files: &GameFiles,
    uk_enabled: bool,
    stop: Option<&AtomicBool>,
    progress: &mut dyn FnMut(f32),
) -> Result<Option<Graph>, FileError> {
    let mut nodes: Vec<Node> = Vec::new();
    let mut index: HashMap64<u32> = HashMap64::default();
    let mut node = |uid: u64| -> Option<u32> {
        if let Some(&found) = index.get(&uid) {
            return Some(found);
        }
        let at = map.nodes.get(&uid)?;
        nodes.push(Node { uid, x: at.position[0], z: at.position[2] });
        index.insert(uid, nodes.len() as u32 - 1);
        Some(nodes.len() as u32 - 1)
    };
    let mut ways: Vec<Way> = Vec::new();
    // Each junction model's lanes from end to end (its own node numbers), worked out once.
    let mut movements: HashMap64<Vec<(usize, usize, f32)>> = HashMap64::default();
    // In token order: the file comes out the same each build.
    let mut ports: BTreeMap<u64, u32> = BTreeMap::new();
    let item_count = map.items.len();
    let mut told = 0;
    for (item_index, item) in map.items.iter().enumerate() {
        if (item_index & 0x0FFF) == 0 && stop.is_some_and(|s| s.load(Ordering::Relaxed)) {
            return Ok(None);
        }
        // Each hundredth of the items gone through, told.
        let hundredths = item_index * 100 / item_count.max(1);
        if hundredths > told {
            told = hundredths;
            progress(item_index as f32 / item_count as f32);
        }
        let item_index = item_index as u32;
        match &item.data {
            ItemData::Road { flags, look, start_node, end_node, .. } => {
                if flags.secret {
                    continue;
                }
                let (Some(start), Some(end)) = (map.nodes.get(start_node), map.nodes.get(end_node)) else { continue };
                let length = line_length(&geometry::road_curve(start, end));
                let look = definitions.road_looks.get(look);
                let class = look.map_or(RoadClass::Local, |look| look.class);
                // Rails: never a route's.
                if class == RoadClass::Rail {
                    continue;
                }
                let invisible = look.is_some_and(|look| look.invisible);
                let private = look.is_some_and(|look| look.no_vehicles);
                let slow_time = look.is_some_and(|look| look.slow_time);
                let scale_kind = scale_kind_of(Some(start), slow_time, uk_enabled);
                let (Some(a), Some(b)) = (node(*start_node), node(*end_node)) else { continue };
                for (from, to) in [(a, b), (b, a)] {
                    ways.push(Way {
                        from,
                        to,
                        item: item_index,
                        length,
                        class,
                        kind: Kind::Road,
                        minutes: 0.0,
                        invisible,
                        private,
                        scale_kind,
                    });
                }
            }
            ItemData::Prefab { flags, model, nodes: ends, origin, .. } => {
                if flags.secret {
                    continue;
                }
                let lanes = match movements.get(model) {
                    Some(lanes) => lanes,
                    None => {
                        let found = prefabs.get(*model).map(junction_lanes).unwrap_or_default();
                        movements.entry(*model).or_insert(found)
                    }
                };
                let count = ends.len();
                if count == 0 {
                    continue;
                }
                let scale_kind = scale_kind_of(
                    ends.first().and_then(|uid| map.nodes.get(uid)),
                    definitions.slow_time_prefabs.contains(model),
                    uk_enabled,
                );
                let world = |own: usize| geometry::prefab_world_node(own, *origin as usize, count);
                for &(from, to, length) in lanes.iter() {
                    let (Some(&a), Some(&b)) = (ends.get(world(from)), ends.get(world(to))) else { continue };
                    let (Some(a), Some(b)) = (node(a), node(b)) else { continue };
                    ways.push(Way {
                        from: a,
                        to: b,
                        item: item_index,
                        length,
                        class: RoadClass::Local,
                        kind: Kind::Junction,
                        minutes: 0.0,
                        invisible: false,
                        private: false,
                        scale_kind,
                    });
                }
            }
            ItemData::Ferry { port, node: at, .. } => {
                if let Some(at) = node(*at) {
                    ports.entry(*port).or_insert(at);
                }
            }
            _ => {}
        }
    }
    // A port's boarding point is a node of its own, beside the port's roads: joined to the nearest node a
    // road or junction leads to, both ways, so a route can drive on and off.
    let mut on_road = vec![false; nodes.len()];
    for way in &ways {
        on_road[way.from as usize] = true;
        on_road[way.to as usize] = true;
    }
    let mut item = map.items.len() as u32;
    for &port in ports.values() {
        if on_road[port as usize] {
            continue;
        }
        let at = nodes[port as usize];
        let nearest = (0..nodes.len())
            .filter(|&n| on_road[n])
            .map(|n| (n, (nodes[n].x - at.x).hypot(nodes[n].z - at.z)))
            .min_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((road, length)) = nearest.filter(|&(_, length)| length <= PORT_REACH) {
            let port_scale =
                scale_kind_of(map.nodes.get(&at.uid).or_else(|| map.nodes.get(&nodes[road].uid)), false, uk_enabled);
            for (from, to) in [(port, road as u32), (road as u32, port)] {
                ways.push(Way {
                    from,
                    to,
                    item,
                    length,
                    class: RoadClass::Local,
                    kind: Kind::Road,
                    minutes: 0.0,
                    invisible: true,
                    private: false,
                    scale_kind: port_scale,
                });
            }
            item += 1;
        }
    }
    let crossings = ferry_connections(files)?;
    let first_crossing = item;
    for (index, (from, to, minutes)) in crossings.into_iter().enumerate() {
        if let (Some(&a), Some(&b)) = (ports.get(&from), ports.get(&to)) {
            ways.push(Way {
                from: a,
                to: b,
                item: first_crossing + index as u32,
                length: 0.0,
                class: RoadClass::Local,
                kind: Kind::Ferry,
                minutes,
                invisible: false,
                private: false,
                scale_kind: ScaleKind::Normal,
            });
        }
    }
    if stop.is_some_and(|s| s.load(Ordering::Relaxed)) {
        return Ok(None);
    }
    Ok(Some(Graph::new(nodes, ways)))
}

/// The farthest a port's boarding point is joined to a road.
const PORT_REACH: f32 = 1000.0;

/// A junction model's lanes from each of its ends to each (its own node numbers), and their length.
fn junction_lanes(prefab: &crate::prefab::Prefab) -> Vec<(usize, usize, f32)> {
    let count = prefab.nodes.len();
    let mut lanes = Vec::new();
    for from in 0..count {
        for to in 0..count {
            if let Some((_, length)) = prefab.lanes(from, to) {
                lanes.push((from, to, length));
            }
        }
    }
    lanes
}

/// Every crossing the game's files define (`ferry_connection : conn.<from>.<to>`): its ports, and its time.
/// Each ferry crossing the game's definitions name (`conn.<from>.<to>`): its ports and minutes. One defined again (in
/// another file, a mod's) is the later definition, once (it was a ferry way more each time it was: the review of
/// 2026-11-11, minor 15), in the place it first came. A file that can't be read is an error, which names its mod (left
/// out: setup/map.rs).
fn ferry_connections(files: &GameFiles) -> Result<Vec<(u64, u64, f32)>, FileError> {
    let mut crossings: Vec<(u64, u64, f32)> = Vec::new();
    let mut at: HashMap<(u64, u64), usize> = HashMap::new();
    for name in files.list("/def/ferry/connection")? {
        if !name.ends_with(".sii") {
            continue;
        }
        for unit in sii::read_units(files, &format!("/def/ferry/connection/{name}"))? {
            let Some(rest) = unit.name.strip_prefix("conn.") else { continue };
            let Some((from, to)) = rest.split_once('.') else { continue };
            if let (Some(from), Some(to)) = (string_to_token(from), string_to_token(to)) {
                let crossing = (from, to, unit.number("time").unwrap_or(60.0));
                match at.get(&(from, to)) {
                    Some(&known) => crossings[known] = crossing,
                    None => {
                        at.insert((from, to), crossings.len());
                        crossings.push(crossing);
                    }
                }
            }
        }
    }
    Ok(crossings)
}

fn line_length(points: &[[f32; 2]]) -> f32 {
    points.windows(2).map(|pair| (pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1])).sum()
}

impl Graph {
    pub fn write(&self, out: &mut impl Write) -> io::Result<()> {
        out.write_all(MAGIC)?;
        out.write_all(&VERSION.to_le_bytes())?;
        out.write_all(&self.scale.to_le_bytes())?;
        out.write_all(&self.city_scale.to_le_bytes())?;
        out.write_all(&self.uk_scale.to_le_bytes())?;
        out.write_all(&(self.nodes.len() as u32).to_le_bytes())?;
        for node in &self.nodes {
            out.write_all(&node.uid.to_le_bytes())?;
            out.write_all(&node.x.to_le_bytes())?;
            out.write_all(&node.z.to_le_bytes())?;
        }
        out.write_all(&(self.ways.len() as u32).to_le_bytes())?;
        for way in &self.ways {
            for value in [way.from, way.to, way.item] {
                out.write_all(&value.to_le_bytes())?;
            }
            out.write_all(&way.length.to_le_bytes())?;
            out.write_all(&way.minutes.to_le_bytes())?;
            // bits 0..4: kind, bits 4..6: scale_kind, bit 6: private, bit 7: invisible.
            let kind_flags = kind_byte(way.kind)
                | ((way.scale_kind as u8) << 4)
                | (u8::from(way.private) << 6)
                | (u8::from(way.invisible) << 7);
            out.write_all(&[class_byte(way.class), kind_flags])?;
        }
        Ok(())
    }

    pub fn read(input: &mut impl Read) -> io::Result<Self> {
        let bad = |what: &str| io::Error::new(io::ErrorKind::InvalidData, format!("route graph: {what}"));
        let mut magic = [0u8; 4];
        input.read_exact(&mut magic)?;
        let version = read_u32(input)?;
        if &magic != MAGIC || (version != LEGACY_VERSION && version != VERSION) {
            return Err(bad("not one this WestPlay reads"));
        }
        let (scale, city_scale, uk_scale) = if version >= VERSION {
            (read_f32(input)?, read_f32(input)?, read_f32(input)?)
        } else {
            (DEFAULT_SCALE, DEFAULT_CITY_SCALE, UK_SCALE)
        };
        let count = read_u32(input)? as usize;
        let mut nodes = Vec::with_capacity(count.min(1 << 24));
        for _ in 0..count {
            let mut uid = [0u8; 8];
            input.read_exact(&mut uid)?;
            nodes.push(Node { uid: u64::from_le_bytes(uid), x: read_f32(input)?, z: read_f32(input)? });
        }
        let count = read_u32(input)? as usize;
        let mut ways = Vec::with_capacity(count.min(1 << 26));
        for _ in 0..count {
            let (from, to, item) = (read_u32(input)?, read_u32(input)?, read_u32(input)?);
            let (length, minutes) = (read_f32(input)?, read_f32(input)?);
            let mut bytes = [0u8; 2];
            input.read_exact(&mut bytes)?;
            if from as usize >= nodes.len() || to as usize >= nodes.len() {
                return Err(bad("a way to a node it doesn't have"));
            }
            ways.push(Way {
                from,
                to,
                item,
                length,
                minutes,
                class: byte_class(bytes[0]),
                kind: byte_kind(bytes[1] & 0x0f),
                scale_kind: byte_scale_kind((bytes[1] >> 4) & 0x03),
                invisible: bytes[1] & 0x80 != 0,
                private: bytes[1] & 0x40 != 0,
            });
        }
        Ok(Self::new(nodes, ways).with_scales(scale, city_scale, uk_scale))
    }
}

fn read_u32(input: &mut impl Read) -> io::Result<u32> {
    let mut bytes = [0u8; 4];
    input.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_f32(input: &mut impl Read) -> io::Result<f32> {
    Ok(f32::from_bits(read_u32(input)?))
}

fn class_byte(class: RoadClass) -> u8 {
    match class {
        RoadClass::Minor => 0,
        RoadClass::Local => 1,
        RoadClass::Trunk => 2,
        RoadClass::Motorway => 3,
        RoadClass::Rail => 4,
    }
}

fn byte_class(byte: u8) -> RoadClass {
    match byte {
        0 => RoadClass::Minor,
        2 => RoadClass::Trunk,
        3 => RoadClass::Motorway,
        4 => RoadClass::Rail,
        _ => RoadClass::Local,
    }
}

fn kind_byte(kind: Kind) -> u8 {
    match kind {
        Kind::Road => 0,
        Kind::Junction => 1,
        Kind::Ferry => 2,
    }
}

fn byte_kind(byte: u8) -> Kind {
    match byte {
        1 => Kind::Junction,
        2 => Kind::Ferry,
        _ => Kind::Road,
    }
}

fn byte_scale_kind(byte: u8) -> ScaleKind {
    match byte {
        1 => ScaleKind::City,
        2 => ScaleKind::Uk,
        _ => ScaleKind::Normal,
    }
}

/// What a route is planned for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// The quickest, by each road's usual speed.
    Fastest,
    /// The fewest metres.
    Shortest,
    /// Quick, keeping off motorways and expressways where it can.
    SmallRoads,
    /// Another way, as quick as can be on other roads than the routes already offered.
    Other,
}

/// Start origin for path planning, optionally carrying the current road item (to forbid an immediate 180°
/// U-turn on bidirectional segments) and any remaining approach leg from the truck to `node`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StartOrigin {
    pub node: u32,
    pub incoming_item: Option<u32>,
    pub incoming_private: Option<bool>,
    pub approach_phys_m: f32,
    pub approach_phys_s: f32,
    pub approach_game_m: f32,
    pub approach_game_s: f32,
}

impl StartOrigin {
    /// Origin directly at `node` with no directional restriction or approach leg.
    pub fn at_node(node: u32) -> Self {
        Self {
            node,
            incoming_item: None,
            incoming_private: None,
            approach_phys_m: 0.0,
            approach_phys_s: 0.0,
            approach_game_m: 0.0,
            approach_game_s: 0.0,
        }
    }
}

/// Game-scaled and physical distance/time metrics from a [`StartOrigin`] to a target node.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoadDistance {
    pub game_length: f32,
    pub game_seconds: f32,
    pub phys_length: f32,
}

/// A route planned: its ways in order, how long it is (ground metres and game-scaled metres, crossings not counted)
/// and its time (ground seconds and game-clock seconds, crossings included).
#[derive(Clone, Debug, PartialEq)]
pub struct Route {
    pub ways: Vec<u32>,
    pub length: f32,
    pub seconds: f32,
    pub game_length: f32,
    pub game_seconds: f32,
}

/// A road's usual speed, metres a second (on the map's ground: the game's own scale applies to both).
fn speed(way: &Way) -> f32 {
    let kmh = match (way.kind, way.class) {
        (Kind::Junction, _) => 30.0,
        (_, RoadClass::Motorway) => 85.0,
        (_, RoadClass::Trunk) => 75.0,
        (_, RoadClass::Local) => 55.0,
        (_, RoadClass::Minor) => 35.0,
        (_, RoadClass::Rail) => 1.0,
    };
    kmh / 3.6
}

/// The fastest any way is driven: what a route's time can't beat in a straight line.
const TOP_SPEED: f32 = 85.0 / 3.6;

/// A crossing's time on the map's ground (seconds): the game's minutes over the map's scale.
fn crossing_seconds(way: &Way, scale: f32) -> f32 {
    way.minutes * 60.0 / scale
}

fn seconds(way: &Way, scale: f32) -> f32 {
    if way.kind == Kind::Ferry { crossing_seconds(way, scale) } else { way.length / speed(way) }
}

/// How far a route has got, as far as private roads go ([`Way::private`]). Its stage only moves on, so that it can't go
/// through one on its way; a junction's lanes leave it where it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Stage {
    /// Still on the private ground it started on.
    Leaving,
    /// On the open road.
    Open,
    /// On the private ground it ends on.
    Arriving,
}

impl Stage {
    fn index(self) -> usize {
        match self {
            Self::Leaving => 0,
            Self::Open => 1,
            Self::Arriving => 2,
        }
    }

    /// Where taking `way` puts a route at this stage; `None`: it can't.
    fn after(self, way: &Way) -> Option<Self> {
        if way.kind == Kind::Junction {
            return Some(self);
        }
        match (self, way.private) {
            (Self::Leaving, true) => Some(Self::Leaving),
            (Self::Leaving | Self::Open, false) => Some(Self::Open),
            (Self::Open | Self::Arriving, true) => Some(Self::Arriving),
            (Self::Arriving, false) => None,
        }
    }
}

impl Plan {
    const ALL: [Plan; 4] = [Plan::Fastest, Plan::Shortest, Plan::SmallRoads, Plan::Other];

    fn index(self) -> usize {
        match self {
            Plan::Fastest => 0,
            Plan::Shortest => 1,
            Plan::SmallRoads => 2,
            Plan::Other => 3,
        }
    }

    fn cost(self, way: &Way, scale: f32) -> f32 {
        match self {
            Plan::Fastest | Plan::Other => seconds(way, scale),
            Plan::Shortest if way.kind == Kind::Ferry => crossing_seconds(way, scale) * TOP_SPEED,
            Plan::Shortest => way.length,
            Plan::SmallRoads => {
                let keep_off = match way.class {
                    RoadClass::Motorway if way.kind == Kind::Road => 1.8,
                    RoadClass::Trunk if way.kind == Kind::Road => 1.4,
                    _ => 1.0,
                };
                seconds(way, scale) * keep_off
            }
        }
    }

    /// What a road can't cost less than a metre in a straight line: its length (no shorter than the line) at the top
    /// speed.
    fn least_by_road(self) -> f32 {
        match self {
            Plan::Shortest => 1.0,
            Plan::Fastest | Plan::SmallRoads | Plan::Other => 1.0 / TOP_SPEED,
        }
    }
}

impl Graph {
    fn summarize_route(&self, ways: Vec<u32>, start: &StartOrigin) -> Route {
        let length = start.approach_phys_m + ways.iter().map(|&way| self.ways[way as usize].length).sum::<f32>();
        let seconds =
            start.approach_phys_s + ways.iter().map(|&way| seconds(&self.ways[way as usize], self.scale)).sum::<f32>();
        let game_length =
            start.approach_game_m + ways.iter().map(|&way| self.way_game_length(&self.ways[way as usize])).sum::<f32>();
        let game_seconds = start.approach_game_s
            + ways.iter().map(|&way| self.way_game_seconds(&self.ways[way as usize])).sum::<f32>();
        Route { ways, length, seconds, game_length, game_seconds }
    }

    /// The best route from node `from` to node `to` for `plan`, each way's cost multiplied by `penalty`'s
    /// for it (ways a route already takes, to find another).
    pub fn route(&self, from: u32, to: u32, plan: Plan, penalty: &HashMap<u32, f32>) -> Option<Route> {
        self.route_from(StartOrigin::at_node(from), to, plan, penalty)
    }

    /// The best route from [`StartOrigin`] `start` to node `to` for `plan`, honoring `start.incoming_item` so
    /// routes cannot immediately reverse along the bidirectional road segment the truck is on.
    pub fn route_from(&self, start: StartOrigin, to: u32, plan: Plan, penalty: &HashMap<u32, f32>) -> Option<Route> {
        let goal = self.nodes.get(to as usize)?;
        let per_metre = self.least_per_metre(plan);
        let estimate = |node: u32| {
            let at = &self.nodes[node as usize];
            per_metre * (at.x - goal.x).hypot(at.z - goal.z)
        };
        let cost =
            |way: u32| plan.cost(&self.ways[way as usize], self.scale) * penalty.get(&way).copied().unwrap_or(1.0);
        let first = self.stage_for(&start);
        let slots = self.ways.len() * 3;
        let mut best_g = vec![f32::INFINITY; slots];
        let mut prev = vec![u32::MAX; slots];
        let mut queue = BinaryHeap::new();
        for &way in self.leaving(start.node) {
            let w = &self.ways[way as usize];
            if start.incoming_item == Some(w.item) {
                continue;
            }
            let Some(stage) = first.after(w) else { continue };
            let spent = cost(way);
            let slot = (way as usize) * 3 + stage.index();
            if spent < best_g[slot] {
                best_g[slot] = spent;
                prev[slot] = u32::MAX;
                queue.push(Reverse((Order(spent + estimate(w.to)), Order(spent), slot as u32)));
            }
        }
        let mut last = None;
        while let Some(Reverse((_, Order(spent), slot))) = queue.pop() {
            let slot_usize = slot as usize;
            if spent > best_g[slot_usize] {
                continue;
            }
            let way = slot / 3;
            let stage = match slot % 3 {
                0 => Stage::Leaving,
                1 => Stage::Open,
                _ => Stage::Arriving,
            };
            let here = self.ways[way as usize];
            if here.to == to {
                last = Some(slot);
                break;
            }
            for &next in self.leaving(here.to) {
                let then = self.ways[next as usize];
                if then.item == here.item {
                    continue;
                }
                let Some(after) = stage.after(&then) else { continue };
                let total = spent + cost(next);
                let next_slot = (next as usize) * 3 + after.index();
                if total < best_g[next_slot] {
                    best_g[next_slot] = total;
                    prev[next_slot] = slot;
                    queue.push(Reverse((Order(total + estimate(then.to)), Order(total), next_slot as u32)));
                }
            }
        }
        let mut at = last?;
        let mut ways = vec![at / 3];
        while prev[at as usize] != u32::MAX {
            at = prev[at as usize];
            ways.push(at / 3);
        }
        ways.reverse();
        Some(self.summarize_route(ways, &start))
    }

    /// The least `plan` can cost a metre in a straight line between a way's ends: a road's ([`Plan::least_by_road`]),
    /// or less, a crossing's. (A way's cost is no less than this times the straight line between its ends, so the
    /// estimate it makes never says more than a route costs, and grows no faster along it than a route's cost does:
    /// the first way to the goal the search takes is the best.)
    fn least_per_metre(&self, plan: Plan) -> f32 {
        let least = self.least.get_or_init(|| {
            Plan::ALL.map(|plan| {
                self.ways
                    .iter()
                    .filter(|way| way.kind == Kind::Ferry)
                    .filter_map(|way| {
                        let (a, b) = (&self.nodes[way.from as usize], &self.nodes[way.to as usize]);
                        let straight = (a.x - b.x).hypot(a.z - b.z);
                        (straight > 0.0).then(|| plan.cost(way, self.scale) / straight)
                    })
                    .fold(plan.least_by_road(), f32::min)
            })
        });
        least[plan.index()]
    }

    /// Up to `most` routes from `from` to `to` worth offering, the fastest first.
    pub fn routes(&self, from: u32, to: u32, most: usize) -> Vec<(Plan, Route)> {
        self.routes_from(StartOrigin::at_node(from), to, most)
    }

    /// Up to `most` routes from [`StartOrigin`] `start` to `to` worth offering, the fastest first.
    pub fn routes_from(&self, start: StartOrigin, to: u32, most: usize) -> Vec<(Plan, Route)> {
        let none = HashMap::new();
        let mut offered: Vec<(Plan, Route)> = Vec::new();
        let Some(fastest) = self.route_from(start, to, Plan::Fastest, &none) else { return offered };
        offered.push((Plan::Fastest, fastest));
        for plan in [Plan::Shortest, Plan::SmallRoads] {
            if offered.len() >= most {
                break;
            }
            if let Some(route) = self.route_from(start, to, plan, &none)
                && offered.iter().all(|(_, known)| self.shared(&route, known) < SAME)
            {
                offered.push((plan, route));
            }
        }
        // Others: each round, the roads of every route offered dearer, the fastest found again.
        let mut penalty: HashMap<u32, f32> = HashMap::new();
        for _ in 0..3 {
            if offered.len() >= most {
                break;
            }
            for (_, route) in &offered {
                for &way in &route.ways {
                    *penalty.entry(way).or_insert(1.0) *= DEARER;
                }
            }
            let Some(route) =
                self.route_from(start, to, Plan::Fastest, &penalty).map(|route| self.straightened_from(route, &start))
            else {
                break;
            };
            let quickest = offered[0].1.seconds;
            if route.seconds <= quickest * LONGEST && offered.iter().all(|(_, known)| self.shared(&route, known) < SAME)
            {
                offered.push((Plan::Other, route));
            }
        }
        offered
    }

    #[cfg(test)]
    fn straightened(&self, route: Route) -> Route {
        self.straightened_from(route, &StartOrigin::at_node(0))
    }

    /// Another route, found with the offered routes' roads made dearer, can leave a motorway only to come back
    /// onto it a little further on: it dodged a dearer piece of motorway, it didn't go another way (owner
    /// 2026-10-21: off at an interchange west of Frankfurt, over the roads beside it and back on, where the
    /// motorway goes straight through). Each stretch off a motorway that comes back onto one within
    /// [`HOP_WITHIN`] is planned again at the roads' own costs, and the quicker way kept.
    fn straightened_from(&self, route: Route, start_origin: &StartOrigin) -> Route {
        let none = HashMap::new();
        let motorway = |way: u32| {
            let way = &self.ways[way as usize];
            way.kind == Kind::Road && way.class == RoadClass::Motorway
        };
        let took = &route.ways;
        let mut ways = Vec::with_capacity(took.len());
        let mut at = 0;
        while at < took.len() {
            ways.push(took[at]);
            let hop = (motorway(took[at]) && took.get(at + 1).is_some_and(|&next| !motorway(next)))
                .then(|| (at + 1..took.len()).find(|&back| motorway(took[back])))
                .flatten();
            let Some(back) = hop else {
                at += 1;
                continue;
            };
            let (left, back_on) = (self.ways[took[at] as usize], self.ways[took[back] as usize]);
            let (start, end) = (&self.nodes[left.to as usize], &self.nodes[back_on.from as usize]);
            let off = &took[at + 1..back];
            let off_seconds: f32 = off.iter().map(|&way| seconds(&self.ways[way as usize], self.scale)).sum();
            // Planned again: kept if quicker, and if it neither turns back along the motorway it left nor
            // comes onto the one it joins from ahead.
            let again = ((start.x - end.x).hypot(start.z - end.z) <= HOP_WITHIN)
                .then(|| self.route(left.to, back_on.from, Plan::Fastest, &none))
                .flatten()
                .filter(|again| {
                    again.seconds < off_seconds
                        && self.ways[again.ways[0] as usize].item != left.item
                        && self.ways[again.ways[again.ways.len() - 1] as usize].item != back_on.item
                });
            ways.extend_from_slice(again.as_ref().map_or(off, |again| &again.ways));
            at = back;
        }
        self.summarize_route(ways, start_origin)
    }

    /// How much of `a`'s length `b` shares (0 to 1).
    fn shared(&self, a: &Route, b: &Route) -> f32 {
        let theirs: std::collections::HashSet<u32> = b.ways.iter().map(|&way| self.ways[way as usize].item).collect();
        let total: f32 = a.ways.iter().map(|&way| self.ways[way as usize].length).sum();
        if total <= 0.0 {
            return 1.0;
        }
        let common: f32 = a
            .ways
            .iter()
            .filter(|&&way| theirs.contains(&self.ways[way as usize].item))
            .map(|&way| self.ways[way as usize].length)
            .sum();
        common / total
    }
}

impl Graph {
    /// Where a route from `node` starts: on the open road if a road that's open is on it, else on private ground.
    fn stage_at(&self, node: u32) -> Stage {
        let open = |&way: &u32| {
            let way = &self.ways[way as usize];
            way.kind != Kind::Junction && !way.private
        };
        if self.leaving(node).iter().chain(self.arriving(node)).any(open) { Stage::Open } else { Stage::Leaving }
    }

    fn stage_for(&self, start: &StartOrigin) -> Stage {
        match start.incoming_private {
            Some(true) => Stage::Leaving,
            Some(false) => Stage::Open,
            None => self.stage_at(start.node),
        }
    }

    /// The fastest time (seconds) from node `from` to every node within `limit` seconds, or, with
    /// `backwards`, from every node within `limit` to `from`. By node (a quick estimate: U-turns on a road
    /// aren't ruled out as [`Graph::route`] rules them out).
    pub fn times(&self, from: u32, limit: f32, backwards: bool) -> HashMap<u32, f32> {
        // A route read backwards goes the same way through its stages: private ground, the open road, private ground.
        let first = self.stage_at(from);
        let mut best: HashMap<(u32, Stage), f32> = HashMap::from([((from, first), 0.0)]);
        let mut queue = BinaryHeap::from([Reverse((Order(0.0), from, first))]);
        while let Some(Reverse((Order(spent), node, stage))) = queue.pop() {
            if best.get(&(node, stage)).is_some_and(|&known| spent > known) {
                continue;
            }
            let ways = if backwards { self.arriving(node) } else { self.leaving(node) };
            for &way in ways {
                let way = self.ways[way as usize];
                let Some(after) = stage.after(&way) else { continue };
                let next = if backwards { way.from } else { way.to };
                let total = spent + seconds(&way, self.scale);
                if total <= limit && best.get(&(next, after)).is_none_or(|&known| total < known) {
                    best.insert((next, after), total);
                    queue.push(Reverse((Order(total), next, after)));
                }
            }
        }
        let mut nearest: HashMap<u32, f32> = HashMap::with_capacity(best.len());
        for ((node, _), time) in best {
            let known = nearest.entry(node).or_insert(time);
            *known = known.min(time);
        }
        nearest
    }

    /// For each node in `targets`, computes the fastest-path road length (ground metres, crossings not counted)
    /// and travel time (ground seconds, crossings included) from `from` in a single way-based Dijkstra pass.
    /// Respects the same turn restrictions (`then.item != here.item`) and private-road [`Stage`] rules as
    /// [`Graph::route`] (`Plan::Fastest`), exiting early once every distinct target has been settled.
    pub fn road_distances(&self, from: u32, targets: &[u32]) -> Vec<Option<(f32, f32)>> {
        self.road_distances_from(StartOrigin::at_node(from), targets)
            .into_iter()
            .map(|entry| entry.map(|d| (d.phys_length, d.game_seconds / self.scale)))
            .collect()
    }

    /// For each node in `targets`, computes per-segment game-scaled length/time and physical length from
    /// [`StartOrigin`] `start` in a single way-based Dijkstra pass, respecting `start.incoming_item` (no immediate
    /// U-turn) and `start.approach_*`.
    pub fn road_distances_from(&self, start: StartOrigin, targets: &[u32]) -> Vec<Option<RoadDistance>> {
        if targets.is_empty() || (start.node as usize) >= self.nodes.len() {
            return vec![None; targets.len()];
        }
        let mut target_slot: HashMap<u32, usize> = HashMap::new();
        let mut unique_results: Vec<Option<RoadDistance>> = Vec::new();
        let mut remaining = 0usize;
        for &target in targets {
            if target == start.node || (target as usize) >= self.nodes.len() {
                continue;
            }
            if let std::collections::hash_map::Entry::Vacant(slot) = target_slot.entry(target) {
                slot.insert(unique_results.len());
                unique_results.push(None);
                remaining += 1;
            }
        }
        if remaining > 0 {
            let first = self.stage_for(&start);
            let mut best_time = vec![f32::INFINITY; self.ways.len() * 3];
            let mut best_phys_len = vec![0.0_f32; self.ways.len() * 3];
            let mut best_game_len = vec![0.0_f32; self.ways.len() * 3];
            let mut best_game_secs = vec![0.0_f32; self.ways.len() * 3];
            let mut queue = BinaryHeap::new();
            for &way in self.leaving(start.node) {
                let w = &self.ways[way as usize];
                if start.incoming_item == Some(w.item) {
                    continue;
                }
                let Some(stage) = first.after(w) else { continue };
                let spent = seconds(w, self.scale);
                let idx = (way as usize) * 3 + stage.index();
                if spent < best_time[idx] {
                    best_time[idx] = spent;
                    best_phys_len[idx] = start.approach_phys_m + w.length;
                    best_game_len[idx] = start.approach_game_m + self.way_game_length(w);
                    best_game_secs[idx] = start.approach_game_s + self.way_game_seconds(w);
                    queue.push(Reverse((Order(spent), way, stage)));
                }
            }
            while let Some(Reverse((Order(spent), way, stage))) = queue.pop() {
                let idx = (way as usize) * 3 + stage.index();
                if spent > best_time[idx] {
                    continue;
                }
                let here = self.ways[way as usize];
                if let Some(&slot) = target_slot.get(&here.to)
                    && unique_results[slot].is_none()
                {
                    unique_results[slot] = Some(RoadDistance {
                        game_length: best_game_len[idx],
                        game_seconds: best_game_secs[idx],
                        phys_length: best_phys_len[idx],
                    });
                    remaining -= 1;
                    if remaining == 0 {
                        break;
                    }
                }
                let phys_len = best_phys_len[idx];
                let game_len = best_game_len[idx];
                let game_secs = best_game_secs[idx];
                for &next in self.leaving(here.to) {
                    let then = self.ways[next as usize];
                    // Never straight back along the way it came, nor back into the junction it left.
                    if then.item == here.item {
                        continue;
                    }
                    let Some(after) = stage.after(&then) else { continue };
                    let total = spent + seconds(&then, self.scale);
                    let next_idx = (next as usize) * 3 + after.index();
                    if total < best_time[next_idx] {
                        best_time[next_idx] = total;
                        best_phys_len[next_idx] = phys_len + then.length;
                        best_game_len[next_idx] = game_len + self.way_game_length(&then);
                        best_game_secs[next_idx] = game_secs + self.way_game_seconds(&then);
                        queue.push(Reverse((Order(total), next, after)));
                    }
                }
            }
        }
        targets
            .iter()
            .map(|&target| {
                if target == start.node {
                    Some(RoadDistance {
                        game_length: start.approach_game_m,
                        game_seconds: start.approach_game_s,
                        phys_length: start.approach_phys_m,
                    })
                } else {
                    target_slot.get(&target).and_then(|&slot| unique_results[slot])
                }
            })
            .collect()
    }

    /// Of `a` and `b`, the two ends of a lane past a place, the one a route from `from` comes to last, so that it passes the
    /// place: the one the way to which goes through the other. `a` if neither's does.
    pub fn further_end(&self, from: u32, a: u32, b: u32) -> u32 {
        let none = HashMap::new();
        let goes_through = |to: u32, other: u32| {
            self.route(from, to, Plan::Fastest, &none)
                .is_some_and(|route| route.ways.iter().any(|&way| self.ways[way as usize].to == other))
        };
        if !goes_through(a, b) && goes_through(b, a) { b } else { a }
    }

    /// A node of each of the map's road networks, the biggest first: `smallest` nodes or more that can all be reached from
    /// each other along open roads. A map can have several: a game's states the player hasn't bought lie between the ones
    /// they have.
    pub fn networks(&self, smallest: usize) -> Vec<u32> {
        // Kosaraju's: the nodes as a search along the ways finishes them, then in reverse order along them backwards.
        let count = self.nodes.len();
        let mut seen = vec![false; count];
        let mut finished = Vec::with_capacity(count);
        for first in 0..count as u32 {
            if std::mem::replace(&mut seen[first as usize], true) {
                continue;
            }
            let mut stack = vec![(first, 0)];
            while let Some((node, next)) = stack.last_mut() {
                let node = *node;
                let Some(&way) = self.leaving(node).get(*next) else {
                    finished.push(node);
                    stack.pop();
                    continue;
                };
                *next += 1;
                let way = &self.ways[way as usize];
                if !way.private && !std::mem::replace(&mut seen[way.to as usize], true) {
                    stack.push((way.to, 0));
                }
            }
        }
        let mut placed = vec![false; count];
        let mut found: Vec<(usize, u32)> = Vec::new();
        for &first in finished.iter().rev() {
            if std::mem::replace(&mut placed[first as usize], true) {
                continue;
            }
            let (mut stack, mut size) = (vec![first], 0);
            while let Some(node) = stack.pop() {
                size += 1;
                for &way in self.arriving(node) {
                    let way = &self.ways[way as usize];
                    if !way.private && !std::mem::replace(&mut placed[way.from as usize], true) {
                        stack.push(way.from);
                    }
                }
            }
            if size >= smallest {
                found.push((size, first));
            }
        }
        found.sort_by_key(|&(size, first)| (std::cmp::Reverse(size), first));
        found.into_iter().map(|(_, node)| node).collect()
    }

    /// The ways arriving at `node`.
    fn arriving(&self, node: u32) -> &[u32] {
        let (start, arriving) = self.arriving.get_or_init(|| {
            let mut start = vec![0u32; self.nodes.len() + 1];
            for way in &self.ways {
                start[way.to as usize + 1] += 1;
            }
            for n in 0..self.nodes.len() {
                start[n + 1] += start[n];
            }
            let mut next = start.clone();
            let mut arriving = vec![0u32; self.ways.len()];
            for (index, way) in self.ways.iter().enumerate() {
                arriving[next[way.to as usize] as usize] = index as u32;
                next[way.to as usize] += 1;
            }
            (start, arriving)
        });
        &arriving[start[node as usize] as usize..start[node as usize + 1] as usize]
    }

    /// How much longer (seconds) going from `from` to `to` takes by way of each of `stops`: there, and on
    /// from there, against straight there (`None`: a stop too far off to be worth it, or not reachable).
    pub fn detours(&self, from: u32, to: u32, stops: &[u32]) -> Vec<Option<f32>> {
        let Some(straight) = self.route(from, to, Plan::Fastest, &HashMap::new()).map(|route| route.seconds) else {
            return vec![None; stops.len()];
        };
        // A stop more than half the trip again out of the way isn't one to offer a time for.
        let limit = straight * 1.5;
        let (out, back) = (self.times(from, limit, false), self.times(to, limit, true));
        stops.iter().map(|stop| Some((out.get(stop)? + back.get(stop)? - straight).max(0.0))).collect()
    }
}

/// Routes sharing more than this of their length are the same route, as offered.
const SAME: f32 = 0.7;
/// How much dearer a road an offered route takes becomes, looking for another.
const DEARER: f32 = 1.4;
/// The longest another route may take, against the fastest.
const LONGEST: f32 = 1.4;
/// How far (metres, straight) another route may leave a motorway and come back onto one and still be planned
/// again for that stretch at the roads' own costs ([`Graph::straightened`]).
const HOP_WITHIN: f32 = 3000.0;

/// An `f32` ordered for the queue (costs are never NaN).
#[derive(Clone, Copy, PartialEq)]
struct Order(f32);

impl Eq for Order {}

impl PartialOrd for Order {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Order {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&other.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A ferry crossing defined twice (a mod's file beside the game's) is one crossing, the later definition's.
    #[test]
    fn a_crossing_defined_twice_is_one() {
        let dir = crate::test_dir::TempDir::new();
        let folder = dir.path.join("def/ferry/connection");
        std::fs::create_dir_all(&folder).unwrap();
        let conn = |time: u32| {
            format!(
                "SiiNunit
{{
ferry_connection : conn.calais.dover
{{
 time: {time}
}}
}}
"
            )
        };
        std::fs::write(folder.join("calais_dover.sii"), conn(90)).unwrap();
        std::fs::write(folder.join("calais_dover_mod.sii"), conn(75)).unwrap();
        std::fs::write(
            folder.join("dover_calais.sii"),
            "SiiNunit
{
ferry_connection : conn.dover.calais
{
}
}
",
        )
        .unwrap();
        let files = GameFiles::new(vec![crate::files::Mount::Folder(dir.path.clone())]);
        let (calais, dover) = (string_to_token("calais").unwrap(), string_to_token("dover").unwrap());
        assert_eq!(ferry_connections(&files).unwrap(), [(calais, dover, 75.0), (dover, calais, 60.0)]);
    }

    fn node(uid: u64, x: f32, z: f32) -> Node {
        Node { uid, x, z }
    }

    fn road(from: u32, to: u32, item: u32, length: f32, class: RoadClass) -> [Way; 2] {
        let way = |from, to| Way {
            from,
            to,
            item,
            length,
            class,
            kind: Kind::Road,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        };
        [way(from, to), way(to, from)]
    }

    fn lane(from: u32, to: u32, item: u32) -> Way {
        Way {
            from,
            to,
            item,
            length: 20.0,
            class: RoadClass::Local,
            kind: Kind::Junction,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        }
    }

    /// A private road, both ways.
    fn private(from: u32, to: u32, item: u32, length: f32) -> [Way; 2] {
        road(from, to, item, length, RoadClass::Minor).map(|way| Way { private: true, ..way })
    }

    /// 0 —motorway (long way round, via 1)— 2, and 0 —local road (straight)— 2.
    fn two_ways() -> Graph {
        let nodes = vec![node(10, 0.0, 0.0), node(11, 5000.0, 4000.0), node(12, 10_000.0, 0.0)];
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 6400.0, RoadClass::Motorway));
        ways.extend(road(1, 2, 1, 6400.0, RoadClass::Motorway));
        ways.extend(road(0, 2, 2, 10_000.0, RoadClass::Local));
        Graph::new(nodes, ways)
    }

    #[test]
    fn plans_by_time_by_length_and_by_small_roads() {
        let graph = two_ways();
        let none = HashMap::new();
        let item = |route: &Route| route.ways.iter().map(|&w| graph.ways[w as usize].item).collect::<Vec<_>>();
        // The motorway: 12.8 km at 85 is quicker than 10 km at 55.
        assert_eq!(item(&graph.route(0, 2, Plan::Fastest, &none).unwrap()), [0, 1]);
        assert_eq!(item(&graph.route(0, 2, Plan::Shortest, &none).unwrap()), [2]);
        assert_eq!(item(&graph.route(0, 2, Plan::SmallRoads, &none).unwrap()), [2]);
        // Offered: the fastest first, then the other (shortest and small roads are one route).
        let offered = graph.routes(0, 2, 3);
        assert_eq!(offered.iter().map(|(plan, _)| *plan).collect::<Vec<_>>(), [Plan::Fastest, Plan::Shortest]);
    }

    #[test]
    fn another_route_never_leaves_a_motorway_only_to_come_back_onto_it() {
        // A motorway 5 → 0 → 1 → 2 → 6 (500 m pieces); beside its middle kilometre, an exit at 0 onto a local
        // road 3—4 (700 m) and back on at 2: slower than the motorway (51 s against 42 s), quicker than it made
        // dearer for another route (59 s).
        let nodes = vec![
            node(10, 0.0, 0.0),
            node(11, 500.0, 0.0),
            node(12, 1000.0, 0.0),
            node(13, 100.0, 300.0),
            node(14, 900.0, 300.0),
            node(15, -500.0, 0.0),
            node(16, 1500.0, 0.0),
        ];
        let mut ways = Vec::new();
        ways.extend(road(5, 0, 5, 500.0, RoadClass::Motorway));
        ways.extend(road(0, 1, 0, 500.0, RoadClass::Motorway));
        ways.extend(road(1, 2, 1, 500.0, RoadClass::Motorway));
        ways.extend(road(2, 6, 6, 500.0, RoadClass::Motorway));
        ways.push(lane(0, 3, 2));
        ways.extend(road(3, 4, 3, 700.0, RoadClass::Local));
        ways.push(lane(4, 2, 4));
        let graph = Graph::new(nodes, ways);
        let item = |route: &Route| route.ways.iter().map(|&w| graph.ways[w as usize].item).collect::<Vec<_>>();
        let fastest = graph.route(5, 6, Plan::Fastest, &HashMap::new()).unwrap();
        assert_eq!(item(&fastest), [5, 0, 1, 6]);
        // The motorway made dearer: the search hops off and back on…
        let dearer = fastest.ways.iter().map(|&way| (way, DEARER)).collect();
        let dodging = graph.route(5, 6, Plan::Fastest, &dearer).unwrap();
        assert_eq!(item(&dodging), [5, 2, 3, 4, 6]);
        // …and straightened, it stays on.
        assert_eq!(graph.straightened(dodging), fastest);
        // So no other route is offered for it.
        assert!(graph.routes(5, 6, 3).iter().all(|(plan, _)| *plan != Plan::Other));
    }

    #[test]
    fn takes_only_the_turns_a_junction_has_lanes_for_and_never_turns_back_on_a_road() {
        // A road 0—1 into a junction at 1 whose only lane goes on to 2; 2—3 a road on. 1—4 is a road the
        // junction has no lane to (a one-way street out of it).
        let nodes = (0..5).map(|n| node(n, n as f32 * 100.0, 0.0)).collect();
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 100.0, RoadClass::Local));
        ways.push(lane(1, 2, 1));
        ways.extend(road(2, 3, 2, 100.0, RoadClass::Local));
        ways.extend(road(1, 4, 3, 50.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        let none = HashMap::new();
        assert!(graph.route(0, 3, Plan::Shortest, &none).is_some());
        // From 3 back to 0 there's no lane through the junction the other way.
        assert!(graph.route(3, 0, Plan::Shortest, &none).is_none());
        // 0 to 4 is straight along at the junction's node: allowed (no junction lane needed between roads).
        assert!(graph.route(0, 4, Plan::Shortest, &none).is_some());
        // Nor can a route turn round on a road to come back: 0 to 1 and back to 0.
        let there_and_back = graph.route(1, 0, Plan::Shortest, &none).unwrap();
        assert_eq!(there_and_back.ways.len(), 1);
    }

    #[test]
    fn a_crossing_is_taken_by_its_time() {
        let nodes = vec![node(1, 0.0, 0.0), node(2, 1000.0, 0.0), node(3, 0.0, 30_000.0), node(4, 1000.0, 30_000.0)];
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 1000.0, RoadClass::Local));
        ways.push(Way {
            from: 1,
            to: 3,
            item: 9,
            length: 0.0,
            class: RoadClass::Local,
            kind: Kind::Ferry,
            minutes: 90.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        });
        ways.extend(road(3, 2, 1, 1000.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        let route = graph.route(0, 2, Plan::Fastest, &HashMap::new()).unwrap();
        assert_eq!(route.ways.len(), 3);
        assert!((route.seconds - (1000.0 / (55.0 / 3.6) * 2.0 + 90.0 * 60.0 / DEFAULT_SCALE)).abs() < 0.1);
        // At ATS's scale, the crossing's minutes are fewer seconds on its ground.
        let ats = Graph::new(graph.nodes.clone(), graph.ways.clone()).with_scale(20.0);
        let route = ats.route(0, 2, Plan::Fastest, &HashMap::new()).unwrap();
        assert!((route.seconds - (1000.0 / (55.0 / 3.6) * 2.0 + 90.0 * 60.0 / 20.0)).abs() < 0.1);
    }

    /// A route by a crossing quicker than any road could cover its straight line is found: the estimate never says a
    /// route costs more than it does (by roads' least alone, the search took the long way round first and ended there).
    #[test]
    fn a_fast_crossing_is_taken_over_the_long_way_round() {
        // From S to G, 20 km east: 20 km of motorway straight there (847 s); or 5 km west by road to a port P (327 s),
        // a ferry 24 km east to Q in 10 minutes (32 s at 19), 1 km on to G (65 s): 424 s. By roads' least alone, P's
        // estimate (25 km at the top speed, 1059 s) put the ferry's way behind the motorway, and the search ended at G
        // by the motorway first.
        let nodes = vec![node(1, 0.0, 0.0), node(2, 20_000.0, 0.0), node(3, -5_000.0, 0.0), node(4, 19_000.0, 0.0)];
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 20_000.0, RoadClass::Motorway));
        ways.extend(road(0, 2, 1, 5_000.0, RoadClass::Local));
        ways.push(Way {
            from: 2,
            to: 3,
            item: 9,
            length: 0.0,
            class: RoadClass::Local,
            kind: Kind::Ferry,
            minutes: 10.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        });
        ways.extend(road(3, 1, 2, 1_000.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        let route = graph.route(0, 1, Plan::Fastest, &HashMap::new()).unwrap();
        let through: Vec<u32> = route.ways.iter().map(|&way| graph.ways[way as usize].item).collect();
        assert_eq!(through, [1, 9, 2], "by the ferry");
        let expected = 5_000.0 / (55.0 / 3.6) + 600.0 / DEFAULT_SCALE + 1_000.0 / (55.0 / 3.6);
        assert!((route.seconds - expected).abs() < 0.1, "{}", route.seconds);
    }

    #[test]
    fn a_stop_beside_the_way_adds_little_one_off_it_more() {
        // A road 0 → 1 → 2 east, 1 km each, and a side road 1 → 3 (2 km off and back).
        let nodes = vec![node(1, 0.0, 0.0), node(2, 1000.0, 0.0), node(3, 2000.0, 0.0), node(4, 1000.0, 2000.0)];
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 1000.0, RoadClass::Local));
        ways.extend(road(1, 2, 1, 1000.0, RoadClass::Local));
        ways.extend(road(1, 3, 2, 2000.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        let detours = graph.detours(0, 2, &[1, 3]);
        assert_eq!(detours[0], Some(0.0));
        // There and back: 4 km more at 55 km/h.
        assert!((detours[1].unwrap() - 4000.0 / (55.0 / 3.6)).abs() < 0.5);
    }

    /// An open road 0 — 1 — 2 — 3 (1 km each), a private road 1 — 4 — 2 that cuts it short (100 m each), the yard 5 down a
    /// private road off it, and the yard 6 down a private road off 3.
    fn private_ground() -> Graph {
        let nodes = vec![
            node(10, 0.0, 0.0),
            node(11, 1000.0, 0.0),
            node(12, 1200.0, 0.0),
            node(13, 2200.0, 0.0),
            node(14, 1100.0, 50.0),
            node(15, 1100.0, 150.0),
            node(16, 2200.0, 100.0),
        ];
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 1000.0, RoadClass::Local));
        ways.extend(road(1, 2, 1, 1000.0, RoadClass::Local));
        ways.extend(road(2, 3, 2, 1000.0, RoadClass::Local));
        ways.extend(private(1, 4, 3, 100.0));
        ways.extend(private(4, 2, 4, 100.0));
        ways.extend(private(4, 5, 5, 100.0));
        ways.extend(private(3, 6, 6, 100.0));
        Graph::new(nodes, ways)
    }

    #[test]
    fn a_route_goes_into_private_roads_and_out_of_them_and_never_through_them() {
        let graph = private_ground();
        let none = HashMap::new();
        let item = |from, to| {
            let route = graph.route(from, to, Plan::Shortest, &none).unwrap();
            route.ways.iter().map(|&w| graph.ways[w as usize].item).collect::<Vec<_>>()
        };
        // On its way: the open road, the longer way, though the private one is there.
        assert_eq!(item(0, 3), [0, 1, 2]);
        // To what's on one, and from it, as near as the open road gets.
        assert_eq!(item(0, 5), [0, 3, 5]);
        assert_eq!(item(5, 0), [5, 3, 0]);
        // From one to another, over the open road.
        assert_eq!(item(5, 6), [5, 4, 2, 6]);
        // And what only a private road goes through to: from 6, by way of 3 and the open road.
        assert_eq!(item(6, 4), [6, 2, 4]);
    }

    #[test]
    fn times_keep_off_private_roads_on_the_way_too() {
        let graph = private_ground();
        let seconds = |metres: f32, kmh: f32| metres / (kmh / 3.6);
        let out = graph.times(0, f32::MAX, false);
        assert!((out[&3] - seconds(3000.0, 55.0)).abs() < 0.1, "{}", out[&3]);
        assert!((out[&6] - seconds(3000.0, 55.0) - seconds(100.0, 35.0)).abs() < 0.1, "{}", out[&6]);
        // Backwards: from everywhere to the yard, out of its private road and along the open one.
        let back = graph.times(5, f32::MAX, true);
        assert!((back[&0] - seconds(1000.0, 55.0) - seconds(200.0, 35.0)).abs() < 0.1, "{}", back[&0]);
    }

    #[test]
    fn of_a_lanes_two_ends_a_route_goes_to_the_one_it_comes_to_last() {
        // A road west to east, 0 — 1 — 2 — 3, with a place beside 1 — 2.
        let nodes = (0..4).map(|n| node(n, n as f32 * 100.0, 0.0)).collect();
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 100.0, RoadClass::Local));
        ways.extend(road(1, 2, 1, 100.0, RoadClass::Local));
        ways.extend(road(2, 3, 2, 100.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        assert_eq!(graph.further_end(0, 1, 2), 2);
        assert_eq!(graph.further_end(0, 2, 1), 2);
        assert_eq!(graph.further_end(3, 2, 1), 1);
        // One way only: 0 → 1 → 2 by a junction's lanes, and the end it can't come to last stays out.
        let nodes = (0..3).map(|n| node(n, n as f32 * 100.0, 0.0)).collect();
        let graph = Graph::new(nodes, vec![lane(0, 1, 0), lane(1, 2, 1)]);
        assert_eq!(graph.further_end(0, 2, 1), 2);
        assert_eq!(graph.further_end(0, 1, 2), 2);
    }

    #[test]
    fn the_networks_are_the_nodes_that_reach_each_other_the_biggest_first() {
        // A road 0 — 1, its ways there and back, cut off from 2 → 3 → 4 → 2 round a roundabout's one way, and the
        // private road off it to 5 — 6 — 7 doesn't count.
        let nodes = (0..8).map(|n| node(n, n as f32 * 100.0, 0.0)).collect();
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 100.0, RoadClass::Local));
        ways.push(lane(2, 3, 1));
        ways.push(lane(3, 4, 2));
        ways.push(lane(4, 2, 3));
        ways.extend(private(4, 5, 4, 100.0));
        ways.extend(road(5, 6, 5, 100.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        let networks = graph.networks(2);
        assert_eq!(networks.len(), 3);
        assert!(matches!(networks[0], 2..=4));
        assert_eq!(graph.networks(3), networks[..1]);
    }

    #[test]
    fn its_file_reads_back_the_same() {
        let graph = two_ways();
        let mut bytes = Vec::new();
        graph.write(&mut bytes).unwrap();
        let read = Graph::read(&mut bytes.as_slice()).unwrap();
        assert_eq!(read.nodes, graph.nodes);
        assert_eq!(read.ways, graph.ways);
        assert_eq!(read.node(12), Some(2));
        assert!(Graph::read(&mut &b"WPRG\x09\x00\x00\x00"[..]).is_err());
        // An invisible road and a private one read back as such; a graph written before the marks reads as all open.
        let mut hidden = two_ways();
        hidden.ways[0].invisible = true;
        hidden.ways[1].private = true;
        let mut bytes = Vec::new();
        hidden.write(&mut bytes).unwrap();
        assert_eq!(Graph::read(&mut bytes.as_slice()).unwrap().ways, hidden.ways);
    }

    #[test]
    fn a_waypoint_goes_only_on_road_pieces() {
        // West to east: road 0-1, road 1-2, a junction's lanes 2 → 3 (in) and 4 → 5 (out of another), road
        // 5-6, road 6-7, an invisible road 7-8, road 8-9.
        let nodes = (0..13).map(|n| node(100 + n, n as f32 * 100.0, 0.0)).collect();
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 100.0, RoadClass::Local));
        ways.extend(road(1, 2, 1, 100.0, RoadClass::Local));
        ways.push(lane(2, 3, 2));
        ways.push(lane(4, 5, 3));
        ways.extend(road(5, 6, 4, 100.0, RoadClass::Local));
        ways.extend(road(6, 7, 5, 100.0, RoadClass::Local));
        let mut invisible = road(7, 8, 6, 100.0, RoadClass::Minor);
        for way in &mut invisible {
            way.invisible = true;
        }
        ways.extend(invisible);
        ways.extend(road(8, 9, 7, 100.0, RoadClass::Local));
        ways.extend(private(9, 10, 8, 100.0));
        ways.extend(road(10, 11, 9, 100.0, RoadClass::Local));
        ways.extend(road(11, 12, 10, 100.0, RoadClass::Local));
        let graph = Graph::new(nodes, ways);
        // Beside a private road: no.
        assert!(!graph.road_piece(9) && !graph.road_piece(10) && graph.road_piece(11));
        // Between two roads: yes.
        assert!(graph.road_piece(1) && graph.road_piece(6));
        // A junction's way in (a lane leaves it), and its way out (a lane arrives, only the road leaves): no.
        assert!(!graph.road_piece(2) && !graph.road_piece(5));
        // Beside an invisible road, either side: no; inside a junction: no.
        assert!(!graph.road_piece(7) && !graph.road_piece(8));
        assert!(!graph.road_piece(3));
    }

    #[test]
    fn road_distances_matches_fastest_route_through_one_way_detour_and_private_stages() {
        // Node 0 -> 1 -> 2 -> 3 is a 3,000 m one-way ring road; node 3 sits only 200 m straight-line from 0,
        // and a private road shortcut 0 - 4 - 3 cannot be driven through (Leaving -> Arriving without Open,
        // or Open -> Arriving -> Open forbidden). Node 5 is disconnected.
        let nodes = vec![
            node(10, 0.0, 0.0),
            node(11, -1000.0, 0.0),
            node(12, 0.0, -1000.0),
            node(13, 200.0, 0.0),
            node(14, 100.0, 0.0),
            node(15, 5000.0, 0.0),
        ];
        let mut ways = Vec::new();
        // One-way junction lanes forcing a long loop 0 -> 1 -> 2 -> 3 (1000 + 1500 + 1200 = 3700 m).
        ways.push(Way {
            from: 0,
            to: 1,
            item: 0,
            length: 1000.0,
            class: RoadClass::Motorway,
            kind: Kind::Junction,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        });
        ways.push(Way {
            from: 1,
            to: 2,
            item: 1,
            length: 1500.0,
            class: RoadClass::Motorway,
            kind: Kind::Junction,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        });
        ways.push(Way {
            from: 2,
            to: 3,
            item: 2,
            length: 1200.0,
            class: RoadClass::Motorway,
            kind: Kind::Junction,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        });
        // Open road stub leaving 0 so `stage_at(0)` is `Stage::Open`.
        ways.extend(road(0, 1, 3, 2000.0, RoadClass::Local));
        // Private shortcut 0 - 4 - 3: entering 4 moves to Arriving, then open road 4 -> 3 is blocked!
        ways.extend(private(0, 4, 4, 100.0));
        ways.extend(road(4, 3, 5, 100.0, RoadClass::Local));

        let graph = Graph::new(nodes, ways);
        let none = HashMap::new();
        let expected_3 = graph.route(0, 3, Plan::Fastest, &none).unwrap();
        let expected_4 = graph.route(0, 4, Plan::Fastest, &none).unwrap();

        // Batch query includes self (0), looped target (3), private dead-end (4), duplicate (3), unreachable (5).
        let batch = graph.road_distances(0, &[0, 3, 4, 3, 5]);
        assert_eq!(batch[0], Some((0.0, 0.0)));
        let (len3, sec3) = batch[1].expect("node 3 reachable via loop");
        assert!((len3 - expected_3.length).abs() < 1e-3, "{len3} vs {}", expected_3.length);
        assert!((sec3 - expected_3.seconds).abs() < 1e-3, "{sec3} vs {}", expected_3.seconds);
        assert_eq!(batch[3], batch[1]);
        let (len4, sec4) = batch[2].expect("private destination 4 reachable");
        assert!((len4 - expected_4.length).abs() < 1e-3);
        assert!((sec4 - expected_4.seconds).abs() < 1e-3);
        assert_eq!(batch[4], None);
    }

    #[test]
    fn scales_mixed_segments_and_prevents_immediate_u_turn() {
        // Bidirectional road 0 <-> 1 (item 0, 100 m, Normal 19x) -> 1 -> 2 (item 1, 500 m, City 3x).
        // Also 0 -> 3 (item 2, 200 m, Uk 15x) reachable only by going backward from 1 -> 0 -> 3,
        // or via a roundabout loop 1 -> 4 -> 0 -> 3 when immediate U-turn on item 0 is disallowed.
        let nodes = vec![
            node(10, 0.0, 0.0),
            node(11, 100.0, 0.0),
            node(12, 600.0, 0.0),
            node(13, -200.0, 0.0),
            node(14, 50.0, 100.0),
        ];
        let mut ways = Vec::new();
        ways.extend(road(0, 1, 0, 100.0, RoadClass::Motorway));
        let mut city_road = road(1, 2, 1, 500.0, RoadClass::Local);
        for w in &mut city_road {
            w.scale_kind = ScaleKind::City;
        }
        ways.extend(city_road);
        let mut uk_road = road(0, 3, 2, 200.0, RoadClass::Local);
        for w in &mut uk_road {
            w.scale_kind = ScaleKind::Uk;
        }
        ways.extend(uk_road);
        // Roundabout path 1 -> 4 -> 0 (item 3 & 4, 150 m + 150 m, Normal).
        ways.push(lane(1, 4, 3));
        ways.push(lane(4, 0, 4));
        let graph = Graph::new(nodes, ways).with_scales(19.0, 3.0, 15.0);

        // Truck on item 0 facing east toward node 1, with 40 m remaining on item 0 (40 * 19 = 760 m game).
        let speed0 = Graph::way_speed(&graph.ways[0]);
        let start = StartOrigin {
            node: 1,
            incoming_item: Some(0),
            incoming_private: Some(false),
            approach_phys_m: 40.0,
            approach_phys_s: 40.0 / speed0,
            approach_game_m: 40.0 * 19.0,
            approach_game_s: (40.0 / speed0) * 19.0,
        };
        let res = graph.road_distances_from(start, &[1, 2, 3]);
        // Node 1 itself gets the approach leg.
        let d1 = res[0].unwrap();
        assert!((d1.phys_length - 40.0).abs() < 1e-3);
        assert!((d1.game_length - 760.0).abs() < 1e-3);

        // Node 2: 40m * 19 + 500m * 3 = 760 + 1500 = 2260 m game; phys = 540 m.
        let d2 = res[1].unwrap();
        assert!((d2.phys_length - 540.0).abs() < 1e-3);
        assert!((d2.game_length - 2260.0).abs() < 1e-3);

        // Node 3: cannot reverse 1 -> 0 on item 0; must loop 1 -> 4 -> 0 -> 3 (40m + 20m + 20m + 200m).
        let d3 = res[2].unwrap();
        assert!((d3.phys_length - 280.0).abs() < 1e-3);
        let expected_game_3 = 40.0 * 19.0 + 40.0 * 19.0 + 200.0 * 15.0;
        assert!((d3.game_length - expected_game_3).abs() < 1e-3);

        // Round-trip v2 preserves ScaleKind and scales, and v1 bytes read cleanly as Normal.
        let mut v2_bytes = Vec::new();
        graph.write(&mut v2_bytes).unwrap();
        let read_v2 = Graph::read(&mut v2_bytes.as_slice()).unwrap();
        assert_eq!(read_v2.scales(), (19.0, 3.0, 15.0));
        assert_eq!(read_v2.ways, graph.ways);

        let mut v1_bytes = Vec::new();
        v1_bytes.extend_from_slice(MAGIC);
        v1_bytes.extend_from_slice(&1u32.to_le_bytes());
        v1_bytes.extend_from_slice(&2u32.to_le_bytes());
        for n in &graph.nodes[..2] {
            v1_bytes.extend_from_slice(&n.uid.to_le_bytes());
            v1_bytes.extend_from_slice(&n.x.to_le_bytes());
            v1_bytes.extend_from_slice(&n.z.to_le_bytes());
        }
        v1_bytes.extend_from_slice(&1u32.to_le_bytes());
        v1_bytes.extend_from_slice(&0u32.to_le_bytes());
        v1_bytes.extend_from_slice(&1u32.to_le_bytes());
        v1_bytes.extend_from_slice(&0u32.to_le_bytes());
        v1_bytes.extend_from_slice(&100.0f32.to_le_bytes());
        v1_bytes.extend_from_slice(&0.0f32.to_le_bytes());
        v1_bytes.extend_from_slice(&[class_byte(RoadClass::Local), kind_byte(Kind::Road)]);
        let read_v1 = Graph::read(&mut v1_bytes.as_slice()).unwrap();
        assert_eq!(read_v1.ways[0].scale_kind, ScaleKind::Normal);
    }

    #[test]
    fn scale_kind_matches_game_flags_and_slow_time() {
        let node_with = |flags| crate::sector::Node {
            uid: 1,
            position: [0.0; 3],
            rotation: [1.0, 0.0, 0.0, 0.0],
            backward_item: 0,
            forward_item: 0,
            flags,
        };
        assert_eq!(scale_kind_of(Some(&node_with(1 << 25)), false, true), ScaleKind::City);
        assert_eq!(scale_kind_of(Some(&node_with(0)), true, true), ScaleKind::City);
        assert_eq!(scale_kind_of(Some(&node_with(u32::from(UK_COUNTRY_ID) << 8)), false, true), ScaleKind::Uk);
        assert_eq!(scale_kind_of(Some(&node_with(u32::from(UK_COUNTRY_ID) << 8)), false, false), ScaleKind::Normal);
        assert_eq!(scale_kind_of(Some(&node_with(6 << 8)), false, true), ScaleKind::Normal);
    }

    #[test]
    fn nearest_spatial_grid_matches_linear_scan_across_interior_edges_and_far_queries() {
        let mut nodes = Vec::new();
        let mut ways = Vec::new();
        // Create 200 scattered active nodes plus 20 dead-end nodes with no leaving ways.
        let mut seed = 0x1234_5678_9abc_def0u64;
        let mut next_f = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (((seed >> 33) as f32) / (u32::MAX as f32 / 2.0) - 1.0) * 50_000.0
        };
        for i in 0..220u32 {
            nodes.push(Node { uid: u64::from(i + 1), x: next_f(), z: next_f() });
        }
        for i in 0..200u32 {
            let to = (i + 1) % 200;
            ways.push(Way {
                from: i,
                to,
                item: i,
                length: 100.0,
                class: RoadClass::Local,
                kind: Kind::Road,
                minutes: 0.0,
                invisible: false,
                private: false,
                scale_kind: ScaleKind::Normal,
            });
        }
        let graph = Graph::new(nodes, ways);
        let linear_nearest = |x: f32, z: f32| {
            (0..graph.nodes.len())
                .filter(|&n| graph.start[n + 1] > graph.start[n])
                .min_by(|&a, &b| {
                    let d = |n: usize| (graph.nodes[n].x - x).powi(2) + (graph.nodes[n].z - z).powi(2);
                    d(a).total_cmp(&d(b))
                })
                .map(|n| n as u32)
        };
        for (qx, qz) in
            [(0.0, 0.0), (12_345.0, -23_456.0), (-49_999.0, 49_999.0), (60_000.0, 0.0), (250_000.0, -300_000.0)]
        {
            assert_eq!(graph.nearest(qx, qz), linear_nearest(qx, qz), "query ({qx}, {qz})");
        }
        for i in 0..50 {
            let (qx, qz) = (next_f(), next_f());
            assert_eq!(graph.nearest(qx, qz), linear_nearest(qx, qz), "random #{i} ({qx}, {qz})");
        }
    }

    #[test]
    fn route_from_handles_repeated_relaxations_and_finds_optimal_path() {
        // Construct a ladder where an expensive direct edge enters the heap first, then a multi-hop
        // motorway shortcut relaxes the shared node's outgoing way multiple times.
        let nodes = vec![
            Node { uid: 1, x: 0.0, z: 0.0 },
            Node { uid: 2, x: 100.0, z: 0.0 },
            Node { uid: 3, x: 200.0, z: 0.0 },
            Node { uid: 4, x: 300.0, z: 0.0 },
            Node { uid: 5, x: 400.0, z: 0.0 },
        ];
        let mk_way = |from, to, item, length, class| Way {
            from,
            to,
            item,
            length,
            class,
            kind: Kind::Road,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        };
        let ways = vec![
            // Slow direct 0 -> 3 (minor road, 500m)
            mk_way(0, 3, 0, 500.0, RoadClass::Minor),
            // Medium 0 -> 2 -> 3 (local, 200m + 100m)
            mk_way(0, 2, 1, 200.0, RoadClass::Local),
            mk_way(2, 3, 2, 100.0, RoadClass::Local),
            // Fastest 0 -> 1 -> 2 -> 3 -> 4 (motorway, 100m each)
            mk_way(0, 1, 3, 100.0, RoadClass::Motorway),
            mk_way(1, 2, 4, 100.0, RoadClass::Motorway),
            mk_way(2, 3, 5, 100.0, RoadClass::Motorway),
            mk_way(3, 4, 6, 100.0, RoadClass::Motorway),
        ];
        let graph = Graph::new(nodes, ways);
        let route = graph.route(0, 4, Plan::Fastest, &HashMap::new()).unwrap();
        assert_eq!(route.ways, vec![3, 4, 5, 6]);
        assert!((route.length - 400.0).abs() < 1e-3);
    }
}
