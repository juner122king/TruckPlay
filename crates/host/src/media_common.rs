//! Shared helpers for hidden media platform WebViews (`bilibili`, `douyin`, `hongguo`, `netease`, `qqmusic`,
//! `ximalaya`): lenient serde number parsers, ready-gated command outbox, sign-in window lifecycle, on-demand
//! HLS script injection, and video viewport placement.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment;
use windows::core::HSTRING;

use crate::signin::{self, Progress, SignInWindow};
use crate::webview::{OffscreenWebView, PageSize};

/// Leniently deserializes an `f64` from JSON numbers, strings, or `null` (mapping invalid/non-finite to `0.0`).
pub fn de_f64_lenient<'de, D>(deserializer: D) -> Result<f64, D::Error>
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
        fn visit_f64<E>(self, v: f64) -> Result<f64, E> {
            Ok(if v.is_finite() { v } else { 0.0 })
        }
        fn visit_i64<E>(self, v: i64) -> Result<f64, E> {
            Ok(v as f64)
        }
        fn visit_u64<E>(self, v: u64) -> Result<f64, E> {
            Ok(v as f64)
        }
        fn visit_str<E>(self, v: &str) -> Result<f64, E> {
            Ok(v.parse::<f64>().ok().filter(|n| n.is_finite()).unwrap_or(0.0))
        }
    }
    deserializer.deserialize_any(Visitor)
}

/// Leniently deserializes a non-negative `f64` (clamping negative/non-finite/null values to `0.0`).
pub fn de_f64_non_neg_lenient<'de, D>(deserializer: D) -> Result<f64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let v = de_f64_lenient(deserializer)?;
    Ok(if v >= 0.0 { v } else { 0.0 })
}

/// Leniently deserializes an optional non-negative `u64` (rejecting negatives as `None`, rounding finite floats).
pub fn de_opt_u64_lenient<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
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

/// Leniently deserializes an optional non-negative `u32`.
pub fn de_opt_u32_lenient<'de, D>(deserializer: D) -> Result<Option<u32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(de_opt_u64_lenient(deserializer)?.and_then(|v| u32::try_from(v).ok()))
}

/// Queues JSON messages until the injected page script signals readiness, then drains them in order.
#[derive(Default)]
pub struct SimpleOutbox {
    ready: Cell<bool>,
    commands: RefCell<Vec<String>>,
}

impl SimpleOutbox {
    pub fn is_ready(&self) -> bool {
        self.ready.get()
    }

    pub fn send_or_queue(&self, view: &OffscreenWebView, json: String) -> windows::core::Result<()> {
        if self.ready.get() {
            view.post_raw(&json)
        } else {
            self.commands.borrow_mut().push(json);
            Ok(())
        }
    }

    pub fn mark_ready_and_flush(&self, view: &OffscreenWebView) {
        self.ready.set(true);
        let queued: Vec<String> = self.commands.borrow_mut().drain(..).collect();
        for cmd in queued {
            let _ = view.post_raw(&cmd);
        }
    }

    pub fn reset(&self) {
        self.ready.set(false);
        self.commands.borrow_mut().clear();
    }
}

/// Manages the desktop sign-in window for a media platform.
pub struct SignInController {
    window: RefCell<Option<SignInWindow>>,
    site: &'static signin::Site,
    tag: &'static str,
}

impl SignInController {
    pub fn new(site: &'static signin::Site, tag: &'static str) -> Self {
        Self { window: RefCell::new(None), site, tag }
    }

    /// Brings an active signing window forward, or opens a new one (returning `true` when newly opened).
    pub fn open(&self, env: &ICoreWebView2Environment) -> bool {
        if self.window.borrow().as_ref().is_some_and(|w| w.progress() == Progress::Signing) {
            if let Some(window) = self.window.borrow().as_ref() {
                window.bring_forward();
            }
            return false;
        }
        match SignInWindow::open(env, self.site) {
            Ok(window) => {
                *self.window.borrow_mut() = Some(window);
                true
            }
            Err(e) => {
                crate::log!("[{}] sign-in window failed: {e}", self.tag);
                false
            }
        }
    }

    /// Polls whether the sign-in window completed (`SignedIn` or `Closed`), clearing it when finished.
    pub fn take_finished(&self) -> Option<Progress> {
        let progress = self.window.borrow().as_ref().map(SignInWindow::progress);
        if let Some(p @ (Progress::SignedIn | Progress::Closed)) = progress {
            self.window.borrow_mut().take();
            Some(p)
        } else {
            None
        }
    }
}

/// Lazy on-demand injector for `ximalaya_hls.js` (~380 KB) used by Ximalaya live radio and Bilibili live rooms.
pub struct HlsLoader {
    loaded: Rc<Cell<bool>>,
    loading: Rc<Cell<bool>>,
    needed: Cell<bool>,
    queue: Rc<RefCell<Vec<String>>>,
}

impl Default for HlsLoader {
    fn default() -> Self {
        Self {
            loaded: Rc::new(Cell::new(false)),
            loading: Rc::new(Cell::new(false)),
            needed: Cell::new(false),
            queue: Rc::new(RefCell::new(Vec::new())),
        }
    }
}

impl HlsLoader {
    pub fn is_loaded(&self) -> bool {
        self.loaded.get()
    }

    pub fn reset(&self) {
        self.loaded.set(false);
        self.loading.set(false);
        self.needed.set(false);
        self.queue.borrow_mut().clear();
    }

    pub fn enqueue(&self, view: &OffscreenWebView, page_ready: bool, json: String) {
        self.needed.set(true);
        self.queue.borrow_mut().push(json);
        if page_ready {
            self.ensure_loaded(view);
        }
    }

    pub fn on_page_ready(&self, view: &OffscreenWebView) {
        if self.needed.get() && !self.loaded.get() {
            self.ensure_loaded(view);
        }
    }

    fn ensure_loaded(&self, view: &OffscreenWebView) {
        if self.loaded.get() || self.loading.get() {
            return;
        }
        self.loading.set(true);
        let loaded = Rc::clone(&self.loaded);
        let loading = Rc::clone(&self.loading);
        let queue = Rc::clone(&self.queue);
        let webview = view.webview().clone();
        if view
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
            self.loading.set(false);
        }
    }
}

/// Target rectangle inside the cabin page's `VideoHole` for a hidden video WebView.
#[derive(Clone, Copy)]
pub struct VideoPlacement {
    pub x: f32,
    pub y: f32,
    pub width: u32,
    pub height: u32,
    pub crop: bool,
}

/// Places and reveals a hidden video WebView inside the cabin page's `VideoHole` rectangle.
pub fn place_video_view(
    view: &OffscreenWebView,
    frame: &PageSize,
    placement: VideoPlacement,
    log_tag: Option<&str>,
) -> windows::core::Result<()> {
    let page = frame.get();
    let (x, y, width, height) =
        crate::youtube::within(page, placement.x, placement.y, placement.width, placement.height);
    if let Some(tag) = log_tag {
        crate::log!("[{tag}] show: {x}, {y}, {width}x{height}, crop={}", placement.crop);
    }
    if width * 2 < page.0 {
        view.fit(page, x, y, width, height)?;
    } else {
        view.place(x, y, width, height)?;
    }
    view.show(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize, Debug, PartialEq)]
    struct Sample {
        #[serde(default, deserialize_with = "de_f64_lenient")]
        a: f64,
        #[serde(default, deserialize_with = "de_f64_non_neg_lenient")]
        b: f64,
        #[serde(default, deserialize_with = "de_opt_u64_lenient")]
        c: Option<u64>,
        #[serde(default, deserialize_with = "de_opt_u32_lenient")]
        d: Option<u32>,
    }

    #[test]
    fn lenient_parsers_handle_null_negative_string_and_float_inputs() {
        let parsed: Sample = serde_json::from_str(r#"{"a":"12.5","b":-4.2,"c":99.6,"d":-3}"#).unwrap();
        assert!((parsed.a - 12.5).abs() < 1e-9);
        assert_eq!(parsed.b, 0.0);
        assert_eq!(parsed.c, Some(100));
        assert_eq!(parsed.d, None);

        let nulls: Sample = serde_json::from_str(r#"{"a":null,"b":"not-a-num","c":null,"d":42.0}"#).unwrap();
        assert_eq!(nulls.a, 0.0);
        assert_eq!(nulls.b, 0.0);
        assert_eq!(nulls.c, None);
        assert_eq!(nulls.d, Some(42));
    }

    #[test]
    fn simple_outbox_queues_before_ready_and_resets_cleanly() {
        let outbox = SimpleOutbox::default();
        assert!(!outbox.is_ready());
        outbox.commands.borrow_mut().push("{\"a\":1}".into());
        outbox.commands.borrow_mut().push("{\"a\":2}".into());
        assert_eq!(outbox.commands.borrow().len(), 2);
        outbox.ready.set(true);
        assert!(outbox.is_ready());
        outbox.reset();
        assert!(!outbox.is_ready());
        assert!(outbox.commands.borrow().is_empty());
    }
}
