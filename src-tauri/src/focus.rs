//! Focus Chamber: blacks out every secondary monitor and turns the main window
//! into a fullscreen focus view on the primary monitor.
//!
//! Shortcuts:
//! - The configurable global shortcut (default `Ctrl+Alt+F`) enters focus mode from anywhere.
//!   Plain `F` is handled in the frontend while Palace has focus; registering a bare `F`
//!   globally would swallow that key in every other application.
//! - While focus mode is active, `Escape` is registered globally (the blackout overlays
//!   cover everything anyway) and released again on exit.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

use crate::db::{err, AppError, CmdResult};
use crate::settings::SettingsStore;

pub const BLACKOUT_PREFIX: &str = "blackout-";
pub const FOCUS_EVENT: &str = "focus-changed";

#[derive(Debug, Clone)]
struct SavedWindow {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    maximized: bool,
}

#[derive(Default)]
struct Inner {
    active: bool,
    started_at: Option<String>,
    saved: Option<SavedWindow>,
}

#[derive(Default)]
pub struct FocusState(Mutex<Inner>);

impl FocusState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FocusStatus {
    pub active: bool,
    pub started_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonitorInfo {
    pub index: usize,
    pub name: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

fn escape_shortcut() -> Shortcut {
    Shortcut::new(None, Code::Escape)
}

pub fn parse_shortcut(s: &str) -> CmdResult<Shortcut> {
    s.parse::<Shortcut>()
        .map_err(|e| AppError(format!("invalid shortcut '{s}': {e}")))
}

fn same_monitor(a: &Monitor, b: &Monitor) -> bool {
    a.position() == b.position() && a.size() == b.size()
}

/// The primary monitor is the one containing the main window; falls back to the
/// OS primary monitor, then to the first enumerated monitor.
fn primary_monitor(app: &AppHandle) -> CmdResult<Option<Monitor>> {
    if let Some(main) = app.get_webview_window("main") {
        if let Some(m) = main.current_monitor()? {
            return Ok(Some(m));
        }
    }
    if let Some(m) = app.primary_monitor()? {
        return Ok(Some(m));
    }
    Ok(app.available_monitors()?.into_iter().next())
}

/// Called from the global-shortcut plugin handler (registered in lib.rs).
pub fn handle_shortcut(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }
    let app = app.clone();
    if *shortcut == escape_shortcut() {
        tauri::async_runtime::spawn(async move {
            if let Err(e) = exit(&app).await {
                log::error!("exit_focus failed: {}", e.0);
            }
        });
        return;
    }
    let configured = app.state::<SettingsStore>().get().focus_shortcut;
    if parse_shortcut(&configured).map(|s| s == *shortcut).unwrap_or(false) {
        tauri::async_runtime::spawn(async move {
            let active = app.state::<FocusState>().lock().active;
            let res = if active { exit(&app).await } else { enter(&app).await };
            if let Err(e) = res {
                log::error!("focus toggle failed: {}", e.0);
            }
        });
    }
}

/// Registers the configured focus shortcut. Failure is logged, not fatal
/// (another app may already own the combination).
pub fn register_focus_shortcut(app: &AppHandle) {
    let configured = app.state::<SettingsStore>().get().focus_shortcut;
    match parse_shortcut(&configured) {
        Ok(sc) => {
            if let Err(e) = app.global_shortcut().register(sc) {
                log::warn!("could not register focus shortcut '{configured}': {e}");
            }
        }
        Err(e) => log::warn!("{}", e.0),
    }
}

pub fn rebind_focus_shortcut(app: &AppHandle, old: &str, new: &str) -> CmdResult<()> {
    let new_sc = parse_shortcut(new)?;
    if let Ok(old_sc) = parse_shortcut(old) {
        let gs = app.global_shortcut();
        if gs.is_registered(old_sc) {
            gs.unregister(old_sc)?;
        }
    }
    let active = app.state::<FocusState>().lock().active;
    if !active {
        app.global_shortcut().register(new_sc)?;
    }
    Ok(())
}

pub async fn enter(app: &AppHandle) -> CmdResult<FocusStatus> {
    let state = app.state::<FocusState>();
    if state.lock().active {
        return Ok(status(&state));
    }
    let Some(main) = app.get_webview_window("main") else {
        return err("main window not found");
    };

    // 1. Remember the main window geometry for restoration.
    let saved = SavedWindow {
        position: main.outer_position()?,
        size: main.outer_size()?,
        maximized: main.is_maximized()?,
    };

    // 2. Black out every secondary monitor.
    let primary = primary_monitor(app)?;
    let monitors = app.available_monitors()?;
    for (index, monitor) in monitors.iter().enumerate() {
        if primary.as_ref().is_some_and(|p| same_monitor(p, monitor)) {
            continue;
        }
        let label = format!("{BLACKOUT_PREFIX}{index}");
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let scale = monitor.scale_factor();
        let pos = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("blackout".into()))
            .title("Palace — blackout")
            .position(pos.x, pos.y)
            .inner_size(size.width, size.height)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .transparent(false)
            .background_color(tauri::window::Color(0, 0, 0, 255))
            .disable_drag_drop_handler()
            .build()?;
        win.set_fullscreen(true)?;
        if let Err(e) = win.set_ignore_cursor_events(true) {
            log::warn!("set_ignore_cursor_events failed on {label}: {e}");
        }
    }

    // 3. Main window → fullscreen focus view.
    if saved.maximized {
        main.unmaximize()?;
    }
    main.set_fullscreen(true)?;
    main.set_focus()?;

    // Escape exits from anywhere while focused; the toggle shortcut is released
    // so it cannot re-enter while active (it is re-registered on exit).
    let gs = app.global_shortcut();
    let esc = escape_shortcut();
    if !gs.is_registered(esc) {
        if let Err(e) = gs.register(esc) {
            log::warn!("could not register Escape: {e}");
        }
    }
    if let Ok(sc) = parse_shortcut(&app.state::<SettingsStore>().get().focus_shortcut) {
        if gs.is_registered(sc) {
            let _ = gs.unregister(sc);
        }
    }

    {
        let mut inner = state.lock();
        inner.active = true;
        inner.started_at = Some(crate::db::now_iso());
        inner.saved = Some(saved);
    }
    let st = status(&state);
    app.emit(FOCUS_EVENT, &st)?;
    Ok(st)
}

pub async fn exit(app: &AppHandle) -> CmdResult<FocusStatus> {
    let state = app.state::<FocusState>();

    // 1. Close overlays (always, even if state says inactive — cleans up strays).
    for (label, win) in app.webview_windows() {
        if label.starts_with(BLACKOUT_PREFIX) {
            if let Err(e) = win.destroy() {
                log::warn!("failed to close {label}: {e}");
            }
        }
    }

    let saved = {
        let mut inner = state.lock();
        let was_active = inner.active;
        inner.active = false;
        inner.started_at = None;
        let saved = inner.saved.take();
        if !was_active && saved.is_none() {
            None
        } else {
            Some(saved)
        }
    };

    // 2. Restore the main window.
    if let Some(saved) = saved {
        if let Some(main) = app.get_webview_window("main") {
            main.set_fullscreen(false)?;
            if let Some(s) = saved {
                main.set_size(s.size)?;
                main.set_position(s.position)?;
                if s.maximized {
                    main.maximize()?;
                }
            }
            let _ = main.set_focus();
        }
    }

    // 3. Shortcuts: drop Escape, bring back the toggle.
    let gs = app.global_shortcut();
    let esc = escape_shortcut();
    if gs.is_registered(esc) {
        let _ = gs.unregister(esc);
    }
    if let Ok(sc) = parse_shortcut(&app.state::<SettingsStore>().get().focus_shortcut) {
        if !gs.is_registered(sc) {
            if let Err(e) = gs.register(sc) {
                log::warn!("could not re-register focus shortcut: {e}");
            }
        }
    }

    let st = status(&state);
    app.emit(FOCUS_EVENT, &st)?;
    Ok(st)
}

fn status(state: &FocusState) -> FocusStatus {
    let inner = state.lock();
    FocusStatus {
        active: inner.active,
        started_at: inner.started_at.clone(),
    }
}

// ---------------- commands ----------------

#[tauri::command(rename_all = "snake_case")]
pub async fn enter_focus(app: AppHandle) -> CmdResult<FocusStatus> {
    enter(&app).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exit_focus(app: AppHandle) -> CmdResult<FocusStatus> {
    exit(&app).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_focus_status(state: State<'_, FocusState>) -> CmdResult<FocusStatus> {
    Ok(status(&state))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_monitors(app: AppHandle) -> CmdResult<Vec<MonitorInfo>> {
    let primary = primary_monitor(&app)?;
    Ok(app
        .available_monitors()?
        .iter()
        .enumerate()
        .map(|(index, m)| MonitorInfo {
            index,
            name: m.name().cloned(),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale_factor: m.scale_factor(),
            is_primary: primary.as_ref().is_some_and(|p| same_monitor(p, m)),
        })
        .collect())
}
