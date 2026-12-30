//! Tool servers (MCP) that the person added. They are kept on this device and never come from
//! halOS, so that no server can point the app at one. A project switches them on, and the page asks
//! before each use.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use rmcp::ServiceExt;
use rmcp::model::CallToolRequestParams;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::commands::Problem;
use crate::server::Failed;

/// What a tool hands back goes into the model's context, which a long answer would fill.
const MOST: usize = 16_000;

#[derive(Default, Serialize, Deserialize)]
pub struct Kept {
    servers: Vec<Server>,
    /// Which of them each project has on.
    on: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Server {
    id: String,
    name: String,
    url: String,
}

fn file(handle: &AppHandle) -> Result<PathBuf, Problem> {
    let dir = handle.path().app_data_dir().map_err(no)?;
    Ok(dir.join("tools.json"))
}

fn no(e: impl std::fmt::Display) -> Problem {
    Failed::new(format!("The tool server didn't work: {e}")).into()
}

fn read(handle: &AppHandle) -> Result<Kept, Problem> {
    match fs::read(file(handle)?) {
        Ok(text) => serde_json::from_slice(&text).map_err(no),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Kept::default()),
        Err(e) => Err(no(e)),
    }
}

fn write(handle: &AppHandle, kept: &Kept) -> Result<(), Problem> {
    let file = file(handle)?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(no)?;
    }
    fs::write(file, serde_json::to_vec(kept).map_err(no)?).map_err(no)
}

/// One connection for one thing asked: tool servers over HTTP are cheap to open.
async fn connect(
    url: &str,
) -> Result<rmcp::service::RunningService<rmcp::RoleClient, ()>, Problem> {
    let transport = StreamableHttpClientTransport::with_client(
        http()?,
        StreamableHttpClientTransportConfig::with_uri(url),
    );
    tokio::time::timeout(Duration::from_secs(20), ().serve(transport))
        .await
        .map_err(|_| no("it didn't answer"))?
        .map_err(no)
}

/// The client for tool servers. On Android the usual one would check certificates through a part
/// of Android that would have to be set up first, so it is given Android's list of authorities.
fn http() -> Result<reqwest::Client, Problem> {
    let builder = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(authorities());
    builder.build().map_err(no)
}

/// The authorities Android ships. Android 14 and later keep them in the first of these folders.
#[cfg(target_os = "android")]
fn authorities() -> Vec<reqwest::Certificate> {
    [
        "/apex/com.android.conscrypt/cacerts",
        "/system/etc/security/cacerts",
    ]
    .iter()
    .find_map(|dir| fs::read_dir(dir).ok())
    .into_iter()
    .flatten()
    .filter_map(|entry| reqwest::Certificate::from_pem(&fs::read(entry.ok()?.path()).ok()?).ok())
    .collect()
}

async fn list(url: &str) -> Result<Vec<rmcp::model::Tool>, Problem> {
    let client = connect(url).await?;
    let tools = tokio::time::timeout(Duration::from_secs(20), client.list_all_tools())
        .await
        .map_err(|_| no("it didn't answer"))?
        .map_err(no)?;
    let _ = client.cancel().await;
    Ok(tools)
}

#[tauri::command]
pub fn tool_servers(handle: AppHandle) -> Result<Kept, Problem> {
    read(&handle)
}

/// Keeps a server, once it answered with its tools.
#[tauri::command]
pub async fn add_tool_server(
    handle: AppHandle,
    id: String,
    name: String,
    url: String,
) -> Result<(), Problem> {
    let url = url.trim().to_owned();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(Failed::new("The address starts with http:// or https://.").into());
    }
    list(&url).await?;
    let mut kept = read(&handle)?;
    kept.servers.push(Server {
        id,
        name: name.trim().chars().take(40).collect(),
        url,
    });
    write(&handle, &kept)
}

#[tauri::command]
pub fn remove_tool_server(handle: AppHandle, id: String) -> Result<(), Problem> {
    let mut kept = read(&handle)?;
    kept.servers.retain(|s| s.id != id);
    for on in kept.on.values_mut() {
        on.retain(|s| *s != id);
    }
    write(&handle, &kept)
}

#[tauri::command]
pub fn switch_tool_server(
    handle: AppHandle,
    project: String,
    id: String,
    on: bool,
) -> Result<(), Problem> {
    let mut kept = read(&handle)?;
    let list = kept.on.entry(project).or_default();
    list.retain(|s| *s != id);
    if on {
        list.push(id);
    }
    write(&handle, &kept)
}

/// The tools of the servers a project has on.
#[tauri::command]
pub async fn project_tools(handle: AppHandle, project: String) -> Result<Vec<Value>, Problem> {
    let kept = read(&handle)?;
    let on = kept.on.get(&project).cloned().unwrap_or_default();
    let mut all = Vec::new();
    for server in kept.servers.iter().filter(|s| on.contains(&s.id)) {
        let tools = list(&server.url).await.map_err(|_| {
            Problem::from(Failed::new(format!(
                "The tool server “{}” doesn't answer. Switch it off in the project, or try again.",
                server.name
            )))
        })?;
        all.extend(tools.into_iter().map(|t| {
            json!({
                "server": server.id,
                "serverName": server.name,
                "name": t.name,
                "description": t.description,
                "parameters": *t.input_schema,
            })
        }));
    }
    Ok(all)
}

/// Runs one tool. The page asked the person first.
#[tauri::command]
pub async fn use_tool(
    handle: AppHandle,
    server: String,
    name: String,
    args: serde_json::Map<String, Value>,
) -> Result<String, Problem> {
    let kept = read(&handle)?;
    let server = kept
        .servers
        .iter()
        .find(|s| s.id == server)
        .ok_or_else(|| no("it was removed"))?;
    let client = connect(&server.url).await?;
    let asked = CallToolRequestParams::new(name).with_arguments(args);
    let got = tokio::time::timeout(Duration::from_secs(120), client.call_tool(asked))
        .await
        .map_err(|_| no("it took too long"))?
        .map_err(no)?;
    let _ = client.cancel().await;
    let text: Vec<&str> = got
        .content
        .iter()
        .filter_map(|c| c.as_text().map(|t| t.text.as_str()))
        .collect();
    let mut text = text.join("\n");
    if text.is_empty() {
        text = got
            .structured_content
            .map(|v| v.to_string())
            .unwrap_or_else(|| "The tool returned nothing that is text.".into());
    }
    Ok(short(text))
}

/// The start and the end of a long answer.
fn short(text: String) -> String {
    let all: Vec<char> = text.chars().collect();
    if all.len() <= MOST {
        return text;
    }
    let part = |c: &[char]| c.iter().collect::<String>();
    format!(
        "{}\n\n[{} characters left out]\n\n{}",
        part(&all[..MOST * 3 / 4]),
        all.len() - MOST,
        part(&all[all.len() - MOST / 4..])
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_answer_keeps_its_start_and_end() {
        assert_eq!(short("abc".into()), "abc");
        let long = format!("start{}end", "é".repeat(2 * MOST));
        let got = short(long);
        assert!(got.starts_with("start") && got.ends_with("end"));
        assert!(got.chars().count() < MOST + 100 && got.contains("left out"));
    }
}
