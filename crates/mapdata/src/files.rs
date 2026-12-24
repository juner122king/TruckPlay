//! The game's file system: archives mounted on top of each other, a later one's files replacing an
//! earlier one's at the same path (the base game first, then its DLCs, then mods). Each is the game's
//! own `.scs` archive ([`crate::archive`]), or a folder extracted from one (for development).

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::archive::{Archive, ArchiveError, HashMap64, IdentityBuildHasher};
use crate::texture::Texture;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
static VERIFIED_READS: AtomicU64 = AtomicU64::new(0);
static VERIFIED_BYTES: AtomicU64 = AtomicU64::new(0);
pub fn verification_bytes() -> u64 {
    VERIFIED_BYTES.load(Ordering::Relaxed)
}
static VERIFIED_HITS: AtomicU64 = AtomicU64::new(0);
pub fn verification_totals() -> (u64, u64) {
    (VERIFIED_READS.load(Ordering::Relaxed), VERIFIED_HITS.load(Ordering::Relaxed))
}

/// One mounted archive.
pub enum Mount {
    Archive(Archive),
    Folder(PathBuf),
}

impl Mount {
    fn name(&self) -> &Path {
        match self {
            Self::Archive(archive) => archive.path(),
            Self::Folder(path) => path,
        }
    }
}

/// A path that couldn't be read from a mount (or, with no path, a mount that couldn't be opened).
#[derive(Debug)]
pub struct FileError {
    pub path: String,
    pub mount: PathBuf,
    pub error: ArchiveError,
}

impl fmt::Display for FileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // No path: the mount itself couldn't be opened.
        if self.path.is_empty() {
            write!(f, "{}: {}", self.mount.display(), self.error)
        } else {
            write!(f, "{} in {}: {}", self.path, self.mount.display(), self.error)
        }
    }
}

impl std::error::Error for FileError {}

/// The base game's archives, in the order they're mounted; DLCs follow ([`GameFiles::install`]). Its trucks'
/// interiors and screens (`base_vehicle`) and its default settings (`base_cfg`) included.
pub const BASE_ARCHIVES: [&str; 8] =
    ["base", "base_map", "base_share", "base_vehicle", "base_cfg", "core", "def", "locale"];

/// Lazily built O(1) override index across unsalted `.scs` archives when many mounts are stacked.
enum MountIndex {
    Linear,
    Indexed {
        /// Highest unsalted archive index containing any entry (file or directory) at this hash.
        any_by_hash: HashMap64<usize>,
        /// Highest unsalted archive index containing a non-directory entry (file/texture) at this hash.
        file_by_hash: HashMap64<usize>,
        /// Mount indices that cannot be indexed by unsalted CityHash64 (folder mounts and salted archives), ascending.
        dynamic_mounts: Vec<usize>,
    },
}

const INDEX_MOUNT_THRESHOLD: usize = 8;

pub struct GameFiles {
    /// Earliest first.
    mounts: Vec<Mount>,
    override_index: OnceLock<MountIndex>,
    recorder: crate::dependencies::Recorder,
    initial_stamp: Mutex<Option<String>>,
    /// The files that couldn't be read or understood, which what's made from them is made without
    /// ([`Self::note_unread`]): by path, why.
    unread: Mutex<BTreeMap<String, String>>,
}

/// The files a map was made without, as they couldn't be read or understood ([`GameFiles::note_unread`]): how many,
/// and the first few by path (each its mount and why).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Unread {
    pub count: usize,
    pub first: Vec<String>,
}

/// How many of the files a map was made without are named ([`Unread::first`]).
const UNREAD_NAMED: usize = 10;

impl GameFiles {
    /// `mounts` in mount order: a file in a later one replaces the same path in an earlier one.
    pub fn new(mounts: Vec<Mount>) -> Self {
        Self {
            mounts,
            override_index: OnceLock::new(),
            recorder: Default::default(),
            initial_stamp: Default::default(),
            unread: Mutex::default(),
        }
    }

    fn index(&self) -> &MountIndex {
        self.override_index.get_or_init(|| {
            if self.mounts.len() < INDEX_MOUNT_THRESHOLD {
                return MountIndex::Linear;
            }
            let total_entries: usize = self
                .mounts
                .iter()
                .map(|m| match m {
                    Mount::Archive(a) if a.salt() == 0 => a.len(),
                    _ => 0,
                })
                .sum();
            let cap = (total_entries / 2).max(1024);
            let mut any_by_hash = HashMap64::with_capacity_and_hasher(cap, IdentityBuildHasher);
            let mut file_by_hash = HashMap64::with_capacity_and_hasher(cap, IdentityBuildHasher);
            let mut dynamic_mounts = Vec::new();
            for (idx, mount) in self.mounts.iter().enumerate() {
                match mount {
                    Mount::Archive(archive) if archive.salt() == 0 => {
                        for (hash, is_dir) in archive.entry_flags() {
                            any_by_hash.insert(hash, idx);
                            if !is_dir {
                                file_by_hash.insert(hash, idx);
                            }
                        }
                    }
                    _ => dynamic_mounts.push(idx),
                }
            }
            MountIndex::Indexed { any_by_hash, file_by_hash, dynamic_mounts }
        })
    }

    /// Notes that `path` couldn't be read or understood (`why`), so what it holds is left out: a definition, a
    /// prefab's descriptor. They were skipped without a word: a mod's road looks or junctions gone, nothing said
    /// (the review of 2026-11-11, M9).
    pub fn note_unread(&self, path: &str, why: &dyn fmt::Display) {
        let from = self.source(path).map_or_else(|| "?".to_owned(), |mount| mount.display().to_string());
        let mut unread = self.unread.lock().unwrap_or_else(|e| e.into_inner());
        unread.entry(path.to_owned()).or_insert_with(|| format!("{path} in {from}: {why}"));
    }

    /// The files noted unread so far ([`Self::note_unread`]).
    pub fn unread(&self) -> Unread {
        let unread = self.unread.lock().unwrap_or_else(|e| e.into_inner());
        Unread { count: unread.len(), first: unread.values().take(UNREAD_NAMED).cloned().collect() }
    }

    /// The game as installed in `dir` (the folder with `base.scs`): the base game's archives, then
    /// every DLC's (`dlc_*.scs`), alphabetically. (Which DLCs the player owns is still to be checked:
    /// Steam keeps only those, but other stores may differ.)
    pub fn install(dir: &Path) -> Result<Self, FileError> {
        Self::mounted(dir, ".scs", |path| {
            Archive::open(path).map(Mount::Archive).map_err(|error| FileError {
                path: String::new(),
                mount: path.to_owned(),
                error,
            })
        })
    }

    /// The game in `dir`: its archives if it has them (the install folder, with `base.scs`), otherwise
    /// folders extracted from them ([`Self::extracted`]).
    pub fn open(dir: &Path) -> Result<Self, FileError> {
        if dir.join("base.scs").is_file() { Self::install(dir) } else { Self::extracted(dir) }
    }

    /// The same, from archives extracted into folders named after them (`base/`, `dlc_fr/`…), for
    /// development. A missing base archive's folder is skipped.
    pub fn extracted(dir: &Path) -> Result<Self, FileError> {
        Self::mounted(dir, "", |path| Ok(Mount::Folder(path.to_owned())))
    }

    fn mounted(
        dir: &Path,
        extension: &str,
        mount: impl Fn(&Path) -> Result<Mount, FileError>,
    ) -> Result<Self, FileError> {
        let io_error = |error| FileError { path: String::new(), mount: dir.to_owned(), error: ArchiveError::Io(error) };
        let mut dlcs: Vec<PathBuf> = std::fs::read_dir(dir)
            .map_err(io_error)?
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                let Some(name) = path.file_name().and_then(|name| name.to_str()) else { return false };
                let kind = if extension.is_empty() { path.is_dir() } else { path.is_file() };
                name.starts_with("dlc_") && name.ends_with(extension) && kind
            })
            .collect();
        dlcs.sort();
        let base = BASE_ARCHIVES.iter().map(|name| dir.join(format!("{name}{extension}"))).filter(|path| path.exists());
        let mounts = base.chain(dlcs).map(|path| mount(&path)).collect::<Result<_, _>>()?;
        Ok(Self::new(mounts))
    }

    pub fn mounts(&self) -> &[Mount] {
        &self.mounts
    }

    /// Enables dependency capture only for map generation.
    pub fn track_dependencies(&self) {
        self.recorder.start();
        *self.initial_stamp.lock().unwrap_or_else(|e| e.into_inner()) = Some(self.input_stamp());
    }
    pub fn input_stamp(&self) -> String {
        crate::dependencies::input_stamp(&self.mounts.iter().map(|m| m.name().to_path_buf()).collect::<Vec<_>>())
    }
    pub fn inputs_unchanged(&self) -> bool {
        self.mounts.iter().all(|m| match m {
            Mount::Archive(a) => a.unchanged(),
            _ => true,
        }) && self
            .initial_stamp
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_none_or(|stamp| *stamp == self.input_stamp())
    }
    pub fn dependencies(&self) -> Option<crate::dependencies::Dependencies> {
        self.recorder.snapshot()
    }

    fn observed<T>(
        &self,
        op: &str,
        path: &str,
        value: Result<T, FileError>,
        hash: impl FnOnce(&T) -> String,
    ) -> Result<T, FileError> {
        if self.recorder.enabled() {
            let digest = match &value {
                Ok(value) => hash(value),
                Err(error) => format!("error:{}", error.error),
            };
            self.recorder.record(op, path, digest);
        }
        value
    }
    pub fn read(&self, path: &str) -> Result<Option<Vec<u8>>, FileError> {
        self.observed("read", path, self.read_untracked(path), |v| crate::dependencies::optional_digest(v.as_deref()))
    }
    pub fn read_texture(&self, path: &str) -> Result<Option<Texture>, FileError> {
        self.observed("texture", path, self.read_texture_untracked(path), |v| match v {
            None => "missing".into(),
            Some(t) => {
                let mut head = [0u8; 8];
                head[0..4].copy_from_slice(&t.width.to_le_bytes());
                head[4..8].copy_from_slice(&t.height.to_le_bytes());
                crate::dependencies::optional_digest_chunks(&[&head, &t.rgba])
            }
        })
    }
    pub fn read_texture_top(&self, path: &str) -> Result<Option<crate::archive::RawTexture>, FileError> {
        self.observed("textureTop", path, self.read_texture_top_untracked(path), |v| match v {
            None => "missing".into(),
            Some(t) => {
                let mut head = [0u8; 20];
                head[0..4].copy_from_slice(&t.width.to_le_bytes());
                head[4..8].copy_from_slice(&t.height.to_le_bytes());
                head[8..12].copy_from_slice(&t.format.to_le_bytes());
                head[12..20].copy_from_slice(&(t.row_alignment as u64).to_le_bytes());
                crate::dependencies::optional_digest_chunks(&[&head, &t.data])
            }
        })
    }
    pub fn list(&self, path: &str) -> Result<Vec<String>, FileError> {
        self.observed("list", path, self.list_untracked(path), crate::dependencies::json_digest)
    }
    pub fn dirs(&self, path: &str) -> Result<Vec<String>, FileError> {
        self.observed("dirs", path, self.dirs_untracked(path), crate::dependencies::json_digest)
    }
    /// Replay queries so new overrides, directories and previously missing files count too.
    pub fn verify_dependencies(&self, expected: &crate::dependencies::Dependencies) -> Result<bool, FileError> {
        self.verify_dependencies_cached(expected, false, None)
    }
    pub fn verify_dependencies_cached(
        &self,
        expected: &crate::dependencies::Dependencies,
        allow_cache: bool,
        stop: Option<&AtomicBool>,
    ) -> Result<bool, FileError> {
        const MAX_CACHE_ENTRIES: usize = 200_000;
        const EVICT_BATCH: usize = 50_000;
        #[derive(Default)]
        struct VerifyCache {
            map: HashMap<String, String>,
            order: VecDeque<String>,
        }
        impl VerifyCache {
            fn insert_batch(&mut self, entries: Vec<(String, String)>) {
                for (key, value) in entries {
                    if self.map.insert(key.clone(), value).is_none() {
                        self.order.push_back(key);
                    }
                }
                if self.map.len() > MAX_CACHE_ENTRIES {
                    let target = MAX_CACHE_ENTRIES.saturating_sub(EVICT_BATCH);
                    while self.map.len() > target {
                        let Some(oldest) = self.order.pop_front() else {
                            self.map.clear();
                            break;
                        };
                        self.map.remove(&oldest);
                    }
                }
            }
        }
        static CACHE: OnceLock<Mutex<VerifyCache>> = OnceLock::new();
        let cache = CACHE.get_or_init(Default::default);
        if expected.version != crate::dependencies::VERSION
            || !expected.stable
            || expected.unreadable
            || expected.queries.is_empty()
        {
            return Ok(false);
        }
        let initial_stamp = self.input_stamp();
        *self.initial_stamp.lock().unwrap_or_else(|e| e.into_inner()) = Some(initial_stamp.clone());
        // Precompute each archive mount's stamp once (eliminates O(queries) repeated filesystem stat calls).
        let mount_stamps: Vec<Option<String>> = if allow_cache {
            self.mounts
                .iter()
                .map(|m| match m {
                    Mount::Archive(a) => {
                        let path = a.path();
                        Some(format!(
                            "{}:{}",
                            path.to_string_lossy(),
                            crate::dependencies::input_stamp(&[path.to_path_buf()])
                        ))
                    }
                    Mount::Folder(_) => None,
                })
                .collect()
        } else {
            Vec::new()
        };
        let queries: Vec<(&str, &str)> = expected.queries.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        let next = AtomicUsize::new(0);
        let mismatch = AtomicBool::new(false);
        let cancelled = AtomicBool::new(false);
        let first_error: Mutex<Option<FileError>> = Mutex::new(None);
        let threads = crate::threads::for_a_build().min(queries.len().div_ceil(16).max(1));

        std::thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(|| {
                    let mut local_cache_inserts: Vec<(String, String)> = Vec::new();
                    let mut local_folder_stamps: HashMap<PathBuf, String> = HashMap::new();
                    loop {
                        if mismatch.load(Ordering::Acquire) || cancelled.load(Ordering::Acquire) {
                            break;
                        }
                        if stop.is_some_and(|s| s.load(Ordering::Acquire)) {
                            cancelled.store(true, Ordering::Release);
                            break;
                        }
                        let idx = next.fetch_add(1, Ordering::Relaxed);
                        let Some(&(key, expected_val)) = queries.get(idx) else { break };
                        let Some((op, path)) = key.split_once(':') else {
                            mismatch.store(true, Ordering::Release);
                            break;
                        };
                        let cache_key = if allow_cache {
                            let identity = if op == "read" {
                                match self.mount_index(path) {
                                    Some(mount_idx) => match &mount_stamps[mount_idx] {
                                        Some(precomputed) => precomputed.clone(),
                                        None => {
                                            let source = self.mounts[mount_idx].name();
                                            let input = source.join(path.trim_start_matches('/'));
                                            local_folder_stamps
                                                .entry(input.clone())
                                                .or_insert_with(|| {
                                                    format!(
                                                        "{}:{}",
                                                        source.to_string_lossy(),
                                                        crate::dependencies::input_stamp(&[input])
                                                    )
                                                })
                                                .clone()
                                        }
                                    },
                                    None => initial_stamp.clone(),
                                }
                            } else {
                                initial_stamp.clone()
                            };
                            let key_str = format!("{identity}:{key}");
                            let cached = cache.lock().unwrap_or_else(|e| e.into_inner()).map.get(&key_str).cloned();
                            if let Some(value) = cached {
                                VERIFIED_HITS.fetch_add(1, Ordering::Relaxed);
                                if value != expected_val {
                                    mismatch.store(true, Ordering::Release);
                                    break;
                                }
                                continue;
                            }
                            Some(key_str)
                        } else {
                            None
                        };
                        VERIFIED_READS.fetch_add(1, Ordering::Relaxed);
                        let (bytes, actual_digest) = match op {
                            "read" => match self.read_untracked(path) {
                                Ok(v) => {
                                    (v.as_ref().map_or(0, Vec::len), crate::dependencies::optional_digest(v.as_deref()))
                                }
                                Err(err) => {
                                    first_error.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(err);
                                    mismatch.store(true, Ordering::Release);
                                    break;
                                }
                            },
                            "texture" => match self.read_texture_untracked(path) {
                                Ok(v) => {
                                    let len = v.as_ref().map_or(0, |t| t.rgba.len());
                                    let digest = match v {
                                        None => "missing".into(),
                                        Some(t) => {
                                            let mut head = [0u8; 8];
                                            head[0..4].copy_from_slice(&t.width.to_le_bytes());
                                            head[4..8].copy_from_slice(&t.height.to_le_bytes());
                                            crate::dependencies::optional_digest_chunks(&[&head, &t.rgba])
                                        }
                                    };
                                    (len, digest)
                                }
                                Err(err) => {
                                    first_error.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(err);
                                    mismatch.store(true, Ordering::Release);
                                    break;
                                }
                            },
                            "textureTop" => match self.read_texture_top_untracked(path) {
                                Ok(v) => {
                                    let len = v.as_ref().map_or(0, |t| t.data.len());
                                    let digest = match v {
                                        None => "missing".into(),
                                        Some(t) => {
                                            let mut head = [0u8; 20];
                                            head[0..4].copy_from_slice(&t.width.to_le_bytes());
                                            head[4..8].copy_from_slice(&t.height.to_le_bytes());
                                            head[8..12].copy_from_slice(&t.format.to_le_bytes());
                                            head[12..20].copy_from_slice(&(t.row_alignment as u64).to_le_bytes());
                                            crate::dependencies::optional_digest_chunks(&[&head, &t.data])
                                        }
                                    };
                                    (len, digest)
                                }
                                Err(err) => {
                                    first_error.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(err);
                                    mismatch.store(true, Ordering::Release);
                                    break;
                                }
                            },
                            "list" => match self.list_untracked(path) {
                                Ok(v) => (v.iter().map(String::len).sum(), crate::dependencies::json_digest(&v)),
                                Err(err) => {
                                    first_error.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(err);
                                    mismatch.store(true, Ordering::Release);
                                    break;
                                }
                            },
                            "dirs" => match self.dirs_untracked(path) {
                                Ok(v) => (v.iter().map(String::len).sum(), crate::dependencies::json_digest(&v)),
                                Err(err) => {
                                    first_error.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(err);
                                    mismatch.store(true, Ordering::Release);
                                    break;
                                }
                            },
                            _ => {
                                mismatch.store(true, Ordering::Release);
                                break;
                            }
                        };
                        VERIFIED_BYTES.fetch_add(bytes as u64, Ordering::Relaxed);
                        if let Some(cache_key) = cache_key {
                            local_cache_inserts.push((cache_key, actual_digest.clone()));
                        }
                        if actual_digest != expected_val {
                            mismatch.store(true, Ordering::Release);
                            break;
                        }
                    }
                    if !local_cache_inserts.is_empty() {
                        cache.lock().unwrap_or_else(|e| e.into_inner()).insert_batch(local_cache_inserts);
                    }
                });
            }
        });

        if cancelled.load(Ordering::Acquire) {
            return Err(FileError {
                path: String::new(),
                mount: PathBuf::new(),
                error: ArchiveError::Io(std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled")),
            });
        }
        if let Some(err) = first_error.into_inner().unwrap_or_else(|e| e.into_inner()) {
            return Err(err);
        }
        if mismatch.load(Ordering::Acquire) {
            return Ok(false);
        }
        Ok(self.inputs_unchanged())
    }

    /// Where a game path is read from (the latest mount that has it: an archive's path, or a folder's), so a
    /// file that can't be understood names the mod it came from.
    pub fn source(&self, path: &str) -> Option<&Path> {
        self.mount_index(path).map(|index| self.mounts[index].name())
    }

    /// Of `paths`, the mount the highest of them is read from (the latest mount that has any of them): the one that
    /// overrides the others' (a sector's `.base` from a mod over the game's `.data`: the mod broke the pair).
    pub fn topmost_source(&self, paths: &[&str]) -> Option<&Path> {
        paths.iter().filter_map(|path| self.mount_index(path)).max().map(|index| self.mounts[index].name())
    }

    /// The place among the mounts of the latest that has `path`.
    fn mount_index(&self, path: &str) -> Option<usize> {
        match self.index() {
            MountIndex::Linear => self.mounts.iter().rposition(|mount| match mount {
                Mount::Archive(archive) => archive.contains(path),
                Mount::Folder(root) => root.join(path.trim_start_matches('/')).is_file(),
            }),
            MountIndex::Indexed { any_by_hash, dynamic_mounts, .. } => {
                let h = crate::archive::path_hash(path);
                let base_idx = any_by_hash.get(&h).copied();
                for &idx in dynamic_mounts.iter().rev() {
                    if base_idx.is_some_and(|b| idx < b) {
                        break;
                    }
                    let has = match &self.mounts[idx] {
                        Mount::Archive(archive) => archive.contains(path),
                        Mount::Folder(root) => root.join(path.trim_start_matches('/')).is_file(),
                    };
                    if has {
                        return Some(idx);
                    }
                }
                base_idx
            }
        }
    }

    /// Mounts `mount` over everything mounted so far (a mod: its files replace the same paths below it).
    pub fn mount(&mut self, mount: Mount) {
        self.mounts.push(mount);
        self.override_index = OnceLock::new();
    }

    /// Reads a game path such as `/def/world/road_look.sii` (leading slash optional): from the latest
    /// mount that has it, `None` if none does.
    fn read_untracked(&self, path: &str) -> Result<Option<Vec<u8>>, FileError> {
        if let MountIndex::Indexed { file_by_hash, dynamic_mounts, .. } = self.index() {
            let h = crate::archive::path_hash(path);
            let base_idx = file_by_hash.get(&h).copied();
            for &idx in dynamic_mounts.iter().rev() {
                if base_idx.is_some_and(|b| idx < b) {
                    break;
                }
                let mount = &self.mounts[idx];
                let read = match mount {
                    Mount::Archive(archive) => archive.read(path),
                    Mount::Folder(root) => match std::fs::read(root.join(path.trim_start_matches('/'))) {
                        Ok(bytes) => Ok(Some(bytes)),
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                        Err(_) if root.join(path.trim_start_matches('/')).is_dir() => Ok(None),
                        Err(error) => Err(ArchiveError::Io(error)),
                    },
                };
                match read {
                    Ok(Some(bytes)) => return Ok(Some(bytes)),
                    Ok(None) => {}
                    Err(error) => return Err(file_error(path, mount, error)),
                }
            }
            if let Some(idx) = base_idx {
                let mount = &self.mounts[idx];
                if let Mount::Archive(archive) = mount {
                    return archive.read_by_hash(h).map_err(|error| file_error(path, mount, error));
                }
            }
            return Ok(None);
        }
        for mount in self.mounts.iter().rev() {
            let read = match mount {
                Mount::Archive(archive) => archive.read(path),
                Mount::Folder(root) => match std::fs::read(root.join(path.trim_start_matches('/'))) {
                    Ok(bytes) => Ok(Some(bytes)),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                    // A folder at the path: no file there.
                    Err(_) if root.join(path.trim_start_matches('/')).is_dir() => Ok(None),
                    Err(error) => Err(ArchiveError::Io(error)),
                },
            };
            match read {
                Ok(Some(bytes)) => return Ok(Some(bytes)),
                Ok(None) => {}
                Err(error) => return Err(file_error(path, mount, error)),
            }
        }
        Ok(None)
    }

    /// A texture's top level as stored ([`crate::archive::Archive::read_texture_top`]), from the latest archive
    /// that has it (not from extracted folders: there, the `.dds` beside the `.tobj` is the picture).
    fn read_texture_top_untracked(&self, path: &str) -> Result<Option<crate::archive::RawTexture>, FileError> {
        if let MountIndex::Indexed { any_by_hash, dynamic_mounts, .. } = self.index() {
            let h = crate::archive::path_hash(path);
            let base_idx = any_by_hash.get(&h).copied();
            for &idx in dynamic_mounts.iter().rev() {
                if base_idx.is_some_and(|b| idx < b) {
                    break;
                }
                let mount = &self.mounts[idx];
                if let Mount::Archive(archive) = mount
                    && archive.contains(path)
                {
                    return archive.read_texture_top(path).map_err(|error| file_error(path, mount, error));
                }
            }
            if let Some(idx) = base_idx {
                let mount = &self.mounts[idx];
                if let Mount::Archive(archive) = mount {
                    return archive.read_texture_top_by_hash(h).map_err(|error| file_error(path, mount, error));
                }
            }
            return Ok(None);
        }
        for mount in self.mounts.iter().rev() {
            if let Mount::Archive(archive) = mount
                && archive.contains(path)
            {
                return archive.read_texture_top(path).map_err(|error| file_error(path, mount, error));
            }
        }
        Ok(None)
    }

    /// Reads a texture (a `.tobj` path) from the latest mount that has it: from an archive's texture entry,
    /// or in an extracted folder from the `.dds` file beside its `.tobj`.
    fn read_texture_untracked(&self, path: &str) -> Result<Option<Texture>, FileError> {
        if let MountIndex::Indexed { any_by_hash, dynamic_mounts, .. } = self.index() {
            let h = crate::archive::path_hash(path);
            let base_idx = any_by_hash.get(&h).copied();
            for &idx in dynamic_mounts.iter().rev() {
                if base_idx.is_some_and(|b| idx < b) {
                    break;
                }
                let mount = &self.mounts[idx];
                let read = match mount {
                    Mount::Archive(archive) if archive.contains(path) => archive.read_texture(path),
                    Mount::Archive(_) => Ok(None),
                    Mount::Folder(root) => {
                        let dds = root.join(path.trim_start_matches('/')).with_extension("dds");
                        match std::fs::read(&dds) {
                            Ok(bytes) => Texture::from_dds(&bytes)
                                .map(Some)
                                .map_err(|what| ArchiveError::Unsupported { hash: 0, what }),
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                            Err(error) => Err(ArchiveError::Io(error)),
                        }
                    }
                };
                match read {
                    Ok(Some(texture)) => return Ok(Some(texture)),
                    Ok(None) => {}
                    Err(error) => return Err(file_error(path, mount, error)),
                }
            }
            if let Some(idx) = base_idx {
                let mount = &self.mounts[idx];
                if let Mount::Archive(archive) = mount {
                    return archive.read_texture_by_hash(h).map_err(|error| file_error(path, mount, error));
                }
            }
            return Ok(None);
        }
        for mount in self.mounts.iter().rev() {
            let read = match mount {
                Mount::Archive(archive) if archive.contains(path) => archive.read_texture(path),
                Mount::Archive(_) => Ok(None),
                Mount::Folder(root) => {
                    let dds = root.join(path.trim_start_matches('/')).with_extension("dds");
                    match std::fs::read(&dds) {
                        Ok(bytes) => Texture::from_dds(&bytes)
                            .map(Some)
                            .map_err(|what| ArchiveError::Unsupported { hash: 0, what }),
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                        Err(error) => Err(ArchiveError::Io(error)),
                    }
                }
            };
            match read {
                Ok(Some(texture)) => return Ok(Some(texture)),
                Ok(None) => {}
                Err(error) => return Err(file_error(path, mount, error)),
            }
        }
        Ok(None)
    }

    /// The names of the files directly in a game directory, across all mounts, sorted.
    fn list_untracked(&self, dir: &str) -> Result<Vec<String>, FileError> {
        self.names(dir, false)
    }

    /// The names of the directories directly in a game directory, across all mounts, sorted.
    fn dirs_untracked(&self, dir: &str) -> Result<Vec<String>, FileError> {
        self.names(dir, true)
    }

    fn names(&self, dir: &str, dirs: bool) -> Result<Vec<String>, FileError> {
        let mut names = BTreeSet::new();
        for mount in &self.mounts {
            match mount {
                Mount::Archive(archive) => {
                    let listing = archive.list(dir).map_err(|error| file_error(dir, mount, error))?;
                    names.extend(
                        listing.into_iter().flat_map(|listing| if dirs { listing.dirs } else { listing.files }),
                    );
                }
                Mount::Folder(root) => {
                    let entries = match std::fs::read_dir(root.join(dir.trim_start_matches('/'))) {
                        Ok(entries) => entries,
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                        Err(error) => return Err(file_error(dir, mount, ArchiveError::Io(error))),
                    };
                    for entry in entries {
                        let entry = entry.map_err(|error| file_error(dir, mount, ArchiveError::Io(error)))?;
                        let kind = entry.metadata().map_err(|error| file_error(dir, mount, ArchiveError::Io(error)))?;
                        if if dirs { kind.is_dir() } else { kind.is_file() } {
                            names.insert(entry.file_name().to_string_lossy().into_owned());
                        }
                    }
                }
            }
        }
        Ok(names.into_iter().collect())
    }
}

fn file_error(path: &str, mount: &Mount, error: ArchiveError) -> FileError {
    FileError { path: path.to_owned(), mount: mount.name().to_owned(), error }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TempDir;

    #[test]
    fn names_the_mount_a_path_is_read_from() {
        let (game, a_mod) = (TempDir::new(), TempDir::new());
        for (root, file) in
            [(&game.path, "map/europe/sec+0011+0001.base"), (&a_mod.path, "map/europe/sec+0011+0001.base")]
        {
            std::fs::create_dir_all(root.join("map/europe")).unwrap();
            std::fs::write(root.join(file), b"sector").unwrap();
        }
        std::fs::write(game.path.join("map/europe/sec+0000+0000.base"), b"sector").unwrap();
        let files = GameFiles::new(vec![Mount::Folder(game.path.clone()), Mount::Folder(a_mod.path.clone())]);
        // The mod's own sector comes from the mod; the one it leaves alone, from the game.
        assert_eq!(files.source("/map/europe/sec+0011+0001.base"), Some(a_mod.path.as_path()));
        assert_eq!(files.source("map/europe/sec+0000+0000.base"), Some(game.path.as_path()));
        assert_eq!(files.source("map/europe/sec+0099+0099.base"), None);
    }

    #[test]
    fn names_the_mount_that_overrides_the_others_of_a_pair() {
        // The game has a sector's .base and .data; a mod brings its own .base alone (the review of 2026-11-11, C4c:
        // the pair's error was blamed on the .data's mount, the game's, so no mod was left out and the map failed).
        let (game, a_mod) = (TempDir::new(), TempDir::new());
        for root in [&game.path, &a_mod.path] {
            std::fs::create_dir_all(root.join("map/europe")).unwrap();
        }
        for file in ["map/europe/sec+0001+0001.base", "map/europe/sec+0001+0001.data"] {
            std::fs::write(game.path.join(file), b"game").unwrap();
        }
        std::fs::write(a_mod.path.join("map/europe/sec+0001+0001.base"), b"mod").unwrap();
        let files = GameFiles::new(vec![Mount::Folder(game.path.clone()), Mount::Folder(a_mod.path.clone())]);
        let pair = ["map/europe/sec+0001+0001.base", "map/europe/sec+0001+0001.data"];
        assert_eq!(files.source(pair[1]), Some(game.path.as_path()), "the .data alone: the game's");
        assert_eq!(files.topmost_source(&pair), Some(a_mod.path.as_path()), "the pair: the mod's, over it");
        // The other way round, and both the game's.
        std::fs::remove_file(a_mod.path.join(pair[0])).unwrap();
        std::fs::write(a_mod.path.join(pair[1]), b"mod").unwrap();
        assert_eq!(files.topmost_source(&pair), Some(a_mod.path.as_path()));
        std::fs::remove_file(a_mod.path.join(pair[1])).unwrap();
        assert_eq!(files.topmost_source(&pair), Some(game.path.as_path()));
        assert_eq!(files.topmost_source(&["map/europe/none.base"]), None);
    }

    #[test]
    fn verify_dependencies_cached_exits_early_on_first_mismatch() {
        let dir = TempDir::new();
        std::fs::create_dir_all(dir.path.join("def")).unwrap();
        let files = GameFiles::new(vec![Mount::Folder(dir.path.clone())]);
        files.track_dependencies();
        let total = 256usize;
        for i in 0..total {
            let rel = format!("def/file_{i:03}.sii");
            std::fs::write(dir.path.join(&rel), format!("v1-{i}")).unwrap();
            assert!(files.read(&rel).unwrap().is_some());
        }
        let expected = files.dependencies().unwrap();
        assert!(files.verify_dependencies_cached(&expected, false, None).unwrap());

        // Mutate the leading files so whichever worker grabs the first batch immediately triggers early exit.
        for i in 0..32 {
            std::fs::write(dir.path.join(format!("def/file_{i:03}.sii")), "mutated").unwrap();
        }
        let (reads_before, _) = verification_totals();
        assert!(!files.verify_dependencies_cached(&expected, false, None).unwrap());
        let (reads_after, _) = verification_totals();
        assert!(
            (reads_after - reads_before) < (total as u64 / 2),
            "expected early exit, got {} reads out of {total}",
            reads_after - reads_before
        );
    }
}
