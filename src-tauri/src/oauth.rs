//! Dropbox / Google sign-in via a loopback redirect: http://127.0.0.1:<port>/auth/<provider>

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::time::Duration;

use serde::Serialize;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
pub struct OAuthResult {
    code: String,
    state: String,
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Smart Triage</title>\
<body style=\"font-family:system-ui;padding:3rem\"><h1>Signed in</h1><p>You can close this tab and return to Smart Triage.</p></body>";

#[tauri::command]
pub async fn oauth_loopback(app: tauri::AppHandle, url: String, port: u16) -> Result<OAuthResult, String> {
    let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| format!("Port {port} is busy: {e}"))?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || -> Result<OAuthResult, String> {
        listener.set_nonblocking(false).ok();
        // Give the user five minutes to sign in.
        let deadline = std::time::Instant::now() + Duration::from_secs(300);
        for stream in listener.incoming() {
            if std::time::Instant::now() > deadline {
                break;
            }
            let mut stream = stream.map_err(|e| e.to_string())?;
            stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
            let mut line = String::new();
            BufReader::new(&stream).read_line(&mut line).map_err(|e| e.to_string())?;
            // "GET /auth/dropbox?code=...&state=... HTTP/1.1"
            let path = line.split_whitespace().nth(1).unwrap_or("");
            if !path.starts_with("/auth/") {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
                continue;
            }
            let parsed = url::Url::parse(&format!("http://127.0.0.1{path}")).map_err(|e| e.to_string())?;
            let get = |k: &str| parsed.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
            let body = DONE_PAGE;
            let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
            return match (get("code"), get("state")) {
                (Some(code), Some(state)) => Ok(OAuthResult { code, state }),
                _ => Err("Sign-in was cancelled".into()),
            };
        }
        Err("Sign-in timed out".into())
    })
    .await
    .map_err(|e| e.to_string())?
}
