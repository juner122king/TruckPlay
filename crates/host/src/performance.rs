//! What WestPlay costs while the game runs, written to the log every 10 seconds (PLAN.md: Low-end PCs): the
//! game's frame rate, how much of the time the game showed WestPlay's screen, the cab page's own frames (its
//! animation frames), how many Windows captured of it and how many went to the game, the processor time each of
//! WestPlay's processes took, and what Chromium draws the cab with (a GPU, or the processor itself where it
//! doesn't trust the graphics driver). The same line from a player's log as from a measurement on a fast PC, so
//! the two compare; short enough a window for a few seconds' freeze to show (players' screens at a few frames a
//! second, 2026-10-27, were a minute's average).
//!
//! The page's frames beside those captured say which is slow when the screen is: the page itself (Chromium
//! given too little of the processor or the graphics card), or Windows' capture of it.
//!
//! Processor time is in cores: a process busy all the time on one core took 1.0. Nothing of what the player
//! plays or browses: a page is named by what it is (the cab, YouTube), never by its address.
//!
//! Once a run, the Windows build and the displays' rates, which change what the lines mean.
//!
//! Also, as Windows counts it for Task Manager, how busy the graphics card's 3D engine was, and how much of that was
//! the game's and WestPlay's: a page waiting while the game keeps the card busy (a player's Maps at 5-15 frames a
//! second with the page using almost nothing, 2026-11-09) shows as such. And which screen the cab showed, and how
//! many of the page's frames came late.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::{Duration, Instant};

use webview2_com::GetProcessExtendedInfosCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_KIND, COREWEBVIEW2_PROCESS_KIND_BROWSER, COREWEBVIEW2_PROCESS_KIND_GPU,
    COREWEBVIEW2_PROCESS_KIND_RENDERER, ICoreWebView2Environment, ICoreWebView2Environment13,
    ICoreWebView2ProcessExtendedInfo, ICoreWebView2ProcessExtendedInfoCollection,
};
use westplay_setup::places::registry_text;
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::Graphics::Gdi::{
    DEVMODEW, DISPLAY_DEVICE_ATTACHED_TO_DESKTOP, DISPLAY_DEVICEW, ENUM_CURRENT_SETTINGS, EnumDisplayDevicesW,
    EnumDisplaySettingsW,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Performance::{
    PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA, PdhAddEnglishCounterW,
    PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
};
use windows::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX, PROCESS_MEMORY_COUNTERS_EX2,
};
use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
use windows::Win32::System::Threading::{
    GetProcessTimes, GetSystemTimes, OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_VM_READ,
};
use windows::core::{BOOL, Interface, PCWSTR, PWSTR, w};

use crate::webview::OffscreenWebView;

/// Adaptive sampling window (10 s lets Auto mode react in 20 s instead of 60 s). Logs emit every 3 windows (30 s).
const WINDOW: Duration = Duration::from_secs(10);
const LOG_EVERY_WINDOWS: u32 = 3;
/// Where the page's frames go in the line, once the page has said them.
const PAGE: &str = "\u{1}page\u{1}";

/// A WebView2 profile WestPlay runs, its processes counted under its name.
#[derive(Clone, Copy)]
pub enum Profile {
    /// The cab's own, which YouTube shares.
    Cab,
    AppleMusic,
    Bilibili,
    Ximalaya,
    Douyin,
    Hongguo,
    NetEase,
    QQMusic,
}

/// What the host knows each second while the game runs.
pub struct Sample {
    /// Whether the game is actively connected (when false, skip PDH GPU 3D counters and `westplayReport` JS eval).
    pub game_connected: bool,
    /// The game's frames presented so far (the plugin's heartbeat).
    pub game_frames: u64,
    /// Whether the game drew WestPlay's screen lately.
    pub in_view: bool,
    /// Frames sent to the game so far.
    pub sent: u64,
    /// Frames Windows' capture delivered so far, and times one waited for the game (copying the one before) to
    /// go out: a screen that freezes is either captured too rarely or kept from the game.
    pub captured: u64,
    pub waited: u64,
}

/// Latest off-thread performance telemetry for adaptive performance mode decisions.
#[derive(Clone, Copy, Debug, Default)]
pub struct PerformanceSnapshot {
    pub game_fps: f64,
    pub gpu_busy_percent: Option<f64>,
}

enum WorkerCommand {
    Begin {
        ours: u32,
        collect_gpu: bool,
    },
    /// Lightweight 10 s GPU-only sample for Auto Lite mode hysteresis; skips ToolHelp, memory, and formatting.
    SampleGpu {
        game_fps: f64,
        collect_gpu: bool,
    },
    Finish {
        seconds: f64,
        game: f64,
        sent: f64,
        captured: f64,
        waited: f64,
        in_view: u32,
        ours: u32,
        parts: HashMap<u32, &'static str>,
        browsers: Vec<u32>,
        renderer: String,
        resource_summary: String,
        collect_gpu: bool,
        snapshot_game_fps: f64,
    },
    Reset,
}

struct CompletedLine {
    line: Option<String>,
    seconds: f64,
    game_fps: f64,
    gpu_busy_percent: Option<f64>,
    ask_page_report: bool,
}

struct WorkerBaseline {
    cpu: HashMap<u32, u64>,
    system: Option<(u64, u64)>,
    game_cpu: HashMap<u32, u64>,
}

pub struct Meter {
    /// The cab page's host (`westplay.cabin`; a development server's), to know its renderer by.
    cab_host: String,
    window: Option<Window>,
    /// The part of WestPlay each WebView2 process is, as WebView2 last said (process id → part).
    parts: Rc<RefCell<HashMap<u32, &'static str>>>,
    /// What Chromium draws the cab with (WebGL's renderer), once the page has said.
    renderer: Rc<RefCell<Option<String>>>,
    renderer_asked: bool,
    /// Background thread channel for all blocking OS sampling (ToolHelp, memory info, PDH GPU counters).
    worker_tx: Sender<WorkerCommand>,
    worker_rx: Receiver<CompletedLine>,
    /// True while a `Finish` request is in flight on the background worker.
    finishing: bool,
    /// Latest measured metrics from the last completed window.
    latest: Option<PerformanceSnapshot>,
    /// Count of completed 10 s windows since the last full 30 s log line was emitted.
    windows_since_log: u32,
    /// Cumulative baseline across the full 30 s log window so CPU, frame counts, and `westplayReport()`
    /// page FPS all divide by the true ~30 s duration rather than a single 10 s sub-window.
    log_window: Option<Window>,
}

/// A window being measured on the STA thread (counters only; OS snapshots live on the worker thread).
struct Window {
    started: Instant,
    game_frames: u64,
    sent: u64,
    captured: u64,
    waited: u64,
    seconds: u32,
    in_view: u32,
    had_game: bool,
}

impl Meter {
    pub fn new(cab_host: String) -> Self {
        let (worker_tx, cmd_rx) = mpsc::channel();
        let (done_tx, worker_rx) = mpsc::channel();
        let _ = std::thread::Builder::new().name("westplay-perf".into()).spawn(move || {
            run_worker(cmd_rx, done_tx);
        });
        Self {
            cab_host,
            window: None,
            parts: Rc::default(),
            renderer: Rc::default(),
            renderer_asked: false,
            worker_tx,
            worker_rx,
            finishing: false,
            latest: None,
            windows_since_log: 0,
            log_window: None,
        }
    }

    /// Returns whether the detected WebGL renderer looks like an integrated / software / low-end GPU.
    pub fn low_end_renderer(&self) -> bool {
        self.renderer.borrow().as_deref().is_some_and(is_low_end_renderer)
    }

    /// Takes the latest completed window metrics once, if a new window finished since last checked.
    pub fn take_latest_snapshot(&mut self) -> Option<PerformanceSnapshot> {
        self.latest.take()
    }

    /// Called each second: `sample` while the game runs (`None`: it doesn't, and nothing is measured).
    /// `profiles` are the WebView2 profiles running, to name their processes by.
    pub fn second(
        &mut self,
        now: Instant,
        sample: Option<Sample>,
        cab: &OffscreenWebView,
        profiles: &[(Profile, &ICoreWebView2Environment)],
    ) {
        // Drain any completed off-thread performance results and pair 30 s full logs with the page's frame report.
        while let Ok(done) = self.worker_rx.try_recv() {
            self.finishing = false;
            self.latest =
                Some(PerformanceSnapshot { game_fps: done.game_fps, gpu_busy_percent: done.gpu_busy_percent });
            let Some(line) = done.line else {
                continue;
            };
            let seconds = done.seconds;
            if done.ask_page_report {
                let asked = cab.run_script("window.westplayReport?.() ?? null", {
                    let line = line.clone();
                    move |json| {
                        let report = serde_json::from_str::<PageReport>(&json).ok();
                        crate::log!("{}", with_page(&line, report.as_ref(), seconds));
                    }
                });
                if asked.is_err() {
                    crate::log!("{}", with_page(&line, None, seconds));
                }
            } else {
                crate::log!("{}", with_page(&line, None, seconds));
            }
        }

        let Some(sample) = sample else {
            if self.window.take().is_some() {
                self.log_window = None;
                self.windows_since_log = 0;
                self.finishing = false;
                let _ = self.worker_tx.send(WorkerCommand::Reset);
            }
            return;
        };
        if !self.renderer_asked {
            self.renderer_asked = true;
            self.ask_renderer(cab);
            crate::log!("this PC: Windows {}; displays {}", windows_build(), displays());
        }
        let Some(window) = self.window.as_mut() else {
            self.begin(now, &sample, profiles, true, true);
            return;
        };
        window.seconds += 1;
        window.in_view += u32::from(sample.in_view);
        window.had_game |= sample.game_connected;
        if let Some(lw) = self.log_window.as_mut() {
            lw.seconds += 1;
            lw.in_view += u32::from(sample.in_view);
            lw.had_game |= sample.game_connected;
        }
        if now.duration_since(window.started) >= WINDOW && !self.finishing {
            let sub_seconds = now.duration_since(window.started).as_secs_f64().max(1e-3);
            let sub_game_fps = sample.game_frames.saturating_sub(window.game_frames) as f64 / sub_seconds;
            let collect_gpu = window.had_game;
            self.windows_since_log = self.windows_since_log.saturating_add(1);
            let emit_log = self.windows_since_log >= LOG_EVERY_WINDOWS;
            self.finishing = true;
            if emit_log {
                self.windows_since_log = 0;
                let lw = self.log_window.as_ref().unwrap_or(window);
                let log_seconds = now.duration_since(lw.started).as_secs_f64().max(1e-3);
                let game = sample.game_frames.saturating_sub(lw.game_frames) as f64 / log_seconds;
                let sent = sample.sent.saturating_sub(lw.sent) as f64 / log_seconds;
                let captured = sample.captured.saturating_sub(lw.captured) as f64 / log_seconds;
                let waited = sample.waited.saturating_sub(lw.waited) as f64 / log_seconds;
                let in_view = 100 * lw.in_view / lw.seconds.max(1);
                let log_collect_gpu = lw.had_game;
                let parts = self.parts.borrow().clone();
                let browsers = crate::webview::host_browsers();
                let renderer = self.renderer.borrow().clone().unwrap_or_else(|| "not known yet".into());
                let resource_summary = cab.resource_summary(now);
                let _ = self.worker_tx.send(WorkerCommand::Finish {
                    seconds: log_seconds,
                    game,
                    sent,
                    captured,
                    waited,
                    in_view,
                    ours: std::process::id(),
                    parts,
                    browsers,
                    renderer,
                    resource_summary,
                    collect_gpu: log_collect_gpu,
                    snapshot_game_fps: sub_game_fps,
                });
                // Worker rolls its fresh 30 s snapshot directly into the next 30 s baseline.
                self.begin(now, &sample, profiles, false, true);
            } else {
                let _ = self.worker_tx.send(WorkerCommand::SampleGpu { game_fps: sub_game_fps, collect_gpu });
                self.begin(now, &sample, profiles, false, false);
            }
        }
    }

    fn begin(
        &mut self,
        now: Instant,
        sample: &Sample,
        profiles: &[(Profile, &ICoreWebView2Environment)],
        notify_worker: bool,
        reset_log_window: bool,
    ) {
        if notify_worker {
            let _ = self
                .worker_tx
                .send(WorkerCommand::Begin { ours: std::process::id(), collect_gpu: sample.game_connected });
        }
        let make_window = || Window {
            started: now,
            game_frames: sample.game_frames,
            sent: sample.sent,
            captured: sample.captured,
            waited: sample.waited,
            seconds: 0,
            in_view: 0,
            had_game: sample.game_connected,
        };
        self.window = Some(make_window());
        if reset_log_window || self.log_window.is_none() {
            self.log_window = Some(make_window());
        }
        // Only query WebView2 process lists right before the final window of a 30 s log cycle.
        if reset_log_window || self.windows_since_log + 1 >= LOG_EVERY_WINDOWS {
            self.parts.borrow_mut().clear();
            // Deduplicate profiles sharing the same `ICoreWebView2Environment` COM object so we query each once.
            let mut seen_envs: Vec<*mut core::ffi::c_void> = Vec::with_capacity(profiles.len());
            for &(profile, environment) in profiles {
                let raw = environment.as_raw();
                if seen_envs.contains(&raw) {
                    continue;
                }
                seen_envs.push(raw);
                self.ask_parts(profile, environment);
            }
        }
    }

    /// Asks the cab page what Chromium draws with: the GPU WebGL runs on, or its software renderer.
    fn ask_renderer(&self, cab: &OffscreenWebView) {
        let renderer = self.renderer.clone();
        let script = "(() => { try { const gl = document.createElement('canvas').getContext('webgl'); \
                      if (!gl) return 'no WebGL'; \
                      const info = gl.getExtension('WEBGL_debug_renderer_info'); \
                      return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) } \
                      catch (e) { return 'no WebGL' } })()";
        let asked = cab.run_script(script, move |json| {
            let named = serde_json::from_str::<String>(&json).unwrap_or(json);
            crate::log!("the cab is drawn with {named}");
            *renderer.borrow_mut() = Some(described(named));
        });
        if let Err(e) = asked {
            crate::log!("the cab's renderer couldn't be asked: {e}");
        }
    }

    /// Asks WebView2 which of `profile`'s processes is which (it answers later, on this thread).
    fn ask_parts(&self, profile: Profile, environment: &ICoreWebView2Environment) {
        // Older WebView2 runtimes can't say: their processes count as "other".
        let Ok(environment) = environment.cast::<ICoreWebView2Environment13>() else { return };
        let parts = self.parts.clone();
        let cab_host = self.cab_host.clone();
        let handler = GetProcessExtendedInfosCompletedHandler::create(Box::new(move |error, infos| {
            if let (Ok(()), Some(infos)) = (error, infos) {
                for (pid, part) in parts_of(&infos, profile, &cab_host) {
                    parts.borrow_mut().insert(pid, part);
                }
            }
            Ok(())
        }));
        // SAFETY: the handler is a local for the call; WebView2 keeps its own reference to it.
        let _ = unsafe { environment.GetProcessExtendedInfos(&handler) };
    }
}

/// Background worker owning the PDH query and running all blocking OS process/memory/GPU queries off the STA thread.
fn run_worker(commands: Receiver<WorkerCommand>, results: Sender<CompletedLine>) {
    let mut gpu: Option<GpuUse> = None;
    let mut gpu_tried = false;
    let mut baseline: Option<WorkerBaseline> = None;

    while let Ok(command) = commands.recv() {
        match command {
            WorkerCommand::Reset => {
                baseline = None;
            }
            WorkerCommand::Begin { ours, collect_gpu } => {
                if collect_gpu {
                    if !gpu_tried {
                        gpu_tried = true;
                        gpu = GpuUse::open();
                        if gpu.is_none() {
                            crate::log!("the graphics card's use can't be read here (Windows' GPU counters)");
                        }
                    } else if let Some(gpu) = &gpu {
                        gpu.collect();
                    }
                }
                let snap = snapshot_processes(ours);
                baseline = Some(WorkerBaseline {
                    cpu: snap.our_cpu,
                    system: system_times(),
                    game_cpu: processor_times(&snap.game_pids),
                });
            }
            WorkerCommand::SampleGpu { game_fps, collect_gpu } => {
                let mut gpu_busy_percent = None;
                if collect_gpu {
                    if !gpu_tried {
                        gpu_tried = true;
                        gpu = GpuUse::open();
                        if gpu.is_none() {
                            crate::log!("the graphics card's use can't be read here (Windows' GPU counters)");
                        }
                    }
                    if let Some(used) = gpu.as_ref().and_then(|gpu| gpu.read()) {
                        gpu_busy_percent = Some(used.values().sum::<f64>().min(100.0));
                    }
                }
                if results
                    .send(CompletedLine {
                        line: None,
                        seconds: 0.0,
                        game_fps,
                        gpu_busy_percent,
                        ask_page_report: false,
                    })
                    .is_err()
                {
                    return;
                }
            }
            WorkerCommand::Finish {
                seconds,
                game,
                sent,
                captured,
                waited,
                in_view,
                ours,
                parts,
                browsers,
                renderer,
                resource_summary,
                collect_gpu,
                snapshot_game_fps,
            } => {
                let snap = snapshot_processes(ours);
                let system_now = system_times();
                let game_now = processor_times(&snap.game_pids);
                let memory = memory_usage(&snap.our_pids);
                let prev = baseline.as_ref();

                let parent_map: HashMap<u32, u32> = snap.tree.iter().copied().collect();
                let empty = HashMap::new();
                let prev_cpu = prev.map_or(&empty, |b| &b.cpu);
                let used = cores_by_part(prev_cpu, &snap.our_cpu, seconds, |pid| {
                    part_of_map(pid, ours, &parent_map, &parts, &browsers)
                });
                let total: f64 = used.iter().map(|(_, cores)| cores).sum();
                let threads = std::thread::available_parallelism().map_or(0, |n| n.get());
                let each = used
                    .iter()
                    .filter(|(_, cores)| *cores >= 0.005)
                    .map(|(part, cores)| format!("{part} {cores:.2}"))
                    .collect::<Vec<_>>()
                    .join(", ");

                let system = prev
                    .and_then(|b| b.system)
                    .zip(system_now)
                    .and_then(|((idle0, busy0), (idle1, busy1))| {
                        let (idle, busy) = (idle1.saturating_sub(idle0), busy1.saturating_sub(busy0));
                        (busy > 0).then(|| 100.0 * busy.saturating_sub(idle) as f64 / busy as f64)
                    })
                    .map_or(String::new(), |percent| format!("; the processor {percent:.0}% busy (every program)"));

                let prev_game_cpu = prev.map_or(&empty, |b| &b.game_cpu);
                let game_cpu: u64 = game_now
                    .iter()
                    .filter_map(|(pid, now)| prev_game_cpu.get(pid).map(|then| now.saturating_sub(*then)))
                    .sum();
                let system = if game_now.is_empty() {
                    system
                } else {
                    format!("{system}, the game {:.2} threads", game_cpu as f64 / 1e7 / seconds)
                };

                let mut gpu_busy_percent = None;
                let gpu_text = if collect_gpu {
                    if !gpu_tried {
                        gpu_tried = true;
                        gpu = GpuUse::open();
                        if gpu.is_none() {
                            crate::log!("the graphics card's use can't be read here (Windows' GPU counters)");
                        }
                    }
                    gpu.as_ref().and_then(|gpu| gpu.read()).map_or(String::new(), |used| {
                        gpu_busy_percent = Some(used.values().sum::<f64>().min(100.0));
                        gpu_said(&used, &snap.game_pids, &snap.our_pids)
                    })
                } else {
                    String::new()
                };

                let line = format!(
                    "performance, {seconds:.0} s sample (every 30 s): the game {game:.0} fps; WestPlay's screen in view {in_view}% of \
                     the time, {PAGE}{sent:.0} frames a second sent ({captured:.0} captured, {waited:.0} waited for the game); \
                     WestPlay used {total:.2} of {threads} processor threads ({each}){system}{gpu_text}, {:.0} ms CPU time; {memory}; the cab is drawn with \
                     {renderer}; resources: {resource_summary}",
                    total * seconds * 1000.0
                );

                // Roll this snapshot forward as the next window's baseline (zero duplicate syscalls).
                baseline = Some(WorkerBaseline { cpu: snap.our_cpu, system: system_now, game_cpu: game_now });

                if results
                    .send(CompletedLine {
                        line: Some(line),
                        seconds,
                        game_fps: snapshot_game_fps,
                        gpu_busy_percent,
                        ask_page_report: collect_gpu,
                    })
                    .is_err()
                {
                    return;
                }
            }
        }
    }
}

/// Heuristic for integrated, software, or entry-level GPUs that benefit from Auto Lite mode.
fn is_low_end_renderer(renderer: &str) -> bool {
    let lower = renderer.to_ascii_lowercase();
    const LOW_END: &[&str] = &[
        "swiftshader",
        "microsoft basic render",
        "llvmpipe",
        "intel(r) uhd",
        "intel(r) hd graphics",
        "intel(r) iris",
        "intel(r) graphics",
        "radeon(tm) graphics",
        "radeon vega",
        "mx150",
        "mx250",
        "mx350",
        "mx450",
        "gt 1030",
        "gtx 1050",
        "gtx 950",
        "gtx 960",
        "gtx 750",
        "rx 550",
        "rx 560",
    ];
    LOW_END.iter().any(|needle| lower.contains(needle))
}

/// The Windows build: capture delivers frames differently from one to another (on Windows 10 at full rate over a
/// page that doesn't change; on a player's PC, none).
fn windows_build() -> String {
    let key = w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");
    let build = registry_text(HKEY_LOCAL_MACHINE, key, w!("CurrentBuild"));
    let version = registry_text(HKEY_LOCAL_MACHINE, key, w!("DisplayVersion"));
    match (build, version) {
        (Some(build), Some(version)) => format!("build {build} ({version})"),
        (Some(build), None) => format!("build {build}"),
        (None, _) => "of an unknown build".into(),
    }
}

/// The displays in use, each with its rate: the cab's map draws more often on a fast one.
fn displays() -> String {
    let mut found = Vec::new();
    let mut index = 0;
    loop {
        let mut display = DISPLAY_DEVICEW { cb: size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
        // SAFETY: `display` is a local the call fills, its size said.
        if !unsafe { EnumDisplayDevicesW(None, index, &mut display, 0) }.as_bool() {
            break;
        }
        index += 1;
        if !display.StateFlags.contains(DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) {
            continue;
        }
        let mut mode = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
        let name = PCWSTR(display.DeviceName.as_ptr());
        // SAFETY: `name` is the display's, ended by a zero as Windows wrote it; `mode` is a local the call fills,
        // its size said.
        if unsafe { EnumDisplaySettingsW(name, ENUM_CURRENT_SETTINGS, &mut mode) }.as_bool() {
            found.push(format!("{}x{} at {} Hz", mode.dmPelsWidth, mode.dmPelsHeight, mode.dmDisplayFrequency));
        }
    }
    found.join(", ")
}

/// The renderer as the line says it: a software one named for what it means.
fn described(renderer: String) -> String {
    let software = ["SwiftShader", "Microsoft Basic Render", "llvmpipe"];
    if software.iter().any(|name| renderer.contains(name)) {
        format!("{renderer} (no GPU: Chromium draws on the processor)")
    } else {
        renderer
    }
}

/// Each process of a WebView2 profile, and the part of WestPlay it is.
fn parts_of(
    infos: &ICoreWebView2ProcessExtendedInfoCollection,
    profile: Profile,
    cab_host: &str,
) -> Vec<(u32, &'static str)> {
    let mut count = 0;
    // SAFETY: `count` is a local the call writes.
    if unsafe { infos.Count(&mut count) }.is_err() {
        return Vec::new();
    }
    (0..count)
        .filter_map(|index| {
            // SAFETY: an index below the collection's count.
            let info = unsafe { infos.GetValueAtIndex(index) }.ok()?;
            let (pid, kind) = process_of(&info)?;
            let part = match profile {
                Profile::Bilibili => "Bilibili",
                Profile::Ximalaya => "Ximalaya",
                Profile::Douyin => "Douyin",
                Profile::Hongguo => "Hongguo",
                Profile::NetEase => "NetEase",
                Profile::QQMusic => "QQ Music",
                Profile::AppleMusic => "Apple Music",
                Profile::Cab => match kind {
                    COREWEBVIEW2_PROCESS_KIND_BROWSER => "browser",
                    COREWEBVIEW2_PROCESS_KIND_GPU => "GPU",
                    COREWEBVIEW2_PROCESS_KIND_RENDERER => page_part_from_urls(&frame_sources(&info), cab_host),
                    _ => "helpers",
                },
            };
            Some((pid, part))
        })
        .collect()
}

/// What a renderer of the cab's profile draws, from the full URLs of its pages (separating `cluster.html` from `cabin.html`).
fn page_part_from_urls(urls: &[String], cab_host: &str) -> &'static str {
    if urls.iter().any(|url| {
        let lower = url.to_ascii_lowercase();
        lower.contains("/cluster.html") || lower.ends_with("/cluster")
    }) {
        return "cluster page";
    }
    let hosts: Vec<String> = urls.iter().filter_map(|url| host_of(url)).collect();
    page_part(&hosts, cab_host)
}

/// What a renderer of the cab's profile draws, from the hosts of its pages.
#[cfg_attr(not(test), allow(dead_code))]
fn page_part(hosts: &[String], cab_host: &str) -> &'static str {
    let matches_domain = |domain: &str| {
        hosts.iter().any(|host| {
            host == domain
                || (host.len() > domain.len()
                    && host.ends_with(domain)
                    && host.as_bytes()[host.len() - domain.len() - 1] == b'.')
        })
    };
    if hosts.iter().any(|host| host == cab_host) {
        "cab page"
    } else if matches_domain("youtube.com") {
        "YouTube"
    } else if matches_domain("bilibili.com") {
        "Bilibili"
    } else if matches_domain("ximalaya.com") {
        "Ximalaya"
    } else if matches_domain("douyin.com") {
        "Douyin"
    } else if matches_domain("hongguoduanju.com") {
        "Hongguo"
    } else if matches_domain("music.163.com") {
        "NetEase"
    } else if matches_domain("qq.com") {
        "QQ Music"
    } else {
        "other pages"
    }
}

fn process_of(info: &ICoreWebView2ProcessExtendedInfo) -> Option<(u32, COREWEBVIEW2_PROCESS_KIND)> {
    // SAFETY: plain queries; `pid` and `kind` are locals the calls write.
    unsafe {
        let process = info.ProcessInfo().ok()?;
        let (mut pid, mut kind) = (0, COREWEBVIEW2_PROCESS_KIND::default());
        process.ProcessId(&mut pid).ok()?;
        process.Kind(&mut kind).ok()?;
        Some((pid as u32, kind))
    }
}

/// The full URLs of the pages a renderer draws.
fn frame_sources(info: &ICoreWebView2ProcessExtendedInfo) -> Vec<String> {
    let mut urls = Vec::new();
    // SAFETY: plain queries of WebView2's own collection; the strings it writes are freed by `CoTaskMemPWSTR`.
    unsafe {
        let Ok(frames) = info.AssociatedFrameInfos() else { return urls };
        let Ok(frames) = frames.GetIterator() else { return urls };
        let mut more = BOOL::default();
        while frames.HasCurrent(&mut more).is_ok() && more.as_bool() {
            if let Ok(frame) = frames.GetCurrent() {
                let mut source = PWSTR::null();
                if frame.Source(&mut source).is_ok() {
                    urls.push(webview2_com::CoTaskMemPWSTR::from(source).to_string());
                }
            }
            if frames.MoveNext(&mut more).is_err() {
                break;
            }
        }
    }
    urls
}

/// The host of an address (`https://westplay.cabin/index.html`: `westplay.cabin`).
pub fn host_of(address: &str) -> Option<String> {
    let (_, rest) = address.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
    let host = host.split(':').next()?;
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// The processor time each part took between `before` and `after` (each process's, by its id), in cores over
/// `seconds`, the most first. A process new since `before` counts all its time.
fn cores_by_part<'a>(
    before: &HashMap<u32, u64>,
    after: &HashMap<u32, u64>,
    seconds: f64,
    part: impl Fn(u32) -> &'a str,
) -> Vec<(&'a str, f64)> {
    let mut parts: Vec<(&str, f64)> = Vec::new();
    for (&pid, &time) in after {
        let used = time.saturating_sub(before.get(&pid).copied().unwrap_or(0));
        let cores = used as f64 / 10_000_000.0 / seconds;
        let name = part(pid);
        match parts.iter_mut().find(|(each, _)| *each == name) {
            Some((_, sum)) => *sum += cores,
            None => parts.push((name, cores)),
        }
    }
    parts.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(b.0)));
    parts
}

/// What the page says with each line (state/frameMeter.ts `FrameReport`).
#[derive(Debug, Default, serde::Deserialize)]
struct PageReport {
    frames: f64,
    #[serde(default)]
    slow: f64,
    /// The seconds each screen was shown.
    #[serde(default)]
    screens: std::collections::BTreeMap<String, u32>,
}

/// The line with the page's frames in it (over `seconds`), those that came late, and the screens it showed, most
/// shown first (`None`: the page didn't say).
fn with_page(line: &str, report: Option<&PageReport>, seconds: f64) -> String {
    let page = report.map_or(String::new(), |report| {
        let mut screens: Vec<(&String, &u32)> = report.screens.iter().collect();
        screens.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
        let shown = screens
            .iter()
            // A screen's own name only (an app's id): nothing the player typed or played.
            .map(|(name, seconds)| {
                format!(
                    "{} {seconds} s",
                    name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect::<String>()
                )
            })
            .collect::<Vec<_>>()
            .join(", ");
        let shown = if shown.is_empty() { String::new() } else { format!(", showing {shown}") };
        format!(
            "the page drew {:.0} frames a second ({:.0} of them late, 50 ms or more){shown}, ",
            report.frames / seconds,
            report.slow
        )
    });
    line.replacen(PAGE, &page, 1)
}

/// How busy the graphics card's 3D engine was over the window, as Windows counts it for each process (process id →
/// percent of the time): all of it, the game's, and WestPlay's (`ours`).
fn gpu_said(used: &HashMap<u32, f64>, games: &[u32], ours: &[u32]) -> String {
    let all: f64 = used.values().sum();
    let of = |pids: &[u32]| pids.iter().filter_map(|pid| used.get(pid)).sum::<f64>();
    format!(
        "; the graphics card's 3D engine busy {:.0}% of the time (the game {:.0}%, WestPlay {:.0}%)",
        all.min(100.0),
        of(games),
        of(ours)
    )
}

/// The whole processor's idle time and its total time so far (kernel time includes idle), every core's, 100 ns
/// units: `GetSystemTimes`.
fn system_times() -> Option<(u64, u64)> {
    let ticks = |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: the times are locals it writes.
    unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).ok()? };
    Some((ticks(idle), ticks(kernel) + ticks(user)))
}

/// A single-pass ToolHelp snapshot of the system process table, resolving WestPlay's own process tree
/// (with reused-parent-PID filtering applied only to candidate descendants) and game PIDs together.
struct ProcessSnapshot {
    tree: Vec<(u32, u32)>,
    our_pids: Vec<u32>,
    our_cpu: HashMap<u32, u64>,
    game_pids: Vec<u32>,
}

fn snapshot_processes(ours: u32) -> ProcessSnapshot {
    let mut parents: Vec<(u32, u32)> = Vec::new();
    let mut game_pids: Vec<u32> = Vec::new();
    // SAFETY: a snapshot of the process list, walked with an entry sized as the calls require, then closed.
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return ProcessSnapshot { tree: parents, our_pids: vec![ours], our_cpu: HashMap::new(), game_pids };
        };
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            parents.push((entry.th32ProcessID, entry.th32ParentProcessID));
            let length = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..length]).to_ascii_lowercase();
            if name == "eurotrucks2.exe" || name == "amtrucks.exe" {
                game_pids.push(entry.th32ProcessID);
            }
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }

    // Only query `GetProcessTimes` on candidate descendants of `ours` instead of all ~400 OS processes.
    // This gives us both creation timestamps (to reject reused parent PIDs) and CPU times in one pass.
    let candidates = descendants(ours, &parents);
    let mut created: HashMap<u32, u64> = HashMap::with_capacity(candidates.len());
    let mut cpu_all: HashMap<u32, u64> = HashMap::with_capacity(candidates.len());
    for &pid in &candidates {
        if let Some((born, cpu)) = process_times(pid) {
            created.insert(pid, born);
            cpu_all.insert(pid, cpu);
        }
    }
    parents.retain(|&(pid, parent)| parent_precedes_child(pid, parent, &created));
    let our_pids = descendants(ours, &parents);
    let our_cpu = our_pids.iter().filter_map(|pid| cpu_all.get(pid).map(|&cpu| (*pid, cpu))).collect();
    ProcessSnapshot { tree: parents, our_pids, our_cpu, game_pids }
}

/// The game's processes (Euro Truck Simulator 2's, American Truck Simulator's), as Windows lists them now.
#[cfg(test)]
fn game_processes() -> Vec<u32> {
    snapshot_processes(std::process::id()).game_pids
}

/// The graphics card's 3D engines' use per process, as Windows counts it (`\GPU Engine(*)\Utilization Percentage`,
/// Task Manager's): over the time between two collections.
struct GpuUse {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

impl GpuUse {
    fn open() -> Option<Self> {
        let mut query = PDH_HQUERY::default();
        let mut counter = PDH_HCOUNTER::default();
        // SAFETY: a query of our own, its handles written into locals; closed as it's dropped.
        unsafe {
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 {
                return None;
            }
            if PdhAddEnglishCounterW(query, w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"), 0, &mut counter)
                != 0
            {
                let _ = PdhCloseQuery(query);
                return None;
            }
        }
        let gpu = Self { query, counter };
        gpu.collect();
        Some(gpu)
    }

    /// Counts from now.
    fn collect(&self) {
        // SAFETY: the query is ours and open.
        unsafe {
            let _ = PdhCollectQueryData(self.query);
        }
    }

    /// The use since the last [`GpuUse::collect`], per process (percent of the time), and counting from now.
    fn read(&self) -> Option<HashMap<u32, f64>> {
        // SAFETY: the query and counter are ours and open; the items are read within the buffer PDH filled, sized as it
        // asked, their names its strings within it.
        unsafe {
            if PdhCollectQueryData(self.query) != 0 {
                return None;
            }
            let (mut size, mut count) = (0u32, 0u32);
            let status = PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, None);
            if status != PDH_MORE_DATA || size == 0 {
                return None;
            }
            let item = size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
            let mut buffer = vec![PDH_FMT_COUNTERVALUE_ITEM_W::default(); (size as usize).div_ceil(item)];
            let status = PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut size,
                &mut count,
                Some(buffer.as_mut_ptr()),
            );
            if status != 0 {
                return None;
            }
            let mut used: HashMap<u32, f64> = HashMap::new();
            for item in buffer.iter().take(count as usize) {
                let Ok(name) = item.szName.to_string() else { continue };
                let Some(pid) = pid_of_engine(&name) else { continue };
                let value = item.FmtValue.Anonymous.doubleValue;
                if item.FmtValue.CStatus == 0 && value.is_finite() && value > 0.0 {
                    *used.entry(pid).or_default() += value;
                }
            }
            Some(used)
        }
    }
}

impl Drop for GpuUse {
    fn drop(&mut self) {
        // SAFETY: the query is ours; closed once.
        unsafe {
            let _ = PdhCloseQuery(self.query);
        }
    }
}

/// The process an engine counter's instance is of (`pid_1234_luid_0x0_0xA0AAED6_phys_0_eng_0_engtype_3D`).
fn pid_of_engine(instance: &str) -> Option<u32> {
    instance.strip_prefix("pid_")?.split('_').next()?.parse().ok()
}

/// The part of WestPlay a process is: the app itself, the part WebView2 named it, else by the browser it's
/// under. A WebView2 browser WestPlay started that isn't one of the host's (`browsers`) is the companion
/// window's own (Tauri's), and so is everything under it; the rest is "other" (a process WebView2 hasn't
/// named yet, or can't: older runtimes).
#[cfg(test)]
fn part_of(
    pid: u32,
    ours: u32,
    parents: &[(u32, u32)],
    named: &HashMap<u32, &'static str>,
    browsers: &[u32],
) -> &'static str {
    let parent_map: HashMap<u32, u32> = parents.iter().copied().collect();
    part_of_map(pid, ours, &parent_map, named, browsers)
}

fn part_of_map(
    pid: u32,
    ours: u32,
    parent_of: &HashMap<u32, u32>,
    named: &HashMap<u32, &'static str>,
    browsers: &[u32],
) -> &'static str {
    if pid == ours {
        return "WestPlay app";
    }
    if let Some(part) = named.get(&pid) {
        return part;
    }
    // Up to the process WestPlay started itself: a browser (the tree is shallow; a loop isn't followed).
    let mut at = pid;
    for _ in 0..16 {
        let Some(&parent) = parent_of.get(&at) else { break };
        if parent == ours {
            return if browsers.contains(&at) { "other" } else { "companion" };
        }
        if parent == at {
            break;
        }
        at = parent;
    }
    "other"
}

fn parent_precedes_child(pid: u32, parent: u32, created: &HashMap<u32, u64>) -> bool {
    match (created.get(&pid), created.get(&parent)) {
        (Some(child), Some(parent)) => child >= parent,
        _ => true,
    }
}

/// WestPlay's processes: its own and every one started from it (WebView2's), at any depth.
#[cfg(test)]
fn processes() -> Vec<u32> {
    snapshot_processes(std::process::id()).our_pids
}

/// `root` and every process below it in `parents` (each process's id and its parent's), in O(N) time.
fn descendants(root: u32, parents: &[(u32, u32)]) -> Vec<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::with_capacity(parents.len());
    for &(pid, parent) in parents {
        if pid != parent {
            children.entry(parent).or_default().push(pid);
        }
    }
    let mut seen = std::collections::HashSet::new();
    seen.insert(root);
    let mut found = vec![root];
    let mut at = 0;
    while at < found.len() {
        let parent = found[at];
        if let Some(kids) = children.get(&parent) {
            for &kid in kids {
                if seen.insert(kid) {
                    found.push(kid);
                }
            }
        }
        at += 1;
    }
    found
}

#[cfg(test)]
pub(crate) fn isolated_memory_sample() -> String {
    memory_usage(&processes())
}

/// Aggregate private memory once per PID. Public working sets double-count Chromium's shared pages.
fn memory_usage(pids: &[u32]) -> String {
    let (mut private, mut resident, mut measured, mut resident_measured) = (0u64, 0u64, 0usize, 0usize);
    for &pid in pids {
        // SAFETY: query-only handle owned by this call; each local counter has the documented size and
        // layout prefix. Handles close after both queries, including either failure.
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid) else { continue };
            let mut counters = PROCESS_MEMORY_COUNTERS_EX2 {
                cb: size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32,
                ..Default::default()
            };
            if GetProcessMemoryInfo(process, &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS, counters.cb)
                .is_ok()
            {
                private += counters.PrivateUsage as u64;
                resident += counters.PrivateWorkingSetSize as u64;
                measured += 1;
                resident_measured += 1;
            } else {
                // Older Windows releases expose commit but not private resident memory through this API.
                let mut older = PROCESS_MEMORY_COUNTERS_EX {
                    cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
                    ..Default::default()
                };
                if GetProcessMemoryInfo(process, &mut older as *mut _ as *mut PROCESS_MEMORY_COUNTERS, older.cb).is_ok()
                {
                    private += older.PrivateUsage as u64;
                    measured += 1;
                }
            }
            let _ = CloseHandle(process);
        }
    }
    let mib = 1024.0 * 1024.0;
    format!(
        "processes {}; private bytes {:.1} MiB ({measured}/{} measured); private working set {:.1} MiB ({resident_measured}/{} measured)",
        pids.len(),
        private as f64 / mib,
        pids.len(),
        resident as f64 / mib,
        pids.len()
    )
}

/// Each process's processor time so far (100 ns units); one that can't be opened is left out.
fn processor_times(pids: &[u32]) -> HashMap<u32, u64> {
    pids.iter().filter_map(|&pid| process_times(pid).map(|(_, cpu)| (pid, cpu))).collect()
}

fn process_times(pid: u32) -> Option<(u64, u64)> {
    let ticks = |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    // SAFETY: query-only handle owned here and closed on both success and failure. All output times
    // are local FILETIMEs with the layout GetProcessTimes expects.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let (mut created, mut exited, mut kernel, mut user) = Default::default();
        let read = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user);
        let _ = CloseHandle(process);
        read.ok()?;
        Some((ticks(created), ticks(kernel) + ticks(user)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reused_parent_pids_do_not_adopt_older_unrelated_processes() {
        let created = HashMap::from([(1, 100), (2, 200), (3, 50), (4, 250)]);
        let mut parents = vec![(1, 0), (2, 1), (3, 2), (4, 2)];
        parents.retain(|&(pid, parent)| parent_precedes_child(pid, parent, &created));
        assert_eq!(descendants(1, &parents), [1, 2, 4]);
    }

    #[test]
    fn this_pc_says_its_windows_build() {
        let build = windows_build();
        println!("this PC: Windows {build}; displays {}", displays());
        assert!(build.starts_with("build "), "{build}");
    }

    #[test]
    fn a_process_tree_is_followed_to_any_depth() {
        // 1 starts 2 (the browser), which starts 3 and 4; 5 is someone else's; 6 claims to be its own parent.
        let parents = [(2, 1), (3, 2), (4, 2), (5, 9), (6, 6), (1, 0)];
        let mut found = descendants(1, &parents);
        found.sort();
        assert_eq!(found, [1, 2, 3, 4]);
    }

    #[test]
    fn processor_time_is_summed_by_part_in_cores() {
        let before = HashMap::from([(1, 0), (2, 10_000_000), (3, 0)]);
        // Over 10 s: 1 took 6 s, 2 took 2 s, 3 took 1 s, 4 is new and took 2 s.
        let after = HashMap::from([(1, 60_000_000), (2, 30_000_000), (3, 10_000_000), (4, 20_000_000)]);
        let parts = cores_by_part(&before, &after, 10.0, |pid| if pid == 1 { "cab page" } else { "GPU" });
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].0, "cab page");
        assert!((parts[0].1 - 0.6).abs() < 1e-9);
        assert!((parts[1].1 - 0.5).abs() < 1e-9);
    }

    #[test]
    fn pages_are_named_by_what_they_are() {
        assert_eq!(host_of("https://westplay.cabin/index.html").as_deref(), Some("westplay.cabin"));
        assert_eq!(host_of("http://localhost:5173/?game=off").as_deref(), Some("localhost"));
        assert_eq!(host_of("about:blank"), None);
        let hosts = |list: &[&str]| list.iter().map(|host| host.to_string()).collect::<Vec<_>>();
        assert_eq!(page_part(&hosts(&["westplay.cabin"]), "westplay.cabin"), "cab page");
        assert_eq!(page_part(&hosts(&["www.youtube.com"]), "westplay.cabin"), "YouTube");
        assert_eq!(page_part(&hosts(&["music.youtube.com"]), "westplay.cabin"), "YouTube");
        assert_eq!(page_part(&hosts(&["www.bilibili.com"]), "westplay.cabin"), "Bilibili");
        assert_eq!(page_part(&hosts(&["www.ximalaya.com"]), "westplay.cabin"), "Ximalaya");
        assert_eq!(page_part(&hosts(&["www.douyin.com"]), "westplay.cabin"), "Douyin");
        assert_eq!(page_part(&hosts(&["hongguoduanju.com"]), "westplay.cabin"), "Hongguo");
        assert_eq!(page_part(&hosts(&["music.163.com"]), "westplay.cabin"), "NetEase");
        assert_eq!(page_part(&hosts(&["y.qq.com"]), "westplay.cabin"), "QQ Music");
        assert_eq!(page_part(&hosts(&["accounts.google.com"]), "westplay.cabin"), "other pages");
    }

    #[test]
    fn names_the_companion_windows_processes_by_its_browser() {
        // WestPlay (1) started the cab's browser (2, the host's) and the companion's (5); each started its
        // renderers. WebView2 named the cab's browser and its renderer 3; 4 it hasn't named yet.
        let parents = [(1, 0), (2, 1), (3, 2), (4, 2), (5, 1), (6, 5), (7, 6), (9, 8)];
        let named = HashMap::from([(2, "browser"), (3, "cab page")]);
        let part = |pid| part_of(pid, 1, &parents, &named, &[2]);
        assert_eq!(part(1), "WestPlay app");
        assert_eq!(part(3), "cab page");
        assert_eq!(part(4), "other");
        assert_eq!([part(5), part(6), part(7)], ["companion"; 3]);
        // Not WestPlay's at all, or a loop in the list: other.
        assert_eq!(part(9), "other");
        assert_eq!(part_of(7, 1, &[(7, 7)], &named, &[2]), "other");
    }

    #[test]
    fn the_pages_frames_go_in_the_line_once_it_says_them() {
        let line = format!("the time, {PAGE}30 frames a second sent");
        let report: PageReport =
            serde_json::from_str(r#"{"frames":580,"slow":12,"screens":{"home":3,"maps":7}}"#).unwrap();
        assert_eq!(
            with_page(&line, Some(&report), 10.0),
            "the time, the page drew 58 frames a second (12 of them late, 50 ms or more), showing maps 7 s, home 3 s, \
             30 frames a second sent"
        );
        assert_eq!(with_page(&line, None, 10.0), "the time, 30 frames a second sent");
    }

    #[test]
    fn says_how_busy_the_graphics_card_was_and_whose_it_was() {
        assert_eq!(pid_of_engine("pid_1234_luid_0x00000000_0x0A0AAED6_phys_0_eng_0_engtype_3D"), Some(1234));
        assert_eq!(pid_of_engine("luid_0x0_phys_0"), None);
        let used = HashMap::from([(10, 80.0), (20, 6.5), (21, 2.0), (30, 4.0)]);
        assert_eq!(
            gpu_said(&used, &[10], &[20, 21]),
            "; the graphics card's 3D engine busy 92% of the time (the game 80%, WestPlay 8%)"
        );
    }

    /// The whole processor's use, read on this PC.
    #[test]
    fn reads_the_whole_processors_use() {
        let (idle0, total0) = system_times().unwrap();
        // Something to count.
        let until = Instant::now() + Duration::from_millis(300);
        while Instant::now() < until {
            std::hint::black_box(0u64.wrapping_add(1));
        }
        let (idle1, total1) = system_times().unwrap();
        assert!(total1 > total0 && idle1 >= idle0 && total1 - total0 >= idle1 - idle0);
    }

    /// Windows' GPU counters, read on this PC.
    #[test]
    #[ignore = "reads this PC's counters"]
    fn reads_the_graphics_cards_use() {
        let gpu = GpuUse::open().expect("counters");
        std::thread::sleep(Duration::from_secs(2));
        let used = gpu.read().expect("read");
        println!("3D engine use by process: {used:?}; the game's: {:?}", game_processes());
    }

    #[test]
    fn a_software_renderer_says_so() {
        assert!(described("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))".into()).contains("no GPU"));
        assert!(!described("ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 SUPER)".into()).contains("no GPU"));
    }

    #[test]
    fn identifies_integrated_and_software_renderers_as_low_end() {
        assert!(is_low_end_renderer("ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11)"));
        assert!(is_low_end_renderer("ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11)"));
        assert!(is_low_end_renderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))"));
        assert!(is_low_end_renderer("ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Ti Direct3D11)"));
        assert!(!is_low_end_renderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11)"));
        assert!(!is_low_end_renderer("ANGLE (AMD, AMD Radeon RX 7800 XT Direct3D11)"));
    }

    #[test]
    fn thirty_second_log_cadence_scales_page_fps_across_full_window() {
        assert_eq!(WINDOW, Duration::from_secs(10));
        assert_eq!(LOG_EVERY_WINDOWS, 3);
        let full_window_secs = WINDOW.as_secs_f64() * f64::from(LOG_EVERY_WINDOWS);
        assert!((full_window_secs - 30.0).abs() < 1e-9);
        // 900 page frames over 30 s must report 30 fps (not 90 fps from a 10 s sub-window denominator).
        let line = format!("sample: {PAGE}30 frames a second sent");
        let report: PageReport = serde_json::from_str(r#"{"frames":900,"slow":3,"screens":{"dashboard":30}}"#).unwrap();
        let formatted = with_page(&line, Some(&report), full_window_secs);
        assert!(formatted.contains("the page drew 30 frames a second (3 of them late"), "{formatted}");
    }
}
