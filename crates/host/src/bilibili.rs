//! Bilibili (bilibili.com) in a hidden WebView2.
//! Uses a lightweight blank-document shell + native MSE/HLS playback by default,
//! and automatically falls back to official Bilibili web pages for danmaku or protected streams.

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;
use windows::core::HSTRING;

use crate::signin::{self, Progress, SignInWindow};
use crate::speakers::{self, CabCache, Equalizer, Head, Speaker};
use crate::webview::{self, OffscreenWebView, PageSize, Stage};

pub const HOME: &str = "https://www.bilibili.com/";
const MAX_UNANSWERED_ASKS: usize = 16;

fn default_feed_which() -> String {
    "recommend".to_string()
}

fn is_clean_text(s: &str, max_chars: usize) -> bool {
    !s.chars().any(char::is_control) && s.chars().count() <= max_chars
}

fn is_clean_id(s: &str, max_chars: usize) -> bool {
    !s.chars().any(|c| c.is_control() || c.is_whitespace()) && s.chars().count() <= max_chars
}

fn is_allowed_fallback_url(url: &str) -> bool {
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    url.starts_with("https://www.bilibili.com/") || url.starts_with("https://live.bilibili.com/")
}

#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    Start,
    SignIn,
    SignOut,
    Play {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        video: Option<Video>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start_seconds: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        force_web: Option<bool>,
    },
    Pause,
    Stop,
    Seek {
        seconds: f64,
    },
    Volume {
        percent: f64,
    },
    Quality {
        quality: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        is_live: Option<bool>,
    },
    Rate {
        rate: f64,
    },
    Danmaku {
        on: bool,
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

impl Command {
    pub fn is_sound(&self) -> bool {
        match self {
            Command::Seek { seconds } => seconds.is_finite() && *seconds >= 0.0,
            Command::Volume { percent } => percent.is_finite() && (0.0..=100.0).contains(percent),
            Command::Rate { rate } => rate.is_finite() && (0.25..=3.0).contains(rate),
            Command::Play { video, page, start_seconds, .. } => {
                start_seconds.is_none_or(|s| s.is_finite() && s >= 0.0)
                    && page.is_none_or(|p| p >= 1)
                    && video.as_ref().is_none_or(|v| {
                        is_clean_id(&v.bvid, 128)
                            && v.mid.as_deref().is_none_or(|m| is_clean_id(m, 64))
                            && v.url.as_deref().is_none_or(|u| u.starts_with("https://") || u.starts_with("http://"))
                    })
            }
            Command::Ask { question, .. } => question.is_sound(),
            _ => true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "ask", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Question {
    Search {
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        filter: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        order: Option<String>,
    },
    Suggest {
        query: String,
    },
    HotSearch,
    Feed {
        #[serde(default = "default_feed_which")]
        which: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
        #[serde(default, alias = "fresh_idx", skip_serializing_if = "Option::is_none")]
        fresh_idx: Option<u32>,
    },
    Popular {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
        #[serde(default, alias = "fresh_idx", skip_serializing_if = "Option::is_none")]
        fresh_idx: Option<u32>,
    },
    Recommend {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
        #[serde(default, alias = "fresh_idx", skip_serializing_if = "Option::is_none")]
        fresh_idx: Option<u32>,
    },
    History {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor_max: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor_view_at: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor_business: Option<String>,
    },
    WatchLater,
    Favorites {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        media_id: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    Channel {
        mid: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    Playlist {
        bvid: String,
    },
    BangumiDetail {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        season_id: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ep_id: Option<u64>,
    },
    Subscribe {
        mid: String,
        on: bool,
    },
    Related {
        bvid: String,
    },
    Live {
        #[serde(default, alias = "parent_area_id", skip_serializing_if = "Option::is_none")]
        parent_area_id: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
    Movie {
        #[serde(default, alias = "season_type", skip_serializing_if = "Option::is_none")]
        season_type: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        order: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page: Option<u32>,
    },
}

impl Question {
    pub fn is_sound(&self) -> bool {
        match self {
            Question::Search { query, filter, order, .. } => {
                is_clean_text(query, 200)
                    && filter.as_deref().is_none_or(|f| is_clean_id(f, 32))
                    && order.as_deref().is_none_or(|o| is_clean_id(o, 32))
            }
            Question::Suggest { query } => is_clean_text(query, 200),
            Question::Channel { mid, .. } => !mid.is_empty() && is_clean_id(mid, 64),
            Question::Subscribe { mid, .. } => !mid.is_empty() && is_clean_id(mid, 64),
            Question::Playlist { bvid } | Question::Related { bvid } => !bvid.is_empty() && is_clean_id(bvid, 128),
            _ => true,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    #[serde(default)]
    pub bvid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cid: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default)]
    pub duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub play_count: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pubdate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_live: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub season_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ep_id: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotSearchItem {
    #[serde(default)]
    pub keyword: String,
    #[serde(default)]
    pub show_name: String,
    #[serde(default)]
    pub is_hot: bool,
    #[serde(default)]
    pub is_new: bool,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BangumiEpisode {
    #[serde(default)]
    pub ep_id: u64,
    #[serde(default)]
    pub cid: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bvid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default)]
    pub duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default)]
    pub is_preview: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCursor {
    #[serde(default)]
    pub max: u64,
    #[serde(default)]
    pub view_at: u64,
    #[serde(default)]
    pub business: String,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovieItem {
    #[serde(default)]
    pub season_id: u32,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_show: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ep_id: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveRoom {
    #[serde(default)]
    pub room_id: u64,
    #[serde(default)]
    pub uid: u64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub uname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_area_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub online: Option<String>,
    #[serde(default)]
    pub is_following: bool,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    #[serde(default)]
    pub mid: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub banner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sign: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fans: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub videos: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscribed: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicAuthor {
    #[serde(default)]
    pub mid: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default)]
    pub pub_time: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pub_action: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicItem {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub author: DynamicAuthor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<Video>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orig_author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orig_desc: Option<String>,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPage {
    pub cid: u64,
    pub page: u32,
    pub part: String,
    #[serde(default)]
    pub duration: f64,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityOption {
    pub quality: u32,
    pub label: String,
}

fn de_f64_lenient<'de, D>(deserializer: D) -> Result<f64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct LenientF64Visitor;

    impl<'de> serde::de::Visitor<'de> for LenientF64Visitor {
        type Value = f64;

        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("a number or null")
        }

        fn visit_none<E>(self) -> Result<Self::Value, E> {
            Ok(0.0)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E> {
            Ok(0.0)
        }

        fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E> {
            Ok(if v.is_finite() { v } else { 0.0 })
        }

        fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
            Ok(v as f64)
        }

        fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
            Ok(v as f64)
        }

        fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
            Ok(v.parse::<f64>().unwrap_or(0.0))
        }
    }

    deserializer.deserialize_any(LenientF64Visitor)
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bvid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
    #[serde(default, deserialize_with = "de_f64_lenient")]
    pub duration: f64,
    #[serde(default, deserialize_with = "de_f64_lenient")]
    pub position: f64,
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qualities: Option<Vec<QualityOption>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub danmaku: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<Vec<VideoPage>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episodes: Option<Vec<BangumiEpisode>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_live: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub season_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ep_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buffering: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub signed_in: bool,
    pub playing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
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
    pub dynamics: Option<Vec<DynamicItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_rooms: Option<Vec<LiveRoom>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub following_live_rooms: Option<Vec<LiveRoom>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub movies: Option<Vec<MovieItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channels: Option<Vec<Channel>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<Channel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hot_searches: Option<Vec<HotSearchItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<Vec<VideoPage>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episodes: Option<Vec<BangumiEpisode>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_cursor: Option<HistoryCursor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_more: Option<bool>,
}

#[derive(Debug, PartialEq)]
pub enum Report {
    State(State),
    SignInWindow(bool),
    Playback(Option<Playback>),
    Answer(Answer),
    Spectrum(Vec<u8>),
}

fn is_live_video(video: &Video) -> bool {
    video.is_live == Some(true) || video.room_id.is_some() || video.bvid.starts_with("live:")
}

fn fallback_url_for(video: &Video, page: Option<u32>) -> Option<String> {
    if is_live_video(video) {
        let room_id =
            video.room_id.map(|r| r.to_string()).or_else(|| video.bvid.strip_prefix("live:").map(ToOwned::to_owned))?;
        if room_id.is_empty() || !room_id.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        return Some(format!("https://live.bilibili.com/{room_id}"));
    }
    if let Some(ep_id) = video.ep_id {
        return Some(format!("https://www.bilibili.com/bangumi/play/ep{ep_id}"));
    }
    if let Some(season_id) = video.season_id {
        return Some(format!("https://www.bilibili.com/bangumi/play/ss{season_id}"));
    }
    if video.bvid.starts_with("ss") || video.bvid.starts_with("ep") {
        if !is_clean_id(&video.bvid, 64) {
            return None;
        }
        return Some(format!("https://www.bilibili.com/bangumi/play/{}", video.bvid));
    }
    if !video.bvid.is_empty() && is_clean_id(&video.bvid, 64) {
        let page_suffix = match page {
            Some(p) if p > 1 => format!("?p={p}"),
            _ => String::new(),
        };
        return Some(format!("https://www.bilibili.com/video/{}{page_suffix}", video.bvid));
    }
    None
}

enum PlayDispatch {
    Navigate { url: String, needs_hls: bool },
    NeedsHls { json: String },
    Send { json: Option<String> },
}

enum DanmakuDispatch {
    Navigate { url: String },
    Send { json: Option<String> },
}

enum StopDispatch {
    NavigateHome,
    Send { json: Option<String> },
}

struct Outbox {
    ready: bool,
    pending: Vec<String>,
    unanswered_asks: Vec<(u32, String)>,
    volume: f64,
    rate: f64,
    vod_quality: u32,
    live_quality: u32,
    danmaku: bool,
    crop: bool,
    active_video: Option<Video>,
    active_page: Option<u32>,
    active_start_seconds: Option<f64>,
    last_known_position: f64,
    wanted_playing: bool,
    on_web_fallback: bool,
}

impl Default for Outbox {
    fn default() -> Self {
        Self {
            ready: false,
            pending: Vec::new(),
            unanswered_asks: Vec::new(),
            volume: 100.0,
            rate: 1.0,
            vod_quality: 64,
            live_quality: 150,
            danmaku: false,
            crop: false,
            active_video: None,
            active_page: None,
            active_start_seconds: None,
            last_known_position: 0.0,
            wanted_playing: false,
            on_web_fallback: false,
        }
    }
}

impl Outbox {
    fn send_or_queue(&mut self, json: String) -> Option<String> {
        if self.ready {
            Some(json)
        } else {
            self.pending.push(json);
            None
        }
    }

    fn record_ask(&mut self, id: u32, json: &str) {
        if id == 0 {
            return;
        }
        self.unanswered_asks.retain(|(existing, _)| *existing != id);
        self.unanswered_asks.push((id, json.to_owned()));
        if self.unanswered_asks.len() > MAX_UNANSWERED_ASKS {
            let excess = self.unanswered_asks.len() - MAX_UNANSWERED_ASKS;
            self.unanswered_asks.drain(..excess);
        }
    }

    fn answered(&mut self, id: u32) {
        if id != 0 {
            self.unanswered_asks.retain(|(existing, _)| *existing != id);
        }
    }

    fn handle_play(
        &mut self,
        video: Option<&Video>,
        page: Option<u32>,
        start_seconds: Option<f64>,
        force_web: Option<bool>,
    ) -> PlayDispatch {
        let Some(json) =
            serde_json::to_string(&Command::Play { video: video.cloned(), page, start_seconds, force_web }).ok()
        else {
            return PlayDispatch::Send { json: None };
        };

        self.wanted_playing = true;
        if let Some(p) = page {
            self.active_page = Some(p);
        }

        if let Some(v) = video {
            let use_web = force_web.unwrap_or(false) || self.danmaku;
            self.active_video = Some(v.clone());
            self.active_page = page;
            self.active_start_seconds = start_seconds;
            self.last_known_position = start_seconds.unwrap_or(0.0);

            if use_web && let Some(url) = fallback_url_for(v, page) {
                self.on_web_fallback = true;
                self.ready = false;
                self.pending.clear();
                return PlayDispatch::Navigate { url, needs_hls: false };
            }

            let live = is_live_video(v);
            if self.on_web_fallback {
                self.on_web_fallback = false;
                self.ready = false;
                self.pending.clear();
                if !live {
                    self.pending.push(json);
                }
                return PlayDispatch::Navigate { url: HOME.to_string(), needs_hls: live };
            }

            if live {
                return PlayDispatch::NeedsHls { json };
            }

            return PlayDispatch::Send { json: self.send_or_queue(json) };
        }

        PlayDispatch::Send { json: self.send_or_queue(json) }
    }

    fn handle_danmaku(&mut self, on: bool) -> DanmakuDispatch {
        self.danmaku = on;
        if on
            && !self.on_web_fallback
            && let Some(ref v) = self.active_video
            && let Some(url) = fallback_url_for(v, self.active_page)
        {
            self.active_start_seconds = Some(self.last_known_position);
            self.on_web_fallback = true;
            self.ready = false;
            self.pending.clear();
            return DanmakuDispatch::Navigate { url };
        }
        let json = serde_json::to_string(&Command::Danmaku { on }).ok().and_then(|j| self.send_or_queue(j));
        DanmakuDispatch::Send { json }
    }

    fn handle_stop(&mut self) -> StopDispatch {
        self.active_video = None;
        self.active_page = None;
        self.active_start_seconds = None;
        self.last_known_position = 0.0;
        self.wanted_playing = false;
        if self.on_web_fallback {
            self.on_web_fallback = false;
            self.ready = false;
            self.pending.clear();
            return StopDispatch::NavigateHome;
        }
        let json = serde_json::to_string(&Command::Stop).ok().and_then(|j| self.send_or_queue(j));
        StopDispatch::Send { json }
    }

    fn handle_other(&mut self, command: &Command) -> Option<String> {
        match command {
            Command::Pause => self.wanted_playing = false,
            Command::Seek { seconds } => {
                self.last_known_position = *seconds;
                self.active_start_seconds = Some(*seconds);
            }
            Command::Volume { percent } => self.volume = *percent,
            Command::Rate { rate } => self.rate = *rate,
            Command::Quality { quality, is_live } => {
                if is_live.unwrap_or(false) {
                    self.live_quality = *quality;
                } else {
                    self.vod_quality = *quality;
                }
            }
            Command::Crop { on } => self.crop = *on,
            _ => {}
        }
        let json = serde_json::to_string(command).ok()?;
        if let Command::Ask { id, .. } = command {
            self.record_ask(*id, &json);
        }
        self.send_or_queue(json)
    }

    fn handle_fallback_to_web(&mut self, resume_seconds: Option<f64>) {
        self.on_web_fallback = true;
        self.ready = false;
        self.pending.clear();
        self.active_start_seconds = resume_seconds.or(Some(self.last_known_position));
    }

    fn reset_for_home(&mut self) {
        self.ready = false;
        self.on_web_fallback = false;
        self.pending.clear();
        self.active_video = None;
        self.active_page = None;
        self.active_start_seconds = None;
        self.last_known_position = 0.0;
        self.wanted_playing = false;
    }

    fn ready(&mut self) -> Vec<String> {
        self.ready = true;
        let mut flush = Vec::new();
        for cmd in [
            Command::Volume { percent: self.volume },
            Command::Rate { rate: self.rate },
            Command::Quality { quality: self.vod_quality, is_live: Some(false) },
            Command::Quality { quality: self.live_quality, is_live: Some(true) },
            Command::Danmaku { on: self.danmaku },
            Command::Crop { on: self.crop },
        ] {
            if let Ok(json) = serde_json::to_string(&cmd) {
                flush.push(json);
            }
        }
        if self.on_web_fallback
            && let Some(ref video) = self.active_video
        {
            let sync = serde_json::json!({
                "action": "syncMeta",
                "video": video,
                "page": self.active_page,
                "startSeconds": self.active_start_seconds,
                "wantedPlaying": self.wanted_playing,
            });
            flush.push(sync.to_string());
        }
        for (_, ask) in &self.unanswered_asks {
            flush.push(ask.clone());
        }
        flush.extend(std::mem::take(&mut self.pending));
        flush
    }
}

pub struct Bilibili {
    view: OffscreenWebView,
    frame: PageSize,
    sign_in: RefCell<Option<SignInWindow>>,
    pending: Rc<RefCell<Vec<Report>>>,
    outbox: RefCell<Outbox>,
    checked_initial_cookie: Cell<bool>,
    hls_loaded: Rc<Cell<bool>>,
    hls_loading: Rc<Cell<bool>>,
    hls_needed: Cell<bool>,
    hls_queue: Rc<RefCell<Vec<String>>>,
    told: RefCell<CabCache>,
}

impl Bilibili {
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
        view.log_as("bilibili")?;
        view.show(false)?;
        stage.add(&view, false)?;
        view.add_startup_script(concat!(
            include_str!("cab_sound.js"),
            "\n",
            include_str!("bilibili/wbi.js"),
            "\n",
            include_str!("bilibili/api.js"),
            "\n",
            include_str!("bilibili/mse_player.js"),
            "\n",
            include_str!("bilibili/web_fallback.js"),
            "\n",
            include_str!("bilibili/controller.js"),
        ))?;
        view.serve_blank_document(HOME)?;
        view.navigate(HOME)?;
        let frame = stage.page_size();
        Ok(Self {
            view,
            frame,
            sign_in: RefCell::new(None),
            pending: Rc::new(RefCell::new(Vec::new())),
            outbox: RefCell::default(),
            checked_initial_cookie: Cell::new(false),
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

    pub fn command(&self, command: &Command) -> windows::core::Result<()> {
        if !command.is_sound() {
            crate::log!("[bilibili] rejected unsound command");
            return Ok(());
        }
        match command {
            Command::Show { x, y, width, height, crop } => {
                if let Some(json) = self.outbox.borrow_mut().handle_other(&Command::Crop { on: *crop }) {
                    let _ = self.view.post_raw(&json);
                }
                let page = self.frame.get();
                let (x, y, width, height) = crate::youtube::within(page, *x, *y, *width, *height);
                crate::log!("[bilibili] show: {x}, {y}, {width}x{height}, crop={crop}");
                if width * 2 < page.0 {
                    self.view.fit(page, x, y, width, height)?;
                } else {
                    self.view.place(x, y, width, height)?;
                }
                self.view.show(true)
            }
            Command::Hide => {
                crate::log!("[bilibili] hide");
                self.view.show(false)
            }
            Command::SignIn => {
                self.sign_in();
                Ok(())
            }
            Command::SignOut => {
                let _ = self.view.delete_cookies();
                self.told.borrow_mut().reset();
                self.reset_hls();
                self.outbox.borrow_mut().reset_for_home();
                let _ = self.view.show(false);
                let _ = self.view.navigate(HOME);
                self.pending.borrow_mut().push(Report::State(State {
                    signed_in: false,
                    playing: false,
                    ..Default::default()
                }));
                self.pending.borrow_mut().push(Report::Playback(None));
                Ok(())
            }
            Command::Play { video, page, start_seconds, force_web } => {
                let dispatch = self.outbox.borrow_mut().handle_play(video.as_ref(), *page, *start_seconds, *force_web);
                match dispatch {
                    PlayDispatch::Navigate { url, needs_hls } => {
                        self.reset_hls();
                        if needs_hls
                            && let Ok(json) = serde_json::to_string(&Command::Play {
                                video: video.clone(),
                                page: *page,
                                start_seconds: *start_seconds,
                                force_web: *force_web,
                            })
                        {
                            self.hls_needed.set(true);
                            self.hls_queue.borrow_mut().push(json);
                        }
                        let _ = self.view.navigate(&url);
                    }
                    PlayDispatch::NeedsHls { json } => {
                        if !self.hls_loaded.get() {
                            self.hls_needed.set(true);
                            self.hls_queue.borrow_mut().push(json);
                            if self.outbox.borrow().ready {
                                self.ensure_hls_loaded();
                            }
                        } else if let Some(msg) = self.outbox.borrow_mut().send_or_queue(json) {
                            self.view.post_raw(&msg)?;
                        }
                    }
                    PlayDispatch::Send { json: Some(msg) } => {
                        self.view.post_raw(&msg)?;
                    }
                    PlayDispatch::Send { json: None } => {}
                }
                Ok(())
            }
            Command::Danmaku { on } => {
                let dispatch = self.outbox.borrow_mut().handle_danmaku(*on);
                match dispatch {
                    DanmakuDispatch::Navigate { url } => {
                        self.reset_hls();
                        let _ = self.view.navigate(&url);
                    }
                    DanmakuDispatch::Send { json: Some(msg) } => {
                        self.view.post_raw(&msg)?;
                    }
                    DanmakuDispatch::Send { json: None } => {}
                }
                Ok(())
            }
            Command::Stop => {
                let _ = self.view.show(false);
                let dispatch = self.outbox.borrow_mut().handle_stop();
                match dispatch {
                    StopDispatch::NavigateHome => {
                        self.reset_hls();
                        let _ = self.view.navigate(HOME);
                        self.pending.borrow_mut().push(Report::Playback(None));
                    }
                    StopDispatch::Send { json: Some(msg) } => {
                        self.view.post_raw(&msg)?;
                    }
                    StopDispatch::Send { json: None } => {}
                }
                Ok(())
            }
            other => {
                if let Some(json) = self.outbox.borrow_mut().handle_other(other) {
                    self.view.post_raw(&json)?;
                }
                Ok(())
            }
        }
    }

    pub fn sign_in(&self) {
        if self.sign_in.borrow().as_ref().is_some_and(|w| w.progress() == Progress::Signing) {
            if let Some(window) = self.sign_in.borrow().as_ref() {
                window.bring_forward();
            }
            return;
        }
        match SignInWindow::open(self.view.environment(), &signin::BILIBILI) {
            Ok(window) => {
                *self.sign_in.borrow_mut() = Some(window);
                self.pending.borrow_mut().push(Report::SignInWindow(true));
            }
            Err(e) => {
                crate::log!("[bilibili] sign-in window failed: {e}");
            }
        }
    }

    pub fn take_reports(&self) -> Vec<Report> {
        let mut reports = std::mem::take(&mut *self.pending.borrow_mut());

        if !self.checked_initial_cookie.get() {
            self.checked_initial_cookie.set(true);
            let pending = Rc::clone(&self.pending);
            self.view.check_cookie(HOME, &["DedeUserID", "bili_jct", "SESSDATA"], move |signed_in| {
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
            if p == Progress::SignedIn {
                self.told.borrow_mut().reset();
                self.reset_hls();
                self.outbox.borrow_mut().reset_for_home();
                let _ = self.view.navigate(HOME);
                reports.push(Report::State(State { signed_in: true, playing: false, ..Default::default() }));
            } else {
                let pending = Rc::clone(&self.pending);
                self.view.check_cookie(HOME, &["DedeUserID", "bili_jct", "SESSDATA"], move |signed_in| {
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
                    "ready" => {
                        self.told.borrow_mut().reset();
                        let flush = self.outbox.borrow_mut().ready();
                        for cmd in flush {
                            let _ = self.view.post_raw(&cmd);
                        }
                        if self.hls_needed.get() && !self.hls_loaded.get() {
                            self.ensure_hls_loaded();
                        }
                    }
                    "fallbackToWeb" => {
                        let url = value.get("url").and_then(|u| u.as_str()).unwrap_or("");
                        let resume_seconds =
                            value.get("resumeSeconds").and_then(|r| r.as_f64()).filter(|r| r.is_finite() && *r >= 0.0);
                        let reason = value.get("reason").and_then(|r| r.as_str()).unwrap_or("unknown");
                        if is_allowed_fallback_url(url) {
                            crate::log!("[bilibili] fallback to web: {reason} ({url})");
                            self.reset_hls();
                            self.outbox.borrow_mut().handle_fallback_to_web(resume_seconds);
                            let _ = self.view.navigate(url);
                        } else {
                            crate::log!("[bilibili] blocked invalid fallback url: {url}");
                        }
                    }
                    "diag" => {
                        if let Some(text) = value.get("text").and_then(|t| t.as_str()) {
                            crate::log!("[bilibili] diag: {text}");
                        }
                    }
                    "state" => {
                        if let Some(state_val) = value.get("state")
                            && let Ok(s) = serde_json::from_value::<State>(state_val.clone())
                        {
                            reports.push(Report::State(s));
                        }
                    }
                    "playback" => {
                        if let Some(p) = value.get("playback") {
                            if p.is_null() {
                                reports.push(Report::Playback(None));
                            } else {
                                match serde_json::from_value::<Playback>(p.clone()) {
                                    Ok(pb) => {
                                        if pb.position.is_finite() && pb.position >= 0.0 {
                                            self.outbox.borrow_mut().last_known_position = pb.position;
                                        }
                                        reports.push(Report::Playback(Some(pb)));
                                    }
                                    Err(e) => {
                                        crate::log!("[bilibili] error deserializing playback: {e}, payload: {p}");
                                    }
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
                                Err(e) => {
                                    crate::log!("[bilibili] error deserializing answer: {e}, payload: {ans_val}");
                                }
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
    let mut val = serde_json::json!({
        "type": "bilibili",
        "signedIn": signed_in,
        "playing": playing,
        "signingIn": signing_in,
    });
    if let (Some(st), Some(map)) = (state, val.as_object_mut()) {
        if let Some(mid) = &st.mid {
            map.insert("mid".to_string(), serde_json::Value::String(mid.clone()));
        }
        if let Some(name) = &st.name {
            map.insert("name".to_string(), serde_json::Value::String(name.clone()));
        }
        if let Some(avatar) = &st.avatar {
            map.insert("avatar".to_string(), serde_json::Value::String(avatar.clone()));
        }
    }
    val.to_string()
}

pub fn playback_message(playback: Option<&Playback>) -> String {
    let val = serde_json::to_value(playback).unwrap_or(serde_json::Value::Null);
    serde_json::json!({
        "type": "bilibiliPlayback",
        "playback": val,
    })
    .to_string()
}

pub fn answer_message(answer: &Answer) -> String {
    let mut val = serde_json::to_value(answer).unwrap_or_default();
    if let serde_json::Value::Object(ref mut map) = val {
        map.insert("type".to_string(), serde_json::Value::String("bilibiliAnswer".to_string()));
    }
    val.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_movie_and_live_questions_with_camel_case() {
        let movie_json = r#"{"ask":"movie","seasonType":5,"order":3,"page":2}"#;
        let q: Question = serde_json::from_str(movie_json).expect("should parse movie question");
        assert_eq!(q, Question::Movie { season_type: Some(5), order: Some(3), page: Some(2) });

        let serialized_movie = serde_json::to_string(&q).expect("should serialize movie question");
        assert!(serialized_movie.contains("\"seasonType\":5"));

        let live_json = r#"{"ask":"live","parentAreaId":6,"page":1}"#;
        let q_live: Question = serde_json::from_str(live_json).expect("should parse live question");
        assert_eq!(q_live, Question::Live { parent_area_id: Some(6), page: Some(1) });

        let serialized_live = serde_json::to_string(&q_live).expect("should serialize live question");
        assert!(serialized_live.contains("\"parentAreaId\":6"));
    }

    #[test]
    fn round_trips_new_ecosystem_questions_and_commands() {
        let play_json = r#"{"action":"play","video":{"bvid":"BV1xx411c7mD","title":"Test","author":"UP","duration":120},"page":2,"startSeconds":42.5,"forceWeb":true}"#;
        let cmd: Command = serde_json::from_str(play_json).expect("should parse extended play command");
        assert!(cmd.is_sound());
        let encoded = serde_json::to_string(&cmd).unwrap();
        assert!(encoded.contains("\"startSeconds\":42.5"));
        assert!(encoded.contains("\"forceWeb\":true"));

        let hist_json = r#"{"ask":"history","cursorMax":12345,"cursorViewAt":1700000000,"cursorBusiness":"archive"}"#;
        let q_hist: Question = serde_json::from_str(hist_json).expect("should parse history question");
        assert!(q_hist.is_sound());
        let encoded_hist = serde_json::to_string(&q_hist).unwrap();
        assert!(encoded_hist.contains("\"cursorMax\":12345"));
        assert!(encoded_hist.contains("\"cursorViewAt\":1700000000"));
        assert!(encoded_hist.contains("\"cursorBusiness\":\"archive\""));

        let bangumi_json = r#"{"ask":"bangumiDetail","seasonId":28243,"epId":284241}"#;
        let q_bgm: Question = serde_json::from_str(bangumi_json).expect("should parse bangumiDetail");
        let encoded_bgm = serde_json::to_string(&q_bgm).unwrap();
        assert!(encoded_bgm.contains("\"seasonId\":28243"));
        assert!(encoded_bgm.contains("\"epId\":284241"));

        let hot_json = r#"{"ask":"hotSearch"}"#;
        let q_hot: Question = serde_json::from_str(hot_json).expect("should parse hotSearch");
        assert_eq!(q_hot, Question::HotSearch);
    }

    #[test]
    fn rejects_unsound_commands() {
        assert!(!Command::Seek { seconds: -1.0 }.is_sound());
        assert!(!Command::Seek { seconds: f64::NAN }.is_sound());
        assert!(!Command::Volume { percent: 150.0 }.is_sound());
        assert!(!Command::Rate { rate: 10.0 }.is_sound());
        assert!(!Command::Ask { id: 1, question: Question::Channel { mid: "".into(), page: None } }.is_sound());
        assert!(
            !Command::Ask {
                id: 2,
                question: Question::Search { query: "a".repeat(201), page: None, filter: None, order: None },
            }
            .is_sound()
        );
    }

    #[test]
    fn validates_allowed_fallback_urls() {
        assert!(is_allowed_fallback_url("https://www.bilibili.com/video/BV1xx411c7mD"));
        assert!(is_allowed_fallback_url("https://www.bilibili.com/bangumi/play/ep12345"));
        assert!(is_allowed_fallback_url("https://live.bilibili.com/1001"));
        assert!(!is_allowed_fallback_url("https://evil.example/video/BV1xx"));
        assert!(!is_allowed_fallback_url("javascript:alert(1)"));
        assert!(!is_allowed_fallback_url("https://www.bilibili.com/video/BV1\nxx"));
    }

    #[test]
    fn outbox_buffers_until_ready_replays_prefs_and_switches_engines() {
        let mut outbox = Outbox::default();
        assert!(outbox.handle_other(&Command::Volume { percent: 75.0 }).is_none());
        assert!(outbox.handle_other(&Command::Rate { rate: 1.5 }).is_none());
        assert!(outbox.handle_other(&Command::Quality { quality: 80, is_live: Some(false) }).is_none());
        assert!(outbox.handle_other(&Command::Quality { quality: 400, is_live: Some(true) }).is_none());

        let ask_cmd = Command::Ask { id: 7, question: Question::HotSearch };
        assert!(outbox.handle_other(&ask_cmd).is_none());

        let flush = outbox.ready();
        assert!(flush.iter().any(|m| m.contains("\"volume\"") && m.contains("75")));
        assert!(flush.iter().any(|m| m.contains("\"rate\"") && m.contains("1.5")));
        assert!(flush.iter().any(|m| m.contains("\"quality\":80")));
        assert!(flush.iter().any(|m| m.contains("\"quality\":400")));
        assert!(flush.iter().any(|m| m.contains("\"ask\":\"hotSearch\"")));

        // Live play requests HLS injection before posting
        let live_video = Video {
            bvid: "live:1001".into(),
            room_id: Some(1001),
            is_live: Some(true),
            title: "Live".into(),
            author: "Host".into(),
            ..Default::default()
        };
        assert!(matches!(outbox.handle_play(Some(&live_video), None, None, None), PlayDispatch::NeedsHls { .. }));

        // VOD play sends immediately in blank shell when danmaku is off
        let vod = Video { bvid: "BV1xx411c7mD".into(), title: "VOD".into(), author: "UP".into(), ..Default::default() };
        assert!(matches!(
            outbox.handle_play(Some(&vod), Some(2), Some(30.0), None),
            PlayDispatch::Send { json: Some(_) }
        ));
        outbox.last_known_position = 48.0;

        // Turning danmaku ON while playing transitions to official web page with resume time
        match outbox.handle_danmaku(true) {
            DanmakuDispatch::Navigate { url } => {
                assert_eq!(url, "https://www.bilibili.com/video/BV1xx411c7mD?p=2");
            }
            _ => panic!("expected Navigate on danmaku enable"),
        }
        assert!(outbox.on_web_fallback);

        // Ready on official page emits syncMeta with preserved startSeconds=48.0 and unanswered Ask
        let web_flush = outbox.ready();
        assert!(web_flush.iter().any(|m| m.contains("\"action\":\"syncMeta\"") && m.contains("48.0")));
        assert!(web_flush.iter().any(|m| m.contains("\"ask\":\"hotSearch\"")));

        outbox.answered(7);
        let after_answer = outbox.ready();
        assert!(!after_answer.iter().any(|m| m.contains("\"ask\":\"hotSearch\"")));

        // Turning danmaku OFF and playing another video returns to blank shell
        assert!(matches!(outbox.handle_danmaku(false), DanmakuDispatch::Send { .. }));
        match outbox.handle_play(Some(&vod), Some(1), None, None) {
            PlayDispatch::Navigate { url, needs_hls } => {
                assert_eq!(url, HOME);
                assert!(!needs_hls);
            }
            _ => panic!("expected Navigate back to blank HOME shell"),
        }
        assert!(!outbox.on_web_fallback);

        // Turning danmaku ON while paused on an active video also transitions to web preserving wantedPlaying=false
        let _ = outbox.ready();
        assert!(matches!(
            outbox.handle_play(Some(&vod), Some(1), Some(15.0), None),
            PlayDispatch::Send { json: Some(_) }
        ));
        assert!(outbox.handle_other(&Command::Pause).is_some());
        outbox.last_known_position = 22.0;
        match outbox.handle_danmaku(true) {
            DanmakuDispatch::Navigate { url } => {
                assert_eq!(url, "https://www.bilibili.com/video/BV1xx411c7mD");
            }
            _ => panic!("expected Navigate on paused danmaku enable"),
        }
        let paused_web_flush = outbox.ready();
        assert!(paused_web_flush.iter().any(|m| {
            m.contains("\"action\":\"syncMeta\"") && m.contains("22.0") && m.contains("\"wantedPlaying\":false")
        }));
    }

    #[test]
    fn formats_playback_null_and_state_with_mid() {
        let msg = playback_message(None);
        assert_eq!(msg, r#"{"playback":null,"type":"bilibiliPlayback"}"#);

        let st = State {
            signed_in: true,
            playing: false,
            mid: Some("424242".into()),
            name: Some("车友".into()),
            avatar: Some("https://i0.hdslb.com/a.jpg".into()),
        };
        let encoded = state_message(Some(&st), false);
        assert!(encoded.contains("\"mid\":\"424242\""));
        assert!(encoded.contains("\"name\":\"车友\""));
        assert!(encoded.contains("\"avatar\":\"https://i0.hdslb.com/a.jpg\""));
    }
}
