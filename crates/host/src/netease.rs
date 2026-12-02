//! NetEase Cloud Music (music.163.com) in a hidden WebView2.
//! Controlled by WestPlay's cabin UI (ui/src/cabin/apps/netease).

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;

use crate::signin::{self, Progress, SignInWindow};
use crate::speakers::{self, Equalizer, Head, Speaker};
use crate::webview::{self, OffscreenWebView, Stage};

pub const HOME: &str = "https://music.163.com/";

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    Start,
    SignIn,
    SignOut,
    Play {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        track: Option<Track>,
    },
    Pause,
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
    Search { query: String },
    Recommend,
    Top,
    Chart { id: String },
    UserPlaylists,
    PlaylistTracks { playlist_id: String },
    UserRadios,
    RadioPrograms { radio_id: String },
    UserArtists,
    ArtistSongs { artist_id: String },
    Lyrics { id: String },
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_img_url: Option<String>,
    #[serde(default)]
    pub track_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub play_count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscribed: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Radio {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pic_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dj_name: Option<String>,
    #[serde(default)]
    pub program_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub_count: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artist {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pic_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_size: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_size: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default)]
    pub duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fee: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playable: Option<bool>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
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
    pub avatar_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vip_type: Option<u32>,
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
    pub songs: Option<Vec<Track>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playlists: Option<Vec<Playlist>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radios: Option<Vec<Radio>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artists: Option<Vec<Artist>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lyric: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum Report {
    State(State),
    SignInWindow(bool),
    Playback(Option<Playback>),
    Answer(Answer),
    Spectrum(Vec<u8>),
}

pub struct Netease {
    view: OffscreenWebView,
    sign_in: RefCell<Option<SignInWindow>>,
    pending: Rc<RefCell<Vec<Report>>>,
    checked_initial_cookie: Cell<bool>,
}

impl Netease {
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
        view.log_as("netease")?;
        view.show(false)?;
        stage.add(&view, false)?;
        view.add_startup_script(concat!(include_str!("cab_sound.js"), "\n", include_str!("netease.js")))?;
        view.serve_blank_document(HOME)?;
        view.navigate(HOME)?;
        Ok(Self {
            view,
            sign_in: RefCell::new(None),
            pending: Rc::new(RefCell::new(Vec::new())),
            checked_initial_cookie: Cell::new(false),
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

    pub fn command(&self, command: &Command) {
        if matches!(command, Command::SignIn) {
            self.sign_in();
            return;
        }
        if matches!(command, Command::SignOut) {
            let _ = self.view.delete_cookies();
            let _ = self.view.navigate(HOME);
            self.pending.borrow_mut().push(Report::State(State {
                signed_in: false,
                playing: false,
                ..Default::default()
            }));
            return;
        }
        if let Ok(json) = serde_json::to_string(command) {
            let _ = self.view.post_raw(&json);
        }
    }

    pub fn sign_in(&self) {
        if self.sign_in.borrow().as_ref().is_some_and(|w| w.progress() == Progress::Signing) {
            if let Some(window) = self.sign_in.borrow().as_ref() {
                window.bring_forward();
            }
            return;
        }
        match SignInWindow::open(self.view.environment(), &signin::NETEASE) {
            Ok(window) => {
                *self.sign_in.borrow_mut() = Some(window);
                self.pending.borrow_mut().push(Report::SignInWindow(true));
            }
            Err(e) => {
                crate::log!("[netease] sign-in window failed: {e}");
            }
        }
    }

    pub fn take_reports(&self) -> Vec<Report> {
        let mut reports = std::mem::take(&mut *self.pending.borrow_mut());

        if !self.checked_initial_cookie.get() {
            self.checked_initial_cookie.set(true);
            let pending = Rc::clone(&self.pending);
            self.view.check_cookie(HOME, &["MUSIC_U"], move |signed_in| {
                if signed_in {
                    pending.borrow_mut().push(Report::State(State {
                        signed_in: true,
                        playing: false,
                        ..Default::default()
                    }));
                }
            });
        }

        let progress = self.sign_in.borrow().as_ref().map(SignInWindow::progress);
        if let Some(p @ (Progress::SignedIn | Progress::Closed)) = progress {
            self.sign_in.borrow_mut().take();
            reports.push(Report::SignInWindow(false));
            let _ = self.view.navigate(HOME);
            if p == Progress::SignedIn {
                reports.push(Report::State(State { signed_in: true, playing: false, ..Default::default() }));
            } else {
                let pending = Rc::clone(&self.pending);
                self.view.check_cookie(HOME, &["MUSIC_U"], move |signed_in| {
                    pending.borrow_mut().push(Report::State(State { signed_in, playing: false, ..Default::default() }));
                });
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
        _speakers: Option<&[Speaker]>,
        _head: Head,
        _outside: bool,
        _distance: f32,
        _equalizer: Equalizer,
        _spectrum: bool,
    ) -> windows::core::Result<()> {
        // `netease.js` does not handle `action === "cab"` messages; avoid serializing/posting wasted IPC.
        Ok(())
    }
}

pub fn state_message(state: Option<&State>, signing_in: bool) -> String {
    let signed_in = state.map(|s| s.signed_in);
    let playing = state.map(|s| s.playing);
    let nickname = state.and_then(|s| s.nickname.as_deref());
    let avatar_url = state.and_then(|s| s.avatar_url.as_deref());
    let vip_type = state.and_then(|s| s.vip_type);
    serde_json::json!({
        "type": "netease",
        "signedIn": signed_in,
        "playing": playing,
        "signingIn": signing_in,
        "nickname": nickname,
        "avatarUrl": avatar_url,
        "vipType": vip_type,
    })
    .to_string()
}

pub fn playback_message(playback: Option<&Playback>) -> String {
    serde_json::json!({
        "type": "neteasePlayback",
        "playback": playback,
    })
    .to_string()
}

pub fn answer_message(answer: &Answer) -> String {
    serde_json::json!({
        "type": "neteaseAnswer",
        "id": answer.id,
        "failed": answer.failed,
        "error": answer.error,
        "songs": answer.songs,
        "playlists": answer.playlists,
        "radios": answer.radios,
        "artists": answer.artists,
        "lyric": answer.lyric,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_tracks_question_uses_camel_case_playlist_id() {
        let incoming = r#"{"action":"ask","id":20,"question":{"ask":"playlistTracks","playlistId":"987654321"}}"#;
        let cmd: Command = serde_json::from_str(incoming).expect("deserialize playlistTracks command");
        assert_eq!(
            cmd,
            Command::Ask { id: 20, question: Question::PlaylistTracks { playlist_id: "987654321".to_owned() } }
        );

        let outgoing = serde_json::to_value(&cmd).expect("serialize command");
        assert_eq!(outgoing["question"]["ask"], "playlistTracks");
        assert_eq!(outgoing["question"]["playlistId"], "987654321");
    }

    #[test]
    fn playlist_deserializes_with_optional_subscribed_and_play_count() {
        let json = r#"{"id":"123","name":"我喜欢的音乐","trackCount":42,"subscribed":false}"#;
        let pl: Playlist = serde_json::from_str(json).expect("deserialize playlist");
        assert_eq!(pl.id, "123");
        assert_eq!(pl.track_count, 42);
        assert_eq!(pl.subscribed, Some(false));
        assert_eq!(pl.play_count, None);
    }

    #[test]
    fn playback_and_track_preserve_vip_and_error_fields() {
        let track_json =
            r#"{"id":"287398","title":"我不难过","artist":"孙燕姿","duration":283,"fee":1,"playable":true}"#;
        let track: Track = serde_json::from_str(track_json).expect("deserialize track");
        assert_eq!(track.fee, Some(1));
        assert_eq!(track.playable, Some(true));

        let pb = Playback {
            title: "我不难过".to_owned(),
            artist: "孙燕姿".to_owned(),
            artwork: None,
            duration: 283.0,
            position: 0.0,
            status: "paused".to_owned(),
            track_id: Some("287398".to_owned()),
            error: Some("vip_required".to_owned()),
        };
        let encoded = playback_message(Some(&pb));
        let parsed: serde_json::Value = serde_json::from_str(&encoded).expect("parse encoded playback message");
        assert_eq!(parsed["playback"]["trackId"], "287398");
        assert_eq!(parsed["playback"]["error"], "vip_required");
    }

    #[test]
    fn state_message_preserves_profile_and_defaults() {
        let with_profile: State = serde_json::from_str(
            r#"{"signedIn":true,"playing":true,"nickname":"车友小云","avatarUrl":"https://p1.music.126.net/a.jpg","vipType":11}"#,
        )
        .expect("deserialize state with profile");
        assert_eq!(with_profile.nickname.as_deref(), Some("车友小云"));
        assert_eq!(with_profile.avatar_url.as_deref(), Some("https://p1.music.126.net/a.jpg"));
        assert_eq!(with_profile.vip_type, Some(11));

        let encoded = state_message(Some(&with_profile), false);
        let parsed: serde_json::Value = serde_json::from_str(&encoded).expect("parse state message");
        assert_eq!(parsed["type"], "netease");
        assert_eq!(parsed["signedIn"], true);
        assert_eq!(parsed["playing"], true);
        assert_eq!(parsed["signingIn"], false);
        assert_eq!(parsed["nickname"], "车友小云");
        assert_eq!(parsed["avatarUrl"], "https://p1.music.126.net/a.jpg");
        assert_eq!(parsed["vipType"], 11);

        let minimal: State =
            serde_json::from_str(r#"{"signedIn":false,"playing":false}"#).expect("deserialize minimal state");
        assert_eq!(minimal.nickname, None);
        assert_eq!(minimal.avatar_url, None);
        assert_eq!(minimal.vip_type, None);

        let empty_msg: serde_json::Value =
            serde_json::from_str(&state_message(None, true)).expect("parse empty state message");
        assert_eq!(empty_msg["signedIn"], serde_json::Value::Null);
        assert_eq!(empty_msg["signingIn"], true);
        assert_eq!(empty_msg["nickname"], serde_json::Value::Null);
    }

    #[test]
    fn radio_and_artist_questions_and_answers_round_trip() {
        let radio_cmd: Command = serde_json::from_str(r#"{"action":"ask","id":31,"question":{"ask":"userRadios"}}"#)
            .expect("deserialize userRadios");
        assert_eq!(radio_cmd, Command::Ask { id: 31, question: Question::UserRadios });

        let prog_cmd: Command = serde_json::from_str(
            r#"{"action":"ask","id":32,"question":{"ask":"radioPrograms","radioId":"793927849"}}"#,
        )
        .expect("deserialize radioPrograms");
        assert_eq!(
            prog_cmd,
            Command::Ask { id: 32, question: Question::RadioPrograms { radio_id: "793927849".to_owned() } }
        );
        let prog_out = serde_json::to_value(&prog_cmd).expect("serialize radioPrograms");
        assert_eq!(prog_out["question"]["radioId"], "793927849");

        let artist_cmd: Command = serde_json::from_str(r#"{"action":"ask","id":33,"question":{"ask":"userArtists"}}"#)
            .expect("deserialize userArtists");
        assert_eq!(artist_cmd, Command::Ask { id: 33, question: Question::UserArtists });

        let artist_songs_cmd: Command =
            serde_json::from_str(r#"{"action":"ask","id":34,"question":{"ask":"artistSongs","artistId":"6452"}}"#)
                .expect("deserialize artistSongs");
        assert_eq!(
            artist_songs_cmd,
            Command::Ask { id: 34, question: Question::ArtistSongs { artist_id: "6452".to_owned() } }
        );

        let ans = Answer {
            id: 35,
            failed: false,
            error: None,
            songs: None,
            playlists: None,
            radios: Some(vec![Radio {
                id: "793927849".to_owned(),
                name: "公路深夜电台".to_owned(),
                pic_url: Some("https://p1.music.126.net/r.jpg".to_owned()),
                dj_name: Some("DJ小云".to_owned()),
                program_count: 24,
                sub_count: Some(1200),
            }]),
            artists: Some(vec![Artist {
                id: "6452".to_owned(),
                name: "周杰伦".to_owned(),
                pic_url: Some("https://p1.music.126.net/a.jpg".to_owned()),
                album_size: Some(15),
                music_size: Some(180),
            }]),
            lyric: None,
        };
        let encoded = answer_message(&ans);
        let parsed: serde_json::Value = serde_json::from_str(&encoded).expect("parse answer_message");
        assert_eq!(parsed["type"], "neteaseAnswer");
        assert_eq!(parsed["radios"][0]["djName"], "DJ小云");
        assert_eq!(parsed["radios"][0]["programCount"], 24);
        assert_eq!(parsed["artists"][0]["name"], "周杰伦");
        assert_eq!(parsed["artists"][0]["musicSize"], 180);
    }
}
