//! halOS's alerts as notifications of the computer, for as long as the app runs. The app asks for
//! the list once a minute and shows what it hasn't shown yet.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::async_runtime::{spawn, spawn_blocking};
use tauri::{AppHandle, Manager};

use crate::commands;

const EVERY: Duration = Duration::from_secs(60);
/// An alert that goes and comes again in this time isn't shown again.
const QUIET_S: u64 = 86400;
/// More new ones than this at once are told as a number.
const MOST: usize = 3;

/// What was shown for one server, with when it was last in the list.
#[derive(Default, Serialize, Deserialize)]
struct Shown {
    server: String,
    alerts: BTreeMap<String, u64>,
}

/// The alerts to show now, as title and text. Those of the first look at a server count as seen:
/// they were on its page before.
fn fresh(shown: &mut Shown, server: &str, alerts: &[Value], now: u64) -> Vec<(String, String)> {
    let first = shown.server != server;
    if first {
        *shown = Shown {
            server: server.to_owned(),
            alerts: BTreeMap::new(),
        };
    }
    let mut new = Vec::new();
    for a in alerts {
        // Alerts with the same "once" count as one, such as what one person asks for in an hour.
        let Some(id) = a["once"].as_str().or_else(|| a["id"].as_str()) else {
            continue;
        };
        if shown.alerts.insert(id.to_owned(), now).is_none() && !first {
            let text = |key: &str| a[key].as_str().unwrap_or_default().to_owned();
            new.push((text("title"), text("text")));
        }
    }
    shown.alerts.retain(|_, seen| *seen + QUIET_S > now);
    if new.len() > MOST {
        let text = "Open halOS to see them.".to_owned();
        new = vec![(format!("{} new alerts", new.len()), text)];
    }
    new
}

/// A notification's text may be read as markup.
fn plain(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn show(title: String, text: String) {
    let mut n = notify_rust::Notification::new();
    n.appname("halOS Desktop")
        .icon("io.github.n4berius.halos")
        .summary(&title);
    if cfg!(target_os = "linux") {
        n.body(&plain(&text));
    } else {
        n.body(&text);
    }
    if let Err(e) = n.show() {
        eprintln!("No notification: {e}");
    }
}

async fn look(app: &AppHandle, file: &Path) {
    let Some(server) = app.state::<commands::App>().known() else {
        return;
    };
    // An older halOS has no such list, and one that is off doesn't answer: the next look will do.
    let Ok(answer) = server.ask(Method::GET, "/app/alerts", None).await else {
        return;
    };
    let Some(alerts) = answer["alerts"].as_array() else {
        return;
    };
    let mut shown: Shown = std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let now = std::time::UNIX_EPOCH.elapsed().map_or(0, |d| d.as_secs());
    let new = fresh(&mut shown, &server.paired.fingerprint, alerts, now);
    let kept = serde_json::to_vec(&shown).unwrap_or_default();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(file, kept) {
        eprintln!("Can't note which alerts were shown: {e}");
    }
    let _ = spawn_blocking(move || {
        for (title, text) in new {
            show(title, text);
        }
    })
    .await;
}

pub fn start(app: AppHandle, file: PathBuf) {
    spawn(async move {
        loop {
            look(&app, &file).await;
            // Waiting on a thread of its own, so that the app needs no timer of an async runtime.
            let _ = spawn_blocking(|| std::thread::sleep(EVERY)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_alert_is_shown_once_and_old_ones_not_at_all() {
        let mut shown = Shown::default();
        let old = json!({ "id": "a", "title": "Old", "text": "" });
        let new = json!({ "id": "b", "title": "New", "text": "Look" });
        let there = [old.clone()];
        assert!(fresh(&mut shown, "one", &there, 10).is_empty());
        let both = [old, new];
        let told = fresh(&mut shown, "one", &both, 70);
        assert_eq!(told, [("New".to_owned(), "Look".to_owned())]);
        assert!(fresh(&mut shown, "one", &both, 130).is_empty());
        // Gone and back within a day: not again. After a day: again.
        assert!(fresh(&mut shown, "one", &[], 200).is_empty());
        assert!(fresh(&mut shown, "one", &both, 300).is_empty());
        fresh(&mut shown, "one", &[], 300 + QUIET_S);
        assert_eq!(fresh(&mut shown, "one", &both, 400 + QUIET_S).len(), 2);
        // Another server starts afresh.
        assert!(fresh(&mut shown, "two", &both, 500 + QUIET_S).is_empty());
    }

    #[test]
    fn many_at_once_are_told_as_a_number() {
        let mut shown = Shown::default();
        fresh(&mut shown, "one", &[], 1);
        let many: Vec<Value> = (0..5).map(|i| json!({ "id": i.to_string() })).collect();
        assert_eq!(fresh(&mut shown, "one", &many, 2)[0].0, "5 new alerts");
    }
}
