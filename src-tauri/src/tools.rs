//! Tool servers (MCP) and skills that the person added. They are kept on this device and never
//! come from halOS, so that no server can push one to it. A project switches them on, and the page
//! asks before each use. On a computer a tool server may also be a program that runs on it.

use std::collections::BTreeMap;
use std::fs;
#[cfg(desktop)]
use std::path::Path;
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
const MOST_SKILL: usize = 100_000;

#[derive(Default, Serialize, Deserialize)]
pub struct Kept {
    servers: Vec<Server>,
    #[serde(default)]
    skills: Vec<Skill>,
    /// Which of both each project has on.
    on: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Server {
    id: String,
    name: String,
    /// Where it is reached. Empty for a program.
    #[serde(default)]
    url: String,
    /// The program and what it is started with. Empty for an address.
    #[serde(default)]
    command: String,
}

/// Instructions that the model reads when it needs them: a SKILL.md, or any text file.
#[derive(Clone, Serialize, Deserialize)]
pub struct Skill {
    id: String,
    name: String,
    description: String,
    text: String,
}

fn file(handle: &AppHandle) -> Result<PathBuf, Problem> {
    let dir = handle.path().app_data_dir().map_err(unkept)?;
    Ok(dir.join("tools.json"))
}

/// Plain words only: the library's own errors name Rust types and can hold a whole web page.
fn no(why: &str) -> Problem {
    Failed::new(format!("The tool server didn't work: {why}.")).into()
}

/// The file of this device that keeps them.
fn unkept(e: impl std::fmt::Display) -> Problem {
    Failed::new(format!("Couldn't keep your tool servers and skills: {e}")).into()
}

fn read(handle: &AppHandle) -> Result<Kept, Problem> {
    match fs::read(file(handle)?) {
        Ok(text) => serde_json::from_slice(&text).map_err(unkept),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Kept::default()),
        Err(e) => Err(unkept(e)),
    }
}

fn write(handle: &AppHandle, kept: &Kept) -> Result<(), Problem> {
    let file = file(handle)?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(unkept)?;
    }
    fs::write(file, serde_json::to_vec(kept).map_err(unkept)?).map_err(unkept)
}

type Client = rmcp::service::RunningService<rmcp::RoleClient, ()>;

/// One connection for one thing asked: tool servers are cheap to open.
async fn connect(server: &Server) -> Result<Client, Problem> {
    let wait = Duration::from_secs(30);
    if server.command.is_empty() {
        let transport = StreamableHttpClientTransport::with_client(
            http()?,
            StreamableHttpClientTransportConfig::with_uri(server.url.as_str()),
        );
        return tokio::time::timeout(wait, ().serve(transport))
            .await
            .map_err(|_| no("it didn't answer"))?
            .map_err(|_| no("nothing at that address answered as one. Check the address"));
    }
    #[cfg(desktop)]
    {
        let mut words = words(&server.command).into_iter();
        let program = words
            .next()
            .ok_or_else(|| no("there is no program to start"))?;
        let mut command = if flatpak() {
            // The programs are the computer's, not the Flatpak's. --watch-bus ends it with us.
            let mut command = tokio::process::Command::new("flatpak-spawn");
            command
                .args(["--host", "--watch-bus", "--"])
                .arg(program)
                .current_dir(std::env::var_os("HOME").unwrap_or_else(|| "/".into()));
            command
        } else {
            tokio::process::Command::new(program)
        };
        // What it writes about itself isn't for the model.
        command
            .args(words)
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        let transport = rmcp::transport::TokioChildProcess::new(command)
            .map_err(|_| no("that program couldn't be started. Check the command"))?;
        tokio::time::timeout(wait, ().serve(transport))
            .await
            .map_err(|_| no("it didn't answer"))?
            .map_err(|_| no("the program didn't answer as one. Check the command"))
    }
    #[cfg(not(desktop))]
    Err(no("a phone can't run programs"))
}

/// The client for tool servers. On Android the usual one would check certificates through a part
/// of Android that would have to be set up first, so it is given Android's list of authorities.
fn http() -> Result<reqwest::Client, Problem> {
    let builder = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(authorities());
    builder
        .build()
        .map_err(|_| no("this device couldn't start a connection"))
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

/// The words of a command line, with quotes keeping words together. No shell reads it, so nothing
/// in it is expanded or run besides the one program.
fn words(line: &str) -> Vec<String> {
    let mut all = Vec::new();
    let mut word = None::<String>;
    let mut quote = None;
    for c in line.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            None if c.is_whitespace() => all.extend(word.take()),
            _ => word.get_or_insert_default().push(c),
        }
    }
    all.extend(word);
    all
}

async fn list(server: &Server) -> Result<Vec<rmcp::model::Tool>, Problem> {
    let client = connect(server).await?;
    let tools = tokio::time::timeout(Duration::from_secs(20), client.list_all_tools())
        .await
        .map_err(|_| no("it didn't answer"))?
        .map_err(|_| no("it didn't say which tools it has"))?;
    let _ = client.cancel().await;
    Ok(tools)
}

#[tauri::command]
pub fn tool_servers(handle: AppHandle) -> Result<Kept, Problem> {
    read(&handle)
}

/// Keeps a server, once it answered with its tools. `at` is an address, or on a computer the
/// line that starts a program.
#[tauri::command]
pub async fn add_tool_server(
    handle: AppHandle,
    id: String,
    name: String,
    at: String,
) -> Result<(), Problem> {
    let at = at.trim().to_owned();
    let address = at.starts_with("https://") || at.starts_with("http://");
    let server = Server {
        id,
        name: name.trim().chars().take(40).collect(),
        url: if address { at.clone() } else { String::new() },
        command: if address { String::new() } else { at },
    };
    if !address {
        allow_program(&handle, &server.command)?;
    }
    list(&server).await?;
    let mut kept = read(&handle)?;
    kept.servers.push(server);
    write(&handle, &kept)
}

/// Whether the app is the Flatpak, which was given the right to start the computer's programs.
#[cfg(desktop)]
pub fn flatpak() -> bool {
    Path::new("/.flatpak-info").exists()
}

/// The person can take that right away again, with Flatseal for one.
#[cfg(desktop)]
fn may_run(info: &str) -> bool {
    info.lines()
        .any(|l| l.trim() == "org.freedesktop.Flatpak=talk")
}

#[cfg(desktop)]
pub fn may_leave_flatpak() -> bool {
    std::fs::read_to_string("/.flatpak-info").is_ok_and(|i| may_run(&i))
}

/// Asked by the app itself, not by its page: nothing on the page can have a program run that the
/// person didn't see here.
#[cfg(desktop)]
fn allow_program(handle: &AppHandle, command: &str) -> Result<(), Problem> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    if flatpak() && !may_leave_flatpak() {
        return Err(Failed::new(
            "Running programs is switched off for this Flatpak. To switch it on in Flatseal, add org.freedesktop.Flatpak under Session Bus, Talks.",
        )
        .into());
    }
    let yes = handle
        .dialog()
        .message(format!(
            "halOS Desktop will run this on your computer, as you:\n\n{command}\n\nIt runs whenever you chat in a project that has it on."
        ))
        .title("Run this program?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Run it".into(),
            "Cancel".into(),
        ))
        .blocking_show();
    if yes {
        Ok(())
    } else {
        Err(Failed::new("Not added.").into())
    }
}

#[cfg(not(desktop))]
fn allow_program(_: &AppHandle, _: &str) -> Result<(), Problem> {
    Err(Failed::new("The address starts with http:// or https://.").into())
}

#[tauri::command]
pub fn add_skill(handle: AppHandle, id: String, file: String, text: String) -> Result<(), Problem> {
    if text.len() > MOST_SKILL {
        return Err(Failed::new("A skill is at most 100 KB of text.").into());
    }
    let (name, description) = about(&file, &text);
    let mut kept = read(&handle)?;
    kept.skills.retain(|s| s.name != name);
    kept.skills.push(Skill {
        id,
        name,
        description,
        text,
    });
    write(&handle, &kept)
}

/// A skill's name and what it is for, from the head of a SKILL.md, or else from the file.
fn about(file: &str, text: &str) -> (String, String) {
    let head = text
        .strip_prefix("---")
        .and_then(|t| t.split_once("\n---"))
        .map_or("", |(head, _)| head);
    let field = |key: &str| {
        head.lines()
            .find_map(|l| l.strip_prefix(key)?.strip_prefix(':'))
            .map(|v| v.trim().trim_matches(['"', '\'']).to_owned())
            .filter(|v| !v.is_empty())
    };
    let name = field("name").unwrap_or_else(|| file.trim_end_matches(".md").to_owned());
    let first = text
        .lines()
        .map(|l| l.trim_start_matches('#').trim())
        .find(|l| !l.is_empty() && *l != "---");
    let description = field("description")
        .or_else(|| first.map(str::to_owned))
        .unwrap_or_default();
    (
        name.chars().take(60).collect(),
        description.chars().take(300).collect(),
    )
}

#[tauri::command]
pub fn remove_tool_server(handle: AppHandle, id: String) -> Result<(), Problem> {
    let mut kept = read(&handle)?;
    kept.servers.retain(|s| s.id != id);
    kept.skills.retain(|s| s.id != id);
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
        let tools = list(server).await.map_err(|_| {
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
    all.extend(kept.skills.iter().filter(|s| on.contains(&s.id)).map(|s| {
        json!({
            "server": s.id,
            "serverName": s.name,
            "name": "read_skill",
            "description": format!("Instructions of the skill “{}”: {}. Call it before doing that.", s.name, s.description),
            "parameters": { "type": "object", "properties": {} },
            "skill": true,
        })
    }));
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
    if let Some(skill) = kept.skills.iter().find(|s| s.id == server) {
        return Ok(skill.text.clone());
    }
    let server = kept
        .servers
        .iter()
        .find(|s| s.id == server)
        .ok_or_else(|| no("it was removed"))?;
    let client = connect(server).await?;
    let asked = CallToolRequestParams::new(name).with_arguments(args);
    let got = tokio::time::timeout(Duration::from_secs(120), client.call_tool(asked))
        .await
        .map_err(|_| no("it took too long"))?
        .map_err(refused)?;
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

/// What a server says about a call it turned down is for the model to read.
fn refused(e: rmcp::ServiceError) -> Problem {
    match e {
        rmcp::ServiceError::McpError(e) => no(&e.message.chars().take(300).collect::<String>()),
        _ => no("the connection to it broke"),
    }
}

/// The start and the end of a long answer.
pub fn short(text: String) -> String {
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
    fn a_command_line_is_split_and_never_run_by_a_shell() {
        assert_eq!(words("npx -y  server"), ["npx", "-y", "server"]);
        assert_eq!(
            words(r#""/a b/c" 'd; rm -rf ~' """#),
            ["/a b/c", "d; rm -rf ~", ""]
        );
        assert!(words("  ").is_empty());
    }

    #[test]
    fn a_skill_says_what_it_is_for() {
        let md = "---\nname: commits\ndescription: \"Write commit messages\"\n---\nDo it so.";
        assert_eq!(
            about("SKILL.md", md),
            ("commits".into(), "Write commit messages".into())
        );
        assert_eq!(
            about("tea.md", "# How to make tea\n\nBoil."),
            ("tea".into(), "How to make tea".into())
        );
    }

    #[cfg(desktop)]
    #[test]
    fn a_flatpak_that_lost_the_right_to_run_programs_is_noticed() {
        assert!(may_run(
            "[Session Bus Policy]\norg.freedesktop.Flatpak=talk\n"
        ));
        assert!(!may_run(
            "[Session Bus Policy]\norg.freedesktop.Flatpak=none\n"
        ));
        assert!(!may_run("[Application]\n"));
    }

    #[test]
    fn a_long_answer_keeps_its_start_and_end() {
        assert_eq!(short("abc".into()), "abc");
        let long = format!("start{}end", "é".repeat(2 * MOST));
        let got = short(long);
        assert!(got.starts_with("start") && got.ends_with("end"));
        assert!(got.chars().count() < MOST + 100 && got.contains("left out"));
    }
}
