//! Microphone capture in Rust: the fallback for Ctrl+Shift+V when WebView2's Web Speech API isn't
//! available. Records 16 kHz mono WAV and hands the bytes to the webview, which sends them to the
//! user's speech-to-text provider. Audio is never written to disk.

use std::io::Cursor;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

pub const TARGET_RATE: u32 = 16_000;
const MAX_SECONDS: u64 = 62;

struct Active {
    stop_tx: mpsc::Sender<()>,
    handle: JoinHandle<Result<(Vec<f32>, u32), String>>,
}

#[derive(Default)]
pub struct Recorder {
    active: Mutex<Option<Active>>,
    /// The last recording (16 kHz mono), kept until it's turned into text or WAV.
    last: Mutex<Option<Vec<f32>>>,
}

impl Recorder {
    pub fn start(&self) -> Result<(), String> {
        let mut slot = self.active.lock().unwrap();
        if slot.is_some() {
            return Ok(());
        }
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let handle = std::thread::spawn(move || capture_until(stop_rx, Duration::from_secs(MAX_SECONDS)));
        *slot = Some(Active { stop_tx, handle });
        Ok(())
    }

    pub fn stop(&self) -> Result<Vec<u8>, String> {
        let active = self.active.lock().unwrap().take().ok_or("Not recording")?;
        let _ = active.stop_tx.send(());
        let (samples, rate) = active.handle.join().map_err(|_| "Recording failed".to_string())??;
        encode_wav(&resample(&samples, rate, TARGET_RATE), TARGET_RATE)
    }

    /// Stops and keeps the samples (16 kHz) for on-device transcription or WAV.
    pub fn stop_keep(&self) -> Result<Vec<f32>, String> {
        let active = self.active.lock().unwrap().take().ok_or("Not recording")?;
        let _ = active.stop_tx.send(());
        let (samples, rate) = active.handle.join().map_err(|_| "Recording failed".to_string())??;
        let pcm = resample(&samples, rate, TARGET_RATE);
        *self.last.lock().unwrap() = Some(pcm.clone());
        Ok(pcm)
    }

    pub fn cancel(&self) {
        if let Some(active) = self.active.lock().unwrap().take() {
            let _ = active.stop_tx.send(());
            let _ = active.handle.join();
        }
    }
}

#[tauri::command]
pub fn native_record_start(rec: tauri::State<'_, Recorder>) -> Result<(), String> {
    rec.start()
}

/// Returns raw WAV bytes (an ArrayBuffer in JS), not JSON.
#[tauri::command]
pub fn native_record_stop(rec: tauri::State<'_, Recorder>) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(rec.stop()?))
}

/// Stops recording and transcribes on this PC (Vosk, offline). If this build has no speech model,
/// fails with "no-local" and keeps the audio for `native_record_take_wav` (your speech-to-text key).
/// Async so the window doesn't freeze while the speech model works.
#[tauri::command]
pub async fn native_record_stop_text(app: tauri::AppHandle, rec: tauri::State<'_, Recorder>) -> Result<String, String> {
    let pcm = rec.stop_keep()?;
    local_text(&app, &pcm)
}

/// Settings → Voice → "Test the microphone": record a few seconds and report what happened.
#[derive(serde::Serialize)]
pub struct VoiceCheck {
    device: String,
    rate: u32,
    channels: u16,
    format: String,
    seconds: f32,
    peak: f32,
    model: bool,
    /// Why the offline model isn't available, with the folders it looked in.
    model_detail: String,
    text: Option<String>,
    error: Option<String>,
}

#[tauri::command]
pub async fn voice_check(app: tauri::AppHandle, seconds: u64) -> VoiceCheck {
    let host = cpal::default_host();
    let mut out = VoiceCheck { device: String::new(), rate: 0, channels: 0, format: String::new(), seconds: 0.0, peak: 0.0, model: false, model_detail: String::new(), text: None, error: None };
    match host.default_input_device() {
        None => out.error = Some("No microphone found".into()),
        Some(d) => {
            out.device = d.name().unwrap_or_default();
            if let Ok(c) = d.default_input_config() {
                out.rate = c.sample_rate().0;
                out.channels = c.channels();
                out.format = format!("{:?}", c.sample_format());
            }
        }
    }
    if out.error.is_none() {
        let (tx, rx) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(seconds.clamp(1, 10)));
            let _ = tx.send(());
        });
        match capture_until(rx, Duration::from_secs(12)) {
            Err(e) => out.error = Some(e),
            Ok((samples, rate)) => {
                out.seconds = samples.len() as f32 / rate.max(1) as f32;
                out.peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
                let pcm = resample(&samples, rate, TARGET_RATE);
                match local_text(&app, &pcm) {
                    Ok(t) => {
                        out.model = true;
                        out.text = Some(t);
                    }
                    Err(e) if e == "no-local" => {
                        out.model = false;
                        out.model_detail = model_problem(&app);
                    }
                    Err(e) => out.error = Some(e),
                }
            }
        }
    }
    out
}

#[cfg(feature = "wake")]
fn local_text(app: &tauri::AppHandle, pcm: &[f32]) -> Result<String, String> {
    crate::wake::transcribe(app, &to_i16(pcm))
}

#[cfg(feature = "wake")]
fn model_problem(app: &tauri::AppHandle) -> String {
    crate::wake::model_problem(app)
}

#[cfg(not(feature = "wake"))]
fn model_problem(_app: &tauri::AppHandle) -> String {
    "This build was made without offline speech.".into()
}

#[cfg(not(feature = "wake"))]
fn local_text(_app: &tauri::AppHandle, _pcm: &[f32]) -> Result<String, String> {
    Err("no-local".into())
}

/// The last recording as WAV bytes (for a speech-to-text provider).
#[tauri::command]
pub fn native_record_take_wav(rec: tauri::State<'_, Recorder>) -> Result<tauri::ipc::Response, String> {
    let pcm = rec.last.lock().unwrap().take().ok_or("Nothing recorded")?;
    Ok(tauri::ipc::Response::new(encode_wav(&pcm, TARGET_RATE)?))
}

#[tauri::command]
pub fn native_record_cancel(rec: tauri::State<'_, Recorder>) {
    rec.cancel()
}

/// Opens the default microphone and calls `on_samples(mono_frames, sample_rate)` until `stop_rx` fires
/// or `max` passes. Runs on the calling thread (cpal streams aren't Send everywhere).
pub fn stream_mic<F: FnMut(&[f32], u32) + Send + 'static>(stop_rx: mpsc::Receiver<()>, max: Duration, on_samples: F) -> Result<u32, String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("No microphone found")?;
    let supported = device.default_input_config().map_err(|e| e.to_string())?;
    let rate = supported.sample_rate().0;
    let channels = supported.channels() as usize;
    let config: cpal::StreamConfig = supported.config();
    let sink = Arc::new(Mutex::new(on_samples));
    let err_fn = |e| eprintln!("audio stream error: {e}");

    macro_rules! stream_for {
        ($t:ty, $conv:expr) => {{
            let sink = sink.clone();
            let mut mono: Vec<f32> = Vec::with_capacity(4096);
            device.build_input_stream(
                &config,
                move |data: &[$t], _: &cpal::InputCallbackInfo| {
                    mono.clear();
                    for frame in data.chunks(channels) {
                        let sum: f32 = frame.iter().map(|s| $conv(*s)).sum();
                        mono.push(sum / channels as f32);
                    }
                    (sink.lock().unwrap())(&mono, rate);
                },
                err_fn,
                None,
            )
        }};
    }

    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => stream_for!(f32, |s: f32| s),
        cpal::SampleFormat::I16 => stream_for!(i16, |s: i16| s as f32 / 32768.0),
        cpal::SampleFormat::U16 => stream_for!(u16, |s: u16| (s as f32 - 32768.0) / 32768.0),
        other => return Err(format!("Unsupported sample format {other:?}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    let _ = stop_rx.recv_timeout(max);
    drop(stream);
    Ok(rate)
}

fn capture_until(stop_rx: mpsc::Receiver<()>, max: Duration) -> Result<(Vec<f32>, u32), String> {
    let buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let b = buf.clone();
    let rate = stream_mic(stop_rx, max, move |s, _| b.lock().unwrap().extend_from_slice(s))?;
    let samples = std::mem::take(&mut *buf.lock().unwrap());
    Ok((samples, rate))
}

pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || input.is_empty() {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let out_len = (input.len() as f64 / ratio) as usize;
    (0..out_len)
        .map(|i| {
            let pos = i as f64 * ratio;
            let idx = pos as usize;
            let frac = (pos - idx as f64) as f32;
            let a = input[idx];
            let b = *input.get(idx + 1).unwrap_or(&a);
            a + (b - a) * frac
        })
        .collect()
}

pub fn to_i16(samples: &[f32]) -> Vec<i16> {
    samples.iter().map(|s| (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).collect()
}

fn encode_wav(samples: &[f32], rate: u32) -> Result<Vec<u8>, String> {
    let spec = hound::WavSpec { channels: 1, sample_rate: rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut w = hound::WavWriter::new(&mut cursor, spec).map_err(|e| e.to_string())?;
        for s in to_i16(samples) {
            w.write_sample(s).map_err(|e| e.to_string())?;
        }
        w.finalize().map_err(|e| e.to_string())?;
    }
    Ok(cursor.into_inner())
}

// ---------- Handy (handy.computer): offline Parakeet/Whisper, driven from Hacer's mic button ----------
// Hacer runs `handy --toggle-transcription` to start and stop Handy's recording. Handy then pastes the
// text into the focused window (Hacer), and the web side catches that paste. Nothing goes online.

fn handy_candidates(custom: Option<String>) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if let Some(c) = custom.filter(|c| !c.trim().is_empty()) {
        out.push(std::path::PathBuf::from(c.trim().trim_matches('"')));
    }
    for (var, rel) in [
        ("LOCALAPPDATA", "Handy\\handy.exe"),
        ("LOCALAPPDATA", "Programs\\Handy\\handy.exe"),
        ("ProgramFiles", "Handy\\handy.exe"),
        ("ProgramFiles(x86)", "Handy\\handy.exe"),
        ("LOCALAPPDATA", "Microsoft\\WinGet\\Links\\handy.exe"),
    ] {
        if let Ok(base) = std::env::var(var) {
            out.push(std::path::Path::new(&base).join(rel));
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            out.push(dir.join("handy.exe"));
        }
    }
    out
}

fn find_handy(custom: Option<String>) -> Option<std::path::PathBuf> {
    handy_candidates(custom).into_iter().find(|p| p.is_file())
}

fn quiet(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

#[cfg(windows)]
fn handy_running() -> bool {
    let mut cmd = std::process::Command::new("tasklist");
    cmd.args(["/FI", "IMAGENAME eq handy.exe", "/NH"]);
    quiet(&mut cmd).output().map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains("handy.exe")).unwrap_or(false)
}

#[cfg(not(windows))]
fn handy_running() -> bool {
    true
}

/// Where Handy is installed, if it is (Settings shows this).
#[tauri::command]
pub fn handy_find(custom: Option<String>) -> Option<String> {
    find_handy(custom).map(|p| p.display().to_string())
}

/// Start or stop Handy's recording. Starts Handy first (hidden) if it isn't running.
#[tauri::command]
pub async fn handy_toggle(custom: Option<String>) -> Result<(), String> {
    let exe = find_handy(custom).ok_or("handy-missing")?;
    if !handy_running() {
        quiet(&mut std::process::Command::new(&exe)).arg("--start-hidden").spawn().map_err(|e| format!("Couldn't start Handy: {e}"))?;
        // Give it a moment to load its model and listen for commands.
        std::thread::sleep(Duration::from_millis(2500));
    }
    let status = quiet(&mut std::process::Command::new(&exe)).arg("--toggle-transcription").status().map_err(|e| format!("Couldn't reach Handy: {e}"))?;
    if !status.success() {
        return Err("Handy didn't accept the command. Update Handy to the latest version.".into());
    }
    Ok(())
}

/// Stop Handy without transcribing (the mic was cancelled in Hacer).
#[tauri::command]
pub fn handy_cancel(custom: Option<String>) {
    if let Some(exe) = find_handy(custom) {
        let _ = quiet(&mut std::process::Command::new(exe)).arg("--cancel").spawn();
    }
}
