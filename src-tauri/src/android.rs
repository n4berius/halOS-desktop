//! What differs on a phone: the key for the server is sealed by Android's key store, and Android
//! is asked whether the app may reach the local network.

use std::process::Command;

use tauri::{AppHandle, Manager};
use tauri_plugin_halos_android::Android;

use crate::keys::{File, KeyStore};

/// The secret, sealed with a key that only this app on this phone can use, kept in a file.
pub struct System {
    pub file: File,
    pub android: Android,
}

impl KeyStore for System {
    fn load(&self) -> Result<Option<String>, String> {
        match self.file.load()? {
            Some(sealed) => self.android.open(&sealed),
            None => Ok(None),
        }
    }

    fn save(&self, secret: &str) -> Result<(), String> {
        self.file.save(&self.android.seal(secret)?)
    }

    fn clear(&self) -> Result<(), String> {
        self.file.clear()
    }
}

/// Only an admin's app that may manage halOS gets its alerts.
pub async fn watch_alerts(app: &AppHandle, on: bool) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let file = dir.join("server.json").to_string_lossy().into_owned();
    if let Err(e) = app.state::<Android>().watch_alerts(&file, on).await {
        eprintln!("No notifications: {e}");
    }
}

/// An error in words if the person said no.
pub async fn local_network(app: &AppHandle) -> Result<(), String> {
    if app.state::<Android>().local_network().await? {
        Ok(())
    } else {
        Err(
            "The app may not reach your network. In your phone's settings, allow “Nearby devices” \
             for halOS Desktop."
                .into(),
        )
    }
}

/// What halOS calls this phone in its list of apps, such as "Pixel 9".
pub fn device_name() -> String {
    Command::new("getprop")
        .arg("ro.product.model")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "A phone".into())
}
