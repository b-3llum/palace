//! App settings persisted as a JSON file in the OS app-config directory
//! (e.g. `%APPDATA%\dev.palace.harness\settings.json` on Windows).

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::db::CmdResult;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Obsidian vault name used by "Copy as Obsidian Link".
    pub obsidian_vault: String,
    /// Base URL of the self-hosted sync server, e.g. `http://192.168.1.10:8787`.
    /// Empty disables sync.
    pub sync_server_url: String,
    /// Bearer token matching the server's `SYNC_SECRET_KEY`.
    pub sync_token: String,
    pub sync_enabled: bool,
    /// Optional absolute path to the `claude` CLI. Empty = search PATH.
    pub claude_path: String,
    /// Model alias passed as `--model` ("opus", "sonnet"). "default" or empty = no flag.
    pub claude_model: String,
    /// Timeout for each `claude` invocation.
    pub ai_timeout_secs: u64,
    /// Global shortcut that toggles focus mode from anywhere.
    /// Plain `F` is handled in-app only (a global bare `F` would swallow the key system-wide).
    pub focus_shortcut: String,
    /// Default focus layout: "workspace" (clock on every screen except the
    /// workspace screen) or "lock_all" (clock on every screen).
    pub focus_mode: String,
    /// Name of the monitor kept free in workspace mode (e.g. `\\.\DISPLAY1`).
    /// Empty = the OS primary display.
    pub focus_workspace_monitor: String,
    /// Seconds between background push+pull cycles.
    pub sync_interval_secs: u64,
    /// Last-used values of Settings → Server Deploy.
    pub deploy: DeployConfig,
    /// System notification shortly before each of today's blocks starts.
    pub notifications_enabled: bool,
    /// Minutes before a block starts to notify (the UI offers 5, 10, 15, 30).
    pub notification_lead_minutes: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            obsidian_vault: String::new(),
            sync_server_url: String::new(),
            sync_token: String::new(),
            sync_enabled: false,
            claude_path: String::new(),
            claude_model: "default".into(),
            ai_timeout_secs: 30,
            focus_shortcut: "Ctrl+Alt+F".into(),
            focus_mode: "workspace".into(),
            focus_workspace_monitor: String::new(),
            sync_interval_secs: 60,
            deploy: DeployConfig::default(),
            notifications_enabled: false,
            notification_lead_minutes: 10,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DeployConfig {
    pub host: String,
    pub user: String,
    pub port: u16,
    pub key_path: String,
    pub deploy_dir: String,
    pub server_port: u16,
    /// Bind the sync port on all interfaces (plain HTTP). Off = 127.0.0.1 only,
    /// reach it through an SSH tunnel or a TLS reverse proxy.
    pub expose_public: bool,
}

impl Default for DeployConfig {
    fn default() -> Self {
        DeployConfig {
            host: String::new(),
            user: "root".into(),
            port: 22,
            key_path: "~/.ssh/id_ed25519".into(),
            deploy_dir: "/opt/palace-sync".into(),
            server_port: 8080,
            expose_public: false,
        }
    }
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Mutex<Settings>,
}

impl SettingsStore {
    pub fn load(path: PathBuf) -> Self {
        let settings = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| match serde_json::from_str::<Settings>(&s) {
                Ok(v) => Some(v),
                Err(e) => {
                    log::warn!("settings.json is invalid ({e}); using defaults");
                    None
                }
            })
            .unwrap_or_default();
        SettingsStore {
            path,
            inner: Mutex::new(settings),
        }
    }

    pub fn get(&self) -> Settings {
        self.inner.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub fn set(&self, s: Settings) -> CmdResult<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&self.path, serde_json::to_string_pretty(&s)?)?;
        *self.inner.lock().unwrap_or_else(|p| p.into_inner()) = s;
        Ok(())
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_settings(store: State<'_, SettingsStore>) -> CmdResult<Settings> {
    Ok(store.get())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_settings(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    settings: Settings,
) -> CmdResult<Settings> {
    let old = store.get();
    store.set(settings.clone())?;
    if old.focus_shortcut != settings.focus_shortcut {
        if let Err(e) = crate::focus::rebind_focus_shortcut(&app, &old.focus_shortcut, &settings.focus_shortcut) {
            log::warn!("could not rebind focus shortcut: {}", e.0);
            return Err(e);
        }
    }
    Ok(settings)
}
