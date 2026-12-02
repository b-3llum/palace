// Persistent app settings. The store is a JSON file in the OS app-config dir,
// owned by the Rust side (src-tauri/src/settings.rs) so the AI bridge and
// global shortcut read the same values; this hook is the frontend's handle on it.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { Settings } from "../lib/types";

export interface SettingsHandle {
  /** null until the first load completes. */
  settings: Settings | null;
  error: string | null;
  /** Persists the full settings object and returns what was saved. Throws on failure. */
  save: (next: Settings) => Promise<Settings>;
  /** Shallow-merges `patch` into the current settings and persists. Throws on failure. */
  update: (patch: Partial<Settings>) => Promise<Settings>;
}

/** Clamps numeric fields to sane ranges before saving. */
export function normalizeSettings(s: Settings): Settings {
  const int = (v: number, lo: number, hi: number, dflt: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt;
  return {
    ...s,
    sync_server_url: s.sync_server_url.trim(),
    sync_token: s.sync_token.trim(),
    ai_timeout_secs: int(s.ai_timeout_secs, 5, 3600, 30),
    sync_interval_secs: int(s.sync_interval_secs, 10, 86_400, 60),
    claude_model: (s.claude_model ?? "").trim() || "default",
    notifications_enabled: !!s.notifications_enabled,
    notification_lead_minutes: int(s.notification_lead_minutes, 1, 1440, 10),
    deploy: {
      ...s.deploy,
      host: s.deploy.host.trim(),
      user: s.deploy.user.trim() || "root",
      port: int(s.deploy.port, 1, 65_535, 22),
      deploy_dir: s.deploy.deploy_dir.trim() || "/opt/palace-sync",
      server_port: int(s.deploy.server_port, 1, 65_535, 8080),
    },
  };
}

export function useSettings(): SettingsHandle {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Settings | null>(null);
  current.current = settings;

  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
        setSettings(s);
        setError(null);
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const save = useCallback(async (next: Settings) => {
    const saved = await api.saveSettings(normalizeSettings(next));
    setSettings(saved);
    return saved;
  }, []);

  const update = useCallback(
    async (patch: Partial<Settings>) => {
      const base = current.current ?? (await api.getSettings());
      return save({ ...base, ...patch });
    },
    [save],
  );

  return { settings, error, save, update };
}
