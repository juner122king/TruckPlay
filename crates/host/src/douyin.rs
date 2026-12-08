//! Douyin (douyin.com) in a hidden WebView2.
//! Controlled by WestPlay's cabin UI (ui/src/cabin/apps/douyin).

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;

use crate::signin::{self, Progress, SignInWindow};
use crate::speakers::{self, CabCache, Equalizer, Head, Speaker};
use crate::webview::{self, OffscreenWebView, PageSize, Stage};

pub const HOME: &str = "https://www.douyin.com/?recommend=1";
pub const COOKIE_URL: &str = "https://www.douyin.com/";

fn de_f64_lenient<'de, D>(deserializer: D) -> Result<f64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct Visitor;
    impl<'de> serde::de::Visitor<'de> for Visitor {
        type Value = f64;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a number or null")
        }
        fn visit_none<E>(self) -> Result<f64, E> {
            Ok(0.0)
        }
        fn visit_unit<E>(self) -> Result<f64, E> {
            Ok(0.0)
        }
        fn visit_i64<E>(self, v: i64) -> Result<f64, E> {
            Ok(if v > 0 { v as f64 } else { 0.0 })
        }
        fn visit_u64<E>(self, v: u64) -> Result<f64, E> {
            Ok(v as f64)
        }
        fn visit_f64<E>(self, v: f64) -> Result<f64, E> {
            Ok(if v.is_finite() && v >= 0.0 { v } else { 0.0 })
        }
    }
    deserializer.deserialize_any(Visitor)
}

fn de_opt_u64_lenient<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct Visitor;
    impl<'de> serde::de::Visitor<'de> for Visitor {
        type Value = Option<u64>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("an optional non-negative number")
        }
        fn visit_none<E>(self) -> Result<Option<u64>, E> {
            Ok(None)
        }
        fn visit_unit<E>(self) -> Result<Option<u64>, E> {
            Ok(None)
        }
        fn visit_some<D2>(self, deserializer: D2) -> Result<Option<u64>, D2::Error>
        where
            D2: serde::Deserializer<'de>,
        {
            deserializer.deserialize_any(self)
        }
        fn visit_i64<E>(self, v: i64) -> Result<Option<u64>, E> {
            Ok(if v >= 0 { Some(v as u64) } else { None })
        }
        fn visit_u64<E>(self, v: u64) -> Result<Option<u64>, E> {
            Ok(Some(v))
        }
        fn visit_f64<E>(self, v: f64) -> Result<Option<u64>, E> {
            Ok(if v.is_finite() && v >= 0.0 { Some(v.round() as u64) } else { None })
        }
    }
    deserializer.deserialize_any(Visitor)
}

fn de_opt_u32_lenient<'de, D>(deserializer: D) -> Result<Option<u32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(de_opt_u64_lenient(deserializer)?.and_then(|v| u32::try_from(v).ok()))
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    Start {
        #[serde(default, alias = "auto_play")]
        auto_play: bool,
    },
    SignIn,
    SignOut,
    Play {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        video: Option<Video>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        index: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<String>,
        #[serde(default, alias = "queue_ids", skip_serializing_if = "Option::is_none")]
        queue_ids: Option<Vec<String>>,
    },
    Pause,
    Toggle,
    Next,
    Previous,
    Seek {
        seconds: f64,
    },
    Volume {
        percent: f64,
    },
    Mute {
        muted: bool,
    },
    Rate {
        rate: f64,
    },
    AutoScroll {
        on: bool,
    },
    Channel {
        channel: String,
    },
    Refresh {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        channel: Option<String>,
    },
    Like {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Collect {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Show {
        x: f32,
        y: f32,
        width: u32,
        height: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        crop: bool,
    },
    Crop {
        on: bool,
    },
    Hide,
    Ask {
        id: u32,
        question: Question,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "ask", rename_all = "camelCase")]
pub enum Question {
    Feed {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        channel: Option<String>,
    },
    Search {
        query: String,
    },
    Profile,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default, deserialize_with = "de_f64_lenient")]
    pub duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub liked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collected: Option<bool>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient", skip_serializing_if = "Option::is_none")]
    pub likes: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient", skip_serializing_if = "Option::is_none")]
    pub comments: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient", skip_serializing_if = "Option::is_none")]
    pub collects: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient", skip_serializing_if = "Option::is_none")]
    pub shares: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music: Option<String>,
    #[serde(default, deserialize_with = "de_opt_u32_lenient", skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, deserialize_with = "de_opt_u32_lenient", skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_live: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default, deserialize_with = "de_f64_lenient")]
    pub duration: f64,
    #[serde(default, deserialize_with = "de_f64_lenient")]
    pub position: f64,
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub liked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collected: Option<bool>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient", skip_serializing_if = "Option::is_none")]
    pub likes: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient", skip_serializing_if = "Option::is_none")]
    pub comments: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_scroll: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buffering: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_ready: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_vertical: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub signed_in: bool,
    pub playing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub id: u32,
    #[serde(default)]
    pub failed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub videos: Option<Vec<Video>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum Report {
    State(State),
    SignInWindow(bool),
    Playback(Option<Playback>),
    Answer(Answer),
    Spectrum(Vec<u8>),
}

/// Commands queued until the Douyin page script reports `{"ready":true}` (messages posted before
/// initial navigation finishes are dropped by WebView2). Also replays preferences and pending
/// cold-start autoplay if Douyin redirects/reloads before playback starts.
const MAX_UNANSWERED_ASKS: usize = 16;

#[derive(Default)]
struct Outbox {
    ready: bool,
    held: Vec<String>,
    auto_play: bool,
    crop: Option<String>,
    volume: Option<String>,
    mute: Option<String>,
    rate: Option<String>,
    auto_scroll: Option<String>,
    unanswered_asks: Vec<(u32, String)>,
}

impl Outbox {
    fn send(&mut self, command: &Command) -> Option<String> {
        let message = serde_json::to_string(command).ok()?;
        match command {
            Command::Start { auto_play } => {
                if *auto_play {
                    self.auto_play = true;
                }
            }
            Command::Play { .. } | Command::Next | Command::Previous => {
                self.auto_play = true;
            }
            Command::Pause | Command::SignOut => {
                self.auto_play = false;
            }
            Command::Crop { .. } => self.crop = Some(message.clone()),
            Command::Volume { .. } => self.volume = Some(message.clone()),
            Command::Mute { .. } => self.mute = Some(message.clone()),
            Command::Rate { .. } => self.rate = Some(message.clone()),
            Command::AutoScroll { .. } => self.auto_scroll = Some(message.clone()),
            Command::Ask { id, .. } if *id != 0 => {
                self.unanswered_asks.retain(|(existing, _)| existing != id);
                self.unanswered_asks.push((*id, message.clone()));
                if self.unanswered_asks.len() > MAX_UNANSWERED_ASKS {
                    let excess = self.unanswered_asks.len() - MAX_UNANSWERED_ASKS;
                    self.unanswered_asks.drain(..excess);
                }
            }
            _ => {}
        }
        if self.ready {
            Some(message)
        } else {
            self.held.push(message);
            None
        }
    }

    fn answered(&mut self, id: u32) {
        if id != 0 {
            self.unanswered_asks.retain(|(existing, _)| *existing != id);
        }
    }

    fn ready(&mut self) -> Vec<String> {
        if std::mem::replace(&mut self.ready, true) {
            let mut replay: Vec<String> = [&self.crop, &self.volume, &self.mute, &self.rate, &self.auto_scroll]
                .into_iter()
                .flatten()
                .cloned()
                .collect();
            if self.auto_play
                && let Ok(start) = serde_json::to_string(&Command::Start { auto_play: true })
            {
                replay.push(start);
            }
            for (_, ask) in &self.unanswered_asks {
                replay.push(ask.clone());
            }
            replay
        } else {
            std::mem::take(&mut self.held)
        }
    }

    fn reset_navigation(&mut self, keep_auto_play: bool) {
        self.ready = false;
        self.held.clear();
        self.unanswered_asks.clear();
        if !keep_auto_play {
            self.auto_play = false;
        }
    }
}

pub struct Douyin {
    view: OffscreenWebView,
    frame: PageSize,
    sign_in: RefCell<Option<SignInWindow>>,
    pending: Rc<RefCell<Vec<Report>>>,
    outbox: RefCell<Outbox>,
    checked_initial_cookie: Cell<bool>,
    cookie_signed_in: Rc<Cell<bool>>,
    told: RefCell<CabCache>,
}

impl Douyin {
    #[allow(dead_code)]
    pub fn start(stage: &Stage, width: u32, height: u32, user_data: &Path) -> Result<Self, webview::Error> {
        Self::from_view(stage, OffscreenWebView::new(stage, width, height, user_data)?)
    }

    pub fn start_in_environment(
        stage: &Stage,
        width: u32,
        height: u32,
        environment: ICoreWebView2Environment,
    ) -> Result<Self, webview::Error> {
        Self::from_view(stage, OffscreenWebView::in_environment(stage, width, height, environment)?)
    }

    fn from_view(stage: &Stage, view: OffscreenWebView) -> Result<Self, webview::Error> {
        view.log_as("douyin")?;
        view.show(false)?;
        stage.add(&view, false)?;
        view.add_startup_script(concat!(include_str!("cab_sound.js"), "\n", include_str!("douyin.js")))?;
        view.navigate(HOME)?;
        let frame = stage.page_size();
        Ok(Self {
            view,
            frame,
            sign_in: RefCell::new(None),
            pending: Rc::new(RefCell::new(Vec::new())),
            outbox: RefCell::new(Outbox::default()),
            checked_initial_cookie: Cell::new(false),
            cookie_signed_in: Rc::new(Cell::new(false)),
            told: RefCell::default(),
        })
    }

    pub fn view(&self) -> &OffscreenWebView {
        &self.view
    }

    pub fn failed(&self) -> bool {
        self.view.take_failure().is_some()
    }

    pub fn close(self, stage: &Stage) {
        let _ = stage.remove(&self.view);
    }

    pub fn command(&self, command: &Command) -> windows::core::Result<()> {
        match command {
            Command::Show { x, y, width, height, crop } => {
                let _ = self.pass(&Command::Crop { on: *crop });
                let page = self.frame.get();
                let (x, y, width, height) = crate::youtube::within(page, *x, *y, *width, *height);
                crate::log!("[douyin] show: {x}, {y}, {width}x{height}, crop={crop}");
                if width * 2 < page.0 {
                    self.view.fit(page, x, y, width, height)?;
                } else {
                    self.view.place(x, y, width, height)?;
                }
                self.view.show(true)
            }
            Command::Hide => {
                crate::log!("[douyin] hide");
                self.view.show(false)
            }
            Command::SignIn => {
                self.sign_in();
                Ok(())
            }
            Command::SignOut => {
                let _ = self.view.delete_cookies();
                self.cookie_signed_in.set(false);
                self.told.borrow_mut().reset();
                self.outbox.borrow_mut().reset_navigation(false);
                let _ = self.view.navigate(HOME);
                self.pending.borrow_mut().push(Report::State(State {
                    signed_in: false,
                    playing: false,
                    nickname: None,
                    avatar: None,
                }));
                Ok(())
            }
            other => self.pass(other),
        }
    }

    fn pass(&self, command: &Command) -> windows::core::Result<()> {
        if let Some(json) = self.outbox.borrow_mut().send(command) {
            self.view.post_raw(&json)?;
        }
        Ok(())
    }

    pub fn sign_in(&self) {
        if self.sign_in.borrow().as_ref().is_some_and(|w| w.progress() == Progress::Signing) {
            if let Some(window) = self.sign_in.borrow().as_ref() {
                window.bring_forward();
            }
            return;
        }
        match SignInWindow::open(self.view.environment(), &signin::DOUYIN) {
            Ok(window) => {
                *self.sign_in.borrow_mut() = Some(window);
                self.pending.borrow_mut().push(Report::SignInWindow(true));
            }
            Err(e) => {
                crate::log!("[douyin] sign-in window failed: {e}");
            }
        }
    }

    pub fn take_reports(&self) -> Vec<Report> {
        let mut reports = std::mem::take(&mut *self.pending.borrow_mut());

        if !self.checked_initial_cookie.get() {
            self.checked_initial_cookie.set(true);
            let pending = Rc::clone(&self.pending);
            let cookie = Rc::clone(&self.cookie_signed_in);
            self.view.check_cookie(COOKIE_URL, &["sessionid", "sessionid_ss", "sid_tt"], move |signed_in| {
                cookie.set(signed_in);
                if signed_in {
                    pending.borrow_mut().push(Report::State(State {
                        signed_in: true,
                        playing: false,
                        nickname: None,
                        avatar: None,
                    }));
                }
            });
        }

        let progress = self.sign_in.borrow().as_ref().map(SignInWindow::progress);
        if let Some(p @ (Progress::SignedIn | Progress::Closed)) = progress {
            self.sign_in.borrow_mut().take();
            reports.push(Report::SignInWindow(false));
            self.told.borrow_mut().reset();
            self.outbox.borrow_mut().reset_navigation(false);
            let _ = self.view.navigate(HOME);
            if p == Progress::SignedIn {
                self.cookie_signed_in.set(true);
                reports.push(Report::State(State { signed_in: true, playing: false, nickname: None, avatar: None }));
            } else {
                let pending = Rc::clone(&self.pending);
                let cookie = Rc::clone(&self.cookie_signed_in);
                self.view.check_cookie(COOKIE_URL, &["sessionid", "sessionid_ss", "sid_tt"], move |signed_in| {
                    cookie.set(signed_in);
                    pending.borrow_mut().push(Report::State(State {
                        signed_in,
                        playing: false,
                        nickname: None,
                        avatar: None,
                    }));
                });
            }
        }

        for message in self.view.take_page_messages() {
            if let Some(bars) = speakers::read_spectrum(&message) {
                reports.push(Report::Spectrum(bars));
                continue;
            }
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&message) {
                if value.get("ready").and_then(serde_json::Value::as_bool) == Some(true) {
                    self.told.borrow_mut().reset();
                    for queued in self.outbox.borrow_mut().ready() {
                        let _ = self.view.post_raw(&queued);
                    }
                    continue;
                }
                let msg_type = value.get("type").and_then(|t| t.as_str()).unwrap_or("");
                match msg_type {
                    "diag" => {
                        if let Some(text) = value.get("text").and_then(|t| t.as_str()) {
                            crate::log!("[douyin] diag: {text}");
                        }
                    }
                    "state" => {
                        if let Some(state_val) = value.get("state") {
                            match serde_json::from_value::<State>(state_val.clone()) {
                                Ok(mut s) => {
                                    if s.signed_in {
                                        self.cookie_signed_in.set(true);
                                    } else if self.cookie_signed_in.get() {
                                        s.signed_in = true;
                                    }
                                    reports.push(Report::State(s));
                                }
                                Err(e) => crate::log!("[douyin] state decode error: {e}"),
                            }
                        }
                    }
                    "playback" => {
                        if let Some(pb_val) = value.get("playback") {
                            if pb_val.is_null() {
                                reports.push(Report::Playback(None));
                            } else {
                                match serde_json::from_value::<Playback>(pb_val.clone()) {
                                    Ok(pb) => reports.push(Report::Playback(Some(pb))),
                                    Err(e) => crate::log!("[douyin] playback decode error: {e}"),
                                }
                            }
                        }
                    }
                    "answer" => {
                        if let Some(ans_val) = value.get("answer") {
                            match serde_json::from_value::<Answer>(ans_val.clone()) {
                                Ok(a) => {
                                    self.outbox.borrow_mut().answered(a.id);
                                    reports.push(Report::Answer(a));
                                }
                                Err(e) => crate::log!("[douyin] answer decode error: {e}"),
                            }
                        }
                    }
                    _ => {}
                }
            }
        }

        reports
    }

    pub fn cab(
        &self,
        speakers: Option<&[Speaker]>,
        head: Head,
        outside: bool,
        distance: f32,
        equalizer: Equalizer,
        spectrum: bool,
    ) -> windows::core::Result<()> {
        if let Some(message) =
            self.told.borrow_mut().message_if_changed(speakers, head, outside, distance, equalizer, spectrum)
        {
            self.view.post_raw(&message)?;
        }
        Ok(())
    }
}

pub fn state_message(state: Option<&State>, signing_in: bool) -> String {
    let signed_in = state.map(|s| s.signed_in);
    let playing = state.map(|s| s.playing);
    let nickname = state.and_then(|s| s.nickname.as_deref());
    let avatar = state.and_then(|s| s.avatar.as_deref());
    serde_json::json!({
        "type": "douyin",
        "signedIn": signed_in,
        "playing": playing,
        "signingIn": signing_in,
        "nickname": nickname,
        "avatar": avatar,
    })
    .to_string()
}

pub fn playback_message(playback: Option<&Playback>) -> String {
    serde_json::json!({
        "type": "douyinPlayback",
        "playback": playback,
    })
    .to_string()
}

pub fn answer_message(answer: &Answer) -> String {
    serde_json::json!({
        "type": "douyinAnswer",
        "id": answer.id,
        "failed": answer.failed,
        "error": answer.error,
        "videos": answer.videos,
        "channel": answer.channel,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_extended_commands() {
        let cmds = [
            Command::Start { auto_play: true },
            Command::Start { auto_play: false },
            Command::Play {
                video: None,
                index: Some(2),
                source: Some("search".into()),
                queue_ids: Some(vec!["7400001".into(), "7400002".into()]),
            },
            Command::Channel { channel: "jingxuan".into() },
            Command::Rate { rate: 1.5 },
            Command::Mute { muted: true },
            Command::AutoScroll { on: false },
            Command::Collect { id: Some("7400001".into()) },
            Command::Refresh { channel: Some("music".into()) },
            Command::Refresh { channel: None },
            Command::Ask { id: 7, question: Question::Feed { channel: Some("car".into()) } },
        ];
        for cmd in cmds {
            let json = serde_json::to_string(&cmd).unwrap();
            let back: Command = serde_json::from_str(&json).unwrap();
            assert_eq!(back, cmd);
        }
        // Verify cabin UI camelCase payloads deserialize & serialize with camelCase field names.
        let ui_start: Command = serde_json::from_str(r#"{"action":"start","autoPlay":true}"#).unwrap();
        assert_eq!(ui_start, Command::Start { auto_play: true });
        let start_val: serde_json::Value = serde_json::from_str(&serde_json::to_string(&ui_start).unwrap()).unwrap();
        assert_eq!(start_val["autoPlay"], true);
        assert!(start_val.get("auto_play").is_none());

        let ui_play: Command =
            serde_json::from_str(r#"{"action":"play","source":"recommend","queueIds":["7400001","7400002"]}"#).unwrap();
        assert_eq!(
            ui_play,
            Command::Play {
                video: None,
                index: None,
                source: Some("recommend".into()),
                queue_ids: Some(vec!["7400001".into(), "7400002".into()]),
            }
        );
        let play_val: serde_json::Value = serde_json::from_str(&serde_json::to_string(&ui_play).unwrap()).unwrap();
        assert_eq!(play_val["queueIds"], serde_json::json!(["7400001", "7400002"]));
        assert!(play_val.get("queue_ids").is_none());

        // Verify legacy payloads without optional fields still deserialize cleanly.
        let legacy_start: Command = serde_json::from_str(r#"{"action":"start"}"#).unwrap();
        assert_eq!(legacy_start, Command::Start { auto_play: false });
        let legacy_refresh: Command = serde_json::from_str(r#"{"action":"refresh"}"#).unwrap();
        assert_eq!(legacy_refresh, Command::Refresh { channel: None });
    }

    #[test]
    fn deserializes_lenient_video_and_playback_numbers() {
        let ans_json = serde_json::json!({
            "id": 0,
            "channel": "recommend",
            "videos": [{
                "id": "7400001",
                "title": "Test",
                "author": "Driver",
                "duration": 94.5,
                "likes": -1,
                "comments": 12.0,
                "width": 720.0,
                "height": 1280
            }]
        });
        let ans: Answer = serde_json::from_value(ans_json).unwrap();
        let v = &ans.videos.unwrap()[0];
        assert_eq!(v.likes, None);
        assert_eq!(v.comments, Some(12));
        assert_eq!(v.width, Some(720));
        assert_eq!(v.height, Some(1280));
    }

    #[test]
    fn serializes_state_with_profile() {
        let state = State {
            signed_in: true,
            playing: true,
            nickname: Some("老张重卡".into()),
            avatar: Some("https://example.com/a.jpg".into()),
        };
        let msg: serde_json::Value = serde_json::from_str(&state_message(Some(&state), false)).unwrap();
        assert_eq!(msg["type"], "douyin");
        assert_eq!(msg["signedIn"], true);
        assert_eq!(msg["playing"], true);
        assert_eq!(msg["nickname"], "老张重卡");
        assert_eq!(msg["avatar"], "https://example.com/a.jpg");
    }

    #[test]
    fn outbox_holds_cold_start_commands_until_ready_and_replays_autoplay_on_reload() {
        let mut outbox = Outbox::default();
        assert_eq!(outbox.send(&Command::Start { auto_play: true }), None);
        assert_eq!(outbox.send(&Command::Rate { rate: 1.25 }), None);
        assert_eq!(outbox.send(&Command::Volume { percent: 80.0 }), None);

        let first_flush = outbox.ready();
        assert_eq!(first_flush.len(), 3);
        assert_eq!(serde_json::from_str::<Command>(&first_flush[0]).unwrap(), Command::Start { auto_play: true });
        assert_eq!(serde_json::from_str::<Command>(&first_flush[1]).unwrap(), Command::Rate { rate: 1.25 });

        // After ready, commands pass straight through, and unanswered Ask commands replay on redirect.
        assert!(outbox.send(&Command::Mute { muted: false }).is_some());
        let feed_ask = Command::Ask { id: 11, question: Question::Feed { channel: Some("recommend".into()) } };
        assert!(outbox.send(&feed_ask).is_some());

        // If the page redirects/reloads while autoplay & ask are pending, ready() replays prefs + Start + Ask.
        let second_flush = outbox.ready();
        let decoded: Vec<Command> = second_flush.iter().map(|s| serde_json::from_str(s).unwrap()).collect();
        assert!(decoded.contains(&Command::Start { auto_play: true }));
        assert!(decoded.contains(&Command::Rate { rate: 1.25 }));
        assert!(decoded.contains(&feed_ask));

        // Once answered, the Ask is no longer replayed on subsequent reloads.
        outbox.answered(11);
        let after_answer: Vec<Command> = outbox.ready().iter().map(|s| serde_json::from_str(s).unwrap()).collect();
        assert!(!after_answer.contains(&feed_ask));

        // After explicit Pause, a reload no longer replays autoplay.
        assert!(outbox.send(&Command::Pause).is_some());
        let after_pause: Vec<Command> = outbox.ready().iter().map(|s| serde_json::from_str(s).unwrap()).collect();
        assert!(!after_pause.contains(&Command::Start { auto_play: true }));
    }
}
