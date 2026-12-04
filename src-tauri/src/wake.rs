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
    let model_dir = app.path().resource_dir().map_err(|e| e.to_string())?.join("resources").join("vosk-model");
    let model = Model::new(model_dir.to_string_lossy()).ok_or("Speech model missing. See README: Vosk model.")?;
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

/// The speech model, loaded once (loading it takes a second or two).
static MODEL: std::sync::OnceLock<Option<Model>> = std::sync::OnceLock::new();

pub fn model_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().resource_dir().map_err(|e| e.to_string())?.join("resources").join("vosk-model"))
}

fn model(app: &AppHandle) -> Option<&'static Model> {
    MODEL
        .get_or_init(|| model_path(app).ok().and_then(|p| Model::new(p.to_string_lossy())))
        .as_ref()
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
