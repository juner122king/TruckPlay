//! The plugin's mapping of the shared bridge (see `westplay-shared`).

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use westplay_shared::{Bridge, BridgeMapping};

use crate::log;

static MAPPING: OnceLock<Option<BridgeMapping>> = OnceLock::new();

/// Returns Windows monotonic uptime in milliseconds (`GetTickCount64`), avoiding QPC syscalls on hot paths.
#[inline]
pub fn tick_count_ms() -> u64 {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetTickCount64() -> u64;
    }
    // SAFETY: `GetTickCount64` is a stateless kernel32 query taking no arguments.
    unsafe { GetTickCount64() }
}

/// The bridge, mapped on first use. `None` if the shared memory could not be created.
/// `None` too when the app that opened it is of another version ([`BridgeMapping::matches`]): version is
/// verified once during initialization so hot callers never re-check it.
pub fn get() -> Option<&'static Bridge> {
    MAPPING
        .get_or_init(|| match BridgeMapping::open() {
            Ok(mapping) => {
                if !mapping.matches() {
                    let theirs = mapping.bridge().version.load(Ordering::Relaxed);
                    log!(
                        "bridge: the app's version {theirs} isn't this plugin's {}: not used",
                        westplay_shared::BRIDGE_VERSION
                    );
                    return None;
                }
                Some(mapping)
            }
            Err(e) => {
                log!("bridge: shared memory unavailable: {e}");
                None
            }
        })
        .as_ref()
        .map(BridgeMapping::bridge)
}

/// The app counts as gone when its heartbeat has not changed for this long (milliseconds).
const HOST_TIMEOUT_MS: u64 = 2_000;
/// Sentinel indicating no host heartbeat value has been observed yet.
const HEARTBEAT_UNSEEN: u64 = u64::MAX;

/// The last heartbeat value seen from the app.
static LAST_HEARTBEAT: AtomicU64 = AtomicU64::new(HEARTBEAT_UNSEEN);
/// Monotonic `GetTickCount64().max(1)` timestamp when `LAST_HEARTBEAT` last changed (`0` = never changed since first sight).
static LAST_CHANGED_MS: AtomicU64 = AtomicU64::new(0);

/// Whether the app is running: its heartbeat changed within the last [`HOST_TIMEOUT_MS`].
/// Lock-free and zero-syscall (`GetTickCount64` reads `KUSER_SHARED_DATA`).
pub fn host_alive() -> bool {
    let Some(bridge) = get() else { return false };
    let heartbeat = bridge.host.heartbeat.load(Ordering::Acquire);
    let now = tick_count_ms().max(1);
    let seen = LAST_HEARTBEAT.load(Ordering::Acquire);
    if heartbeat != seen {
        // The first value seen proves nothing: it may be left over from an app that has quit.
        if LAST_HEARTBEAT.compare_exchange(seen, heartbeat, Ordering::AcqRel, Ordering::Acquire).is_ok()
            && seen != HEARTBEAT_UNSEEN
        {
            LAST_CHANGED_MS.store(now, Ordering::Release);
            return true;
        }
    }
    let changed = LAST_CHANGED_MS.load(Ordering::Acquire);
    changed != 0 && now.saturating_sub(changed) <= HOST_TIMEOUT_MS
}

/// Cached native parking camera priority flag, updated by `telemetry` whenever truck identity or gear changes.
static NATIVE_CAMERA_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Updates [`NATIVE_CAMERA_ACTIVE`] without touching the atomic cache line when unchanged.
#[inline]
pub fn set_native_camera_active(active: bool) {
    if NATIVE_CAMERA_ACTIVE.load(Ordering::Relaxed) != active {
        NATIVE_CAMERA_ACTIVE.store(active, Ordering::Release);
    }
}

/// Whether the native parking camera currently has priority. Shared by drawing and input, without changing
/// the app's screen preference, playback, or current page.
#[inline]
pub fn native_camera_active() -> bool {
    NATIVE_CAMERA_ACTIVE.load(Ordering::Acquire)
}

/// Whether WestPlay is on the truck's screen: the app is running, the player hasn't switched it off, the
/// truck is supported, and its native camera does not currently have priority.
pub fn screen_on() -> bool {
    let Some(bridge) = get() else { return false };
    host_alive()
        && crate::screens::on_supported_truck()
        && !native_camera_active()
        && bridge.host.screen_enabled.load(Ordering::Acquire) == 1
}
