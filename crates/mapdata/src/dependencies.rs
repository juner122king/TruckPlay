//! Content observations of the virtual filesystem, independent of archive packaging.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

pub const VERSION: u32 = 1;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Dependencies {
    pub version: u32,
    pub queries: BTreeMap<String, String>,
    pub stable: bool,
    /// Optional reads failed: the resulting map is usable but cannot be certified current.
    #[serde(default)]
    pub unreadable: bool,
}

#[derive(Default)]
pub struct Recorder {
    enabled: AtomicBool,
    state: Mutex<Option<Dependencies>>,
}

impl Recorder {
    pub fn start(&self) {
        *self.state.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Dependencies { version: VERSION, queries: BTreeMap::new(), stable: true, unreadable: false });
        self.enabled.store(true, Ordering::Release);
    }

    pub fn record(&self, operation: &str, path: &str, value: String) {
        if !self.enabled() {
            return;
        }
        let key = format!("{operation}:{}", path.trim_start_matches('/'));
        self.record_key(key, value);
    }

    pub fn record_key(&self, key: String, value: String) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(deps) = state.as_mut() {
            if value.starts_with("error:") {
                deps.unreadable = true;
            }
            if let Some(previous) = deps.queries.insert(key, value.clone())
                && previous != value
            {
                deps.stable = false;
            }
        }
    }

    /// Merges a batch of `(key, value)` observations under a single lock acquisition.
    pub fn record_batch(&self, entries: impl IntoIterator<Item = (String, String)>) {
        if !self.enabled() {
            return;
        }
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(deps) = state.as_mut() {
            for (key, value) in entries {
                if value.starts_with("error:") {
                    deps.unreadable = true;
                }
                if let Some(previous) = deps.queries.insert(key, value.clone())
                    && previous != value
                {
                    deps.stable = false;
                }
            }
        }
    }

    pub fn value(&self, key: &str) -> Option<String> {
        if !self.enabled() {
            return None;
        }
        self.state.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|s| s.queries.get(key).cloned())
    }

    #[inline]
    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    pub fn snapshot(&self) -> Option<Dependencies> {
        if !self.enabled() {
            return None;
        }
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Streams multiple byte slices directly into SHA-256 without copying into a temporary buffer.
pub fn optional_digest_chunks(chunks: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    for chunk in chunks {
        hasher.update(chunk);
    }
    format!("sha256:{:x}", hasher.finalize())
}

/// Streams a JSON-serializable value directly into SHA-256 without allocating a serialized `Vec<u8>`.
pub fn json_digest<T: Serialize + ?Sized>(value: &T) -> String {
    struct HashWriter(Sha256);
    impl io::Write for HashWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.update(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut writer = HashWriter(Sha256::new());
    serde_json::to_writer(&mut writer, value).expect("in-memory sha256 writer cannot fail");
    format!("{:x}", writer.0.finalize())
}

pub fn optional_digest(bytes: Option<&[u8]>) -> String {
    bytes.map_or_else(|| "missing".into(), |bytes| format!("sha256:{}", digest(bytes)))
}

/// Metadata is a fast invalidation hint, never the persisted content identity.
pub fn input_stamp(paths: &[std::path::PathBuf]) -> String {
    struct StampHasher {
        hasher: Sha256,
        buf: String,
        any: bool,
    }
    impl StampHasher {
        fn push_line(&mut self, write_fn: impl FnOnce(&mut String)) {
            if self.any {
                self.hasher.update(b"\n");
            }
            self.any = true;
            self.buf.clear();
            write_fn(&mut self.buf);
            self.hasher.update(self.buf.as_bytes());
        }
    }
    fn visit(
        path: &std::path::Path,
        out: &mut StampHasher,
        visiting: &mut std::collections::HashSet<std::path::PathBuf>,
    ) {
        match std::fs::metadata(path) {
            Ok(m) => {
                let at =
                    m.modified().ok().and_then(|v| v.duration_since(std::time::UNIX_EPOCH).ok()).map(|v| v.as_nanos());
                out.push_line(|s| {
                    let _ = write!(s, "{}:{}:{at:?}:{}", path.to_string_lossy(), m.len(), m.is_dir());
                });
                if m.is_dir() {
                    // The virtual filesystem follows folder-mod links too. Include their targets,
                    // but stop cycles so a junction cannot make metadata discovery recurse forever.
                    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
                    if !visiting.insert(real.clone()) {
                        out.push_line(|s| s.push_str("directory-cycle"));
                        return;
                    }
                    match std::fs::read_dir(path) {
                        Ok(children) => {
                            let mut children: Vec<_> = children
                                .filter_map(|child| match child {
                                    Ok(child) => Some(child),
                                    Err(error) => {
                                        out.push_line(|s| {
                                            let _ = write!(s, "directory-entry-error:{:?}", error.kind());
                                        });
                                        None
                                    }
                                })
                                .collect();
                            children.sort_by_key(|child| child.path());
                            for child in children {
                                visit(&child.path(), out, visiting);
                            }
                        }
                        Err(error) => out.push_line(|s| {
                            let _ = write!(s, "directory-error:{:?}", error.kind());
                        }),
                    }
                    visiting.remove(&real);
                }
            }
            Err(e) => out.push_line(|s| {
                let _ = write!(s, "{}:error:{:?}", path.to_string_lossy(), e.kind());
            }),
        }
    }
    let mut out = StampHasher { hasher: Sha256::new(), buf: String::with_capacity(256), any: false };
    let mut visiting = std::collections::HashSet::new();
    for path in paths {
        visit(path, &mut out, &mut visiting);
    }
    format!("{:x}", out.hasher.finalize())
}
