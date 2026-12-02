//! The player's maps (WestPlay's `maps` folder, built by the host: `westplay_host::maps`), served to the
//! companion's own pages at `westplay-maps://` (`http://westplay-maps.localhost/` in WebView2): the
//! onboarding shows the map on its live WestPlay as soon as it's made. And the player's own wallpapers and
//! icon sets (`customize`, `westplay_host::customize`) at `westplay-customize://`, for Customize. Read-only,
//! and nothing outside each folder.

use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, Runtime, UriSchemeContext, UriSchemeResponder};

pub const SCHEME: &str = "westplay-maps";
pub const CUSTOMIZE_SCHEME: &str = "westplay-customize";

static LOCAL_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

fn local_data_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    if let Some(dir) = LOCAL_DATA_DIR.get() {
        return Some(dir.clone());
    }
    let dir = app.path().app_local_data_dir().ok()?;
    let _ = LOCAL_DATA_DIR.set(dir.clone());
    Some(dir)
}

/// Answers a request for a file of the maps folder (its tiles are fetched by MapLibre's worker, from another
/// origin: allowed).
pub fn serve<R: Runtime>(context: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    serve_folder(context, request, responder, "maps");
}

/// Answers a request for one of the player's wallpapers or icons.
pub fn serve_customize<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    serve_folder(context, request, responder, westplay_host::customize::FOLDER);
}

fn serve_folder<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
    folder: &'static str,
) {
    let maps = local_data_dir(context.app_handle()).map(|dir| dir.join(folder));
    let path = request.uri().path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let response = match maps.and_then(|maps| file_in(&maps, &path)) {
            Some(file) => match std::fs::read(&file) {
                Ok(bytes) => respond(StatusCode::OK, content_type(&file), cache_control(&file), bytes),
                Err(_) => respond(StatusCode::NOT_FOUND, "text/plain", "no-cache", Vec::new()),
            },
            None => respond(StatusCode::NOT_FOUND, "text/plain", "no-cache", Vec::new()),
        };
        responder.respond(response);
    });
}

fn cache_control(file: &Path) -> &'static str {
    let is_pbf = file.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("pbf"));
    if is_pbf { "public, max-age=31536000, immutable" } else { "no-cache" }
}

fn respond(status: StatusCode, content_type: &str, cache_control: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, cache_control)
        .body(body)
        .unwrap_or_default()
}

/// The file a request's path names in the folder `maps`: only plain names below it (no `..`, no drive or root).
fn file_in(maps: &Path, path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(path)?;
    let relative = Path::new(decoded.trim_start_matches('/'));
    if relative.as_os_str().is_empty() || !relative.components().all(|part| matches!(part, Component::Normal(_))) {
        return None;
    }
    Some(maps.join(relative))
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn content_type(file: &Path) -> &'static str {
    // A player's image keeps its own name: `Dusk.JPG` as much as `dusk.jpg`.
    let extension = file.extension().and_then(|extension| extension.to_str()).map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("json") => "application/json",
        Some("pbf") => "application/x-protobuf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_only_what_is_in_the_maps_folder() {
        let maps = Path::new(r"C:\data\maps");
        assert_eq!(
            file_in(maps, "/europe-cbf29ce484222325/tiles-1/5/16/10.pbf"),
            Some(maps.join("europe-cbf29ce484222325/tiles-1/5/16/10.pbf"))
        );
        assert_eq!(file_in(maps, "/my%20map/map.json"), Some(maps.join("my map/map.json")));
        assert_eq!(file_in(maps, "/../settings.json"), None);
        assert_eq!(file_in(maps, "/europe/%2E%2E/%2E%2E/secret"), None);
        assert_eq!(file_in(maps, "/C:/Windows/win.ini"), None);
        assert_eq!(file_in(maps, "/"), None);
    }

    #[test]
    fn pbf_tiles_are_immutable_and_json_is_no_cache() {
        assert_eq!(cache_control(Path::new("tiles-1/5/16/10.pbf")), "public, max-age=31536000, immutable");
        assert_eq!(cache_control(Path::new("tiles-1/5/16/10.PBF")), "public, max-age=31536000, immutable");
        assert_eq!(cache_control(Path::new("europe/map.json")), "no-cache");
        assert_eq!(cache_control(Path::new("wallpapers/dusk.jpg")), "no-cache");
    }
}
