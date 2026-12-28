//! Windows shell (spec §5): tray, Ctrl+Shift+Space quick add, Ctrl+Shift+V hold-to-talk,
//! catchphrase listener, close-to-tray, OS keystore secrets and Dropbox loopback sign-in.

mod local_sync;
mod oauth;
mod secrets;
mod voice;
#[cfg(feature = "wake")]
mod wake;
#[cfg(not(feature = "wake"))]
mod wake {
    //! Stub when built without the `wake` feature: the catchphrase is unavailable.
    #[derive(Default)]
    pub struct Wake;
    #[tauri::command]
    pub fn wake_start(_phrase: String, _background: bool) -> Result<(), String> {
        Err("The catchphrase isn't included in this build of the app.".into())
    }
    #[tauri::command]
    pub fn wake_stop() {}
}

use std::sync::Mutex;
use std::time::Instant;

use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const DEFAULT_QUICK_ADD: &str = "Ctrl+Shift+Space";
const DEFAULT_VOICE: &str = "Ctrl+Shift+V"; // spec §5; configurable in Settings
const ONE_THING_KEY: &str = "Ctrl+Shift+1"; // A12.3 mini-window

/** What the One Thing mini-window shows (set by the main window on every change). */
#[derive(Default, Clone, serde::Serialize, Deserialize)]
struct OneThing {
    path: String,
    title: String,
    detail: String,
}
struct OneThingState(Mutex<OneThing>);

fn toggle_one_thing(app: &AppHandle) {
    let Some(w) = app.get_webview_window("onething") else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    if let Ok(Some(m)) = w.primary_monitor() {
        let scale = m.scale_factor();
        let mw = m.size().width as f64 / scale;
        let _ = w.set_position(tauri::LogicalPosition::new(mw - 340.0 - 24.0, 24.0));
    }
    let _ = w.show();
}

#[tauri::command]
fn set_one_thing(app: AppHandle, path: String, title: String, detail: String) {
    let one = OneThing { path, title, detail };
    *app.state::<OneThingState>().0.lock().unwrap() = one.clone();
    let _ = app.emit_to("onething", "one-thing", one);
}

struct NagState(Mutex<OneThing>);

/// "Must not miss" reminders (nag mode): an always-on-top window that loops a sound until Done or Snooze.
#[tauri::command]
fn show_nag(app: AppHandle, path: String, title: String, body: String) -> Result<(), String> {
    let nag = OneThing { path, title, detail: body };
    *app.state::<NagState>().0.lock().unwrap() = nag.clone();
    let w = app.get_webview_window("nag").ok_or("no nag window")?;
    let _ = app.emit_to("nag", "nag", nag);
    w.center().map_err(|e| e.to_string())?;
    w.show().map_err(|e| e.to_string())?;
    let _ = w.set_focus();
    Ok(())
}

#[tauri::command]
fn get_nag(app: AppHandle) -> OneThing {
    app.state::<NagState>().0.lock().unwrap().clone()
}

#[tauri::command]
fn hide_nag(app: AppHandle) {
    if let Some(w) = app.get_webview_window("nag") {
        let _ = w.hide();
    }
}

/// S32: Windows Hello (face, fingerprint or PIN) before private notes open.
#[cfg(windows)]
#[tauri::command]
async fn hello_verify(app: AppHandle, reason: String) -> Result<bool, String> {
    use windows::core::{factory, HSTRING};
    use windows::Foundation::IAsyncOperation;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    let w = app.get_webview_window("main").ok_or("no window")?;
    let hwnd = HWND(w.hwnd().map_err(|e| e.to_string())?.0 as _);
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(|e| e.to_string())?;
    let op: IAsyncOperation<UserConsentVerificationResult> = unsafe { interop.RequestVerificationForWindowAsync(hwnd, &HSTRING::from(reason)) }.map_err(|e| e.to_string())?;
    let r = op.get().map_err(|e| e.to_string())?;
    Ok(r == UserConsentVerificationResult::Verified)
}

#[cfg(windows)]
#[tauri::command]
async fn hello_available() -> bool {
    use windows::Security::Credentials::UI::{UserConsentVerifier, UserConsentVerifierAvailability};
    UserConsentVerifier::CheckAvailabilityAsync()
        .and_then(|op| op.get())
        .map(|a| a == UserConsentVerifierAvailability::Available)
        .unwrap_or(false)
}

#[cfg(not(windows))]
#[tauri::command]
async fn hello_verify(_reason: String) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
#[tauri::command]
async fn hello_available() -> bool {
    false
}

/// Calendar without Google: write one event as .ics and open it in the default calendar app.
#[tauri::command]
fn open_ics(name: String, content: String) -> Result<(), String> {
    let safe: String = name.chars().filter(|c| c.is_alphanumeric() || " _-.".contains(*c)).collect();
    let file = std::env::temp_dir().join(if safe.ends_with(".ics") { safe } else { format!("{safe}.ics") });
    std::fs::write(&file, content).map_err(|e| e.to_string())?;
    tauri_plugin_opener::open_path(&file, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_one_thing(app: AppHandle) -> OneThing {
    app.state::<OneThingState>().0.lock().unwrap().clone()
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    let on = al.is_enabled().unwrap_or(false);
    if enabled && !on {
        al.enable().map_err(|e| e.to_string())?;
    } else if !enabled && on {
        al.disable().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Toast with buttons. Reminders use the "reminder" scenario, so they stay on screen until you act.
#[cfg(windows)]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn show_toast(app: AppHandle, id: String, title: String, body: String, kind: String, path: String, digest: String, looping: bool, hide: bool) -> Result<(), String> {
    use tauri_winrt_notification::{LoopableSound, Scenario, Sound, Toast};
    let _ = id;
    let app_id = if cfg!(debug_assertions) { Toast::POWERSHELL_APP_ID.to_string() } else { app.config().identifier.clone() };
    let mut t = Toast::new(&app_id).title(if hide { "Hacer reminder" } else { &title });
    if !hide {
        t = t.text1(&body);
    }
    if kind == "reminder" {
        t = t.scenario(Scenario::Reminder).add_button("Done", "done").add_button("Snooze 10 min", "snooze").add_button("Snooze 1 h", "snooze60").add_button("Tomorrow", "tomorrow");
        if looping {
            t = t.sound(Some(Sound::Loop(LoopableSound::Alarm)));
        }
    } else if kind == "timer" {
        // A timer that's gone off stays on screen until you answer it.
        t = t.scenario(Scenario::Reminder).add_button("Done", "done").add_button("+10 min", "timerMore").add_button("Stop", "timerStop");
        t = t.sound(Some(if looping { Sound::Loop(LoopableSound::Alarm) } else { Sound::Single(LoopableSound::Alarm) }));
    } else if kind == "timerStart" {
        t = t.add_button("Open", "open").add_button("Stop", "timerStop");
    } else if digest == "evening" {
        t = t.add_button("Push undone to tomorrow", "pushUndone").add_button("Open", "open");
    } else {
        t = t.add_button("Open", "open");
    }
    let handle = app.clone();
    t = t.on_activated(move |action| {
        let action = action.unwrap_or_else(|| "open".into());
        if action == "open" {
            show_main(&handle);
        }
        let _ = handle.emit_to("main", "toast-action", serde_json::json!({ "action": action, "path": path, "digest": digest }));
        Ok(())
    });
    t.show().map_err(|e| e.to_string())
}

#[cfg(not(windows))]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn show_toast(_app: AppHandle, _id: String, _title: String, _body: String, _kind: String, _path: String, _digest: String, _looping: bool, _hide: bool) -> Result<(), String> {
    Err("toasts with buttons are Windows-only".into())
}

struct Hotkeys {
    quick_add: Mutex<Option<Shortcut>>,
    voice: Mutex<Option<Shortcut>>,
    failures: Mutex<Vec<(String, String)>>, // (which, shortcut)
    voice_down: Mutex<Option<Instant>>,
}

#[derive(Deserialize, Clone)]
struct TrayItem {
    path: String,
    title: String,
    minutes: u32,
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn show_quick_add(app: &AppHandle) {
    let Some(w) = app.get_webview_window("quickadd") else { return };
    // Centre on the monitor under the cursor (the "active" monitor).
    if let Ok(pos) = app.cursor_position() {
        if let Ok(Some(m)) = w.monitor_from_point(pos.x, pos.y) {
            let scale = m.scale_factor();
            let (mx, my) = (m.position().x as f64 / scale, m.position().y as f64 / scale);
            let (mw, mh) = (m.size().width as f64 / scale, m.size().height as f64 / scale);
            let _ = w.set_position(tauri::LogicalPosition::new(mx + (mw - 560.0) / 2.0, my + (mh - 64.0) / 2.0));
        }
    }
    let _ = w.show();
    let _ = w.set_focus();
}

/// Small "Listening…" pill bottom-right of the primary monitor, near the tray.
fn show_pill(app: &AppHandle, show: bool) {
    let Some(w) = app.get_webview_window("listening") else { return };
    if !show {
        let _ = w.hide();
        return;
    }
    if let Ok(Some(m)) = w.primary_monitor() {
        let scale = m.scale_factor();
        let (mw, mh) = (m.size().width as f64 / scale, m.size().height as f64 / scale);
        let _ = w.set_position(tauri::LogicalPosition::new(mw - 168.0 - 16.0, mh - 44.0 - 64.0));
    }
    let _ = w.show();
}

fn build_tray_menu(app: &AppHandle, items: &[TrayItem]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    if items.is_empty() {
        menu.append(&MenuItem::with_id(app, "none", "No quick wins right now", false, None::<&str>)?)?;
    } else {
        for it in items {
            let label = format!("✓  {}  ({} min)", it.title, it.minutes);
            menu.append(&MenuItem::with_id(app, format!("complete:{}", it.path), label, true, None::<&str>)?)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "open", "Open", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "quick", "Quick add", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "onething", "The One Thing (Ctrl+Shift+1)", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "voice", "Voice add (hold the mic)", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?)?;
    Ok(menu)
}

#[tauri::command]
fn set_tray_quick_wins(app: AppHandle, items: Vec<TrayItem>) -> Result<(), String> {
    let menu = build_tray_menu(&app, &items).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn register(app: &AppHandle, slot: &Mutex<Option<Shortcut>>, text: &str) -> Result<(), String> {
    let new: Shortcut = text.parse().map_err(|_| format!("Couldn't read the shortcut \"{text}\""))?;
    let gs = app.global_shortcut();
    let mut current = slot.lock().unwrap();
    if let Some(old) = current.take() {
        let _ = gs.unregister(old);
    }
    match gs.register(new) {
        Ok(()) => {
            *current = Some(new);
            Ok(())
        }
        Err(e) => Err(format!("{text} is used by another app ({e})")),
    }
}

#[tauri::command]
fn set_hotkeys(app: AppHandle, quick_add: String, voice: String) -> Result<(), String> {
    let hk = app.state::<Hotkeys>();
    register(&app, &hk.quick_add, &quick_add)?;
    register(&app, &hk.voice, &voice)?;
    Ok(())
}

/// Startup registration failures, collected so the webview can report them once it has loaded.
#[tauri::command]
fn take_hotkey_failures(app: AppHandle) -> Vec<(String, String)> {
    std::mem::take(&mut *app.state::<Hotkeys>().failures.lock().unwrap())
}

pub fn run() {
    tauri::Builder::default()
        // One copy of Hacer at a time (must be the first plugin). Closing the window only hides it in
        // the tray, so opening Hacer again from the Start menu used to start a second copy: both turned
        // every capture into a task (duplicates), synced and reminded. Now the running copy comes forward.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A second start-with-Windows launch stays in the tray.
            if !args.iter().any(|a| a == "--minimized") {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    let hk = app.state::<Hotkeys>();
                    let is_quick = hk.quick_add.lock().unwrap().as_ref() == Some(shortcut);
                    let is_voice = hk.voice.lock().unwrap().as_ref() == Some(shortcut);
                    let one: Option<Shortcut> = ONE_THING_KEY.parse().ok();
                    if one.as_ref() == Some(shortcut) && event.state() == ShortcutState::Pressed {
                        toggle_one_thing(app);
                    } else if is_quick && event.state() == ShortcutState::Pressed {
                        show_quick_add(app);
                    } else if is_voice {
                        // The main webview runs the Web Speech API (or asks Rust to record) while held.
                        let mut down = hk.voice_down.lock().unwrap();
                        match event.state() {
                            ShortcutState::Pressed if down.is_none() => {
                                *down = Some(Instant::now());
                                show_pill(app, true);
                                let _ = app.emit_to("main", "voice-hold", serde_json::json!({ "state": "pressed", "heldMs": 0 }));
                            }
                            ShortcutState::Released => {
                                let held = down.take().map(|t| t.elapsed().as_millis() as u64).unwrap_or(0);
                                show_pill(app, false);
                                let _ = app.emit_to("main", "voice-hold", serde_json::json!({ "state": "released", "heldMs": held }));
                            }
                            _ => {}
                        }
                    }
                })
                .build(),
        )
        .manage(voice::Recorder::default())
        .manage(NagState(Mutex::new(OneThing { path: String::new(), title: String::new(), detail: String::new() })))
        .manage(OneThingState(Mutex::new(OneThing { path: String::new(), title: "Nothing for now".into(), detail: String::new() })))
        .manage(wake::Wake::default())
        .manage(Hotkeys { quick_add: Mutex::new(None), voice: Mutex::new(None), failures: Mutex::new(vec![]), voice_down: Mutex::new(None) })
        .invoke_handler(tauri::generate_handler![
            set_tray_quick_wins,
            set_hotkeys,
            take_hotkey_failures,
            set_one_thing,
            show_nag,
            hello_verify,
            open_ics,
            hello_available,
            get_nag,
            hide_nag,
            get_one_thing,
            set_autostart,
            show_toast,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            oauth::oauth_loopback,
            local_sync::local_sync_suggestions,
            local_sync::local_sync_read_file,
            local_sync::local_sync_resolve_file,
            local_sync::local_sync_write_file,
            local_sync::local_sync_stat,
            local_sync::local_sync_list_dir,
            local_sync::local_sync_read_in_dir,
            local_sync::local_sync_write_in_dir,
            local_sync::local_sync_delete_in_dir,
            local_sync::local_sync_mkdir_in_dir,
            voice::native_record_start,
            voice::native_record_stop,
            voice::native_record_stop_text,
            voice::voice_check,
            voice::handy_find,
            voice::handy_toggle,
            voice::handy_cancel,
            voice::native_record_take_wav,
            voice::native_record_cancel,
            wake::wake_start,
            wake::wake_stop
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Tray (spec §7.1). The webview fills in the quick wins once it loads.
            let menu = build_tray_menu(&handle, &[])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("Hacer")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let id = event.id().as_ref();
                    if let Some(task_id) = id.strip_prefix("complete:") {
                        let _ = app.emit_to("main", "tray-complete", serde_json::json!({ "path": task_id }));
                        return;
                    }
                    match id {
                        "open" | "voice" => show_main(app),
                        "quick" => show_quick_add(app),
                        "onething" => toggle_one_thing(app),
                        "settings" => {
                            show_main(app);
                            let _ = app.emit_to("main", "open-settings", ());
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // Default hotkeys; saved overrides are pushed from the webview via set_hotkeys.
            // Started with Windows: stay in the tray (digests and reminders run from here).
            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            if let Ok(s) = ONE_THING_KEY.parse::<Shortcut>() {
                let _ = handle.global_shortcut().register(s);
            }
            let hk = handle.state::<Hotkeys>();
            for (which, slot, text) in [("quickAdd", &hk.quick_add, DEFAULT_QUICK_ADD), ("voice", &hk.voice, DEFAULT_VOICE)] {
                if register(&handle, slot, text).is_err() {
                    hk.failures.lock().unwrap().push((which.to_string(), text.to_string()));
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing the main window minimises to the tray (quit from the tray menu).
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            // Quick add hides on focus loss without saving.
            WindowEvent::Focused(false) if window.label() == "quickadd" => {
                let _ = window.hide();
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Hacer");
}
