//! Saving files from the app's windows.
//!
//! A webview only saves a file when the window has a download handler, and on macOS it
//! silently drops the download otherwise. A plain link to a file is a page load to the
//! webview, so it is refused and asked for again as a download.
use std::collections::HashMap;
use std::sync::Mutex;

use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime, Webview};
use url::Url;

pub const EVENT: &str = "sourceweft:download";

/// Marks a link this module has already turned into a download. Linux reports downloads to the
/// navigation handler too, and without the mark it would ask for the same one for ever.
const MARK: &str = "sourceweft-download";

/// Links the web app serves as attachments: artifact files, and sources and artifacts on the
/// API when it shares the web app's origin. The caller has already checked the origin.
fn is_download_url(url: &Url) -> bool {
    let asks_for_download = url.query_pairs().any(|(key, _)| key == "download");
    match url.path() {
        "/api/artifact-file" => asks_for_download,
        path => {
            path.starts_with("/v1/workspaces/")
                && (asks_for_download || path.ends_with("/download"))
        }
    }
}

fn download_script(url: &Url) -> String {
    let mut target = url.clone();
    target.set_fragment(Some(MARK));
    let href = serde_json::Value::from(target.as_str());
    format!(
        "(() => {{ const link = document.createElement('a'); link.href = {href}; \
         link.download = ''; document.body.append(link); link.click(); link.remove(); }})();"
    )
}

/// Decides a navigation to a file link: `None` when `url` is not one, otherwise whether the
/// webview may go on with it.
pub fn handle_link(app: &AppHandle, label: &str, url: &Url) -> Option<bool> {
    if !is_download_url(url) {
        return None;
    }
    if url.fragment() == Some(MARK) {
        return Some(true);
    }
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.eval(download_script(url));
    }
    Some(false)
}

/// The handler for `WebviewWindowBuilder::on_download`. Files go to the user's Downloads folder
/// under the name the webview picked, which never replaces an existing file.
pub fn handler<R: Runtime>() -> impl Fn(Webview<R>, DownloadEvent<'_>) -> bool + Send + Sync {
    // macOS does not say where a finished download went, so keep the name from its start.
    let names = Mutex::new(HashMap::<String, String>::new());
    move |webview, event| {
        match event {
            DownloadEvent::Requested { url, destination } => {
                if let (Some(name), Ok(mut names)) = (destination.file_name(), names.lock()) {
                    names.insert(url.to_string(), name.to_string_lossy().into_owned());
                }
            }
            DownloadEvent::Finished { url, success, .. } => {
                let name = names
                    .lock()
                    .ok()
                    .and_then(|mut names| names.remove(url.as_str()))
                    .unwrap_or_else(|| "file".into());
                let _ = webview.app_handle().emit(
                    EVENT,
                    serde_json::json!({ "name": name, "success": success }),
                );
            }
            _ => {}
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(path: &str) -> Url {
        Url::parse(&format!("https://sourceweft.com{path}")).unwrap()
    }

    #[test]
    fn recognizes_file_links_only() {
        for path in [
            "/api/artifact-file?artifactId=a&workspaceId=w&download=1",
            "/v1/workspaces/w/sources/s/download",
            "/v1/workspaces/w/artifacts/a/download",
            "/v1/workspaces/w/artifacts/a/assets/f.csv?download=1",
        ] {
            assert!(is_download_url(&url(path)), "{path}");
        }
        for path in [
            "/api/artifact-file?artifactId=a&workspaceId=w&runtime=1",
            "/dashboard/chat?download=1",
            "/download",
            "/v1/workspaces/w/sources/s",
        ] {
            assert!(!is_download_url(&url(path)), "{path}");
        }
    }

    #[test]
    fn download_script_marks_the_link_and_escapes_it() {
        let script = download_script(&url("/api/artifact-file?download=1&name=a\"b</script>"));
        assert!(script.contains(&format!("#{MARK}\"")));
        assert!(!script.contains("a\"b"));
        assert!(!script.contains("</script>"));
    }
}
