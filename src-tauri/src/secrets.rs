//! Secrets in the OS credential store (Windows Credential Manager). Never synced or logged.
//!
//! Windows caps one credential at 2560 bytes (1280 UTF-16 characters), and sign-in tokens
//! (Dropbox's especially) are longer. A long value is split into parts: the main entry holds a
//! marker with the part count, and the parts live in "<name>#1", "<name>#2"…

const SERVICE: &str = "app.smarttriage";
/// Characters per part: at most 2 UTF-16 units each, so 600 stays under 1280 units.
const PART: usize = 600;
const MARK: &str = "\u{1}hacer-parts:";

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(|e| e.to_string())
}

fn part_name(name: &str, i: usize) -> String {
    format!("{name}#{i}")
}

fn parts_in(v: &str) -> Option<usize> {
    v.strip_prefix(MARK).and_then(|n| n.parse().ok())
}

fn read(name: &str) -> Result<Option<String>, String> {
    let head = match entry(name)?.get_password() {
        Ok(v) => v,
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let Some(n) = parts_in(&head) else { return Ok(Some(head)) };
    let mut out = String::new();
    for i in 1..=n {
        out.push_str(&entry(&part_name(name, i))?.get_password().map_err(|e| e.to_string())?);
    }
    Ok(Some(out))
}

fn delete_parts(name: &str) {
    if let Ok(Some(n)) = entry(name).map(|e| e.get_password().ok().and_then(|v| parts_in(&v))) {
        for i in 1..=n {
            if let Ok(e) = entry(&part_name(name, i)) {
                let _ = e.delete_credential();
            }
        }
    }
}

pub fn get(name: &str) -> Option<String> {
    read(name).ok().flatten()
}

#[tauri::command]
pub fn secret_get(name: String) -> Result<Option<String>, String> {
    read(&name)
}

#[tauri::command]
pub fn secret_set(name: String, value: String) -> Result<(), String> {
    delete_parts(&name);
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= PART {
        return entry(&name)?.set_password(&value).map_err(|e| e.to_string());
    }
    let chunks: Vec<String> = chars.chunks(PART).map(|c| c.iter().collect()).collect();
    for (i, c) in chunks.iter().enumerate() {
        entry(&part_name(&name, i + 1))?.set_password(c).map_err(|e| e.to_string())?;
    }
    entry(&name)?.set_password(&format!("{MARK}{}", chunks.len())).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn secret_delete(name: String) -> Result<(), String> {
    delete_parts(&name);
    match entry(&name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
