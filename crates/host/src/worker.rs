//! A worker's thread ending with its handle: the host's watches (the weather's, the route's, the maps') each run on
//! a thread of their own, their handles held by the host's run. A run ends (WestPlay stopping, or the host started
//! again: the cab moved to another GPU, its browser gone) and its handles go; a thread that only ended on failing to
//! send went on as long as it had nothing new to send, beside the next run's (a player's log, 2026-11-07: two of
//! everything, his map built twice at once into one folder).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

struct Signal {
    ended: AtomicBool,
    lock: Mutex<bool>,
    wake: Condvar,
}

/// Held by a worker's handle: dropped, its thread is told to end ([`Ended`]).
pub(crate) struct Ending(Arc<Signal>);

/// The worker thread's side: whether its handle is gone.
#[derive(Clone)]
pub(crate) struct Ended(Arc<Signal>);

/// A handle's [`Ending`] and its thread's [`Ended`].
pub(crate) fn ending() -> (Ending, Ended) {
    let signal = Arc::new(Signal { ended: AtomicBool::new(false), lock: Mutex::new(false), wake: Condvar::new() });
    (Ending(signal.clone()), Ended(signal))
}

impl Ended {
    pub(crate) fn now(&self) -> bool {
        self.0.ended.load(Ordering::Acquire)
    }

    /// Sleeps up to `duration`, waking immediately if [`Ending`] is dropped.
    pub(crate) fn sleep(&self, duration: Duration) {
        if self.now() {
            return;
        }
        let guard = self.0.lock.lock().unwrap_or_else(|e| e.into_inner());
        if !*guard {
            let _ = self.0.wake.wait_timeout_while(guard, duration, |ended| !*ended);
        }
    }
}

impl Drop for Ending {
    fn drop(&mut self) {
        self.0.ended.store(true, Ordering::Release);
        *self.0.lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.0.wake.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_thread_hears_its_handle_go() {
        let (ending, ended) = ending();
        let thread = std::thread::spawn(move || {
            while !ended.now() {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        });
        drop(ending);
        thread.join().unwrap();
    }
}
