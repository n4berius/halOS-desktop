//! halOS Desktop. This library is the app on every platform; `main.rs` only starts it on a computer.
//! What only a desktop can do goes in a module of its own behind `#[cfg(desktop)]`, so that an
//! Android build stays possible.

#[cfg(target_os = "android")]
mod android;
#[cfg(desktop)]
mod code;
mod commands;
#[cfg(desktop)]
mod desktop;
mod keys;
mod manage;
#[cfg(desktop)]
mod notify;
mod server;
mod tools;
mod view;

use std::sync::Arc;

use tauri::{Manager, Url, Wry, plugin::TauriPlugin};

/// Opens the window and runs until it is closed.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Tool servers are reached with the system's certificates. halOS's own connection names its
    // provider itself.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let builder = tauri::Builder::default().plugin(own_pages_only());
    // For the app's own questions. The page gets none of it.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_halos_android::init());
    builder
        .setup(|app| {
            let file = keys::File(app.path().app_data_dir()?.join("server.json"));
            #[cfg(desktop)]
            let (store, device) = (Arc::new(desktop::System(file)), desktop::device_name());
            #[cfg(target_os = "android")]
            let (store, device) = (
                Arc::new(android::System {
                    file,
                    android: app
                        .state::<tauri_plugin_halos_android::Android>()
                        .inner()
                        .clone(),
                }),
                android::device_name(),
            );
            #[cfg(target_os = "ios")]
            let (store, device) = (Arc::new(file), String::from("A phone"));
            app.manage(commands::App::new(store, device));
            #[cfg(desktop)]
            app.manage(code::Running::default());
            #[cfg(desktop)]
            notify::start(
                app.handle().clone(),
                app.path().app_data_dir()?.join("alerts.json"),
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::paired,
            commands::pair,
            commands::unpair,
            commands::manage,
            commands::status,
            commands::chats,
            commands::chat,
            commands::save_chat,
            commands::delete_chat,
            commands::projects,
            commands::project,
            commands::save_project,
            commands::delete_project,
            tools::tool_servers,
            tools::add_tool_server,
            tools::remove_tool_server,
            tools::add_skill,
            tools::switch_tool_server,
            tools::project_tools,
            tools::use_tool,
            #[cfg(desktop)]
            code::code_folders,
            #[cfg(desktop)]
            code::code_open,
            #[cfg(desktop)]
            code::code_close,
            #[cfg(desktop)]
            code::code_chat,
            #[cfg(desktop)]
            code::code_save,
            #[cfg(desktop)]
            code::code_delete,
            #[cfg(desktop)]
            code::code_tool,
            #[cfg(desktop)]
            code::code_stop,
            #[cfg(desktop)]
            code::code_undo,
            commands::send,
            commands::stop,
            commands::wake,
            commands::waiting,
        ])
        .run(tauri::generate_context!())
        .expect("halOS Desktop could not start");
}

/// Keeps the window on the app's own page. The content security policy limits what the page loads,
/// not where the window goes.
fn own_pages_only() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("own-pages")
        .on_navigation(|webview, url| match webview.label() {
            view::LABEL => view::stays(webview.app_handle(), url),
            _ => is_own_page(url),
        })
        .build()
}

fn is_own_page(url: &Url) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,      // Linux and macOS
        ("http", Some("tauri.localhost")) => true, // Windows and Android
        ("http", Some("localhost")) => cfg!(dev) && url.port() == Some(1420), // `npm run tauri dev`
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn parse(text: &str) -> Value {
        serde_json::from_str(text).expect("valid JSON")
    }

    fn config() -> Value {
        parse(include_str!("../tauri.conf.json"))
    }

    /// The page may ask the app only for these. A permission is added on purpose, together with
    /// the feature that needs it, and this test then names it.
    #[test]
    fn the_window_has_only_these_permissions() {
        let capability = parse(include_str!("../capabilities/main.json"));
        assert_eq!(capability["windows"], json!(["main"]));
        assert_eq!(
            capability["permissions"],
            json!([
                "allow-paired",
                "allow-pair",
                "allow-unpair",
                "allow-manage",
                "allow-status",
                "allow-chats",
                "allow-chat",
                "allow-save-chat",
                "allow-delete-chat",
                "allow-projects",
                "allow-project",
                "allow-save-project",
                "allow-delete-project",
                "allow-tool-servers",
                "allow-add-tool-server",
                "allow-remove-tool-server",
                "allow-add-skill",
                "allow-switch-tool-server",
                "allow-project-tools",
                "allow-use-tool",
                "allow-send",
                "allow-stop",
                "allow-wake",
                "allow-waiting"
            ])
        );
        assert_eq!(capability.get("remote"), None);
    }

    /// A phone's page may also ask for the camera to read a pairing code, and nothing more.
    #[test]
    fn a_phone_adds_only_the_scanner() {
        let capability = parse(include_str!("../capabilities/android.json"));
        assert_eq!(capability["windows"], json!(["main"]));
        assert_eq!(capability["platforms"], json!(["android"]));
        assert_eq!(
            capability["permissions"],
            json!(["halos-android:allow-scan"])
        );
        assert_eq!(capability.get("remote"), None);
    }

    /// Code Mode reads and changes files and runs commands, so only a computer's page has it.
    #[test]
    fn a_computer_adds_only_code_mode() {
        let capability = parse(include_str!("../capabilities/desktop.json"));
        assert_eq!(capability["windows"], json!(["main"]));
        assert_eq!(
            capability["platforms"],
            json!(["linux", "macOS", "windows"])
        );
        assert_eq!(
            capability["permissions"],
            json!([
                "allow-code-folders",
                "allow-code-open",
                "allow-code-close",
                "allow-code-chat",
                "allow-code-save",
                "allow-code-delete",
                "allow-code-tool",
                "allow-code-stop",
                "allow-code-undo"
            ])
        );
        assert_eq!(capability.get("remote"), None);
    }

    /// The window's security settings, in full. A change to them is made here as well.
    #[test]
    fn the_page_is_locked_down() {
        assert_eq!(
            config()["app"]["security"],
            json!({
                "csp": "default-src 'self'; img-src 'self' data:; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                "freezePrototype": true,
                // Without this list, every file in capabilities/ would be switched on.
                "capabilities": ["main", "android", "desktop"]
            })
        );
    }

    /// Tauri merges a platform's own file, such as tauri.linux.conf.json, over tauri.conf.json.
    #[test]
    fn no_platform_loosens_it() {
        for entry in std::fs::read_dir(env!("CARGO_MANIFEST_DIR")).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            assert!(
                !name.ends_with(".json5") && !name.starts_with("Tauri."),
                "{name}: settings go in tauri*.conf.json, where this test reads them"
            );
            if name != "tauri.conf.json"
                && name.starts_with("tauri.")
                && name.ends_with(".conf.json")
            {
                let other = parse(&std::fs::read_to_string(&path).unwrap());
                let app = other.get("app");
                assert!(
                    app.is_none_or(|a| a.is_object() && a.get("security").is_none()),
                    "{name}"
                );
            }
        }
    }

    #[test]
    fn the_window_stays_on_its_own_page() {
        let own = |url: &str| is_own_page(&url.parse().unwrap());
        assert!(own("tauri://localhost/"));
        assert!(own("http://tauri.localhost/index.html"));
        assert_eq!(own("http://localhost:1420/"), cfg!(dev));
        assert!(!own("http://localhost:8080/"));
        assert!(!own("https://tauri.localhost.example.com/"));
        assert!(!own("https://example.com/"));
        assert!(!own("file:///etc/passwd"));
        assert!(!own("data:text/html,hello"));
    }

    /// Android takes its version from tauri.conf.json only; without it every APK would say 1.0.
    #[test]
    fn one_version() {
        assert_eq!(config()["version"], env!("CARGO_PKG_VERSION"));
    }

    /// A version is A.B.C, each part one digit: after 0.3.9 comes 0.4.0.
    #[test]
    fn version_parts_have_one_digit() {
        let parts: Vec<&str> = env!("CARGO_PKG_VERSION").split('.').collect();
        assert_eq!(parts.len(), 3);
        assert!(parts.iter().all(|p| p.len() == 1), "{parts:?}");
    }
}
