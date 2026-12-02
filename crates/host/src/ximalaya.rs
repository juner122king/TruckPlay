//! Ximalaya (ximalaya.com) in a hidden WebView2.
//! Controlled by WestPlay's cabin UI (ui/src/cabin/apps/ximalaya).

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;
use windows::core::HSTRING;

use crate::signin::{self, Progress, SignInWindow};
use crate::speakers::{self, CabCache, Equalizer, Head, Speaker};
use crate::webview::{self, OffscreenWebView, Stage};

pub const HOME: &str = "https://www.ximalaya.com/";

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Command {
    Start,
    SignIn,
    SignOut,
    Play {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        track: Option<Track>,
        #[serde(default, rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<u32>,
    },
    Pause {
        #[serde(default, rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<u32>,
    },
    Speed {
        rate: f64,
    },
    Next,
    Previous,
    Seek {
        seconds: f64,
    },
    Volume {
        percent: f64,
    },
    Ask {
        id: u32,
        question: Question,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "ask", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Question {
    Search {
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    Home,
    Categories,
    Recommend,
    Category {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        category_id: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        category: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sort: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    Rank {
        cluster: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        category_code: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    AlbumDetail {
        album_id: String,
    },
    AlbumTracks {
        album_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        asc: Option<bool>,
    },
    HotSearch,
    UserProfile,
    MySection {
        section: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    RadioHome,
    RadioList {
        location_id: u32,
        location_type_id: u8,
        category_id: u32,
        page_num: u32,
    },
    RadioDetail {
        radio_id: u32,
    },
    RadioSchedule {
        radio_id: u32,
    },
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default)]
    pub duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub play_count: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_paid: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_free: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_authorized: Option<bool>,
    #[serde(default)]
    pub radio: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radio_id: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub play_count: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_paid: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vip_type: Option<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryInfo {
    pub id: u32,
    pub name: String,
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uid: Option<String>,
    pub nickname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_vip: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    pub duration: f64,
    pub position: f64,
    pub status: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_sample: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radio_id: Option<u32>,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub signed_in: bool,
    pub playing: bool,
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
    pub tracks: Option<Vec<Track>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub albums: Option<Vec<Album>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<Album>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rise_albums: Option<Vec<Album>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<CategoryInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hot_words: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<UserInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub need_login: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radio: Option<serde_json::Value>,
}

#[derive(Debug, PartialEq)]
pub enum Report {
    State(State),
    SignInWindow(bool),
    Playback(Option<Playback>),
    Answer(Answer),
    Spectrum(Vec<u8>),
}

pub struct Ximalaya {
    view: OffscreenWebView,
    sign_in: RefCell<Option<SignInWindow>>,
    pending: RefCell<Vec<Report>>,
    ready: Cell<bool>,
    commands: RefCell<Vec<String>>,
    hls_loaded: Rc<Cell<bool>>,
    hls_loading: Rc<Cell<bool>>,
    hls_needed: Cell<bool>,
    hls_queue: Rc<RefCell<Vec<String>>>,
    told: RefCell<CabCache>,
}

impl Ximalaya {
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
        view.log_as("ximalaya")?;
        view.show(false)?;
        stage.add(&view, false)?;
        // Inject `ximalaya_hls.js` (~380 KB) on-demand only when playing a live radio stream.
        view.add_startup_script(concat!(include_str!("cab_sound.js"), "\n", include_str!("ximalaya.js")))?;
        view.serve_blank_document(HOME)?;
        view.navigate(HOME)?;
        Ok(Self {
            view,
            sign_in: RefCell::new(None),
            pending: RefCell::new(Vec::new()),
            ready: Cell::new(false),
            commands: RefCell::new(Vec::new()),
            hls_loaded: Rc::new(Cell::new(false)),
            hls_loading: Rc::new(Cell::new(false)),
            hls_needed: Cell::new(false),
            hls_queue: Rc::new(RefCell::new(Vec::new())),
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

    fn reset_hls(&self) {
        self.hls_loaded.set(false);
        self.hls_loading.set(false);
        self.hls_needed.set(false);
        self.hls_queue.borrow_mut().clear();
    }

    fn ensure_hls_loaded(&self) {
        if self.hls_loaded.get() || self.hls_loading.get() {
            return;
        }
        self.hls_loading.set(true);
        let loaded = Rc::clone(&self.hls_loaded);
        let loading = Rc::clone(&self.hls_loading);
        let queue = Rc::clone(&self.hls_queue);
        let webview = self.view.webview().clone();
        if self
            .view
            .run_script(include_str!("ximalaya_hls.js"), move |_| {
                loaded.set(true);
                loading.set(false);
                for command in queue.borrow_mut().drain(..) {
                    // SAFETY: `webview` is a COM ref-counted `ICoreWebView2`; `HSTRING` lives through the call.
                    let _ = unsafe { webview.PostWebMessageAsJson(&HSTRING::from(&command)) };
                }
            })
            .is_err()
        {
            self.hls_loading.set(false);
        }
    }

    pub fn command(&self, command: &Command) {
        if matches!(command, Command::SignIn) {
            self.sign_in();
            return;
        }
        if matches!(command, Command::SignOut) {
            let _ = self.view.delete_cookies();
            self.ready.set(false);
            self.reset_hls();
            self.told.borrow_mut().reset();
            let _ = self.view.navigate(HOME);
            return;
        }
        if let Ok(json) = serde_json::to_string(command) {
            let needs_hls = matches!(command, Command::Play { track: Some(t), .. } if t.radio);
            if needs_hls && !self.hls_loaded.get() {
                self.hls_needed.set(true);
                self.hls_queue.borrow_mut().push(json);
                if self.ready.get() {
                    self.ensure_hls_loaded();
                }
                return;
            }
            self.send_or_queue(json);
        }
    }

    fn send_or_queue(&self, json: String) {
        if self.ready.get() {
            let _ = self.view.post_raw(&json);
        } else {
            self.commands.borrow_mut().push(json);
        }
    }

    pub fn sign_in(&self) {
        if self.sign_in.borrow().as_ref().is_some_and(|w| w.progress() == Progress::Signing) {
            if let Some(window) = self.sign_in.borrow().as_ref() {
                window.bring_forward();
            }
            return;
        }
        match SignInWindow::open(self.view.environment(), &signin::XIMALAYA) {
            Ok(window) => {
                *self.sign_in.borrow_mut() = Some(window);
                self.pending.borrow_mut().push(Report::SignInWindow(true));
            }
            Err(e) => {
                crate::log!("[ximalaya] sign-in window failed: {e}");
            }
        }
    }

    pub fn take_reports(&self) -> Vec<Report> {
        let mut reports = std::mem::take(&mut *self.pending.borrow_mut());

        let progress = self.sign_in.borrow().as_ref().map(SignInWindow::progress);
        if let Some(progress @ (Progress::SignedIn | Progress::Closed)) = progress {
            self.sign_in.borrow_mut().take();
            reports.push(Report::SignInWindow(false));
            if progress == Progress::SignedIn {
                self.ready.set(false);
                self.reset_hls();
                self.told.borrow_mut().reset();
                let _ = self.view.navigate(HOME);
            }
        }

        for message in self.view.take_page_messages() {
            if let Some(bars) = speakers::read_spectrum(&message) {
                reports.push(Report::Spectrum(bars));
                continue;
            }
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&message) {
                let msg_type = value.get("type").and_then(|t| t.as_str()).unwrap_or("");
                match msg_type {
                    "ready" => {
                        self.ready.set(true);
                        for command in self.commands.borrow_mut().drain(..) {
                            let _ = self.view.post_raw(&command);
                        }
                        if self.hls_needed.get() && !self.hls_loaded.get() {
                            self.ensure_hls_loaded();
                        }
                    }
                    "spectrum" => {
                        if let Some(bars) =
                            value.get("bars").and_then(|v| serde_json::from_value::<Vec<u8>>(v.clone()).ok())
                        {
                            reports.push(Report::Spectrum(bars));
                        }
                    }
                    "state" => {
                        if let Some(state_val) = value.get("state") {
                            if let Ok(s) = serde_json::from_value::<State>(state_val.clone()) {
                                reports.push(Report::State(s));
                            }
                        }
                    }
                    "playback" => {
                        let pb = value.get("playback").and_then(|p| serde_json::from_value::<Playback>(p.clone()).ok());
                        reports.push(Report::Playback(pb));
                    }
                    "answer" => {
                        if let Some(ans_val) = value.get("answer") {
                            if let Ok(a) = serde_json::from_value::<Answer>(ans_val.clone()) {
                                reports.push(Report::Answer(a));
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
            self.send_or_queue(message);
        }
        Ok(())
    }
}

pub fn state_message(state: Option<&State>, signing_in: bool) -> String {
    let signed_in = state.map(|s| s.signed_in);
    let playing = state.map(|s| s.playing);
    serde_json::json!({
        "type": "ximalaya",
        "signedIn": signed_in,
        "playing": playing,
        "signingIn": signing_in,
    })
    .to_string()
}

pub fn playback_message(playback: Option<&Playback>) -> String {
    serde_json::json!({
        "type": "ximalayaPlayback",
        "playback": playback,
    })
    .to_string()
}

pub fn answer_message(answer: &Answer) -> String {
    let mut map = match serde_json::to_value(answer) {
        Ok(serde_json::Value::Object(map)) => map,
        _ => serde_json::Map::new(),
    };
    map.insert("type".to_string(), serde_json::Value::String("ximalayaAnswer".to_string()));
    serde_json::Value::Object(map).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radio_commands_use_camel_case_and_keep_the_target() {
        let command = Command::Play {
            track: Some(Track {
                id: "radio-1011".into(),
                title: "Music".into(),
                artist: "Station".into(),
                radio: true,
                radio_id: Some(1011),
                ..Default::default()
            }),
            request_id: Some(42),
        };
        let json = serde_json::to_value(command).unwrap();
        assert_eq!(json["action"], "play");
        assert_eq!(json["requestId"], 42);
        assert_eq!(json["track"]["radioId"], 1011);
        let ask = serde_json::to_value(Question::RadioList {
            location_id: 310000,
            location_type_id: 0,
            category_id: 14,
            page_num: 2,
        })
        .unwrap();
        assert_eq!(
            ask,
            serde_json::json!({ "ask": "radioList", "locationId": 310000, "locationTypeId": 0, "categoryId": 14, "pageNum": 2 })
        );
    }

    #[test]
    #[ignore = "uses network and isolated WebView2 live audio"]
    fn live_radio_plays_in_webview2() {
        use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap() };
        let profile = std::env::temp_dir().join(format!("westplay-radio-probe-{}", std::process::id()));
        let stage = Stage::new(1280, 720).unwrap();
        let player = Ximalaya::start(&stage, 1280, 720, &profile).unwrap();
        fn wait(player: &Ximalaya, seconds: u64, mut condition: impl FnMut(&Report) -> bool) -> bool {
            let until = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
            while std::time::Instant::now() < until {
                crate::pump_messages();
                for report in player.take_reports() {
                    println!("{report:?}");
                    if condition(&report) {
                        return true;
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            false
        }
        // The first command deliberately precedes readiness: it must survive a cold host start.
        for (index, id) in [1011, 1789, 93].into_iter().enumerate() {
            let request = index as u32 + 1;
            player.command(&Command::Play {
                request_id: Some(request),
                track: Some(Track {
                    id: format!("radio-{id}"),
                    title: "Live probe".into(),
                    artist: "Radio".into(),
                    radio: true,
                    radio_id: Some(id),
                    ..Default::default()
                }),
            });
            assert!(wait(&player, 45, |report| matches!(report, Report::Playback(Some(p)) if p.request_id == Some(request) && p.status == "playing" && p.radio_id == Some(id))), "station {id} did not start: {}", player.view.evaluate("({url: location.href, ready: document.readyState, audio: [...document.querySelectorAll('audio')].map(a=>({src:a.currentSrc, paused:a.paused, state:a.readyState,error:a.error?.message}))})").unwrap());
            let audio: serde_json::Value = serde_json::from_str(&player.view.evaluate("({count: document.querySelectorAll('#wp-ximalaya-audio').length, rate:document.getElementById('wp-ximalaya-audio').playbackRate})").unwrap()).unwrap();
            assert_eq!(audio["count"], 1);
            assert_eq!(audio["rate"], 1);
        }
        player.command(&Command::Pause { request_id: Some(4) });
        assert!(wait(
            &player,
            3,
            |report| matches!(report, Report::Playback(Some(p)) if p.request_id == Some(4) && p.status == "paused")
        ));
        assert!(!wait(&player, 6, |report| matches!(report, Report::Playback(Some(p)) if p.status == "playing")));
        player.close(&stage);
    }

    #[test]
    fn old_playback_reports_default_to_vod() {
        let old: Playback = serde_json::from_value(serde_json::json!({ "title": "Episode", "artist": "Reader", "duration": 10, "position": 2, "status": "playing" })).unwrap();
        assert_eq!(old.owner, "");
        assert!(!old.is_live);
        assert_eq!(old.radio_id, None);
    }

    #[test]
    fn new_ximalaya_questions_serialize_camel_case() {
        let cat = serde_json::to_value(Question::Category {
            category_id: Some(12),
            category: None,
            sort: Some(1),
            page: Some(2),
        })
        .unwrap();
        assert_eq!(cat, serde_json::json!({ "ask": "category", "categoryId": 12, "sort": 1, "page": 2 }));

        let tracks = serde_json::to_value(Question::AlbumTracks {
            album_id: "70299661".into(),
            page: Some(3),
            asc: Some(false),
        })
        .unwrap();
        assert_eq!(tracks, serde_json::json!({ "ask": "albumTracks", "albumId": "70299661", "page": 3, "asc": false }));

        let rank = serde_json::to_value(Question::Rank {
            cluster: "rise".into(),
            category_code: Some("xiangsheng".into()),
            page: Some(1),
        })
        .unwrap();
        assert_eq!(
            rank,
            serde_json::json!({ "ask": "rank", "cluster": "rise", "categoryCode": "xiangsheng", "page": 1 })
        );

        let my_sec = serde_json::to_value(Question::MySection { section: "subscribed".into(), page: Some(2) }).unwrap();
        assert_eq!(my_sec, serde_json::json!({ "ask": "mySection", "section": "subscribed", "page": 2 }));
    }
}
