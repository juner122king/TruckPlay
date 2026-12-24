//! The game's GPS route, whatever set it (a job, a point the player put on the map, any routing mode),
//! read from the game's memory: read-only, from outside the game (as a debugger reads), on a thread of its
//! own. The SDK gives only the distance and time left; the route itself is the game's own:
//!
//! - its telemetry getter for `truck.navigation.distance` reads a global pointer to an object whose member
//!   at an offset is the navigator. Both are found in the game's executable at startup, not hard-coded:
//!   the getter is registered right next to the channel's name ([`locate`]);
//! - the navigator's route id is at `+0x10`; its pointer at `+0x28` leads to the route's holder, and the
//!   route is at `holder + 0x78`: an array (`+0x08`) of nodes (`+0x10` of them), 0x30 bytes each (ATS 1.62:
//!   0x38, read from the navigator's own walk along them), and the
//!   next node ahead of the truck at navigator `+0x198`, while its route id at `+0x190` is the route's
//!   (ETS2 1.61's; ATS 1.62 has them, and every navigator field from `+0x118` up, 0x10 further on: those
//!   past `+0x118` are read from the game's own instructions that use them, westplay_shared::navigator, as
//!   are the waypoints' list; the route id and the holder, in the route object at `+0x08`, stayed put);
//! - a node is a map node (type 0, `+0x08` points to it) or a point inside a junction (type 1); a map node
//!   is laid out as the map's own: its position (three integers of 1/256 m), its rotation (w, x, y, z
//!   floats at `+0x10`), its id at `+0x30`.
//!
//! Between two map nodes that are ends of one junction, the way is the junction's own lanes: the game's
//! files say which (westplay_mapdata::junctions), read from the install the running game is from with the
//! played profile's map mods over it (as its map was built: a map mod's junctions are its own), on a
//! thread of their own, and sent once found ([`RouteUpdate::Paths`]).
//!
//! Worked out on version 1.61.1.1; what's read is checked (a sane count, nodes where they should be), and
//! a layout that doesn't add up after a game update reads as no route.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::{Duration, Instant};

use crate::maps::PlayedMap;

use westplay_mapdata::junctions::{self, Junctions, Maneuver};
use westplay_mapdata::speed_limits::{SpeedLimitChange, VehicleClass};
use westplay_setup::map;
use westplay_shared::BridgeMapping;
use westplay_shared::navigator::{
    NEXT_NODE, NextNode, ROUTE_WALK, SET_TARGETS, Targets, find_unique, read_next_node, read_route_walk,
    read_set_targets,
};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Diagnostics::Debug::ReadProcessMemory;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, MODULEENTRY32W, Module32FirstW, TH32CS_SNAPMODULE,
};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_VM_READ};

/// How often the route is read while a game is running.
const READ_EVERY: Duration = Duration::from_millis(500);
/// Poll interval while no game is running (`pid == 0`).
const IDLE_EVERY: Duration = Duration::from_secs(2);

const NAVIGATOR_ROUTE_ID: usize = 0x10;
const NAVIGATOR_HOLDER: usize = 0x28;
const HOLDER_ROUTE: usize = 0x78;
/// The navigator's waypoints are in the order they were put in (an array, its offset in the navigator read from
/// the game's code: its entries at `+0x08`, their count at `+0x10`); each entry 0x18 bytes, its map node's
/// pointer at `+0x08` (the destination isn't among them).
const WAYPOINT_SIZE: usize = 0x18;
const WAYPOINT_NODE: usize = 0x08;
/// More waypoints than the game takes: a count past this is a layout misread.
const MAX_WAYPOINTS: usize = 64;
/// A route node's distance left to the destination (a float).
const ROUTE_NODE_DISTANCE: usize = 0x24;
const MAP_NODE_SIZE: usize = 0x38;
/// More nodes than any route across the map has: a count past this is a layout misread.
const MAX_NODES: usize = 200_000;

/// Where the game keeps its navigator: a global (its offset in the executable) pointing to an object, the
/// navigator's offset in it, and where in the navigator its next node and its target/waypoint lists are
/// (read from the game's code).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    pub global_rva: usize,
    pub navigator: usize,
    pub next: NextNode,
    pub targets: Targets,
    /// A route node's size.
    pub node_size: usize,
}

/// One of the navigator's ordered targets (intermediate stop or destination), in route order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RouteTarget {
    pub uid: u64,
    pub position: [f32; 2],
}

/// One of the route's map nodes: where it is, which way it points (the way of the roads through it,
/// x and z), and its id (the map's own).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RouteNode {
    pub position: [f32; 2],
    /// How high it is in the game, m.
    pub height: f32,
    pub forward: [f32; 2],
    pub uid: u64,
    /// The distance left from the node to the destination, as the game counts distances (its map's
    /// scale, as the SDK's `navigation.distance`), metres.
    pub distance_left: f32,
}

/// What's sent as the route changes: a new route (its map nodes in order, from the start), the ways
/// through its junctions (for each, the index of the node it starts at and its points, x z) and the turns
/// there (by the same index), the truck's progress along it (the index of the next map node ahead), or no
/// route. A route's `id` is the host's number for it (counting up, never the same for two routes), which its
/// junctions' ways carry too.
#[derive(Clone, Debug, PartialEq)]
pub enum RouteUpdate {
    Route {
        id: u32,
        nodes: Vec<RouteNode>,
        /// The game's waypoints (their map nodes' uids, in the order they were put in), the player's stops
        /// and any WestPlay put in to hold a route it handed over; none if they couldn't be read.
        waypoints: Vec<u64>,
        /// The navigator's targets in route order (intermediate stops, then a job's destination when `on_job`
        /// is true, or ending at the last waypoint when false); empty if they couldn't be read.
        targets: Vec<RouteTarget>,
        /// Whether the navigator's routing mode is an active freight job (1..=4, 6, 7).
        on_job: bool,
    },
    /// The ways through the route's junctions and its turns there (by the node index each starts at), and
    /// how far to the right of its way the route runs at its nodes on roads (on the carriageway it drives
    /// on: westplay_mapdata::junctions::Ways).
    Paths {
        id: u32,
        paths: Vec<(usize, Vec<[f32; 2]>)>,
        maneuvers: Vec<(usize, Maneuver)>,
        lane_hints: Vec<westplay_mapdata::lane_guidance::LaneHint>,
        shifts: Vec<(usize, f32)>,
        speed_limits: Vec<SpeedLimitChange>,
    },
    /// The ways of route `index` offered for the page's request `id` (planner.rs), each as it's read: a route across the
    /// map takes seconds.
    Offered {
        id: u32,
        index: usize,
        route: OfferedWays,
    },
    Next(usize),
    None,
}

/// A route offered before Go, to draw as the game's route is: where its map nodes are, and its ways.
#[derive(Clone, Debug, PartialEq)]
pub struct OfferedWays {
    pub nodes: Vec<[f32; 2]>,
    pub ways: junctions::Ways,
}

/// What's to be read from the game's files.
enum Job {
    /// A route whose junctions are to be resolved, from the game installed in the folder.
    Route(u32, Vec<RouteNode>, PathBuf, VehicleClass),
    /// The routes offered for a request, each as its map nodes.
    Offered(u32, Vec<Vec<junctions::RouteNode>>),
}

pub struct RouteWatch {
    pub updates: Receiver<RouteUpdate>,
    jobs: Sender<Job>,
    /// Its thread ends with it (`worker`), and the junctions' then (the jobs' senders gone).
    _ending: crate::worker::Ending,
}

impl RouteWatch {
    /// Follows the route of the game the plugin is in (`bridge`), its junctions read with the map mods of the
    /// profile `played`.
    pub fn start(bridge: Arc<BridgeMapping>, played: PlayedMap) -> Self {
        let (sender, updates) = mpsc::channel();
        let (jobs, pending) = mpsc::channel();
        let offered_jobs = jobs.clone();
        let paths_sender = sender.clone();
        let (ending, ended) = crate::worker::ending();
        let _ = std::thread::Builder::new()
            .name("westplay-junctions".into())
            .spawn(move || resolve_junctions(pending, paths_sender, played));
        let _ = std::thread::Builder::new().name("westplay-route".into()).spawn(move || {
            let mut game: Option<Game> = None;
            // A game process that couldn't be read (its navigator not found after an update, or no access):
            // tried again only when it's another process, or after a while.
            let mut failed: Option<(u32, Instant)> = None;
            let mut reader = RouteReader::default();
            // The distances the turns are told from, in the log now and then (`said_distances`).
            let mut distances_said: Option<Instant> = None;
            while !ended.now() {
                let pid = bridge.bridge().plugin.pid.load(Ordering::Acquire);
                if game.as_ref().map(|game| game.process.pid) != Some(pid) {
                    game = None;
                    let retry = failed.is_none_or(|(failed_pid, at)| failed_pid != pid || at.elapsed() >= RETRY_AFTER);
                    if pid != 0 && retry {
                        game = Game::open(pid);
                        failed = game.is_none().then(|| (pid, Instant::now()));
                    }
                }
                let updates = match &game {
                    Some(game) => reader.poll(&game.process, game.process.base + game.layout.global_rva, &game.layout),
                    None => reader.lost(),
                };
                for update in updates {
                    // The route goes out before its junctions are looked for, so they can't arrive first.
                    // Each route the game plans, in the log: a player's "no navigation" then says whether the
                    // game's route was read at all.
                    if let RouteUpdate::Route { nodes, waypoints, .. } = &update {
                        log!("{}", said_route(nodes, waypoints));
                        distances_said = None;
                    }
                    if let RouteUpdate::Route { id, nodes, .. } = &update
                        && let Some(install) = game.as_ref().and_then(|game| game.install.clone())
                    {
                        let layout = bridge.bridge().plugin.screen_layout.load(Ordering::Acquire) as usize;
                        let vehicle = if layout.checked_sub(1).is_some_and(westplay_shared::bus_layout) {
                            VehicleClass::Bus
                        } else {
                            VehicleClass::Truck
                        };
                        let route = Job::Route(*id, nodes.clone(), install, vehicle);
                        if sender.send(update).is_err() {
                            return;
                        }
                        let _ = jobs.send(route);
                        continue;
                    }
                    if sender.send(update).is_err() {
                        return;
                    }
                }
                // Now and then while there's a route: the two distances a turn's is worked out from (the SDK's to
                // the destination, less the turn's node's own: ui guidance.ts), so a player's "always now" (in
                // Convoy, 2026-11-10) says which of them is off.
                if distances_said.is_none_or(|at| at.elapsed() >= SAY_DISTANCES_EVERY)
                    && let Some(line) = said_distances(&reader, bridge.bridge().plugin.telemetry.read())
                {
                    log!("{line}");
                    distances_said = Some(Instant::now());
                }
                ended.sleep(if pid == 0 { IDLE_EVERY } else { READ_EVERY });
            }
        });
        Self { updates, jobs: offered_jobs, _ending: ending }
    }

    /// Has the ways of the routes offered for request `id` read (each one's map nodes, and where they are): they come as
    /// [`RouteUpdate::Offered`].
    pub fn offer(&self, id: u32, routes: &[Vec<u64>], positions: &[Vec<[f32; 2]>]) {
        let route = |(uids, positions): (&Vec<u64>, &Vec<[f32; 2]>)| {
            uids.iter().zip(positions).map(|(&uid, &position)| junctions::RouteNode { uid, position }).collect()
        };
        let _ = self.jobs.send(Job::Offered(id, routes.iter().zip(positions).map(route).collect()));
    }
}

/// The line saying a route the game planned was read: its nodes and waypoints, where the waypoints are along it, and
/// where its nodes' own distances left rise instead of falling (a turn's distance is the game's distance left less its
/// node's, so it takes them falling all the way: a player's every turn "now" on jobs to and from Iceland, across the
/// ferry, 2026-11-12, each of those routes with waypoints the player hadn't set).
fn said_route(nodes: &[RouteNode], waypoints: &[u64]) -> String {
    let at: Vec<String> = waypoints
        .iter()
        .map(|uid| {
            nodes.iter().position(|node| node.uid == *uid).map_or("not on it".to_owned(), |at| format!("node {at}"))
        })
        .collect();
    let rises: Vec<usize> =
        (1..nodes.len()).filter(|&at| nodes[at].distance_left > nodes[at - 1].distance_left + 1.0).collect();
    let mut line = format!("route: the game's route read, {} nodes, {} waypoints", nodes.len(), waypoints.len());
    if !at.is_empty() {
        line += &format!(" (at {})", at.join(", "));
    }
    if let Some(&first) = rises.first() {
        line += &format!(
            "; its own distances left rise {} times, first from node {} to {}: {:.0} m to {:.0} m",
            rises.len(),
            first - 1,
            first,
            nodes[first - 1].distance_left,
            nodes[first].distance_left
        );
    }
    line
}

/// How often the distances turns are worked out from are written to the log, while there's a route.
const SAY_DISTANCES_EVERY: Duration = Duration::from_secs(30);

/// The line saying the SDK's distance left to the destination and the route's own at the node ahead, its first and
/// its last (the game's scale, metres); `None` without a route or telemetry.
fn said_distances(reader: &RouteReader, telemetry: Option<westplay_shared::Telemetry>) -> Option<String> {
    let telemetry = telemetry?;
    let (_, nodes, _) = reader.route.as_ref()?;
    let next = reader.sent_next.unwrap_or(0).min(nodes.len().saturating_sub(1));
    let (first, last) = (nodes.first()?, nodes.last()?);
    Some(format!(
        "route: distance left {:.0} m (the game's telemetry); the route's own at the node ahead {:.0} m (node {} of {}), \
         at its first {:.0} m, its last {:.0} m; scale {:.1}",
        telemetry.navigation_distance,
        nodes.get(next)?.distance_left,
        next,
        nodes.len(),
        first.distance_left,
        last.distance_left,
        telemetry.local_scale,
    ))
}

/// How long before a game process that couldn't be read is tried again.
const RETRY_AFTER: Duration = Duration::from_secs(30);

/// Follows the game's route from poll to poll: reads it whole only when it's a new one (and twice, the same
/// both times, so a route the game is still writing isn't taken), then only the navigator's progress.
/// Routes are numbered by the host, so the ways through a route's junctions, found later, can't be taken
/// for another's (the game's own route ids may come again).
#[derive(Default)]
struct RouteReader {
    /// The route followed: which it is in the game's memory, its map nodes, and for each of its nodes in
    /// memory, the map node at or after it.
    route: Option<(RouteKey, Vec<RouteNode>, Vec<usize>)>,
    /// Last emitted target sequence (`on_job`, target uids in route order), so target-order changes emit
    /// even if a replanned route happens to share the same header key.
    targets_key: Option<(bool, Vec<u64>)>,
    /// Last emitted waypoint uid list, so handover waypoint changes emit even if header/targets match.
    waypoints_key: Option<Vec<u64>>,
    /// The host's number for the route last sent.
    number: u32,
    sent_next: Option<usize>,
    /// Last logged loss/reject reason (edge-triggered so `app.log` never spams).
    lost_reason: Option<String>,
}

/// Which route the game's memory holds: its id, where its nodes are and how many.
type RouteKey = (u32, usize, usize);

impl RouteReader {
    /// What changed since the last poll, read from the navigator (`layout.navigator` bytes into the object the
    /// global at `global` points to). Reads the navigator block in a single `ReadProcessMemory` call when possible.
    fn poll(&mut self, memory: &impl Memory, global: usize, layout: &Layout) -> Vec<RouteUpdate> {
        let Some(owner) = memory.u64_at(global).map(|v| v as usize) else {
            return self.lost_with("global_read_failed");
        };
        if owner == 0 {
            return self.lost_with("owner_null");
        }
        let Some(navigator) = owner.checked_add(layout.navigator) else {
            return self.lost_with("navigator_overflow");
        };
        let (header, on_job, targets) = match read_navigator_snapshot(memory, navigator, layout) {
            Ok(snapshot) => snapshot,
            Err(reason) => return self.lost_with(reason),
        };
        let key = (header.id, header.array, header.count);
        let targets_key = targets.as_ref().map(|list| (on_job, list.iter().map(|t| t.uid).collect::<Vec<u64>>()));
        let route_changed = self.route.as_ref().map(|(seen, _, _)| *seen) != Some(key);
        let targets_changed = targets_key.is_some() && self.targets_key != targets_key;
        let waypoints = if route_changed || targets_changed {
            read_waypoints(memory, global, layout).unwrap_or_default()
        } else {
            read_waypoints(memory, global, layout).unwrap_or_else(|| self.waypoints_key.clone().unwrap_or_default())
        };
        let waypoints_changed = self.route.is_some() && self.waypoints_key.as_deref() != Some(waypoints.as_slice());
        let mut updates = Vec::new();
        if route_changed || targets_changed || waypoints_changed {
            // A new route that doesn't read (it doesn't add up): no route. One that reads differently twice
            // (still being written): looked at again next time.
            let first = match read_nodes(memory, &header) {
                Ok(parsed) => parsed,
                Err(reason) => return self.lost_with(reason),
            };
            let again = match read_nodes(memory, &header) {
                Ok(parsed) => parsed,
                Err(reason) => return self.lost_with(reason),
            };
            if first != again {
                return updates;
            }
            let (nodes, after) = first;
            self.number = self.number.wrapping_add(1);
            self.sent_next = None;
            // Its waypoints and ordered targets with it: the game plans anew as they change.
            let targets = targets.unwrap_or_default();
            self.targets_key = targets_key;
            self.waypoints_key = Some(waypoints.clone());
            self.lost_reason = None;
            updates.push(RouteUpdate::Route { id: self.number, nodes: nodes.clone(), waypoints, targets, on_job });
            self.route = Some((key, nodes, after));
        }
        let Some((_, nodes, after)) = &self.route else { return updates };
        let next = after.get(header.next_index).copied().unwrap_or(nodes.len() - 1);
        if self.sent_next != Some(next) {
            self.sent_next = Some(next);
            updates.push(RouteUpdate::Next(next));
        }
        updates
    }

    /// No route (or no game): says so once.
    fn lost(&mut self) -> Vec<RouteUpdate> {
        self.sent_next = None;
        self.targets_key = None;
        self.waypoints_key = None;
        match self.route.take() {
            Some(_) => vec![RouteUpdate::None],
            None => Vec::new(),
        }
    }

    fn lost_with(&mut self, reason: impl Into<String>) -> Vec<RouteUpdate> {
        let reason = reason.into();
        let had_route = self.route.is_some();
        let updates = self.lost();
        let quiet = matches!(reason.as_str(), "holder_null" | "route_array_null" | "route_count_zero");
        if (had_route || !quiet) && self.lost_reason.as_deref() != Some(reason.as_str()) {
            log!("route: lost/rejected ({reason})");
            self.lost_reason = Some(reason);
        }
        updates
    }
}

/// Reading another process's memory (the game's), or a stand-in for tests.
pub(crate) trait Memory {
    fn read(&self, address: usize, buffer: &mut [u8]) -> bool;

    fn u64_at(&self, address: usize) -> Option<u64> {
        let mut word = [0u8; 8];
        self.read(address, &mut word).then(|| u64::from_le_bytes(word))
    }
}

/// The navigator's route as it stands: its id, where its nodes are and how many, and the index of the
/// node ahead of the truck (0 if the navigator's pointer isn't into this route).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Header {
    id: u32,
    array: usize,
    count: usize,
    next_index: usize,
    node_size: usize,
}

fn read_navigator_snapshot(
    memory: &impl Memory,
    navigator: usize,
    layout: &Layout,
) -> Result<(Header, bool, Option<Vec<RouteTarget>>), String> {
    let header_end = layout.next.id.max(layout.next.node).checked_add(8).ok_or("header_end_overflow")?;
    let full_end = header_end
        .max(layout.targets.mode.checked_add(4).ok_or("mode_end_overflow")?)
        .max(layout.targets.route.checked_add(0x18).ok_or("route_end_overflow")?);
    let read_u64 = |buf: &[u8], off: usize| -> Option<u64> {
        let start = off.checked_sub(NAVIGATOR_ROUTE_ID)?;
        Some(u64::from_le_bytes(buf.get(start..start + 8)?.try_into().ok()?))
    };
    let read_u32 = |buf: &[u8], off: usize| -> Option<u32> {
        let start = off.checked_sub(NAVIGATOR_ROUTE_ID)?;
        Some(u32::from_le_bytes(buf.get(start..start + 4)?.try_into().ok()?))
    };
    let nav_base = navigator.checked_add(NAVIGATOR_ROUTE_ID).ok_or("nav_base_overflow")?;
    let mut full_buf = vec![0u8; full_end.checked_sub(NAVIGATOR_ROUTE_ID).ok_or("full_len_underflow")?];
    let (have_full, buf) = if memory.read(nav_base, &mut full_buf) {
        (true, full_buf)
    } else {
        let mut hdr_buf = vec![0u8; header_end.checked_sub(NAVIGATOR_ROUTE_ID).ok_or("hdr_len_underflow")?];
        if !memory.read(nav_base, &mut hdr_buf) {
            return Err("navigator_read_failed".into());
        }
        (false, hdr_buf)
    };
    let id = read_u64(&buf, NAVIGATOR_ROUTE_ID).ok_or("route_id_missing")? as u32;
    let holder = read_u64(&buf, NAVIGATOR_HOLDER).ok_or("holder_missing")? as usize;
    if holder == 0 {
        return Err("holder_null".into());
    }
    let route = holder.checked_add(HOLDER_ROUTE).ok_or("holder_overflow")?;
    let mut route_hdr = [0u8; 16];
    if !memory.read(route.checked_add(8).ok_or("route_hdr_overflow")?, &mut route_hdr) {
        return Err(format!("route_hdr_read_failed holder={holder:#x}"));
    }
    let array = u64::from_le_bytes(route_hdr[0..8].try_into().unwrap()) as usize;
    let count = u64::from_le_bytes(route_hdr[8..16].try_into().unwrap()) as usize;
    if array == 0 {
        return Err("route_array_null".into());
    }
    if count == 0 {
        return Err("route_count_zero".into());
    }
    if count > MAX_NODES {
        return Err(format!("count_too_large count={count}"));
    }
    let size = layout.node_size;
    let end = array.checked_add(count.checked_mul(size).ok_or("route_len_overflow")?).ok_or("route_end_overflow")?;
    let next_id = read_u64(&buf, layout.next.id).ok_or("next_id_missing")? as u32;
    let next = read_u64(&buf, layout.next.node).ok_or("next_node_missing")? as usize;
    let in_route = next >= array && next < end && (next - array).is_multiple_of(size);
    let next_index = if next_id == id && in_route { (next - array) / size } else { 0 };
    let header = Header { id, array, count, next_index, node_size: size };

    let (on_job, targets) = if have_full {
        let on_job = read_u32(&buf, layout.targets.mode).is_some_and(|mode| matches!(mode, 1..=4 | 6 | 7));
        let targets = read_target_entries_from_slice(memory, &buf, layout.targets.route);
        (on_job, targets)
    } else {
        let on_job = read_mode_from(memory, navigator, layout).is_some_and(|mode| matches!(mode, 1..=4 | 6 | 7));
        let targets = read_target_list_from(memory, navigator, layout.targets.route);
        (on_job, targets)
    };
    Ok((header, on_job, targets))
}

fn read_target_entries_from_slice(memory: &impl Memory, buf: &[u8], list_offset: usize) -> Option<Vec<RouteTarget>> {
    let start = list_offset.checked_sub(NAVIGATOR_ROUTE_ID)?;
    let array = u64::from_le_bytes(buf.get(start + 8..start + 16)?.try_into().ok()?) as usize;
    let count = u64::from_le_bytes(buf.get(start + 0x10..start + 0x18)?.try_into().ok()?) as usize;
    read_target_entries(memory, array, count)
}

fn read_target_entries(memory: &impl Memory, array: usize, count: usize) -> Option<Vec<RouteTarget>> {
    if count == 0 {
        return Some(Vec::new());
    }
    if array == 0 || count > MAX_WAYPOINTS {
        return None;
    }
    let mut raw = vec![0u8; count * WAYPOINT_SIZE];
    if !memory.read(array, &mut raw) {
        return None;
    }
    raw.as_chunks::<WAYPOINT_SIZE>()
        .0
        .iter()
        .map(|entry| {
            let pointer = u64::from_le_bytes(entry[WAYPOINT_NODE..WAYPOINT_NODE + 8].try_into().unwrap()) as usize;
            let mut map_node = [0u8; MAP_NODE_SIZE];
            memory.read(pointer, &mut map_node).then(|| {
                let node = map_node_of(&map_node);
                RouteTarget { uid: node.uid, position: node.position }
            })
        })
        .collect()
}

#[cfg(test)]
fn read_header(memory: &impl Memory, global: usize, layout: &Layout) -> Option<Header> {
    let owner = memory.u64_at(global)? as usize;
    if owner == 0 {
        return None;
    }
    let navigator = owner.checked_add(layout.navigator)?;
    read_navigator_snapshot(memory, navigator, layout).ok().map(|(header, _, _)| header)
}

/// The navigator's routing mode (`0` none, `5` free-roam waypoints, `1..=4 | 6 | 7` job).
fn read_mode_from(memory: &impl Memory, navigator: usize, layout: &Layout) -> Option<u32> {
    let mode_addr = navigator.checked_add(layout.targets.mode)?;
    let mut raw = [0u8; 4];
    memory.read(mode_addr, &mut raw).then(|| u32::from_le_bytes(raw))
}

/// Reads a navigator `array_t` of 0x18-byte targets at `list_offset` into `RouteTarget`s (uid + position).
fn read_target_list_from(memory: &impl Memory, navigator: usize, list_offset: usize) -> Option<Vec<RouteTarget>> {
    let list = navigator.checked_add(list_offset)?;
    let mut header = [0u8; 16];
    if !memory.read(list.checked_add(8)?, &mut header) {
        return None;
    }
    let array = u64::from_le_bytes(header[0..8].try_into().unwrap()) as usize;
    let count = u64::from_le_bytes(header[8..16].try_into().unwrap()) as usize;
    read_target_entries(memory, array, count)
}

/// The navigator's waypoints: their map nodes' uids, in the order they were put in; `None` if what's read
/// doesn't add up.
fn read_waypoints(memory: &impl Memory, global: usize, layout: &Layout) -> Option<Vec<u64>> {
    let owner = memory.u64_at(global)? as usize;
    let navigator = owner.checked_add(layout.navigator)?;
    read_target_list_from(memory, navigator, layout.targets.waypoints)
        .map(|list| list.into_iter().map(|target| target.uid).collect())
}

/// The route's map nodes, and for each of its nodes in memory, the map node at or after it (where the truck
/// is along the map nodes when it's at that node); `None` without any, or if what's read doesn't add up.
fn read_nodes(memory: &impl Memory, header: &Header) -> Result<(Vec<RouteNode>, Vec<usize>), String> {
    let mut raw = vec![0u8; header.count * header.node_size];
    if !memory.read(header.array, &mut raw) {
        return Err(format!("nodes_array_read_failed count={}", header.count));
    }
    let mut nodes = Vec::new();
    // For each node in memory, the map node before which it lies.
    let mut before = Vec::with_capacity(header.count);
    for (idx, node) in raw.chunks_exact(header.node_size).enumerate() {
        before.push(nodes.len());
        match u32::from_le_bytes(node[0..4].try_into().unwrap()) {
            0 => {
                let pointer = u64::from_le_bytes(node[8..16].try_into().unwrap()) as usize;
                let mut map_node = [0u8; MAP_NODE_SIZE];
                if !memory.read(pointer, &mut map_node) {
                    return Err(format!("map_node_read_failed idx={idx}/{} ptr={pointer:#x}", header.count));
                }
                let distance_left =
                    f32::from_le_bytes(node[ROUTE_NODE_DISTANCE..ROUTE_NODE_DISTANCE + 4].try_into().unwrap());
                nodes.push(RouteNode { distance_left, ..map_node_of(&map_node) });
            }
            1 => {}
            // Neither kind of node: the layout isn't what it was.
            kind => return Err(format!("unknown_node_kind={kind} idx={idx}/{}", header.count)),
        }
    }
    if nodes.is_empty() {
        return Err(format!("no_map_nodes count={}", header.count));
    }
    let last = nodes.len() - 1;
    let after = before.into_iter().map(|index| index.min(last)).collect();
    Ok((nodes, after))
}

/// How long the `.scs` junction archives and definitions stay loaded after the last route resolution
/// before releasing their memory back to the OS.
const JUNCTIONS_IDLE_RELEASE: std::time::Duration = std::time::Duration::from_secs(60);

/// Resolves the ways through each route's junctions as routes come (only the latest of each kind, when several wait,
/// the game's route first), opening the game's files once (again when the profile played has other map mods). Anything
/// new leaves the routes offered still to read.
fn resolve_junctions(pending: Receiver<Job>, sender: Sender<RouteUpdate>, played: PlayedMap) {
    let mut opened: Option<(JunctionFiles, Junctions)> = None;
    // The running game's install, once a route of its has said; until then the profile played's.
    let mut install: Option<PathBuf> = None;
    let mut newer: Vec<Job> = Vec::new();
    loop {
        let first = if !newer.is_empty() {
            Some(newer.remove(0))
        } else if opened.is_some() {
            match pending.recv_timeout(JUNCTIONS_IDLE_RELEASE) {
                Ok(job) => Some(job),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    opened = None;
                    log!("route: junction archives released after idle");
                    continue;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
            }
        } else {
            pending.recv().ok()
        };
        let Some(first) = first else { return };
        let (mut route, mut offered) = (None, None);
        for job in std::iter::once(first).chain(newer.drain(..)).chain(pending.try_iter()) {
            if matches!(job, Job::Route(..)) { route = Some(job) } else { offered = Some(job) }
        }
        for job in route.into_iter().chain(offered) {
            if let Job::Route(_, _, folder, _) = &job {
                install = Some(folder.clone());
            }
            let files = {
                let played = played.lock().unwrap_or_else(|e| e.into_inner());
                let folder = install.clone().or_else(|| played.as_ref().map(|(game, _)| game.dir.clone()));
                folder.map(|folder| JunctionFiles::of(&folder, played.as_ref()))
            };
            let Some(files) = files else { continue };
            if opened.as_ref().map(|(known, _)| known) != Some(&files) {
                opened = files.open().map(|junctions| (files, junctions));
            }
            let Some((_, junctions)) = &opened else { continue };
            match job {
                Job::Route(id, nodes, _, vehicle) => {
                    let route: Vec<junctions::RouteNode> = nodes
                        .iter()
                        .map(|node| junctions::RouteNode { uid: node.uid, position: node.position })
                        .collect();
                    match junctions.junctions_for(&route, vehicle) {
                        Ok(found) => {
                            let maneuvers = found
                                .junctions
                                .iter()
                                .filter_map(|junction| Some((junction.span, junction.maneuver?)))
                                .collect();
                            let paths =
                                found.junctions.into_iter().map(|junction| (junction.span, junction.path)).collect();
                            if sender
                                .send(RouteUpdate::Paths {
                                    id,
                                    paths,
                                    maneuvers,
                                    shifts: found.shifts,
                                    lane_hints: found.lane_hints,
                                    speed_limits: found.speed_limits,
                                })
                                .is_err()
                            {
                                return;
                            }
                        }
                        Err(error) => log!("route: the route's junctions couldn't be read: {error}"),
                    }
                }
                Job::Offered(id, routes) => {
                    for (index, route) in routes.iter().enumerate() {
                        newer.extend(pending.try_iter());
                        if !newer.is_empty() {
                            break;
                        }
                        match junctions.junctions(route) {
                            Ok(ways) => {
                                let route =
                                    OfferedWays { nodes: route.iter().map(|node| node.position).collect(), ways };
                                if sender.send(RouteUpdate::Offered { id, index, route }).is_err() {
                                    return;
                                }
                            }
                            Err(error) => log!("routes: a route's ways couldn't be read: {error}"),
                        }
                    }
                }
            }
        }
    }
}

/// What a route's junctions are read from: the running game's install, the map its profile plays and the
/// map mods over it, in their load order (only these tell two apart: the profile's saves don't count).
#[derive(Clone, Debug)]
struct JunctionFiles {
    install: PathBuf,
    /// The running game's base map (`europe`, `usa`): what the game's own junctions are read for.
    base: &'static str,
    map: String,
    mods: Vec<PathBuf>,
    /// Package order before a disabled-maintenance profile has resolved its mods.
    unresolved: Vec<String>,
    /// The profile played, to mount its map mods (`None`: not worked out yet, the base game's map).
    played: Option<(westplay_setup::game::Game, westplay_setup::profiles::Profile)>,
}

impl PartialEq for JunctionFiles {
    fn eq(&self, other: &Self) -> bool {
        (&self.install, &self.map, &self.mods, &self.unresolved)
            == (&other.install, &other.map, &other.mods, &other.unresolved)
    }
}

impl JunctionFiles {
    fn of(install: &Path, played: Option<&(westplay_setup::game::Game, westplay_setup::profiles::Profile)>) -> Self {
        use westplay_setup::game::{FoundBy, Game, Kind};
        // The running game (its install says which); the profile played only if it's that game's: one of the
        // other game's (the one played last, while this one isn't set up) says nothing of this one's map.
        let running = Game::at(install, FoundBy::Chosen).map(|game| game.kind);
        let played = played.filter(|(game, _)| running.is_none_or(|kind| kind == game.kind));
        let base = running.or(played.map(|(game, _)| game.kind)).unwrap_or(Kind::Ets2).base_map();
        // The running game's own install, whichever WestPlay is set up in.
        let played = played.map(|(game, profile)| (Game { dir: install.to_owned(), ..game.clone() }, profile.clone()));
        let (map, mods, unresolved) = match &played {
            Some((_, profile)) => (
                profile.map.clone(),
                profile.mods.iter().filter_map(|m| m.files.clone()).collect(),
                profile
                    .mods
                    .iter()
                    .filter(|m| m.files.is_none() && m.problem.is_none())
                    .map(|m| m.package.clone())
                    .collect(),
            ),
            None => (base.to_owned(), Vec::new(), Vec::new()),
        };
        Self { install: install.to_owned(), base, map, mods, unresolved, played }
    }

    /// The junctions as these files have them. A map mod that can't be read (HVT's, say) leaves the base
    /// game's, so its roads still get their ways.
    fn open(&self) -> Option<Junctions> {
        if let Some((game, profile)) = &self.played
            && (!self.mods.is_empty() || !self.unresolved.is_empty() || self.map != self.base)
        {
            // Disabling map preparation must not disable live junction navigation. Only this
            // consumer resolves deferred mods, when it first opens the route's resources.
            let resolved;
            let profile = if !self.unresolved.is_empty()
                && let Some(documents) = westplay_setup::places::game_documents(game.kind)
            {
                resolved = profile.resolve_pending_mods(game, &documents);
                &resolved
            } else {
                profile
            };
            match map::mount(game, profile)
                .map_err(|error| error.to_string())
                .and_then(|files| Junctions::new(files, &self.map).map_err(|error| error.to_string()))
            {
                Ok(junctions) => return Some(junctions),
                Err(error) => log!(
                    "route: the map mods of {:?} couldn't be read, so only the game's own junctions are: {error}",
                    profile.name
                ),
            }
        }
        match Junctions::open(&self.install, self.base) {
            Ok(junctions) => Some(junctions),
            Err(error) => {
                log!("route: the game's files in {} couldn't be read: {error}", self.install.display());
                None
            }
        }
    }
}

/// The running game's process, opened to read its memory: where its executable is loaded, and its file.
pub(crate) struct Process {
    pub pid: u32,
    handle: HANDLE,
    pub base: usize,
    pub exe: PathBuf,
}

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: the process handle is this reader's own, closed once, as it goes.
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

impl Process {
    /// `who` names the reader in what's logged.
    pub fn open(pid: u32, who: &str) -> Option<Self> {
        // Windows refuses this for a game running as administrator when WestPlay isn't.
        let (base, exe) = match main_module(pid) {
            Ok(module) => module,
            Err(error) => {
                log!("{who}: the game's process can't be looked into: {error}");
                return None;
            }
        };
        // SAFETY: a plain call: read access to the game's process, by its id.
        match unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid) } {
            Ok(handle) => Some(Self { pid, handle, base, exe }),
            Err(error) => {
                log!("{who}: the game's memory can't be read: {error}");
                None
            }
        }
    }
}

impl Memory for Process {
    fn read(&self, address: usize, buffer: &mut [u8]) -> bool {
        let mut read = 0;
        // SAFETY: the handle is open with read access; the buffer is ours and the call writes at most its length.
        let ok = unsafe {
            ReadProcessMemory(
                self.handle,
                address as *const _,
                buffer.as_mut_ptr().cast(),
                buffer.len(),
                Some(&mut read),
            )
        };
        ok.is_ok() && read == buffer.len()
    }
}

/// The running game: its process, its navigator's layout, and the folder it's installed in (with
/// `base.scs`).
struct Game {
    process: Process,
    layout: Layout,
    install: Option<PathBuf>,
}

impl Game {
    fn open(pid: u32) -> Option<Self> {
        let process = Process::open(pid, "route")?;
        let Some(layout) = cached_exe_layouts(&process.exe).0 else {
            log!("route: the game's navigator wasn't found in {} (a new game version?)", process.exe.display());
            return None;
        };
        // The executable is in `bin/win_x64` of the install.
        let install =
            process.exe.ancestors().nth(3).filter(|dir| dir.join("base.scs").is_file()).map(|dir| dir.to_owned());
        Some(Self { process, layout, install })
    }
}

/// Reads only the requested PE sections (`.text`, `.rdata`) from `exe` via header parse + seek, avoiding
/// loading the entire multi-tens-of-MB executable into memory, and caches both route and weather scan
/// results keyed by `(exe, len, mtime)` so `route` and `weather` share a single scan.
pub(crate) fn cached_exe_layouts(exe: &Path) -> (Option<Layout>, Option<crate::weather::Layout>) {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::time::SystemTime;
    type CacheKey = (PathBuf, u64, Option<SystemTime>);
    type CacheVal = (Option<Layout>, Option<crate::weather::Layout>);
    static CACHE: OnceLock<Mutex<HashMap<CacheKey, CacheVal>>> = OnceLock::new();
    let meta = std::fs::metadata(exe).ok();
    let key = meta.map(|m| (exe.to_path_buf(), m.len(), m.modified().ok()));
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(ref key) = key
        && let Ok(guard) = cache.lock()
        && let Some(&cached) = guard.get(key)
    {
        return cached;
    }
    let scanned = read_pe_sections(exe, &[b".text\0", b".rdata\0"]).map_or((None, None), |mut sections| {
        let rdata = sections.pop().flatten();
        let text = sections.pop().flatten();
        let text_sec = text.as_ref().map(|(rva, bytes)| Section { rva: *rva, bytes });
        let rdata_sec = rdata.as_ref().map(|(rva, bytes)| Section { rva: *rva, bytes });
        let route_layout = text_sec.as_ref().zip(rdata_sec.as_ref()).and_then(|(t, r)| locate(t, r));
        let weather_layout = text_sec.as_ref().and_then(crate::weather::locate);
        (route_layout, weather_layout)
    });
    if let Some(key) = key
        && let Ok(mut guard) = cache.lock()
    {
        if guard.len() > 8 {
            guard.clear();
        }
        guard.insert(key, scanned);
    }
    scanned
}

type PeSection = (usize, Vec<u8>);

/// Parses PE section table headers from the start of `exe` and reads only the sections named in `names`.
fn read_pe_sections(exe: &Path, names: &[&[u8]]) -> Option<Vec<Option<PeSection>>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(exe).ok()?;
    let mut header_buf = vec![0u8; 4096];
    let n = file.read(&mut header_buf).ok()?;
    header_buf.truncate(n);
    let u16_at = |buf: &[u8], at: usize| buf.get(at..at + 2).map(|b| u16::from_le_bytes(b.try_into().unwrap()));
    let u32_at =
        |buf: &[u8], at: usize| buf.get(at..at + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize);
    let header = u32_at(&header_buf, 0x3c)?;
    let sections = u16_at(&header_buf, header + 6)? as usize;
    let optional = u16_at(&header_buf, header + 20)? as usize;
    let table_end = header.checked_add(24)?.checked_add(optional)?.checked_add(sections.checked_mul(40)?)?;
    if table_end > header_buf.len() {
        header_buf.resize(table_end, 0);
        file.seek(SeekFrom::Start(0)).ok()?;
        file.read_exact(&mut header_buf).ok()?;
    }
    let mut out = vec![None; names.len()];
    for i in 0..sections {
        let at = header + 24 + optional + i * 40;
        let sec_name = header_buf.get(at..at + 8)?;
        for (slot, wanted) in out.iter_mut().zip(names) {
            if slot.is_none() && sec_name.starts_with(wanted) {
                let rva = u32_at(&header_buf, at + 12)?;
                let size = u32_at(&header_buf, at + 16)?;
                let raw = u32_at(&header_buf, at + 20)?;
                let mut bytes = vec![0u8; size];
                file.seek(SeekFrom::Start(raw as u64)).ok()?;
                file.read_exact(&mut bytes).ok()?;
                *slot = Some((rva, bytes));
            }
        }
    }
    Some(out)
}

/// A map node as the game keeps it: position (integers of 1/256 m: x, height, z), rotation (w, x, y, z), id.
fn map_node_of(bytes: &[u8; MAP_NODE_SIZE]) -> RouteNode {
    let int = |at: usize| i32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as f32 / 256.0;
    let float = |at: usize| f32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
    // The game's forward (0, 0, -1) turned by the rotation's yaw (as the map's nodes: geometry::node_forward).
    let (w, y) = (float(0x10), float(0x18));
    let yaw = 2.0 * y.atan2(w);
    RouteNode {
        position: [int(0), int(8)],
        height: int(4),
        forward: [-yaw.sin(), -yaw.cos()],
        uid: u64::from_le_bytes(bytes[0x30..0x38].try_into().unwrap()),
        distance_left: 0.0,
    }
}

/// The game's executable: where it's loaded and its file.
fn main_module(pid: u32) -> windows::core::Result<(usize, PathBuf)> {
    // SAFETY: the snapshot is closed once after use; `entry` is a local with its size set, as the call requires.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, pid)?;
        let mut entry = MODULEENTRY32W { dwSize: size_of::<MODULEENTRY32W>() as u32, ..Default::default() };
        let found = Module32FirstW(snapshot, &mut entry);
        let _ = CloseHandle(snapshot);
        found?;
        let length = entry.szExePath.iter().position(|&c| c == 0).unwrap_or(entry.szExePath.len());
        Ok((entry.modBaseAddr as usize, PathBuf::from(String::from_utf16_lossy(&entry.szExePath[..length]))))
    }
}

/// A section of an executable: where it's mapped (rva) and its bytes in the file.
pub(crate) struct Section<'a> {
    pub rva: usize,
    pub bytes: &'a [u8],
}

/// The navigator's layout, from the game's executable file: its code (`.text`) and constant data (`.rdata`).
#[cfg(test)]
fn locate_in_image(image: &[u8]) -> Option<Layout> {
    locate(&section(image, b".text\0")?, &section(image, b".rdata\0")?)
}

/// A section of an executable file (`image`) by its name (NUL-terminated, eight bytes at most).
#[cfg(test)]
pub(crate) fn section<'a>(image: &'a [u8], name: &[u8]) -> Option<Section<'a>> {
    let u16_at = |at: usize| image.get(at..at + 2).map(|b| u16::from_le_bytes(b.try_into().unwrap()));
    let u32_at = |at: usize| image.get(at..at + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize);
    let header = u32_at(0x3c)?;
    let sections = u16_at(header + 6)? as usize;
    let optional = u16_at(header + 20)? as usize;
    (0..sections).find_map(|i| {
        let at = header + 24 + optional + i * 40;
        let named = image.get(at..at + 8)?.starts_with(name);
        let (rva, size, raw) = (u32_at(at + 12)?, u32_at(at + 16)?, u32_at(at + 20)?);
        named.then(|| Some(Section { rva, bytes: image.get(raw..raw + size)? })).flatten()
    })
}

/// The navigator's layout, from the code: the getter registered beside the name `truck.navigation.distance`
/// (`lea rax, [getter]` a little before `lea …, [name]`) starts `sub rsp, 28h; mov rax, [global]`, and
/// soon `lea rcx, [rax + navigator]`; the next node, the waypoints' list and a route node's size where the
/// navigator's own code uses them (westplay_shared::navigator), each piece found once by its shape.
fn locate(text: &Section, rdata: &Section) -> Option<Layout> {
    let (global_rva, navigator) = locate_getter(text, rdata)?;
    let code = text.bytes;
    let next = read_next_node(&code[find_unique(code, &NEXT_NODE)?..])?;
    let targets = read_set_targets(&code[find_unique(code, &SET_TARGETS)?..])?;
    let node_size = read_route_walk(&code[find_unique(code, &ROUTE_WALK)?..])?;
    Some(Layout { global_rva, navigator, next, targets, node_size })
}

/// The global and the navigator's offset in its object, from the distance getter (as [`locate`] says).
fn locate_getter(text: &Section, rdata: &Section) -> Option<(usize, usize)> {
    let name = b"truck.navigation.distance\0";
    let name_rva = rdata.rva + rdata.bytes.windows(name.len()).position(|w| w == name)?;
    let code = text.bytes;
    // A RIP-relative lea (48 or 4C, 8D, a register with [rip + disp32]) at `at`, and where it points.
    let lea_target = |at: usize| -> Option<usize> {
        let b = code.get(at..at + 7)?;
        let rip_relative = (b[0] == 0x48 || b[0] == 0x4c) && b[1] == 0x8d && b[2] & 0xc7 == 0x05;
        rip_relative
            .then(|| (text.rva + at + 7).wrapping_add_signed(i32::from_le_bytes(b[3..7].try_into().unwrap()) as isize))
    };
    for site in (0..code.len().saturating_sub(7)).filter(|&at| lea_target(at) == Some(name_rva)) {
        for back in 1..=64 {
            let Some(getter) = site.checked_sub(back).and_then(lea_target) else { continue };
            let Some(start) = getter.checked_sub(text.rva) else { continue };
            if let Some(found) = read_getter(code, start, getter) {
                return Some(found);
            }
        }
    }
    None
}

/// The global and navigator a distance getter at `start` in the code (rva `rva`) reads: `48 83 EC 28` (sub rsp,
/// 28h), `48 8B 05 disp32` (mov rax, [rip + disp32]: the global), then within a few instructions
/// `48 8D 88 imm32` (lea rcx, [rax + imm32]: the navigator).
fn read_getter(code: &[u8], start: usize, rva: usize) -> Option<(usize, usize)> {
    let b = code.get(start..start + 48)?;
    if b[..4] != [0x48, 0x83, 0xec, 0x28] || b[4..7] != [0x48, 0x8b, 0x05] {
        return None;
    }
    let global_rva = (rva + 11).wrapping_add_signed(i32::from_le_bytes(b[7..11].try_into().unwrap()) as isize);
    let at = (11..b.len() - 7).find(|&i| b[i..i + 3] == [0x48, 0x8d, 0x88])?;
    let navigator = u32::from_le_bytes(b[at + 3..at + 7].try_into().unwrap()) as usize;
    Some((global_rva, navigator))
}

#[cfg(test)]
mod tests {
    #[test]
    fn says_the_distances_a_turns_is_worked_out_from() {
        let node = |distance_left: f32| RouteNode {
            position: [0.0; 2],
            height: 0.0,
            forward: [1.0, 0.0],
            uid: 1,
            distance_left,
        };
        let mut reader = RouteReader::default();
        assert_eq!(said_distances(&reader, Some(westplay_shared::Telemetry::default())), None, "no route");
        reader.route = Some(((1, 0, 3), vec![node(9000.0), node(5000.0), node(0.0)], vec![0, 1, 2]));
        reader.sent_next = Some(1);
        let telemetry =
            westplay_shared::Telemetry { navigation_distance: 6200.0, local_scale: 19.0, ..Default::default() };
        assert_eq!(
            said_distances(&reader, Some(telemetry)).unwrap(),
            concat!(
                "route: distance left 6200 m (the game's telemetry); the route's own at the node ahead 5000 m (node 1 of 3), ",
                "at its first 9000 m, its last 0 m; scale 19.0"
            )
        );
        assert_eq!(said_distances(&reader, None), None, "no telemetry");
    }

    #[test]
    fn a_route_read_says_its_waypoints_and_where_its_distances_rise() {
        let node = |uid: u64, distance_left: f32| RouteNode {
            position: [0.0, 0.0],
            height: 0.0,
            forward: [1.0, 0.0],
            uid,
            distance_left,
        };
        let falling = [node(1, 900.0), node(2, 500.0), node(3, 0.0)];
        assert_eq!(said_route(&falling, &[]), "route: the game's route read, 3 nodes, 0 waypoints");
        let rising = [node(1, 900.0), node(2, 500.0), node(3, 7000.0), node(4, 6000.0), node(5, 0.0)];
        assert_eq!(
            said_route(&rising, &[3, 9]),
            concat!(
                "route: the game's route read, 5 nodes, 2 waypoints (at node 2, not on it); ",
                "its own distances left rise 1 times, first from node 1 to 2: 500 m to 7000 m"
            )
        );
    }

    use super::*;
    use std::cell::Cell;

    /// The navigator's layout found in each game build named by `WESTPLAY_GAME_EXES` (paths to the games'
    /// executables, ETS2's and ATS's, separated by `;`), printed.
    #[test]
    #[ignore = "needs game executables: WESTPLAY_GAME_EXES"]
    fn finds_the_route_in_each_game_build() {
        let exes = std::env::var("WESTPLAY_GAME_EXES").expect("WESTPLAY_GAME_EXES");
        for exe in exes.split(';').filter(|exe| !exe.is_empty()) {
            let layout = locate_in_image(&std::fs::read(exe).unwrap());
            println!("{exe}: {layout:x?}");
            assert!(layout.is_some(), "{exe}: the route isn't found");
        }
    }
    use std::collections::BTreeMap;

    /// A stand-in for the game's memory: blocks of bytes at addresses. `shaky` changes one map node's
    /// position on every read of it (a route the game is still writing).
    #[derive(Default)]
    struct FakeMemory {
        blocks: BTreeMap<usize, Vec<u8>>,
        shaky: Option<usize>,
        reads: Cell<u32>,
    }

    impl Memory for FakeMemory {
        fn read(&self, address: usize, buffer: &mut [u8]) -> bool {
            let Some((&start, block)) = self.blocks.range(..=address).next_back() else { return false };
            let at = address - start;
            let Some(bytes) = block.get(at..at + buffer.len()) else { return false };
            buffer.copy_from_slice(bytes);
            if self.shaky == Some(address) {
                let read = self.reads.get() + 1;
                self.reads.set(read);
                buffer[0..4].copy_from_slice(&(read as i32 * 256).to_le_bytes());
            }
            true
        }
    }

    const GLOBAL: usize = 0x1000;
    const OWNER: usize = 0x10_000;
    const NAVIGATOR: usize = 0x40;
    /// The navigator's fields as ETS2 1.61 has them.
    const LAYOUT: Layout = Layout {
        global_rva: 0,
        navigator: NAVIGATOR,
        next: NextNode { id: 0x190, node: 0x198 },
        targets: Targets { mode: 0x1c8, planned: 0x1d0, route: 0x1f8, avoid: 0x220, waypoints: 0x248 },
        node_size: 0x30,
    };
    const NODE_SIZE: usize = LAYOUT.node_size;
    const HOLDER: usize = 0x20_000;
    const ARRAY: usize = 0x30_000;
    const MAP_NODES: usize = 0x40_000;

    /// A navigator with a route of `kinds` (0 a map node, 1 a junction point), id `id`, the next node ahead
    /// at index `next` (of the route `next_id`).
    fn navigator(id: u32, kinds: &[u32], next: usize, next_id: u32) -> FakeMemory {
        let mut memory = FakeMemory::default();
        memory.blocks.insert(GLOBAL, (OWNER as u64).to_le_bytes().to_vec());
        let mut owner = vec![0u8; NAVIGATOR + LAYOUT.next.node + 8];
        let put = |bytes: &mut Vec<u8>, at: usize, value: u64| bytes[at..at + 8].copy_from_slice(&value.to_le_bytes());
        put(&mut owner, NAVIGATOR + NAVIGATOR_ROUTE_ID, u64::from(id));
        put(&mut owner, NAVIGATOR + NAVIGATOR_HOLDER, HOLDER as u64);
        put(&mut owner, NAVIGATOR + LAYOUT.next.id, u64::from(next_id));
        put(&mut owner, NAVIGATOR + LAYOUT.next.node, (ARRAY + next * NODE_SIZE) as u64);
        memory.blocks.insert(OWNER, owner);
        let mut holder = vec![0u8; HOLDER_ROUTE + 0x18];
        put(&mut holder, HOLDER_ROUTE + 8, ARRAY as u64);
        put(&mut holder, HOLDER_ROUTE + 0x10, kinds.len() as u64);
        memory.blocks.insert(HOLDER, holder);
        let mut array = vec![0u8; kinds.len() * NODE_SIZE];
        for (index, &kind) in kinds.iter().enumerate() {
            let node = &mut array[index * NODE_SIZE..(index + 1) * NODE_SIZE];
            node[0..4].copy_from_slice(&kind.to_le_bytes());
            node[8..16].copy_from_slice(&((MAP_NODES + index * 0x100) as u64).to_le_bytes());
            let mut map_node = vec![0u8; MAP_NODE_SIZE];
            map_node[0..4].copy_from_slice(&((index as i32) * 256 * 10).to_le_bytes());
            map_node[0x10..0x14].copy_from_slice(&1.0f32.to_le_bytes());
            map_node[0x30..0x38].copy_from_slice(&(index as u64 + 1).to_le_bytes());
            memory.blocks.insert(MAP_NODES + index * 0x100, map_node);
        }
        memory.blocks.insert(ARRAY, array);
        memory
    }

    fn poll(reader: &mut RouteReader, memory: &FakeMemory) -> Vec<RouteUpdate> {
        reader.poll(memory, GLOBAL, &LAYOUT)
    }

    fn summary(updates: &[RouteUpdate]) -> Vec<String> {
        updates
            .iter()
            .map(|update| match update {
                RouteUpdate::Route { id, nodes, .. } => format!("route {id}: {} nodes", nodes.len()),
                RouteUpdate::Next(next) => format!("next {next}"),
                RouteUpdate::None => "none".into(),
                RouteUpdate::Paths { .. } => "paths".into(),
                RouteUpdate::Offered { .. } => "offered".into(),
            })
            .collect()
    }

    #[test]
    fn reads_the_navigators_waypoints_with_a_new_route() {
        // Map nodes 1, 2 and 3; waypoints at the second and the first map node, in that order.
        let mut memory = navigator(77, &[0, 0, 0], 0, 77);
        const WAYPOINTS: usize = 0x50_000;
        const TARGETS: usize = 0x60_000;
        let owner = memory.blocks.get_mut(&OWNER).unwrap();
        owner.resize(NAVIGATOR + LAYOUT.targets.waypoints + 0x18, 0);
        let mode_at = NAVIGATOR + LAYOUT.targets.mode;
        owner[mode_at..mode_at + 4].copy_from_slice(&2u32.to_le_bytes());
        let list = NAVIGATOR + LAYOUT.targets.waypoints;
        owner[list + 8..list + 16].copy_from_slice(&(WAYPOINTS as u64).to_le_bytes());
        owner[list + 0x10..list + 0x18].copy_from_slice(&2u64.to_le_bytes());
        let target_list = NAVIGATOR + LAYOUT.targets.route;
        owner[target_list + 8..target_list + 16].copy_from_slice(&(TARGETS as u64).to_le_bytes());
        owner[target_list + 0x10..target_list + 0x18].copy_from_slice(&3u64.to_le_bytes());
        let mut entries = vec![0u8; 2 * WAYPOINT_SIZE];
        for (entry, node) in [1usize, 0].into_iter().enumerate() {
            let at = entry * WAYPOINT_SIZE + WAYPOINT_NODE;
            entries[at..at + 8].copy_from_slice(&((MAP_NODES + node * 0x100) as u64).to_le_bytes());
        }
        memory.blocks.insert(WAYPOINTS, entries);
        let mut target_entries = vec![0u8; 3 * WAYPOINT_SIZE];
        for (entry, node) in [0usize, 1, 2].into_iter().enumerate() {
            let at = entry * WAYPOINT_SIZE + WAYPOINT_NODE;
            target_entries[at..at + 8].copy_from_slice(&((MAP_NODES + node * 0x100) as u64).to_le_bytes());
        }
        memory.blocks.insert(TARGETS, target_entries);
        let mut reader = RouteReader::default();
        let updates = poll(&mut reader, &memory);
        assert!(
            matches!(
                &updates[0],
                RouteUpdate::Route { waypoints, targets, on_job: true, .. }
                    if waypoints == &[2, 1]
                        && targets.iter().map(|t| t.uid).collect::<Vec<_>>() == [1, 2, 3]
            ),
            "{updates:?}"
        );
        // Reordering targets in memory emits a fresh route update even if the header key didn't change.
        let mut reordered = vec![0u8; 3 * WAYPOINT_SIZE];
        for (entry, node) in [1usize, 0, 2].into_iter().enumerate() {
            let at = entry * WAYPOINT_SIZE + WAYPOINT_NODE;
            reordered[at..at + 8].copy_from_slice(&((MAP_NODES + node * 0x100) as u64).to_le_bytes());
        }
        memory.blocks.insert(TARGETS, reordered);
        let updates = poll(&mut reader, &memory);
        assert!(
            matches!(
                &updates[0],
                RouteUpdate::Route { targets, on_job: true, .. }
                    if targets.iter().map(|t| t.uid).collect::<Vec<_>>() == [2, 1, 3]
            ),
            "{updates:?}"
        );
        // Changing only waypoints emits a fresh route update even if header and targets are unchanged.
        let mut updated_waypoints = vec![0u8; 2 * WAYPOINT_SIZE];
        for (entry, node) in [0usize, 2].into_iter().enumerate() {
            let at = entry * WAYPOINT_SIZE + WAYPOINT_NODE;
            updated_waypoints[at..at + 8].copy_from_slice(&((MAP_NODES + node * 0x100) as u64).to_le_bytes());
        }
        memory.blocks.insert(WAYPOINTS, updated_waypoints);
        let updates = poll(&mut reader, &memory);
        assert!(
            matches!(
                &updates[0],
                RouteUpdate::Route { waypoints, on_job: true, .. } if waypoints == &[1, 3]
            ),
            "{updates:?}"
        );
        // A list that can't be read: none known (not an empty list).
        assert_eq!(read_waypoints(&navigator(77, &[0], 0, 77), GLOBAL, &LAYOUT), None);
        // An empty one: none.
        let mut empty = navigator(77, &[0], 0, 77);
        empty.blocks.get_mut(&OWNER).unwrap().resize(NAVIGATOR + LAYOUT.targets.waypoints + 0x18, 0);
        assert_eq!(read_waypoints(&empty, GLOBAL, &LAYOUT), Some(Vec::new()));
    }

    #[test]
    fn reads_a_route_once_then_only_the_progress_along_it() {
        // Map nodes at 0, 2 and 3; a junction point at 1. The truck heads for the junction point: the map
        // node at or after it is the second one.
        let mut reader = RouteReader::default();
        let memory = navigator(77, &[0, 1, 0, 0], 1, 77);
        assert_eq!(summary(&poll(&mut reader, &memory)), ["route 1: 3 nodes", "next 1"]);
        // Nothing new: nothing sent.
        assert!(poll(&mut reader, &memory).is_empty());
        // On to the last node.
        let memory = navigator(77, &[0, 1, 0, 0], 3, 77);
        assert_eq!(summary(&poll(&mut reader, &memory)), ["next 2"]);
        // A pointer into another route (the navigator's not caught up): the start.
        let memory = navigator(77, &[0, 1, 0, 0], 3, 76);
        assert_eq!(summary(&poll(&mut reader, &memory)), ["next 0"]);
    }

    #[test]
    fn a_new_route_gets_a_new_number_even_under_the_same_game_id() {
        let mut reader = RouteReader::default();
        assert_eq!(summary(&poll(&mut reader, &navigator(5, &[0, 0], 0, 5))), ["route 1: 2 nodes", "next 0"]);
        // The game's id again, but other nodes: another route, numbered anew (late junction ways for the
        // first can't be taken for it).
        assert_eq!(summary(&poll(&mut reader, &navigator(5, &[0, 0, 0], 0, 5))), ["route 2: 3 nodes", "next 0"]);
        assert_eq!(summary(&poll(&mut reader, &navigator(6, &[0, 0, 0], 0, 6))), ["route 3: 3 nodes", "next 0"]);
    }

    #[test]
    fn a_route_still_being_written_is_left_until_it_reads_the_same_twice() {
        let mut reader = RouteReader::default();
        let mut memory = navigator(9, &[0, 0], 0, 9);
        memory.shaky = Some(MAP_NODES);
        assert!(poll(&mut reader, &memory).is_empty());
        memory.shaky = None;
        assert_eq!(summary(&poll(&mut reader, &memory)), ["route 1: 2 nodes", "next 0"]);
    }

    #[test]
    fn what_does_not_add_up_reads_as_no_route() {
        let mut reader = RouteReader::default();
        assert_eq!(summary(&poll(&mut reader, &navigator(3, &[0, 0], 0, 3))), ["route 1: 2 nodes", "next 0"]);
        // A new route with a node of neither kind (a new game version's layout): no route, said once.
        assert_eq!(summary(&poll(&mut reader, &navigator(4, &[0, 7], 0, 4))), ["none"]);
        assert!(poll(&mut reader, &navigator(4, &[0, 7], 0, 4)).is_empty());
        // Only junction points: nothing to draw.
        assert!(poll(&mut reader, &navigator(4, &[1, 1], 0, 4)).is_empty());
        // No navigator object.
        let mut memory = navigator(4, &[0], 0, 4);
        memory.blocks.insert(GLOBAL, 0u64.to_le_bytes().to_vec());
        assert!(read_header(&memory, GLOBAL, &LAYOUT).is_none());
        // A count past any real route's.
        let mut memory = navigator(4, &[0], 0, 4);
        let holder = memory.blocks.get_mut(&HOLDER).unwrap();
        holder[HOLDER_ROUTE + 0x10..HOLDER_ROUTE + 0x18].copy_from_slice(&((MAX_NODES + 1) as u64).to_le_bytes());
        assert!(read_header(&memory, GLOBAL, &LAYOUT).is_none());
    }

    fn hex(bytes: &str) -> Vec<u8> {
        bytes.split_whitespace().map(|b| u8::from_str_radix(b, 16).unwrap()).collect()
    }

    #[test]
    fn locates_the_navigator_from_the_getter_registered_beside_its_name() {
        // Constant data at rva 0x2000 with the name 0x10 in; code at rva 0x1000: the getter at 0x40, and at
        // 0x100 the registration: lea rax, [getter], then 6 bytes on, lea rax, [name].
        let mut rdata = vec![0u8; 0x40];
        rdata[0x10..0x10 + 26].copy_from_slice(b"truck.navigation.distance\0");
        let mut code = vec![0x90u8; 0x200];
        // The getter: sub rsp, 28h; mov rax, [rip + disp] (the global at rva 0x9000); test rax, rax; jnz +8;
        // xorps; add rsp, 28h; ret; lea rcx, [rax + 0x4128].
        let getter = [
            0x48, 0x83, 0xec, 0x28, 0x48, 0x8b, 0x05, 0, 0, 0, 0, 0x48, 0x85, 0xc0, 0x75, 0x08, 0x0f, 0x57, 0xc0, 0x48,
            0x83, 0xc4, 0x28, 0xc3, 0x48, 0x8d, 0x88, 0x28, 0x41, 0x00, 0x00,
        ];
        code[0x40..0x40 + getter.len()].copy_from_slice(&getter);
        let global_disp = (0x9000i64 - (0x1040 + 11)) as i32;
        code[0x47..0x4b].copy_from_slice(&global_disp.to_le_bytes());
        let lea = |code: &mut Vec<u8>, at: usize, target: usize| {
            code[at..at + 3].copy_from_slice(&[0x48, 0x8d, 0x05]);
            let disp = (target as i64 - (0x1000 + at as i64 + 7)) as i32;
            code[at + 3..at + 7].copy_from_slice(&disp.to_le_bytes());
        };
        lea(&mut code, 0x100, 0x1040);
        lea(&mut code, 0x10d, 0x2010);
        // Without the navigator's own functions, no layout: its next node and waypoints aren't known.
        assert_eq!(locate(&Section { rva: 0x1000, bytes: &code }, &Section { rva: 0x2000, bytes: &rdata }), None);
        // Its "set targets" and "next node" as ATS 1.62.1.1 has them (their fields 0x10 on from ETS2 1.61's).
        let set_targets =
            hex("48 89 5c 24 08 48 89 74 24 10 57 48 83 ec 20 48 8b f9 89 91 d8 01 00 00 48 81 c1 e0 01 \
            00 00 33 f6 49 8b d9 4c 3b c1 74 0c 49 8b d0 48 89 71 10 e8 2b 3c 00 00 48 8d 8f 08 02 00 00 48 3b d9 74 \
            0c 48 8b d3 48 89 71 10 e8 13 3c 00 00 48 8b 54 24 50 48 8d 8f 30 02 00 00 48 3b d1 74 09 48 89 71 10 e8 \
            f9 3b 00 00 48 8b 54 24 58 48 8d 8f 58 02 00 00");
        let next = hex("40 53 48 83 ec 20 48 8b 41 08 48 8b d9 48 83 c1 08 ff 50 30 3b 83 a0 01 00 00 75 0d 48 8b \
            83 a8 01 00 00 48 83 c4 20 5b c3");
        let walk = hex("4d 8b 6b 08 49 8d 5d c8 4c 3b e3 74 41 49 83 fa 02 73 3b 44 8b 0a 45 85 c9 74 0c 41 83 f9 \
            01 75 16 48 39 7a 08 eb 0e 48 8b 42 08 48 39 78 28 74 4a 48 39 78 20 74 44 48 83 ea 38");
        code.extend(&set_targets);
        code.extend([0xcc; 13]);
        code.extend(&next);
        code.extend([0xcc; 7]);
        code.extend(&walk);
        let layout = locate(&Section { rva: 0x1000, bytes: &code }, &Section { rva: 0x2000, bytes: &rdata });
        assert_eq!(
            layout,
            Some(Layout {
                global_rva: 0x9000,
                navigator: 0x4128,
                next: NextNode { id: 0x1a0, node: 0x1a8 },
                targets: Targets { mode: 0x1d8, planned: 0x1e0, route: 0x208, avoid: 0x230, waypoints: 0x258 },
                node_size: 0x38
            })
        );
        // Without the name, or with a different getter, nothing.
        let other = vec![0u8; 0x40];
        assert_eq!(locate(&Section { rva: 0x1000, bytes: &code }, &Section { rva: 0x2000, bytes: &other }), None);
    }

    #[test]
    fn reads_a_map_node_as_the_game_keeps_it() {
        let mut bytes = [0u8; MAP_NODE_SIZE];
        let x = (24150.95f32 * 256.0).round() as i32;
        let z = (54962.53f32 * 256.0).round() as i32;
        bytes[0..4].copy_from_slice(&x.to_le_bytes());
        bytes[4..8].copy_from_slice(&(312 * 256i32).to_le_bytes());
        bytes[8..12].copy_from_slice(&z.to_le_bytes());
        bytes[0x10..0x14].copy_from_slice(&(-0.8668967f32).to_le_bytes());
        bytes[0x18..0x1c].copy_from_slice(&0.4984878f32.to_le_bytes());
        bytes[0x30..0x38].copy_from_slice(&0x075ffeb53b4b09e5u64.to_le_bytes());
        let node = map_node_of(&bytes);
        assert!((node.position[0] - 24150.95).abs() < 0.01 && (node.position[1] - 54962.53).abs() < 0.01);
        assert_eq!(node.height, 312.0);
        // The map's own reading of this node (geometry::node_forward): (0.864, -0.503).
        assert!((node.forward[0] - 0.864275).abs() < 1e-3 && (node.forward[1] + 0.5030197).abs() < 1e-3);
        assert_eq!(node.uid, 0x075ffeb53b4b09e5);
    }

    #[test]
    fn reads_the_junctions_with_the_played_profiles_map_mods() {
        use westplay_setup::game::{FoundBy, Game, Kind};
        use westplay_setup::profiles::{MapContent, Mod, Profile};

        let a_mod = |package: &str, sectors: &[&str], files: bool| Mod {
            package: package.into(),
            name: package.into(),
            files: files.then(|| PathBuf::from(format!("mods/{package}.scs"))),
            categories: vec![],
            author: None,
            map: MapContent {
                sectors: sectors.iter().map(|s| (*s).to_owned()).collect(),
                definitions: false,
                hidden: false,
            },
            problem: None,
        };
        let mut profile = Profile::new_player(Kind::Ets2);
        profile.mods =
            vec![a_mod("promods", &["europe"], true), a_mod("truck", &[], true), a_mod("gone", &["europe"], false)];
        // WestPlay set up in one install, the game running from another: the running one's files.
        let set_up =
            Game { kind: Kind::Ets2, dir: "set-up".into(), found_by: FoundBy::Steam, version: None, dlcs: vec![] };
        let running = Path::new("running");

        let files = JunctionFiles::of(running, Some(&(set_up.clone(), profile.clone())));
        assert_eq!(files.install, running);
        assert_eq!(files.played.as_ref().map(|(game, _)| game.dir.as_path()), Some(running));
        // Every active mount can override a model or definition, regardless of its category.
        assert_eq!(
            (files.map.as_str(), files.mods.clone()),
            ("europe", vec![PathBuf::from("mods/promods.scs"), PathBuf::from("mods/truck.scs")])
        );
        // Deferred packages must not look like the unmodded base game. Changing the active
        // package order invalidates the route's open resources without resolving archives here.
        let mut deferred = profile.clone();
        for item in &mut deferred.mods {
            item.files = None;
            item.problem = None;
            item.map = MapContent::default();
        }
        let lazy = JunctionFiles::of(running, Some(&(set_up.clone(), deferred.clone())));
        assert_eq!(lazy.unresolved, ["promods", "truck", "gone"]);
        assert_ne!(lazy, JunctionFiles::of(running, None));
        deferred.mods.swap(0, 1);
        assert_ne!(lazy, JunctionFiles::of(running, Some(&(set_up.clone(), deferred))));

        // Not worked out yet: the base game's map alone.
        let base = JunctionFiles::of(running, None);
        assert_eq!((base.map.as_str(), base.mods.len()), ("europe", 0));
        assert_ne!(base, files);

        // A save changes nothing read (the files stay open); other map mods do.
        let mut saved = profile.clone();
        saved.last_saved = Some(std::time::SystemTime::now());
        assert_eq!(JunctionFiles::of(running, Some(&(set_up.clone(), saved))), files);
        let profile_again = profile.clone();
        let mut other = profile;
        other.mods.push(a_mod("turkey", &["europe"], true));
        assert_ne!(JunctionFiles::of(running, Some(&(set_up.clone(), other))), files);

        // ATS running, the profile played ETS2's (ATS not set up yet): ATS's base map alone.
        let ats = std::env::temp_dir().join(format!("westplay-junctions-ats-{}", std::process::id()));
        std::fs::create_dir_all(ats.join("bin").join("win_x64")).unwrap();
        std::fs::write(ats.join("base.scs"), b"").unwrap();
        std::fs::write(ats.join("bin").join("win_x64").join("amtrucks.exe"), b"").unwrap();
        let in_ats = JunctionFiles::of(&ats, Some(&(set_up, profile_again)));
        assert_eq!(
            (in_ats.base, in_ats.map.as_str(), in_ats.mods.len(), in_ats.played.is_none()),
            ("usa", "usa", 0, true)
        );
        let _ = std::fs::remove_dir_all(&ats);
    }
}
