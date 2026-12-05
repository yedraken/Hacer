//! Native local file and folder sync for Windows/desktop (no cloud account or OAuth needed).
//! Users can link a single `.hacer.json` backup file or a plain Markdown folder (e.g. inside OneDrive,
//! Google Drive Desktop, Dropbox, Syncthing, or Documents) and Hacer actively syncs to it.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

#[derive(Serialize)]
pub struct LocalDirEntry {
    pub path: String,
    pub folder: bool,
    pub modified_ms: u64,
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Safely joins a relative sync path ("/Inbox/Task.md") under `root`, rejecting any `..` escape.
fn safe_join(root: &str, rel: &str) -> Result<PathBuf, String> {
    let base = PathBuf::from(root);
    let mut out = base.clone();
    let trimmed = rel.trim_start_matches(['/', '\\']);
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(p) => out.push(p),
            Component::CurDir => {}
            _ => return Err(format!("Invalid relative path: {rel}")),
        }
    }
    Ok(out)
}

/// Suggests common synced folders present on this computer (OneDrive, Dropbox, Google Drive, Documents).
#[tauri::command]
pub fn local_sync_suggestions() -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut push_unique = |label: &str, base: PathBuf| {
        if base.is_dir() {
            let target = base.join("Hacer");
            if let Some(s) = target.to_str() {
                if !out.iter().any(|(_, existing)| existing == s) {
                    out.push((label.to_string(), s.to_string()));
                }
            }
        }
    };
    if let Ok(od) = std::env::var("OneDrive") {
        push_unique("OneDrive", PathBuf::from(od));
    }
    if let Ok(odc) = std::env::var("OneDriveConsumer") {
        push_unique("OneDrive", PathBuf::from(odc));
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .map(PathBuf::from);
    if let Some(h) = home {
        for (label, sub) in [
            ("OneDrive", "OneDrive"),
            ("Dropbox", "Dropbox"),
            ("Google Drive", "Google Drive"),
            ("iCloud Drive", "iCloudDrive"),
            ("Documents", "Documents"),
        ] {
            push_unique(label, h.join(sub));
        }
    }
    out
}

/// A backup "file" path that is really a folder (C:\Users\Ayo\Documents\Hacer_backup, or a Google
/// Drive folder) means the sync file inside it. Reading a folder as a file fails on Windows with
/// "Access is denied (os error 5)".
const SYNC_FILE_NAME: &str = "hacer-sync.hacer.json";

fn file_target(path: &str) -> PathBuf {
    let p = PathBuf::from(path.trim().trim_matches('"'));
    if p.is_dir() || (!p.exists() && p.extension().is_none()) {
        return p.join(SYNC_FILE_NAME);
    }
    p
}

/// "Access is denied" with a next step: on Windows this is usually Controlled folder access
/// (ransomware protection) guarding Documents, or a cloud folder that isn't available offline.
fn explain(action: &str, path: &str, e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::PermissionDenied {
        return format!(
            "Could not {action} {path}: Windows blocked access ({e}). If Windows Security → Virus & threat protection → Ransomware protection → Controlled folder access is on, allow Hacer there, or choose a folder outside Documents. For a Google Drive folder, right-click it → Offline access → Available offline."
        );
    }
    format!("Could not {action} {path}: {e}")
}

/// The file Hacer will actually use for a backup path (shown when linking).
#[tauri::command]
pub fn local_sync_resolve_file(path: String) -> String {
    file_target(&path).to_string_lossy().to_string()
}

#[tauri::command]
pub fn local_sync_read_file(path: String) -> Result<Option<String>, String> {
    let target = file_target(&path);
    let path = target.to_string_lossy().to_string();
    let p = target.as_path();
    if !p.exists() {
        return Ok(None);
    }
    fs::read_to_string(p).map(Some).map_err(|e| explain("read", &path, e))
}

#[tauri::command]
pub fn local_sync_write_file(path: String, content: String) -> Result<u64, String> {
    let target = file_target(&path);
    let path = target.to_string_lossy().to_string();
    let p = target.as_path();
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| explain("create the folder for", &path, e))?;
        }
    }
    // Write to a sibling temp file then rename for crash-safe updates; fall back to direct write if needed.
    let tmp = p.with_extension("hacer.tmp");
    if fs::write(&tmp, content.as_bytes()).is_ok() {
        if fs::rename(&tmp, p).is_err() {
            let _ = fs::remove_file(&tmp);
            fs::write(p, content.as_bytes()).map_err(|e| explain("write", &path, e))?;
        }
    } else {
        fs::write(p, content.as_bytes()).map_err(|e| explain("write", &path, e))?;
    }
    let ms = fs::metadata(p).map(|m| modified_ms(&m)).unwrap_or(0);
    Ok(ms)
}

#[tauri::command]
pub fn local_sync_stat(path: String) -> Result<Option<u64>, String> {
    let target = file_target(&path);
    let p = target.as_path();
    if !p.exists() {
        return Ok(None);
    }
    let meta = fs::metadata(p).map_err(|e| e.to_string())?;
    Ok(Some(modified_ms(&meta)))
}

fn walk_dir(root: &Path, dir: &Path, out: &mut Vec<LocalDirEntry>) -> Result<(), String> {
    let rd = fs::read_dir(dir).map_err(|e| format!("Could not read folder {}: {e}", dir.display()))?;
    for entry in rd {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == ".git" || name_str == ".DS_Store" || name_str == "desktop.ini" || name_str == "Thumbs.db" {
            continue;
        }
        let full = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let rel = full
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        let sync_path = format!("/{rel}");
        if meta.is_dir() {
            out.push(LocalDirEntry {
                path: sync_path,
                folder: true,
                modified_ms: modified_ms(&meta),
            });
            walk_dir(root, &full, out)?;
        } else if meta.is_file() {
            out.push(LocalDirEntry {
                path: sync_path,
                folder: false,
                modified_ms: modified_ms(&meta),
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub fn local_sync_list_dir(dir: String) -> Result<Vec<LocalDirEntry>, String> {
    let root = PathBuf::from(&dir);
    if !root.exists() {
        fs::create_dir_all(&root).map_err(|e| format!("Could not create folder {dir}: {e}"))?;
        return Ok(Vec::new());
    }
    if !root.is_dir() {
        return Err(format!("{dir} is not a folder"));
    }
    let mut out = Vec::new();
    walk_dir(&root, &root, &mut out)?;
    Ok(out)
}

#[tauri::command]
pub fn local_sync_read_in_dir(dir: String, rel: String) -> Result<Option<String>, String> {
    let p = safe_join(&dir, &rel)?;
    if !p.exists() {
        return Ok(None);
    }
    fs::read_to_string(&p)
        .map(Some)
        .map_err(|e| format!("Could not read {rel}: {e}"))
}

#[tauri::command]
pub fn local_sync_write_in_dir(dir: String, rel: String, content: String) -> Result<u64, String> {
    let p = safe_join(&dir, &rel)?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create subfolder for {rel}: {e}"))?;
    }
    fs::write(&p, content.as_bytes()).map_err(|e| format!("Could not write {rel}: {e}"))?;
    let ms = fs::metadata(&p).map(|m| modified_ms(&m)).unwrap_or(0);
    Ok(ms)
}

#[tauri::command]
pub fn local_sync_delete_in_dir(dir: String, rel: String) -> Result<bool, String> {
    let p = safe_join(&dir, &rel)?;
    if !p.exists() {
        return Ok(false);
    }
    fs::remove_file(&p).map_err(|e| format!("Could not delete {rel}: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn local_sync_mkdir_in_dir(dir: String, rel: String) -> Result<(), String> {
    let p = safe_join(&dir, &rel)?;
    fs::create_dir_all(&p).map_err(|e| format!("Could not create folder {rel}: {e}"))
}
