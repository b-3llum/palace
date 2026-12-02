//! Focus Chamber: covers monitors with a fullscreen focus clock (time, current
//! task, elapsed) so the only thing left to look at is your work.
//!
//! Modes:
//! - `workspace` (default): every monitor EXCEPT the workspace monitor gets a
//!   clock overlay. The workspace monitor (Settings → General → Focus mode;
//!   default = OS primary display) stays fully usable for your apps.
//! - `lock_all`: every monitor gets a clock overlay.
//!
//! The Palace main window is left alone; it shows a slim "focus active" banner.
//!
//! Shortcuts:
//! - The configurable global shortcut (default `Ctrl+Alt+F`) toggles focus from
//!   anywhere. Plain `F` / `Shift+F` are handled in the frontend while Palace has
//!   focus; a bare global `F` would swallow the key in every other application.
//! - `Escape` is registered globally only in `lock_all` mode. In workspace mode the
//!   apps you work in need their Escape key; press it on an overlay or use the toggle.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Monitor, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

use crate::db::{AppError, CmdResult};
use crate::settings::SettingsStore;

pub const OVERLAY_PREFIX: &str = "focus-overlay-";
pub const FOCUS_EVENT: &str = "focus-changed";

#[derive(Default)]
struct Inner {
    active: bool,
    lock_all: bool,
    started_at: Option<String>,
    covered: usize,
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
    /// True when every screen is covered.
    pub lock_all: bool,
    /// Number of monitors covered by a clock overlay.
    pub covered: usize,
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
    /// The OS primary display.
    pub is_primary: bool,
    /// The monitor left free in workspace mode (per current settings).
    pub is_workspace: bool,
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

/// The workspace monitor: the one named in settings, else the OS primary
/// display, else the monitor holding the main window, else the first one.
fn workspace_monitor(app: &AppHandle, monitors: &[Monitor]) -> CmdResult<Option<Monitor>> {
    let wanted = app.state::<SettingsStore>().get().focus_workspace_monitor;
    let wanted = wanted.trim();
    if !wanted.is_empty() {
        if let Some(m) = monitors.iter().find(|m| m.name().map(|n| n == wanted).unwrap_or(false)) {
            return Ok(Some(m.clone()));
        }
        log::warn!("workspace monitor '{wanted}' not connected; using the primary display");
    }
    if let Some(m) = app.primary_monitor()? {
        return Ok(Some(m));
    }
    if let Some(main) = app.get_webview_window("main") {
        if let Some(m) = main.current_monitor()? {
            return Ok(Some(m));
        }
    }
    Ok(monitors.first().cloned())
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
            let res = if active { exit(&app).await } else { enter(&app, None).await };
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
    let gs = app.global_shortcut();
    if let Ok(old_sc) = parse_shortcut(old) {
        if gs.is_registered(old_sc) {
            gs.unregister(old_sc)?;
        }
    }
    // Stays registered while focus is active: it is also the way out.
    gs.register(new_sc)?;
    Ok(())
}

fn close_overlays(app: &AppHandle) {
    for (label, win) in app.webview_windows() {
        if label.starts_with(OVERLAY_PREFIX) {
            if let Err(e) = win.destroy() {
                log::warn!("failed to close {label}: {e}");
            }
        }
    }
}

/// `lock_all`: None = use the configured default mode.
pub async fn enter(app: &AppHandle, lock_all: Option<bool>) -> CmdResult<FocusStatus> {
    let state = app.state::<FocusState>();
    if state.lock().active {
        return Ok(status(&state));
    }
    let lock_all = lock_all.unwrap_or_else(|| app.state::<SettingsStore>().get().focus_mode == "lock_all");

    let monitors = app.available_monitors()?;
    let workspace = workspace_monitor(app, &monitors)?;
    close_overlays(app); // strays from a crashed session

    let mut covered = 0;
    let mut workspace_overlay = None;
    for (index, monitor) in monitors.iter().enumerate() {
        let is_workspace = workspace.as_ref().is_some_and(|w| same_monitor(w, monitor));
        if is_workspace && !lock_all {
            continue;
        }
        let label = format!("{OVERLAY_PREFIX}{index}");
        let scale = monitor.scale_factor();
        let pos = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("focus-overlay".into()))
            .title("Palace — focus")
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
            .build();
        let win = match built {
            Ok(w) => w,
            Err(e) => {
                close_overlays(app);
                return Err(e.into());
            }
        };
        if let Err(e) = win.set_fullscreen(true) {
            log::warn!("set_fullscreen failed on {label}: {e}");
        }
        if is_workspace {
            workspace_overlay = Some(win);
        }
        covered += 1;
    }

    let gs = app.global_shortcut();
    if lock_all {
        // Nothing else is usable, so Escape can safely exit from anywhere.
        let esc = escape_shortcut();
        if !gs.is_registered(esc) {
            if let Err(e) = gs.register(esc) {
                log::warn!("could not register Escape: {e}");
            }
        }
        if let Some(w) = workspace_overlay {
            let _ = w.set_focus();
        }
    }

    {
        let mut inner = state.lock();
        inner.active = true;
        inner.lock_all = lock_all;
        inner.covered = covered;
        inner.started_at = Some(crate::db::now_iso());
    }
    let st = status(&state);
    app.emit(FOCUS_EVENT, &st)?;
    Ok(st)
}

pub async fn exit(app: &AppHandle) -> CmdResult<FocusStatus> {
    let state = app.state::<FocusState>();
    // Always close overlays, even if state says inactive: cleans up strays.
    close_overlays(app);
    {
        let mut inner = state.lock();
        inner.active = false;
        inner.lock_all = false;
        inner.covered = 0;
        inner.started_at = None;
    }
    let gs = app.global_shortcut();
    let esc = escape_shortcut();
    if gs.is_registered(esc) {
        let _ = gs.unregister(esc);
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_focus();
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
        lock_all: inner.lock_all,
        covered: inner.covered,
    }
}

// ---------------- commands ----------------

#[tauri::command(rename_all = "snake_case")]
pub async fn enter_focus(app: AppHandle, lock_all: Option<bool>) -> CmdResult<FocusStatus> {
    enter(&app, lock_all).await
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
    let monitors = app.available_monitors()?;
    let primary = app.primary_monitor()?;
    let workspace = workspace_monitor(&app, &monitors)?;
    Ok(monitors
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
            is_workspace: workspace.as_ref().is_some_and(|w| same_monitor(w, m)),
        })
        .collect())
}
