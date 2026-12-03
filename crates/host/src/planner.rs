//! WestPlay's own route planner for the page (PLAN.md: Navigation plan, B): the routes to a place, offered
//! before Go (Maps' Directions). Planned on a thread of its own from the shown map's road graph
//! (westplay_mapdata::routing, `route-graph.bin` beside its tiles), read once per map; the page's request
//! `id` comes back with the routes. Each route's map nodes are kept, for handing the one picked to the
//! game's GPS.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, Sender};

use westplay_mapdata::routing::{self, Graph, Kind, Plan, StartOrigin};

use crate::handover::Hold;

/// The most routes offered.
const ROUTES: usize = 3;
/// How far from the truck a route may start (metres): the nearest node ahead of it within this.
const START_WITHIN: f32 = 150.0;
/// How far from a road's line the truck may be and still be on it (metres): a motorway's carriageways and
/// the gap between them.
const ON_ROAD: f32 = 30.0;
/// How far a way the truck is on may turn from its heading: the cosine of 60° (a curve's chord, not a road
/// across it).
const ON_ROAD_TURN: f32 = 0.5;
/// How many places a route is tried from, the likeliest first, before none is found.
const STARTS_TRIED: usize = 4;

/// What the page asked the road-graph planner to compute.
enum AskKind {
    /// Offered routes to `to` (or `also`, if a route comes to that last).
    Routes { to: u64, also: Option<u64> },
    /// Extra seconds to detour via each stop on the way to `to`.
    Detours { to: u64, stops: Vec<u64> },
    /// Chained multi-stop preview route through ordered targets (`(uid, optional [x, z] fallback)`).
    Preview { targets: Vec<(u64, Option<[f32; 2]>)> },
    /// Batch fastest-path road lengths & times from the truck to each target node UID (Freight Market).
    RoadDistances { targets: Vec<u64> },
}

/// A request: where the truck is and faces, the map folder to look up on the worker thread, and what to plan.
struct Ask {
    id: u32,
    map_dir: PathBuf,
    x: f32,
    z: f32,
    /// The way the truck faces, on the ground (x east, z south).
    facing: [f32; 2],
    kind: AskKind,
}

/// Road graph together with precomputed outgoing-edge flags (`has_outgoing[node] == true` iff any way leaves it),
/// avoiding a per-query `HashSet<u32>` rebuild over hundreds of thousands of nodes.
struct LoadedGraph {
    graph: Graph,
    has_outgoing: Vec<bool>,
}

impl LoadedGraph {
    fn from_graph(graph: Graph) -> Self {
        let mut has_outgoing = vec![false; graph.nodes.len()];
        for way in &graph.ways {
            if let Some(slot) = has_outgoing.get_mut(way.from as usize) {
                *slot = true;
            }
        }
        Self { graph, has_outgoing }
    }
}

/// The routes planned for a request, each as its map nodes (in order) and for the page.
pub struct Planned {
    pub id: u32,
    pub routes: Vec<Vec<u64>>,
    /// For each route's nodes, where a waypoint can hold the game to it (handover.rs), and where each is
    /// (metres: x east, z south; for the log).
    pub roads: Vec<Vec<Hold>>,
    pub positions: Vec<Vec<[f32; 2]>>,
    pub message: String,
}

/// How long a loaded road graph stays resident after the last route planning request before freeing its memory.
const IDLE_RELEASE: std::time::Duration = std::time::Duration::from_secs(60);

pub struct Planner {
    asks: Sender<Ask>,
    planned: Receiver<Planned>,
    /// Detours worked out, for the page.
    detoured: Receiver<String>,
    /// Multi-stop overview route preview worked out, for the page.
    previewed: Receiver<String>,
    /// Batch road distances worked out, for the page.
    distances: Receiver<String>,
    /// The last request's routes, by their place in its list: the one picked is handed to the game.
    pub last: Option<Planned>,
}

type GraphManifest = (PathBuf, f32, f32);
type CachedManifest = (Option<std::time::SystemTime>, Option<GraphManifest>);

impl Planner {
    pub fn start() -> Self {
        let (asks, asked) = mpsc::channel::<Ask>();
        let (answer, planned) = mpsc::channel();
        let (detour_answer, detoured) = mpsc::channel();
        let (preview_answer, previewed) = mpsc::channel();
        let (distances_answer, distances) = mpsc::channel();
        std::thread::spawn(move || {
            let mut loaded: Option<(PathBuf, Arc<LoadedGraph>)> = None;
            // Cache `(map_dir -> (manifest_mtime, resolved (graph_path, normal_scale, city_scale)))` on the worker thread so the STA never does disk I/O.
            let mut manifest_cache: std::collections::HashMap<PathBuf, CachedManifest> =
                std::collections::HashMap::new();
            loop {
                let first = if loaded.is_some() {
                    match asked.recv_timeout(IDLE_RELEASE) {
                        Ok(ask) => ask,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            loaded = None;
                            crate::log!("routes: road graph released after idle");
                            continue;
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                } else {
                    match asked.recv() {
                        Ok(ask) => ask,
                        Err(_) => return,
                    }
                };
                // Only the newest of each kind: the page asks again as the player drags or picks another place.
                let (mut routes, mut detours_ask, mut preview_ask, mut distances_ask) = (None, None, None, None);
                for ask in std::iter::once(first).chain(asked.try_iter()) {
                    match ask.kind {
                        AskKind::Routes { .. } => routes = Some(ask),
                        AskKind::Detours { .. } => detours_ask = Some(ask),
                        AskKind::Preview { .. } => preview_ask = Some(ask),
                        AskKind::RoadDistances { .. } => distances_ask = Some(ask),
                    }
                }
                for ask in routes.into_iter().chain(detours_ask).chain(preview_ask).chain(distances_ask) {
                    let mtime = std::fs::metadata(ask.map_dir.join("map.json")).and_then(|m| m.modified()).ok();
                    let resolved = match manifest_cache.get(&ask.map_dir) {
                        Some((cached_mtime, cached)) if *cached_mtime == mtime => cached.clone(),
                        _ => {
                            let found = graph_of(&ask.map_dir);
                            if found.is_none() {
                                crate::log!(
                                    "routes: the map {} has no road graph (built before WestPlay had one)",
                                    ask.map_dir.display()
                                );
                            }
                            manifest_cache.insert(ask.map_dir.clone(), (mtime, found.clone()));
                            found
                        }
                    };
                    if let Some((graph_path, normal_scale, city_scale)) = resolved {
                        if loaded.as_ref().is_none_or(|(path, _)| *path != graph_path) {
                            loaded = read(&graph_path, normal_scale, city_scale)
                                .map(|graph| (graph_path, Arc::new(LoadedGraph::from_graph(graph))));
                        }
                    } else {
                        loaded = None;
                    }
                    let sent = match &ask.kind {
                        AskKind::Detours { to, stops } => {
                            let seconds = loaded
                                .as_ref()
                                .map(|(_, lg)| detours(lg, &ask, *to, stops))
                                .unwrap_or_else(|| vec![None; stops.len()]);
                            let message = serde_json::json!({ "type": "detours", "id": ask.id, "seconds": seconds });
                            detour_answer.send(message.to_string()).is_ok()
                        }
                        AskKind::Preview { targets } => {
                            let message = match &loaded {
                                Some((_, lg)) => plan_preview(lg, &ask, targets),
                                None => preview_message(ask.id, &[], 0.0, 0.0, 0.0, 0.0),
                            };
                            preview_answer.send(message).is_ok()
                        }
                        AskKind::RoadDistances { targets } => {
                            let pairs = loaded
                                .as_ref()
                                .map(|(_, lg)| road_distances(lg, &ask, targets))
                                .unwrap_or_else(|| vec![None; targets.len()]);
                            let message =
                                serde_json::json!({ "type": "roadDistances", "id": ask.id, "distances": pairs });
                            distances_answer.send(message.to_string()).is_ok()
                        }
                        AskKind::Routes { to, also } => {
                            let planned = match &loaded {
                                Some((_, lg)) => plan(lg, &ask, *to, *also),
                                None => Planned {
                                    id: ask.id,
                                    routes: Vec::new(),
                                    roads: Vec::new(),
                                    positions: Vec::new(),
                                    message: routes_message(ask.id, None),
                                },
                            };
                            answer.send(planned).is_ok()
                        }
                    };
                    if !sent {
                        return;
                    }
                }
            }
        });
        Self { asks, planned, detoured, previewed, distances, last: None }
    }

    /// Asks for the routes from the truck (at `x`, `z`, facing `heading`, the game's turns) to the map node
    /// `to` (or `also`, if a route comes to that last), on the map in `maps`/`folder`.
    pub fn ask(
        &self,
        id: u32,
        maps: &Path,
        folder: &str,
        (x, z, heading): (f32, f32, f32),
        to: u64,
        also: Option<u64>,
    ) {
        let turn = heading * std::f32::consts::TAU;
        let facing = [-turn.sin(), -turn.cos()];
        let _ =
            self.asks.send(Ask { id, map_dir: maps.join(folder), x, z, facing, kind: AskKind::Routes { to, also } });
    }

    /// Asks what stopping at each of `stops` (map nodes) on the way from the truck to `to` would add.
    pub fn ask_detours(
        &self,
        id: u32,
        maps: &Path,
        folder: &str,
        (x, z, heading): (f32, f32, f32),
        to: u64,
        stops: Vec<u64>,
    ) {
        let turn = heading * std::f32::consts::TAU;
        let facing = [-turn.sin(), -turn.cos()];
        let _ =
            self.asks.send(Ask { id, map_dir: maps.join(folder), x, z, facing, kind: AskKind::Detours { to, stops } });
    }

    /// Asks for an offline road-graph preview route through ordered `targets` (stops + final destination)
    /// without touching the game's active GPS. Returns `false` if the planner thread has stopped.
    pub fn ask_preview(
        &self,
        id: u32,
        maps: &Path,
        folder: &str,
        (x, z, heading): (f32, f32, f32),
        targets: Vec<(u64, Option<[f32; 2]>)>,
    ) -> bool {
        let turn = heading * std::f32::consts::TAU;
        let facing = [-turn.sin(), -turn.cos()];
        self.asks.send(Ask { id, map_dir: maps.join(folder), x, z, facing, kind: AskKind::Preview { targets } }).is_ok()
    }

    /// Asks for batch fastest-path road lengths & times from the truck to each target node UID.
    /// Returns `false` if the planner thread has stopped.
    pub fn ask_road_distances(
        &self,
        id: u32,
        maps: &Path,
        folder: &str,
        (x, z, heading): (f32, f32, f32),
        targets: Vec<u64>,
    ) -> bool {
        let turn = heading * std::f32::consts::TAU;
        let facing = [-turn.sin(), -turn.cos()];
        self.asks
            .send(Ask { id, map_dir: maps.join(folder), x, z, facing, kind: AskKind::RoadDistances { targets } })
            .is_ok()
    }

    /// Detours worked out since last asked, for the page.
    pub fn detours(&self) -> Option<String> {
        self.detoured.try_iter().last()
    }

    /// Latest multi-stop overview preview worked out, for the page.
    pub fn preview(&self) -> Option<String> {
        self.previewed.try_iter().last()
    }

    /// Latest batch road distances worked out, for the page.
    pub fn road_distances(&self) -> Option<String> {
        self.distances.try_iter().last()
    }

    /// Routes planned since last asked, for the page.
    pub fn answer(&mut self) -> Option<String> {
        let planned = self.planned.try_iter().last()?;
        let message = planned.message.clone();
        self.last = Some(planned);
        Some(message)
    }
}

/// The road graph beside the map in `folder` (the tiles its `map.json` names), and the map's scales
/// (`scale`: intercity scale, `cityScale`: urban/slow-time scale).
fn graph_of(folder: &Path) -> Option<GraphManifest> {
    let manifest: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("map.json")).ok()?).ok()?;
    let path = folder.join(manifest.get("tiles")?.as_str()?).join(routing::FILE);
    let scale = manifest.get("scale").and_then(serde_json::Value::as_f64).map_or(routing::DEFAULT_SCALE, |s| s as f32);
    let city_scale =
        manifest.get("cityScale").and_then(serde_json::Value::as_f64).map_or(routing::DEFAULT_CITY_SCALE, |s| s as f32);
    path.is_file().then_some((path, scale, city_scale))
}

fn read(path: &Path, normal_scale: f32, city_scale: f32) -> Option<Graph> {
    let started = std::time::Instant::now();
    let file = std::fs::File::open(path).ok()?;
    match Graph::read(&mut std::io::BufReader::new(file)) {
        Ok(graph) => {
            crate::log!("routes: road graph read in {:.1?}: {} nodes", started.elapsed(), graph.nodes.len());
            Some(graph.with_scales(normal_scale, city_scale, routing::UK_SCALE))
        }
        Err(e) => {
            crate::log!("routes: road graph unreadable: {e}");
            None
        }
    }
}

fn without_approach(origin: StartOrigin) -> StartOrigin {
    StartOrigin { approach_phys_m: 0.0, approach_phys_s: 0.0, approach_game_m: 0.0, approach_game_s: 0.0, ..origin }
}

fn candidate_starts(loaded: &LoadedGraph, ask: &Ask) -> impl Iterator<Item = StartOrigin> {
    let all = starts(loaded, ask);
    let mut out: Vec<StartOrigin> = all.iter().copied().take(STARTS_TRIED).collect();
    if let Some(fallback) = all.into_iter().skip(STARTS_TRIED).find(|o| o.incoming_item.is_none()) {
        out.push(fallback);
    }
    out.into_iter()
}

fn plan(loaded: &LoadedGraph, ask: &Ask, to_uid: u64, also_uid: Option<u64>) -> Planned {
    let graph = &loaded.graph;
    let empty = |id| Planned {
        id,
        routes: Vec::new(),
        roads: Vec::new(),
        positions: Vec::new(),
        message: routes_message(id, None),
    };
    let Some(to) = graph.node(to_uid) else { return empty(ask.id) };
    let started = std::time::Instant::now();
    // From the likeliest start on: one cut off from the roads (a hidden road over the motorway, owner
    // 2026-10-22: no routes at all) reaches nothing, and the next is tried.
    let also = also_uid.and_then(|also| graph.node(also));
    let offered = candidate_starts(loaded, ask)
        .map(|from| {
            let from = without_approach(from);
            graph.routes_from(from, also.map_or(to, |also| graph.further_end(from.node, to, also)), ROUTES)
        })
        .find(|offered| !offered.is_empty())
        .unwrap_or_default();
    crate::log!("routes: {} planned in {:.1?}", offered.len(), started.elapsed());
    let routes: Vec<Vec<u64>> = offered.iter().map(|(_, route)| nodes_of(graph, route)).collect();
    let hold = |uid: u64| match graph.node(uid) {
        Some(n) if graph.road_piece(n) => Hold::Road,
        _ => Hold::No,
    };
    let roads = routes.iter().map(|nodes| nodes.iter().map(|&uid| hold(uid)).collect()).collect();
    let positions = routes
        .iter()
        .map(|nodes| {
            nodes
                .iter()
                .map(|&uid| {
                    graph.node(uid).map_or([0.0; 2], |n| [graph.nodes[n as usize].x, graph.nodes[n as usize].z])
                })
                .collect()
        })
        .collect();
    let message = routes_message(ask.id, Some((graph, &offered)));
    Planned { id: ask.id, routes, roads, positions, message }
}

/// Plans a chained multi-stop preview route through `targets` in order without modifying the game's GPS.
fn plan_preview(loaded: &LoadedGraph, ask: &Ask, targets: &[(u64, Option<[f32; 2]>)]) -> String {
    let graph = &loaded.graph;
    if targets.is_empty() {
        return preview_message(ask.id, &[], 0.0, 0.0, 0.0, 0.0);
    }
    let resolved: Option<Vec<u32>> = targets
        .iter()
        .map(|&(uid, pos)| {
            (uid != 0).then(|| graph.node(uid)).flatten().or_else(|| pos.and_then(|[x, z]| graph.nearest(x, z)))
        })
        .collect();
    let Some(target_nodes) = resolved else {
        return preview_message(ask.id, &[], 0.0, 0.0, 0.0, 0.0);
    };
    let started = std::time::Instant::now();
    let no_penalty = std::collections::HashMap::new();
    for start in candidate_starts(loaded, ask) {
        let mut cur = without_approach(start);
        let mut line: Vec<[f32; 2]> = Vec::new();
        let mut length = 0.0_f32;
        let mut seconds = 0.0_f32;
        let mut game_length = 0.0_f32;
        let mut game_seconds = 0.0_f32;
        let mut ok = true;
        for &next in &target_nodes {
            if cur.node == next {
                if line.is_empty() {
                    let node = graph.nodes[cur.node as usize];
                    line.push([node.x, node.z]);
                }
                continue;
            }
            let Some(leg) = graph.route_from(cur, next, Plan::Fastest, &no_penalty) else {
                ok = false;
                break;
            };
            length += leg.length;
            seconds += leg.seconds;
            game_length += leg.game_length;
            game_seconds += leg.game_seconds;
            if let Some(&first) = leg.ways.first() {
                let node = graph.nodes[graph.ways[first as usize].from as usize];
                let pt = [node.x, node.z];
                if line.last() != Some(&pt) {
                    line.push(pt);
                }
            }
            for &way in &leg.ways {
                let node = graph.nodes[graph.ways[way as usize].to as usize];
                line.push([node.x, node.z]);
            }
            cur = StartOrigin::at_node(next);
        }
        if ok && line.len() >= 2 {
            crate::log!(
                "routes: preview ({} targets, {} pts) planned in {:.1?}",
                target_nodes.len(),
                line.len(),
                started.elapsed()
            );
            return preview_message(ask.id, &line, length, seconds, game_length, game_seconds);
        }
    }
    preview_message(ask.id, &[], 0.0, 0.0, 0.0, 0.0)
}

fn preview_message(
    id: u32,
    line: &[[f32; 2]],
    length: f32,
    seconds: f32,
    game_length: f32,
    game_seconds: f32,
) -> String {
    serde_json::json!({
        "type": "routePreview",
        "id": id,
        "line": line,
        "length": length,
        "seconds": seconds,
        "gameLength": game_length,
        "gameSeconds": game_seconds,
    })
    .to_string()
}

/// Fastest-path `[game_length_m, game_seconds, phys_length_m]` from the truck to each target UID.
fn road_distances(loaded: &LoadedGraph, ask: &Ask, targets: &[u64]) -> Vec<Option<[f32; 3]>> {
    let graph = &loaded.graph;
    if targets.is_empty() {
        return Vec::new();
    }
    let nodes: Vec<Option<u32>> = targets.iter().map(|&uid| (uid != 0).then(|| graph.node(uid)).flatten()).collect();
    let known: Vec<u32> = nodes.iter().flatten().copied().collect();
    if known.is_empty() {
        return vec![None; targets.len()];
    }
    let started = std::time::Instant::now();
    for start in candidate_starts(loaded, ask) {
        let found = graph.road_distances_from(start, &known);
        let reached = found.iter().filter(|entry| entry.is_some()).count();
        if reached > 0 {
            crate::log!("routes: road distances ({reached}/{} targets) in {:.1?}", targets.len(), started.elapsed());
            let mut iter = found.into_iter();
            return nodes
                .iter()
                .map(|node| {
                    node.and_then(|_| iter.next().flatten().map(|d| [d.game_length, d.game_seconds, d.phys_length]))
                })
                .collect();
        }
    }
    vec![None; targets.len()]
}

/// What stopping at each of `stops` adds to the trip (seconds on the map's ground; `None`: unknown).
fn detours(loaded: &LoadedGraph, ask: &Ask, to_uid: u64, stops: &[u64]) -> Vec<Option<f32>> {
    let graph = &loaded.graph;
    let (Some(from), Some(to)) = (starts(loaded, ask).first().copied(), graph.node(to_uid)) else {
        return vec![None; stops.len()];
    };
    let nodes: Vec<Option<u32>> = stops.iter().map(|&uid| graph.node(uid)).collect();
    let known: Vec<u32> = nodes.iter().flatten().copied().collect();
    let mut found = graph.detours(from.node, to, &known).into_iter();
    nodes.iter().map(|node| node.and_then(|_| found.next().flatten())).collect()
}

/// Where a route may start, the likeliest first: the end of each way the truck is on, going its way, the
/// nearest road first (owner 2026-10-22: the nearest node ahead was a hidden road's over the motorway, 58 m
/// off, the motorway's own 238 m on); then the nodes within reach a way leaves, those ahead of it first,
/// each nearest first; then the nearest.
fn starts(loaded: &LoadedGraph, ask: &Ask) -> Vec<StartOrigin> {
    let graph = &loaded.graph;
    let ahead = |x: f32, z: f32| (x - ask.x) * ask.facing[0] + (z - ask.z) * ask.facing[1] > 0.0;
    let on_road_sq = ON_ROAD * ON_ROAD;
    let mut on: Vec<(StartOrigin, f32)> = graph
        .ways
        .iter()
        .filter(|way| way.kind != Kind::Ferry)
        .filter_map(|way| {
            let (a, b) = (graph.nodes[way.from as usize], graph.nodes[way.to as usize]);
            // Fast AABB pre-filter rejects >99.9% of ways before `hypot`/projection math.
            if ask.x < a.x.min(b.x) - ON_ROAD
                || ask.x > a.x.max(b.x) + ON_ROAD
                || ask.z < a.z.min(b.z) - ON_ROAD
                || ask.z > a.z.max(b.z) + ON_ROAD
            {
                return None;
            }
            if !ahead(b.x, b.z) {
                return None;
            }
            let (dx, dz) = (b.x - a.x, b.z - a.z);
            let len_sq = dx * dx + dz * dz;
            let dot = dx * ask.facing[0] + dz * ask.facing[1];
            // Going the truck's way (within ON_ROAD_TURN of its heading: not a road across it).
            if dot < 0.0 || dot * dot < (ON_ROAD_TURN * ON_ROAD_TURN) * len_sq {
                return None;
            }
            let along = (((ask.x - a.x) * dx + (ask.z - a.z) * dz) / len_sq.max(f32::EPSILON)).clamp(0.0, 1.0);
            let ox = a.x + along * dx - ask.x;
            let oz = a.z + along * dz - ask.z;
            let off_sq = ox * ox + oz * oz;
            if off_sq > on_road_sq {
                return None;
            }
            let rem_phys = if way.length > 0.0 { (1.0 - along) * way.length } else { 0.0 };
            let rem_phys_s = rem_phys / Graph::way_speed(way);
            let w_scale = graph.way_scale(way);
            Some((
                StartOrigin {
                    node: way.to,
                    incoming_item: Some(way.item),
                    incoming_private: Some(way.private),
                    approach_phys_m: rem_phys,
                    approach_phys_s: rem_phys_s,
                    approach_game_m: rem_phys * w_scale,
                    approach_game_s: rem_phys_s * w_scale,
                },
                off_sq.sqrt(),
            ))
        })
        .collect();
    on.sort_by(|a, b| a.1.total_cmp(&b.1));
    // Off every road (a yard, a parking): the nodes near, ahead first, using precomputed `has_outgoing` + AABB filter.
    let start_within_sq = START_WITHIN * START_WITHIN;
    let mut near: Vec<(u32, bool, f32)> = graph
        .nodes
        .iter()
        .enumerate()
        .filter_map(|(idx, node)| {
            if !loaded.has_outgoing[idx] {
                return None;
            }
            let dx = node.x - ask.x;
            if dx.abs() > START_WITHIN {
                return None;
            }
            let dz = node.z - ask.z;
            if dz.abs() > START_WITHIN {
                return None;
            }
            let dist_sq = dx * dx + dz * dz;
            (dist_sq <= start_within_sq).then_some((idx as u32, !ahead(node.x, node.z), dist_sq.sqrt()))
        })
        .collect();
    near.sort_by(|a, b| a.1.cmp(&b.1).then(a.2.total_cmp(&b.2)));
    let mut starts: Vec<StartOrigin> = Vec::new();
    let unrestricted = near
        .into_iter()
        .map(|(n, _, _)| StartOrigin::at_node(n))
        .chain(graph.nearest(ask.x, ask.z).map(StartOrigin::at_node));
    for origin in on.into_iter().map(|(o, _)| o).chain(unrestricted) {
        if !starts.iter().any(|known| known.node == origin.node && known.incoming_item == origin.incoming_item) {
            starts.push(origin);
        }
    }
    starts
}

/// A route's map nodes, in order.
fn nodes_of(graph: &Graph, route: &routing::Route) -> Vec<u64> {
    let mut nodes = Vec::with_capacity(route.ways.len() + 1);
    if let Some(&first) = route.ways.first() {
        nodes.push(graph.nodes[graph.ways[first as usize].from as usize].uid);
    }
    nodes.extend(route.ways.iter().map(|&way| graph.nodes[graph.ways[way as usize].to as usize].uid));
    nodes
}

/// `{"type":"routes","id":3,"routes":[{"plan":"fastest","length":…,"seconds":…,"line":[[x,z],…]}]}` (its
/// line through its nodes, metres; length in metres and time in seconds on the map's ground: the page
/// gives them in the game's scale).
fn routes_message(id: u32, planned: Option<(&Graph, &Vec<(Plan, routing::Route)>)>) -> String {
    let routes: Vec<serde_json::Value> = planned
        .map(|(graph, offered)| {
            offered
                .iter()
                .map(|(plan, route)| {
                    let mut line: Vec<[f32; 2]> = Vec::new();
                    if let Some(&first) = route.ways.first() {
                        let node = graph.nodes[graph.ways[first as usize].from as usize];
                        line.push([node.x, node.z]);
                    }
                    for &way in &route.ways {
                        let node = graph.nodes[graph.ways[way as usize].to as usize];
                        line.push([node.x, node.z]);
                    }
                    serde_json::json!({
                        "plan": plan_name(*plan),
                        "length": route.length,
                        "seconds": route.seconds,
                        "gameLength": route.game_length,
                        "gameSeconds": route.game_seconds,
                        "line": line,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    serde_json::json!({ "type": "routes", "id": id, "routes": routes }).to_string()
}

fn plan_name(plan: Plan) -> &'static str {
    match plan {
        Plan::Fastest => "fastest",
        Plan::Shortest => "shortest",
        Plan::SmallRoads => "smallRoads",
        Plan::Other => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use westplay_mapdata::routing::{Kind, Node, ScaleKind, Way};
    use westplay_mapdata::world::RoadClass;

    #[test]
    fn a_route_starts_ahead_of_the_truck_and_comes_as_its_nodes() {
        // A road west to east: 0 at x=0, 1 at x=100, 2 at x=200. The truck at x=90 facing east.
        let nodes = (0..3).map(|n| Node { uid: 100 + n, x: n as f32 * 100.0, z: 0.0 }).collect();
        let road = |from, to, item| Way {
            from,
            to,
            item,
            length: 100.0,
            class: RoadClass::Local,
            kind: Kind::Road,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        };
        let loaded = LoadedGraph::from_graph(Graph::new(
            nodes,
            vec![road(0, 1, 0), road(1, 0, 0), road(1, 2, 1), road(2, 1, 1)],
        ));
        // East: heading 0.75 turns (0 north, counter-clockwise).
        let turn = 0.75 * std::f32::consts::TAU;
        let ask = Ask {
            id: 1,
            map_dir: PathBuf::new(),
            x: 90.0,
            z: 0.0,
            facing: [-turn.sin(), -turn.cos()],
            kind: AskKind::Routes { to: 102, also: None },
        };
        assert_eq!(starts(&loaded, &ask).first().map(|o| o.node), Some(1));
        let planned = plan(&loaded, &ask, 102, None);
        assert_eq!(planned.routes, vec![vec![101, 102]]);
        let message: serde_json::Value = serde_json::from_str(&planned.message).unwrap();
        assert_eq!(message["routes"][0]["plan"], "fastest");
        assert_eq!(message["routes"][0]["line"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn a_route_starts_on_the_road_the_truck_is_on_not_one_over_it() {
        // A motorway west to east, 0 at x=0 and 1 at x=400; a road over it, north to south, 2 at z=-200 and 3
        // at z=200 (x=50), cut off from it; the destination 4 on the motorway at x=800. The truck at x=10 on
        // the motorway, facing east: the overpass's node 3 (51 m) is nearer than the motorway's 1 (390 m).
        let nodes = vec![
            Node { uid: 100, x: 0.0, z: 0.0 },
            Node { uid: 101, x: 400.0, z: 0.0 },
            Node { uid: 102, x: 50.0, z: -200.0 },
            Node { uid: 103, x: 50.0, z: 50.0 },
            Node { uid: 104, x: 800.0, z: 0.0 },
        ];
        let road = |from, to, item, length| Way {
            from,
            to,
            item,
            length,
            class: RoadClass::Local,
            kind: Kind::Road,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        };
        let ways = vec![
            road(0, 1, 0, 400.0),
            road(1, 0, 0, 400.0),
            road(1, 4, 1, 400.0),
            road(4, 1, 1, 400.0),
            road(2, 3, 2, 250.0),
            road(3, 2, 2, 250.0),
        ];
        let loaded = LoadedGraph::from_graph(Graph::new(nodes, ways));
        let turn = 0.75 * std::f32::consts::TAU;
        let ask = Ask {
            id: 1,
            map_dir: PathBuf::new(),
            x: 10.0,
            z: 0.0,
            facing: [-turn.sin(), -turn.cos()],
            kind: AskKind::Routes { to: 104, also: None },
        };
        assert_eq!(starts(&loaded, &ask).first().map(|o| o.node), Some(1));
        assert_eq!(plan(&loaded, &ask, 104, None).routes, vec![vec![101, 104]]);
        // Off every road (a yard beside the overpass's node 3): the nodes near, nearest first; 3 reaches
        // nothing, so the route comes from the next, the motorway's 0.
        let ask = Ask { x: 50.0, z: 40.0, ..ask };
        let first_two: Vec<u32> = starts(&loaded, &ask).into_iter().take(2).map(|o| o.node).collect();
        assert_eq!(first_two, [3, 0]);
        assert_eq!(plan(&loaded, &ask, 104, None).routes, vec![vec![100, 101, 104]]);
    }

    #[test]
    fn preview_chains_reordered_and_removed_waypoints_into_distinct_routes() {
        // Road 0(x=0) <-> 1(x=100) <-> 2(x=200) <-> 3(x=300), truck near x=10 facing east.
        let nodes = (0..4).map(|n| Node { uid: 200 + n, x: n as f32 * 100.0, z: 0.0 }).collect();
        let road = |from, to, item| Way {
            from,
            to,
            item,
            length: 100.0,
            class: RoadClass::Local,
            kind: Kind::Road,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        };
        let loaded = LoadedGraph::from_graph(Graph::new(
            nodes,
            vec![road(0, 1, 0), road(1, 0, 0), road(1, 2, 1), road(2, 1, 1), road(2, 3, 2), road(3, 2, 2)],
        ));
        let turn = 0.75 * std::f32::consts::TAU;
        let ask = Ask {
            id: 9,
            map_dir: PathBuf::new(),
            x: 10.0,
            z: 0.0,
            facing: [-turn.sin(), -turn.cos()],
            kind: AskKind::Preview { targets: Vec::new() },
        };

        // Direct order: start(1) -> 202(2) -> 203(3) = 200m
        let direct: serde_json::Value =
            serde_json::from_str(&plan_preview(&loaded, &ask, &[(202, None), (203, None)])).unwrap();
        assert_eq!(direct["type"], "routePreview");
        assert_eq!(direct["id"], 9);
        assert_eq!(direct["length"], 200.0);
        assert_eq!(direct["line"].as_array().unwrap().len(), 3);

        // Reordered: start(1) -> 203(3) -> 202(2) = 200m + 100m backtrack = 300m
        let reordered: serde_json::Value =
            serde_json::from_str(&plan_preview(&loaded, &ask, &[(203, None), (202, None)])).unwrap();
        assert_eq!(reordered["length"], 300.0);
        assert_eq!(reordered["line"].as_array().unwrap().len(), 4);

        // Empty targets (all stops removed) yields empty preview line.
        let cleared: serde_json::Value = serde_json::from_str(&plan_preview(&loaded, &ask, &[])).unwrap();
        assert!(cleared["line"].as_array().unwrap().is_empty());
        assert_eq!(cleared["length"], 0.0);
    }

    /// A route as `examples/route_dump` writes the game's: after `route <n> …` and `waypoints …`, a node a
    /// line (uid in hex, x, z).
    fn recorded_route(file: &str, number: u32) -> Vec<(u64, f32, f32)> {
        let text = std::fs::read_to_string(file).expect("the recorded routes");
        let mut lines = text.lines().skip_while(|line| !line.starts_with(&format!("route {number} "))).skip(2);
        let mut nodes = Vec::new();
        for line in lines.by_ref() {
            if line.starts_with("route ") {
                break;
            }
            let mut words = line.split_whitespace();
            let (Some(uid), Some(x), Some(z)) = (words.next(), words.next(), words.next()) else { continue };
            nodes.push((u64::from_str_radix(uid, 16).unwrap(), x.parse().unwrap(), z.parse().unwrap()));
        }
        nodes
    }

    /// Replays a Go on a player's map against the route their game planned (owner 2026-10-22: a border
    /// crossing, and no routes at all on a toll plaza's approach). `WESTPLAY_GRAPH`: the map's
    /// `route-graph.bin`; `WESTPLAY_ROUTES`: the game's routes as `examples/route_dump` wrote them;
    /// `WESTPLAY_CASE`: `<route number> <truck x> <truck z> <destination uid hex>`, the truck heading along
    #[test]
    fn road_distances_falls_back_from_cutoff_start_and_maps_unknown_targets_to_none() {
        // Cutoff overpass 2-3 beside motorway 0 -> 1 -> 4; truck parked near cutoff node 3.
        let nodes = vec![
            Node { uid: 100, x: 0.0, z: 0.0 },
            Node { uid: 101, x: 400.0, z: 0.0 },
            Node { uid: 102, x: 50.0, z: -200.0 },
            Node { uid: 103, x: 50.0, z: 50.0 },
            Node { uid: 104, x: 900.0, z: 0.0 },
        ];
        let road = |from, to, item, length| Way {
            from,
            to,
            item,
            length,
            class: RoadClass::Local,
            kind: Kind::Road,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind: ScaleKind::Normal,
        };
        let ways = vec![
            road(0, 1, 0, 400.0),
            road(1, 0, 0, 400.0),
            road(1, 4, 1, 500.0),
            road(4, 1, 1, 500.0),
            road(2, 3, 2, 250.0),
            road(3, 2, 2, 250.0),
        ];
        let loaded = LoadedGraph::from_graph(Graph::new(nodes, ways));
        let turn = 0.75 * std::f32::consts::TAU;
        let ask = Ask {
            id: 7,
            map_dir: PathBuf::new(),
            x: 50.0,
            z: 40.0,
            facing: [-turn.sin(), -turn.cos()],
            kind: AskKind::RoadDistances { targets: vec![104, 999, 101] },
        };
        let pairs = road_distances(&loaded, &ask, &[104, 999, 101]);
        // [game_length_m, game_seconds, phys_length_m]
        assert!((pairs[0].unwrap()[2] - 900.0).abs() < 1e-3);
        assert!((pairs[0].unwrap()[0] - 900.0 * 19.0).abs() < 1e-2);
        assert!(pairs[1].is_none());
        assert!((pairs[2].unwrap()[2] - 400.0).abs() < 1e-3);
    }

    #[test]
    fn road_distances_avoids_illegal_u_turn_uses_mixed_scale_and_falls_back_on_dead_end() {
        // Highway 0(x=0) <-> 1(x=100) (item 0, 19x) -> junction loop 1 -> 2(100,100) -> 0 (19x, 150m each)
        // -> city road 0 -> 3(-500,0) (item 3, 3x, 500m).
        // Truck at x=60 facing east (40m before node 1 on item 0). Target 3 is behind it: must go via loop!
        let nodes = vec![
            Node { uid: 100, x: 0.0, z: 0.0 },
            Node { uid: 101, x: 100.0, z: 0.0 },
            Node { uid: 102, x: 50.0, z: 100.0 },
            Node { uid: 103, x: -500.0, z: 0.0 },
        ];
        let way = |from, to, item, length, kind, scale_kind| Way {
            from,
            to,
            item,
            length,
            class: RoadClass::Local,
            kind,
            minutes: 0.0,
            invisible: false,
            private: false,
            scale_kind,
        };
        let ways = vec![
            way(0, 1, 0, 100.0, Kind::Road, ScaleKind::Normal),
            way(1, 0, 0, 100.0, Kind::Road, ScaleKind::Normal),
            way(1, 2, 1, 150.0, Kind::Junction, ScaleKind::Normal),
            way(2, 0, 2, 150.0, Kind::Junction, ScaleKind::Normal),
            way(0, 3, 3, 500.0, Kind::Road, ScaleKind::City),
            way(3, 0, 3, 500.0, Kind::Road, ScaleKind::City),
        ];
        let loaded = LoadedGraph::from_graph(Graph::new(nodes, ways));
        let turn = 0.75 * std::f32::consts::TAU;
        let ask = Ask {
            id: 1,
            map_dir: PathBuf::new(),
            x: 60.0,
            z: 0.0,
            facing: [-turn.sin(), -turn.cos()],
            kind: AskKind::RoadDistances { targets: vec![103] },
        };
        let res = road_distances(&loaded, &ask, &[103])[0].unwrap();
        // phys: 40 (approach) + 150 + 150 + 500 = 840m; game: 340*19 + 500*3 = 6460 + 1500 = 7960m.
        assert!((res[2] - 840.0).abs() < 1e-2, "phys={}", res[2]);
        assert!((res[0] - 7960.0).abs() < 1e-1, "game={}", res[0]);

        // Dead-end road: 0 <-> 1 only; truck at x=60 facing east (toward dead-end node 1) asking for node 0.
        // The directional start (1, Some(0)) cannot reach 0, so candidate_starts falls back to (1, None).
        let dead_nodes = vec![Node { uid: 100, x: 0.0, z: 0.0 }, Node { uid: 101, x: 100.0, z: 0.0 }];
        let dead_ways = vec![
            way(0, 1, 0, 100.0, Kind::Road, ScaleKind::Normal),
            way(1, 0, 0, 100.0, Kind::Road, ScaleKind::Normal),
        ];
        let dead_loaded = LoadedGraph::from_graph(Graph::new(dead_nodes, dead_ways));
        let dead_res = road_distances(&dead_loaded, &ask, &[100])[0].unwrap();
        assert!((dead_res[2] - 100.0).abs() < 1e-2);
    }

    /// the game's route from it.
    #[test]
    #[ignore = "reads a player's map and recorded routes"]
    fn replays_a_go_on_a_players_map() {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name}"));
        // The map's scale: its map.json's, beside the graph's folder.
        let path = PathBuf::from(var("WESTPLAY_GRAPH"));
        let manifest = path.parent().and_then(Path::parent).and_then(graph_of);
        let (scale, city_scale) =
            manifest.map_or((routing::DEFAULT_SCALE, routing::DEFAULT_CITY_SCALE), |(_, s, c)| (s, c));
        let loaded = LoadedGraph::from_graph(read(&path, scale, city_scale).expect("the graph"));
        let graph = &loaded.graph;
        let case = var("WESTPLAY_CASE");
        let words: Vec<&str> = case.split_whitespace().collect();
        let number: u32 = words[0].parse().unwrap();
        let (x, z): (f32, f32) = (words[1].parse().unwrap(), words[2].parse().unwrap());
        let to = u64::from_str_radix(words[3], 16).unwrap();
        let game = recorded_route(&var("WESTPLAY_ROUTES"), number);
        // The truck's heading: along the game's route from its first node to one 50 m on.
        let first = game[0];
        let on = game.iter().find(|node| (node.1 - first.1).hypot(node.2 - first.2) > 50.0).unwrap();
        let length = (on.1 - first.1).hypot(on.2 - first.2);
        let facing = [(on.1 - first.1) / length, (on.2 - first.2) / length];
        let ask = Ask { id: 1, map_dir: PathBuf::new(), x, z, facing, kind: AskKind::Routes { to, also: None } };
        for origin in starts(&loaded, &ask).iter().take(3) {
            let node = graph.nodes[origin.node as usize];
            println!("start candidate {:x} ({:.0}, {:.0})", node.uid, node.x, node.z);
        }
        let planned = plan(&loaded, &ask, to, None);
        println!("{} routes", planned.routes.len());
        assert!(!planned.routes.is_empty(), "no routes");
        // Handed over: the game's route against the fastest, step by step as the game would answer, its
        // route as recorded (no waypoints: what it plans for the destination alone).
        let mut handover =
            crate::handover::Handover::new(planned.routes[0].clone(), planned.roads[0].clone(), &planned.positions[0]);
        let game: Vec<u64> = game.iter().map(|node| node.0).collect();
        let step = handover.read(&game);
        println!("first step: {step:?}");
        // The route picked from a little before where the game leaves it.
        if let crate::handover::Step::Hold { parts, .. } = step {
            for at in parts.saturating_sub(4)..planned.routes[0].len() {
                let uid = planned.routes[0][at];
                let n = graph.node(uid).unwrap();
                let node = graph.nodes[n as usize];
                let taken = if game.contains(&uid) { "game's too" } else { "" };
                println!("  picked {at}: {uid:x} ({:.0}, {:.0}) {:?} {taken}", node.x, node.z, planned.roads[0][at]);
            }
        }
        for &via in handover.handed() {
            let n = graph.node(via).unwrap();
            let node = graph.nodes[n as usize];
            println!("waypoint {via:x} ({:.0}, {:.0}): road piece {}", node.x, node.z, graph.road_piece(n));
            assert!(graph.road_piece(n), "a waypoint off a road piece");
        }
    }
}
