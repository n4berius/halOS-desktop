//! Code Mode: a folder of this computer that the model may look into and, when the person says
//! yes, change. The person picks the folder in the system's own window, so the page can't choose
//! one. Its chats are kept on this device, because what they quote is here.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncReadExt;
use tokio::sync::oneshot;

use crate::commands::Problem;
use crate::server::Failed;
use crate::tools::{flatpak, may_leave_flatpak, short};

/// A file larger than this is neither searched nor read.
const LARGEST: u64 = 2_000_000;
const MOST_FILES: usize = 500;
const MOST_MATCHES: usize = 100;
/// Folders that are full of other people's files.
const SKIPPED: [&str; 4] = ["node_modules", "target", "__pycache__", "venv"];

/// The commands that are running, each with the way to end it, by their chat.
#[derive(Default)]
pub struct Running(Mutex<HashMap<String, oneshot::Sender<()>>>);

#[derive(Default, Serialize, Deserialize)]
struct Folders {
    folders: Vec<Folder>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Folder {
    id: String,
    path: PathBuf,
}

#[derive(Serialize)]
pub struct Listed {
    id: String,
    path: String,
    chats: Vec<Named>,
}

#[derive(Serialize)]
pub struct Named {
    id: String,
    title: String,
    updated: u64,
}

#[derive(Serialize, Deserialize)]
struct Chat {
    title: String,
    updated: u64,
    /// As the page wrote them.
    messages: Value,
    /// What each file the model changed held before, or nothing for a file it made.
    #[serde(default)]
    before: BTreeMap<String, Option<String>>,
}

fn no(why: impl Into<String>) -> Problem {
    Failed::new(why).into()
}

fn failed(e: std::io::Error) -> Problem {
    no(e.to_string())
}

/// Ids come from the page and become file names.
fn plain(id: &str) -> Result<&str, Problem> {
    if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(id)
    } else {
        Err(no("That is not a name the app gave."))
    }
}

fn data(handle: &AppHandle) -> Result<PathBuf, Problem> {
    let dir = handle
        .path()
        .app_data_dir()
        .map_err(|e| no(e.to_string()))?;
    Ok(dir.join("code"))
}

fn load<T: for<'a> Deserialize<'a>>(file: &Path) -> Result<Option<T>, Problem> {
    match fs::read(file) {
        Ok(text) => serde_json::from_slice(&text)
            .map(Some)
            .map_err(|e| no(format!("Couldn't read {}: {e}", file.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(failed(e)),
    }
}

/// Written beside and then moved over, so that a half written file never takes its place.
fn keep<T: Serialize>(file: &Path, value: &T) -> Result<(), Problem> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(failed)?;
    }
    let new = file.with_extension("new");
    let text = serde_json::to_vec(value).map_err(|e| no(e.to_string()))?;
    fs::write(&new, text).map_err(failed)?;
    fs::rename(new, file).map_err(failed)
}

fn folders(handle: &AppHandle) -> Result<Folders, Problem> {
    Ok(load(&data(handle)?.join("folders.json"))?.unwrap_or_default())
}

fn root(handle: &AppHandle, folder: &str) -> Result<PathBuf, Problem> {
    let found = folders(handle)?
        .folders
        .into_iter()
        .find(|f| f.id == folder);
    let path = found.ok_or_else(|| no("That folder was closed."))?.path;
    path.canonicalize()
        .map_err(|_| no(format!("The folder {} is gone.", path.display())))
}

fn chat_file(handle: &AppHandle, folder: &str, chat: &str) -> Result<PathBuf, Problem> {
    Ok(data(handle)?
        .join(plain(folder)?)
        .join(format!("{}.json", plain(chat)?)))
}

fn listed(handle: &AppHandle, folder: Folder) -> Result<Listed, Problem> {
    let mut chats = Vec::new();
    if let Ok(dir) = fs::read_dir(data(handle)?.join(&folder.id)) {
        for entry in dir.flatten() {
            let file = entry.path();
            let Some(id) = file.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if file.extension().is_none_or(|e| e != "json") {
                continue;
            }
            if let Ok(Some(chat)) = load::<Chat>(&file) {
                chats.push(Named {
                    id: id.to_owned(),
                    title: chat.title,
                    updated: chat.updated,
                });
            }
        }
    }
    chats.sort_by_key(|c| std::cmp::Reverse(c.updated));
    Ok(Listed {
        path: folder.path.display().to_string(),
        id: folder.id,
        chats,
    })
}

#[tauri::command]
pub fn code_folders(handle: AppHandle) -> Result<Vec<Listed>, Problem> {
    let all = folders(&handle)?.folders;
    all.into_iter().map(|f| listed(&handle, f)).collect()
}

/// Asks for a folder in the system's window. Nothing: the person closed it.
#[tauri::command]
pub async fn code_open(handle: AppHandle, id: String) -> Result<Option<String>, Problem> {
    plain(&id)?;
    let Some(picked) = handle.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| no("That isn't a folder on this computer."))?;
    // The Flatpak sees other folders only through a stand-in, which programs outside don't have.
    if flatpak() && path.starts_with("/run/user") {
        return Err(no("Pick a folder inside your home folder."));
    }
    let path = path.canonicalize().map_err(failed)?;
    if path.parent().is_none() {
        return Err(no("Pick a folder, not the whole computer."));
    }
    let mut all = folders(&handle)?;
    if let Some(open) = all.folders.iter().find(|f| f.path == path) {
        return Ok(Some(open.id.clone()));
    }
    all.folders.push(Folder {
        id: id.clone(),
        path,
    });
    keep(&data(&handle)?.join("folders.json"), &all)?;
    Ok(Some(id))
}

/// Forgets a folder and its chats. The folder itself stays as it is.
#[tauri::command]
pub fn code_close(handle: AppHandle, folder: String) -> Result<(), Problem> {
    let mut all = folders(&handle)?;
    all.folders.retain(|f| f.id != folder);
    keep(&data(&handle)?.join("folders.json"), &all)?;
    match fs::remove_dir_all(data(&handle)?.join(plain(&folder)?)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(failed(e)),
        _ => Ok(()),
    }
}

#[derive(Serialize)]
pub struct Read {
    messages: Value,
    changed: usize,
}

#[tauri::command]
pub fn code_chat(handle: AppHandle, folder: String, chat: String) -> Result<Read, Problem> {
    let kept: Chat =
        load(&chat_file(&handle, &folder, &chat)?)?.ok_or_else(|| no("That chat was deleted."))?;
    Ok(Read {
        messages: kept.messages,
        changed: kept.before.len(),
    })
}

#[tauri::command]
pub fn code_save(
    handle: AppHandle,
    folder: String,
    chat: String,
    title: String,
    messages: Value,
) -> Result<(), Problem> {
    root(&handle, &folder)?;
    let file = chat_file(&handle, &folder, &chat)?;
    let before = load::<Chat>(&file)?.map(|c| c.before).unwrap_or_default();
    let updated = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    keep(
        &file,
        &Chat {
            title,
            updated,
            messages,
            before,
        },
    )
}

#[tauri::command]
pub fn code_delete(handle: AppHandle, folder: String, chat: String) -> Result<(), Problem> {
    fs::remove_file(chat_file(&handle, &folder, &chat)?).map_err(failed)
}

/// Where `name` is inside `root`. Nothing outside it: not by "..", and not through a link.
fn inside(root: &Path, name: &str) -> Result<PathBuf, String> {
    let outside = || format!("{name} is not inside the folder.");
    let mut path = root.to_path_buf();
    for part in Path::new(name).components() {
        match part {
            Component::Normal(p) => path.push(p),
            Component::CurDir => continue,
            _ => return Err(outside()),
        }
        if let Ok(meta) = fs::symlink_metadata(&path)
            && meta.is_symlink()
        {
            path = path.canonicalize().map_err(|_| outside())?;
            if !path.starts_with(root) {
                return Err(outside());
            }
        }
    }
    Ok(path)
}

/// The files under `dir`, as paths from `root`. Links, hidden files and others' files are left out.
fn files(root: &Path, dir: &Path, found: &mut Vec<String>, most: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if found.len() >= most {
            return;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if name.starts_with('.') || (kind.is_dir() && SKIPPED.contains(&name.as_str())) {
            continue;
        }
        if kind.is_dir() {
            files(root, &entry.path(), found, most);
        } else if kind.is_file()
            && let Ok(path) = entry.path().strip_prefix(root)
        {
            found.push(path.to_string_lossy().into_owned());
        }
    }
}

fn text_of(path: &Path, name: &str) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{name}: {e}"))?;
    if !meta.is_file() || meta.len() > LARGEST {
        return Err(format!("{name} is not a file that can be read here."));
    }
    fs::read_to_string(path).map_err(|_| format!("{name} is not text."))
}

fn arg<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    args[name]
        .as_str()
        .ok_or_else(|| format!("\"{name}\" is missing."))
}

/// The tools that only look.
fn look(root: &Path, tool: &str, args: &Value) -> Result<String, String> {
    let under = inside(root, args["path"].as_str().unwrap_or(""))?;
    match tool {
        "list_files" => {
            let mut found = Vec::new();
            files(root, &under, &mut found, MOST_FILES + 1);
            let more = found.len() > MOST_FILES;
            found.truncate(MOST_FILES);
            let mut text = found.join("\n");
            if more {
                text.push_str("\n[more files; list a folder of it]");
            }
            Ok(if text.is_empty() {
                "No files.".into()
            } else {
                text
            })
        }
        "search" => {
            let wanted = arg(args, "text")?;
            let mut all = Vec::new();
            files(root, &under, &mut all, 20_000);
            let mut matches = Vec::new();
            'files: for name in all {
                let Ok(text) = text_of(&root.join(&name), &name) else {
                    continue;
                };
                for (n, line) in text.lines().enumerate() {
                    if line.contains(wanted) {
                        let line: String = line.trim().chars().take(200).collect();
                        matches.push(format!("{name}:{}: {line}", n + 1));
                        if matches.len() == MOST_MATCHES {
                            matches.push("[more matches left out]".into());
                            break 'files;
                        }
                    }
                }
            }
            Ok(if matches.is_empty() {
                "No matches.".into()
            } else {
                matches.join("\n")
            })
        }
        "read_file" => {
            let name = arg(args, "path")?;
            let text = text_of(&under, name)?;
            let from = args["from_line"].as_u64().unwrap_or(1).max(1) as usize;
            Ok(short(
                text.lines().skip(from - 1).collect::<Vec<_>>().join("\n"),
            ))
        }
        _ => Err("There is no such tool.".into()),
    }
}

/// What a file is to hold after a change, and what it holds now.
fn change(path: &Path, tool: &str, args: &Value) -> Result<(Option<String>, String), String> {
    let name = arg(args, "path")?;
    let old = if path.exists() {
        Some(text_of(path, name)?)
    } else {
        None
    };
    let new = if tool == "write_file" {
        arg(args, "content")?.to_owned()
    } else {
        let text = old
            .as_deref()
            .ok_or_else(|| format!("{name} is not there."))?;
        let (from, to) = (arg(args, "old_text")?, arg(args, "new_text")?);
        match text.matches(from).count() {
            1 => text.replacen(from, to, 1),
            0 => return Err(format!("old_text is not in {name}.")),
            n => return Err(format!("old_text is in {name} {n} times. Give more of it.")),
        }
    };
    Ok((old, new))
}

/// Runs one tool of Code Mode. The page asked the person first about anything but looking.
#[tauri::command]
pub async fn code_tool(
    handle: AppHandle,
    running: State<'_, Running>,
    folder: String,
    chat: String,
    tool: String,
    args: Value,
) -> Result<String, Problem> {
    let root = root(&handle, &folder)?;
    match tool.as_str() {
        "edit_file" | "write_file" => {
            let name = arg(&args, "path").map_err(no)?;
            let path = inside(&root, name).map_err(no)?;
            let (old, new) = change(&path, &tool, &args).map_err(no)?;
            // What it was is kept before it changes.
            let file = chat_file(&handle, &folder, &chat)?;
            let mut kept: Chat = load(&file)?.ok_or_else(|| no("The chat was deleted."))?;
            let from_root = path.strip_prefix(&root).map_err(|_| no("Not inside."))?;
            kept.before
                .entry(from_root.to_string_lossy().into_owned())
                .or_insert(old);
            keep(&file, &kept)?;
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir).map_err(failed)?;
            }
            fs::write(&path, new).map_err(failed)?;
            Ok(format!("Changed {name}."))
        }
        "run_command" => {
            let line = arg(&args, "command").map_err(no)?;
            let (end, ended) = oneshot::channel();
            if let Ok(mut all) = running.0.lock() {
                all.insert(chat.clone(), end);
            }
            let result = command(&root, line, ended).await;
            if let Ok(mut all) = running.0.lock() {
                all.remove(&chat);
            }
            result
        }
        _ => look(&root, &tool, &args).map_err(no),
    }
}

/// Runs a command line in the folder, with a shell, for two minutes at most.
async fn command(root: &Path, line: &str, ended: oneshot::Receiver<()>) -> Result<String, Problem> {
    let mut command = if flatpak() {
        if !may_leave_flatpak() {
            return Err(no("Running programs is switched off for this Flatpak."));
        }
        let mut command = tokio::process::Command::new("flatpak-spawn");
        let mut directory = std::ffi::OsString::from("--directory=");
        directory.push(root);
        command
            .args(["--host", "--watch-bus"])
            .arg(directory)
            .args(["--", "sh", "-c", line]);
        command
    } else if cfg!(windows) {
        let mut command = tokio::process::Command::new("cmd");
        command.args(["/C", line]).current_dir(root);
        command
    } else {
        let mut command = tokio::process::Command::new("sh");
        command.args(["-c", line]).current_dir(root);
        command
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // A group of its own, so that what it starts can be ended with it.
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(failed)?;
    let group = child.id();
    let (mut out, mut err) = (child.stdout.take(), child.stderr.take());
    let (mut said, mut complained) = (Vec::new(), Vec::new());
    let done = async {
        let out = async {
            if let Some(out) = &mut out {
                let _ = out.take(LARGEST).read_to_end(&mut said).await;
            }
        };
        let err = async {
            if let Some(err) = &mut err {
                let _ = err.take(LARGEST).read_to_end(&mut complained).await;
            }
        };
        tokio::join!(out, err);
        child.wait().await
    };
    let how = tokio::select! {
        status = tokio::time::timeout(Duration::from_secs(120), done) => match status {
            Ok(status) => Ok(status.map_err(failed)?),
            Err(_) => Err("It took longer than two minutes and was stopped."),
        },
        _ = ended => Err("The person stopped it."),
    };
    #[cfg(unix)]
    if how.is_err()
        && let Some(group) = group
    {
        let _ = tokio::process::Command::new("kill")
            .args(["-KILL", "--", &format!("-{group}")])
            .status()
            .await;
    }
    #[cfg(not(unix))]
    let _ = group;
    let mut text = String::from_utf8_lossy(&said).into_owned();
    text.push_str(&String::from_utf8_lossy(&complained));
    text.push_str(&match how {
        Ok(status) if status.success() => "\n[done]".into(),
        Ok(status) => format!("\n[failed: {status}]"),
        Err(why) => format!("\n[{why}]"),
    });
    Ok(short(text.trim().to_owned()))
}

#[tauri::command]
pub fn code_stop(running: State<'_, Running>, chat: String) {
    if let Ok(mut all) = running.0.lock()
        && let Some(end) = all.remove(&chat)
    {
        let _ = end.send(());
    }
}

/// Puts the files back as they were before this chat changed them. Returns how many.
#[tauri::command]
pub fn code_undo(handle: AppHandle, folder: String, chat: String) -> Result<usize, Problem> {
    let root = root(&handle, &folder)?;
    let file = chat_file(&handle, &folder, &chat)?;
    let mut kept: Chat = load(&file)?.ok_or_else(|| no("The chat was deleted."))?;
    let all = kept.before.len();
    for (name, before) in std::mem::take(&mut kept.before) {
        let path = inside(&root, &name).map_err(no)?;
        match before {
            Some(text) => fs::write(path, text).map_err(failed)?,
            None => match fs::remove_file(path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(failed(e)),
                _ => {}
            },
        }
    }
    keep(&file, &kept)?;
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "halos-code-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src/a.ts"), "one\ntwo\ntwo\n").unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn nothing_outside_the_folder_is_reached() {
        let root = folder();
        assert!(inside(&root, "src/a.ts").is_ok());
        assert!(inside(&root, "new/file").is_ok());
        for name in ["../x", "src/../../x", "/etc/passwd"] {
            assert!(inside(&root, name).is_err(), "{name}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", root.join("etc")).unwrap();
            std::os::unix::fs::symlink("/nowhere", root.join("gone")).unwrap();
            assert!(inside(&root, "etc/passwd").is_err());
            assert!(inside(&root, "gone").is_err());
        }
    }

    #[test]
    fn it_lists_searches_and_reads() {
        let root = folder();
        fs::write(root.join(".secret"), "two").unwrap();
        assert_eq!(look(&root, "list_files", &json!({})).unwrap(), "src/a.ts");
        assert_eq!(
            look(&root, "search", &json!({ "text": "one" })).unwrap(),
            "src/a.ts:1: one"
        );
        let read = json!({ "path": "src/a.ts", "from_line": 2 });
        assert_eq!(look(&root, "read_file", &read).unwrap(), "two\ntwo");
    }

    #[test]
    fn an_edit_must_say_which_place() {
        let path = folder().join("src/a.ts");
        let edit = |from: &str| json!({ "path": "src/a.ts", "old_text": from, "new_text": "1" });
        let (old, new) = change(&path, "edit_file", &edit("one")).unwrap();
        assert_eq!(
            (old.unwrap().as_str(), new.as_str()),
            ("one\ntwo\ntwo\n", "1\ntwo\ntwo\n")
        );
        assert!(change(&path, "edit_file", &edit("two")).is_err());
        assert!(change(&path, "edit_file", &edit("three")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_command_runs_in_the_folder_and_can_be_stopped() {
        let root = folder();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (_end, ended) = oneshot::channel();
            let got = command(&root, "ls src; exit 3", ended).await.unwrap();
            assert!(got.starts_with("a.ts") && got.contains("failed"), "{got}");
            let (end, ended) = oneshot::channel();
            end.send(()).unwrap();
            let got = command(&root, "sleep 30", ended).await.unwrap();
            assert!(got.contains("stopped"), "{got}");
        });
    }
}
