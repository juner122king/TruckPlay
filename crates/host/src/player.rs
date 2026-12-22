//! What WestPlay takes from the player's game files, watched while it runs: from the newest save of the
//! profile the game has selected (or the save it last wrote: `westplay_mapdata::save`), the garages they own; from that save's profile, the mods they play
//! with (a map WestPlay doesn't allow) and its time zones option (the profile's `config.cfg`); from the
//! game's config, its language. The game saves often (autosaves as the player drives), so a garage bought
//! shows as theirs on the map soon after. Read off the host's own thread (decrypting and reading a save
//! takes a moment), and only when a newer save appears or the profile's options are saved. For a truck whose
//! speakers come with its parts, the speakers of the parts the save has on it (fitted.rs), found again when the
//! truck or its parts change.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use westplay_mapdata::economy::{self, EconomyCatalog, JobMarketSnapshot, SnapshotMeta};
use westplay_mapdata::engine::EngineProfile;
use westplay_mapdata::locale;
use westplay_mapdata::save::{self, CompanySnapshot, Garages, RawJobMarket};
use westplay_mapdata::used_trucks::{UsedTruckDefResolver, infer_spec_from_paths};
use westplay_setup::game::Kind;
use westplay_setup::profiles::{self, find_mod, is_hvt_map};
use westplay_setup::{game, places};
use westplay_shared::{BridgeMapping, GAME_ACTION_KEY_COUNT, TruckInfo};

use crate::fitted::{self, SavedTruck};
use crate::game_action::{
    DisplayBindings, parse_controls_keybinds, parse_display_bindings, parse_display_keybind, vk_display_name,
};
use crate::speakers::{self, Speaker};

/// How often to look for a newer save during normal driving.
const CHECK_EVERY: Duration = Duration::from_secs(3);
/// How often to look for saves when no game is connected (after the initial startup scan).
const IDLE_CHECK_EVERY: Duration = Duration::from_secs(30);
/// How often to poll during a burst refresh window (after Quick Save or job completion).
const BURST_CHECK_EVERY: Duration = Duration::from_millis(250);

/// What each newer save says.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Player {
    pub garages: Garages,
    /// Company financial status, owned garage details, hired AI drivers, and used-truck market listings.
    pub company: CompanySnapshot,
    /// Keyboard bindings parsed from `controls.sii` for Phone game actions (`0` = game default).
    pub keybinds: [u32; GAME_ACTION_KEY_COUNT],
    /// Keyboard VK bound to `mix display` (Dashboard Display Mode) in `controls.sii` (`0` = game default `I`).
    pub display_key_vk: u32,
    /// Full `mix display` bindings (keyboard, mouse, DirectInput wheels, XInput gamepads) parsed from `controls.sii`.
    pub display_bindings: DisplayBindings,
    /// The player's profile plays on a map by HVT (Heavy Vehicles Turkey), which WestPlay doesn't allow.
    pub hvt_map: bool,
    /// The game's language (`tr_tr`…), from its config.
    pub language: Option<String>,
    /// The profile has the game's time zones on (Options › Gameplay › Time zones: "Only time" or "Full
    /// info"): the game's clock shows the time of the country the truck is in.
    pub time_zones: bool,
    /// The profile's units (Options › Regional settings): miles and mph (`true`), or kilometres and km/h;
    /// `None` when its options don't say.
    pub mph: Option<bool>,
}

/// The speakers of the parts of the truck the SDK names (`None`: not found in the save, or no part with any).
#[derive(Clone, Debug, PartialEq)]
pub struct PartSpeakers {
    pub truck: TruckInfo,
    pub speakers: Option<Vec<Speaker>>,
}

/// Fitted engine configuration for the current truck (`None` when not found in `game.sii` or unreadable).
#[derive(Clone, Debug, PartialEq)]
pub struct TruckEngine {
    pub truck: TruckInfo,
    pub engine: Option<EngineProfile>,
}

enum WatchCommand {
    Truck(Box<TruckInfo>),
    Refresh(Duration),
    UiLanguage(Option<String>),
}

#[derive(PartialEq, Eq)]
struct CatalogKey {
    kind: Kind,
    game_dir: Option<PathBuf>,
    mod_files: Vec<PathBuf>,
    language: Option<String>,
}

pub struct PlayerWatch {
    pub updates: Receiver<Player>,
    pub speakers: Receiver<PartSpeakers>,
    pub engines: Receiver<TruckEngine>,
    pub job_markets: Receiver<JobMarketSnapshot>,
    commands: Sender<WatchCommand>,
}

impl PlayerWatch {
    /// The truck the player is in now (the SDK's), for its parts' speakers.
    pub fn truck(&self, truck: TruckInfo) {
        let _ = self.commands.send(WatchCommand::Truck(Box::new(truck)));
    }

    /// Wakes the watcher immediately and polls for a new save at 250ms cadence for up to `burst`.
    pub fn request_refresh(&self, burst: Duration) {
        let _ = self.commands.send(WatchCommand::Refresh(burst));
    }

    /// Updates the preferred UI language override (`zh_cn`, `en_us`, or `None` for the game's language).
    pub fn set_ui_language(&self, language: Option<String>) {
        let _ = self.commands.send(WatchCommand::UiLanguage(language));
    }

    /// Watches the files of the game the plugin says it's in (`bridge`); before any game runs, ETS2's, and after
    /// one closes, the last one's.
    pub fn start(bridge: Arc<BridgeMapping>, initial_ui_language: Option<String>) -> Self {
        let (sender, updates) = mpsc::channel();
        let (speakers_sender, speakers) = mpsc::channel();
        let (engine_sender, engines) = mpsc::channel();
        let (market_sender, job_markets) = mpsc::channel();
        let (commands, cmd_rx) = mpsc::channel::<WatchCommand>();
        let _ = std::thread::Builder::new().name("westplay-player".into()).spawn(move || {
            // The game's Documents folder, and for the mods a profile plays its Workshop folder and version (if
            // it's found): looked for again as the game played changes.
            let mut kind = Kind::Ets2;
            let mut documents = places::game_documents(kind);
            let mut game = game::find(kind).into_iter().next();
            let mut last: Option<(PathBuf, SystemTime, Option<SystemTime>, Option<SystemTime>)> = None;
            let mut ui_language = initial_ui_language;
            let mut burst_until: Option<Instant> = None;
            // Cached economy & cargo catalog, rebuilt only when game, active mods, or resolved language changes.
            let mut catalog_key: Option<CatalogKey> = None;
            let mut catalog = EconomyCatalog::fallback(false);
            let mut used_truck_resolver: Option<UsedTruckDefResolver> = None;
            let mut last_market: Option<(RawJobMarket, SnapshotMeta, Option<String>)> = None;
            // The truck the player is in, the save's trucks and the profile's mods' files (in load order), and
            // what the parts' speakers were last found from.
            let mut truck: Option<TruckInfo> = None;
            let mut saved: Vec<SavedTruck> = Vec::new();
            let mut mod_files: Vec<PathBuf> = Vec::new();
            let mut found_from: Option<(TruckInfo, Option<SavedTruck>, Vec<PathBuf>)> = None;
            let mut found_engine_from: Option<(String, Option<String>, Vec<PathBuf>)> = None;
            loop {
                let game_connected = bridge.bridge().plugin.pid.load(Ordering::Relaxed) != 0;
                if let Some(played) = Kind::of_bridge(bridge.bridge().plugin.game.load(Ordering::Acquire))
                    && played != kind
                {
                    kind = played;
                    documents = places::game_documents(kind);
                    game = game::find(kind).into_iter().next();
                    // Its saves, its trucks, its mods, and its economy catalog, from the start.
                    (last, saved, mod_files, found_from, found_engine_from) =
                        (None, Vec::new(), Vec::new(), None, None);
                    (catalog_key, last_market) = (None, None);
                    used_truck_resolver = None;
                    catalog = EconomyCatalog::fallback(kind == Kind::Ats);
                    log!("player: {} ({:?})", kind.name(), documents.as_deref().map(Path::display));
                }
                // Steam Cloud keeps the game's profiles under the signed-in Steam account's `userdata`.
                let userdata = places::steam_user();
                // The newest save of the profile the game has selected (its log), else the newest of all.
                let latest = documents.as_deref().and_then(|dir| {
                    let selected = profiles::selected(dir);
                    let of_selected = selected.as_deref().and_then(|name| {
                        save::latest_of(dir, userdata.as_deref(), kind.steam_app(), |folder| {
                            profiles::name_from_folder(folder).as_deref() == Some(name)
                        })
                    });
                    of_selected.or_else(|| save::latest(dir, userdata.as_deref(), kind.steam_app()))
                });
                let stamped = latest.and_then(|path| Some((std::fs::metadata(&path).ok()?.modified().ok()?, path)));
                // The profile's options and keybinds are saved apart from its saves.
                let options = stamped.as_ref().and_then(|(_, path)| profile_config(path));
                let options_written = options.as_deref().and_then(|file| std::fs::metadata(file).ok()?.modified().ok());
                let controls_path = stamped
                    .as_ref()
                    .and_then(|(_, path)| profile_controls(path, documents.as_deref()));
                let controls_written =
                    controls_path.as_deref().and_then(|file| std::fs::metadata(file).ok()?.modified().ok());

                if let Some((modified, path)) = stamped
                    && last.as_ref() != Some(&(path.clone(), modified, options_written, controls_written))
                {
                    let save_changed = last.as_ref().is_none_or(|(p, m, _, _)| p != &path || *m != modified);
                    match read_units(&path) {
                        Ok(units) => {
                            let profile_units = save::profile_of(&path).and_then(|profile| read_units(&profile).ok());
                            let mods = profile_units.as_deref().map(save::active_mods).unwrap_or_default();
                            let mod_dir = documents.as_deref().map(|dir| dir.join("mod")).unwrap_or_default();
                            let found: Vec<_> =
                                mods.iter().map(|listed| find_mod(kind, listed, game.as_ref(), &mod_dir)).collect();
                            // HVT's maps by their name, or (any name) by what's in them and who made them.
                            let hvt_map =
                                mods.iter().zip(&found).any(|(listed, m)| is_hvt_map(listed) || m.is_hvt_map());
                            saved = fitted::saved_trucks(&units);
                            mod_files = found.into_iter().filter_map(|m| m.files).collect();
                            let config = options.as_deref().and_then(|file| std::fs::read_to_string(file).ok());
                            let controls_text =
                                controls_path.as_deref().and_then(|file| std::fs::read_to_string(file).ok());
                            let keybinds = controls_text.as_deref().map(parse_controls_keybinds).unwrap_or_default();
                            let display_key_vk = controls_text.as_deref().map(parse_display_keybind).unwrap_or(0);
                            let display_bindings =
                                controls_text.as_deref().map(parse_display_bindings).unwrap_or_default();
                            if let Some(cp) = &controls_path {
                                log!(
                                    "cluster: display bindings from {}: {}",
                                    cp.display(),
                                    display_bindings.summary()
                                );
                            }
                            let game_lang = documents.as_deref().and_then(game_language);
                            // Refresh EconomyCatalog and UsedTruckDefResolver if game, active mods, or resolved language changed.
                            let effective_lang = ui_language.clone().or_else(|| game_lang.clone());
                            let next_key = CatalogKey {
                                kind,
                                game_dir: game.as_ref().map(|g| g.dir.clone()),
                                mod_files: mod_files.clone(),
                                language: effective_lang.clone(),
                            };
                            if catalog_key.as_ref() != Some(&next_key) {
                                catalog = load_economy_catalog(
                                    kind,
                                    game.as_ref().map(|g| g.dir.as_path()),
                                    &mod_files,
                                    effective_lang.as_deref(),
                                );
                                used_truck_resolver = load_used_truck_resolver(
                                    game.as_ref().map(|g| g.dir.as_path()),
                                    &mod_files,
                                    effective_lang.as_deref(),
                                );
                                catalog_key = Some(next_key);
                            }

                            let mut company = save::company_snapshot(&units, profile_units.as_deref());
                            if let Some(diag) = &company.used_truck_market.diagnostic {
                                log!("used_trucks: {diag}");
                            }
                            if !company.used_trucks.is_empty() {
                                if let Some(resolver) = used_truck_resolver.as_mut() {
                                    resolver.enrich_offers(&mut company.used_trucks);
                                } else {
                                    for offer in &mut company.used_trucks {
                                        offer.spec = Some(infer_spec_from_paths(&offer.model, &offer.accessory_paths));
                                    }
                                }
                                let from_def = company
                                    .used_trucks
                                    .iter()
                                    .filter(|o| o.spec.as_ref().is_some_and(|s| s.from_def))
                                    .count();
                                log!(
                                    "used_trucks: {} offer(s) parsed ({from_def} enriched from def)",
                                    company.used_trucks.len()
                                );
                            }

                            let player = Player {
                                garages: save::garages(&units),
                                company,
                                keybinds,
                                display_key_vk,
                                display_bindings,
                                hvt_map,
                                language: game_lang.clone(),
                                time_zones: config.as_deref().is_some_and(time_zones),
                                mph: config.as_deref().and_then(mph),
                            };
                            if sender.send(player).is_err() {
                                return;
                            }

                            let raw_market = save::raw_job_market(&units);
                            let meta = SnapshotMeta {
                                save_timestamp_ms: modified
                                    .duration_since(UNIX_EPOCH)
                                    .map_or(0, |d| d.as_millis() as u64),
                                save_slot: path
                                    .parent()
                                    .and_then(|p| p.file_name())
                                    .and_then(|n| n.to_str())
                                    .unwrap_or("autosave")
                                    .to_owned(),
                                quick_save_bound: keybinds[5] != 0,
                                quick_save_key_label: vk_display_name(keybinds[5]),
                            };
                            let snapshot = catalog.build_job_market(&raw_market, meta.clone());
                            log!(
                                "job_market: {} offers from {} (level {}, quicksave={:?})",
                                snapshot.offers.len(),
                                meta.save_slot,
                                snapshot.player_level,
                                meta.quick_save_key_label
                            );
                            last_market = Some((raw_market, meta, game_lang));
                            if market_sender.send(snapshot).is_err() {
                                return;
                            }
                            if save_changed {
                                burst_until = None;
                            }
                            last = Some((path, modified, options_written, controls_written));
                        }
                        Err(error) => {
                            log!("save {}: {error}", path.display());
                            // During a burst refresh window the game may still be flushing `game.sii`; leave
                            // `last` unset so the next 250ms tick retries cleanly once writing finishes.
                            if burst_until.is_none() {
                                last = Some((path, modified, options_written, controls_written));
                            }
                        }
                    }
                }
                // The speakers and engine configuration of the truck's parts, found again when the truck, its parts,
                // or the active mods change.
                if let (Some(truck), Some(game)) = (truck, game.as_ref()) {
                    let saved_truck = fitted::find(&saved, &truck).cloned();
                    if speakers::by_parts(truck.id.as_str()) {
                        let from = (truck, saved_truck.clone(), mod_files.clone());
                        if found_from.as_ref() != Some(&from) {
                            let speakers = part_speakers(&truck, from.1.as_ref(), &game.dir, &mod_files);
                            found_from = Some(from);
                            if speakers_sender.send(PartSpeakers { truck, speakers }).is_err() {
                                return;
                            }
                        }
                    }
                    let engine_path = saved_truck.as_ref().and_then(fitted::engine_part).map(str::to_owned);
                    let engine_key = (truck.id.as_str().to_owned(), engine_path, mod_files.clone());
                    if found_engine_from.as_ref() != Some(&engine_key) {
                        let engine = part_engine(&truck, saved_truck.as_ref(), &game.dir, &mod_files);
                        found_engine_from = Some(engine_key);
                        if engine_sender.send(TruckEngine { truck, engine }).is_err() {
                            return;
                        }
                    }
                }
                // Wait for the next command or the next poll interval (250ms while bursting, 3s while driving, 30s idle).
                let base_wait = if game_connected { CHECK_EVERY } else { IDLE_CHECK_EVERY };
                let wait = match burst_until {
                    Some(until) => match until.checked_duration_since(Instant::now()) {
                        Some(rem) if !rem.is_zero() => rem.min(BURST_CHECK_EVERY),
                        _ => {
                            burst_until = None;
                            base_wait
                        }
                    },
                    None => base_wait,
                };
                match cmd_rx.recv_timeout(wait) {
                    Ok(first) => {
                        let mut lang_changed = false;
                        for cmd in std::iter::once(first).chain(cmd_rx.try_iter()) {
                            match cmd {
                                WatchCommand::Truck(t) => truck = Some(*t),
                                WatchCommand::Refresh(burst) => {
                                    let deadline = Instant::now() + burst;
                                    burst_until = Some(burst_until.map_or(deadline, |prev| prev.max(deadline)));
                                }
                                WatchCommand::UiLanguage(lang) => {
                                    if ui_language != lang {
                                        ui_language = lang;
                                        lang_changed = true;
                                    }
                                }
                            }
                        }
                        if lang_changed && let Some((raw, meta, game_lang)) = &last_market {
                            let effective_lang = ui_language.clone().or_else(|| game_lang.clone());
                            let next_key = CatalogKey {
                                kind,
                                game_dir: game.as_ref().map(|g| g.dir.clone()),
                                mod_files: mod_files.clone(),
                                language: effective_lang.clone(),
                            };
                            if catalog_key.as_ref() != Some(&next_key) {
                                catalog = load_economy_catalog(
                                    kind,
                                    game.as_ref().map(|g| g.dir.as_path()),
                                    &mod_files,
                                    effective_lang.as_deref(),
                                );
                                used_truck_resolver = load_used_truck_resolver(
                                    game.as_ref().map(|g| g.dir.as_path()),
                                    &mod_files,
                                    effective_lang.as_deref(),
                                );
                                catalog_key = Some(next_key);
                            }
                            let snapshot = catalog.build_job_market(raw, meta.clone());
                            if market_sender.send(snapshot).is_err() {
                                return;
                            }
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
        });
        Self { updates, speakers, engines, job_markets, commands }
    }
}

fn load_economy_catalog(
    kind: Kind,
    game_dir: Option<&Path>,
    mod_files: &[PathBuf],
    language: Option<&str>,
) -> EconomyCatalog {
    let is_ats = kind == Kind::Ats;
    let Some(dir) = game_dir else {
        return EconomyCatalog::fallback(is_ats);
    };
    let started = Instant::now();
    match economy::mount_economy_files(dir, mod_files) {
        Ok(files) => {
            let catalog = EconomyCatalog::load(&files, language, is_ats);
            log!(
                "economy: loaded {} cargoes, {} companies, {} cities ({:?}) in {:.0} ms",
                catalog.cargoes.len(),
                catalog.companies.len(),
                catalog.cities.len(),
                language,
                started.elapsed().as_secs_f32() * 1000.0
            );
            catalog
        }
        Err(error) => {
            log!("economy: couldn't mount {}: {error}", dir.display());
            EconomyCatalog::fallback(is_ats)
        }
    }
}

fn load_used_truck_resolver(
    game_dir: Option<&Path>,
    mod_files: &[PathBuf],
    language: Option<&str>,
) -> Option<UsedTruckDefResolver> {
    let dir = game_dir?;
    let started = Instant::now();
    match UsedTruckDefResolver::load(dir, mod_files, language) {
        Ok(resolver) => {
            log!(
                "used_trucks: mounted def resolver ({:?}) in {:.0} ms",
                language,
                started.elapsed().as_secs_f32() * 1000.0
            );
            Some(resolver)
        }
        Err(error) => {
            log!("used_trucks: couldn't mount {}: {error}", dir.display());
            None
        }
    }
}

/// The speakers of `truck`'s parts as `saved` (the save's of it) has them, read from the game in `game_dir` and the
/// mods' `mod_files`; `None` (said in the log) if it isn't in the save or none of its parts has speakers.
fn part_speakers(
    truck: &TruckInfo,
    saved: Option<&SavedTruck>,
    game_dir: &Path,
    mod_files: &[PathBuf],
) -> Option<Vec<Speaker>> {
    let name = format!("{} ({})", truck.id.as_str(), truck.plate.as_str());
    let Some(saved) = saved else {
        log!("speakers: {name} isn't in the save yet");
        return None;
    };
    let started = Instant::now();
    let found =
        fitted::mount(game_dir, mod_files, &saved.model).and_then(|files| fitted::speakers(&files, saved, truck.head));
    let took = started.elapsed().as_secs_f32();
    match found {
        Ok(Some(fitted)) => {
            log!(
                "speakers: {name}, {} from its parts in {took:.1} s: {}",
                fitted.speakers.len(),
                fitted.parts.join(", ")
            );
            Some(fitted.speakers)
        }
        Ok(None) => {
            log!("speakers: {name}: none of its parts has speakers known ({took:.1} s)");
            None
        }
        Err(error) => {
            log!("speakers: {name}: its parts couldn't be read: {error}");
            None
        }
    }
}

/// Reads the fitted engine's [`EngineProfile`] for `truck` from game/mod archives; `None` if unsaved or unreadable.
fn part_engine(
    truck: &TruckInfo,
    saved: Option<&SavedTruck>,
    game_dir: &Path,
    mod_files: &[PathBuf],
) -> Option<EngineProfile> {
    let vehicle_id = truck.id.as_str();
    if vehicle_id.is_empty() {
        return None;
    }
    let saved = saved?;
    let engine_path = fitted::engine_part(saved)?;
    let started = Instant::now();
    let found = fitted::mount_for_engine(game_dir, mod_files, &saved.model, engine_path)
        .and_then(|files| fitted::engine_profile(&files, saved, vehicle_id));
    let took_ms = started.elapsed().as_secs_f32() * 1000.0;
    match found {
        Ok(Some(profile)) => {
            log!(
                "engine: {} ({}) eco={:.0}-{:.0} red={:.0} limit={:.0} ({:?}) in {:.0} ms",
                vehicle_id,
                profile.data_path,
                profile.eco_rpm[0],
                profile.eco_rpm[1],
                profile.redline_rpm,
                profile.rpm_limit,
                profile.source,
                took_ms
            );
            Some(profile)
        }
        Ok(None) => {
            log!("engine: {vehicle_id}: {engine_path} had no engine unit ({took_ms:.0} ms)");
            None
        }
        Err(error) => {
            log!("engine: {vehicle_id}: couldn't read {engine_path}: {error}");
            None
        }
    }
}

fn read_units(path: &Path) -> Result<Vec<westplay_mapdata::sii::Unit>, String> {
    let data = std::fs::read(path).map_err(|e| e.to_string())?;
    save::read(&data).map_err(|e| e.to_string())
}

/// The game's language, from its config (`uset g_lang_init "tr_tr"`).
fn game_language(game_documents: &Path) -> Option<String> {
    locale::game_language(&std::fs::read_to_string(game_documents.join("config.cfg")).ok()?)
}

/// The options file of a save's profile (`profiles/<profile>/config.cfg`).
fn profile_config(save: &Path) -> Option<PathBuf> {
    Some(save::profile_of(save)?.parent()?.join("config.cfg"))
}

/// The keybindings file of a save's profile (`profiles/<profile>/controls.sii`, or for Steam Cloud saves
/// `Documents/<Game>/steam_profiles/<profile>/controls.sii`).
fn profile_controls(save: &Path, documents: Option<&Path>) -> Option<PathBuf> {
    let profile_dir = save::profile_of(save)?.parent()?.to_path_buf();
    let local = profile_dir.join("controls.sii");
    if local.is_file() {
        return Some(local);
    }
    if let (Some(docs), Some(folder)) = (documents, profile_dir.file_name()) {
        for kind in ["steam_profiles", "profiles"] {
            let candidate = docs.join(kind).join(folder).join("controls.sii");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    Some(local)
}

/// Whether a profile's options (its `config.cfg`) are in miles: `uset g_mph "1"` (the game's UK and USA regional
/// profiles: def/regional_settings), `"0"` kilometres (Europe's); `None` when not written.
fn mph(config: &str) -> Option<bool> {
    config.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        (words.next() == Some("uset") && words.next() == Some("g_mph"))
            .then(|| words.next().map(|value| value.trim_matches('"') == "1"))
            .flatten()
    })
}

/// Whether a profile's options (its `config.cfg`) have the game's time zones on: `uset g_time_zones "1"`
/// ("Only time") or `"2"` ("Full info"); `"0"`, or none written, is off.
fn time_zones(config: &str) -> bool {
    config.lines().any(|line| {
        let mut words = line.split_whitespace();
        words.next() == Some("uset")
            && words.next() == Some("g_time_zones")
            && words.next().is_some_and(|value| !matches!(value.trim_matches('"'), "" | "0"))
    })
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    #[test]
    fn reads_whether_the_profile_is_in_miles() {
        assert_eq!(
            super::mph(
                "uset g_hud_speed_limit \"1\"
uset g_mph \"1\"
"
            ),
            Some(true)
        );
        assert_eq!(
            super::mph(
                "uset g_mph \"0\"
"
            ),
            Some(false)
        );
        assert_eq!(
            super::mph(
                "uset g_mpg \"2\"
uset g_lang_init \"tr_tr\"
"
            ),
            None
        );
    }

    #[test]
    fn reads_whether_the_profile_has_time_zones_on() {
        assert!(!super::time_zones("uset g_hud_speed_limit \"1\"\nuset g_time_zones \"0\"\n"));
        assert!(super::time_zones("uset g_time_zones \"1\"\r\n"));
        assert!(super::time_zones("uset g_heavy_cargo_popup \"1\"\nuset g_time_zones \"2\"\n"));
        assert!(!super::time_zones("uset g_lang_init \"tr_tr\"\n"));
    }

    #[test]
    fn finds_the_options_of_a_saves_profile() {
        assert_eq!(
            super::profile_config(Path::new("profiles/57/save/autosave/game.sii")),
            Some(PathBuf::from("profiles/57/config.cfg"))
        );
    }

    #[test]
    fn finds_steam_cloud_controls_in_documents_steam_profiles() {
        let root = std::env::temp_dir().join(format!("westplay-cloud-controls-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let save_path = root.join("userdata/123/227300/remote/profiles/ABCD/save/autosave/game.sii");
        let docs_dir = root.join("Documents/Euro Truck Simulator 2");
        let steam_controls = docs_dir.join("steam_profiles/ABCD/controls.sii");
        std::fs::create_dir_all(save_path.parent().unwrap()).unwrap();
        std::fs::create_dir_all(steam_controls.parent().unwrap()).unwrap();
        std::fs::write(save_path.parent().unwrap().parent().unwrap().parent().unwrap().join("profile.sii"), "").unwrap();
        std::fs::write(&steam_controls, "SiiNunit { }").unwrap();

        assert_eq!(super::profile_controls(&save_path, Some(&docs_dir)), Some(steam_controls));
        let _ = std::fs::remove_dir_all(&root);
    }
}
