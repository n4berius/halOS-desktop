//! Where halOS's web page is shown: a window of its own on a computer, a screen of its own on a
//! phone. Neither may use the app's commands: capabilities/ names only the "main" window.

use tauri::{AppHandle, Url};

/// The window's name on a computer.
pub const LABEL: &str = "manage";

/// Whether `url` is the app's way to halOS, at `port` of this device.
fn is_way(url: &Url, port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
}

#[cfg(desktop)]
mod here {
    use tauri::webview::NewWindowResponse;
    use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

    /// The port the window was opened for.
    pub struct Port(pub std::sync::Mutex<u16>);

    pub fn show(app: &AppHandle, name: &str, address: &str, port: u16) -> Result<(), String> {
        let url: Url = address.parse().map_err(|_| "a bad address".to_owned())?;
        match app.try_state::<Port>() {
            Some(known) => *known.0.lock().unwrap_or_else(|e| e.into_inner()) = port,
            None => {
                app.manage(Port(port.into()));
            }
        }
        let failed = |e: tauri::Error| format!("The window didn't open: {e}");
        if let Some(window) = app.get_webview_window(LABEL) {
            window.navigate(url).map_err(failed)?;
            return window.set_focus().map_err(failed);
        }
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
            .title(format!("Manage {name}"))
            .inner_size(1100.0, 800.0)
            // What the page saves goes where downloads go.
            .on_download(|_, _| true)
            // A link to the web opens in the system's browser, never in here.
            .on_new_window(|url, _| {
                if url.scheme() == "https" {
                    let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                }
                NewWindowResponse::Deny
            })
            .build()
            .map(|_| ())
            .map_err(failed)
    }

    use super::LABEL;
}

#[cfg(desktop)]
pub fn show(app: &AppHandle, name: &str, address: &str, port: u16) -> Result<(), String> {
    here::show(app, name, address, port)
}

/// Whether the window of halOS's page may go to `url`.
pub fn stays(app: &AppHandle, url: &Url) -> bool {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        app.try_state::<here::Port>()
            .is_some_and(|p| is_way(url, *p.0.lock().unwrap_or_else(|e| e.into_inner())))
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, url, is_way);
        false
    }
}

#[cfg(target_os = "android")]
pub fn show(app: &AppHandle, name: &str, address: &str, _port: u16) -> Result<(), String> {
    use tauri::Manager;
    app.state::<tauri_plugin_halos_android::Android>()
        .open_page(address, name)
}

#[cfg(target_os = "ios")]
pub fn show(_: &AppHandle, _: &str, _: &str, _: u16) -> Result<(), String> {
    Err("Manage halOS isn't there on this phone yet.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_stays_on_the_way_to_halos() {
        let way = |url: &str| is_way(&url.parse().unwrap(), 4000);
        assert!(way("http://127.0.0.1:4000/#models"));
        assert!(!way("http://127.0.0.1:4001/"));
        assert!(!way("https://127.0.0.1:4000/"));
        assert!(!way("http://localhost:4000/"));
        assert!(!way("http://127.0.0.1.example.com:4000/"));
        assert!(!way("https://huggingface.co/"));
    }
}
