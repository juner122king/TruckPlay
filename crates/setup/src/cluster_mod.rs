//! Automatic discovery and UI-script patching for all vanilla ETS2/ATS vehicles equipped with full-LCD digital
//! instrument clusters (trucks, Coaches DLC buses, and Road Trip cars).
//!
//! Discovery reads only the player's own game & official DLC archives (`GameFiles`), never third-party mods:
//! - An interior (`accessory_interior_data`) is classified as full-LCD when it specifies a readable `dashboard_path`
//!   and defines **no** physical needle animations (`speedometer_anim`, `tachometer_anim`), and its dashboard script
//!   renders digital speed/cluster indicators with at least one display page group (`id: 100`).
//! - If an analog interior and a full-LCD interior ever share the same `dashboard_path`, the script is forked into a
//!   dedicated `ui/dashboard/westplay_cluster_<hash>.sii` referenced only by the full-LCD interior(s), ensuring
//!   analog-gauge interiors are never covered.
//! - Each discovered full-LCD script receives:
//!   1. A root-window overlay (`_nameless.westplay.cluster`, `layer: 100`) mapped to the physical screen's visible UV
//!      rectangle extracted from the interior `.pmd`/`.pmg` model, using a unique `1600 x (600 + slot)` texture.
//!   2. A tiny transparent page-ID marker (`cluster_page_<p>.mat`, `1600 x (1 + p)`) inside each display page group
//!      (`id: 100`, `200`, …, `800`), allowing the plugin to detect the game's Dashboard Display Mode switch key
//!      regardless of whether it is bound to a keyboard key (`I`), steering wheel button, or gamepad.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use westplay_mapdata::files::GameFiles;
use westplay_mapdata::pmd::Pmd;
use westplay_mapdata::pmg::Pmg;
use westplay_mapdata::sii;
use westplay_mapdata::token::string_to_token;
use westplay_shared::cityhash::city_hash64;
use westplay_shared::cluster::{
    CLUSTER_HEIGHT, CLUSTER_PAGE_MARK_MAX_HEIGHT, CLUSTER_PAGE_MARK_MIN_HEIGHT, CLUSTER_PAGE_MARK_WIDTH, CLUSTER_WIDTH,
    ClusterLayoutMeta, MAX_CLUSTER_SLOTS, SafeInsets, cluster_layouts_file, cluster_texture_height, quirks_for_vehicle,
};

use crate::game::Kind;
use crate::game_mod::{
    SCREEN_DIR, ShownPart, ZipEntry, add_to, add_to_window, block_list, field_of, mark_corner, material, tobj,
    transparent_dds,
};

/// Manifest path inside `westplay.scs` listing patched cluster scripts & slots, checked by `game_screens_current`.
pub(crate) const MANIFEST: &str = "material/ui/westplay/cluster_manifest.txt";

/// Display page group IDs cycled by the game's Dashboard Display Mode key (`display`).
const PAGE_GROUP_IDS: &[&str] = &["100", "200", "300", "400", "500", "600", "700", "800"];

/// Standard SCS dashboard UI element IDs that confirm a script draws a real full instrument cluster (digital speed,
/// RPM, gear, fuel/range, or electric power readout).
const CLUSTER_ELEMENT_IDS: &[&str] = &["1020", "1025", "1030", "1035", "1040", "1050", "1060", "1070", "1080"];

/// One discovered interior referencing a dashboard script.
#[derive(Clone, Debug)]
struct InteriorRef {
    vehicle_model: String,
    interior_path: String,
    dashboard_path: String,
    full_lcd: bool,
    model_pmd: Option<String>,
    variant: Option<String>,
    look: Option<String>,
}

/// Complete output of full-LCD cluster discovery for one game installation.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Discovered {
    /// Metadata for every patched full-LCD layout slot (serialized to `cluster_layouts(_ats).json`).
    pub layouts: Vec<ClusterLayoutMeta>,
    /// Patched dashboard scripts (`path`, `utf8 text`), ready for optional `cab_mark` composition before zipping.
    pub scripts: Vec<(String, String)>,
    /// Extra interior definition overrides emitted only when a `dashboard_path` is shared with an analog interior.
    pub interior_overrides: Vec<(String, Vec<u8>)>,
}

impl Discovered {
    /// Deterministic text summary stored in [`MANIFEST`] so `game_screens_current` detects DLC additions or updates.
    pub fn manifest(&self) -> String {
        let mut out = String::from("v3\n");
        for layout in &self.layouts {
            out.push_str(&format!(
                "{}|{}|{}|{:.3}|{}|{}|{}\n",
                layout.slot,
                layout.script,
                layout.vehicles.join(","),
                layout.aspect_ratio,
                layout.page_count,
                u8::from(layout.has_physical_blinkers),
                u8::from(layout.is_electric),
            ));
        }
        out
    }

    /// Texture, material, and TOBJ assets for all discovered cluster slots plus the 8 page-ID markers.
    pub fn asset_files(&self) -> Vec<(String, Vec<u8>)> {
        let mut files = Vec::new();
        for layout in &self.layouts {
            let name = cluster_texture_id(layout.slot);
            let rows = cluster_texture_height(layout.slot as usize);
            files.push((format!("{SCREEN_DIR}/{name}.mat"), material(&name).into_bytes()));
            files.push((format!("{SCREEN_DIR}/{name}.tobj"), tobj(&format!("/{SCREEN_DIR}/{name}.dds"))));
            files.push((format!("{SCREEN_DIR}/{name}.dds"), transparent_dds(CLUSTER_WIDTH, rows)));
        }
        for page in CLUSTER_PAGE_MARK_MIN_HEIGHT..=CLUSTER_PAGE_MARK_MAX_HEIGHT {
            let name = page_mark_texture_id(page);
            files.push((format!("{SCREEN_DIR}/{name}.mat"), material(&name).into_bytes()));
            files.push((format!("{SCREEN_DIR}/{name}.tobj"), tobj(&format!("/{SCREEN_DIR}/{name}.dds"))));
            files.push((format!("{SCREEN_DIR}/{name}.dds"), transparent_dds(CLUSTER_PAGE_MARK_WIDTH, page)));
        }
        files.push((MANIFEST.to_owned(), self.manifest().into_bytes()));
        files.extend(self.interior_overrides.iter().cloned());
        files
    }

    /// Streaming ZIP entries for all discovered cluster slots plus the 8 page-ID markers, avoiding multi-MB
    /// zero-buffer allocations for transparent DDS textures.
    pub(crate) fn asset_entries(&self) -> Vec<(String, ZipEntry)> {
        let mut entries = Vec::new();
        for layout in &self.layouts {
            let name = cluster_texture_id(layout.slot);
            let rows = cluster_texture_height(layout.slot as usize);
            entries.push((format!("{SCREEN_DIR}/{name}.mat"), ZipEntry::Bytes(material(&name).into_bytes())));
            entries.push((
                format!("{SCREEN_DIR}/{name}.tobj"),
                ZipEntry::Bytes(tobj(&format!("/{SCREEN_DIR}/{name}.dds"))),
            ));
            entries.push((
                format!("{SCREEN_DIR}/{name}.dds"),
                ZipEntry::TransparentDds { width: CLUSTER_WIDTH, height: rows },
            ));
        }
        for page in CLUSTER_PAGE_MARK_MIN_HEIGHT..=CLUSTER_PAGE_MARK_MAX_HEIGHT {
            let name = page_mark_texture_id(page);
            entries.push((format!("{SCREEN_DIR}/{name}.mat"), ZipEntry::Bytes(material(&name).into_bytes())));
            entries.push((
                format!("{SCREEN_DIR}/{name}.tobj"),
                ZipEntry::Bytes(tobj(&format!("/{SCREEN_DIR}/{name}.dds"))),
            ));
            entries.push((
                format!("{SCREEN_DIR}/{name}.dds"),
                ZipEntry::TransparentDds { width: CLUSTER_PAGE_MARK_WIDTH, height: page },
            ));
        }
        entries.push((MANIFEST.to_owned(), ZipEntry::Bytes(self.manifest().into_bytes())));
        entries
            .extend(self.interior_overrides.iter().map(|(path, bytes)| (path.clone(), ZipEntry::Bytes(bytes.clone()))));
        entries
    }
}

/// Texture base name for cluster slot `slot`: `cluster_0`, `cluster_1`, …
pub(crate) fn cluster_texture_id(slot: u32) -> String {
    format!("cluster_{slot}")
}

/// Texture base name for 1-based page marker `page` (`1..=8`): `cluster_page_1`, …
pub(crate) fn page_mark_texture_id(page: u32) -> String {
    format!("cluster_page_{page}")
}

/// Scans `game` (vanilla base + official DLCs) for every vehicle interior with a full-LCD digital instrument cluster
/// and prepares patched dashboard scripts and layout metadata.
pub fn discover(game: &GameFiles) -> Discovered {
    let refs = scan_interiors(game);
    let mut by_script: BTreeMap<String, Vec<InteriorRef>> = BTreeMap::new();
    for item in refs {
        by_script.entry(item.dashboard_path.clone()).or_default().push(item);
    }

    let mut out = Discovered::default();
    for (script_path, items) in by_script {
        if out.layouts.len() >= MAX_CLUSTER_SLOTS {
            break;
        }
        let full_lcd_items: Vec<&InteriorRef> = items.iter().filter(|item| item.full_lcd).collect();
        if full_lcd_items.is_empty() {
            continue;
        }
        let Some(raw) = game.read(&script_path).ok().flatten() else { continue };
        let Ok(script_text) = String::from_utf8(raw) else { continue };
        if !is_full_lcd_script(&script_text) {
            continue;
        }

        let shared_with_analog = items.iter().any(|item| !item.full_lcd);
        let target_script = if shared_with_analog {
            let hash = city_hash64(script_path.as_bytes());
            format!("ui/dashboard/westplay_cluster_{hash:08x}.sii")
        } else {
            script_path.clone()
        };

        // If analog and full-LCD interiors share one script, redirect ONLY the full-LCD interiors to our copy.
        let mut overrides = Vec::new();
        if shared_with_analog {
            let mut redirected_any = false;
            for item in &full_lcd_items {
                if let Some(rewritten) =
                    redirect_interior_dashboard(game, &item.interior_path, &script_path, &target_script)
                {
                    overrides.push((item.interior_path.clone(), rewritten));
                    redirected_any = true;
                }
            }
            if !redirected_any {
                continue;
            }
        }

        let slot = out.layouts.len() as u32;
        let vehicles: Vec<String> =
            full_lcd_items.iter().map(|i| i.vehicle_model.clone()).collect::<BTreeSet<_>>().into_iter().collect();

        // Extract UV crop & physical aspect ratio from the first readable full-LCD interior mesh.
        let mesh_geo = full_lcd_items.iter().find_map(|item| extract_dashboard_geometry(game, item));
        let shown = mesh_geo.map(|(shown, _)| shown);
        let script_aspect = window_aspect_ratio(&script_text);

        // Merge calibrated vehicle quirks across the vehicles sharing this dashboard script.
        let mut safe_insets = SafeInsets::default();
        let mut has_physical_blinkers = false;
        let mut is_electric = false;
        let mut aspect_override = None;
        for vehicle in &vehicles {
            let q = quirks_for_vehicle(vehicle);
            safe_insets.top = safe_insets.top.max(q.safe_insets.top);
            safe_insets.bottom = safe_insets.bottom.max(q.safe_insets.bottom);
            safe_insets.left = safe_insets.left.max(q.safe_insets.left);
            safe_insets.right = safe_insets.right.max(q.safe_insets.right);
            has_physical_blinkers |= q.has_physical_blinkers;
            is_electric |= q.is_electric;
            if aspect_override.is_none() {
                aspect_override = q.aspect_override;
            }
        }
        let aspect_ratio =
            mesh_geo.map(|(_, ratio)| ratio).or(aspect_override).or(script_aspect).unwrap_or(2.45).clamp(1.25, 3.6);

        let rows = cluster_texture_height(slot as usize);
        let Ok((patched, page_count)) =
            patch_cluster_script(&script_text, &cluster_texture_id(slot), shown.as_ref(), rows)
        else {
            continue;
        };

        out.layouts.push(ClusterLayoutMeta {
            slot,
            script: target_script.clone(),
            vehicles,
            aspect_ratio,
            safe_insets,
            has_physical_blinkers,
            page_count,
            is_electric,
        });
        out.scripts.push((target_script, patched));
        out.interior_overrides.extend(overrides);
    }
    out
}

/// Writes `layouts` to `cluster_layouts(_ats).json` beside WestPlay's `.scs` mod (atomic write via `.partial`).
pub fn write_layouts(layouts: &[ClusterLayoutMeta], mod_dir: &Path, kind: Kind) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(mod_dir)?;
    let name = cluster_layouts_file(kind.sdk_id());
    let path = mod_dir.join(name);
    let partial = mod_dir.join(format!("{name}.partial"));
    let json = serde_json::to_string_pretty(layouts).map_err(std::io::Error::other)?;
    std::fs::write(&partial, json)?;
    std::fs::rename(&partial, &path)?;
    Ok(path)
}

/// Scans vanilla `truck`, `bus`, and `car` interior definitions in `game`.
fn scan_interiors(game: &GameFiles) -> Vec<InteriorRef> {
    let mut found = Vec::new();
    for category in ["truck", "bus", "car"] {
        let root = format!("def/vehicle/{category}");
        let Ok(models) = game.dirs(&root) else { continue };
        for model in models {
            if model.contains('/') || model.ends_with(".sii") || model.ends_with(".sui") {
                continue;
            }
            let interior_dir = format!("{root}/{model}/interior");
            let Ok(files) = game.list(&interior_dir) else { continue };
            for name in files.iter().filter(|n| n.ends_with(".sii")) {
                let interior_path = format!("{interior_dir}/{name}");
                let Ok(units) = sii::read_units(game, &interior_path) else { continue };
                for unit in units.iter().filter(|u| u.class == "accessory_interior_data") {
                    let Some(dash) = unit.get("dashboard_path") else { continue };
                    let dashboard_path = dash.trim_start_matches('/').to_owned();
                    if dashboard_path.is_empty() || !dashboard_path.ends_with(".sii") {
                        continue;
                    }
                    let has_analog = unit.get("speedometer_anim").is_some_and(|v| !v.trim().is_empty())
                        || unit.get("tachometer_anim").is_some_and(|v| !v.trim().is_empty());
                    found.push(InteriorRef {
                        vehicle_model: model.clone(),
                        interior_path: interior_path.clone(),
                        dashboard_path,
                        full_lcd: !has_analog,
                        model_pmd: unit.get("model").map(|s| s.trim_start_matches('/').to_owned()),
                        variant: unit.get("variant").map(str::to_owned),
                        look: unit.get("look").map(str::to_owned),
                    });
                }
            }
        }
    }
    found
}

/// Confirms a dashboard UI script actually renders a full digital cluster (at least one `id: 100` display screen
/// group and standard digital gauge/speed/gear/fuel element IDs).
pub fn is_full_lcd_script(text: &str) -> bool {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = text.split(newline).collect();
    let blocks = block_list(&lines);
    let has_window = blocks.iter().any(|b| field_of(&lines, b, "my_parent") == Some("null"));
    let has_page_100 = blocks.iter().any(|b| b.kind == "ui::group" && field_of(&lines, b, "id") == Some("100"));
    let has_cluster_readout =
        blocks.iter().any(|b| field_of(&lines, b, "id").is_some_and(|id| CLUSTER_ELEMENT_IDS.contains(&id)));
    has_window && has_page_100 && has_cluster_readout
}

/// Patches a full-LCD dashboard script:
/// 1. Adds `_nameless.westplay.cluster` (`layer: 100`) directly to the root `ui::window`, covering `shown` (or the
///    whole window) with the extra signature rows extending below the visible rect.
/// 2. Adds transparent 1/64-corner page-ID markers (`cluster_page_1..=8`) to every existing display page group
///    (`id: 100..=800`).
///
/// Returns `(patched_text, page_group_count)`.
pub fn patch_cluster_script(
    text: &str,
    texture: &str,
    shown: Option<&ShownPart>,
    rows: u32,
) -> Result<(String, u8), String> {
    if text.contains("_nameless.westplay.cluster") {
        return Err("has the cluster overlay already".into());
    }
    let whole = ShownPart { left: 0.0, right: 1.0, top: 0.0, bottom: 1.0 };
    let part = shown.unwrap_or(&whole);

    let patched = add_to_window(text, "_nameless.westplay.cluster", texture, |[l, r, t, b]| {
        let (left, right) = (l + (r - l) * part.left, l + (r - l) * part.right);
        let (top, bottom) = (t - (t - b) * part.top, t - (t - b) * part.bottom);
        // Extend signature rows past the visible bottom edge so the game's stretch maps the active 600 rows 1:1.
        let bottom = top - (top - bottom) * f64::from(rows) / f64::from(CLUSTER_HEIGHT);
        [left, right, top, bottom]
    })?;

    patch_page_markers(&patched)
}

/// Adds transparent 1/64-corner page-ID markers (`cluster_page_1..=8`) to every existing display page group
/// (`id: 100..=800`) in a dashboard UI script, without adding any cluster overlay texture.
/// Returns `(patched_text, page_group_count)`.
pub(crate) fn patch_page_markers(text: &str) -> Result<(String, u8), String> {
    if text.contains("_nameless.westplay.cpage") {
        return Err("has page markers already".into());
    }
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let groups: Vec<(u32, String)> = {
        let lines: Vec<&str> = text.split(newline).collect();
        let blocks = block_list(&lines);
        PAGE_GROUP_IDS
            .iter()
            .enumerate()
            .filter_map(|(idx, &gid)| {
                blocks
                    .iter()
                    .find(|b| b.kind == "ui::group" && field_of(&lines, b, "id") == Some(gid))
                    .map(|b| (idx as u32 + 1, b.name.to_owned()))
            })
            .collect()
    };

    let mut patched = text.to_owned();
    let page_count = groups.len() as u8;
    for (page, group_name) in groups {
        let elem = format!("_nameless.westplay.cpage{page}");
        let mark_tex = page_mark_texture_id(page);
        patched = add_to(&patched, &group_name, &elem, &mark_tex, mark_corner)?;
    }

    Ok((patched, page_count))
}

/// Computes the root window aspect ratio `|coords_r - coords_l| / |coords_t - coords_b|` of a dashboard `.sii`.
fn window_aspect_ratio(text: &str) -> Option<f64> {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = text.split(newline).collect();
    let blocks = block_list(&lines);
    let window = blocks.iter().find(|b| field_of(&lines, b, "my_parent") == Some("null"))?;
    let num = |k: &str| field_of(&lines, window, k)?.parse::<f64>().ok();
    let w = (num("coords_r")? - num("coords_l")?).abs();
    let h = (num("coords_t")? - num("coords_b")?).abs();
    (w > 1.0 && h > 1.0).then_some(w / h)
}

/// Rewrites an interior `.sii` file so its `dashboard_path` points to `target_script` (used only when an analog
/// interior and a full-LCD interior share the same original `dashboard_path`).
fn redirect_interior_dashboard(
    game: &GameFiles,
    interior_path: &str,
    old_script: &str,
    new_script: &str,
) -> Option<Vec<u8>> {
    let raw = game.read(interior_path).ok().flatten()?;
    let text = String::from_utf8(raw).ok()?;
    let old_quoted = format!("\"/{old_script}\"");
    let new_quoted = format!("\"/{new_script}\"");
    if text.contains(&old_quoted) {
        return Some(text.replacen(&old_quoted, &new_quoted, 1).into_bytes());
    }
    // `dashboard_path` came from an `@include`: insert an explicit override right before the closing `}` of the unit.
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = text.split(newline).map(str::to_owned).collect();
    let insert_at = lines.iter().rposition(|l| l.trim() == "}")?;
    // Second-to-last `}` closes `accessory_interior_data`; last `}` closes `SiiNunit`.
    let unit_close = lines[..insert_at].iter().rposition(|l| l.trim() == "}")?;
    lines.insert(unit_close, format!("\tdashboard_path: {new_quoted}"));
    Some(lines.join(newline).into_bytes())
}

/// Extracts the visible UV crop (`ShownPart`) and physical display aspect ratio from the interior `.pmd`/`.pmg`
/// mesh piece that renders the `dashboard` UI texture.
fn extract_dashboard_geometry(game: &GameFiles, interior: &InteriorRef) -> Option<(ShownPart, f64)> {
    let pmd_path = interior.model_pmd.as_deref()?;
    let pmd_bytes = game.read(pmd_path).ok().flatten()?;
    let pmg_bytes = game.read(&pmd_path.replace(".pmd", ".pmg")).ok().flatten()?;
    let pmd = Pmd::read(&pmd_bytes)?;
    let pmg = Pmg::read(&pmg_bytes)?;

    let look_token = interior.look.as_deref().and_then(string_to_token);
    let materials = pmd.materials(look_token);
    let variant_idx = interior.variant.as_deref().and_then(string_to_token).and_then(|tok| pmd.variant(tok));
    let visible_attr = string_to_token("visible");

    // Collect piece indices that belong to visible parts for this interior variant.
    let mut visible_pieces: BTreeSet<usize> = BTreeSet::new();
    let part_count = pmg.part_count()?;
    for part_idx in 0..part_count {
        let shown = match (variant_idx, visible_attr) {
            (Some(var), Some(vis)) => pmd.part_visible(part_idx, var, vis).unwrap_or(true),
            _ => true,
        };
        if !shown {
            continue;
        }
        if let Some(part) = pmg.part(part_idx) {
            for piece_idx in part.pieces {
                visible_pieces.insert(piece_idx);
            }
        }
    }

    // Identify dashboard-display materials (`.mat` files referencing `dashboard.tobj` or `ui_dashboard`).
    let mut dash_materials: BTreeSet<usize> = BTreeSet::new();
    for (idx, mat_path) in materials.iter().enumerate() {
        let mat_rel = mat_path.trim_start_matches('/');
        if mat_rel.is_empty() {
            continue;
        }
        let Ok(Some(bytes)) = game.read(mat_rel) else { continue };
        let Ok(mat_text) = std::str::from_utf8(&bytes) else { continue };
        let lower = mat_text.to_ascii_lowercase();
        if (lower.contains("dashboard.tobj") || lower.contains("ui_dashboard") || lower.contains("dif.lum"))
            && lower.contains("dashboard")
            && !lower.contains("gps")
        {
            dash_materials.insert(idx);
        }
    }
    if dash_materials.is_empty() {
        return None;
    }

    // Choose the largest visible dashboard-material piece as the primary LCD cluster surface.
    let mut best: Option<(f64, ShownPart, f64)> = None;
    for piece_idx in visible_pieces {
        let Some(piece) = pmg.piece(piece_idx) else { continue };
        if !dash_materials.contains(&piece.material) || piece.vertices < 4 {
            continue;
        }
        let (mut min_u, mut max_u) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_v, mut max_v) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_z, mut max_z) = (f64::INFINITY, f64::NEG_INFINITY);
        let mut uv_count = 0usize;
        for v in 0..piece.vertices {
            if let Some([x, y, z]) = pmg.position(&piece, v) {
                min_x = min_x.min(f64::from(x));
                max_x = max_x.max(f64::from(x));
                min_y = min_y.min(f64::from(y));
                max_y = max_y.max(f64::from(y));
                min_z = min_z.min(f64::from(z));
                max_z = max_z.max(f64::from(z));
            }
            if let Some([u, tv]) = pmg.coordinate(&piece, v) {
                min_u = min_u.min(f64::from(u));
                max_u = max_u.max(f64::from(u));
                min_v = min_v.min(f64::from(tv));
                max_v = max_v.max(f64::from(tv));
                uv_count += 1;
            }
        }
        if uv_count < 4 {
            continue;
        }
        let width_m = max_x - min_x;
        let height_m = (max_y - min_y).hypot(max_z - min_z);
        if width_m < 0.08 || height_m < 0.04 {
            continue;
        }
        let area = width_m * height_m;
        let aspect = width_m / height_m;
        if !(1.2..=4.0).contains(&aspect) {
            continue;
        }
        let shown = shown_part_from_uv_bounds(min_u, max_u, min_v, max_v);
        if best.is_none_or(|(best_area, _, _)| area > best_area) {
            best = Some((area, shown, aspect));
        }
    }
    best.map(|(_, shown, aspect)| (shown, aspect))
}

/// Converts raw mesh UV bounds into a normalized [`ShownPart`] inside `0.0..=1.0`.
///
/// SCS `dif.lum` dashboard materials encode the illumination/backlight channel in the integer UDIM tile offset of the
/// mesh's UVs (e.g. `u=[3.0..4.0], v=[4.0..5.0]` or `v=[3.0..4.0]`), while the GPU samples `dashboard.tobj` with
/// wrapped fractional coordinates. Stripping the integer tile offset before checking span/bounds prevents full-screen
/// displays from being misclassified as a right-half sub-rect (`left=0.45`).
fn shown_part_from_uv_bounds(min_u: f64, max_u: f64, min_v: f64, max_v: f64) -> ShownPart {
    let normalize_axis = |min_val: f64, max_val: f64| -> (f64, f64) {
        let span = max_val - min_val;
        if !span.is_finite() || span <= 0.05 || span >= 0.98 {
            return (0.0, 1.0);
        }
        let tile = ((min_val + max_val) * 0.5).floor();
        let lo = (min_val - tile).clamp(0.0, 0.45);
        let hi = (max_val - tile).clamp(0.55, 1.0);
        if hi - lo >= 0.98 { (0.0, 1.0) } else { (lo, hi) }
    };
    let (left, right) = normalize_axis(min_u, max_u);
    let (top, bottom) = normalize_axis(min_v, max_v);
    ShownPart { left, right, top, bottom }
}

#[cfg(test)]
mod tests {
    use super::*;
    use westplay_mapdata::files::Mount;

    struct Files(PathBuf);

    impl Files {
        fn new(name: &str, files: &[(&str, &str)]) -> Self {
            let root = std::env::temp_dir().join(format!("westplay-cluster-mod-{name}-{}", std::process::id()));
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
    }

    impl Drop for Files {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const DIGITAL_DASH: &str = "SiiNunit\n{\nui::window : _nameless.root {\n my_children: 3\n my_children[0]: _nameless.p1\n my_children[1]: _nameless.p2\n my_children[2]: _nameless.p3\n coords_l: 0\n coords_r: 1600\n coords_t: 600\n coords_b: 0\n id: 0\n layer: 0\n my_parent: null\n}\n\nui::group : _nameless.p1 {\n coords_l: 0\n coords_r: 1600\n coords_t: 600\n coords_b: 0\n id: 100\n my_children: 1\n my_children[0]: _nameless.spd\n my_parent: _nameless.root\n}\n\nui::text_common : _nameless.spd {\n id: 1020\n my_parent: _nameless.p1\n}\n\nui::group : _nameless.p2 {\n coords_l: 0\n coords_r: 1600\n coords_t: 600\n coords_b: 0\n id: 200\n my_children: 0\n my_parent: _nameless.root\n}\n\nui::group : _nameless.p3 {\n coords_l: 0\n coords_r: 1600\n coords_t: 600\n coords_b: 0\n id: 300\n my_children: 0\n my_parent: _nameless.root\n}\n\n}\n";

    #[test]
    fn discovers_only_full_lcd_interiors_and_skips_analog_gauges() {
        let game = Files::new(
            "discover",
            &[
                // Full-LCD truck (no speedometer_anim / tachometer_anim).
                (
                    "def/vehicle/truck/volvo.fh_2024/interior/standard.sii",
                    "SiiNunit\n{\naccessory_interior_data: std.volvo.fh_2024.interior\n{\n\tdashboard_path: \"/ui/dashboard/volvo_fh_2024.sii\"\n}\n}\n",
                ),
                ("ui/dashboard/volvo_fh_2024.sii", DIGITAL_DASH),
                // Analog interior on Scania 2016: MUST be skipped.
                (
                    "def/vehicle/truck/scania.s_2016/interior/standard.sii",
                    "SiiNunit\n{\naccessory_interior_data: std.scania.s_2016.interior\n{\n\tdashboard_path: \"/ui/dashboard/scania_2016.sii\"\n\tspeedometer_anim: \"/vehicle/truck/scania/speed.pma\"\n\ttachometer_anim: \"/vehicle/truck/scania/rpm.pma\"\n}\n}\n",
                ),
                ("ui/dashboard/scania_2016.sii", DIGITAL_DASH),
                // Smart Dash full-LCD interior on Scania 2016: MUST be discovered.
                (
                    "def/vehicle/truck/scania.s_2016/interior/smartdash.sii",
                    "SiiNunit\n{\naccessory_interior_data: smart.scania.s_2016.interior\n{\n\tdashboard_path: \"/ui/dashboard/scania_2025.sii\"\n}\n}\n",
                ),
                ("ui/dashboard/scania_2025.sii", DIGITAL_DASH),
                // Official Road Trip car with full-LCD dash.
                (
                    "def/vehicle/car/ford.bronco_24/interior/standard.sii",
                    "SiiNunit\n{\naccessory_interior_data: std.ford.bronco_24.interior\n{\n\tdashboard_path: \"/ui/dashboard/ford_bronco_24.sii\"\n}\n}\n",
                ),
                ("ui/dashboard/ford_bronco_24.sii", DIGITAL_DASH),
            ],
        );

        let found = discover(&game.mounted());
        assert_eq!(found.layouts.len(), 3);
        let scripts: Vec<&str> = found.layouts.iter().map(|l| l.script.as_str()).collect();
        assert!(scripts.contains(&"ui/dashboard/volvo_fh_2024.sii"));
        assert!(scripts.contains(&"ui/dashboard/scania_2025.sii"));
        assert!(scripts.contains(&"ui/dashboard/ford_bronco_24.sii"));
        assert!(!scripts.contains(&"ui/dashboard/scania_2016.sii"));

        let bronco = found.layouts.iter().find(|l| l.script == "ui/dashboard/ford_bronco_24.sii").unwrap();
        assert!(bronco.has_physical_blinkers);
        assert_eq!(bronco.page_count, 3);
    }

    #[test]
    fn forks_shared_dashboard_script_when_analog_and_digital_interiors_share_one_path() {
        let game = Files::new(
            "shared-fork",
            &[
                (
                    "def/vehicle/truck/man.tgx_2020/interior/analog.sii",
                    "SiiNunit\n{\naccessory_interior_data: a.man.tgx_2020.interior\n{\n\tdashboard_path: \"/ui/dashboard/man_tgx_2020.sii\"\n\tspeedometer_anim: \"/speed.pma\"\n}\n}\n",
                ),
                (
                    "def/vehicle/truck/man.tgx_2020/interior/digital.sii",
                    "SiiNunit\n{\naccessory_interior_data: d.man.tgx_2020.interior\n{\n\tdashboard_path: \"/ui/dashboard/man_tgx_2020.sii\"\n}\n}\n",
                ),
                ("ui/dashboard/man_tgx_2020.sii", DIGITAL_DASH),
            ],
        );
        let found = discover(&game.mounted());
        assert_eq!(found.layouts.len(), 1);
        assert!(found.layouts[0].script.starts_with("ui/dashboard/westplay_cluster_"));
        assert_eq!(found.interior_overrides.len(), 1);
        assert_eq!(found.interior_overrides[0].0, "def/vehicle/truck/man.tgx_2020/interior/digital.sii");
        let rewritten = String::from_utf8(found.interior_overrides[0].1.clone()).unwrap();
        assert!(rewritten.contains(&format!("\"/{}\"", found.layouts[0].script)));
    }

    #[test]
    fn patches_cluster_overlay_and_page_markers_into_every_page_group() {
        let (patched, pages) = patch_cluster_script(DIGITAL_DASH, "cluster_2", None, 602).unwrap();
        assert_eq!(pages, 3);
        assert!(patched.contains("ui::text : _nameless.westplay.cluster {"));
        assert!(patched.contains("/material/ui/westplay/cluster_2.mat"));
        assert!(patched.contains("coords_b: -2"));
        for p in 1..=3 {
            assert!(patched.contains(&format!("ui::text : _nameless.westplay.cpage{p} {{")));
            assert!(patched.contains(&format!("/material/ui/westplay/cluster_page_{p}.mat")));
        }
    }

    #[test]
    fn patches_page_markers_only_without_cluster_overlay_for_analog_dashboards() {
        let (patched, pages) = patch_page_markers(DIGITAL_DASH).unwrap();
        assert_eq!(pages, 3);
        assert!(!patched.contains("_nameless.westplay.cluster"));
        for p in 1..=3 {
            assert!(patched.contains(&format!("ui::text : _nameless.westplay.cpage{p} {{")));
            assert!(patched.contains(&format!("/material/ui/westplay/cluster_page_{p}.mat")));
        }
    }

    #[test]
    fn normalizes_udim_tiled_dashboard_uvs_to_full_frame_and_preserves_real_crops() {
        let full = ShownPart { left: 0.0, right: 1.0, top: 0.0, bottom: 1.0 };
        // Standard DAF/Iveco/Cascadia UDIM tile (3, 4).
        assert_eq!(shown_part_from_uv_bounds(3.0, 4.0, 4.0, 5.0), full);
        // Scania Smart Dash UDIM tile (3, 3) with ~0.8% bezel margin.
        assert_eq!(shown_part_from_uv_bounds(3.0085, 3.9920, 3.0069, 3.9918), full);
        // Multi-tile span (e.g. Western Star 57X).
        assert_eq!(shown_part_from_uv_bounds(3.0, 4.7482, 4.0, 5.0), full);
        // Genuine partial crop inside UDIM tile (3, 4) strips tile offset cleanly.
        let cropped = shown_part_from_uv_bounds(3.05, 3.95, 4.12, 4.74);
        assert!((cropped.left - 0.05).abs() < 1e-6);
        assert!((cropped.right - 0.95).abs() < 1e-6);
        assert!((cropped.top - 0.12).abs() < 1e-6);
        assert!((cropped.bottom - 0.74).abs() < 1e-6);
    }
}
