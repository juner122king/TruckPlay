//! The cab's mark (`westplay_shared::CAB_MARK_WIDTH`), in tablet trucks' and own-screen cars' dashboard scripts.
//!
//! The camera system takes the cab being drawn for the camera in it: the game draws a truck's screen scripts every
//! frame the camera is in the cab, wherever the player looks, and never from outside. A truck whose screen is
//! WestPlay's tells it by that screen; WestPlay's tablet can't, being drawn with the cab's models, left out as the
//! player looks away from it (owner 2026-10-25: the music muffled as the head turned in the interior; "either you
//! are in the interior, or you are not"). Every interior has a dashboard script (its cluster's display,
//! `dashboard_path`), drawn as the screens' are: the mark, a fully transparent image a unit square in its corner,
//! goes in each, and the plugin sees it drawn as it sees the screens.
//!
//! A script is the game's own or a mod's, and one path may be in several installed mods (a dashboard mod over the
//! game's, two trucks' mods bringing one script): which the game uses depends on the profile played. So a script
//! is marked only where every copy installed is the same, and the game, any mod, gets it back with the mark;
//! otherwise it's left as it is, and that truck's cab is told by its screen alone, as before.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use westplay_mapdata::archive::Archive;
use westplay_mapdata::files::{GameFiles, Mount};
use westplay_mapdata::sii;

use crate::tablet::{self, Spot};

/// The mark's texture's name, beside the screens' (`game_mod::SCREEN_DIR`).
pub(crate) const TEXTURE: &str = "cab_mark";
/// The dashboard scripts the mod has the mark in, a path a line: what [`current`] compares.
pub(crate) const LIST: &str = "material/ui/westplay/cab_marks.txt";

/// The dashboard scripts to have the mark in, and those left as they are.
#[derive(Debug, Default, PartialEq)]
pub struct Marks {
    /// Each script's path and its text with the mark.
    pub scripts: Vec<(String, Vec<u8>)>,
    /// A script left as it is: its path and why.
    pub left: Vec<(String, String)>,
}

impl Marks {
    /// The list kept in the mod ([`LIST`]).
    pub(crate) fn list(&self) -> String {
        self.scripts.iter().map(|(path, _)| format!("{path}\n")).collect()
    }
}

/// The marks for the trucks the tablet goes in: the game's (`game`, the installed game mounted) and `mod_trucks`
/// (the installed mods': `tablet::mod_trucks`), their dashboard scripts read from the game and `mods` (the installed
/// mods' files, archives or folders, active in a profile or not), each as `profiles` load it (each profile's active
/// mods' files, as it lists them: the last over the others). Also marks official cars with their own screen:
/// their native parking display can hide WestPlay's GPS group while the driver remains inside the cab.
pub fn for_tablet(game: &GameFiles, mods: &[PathBuf], mod_trucks: &[Spot], profiles: &[Vec<PathBuf>]) -> Marks {
    let opened = tablet::open_mods(mods);
    for_tablet_with_opened(game, &opened, None, mod_trucks, profiles)
}

/// [`for_tablet`] reusing already-opened mod mounts ([`tablet::open_mods`]) and optionally pre-scanned
/// vanilla tablet spots (`own_trucks`).
pub fn for_tablet_with_opened(
    game: &GameFiles,
    opened_mods: &[(PathBuf, GameFiles)],
    own_trucks: Option<&[Spot]>,
    mod_trucks: &[Spot],
    profiles: &[Vec<PathBuf>],
) -> Marks {
    let owned;
    let own = match own_trucks {
        Some(spots) => spots,
        None => {
            owned = tablet::trucks(game).unwrap_or_default();
            &owned
        }
    };
    let mut trucks: BTreeSet<&str> = own.iter().chain(mod_trucks).map(|spot| spot.truck.as_str()).collect();
    for car in own_screen_cars() {
        trucks.insert(car);
    }
    marks(game, opened_mods, &trucks, profiles)
}

/// Official cars whose own-screen integration needs a cab mark even without a tablet accessory slot.
fn own_screen_cars() -> impl Iterator<Item = &'static str> {
    crate::trucks::ATS_TRUCKS.iter().filter_map(|truck| match truck.source {
        crate::trucks::Source::Car(id) if truck.layout.is_some() => Some(id),
        _ => None,
    })
}

/// The marks for `trucks`' interiors' dashboard scripts, from `game` and `mods` (each mounted alone, by its files).
///
/// Only the game's own scripts are marked, in the game's own copy: never a mod's script, nor a mod's copy of a game
/// script (owner 2026-11-16: WestPlay works on no vehicle it doesn't support but for the tablet; WestPlay's mod is
/// mounted on TruckersMP too, where the player's mods aren't, and a Škoda car mod's script replaced TruckersMP's own
/// Škoda Superb's there and stopped the game). A mod truck naming a game script (the PGR the game's Scania
/// dashboard) gets it marked. Marked when every profile loads the game's copy (`profiles`: each one's active mods'
/// files, the last over the others; the game's own under them all): a copy only an inactive mod has is never loaded
/// and doesn't count (owner 2026-11-06: a VNL 2025 dashboard mod installed from the Workshop, active in no profile,
/// kept the mark out of the VNL 2025 and its tablet's music muffled). No profile loading any (no profile yet): marked
/// if every installed copy is the game's.
fn marks(game: &GameFiles, mods: &[(PathBuf, GameFiles)], trucks: &BTreeSet<&str>, profiles: &[Vec<PathBuf>]) -> Marks {
    let sources = || std::iter::once(game).chain(mods.iter().map(|(_, files)| files));
    let paths: BTreeSet<String> = sources().flat_map(|files| dashboards(files, trucks)).collect();
    let by_files: std::collections::HashMap<&Path, &GameFiles> =
        mods.iter().map(|(path, files)| (path.as_path(), files)).collect();
    let mut found = Marks::default();
    for path in paths {
        let read = |files: &GameFiles| files.read(&path).ok().flatten();
        // The copy each profile loads: its topmost active mod's that has it, or the game's.
        let mut loaded: Vec<Vec<u8>> = Vec::new();
        for active in profiles {
            let copy =
                active.iter().rev().filter_map(|files| by_files.get(files.as_path())).find_map(|files| read(files));
            if let Some(copy) = copy.or_else(|| read(game))
                && !loaded.contains(&copy)
            {
                loaded.push(copy);
            }
        }
        // Only the game's own script, never a mod's (owner 2026-11-16: WestPlay works on no vehicle it doesn't
        // support but for the tablet): WestPlay's mod is mounted where the player's mods aren't (TruckersMP), and a
        // mod's copy there replaced TruckersMP's own script at its path (a Škoda car mod's `skoda.sii` over
        // TruckersMP's Škoda Superb's: its text styles missing, the game stopped).
        let Some(own) = read(game) else {
            found.left.push((path, "not the game's own (a mod's script)".into()));
            continue;
        };
        if !loaded.iter().all(|copy| *copy == own) {
            found.left.push((path, "a profile loads a mod's copy".into()));
            continue;
        }
        if loaded.is_empty() && !sources().filter_map(read).all(|copy| copy == own) {
            found.left.push((path, "a mod brings another copy".into()));
            continue;
        }
        let first = own;
        let marked = String::from_utf8(first.clone())
            .map_err(|_| "not UTF-8 text".to_owned())
            .and_then(|text| crate::game_mod::patch_dashboard_script(&text, TEXTURE));
        match marked {
            Ok(text) => found.scripts.push((path, text.into_bytes())),
            Err(why) => found.left.push((path, why)),
        }
    }
    found
}

/// The dashboard scripts (game paths, no leading slash) `trucks`' interiors in `files` name, their includes
/// followed. Definitions that aren't text (encrypted) name none.
fn dashboards(files: &GameFiles, trucks: &BTreeSet<&str>) -> BTreeSet<String> {
    let mut paths = BTreeSet::new();
    let dirs = trucks
        .iter()
        .map(|truck| format!("def/vehicle/truck/{truck}/interior"))
        .chain(own_screen_cars().filter(|id| trucks.contains(id)).map(|car| format!("def/vehicle/car/{car}/interior")));
    for dir in dirs {
        for name in files.list(&dir).unwrap_or_default().iter().filter(|name| name.ends_with(".sii")) {
            for unit in sii::read_units(files, &format!("{dir}/{name}")).unwrap_or_default() {
                if let Some(script) = unit.get("dashboard_path") {
                    paths.insert(script.trim_start_matches('/').to_owned());
                }
            }
        }
    }
    paths
}

/// Whether the mod built at `built` (WestPlay's `.scs`) has the marks as `marks`: the same scripts, the same
/// (allowing full-LCD cluster scripts that compose both `_nameless.westplay.cluster` and `_nameless.westplay.cab`).
pub fn current(marks: &Marks, built: &Path) -> bool {
    let Ok(archive) = Archive::open(built) else { return false };
    let ours = GameFiles::new(vec![Mount::Archive(archive)]);
    let read = |path: &str| ours.read(path).ok().flatten();
    read(LIST).as_deref() == Some(marks.list().as_bytes())
        && marks.scripts.iter().all(|(path, bytes)| {
            let Some(actual) = read(path) else { return false };
            actual == *bytes
                || std::str::from_utf8(&actual).is_ok_and(|text| {
                    text.contains("_nameless.westplay.cab")
                        && (text.contains("_nameless.westplay.cluster") || text.contains("_nameless.westplay.cpage"))
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of game files, written for a test, mounted.
    struct Files(PathBuf);

    impl Files {
        fn new(name: &str, files: &[(&str, &str)]) -> Self {
            let root = std::env::temp_dir().join(format!("westplay-cab-mark-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            for (path, text) in files {
                let path = root.join(path);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text).unwrap();
            }
            Self(root)
        }

        fn mounted(&self) -> GameFiles {
            GameFiles::new(vec![Mount::Folder(self.0.clone())])
        }

        /// As `marks` takes an installed mod: its files' path, and them mounted.
        fn with_path(&self) -> (PathBuf, GameFiles) {
            (self.0.clone(), self.mounted())
        }
    }

    impl Drop for Files {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A dashboard script as the game's are laid out (`scania_rcab_2009.sii`, shortened).
    const DASHBOARD: &str = "SiiNunit\n{\nui::window : _nameless.root {\n window_handler: null\n my_children: 1\n my_children[0]: _nameless._.bckg\n coords_l: 0\n coords_r: 1152\n coords_t: 864\n coords_b: 0\n id: 0\n layer: 0\n my_parent: null\n}\n\nui::text : _nameless._.bckg {\n text: \"<img src=/material/ui/white.mat>\"\n coords_l: 0\n coords_r: 1152\n coords_t: 864\n coords_b: 0\n layer: -1\n my_parent: _nameless.root\n}\n\n}\n";

    /// An interior's definition naming its dashboard in an include, as the game's do.
    const INTERIOR: &str = "SiiNunit\n{\naccessory_interior_data: day.x.interior\n{\n@include \"dash.sui\"\n}\n}\n";

    #[test]
    fn marks_each_dashboard_the_trucks_interiors_name_through_their_includes() {
        let game = Files::new(
            "game",
            &[
                ("def/vehicle/truck/scania.r/interior/day.sii", INTERIOR),
                ("def/vehicle/truck/scania.r/interior/dash.sui", "\tdashboard_path: \"/ui/dashboard/scania.sii\"\n"),
                ("ui/dashboard/scania.sii", DASHBOARD),
                // Another truck's, not one the tablet goes in.
                ("def/vehicle/truck/bus/interior/day.sii", INTERIOR),
                ("def/vehicle/truck/bus/interior/dash.sui", "dashboard_path: \"/ui/dashboard/bus.sii\"\n"),
                ("ui/dashboard/bus.sii", DASHBOARD),
            ],
        );
        let found = marks(&game.mounted(), &[], &BTreeSet::from(["scania.r"]), &[]);
        assert_eq!(found.left, []);
        let [(path, text)] = &found.scripts[..] else { panic!("{found:?}") };
        assert_eq!(path, "ui/dashboard/scania.sii");
        let text = String::from_utf8(text.clone()).unwrap();
        assert!(
            text.contains(
                "my_children: 2\n my_children[0]: _nameless._.bckg\n my_children[1]: _nameless.westplay.cab\n"
            )
        );
        assert!(text.contains("<img src=/material/ui/westplay/cab_mark.mat xscale=stretch yscale=stretch>"));
    }

    #[test]
    fn the_official_fords_cabs_stay_marked_when_their_native_cameras_hide_the_gps() {
        // Road Trip cars have no truck tablet slot. Follow each car interior's include to its independent
        // instrument cluster, which remains drawn when the GPS script switches to its parking groups.
        let game = Files::new(
            "ford-cameras",
            &[
                ("def/vehicle/car/ford.f150_23/interior/lariat.sii", INTERIOR),
                (
                    "def/vehicle/car/ford.f150_23/interior/dash.sui",
                    "dashboard_path: \"/ui/dashboard/ford_f150_23.sii\"\ngps_path: \"/ui/dashboard/ford_f150_gps_23.sii\"\n",
                ),
                ("ui/dashboard/ford_f150_23.sii", DASHBOARD),
                ("def/vehicle/car/ford.bronco_24/interior/standard.sii", INTERIOR),
                (
                    "def/vehicle/car/ford.bronco_24/interior/dash.sui",
                    "dashboard_path: \"/ui/dashboard/ford_bronco_24.sii\"\ngps_path: \"/ui/dashboard/ford_bronco_gps_24.sii\"\n",
                ),
                ("ui/dashboard/ford_bronco_24.sii", DASHBOARD),
            ],
        );
        let found = for_tablet(&game.mounted(), &[], &[], &[]);
        assert!(found.left.is_empty(), "{:?}", found.left);
        assert_eq!(found.scripts.len(), 2);
        for path in ["ui/dashboard/ford_f150_23.sii", "ui/dashboard/ford_bronco_24.sii"] {
            let (_, bytes) = found.scripts.iter().find(|(name, _)| name == path).expect(path);
            assert!(String::from_utf8(bytes.clone()).unwrap().contains("/material/ui/westplay/cab_mark.mat"));
        }
    }

    #[test]
    fn the_mod_built_has_the_mark_and_says_whether_its_marks_are_current() {
        let game = Files::new(
            "built",
            &[
                ("def/vehicle/truck/scania.r/interior/day.sii", INTERIOR),
                ("def/vehicle/truck/scania.r/interior/dash.sui", "dashboard_path: \"/ui/dashboard/scania.sii\"\n"),
                ("ui/dashboard/scania.sii", DASHBOARD),
            ],
        );
        let found = marks(&game.mounted(), &[], &BTreeSet::from(["scania.r"]), &[]);
        let (bytes, built) = crate::game_mod::build(&game.mounted(), &[], &found).unwrap();
        assert_eq!(built.cab_marks, 1);
        let at = game.0.join("westplay.scs");
        std::fs::write(&at, bytes).unwrap();
        let archive = Archive::open(&at).unwrap();
        let read = |path: &str| archive.read(path).unwrap();
        assert_eq!(read(LIST), Some(b"ui/dashboard/scania.sii\n".to_vec()));
        assert_eq!(read("ui/dashboard/scania.sii"), Some(found.scripts[0].1.clone()));
        // The mark's texture: fully transparent, at its size.
        let dds = read("material/ui/westplay/cab_mark.dds").unwrap();
        assert_eq!(dds.len(), 148 + westplay_shared::CAB_MARK_WIDTH as usize * 4);
        assert!(dds[148..].iter().all(|&byte| byte == 0));
        drop(archive);
        assert!(current(&found, &at));
        // A script changed (a mod updated), or one more or fewer: not current.
        let mut changed = Marks { scripts: found.scripts.clone(), left: Vec::new() };
        changed.scripts[0].1.push(b'\n');
        assert!(!current(&changed, &at));
        assert!(!current(&Marks::default(), &at));
    }

    #[test]
    fn leaves_a_script_whose_installed_copies_differ() {
        let game = Files::new("game-differ", &[("ui/dashboard/scania.sii", DASHBOARD)]);
        let truck = Files::new(
            "truck",
            &[
                ("def/vehicle/truck/pgr/interior/day.sii", INTERIOR),
                ("def/vehicle/truck/pgr/interior/dash.sui", "dashboard_path: \"/ui/dashboard/scania.sii\"\n"),
            ],
        );
        let trucks = BTreeSet::from(["pgr"]);
        // The truck's mod naming the game's script: marked.
        let found = marks(&game.mounted(), &[truck.with_path()], &trucks, &[]);
        assert_eq!(found.scripts.len(), 1);
        // A dashboard mod changing it: left as it is.
        let other = DASHBOARD.replace("white.mat", "black.mat");
        let dashboard_mod = Files::new("dashboard", &[("ui/dashboard/scania.sii", &other)]);
        let mods = [truck.with_path(), dashboard_mod.with_path()];
        let found = marks(&game.mounted(), &mods, &trucks, &[]);
        assert_eq!(found.scripts, []);
        assert_eq!(found.left, [("ui/dashboard/scania.sii".to_owned(), "a mod brings another copy".to_owned())]);
    }

    /// A mod truck's own dashboard script (a Škoda car mod's `skoda.sii`, 2026-11-16): never copied into WestPlay's
    /// mod, which TruckersMP mounts over its own Škoda Superb's script at that path.
    #[test]
    fn never_marks_a_script_only_a_mod_has() {
        let game = Files::new("game-none", &[("ui/dashboard/scania.sii", DASHBOARD)]);
        let car = Files::new(
            "car",
            &[
                ("def/vehicle/truck/skoda.superb/interior/day.sii", INTERIOR),
                ("def/vehicle/truck/skoda.superb/interior/dash.sui", "dashboard_path: \"/ui/dashboard/skoda.sii\"\n"),
                ("ui/dashboard/skoda.sii", DASHBOARD),
            ],
        );
        let mods = [car.with_path()];
        let active = vec![mods[0].0.clone()];
        for profiles in [vec![], vec![active]] {
            let found = marks(&game.mounted(), &mods, &BTreeSet::from(["skoda.superb"]), &profiles);
            assert_eq!(found.scripts, []);
            assert_eq!(
                found.left,
                [("ui/dashboard/skoda.sii".to_owned(), "not the game's own (a mod's script)".to_owned())]
            );
        }
    }

    /// The copies the profiles load decide: a dashboard mod no profile has active doesn't keep the mark out of the
    /// game's script; one a profile has active keeps it out (its copy is a mod's, never WestPlay's to copy).
    #[test]
    fn marks_the_games_copy_only_where_the_profiles_load_it() {
        let game = Files::new("game-profiles", &[("ui/dashboard/scania.sii", DASHBOARD)]);
        let truck = Files::new(
            "truck-profiles",
            &[
                ("def/vehicle/truck/pgr/interior/day.sii", INTERIOR),
                ("def/vehicle/truck/pgr/interior/dash.sui", "dashboard_path: \"/ui/dashboard/scania.sii\"\n"),
            ],
        );
        let other = DASHBOARD.replace("white.mat", "black.mat");
        let dashboard_mod = Files::new("dashboard-profiles", &[("ui/dashboard/scania.sii", &other)]);
        let trucks = BTreeSet::from(["pgr"]);
        let mods = [truck.with_path(), dashboard_mod.with_path()];
        let (truck_files, dashboard_files) = (mods[0].0.clone(), mods[1].0.clone());
        let marked = |found: &Marks| String::from_utf8(found.scripts[0].1.clone()).unwrap();
        // Installed, active in no profile: the game's copy, marked.
        let found = marks(&game.mounted(), &mods, &trucks, &[vec![truck_files.clone()], vec![]]);
        assert_eq!(found.left, []);
        assert!(marked(&found).contains("white.mat") && marked(&found).contains("westplay.cab"));
        // Active over the game's, in every profile or in one: a mod's copy loaded, left as it is.
        let both = vec![truck_files.clone(), dashboard_files.clone()];
        for profiles in [vec![both.clone(), vec![dashboard_files.clone()]], vec![both, vec![truck_files]]] {
            let found = marks(&game.mounted(), &mods, &trucks, &profiles);
            assert_eq!(found.scripts, []);
            assert_eq!(found.left, [("ui/dashboard/scania.sii".to_owned(), "a profile loads a mod's copy".to_owned())]);
        }
    }
}
