//! WestPlay host: renders the in-cabin UI in an offscreen WebView2 and feeds it to the game plugin.
//!
//! [`run`] owns one STA thread: it pumps window messages for WebView2, keeps the capture pipeline on the
//! game's GPU, forwards telemetry from the bridge to the page, and beats the host heartbeat.

#[macro_use]
pub mod log;
mod apple_music;
mod bilibili;
mod brightness;
pub mod browser;
mod camera;
mod capture;
mod cluster;
pub mod companion_window;
mod cursor;
pub mod customize;
mod dev_window;
mod display_input;
mod douyin;
pub mod fitted;
mod game_action;
mod game_settings;
mod gpu;
#[cfg(test)]
mod gpu_contention;
pub mod graphics;
mod handover;
mod hongguo;
mod lan;
mod lyrics;
mod map_process;
mod map_tasks;
pub mod maps;
mod music_folder;
mod netease;
mod performance;
mod planner;
mod play_log;
mod player;
mod pointer;
mod qqmusic;
mod resources;
pub mod route;
mod route_change;
mod safari;
pub mod settings;
mod signin;
pub mod speakers;
pub mod startup;
mod typing;
mod weather;
mod webview;
mod worker;
mod ximalaya;
mod youtube;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::{Duration, Instant};

use westplay_shared::{
    BridgeMapping, GAMEPLAY_EVENT_JOB_CANCELLED, GAMEPLAY_EVENT_JOB_DELIVERED, GameActionAnswer, JobInfo, Keybind,
    Telemetry, TruckInfo, screen_layouts,
};
use windows::Win32::Foundation::LUID;
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
use windows::Win32::UI::WindowsAndMessaging::{DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage};

use capture::Capture;
use gpu::{Gpu, SharedFrame};
use player::{PartSpeakers, Player, PlayerWatch};
use pointer::Pointer;
use route::{RouteUpdate, RouteWatch};
use settings::SharedSettings;
use weather::{Sky, Weather, WeatherWatch};
use webview::{OffscreenWebView, Stage};
use westplay_mapdata::junctions::Turn;

pub use webview::{Error, wait_for_browsers};
/// Size the cabin page is rendered at: the size of the frames the plugin copies into the screen textures.
pub use westplay_shared::{SCREEN_HEIGHT, SCREEN_WIDTH};

/// Built-in page used when no UI URL is given: shows that frames and telemetry arrive.
pub const TEST_PAGE: &str = include_str!("test_page.html");

#[derive(Clone)]
pub enum Content {
    Url(String),
    Html(String),
    /// A built UI folder, served at `https://westplay.cabin/` through a WebView2 virtual host.
    Folder {
        root: PathBuf,
        page: String,
    },
}

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum MobileWebUiStatus {
    #[default]
    Off,
    Running {
        pairing_url: Option<String>,
        cluster_pairing_url: Option<String>,
    },
    Error {
        message: String,
    },
}

/// Host health, reported about once per second.
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub webview_version: String,
    pub mobile_web_ui: MobileWebUiStatus,
    /// The GPU frames are handed to the game on (the game's, once it runs).
    pub adapter: Option<String>,
    /// The GPU the cab is drawn on, and the game's (`None` until the game runs).
    pub cab_adapter: Option<String>,
    pub game_adapter: Option<String>,
    /// The PC's GPUs, for the player to choose the cab's (the high-performance ones first).
    pub adapters: Vec<graphics::Adapter>,
    pub frames_per_second: u64,
    pub dropped_total: u64,
    pub game_connected: bool,
    /// Which game is connected (`None`: none, or a plugin that doesn't say).
    pub game: Option<westplay_setup::game::Kind>,
    pub screen_drawing: bool,
    /// Digital instrument cluster live status (reported to both Companion and in-cabin Cluster app).
    pub cluster_drawing: bool,
    pub cluster_fps: u64,
    pub cluster_supported: Option<bool>,
    pub cluster_active_design: settings::ClusterDesign,
    pub cluster_vehicle: Option<String>,
    /// Whether the truck the player is in is one WestPlay shows in, as the plugin last saw (`None`: not known yet,
    /// or no game).
    pub truck_supported: Option<bool>,
    /// The coach the player drives: how many speakers its passengers' set plays through (its body's, from the
    /// save's fitted parts). `None` in a truck, with no game, or before the coach's parts are read: the companion's
    /// Coach speakers greyed out then (owner 2026-11-13).
    pub coach_speakers: Option<u32>,
    /// Whether the game runs as administrator: WestPlay can't read its route, guidance or weather then
    /// ([`is_elevated`]), and the player is told to start it normally.
    pub game_elevated: bool,
    /// Whether WestPlay is open on the truck's screen (otherwise the truck's original screen shows, with
    /// WestPlay's button to come back), as the cabin page last said; `None` until it has.
    pub westplay_open: Option<bool>,
    /// Whether YouTube is signed in, as its page last said (`None`: not known, YouTube not run yet), and
    /// whether Google's sign-in window is open. Nothing else of the account.
    pub youtube_signed_in: Option<bool>,
    pub youtube_signing_in: bool,
    pub apple_music_signed_in: Option<bool>,
    pub apple_music_signing_in: bool,
    pub bilibili_signed_in: Option<bool>,
    pub bilibili_signing_in: bool,
    pub ximalaya_signed_in: Option<bool>,
    pub ximalaya_signing_in: bool,
    pub douyin_signed_in: Option<bool>,
    pub douyin_signing_in: bool,
    pub hongguo_signed_in: Option<bool>,
    pub hongguo_signing_in: bool,
    pub netease_signed_in: Option<bool>,
    pub netease_signing_in: bool,
    pub qqmusic_signed_in: Option<bool>,
    pub qqmusic_signing_in: bool,
    /// The map of the profile played: ready, being built, waiting for the game to close...
    pub map: maps::MapStatus,
    /// The map the cab shows: its folder in WestPlay's maps, and when it was built (the companion's
    /// onboarding shows it too).
    pub map_folder: Option<String>,
    pub map_built: Option<u64>,
    /// Every profile's map: ready, being built, to build, failed...
    pub profile_maps: Vec<maps::ProfileMap>,
    pub error: Option<String>,
}

/// The companion window's requests to sign in or out (or to know whether it
/// is), from any thread, for the host to carry out as the cab's apps would.
#[derive(Debug, Default)]
pub struct AccountRequests {
    pub youtube: AccountRequest,
    pub apple_music: AccountRequest,
    pub bilibili: AccountRequest,
    pub ximalaya: AccountRequest,
    pub douyin: AccountRequest,
    pub hongguo: AccountRequest,
    pub netease: AccountRequest,
    pub qqmusic: AccountRequest,
}

/// One service's request, the latest not carried out yet.
#[derive(Debug, Default)]
pub struct AccountRequest(AtomicU8);

/// What the companion asks of a service's sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccountAction {
    SignIn,
    SignOut,
    /// Run it (hidden), so whether it's signed in is known (the onboarding's sign-in steps, shown).
    Check,
}

impl AccountRequest {
    const NONE: u8 = 0;
    const SIGN_IN: u8 = 1;
    const SIGN_OUT: u8 = 2;
    const CHECK: u8 = 3;

    /// Asks for it (replacing a request not carried out yet).
    pub fn request(&self, action: AccountAction) {
        let value = match action {
            AccountAction::SignIn => Self::SIGN_IN,
            AccountAction::SignOut => Self::SIGN_OUT,
            AccountAction::Check => Self::CHECK,
        };
        self.0.store(value, Ordering::Release);
    }

    /// The latest request not carried out yet, if any.
    pub fn take(&self) -> Option<AccountAction> {
        match self.0.swap(Self::NONE, Ordering::AcqRel) {
            Self::SIGN_IN => Some(AccountAction::SignIn),
            Self::SIGN_OUT => Some(AccountAction::SignOut),
            Self::CHECK => Some(AccountAction::Check),
            _ => None,
        }
    }
}

/// A request to open or close WestPlay on the truck's screen (the companion window's switch), from any
/// thread, for the host to pass on to the cabin page, which owns that state (its sidebar's truck button and
/// its WestPlay button change it too).
#[derive(Debug, Default)]
pub struct OpenRequest(AtomicU8);

impl OpenRequest {
    const NONE: u8 = 0;
    const CLOSE: u8 = 1;
    const OPEN: u8 = 2;

    /// Asks for WestPlay to be opened or closed (replacing a request not passed on yet).
    pub fn request(&self, open: bool) {
        self.0.store(if open { Self::OPEN } else { Self::CLOSE }, Ordering::Release);
    }

    /// The latest request not passed on yet, if any.
    pub fn take(&self) -> Option<bool> {
        match self.0.swap(Self::NONE, Ordering::AcqRel) {
            Self::OPEN => Some(true),
            Self::CLOSE => Some(false),
            _ => None,
        }
    }
}

pub struct Config {
    pub width: u32,
    pub height: u32,
    pub content: Content,
    /// WebView2 user data (cache, cookies) lives here.
    pub data_dir: PathBuf,
    /// Requests to open or close WestPlay on the truck's screen, from any thread.
    pub open_request: Arc<OpenRequest>,
    /// Signing YouTube or Spotify in or out (or finding out whether it is), from the companion window.
    pub accounts: Arc<AccountRequests>,
    /// Called on the host thread about once per second, and right after WestPlay opens or closes.
    pub on_status: Box<dyn FnMut(&Status) + Send>,
    /// The player's settings; changes are applied as they happen.
    pub settings: Arc<SharedSettings>,
    /// Called when the cabin page changes a setting itself (its Settings' wallpaper), after it's applied: to
    /// keep it and tell the companion.
    pub on_settings: Box<dyn FnMut(&settings::Settings) + Send>,
    /// Bumped whenever the player's wallpapers or icon sets change (`customize`): the page is told again.
    pub customize_changed: Arc<std::sync::atomic::AtomicU64>,
    /// The game WestPlay is set up in (the companion's setup sets it): its map is built for the cab.
    pub game: Arc<maps::SetUpGame>,
    /// WestPlay's map builder (`westplay-maps.exe`), each map built in a process of its own; `None`: built in
    /// WestPlay's (a development build that hasn't built it).
    pub map_builder: Option<PathBuf>,
    /// Whether the companion desktop window is currently visible/unminimized (used to reduce idle work when hidden to tray).
    pub companion_visible: Arc<AtomicBool>,
}

struct Pipeline {
    gpu: Gpu,
    /// Holds the shared frame texture (and its name) alive.
    capture: Capture,
}

/// Runs until `stop` is set. Blocks the calling thread, which becomes the WebView2 UI thread.
pub fn run(mut config: Config, stop: Arc<AtomicBool>) -> Result<(), Error> {
    startup::mark("host: started");
    // SAFETY: COM on this thread, once, before anything on it uses COM (WebView2 needs a single-threaded
    // apartment).
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
    let bridge = Arc::new(BridgeMapping::open()?);
    let host = &bridge.bridge().host;
    host.pid.store(std::process::id(), Ordering::Release);
    startup::mark("host: game bridge open");

    let stage = Stage::new(config.width, config.height)?;
    // The GPU the cab is drawn on (graphics.rs): the player's choice, the game's if it's running, or Windows'
    // high-performance one. Every WebView of this run draws on it.
    let mut adapters = graphics::adapters();
    let mut chosen_gpu = config.settings.get().graphics.gpu;
    let cab_gpu = graphics::choose(chosen_gpu.as_deref(), game_adapter(&bridge), None, &adapters);
    webview::draw_on(cab_gpu.map(graphics::browser_argument));
    if let Some(luid) = cab_gpu {
        log!("the cab is drawn on {}", graphics::name_of(luid, &adapters).unwrap_or_default());
    }
    let webview = cab_webview(&stage, config.width, config.height, &config.data_dir.join("webview2"))?;
    stage.add(&webview, true)?;
    startup::mark("host: cabin browser (WebView2) ready");

    // Open a live synchronized desktop window for UI development and real-time testing.
    let _dev_window = if cfg!(debug_assertions) || std::env::var("WESTPLAY_DEV_WINDOW").is_ok() {
        match dev_window::DevWindow::open(&stage, &webview, config.width, config.height) {
            Ok(window) => {
                log!("live cabin dev window opened on desktop (F12: DevTools, F5: Reload)");
                Some(window)
            }
            Err(e) => {
                log!("couldn't open live cabin dev window: {e}");
                None
            }
        }
    } else {
        None
    };
    // Prepare virtual-host directories and register mappings BEFORE navigating so initial page scripts
    // never race against unregistered `westplay.maps` / `westplay.customize` origins.
    let maps_dir = config.data_dir.join("maps");
    let customize_dir = config.data_dir.join(customize::FOLDER);
    let music_covers = config.data_dir.join("music-covers");
    let safari_pictures = config.data_dir.join("safari-tabs");
    for dir in [&maps_dir, &customize_dir, &music_covers, &safari_pictures] {
        let _ = std::fs::create_dir_all(dir);
    }
    webview.map_folder_to_any_page("westplay.maps", &maps_dir)?;
    webview.map_folder_to_any_page("westplay.customize", &customize_dir)?;
    webview.map_folder_to_any_page(music_folder::COVERS_HOST, &music_covers)?;
    webview.map_folder_to_any_page(safari::TABS_HOST, &safari_pictures)?;
    let music_watch = music_folder::FolderWatch::start(music_covers);
    let map_watch = maps::MapWatch::start(
        maps_dir.clone(),
        config.game.clone(),
        config.settings.clone(),
        config.map_builder.clone(),
    );

    match &config.content {
        Content::Url(url) => webview.navigate(url)?,
        Content::Html(html) => webview.navigate_to_string(html)?,
        Content::Folder { root, page } => {
            webview.map_folder("westplay.cabin", root)?;
            webview.navigate(&format!("https://westplay.cabin/{page}"))?;
        }
    }
    startup::mark("host: cabin page requested");
    // What WestPlay costs while the game runs, in the log each minute (performance.rs).
    let mut meter = performance::Meter::new(match &config.content {
        Content::Url(url) => performance::host_of(url).unwrap_or_default(),
        Content::Html(_) => String::new(),
        Content::Folder { .. } => "westplay.cabin".to_string(),
    });
    // The folders and their media as last listed (sent again when the page reloads).
    let mut music_folders = music_folder::Folders::default();
    let mut music_listing: Option<String> = None;
    let (customize_list, customize_listed) = std::sync::mpsc::channel::<String>();
    let mut customize_posted: Option<u64> = None;
    let mut customize_message: Option<String> = None;
    let mut map_shown: (Option<String>, Option<u64>) = (None, None);
    let mut status = Status {
        webview_version: webview.version.clone(),
        cab_adapter: cab_gpu.and_then(|luid| graphics::name_of(luid, &adapters)),
        adapters: adapters.clone(),
        ..Default::default()
    };

    let mut pipeline: Option<Pipeline> = None;
    let mut cluster_host = cluster::ClusterHost::default();
    let mut generation_counter = 0u32;
    let mut last_check = Instant::now() - Duration::from_secs(10);
    let mut last_stats = Instant::now();
    let mut last_telemetry_post = Instant::now();
    let mut last_telemetry_sent_at = Instant::now() - Duration::from_secs(1);
    // TruckersMP's players around the player (the plugin's, from TruckersMP's SDK), as last sent: the game
    // frame they're from, and when that was last sent.
    let mut nearby_sent: Option<u64> = None;
    let mut last_nearby_post = Instant::now();
    let mut last_nearby_msg: Option<String> = None;
    let mut semaphores_sent: Option<u64> = None;
    let mut last_semaphores_post = Instant::now();
    let mut last_semaphores_msg: Option<String> = None;
    let mut traffic_sent: Option<u64> = None;
    let mut last_traffic_post = Instant::now();
    let mut last_traffic_msg: Option<String> = None;
    let mut last_cluster_feed_mode: Option<(settings::ClusterDesign, settings::ClusterCenter)> = None;
    let mut cluster_media_message: Option<String> = None;
    let mut cluster_nav_message: Option<String> = None;
    let mut last_cluster_status_msg: Option<String> = None;
    let mut cluster_cycle_presses = bridge.bridge().plugin.cluster_cycle_presses.load(Ordering::Acquire);
    let mut last_cluster_cycle_at: Option<Instant> = None;
    let mut display_input = display_input::DisplayInputWatcher::default();
    let mut last_telemetry: Option<Telemetry> = None;
    let mut last_truck: Option<TruckInfo> = None;
    let mut last_job: Option<JobInfo> = None;
    let mut last_layout: Option<u32> = None;
    // The game's menu gone while it's still paused (`camera::MenuGone`), and as last told to the page.
    let mut menu = camera::MenuGone::default();
    let mut menu_gone = false;
    // Whether the camera was outside the cab, as last said in the log.
    let mut was_outside = false;
    // The players' tone (the cab's Settings › Equalizer), passed on with the cab ([`settings::SoundSettings`]).
    let mut equalizer = config.settings.get().sound.playing();
    // The music's spectrum wanted by the cab (its Equalizer open): asked of the players with the cab.
    let mut spectrum = false;
    // The screen's light (`brightness.rs`), as the page's Settings set it: full till it says.
    let mut screen_light = 1.0;
    // Where the page is on the frame (`westplay_shared::page_place`): the whole frame until a screen asks for another
    // shape, or a bus's Gps part for its glass.
    let mut page_place =
        westplay_shared::PagePlace { left: 0, top: 0, width: config.width, rows: config.height, height: config.height };
    let mut pointer = Pointer::new(config.width, config.height);
    let mut mobile_enabled = false;
    let mut lan: Option<lan::Lan> = None;
    let mut tap = None;
    let mut cluster_tap = None;
    let mut last_cluster_mobile_at: Option<Instant> = None;
    let mut remote_pointer: Option<Pointer> = None;
    let mut remote_session = 0;
    let mut remote_place = page_place;
    // The screen's cursor, drawn into the frames the game takes (cursor.rs), and whether the page was last told the
    // host draws it (`None`: not told since it loaded).
    let mut cursor = cursor::Cursor::new(Instant::now());
    let mut cursor_told: Option<bool> = None;
    // Whether what's under the cursor is light, as last read from the frame (`capture::Capture::light_under`).
    let mut cursor_light: Option<bool> = None;
    // What the player's latest save says (their garages, a map WestPlay doesn't allow), kept to send again
    // when the page reloads.
    let initial_ui_language = config.settings.get().language.as_ref().map(|code| code.as_str().to_owned());
    let player_watch = PlayerWatch::start(bridge.clone(), initial_ui_language);
    // The speakers of the parts of the truck the player is in, for the trucks whose speakers come with them.
    let mut part_speakers: Option<PartSpeakers> = None;
    // The coach the player is in: its driver's and its passengers' speakers, by its body as the game tells it the
    // moment the player gets in (`speakers::coach`: its model and axles; never the save).
    let mut coach_sets: Option<(Vec<speakers::Speaker>, Vec<speakers::Speaker>)> = None;
    let mut player_messages: Vec<String> = Vec::new();
    // Latest fitted engine configuration (`truckEngine`), kept to replay on cluster/cabin page reload.
    let mut engine_message: Option<String> = None;
    // Latest Freight Market snapshot, kept separately so it is sent only to the cabin WebView (never the cluster).
    let mut job_market_message: Option<String> = None;
    // The game's GPS route, and the truck's progress along it, kept to send again when the page reloads.
    let route_watch = RouteWatch::start(bridge.clone(), map_watch.played.clone());
    // The host's number for the route shown (`route::RouteUpdate::Route`).
    let mut route_number: Option<u32> = None;
    let (mut route_message, mut route_paths_message, mut route_next_message): (
        Option<String>,
        Option<String>,
        Option<String>,
    ) = (None, None, None);
    // The game's weather, kept to send again when the page reloads.
    let weather_watch = WeatherWatch::start(bridge.clone());
    let mut weather_message: Option<String> = None;
    // Whether the game's window shows (as last told the page; sent again to a reloaded page).
    let mut game_shown = true;
    // Whether the game runs (its process, the plugin's pid), as last told the page. As it closes (or crashes)
    // the web players close with it, so none plays on, unseen, with the game gone (2026-10-21).
    let mut game_running = false;
    // Which game is running (`ets2` / `ats`), as last told the page with `game_message`.
    let mut game_kind: Option<westplay_setup::game::Kind> = None;
    // Whether the game runs as administrator (`is_elevated`), looked at once for each game (its pid).
    let (mut elevated_pid, mut game_elevated) = (0, false);
    // Whether the game runs under TruckersMP (its client's module loaded in it), as last told the page, and
    // when that was last looked for (off-STA probe every few seconds for up to 60 s per game PID).
    let mut truckersmp = false;
    let mut truckersmp_pid = 0u32;
    let mut truckersmp_since = Instant::now();
    let mut truckersmp_checked = Instant::now() - TRUCKERSMP_CHECK_EVERY;
    let mut truckersmp_probe: Option<std::sync::mpsc::Receiver<(u32, bool)>> = None;
    let mut shown_cache = ShownCache::default();
    let mut running_cache = RunningCache::default();
    let mut last_hidden_status_emit = Instant::now() - Duration::from_secs(10);
    // The game it runs in, as last told the page with it (its servers are that game's).
    let mut truckersmp_game: Option<westplay_setup::game::Kind> = None;
    // The page's changes to the game's route, waiting for the plugin's answer.
    let mut route_changes = route_change::RouteChanges::default();
    // In-game actions requested by the cabin Phone app (F7 assistance, hazards, garage/desktop shortcuts).
    let mut game_actions = game_action::GameActions::default();
    let mut player_keybinds = [0u32; westplay_shared::GAME_ACTION_KEY_COUNT];
    // WestPlay's own routes to a place, planned for the page before Go (planner.rs), and the one picked
    // being handed to the game's GPS (handover.rs).
    let mut planner = planner::Planner::start();
    let mut following: Option<Following> = None;
    // The game's route as its map nodes (0 for points inside junctions), for the hand-over.
    let mut route_uids: Option<Vec<u64>> = None;
    // The game's waypoints with the route, the navigator's ordered targets (plus job flag), the ones WestPlay
    // put in to hold a route it handed over (kept once it follows: they stay in the game's route), and the
    // player's stops among them as last told to the page.
    let mut route_waypoints: Vec<u64> = Vec::new();
    let mut route_targets: Vec<route::RouteTarget> = Vec::new();
    let mut route_on_job = false;
    let mut held_vias: Vec<u64> = Vec::new();
    let mut route_stops_message: Option<String> = None;
    // Whether the player's keyboard types into the page's field, as last told to the page.
    let mut typing_state: Option<westplay_shared::TypingState> = None;
    // YouTube's player, while the page uses it, and how it last played (sent again when the page reloads).
    let mut youtube: Option<youtube::YouTube> = None;
    // Whether the game's camera is outside the cab (YouTube's sound muffled then), and the player's camera
    // settings in the game (it turns with the steering).
    let mut camera = camera::Camera::default();
    let mut game_settings = game_settings::GameSettings::new();
    let mut youtube_message: Option<String> = None;
    // Whether YouTube's page is signed in (and the picture for it), as last told: sent again to a reloaded
    // page. Only in memory, never kept.
    let mut youtube_account_message: Option<String> = None;
    // Whether YouTube's video was playing at its last report: a video that stops to buffer is logged.
    let mut youtube_was_playing = false;
    // The picture not over YouTube's page last logged, and its video: logged as it changes, not every report.
    let mut youtube_picture: Option<(Option<String>, String)> = None;
    // Each player's playing, for the log (play_log.rs).
    let mut youtube_log = play_log::PlayLog::new("youtube");
    // A video loading too long: the log says why, as the page reads it.
    let mut youtube_stuck = play_log::Stuck::default();
    let mut apple_music_log = play_log::PlayLog::new("apple music");
    let mut bilibili_log = play_log::PlayLog::new("bilibili");
    let mut ximalaya_log = play_log::PlayLog::new("ximalaya");
    let mut douyin_log = play_log::PlayLog::new("douyin");
    let mut hongguo_log = play_log::PlayLog::new("hongguo");
    let mut netease_log = play_log::PlayLog::new("netease");
    let mut qqmusic_log = play_log::PlayLog::new("qqmusic");
    let (mut youtube_window_open, mut youtube_confirming) = (false, false);
    // Apple Music's web player.
    let mut apple_music: Option<apple_music::AppleMusic> = None;
    let mut apple_music_state: Option<apple_music::State> = None;
    let (mut apple_music_window_open, mut apple_music_confirming) = (false, false);
    let mut apple_music_playback: Option<String> = None;
    // Bilibili's web player.
    let mut bilibili: Option<bilibili::Bilibili> = None;
    let mut bilibili_state: Option<bilibili::State> = None;
    let (mut bilibili_window_open, bilibili_confirming) = (false, false);
    let mut bilibili_playback: Option<String> = None;
    // Ximalaya's web player.
    let mut ximalaya: Option<ximalaya::Ximalaya> = None;
    let mut ximalaya_state: Option<ximalaya::State> = None;
    let (mut ximalaya_window_open, ximalaya_confirming) = (false, false);
    let mut ximalaya_playback: Option<String> = None;
    let mut ximalaya_last_error: Option<String> = None;
    // Douyin's web player.
    let mut douyin: Option<douyin::Douyin> = None;
    let mut douyin_state: Option<douyin::State> = None;
    let (mut douyin_window_open, douyin_confirming) = (false, false);
    let mut douyin_playback: Option<String> = None;
    // Hongguo's web player.
    let mut hongguo: Option<hongguo::Hongguo> = None;
    let mut hongguo_state: Option<hongguo::State> = None;
    let (mut hongguo_window_open, hongguo_confirming) = (false, false);
    let mut hongguo_playback: Option<String> = None;
    // NetEase Cloud Music's web player.
    let mut netease: Option<netease::Netease> = None;
    let mut netease_state: Option<netease::State> = None;
    let (mut netease_window_open, netease_confirming) = (false, false);
    let mut netease_playback: Option<String> = None;
    // QQ Music's web player.
    let mut qqmusic: Option<qqmusic::Qqmusic> = None;
    let mut qqmusic_state: Option<qqmusic::State> = None;
    let (mut qqmusic_window_open, qqmusic_confirming) = (false, false);
    let mut qqmusic_playback: Option<String> = None;
    // Player's own player (music_folder.rs), while the page uses it, and what it last said played.
    let mut music_player: Option<music_folder::Player> = None;
    let mut music_player_playback: Option<String> = None;
    let mut music_player_log = play_log::PlayLog::new("player");
    // Safari's pages (safari.rs), while the page uses them, and what each tab last said (sent again when the page
    // reloads) and whether any plays.
    let mut safari: Option<safari::Safari> = None;
    let mut safari_tabs: std::collections::BTreeMap<u32, String> = std::collections::BTreeMap::new();
    let mut safari_playing = false;
    let mut safari_idle_since: Option<Instant> = None;
    let mut cab_idle_since: Option<Instant> = None;
    let mut cab_suspended = false;
    // The settings generation last applied (`None`: apply them once at startup).
    let mut applied_settings = None;
    let mut effective_lite = config.settings.get().graphics.performance == settings::PerformanceMode::Lite;
    let mut low_fps_windows: u8 = 0;
    let mut recover_fps_windows: u8 = 0;
    let mut auto_degraded = false;
    let mut last_cab_update = Instant::now();
    // Each keybind's presses the page was told of (`PluginBlock::keybind_presses`).
    let mut keybind_presses =
        bridge.bridge().plugin.keybind_presses.each_ref().map(|count| count.load(Ordering::Acquire));
    let mut last_frames = 0;
    // The startup stages still to log (`startup`), checked every turn until all are reached. The game's
    // screen frame counter as found: a session before this one may have left it counting.
    let mut startup_pending = true;
    let screen_frame_before = bridge.bridge().plugin.screen_frame.load(Ordering::Relaxed);

    let mut browser_gone = false;
    let mut gpu_changed = false;
    let mut game_liveness = Liveness::default();
    let mut last_resource_check = Instant::now();
    // Keep controller presence and sign-in protection consistent at every synchronization point.
    // Expand here rather than retaining borrows of controllers that the loop creates and releases.
    macro_rules! sync_media_resources {
        ($now:expr) => {
            webview.media_sync(
                &[
                    (resources::App::Youtube, youtube.is_some(), youtube_window_open || youtube_confirming),
                    (
                        resources::App::AppleMusic,
                        apple_music.is_some(),
                        apple_music_window_open || apple_music_confirming,
                    ),
                    (resources::App::Bilibili, bilibili.is_some(), bilibili_window_open || bilibili_confirming),
                    (resources::App::Ximalaya, ximalaya.is_some(), ximalaya_window_open || ximalaya_confirming),
                    (resources::App::Douyin, douyin.is_some(), douyin_window_open || douyin_confirming),
                    (resources::App::Hongguo, hongguo.is_some(), hongguo_window_open || hongguo_confirming),
                    (resources::App::Netease, netease.is_some(), netease_window_open || netease_confirming),
                    (resources::App::Qqmusic, qqmusic.is_some(), qqmusic_window_open || qqmusic_confirming),
                    (resources::App::Player, music_player.is_some(), false),
                ],
                $now,
            );
        };
    }
    while !stop.load(Ordering::Relaxed) {
        pump_messages();
        let now = Instant::now();
        host.heartbeat.fetch_add(1, Ordering::Release);
        // Set for this turn when the game has just closed: every web player closes, as its WebView failing
        // closes it (below), the page told so.
        let mut players_closing = false;
        // A captured frame that came before its turn goes out now that it's due.
        // The cursor drawn over it where the mouse is now, the page squeezed into the frame as it's laid out.
        let cursor_look = cursor.look(now);
        if let Some(pipeline) = &pipeline {
            let placement = cursor::Placement {
                left: page_place.left as f32,
                top: page_place.top as f32,
                squeeze: page_place.rows as f32 / page_place.height.max(1) as f32,
            };
            pipeline.capture.flush(cursor_look, placement, now);
            if let Some(tap) = &tap {
                pipeline.capture.mirror(tap, now);
            }
            // Dark over something light, light over something dark: as the frame shows what's under it, whatever
            // draws it (owner 2026-11-09: "it shouldn't care what lies under it, app or not").
            if let Some(light) = pipeline.capture.light_under()
                && cursor_light != Some(light)
            {
                cursor_light = Some(light);
                cursor.set_light(light, now);
            }
        }
        cluster_host.flush(&bridge, now);
        if let Some(tap) = &cluster_tap {
            cluster_host.mirror(tap, now);
        }
        let cluster_events = cluster_host.take_events();
        if cluster_events.ready {
            let cur_settings = config.settings.get_arc();
            cluster_host.post_json(
                &serde_json::json!({ "type": "clusterDev", "enabled": cluster_host.dev_window_wanted() }).to_string(),
            );
            cluster_host.post_json(&game_message(game_running, game_kind));
            cluster_host.post_json(&truckersmp_message(truckersmp, truckersmp_game));
            cluster_host.post_json(&maps::map_message(map_shown.0.as_deref(), map_shown.1));
            cluster_host.post_json(&settings_message(&cur_settings, effective_lite));
            if let Some(msg) = cluster_host.profile_message().map(str::to_owned) {
                cluster_host.post_json(&msg);
            }
            if let Some(msg) = &customize_message {
                cluster_host.post_json(msg);
            }
            if let Some(t) = &last_telemetry {
                cluster_host.post_json(&typed_data_message("telemetry", t));
            }
            if let Some(truck) = &last_truck {
                cluster_host.post_json(&typed_data_message("truck", truck));
            }
            if let Some(msg) = &engine_message {
                cluster_host.post_json(msg);
            }
            if let Some(job) = &last_job {
                cluster_host.post_json(&typed_data_message("job", job));
            }
            for msg in player_messages
                .iter()
                .chain(&route_message)
                .chain(&route_paths_message)
                .chain(&route_next_message)
                .chain(&weather_message)
                .chain(&cluster_media_message)
                .chain(&cluster_nav_message)
            {
                cluster_host.post_json(msg);
            }
            if cluster_needs_map_entities(&cur_settings.cluster) {
                if let Some(msg) = &last_nearby_msg {
                    cluster_host.post_json(msg);
                }
                if let Some(msg) = &last_semaphores_msg {
                    cluster_host.post_json(msg);
                }
            }
            if cluster_needs_traffic(&cur_settings.cluster)
                && let Some(msg) = &last_traffic_msg
            {
                cluster_host.post_json(msg);
            }
            last_cluster_feed_mode = Some((cur_settings.cluster.active_design, cur_settings.cluster.center_content));
        }
        let mut cycle_steps: i32 = 0;
        let mut selected_design: Option<settings::ClusterDesign> = None;
        if cluster_events.cycle {
            cycle_steps += 1;
        }
        if cluster_events.cycle_prev {
            cycle_steps -= 1;
        }
        if let Some(server) = &lan {
            for _ in 0..lan::Lan::max_cluster_command_batch() {
                match server.next_cluster_command() {
                    Some(lan::ClusterCommand::Next) => cycle_steps += 1,
                    Some(lan::ClusterCommand::Prev) => cycle_steps -= 1,
                    Some(lan::ClusterCommand::Select(design)) => {
                        selected_design = Some(design);
                        cycle_steps = 0;
                    }
                    Some(lan::ClusterCommand::ResetTrip(target)) => {
                        let msg =
                            serde_json::json!({ "type": "clusterTripReset", "target": target.as_str() }).to_string();
                        cluster_host.post_json(&msg);
                    }
                    None => break,
                }
            }
        }
        if let Some(design) = selected_design {
            let mut settings = config.settings.get();
            if settings.cluster.active_design != design {
                settings.cluster.active_design = design;
                status.cluster_active_design = settings.cluster.active_design;
                config.settings.set(settings.clone());
                (config.on_settings)(&settings);
            }
        } else if cycle_steps != 0 {
            let mut settings = config.settings.get();
            for _ in 0..cycle_steps.unsigned_abs() {
                settings.cluster.active_design =
                    if cycle_steps > 0 { settings.cluster.next_design() } else { settings.cluster.prev_design() };
            }
            status.cluster_active_design = settings.cluster.active_design;
            config.settings.set(settings.clone());
            (config.on_settings)(&settings);
        }
        // The page told whether the host draws the cursor (it draws its own where the host can't).
        let drawn = pipeline.as_ref().is_some_and(|pipeline| pipeline.capture.draws_cursor());
        if cursor_told != Some(drawn) {
            cursor_told = Some(drawn);
            let _ = webview.post_raw(&cursor_message(drawn));
        }
        // The page's process failed (a crash, or hung): load it again, and it gets the current state again
        // as it announces itself. The browser's: this WebView is gone, so start over (`BrowserGone`).
        match webview.take_failure() {
            Some(webview::Failure::Page) => {
                startup::mark("host: the cabin page's process failed; reloading it");
                if let Err(e) = webview.reload() {
                    status.error = Some(format!("the cabin page couldn't be reloaded: {e}"));
                    (config.on_status)(&status);
                }
            }
            Some(webview::Failure::Browser) => {
                browser_gone = true;
                break;
            }
            None => {}
        }
        if startup_pending {
            startup_pending = log_startup(&bridge, pipeline.as_ref(), screen_frame_before);
        }

        // WestPlay's frames go to the truck's screen while the host runs (the page, open or closed, is
        // what shows there).
        host.screen_enabled.store(1, Ordering::Release);
        if let Some(open) = config.open_request.take() {
            let _ = webview.post_raw(&westplay_message(open));
        }
        // The companion's YouTube, Apple Music, Bilibili, Ximalaya, NetEase sign-ins or sign-outs.
        let mut account_started = false;
        if let Some(action) = config.accounts.youtube.take()
            && let Some(player) = start_youtube(&mut youtube, &stage, &config, &webview)
        {
            account_started = true;
            match action {
                AccountAction::SignIn => drop(player.command(&youtube::Command::SignIn)),
                AccountAction::SignOut => {
                    let _ = player.command(&youtube::Command::SignOut);
                }
                AccountAction::Check => {}
            }
        }
        if let Some(action) = config.accounts.apple_music.take()
            && let Some(player) = start_apple_music(&mut apple_music, &stage, &config)
        {
            account_started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => apple_music::Command::SignIn,
                AccountAction::SignOut => apple_music::Command::SignOut,
                AccountAction::Check => apple_music::Command::Start,
            });
        }
        if let Some(action) = config.accounts.bilibili.take()
            && let Some(player) = start_bilibili(&mut bilibili, &stage, &config, &webview)
        {
            account_started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => bilibili::Command::SignIn,
                AccountAction::SignOut => bilibili::Command::SignOut,
                AccountAction::Check => bilibili::Command::Start,
            });
        }
        if let Some(action) = config.accounts.ximalaya.take()
            && let Some(player) = start_ximalaya(&mut ximalaya, &stage, &config, &webview)
        {
            account_started = true;
            player.command(&match action {
                AccountAction::SignIn => ximalaya::Command::SignIn,
                AccountAction::SignOut => ximalaya::Command::SignOut,
                AccountAction::Check => ximalaya::Command::Start,
            });
        }
        if let Some(action) = config.accounts.douyin.take()
            && let Some(player) = start_douyin(&mut douyin, &stage, &config, &webview)
        {
            account_started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => douyin::Command::SignIn,
                AccountAction::SignOut => douyin::Command::SignOut,
                AccountAction::Check => douyin::Command::Start { auto_play: false },
            });
        }
        if let Some(action) = config.accounts.hongguo.take()
            && let Some(player) = start_hongguo(&mut hongguo, &stage, &config, &webview)
        {
            account_started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => hongguo::Command::SignIn,
                AccountAction::SignOut => hongguo::Command::SignOut,
                AccountAction::Check => hongguo::Command::Start,
            });
        }
        if let Some(action) = config.accounts.netease.take()
            && let Some(player) = start_netease(&mut netease, &stage, &config, &webview)
        {
            account_started = true;
            player.command(&match action {
                AccountAction::SignIn => netease::Command::SignIn,
                AccountAction::SignOut => netease::Command::SignOut,
                AccountAction::Check => netease::Command::Start,
            });
        }
        if let Some(action) = config.accounts.qqmusic.take()
            && let Some(player) = start_qqmusic(&mut qqmusic, &stage, &config, &webview)
        {
            account_started = true;
            player.command(&match action {
                AccountAction::SignIn => qqmusic::Command::SignIn,
                AccountAction::SignOut => qqmusic::Command::SignOut,
                AccountAction::Check => qqmusic::Command::Start,
            });
        }
        if account_started {
            sync_media_resources!(now);
        }

        // Checked often so the game is picked up right away when it starts or switches GPU.
        if now.saturating_duration_since(last_check) >= Duration::from_millis(200) {
            last_check = now;
            let pid = bridge.bridge().plugin.pid.load(Ordering::Relaxed);
            // The game's window showing or not (minimised, on another desktop): the page pauses its music
            // meanwhile. Without a game, nothing is away.
            let shown = shown_cache.is_shown(pid);
            if shown != game_shown {
                game_shown = shown;
                let _ = webview.post_raw(&game_shown_message(shown));
            }
            let running = running_cache.is_running(pid);
            let current_game = running
                .then(|| westplay_setup::game::Kind::of_bridge(bridge.bridge().plugin.game.load(Ordering::Relaxed)))
                .flatten();
            if running != game_running || current_game != game_kind {
                let was_running = game_running;
                game_running = running;
                game_kind = current_game;
                if was_running && !running {
                    players_closing = true;
                    log!("the game closed: its web players are closed");
                }
                let msg = game_message(running, game_kind);
                let _ = webview.post_raw(&msg);
                cluster_host.post_json(&msg);
            }
            if pid != elevated_pid {
                elevated_pid = pid;
                game_elevated = is_elevated(pid);
                if game_elevated {
                    log!("the game runs as administrator: WestPlay can't read its route, guidance or weather");
                }
            }
            if pid != truckersmp_pid {
                truckersmp_pid = pid;
                truckersmp_since = now;
                truckersmp_checked = now - TRUCKERSMP_CHECK_EVERY;
                truckersmp_probe = None;
            }
            let mut under_truckersmp = if !running { false } else { truckersmp };
            if let Some(rx) = &truckersmp_probe {
                match rx.try_recv() {
                    Ok((probed_pid, found)) => {
                        truckersmp_probe = None;
                        if running && probed_pid == pid && found {
                            under_truckersmp = true;
                        }
                    }
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                        truckersmp_probe = None;
                    }
                    Err(std::sync::mpsc::TryRecvError::Empty) => {}
                }
            }
            if running
                && !under_truckersmp
                && truckersmp_probe.is_none()
                && now.saturating_duration_since(truckersmp_since) < TRUCKERSMP_PROBE_WINDOW
                && now.saturating_duration_since(truckersmp_checked) >= TRUCKERSMP_CHECK_EVERY
            {
                truckersmp_checked = now;
                let (tx, rx) = std::sync::mpsc::channel();
                truckersmp_probe = Some(rx);
                let _ = std::thread::Builder::new().name("westplay-tmp-probe".into()).spawn(move || {
                    let _ = tx.send((pid, has_module(pid, TRUCKERSMP_MODULES)));
                });
            }
            if under_truckersmp != truckersmp || (truckersmp && current_game != truckersmp_game) {
                if under_truckersmp != truckersmp {
                    log!("TruckersMP: {}", if under_truckersmp { "the game runs under it" } else { "not running" });
                }
                truckersmp = under_truckersmp;
                truckersmp_game = current_game;
                let msg = truckersmp_message(truckersmp, truckersmp_game);
                let _ = webview.post_raw(&msg);
                cluster_host.post_json(&msg);
            }
            let wanted = game_adapter(&bridge);
            status.game_adapter = wanted.and_then(|luid| graphics::name_of(luid, &adapters));
            // The cab on another GPU than it's drawn on (the game's, or the player's choice): WebView2 is
            // started again on it.
            let cab_wanted = graphics::choose(chosen_gpu.as_deref(), wanted, cab_gpu, &adapters);
            if let (Some(now_gpu), Some(next)) = (cab_gpu, cab_wanted)
                && !graphics::same(now_gpu, next)
            {
                let name = graphics::name_of(next, &adapters).unwrap_or_default();
                log!("the cab moves to {name}");
                gpu_changed = true;
                break;
            }
            // Pause WGC capture completely when no game, desktop dev window, or LAN viewer is active.
            let want_capture = game_running || _dev_window.is_some() || lan.as_ref().is_some_and(lan::Lan::has_viewers);
            if !want_capture {
                if pipeline.is_some() {
                    host.frame_generation.store(0, Ordering::Release);
                    tap = None;
                    cluster_tap = None;
                    pipeline = None;
                    log!("capture pipeline paused (idle: no game, dev window, or LAN)");
                }
            } else {
                let needs_rebuild = match &pipeline {
                    None => true,
                    Some(p) => p.capture.broken() || wanted.is_some_and(|luid| !same_luid(luid, p.gpu.luid)),
                };
                if needs_rebuild {
                    host.frame_generation.store(0, Ordering::Release);
                    tap = None;
                    cluster_tap = None;
                    pipeline = None;
                    generation_counter = generation_counter.wrapping_add(1);
                    let generation = ((std::process::id() & 0x00ff_ffff) << 8) | (generation_counter & 0xff);
                    match build_pipeline(&config, &stage, &bridge, wanted, generation) {
                        Ok(built) => {
                            startup::mark(if wanted.is_some() {
                                "host: capturing for the game's GPU"
                            } else {
                                "host: capturing (game not seen yet)"
                            });
                            host.frame_width.store(config.width, Ordering::Relaxed);
                            host.frame_height.store(config.height, Ordering::Relaxed);
                            host.frame_generation.store(generation, Ordering::Release);
                            status.adapter = Some(built.gpu.adapter_name.clone());
                            status.error = None;
                            built.capture.set_light(screen_light);
                            built.capture.set_max_fps(if effective_lite {
                                capture::LITE_FPS
                            } else {
                                capture::MAX_FPS
                            });
                            pipeline = Some(built);
                        }
                        Err(e) => status.error = Some(format!("capture pipeline failed: {e}")),
                    }
                }
            }
            let cur_settings = config.settings.get_arc();
            if now.saturating_duration_since(last_stats) >= Duration::from_secs(1) {
                last_stats = now;
                let plugin = &bridge.bridge().plugin;
                let frames = pipeline.as_ref().map_or(0, |p| p.capture.frames.load(Ordering::Relaxed));
                // WestPlay's screen drawn, or the cab's mark in a tablet truck (the tablet itself isn't said there,
                // as it's drawn from outside the cab too): as the camera tells the cab drawn.
                let screen_frame = camera::drawn_frame(
                    plugin.screen_frame.load(Ordering::Relaxed),
                    plugin.cab_frame.load(Ordering::Relaxed),
                );
                let screen_age = plugin.heartbeat.load(Ordering::Relaxed).saturating_sub(screen_frame);
                status.frames_per_second = frames.saturating_sub(last_frames);
                status.dropped_total = pipeline.as_ref().map_or(0, |p| p.capture.dropped.load(Ordering::Relaxed));
                // A game that crashed leaves its pid and counters behind, frozen: alive is its heartbeat
                // moving.
                let alive = game_liveness.update(plugin.heartbeat.load(Ordering::Relaxed), now);
                status.game_connected = plugin.pid.load(Ordering::Relaxed) != 0 && alive && bridge.matches();
                // A plugin of another version (the game still running from before an update): not used.
                if !bridge.matches() && plugin.pid.load(Ordering::Relaxed) != 0 {
                    status.error = Some("the game's WestPlay plugin is another version: restart the game".into());
                }
                status.game = status
                    .game_connected
                    .then(|| westplay_setup::game::Kind::of_bridge(plugin.game.load(Ordering::Relaxed)))
                    .flatten();
                if let Some(kind) = status.game {
                    music_watch.game(kind);
                }
                status.screen_drawing = status.game_connected && screen_frame != 0 && screen_age < 120;
                let cluster_frame = plugin.cluster_frame.load(Ordering::Relaxed);
                let cluster_age = plugin.heartbeat.load(Ordering::Relaxed).saturating_sub(cluster_frame);
                status.cluster_drawing =
                    status.game_connected && cluster_host.is_running() && cluster_frame != 0 && cluster_age < 120;
                status.cluster_fps = cluster_host.sample_fps();
                status.cluster_supported = match plugin.cluster_supported.load(Ordering::Relaxed) {
                    _ if !status.game_connected => None,
                    westplay_shared::cluster::CLUSTER_SUPPORTED => Some(true),
                    westplay_shared::cluster::CLUSTER_UNSUPPORTED => Some(false),
                    _ => None,
                };
                status.cluster_active_design = cur_settings.cluster.active_design;
                status.cluster_vehicle = last_truck.as_ref().and_then(|t| {
                    let label = format!("{} {}", t.brand.as_str(), t.name.as_str()).trim().to_owned();
                    (!label.is_empty()).then_some(label)
                });
                let cstatus = cluster_status_message(&status, cluster_host.is_running());
                if last_cluster_status_msg.as_deref() != Some(cstatus.as_str()) {
                    let _ = webview.post_raw(&cstatus);
                    last_cluster_status_msg = Some(cstatus);
                }
                status.truck_supported = match plugin.truck_supported.load(Ordering::Relaxed) {
                    _ if !status.game_connected => None,
                    westplay_shared::TRUCK_SUPPORTED => Some(true),
                    westplay_shared::TRUCK_UNSUPPORTED => Some(false),
                    _ => None,
                };
                status.coach_speakers = coach_sets
                    .as_ref()
                    .filter(|_| status.game_connected)
                    .map(|(_, passengers)| passengers.len() as u32);
                status.game_elevated = status.game_connected && game_elevated;
                let mut profiles = vec![(performance::Profile::Cab, webview.environment())];
                if let Some(bilibili) = &bilibili {
                    profiles.push((performance::Profile::Bilibili, bilibili.view().environment()));
                }
                if let Some(ximalaya) = &ximalaya {
                    profiles.push((performance::Profile::Ximalaya, ximalaya.view().environment()));
                }
                if let Some(douyin) = &douyin {
                    profiles.push((performance::Profile::Douyin, douyin.view().environment()));
                }
                if let Some(hongguo) = &hongguo {
                    profiles.push((performance::Profile::Hongguo, hongguo.view().environment()));
                }
                if let Some(netease) = &netease {
                    profiles.push((performance::Profile::NetEase, netease.view().environment()));
                }
                if let Some(qqmusic) = &qqmusic {
                    profiles.push((performance::Profile::QQMusic, qqmusic.view().environment()));
                }
                if let Some(apple_music) = &apple_music {
                    profiles.push((performance::Profile::AppleMusic, apple_music.view().environment()));
                }
                let sample = Some(performance::Sample {
                    game_connected: status.game_connected,
                    game_frames: plugin.heartbeat.load(Ordering::Relaxed),
                    in_view: status.screen_drawing,
                    sent: frames,
                    captured: pipeline.as_ref().map_or(0, |p| p.capture.arrived.load(Ordering::Relaxed)),
                    waited: status.dropped_total,
                });
                meter.second(now, sample, &webview, &profiles);
                if let Some(snap) = meter.take_latest_snapshot() {
                    if snap.game_fps > 1.0
                        && snap.game_fps < 42.0
                        && snap.gpu_busy_percent.is_none_or(|pct| pct >= 85.0)
                    {
                        low_fps_windows = low_fps_windows.saturating_add(1);
                        recover_fps_windows = 0;
                        if low_fps_windows >= 2 {
                            auto_degraded = true;
                        }
                    } else if snap.game_fps >= 55.0 && snap.gpu_busy_percent.is_none_or(|pct| pct < 75.0) {
                        recover_fps_windows = recover_fps_windows.saturating_add(1);
                        low_fps_windows = 0;
                        if recover_fps_windows >= 3 {
                            auto_degraded = false;
                        }
                    } else {
                        low_fps_windows = 0;
                        recover_fps_windows = 0;
                    }
                }
                let perf_mode = cur_settings.graphics.performance;
                let desired_lite = match perf_mode {
                    settings::PerformanceMode::Lite => true,
                    settings::PerformanceMode::Quality => false,
                    settings::PerformanceMode::Auto => meter.low_end_renderer() || auto_degraded,
                };
                if desired_lite != effective_lite {
                    effective_lite = desired_lite;
                    log!(
                        "performance mode: switched to {} (configured: {:?})",
                        if effective_lite { "lite (30 fps)" } else { "quality (60 fps)" },
                        perf_mode
                    );
                    if let Some(pipeline) = &pipeline {
                        pipeline.capture.set_max_fps(if effective_lite { capture::LITE_FPS } else { capture::MAX_FPS });
                    }
                    if let Some(tap) = &cluster_tap {
                        tap.set_max_fps(if effective_lite { 30 } else { 60 });
                    }
                    cluster_host.set_max_fps(effective_lite);
                    let settings_msg = settings_message(&cur_settings, effective_lite);
                    let _ = webview.post_raw(&settings_msg);
                    cluster_host.post_json(&settings_msg);
                }
                let companion_visible = config.companion_visible.load(Ordering::Relaxed);
                if companion_visible
                    || status.game_connected
                    || now.saturating_duration_since(last_hidden_status_emit) >= Duration::from_secs(5)
                {
                    last_hidden_status_emit = now;
                    (config.on_status)(&status);
                }
                last_frames = frames;
            }
            // Manage the Digital Instrument Cluster lazy lifecycle (spawns when enabled for a full-LCD vehicle,
            // in dev cluster preview mode, or while a LAN mobile viewer is watching; hibernates cleanly otherwise).
            let cluster_enabled = cur_settings.cluster.enabled;
            host.cluster_enabled.store(u32::from(cluster_enabled), Ordering::Release);
            cluster_host.ensure_layouts(status.game, now);
            let cluster_supported_now = bridge.bridge().plugin.cluster_supported.load(Ordering::Acquire)
                == westplay_shared::cluster::CLUSTER_SUPPORTED;
            let cluster_in_game_mesh = cluster_enabled && game_running && cluster_supported_now;
            let cluster_in_game = cluster_in_game_mesh || (cluster_enabled && cluster_host.dev_window_wanted());
            let cluster_mobile = lan.as_ref().is_some_and(lan::Lan::has_cluster_viewers);
            if cluster_mobile {
                last_cluster_mobile_at = Some(now);
            }
            let cluster_mobile_grace =
                last_cluster_mobile_at.is_some_and(|at| now.saturating_duration_since(at) < Duration::from_secs(5));
            if !cluster_mobile
                && !cluster_mobile_grace
                && let Some(server) = &lan
            {
                server.clear_mobile_cluster_aspect();
            }
            let want_cluster = cluster_in_game || cluster_mobile;
            let hibernate_immediately = !cluster_enabled && !cluster_mobile_grace;
            let was_cluster_running = cluster_host.is_running();
            let started_cluster = cluster_host.sync_lifecycle(
                want_cluster,
                hibernate_immediately,
                &stage,
                &webview,
                &config.content,
                &maps_dir,
                &customize_dir,
                pipeline.as_ref().map(|p| &p.gpu),
                &bridge,
                effective_lite,
            );
            if started_cluster {
                let cluster_slot = bridge.bridge().plugin.cluster_layout.load(Ordering::Acquire);
                let mobile_aspect = mobile_cluster_aspect_for(lan.as_ref(), cluster_mobile, cluster_mobile_grace);
                let aspect = cluster_host.apply_layout(
                    cluster_slot,
                    last_truck.as_ref().map_or("", |t| t.id.as_str()),
                    cluster_in_game_mesh,
                    mobile_aspect,
                );
                if let Some(server) = &lan {
                    server.set_cluster_aspect(aspect);
                }
            }
            if !cluster_host.is_running() {
                cluster_tap = None;
            }
            if cluster_host.is_running() != was_cluster_running {
                let cstatus = cluster_status_message(&status, cluster_host.is_running());
                if last_cluster_status_msg.as_deref() != Some(cstatus.as_str()) {
                    let _ = webview.post_raw(&cstatus);
                    last_cluster_status_msg = Some(cstatus);
                }
            }
        }

        let customize_version = config.customize_changed.load(Ordering::Acquire);
        if customize_posted != Some(customize_version) {
            customize_posted = Some(customize_version);
            let (dir, list) = (customize_dir.clone(), customize_list.clone());
            std::thread::spawn(move || {
                let _ = list.send(customize_list_message(&customize::list(&dir)));
            });
        }
        while let Ok(message) = customize_listed.try_recv() {
            let _ = webview.post_raw(&message);
            cluster_host.post_json(&message);
            customize_message = Some(message);
        }

        if applied_settings != Some(config.settings.generation()) {
            applied_settings = Some(config.settings.generation());
            let current_settings = config.settings.get_arc();
            let enabled = current_settings.mobile_web_ui;
            if mobile_enabled != enabled {
                mobile_enabled = enabled;
                status.mobile_web_ui = if enabled {
                    match lan::Lan::start(config.width, config.height) {
                        Ok(server) => {
                            let pairing_url = server.pairing_url();
                            let cluster_pairing_url = server.cluster_pairing_url();
                            if cluster_host.is_running() {
                                server.set_cluster_aspect(cluster_host.current_aspect());
                            }
                            lan = Some(server);
                            MobileWebUiStatus::Running { pairing_url, cluster_pairing_url }
                        }
                        Err(error) => MobileWebUiStatus::Error { message: error.to_string() },
                    }
                } else {
                    lan = None;
                    tap = None;
                    cluster_tap = None;
                    MobileWebUiStatus::Off
                };
                (config.on_status)(&status);
            }
            // The player may have chosen another GPU: the list again too (an external GPU plugged in).
            let graphics = current_settings.graphics.clone();
            if graphics.gpu != chosen_gpu {
                chosen_gpu = graphics.gpu;
                adapters = graphics::adapters();
                status.adapters = adapters.clone();
            }
            effective_lite = match graphics.performance {
                settings::PerformanceMode::Lite => true,
                settings::PerformanceMode::Quality => false,
                settings::PerformanceMode::Auto => meter.low_end_renderer() || auto_degraded,
            };
            if let Some(pipeline) = &pipeline {
                pipeline.capture.set_max_fps(if effective_lite { capture::LITE_FPS } else { capture::MAX_FPS });
            }
            if let Some(tap) = &cluster_tap {
                tap.set_max_fps(if effective_lite { 30 } else { 60 });
            }
            cluster_host.set_max_fps(effective_lite);
            host.cluster_enabled.store(u32::from(current_settings.cluster.enabled), Ordering::Release);
            let interaction = current_settings.interaction;
            pointer.set_sensitivity(interaction.sensitivity.get());
            host.interaction_key.store(interaction.key.virtual_key(), Ordering::Release);
            let toggle = interaction.mode == settings::InteractionMode::Toggle;
            host.interaction_toggle.store(u32::from(toggle), Ordering::Release);
            for (slot, value) in host.keybinds.iter().zip(current_settings.keybinds.bridge_values()) {
                slot.store(value, Ordering::Release);
            }
            player_watch.set_ui_language(current_settings.language.as_ref().map(|code| code.as_str().to_owned()));
            let msg = settings_message(&current_settings, effective_lite);
            let _ = webview.post_raw(&msg);
            cluster_host.post_json(&msg);
            let feed_mode = (current_settings.cluster.active_design, current_settings.cluster.center_content);
            if cluster_host.is_running() && last_cluster_feed_mode != Some(feed_mode) {
                last_cluster_feed_mode = Some(feed_mode);
                if cluster_needs_map_entities(&current_settings.cluster) {
                    if let Some(m) = &last_nearby_msg {
                        cluster_host.post_json(m);
                    }
                    if let Some(m) = &last_semaphores_msg {
                        cluster_host.post_json(m);
                    }
                }
                if cluster_needs_traffic(&current_settings.cluster)
                    && let Some(m) = &last_traffic_msg
                {
                    cluster_host.post_json(m);
                }
            }
        }
        if let Some(server) = &lan {
            let mut error = if !server.running() {
                Some("The LAN listener stopped.".into())
            } else if tap.as_ref().is_some_and(lan::Tap::failed) || cluster_tap.as_ref().is_some_and(lan::Tap::failed) {
                Some("The LAN capture worker stopped.".into())
            } else {
                None
            };
            if error.is_none()
                && let Some(pipeline) = &pipeline
            {
                if tap.is_none() && server.has_cabin_viewers() {
                    match lan::Tap::new(
                        &pipeline.gpu,
                        config.width,
                        config.height,
                        lan::TapConfig::CABIN,
                        server.cabin_shared(),
                    ) {
                        Ok(created) => tap = Some(created),
                        Err(e) => error = Some(format!("LAN capture: {e}")),
                    }
                }
                if error.is_none() && cluster_host.is_running() && cluster_tap.is_none() && server.has_cluster_viewers() {
                    match lan::Tap::new(
                        &pipeline.gpu,
                        westplay_shared::cluster::CLUSTER_WIDTH,
                        westplay_shared::cluster::CLUSTER_HEIGHT,
                        lan::TapConfig::CLUSTER,
                        server.cluster_shared(),
                    ) {
                        Ok(created) => {
                            created.set_max_fps(if effective_lite { 30 } else { 60 });
                            cluster_tap = Some(created);
                        }
                        Err(e) => error = Some(format!("LAN cluster capture: {e}")),
                    }
                }
            }
            if let Some(message) = error {
                lan = None;
                tap = None;
                cluster_tap = None;
                status.mobile_web_ui = MobileWebUiStatus::Error { message };
                (config.on_status)(&status);
            }
        }
        // Over Safari's tab shown, the mouse is its page's.
        let web = safari.as_ref().and_then(|browser| {
            browser.shown().map(|(shown, view)| pointer::WebArea {
                view,
                area: safari::Rect { x: shown.x, y: shown.y, width: shown.width as f32, height: shown.height as f32 },
                covers: &shown.covers,
                // CSS pixels of the page: its window's pixel ratio and its scale in it.
                zoom: browser.page_zoom(shown.tab).unwrap_or(shown.zoom),
            })
        });
        // Under the game's parking camera the screen takes no mouse.
        let plugin = &bridge.bridge().plugin;
        let covered = westplay_shared::parking_camera_shown(
            plugin.parking_frame.load(Ordering::Acquire),
            plugin.heartbeat.load(Ordering::Acquire),
        );
        let mouse = pointer.update(&plugin.pointer, &webview, web, covered, now);
        cursor.follow(mouse, now);
        // Use the same STA and WebView route as the in-game pointer, with a separate gesture state.
        if let Some(server) = &lan {
            let pointer = remote_pointer.get_or_insert_with(|| Pointer::new(page_place.width, page_place.height));
            let session = server.session();
            if session != remote_session || remote_place != page_place {
                pointer.remote_touch(lan::Phase::Cancel, 0.0, 0.0, remote_place, &webview, web, now);
                pointer.set_size(page_place.width, page_place.height);
                remote_session = session;
                remote_place = page_place;
            }
            for _ in 0..lan::Lan::max_touch_batch() {
                let Some(touch) = server.next_touch() else { break };
                if touch.session == session && server.session() == session {
                    pointer.remote_touch(touch.phase, touch.x, touch.y, remote_place, &webview, web, now);
                }
            }
        } else if let Some(mut pointer) = remote_pointer.take() {
            pointer.remote_touch(lan::Phase::Cancel, 0.0, 0.0, remote_place, &webview, web, now);
        }
        // The player's keybinds pressed in the game: the page acts on each.
        let plugin = &bridge.bridge().plugin;
        for keybind in Keybind::ALL {
            let count = plugin.keybind_presses[keybind as usize].load(Ordering::Acquire);
            let new = count.wrapping_sub(keybind_presses[keybind as usize]);
            keybind_presses[keybind as usize] = count;
            // More at once than a player presses in a moment: another plugin's count (the game restarted).
            if new <= MOST_KEYBIND_PRESSES {
                for _ in 0..new {
                    let _ = webview.post_raw(&keybind_message(keybind));
                }
            }
        }

        // The in-game Dashboard Display Mode key (`I` / wheel button) cycles the active digital cluster view.
        // Layer A: plugin page-marker transitions (all vanilla full-LCD & analog trucks).
        // Layer B: host-side DirectInput/XInput/keyboard polling (mod trucks, single-page dashes, unpatched .scs).
        let cycle_total = plugin.cluster_cycle_presses.load(Ordering::Acquire);
        let cycle_delta = cycle_total.wrapping_sub(cluster_cycle_presses);
        cluster_cycle_presses = cycle_total;
        let mut display_cycle_steps = 0u32;
        if cycle_delta > 0 && cycle_delta <= MOST_KEYBIND_PRESSES {
            display_cycle_steps += cycle_delta;
        }
        let hb = plugin.heartbeat.load(Ordering::Acquire);
        let page_frame = plugin.cluster_page_frame.load(Ordering::Acquire);
        let page_views = plugin.cluster_page_views.load(Ordering::Acquire);
        let page_markers_live = page_views >= 2 && page_frame != 0 && hb.saturating_sub(page_frame) <= 30;
        let game_pid = plugin.pid.load(Ordering::Acquire);
        let typing_active =
            westplay_shared::TypingState::from_code(bridge.bridge().typing.state.load(Ordering::Acquire))
                == westplay_shared::TypingState::Typing;
        let can_poll_display_input = game_pid != 0
            && cluster_host.is_running()
            && !page_markers_live
            && !typing_active
            && last_telemetry.as_ref().is_some_and(|t| !t.paused && t.electric_enabled)
            && display_input::game_is_foreground(game_pid);
        if can_poll_display_input {
            display_cycle_steps += display_input.poll(now);
        } else {
            display_input.sync_idle(now);
        }
        if display_cycle_steps > 0 {
            let mut settings = config.settings.get();
            if (settings.cluster.enabled || cluster_host.is_running())
                && last_cluster_cycle_at
                    .is_none_or(|at| now.saturating_duration_since(at) >= Duration::from_millis(120))
            {
                last_cluster_cycle_at = Some(now);
                for _ in 0..display_cycle_steps.min(MOST_KEYBIND_PRESSES) {
                    settings.cluster.active_design = settings.cluster.next_design();
                }
                status.cluster_active_design = settings.cluster.active_design;
                config.settings.set(settings.clone());
                (config.on_settings)(&settings);
            }
        }

        while let Ok(update) = route_watch.updates.try_recv() {
            // The ways through a route's junctions come later: only for the route still shown.
            if let RouteUpdate::Paths { id, .. } = &update
                && route_number != Some(*id)
            {
                continue;
            }
            let message = route_message_for(&update);
            match update {
                RouteUpdate::Next(_) => route_next_message = Some(message.clone()),
                RouteUpdate::Paths { .. } => route_paths_message = Some(message.clone()),
                RouteUpdate::Offered { .. } => {}
                RouteUpdate::Route { id, nodes, waypoints, targets, on_job } => {
                    route_number = Some(id);
                    route_uids = Some(nodes.iter().map(|node| node.uid).collect());
                    route_waypoints = waypoints;
                    route_targets = targets;
                    route_on_job = on_job;
                    (route_message, route_paths_message, route_next_message) = (Some(message.clone()), None, None);
                }
                RouteUpdate::None => {
                    route_number = None;
                    route_uids = None;
                    route_waypoints.clear();
                    route_targets.clear();
                    route_on_job = false;
                    (route_message, route_paths_message, route_next_message) = (Some(message.clone()), None, None);
                }
            }
            let _ = webview.post_raw(&message);
            cluster_host.post_json(&message);
            // The player's stops along it, after the route itself (the page finds them in it).
            if route_message.as_deref() == Some(message.as_str()) {
                let hidden = following.as_ref().map(|follow| follow.handover.handed()).unwrap_or_default();
                let stops = stops_message(
                    route_number,
                    route_uids.as_deref(),
                    &route_waypoints,
                    &route_targets,
                    route_on_job,
                    &[hidden, &held_vias].concat(),
                );
                let _ = webview.post_raw(&stops);
                route_stops_message = Some(stops);
            }
        }

        while let Ok(weather) = weather_watch.updates.try_recv() {
            let message = weather_message_for(weather);
            let _ = webview.post_raw(&message);
            cluster_host.post_json(&message);
            weather_message = Some(message);
        }

        while let Ok(update) = map_watch.updates.try_recv() {
            if map_shown != (update.folder.clone(), update.built) {
                map_shown = (update.folder.clone(), update.built);
                let map_msg = maps::map_message(map_shown.0.as_deref(), map_shown.1);
                let _ = webview.post_raw(&map_msg);
                cluster_host.post_json(&map_msg);
                (status.map_folder, status.map_built) = map_shown.clone();
                (config.on_status)(&status);
            }
            if status.map != update.status || status.profile_maps != update.profiles {
                let _ = webview.post_raw(&maps::preparation_message(&update.status, update.folder.is_some()));
                status.map = update.status;
                status.profile_maps = update.profiles;
                (config.on_status)(&status);
            }
        }

        while let Ok(player) = player_watch.updates.try_recv() {
            player_keybinds = player.keybinds;
            host.display_key_vk.store(player.display_key_vk, Ordering::Release);
            display_input.set_bindings(player.display_bindings.clone());
            player_messages = player_messages_for(&player);
            for message in &player_messages {
                let _ = webview.post_raw(message);
                cluster_host.post_json(message);
            }
        }
        while let Ok(found) = player_watch.speakers.try_recv() {
            part_speakers = Some(found);
        }
        while let Ok(found) = player_watch.engines.try_recv() {
            let msg = typed_data_message("truckEngine", &found.engine);
            let _ = webview.post_raw(&msg);
            cluster_host.post_json(&msg);
            engine_message = Some(msg);
        }
        while let Ok(market) = player_watch.job_markets.try_recv() {
            let msg = typed_data_message("jobMarket", &market);
            let _ = webview.post_raw(&msg);
            job_market_message = Some(msg);
        }
        if let Some((folders, listing)) = music_watch.take() {
            if folders != music_folders {
                if let Some(player) = &music_player {
                    player.serve(&folders);
                }
                music_folders = folders;
            }
            let _ = webview.post_raw(&listing);
            music_listing = Some(listing);
        }

        let page_messages = webview.take_page_messages();
        let had_page_messages = !page_messages.is_empty();
        for message in page_messages {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&message) else {
                continue;
            };
            if !webview.media_command_value(&value, now) {
                continue;
            }
            match serde_json::from_value::<PageMessage>(value).ok() {
                // The page announces itself when it (re)loads; it missed everything sent before, so send the
                // current state again (some of it is otherwise only sent when it changes).
                Some(PageMessage::Ready) => {
                    webview.media_ready();
                    // A page loaded anew asks again if it wants it.
                    spectrum = false;
                    cursor_told = None;
                    startup::mark("page: running (its scripts loaded)");
                    last_telemetry = None;
                    last_truck = None;
                    last_job = None;
                    last_layout = None;
                    typing_state = None;
                    semaphores_sent = None;
                    let route = route_message
                        .iter()
                        .chain(&route_stops_message)
                        .chain(&route_paths_message)
                        .chain(&route_next_message);
                    let _ = webview.post_raw(&game_shown_message(game_shown));
                    let _ = webview.post_raw(&game_message(game_running, game_kind));
                    let _ = webview.post_raw(&truckersmp_message(truckersmp, truckersmp_game));
                    let _ = webview.post_raw(&maps::map_message(map_shown.0.as_deref(), map_shown.1));
                    let _ = webview.post_raw(&maps::preparation_message(&status.map, map_shown.0.is_some()));
                    if apple_music.is_some() {
                        let signing_in = apple_music_window_open || apple_music_confirming;
                        let message = apple_music::state_message(apple_music_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &apple_music_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if bilibili.is_some() {
                        let signing_in = bilibili_window_open || bilibili_confirming;
                        let message = bilibili::state_message(bilibili_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &bilibili_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if ximalaya.is_some() {
                        let signing_in = ximalaya_window_open || ximalaya_confirming;
                        let message = ximalaya::state_message(ximalaya_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &ximalaya_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if douyin.is_some() {
                        let signing_in = douyin_window_open || douyin_confirming;
                        let message = douyin::state_message(douyin_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &douyin_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if hongguo.is_some() {
                        let signing_in = hongguo_window_open || hongguo_confirming;
                        let message = hongguo::state_message(hongguo_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &hongguo_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if netease.is_some() {
                        let signing_in = netease_window_open || netease_confirming;
                        let message = netease::state_message(netease_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &netease_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if qqmusic.is_some() {
                        let signing_in = qqmusic_window_open || qqmusic_confirming;
                        let message = qqmusic::state_message(qqmusic_state.as_ref(), signing_in);
                        let _ = webview.post_media_json(&message, now);
                        if let Some(playback) = &qqmusic_playback {
                            let _ = webview.post_media_json(playback, now);
                        }
                    }
                    if let Some(listing) = &music_listing {
                        let _ = webview.post_raw(listing);
                    }
                    if music_player.is_some()
                        && let Some(playback) = &music_player_playback
                    {
                        let _ = webview.post_media_json(playback, now);
                    }
                    if safari.is_some() {
                        for message in safari_tabs.values() {
                            let _ = webview.post_raw(message);
                        }
                        let message = safari::Report::Playing(safari_playing).message();
                        let _ = webview.post_raw(&message);
                    }
                    let _ = webview.post_raw(&settings_message(&config.settings.get_arc(), effective_lite));
                    let _ = webview.post_raw(&cluster_status_message(&status, cluster_host.is_running()));
                    if let Some(message) = &customize_message {
                        let _ = webview.post_raw(message);
                    }
                    for message in player_messages
                        .iter()
                        .chain(&engine_message)
                        .chain(&job_market_message)
                        .chain(route)
                        .chain(&weather_message)
                    {
                        let _ = webview.post_raw(message);
                    }
                    for message in youtube_message.iter().chain(&youtube_account_message) {
                        let _ = webview.post_media_json(message, now);
                    }
                }
                Some(PageMessage::Westplay { open }) => {
                    if status.westplay_open != Some(open) {
                        status.westplay_open = Some(open);
                        (config.on_status)(&status);
                    }
                }
                Some(PageMessage::MediaActivity { app, foreground, resume_pending }) => {
                    webview.media_activity(app, foreground, resume_pending);
                }
                Some(PageMessage::MapResource { resident }) => webview.map_resident(resident),
                Some(PageMessage::Startup { stage }) => startup::mark(&format!("page: {stage}")),
                Some(PageMessage::Guidance { line }) => log!("route: the cab's guidance, {line}"),
                Some(PageMessage::TruckStrip { strip }) => {
                    let mut settings = config.settings.get();
                    if settings.screen.truck_strip != strip {
                        settings.screen.truck_strip = strip;
                        config.settings.set(settings.clone());
                        (config.on_settings)(&settings);
                    }
                }
                Some(PageMessage::Performance { mode }) => {
                    let mut settings = config.settings.get();
                    if settings.graphics.performance != mode {
                        settings.graphics.performance = mode;
                        config.settings.set(settings.clone());
                        (config.on_settings)(&settings);
                    }
                }
                Some(PageMessage::Spectrum { on }) => spectrum = on,
                Some(PageMessage::Brightness { level }) => {
                    screen_light = brightness::light(level);
                    if let Some(pipeline) = &pipeline {
                        pipeline.capture.set_light(screen_light);
                    }
                }
                // The page's own guess, only where the frame isn't read (the page drawing its own cursor).
                Some(PageMessage::CursorLight { light }) => {
                    if !pipeline.as_ref().is_some_and(|pipeline| pipeline.capture.light_under().is_some()) {
                        cursor.set_light(light, now);
                    }
                }
                Some(PageMessage::CursorArea { area }) => cursor.set_area(Some(area)),
                Some(PageMessage::Equalizer { equalizer: curve, custom }) => {
                    let mut settings = config.settings.get();
                    // The cab's tone only: the companion's coach choice kept.
                    let sound = settings::SoundSettings { equalizer: curve.clamped(), custom, ..settings.sound };
                    equalizer = sound.playing();
                    if settings.sound != sound {
                        settings.sound = sound;
                        config.settings.set(settings.clone());
                        (config.on_settings)(&settings);
                    }
                }
                Some(PageMessage::Wallpaper { id }) => {
                    let mut settings = config.settings.get();
                    if settings.look.wallpaper.as_deref() != Some(id.as_str()) && id.len() <= 300 {
                        settings.look.wallpaper = Some(id);
                        config.settings.set(settings.clone());
                        (config.on_settings)(&settings);
                    }
                }
                Some(PageMessage::Youtube { command }) => {
                    if command == youtube::Command::Close {
                        if let Some(closing) = youtube.take() {
                            closing.close(&stage);
                        }
                        youtube_message = None;
                        let _ = webview.post_media_json(&youtube::state_message(None), now);
                    } else if youtube.is_none() && matches!(command, youtube::Command::Hide) {
                        // Nothing to hide: YouTube isn't running (a page reloading says it anyway).
                    } else if let Some(player) = start_youtube(&mut youtube, &stage, &config, &webview) {
                        let _ = player.command(&command);
                    }
                }
                Some(PageMessage::AppleMusic { command }) => {
                    if apple_music.is_none() && matches!(command, apple_music::Command::Pause) {
                        // Nothing to pause: Apple Music isn't running.
                    } else if let Some(player) = start_apple_music(&mut apple_music, &stage, &config) {
                        let _ = player.command(&command);
                    }
                }
                Some(PageMessage::Bilibili { command }) => {
                    if bilibili.is_none()
                        && matches!(
                            command,
                            bilibili::Command::Pause | bilibili::Command::Hide | bilibili::Command::Stop
                        )
                    {
                        // Nothing to pause, hide or stop.
                    } else if let Some(player) = start_bilibili(&mut bilibili, &stage, &config, &webview) {
                        let _ = player.command(&command);
                    }
                }
                Some(PageMessage::Ximalaya { command }) => {
                    if ximalaya.is_none() && matches!(command, ximalaya::Command::Pause { .. }) {
                        // Nothing to pause.
                    } else if let Some(player) = start_ximalaya(&mut ximalaya, &stage, &config, &webview) {
                        player.command(&command);
                    }
                }
                Some(PageMessage::Douyin { command }) => {
                    if douyin.is_none()
                        && matches!(
                            command,
                            douyin::Command::Pause | douyin::Command::Hide | douyin::Command::Crop { .. }
                        )
                    {
                        // Nothing to pause, hide or crop.
                    } else if let Some(player) = start_douyin(&mut douyin, &stage, &config, &webview) {
                        let _ = player.command(&command);
                    }
                }
                Some(PageMessage::Hongguo { command }) => {
                    if hongguo.is_none()
                        && matches!(command, hongguo::Command::Pause | hongguo::Command::Hide | hongguo::Command::Stop)
                    {
                        // Nothing to pause, hide or stop.
                    } else if let Some(player) = start_hongguo(&mut hongguo, &stage, &config, &webview) {
                        let _ = player.command(&command);
                    }
                }
                Some(PageMessage::Netease { command }) => {
                    if netease.is_none() && matches!(command, netease::Command::Pause) {
                        // Nothing to pause.
                    } else if let Some(player) = start_netease(&mut netease, &stage, &config, &webview) {
                        player.command(&command);
                    }
                }
                Some(PageMessage::Qqmusic { command }) => {
                    if qqmusic.is_none() && matches!(command, qqmusic::Command::Pause) {
                        // Nothing to pause.
                    } else if let Some(player) = start_qqmusic(&mut qqmusic, &stage, &config, &webview) {
                        player.command(&command);
                    }
                }
                Some(PageMessage::Player { command }) => {
                    if music_player.is_none()
                        && matches!(
                            command,
                            music_folder::Command::Pause | music_folder::Command::Hide | music_folder::Command::Stop
                        )
                    {
                        // Nothing to pause, hide or stop: Player's player isn't running.
                    } else if let Some(player) =
                        start_music_player(&mut music_player, &stage, &config, &webview, &music_folders)
                    {
                        let _ = player.command(&command);
                    }
                }
                Some(PageMessage::Safari { command }) => {
                    // Nothing to hide, pause or fade with Safari not running.
                    let idle = matches!(
                        command,
                        safari::Command::Hide { .. }
                            | safari::Command::Pause
                            | safari::Command::Level { .. }
                            | safari::Command::Appearance { .. }
                    );
                    if !(safari.is_none() && idle)
                        && let Some(browser) = start_safari(&mut safari, &config, &webview)
                        && let Err(e) = browser.command(&stage, &command)
                    {
                        log!("[safari] couldn't do what the cab asked: {e}");
                    }
                }
                Some(PageMessage::Typing { selection }) => {
                    bridge.bridge().typing.selection.store(selection, Ordering::Release);
                }
                Some(PageMessage::Routes { id, node, also }) => {
                    let to = u64::from_str_radix(&node, 16).unwrap_or(0);
                    let also = also.as_deref().and_then(|node| u64::from_str_radix(node, 16).ok());
                    match (&map_shown.0, &last_telemetry) {
                        (Some(folder), Some(t)) => {
                            planner.ask(id, &maps_dir, folder, (t.x as f32, t.z as f32, t.heading), to, also)
                        }
                        _ => {
                            let _ = webview
                                .post_raw(&serde_json::json!({ "type": "routes", "id": id, "routes": [] }).to_string());
                        }
                    }
                }
                Some(PageMessage::Route { id, action, node, nodes }) => {
                    let block = &bridge.bridge().route;
                    following = None;
                    let reply = if action == PageRouteAction::SetStops {
                        held_vias.clear();
                        if nodes.len() > westplay_shared::MAX_ROUTE_STOPS {
                            Some(serde_json::json!({ "type": "routeAnswer", "id": id, "answer": "full" }).to_string())
                        } else {
                            let mut vias = Vec::with_capacity(nodes.len());
                            let mut valid = true;
                            for hex in &nodes {
                                match u64::from_str_radix(hex, 16) {
                                    Ok(uid) if uid != 0 => vias.push(uid),
                                    _ => {
                                        valid = false;
                                        break;
                                    }
                                }
                            }
                            if valid {
                                route_changes.ask(block, id, westplay_shared::RouteAction::SetStops, 0, &vias, now)
                            } else {
                                Some(
                                    serde_json::json!({ "type": "routeAnswer", "id": id, "answer": "noSuchNode" })
                                        .to_string(),
                                )
                            }
                        }
                    } else {
                        if matches!(action, PageRouteAction::End | PageRouteAction::Go) {
                            held_vias.clear();
                        }
                        let node = node.as_deref().and_then(|node| u64::from_str_radix(node, 16).ok()).unwrap_or(0);
                        route_changes.ask(block, id, action.into(), node, &[], now)
                    };
                    if let Some(reply) = reply {
                        let _ = webview.post_raw(&reply);
                    }
                }
                Some(PageMessage::Detours { id, nodes }) => {
                    // The trip's end: the last map node of the game's route.
                    let end = route_uids.as_ref().and_then(|uids| uids.iter().rev().find(|&&uid| uid != 0).copied());
                    let stops = nodes.iter().map(|node| u64::from_str_radix(node, 16).unwrap_or(0)).collect();
                    if let (Some(folder), Some(t), Some(end)) = (&map_shown.0, &last_telemetry, end) {
                        planner.ask_detours(id, &maps_dir, folder, (t.x as f32, t.z as f32, t.heading), end, stops);
                    }
                }
                Some(PageMessage::PreviewStops { id, nodes, positions }) => {
                    let targets: Vec<(u64, Option<[f32; 2]>)> = nodes
                        .iter()
                        .enumerate()
                        .map(|(i, hex)| {
                            let uid = u64::from_str_radix(hex, 16).unwrap_or(0);
                            (uid, positions.get(i).copied())
                        })
                        .collect();
                    let queued = match (&map_shown.0, &last_telemetry) {
                        (Some(folder), Some(t)) => {
                            planner.ask_preview(id, &maps_dir, folder, (t.x as f32, t.z as f32, t.heading), targets)
                        }
                        _ => false,
                    };
                    if !queued {
                        let _ = webview.post_raw(
                            &serde_json::json!({ "type": "routePreview", "id": id, "line": [], "length": 0.0, "seconds": 0.0 })
                                .to_string(),
                        );
                    }
                }
                Some(PageMessage::RoadDistances { id, nodes }) => {
                    let targets: Vec<u64> = nodes.iter().map(|hex| u64::from_str_radix(hex, 16).unwrap_or(0)).collect();
                    let queued = match (&map_shown.0, &last_telemetry) {
                        (Some(folder), Some(t)) => planner.ask_road_distances(
                            id,
                            &maps_dir,
                            folder,
                            (t.x as f32, t.z as f32, t.heading),
                            targets,
                        ),
                        _ => false,
                    };
                    if !queued {
                        let _ = webview.post_raw(
                            &serde_json::json!({ "type": "roadDistances", "id": id, "distances": [] }).to_string(),
                        );
                    }
                }
                Some(PageMessage::Follow { id, index }) => {
                    let picked = planner.last.as_ref().filter(|last| last.id == id).and_then(|last| {
                        Some((
                            last.routes.get(index)?.clone(),
                            last.roads.get(index)?.clone(),
                            last.positions.get(index)?.clone(),
                        ))
                    });
                    match picked {
                        Some((picked, roads, positions)) if picked.len() > 1 => {
                            let end = picked[picked.len() - 1];
                            let block = &bridge.bridge().route;
                            let _ = route_changes.ask(
                                block,
                                id | FOLLOWING,
                                westplay_shared::RouteAction::Follow,
                                end,
                                &[],
                                now,
                            );
                            let handover = handover::Handover::new(picked, roads, &positions);
                            // The last hand-over's waypoints go as this one sets the game's (without them).
                            held_vias.clear();
                            following = Some(Following { id, handover, positions, answered: None });
                        }
                        _ => {
                            let _ = webview.post_raw(&followed_message(id, false, "unexpected"));
                        }
                    }
                }
                Some(PageMessage::GameAction { id, action, auto_confirm }) => {
                    let block = &bridge.bridge().game_action;
                    if let Some(overtaken) =
                        game_actions.ask(block, id, action.into(), auto_confirm.unwrap_or(false), &player_keybinds, now)
                    {
                        let _ = webview.post_raw(&overtaken);
                    }
                }
                Some(PageMessage::RefreshJobMarket { id, trigger_quick_save }) => {
                    let want_quick_save = trigger_quick_save.unwrap_or(true);
                    if want_quick_save && player_keybinds[5] != 0 {
                        let block = &bridge.bridge().game_action;
                        if let Some(overtaken) = game_actions.ask(
                            block,
                            id,
                            westplay_shared::GameAction::QuickSave,
                            false,
                            &player_keybinds,
                            now,
                        ) {
                            let _ = webview.post_raw(&overtaken);
                        }
                        player_watch.request_refresh(Duration::from_secs(6));
                    } else {
                        player_watch.request_refresh(Duration::from_secs(1));
                        let answer =
                            if want_quick_save { GameActionAnswer::KeyUnbound } else { GameActionAnswer::Done };
                        let _ = webview.post_raw(&game_action::immediate_answer_message(id, answer));
                    }
                }
                Some(PageMessage::ClusterSettings { settings: cluster_cfg }) => {
                    let normalized = cluster_cfg.normalized();
                    let mut settings = config.settings.get();
                    if settings.cluster != normalized {
                        settings.cluster = normalized;
                        status.cluster_active_design = settings.cluster.active_design;
                        config.settings.set(settings.clone());
                        (config.on_settings)(&settings);
                    }
                }
                Some(PageMessage::ClusterCycle) => {
                    let mut settings = config.settings.get();
                    settings.cluster.active_design = settings.cluster.next_design();
                    status.cluster_active_design = settings.cluster.active_design;
                    config.settings.set(settings.clone());
                    (config.on_settings)(&settings);
                }
                Some(PageMessage::ClusterMedia { data }) => {
                    let msg = typed_data_message("clusterMedia", &data);
                    cluster_host.post_json(&msg);
                    cluster_media_message = Some(msg);
                }
                Some(PageMessage::ClusterNav { data }) => {
                    let msg = typed_data_message("clusterNav", &data);
                    cluster_host.post_json(&msg);
                    cluster_nav_message = Some(msg);
                }
                Some(PageMessage::ClusterTripReset { target }) => {
                    let normalized = match target.as_str() {
                        "a" | "b" | "all" => target.as_str(),
                        _ => "a",
                    };
                    let msg = serde_json::json!({ "type": "clusterTripReset", "target": normalized }).to_string();
                    cluster_host.post_json(&msg);
                }
                None => {}
            }
        }
        if had_page_messages {
            sync_media_resources!(now);
        }
        if let Some(answer) = game_actions.answer(&bridge.bridge().game_action, now) {
            let _ = webview.post_raw(&answer);
        }
        if let Some(routes) = planner.answer() {
            let _ = webview.post_raw(&routes);
            if let Some(last) = &planner.last {
                route_watch.offer(last.id, &last.routes, &last.positions);
            }
        }
        if let Some(detours) = planner.detours() {
            let _ = webview.post_raw(&detours);
        }
        if let Some(preview) = planner.preview() {
            let _ = webview.post_raw(&preview);
        }
        if let Some(distances) = planner.road_distances() {
            let _ = webview.post_raw(&distances);
        }
        if let Some(answer) = route_changes.answer(&bridge.bridge().route, now) {
            let reply: serde_json::Value = serde_json::from_str(&answer).unwrap_or_default();
            let id = reply["id"].as_u64().unwrap_or(0) as u32;
            if id & FOLLOWING == 0 {
                let _ = webview.post_raw(&answer);
            } else if let Some(follow) = following.as_mut().filter(|follow| follow.id == id & !FOLLOWING) {
                // Handing a route over: once the game has it, its new route is compared (below).
                match reply["answer"].as_str() {
                    Some("done") => follow.answered = Some((now, route_number)),
                    other => {
                        let _ = webview.post_raw(&followed_message(follow.id, false, other.unwrap_or("noAnswer")));
                        following = None;
                    }
                }
            }
        }
        // The game's route after handing one over: follows the one picked, or is held to it by another
        // waypoint, or the game won't (handover.rs).
        if let Some(follow) = following.as_mut()
            && let Some((since, before)) = follow.answered
        {
            if route_number != before
                && let Some(game) = &route_uids
            {
                let step = follow.handover.read(game);
                let picked = follow.handover.picked();
                let end = picked[picked.len() - 1];
                let block = &bridge.bridge().route;
                match step {
                    handover::Step::Follows => {
                        log!("route handed over: the game follows it ({} waypoints)", follow.handover.handed().len());
                        let _ = webview.post_raw(&followed_message(follow.id, true, "done"));
                        // Its waypoints stay in the game's route: never the player's stops.
                        held_vias = follow.handover.handed().to_vec();
                        let stops = stops_message(
                            route_number,
                            route_uids.as_deref(),
                            &route_waypoints,
                            &route_targets,
                            route_on_job,
                            &held_vias,
                        );
                        let _ = webview.post_raw(&stops);
                        route_stops_message = Some(stops);
                        following = None;
                    }
                    handover::Step::GivesUp => {
                        log!("route handed over: the game takes its own way");
                        held_vias.clear();
                        // Its own way, with none of the waypoints that tried to hold it (owner 2026-10-21: they
                        // were left in the game).
                        if !follow.handover.handed().is_empty() {
                            let _ = route_changes.ask(
                                block,
                                follow.id | FOLLOWING,
                                westplay_shared::RouteAction::Follow,
                                end,
                                &[],
                                now,
                            );
                        }
                        let _ = webview.post_raw(&followed_message(follow.id, false, "ownWay"));
                        following = None;
                    }
                    step => {
                        match step {
                            handover::Step::Hold { parts, via } => {
                                // Where the game leaves the route picked, and where the waypoint holds it: a route
                                // of ours the game won't take is looked into from these (owner 2026-10-21).
                                let at = |index: usize| follow.positions.get(index).copied().unwrap_or_default();
                                let (left, held) = (at(parts), at(via));
                                log!(
                                    "route handed over: the game leaves the route picked at node {:x} ({:.0}, {:.0}); waypoint at node {:x} ({:.0}, {:.0}), {} in all",
                                    picked[parts],
                                    left[0],
                                    left[1],
                                    picked[via],
                                    held[0],
                                    held[1],
                                    follow.handover.handed().len()
                                );
                            }
                            handover::Step::TryWithout(via) => {
                                log!(
                                    "route handed over: the game follows it; trying without the waypoint at node {via:x}"
                                );
                            }
                            handover::Step::PutBack => {
                                log!(
                                    "route handed over: that waypoint is needed; the ones that held the game handed back"
                                )
                            }
                            handover::Step::Follows | handover::Step::GivesUp => {}
                        }
                        let vias = follow.handover.handed();
                        let _ = route_changes.ask(
                            block,
                            follow.id | FOLLOWING,
                            westplay_shared::RouteAction::Follow,
                            end,
                            vias,
                            now,
                        );
                        follow.answered = None;
                    }
                }
            } else {
                let waited = now.saturating_duration_since(since);
                let handed = follow.handover.handed().len();
                let empty_after_via =
                    !game_elevated && handed > 0 && route_uids.is_none() && waited >= Duration::from_millis(1500);
                if empty_after_via || waited >= Duration::from_secs(6) {
                    // The plugin already returned `Done`, so if the route went empty (fast 1.5 s rollback) or
                    // readback stayed unchanged for 6 s (and the game isn't elevated), fall back to the destination
                    // without handover waypoints so a bad via node cannot leave the game's route stuck empty.
                    let answer = if game_elevated {
                        "elevated"
                    } else if handed > 0 {
                        let picked = follow.handover.picked();
                        let end = picked[picked.len() - 1];
                        let block = &bridge.bridge().route;
                        held_vias.clear();
                        log!(
                            "route handed over: plugin accepted ({handed} waypoint(s)), but route readback did not settle within {:.1} s (have_route={}); clearing handover waypoints",
                            waited.as_secs_f32(),
                            route_uids.is_some()
                        );
                        let _ = route_changes.ask(
                            block,
                            follow.id | FOLLOWING,
                            westplay_shared::RouteAction::Follow,
                            end,
                            &[],
                            now,
                        );
                        "ownWay"
                    } else {
                        log!("route handed over: plugin accepted, but no route readback arrived within 6 s");
                        "noAnswer"
                    };
                    let _ = webview.post_raw(&followed_message(follow.id, false, answer));
                    following = None;
                }
            }
        }

        // How YouTube's player plays, for the page; its WebView failing closes it (the page opens it again).
        if let Some(player) = &youtube {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[youtube] closed with the game");
                } else {
                    log!("[youtube] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = youtube_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = youtube.take() {
                    failed.close(&stage);
                }
                youtube_message = None;
                let _ = webview.post_media_json(&youtube::state_message(None), now);
            } else {
                // Every answer, and how the player plays now.
                let mut state = None;
                for report in player.take_reports() {
                    match report {
                        youtube::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        youtube::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&youtube::answer_message(&answer), now);
                        }
                        youtube::Report::Account(account) => {
                            let message = youtube::account_message(&account);
                            let _ = webview.post_media_json(&message, now);
                            youtube_account_message = Some(message);
                            if status.youtube_signed_in != Some(account.signed_in) {
                                status.youtube_signed_in = Some(account.signed_in);
                                (config.on_status)(&status);
                            }
                        }
                        youtube::Report::SignInWindow(open) => {
                            let _ = webview.post_media_json(&youtube::sign_in_message(open), now);
                            youtube_window_open = open;
                            status.youtube_signing_in = youtube_window_open || youtube_confirming;
                            (config.on_status)(&status);
                        }
                        youtube::Report::Confirming(confirming) => {
                            youtube_confirming = confirming;
                            status.youtube_signing_in = youtube_window_open || youtube_confirming;
                            (config.on_status)(&status);
                        }
                        youtube::Report::State(latest) => {
                            let heard = youtube_heard(&latest);
                            let loading = heard.doing == play_log::Doing::Loading;
                            if let Some(line) = youtube_log.heard(Some(heard)) {
                                log!("{line}");
                            }
                            // Still loading a while after it began: why not yet, as the page reads it.
                            if youtube_stuck.heard(latest.video.as_deref(), loading, Instant::now()) {
                                let video = latest.video.as_deref().unwrap_or("?");
                                let why =
                                    latest.diag.as_ref().map_or("nothing read".to_owned(), |diag| diag.to_string());
                                log!(
                                    "[youtube] {video} still loading after {} s: {why}",
                                    play_log::STUCK_AFTER.as_secs()
                                );
                            }
                            if youtube_was_playing && latest.state == 3 {
                                let video = latest.video.as_deref().unwrap_or("?");
                                log!("[youtube] {video} stopped to buffer at {:.1} s", latest.time);
                            }
                            youtube_was_playing = latest.state == 1;
                            // Playing with its picture not over the whole page (players, 2026-10-27: the next
                            // video small in the top left): what the page has, once a video and look.
                            if let Some(picture) = &latest.picture {
                                let seen = (latest.video.clone(), picture.clone());
                                if youtube_picture.as_ref() != Some(&seen) {
                                    let video = latest.video.as_deref().unwrap_or("?");
                                    log!("[youtube] {video}'s picture isn't over the whole page: {picture}");
                                    youtube_picture = Some(seen);
                                }
                            }
                            state = Some(latest);
                        }
                    }
                }
                if let Some(state) = state {
                    let message = youtube::state_message(Some(&state));
                    let _ = webview.post_media_json(&message, now);
                    youtube_message = Some(message);
                }
            }
        }

        // What Bilibili says, and its WebView failing or game exit closing it.
        if let Some(player) = &bilibili {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[bilibili] closed with the game");
                } else {
                    log!("[bilibili] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = bilibili_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = bilibili.take() {
                    failed.close(&stage);
                }
                bilibili_state = None;
                bilibili_playback = None;
                bilibili_window_open = false;
                status.bilibili_signed_in = None;
                status.bilibili_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&bilibili::state_message(None, false), now);
                let _ = webview.post_media_json(&bilibili::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        bilibili::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        bilibili::Report::State(state) => {
                            if status.bilibili_signed_in != Some(state.signed_in) {
                                status.bilibili_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            bilibili_state = Some(state);
                            state_changed = true;
                        }
                        bilibili::Report::SignInWindow(open) => {
                            bilibili_window_open = open;
                            status.bilibili_signing_in = bilibili_window_open || bilibili_confirming;
                            (config.on_status)(&status);
                            state_changed = true;
                        }
                        bilibili::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&bilibili::answer_message(&answer), now);
                        }
                        bilibili::Report::Playback(playback) => {
                            let heard = playback.as_ref().map(|pb| play_log::Heard {
                                doing: if pb.status == "playing" {
                                    play_log::Doing::Playing
                                } else {
                                    play_log::Doing::Paused
                                },
                                track: Some(pb.title.as_str()),
                                position: pb.position,
                            });
                            if let Some(line) = bilibili_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = bilibili::playback_message(playback.as_ref());
                            let _ = webview.post_media_json(&message, now);
                            bilibili_playback = playback.as_ref().map(|_| message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = bilibili_window_open || bilibili_confirming;
                    let _ = webview.post_media_json(&bilibili::state_message(bilibili_state.as_ref(), signing_in), now);
                }
            }
        }

        // What Ximalaya says, and its WebView failing or game exit closing it.
        if let Some(player) = &ximalaya {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[ximalaya] closed with the game");
                } else {
                    log!("[ximalaya] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = ximalaya_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = ximalaya.take() {
                    failed.close(&stage);
                }
                ximalaya_state = None;
                ximalaya_playback = None;
                ximalaya_last_error = None;
                ximalaya_window_open = false;
                status.ximalaya_signed_in = None;
                status.ximalaya_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&ximalaya::state_message(None, false), now);
                let _ = webview.post_media_json(&ximalaya::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        ximalaya::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        ximalaya::Report::State(state) => {
                            if status.ximalaya_signed_in != Some(state.signed_in) {
                                status.ximalaya_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            ximalaya_state = Some(state);
                            state_changed = true;
                        }
                        ximalaya::Report::SignInWindow(open) => {
                            ximalaya_window_open = open;
                            status.ximalaya_signing_in = ximalaya_window_open || ximalaya_confirming;
                            (config.on_status)(&status);
                            state_changed = true;
                        }
                        ximalaya::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&ximalaya::answer_message(&answer), now);
                        }
                        ximalaya::Report::Playback(playback) => {
                            let heard = playback.as_ref().map(|pb| play_log::Heard {
                                doing: match pb.status.as_str() {
                                    "playing" => play_log::Doing::Playing,
                                    "loading" => play_log::Doing::Loading,
                                    _ => play_log::Doing::Paused,
                                },
                                track: Some(pb.title.as_str()),
                                position: pb.position,
                            });
                            if let Some(line) = ximalaya_log.heard(heard) {
                                log!("{line}");
                            }
                            let next_error = playback.as_ref().and_then(|pb| pb.error.as_deref()).map(str::to_owned);
                            if next_error != ximalaya_last_error {
                                if let Some(err) = &next_error {
                                    let state = playback.as_ref().map_or("unknown", |pb| pb.status.as_str());
                                    log!("[ximalaya] {state}: {err}");
                                }
                                ximalaya_last_error = next_error;
                            }
                            let message = ximalaya::playback_message(playback.as_ref());
                            let _ = webview.post_media_json(&message, now);
                            ximalaya_playback = Some(message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = ximalaya_window_open || ximalaya_confirming;
                    let _ = webview.post_media_json(&ximalaya::state_message(ximalaya_state.as_ref(), signing_in), now);
                }
            }
        }

        // What Douyin says, and its WebView failing or game exit closing it.
        if let Some(player) = &douyin {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[douyin] closed with the game");
                } else {
                    log!("[douyin] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = douyin_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = douyin.take() {
                    failed.close(&stage);
                }
                douyin_state = None;
                douyin_playback = None;
                douyin_window_open = false;
                status.douyin_signed_in = None;
                status.douyin_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&douyin::state_message(None, false), now);
                let _ = webview.post_media_json(&douyin::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        douyin::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        douyin::Report::State(state) => {
                            if status.douyin_signed_in != Some(state.signed_in) {
                                status.douyin_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            douyin_state = Some(state);
                            state_changed = true;
                        }
                        douyin::Report::SignInWindow(open) => {
                            douyin_window_open = open;
                            status.douyin_signing_in = douyin_window_open || douyin_confirming;
                            (config.on_status)(&status);
                            state_changed = true;
                        }
                        douyin::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&douyin::answer_message(&answer), now);
                        }
                        douyin::Report::Playback(playback) => {
                            let heard = playback.as_ref().map(|pb| play_log::Heard {
                                doing: if pb.status == "playing" {
                                    play_log::Doing::Playing
                                } else {
                                    play_log::Doing::Paused
                                },
                                track: Some(pb.title.as_str()),
                                position: pb.position,
                            });
                            if let Some(line) = douyin_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = douyin::playback_message(playback.as_ref());
                            let _ = webview.post_media_json(&message, now);
                            douyin_playback = Some(message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = douyin_window_open || douyin_confirming;
                    let _ = webview.post_media_json(&douyin::state_message(douyin_state.as_ref(), signing_in), now);
                }
            }
        }

        // What Hongguo says, and its WebView failing or game exit closing it.
        if let Some(player) = &hongguo {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[hongguo] closed with the game");
                } else {
                    log!("[hongguo] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = hongguo_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = hongguo.take() {
                    failed.close(&stage);
                }
                hongguo_state = None;
                hongguo_playback = None;
                hongguo_window_open = false;
                status.hongguo_signed_in = None;
                status.hongguo_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&hongguo::state_message(None, false), now);
                let _ = webview.post_media_json(&hongguo::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        hongguo::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        hongguo::Report::State(state) => {
                            if status.hongguo_signed_in != Some(state.signed_in) {
                                status.hongguo_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            hongguo_state = Some(state);
                            state_changed = true;
                        }
                        hongguo::Report::SignInWindow(open) => {
                            hongguo_window_open = open;
                            status.hongguo_signing_in = hongguo_window_open || hongguo_confirming;
                            (config.on_status)(&status);
                            state_changed = true;
                        }
                        hongguo::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&hongguo::answer_message(&answer), now);
                        }
                        hongguo::Report::Playback(playback) => {
                            let heard = playback.as_ref().map(|pb| play_log::Heard {
                                doing: if pb.status == "playing" {
                                    play_log::Doing::Playing
                                } else {
                                    play_log::Doing::Paused
                                },
                                track: Some(pb.title.as_str()),
                                position: pb.position,
                            });
                            if let Some(line) = hongguo_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = hongguo::playback_message(playback.as_ref());
                            let _ = webview.post_media_json(&message, now);
                            hongguo_playback = playback.as_ref().map(|_| message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = hongguo_window_open || hongguo_confirming;
                    let _ = webview.post_media_json(&hongguo::state_message(hongguo_state.as_ref(), signing_in), now);
                }
            }
        }

        // What NetEase Cloud Music says, and its WebView failing or game exit closing it.
        if let Some(player) = &netease {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[netease] closed with the game");
                } else {
                    log!("[netease] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = netease_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = netease.take() {
                    failed.close(&stage);
                }
                netease_state = None;
                netease_playback = None;
                netease_window_open = false;
                status.netease_signed_in = None;
                status.netease_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&netease::state_message(None, false), now);
                let _ = webview.post_media_json(&netease::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        netease::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        netease::Report::State(state) => {
                            if status.netease_signed_in != Some(state.signed_in) {
                                status.netease_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            netease_state = Some(state);
                            state_changed = true;
                        }
                        netease::Report::SignInWindow(open) => {
                            netease_window_open = open;
                            status.netease_signing_in = netease_window_open || netease_confirming;
                            (config.on_status)(&status);
                            state_changed = true;
                        }
                        netease::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&netease::answer_message(&answer), now);
                        }
                        netease::Report::Playback(playback) => {
                            let heard = playback.as_ref().map(|pb| play_log::Heard {
                                doing: if pb.status == "playing" {
                                    play_log::Doing::Playing
                                } else {
                                    play_log::Doing::Paused
                                },
                                track: Some(pb.title.as_str()),
                                position: pb.position,
                            });
                            if let Some(line) = netease_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = netease::playback_message(playback.as_ref());
                            let _ = webview.post_media_json(&message, now);
                            netease_playback = Some(message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = netease_window_open || netease_confirming;
                    let _ = webview.post_media_json(&netease::state_message(netease_state.as_ref(), signing_in), now);
                }
            }
        }

        // What QQ Music says, and its WebView failing or game exit closing it.
        if let Some(player) = &qqmusic {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[qqmusic] closed with the game");
                } else {
                    log!("[qqmusic] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = qqmusic_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = qqmusic.take() {
                    failed.close(&stage);
                }
                qqmusic_state = None;
                qqmusic_playback = None;
                qqmusic_window_open = false;
                status.qqmusic_signed_in = None;
                status.qqmusic_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&qqmusic::state_message(None, false), now);
                let _ = webview.post_media_json(&qqmusic::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        qqmusic::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        qqmusic::Report::State(state) => {
                            if status.qqmusic_signed_in != Some(state.signed_in) {
                                status.qqmusic_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            qqmusic_state = Some(state);
                            state_changed = true;
                        }
                        qqmusic::Report::SignInWindow(open) => {
                            qqmusic_window_open = open;
                            status.qqmusic_signing_in = qqmusic_window_open || qqmusic_confirming;
                            (config.on_status)(&status);
                            state_changed = true;
                        }
                        qqmusic::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&qqmusic::answer_message(&answer), now);
                        }
                        qqmusic::Report::Playback(playback) => {
                            let heard = playback.as_ref().map(|pb| play_log::Heard {
                                doing: if pb.status == "playing" {
                                    play_log::Doing::Playing
                                } else {
                                    play_log::Doing::Paused
                                },
                                track: Some(pb.title.as_str()),
                                position: pb.position,
                            });
                            if let Some(line) = qqmusic_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = qqmusic::playback_message(playback.as_ref());
                            let _ = webview.post_media_json(&message, now);
                            qqmusic_playback = playback.as_ref().map(|_| message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = qqmusic_window_open || qqmusic_confirming;
                    let _ = webview.post_media_json(&qqmusic::state_message(qqmusic_state.as_ref(), signing_in), now);
                }
            }
        }

        // What Apple Music's page says, and its sign-in window, for the page; its WebView failing closes it.
        if let Some(player) = &apple_music {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[apple music] closed with the game");
                } else {
                    log!("[apple music] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = apple_music_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = apple_music.take() {
                    failed.close(&stage);
                }
                apple_music_state = None;
                apple_music_playback = None;
                (apple_music_window_open, apple_music_confirming) = (false, false);
                status.apple_music_signed_in = None;
                status.apple_music_signing_in = false;
                (config.on_status)(&status);
                let _ = webview.post_media_json(&apple_music::state_message(None, false), now);
                let _ = webview.post_media_json(&apple_music::playback_message(None), now);
            } else {
                let mut state_changed = false;
                for report in player.take_reports() {
                    match report {
                        apple_music::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        apple_music::Report::State(state) => {
                            if status.apple_music_signed_in != Some(state.signed_in) {
                                status.apple_music_signed_in = Some(state.signed_in);
                                (config.on_status)(&status);
                            }
                            apple_music_state = Some(state);
                            state_changed = true;
                        }
                        apple_music::Report::SignInWindow(open) => {
                            apple_music_window_open = open;
                            state_changed = true;
                        }
                        // The cab shows it signing in until the page here says it's signed in (not signed out
                        // for a moment as it loads again).
                        apple_music::Report::Confirming(confirming) => {
                            apple_music_confirming = confirming;
                            state_changed = true;
                        }
                        // Answers and what plays go straight on to the page (never logged).
                        apple_music::Report::Answer(answer) => {
                            let _ = webview.post_media_json(&apple_music::answer_message(&answer), now);
                        }
                        // Times only (never what played): for the log.
                        apple_music::Report::Timing(timing) => log!("{}", timing.line()),
                        apple_music::Report::Playback(playback) => {
                            let heard = playback.as_deref().map(|playback| play_log::Heard {
                                doing: play_log::doing(playback.loading, playback.playing),
                                track: playback.track.as_ref().map(|track| track.id.as_str()),
                                position: playback.position,
                            });
                            if let Some(line) = apple_music_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = apple_music::playback_message(playback.as_deref());
                            let _ = webview.post_media_json(&message, now);
                            apple_music_playback = Some(message);
                        }
                    }
                }
                if state_changed {
                    let signing_in = apple_music_window_open || apple_music_confirming;
                    if status.apple_music_signing_in != signing_in {
                        status.apple_music_signing_in = signing_in;
                        (config.on_status)(&status);
                    }
                    let message = apple_music::state_message(apple_music_state.as_ref(), signing_in);
                    let _ = webview.post_media_json(&message, now);
                }
            }
        }

        // What Player's page says, for the page; its WebView failing closes it, as the game closing does.
        if let Some(player) = &music_player {
            if player.failed() || players_closing {
                if players_closing {
                    log!("[player] closed with the game");
                } else {
                    log!("[player] its browser failed: closed, the page opens it again");
                }
                if let Some(line) = music_player_log.heard(None) {
                    log!("{line}");
                }
                if let Some(failed) = music_player.take() {
                    failed.close(&stage);
                }
                music_player_playback = None;
                let _ = webview.post_media_json(&music_folder::playback_message(None), now);
            } else {
                for report in player.take_reports() {
                    match report {
                        music_folder::Report::Spectrum(bars) => {
                            let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                        }
                        music_folder::Report::Playback(playback) => {
                            // Times only in the log, never the song.
                            let heard = playback.as_deref().map(|playback| play_log::Heard {
                                doing: play_log::doing(playback.loading, playback.playing),
                                track: Some(playback.file.as_str()),
                                position: playback.position,
                            });
                            if let Some(line) = music_player_log.heard(heard) {
                                log!("{line}");
                            }
                            let message = music_folder::playback_message(playback.as_deref());
                            let _ = webview.post_media_json(&message, now);
                            music_player_playback = Some(message);
                        }
                    }
                }
            }
        }

        // What Safari's pages say, for the page; its browser failing closes it, as the game closing does (every tab
        // let go: the page shows them again as it wants them).
        if let Some(browser) = &mut safari {
            for report in browser.take_reports(&stage) {
                let message = report.message();
                match &report {
                    safari::Report::Tab { tab, .. } => {
                        safari_tabs.insert(*tab, message.clone());
                    }
                    safari::Report::Closed { tab } | safari::Report::LetGo { tab } => {
                        safari_tabs.remove(tab);
                    }
                    safari::Report::Playing(playing) => safari_playing = *playing,
                    _ => {}
                }
                let _ = webview.post_raw(&message);
            }
            if browser.failed() || players_closing {
                if players_closing {
                    log!("[safari] closed with the game");
                } else {
                    log!("[safari] its browser failed: closed, the page opens it again");
                }
                for tab in browser.live() {
                    let _ = webview.post_raw(&safari::Report::LetGo { tab }.message());
                }
                if let Some(gone) = safari.take() {
                    gone.close(&stage);
                }
                safari_tabs.clear();
                if safari_playing {
                    safari_playing = false;
                    let _ = webview.post_raw(&safari::Report::Playing(false).message());
                }
            }
        }

        // What YouTube Music's page says, and its sign-in window, for the page; its WebView failing closes it.

        // What the player typed on their own keyboard, and whether it types (the plugin decides: the truck
        // standing still, a field selected then).
        let typing_block = &bridge.bridge().typing;
        let typed: Vec<u32> = std::iter::from_fn(|| typing_block.keys.pop()).collect();
        if let Some(message) = typing::typed_message(&typed, typing::clipboard_text) {
            let _ = webview.post_raw(&message);
        }
        let state = westplay_shared::TypingState::from_code(typing_block.state.load(Ordering::Acquire));
        if typing_state != Some(state) {
            typing_state = Some(state);
            let _ = webview.post_raw(&typing::state_message(state));
        }

        // Recheck actual playback and login state before making an idle page non-resident.
        if now.saturating_duration_since(last_resource_check) >= Duration::from_secs(1) {
            last_resource_check = now;
            // Safari idle recycle: release its dedicated Chromium process tree after 3 min hidden & silent
            // (tabs, cookies, and history remain preserved; reopening restores the active tab on demand).
            if let Some(browser) = &safari {
                if browser.shown().is_some() || safari_playing {
                    safari_idle_since = None;
                } else {
                    let idle_since = *safari_idle_since.get_or_insert(now);
                    if now.saturating_duration_since(idle_since) >= Duration::from_secs(180) {
                        log!("[resources] safari idle for 3 m: recycling its browser process tree");
                        for tab in browser.live() {
                            let _ = webview.post_raw(&safari::Report::LetGo { tab }.message());
                        }
                        if let Some(gone) = safari.take() {
                            gone.close(&stage);
                        }
                        safari_tabs.clear();
                        safari_idle_since = None;
                    }
                }
            } else {
                safari_idle_since = None;
            }
            // Cabin WebView2 progressive suspend: when neither game, LAN cabin viewer, dev window, nor Safari
            // needs the cabin page for 60 s, suspend it to drop active CPU/memory; resume instantly on demand.
            let cab_needed = game_running
                || status.game_connected
                || _dev_window.is_some()
                || safari.is_some()
                || lan.as_ref().is_some_and(lan::Lan::has_cabin_viewers);
            if cab_needed {
                cab_idle_since = None;
                if cab_suspended {
                    cab_suspended = false;
                    webview.resume();
                    log!("[resources] cab resumed");
                }
            } else {
                let idle_since = *cab_idle_since.get_or_insert(now);
                if !cab_suspended && now.saturating_duration_since(idle_since) >= Duration::from_secs(60) {
                    cab_suspended = true;
                    webview.try_suspend();
                    log!("[resources] cab suspended (idle 60 s with no game or LAN viewer)");
                }
            }
            sync_media_resources!(now);
            for app in webview.media_due(now) {
                log!("[resources] {} idle for 30 s: releasing its page", app.name());
                match app {
                    resources::App::Youtube => {
                        if let Some(closing) = youtube.take() {
                            closing.close(&stage);
                        }
                        youtube_message = None;
                        youtube_was_playing = false;
                        youtube_picture = None;
                        let _ = youtube_log.heard(None);
                    }
                    resources::App::AppleMusic => {
                        if let Some(closing) = apple_music.take() {
                            closing.close(&stage);
                        }
                        apple_music_state = None;
                        apple_music_playback = None;
                        let _ = apple_music_log.heard(None);
                    }
                    resources::App::Bilibili => {
                        if let Some(closing) = bilibili.take() {
                            closing.close(&stage);
                        }
                        bilibili_state = None;
                        bilibili_playback = None;
                        let _ = bilibili_log.heard(None);
                    }
                    resources::App::Ximalaya => {
                        if let Some(closing) = ximalaya.take() {
                            closing.close(&stage);
                        }
                        ximalaya_state = None;
                        ximalaya_playback = None;
                        ximalaya_last_error = None;
                        let _ = ximalaya_log.heard(None);
                    }
                    resources::App::Douyin => {
                        if let Some(closing) = douyin.take() {
                            closing.close(&stage);
                        }
                        douyin_state = None;
                        douyin_playback = None;
                        let _ = douyin_log.heard(None);
                    }
                    resources::App::Hongguo => {
                        if let Some(closing) = hongguo.take() {
                            closing.close(&stage);
                        }
                        hongguo_state = None;
                        hongguo_playback = None;
                        let _ = hongguo_log.heard(None);
                    }
                    resources::App::Netease => {
                        if let Some(closing) = netease.take() {
                            closing.close(&stage);
                        }
                        netease_state = None;
                        netease_playback = None;
                        let _ = netease_log.heard(None);
                    }
                    resources::App::Qqmusic => {
                        if let Some(closing) = qqmusic.take() {
                            closing.close(&stage);
                        }
                        qqmusic_state = None;
                        qqmusic_playback = None;
                        let _ = qqmusic_log.heard(None);
                    }
                    resources::App::Player => {
                        if let Some(closing) = music_player.take() {
                            closing.close(&stage);
                        }
                        music_player_playback = None;
                        let _ = music_player_log.heard(None);
                    }
                }
                webview.media_sync(&[(app, false, false)], now);
            }
        }

        // YouTube's, Apple Music's, YouTube Music's and Spotify's sound from the truck's own speakers, heard from the
        // driver's head (as last told, every 50 ms); muffled with the camera outside the cab, seen on every pass (as
        // quick as the game's cut).
        if let (Some(truck), Some(telemetry)) = (&last_truck, &last_telemetry) {
            let plugin = &bridge.bridge().plugin;
            // The cab drawn: WestPlay's screen, or the cab's mark (the tablet's left out as the player looks away).
            let cab_drawn = camera::drawn_frame(
                plugin.screen_frame.load(Ordering::Acquire),
                plugin.cab_frame.load(Ordering::Acquire),
            );
            let game_frame = plugin.heartbeat.load(Ordering::Acquire);
            let (electrics, paused) = (telemetry.electric_enabled, telemetry.paused);
            let outside = camera.outside(truck.id.as_str(), cab_drawn, game_frame, electrics, paused);
            let outside_changed = outside != was_outside;
            if outside_changed {
                was_outside = outside;
                log!("camera: {} the cab", if outside { "outside" } else { "in" });
            }
            // The game's menu gone while it's still paused: the music back as its still picture shows.
            let gone = menu.update(paused, camera::drawn(cab_drawn, game_frame), outside);
            let menu_changed = gone != menu_gone;
            if menu_changed {
                menu_gone = gone;
                if gone {
                    log!("the game's menu has gone, the game about to run again");
                }
                let _ = webview.post_raw(&serde_json::json!({ "type": "menuGone", "gone": gone }).to_string());
            }
            // Camera cuts apply immediately; continuous head/speaker updates run at the 20 Hz telemetry cadence
            // instead of every 1 ms host loop iteration.
            if outside_changed
                || menu_changed
                || now.saturating_duration_since(last_cab_update) >= Duration::from_millis(50)
            {
                last_cab_update = now;
                let distance = camera::Camera::distance(telemetry, outside).unwrap_or(0.0) as f32;
                let turn = game_settings.camera().steering_turn(telemetry.steering);
                let head = speakers::Head::of(telemetry).turned(turn);
                // The truck's speakers: a coach's driver's or its passengers' as the companion's setting chooses; its
                // parts' for a truck whose speakers come with them (none until they're found), else its own.
                let truck_speakers = match (&coach_sets, &part_speakers) {
                    (Some((driver, passengers)), _) => Some(match config.settings.get_arc().sound.coach {
                        settings::CoachSpeakers::Driver => driver.as_slice(),
                        settings::CoachSpeakers::Passengers => passengers.as_slice(),
                    }),
                    (None, Some(found)) if found.truck == *truck => found.speakers.as_deref(),
                    _ if speakers::by_parts(truck.id.as_str()) => None,
                    _ => speakers::in_truck(truck.id.as_str()),
                };
                if let Some(player) = &youtube {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &apple_music {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &bilibili {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &ximalaya {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &douyin {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &hongguo {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &netease {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &qqmusic {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(player) = &music_player {
                    let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
                if let Some(browser) = &mut safari {
                    browser.cab(truck_speakers, head, outside, distance, equalizer, spectrum);
                }
            }
        }

        let cur_settings = config.settings.get_arc();
        let cluster_map_entities = cluster_host.is_running() && cluster_needs_map_entities(&cur_settings.cluster);
        let cluster_traffic = cluster_host.is_running() && cluster_needs_traffic(&cur_settings.cluster);

        // TruckersMP's players around the player, as the plugin last wrote them: to the page as they change (each
        // game frame's), at most 30 times a second; none when the game isn't under TruckersMP.
        if now.saturating_duration_since(last_nearby_post) >= NEARBY_POST_EVERY {
            last_nearby_post = now;
            let nearby = if truckersmp { bridge.bridge().plugin.nearby.read() } else { None };
            let frame = nearby.as_ref().map(|nearby| nearby.frame).filter(|&frame| frame != 0);
            if frame != nearby_sent {
                nearby_sent = frame;
                let msg = nearby_message(nearby.as_ref().filter(|_| frame.is_some()));
                let _ = webview.post_raw(&msg);
                if cluster_map_entities {
                    cluster_host.post_json(&msg);
                }
                last_nearby_msg = Some(msg);
            }
        }

        // Traffic light semaphores around the player: to the page as they change (each
        // game frame's), at most 20 times a second; none when the game isn't running.
        if now.saturating_duration_since(last_semaphores_post) >= SEMAPHORES_POST_EVERY {
            last_semaphores_post = now;
            let semaphores = if game_running { bridge.bridge().plugin.semaphores.read() } else { None };
            let frame = semaphores.as_ref().map(|s| s.frame).filter(|&frame| frame != 0);
            if frame != semaphores_sent {
                semaphores_sent = frame;
                let msg = semaphores_message(semaphores.as_ref().filter(|_| frame.is_some()));
                let _ = webview.post_raw(&msg);
                if cluster_map_entities {
                    cluster_host.post_json(&msg);
                }
                last_semaphores_msg = Some(msg);
            }
        }

        // Single-player AI vehicles around the player (for the cluster's 3D Driver Assist), up to 30 Hz.
        // Only polled and forwarded while the active cluster view is `Assist` and game is not paused.
        let game_paused = last_telemetry.is_some_and(|t| t.paused);
        if cluster_traffic && !game_paused && now.saturating_duration_since(last_traffic_post) >= NEARBY_POST_EVERY {
            last_traffic_post = now;
            let traffic = if game_running { bridge.bridge().plugin.traffic.read() } else { None };
            let frame = traffic.as_ref().map(|t| t.frame).filter(|&f| f != 0);
            if frame != traffic_sent {
                traffic_sent = frame;
                let msg = traffic_message(traffic.as_ref().filter(|_| frame.is_some()));
                cluster_host.post_json(&msg);
                last_traffic_msg = Some(msg);
            }
        }

        let telemetry_every =
            if effective_lite { TELEMETRY_POST_EVERY_LITE } else { TELEMETRY_POST_EVERY };
        if now.saturating_duration_since(last_telemetry_post) >= telemetry_every {
            last_telemetry_post = now;
            let plugin = &bridge.bridge().plugin;
            // A write the game never finished (it crashed in the middle) reads as nothing: nothing to send. A
            // game that closed leaves its last telemetry behind: not sent (a page reloading would power on).
            if game_running
                && let Some(telemetry) = plugin.telemetry.read()
                && last_telemetry != Some(telemetry)
            {
                let immediate = last_telemetry.is_none_or(|prev| telemetry_needs_immediate_post(&prev, &telemetry));
                let min_gap = if telemetry.paused {
                    Duration::from_millis(250)
                } else {
                    Duration::from_millis(100)
                };
                let should_send = immediate || now.saturating_duration_since(last_telemetry_sent_at) >= min_gap;
                if !should_send {
                    // Defer noisy micro-updates while stationary/paused (e.g. idle RPM/fuel float jitter).
                } else {
                    let was_paused = last_telemetry.is_some_and(|prev| prev.paused);
                    let rpm_limit_changed = last_telemetry.is_some_and(|prev| {
                        prev.rpm_limit > 800.0
                            && telemetry.rpm_limit > 800.0
                            && (prev.rpm_limit - telemetry.rpm_limit).abs() > 1.0
                    });
                    last_telemetry = Some(telemetry);
                    last_telemetry_sent_at = now;
                    if was_paused != telemetry.paused {
                        cluster_host.set_capture_fps(effective_lite, telemetry.paused);
                    }
                    if rpm_limit_changed {
                        player_watch.request_refresh(Duration::from_secs(5));
                    }
                    let msg = typed_data_message("telemetry", &telemetry);
                    let _ = webview.post_raw(&msg);
                    cluster_host.post_json(&msg);
                    cluster_host.set_night_dimming(
                        cur_settings.cluster.night_dimming,
                        telemetry.dashboard_backlight,
                        telemetry.low_beam,
                    );
                }
            }
            if let Some(truck) = plugin.truck.read()
                && last_truck != Some(truck)
            {
                if truck != TruckInfo::default() {
                    startup::mark("host: truck sent to the page");
                }
                last_truck = Some(truck);
                // A bus's Gps part: its glass is the truck's (the layout the same).
                if let Some(layout) = last_layout {
                    place_page(layout, last_truck.as_ref(), &mut page_place, &stage, &webview, &mut pointer);
                }
                coach_sets = speakers::coach(truck.id.as_str(), truck.axles).map(|coach| {
                    let sets = (coach.driver_speakers(truck.head), coach.passenger_speakers(truck.head));
                    log!(
                        "speakers: {} ({}), {} axles: coach {}, the driver's {}, the passengers' {}",
                        truck.id.as_str(),
                        truck.plate.as_str(),
                        truck.axles,
                        coach.interior,
                        sets.0.len(),
                        sets.1.len()
                    );
                    sets
                });
                if coach_sets.is_none() && speakers::is_coach(truck.id.as_str()) {
                    let (id, plate) = (truck.id.as_str(), truck.plate.as_str());
                    log!("speakers: {id} ({plate}): no coach body on {} axles", truck.axles);
                }
                player_watch.truck(truck);
                if truck != TruckInfo::default() {
                    player_watch.request_refresh(Duration::from_secs(5));
                }
                let msg = typed_data_message("truck", &truck);
                let _ = webview.post_raw(&msg);
                cluster_host.post_json(&msg);
            }
            if let Some(job) = plugin.job.read()
                && last_job != Some(job)
            {
                last_job = Some(job);
                let msg = typed_data_message("job", &job);
                let _ = webview.post_raw(&msg);
                cluster_host.post_json(&msg);
            }
            if game_running {
                while let Some(event) = plugin.gameplay_events.pop() {
                    if matches!(event.kind, GAMEPLAY_EVENT_JOB_DELIVERED | GAMEPLAY_EVENT_JOB_CANCELLED) {
                        player_watch.request_refresh(Duration::from_secs(5));
                    }
                    let msg = typed_data_message("gameplayEvent", &event);
                    let _ = webview.post_raw(&msg);
                    cluster_host.post_json(&msg);
                }
            }
            let cluster_slot = plugin.cluster_layout.load(Ordering::Acquire);
            if cluster_host.is_running() {
                let cluster_in_game_mesh = cur_settings.cluster.enabled
                    && game_running
                    && plugin.cluster_supported.load(Ordering::Acquire) == westplay_shared::cluster::CLUSTER_SUPPORTED;
                let cluster_mobile_now = lan.as_ref().is_some_and(lan::Lan::has_cluster_viewers);
                if cluster_mobile_now {
                    last_cluster_mobile_at = Some(now);
                }
                let cluster_mobile_grace_now =
                    last_cluster_mobile_at.is_some_and(|at| now.saturating_duration_since(at) < Duration::from_secs(5));
                if let Some(server) = &lan {
                    let _ = server.take_cluster_viewport_changed();
                }
                let mobile_aspect =
                    mobile_cluster_aspect_for(lan.as_ref(), cluster_mobile_now, cluster_mobile_grace_now);
                let aspect = cluster_host.apply_layout(
                    cluster_slot,
                    last_truck.as_ref().map_or("", |t| t.id.as_str()),
                    cluster_in_game_mesh,
                    mobile_aspect,
                );
                if let Some(server) = &lan {
                    server.set_cluster_aspect(aspect);
                }
            }
            let layout = plugin.screen_layout.load(Ordering::Acquire);
            if last_layout != Some(layout) {
                last_layout = Some(layout);
                // The page in the shape the game shows it in on this screen (none drawn yet: as it was), before
                // the page hears of the screen and lays itself out for it.
                place_page(layout, last_truck.as_ref(), &mut page_place, &stage, &webview, &mut pointer);
                let _ = webview.post_raw(&screen_message(layout));
            }
        }

        // Event-driven STA wait: wakes immediately on any Win32/WebView2 COM message while sleeping cleanly
        // until the earliest pending capture/telemetry/check deadline.
        let lan_active = lan.as_ref().is_some_and(lan::Lan::has_viewers);
        let wait_ms = if !game_running && !status.screen_drawing && _dev_window.is_none() && !lan_active {
            let any_media = youtube.is_some()
                || apple_music.is_some()
                || bilibili.is_some()
                || ximalaya.is_some()
                || douyin.is_some()
                || hongguo.is_some()
                || netease.is_some()
                || qqmusic.is_some()
                || music_player.is_some()
                || safari.is_some();
            if any_media { 20 } else { 50 }
        } else {
            let mut deadline = now + Duration::from_millis(16);
            if let Some(p) = &pipeline
                && let Some(due) = p.capture.next_deadline(cursor_look)
            {
                deadline = deadline.min(due);
            }
            if let Some(due) = cluster_host.next_deadline() {
                deadline = deadline.min(due);
            }
            let telemetry_every =
                if effective_lite { TELEMETRY_POST_EVERY_LITE } else { TELEMETRY_POST_EVERY };
            deadline = deadline.min(last_telemetry_post + telemetry_every);
            deadline = deadline.min(last_check + Duration::from_millis(200));
            let remaining = deadline.saturating_duration_since(Instant::now());
            (remaining.as_millis() as u32).clamp(1, 16)
        };
        wait_for_messages(wait_ms);
    }

    cluster_host.hibernate(&bridge);
    host.cluster_enabled.store(0, Ordering::Release);
    host.frame_generation.store(0, Ordering::Release);
    host.screen_enabled.store(0, Ordering::Release);
    host.pid.store(0, Ordering::Release);
    drop(pipeline);
    if browser_gone {
        return Err(Box::new(BrowserGone));
    }
    if gpu_changed {
        return Err(Box::new(graphics::GpuChanged));
    }
    Ok(())
}

/// Whether the game's plugin is alive, judged by its heartbeat (its frame count) having moved within
/// [`GAME_TIMEOUT`]. The first value seen proves nothing: a game that's gone may have left it.
#[derive(Default)]
struct Liveness {
    last: Option<(u64, Instant)>,
}

/// A game whose heartbeat stands still this long is taken to be gone (crashed, or stopped responding).
const GAME_TIMEOUT: Duration = Duration::from_secs(3);

impl Liveness {
    fn update(&mut self, heartbeat: u64, now: Instant) -> bool {
        match self.last {
            Some((seen, _)) if seen == heartbeat => {}
            Some(_) => self.last = Some((heartbeat, now)),
            None => self.last = Some((heartbeat, now.checked_sub(GAME_TIMEOUT).unwrap_or(now))),
        }
        self.last.is_some_and(|(_, moved)| now.duration_since(moved) < GAME_TIMEOUT)
    }
}

/// Being the one WestPlay running in this Windows session: two would both drive the game's bridge (taking
/// turns at its typed-key queue, which has room for one reader, and flipping the game between their frames).
/// Held for as long as the app runs; a WestPlay that's killed lets go with its process.
pub struct Instance(windows::Win32::Foundation::HANDLE);

// SAFETY: a handle to a named mutex, only ever closed (once, as it goes), from whichever thread.
unsafe impl Send for Instance {}

impl Instance {
    /// Claims being the one WestPlay, or `None` if another is running.
    pub fn claim() -> Option<Self> {
        Self::claim_named(windows::core::w!(r"Local\WestPlay.Instance"))
    }

    fn claim_named(name: windows::core::PCWSTR) -> Option<Self> {
        use windows::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError};
        // SAFETY: a plain call: the name is a static string, the mutex is the process's own.
        let handle = unsafe { windows::Win32::System::Threading::CreateMutexW(None, false, name) }.ok()?;
        // SAFETY: reads this thread's last error, right after the call it's for.
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            // SAFETY: `handle` was just opened, and nothing else holds it.
            unsafe {
                let _ = CloseHandle(handle);
            }
            return None;
        }
        Some(Self(handle))
    }
}

impl Drop for Instance {
    fn drop(&mut self) {
        // SAFETY: the mutex is this `Instance`'s own, closed once, as it goes.
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

/// Named event signaled by a second launch to bring the running companion window to the foreground.
pub struct WakeSignal(windows::Win32::Foundation::HANDLE);

// SAFETY: an OS event handle, waited on or closed once on drop.
unsafe impl Send for WakeSignal {}
// SAFETY: Win32 event handles are thread-safe for wait/signal operations.
unsafe impl Sync for WakeSignal {}

impl WakeSignal {
    /// Creates (or opens) the session's auto-reset wake event.
    pub fn create() -> Option<Self> {
        Self::create_named(windows::core::w!(r"Local\WestPlay.ShowWindow"))
    }

    fn create_named(name: windows::core::PCWSTR) -> Option<Self> {
        // SAFETY: static name, auto-reset unsignaled event owned by this wrapper.
        let handle = unsafe { windows::Win32::System::Threading::CreateEventW(None, false, false, name) }.ok()?;
        Some(Self(handle))
    }

    /// Blocks until another launch signals this event (or `timeout_ms` elapses); returns `true` if signaled.
    pub fn wait_timeout(&self, timeout_ms: u32) -> bool {
        use windows::Win32::Foundation::WAIT_OBJECT_0;
        // SAFETY: `self.0` is a valid event handle alive for `&self`.
        unsafe { windows::Win32::System::Threading::WaitForSingleObject(self.0, timeout_ms) == WAIT_OBJECT_0 }
    }

    /// Blocks indefinitely until another launch signals this event.
    pub fn wait(&self) -> bool {
        self.wait_timeout(windows::Win32::System::Threading::INFINITE)
    }
}

impl Drop for WakeSignal {
    fn drop(&mut self) {
        // SAFETY: the handle is this `WakeSignal`'s own, closed once on drop.
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

/// Signals the already-running WestPlay companion instance to bring its window up (from the tray or taskbar),
/// granting it foreground activation permission first. Returns `false` if no companion wake event exists.
pub fn wake_running_instance() -> bool {
    wake_named(windows::core::w!(r"Local\WestPlay.ShowWindow"))
}

fn wake_named(name: windows::core::PCWSTR) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{EVENT_MODIFY_STATE, OpenEventW, SetEvent};
    use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
    // SAFETY: plain Win32 calls; `AllowSetForegroundWindow` lets the running background process take focus.
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let Ok(handle) = OpenEventW(EVENT_MODIFY_STATE, false, name) else {
            return false;
        };
        let ok = SetEvent(handle).is_ok();
        let _ = CloseHandle(handle);
        ok
    }
}

/// Tells the player WestPlay is already running (a second one was started), in a message box.
pub fn tell_already_running() {
    use windows::Win32::UI::WindowsAndMessaging::{MB_ICONINFORMATION, MB_OK, MessageBoxW};
    // SAFETY: a message box with static strings, no owner window.
    unsafe {
        MessageBoxW(
            None,
            windows::core::w!("TruckPlay is already running. Find it in the taskbar or the notification area."),
            windows::core::w!("TruckPlay"),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}

/// [`run`] stopped because WebView2's browser process exited, taking the cabin page's WebView with it: run it
/// again, on a new thread (the thread's composition, set up for the WebView, can't be set up twice).
#[derive(Debug)]
pub struct BrowserGone;

impl std::fmt::Display for BrowserGone {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the cabin browser (WebView2) stopped")
    }
}

impl std::error::Error for BrowserGone {}

/// Logs the startup stages the host sees by watching: the game connecting, the first frame captured, the
/// game first drawing one on the truck's screen (its frame counter moving on from `screen_frame_before`).
/// Whether any are still to come.
fn log_startup(bridge: &BridgeMapping, pipeline: Option<&Pipeline>, screen_frame_before: u64) -> bool {
    let plugin = &bridge.bridge().plugin;
    let stages = [
        (plugin.pid.load(Ordering::Relaxed) != 0, "game: connected"),
        (pipeline.is_some_and(|p| p.capture.frames.load(Ordering::Relaxed) > 0), "host: first frame captured"),
        (
            plugin.screen_frame.load(Ordering::Relaxed) != screen_frame_before,
            "game: drawing WestPlay on the truck's screen",
        ),
    ];
    for (reached, stage) in stages {
        if reached {
            startup::mark(stage);
        }
    }
    !stages.iter().all(|(reached, _)| *reached)
}

/// Whether `window` (its handle) is the one in front, as Windows says.
pub fn in_front(window: isize) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    // SAFETY: a plain question, with nothing passed.
    unsafe { GetForegroundWindow() }.0 as isize == window
}

/// Cached top-level window handle for the running game PID so `is_shown` avoids `EnumWindows` every 200 ms.
#[derive(Default)]
struct ShownCache {
    pid: u32,
    hwnd: Option<windows::Win32::Foundation::HWND>,
}

impl ShownCache {
    fn is_shown(&mut self, game: u32) -> bool {
        use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
        use windows::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible};
        if game == 0 {
            self.pid = 0;
            self.hwnd = None;
            return true;
        }
        if self.pid != game {
            self.pid = game;
            self.hwnd = None;
        }
        if let Some(window) = self.hwnd {
            // SAFETY: querying basic Win32 window state on a cached HWND; `IsWindow` validates liveness first.
            unsafe {
                if IsWindow(Some(window)).as_bool() {
                    let mut owner = 0;
                    GetWindowThreadProcessId(window, Some(&mut owner));
                    if owner == game {
                        if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
                            return false;
                        }
                        let mut cloaked = 0u32;
                        let read = DwmGetWindowAttribute(
                            window,
                            DWMWA_CLOAKED,
                            (&raw mut cloaked).cast(),
                            size_of::<u32>() as u32,
                        );
                        return read.is_err() || cloaked == 0;
                    }
                }
            }
            self.hwnd = None;
        }
        let found = find_shown_window(game);
        self.hwnd = found;
        found.is_some()
    }
}

/// Finds a visible, non-minimized, non-cloaked top-level window owned by `game`.
fn find_shown_window(game: u32) -> Option<windows::Win32::Foundation::HWND> {
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsIconic, IsWindowVisible};
    use windows::core::BOOL;

    struct Looking {
        game: u32,
        found: Option<HWND>,
    }
    unsafe extern "system" fn each(window: HWND, looking: LPARAM) -> BOOL {
        // SAFETY: `looking` is the `Looking` below, alive through `EnumWindows`; the window is only asked about.
        unsafe {
            let looking = &mut *(looking.0 as *mut Looking);
            let mut owner = 0;
            GetWindowThreadProcessId(window, Some(&mut owner));
            if owner != looking.game || !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
                return BOOL(1);
            }
            let mut cloaked = 0u32;
            let read = DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut cloaked).cast(), size_of::<u32>() as u32);
            if read.is_err() || cloaked == 0 {
                looking.found = Some(window);
                return BOOL(0);
            }
            BOOL(1)
        }
    }

    if game == 0 {
        return None;
    }
    let mut looking = Looking { game, found: None };
    // SAFETY: `each` only reads the windows and writes `looking`, which outlives the call.
    let _ = unsafe { EnumWindows(Some(each), LPARAM(&raw mut looking as isize)) };
    looking.found
}

/// Whether the process `game` (its pid; 0: no game) has a window showing: shown, not minimised, not cloaked
/// (on another virtual desktop). In front or not: Lossless Scaling's window is in front of a game it scales,
/// and a window over the game leaves it showing (owner 2026-10-28). Without a game, it counts as showing
/// (nothing to be away from).
#[cfg(test)]
fn is_shown(game: u32) -> bool {
    if game == 0 { true } else { find_shown_window(game).is_some() }
}

/// Whether the process `game` (its pid) runs as administrator (elevated), as Task Manager's "Elevated" says: then
/// Windows keeps WestPlay out of it, and the game's route, guidance and weather can't be read. WestPlay doesn't
/// work with a game run that way (owner 2026-10-28: nothing that reaches into an elevated game); the player is
/// told. A token WestPlay isn't let read counts as elevated: it's kept out all the same.
fn is_elevated(game: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, E_ACCESSDENIED, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
    use windows::Win32::System::Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
    if game == 0 {
        return false;
    }
    // SAFETY: handles opened here and closed once; `elevation` and `length` are locals the call writes, its size
    // given.
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, game) else { return false };
        let mut token = HANDLE::default();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        let _ = CloseHandle(process);
        if let Err(error) = opened {
            return error.code() == E_ACCESSDENIED;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut length = 0;
        let read = GetTokenInformation(
            token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut length,
        );
        let _ = CloseHandle(token);
        read.is_ok() && elevation.TokenIsElevated != 0
    }
}

/// Caches an open `PROCESS_SYNCHRONIZE` handle for the current game PID to avoid `OpenProcess` + `CloseHandle`
/// every 200 ms on the STA thread.
#[derive(Default)]
struct RunningCache {
    pid: u32,
    handle: Option<windows::Win32::Foundation::HANDLE>,
}

impl RunningCache {
    fn clear(&mut self) {
        if let Some(handle) = self.handle.take() {
            // SAFETY: handle was opened by `RunningCache` and is closed once here.
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(handle);
            }
        }
        self.pid = 0;
    }

    fn is_running(&mut self, game: u32) -> bool {
        use windows::Win32::Foundation::WAIT_TIMEOUT;
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject};
        if game == 0 {
            self.clear();
            return false;
        }
        if self.pid != game {
            self.clear();
            // SAFETY: opening a read-only synchronization handle for the process ID.
            if let Ok(handle) = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, game) } {
                self.pid = game;
                self.handle = Some(handle);
            } else {
                return false;
            }
        }
        let Some(handle) = self.handle else { return false };
        // SAFETY: `handle` is owned by `self` and remains valid until closed in `clear`/`Drop`.
        let running = unsafe { WaitForSingleObject(handle, 0) == WAIT_TIMEOUT };
        if !running {
            self.clear();
        }
        running
    }
}

impl Drop for RunningCache {
    fn drop(&mut self) {
        self.clear();
    }
}

/// Whether the process `game` (its pid; 0: no game) is running: the plugin clears its pid as the game closes,
/// and a game that crashed leaves it behind, its process gone.
#[cfg(test)]
fn is_running(game: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject};
    if game == 0 {
        return false;
    }
    // SAFETY: a handle opened here, waited on without waiting (signalled: the process has ended), and closed.
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, game) else { return false };
        let running = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
        let _ = CloseHandle(process);
        running
    }
}

/// TruckersMP's client modules (ETS2's, ATS's): one loaded in the game, it runs under TruckersMP.
const TRUCKERSMP_MODULES: &[&str] = &["core_ets2mp.dll", "core_atsmp.dll"];
/// How often a running game is looked at for TruckersMP until it's found.
const TRUCKERSMP_CHECK_EVERY: Duration = Duration::from_secs(5);
/// Stop probing for TruckersMP modules once a game process has been running this long without loading them.
const TRUCKERSMP_PROBE_WINDOW: Duration = Duration::from_secs(60);

/// Whether the process `pid` has one of the modules `names` loaded (names compared ignoring case). Only the
/// game's list of modules is looked at, nothing in them.
fn has_module(pid: u32, names: &[&str]) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, MODULEENTRY32W, Module32FirstW, Module32NextW, TH32CS_SNAPMODULE,
    };
    if pid == 0 {
        return false;
    }
    // SAFETY: the snapshot is closed once after use; `entry` is a local with its size set, as the calls require.
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, pid) else { return false };
        let mut entry = MODULEENTRY32W { dwSize: size_of::<MODULEENTRY32W>() as u32, ..Default::default() };
        let mut found = false;
        let mut more = Module32FirstW(snapshot, &mut entry).is_ok();
        while more && !found {
            let length = entry.szModule.iter().position(|&c| c == 0).unwrap_or(entry.szModule.len());
            let module = String::from_utf16_lossy(&entry.szModule[..length]);
            found = names.iter().any(|name| module.eq_ignore_ascii_case(name));
            more = Module32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

/// Returns the mobile cluster aspect ratio when a LAN viewer is connected or within its grace window.
fn mobile_cluster_aspect_for(lan: Option<&lan::Lan>, active: bool, grace: bool) -> Option<f64> {
    (active || grace).then(|| {
        lan.and_then(lan::Lan::mobile_cluster_aspect).unwrap_or(westplay_shared::cluster::DEFAULT_MOBILE_ASPECT)
    })
}

/// How often telemetry, truck, and cluster layout changes may go to the cabin and cluster pages (~60 Hz).
const TELEMETRY_POST_EVERY: Duration = Duration::from_millis(16);
const TELEMETRY_POST_EVERY_LITE: Duration = Duration::from_millis(33);

/// Returns `true` when telemetry changed meaningfully (moving, steering, lamps, gears, pause, route, time)
/// and should be forwarded at full cadence instead of being coalesced while idle/parked.
fn telemetry_needs_immediate_post(prev: &Telemetry, next: &Telemetry) -> bool {
    if prev.paused != next.paused
        || prev.electric_enabled != next.electric_enabled
        || prev.engine_enabled != next.engine_enabled
        || prev.parking_brake != next.parking_brake
        || prev.low_beam != next.low_beam
        || prev.high_beam != next.high_beam
        || prev.left_blinker != next.left_blinker
        || prev.right_blinker != next.right_blinker
        || prev.hazard_warning != next.hazard_warning
        || prev.light_parking != next.light_parking
        || prev.light_beacon != next.light_beacon
        || prev.light_brake != next.light_brake
        || prev.wipers != next.wipers
        || prev.differential_lock != next.differential_lock
        || prev.lift_axle_indicator != next.lift_axle_indicator
        || prev.trailer_lift_axle_indicator != next.trailer_lift_axle_indicator
        || prev.motor_brake != next.motor_brake
        || prev.brake_air_pressure_warning != next.brake_air_pressure_warning
        || prev.brake_air_pressure_emergency != next.brake_air_pressure_emergency
        || prev.fuel_warning != next.fuel_warning
        || prev.adblue_warning != next.adblue_warning
        || prev.oil_pressure_warning != next.oil_pressure_warning
        || prev.water_temperature_warning != next.water_temperature_warning
        || prev.battery_voltage_warning != next.battery_voltage_warning
        || prev.gear != next.gear
        || prev.displayed_gear != next.displayed_gear
        || prev.retarder_level != next.retarder_level
        || prev.motor_brake_level != next.motor_brake_level
        || prev.game_time != next.game_time
        || prev.multiplayer_time_offset != next.multiplayer_time_offset
        || prev.navigation_speed_limit != next.navigation_speed_limit
        || (prev.navigation_distance - next.navigation_distance).abs() > 0.5
        || prev.cruise_control_speed != next.cruise_control_speed
        || prev.camera_known != next.camera_known
        || prev.trailer_connected != next.trailer_connected
    {
        return true;
    }
    if next.speed.abs() >= 0.05 || prev.speed.abs() >= 0.05 {
        return true;
    }
    (prev.x - next.x).abs() > 0.02
        || (prev.z - next.z).abs() > 0.02
        || (prev.heading - next.heading).abs() > 0.0005
        || (prev.steering - next.steering).abs() > 0.005
        || (prev.engine_rpm - next.engine_rpm).abs() > 15.0
        || (prev.effective_throttle - next.effective_throttle).abs() > 0.02
        || (prev.effective_brake - next.effective_brake).abs() > 0.02
        || (prev.head_heading - next.head_heading).abs() > 0.002
        || (prev.head_pitch - next.head_pitch).abs() > 0.002
        || (prev.dashboard_backlight - next.dashboard_backlight).abs() > 0.01
}

/// How often the players around the player under TruckersMP may go to the page.
const NEARBY_POST_EVERY: Duration = Duration::from_millis(33);

/// How often the traffic light semaphores around the player may go to the page.
const SEMAPHORES_POST_EVERY: Duration = Duration::from_millis(50);

/// Zero-AST JSON serializer for high-frequency `{"type":"...","data":...}` envelopes.
#[derive(serde::Serialize)]
struct TypedData<'a, T: serde::Serialize + ?Sized> {
    #[serde(rename = "type")]
    kind: &'static str,
    data: &'a T,
}

fn typed_data_message<T: serde::Serialize + ?Sized>(kind: &'static str, data: &T) -> String {
    serde_json::to_string(&TypedData { kind, data }).unwrap_or_default()
}

fn cluster_needs_traffic(cfg: &settings::ClusterSettings) -> bool {
    cfg.active_design == settings::ClusterDesign::Assist
}

fn cluster_needs_map_entities(cfg: &settings::ClusterSettings) -> bool {
    matches!(cfg.active_design, settings::ClusterDesign::Assist | settings::ClusterDesign::Map)
        || (cfg.active_design == settings::ClusterDesign::Dials && cfg.center_content == settings::ClusterCenter::Map)
}

#[derive(serde::Serialize)]
struct SemaphoreEntry {
    countdown: f32,
    duration: f32,
    heading: f32,
    kind: u8,
    state: u8,
    x: f64,
    y: f64,
    z: f64,
}

#[derive(serde::Serialize)]
struct SemaphoresPayload<'a> {
    data: &'a [SemaphoreEntry],
    #[serde(rename = "type")]
    kind: &'static str,
}

/// `{"type":"semaphores","data":[{"x":…, "y":…, "z":…, "heading":…, "state":…, "kind":…, "countdown":…, "duration":…}, …]}`
fn semaphores_message(semaphores: Option<&westplay_shared::SemaphoresBlock>) -> String {
    match semaphores {
        None => r#"{"data":[],"type":"semaphores"}"#.to_owned(),
        Some(block) => {
            let entries: Vec<SemaphoreEntry> = block
                .semaphores()
                .iter()
                .map(|s| SemaphoreEntry {
                    countdown: s.countdown,
                    duration: s.duration,
                    heading: s.heading,
                    kind: s.kind,
                    state: s.state,
                    x: s.x,
                    y: s.y,
                    z: s.z,
                })
                .collect();
            serde_json::to_string(&SemaphoresPayload { data: &entries, kind: "semaphores" }).unwrap_or_default()
        }
    }
}

#[derive(serde::Serialize)]
struct TrafficPayload<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    vehicles: &'a [westplay_shared::cluster::TrafficVehicle],
}

/// `{"type":"traffic","vehicles":[…]}`: single-player AI vehicles around the player for 3D Driver Assist.
fn traffic_message(traffic: Option<&westplay_shared::cluster::TrafficBlock>) -> String {
    match traffic {
        None => r#"{"type":"traffic","vehicles":[]}"#.to_owned(),
        Some(block) => {
            serde_json::to_string(&TrafficPayload { kind: "traffic", vehicles: block.vehicles() }).unwrap_or_default()
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterStatusPayload<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    drawing: bool,
    active: bool,
    fps: u64,
    supported: Option<bool>,
    active_design: settings::ClusterDesign,
    vehicle: Option<&'a str>,
}

/// `{"type":"clusterStatus", ...}`: live cluster diagnostics sent to the in-cabin Cluster app.
fn cluster_status_message(status: &Status, active: bool) -> String {
    serde_json::to_string(&ClusterStatusPayload {
        kind: "clusterStatus",
        drawing: status.cluster_drawing,
        active,
        fps: status.cluster_fps,
        supported: status.cluster_supported,
        active_design: status.cluster_active_design,
        vehicle: status.cluster_vehicle.as_deref(),
    })
    .unwrap_or_default()
}

#[derive(serde::Serialize)]
struct NearbyPayload<'a> {
    local: Option<i32>,
    players: &'a [(i32, f64, f64, f32)],
    server: Option<u64>,
    #[serde(rename = "type")]
    kind: &'static str,
}

/// `{"type":"nearby","server":…,"local":…,"players":[[id, x, z, heading], …]}`: TruckersMP's players around
/// the player (`server` its game server's id, `local` the player's own number; `null` for none: not under
/// TruckersMP, or its SDK not answering).
fn nearby_message(nearby: Option<&westplay_shared::Nearby>) -> String {
    match nearby {
        None => r#"{"local":null,"players":[],"server":null,"type":"nearby"}"#.to_owned(),
        Some(nearby) => {
            let players: Vec<(i32, f64, f64, f32)> =
                nearby.players().iter().map(|p| (p.id, p.x, p.z, p.heading)).collect();
            serde_json::to_string(&NearbyPayload {
                local: Some(nearby.local),
                players: &players,
                server: Some(nearby.server),
                kind: "nearby",
            })
            .unwrap_or_default()
        }
    }
}

/// `{"type":"cursor","host":…}`: whether the host draws the screen's cursor (`cursor`), or the page draws its own.
fn cursor_message(host: bool) -> String {
    serde_json::json!({ "type": "cursor", "host": host }).to_string()
}

/// `{"type":"truckersmp","on":…,"game":"ets2"}`: whether the game runs under TruckersMP (the page shows its other
/// players), and which game it is (`ets2`, `ats`; `null` while the plugin hasn't said): only that game's servers
/// are the player's.
fn truckersmp_message(on: bool, game: Option<westplay_setup::game::Kind>) -> String {
    serde_json::json!({ "type": "truckersmp", "on": on, "game": game }).to_string()
}

/// `{"type":"game","running":…,"game":"ats"}`: whether the game runs, and which game it is (`ets2`, `ats`, or
/// `null` when stopped / not yet reported). As it closes, the page powers off (as with the truck's electrics off)
/// and forgets the game's last telemetry, so the next game starts it afresh.
fn game_message(running: bool, game: Option<westplay_setup::game::Kind>) -> String {
    serde_json::json!({ "type": "game", "running": running, "game": game }).to_string()
}

/// `{"type":"routeStops","id":…,"stops":[…],"targets":[…]}`: the player's stops along the route `id`
/// (by map node index, in route order), and the ordered target list (intermediate stops + trailing
/// destination, with `locked: true` on a freight job's destination). WestPlay's hidden route-holding
/// waypoints (`hidden`) are excluded except for the trailing destination.
fn stops_message(
    id: Option<u32>,
    route: Option<&[u64]>,
    waypoints: &[u64],
    targets: &[route::RouteTarget],
    on_job: bool,
    hidden: &[u64],
) -> String {
    let Some(route) = route else {
        return serde_json::json!({ "type": "routeStops", "id": id, "stops": [], "targets": [] }).to_string();
    };
    if !targets.is_empty() {
        let visible: Vec<&route::RouteTarget> = targets
            .iter()
            .enumerate()
            .filter(|&(index, target)| index + 1 == targets.len() || !hidden.contains(&target.uid))
            .map(|(_, target)| target)
            .collect();
        let mut stops = Vec::new();
        let mut target_entries = Vec::with_capacity(visible.len());
        let mut search_from = 0usize;
        for (index, target) in visible.iter().enumerate() {
            let is_last = index + 1 == visible.len();
            let node_index = if is_last {
                route
                    .iter()
                    .rposition(|&node| node == target.uid)
                    .or_else(|| (!route.is_empty()).then_some(route.len() - 1))
            } else {
                route
                    .get(search_from..)
                    .and_then(|tail| tail.iter().position(|&node| node == target.uid).map(|rel| search_from + rel))
                    .or_else(|| route.iter().position(|&node| node == target.uid))
            };
            if !is_last && let Some(at) = node_index {
                search_from = at;
                if at + 1 < route.len() && !stops.contains(&at) {
                    stops.push(at);
                }
            }
            target_entries.push(serde_json::json!({
                "uid": format!("{:x}", target.uid),
                "position": target.position,
                "nodeIndex": node_index,
                "locked": is_last && on_job,
            }));
        }
        return serde_json::json!({
            "type": "routeStops",
            "id": id,
            "stops": stops,
            "targets": target_entries,
        })
        .to_string();
    }
    let mut stops: Vec<usize> = waypoints
        .iter()
        .filter(|uid| !hidden.contains(uid))
        .filter_map(|uid| route.iter().position(|node| node == uid))
        .filter(|&at| at + 1 < route.len())
        .collect();
    stops.sort_unstable();
    stops.dedup();
    serde_json::json!({ "type": "routeStops", "id": id, "stops": stops, "targets": [] }).to_string()
}

/// The most presses of a keybind the page is told of at once.
const MOST_KEYBIND_PRESSES: u32 = 10;

/// `{"type":"keybind","action":"volumeUp"|"volumeDown"|"playPause"|"nextTrack"|"previousTrack"|"brightnessDown"|
/// "brightnessUp"}`: the player pressed a keybind in the game.
fn keybind_message(keybind: Keybind) -> String {
    let action = match keybind {
        Keybind::VolumeUp => "volumeUp",
        Keybind::VolumeDown => "volumeDown",
        Keybind::PlayPause => "playPause",
        Keybind::BrightnessDown => "brightnessDown",
        Keybind::BrightnessUp => "brightnessUp",
        Keybind::PreviousTrack => "previousTrack",
        Keybind::NextTrack => "nextTrack",
    };
    serde_json::json!({ "type": "keybind", "action": action }).to_string()
}

/// `{"type":"gameShown","shown":…}`: whether the game's window shows (`is_shown`).
fn game_shown_message(shown: bool) -> String {
    serde_json::json!({ "type": "gameShown", "shown": shown }).to_string()
}

/// What YouTube's player does, for the log (play_log.rs), from its state (-1 unstarted, 0 ended, 1 playing,
/// 2 paused, 3 buffering, 5 cued).
fn youtube_heard(state: &youtube::State) -> play_log::Heard<'_> {
    let doing = match state.state {
        1 => play_log::Doing::Playing,
        3 | -1 => play_log::Doing::Loading,
        _ => play_log::Doing::Paused,
    };
    play_log::Heard { doing, track: state.video.as_deref(), position: state.time }
}

/// YouTube, started as it's first needed (reusing the cabin WebView2 environment), or `None` if it couldn't start.
fn start_youtube<'a>(
    youtube: &'a mut Option<youtube::YouTube>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a youtube::YouTube> {
    if youtube.is_none() {
        match youtube::YouTube::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[youtube] opened");
                *youtube = Some(started)
            }
            Err(e) => startup::mark(&format!("host: YouTube couldn't start: {e}")),
        }
    }
    youtube.as_ref()
}

/// Apple Music's web player, started as the page first shows it (on a WebView2 profile of its own), or `None`
/// if it couldn't start.
fn start_apple_music<'a>(
    apple_music: &'a mut Option<apple_music::AppleMusic>,
    stage: &Stage,
    config: &Config,
) -> Option<&'a apple_music::AppleMusic> {
    if apple_music.is_none() {
        let user_data = config.data_dir.join("webview2-apple-music");
        match apple_music::AppleMusic::start(stage, config.width, config.height, &user_data) {
            Ok(started) => {
                log!("[apple music] opened");
                *apple_music = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Apple Music couldn't start: {e}")),
        }
    }
    apple_music.as_ref()
}

/// Player's own player, started as the page first plays (reusing the cabin WebView2 environment), the
/// songs and videos of `folders` streamed to it; or `None` if it couldn't start.
fn start_music_player<'a>(
    music_player: &'a mut Option<music_folder::Player>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
    folders: &music_folder::Folders,
) -> Option<&'a music_folder::Player> {
    if music_player.is_none() {
        match music_folder::Player::start_in_environment(
            stage,
            config.width,
            config.height,
            cab.environment().clone(),
            folders,
        ) {
            Ok(started) => {
                log!("[player] opened");
                *music_player = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Player couldn't start: {e}")),
        }
    }
    music_player.as_ref()
}

/// Safari's browser, started as the page first asks something of it (on a profile of its own: `webview2-safari`),
/// or `None` if it couldn't start.
fn start_safari<'a>(
    safari: &'a mut Option<safari::Safari>,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a mut safari::Safari> {
    if safari.is_none() {
        let user_data = config.data_dir.join("webview2-safari");
        let pictures = config.data_dir.join("safari-tabs");
        // The cab's Google sign-in (YouTube's, YouTube Music's), Safari's too.
        let sign_in = safari::sign_in_of(cab, &safari::GOOGLE_SIGN_IN);
        match safari::Safari::start(config.width, config.height, &user_data, &pictures, sign_in) {
            Ok(started) => {
                log!("[safari] opened");
                *safari = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Safari couldn't start: {e}")),
        }
    }
    safari.as_mut()
}

fn start_bilibili<'a>(
    bilibili: &'a mut Option<bilibili::Bilibili>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a bilibili::Bilibili> {
    if bilibili.is_none() {
        match bilibili::Bilibili::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[bilibili] opened");
                *bilibili = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Bilibili couldn't start: {e}")),
        }
    }
    bilibili.as_ref()
}

fn start_ximalaya<'a>(
    ximalaya: &'a mut Option<ximalaya::Ximalaya>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a ximalaya::Ximalaya> {
    if ximalaya.is_none() {
        match ximalaya::Ximalaya::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[ximalaya] opened");
                *ximalaya = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Ximalaya couldn't start: {e}")),
        }
    }
    ximalaya.as_ref()
}

fn start_douyin<'a>(
    douyin: &'a mut Option<douyin::Douyin>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a douyin::Douyin> {
    if douyin.is_none() {
        match douyin::Douyin::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[douyin] opened");
                *douyin = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Douyin couldn't start: {e}")),
        }
    }
    douyin.as_ref()
}

fn start_hongguo<'a>(
    hongguo: &'a mut Option<hongguo::Hongguo>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a hongguo::Hongguo> {
    if hongguo.is_none() {
        match hongguo::Hongguo::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[hongguo] opened");
                *hongguo = Some(started)
            }
            Err(e) => startup::mark(&format!("host: Hongguo couldn't start: {e}")),
        }
    }
    hongguo.as_ref()
}

fn start_netease<'a>(
    netease: &'a mut Option<netease::Netease>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a netease::Netease> {
    if netease.is_none() {
        match netease::Netease::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[netease] opened");
                *netease = Some(started)
            }
            Err(e) => startup::mark(&format!("host: NetEase couldn't start: {e}")),
        }
    }
    netease.as_ref()
}

fn start_qqmusic<'a>(
    qqmusic: &'a mut Option<qqmusic::Qqmusic>,
    stage: &Stage,
    config: &Config,
    cab: &OffscreenWebView,
) -> Option<&'a qqmusic::Qqmusic> {
    if qqmusic.is_none() {
        match qqmusic::Qqmusic::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
            Ok(started) => {
                log!("[qqmusic] opened");
                *qqmusic = Some(started)
            }
            Err(e) => startup::mark(&format!("host: QQ Music couldn't start: {e}")),
        }
    }
    qqmusic.as_ref()
}

fn build_pipeline(
    config: &Config,
    stage: &Stage,
    bridge: &Arc<BridgeMapping>,
    luid: Option<LUID>,
    generation: u32,
) -> Result<Pipeline, Error> {
    let gpu = Gpu::new(luid)?;
    let shared = Arc::new(SharedFrame::new(&gpu, config.width, config.height, generation)?);
    let capture = Capture::start(&gpu, &stage.visual()?, shared, bridge.clone())?;
    Ok(Pipeline { gpu, capture })
}

/// The GPU the game renders on, once the plugin has published it.
fn game_adapter(bridge: &BridgeMapping) -> Option<LUID> {
    let plugin = &bridge.bridge().plugin;
    if plugin.pid.load(Ordering::Acquire) == 0 {
        return None;
    }
    let luid = LUID {
        LowPart: plugin.adapter_luid_low.load(Ordering::Relaxed),
        HighPart: plugin.adapter_luid_high.load(Ordering::Relaxed),
    };
    (luid.LowPart != 0 || luid.HighPart != 0).then_some(luid)
}

/// The page where the screen the game draws WestPlay on has it (`layout`, the bridge's `screen_layout`, 0 until one has
/// been drawn: as it was), in `truck` (a bus's Gps part its glass: `westplay_shared::page_place`), if that's not where
/// it is (`placed`): the stage's page, the cab's page laid out at its size, the pointer within it.
fn place_page(
    layout: u32,
    truck: Option<&TruckInfo>,
    placed: &mut westplay_shared::PagePlace,
    stage: &Stage,
    webview: &OffscreenWebView,
    pointer: &mut Pointer,
) {
    let Some(index) = (layout as usize).checked_sub(1) else { return };
    let place = westplay_shared::page_place(index, truck.map_or("", |truck| truck.id.as_str()));
    if place == *placed {
        return;
    }
    *placed = place;
    let westplay_shared::PagePlace { left, top, width, rows, height } = place;
    log!("the page laid out {width}x{height}, shown in the frame's {width}x{rows} from ({left}, {top})");
    let _ = stage.set_page_place(place);
    let _ = webview.place(0.0, 0.0, width, height);
    pointer.set_size(width, height);
}

/// `{"type":"screen","layout":"scania-2025"}`: which kind of screen the game draws WestPlay on, from the
/// bridge's `screen_layout` (`null` until a screen has been drawn).
fn screen_message(layout: u32) -> String {
    let id = (layout as usize).checked_sub(1).and_then(|index| screen_layouts().get(index)).map(|l| l.id);
    serde_json::json!({ "type": "screen", "layout": id }).to_string()
}

/// `{"type":"settings","truckStrip":"auto","wallpaper":"plain","iconSet":null,"iconStyle":"auto","equalizer":…}`: the
/// settings the cabin page applies itself (its language and performance mode among them).
fn settings_message(settings: &settings::Settings, lite: bool) -> String {
    serde_json::json!({
        "type": "settings",
        "truckStrip": settings.screen.truck_strip,
        "wallpaper": settings.look.wallpaper,
        "iconSet": settings.look.icon_set,
        "iconStyle": settings.look.icon_style,
        "equalizer": settings.sound.equalizer.clamped(),
        "equalizerCustom": settings.sound.custom,
        "buildings": settings.map.buildings,
        "roads": settings.map.roads,
        "language": settings.language.as_ref().map(|code| code.as_str()),
        "performance": settings.graphics.performance,
        "lite": lite,
        "cluster": settings.cluster,
    })
    .to_string()
}

/// `{"type":"customize","wallpapers":[…],"iconSets":[…]}`: the player's own wallpapers and icon sets
/// (`customize::Customizations`), their files at `https://westplay.customize/`.
fn customize_list_message(customizations: &customize::Customizations) -> String {
    let mut message = serde_json::to_value(customizations).unwrap_or_default();
    message["type"] = "customize".into();
    message.to_string()
}

/// How many times the cab's WebView is started before WestPlay's engine gives up, and the pause between.
const CAB_TRIES: u32 = 3;
const CAB_RETRY_AFTER: Duration = Duration::from_secs(2);
/// After "invalid state" (another process's browser of the cab's profile still running): how many times, and the
/// pause between, so that browser has gone.
const CAB_TRIES_AFTER_INVALID_STATE: u32 = 5;
const CAB_INVALID_STATE_WAIT: Duration = Duration::from_secs(3);

/// The cab's WebView, started again after a failure ([`CAB_TRIES`]), each failure logged: WebView2's browser can take
/// too long to start once (a player's ended "This operation returned because the timeout period expired", 0x800705B4,
/// 2026-11-11). "Invalid state" ([`webview::invalid_state`]) is a browser of the cab's profile still running with
/// other options, which starting again can't change while it runs; at WestPlay's start it's another process's (the
/// WestPlay the installer closed, its browser not gone yet: a player's engine stopped there 37 ms in, and with it the
/// maps the installation was to prepare, 2026-11-16), so it's waited out ([`CAB_TRIES_AFTER_INVALID_STATE`]).
fn cab_webview(stage: &Stage, width: u32, height: u32, user_data: &std::path::Path) -> Result<OffscreenWebView, Error> {
    let mut tried = 1;
    loop {
        match OffscreenWebView::new(stage, width, height, user_data) {
            Ok(view) => return Ok(view),
            Err(error) if webview::invalid_state(&error) && tried < CAB_TRIES_AFTER_INVALID_STATE => {
                log!(
                    "the cab's browser (WebView2) didn't start (try {tried} of {CAB_TRIES_AFTER_INVALID_STATE}): \
                     {error}; another browser of its profile is still running: waiting for it to go"
                );
                std::thread::sleep(CAB_INVALID_STATE_WAIT);
                tried += 1;
            }
            Err(error) if tried < CAB_TRIES && !webview::invalid_state(&error) => {
                log!(
                    "the cab's browser (WebView2) didn't start (try {tried} of {CAB_TRIES}): {error}; starting it again"
                );
                std::thread::sleep(CAB_RETRY_AFTER);
                tried += 1;
            }
            Err(error) => {
                let tries = if webview::invalid_state(&error) { CAB_TRIES_AFTER_INVALID_STATE } else { CAB_TRIES };
                log!("the cab's browser (WebView2) didn't start (try {tried} of {tries}): {error}");
                return Err(error);
            }
        }
    }
}

/// Messages from the cabin page (`PageMessage` in ui/src/shared/host.ts).
#[derive(Debug, PartialEq, serde::Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum PageMessage {
    /// Posted when the page (re)loads.
    Ready,
    MediaActivity {
        app: resources::App,
        #[serde(default)]
        foreground: Option<bool>,
        #[serde(default, rename = "resumePending")]
        resume_pending: Option<bool>,
    },
    MapResource {
        resident: bool,
    },
    /// A startup stage the page reached (the boot screens shown), for the startup log (`startup`).
    Startup {
        stage: String,
    },
    /// The cab's guidance (the next turn it shows, at which node, and how far), every 30 s while there's a route, for
    /// the log (ui/src/cabin/maps/guidanceLog.ts).
    Guidance {
        line: String,
    },
    /// Whether WestPlay is open on the truck's screen: posted as the page loads and whenever it changes.
    Westplay {
        open: bool,
    },
    /// The wallpaper chosen in the cab's Settings (an id: `wallpapers.ts`), to keep with the settings.
    Wallpaper {
        id: String,
    },
    /// The truck's information bar beside WestPlay, kept or not, chosen in the cab's Settings (Appearance).
    TruckStrip {
        strip: settings::TruckStrip,
    },
    /// Performance mode chosen in the cab's Settings (Appearance).
    Performance {
        mode: settings::PerformanceMode,
    },
    /// The players' tone, set in the cab's Settings (Equalizer): the player's curve (bass, mid and treble, dB
    /// each), and whether it plays (Custom) or the speakers as tuned (Recommended).
    Equalizer {
        #[serde(flatten)]
        equalizer: speakers::Equalizer,
        #[serde(default)]
        custom: bool,
    },
    /// The music's spectrum wanted (the cab's Equalizer open) or not: the players measure it, and it's passed
    /// on to the page as they say it.
    Spectrum {
        on: bool,
    },
    /// The screen's brightness, set in the cab's Settings (Appearance): the slider's place, 0 to 1
    /// (`brightness::light`). Posted as the page loads and whenever it changes.
    Brightness {
        level: f32,
    },
    /// Whether what's under the cursor is light (it's drawn dark there: `cursor`).
    CursorLight {
        light: bool,
    },
    /// Where the cursor may be seen (`cursor::Area`): the CarPlay area, under its black corners.
    CursorArea {
        area: cursor::Area,
    },
    /// A command for YouTube's player (`youtube`): what to play, where it shows, and so on.
    Youtube {
        command: youtube::Command,
    },
    /// A command for Apple Music's web player (`appleMusic`): its sign-in, a question, its controls.
    AppleMusic {
        command: apple_music::Command,
    },
    /// A command for Bilibili (`bilibili`): its sign-in, a question, its controls.
    Bilibili {
        command: bilibili::Command,
    },
    /// A command for Ximalaya (`ximalaya`): its sign-in, a question, its controls.
    Ximalaya {
        command: ximalaya::Command,
    },
    /// A command for Douyin (`douyin`): its sign-in, a question, its controls.
    Douyin {
        command: douyin::Command,
    },
    /// A command for Hongguo (`hongguo`): its sign-in, a question, its controls.
    Hongguo {
        command: hongguo::Command,
    },
    /// A command for NetEase Cloud Music (`netease`): its sign-in, a question, its controls.
    Netease {
        command: netease::Command,
    },
    /// A command for QQ Music (`qqmusic`): its sign-in, a question, its controls.
    Qqmusic {
        command: qqmusic::Command,
    },
    /// A command for Player's own player (`player`): what to play from the music folder, its controls.
    Player {
        command: music_folder::Command,
    },
    /// What the Safari app asks of its pages (`safari`): a tab shown, loaded, typed into, and so on.
    Safari {
        command: safari::Command,
    },
    /// The text field selected on the page, a number that changes with every selection (0: none), for the
    /// player's own keyboard to type into (`typing`).
    Typing {
        selection: u32,
    },
    /// A change to the game's route (Maps' search / overview stops): at a map node (its uid in hex) to go or
    /// add a stop, or a full ordered `nodes` list for `setStops`; `id` comes back with the game's answer.
    Route {
        id: u32,
        action: PageRouteAction,
        node: Option<String>,
        #[serde(default)]
        nodes: Vec<String>,
    },
    /// The routes to a map node (its uid in hex), or to `also` if a route comes to that last (the other end of the lane
    /// past the place), from where the truck is, to offer before Go (`planner`); `id` comes back with them.
    Routes {
        id: u32,
        node: String,
        also: Option<String>,
    },
    /// Go along the route at `index` of those offered for request `id`: handed to the game's GPS
    /// (`handover`); `{"type":"followed"}` comes back once the game follows it, or won't.
    Follow {
        id: u32,
        index: usize,
    },
    /// What stopping at each of these map nodes (uids in hex) would add to the trip the game's route makes
    /// (`planner`); `{"type":"detours"}` comes back with `id`.
    Detours {
        id: u32,
        nodes: Vec<String>,
    },
    /// Offline multi-stop route preview through ordered `nodes` (with optional `[x, z]` fallback coordinates)
    /// while editing stops in Route Overview (`planner`); `{"type":"routePreview"}` comes back with `id`.
    #[serde(rename = "previewStops")]
    PreviewStops {
        id: u32,
        #[serde(default)]
        nodes: Vec<String>,
        #[serde(default)]
        positions: Vec<[f32; 2]>,
    },
    /// Batch fastest-path road lengths & times from the truck to each target map node UID (hex) (`planner`);
    /// `{"type":"roadDistances"}` comes back with `id`.
    #[serde(rename = "roadDistances")]
    RoadDistances {
        id: u32,
        #[serde(default)]
        nodes: Vec<String>,
    },
    /// An in-game action triggered by the Phone / Freight apps (roadside assistance, hazards, garage manager,
    /// desktop menu, quick save).
    GameAction {
        id: u32,
        action: PageGameAction,
        #[serde(default, rename = "autoConfirm")]
        auto_confirm: Option<bool>,
    },
    /// Refreshes the Freight Market snapshot: optionally triggers Quick Save (if bound) and enters burst save polling.
    #[serde(rename = "refreshJobMarket")]
    RefreshJobMarket {
        id: u32,
        #[serde(default, rename = "triggerQuickSave")]
        trigger_quick_save: Option<bool>,
    },
    /// Updated digital instrument cluster settings from the in-cabin Cluster app.
    ClusterSettings {
        settings: settings::ClusterSettings,
    },
    /// Manually advance to the next enabled cluster design from the in-cabin Cluster app.
    ClusterCycle,
    /// Unified Now Playing media snapshot forwarded from the cabin UI to the cluster Music & Dials views.
    ClusterMedia {
        data: serde_json::Value,
    },
    /// Active navigation maneuver / lane guidance / speed camera snapshot forwarded from the cabin UI.
    ClusterNav {
        data: serde_json::Value,
    },
    /// Resets Trip A, Trip B, or both on the live digital instrument cluster.
    ClusterTripReset {
        #[serde(default)]
        target: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum PageGameAction {
    RoadsideTowToService,
    RoadsideTowToRoad,
    RoadsideEmergencyRefuel,
    OpenAssistanceMenu,
    ToggleHazardLights,
    OpenGarageManager,
    OpenGameDesktop,
    QuickSave,
}

impl From<PageGameAction> for westplay_shared::GameAction {
    fn from(action: PageGameAction) -> Self {
        match action {
            PageGameAction::RoadsideTowToService => Self::RoadsideTowToService,
            PageGameAction::RoadsideTowToRoad => Self::RoadsideTowToRoad,
            PageGameAction::RoadsideEmergencyRefuel => Self::RoadsideEmergencyRefuel,
            PageGameAction::OpenAssistanceMenu => Self::OpenAssistanceMenu,
            PageGameAction::ToggleHazardLights => Self::ToggleHazardLights,
            PageGameAction::OpenGarageManager => Self::OpenGarageManager,
            PageGameAction::OpenGameDesktop => Self::OpenGameDesktop,
            PageGameAction::QuickSave => Self::QuickSave,
        }
    }
}

/// A route being handed to the game's GPS: the page's request, the hand-over (the route picked and the
/// waypoints holding the game to it), where each of the route's nodes is, and, once the game took the last
/// change, when and the game's route number then (its next route is compared).
struct Following {
    id: u32,
    handover: handover::Handover,
    positions: Vec<[f32; 2]>,
    answered: Option<(Instant, Option<u32>)>,
}

/// Marks a route request as the hand-over's own (its answer isn't the page's).
const FOLLOWING: u32 = 1 << 31;

/// `{"type":"followed","id":4,"follows":true,"answer":"done"}`: whether the game's GPS follows the route the
/// player picked (`answer`: "ownWay" when it takes another way however held, else the game's answer).
fn followed_message(id: u32, follows: bool, answer: &str) -> String {
    serde_json::json!({ "type": "followed", "id": id, "follows": follows, "answer": answer }).to_string()
}

/// What the page asks of the game's route.
#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum PageRouteAction {
    AddStop,
    Go,
    End,
    SetStops,
}

impl From<PageRouteAction> for westplay_shared::RouteAction {
    fn from(action: PageRouteAction) -> Self {
        match action {
            PageRouteAction::AddStop => Self::AddStop,
            PageRouteAction::Go => Self::Go,
            PageRouteAction::End => Self::End,
            PageRouteAction::SetStops => Self::SetStops,
        }
    }
}

/// `{"type":"westplay","open":true}`: open (or close) WestPlay on the truck's screen.
fn westplay_message(open: bool) -> String {
    serde_json::json!({ "type": "westplay", "open": open }).to_string()
}

#[cfg(test)]
fn parse_page_message(message: &str) -> Option<PageMessage> {
    serde_json::from_str(message).ok()
}

/// What the player's latest save says, for the page: `{"type":"garages","owned":["calais",...],
/// "headquarters":"calais"}` (the cities whose garages they own, and their headquarters', `null` if none),
/// `{"type":"mapBlock","hvt":true,"language":"tr_tr"}` (they play on a map by HVT, which WestPlay
/// doesn't allow, and the game's language to say so in), `{"type":"timeZones","on":true}` (their profile has
/// the game's time zones on: the clock is the time where the truck is), and `{"type":"units","mph":true}` (its
/// units are miles and mph; `null`: its options don't say).
fn player_messages_for(player: &Player) -> Vec<String> {
    let garages = &player.garages;
    vec![
        serde_json::json!({ "type": "garages", "owned": garages.owned, "headquarters": garages.headquarters })
            .to_string(),
        serde_json::json!({ "type": "company", "data": player.company }).to_string(),
        serde_json::json!({ "type": "mapBlock", "hvt": player.hvt_map, "language": player.language }).to_string(),
        serde_json::json!({ "type": "timeZones", "on": player.time_zones }).to_string(),
        serde_json::json!({ "type": "units", "mph": player.mph }).to_string(),
    ]
}

/// The game's weather for the page:
/// `{"type":"weather","weather":{"now":"clear","coming":"rain","changeIn":102,"wetness":0}}` (the weather
/// there is and the one it's turning to, game minutes to its next change and how wet the roads are in
/// percent, each `null` when not read), or `{"type":"weather","weather":null}` when it can't be read.
fn weather_message_for(weather: Option<Weather>) -> String {
    let sky = |sky: Sky| match sky {
        Sky::Clear => "clear",
        Sky::Rain => "rain",
    };
    let weather = weather.map(|w| {
        serde_json::json!({ "now": sky(w.now), "coming": sky(w.coming), "changeIn": w.change_in, "wetness": w.wetness })
    });
    serde_json::json!({ "type": "weather", "weather": weather }).to_string()
}

/// The game's route for the page: `{"type":"route","id":5,"nodes":[[x,z,forward x,forward z,distance
/// left,height],...]}` (its map nodes in order, metres; `"nodes":null` without a route), `{"type":"routePaths",
/// "id":5,"paths":[[2,[[x,z],...]],...],"maneuvers":[[2,"roundabout",-90.0,3],...],"shifts":[[3,6.5],...]}` (the ways through its
/// junctions and the turns there, each by the node it starts at: the turn, its angle, a roundabout's exit),
/// `{"type":"offeredWays","id":7,"index":1,"nodes":[[x,z,forward x,forward z],...],"paths":...,"shifts":...}` (one of the
/// routes offered for a `routes` request) and `{"type":"routeNext","next":3}` (the next node ahead of the truck).
fn route_message_for(update: &RouteUpdate) -> String {
    let rounded = |shifts: &[(usize, f32)]| -> Vec<(usize, f32)> {
        shifts.iter().map(|&(node, shift)| (node, (shift * 100.0).round() / 100.0)).collect()
    };
    match update {
        RouteUpdate::Route { id, nodes, .. } => {
            let nodes: Vec<[f32; 6]> = nodes
                .iter()
                .map(|n| [n.position[0], n.position[1], n.forward[0], n.forward[1], n.distance_left, n.height])
                .collect();
            serde_json::json!({ "type": "route", "id": id, "nodes": nodes }).to_string()
        }
        RouteUpdate::Paths { id, paths, maneuvers, shifts, lane_hints, speed_limits } => {
            let maneuvers: Vec<serde_json::Value> = maneuvers
                .iter()
                .map(|(span, maneuver)| {
                    let exit = match maneuver.turn {
                        Turn::Roundabout(exit) => Some(exit),
                        _ => None,
                    };
                    serde_json::json!([span, maneuver.turn.name(), maneuver.angle.round(), exit])
                })
                .collect();
            let shifts = rounded(shifts);
            let lane_hints: Vec<_> = lane_hints
                .iter()
                .map(|hint| {
                    let lanes: Vec<_> = hint
                        .lanes
                        .iter()
                        .map(|lane| {
                            serde_json::json!({
                                "directions": lane.directions, "recommended": lane.recommended,
                            })
                        })
                        .collect();
                    serde_json::json!({ "node": hint.node, "start": hint.start, "end": hint.end, "lanes": lanes })
                })
                .collect();
            let speed_limits: Vec<_> = speed_limits
                .iter()
                .map(|c| {
                    serde_json::json!([
                        c.span,
                        (c.t * 10000.0).round() / 10000.0,
                        (c.x * 100.0).round() / 100.0,
                        (c.z * 100.0).round() / 100.0,
                        (c.limit_mps * 1000.0).round() / 1000.0,
                        c.native_value,
                        c.native_mph,
                    ])
                })
                .collect();
            serde_json::json!({
                "type": "routePaths",
                "id": id,
                "paths": paths,
                "maneuvers": maneuvers,
                "shifts": shifts,
                "laneHints": lane_hints,
                "speedLimits": speed_limits,
            })
            .to_string()
        }
        RouteUpdate::Offered { id, index, route } => {
            let nodes: Vec<[f32; 4]> =
                route.nodes.iter().zip(&route.ways.forward).map(|(at, way)| [at[0], at[1], way[0], way[1]]).collect();
            let paths: Vec<_> = route.ways.junctions.iter().map(|junction| (junction.span, &junction.path)).collect();
            let shifts = rounded(&route.ways.shifts);
            serde_json::json!({ "type": "offeredWays", "id": id, "index": index, "nodes": nodes, "paths": paths, "shifts": shifts })
                .to_string()
        }
        RouteUpdate::Next(next) => serde_json::json!({ "type": "routeNext", "next": next }).to_string(),
        RouteUpdate::None => serde_json::json!({ "type": "route", "id": null, "nodes": null }).to_string(),
    }
}

fn same_luid(a: LUID, b: LUID) -> bool {
    a.LowPart == b.LowPart && a.HighPart == b.HighPart
}

fn pump_messages() {
    // SAFETY: this thread's own messages, each passed on as Windows hands it; `msg` is a local.
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

/// Sleeps up to `timeout_ms` while waking immediately on any Win32/WebView2 STA message.
fn wait_for_messages(timeout_ms: u32) {
    use windows::Win32::UI::WindowsAndMessaging::{MWMO_INPUTAVAILABLE, MsgWaitForMultipleObjectsEx, QS_ALLINPUT};
    // SAFETY: waits only on this thread's message queue with no handle array.
    unsafe {
        let _ = MsgWaitForMultipleObjectsEx(None, timeout_ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    }
}

/// A language tag as the cab asks the web players to answer in (`de`, `pt-PT`, `es-419`, `zh-Hans-CN`): a
/// language's letters, then up to two parts of letters or digits, each after a `-`. Nothing else of the cab's
/// goes into a page's requests as a language.
pub(crate) fn is_language_tag(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let language = parts.next().unwrap_or_default();
    let rest: Vec<&str> = parts.collect();
    (2..=3).contains(&language.len())
        && language.bytes().all(|b| b.is_ascii_alphabetic())
        && rest.len() <= 2
        && rest.iter().all(|part| (2..=4).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric()))
}

#[cfg(test)]
mod tests {
    use super::{
        Keybind, PageMessage, PageRouteAction, keybind_message, parse_page_message, screen_message, settings_message,
    };

    #[test]
    fn a_language_tag_is_a_language_and_up_to_two_parts() {
        for tag in ["tr", "de", "en-GB", "pt-PT", "es-419", "sr-Latn", "zh-TW", "zh-Hans-CN", "fil"] {
            assert!(super::is_language_tag(tag), "{tag}");
        }
        for tag in ["", "d", "tr&x=1", "de_DE", "de-", "-de", "de-DE-x-y", "de-ABCDE", "de DE", "deutsch"] {
            assert!(!super::is_language_tag(tag), "{tag}");
        }
    }

    #[test]
    fn a_game_run_normally_isnt_elevated() {
        use windows::Win32::System::Threading::GetCurrentProcessId;
        assert!(!super::is_elevated(0));
        // This test, run as the player runs WestPlay (not as administrator): not elevated.
        // SAFETY: a plain query.
        let this = unsafe { GetCurrentProcessId() };
        assert!(!super::is_elevated(this));
    }

    /// Every process on this PC, elevated or not, for a look by eye (`--ignored --nocapture`): the system's own
    /// services elevated, the player's own programs not.
    #[test]
    #[ignore]
    fn lists_which_processes_are_elevated() {
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
        };
        // SAFETY: a snapshot walked with an entry of its size set, as the calls require.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).unwrap();
            let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
            while more {
                let length = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(0);
                let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
                println!("{:>6} {:<5} {name}", entry.th32ProcessID, super::is_elevated(entry.th32ProcessID));
                more = Process32NextW(snapshot, &mut entry).is_ok();
            }
        }
    }

    #[test]
    fn the_game_shows_while_its_window_does_in_front_or_not() {
        use windows::Win32::System::Threading::GetCurrentProcessId;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, SW_HIDE, SW_MINIMIZE, SW_SHOWNOACTIVATE, ShowWindow, WINDOW_EX_STYLE,
            WS_OVERLAPPEDWINDOW,
        };
        use windows::core::w;
        // SAFETY: a plain query.
        let this = unsafe { GetCurrentProcessId() };
        // No game: nothing to be away from.
        assert!(super::is_shown(0));
        // No window of its own yet.
        assert!(!super::is_shown(this));
        // SAFETY: a window of this test's own, shown, minimised, hidden and destroyed here.
        unsafe {
            let window = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("game"),
                WS_OVERLAPPEDWINDOW,
                0,
                0,
                200,
                100,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            // Shown without being brought to the front: it shows.
            let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
            assert!(super::is_shown(this));
            let _ = ShowWindow(window, SW_MINIMIZE);
            assert!(!super::is_shown(this));
            let _ = ShowWindow(window, SW_HIDE);
            assert!(!super::is_shown(this));
            let _ = DestroyWindow(window);
        }
    }

    #[test]
    fn the_players_stops_are_the_waypoints_but_westplays_and_the_destination() {
        let route = [10, 11, 12, 13, 14, 15];
        // Legacy fallback when ordered targets are unavailable: a stop at 13, WestPlay's own at 11,
        // another stop at 12, the destination at 15, one off the route.
        let message = super::stops_message(Some(7), Some(&route), &[13, 11, 12, 15, 99], &[], false, &[11]);
        assert_eq!(message, r#"{"id":7,"stops":[2,3],"targets":[],"type":"routeStops"}"#);
        // No route: none.
        assert_eq!(
            super::stops_message(None, None, &[13], &[], false, &[]),
            r#"{"id":null,"stops":[],"targets":[],"type":"routeStops"}"#
        );
        // Ordered targets on a backtracking route: stops follow navigator target order, hidden vias are
        // excluded (destination kept), and job destination is locked.
        let backtracking = [10, 12, 13, 12, 15];
        let target = |uid: u64, x: f32| crate::route::RouteTarget { uid, position: [x, 0.0] };
        let job_msg: serde_json::Value = serde_json::from_str(&super::stops_message(
            Some(9),
            Some(&backtracking),
            &[12, 13],
            &[target(13, 130.0), target(12, 120.0), target(15, 150.0)],
            true,
            &[],
        ))
        .unwrap();
        assert_eq!(job_msg["stops"], serde_json::json!([2, 3]));
        assert_eq!(
            job_msg["targets"],
            serde_json::json!([
                { "uid": "d", "position": [130.0, 0.0], "nodeIndex": 2, "locked": false },
                { "uid": "c", "position": [120.0, 0.0], "nodeIndex": 3, "locked": false },
                { "uid": "f", "position": [150.0, 0.0], "nodeIndex": 4, "locked": true },
            ])
        );
        let free_msg: serde_json::Value = serde_json::from_str(&super::stops_message(
            Some(10),
            Some(&route),
            &[11, 13, 15],
            &[target(11, 110.0), target(13, 130.0), target(15, 150.0)],
            false,
            &[11],
        ))
        .unwrap();
        assert_eq!(free_msg["stops"], serde_json::json!([3]));
        assert_eq!(
            free_msg["targets"],
            serde_json::json!([
                { "uid": "d", "position": [130.0, 0.0], "nodeIndex": 3, "locked": false },
                { "uid": "f", "position": [150.0, 0.0], "nodeIndex": 5, "locked": false },
            ])
        );
    }

    #[test]
    fn reads_the_pages_messages() {
        assert_eq!(parse_page_message(r#"{"type":"ready"}"#), Some(PageMessage::Ready));
        // The PC's own music apps aren't followed (removed 2026-10-17): their controls are no message.
        assert_eq!(parse_page_message(r#"{"type":"media","source":"AppleMusic.exe","action":"playPause"}"#), None);
        assert_eq!(
            parse_page_message(r#"{"type":"startup","stage":"power splash"}"#),
            Some(PageMessage::Startup { stage: "power splash".into() })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"westplay","open":false}"#),
            Some(PageMessage::Westplay { open: false })
        );
        assert_eq!(parse_page_message(r#"{"type":"westplay"}"#), None);
        assert_eq!(
            parse_page_message(r#"{"type":"brightness","level":0.4}"#),
            Some(PageMessage::Brightness { level: 0.4 })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"wallpaper","id":"custom:Dusk"}"#),
            Some(PageMessage::Wallpaper { id: "custom:Dusk".into() })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"truckStrip","strip":"off"}"#),
            Some(PageMessage::TruckStrip { strip: crate::settings::TruckStrip::Off })
        );
        assert_eq!(parse_page_message(r#"{"type":"truckStrip","strip":"sideways"}"#), None);
        assert_eq!(
            parse_page_message(r#"{"type":"performance","mode":"lite"}"#),
            Some(PageMessage::Performance { mode: crate::settings::PerformanceMode::Lite })
        );
        assert_eq!(parse_page_message(r#"{"type":"performance","mode":"turbo"}"#), None);
        assert_eq!(
            parse_page_message(r#"{"type":"equalizer","bass":-3,"mid":0,"treble":2,"custom":true}"#),
            Some(PageMessage::Equalizer {
                equalizer: crate::speakers::Equalizer { bass: -3, mid: 0, treble: 2 },
                custom: true
            })
        );
        // A band not said is flat; one past a byte is no message (one past the range is kept to it as it's set).
        assert_eq!(
            parse_page_message(r#"{"type":"equalizer","bass":4}"#),
            Some(PageMessage::Equalizer {
                equalizer: crate::speakers::Equalizer { bass: 4, mid: 0, treble: 0 },
                custom: false
            })
        );
        assert_eq!(parse_page_message(r#"{"type":"equalizer","bass":400}"#), None);
        assert_eq!(parse_page_message(r#"{"type":"spectrum","on":true}"#), Some(PageMessage::Spectrum { on: true }));
        assert_eq!(
            parse_page_message(r#"{"type":"cursorLight","light":true}"#),
            Some(PageMessage::CursorLight { light: true })
        );
        assert_eq!(
            parse_page_message(
                r#"{"type":"cursorArea","area":{"left":2,"top":2,"right":1278,"bottom":718,"radius":76.7}}"#
            ),
            Some(PageMessage::CursorArea {
                area: crate::cursor::Area { left: 2.0, top: 2.0, right: 1278.0, bottom: 718.0, radius: 76.7 }
            })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"route","id":3,"action":"addStop","node":"478ef4c4cd160002"}"#),
            Some(PageMessage::Route {
                id: 3,
                action: PageRouteAction::AddStop,
                node: Some("478ef4c4cd160002".into()),
                nodes: Vec::new(),
            })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"route","id":4,"action":"end"}"#),
            Some(PageMessage::Route { id: 4, action: PageRouteAction::End, node: None, nodes: Vec::new() })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"route","id":6,"action":"setStops","nodes":["a","b"]}"#),
            Some(PageMessage::Route {
                id: 6,
                action: PageRouteAction::SetStops,
                node: None,
                nodes: vec!["a".into(), "b".into()],
            })
        );
        assert_eq!(parse_page_message(r#"{"type":"route","id":5,"action":"teleport"}"#), None);
        assert_eq!(
            parse_page_message(r#"{"type":"typing","selection":3}"#),
            Some(PageMessage::Typing { selection: 3 })
        );
        assert_eq!(
            parse_page_message(r#"{"type":"youtube","command":{"action":"pause"}}"#),
            Some(PageMessage::Youtube { command: crate::youtube::Command::Pause })
        );
        assert_eq!(parse_page_message(r#"{"type":"other"}"#), None);
        assert_eq!(parse_page_message("not json"), None);
    }

    #[test]
    fn only_one_westplay_claims_the_session() {
        // A name of the test's own (a WestPlay may be running on this PC).
        let name = windows::core::w!(r"Local\WestPlay.Instance.Test");
        let first = super::Instance::claim_named(name).expect("the first claims it");
        assert!(super::Instance::claim_named(name).is_none(), "a second must not");
        drop(first);
        assert!(super::Instance::claim_named(name).is_some(), "once let go, it can be claimed again");
    }

    #[test]
    fn wake_signal_wakes_the_waiting_instance() {
        let name = windows::core::w!(r"Local\WestPlay.ShowWindow.Test");
        assert!(!super::wake_named(name));
        let signal = super::WakeSignal::create_named(name).expect("creates wake event");
        assert!(!signal.wait_timeout(0));
        assert!(super::wake_named(name));
        assert!(signal.wait_timeout(200));
        assert!(!signal.wait_timeout(0), "auto-reset clears after waking once");
    }

    #[test]
    fn tells_the_page_which_game_is_running() {
        use westplay_setup::game::Kind;
        assert_eq!(super::game_message(true, Some(Kind::Ats)), r#"{"game":"ats","running":true,"type":"game"}"#);
        assert_eq!(super::game_message(true, Some(Kind::Ets2)), r#"{"game":"ets2","running":true,"type":"game"}"#);
        assert_eq!(super::game_message(false, None), r#"{"game":null,"running":false,"type":"game"}"#);
    }

    #[test]
    fn tells_the_page_truckersmps_players_around_the_player() {
        use westplay_shared::{Nearby, NearbyPlayer};
        let mut nearby = Nearby { frame: 9, server: 4, local: 113, count: 1, ..Nearby::default() };
        nearby.players[0] = NearbyPlayer { id: 7, heading: 0.25, x: -6175.5, z: 2139.0 };
        assert_eq!(
            super::nearby_message(Some(&nearby)),
            r#"{"local":113,"players":[[7,-6175.5,2139.0,0.25]],"server":4,"type":"nearby"}"#
        );
        assert_eq!(super::nearby_message(None), r#"{"local":null,"players":[],"server":null,"type":"nearby"}"#);
    }

    #[test]
    fn tells_the_page_semaphores_around_the_player() {
        use westplay_shared::{SEMAPHORE_KIND_LEFT_TURN, Semaphore, SemaphoresBlock};
        let mut block = SemaphoresBlock { frame: 12, count: 1, ..SemaphoresBlock::default() };
        block.semaphores[0] = Semaphore {
            x: 100.0,
            y: 10.0,
            z: 200.0,
            heading: 0.5,
            state: 0,
            kind: SEMAPHORE_KIND_LEFT_TURN,
            countdown: 15.0,
            duration: 30.0,
        };
        assert_eq!(
            super::semaphores_message(Some(&block)),
            r#"{"data":[{"countdown":15.0,"duration":30.0,"heading":0.5,"kind":1,"state":0,"x":100.0,"y":10.0,"z":200.0}],"type":"semaphores"}"#
        );
        assert_eq!(super::semaphores_message(None), r#"{"data":[],"type":"semaphores"}"#);
    }

    #[test]
    fn finds_a_module_a_process_has_loaded() {
        use super::has_module;
        let me = std::process::id();
        assert!(has_module(me, &["NTDLL.dll"]));
        assert!(!has_module(me, &["core_ets2mp.dll"]));
        assert!(!has_module(0, &["ntdll.dll"]));
    }

    #[test]
    fn a_game_runs_while_its_process_does() {
        use super::is_running;
        assert!(!is_running(0));
        assert!(is_running(std::process::id()));
        // A game that crashed: its pid left behind, its process ended.
        let mut ended = std::process::Command::new("cmd").args(["/c", "exit"]).spawn().unwrap();
        let pid = ended.id();
        ended.wait().unwrap();
        assert!(!is_running(pid));
    }

    #[test]
    fn a_game_is_alive_while_its_heartbeat_moves() {
        use std::time::{Duration, Instant};
        let start = Instant::now() + Duration::from_secs(60);
        let mut liveness = super::Liveness::default();
        // A heartbeat already there proves nothing (a crashed game leaves it behind).
        assert!(!liveness.update(500, start));
        assert!(!liveness.update(500, start + Duration::from_secs(1)));
        // Moving: alive.
        assert!(liveness.update(560, start + Duration::from_secs(2)));
        assert!(liveness.update(560, start + Duration::from_secs(4)));
        // Standing still past the timeout (the game crashed): gone.
        assert!(!liveness.update(560, start + Duration::from_secs(2) + super::GAME_TIMEOUT));
        // Moving again (a new game): alive.
        assert!(liveness.update(3, start + Duration::from_secs(20)));
    }

    #[test]
    fn passes_the_latest_open_request_on_once() {
        let request = super::OpenRequest::default();
        assert_eq!(request.take(), None);
        request.request(false);
        request.request(true);
        assert_eq!(request.take(), Some(true));
        assert_eq!(request.take(), None);
        request.request(false);
        assert_eq!(request.take(), Some(false));
        assert_eq!(super::westplay_message(true), r#"{"open":true,"type":"westplay"}"#);
    }

    #[test]
    fn passes_on_the_companions_sign_ins_once() {
        use super::{AccountAction, AccountRequests};
        let requests = AccountRequests::default();
        assert_eq!(requests.youtube.take(), None);
        requests.youtube.request(AccountAction::SignOut);
        requests.youtube.request(AccountAction::SignIn);
        requests.netease.request(AccountAction::Check);
        requests.qqmusic.request(AccountAction::SignIn);
        assert_eq!(requests.youtube.take(), Some(AccountAction::SignIn));
        assert_eq!(requests.youtube.take(), None);
        assert_eq!(requests.netease.take(), Some(AccountAction::Check));
        assert_eq!(requests.netease.take(), None);
        assert_eq!(requests.qqmusic.take(), Some(AccountAction::SignIn));
        assert_eq!(requests.qqmusic.take(), None);
        // The companion hears whether YouTube is signed in, and nothing more of the account.
        let status = super::Status { youtube_signed_in: Some(true), youtube_signing_in: false, ..Default::default() };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!((json["youtubeSignedIn"].as_bool(), json["youtubeSigningIn"].as_bool()), (Some(true), Some(false)));
        let status = super::Status { netease_signed_in: Some(false), netease_signing_in: true, ..Default::default() };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!((json["neteaseSignedIn"].as_bool(), json["neteaseSigningIn"].as_bool()), (Some(false), Some(true)));
        let status =
            super::Status { apple_music_signed_in: Some(true), apple_music_signing_in: true, ..Default::default() };
        let json = serde_json::to_value(&status).unwrap();
        let apple_music = (json["appleMusicSignedIn"].as_bool(), json["appleMusicSigningIn"].as_bool());
        assert_eq!(apple_music, (Some(true), Some(true)));
    }

    #[test]
    fn domestic_accounts_and_map_selection_fields_share_the_status_wire_format() {
        let status = super::Status {
            bilibili_signed_in: Some(true),
            bilibili_signing_in: false,
            netease_signed_in: Some(false),
            netease_signing_in: true,
            qqmusic_signed_in: Some(true),
            qqmusic_signing_in: false,
            ximalaya_signed_in: Some(true),
            ximalaya_signing_in: false,
            douyin_signed_in: Some(false),
            douyin_signing_in: true,
            hongguo_signed_in: Some(true),
            hongguo_signing_in: false,
            profile_maps: vec![super::maps::ProfileMap {
                game: westplay_setup::game::Kind::Ets2,
                dir: "profiles/driver".into(),
                folder: "europe-custom".into(),
                map: "europe".into(),
                map_mods: vec!["Custom roads".into()],
                unreadable: 0,
                status: super::maps::MapStatus::Ready,
                name: "Driver".into(),
                target: "ets2:profiles/driver".into(),
                auto_enabled: false,
                game_auto_enabled: false,
                has_cache: true,
                cache_state: "current".into(),
                task_id: None,
                reason: None,
                shared_targets: vec![],
                left_out: vec![],
                truckersmp: false,
                promods: false,
            }],
            ..Default::default()
        };
        let json = serde_json::to_value(status).unwrap();
        for (service, signed_in, signing_in) in [
            ("bilibili", true, false),
            ("netease", false, true),
            ("qqmusic", true, false),
            ("ximalaya", true, false),
            ("douyin", false, true),
            ("hongguo", true, false),
        ] {
            assert_eq!(json[format!("{service}SignedIn")], signed_in);
            assert_eq!(json[format!("{service}SigningIn")], signing_in);
        }
        assert_eq!(json["profileMaps"][0]["folder"], "europe-custom");
        assert_eq!(json["profileMaps"][0]["map"], "europe");
        assert_eq!(json["profileMaps"][0]["mapMods"], serde_json::json!(["Custom roads"]));
        assert_eq!(json["profileMaps"][0]["status"]["state"], "ready");
    }

    #[test]
    fn reports_whether_westplay_is_open_to_the_companion() {
        let status = super::Status { westplay_open: Some(false), ..Default::default() };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["westplayOpen"], serde_json::json!(false));
        let unknown = serde_json::to_value(super::Status::default()).unwrap();
        assert_eq!(unknown["westplayOpen"], serde_json::Value::Null);
    }

    #[test]
    fn tells_the_page_the_truck_strip_wallpaper_and_icons() {
        let mut settings = crate::settings::Settings::default();
        let message: serde_json::Value = serde_json::from_str(&settings_message(&settings, false)).unwrap();
        assert_eq!(
            message,
            serde_json::json!({
                "type": "settings",
                "truckStrip": "auto",
                "wallpaper": null,
                "iconSet": null,
                "iconStyle": "auto",
                "equalizer": { "bass": 0, "mid": 0, "treble": 0 },
                "equalizerCustom": false,
                "buildings": true,
                "roads": true,
                "language": null,
                "performance": "auto",
                "lite": false,
                "cluster": settings.cluster,
            })
        );
        settings.screen.truck_strip = crate::settings::TruckStrip::Off;
        settings.sound.equalizer = crate::speakers::Equalizer { bass: -9, mid: 2, treble: 6 };
        settings.look.wallpaper = Some("custom:Dusk".into());
        settings.look.icon_set = Some("Retro".into());
        settings.language = crate::settings::LanguageCode::new("de_de");
        settings.graphics.performance = crate::settings::PerformanceMode::Lite;
        let message: serde_json::Value = serde_json::from_str(&settings_message(&settings, true)).unwrap();
        assert_eq!(message["truckStrip"], "off");
        assert_eq!(message["language"], "de_de");
        assert_eq!(message["wallpaper"], "custom:Dusk");
        assert_eq!(message["iconSet"], "Retro");
        assert_eq!(message["performance"], "lite");
        assert_eq!(message["lite"], true);
        // Within the range, whatever the file says.
        assert_eq!(message["equalizer"], serde_json::json!({ "bass": -6, "mid": 2, "treble": 6 }));
        // The curve is kept whichever is chosen; what plays is it, with Custom only.
        assert_eq!(settings.sound.playing(), crate::speakers::Equalizer::default());
        settings.sound.custom = true;
        assert_eq!(settings.sound.playing(), crate::speakers::Equalizer { bass: -6, mid: 2, treble: 6 });
    }

    #[test]
    fn tells_the_page_the_players_wallpapers_and_icon_sets() {
        let customizations = crate::customize::Customizations {
            wallpapers: vec![crate::customize::Wallpaper {
                id: "custom:Dusk".into(),
                name: "Dusk".into(),
                dark: Some("wallpapers/Dusk.dark.jpg".into()),
                light: None,
            }],
            icon_sets: vec![crate::customize::IconSet {
                name: "Retro".into(),
                icons: [(
                    "youtubeMusic",
                    crate::customize::Icon { light: None, dark: Some("icons/Retro/youtube-music.dark.png".into()) },
                )]
                .into(),
            }],
        };
        let message: serde_json::Value = serde_json::from_str(&super::customize_list_message(&customizations)).unwrap();
        assert_eq!(
            message,
            serde_json::json!({
                "type": "customize",
                "wallpapers": [{ "id": "custom:Dusk", "name": "Dusk", "dark": "wallpapers/Dusk.dark.jpg", "light": null }],
                "iconSets": [{ "name": "Retro", "icons": { "youtubeMusic": { "light": null, "dark": "icons/Retro/youtube-music.dark.png" } } }],
            })
        );
    }

    #[test]
    fn player_messages_list_the_owned_garages_and_a_blocked_map() {
        let player = crate::player::Player {
            garages: westplay_mapdata::save::Garages {
                owned: ["calais".to_owned(), "dover".to_owned()].into(),
                headquarters: Some("calais".into()),
            },
            company: Default::default(),
            keybinds: Default::default(),
            hvt_map: true,
            language: Some("tr_tr".into()),
            time_zones: true,
            mph: Some(true),
            display_key_vk: 0,
            display_bindings: Default::default(),
        };
        let messages = super::player_messages_for(&player);
        assert_eq!(messages.len(), 5);
        assert_eq!(messages[0], r#"{"headquarters":"calais","owned":["calais","dover"],"type":"garages"}"#);
        let company: serde_json::Value = serde_json::from_str(&messages[1]).unwrap();
        assert_eq!(company["type"], "company");
        assert_eq!(company["data"]["bank"]["moneyAccount"], 0);
        assert_eq!(messages[2], r#"{"hvt":true,"language":"tr_tr","type":"mapBlock"}"#);
        assert_eq!(messages[3], r#"{"on":true,"type":"timeZones"}"#);
        assert_eq!(messages[4], r#"{"mph":true,"type":"units"}"#);
    }

    #[test]
    fn parses_job_market_refresh_and_quicksave_page_messages() {
        let refresh = super::parse_page_message(r#"{"type":"refreshJobMarket","id":7,"triggerQuickSave":true}"#);
        assert!(matches!(
            refresh,
            Some(super::PageMessage::RefreshJobMarket { id: 7, trigger_quick_save: Some(true) })
        ));
        let quick = super::parse_page_message(r#"{"type":"gameAction","id":8,"action":"quickSave"}"#);
        assert!(matches!(
            quick,
            Some(super::PageMessage::GameAction {
                id: 8,
                action: super::PageGameAction::QuickSave,
                auto_confirm: None
            })
        ));
    }

    #[test]
    fn weather_messages_say_the_weather_there_is_and_coming() {
        use crate::weather::{Sky, Weather};
        let turning = Weather { change_in: Some(102), wetness: Some(0), ..Weather::sky(Sky::Clear, Sky::Rain) };
        let message: serde_json::Value = serde_json::from_str(&super::weather_message_for(Some(turning))).unwrap();
        assert_eq!(
            message,
            serde_json::json!({
                "type": "weather",
                "weather": { "now": "clear", "coming": "rain", "changeIn": 102, "wetness": 0 }
            })
        );
        let unknown: serde_json::Value =
            serde_json::from_str(&super::weather_message_for(Some(Weather::sky(Sky::Rain, Sky::Rain)))).unwrap();
        assert_eq!(unknown["weather"]["changeIn"], serde_json::Value::Null);
        assert_eq!(super::weather_message_for(None), r#"{"type":"weather","weather":null}"#);
    }

    #[test]
    fn route_messages_carry_the_nodes_and_the_progress() {
        use crate::route::{RouteNode, RouteUpdate};
        use westplay_mapdata::junctions::{Maneuver, Turn};
        let node = RouteNode { position: [1.0, 2.0], height: 3.0, forward: [0.0, -1.0], uid: 7, distance_left: 1500.0 };
        assert_eq!(
            super::route_message_for(&RouteUpdate::Route {
                id: 5,
                nodes: vec![node],
                waypoints: vec![],
                targets: vec![],
                on_job: false,
            }),
            r#"{"id":5,"nodes":[[1.0,2.0,0.0,-1.0,1500.0,3.0]],"type":"route"}"#
        );
        assert_eq!(super::route_message_for(&RouteUpdate::Next(3)), r#"{"next":3,"type":"routeNext"}"#);
        assert_eq!(
            super::route_message_for(&RouteUpdate::Paths {
                lane_hints: vec![],
                id: 5,
                paths: vec![(2, vec![[1.0, 2.0], [3.0, 4.0]])],
                maneuvers: vec![
                    (2, Maneuver { turn: Turn::Roundabout(3), angle: -89.6 }),
                    (7, Maneuver { turn: Turn::ExitRight, angle: 17.2 }),
                ],
                shifts: vec![(3, 6.5)],
                speed_limits: vec![],
            }),
            r#"{"id":5,"laneHints":[],"maneuvers":[[2,"roundabout",-90.0,3],[7,"exit-right",17.0,null]],"paths":[[2,[[1.0,2.0],[3.0,4.0]]]],"shifts":[[3,6.5]],"speedLimits":[],"type":"routePaths"}"#
        );
        assert_eq!(super::route_message_for(&RouteUpdate::None), r#"{"id":null,"nodes":null,"type":"route"}"#);
    }

    #[test]
    fn lane_advice_is_serialized_with_its_route_and_verified_approach() {
        use westplay_mapdata::lane_guidance::{Lane, LaneHint};
        use westplay_mapdata::speed_limits::SpeedLimitChange;
        let message = super::route_message_for(&crate::route::RouteUpdate::Paths {
            id: 17,
            paths: vec![],
            maneuvers: vec![],
            shifts: vec![],
            lane_hints: vec![LaneHint {
                node: 2,
                start: 0,
                end: 3,
                lanes: vec![
                    Lane { directions: vec!["straight", "right"], recommended: true },
                    Lane { directions: vec!["left"], recommended: false },
                ],
            }],
            speed_limits: vec![SpeedLimitChange {
                span: 2,
                t: 0.5,
                x: 123.25,
                z: -67.75,
                limit_mps: 22.5,
                native_value: 80,
                native_mph: false,
            }],
        });
        let value: serde_json::Value = serde_json::from_str(&message).unwrap();
        assert_eq!(value["id"], 17);
        assert_eq!(
            value["laneHints"][0],
            serde_json::json!({
                "node": 2, "start": 0, "end": 3, "lanes": [
                    { "directions": ["straight", "right"], "recommended": true },
                    { "directions": ["left"], "recommended": false },
                ],
            })
        );
        assert_eq!(value["speedLimits"][0], serde_json::json!([2, 0.5, 123.25, -67.75, 22.5, 80, false]));
    }

    #[test]
    fn the_routes_offered_carry_what_the_game_route_is_drawn_from() {
        use crate::route::{OfferedWays, RouteUpdate};
        use westplay_mapdata::junctions::{Junction, Ways};
        let junction = Junction { span: 0, path: vec![[1.0, 2.0], [3.0, 4.0]], maneuver: None };
        let ways = Ways {
            lane_hints: vec![],
            junctions: vec![junction],
            shifts: vec![(1, 6.504)],
            forward: vec![[0.0, -1.0], [1.0, 0.0]],
            speed_limits: vec![],
        };
        let route = OfferedWays { nodes: vec![[1.0, 2.0], [3.0, 4.0]], ways };
        assert_eq!(
            super::route_message_for(&RouteUpdate::Offered { id: 7, index: 1, route }),
            r#"{"id":7,"index":1,"nodes":[[1.0,2.0,0.0,-1.0],[3.0,4.0,1.0,0.0]],"paths":[[0,[[1.0,2.0],[3.0,4.0]]]],"shifts":[[1,6.5]],"type":"offeredWays"}"#
        );
    }

    #[test]
    fn screen_message_names_the_layout() {
        assert_eq!(screen_message(0), r#"{"layout":null,"type":"screen"}"#);
        assert_eq!(screen_message(1), r#"{"layout":"generic","type":"screen"}"#);
        assert_eq!(screen_message(999), r#"{"layout":null,"type":"screen"}"#);
    }

    #[test]
    fn keybind_message_names_every_action() {
        let cases = [
            (Keybind::VolumeUp, "volumeUp"),
            (Keybind::VolumeDown, "volumeDown"),
            (Keybind::PlayPause, "playPause"),
            (Keybind::BrightnessDown, "brightnessDown"),
            (Keybind::BrightnessUp, "brightnessUp"),
            (Keybind::PreviousTrack, "previousTrack"),
            (Keybind::NextTrack, "nextTrack"),
        ];
        for (keybind, expected) in cases {
            let value: serde_json::Value = serde_json::from_str(&keybind_message(keybind)).unwrap();
            assert_eq!(value, serde_json::json!({ "type": "keybind", "action": expected }));
        }
    }
}
