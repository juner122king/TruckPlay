//! Unified lifecycle controller for all hidden media WebViews and Safari browser tabs.
//!
//! Extracted from `lib.rs` so all 9 media platforms + Safari share consistent start, command routing,
//! companion account actions, `PageMessage::Ready` replay, failure/game-exit teardown, 30 s idle release,
//! performance-profile reporting, and 20 Hz cab spatial-audio updates.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;

use crate::music_folder::Folders;
use crate::play_log::{self, PlayLog, Stuck};
use crate::speakers::{self, Equalizer, Head, Speaker};
use crate::webview::{OffscreenWebView, Stage};
use crate::{
    AccountAction, Config, Status, apple_music, bilibili, douyin, hongguo, music_folder, netease, performance, pointer,
    qqmusic, resources, safari, startup, ximalaya, youtube,
};

struct DomesticSlot<P, S> {
    player: Option<P>,
    state: Option<S>,
    window_open: bool,
    confirming: bool,
    playback: Option<String>,
    log: PlayLog,
}

impl<P, S> DomesticSlot<P, S> {
    fn new(name: &'static str) -> Self {
        Self {
            player: None,
            state: None,
            window_open: false,
            confirming: false,
            playback: None,
            log: PlayLog::new(name),
        }
    }

    fn is_running(&self) -> bool {
        self.player.is_some()
    }

    fn signing_in(&self) -> bool {
        self.window_open || self.confirming
    }
}

/// Owns all media WebView controllers, cached state/playback snapshots, play logs, and Safari browser state.
pub(crate) struct MediaHub {
    youtube: Option<youtube::YouTube>,
    youtube_message: Option<String>,
    youtube_account_message: Option<String>,
    youtube_was_playing: bool,
    youtube_picture: Option<(Option<String>, String)>,
    youtube_log: PlayLog,
    youtube_stuck: Stuck,
    youtube_window_open: bool,
    youtube_confirming: bool,

    apple_music: DomesticSlot<apple_music::AppleMusic, apple_music::State>,
    bilibili: DomesticSlot<bilibili::Bilibili, bilibili::State>,
    ximalaya: DomesticSlot<ximalaya::Ximalaya, ximalaya::State>,
    ximalaya_last_error: Option<String>,
    douyin: DomesticSlot<douyin::Douyin, douyin::State>,
    hongguo: DomesticSlot<hongguo::Hongguo, hongguo::State>,
    netease: DomesticSlot<netease::Netease, netease::State>,
    qqmusic: DomesticSlot<qqmusic::Qqmusic, qqmusic::State>,

    music_player: Option<music_folder::Player>,
    music_player_playback: Option<String>,
    music_player_log: PlayLog,

    safari: Option<safari::Safari>,
    safari_tabs: BTreeMap<u32, String>,
    safari_playing: bool,
    safari_idle_since: Option<Instant>,
}

impl MediaHub {
    pub fn new() -> Self {
        Self {
            youtube: None,
            youtube_message: None,
            youtube_account_message: None,
            youtube_was_playing: false,
            youtube_picture: None,
            youtube_log: PlayLog::new("youtube"),
            youtube_stuck: Stuck::default(),
            youtube_window_open: false,
            youtube_confirming: false,

            apple_music: DomesticSlot::new("apple music"),
            bilibili: DomesticSlot::new("bilibili"),
            ximalaya: DomesticSlot::new("ximalaya"),
            ximalaya_last_error: None,
            douyin: DomesticSlot::new("douyin"),
            hongguo: DomesticSlot::new("hongguo"),
            netease: DomesticSlot::new("netease"),
            qqmusic: DomesticSlot::new("qqmusic"),

            music_player: None,
            music_player_playback: None,
            music_player_log: PlayLog::new("player"),

            safari: None,
            safari_tabs: BTreeMap::new(),
            safari_playing: false,
            safari_idle_since: None,
        }
    }

    pub fn has_any_active(&self) -> bool {
        self.youtube.is_some()
            || self.apple_music.is_running()
            || self.bilibili.is_running()
            || self.ximalaya.is_running()
            || self.douyin.is_running()
            || self.hongguo.is_running()
            || self.netease.is_running()
            || self.qqmusic.is_running()
            || self.music_player.is_some()
            || self.safari.is_some()
    }

    pub fn safari_active(&self) -> bool {
        self.safari.is_some()
    }

    pub fn safari_web_area(&self) -> Option<pointer::WebArea<'_>> {
        self.safari.as_ref().and_then(|browser| {
            browser.shown().map(|(shown, view)| pointer::WebArea {
                view,
                area: safari::Rect { x: shown.x, y: shown.y, width: shown.width as f32, height: shown.height as f32 },
                covers: &shown.covers,
                zoom: browser.page_zoom(shown.tab).unwrap_or(shown.zoom),
            })
        })
    }

    pub fn serve_music_folders(&self, folders: &Folders) {
        if let Some(player) = &self.music_player {
            player.serve(folders);
        }
    }

    /// Keeps controller residency and sign-in protection consistent with `webview`'s resource tracker.
    pub fn sync_resources(&self, webview: &OffscreenWebView, now: Instant) {
        webview.media_sync(
            &[
                (resources::App::Youtube, self.youtube.is_some(), self.youtube_window_open || self.youtube_confirming),
                (resources::App::AppleMusic, self.apple_music.is_running(), self.apple_music.signing_in()),
                (resources::App::Bilibili, self.bilibili.is_running(), self.bilibili.signing_in()),
                (resources::App::Ximalaya, self.ximalaya.is_running(), self.ximalaya.signing_in()),
                (resources::App::Douyin, self.douyin.is_running(), self.douyin.signing_in()),
                (resources::App::Hongguo, self.hongguo.is_running(), self.hongguo.signing_in()),
                (resources::App::Netease, self.netease.is_running(), self.netease.signing_in()),
                (resources::App::Qqmusic, self.qqmusic.is_running(), self.qqmusic.signing_in()),
                (resources::App::Player, self.music_player.is_some(), false),
            ],
            now,
        );
    }

    /// Collects WebView2 environments for per-profile memory/CPU telemetry (`performance.rs`).
    pub fn collect_perf_profiles<'a>(
        &'a self,
        cab: &'a OffscreenWebView,
    ) -> Vec<(performance::Profile, &'a ICoreWebView2Environment)> {
        let mut profiles = vec![(performance::Profile::Cab, cab.environment())];
        if let Some(p) = &self.bilibili.player {
            profiles.push((performance::Profile::Bilibili, p.view().environment()));
        }
        if let Some(p) = &self.ximalaya.player {
            profiles.push((performance::Profile::Ximalaya, p.view().environment()));
        }
        if let Some(p) = &self.douyin.player {
            profiles.push((performance::Profile::Douyin, p.view().environment()));
        }
        if let Some(p) = &self.hongguo.player {
            profiles.push((performance::Profile::Hongguo, p.view().environment()));
        }
        if let Some(p) = &self.netease.player {
            profiles.push((performance::Profile::NetEase, p.view().environment()));
        }
        if let Some(p) = &self.qqmusic.player {
            profiles.push((performance::Profile::QQMusic, p.view().environment()));
        }
        if let Some(p) = &self.apple_music.player {
            profiles.push((performance::Profile::AppleMusic, p.view().environment()));
        }
        profiles
    }

    /// Carries out pending companion account sign-in/sign-out/check requests.
    pub fn handle_account_requests(
        &mut self,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
        now: Instant,
    ) {
        let mut started = false;
        if let Some(action) = config.accounts.youtube.take()
            && let Some(player) = self.ensure_youtube(stage, config, webview)
        {
            started = true;
            match action {
                AccountAction::SignIn => drop(player.command(&youtube::Command::SignIn)),
                AccountAction::SignOut => {
                    let _ = player.command(&youtube::Command::SignOut);
                }
                AccountAction::Check => {}
            }
        }
        if let Some(action) = config.accounts.apple_music.take()
            && let Some(player) = self.ensure_apple_music(stage, config)
        {
            started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => apple_music::Command::SignIn,
                AccountAction::SignOut => apple_music::Command::SignOut,
                AccountAction::Check => apple_music::Command::Start,
            });
        }
        if let Some(action) = config.accounts.bilibili.take()
            && let Some(player) = self.ensure_bilibili(stage, config, webview)
        {
            started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => bilibili::Command::SignIn,
                AccountAction::SignOut => bilibili::Command::SignOut,
                AccountAction::Check => bilibili::Command::Start,
            });
        }
        if let Some(action) = config.accounts.ximalaya.take()
            && let Some(player) = self.ensure_ximalaya(stage, config, webview)
        {
            started = true;
            player.command(&match action {
                AccountAction::SignIn => ximalaya::Command::SignIn,
                AccountAction::SignOut => ximalaya::Command::SignOut,
                AccountAction::Check => ximalaya::Command::Start,
            });
        }
        if let Some(action) = config.accounts.douyin.take()
            && let Some(player) = self.ensure_douyin(stage, config, webview)
        {
            started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => douyin::Command::SignIn,
                AccountAction::SignOut => douyin::Command::SignOut,
                AccountAction::Check => douyin::Command::Start { auto_play: false },
            });
        }
        if let Some(action) = config.accounts.hongguo.take()
            && let Some(player) = self.ensure_hongguo(stage, config, webview)
        {
            started = true;
            let _ = player.command(&match action {
                AccountAction::SignIn => hongguo::Command::SignIn,
                AccountAction::SignOut => hongguo::Command::SignOut,
                AccountAction::Check => hongguo::Command::Start,
            });
        }
        if let Some(action) = config.accounts.netease.take()
            && let Some(player) = self.ensure_netease(stage, config, webview)
        {
            started = true;
            player.command(&match action {
                AccountAction::SignIn => netease::Command::SignIn,
                AccountAction::SignOut => netease::Command::SignOut,
                AccountAction::Check => netease::Command::Start,
            });
        }
        if let Some(action) = config.accounts.qqmusic.take()
            && let Some(player) = self.ensure_qqmusic(stage, config, webview)
        {
            started = true;
            player.command(&match action {
                AccountAction::SignIn => qqmusic::Command::SignIn,
                AccountAction::SignOut => qqmusic::Command::SignOut,
                AccountAction::Check => qqmusic::Command::Start,
            });
        }
        if started {
            self.sync_resources(webview, now);
        }
    }

    /// Replays resident media state & playback snapshots to a freshly loaded/reloaded cabin page.
    pub fn replay_ready(&self, webview: &OffscreenWebView, music_listing: Option<&str>, now: Instant) {
        replay_slot(&self.apple_music, apple_music::state_message, webview, now);
        replay_slot(&self.bilibili, bilibili::state_message, webview, now);
        replay_slot(&self.ximalaya, ximalaya::state_message, webview, now);
        replay_slot(&self.douyin, douyin::state_message, webview, now);
        replay_slot(&self.hongguo, hongguo::state_message, webview, now);
        replay_slot(&self.netease, netease::state_message, webview, now);
        replay_slot(&self.qqmusic, qqmusic::state_message, webview, now);
        if let Some(listing) = music_listing {
            let _ = webview.post_raw(listing);
        }
        if self.music_player.is_some()
            && let Some(playback) = &self.music_player_playback
        {
            let _ = webview.post_media_json(playback, now);
        }
        if self.safari.is_some() {
            for message in self.safari_tabs.values() {
                let _ = webview.post_raw(message);
            }
            let _ = webview.post_raw(&safari::Report::Playing(self.safari_playing).message());
        }
        for message in self.youtube_message.iter().chain(&self.youtube_account_message) {
            let _ = webview.post_media_json(message, now);
        }
    }

    pub fn command_youtube(
        &mut self,
        command: youtube::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
        now: Instant,
    ) {
        if command == youtube::Command::Close {
            if let Some(closing) = self.youtube.take() {
                closing.close(stage);
            }
            self.youtube_message = None;
            let _ = webview.post_media_json(&youtube::state_message(None), now);
        } else if self.youtube.is_none() && matches!(command, youtube::Command::Hide) {
            // Nothing to hide: YouTube isn't running.
        } else if let Some(player) = self.ensure_youtube(stage, config, webview) {
            let _ = player.command(&command);
        }
    }

    pub fn command_apple_music(&mut self, command: apple_music::Command, stage: &Stage, config: &Config) {
        if !self.apple_music.is_running() && matches!(command, apple_music::Command::Pause) {
            return;
        }
        if let Some(player) = self.ensure_apple_music(stage, config) {
            let _ = player.command(&command);
        }
    }

    pub fn command_bilibili(
        &mut self,
        command: bilibili::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        if !self.bilibili.is_running()
            && matches!(command, bilibili::Command::Pause | bilibili::Command::Hide | bilibili::Command::Stop)
        {
            return;
        }
        if let Some(player) = self.ensure_bilibili(stage, config, webview) {
            let _ = player.command(&command);
        }
    }

    pub fn command_ximalaya(
        &mut self,
        command: ximalaya::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        if !self.ximalaya.is_running() && matches!(command, ximalaya::Command::Pause { .. }) {
            return;
        }
        if let Some(player) = self.ensure_ximalaya(stage, config, webview) {
            player.command(&command);
        }
    }

    pub fn command_douyin(
        &mut self,
        command: douyin::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        if !self.douyin.is_running()
            && matches!(command, douyin::Command::Pause | douyin::Command::Hide | douyin::Command::Crop { .. })
        {
            return;
        }
        if let Some(player) = self.ensure_douyin(stage, config, webview) {
            let _ = player.command(&command);
        }
    }

    pub fn command_hongguo(
        &mut self,
        command: hongguo::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        if !self.hongguo.is_running()
            && matches!(command, hongguo::Command::Pause | hongguo::Command::Hide | hongguo::Command::Stop)
        {
            return;
        }
        if let Some(player) = self.ensure_hongguo(stage, config, webview) {
            let _ = player.command(&command);
        }
    }

    pub fn command_netease(
        &mut self,
        command: netease::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        if !self.netease.is_running() && matches!(command, netease::Command::Pause) {
            return;
        }
        if let Some(player) = self.ensure_netease(stage, config, webview) {
            player.command(&command);
        }
    }

    pub fn command_qqmusic(
        &mut self,
        command: qqmusic::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        if !self.qqmusic.is_running() && matches!(command, qqmusic::Command::Pause) {
            return;
        }
        if let Some(player) = self.ensure_qqmusic(stage, config, webview) {
            player.command(&command);
        }
    }

    pub fn command_player(
        &mut self,
        command: music_folder::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
        folders: &Folders,
    ) {
        if self.music_player.is_none()
            && matches!(
                command,
                music_folder::Command::Pause | music_folder::Command::Hide | music_folder::Command::Stop
            )
        {
            return;
        }
        if let Some(player) = self.ensure_music_player(stage, config, webview, folders) {
            let _ = player.command(&command);
        }
    }

    pub fn command_safari(
        &mut self,
        command: safari::Command,
        stage: &Stage,
        config: &Config,
        webview: &OffscreenWebView,
    ) {
        let idle = matches!(
            command,
            safari::Command::Hide { .. }
                | safari::Command::Pause
                | safari::Command::Level { .. }
                | safari::Command::Appearance { .. }
        );
        if !(self.safari.is_none() && idle)
            && let Some(browser) = self.ensure_safari(config, webview)
            && let Err(e) = browser.command(stage, &command)
        {
            log!("[safari] couldn't do what the cab asked: {e}");
        }
    }

    /// Polls reports from every active media WebView + Safari, closing any whose browser failed or when the game exits.
    pub fn poll_reports(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        self.poll_youtube(stage, config, webview, status, players_closing, now);
        self.poll_bilibili(stage, config, webview, status, players_closing, now);
        self.poll_ximalaya(stage, config, webview, status, players_closing, now);
        self.poll_douyin(stage, config, webview, status, players_closing, now);
        self.poll_hongguo(stage, config, webview, status, players_closing, now);
        self.poll_netease(stage, config, webview, status, players_closing, now);
        self.poll_qqmusic(stage, config, webview, status, players_closing, now);
        self.poll_apple_music(stage, config, webview, status, players_closing, now);
        self.poll_music_player(stage, webview, players_closing, now);
        self.poll_safari(stage, webview, players_closing);
    }

    /// Recycles idle Safari (3 min hidden & silent) and idle media pages (30 s via `webview.media_due`).
    pub fn recycle_idle(&mut self, stage: &Stage, webview: &OffscreenWebView, now: Instant) {
        if let Some(browser) = &self.safari {
            if browser.shown().is_some() || self.safari_playing {
                self.safari_idle_since = None;
            } else {
                let idle_since = *self.safari_idle_since.get_or_insert(now);
                if now.saturating_duration_since(idle_since) >= Duration::from_secs(180) {
                    log!("[resources] safari idle for 3 m: recycling its browser process tree");
                    for tab in browser.live() {
                        let _ = webview.post_raw(&safari::Report::LetGo { tab }.message());
                    }
                    if let Some(gone) = self.safari.take() {
                        gone.close(stage);
                    }
                    self.safari_tabs.clear();
                    self.safari_idle_since = None;
                }
            }
        } else {
            self.safari_idle_since = None;
        }

        self.sync_resources(webview, now);
        for app in webview.media_due(now) {
            log!("[resources] {} idle for 30 s: releasing its page", app.name());
            match app {
                resources::App::Youtube => {
                    if let Some(closing) = self.youtube.take() {
                        closing.close(stage);
                    }
                    self.youtube_message = None;
                    self.youtube_was_playing = false;
                    self.youtube_picture = None;
                    let _ = self.youtube_log.heard(None);
                }
                resources::App::AppleMusic => {
                    if let Some(closing) = self.apple_music.player.take() {
                        closing.close(stage);
                    }
                    self.apple_music.state = None;
                    self.apple_music.playback = None;
                    let _ = self.apple_music.log.heard(None);
                }
                resources::App::Bilibili => {
                    if let Some(closing) = self.bilibili.player.take() {
                        closing.close(stage);
                    }
                    self.bilibili.state = None;
                    self.bilibili.playback = None;
                    let _ = self.bilibili.log.heard(None);
                }
                resources::App::Ximalaya => {
                    if let Some(closing) = self.ximalaya.player.take() {
                        closing.close(stage);
                    }
                    self.ximalaya.state = None;
                    self.ximalaya.playback = None;
                    self.ximalaya_last_error = None;
                    let _ = self.ximalaya.log.heard(None);
                }
                resources::App::Douyin => {
                    if let Some(closing) = self.douyin.player.take() {
                        closing.close(stage);
                    }
                    self.douyin.state = None;
                    self.douyin.playback = None;
                    let _ = self.douyin.log.heard(None);
                }
                resources::App::Hongguo => {
                    if let Some(closing) = self.hongguo.player.take() {
                        closing.close(stage);
                    }
                    self.hongguo.state = None;
                    self.hongguo.playback = None;
                    let _ = self.hongguo.log.heard(None);
                }
                resources::App::Netease => {
                    if let Some(closing) = self.netease.player.take() {
                        closing.close(stage);
                    }
                    self.netease.state = None;
                    self.netease.playback = None;
                    let _ = self.netease.log.heard(None);
                }
                resources::App::Qqmusic => {
                    if let Some(closing) = self.qqmusic.player.take() {
                        closing.close(stage);
                    }
                    self.qqmusic.state = None;
                    self.qqmusic.playback = None;
                    let _ = self.qqmusic.log.heard(None);
                }
                resources::App::Player => {
                    if let Some(closing) = self.music_player.take() {
                        closing.close(stage);
                    }
                    self.music_player_playback = None;
                    let _ = self.music_player_log.heard(None);
                }
            }
            webview.media_sync(&[(app, false, false)], now);
        }
    }

    /// Updates spatial cab speaker / EQ / spectrum / Lite parameters on active audio-bearing media pages.
    #[allow(clippy::too_many_arguments)]
    pub fn update_cab(
        &mut self,
        webview: &OffscreenWebView,
        cab_global_changed: bool,
        truck_speakers: Option<&[Speaker]>,
        head: Head,
        outside: bool,
        distance: f32,
        equalizer: Equalizer,
        spectrum: bool,
        lite: bool,
        now: Instant,
    ) {
        if let Some(player) = &self.youtube
            && (cab_global_changed || webview.media_audio_active(resources::App::Youtube, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(player) = &self.apple_music.player
            && (cab_global_changed || webview.media_audio_active(resources::App::AppleMusic, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(player) = &self.bilibili.player
            && (cab_global_changed || webview.media_audio_active(resources::App::Bilibili, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(player) = &self.ximalaya.player
            && (cab_global_changed || webview.media_audio_active(resources::App::Ximalaya, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(player) = &self.douyin.player
            && (cab_global_changed || webview.media_audio_active(resources::App::Douyin, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(player) = &self.hongguo.player
            && (cab_global_changed || webview.media_audio_active(resources::App::Hongguo, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(player) = &self.music_player
            && (cab_global_changed || webview.media_audio_active(resources::App::Player, now))
        {
            let _ = player.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
        if let Some(browser) = &mut self.safari {
            browser.cab(truck_speakers, head, outside, distance, equalizer, spectrum, lite);
        }
    }

    // -------------------------------------------------------------------------
    // Lazy starters
    // -------------------------------------------------------------------------

    fn ensure_youtube(&mut self, stage: &Stage, config: &Config, cab: &OffscreenWebView) -> Option<&youtube::YouTube> {
        if self.youtube.is_none() {
            match youtube::YouTube::start_in_environment(stage, config.width, config.height, cab.environment().clone())
            {
                Ok(started) => {
                    log!("[youtube] opened");
                    self.youtube = Some(started);
                }
                Err(e) => startup::mark(&format!("host: YouTube couldn't start: {e}")),
            }
        }
        self.youtube.as_ref()
    }

    fn ensure_apple_music(&mut self, stage: &Stage, config: &Config) -> Option<&apple_music::AppleMusic> {
        if self.apple_music.player.is_none() {
            let user_data = config.data_dir.join("webview2-apple-music");
            match apple_music::AppleMusic::start(stage, config.width, config.height, &user_data) {
                Ok(started) => {
                    log!("[apple music] opened");
                    self.apple_music.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Apple Music couldn't start: {e}")),
            }
        }
        self.apple_music.player.as_ref()
    }

    fn ensure_bilibili(
        &mut self,
        stage: &Stage,
        config: &Config,
        cab: &OffscreenWebView,
    ) -> Option<&bilibili::Bilibili> {
        if self.bilibili.player.is_none() {
            match bilibili::Bilibili::start_in_environment(
                stage,
                config.width,
                config.height,
                cab.environment().clone(),
            ) {
                Ok(started) => {
                    log!("[bilibili] opened");
                    self.bilibili.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Bilibili couldn't start: {e}")),
            }
        }
        self.bilibili.player.as_ref()
    }

    fn ensure_ximalaya(
        &mut self,
        stage: &Stage,
        config: &Config,
        cab: &OffscreenWebView,
    ) -> Option<&ximalaya::Ximalaya> {
        if self.ximalaya.player.is_none() {
            match ximalaya::Ximalaya::start_in_environment(
                stage,
                config.width,
                config.height,
                cab.environment().clone(),
            ) {
                Ok(started) => {
                    log!("[ximalaya] opened");
                    self.ximalaya.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Ximalaya couldn't start: {e}")),
            }
        }
        self.ximalaya.player.as_ref()
    }

    fn ensure_douyin(&mut self, stage: &Stage, config: &Config, cab: &OffscreenWebView) -> Option<&douyin::Douyin> {
        if self.douyin.player.is_none() {
            match douyin::Douyin::start_in_environment(stage, config.width, config.height, cab.environment().clone()) {
                Ok(started) => {
                    log!("[douyin] opened");
                    self.douyin.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Douyin couldn't start: {e}")),
            }
        }
        self.douyin.player.as_ref()
    }

    fn ensure_hongguo(&mut self, stage: &Stage, config: &Config, cab: &OffscreenWebView) -> Option<&hongguo::Hongguo> {
        if self.hongguo.player.is_none() {
            match hongguo::Hongguo::start_in_environment(stage, config.width, config.height, cab.environment().clone())
            {
                Ok(started) => {
                    log!("[hongguo] opened");
                    self.hongguo.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Hongguo couldn't start: {e}")),
            }
        }
        self.hongguo.player.as_ref()
    }

    fn ensure_netease(&mut self, stage: &Stage, config: &Config, cab: &OffscreenWebView) -> Option<&netease::Netease> {
        if self.netease.player.is_none() {
            match netease::Netease::start_in_environment(stage, config.width, config.height, cab.environment().clone())
            {
                Ok(started) => {
                    log!("[netease] opened");
                    self.netease.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: NetEase couldn't start: {e}")),
            }
        }
        self.netease.player.as_ref()
    }

    fn ensure_qqmusic(&mut self, stage: &Stage, config: &Config, cab: &OffscreenWebView) -> Option<&qqmusic::Qqmusic> {
        if self.qqmusic.player.is_none() {
            match qqmusic::Qqmusic::start_in_environment(stage, config.width, config.height, cab.environment().clone())
            {
                Ok(started) => {
                    log!("[qqmusic] opened");
                    self.qqmusic.player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: QQ Music couldn't start: {e}")),
            }
        }
        self.qqmusic.player.as_ref()
    }

    fn ensure_music_player(
        &mut self,
        stage: &Stage,
        config: &Config,
        cab: &OffscreenWebView,
        folders: &Folders,
    ) -> Option<&music_folder::Player> {
        if self.music_player.is_none() {
            match music_folder::Player::start_in_environment(
                stage,
                config.width,
                config.height,
                cab.environment().clone(),
                folders,
            ) {
                Ok(started) => {
                    log!("[player] opened");
                    self.music_player = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Player couldn't start: {e}")),
            }
        }
        self.music_player.as_ref()
    }

    fn ensure_safari(&mut self, config: &Config, cab: &OffscreenWebView) -> Option<&mut safari::Safari> {
        if self.safari.is_none() {
            let user_data = config.data_dir.join("webview2-safari");
            let pictures = config.data_dir.join("safari-tabs");
            let sign_in = safari::sign_in_of(cab, &safari::GOOGLE_SIGN_IN);
            match safari::Safari::start(config.width, config.height, &user_data, &pictures, sign_in) {
                Ok(started) => {
                    log!("[safari] opened");
                    self.safari = Some(started);
                }
                Err(e) => startup::mark(&format!("host: Safari couldn't start: {e}")),
            }
        }
        self.safari.as_mut()
    }

    // -------------------------------------------------------------------------
    // Per-platform report polling & teardown
    // -------------------------------------------------------------------------

    fn poll_youtube(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.youtube else { return };
        if player.failed() || players_closing {
            log_close("youtube", players_closing);
            if let Some(line) = self.youtube_log.heard(None) {
                log!("{line}");
            }
            if let Some(failed) = self.youtube.take() {
                failed.close(stage);
            }
            self.youtube_message = None;
            self.youtube_account_message = None;
            self.youtube_window_open = false;
            self.youtube_confirming = false;
            if status.youtube_signed_in.is_some() || status.youtube_signing_in {
                status.youtube_signed_in = None;
                status.youtube_signing_in = false;
                (config.on_status)(status);
            }
            let _ = webview.post_media_json(&youtube::state_message(None), now);
            return;
        }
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
                    self.youtube_account_message = Some(message);
                    if status.youtube_signed_in != Some(account.signed_in) {
                        status.youtube_signed_in = Some(account.signed_in);
                        (config.on_status)(status);
                    }
                }
                youtube::Report::SignInWindow(open) => {
                    let _ = webview.post_media_json(&youtube::sign_in_message(open), now);
                    self.youtube_window_open = open;
                    status.youtube_signing_in = self.youtube_window_open || self.youtube_confirming;
                    (config.on_status)(status);
                }
                youtube::Report::Confirming(confirming) => {
                    self.youtube_confirming = confirming;
                    status.youtube_signing_in = self.youtube_window_open || self.youtube_confirming;
                    (config.on_status)(status);
                }
                youtube::Report::State(latest) => {
                    let heard = youtube_heard(&latest);
                    let loading = heard.doing == play_log::Doing::Loading;
                    if let Some(line) = self.youtube_log.heard(Some(heard)) {
                        log!("{line}");
                    }
                    if self.youtube_stuck.heard(latest.video.as_deref(), loading, Instant::now()) {
                        let video = latest.video.as_deref().unwrap_or("?");
                        let why = latest.diag.as_ref().map_or("nothing read".to_owned(), |diag| diag.to_string());
                        log!("[youtube] {video} still loading after {} s: {why}", play_log::STUCK_AFTER.as_secs());
                    }
                    if self.youtube_was_playing && latest.state == 3 {
                        let video = latest.video.as_deref().unwrap_or("?");
                        log!("[youtube] {video} stopped to buffer at {:.1} s", latest.time);
                    }
                    self.youtube_was_playing = latest.state == 1;
                    if let Some(picture) = &latest.picture {
                        let seen = (latest.video.clone(), picture.clone());
                        if self.youtube_picture.as_ref() != Some(&seen) {
                            let video = latest.video.as_deref().unwrap_or("?");
                            log!("[youtube] {video}'s picture isn't over the whole page: {picture}");
                            self.youtube_picture = Some(seen);
                        }
                    }
                    state = Some(latest);
                }
            }
        }
        if let Some(state) = state {
            let message = youtube::state_message(Some(&state));
            let _ = webview.post_media_json(&message, now);
            self.youtube_message = Some(message);
        }
    }

    fn poll_bilibili(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.bilibili.player else { return };
        if player.failed() || players_closing {
            teardown_slot(
                &mut self.bilibili,
                "bilibili",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.bilibili_signed_in = None;
                    st.bilibili_signing_in = false;
                },
                config,
                status,
                webview,
                bilibili::state_message(None, false),
                bilibili::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                bilibili::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                bilibili::Report::State(state) => {
                    if status.bilibili_signed_in != Some(state.signed_in) {
                        status.bilibili_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.bilibili.state = Some(state);
                    state_changed = true;
                }
                bilibili::Report::SignInWindow(open) => {
                    self.bilibili.window_open = open;
                    status.bilibili_signing_in = self.bilibili.signing_in();
                    (config.on_status)(status);
                    state_changed = true;
                }
                bilibili::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&bilibili::answer_message(&answer), now);
                }
                bilibili::Report::Playback(playback) => {
                    log_simple_playback(
                        &mut self.bilibili.log,
                        playback.as_ref().map(|pb| (pb.status.as_str(), pb.title.as_str(), pb.position)),
                    );
                    let message = bilibili::playback_message(playback.as_ref());
                    let _ = webview.post_media_json(&message, now);
                    self.bilibili.playback = playback.as_ref().map(|_| message);
                }
            }
        }
        if state_changed {
            let signing_in = self.bilibili.signing_in();
            let _ = webview.post_media_json(&bilibili::state_message(self.bilibili.state.as_ref(), signing_in), now);
        }
    }

    fn poll_ximalaya(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.ximalaya.player else { return };
        if player.failed() || players_closing {
            self.ximalaya_last_error = None;
            teardown_slot(
                &mut self.ximalaya,
                "ximalaya",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.ximalaya_signed_in = None;
                    st.ximalaya_signing_in = false;
                },
                config,
                status,
                webview,
                ximalaya::state_message(None, false),
                ximalaya::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                ximalaya::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                ximalaya::Report::State(state) => {
                    if status.ximalaya_signed_in != Some(state.signed_in) {
                        status.ximalaya_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.ximalaya.state = Some(state);
                    state_changed = true;
                }
                ximalaya::Report::SignInWindow(open) => {
                    self.ximalaya.window_open = open;
                    status.ximalaya_signing_in = self.ximalaya.signing_in();
                    (config.on_status)(status);
                    state_changed = true;
                }
                ximalaya::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&ximalaya::answer_message(&answer), now);
                }
                ximalaya::Report::Playback(playback) => {
                    let heard = playback.as_deref().map(|pb| play_log::Heard {
                        doing: match pb.status.as_str() {
                            "playing" => play_log::Doing::Playing,
                            "loading" => play_log::Doing::Loading,
                            _ => play_log::Doing::Paused,
                        },
                        track: Some(pb.title.as_str()),
                        position: pb.position,
                    });
                    if let Some(line) = self.ximalaya.log.heard(heard) {
                        log!("{line}");
                    }
                    let next_error = playback.as_deref().and_then(|pb| pb.error.as_deref()).map(str::to_owned);
                    if next_error != self.ximalaya_last_error {
                        if let Some(err) = &next_error {
                            let state = playback.as_deref().map_or("unknown", |pb| pb.status.as_str());
                            log!("[ximalaya] {state}: {err}");
                        }
                        self.ximalaya_last_error = next_error;
                    }
                    let message = ximalaya::playback_message(playback.as_deref());
                    let _ = webview.post_media_json(&message, now);
                    self.ximalaya.playback = Some(message);
                }
            }
        }
        if state_changed {
            let signing_in = self.ximalaya.signing_in();
            let _ = webview.post_media_json(&ximalaya::state_message(self.ximalaya.state.as_ref(), signing_in), now);
        }
    }

    fn poll_douyin(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.douyin.player else { return };
        if player.failed() || players_closing {
            teardown_slot(
                &mut self.douyin,
                "douyin",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.douyin_signed_in = None;
                    st.douyin_signing_in = false;
                },
                config,
                status,
                webview,
                douyin::state_message(None, false),
                douyin::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                douyin::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                douyin::Report::State(state) => {
                    if status.douyin_signed_in != Some(state.signed_in) {
                        status.douyin_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.douyin.state = Some(state);
                    state_changed = true;
                }
                douyin::Report::SignInWindow(open) => {
                    self.douyin.window_open = open;
                    status.douyin_signing_in = self.douyin.signing_in();
                    (config.on_status)(status);
                    state_changed = true;
                }
                douyin::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&douyin::answer_message(&answer), now);
                }
                douyin::Report::Playback(playback) => {
                    log_simple_playback(
                        &mut self.douyin.log,
                        playback.as_deref().map(|pb| (pb.status.as_str(), pb.title.as_str(), pb.position)),
                    );
                    let message = douyin::playback_message(playback.as_deref());
                    let _ = webview.post_media_json(&message, now);
                    self.douyin.playback = Some(message);
                }
            }
        }
        if state_changed {
            let signing_in = self.douyin.signing_in();
            let _ = webview.post_media_json(&douyin::state_message(self.douyin.state.as_ref(), signing_in), now);
        }
    }

    fn poll_hongguo(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.hongguo.player else { return };
        if player.failed() || players_closing {
            teardown_slot(
                &mut self.hongguo,
                "hongguo",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.hongguo_signed_in = None;
                    st.hongguo_signing_in = false;
                },
                config,
                status,
                webview,
                hongguo::state_message(None, false),
                hongguo::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                hongguo::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                hongguo::Report::State(state) => {
                    if status.hongguo_signed_in != Some(state.signed_in) {
                        status.hongguo_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.hongguo.state = Some(state);
                    state_changed = true;
                }
                hongguo::Report::SignInWindow(open) => {
                    self.hongguo.window_open = open;
                    status.hongguo_signing_in = self.hongguo.signing_in();
                    (config.on_status)(status);
                    state_changed = true;
                }
                hongguo::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&hongguo::answer_message(&answer), now);
                }
                hongguo::Report::Playback(playback) => {
                    log_simple_playback(
                        &mut self.hongguo.log,
                        playback.as_deref().map(|pb| (pb.status.as_str(), pb.title.as_str(), pb.position)),
                    );
                    let message = hongguo::playback_message(playback.as_deref());
                    let _ = webview.post_media_json(&message, now);
                    self.hongguo.playback = playback.as_deref().map(|_| message);
                }
            }
        }
        if state_changed {
            let signing_in = self.hongguo.signing_in();
            let _ = webview.post_media_json(&hongguo::state_message(self.hongguo.state.as_ref(), signing_in), now);
        }
    }

    fn poll_netease(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.netease.player else { return };
        if player.failed() || players_closing {
            teardown_slot(
                &mut self.netease,
                "netease",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.netease_signed_in = None;
                    st.netease_signing_in = false;
                },
                config,
                status,
                webview,
                netease::state_message(None, false),
                netease::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                netease::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                netease::Report::State(state) => {
                    if status.netease_signed_in != Some(state.signed_in) {
                        status.netease_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.netease.state = Some(state);
                    state_changed = true;
                }
                netease::Report::SignInWindow(open) => {
                    self.netease.window_open = open;
                    status.netease_signing_in = self.netease.signing_in();
                    (config.on_status)(status);
                    state_changed = true;
                }
                netease::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&netease::answer_message(&answer), now);
                }
                netease::Report::Playback(playback) => {
                    log_simple_playback(
                        &mut self.netease.log,
                        playback.as_ref().map(|pb| (pb.status.as_str(), pb.title.as_str(), pb.position)),
                    );
                    let message = netease::playback_message(playback.as_ref());
                    let _ = webview.post_media_json(&message, now);
                    self.netease.playback = Some(message);
                }
            }
        }
        if state_changed {
            let signing_in = self.netease.signing_in();
            let _ = webview.post_media_json(&netease::state_message(self.netease.state.as_ref(), signing_in), now);
        }
    }

    fn poll_qqmusic(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.qqmusic.player else { return };
        if player.failed() || players_closing {
            teardown_slot(
                &mut self.qqmusic,
                "qqmusic",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.qqmusic_signed_in = None;
                    st.qqmusic_signing_in = false;
                },
                config,
                status,
                webview,
                qqmusic::state_message(None, false),
                qqmusic::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                qqmusic::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                qqmusic::Report::State(state) => {
                    if status.qqmusic_signed_in != Some(state.signed_in) {
                        status.qqmusic_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.qqmusic.state = Some(state);
                    state_changed = true;
                }
                qqmusic::Report::SignInWindow(open) => {
                    self.qqmusic.window_open = open;
                    status.qqmusic_signing_in = self.qqmusic.signing_in();
                    (config.on_status)(status);
                    state_changed = true;
                }
                qqmusic::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&qqmusic::answer_message(&answer), now);
                }
                qqmusic::Report::Playback(playback) => {
                    log_simple_playback(
                        &mut self.qqmusic.log,
                        playback.as_ref().map(|pb| (pb.status.as_str(), pb.title.as_str(), pb.position)),
                    );
                    let message = qqmusic::playback_message(playback.as_ref());
                    let _ = webview.post_media_json(&message, now);
                    self.qqmusic.playback = playback.as_ref().map(|_| message);
                }
            }
        }
        if state_changed {
            let signing_in = self.qqmusic.signing_in();
            let _ = webview.post_media_json(&qqmusic::state_message(self.qqmusic.state.as_ref(), signing_in), now);
        }
    }

    fn poll_apple_music(
        &mut self,
        stage: &Stage,
        config: &mut Config,
        webview: &OffscreenWebView,
        status: &mut Status,
        players_closing: bool,
        now: Instant,
    ) {
        let Some(player) = &self.apple_music.player else { return };
        if player.failed() || players_closing {
            teardown_slot(
                &mut self.apple_music,
                "apple music",
                players_closing,
                stage,
                |p, s| p.close(s),
                |st| {
                    st.apple_music_signed_in = None;
                    st.apple_music_signing_in = false;
                },
                config,
                status,
                webview,
                apple_music::state_message(None, false),
                apple_music::playback_message(None),
                now,
            );
            return;
        }
        let mut state_changed = false;
        for report in player.take_reports() {
            match report {
                apple_music::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                apple_music::Report::State(state) => {
                    if status.apple_music_signed_in != Some(state.signed_in) {
                        status.apple_music_signed_in = Some(state.signed_in);
                        (config.on_status)(status);
                    }
                    self.apple_music.state = Some(state);
                    state_changed = true;
                }
                apple_music::Report::SignInWindow(open) => {
                    self.apple_music.window_open = open;
                    state_changed = true;
                }
                apple_music::Report::Confirming(confirming) => {
                    self.apple_music.confirming = confirming;
                    state_changed = true;
                }
                apple_music::Report::Answer(answer) => {
                    let _ = webview.post_media_json(&apple_music::answer_message(&answer), now);
                }
                apple_music::Report::Timing(timing) => log!("{}", timing.line()),
                apple_music::Report::Playback(playback) => {
                    let heard = playback.as_deref().map(|playback| play_log::Heard {
                        doing: play_log::doing(playback.loading, playback.playing),
                        track: playback.track.as_ref().map(|track| track.id.as_str()),
                        position: playback.position,
                    });
                    if let Some(line) = self.apple_music.log.heard(heard) {
                        log!("{line}");
                    }
                    let message = apple_music::playback_message(playback.as_deref());
                    let _ = webview.post_media_json(&message, now);
                    self.apple_music.playback = Some(message);
                }
            }
        }
        if state_changed {
            let signing_in = self.apple_music.signing_in();
            if status.apple_music_signing_in != signing_in {
                status.apple_music_signing_in = signing_in;
                (config.on_status)(status);
            }
            let message = apple_music::state_message(self.apple_music.state.as_ref(), signing_in);
            let _ = webview.post_media_json(&message, now);
        }
    }

    fn poll_music_player(&mut self, stage: &Stage, webview: &OffscreenWebView, players_closing: bool, now: Instant) {
        let Some(player) = &self.music_player else { return };
        if player.failed() || players_closing {
            log_close("player", players_closing);
            if let Some(line) = self.music_player_log.heard(None) {
                log!("{line}");
            }
            if let Some(failed) = self.music_player.take() {
                failed.close(stage);
            }
            self.music_player_playback = None;
            let _ = webview.post_media_json(&music_folder::playback_message(None), now);
            return;
        }
        for report in player.take_reports() {
            match report {
                music_folder::Report::Spectrum(bars) => {
                    let _ = webview.post_raw(&speakers::spectrum_message(&bars));
                }
                music_folder::Report::Playback(playback) => {
                    let heard = playback.as_deref().map(|playback| play_log::Heard {
                        doing: play_log::doing(playback.loading, playback.playing),
                        track: Some(playback.file.as_str()),
                        position: playback.position,
                    });
                    if let Some(line) = self.music_player_log.heard(heard) {
                        log!("{line}");
                    }
                    let message = music_folder::playback_message(playback.as_deref());
                    let _ = webview.post_media_json(&message, now);
                    self.music_player_playback = Some(message);
                }
            }
        }
    }

    fn poll_safari(&mut self, stage: &Stage, webview: &OffscreenWebView, players_closing: bool) {
        let Some(browser) = &mut self.safari else { return };
        for report in browser.take_reports(stage) {
            let message = report.message();
            match &report {
                safari::Report::Tab { tab, .. } => {
                    self.safari_tabs.insert(*tab, message.clone());
                }
                safari::Report::Closed { tab } | safari::Report::LetGo { tab } => {
                    self.safari_tabs.remove(tab);
                }
                safari::Report::Playing(playing) => self.safari_playing = *playing,
                _ => {}
            }
            let _ = webview.post_raw(&message);
        }
        if browser.failed() || players_closing {
            log_close("safari", players_closing);
            for tab in browser.live() {
                let _ = webview.post_raw(&safari::Report::LetGo { tab }.message());
            }
            if let Some(gone) = self.safari.take() {
                gone.close(stage);
            }
            self.safari_tabs.clear();
            if self.safari_playing {
                self.safari_playing = false;
                let _ = webview.post_raw(&safari::Report::Playing(false).message());
            }
        }
    }
}

fn replay_slot<P, S>(
    slot: &DomesticSlot<P, S>,
    state_msg: fn(Option<&S>, bool) -> String,
    webview: &OffscreenWebView,
    now: Instant,
) {
    if slot.is_running() {
        let message = state_msg(slot.state.as_ref(), slot.signing_in());
        let _ = webview.post_media_json(&message, now);
        if let Some(playback) = &slot.playback {
            let _ = webview.post_media_json(playback, now);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn teardown_slot<P, S>(
    slot: &mut DomesticSlot<P, S>,
    tag: &str,
    players_closing: bool,
    stage: &Stage,
    close: impl FnOnce(P, &Stage),
    clear_status: impl FnOnce(&mut Status),
    config: &mut Config,
    status: &mut Status,
    webview: &OffscreenWebView,
    empty_state_msg: String,
    empty_playback_msg: String,
    now: Instant,
) {
    log_close(tag, players_closing);
    if let Some(line) = slot.log.heard(None) {
        log!("{line}");
    }
    if let Some(failed) = slot.player.take() {
        close(failed, stage);
    }
    slot.state = None;
    slot.playback = None;
    slot.window_open = false;
    slot.confirming = false;
    clear_status(status);
    (config.on_status)(status);
    let _ = webview.post_media_json(&empty_state_msg, now);
    let _ = webview.post_media_json(&empty_playback_msg, now);
}

fn log_close(tag: &str, players_closing: bool) {
    if players_closing {
        log!("[{tag}] closed with the game");
    } else {
        log!("[{tag}] its browser failed: closed, the page opens it again");
    }
}

fn log_simple_playback(play_log: &mut PlayLog, info: Option<(&str, &str, f64)>) {
    let heard = info.map(|(status, title, position)| play_log::Heard {
        doing: if status == "playing" { play_log::Doing::Playing } else { play_log::Doing::Paused },
        track: Some(title),
        position,
    });
    if let Some(line) = play_log.heard(heard) {
        log!("{line}");
    }
}

fn youtube_heard(state: &youtube::State) -> play_log::Heard<'_> {
    let doing = match state.state {
        1 => play_log::Doing::Playing,
        3 | -1 => play_log::Doing::Loading,
        _ => play_log::Doing::Paused,
    };
    play_log::Heard { doing, track: state.video.as_deref(), position: state.time }
}
