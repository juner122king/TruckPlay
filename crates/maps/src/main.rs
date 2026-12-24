//! WestPlay's map builder (`westplay-maps.exe`): builds the one map WestPlay asks for, in a process of its own
//! (westplay_setup::map_builder). The request is a JSON line on the standard input; how it goes, a JSON line each
//! on the standard output; anything that ends it unasked (a panic, a native crash, memory that couldn't be had) on
//! the standard error, which WestPlay keeps in its log.
//!
//! Uses `mimalloc` directly as its global allocator to eliminate multi-threaded allocation contention across build
//! workers without per-allocation runtime dispatch overhead.

use std::fmt::Write as _;
use std::io::{BufRead, Write};

use westplay_setup::map_builder::{self, Failure, Request, Said};
use westplay_shared::crash;
use windows::Win32::Storage::FileSystem::{FlushFileBuffers, WriteFile};
use windows::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE};
use windows::Win32::System::Diagnostics::Debug::{EXCEPTION_POINTERS, SetUnhandledExceptionFilter};

#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// The build's latest panic of its own, its message and where (`at file:line`): a panic on a build's thread panics the
/// thread waiting on it too, whose payload ("a scoped thread panicked") is all `catch_unwind` gets, and said nothing of
/// what went wrong (the review of 2026-11-11). The latest, not the first: a file's reader that panics is guarded
/// (`westplay_mapdata`'s readers: the file's error, its mod left out) and the build goes on, so an earlier one may
/// not be what ended it.
static LAST_PANIC: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
/// The payload of a panic of a thread waiting on one that panicked: never what went wrong.
const SCOPED: &str = "a scoped thread panicked";

/// Keeps each panic's message ([`LAST_PANIC`]) but a waiting thread's, then lets Rust's own hook write it to the
/// standard error as before.
fn keep_last_panic() {
    let rust = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|text| (*text).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned());
        if let Some(message) = message.filter(|message| message != SCOPED) {
            let at = info.location().map_or(String::new(), |at| format!(", at {}:{}", at.file(), at.line()));
            *LAST_PANIC.lock().unwrap_or_else(|e| e.into_inner()) = Some(format!("{message}{at}"));
        }
        rust(info);
    }));
}

fn main() {
    catch_crashes();
    keep_last_panic();
    let mut line = String::new();
    if std::io::stdin().lock().read_line(&mut line).is_err() {
        fail("no request on the standard input");
    }
    let request: Request = serde_json::from_str(&line).unwrap_or_else(|error| fail(&format!("not a request: {error}")));
    // Faster: every thread, more drawn at once while the memory has room (as WestPlay's own builds did).
    let _effort = request.fast.then(|| {
        let total = total_memory().unwrap_or(0);
        westplay_mapdata::threads::Effort::full(westplay_mapdata::threads::room_on(total, free_memory))
    });
    let mut out = std::io::stdout().lock();
    let mut say = |said: Said| {
        let _ = serde_json::to_writer(&mut out, &said);
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    };
    // A panic while building ends the build, said as its failure with what it was (as WestPlay's own builds say
    // it): ended unasked instead, WestPlay could say only the last line Rust writes, "note: run with
    // `RUST_BACKTRACE=1`…", which players sent (2026-11-10), the panic itself above it.
    let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        map_builder::build(&request, None, &mut say, &memory)
    }));
    let ended = built.unwrap_or_else(|panic| {
        // The latest panic's own words: the one that ended the build may be only the thread waiting on it.
        let what = LAST_PANIC
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .or_else(|| panic.downcast_ref::<&str>().map(|text| (*text).to_owned()))
            .or_else(|| panic.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "an error WestPlay didn't expect".into());
        Said::Failed(Failure::Error { error: format!("WestPlay couldn't make it ({what})") })
    });
    say(ended);
}

/// Ends the process, saying why on the standard error.
fn fail(why: &str) -> ! {
    eprintln!("westplay-maps: {why}");
    std::process::exit(2)
}

/// This process's memory, its private bytes (bytes).
fn memory() -> Option<u64> {
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;
    let mut counters =
        PROCESS_MEMORY_COUNTERS_EX { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
    // SAFETY: `counters` is a local with its size set, read as the larger form the size says it is.
    unsafe {
        GetProcessMemoryInfo(GetCurrentProcess(), (&raw mut counters).cast::<PROCESS_MEMORY_COUNTERS>(), counters.cb)
    }
    .ok()?;
    Some(counters.PrivateUsage as u64)
}

/// What the PC has free now, bytes: the least of its free memory and what Windows can still lend (an allocation past
/// that fails, whatever is free).
fn free_memory() -> Option<u64> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: `status` is a local with its size set, as the call requires.
    unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
    Some(status.ullAvailPhys.min(status.ullAvailPageFile))
}

/// The PC's memory in all (bytes).
fn total_memory() -> Option<u64> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: `status` is a local with its size set, as the call requires.
    unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
    Some(status.ullTotalPhys)
}

/// A native crash said on the standard error (WestPlay keeps it in its log): what it was and whose code it was in.
fn catch_crashes() {
    // SAFETY: `on_crash` is this executable's own, valid for the process's life.
    unsafe {
        SetUnhandledExceptionFilter(Some(on_crash));
    }
}

/// # Safety
/// Called by Windows with the exception's pointers, as the process is failing: no locks, no memory taken.
unsafe extern "system" fn on_crash(info: *const EXCEPTION_POINTERS) -> i32 {
    /// Windows' `EXCEPTION_CONTINUE_SEARCH`: its own handling goes on (the process ends).
    const CONTINUE_SEARCH: i32 = 0;
    // SAFETY: Windows' pointers to the exception, only read; the standard error, written once.
    unsafe {
        if let Some(record) = info.as_ref().and_then(|info| info.ExceptionRecord.as_ref())
            && let Ok(stderr) = GetStdHandle(STD_ERROR_HANDLE)
        {
            let mut line = crash::Line::new();
            let _ = line.write_str("westplay-maps crashed: ");
            crash::describe(record, &mut line);
            let _ = line.write_str("\n");
            let _ = WriteFile(stderr, Some(line.as_bytes()), None, None);
            let _ = FlushFileBuffers(stderr);
        }
    }
    CONTINUE_SEARCH
}

#[cfg(test)]
mod panic_tests {
    use super::*;

    #[test]
    fn a_panic_on_a_builds_thread_is_said_in_its_own_words() {
        keep_last_panic();
        // A panic caught and handled first (a file's reader, guarded): not what's said of the build's end.
        let _ = std::panic::catch_unwind(|| panic!("a guarded reader's"));
        let ended = std::panic::catch_unwind(|| {
            std::thread::scope(|scope| {
                scope.spawn(|| panic!("model 7 can't be read"));
            });
        });
        let panic = ended.expect_err("the scope ends with the thread's panic");
        assert_eq!(panic.downcast_ref::<&str>(), Some(&"a scoped thread panicked"), "all catch_unwind is given");
        let last = LAST_PANIC.lock().unwrap().clone().expect("the panic kept");
        assert!(last.starts_with("model 7 can't be read, at "), "{last}");
        assert!(last.contains("main.rs:"), "{last}");
    }
}
