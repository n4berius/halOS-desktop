//! What the window may ask the app. Each command has a permission in permissions/, and the window
//! gets only those in capabilities/main.json. The window never sees the token.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use reqwest::Method;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::async_runtime::{JoinHandle, spawn, spawn_blocking};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::sync::Notify;

use crate::keys::KeyStore;
use crate::manage::{self, Way};
use crate::server::{self, Event, Failed, Name, Paired, Server};
use crate::view;

pub struct App {
    store: Arc<dyn KeyStore>,
    device: String,
    /// The server in use, once it was read from the store.
    server: Mutex<Option<Server>>,
    /// What "Manage halOS" goes through, once it was opened.
    way: tokio::sync::Mutex<Option<Way>>,
    /// Whether the phone looks at halOS's alerts, once that was set.
    #[cfg(target_os = "android")]
    watching: tokio::sync::Mutex<Option<bool>>,
    /// Replies that are being written, by the window's number for them.
    replies: Mutex<HashMap<u32, Reply>>,
}

impl App {
    pub fn new(store: Arc<dyn KeyStore>, device: String) -> App {
        App {
            store,
            device,
            server: Default::default(),
            way: Default::default(),
            #[cfg(target_os = "android")]
            watching: Default::default(),
            replies: Default::default(),
        }
    }

    /// The server in use, if the window already asked for it. Never reads the key store, which
    /// may ask the person to unlock it.
    #[cfg(desktop)]
    pub(crate) fn known(&self) -> Option<Server> {
        self.server
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn set(&self, server: Option<Server>) {
        *self.server.lock().unwrap_or_else(|e| e.into_inner()) = server;
    }

    async fn server(&self) -> Result<Option<Server>, Problem> {
        let known = self
            .server
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if known.is_some() {
            return Ok(known);
        }
        let store = self.store.clone();
        let kept = blocking(move || store.load()).await?;
        let paired: Option<Paired> = kept.and_then(|t| serde_json::from_str(&t).ok());
        let server = paired.map(Server::new).transpose()?;
        self.set(server.clone());
        Ok(server)
    }

    async fn paired(&self) -> Result<Server, Problem> {
        self.server().await?.ok_or_else(|| Problem {
            message: "Pair the app with halOS first.".into(),
            unpaired: true,
        })
    }

    async fn forget(&self) -> Result<(), Problem> {
        self.set(None);
        *self.way.lock().await = None;
        let store = self.store.clone();
        blocking(move || store.clear()).await
    }
}

struct Reply {
    task: JoinHandle<()>,
    /// halOS's name for it.
    id: String,
    /// Says that the app was away.
    woken: Arc<Notify>,
}

/// What the window is told when something failed.
#[derive(Debug, Serialize)]
pub struct Problem {
    message: String,
    unpaired: bool,
}

impl From<Failed> for Problem {
    fn from(f: Failed) -> Problem {
        Problem {
            message: f.message,
            unpaired: f.unpaired,
        }
    }
}

/// A key store may wait for the person to unlock it.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, Problem> {
    let done = spawn_blocking(work).await;
    done.map_err(|e| e.to_string())
        .and_then(|r| r)
        .map_err(|e| Failed::new(format!("The app can't get at its saved sign-in: {e}")).into())
}

#[derive(Serialize)]
pub struct Where {
    hostname: String,
    address: String,
}

/// On a phone, asks for the network first if Android wants that.
async fn may_connect(_app: &AppHandle) -> Result<(), Problem> {
    #[cfg(target_os = "android")]
    crate::android::local_network(_app)
        .await
        .map_err(Failed::new)?;
    Ok(())
}

/// The server the app is paired with, without asking it anything.
#[tauri::command]
pub async fn paired(handle: AppHandle, app: State<'_, App>) -> Result<Option<Where>, Problem> {
    if app.server().await?.is_some() {
        may_connect(&handle).await?;
    }
    Ok(app.server().await?.map(|s| Where {
        hostname: s.paired.hostname.clone(),
        address: s.paired.address.clone(),
    }))
}

#[tauri::command]
pub async fn pair(
    handle: AppHandle,
    app: State<'_, App>,
    address: String,
    code: String,
) -> Result<(), Problem> {
    may_connect(&handle).await?;
    let paired = server::pair(&address, &code, &app.device).await?;
    let text = serde_json::to_string(&paired).map_err(|e| Failed::new(e.to_string()))?;
    let server = Server::new(paired)?;
    let store = app.store.clone();
    blocking(move || store.save(&text)).await?;
    app.set(Some(server));
    Ok(())
}

/// Signs the app out: halOS forgets it, and it forgets halOS. Also when halOS can't be reached.
#[tauri::command]
pub async fn unpair(app: State<'_, App>) -> Result<(), Problem> {
    if let Ok(Some(server)) = app.server().await {
        let _ = server.ask(Method::DELETE, "/app/self", None).await;
    }
    app.forget().await
}

/// Opens halOS's web page, if this app may manage halOS.
#[tauri::command]
pub async fn manage(handle: AppHandle, app: State<'_, App>) -> Result<(), Problem> {
    let server = app.paired().await?;
    let me = server.ask(Method::GET, "/app/me", None).await?;
    if me["manage"] != true {
        return Err(Failed::new(
            "This app may not manage halOS. On halOS's web page, open Connect an app, then \
             halOS app, and switch on Manage halOS for it.",
        )
        .into());
    }
    let name = server.paired.hostname.clone();
    let (address, port) = {
        let mut way = app.way.lock().await;
        if way.is_none() {
            *way = Some(manage::open(server).await?);
        }
        let way = way.as_ref().expect("just made");
        (way.address(), way.port)
    };
    view::show(&handle, &name, &address, port).map_err(|e| Failed::new(e).into())
}

/// On a phone, starts or stops the alerts, when that changed since the app was opened.
async fn watch_alerts(_handle: &AppHandle, _app: &App, _on: bool) {
    #[cfg(target_os = "android")]
    {
        let mut watching = _app.watching.lock().await;
        if *watching != Some(_on) {
            *watching = Some(_on);
            // On its own: Android may ask the person first, and the answer to status can't wait.
            let handle = _handle.clone();
            spawn(async move { crate::android::watch_alerts(&handle, _on).await });
        }
    }
}

/// Who is signed in, the model, and whether it runs.
#[tauri::command]
pub async fn status(handle: AppHandle, app: State<'_, App>) -> Result<Value, Problem> {
    let server = app.paired().await?;
    let mut me = server.ask(Method::GET, "/app/me", None).await?;
    let models = server.ask(Method::GET, "/v1/models", None).await;
    me["running"] = json!(models.is_ok());
    // How much the model holds at once, in tokens. Engines say it in one of these places.
    if let Ok(models) = models {
        let first = &models["data"][0];
        me["context"] = json!(
            first["context_length"]
                .as_u64()
                .or_else(|| first["max_model_len"].as_u64())
                .or_else(|| first["meta"]["n_ctx"].as_u64())
        );
    }
    watch_alerts(
        &handle,
        &app,
        me["manage"] == true && me["user"]["role"] == "admin",
    )
    .await;
    Ok(me)
}

/// The ids of chats and replies go into addresses, so only what halOS makes gets through.
fn an_id(id: &str) -> Result<(), Problem> {
    if id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        Ok(())
    } else {
        Err(Failed::new("There is no such chat.").into())
    }
}

fn chat_path(id: &str) -> Result<String, Problem> {
    an_id(id)?;
    Ok(format!("/api/chats/{id}"))
}

#[tauri::command]
pub async fn chats(app: State<'_, App>) -> Result<Value, Problem> {
    let server = app.paired().await?;
    Ok(server.ask(Method::GET, "/api/chats", None).await?)
}

#[tauri::command]
pub async fn chat(app: State<'_, App>, id: String) -> Result<Value, Problem> {
    let (server, path) = (app.paired().await?, chat_path(&id)?);
    Ok(server.ask(Method::GET, &path, None).await?)
}

#[tauri::command]
pub async fn save_chat(
    app: State<'_, App>,
    id: String,
    title: String,
    messages: Vec<Value>,
    owner: String,
    project: Option<String>,
) -> Result<(), Problem> {
    let (server, path) = (app.paired().await?, chat_path(&id)?);
    let mut body = json!({ "title": title, "messages": messages, "owner": owner });
    // Left out, the chat stays in the project it is in.
    if let Some(project) = project {
        body["project"] = project.into();
    }
    server.ask(Method::PUT, &path, Some(&body)).await?;
    Ok(())
}

#[tauri::command]
pub async fn delete_chat(app: State<'_, App>, id: String) -> Result<(), Problem> {
    let (server, path) = (app.paired().await?, chat_path(&id)?);
    server.ask(Method::DELETE, &path, None).await?;
    Ok(())
}

fn project_path(id: &str) -> Result<String, Problem> {
    an_id(id).map_err(|_| Failed::new("There is no such project."))?;
    Ok(format!("/api/projects/{id}"))
}

#[tauri::command]
pub async fn projects(app: State<'_, App>) -> Result<Value, Problem> {
    let server = app.paired().await?;
    Ok(server.ask(Method::GET, "/api/projects", None).await?)
}

#[tauri::command]
pub async fn project(app: State<'_, App>, id: String) -> Result<Value, Problem> {
    let (server, path) = (app.paired().await?, project_path(&id)?);
    Ok(server.ask(Method::GET, &path, None).await?)
}

#[tauri::command]
pub async fn save_project(
    app: State<'_, App>,
    id: String,
    project: Value,
    owner: String,
) -> Result<(), Problem> {
    let (server, path) = (app.paired().await?, project_path(&id)?);
    let mut body = project;
    body["owner"] = owner.into();
    server.ask(Method::PUT, &path, Some(&body)).await?;
    Ok(())
}

#[tauri::command]
pub async fn delete_project(app: State<'_, App>, id: String) -> Result<(), Problem> {
    let (server, path) = (app.paired().await?, project_path(&id)?);
    server.ask(Method::DELETE, &path, None).await?;
    Ok(())
}

/// A piece of a reply, as the window gets it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Piece {
    /// A line of the server's event stream.
    Line(String),
    /// It comes again from its start.
    Again(bool),
    /// The reply ended. With what went wrong, if something did.
    End(Option<String>),
}

/// Asks the model for a reply to `messages`, or without them takes up one that halOS went on
/// writing. halOS keeps it by `id` while the app is away.
#[tauri::command]
pub async fn send(
    app: State<'_, App>,
    number: u32,
    id: String,
    chat: String,
    messages: Option<Vec<Value>>,
    tools: Option<Vec<Value>>,
    to: Channel<Piece>,
) -> Result<(), Problem> {
    an_id(&id)?;
    an_id(&chat)?;
    let server = app.paired().await?;
    let woken = Arc::new(Notify::new());
    let name = Name {
        id: id.clone(),
        chat,
    };
    let wake = woken.clone();
    let task = spawn(async move {
        // With switching on, a name that halOS doesn't know means the model that is loaded.
        let body = messages.map(|messages| {
            let mut body = json!({
                "model": "halos",
                "messages": messages,
                "stream": true,
                "stream_options": { "include_usage": true },
            });
            if let Some(tools) = tools.filter(|t| !t.is_empty()) {
                body["tools"] = tools.into();
            }
            body
        });
        let done = server
            .reply(body.as_ref(), &name, &wake, |event| {
                let _ = to.send(match event {
                    Event::Line(line) => Piece::Line(line.to_owned()),
                    Event::Again => Piece::Again(true),
                });
            })
            .await;
        let _ = to.send(Piece::End(done.err().map(|f| f.message)));
    });
    let mut replies = app.replies.lock().unwrap_or_else(|e| e.into_inner());
    replies.retain(|_, r| !r.task.inner().is_finished());
    if let Some(old) = replies.insert(number, Reply { task, id, woken }) {
        old.task.abort();
    }
    Ok(())
}

/// Stops a reply: halOS stops writing it.
#[tauri::command]
pub async fn stop(app: State<'_, App>, number: u32) -> Result<(), Problem> {
    let reply = {
        let mut replies = app.replies.lock().unwrap_or_else(|e| e.into_inner());
        replies.remove(&number)
    };
    if let Some(reply) = reply {
        reply.task.abort();
        app.paired().await?.forget(&reply.id).await;
    }
    Ok(())
}

/// The window is looked at again after a while, or the network is back.
#[tauri::command]
pub fn wake(app: State<'_, App>) {
    let replies = app.replies.lock().unwrap_or_else(|e| e.into_inner());
    for reply in replies.values() {
        reply.woken.notify_one();
    }
}

/// The chat replies that halOS has and the app may not: their names and their chats.
#[tauri::command]
pub async fn waiting(app: State<'_, App>) -> Result<Vec<Value>, Problem> {
    let server = app.paired().await?;
    // A halOS before 0.3.1 keeps none.
    let all = server.ask(Method::GET, "/api/making", None).await;
    Ok(all
        .ok()
        .and_then(|all| all.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter(|one| one["page"] == "chat")
        .map(|one| json!({ "id": one["id"], "chat": one["about"] }))
        .collect())
}
