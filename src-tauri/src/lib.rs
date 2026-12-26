//! halOS Desktop. This library is the app on every platform; `main.rs` only starts it on a computer.
//! What only a desktop can do goes in a module of its own behind `#[cfg(desktop)]`, so that an
//! Android build stays possible.

/// Opens the window and runs until it is closed.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("halOS Desktop could not start");
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    fn json(text: &str) -> Value {
        serde_json::from_str(text).expect("valid JSON")
    }

    /// The window may do nothing on the computer. A permission is added on purpose, together with
    /// the feature that needs it, and this test then names it.
    #[test]
    fn the_window_has_no_permissions() {
        let config = json(include_str!("../tauri.conf.json"));
        // Without this list, every file in capabilities/ would be switched on.
        assert_eq!(
            config["app"]["security"]["capabilities"],
            serde_json::json!(["main"])
        );
        let capability = json(include_str!("../capabilities/main.json"));
        assert_eq!(capability["permissions"], serde_json::json!([]));
    }

    /// The window shows only the app's own files: nothing from the network, no inline scripts.
    #[test]
    fn the_page_is_locked_down() {
        let security = &json(include_str!("../tauri.conf.json"))["app"]["security"];
        let csp = security["csp"].as_str().expect("a content security policy");
        assert!(csp.starts_with("default-src 'self';"), "{csp}");
        assert!(!csp.contains("unsafe"), "{csp}");
        assert!(!csp.contains("https:"), "{csp}");
        assert_eq!(security["freezePrototype"], true);
    }
}
