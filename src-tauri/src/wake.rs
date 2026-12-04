//! Catchphrase listener (on-device, offline) using Vosk.
//!
//! Stage 1: a recogniser restricted to a tiny grammar (the phrase + "[unk]") runs continuously.
//!          This is cheap and only ever "hears" the phrase.
//! Stage 2: after the phrase, a full recogniser transcribes until Vosk detects end of speech
//!          (a pause) or 30 s pass. The text is emitted to the main webview as `wake-transcript`.
//! Nothing is recorded to disk and nothing is sent anywhere by this module.
//!
//! Needs a Vosk model folder bundled as a resource (see README: resources/vosk-model).

use std::sync::mpsc;
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use vosk::{DecodingState, Model, Recognizer};

use crate::voice::{resample, stream_mic, to_i16, TARGET_RATE};

const UTTERANCE_MAX: Duration = Duration::from_secs(30);

struct Running {
    stop_tx: mpsc::Sender<()>,
    handle: JoinHandle<()>,
}

#[derive(Default)]
pub struct Wake {
    running: Mutex<Option<Running>>,
}

fn emit(app: &AppHandle, event: &str, payload: serde_json::Value) {
    let _ = app.emit_to("main", event, payload);
}

fn pill(app: &AppHandle, show: bool) {
    if let Some(w) = app.get_webview_window("listening") {
        let _ = if show { w.show() } else { w.hide() };
    }
}

fn contains_phrase(text: &str, phrase: &str) -> bool {
    !phrase.is_empty() && text.to_lowercase().contains(phrase)
}

#[tauri::command]
pub fn wake_start(app: AppHandle, phrase: String, background: bool) -> Result<(), String> {
    let state = app.state::<Wake>();
    let mut slot = state.running.lock().unwrap();
    if let Some(r) = slot.take() {
        let _ = r.stop_tx.send(());
        let _ = r.handle.join();
    }
    let phrase = phrase.trim().to_lowercase();
    let model = model(&app).ok_or_else(|| model_problem(&app))?;
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let app2 = app.clone();

    let handle = std::thread::spawn(move || {
        let grammar = [phrase.as_str(), "[unk]"];
        let mut spotter = match Recognizer::new_with_grammar(&model, TARGET_RATE as f32, &grammar) {
            Some(r) => r,
            None => return emit(&app2, "wake-error", serde_json::json!({ "message": "Couldn't start the catchphrase listener" })),
        };
        let mut full: Option<(Recognizer, Instant)> = None;
        let app_err = app2.clone(); // app2 moves into the audio callback below
        let app3 = app2.clone();
        let phrase2 = phrase.clone();
        // Background off: only listen while the main window is visible.
        let visible = move || background || app3.get_webview_window("main").map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false);

        let result = stream_mic(stop_rx, Duration::from_secs(60 * 60 * 24 * 365), move |samples, mic_rate| {
            if !visible() {
                return;
            }
            let pcm = to_i16(&resample(samples, mic_rate, TARGET_RATE));
            match &mut full {
                None => {
                    let finalized = matches!(spotter.accept_waveform(&pcm), Ok(DecodingState::Finalized));
                    let heard = if finalized {
                        spotter.result().single().map(|r| r.text.to_string()).unwrap_or_default()
                    } else {
                        spotter.partial_result().partial.to_string()
                    };
                    if contains_phrase(&heard, &phrase2) {
                        spotter.reset();
                        if let Some(r) = Recognizer::new(&model, TARGET_RATE as f32) {
                            full = Some((r, Instant::now()));
                            pill(&app2, true);
                            emit(&app2, "wake-listening", serde_json::json!({ "on": true }));
                        }
                    }
                }
                Some((rec, started)) => {
                    let finalized = matches!(rec.accept_waveform(&pcm), Ok(DecodingState::Finalized));
                    if finalized || started.elapsed() > UTTERANCE_MAX {
                        let text = rec.final_result().single().map(|r| r.text.to_string()).unwrap_or_default();
                        full = None;
                        pill(&app2, false);
                        emit(&app2, "wake-listening", serde_json::json!({ "on": false }));
                        let text = text.trim().to_string();
                        let text = text.strip_prefix(&phrase2).map(|s| s.trim().to_string()).unwrap_or(text);
                        if !text.is_empty() {
                            emit(&app2, "wake-transcript", serde_json::json!({ "text": text }));
                        }
                    }
                }
            }
        });
        if let Err(e) = result {
            emit(&app_err, "wake-error", serde_json::json!({ "message": e }));
        }
    });
    *slot = Some(Running { stop_tx, handle });
    Ok(())
}

#[tauri::command]
pub fn wake_stop(app: AppHandle) {
    if let Some(r) = app.state::<Wake>().running.lock().unwrap().take() {
        let _ = r.stop_tx.send(());
        let _ = r.handle.join();
    }
}

/// The speech model, loaded once it works (loading takes a second or two). A failed load is retried
/// next time, so a fix (or a model dropped into the app's data folder) takes effect without a restart.
static MODEL: Mutex<Option<&'static Model>> = Mutex::new(None);
static MODEL_ERR: Mutex<String> = Mutex::new(String::new());

/// Windows paths from Tauri can carry the `\\?\` prefix, which Vosk (Kaldi) can't open.
fn plain(p: std::path::PathBuf) -> std::path::PathBuf {
    let stripped = p.to_string_lossy().strip_prefix(r"\\?\").filter(|r| !r.starts_with("UNC")).map(str::to_owned);
    match stripped {
        Some(rest) => std::path::PathBuf::from(rest),
        None => p,
    }
}

fn is_model(p: &std::path::Path) -> bool {
    p.join("am").join("final.mdl").is_file() || p.join("conf").join("model.conf").is_file()
}

/// Where the model may be: bundled with the app, next to the exe, or put in the app's data folder by hand.
fn find_model(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(r) = app.path().resource_dir() {
        roots.push(plain(r));
    }
    if let Some(d) = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.to_path_buf())) {
        roots.push(plain(d));
    }
    if let Ok(d) = app.path().app_data_dir() {
        roots.push(plain(d));
    }
    for root in &roots {
        for rel in ["resources/vosk-model", "vosk-model", "_up_/resources/vosk-model", "resources"] {
            let p = root.join(rel);
            if is_model(&p) {
                return Ok(p);
            }
        }
        // A model folder unpacked one or two levels down (e.g. vosk-model/vosk-model-small-en-us-0.15).
        for dir in ["resources/vosk-model", "vosk-model", "resources"] {
            if let Ok(rd) = std::fs::read_dir(root.join(dir)) {
                for e in rd.flatten() {
                    if is_model(&e.path()) {
                        return Ok(e.path());
                    }
                }
            }
        }
    }
    let looked: Vec<String> = roots.iter().map(|r| r.display().to_string()).collect();
    Err(format!("No speech model folder found. Looked in: {}", looked.join(" ; ")))
}

fn copy_dir(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let dst = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &dst)?;
        } else {
            std::fs::copy(e.path(), dst)?;
        }
    }
    Ok(())
}

/// Vosk opens files with narrow (ANSI) paths, so a folder like C:\Users\José\… can't be read.
/// Copy the model once to a plain-ASCII folder and load it from there.
fn ascii_copy(p: &std::path::Path) -> Option<std::path::PathBuf> {
    if p.to_str().map_or(false, |s| s.is_ascii()) {
        return None;
    }
    let base = ["PUBLIC", "ProgramData", "SystemDrive"]
        .iter()
        .filter_map(|v| std::env::var(v).ok())
        .map(|b| if b.ends_with(':') { format!("{b}\\") } else { b })
        .find(|b| b.is_ascii())?;
    let dst = std::path::PathBuf::from(base).join("Hacer").join("vosk-model");
    if !is_model(&dst) {
        copy_dir(p, &dst).ok()?;
    }
    Some(dst)
}

fn load(p: &std::path::Path) -> Option<&'static Model> {
    Model::new(p.to_string_lossy()).map(|m| &*Box::leak(Box::new(m)))
}

fn model(app: &AppHandle) -> Option<&'static Model> {
    let mut slot = MODEL.lock().unwrap();
    if let Some(m) = *slot {
        return Some(m);
    }
    let res = find_model(app).and_then(|p| {
        load(&p)
            .or_else(|| ascii_copy(&p).and_then(|q| load(&q)))
            .ok_or_else(|| format!("The speech model in {} is there but couldn't be loaded (damaged, or a path Vosk can't read).", p.display()))
    });
    match res {
        Ok(m) => {
            *slot = Some(m);
            MODEL_ERR.lock().unwrap().clear();
            Some(m)
        }
        Err(e) => {
            *MODEL_ERR.lock().unwrap() = e;
            None
        }
    }
}

/// Why the model couldn't be loaded last time (empty if it loaded or wasn't tried yet).
pub fn model_problem(_app: &AppHandle) -> String {
    MODEL_ERR.lock().unwrap().clone()
}

/// Hold-to-talk on this PC: the whole recording through the full Vosk model. Offline, no key needed.
/// Vosk ends an utterance at every pause; each finished part has to be collected as it happens,
/// otherwise only the words after the last pause come back (often nothing: "Didn't catch that").
pub fn transcribe(app: &AppHandle, pcm: &[i16]) -> Result<String, String> {
    let model = model(app).ok_or("no-local")?;
    let mut rec = Recognizer::new(model, TARGET_RATE as f32).ok_or("Couldn't start speech recognition")?;
    let mut parts: Vec<String> = Vec::new();
    for chunk in pcm.chunks(8000) {
        if matches!(rec.accept_waveform(chunk), Ok(DecodingState::Finalized)) {
            if let Some(r) = rec.result().single() {
                parts.push(r.text.trim().to_string());
            }
        }
    }
    if let Some(r) = rec.final_result().single() {
        parts.push(r.text.trim().to_string());
    }
    Ok(parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" "))
}
