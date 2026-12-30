//! What the app needs from Android itself: the key store, the question whether it may reach the
//! network, and the camera for the pairing code. The Android half is in `android/`. On every other
//! system this crate is empty.

#![cfg(target_os = "android")]

use serde::Deserialize;
use serde_json::json;
use tauri::{
    Manager, Runtime, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

/// The Android half, once the plugin is set up.
pub struct Android<R: Runtime = Wry>(PluginHandle<R>);

// Not derived: that would ask the same of the runtime, which can't be copied.
impl<R: Runtime> Clone for Android<R> {
    fn clone(&self) -> Self {
        Android(self.0.clone())
    }
}

#[derive(Deserialize)]
struct Text {
    text: Option<String>,
}

#[derive(Deserialize)]
struct Granted {
    granted: bool,
}

impl<R: Runtime> Android<R> {
    /// Encrypts with a key that never leaves the phone's key store.
    pub fn seal(&self, text: &str) -> Result<String, String> {
        let sealed: Text = self.run("seal", text)?;
        sealed.text.ok_or_else(|| "nothing came back".into())
    }

    /// None: the key is gone, as after the app's data was restored on another phone.
    pub fn open(&self, sealed: &str) -> Result<Option<String>, String> {
        self.run::<Text>("open", sealed).map(|t| t.text)
    }

    fn run<T: serde::de::DeserializeOwned>(&self, command: &str, text: &str) -> Result<T, String> {
        self.0
            .run_mobile_plugin(command, json!({ "text": text }))
            .map_err(|e| e.to_string())
    }

    /// Shows halOS's web page from `address`, which is on this phone, in a screen of its own.
    pub fn open_page(&self, address: &str, title: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde_json::Value>(
                "openPage",
                json!({ "address": address, "title": title }),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Has halOS's alerts shown as notifications, also while the app is closed, or no more.
    /// `file` holds the sealed sign-in. Asks for the permission if it has to.
    pub async fn watch_alerts(&self, file: &str, on: bool) -> Result<(), String> {
        self.0
            .run_mobile_plugin_async::<serde_json::Value>(
                "watchAlerts",
                json!({ "file": file, "on": on }),
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Android 17 asks the person before an app may reach machines in their network. Shows that
    /// question if it has to, and says what the answer is.
    pub async fn local_network(&self) -> Result<bool, String> {
        self.0
            .run_mobile_plugin_async::<Granted>("localNetwork", ())
            .await
            .map(|g| g.granted)
            .map_err(|e| e.to_string())
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("halos-android")
        .setup(|app, api| {
            let handle =
                api.register_android_plugin("io.github.n4berius.halos.android", "HalosPlugin")?;
            app.manage(Android(handle));
            Ok(())
        })
        .build()
}
