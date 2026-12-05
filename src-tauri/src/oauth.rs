//! Dropbox / Google sign-in via a loopback redirect: http://127.0.0.1:<port>/auth/<provider>

use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
pub struct OAuthResult {
    code: String,
    state: String,
}

static OAUTH_GEN: AtomicU64 = AtomicU64::new(0);

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Hacer</title>\
<body style=\"font-family:system-ui;padding:3rem\"><h1>Signed in</h1><p>You can close this tab and return to Hacer.</p></body>";

fn error_page(msg: &str) -> String {
    let escaped = msg
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        "<!doctype html><meta charset=utf-8><title>Hacer</title>\
<body style=\"font-family:system-ui;padding:3rem\"><h1>Sign-in failed</h1><p>{escaped}</p><p>You can close this tab and check the Sync log in Hacer.</p></body>"
    )
}

#[tauri::command]
pub async fn oauth_loopback(app: tauri::AppHandle, url: String, port: u16) -> Result<OAuthResult, String> {
    // Bump generation so any previously abandoned listener releases its port immediately.
    let my_gen = OAUTH_GEN.fetch_add(1, Ordering::SeqCst) + 1;

    // Give a cancelled listener up to ~400ms to drop its TcpListener before binding.
    let mut listener = None;
    let mut last_err = String::new();
    for _ in 0..8 {
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(e) => {
                last_err = format!("Port {port} is busy: {e}");
                std::thread::sleep(Duration::from_millis(60));
            }
        }
    }
    let listener = listener.ok_or(last_err)?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;

    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || -> Result<OAuthResult, String> {
        // Give the user five minutes to sign in.
        let deadline = Instant::now() + Duration::from_secs(300);
        loop {
            if OAUTH_GEN.load(Ordering::SeqCst) != my_gen {
                return Err("Sign-in superseded by a newer attempt".into());
            }
            if Instant::now() > deadline {
                return Err("Sign-in timed out after 5 minutes".into());
            }
            let mut stream = match listener.accept() {
                Ok((s, _)) => s,
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(e) => return Err(e.to_string()),
            };
            stream.set_nonblocking(false).ok();
            stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
            let mut line = String::new();
            if BufReader::new(&stream).read_line(&mut line).is_err() {
                continue;
            }
            // "GET /auth/dropbox?code=...&state=... HTTP/1.1"
            let path = line.split_whitespace().nth(1).unwrap_or("");
            if !path.starts_with("/auth/") {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
                continue;
            }
            let parsed = url::Url::parse(&format!("http://127.0.0.1{path}")).map_err(|e| e.to_string())?;
            let get = |k: &str| parsed.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());

            if let Some(err) = get("error_description").or_else(|| get("error")) {
                let body = error_page(&err);
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                return Err(err);
            }

            let body = DONE_PAGE;
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            return match (get("code"), get("state")) {
                (Some(code), Some(state)) => Ok(OAuthResult { code, state }),
                _ => Err("Sign-in was cancelled".into()),
            };
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
