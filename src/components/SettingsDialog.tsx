import { useEffect, useState } from "react";
import type { JSX, ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import type { ClaudeStatus, MonitorInfo, Settings, SyncStatus } from "../lib/types";

export interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  settings: Settings | null;
  onSaved: (s: Settings) => void;
  onError: (message: string) => void;
}

const inputCls =
  "w-full bg-surface-0 border border-line rounded px-2 py-1 text-xs text-fg placeholder:text-fg-dim focus:outline-none focus:border-accent";
const btnCls =
  "border border-line rounded px-2 py-1 text-xs text-fg-muted hover:text-fg hover:border-line-strong bg-surface-2 disabled:opacity-50";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border border-line rounded bg-surface-0 p-3 flex flex-col gap-2">
      <h3 className="text-xs uppercase tracking-wide text-fg-muted">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-fg-muted">{label}</span>
      {children}
      {hint && <span className="text-[10px] text-fg-dim">{hint}</span>}
    </label>
  );
}

export function SettingsDialog({ open, onClose, settings, onSaved, onError }: SettingsDialogProps): JSX.Element | null {
  const [local, setLocal] = useState<Settings | null>(settings);
  const [showToken, setShowToken] = useState(false);
  const [monitors, setMonitors] = useState<MonitorInfo[] | null>(null);
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState<"monitors" | "claude" | "save" | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocal(settings ? { ...settings } : null);
    setShowToken(false);
    setMonitors(null);
    setClaude(null);
    let cancelled = false;
    api
      .syncStatus()
      .then((s) => !cancelled && setSync(s))
      .catch(() => !cancelled && setSync(null));
    return () => {
      cancelled = true;
    };
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);

  if (!open) return null;

  function patch(p: Partial<Settings>) {
    setLocal((l) => (l ? { ...l, ...p } : l));
  }

  async function detect() {
    setBusy("monitors");
    try {
      setMonitors(await api.listMonitors());
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function check() {
    setBusy("claude");
    try {
      setClaude(await api.checkClaudeCli());
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!local) return;
    setBusy("save");
    try {
      const saved = await api.saveSettings({
        ...local,
        ai_timeout_secs: Math.max(5, Math.round(local.ai_timeout_secs || 5)),
      });
      onSaved(saved);
      onClose();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="w-[520px] max-w-[95vw] max-h-[90vh] flex flex-col bg-surface-1 border border-line-strong rounded-lg shadow-2xl"
      >
        <header className="flex items-center px-4 py-2.5 border-b border-line">
          <h2 className="text-sm font-semibold text-fg flex-1">Settings</h2>
          <button onClick={onClose} aria-label="Close" className="text-fg-muted hover:text-fg text-lg leading-none">
            ×
          </button>
        </header>

        {!local ? (
          <p className="p-4 text-xs text-fg-dim">Settings not loaded yet.</p>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3">
            <Section title="Obsidian">
              <Field label="Vault name">
                <input
                  className={inputCls}
                  value={local.obsidian_vault}
                  onChange={(e) => patch({ obsidian_vault: e.target.value })}
                  placeholder="My Vault"
                />
              </Field>
            </Section>

            <Section title="Focus">
              <Field label="Global focus shortcut" hint="Plain F also works inside Palace">
                <input
                  className={inputCls}
                  value={local.focus_shortcut}
                  onChange={(e) => patch({ focus_shortcut: e.target.value })}
                  placeholder="Ctrl+Alt+F"
                />
              </Field>
              <div className="flex flex-col gap-1.5">
                <div>
                  <button className={btnCls} onClick={() => void detect()} disabled={busy === "monitors"}>
                    {busy === "monitors" ? "Detecting..." : "Detect monitors"}
                  </button>
                </div>
                {monitors && (
                  <ul className="text-xs text-fg-muted flex flex-col gap-0.5">
                    {monitors.length === 0 && <li className="text-fg-dim">No monitors found.</li>}
                    {monitors.map((m) => (
                      <li key={m.index} className="flex gap-2">
                        <span className="text-fg-dim">#{m.index}</span>
                        <span className="text-fg">{m.name ?? "Unnamed"}</span>
                        <span>
                          {m.width}x{m.height} @{m.scale_factor}x
                        </span>
                        {m.is_primary && <span className="text-accent">primary</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Section>

            <Section title="AI / Claude CLI">
              <Field label="Claude path" hint="Leave blank to auto-detect from PATH">
                <input
                  className={inputCls}
                  value={local.claude_path}
                  onChange={(e) => patch({ claude_path: e.target.value })}
                  placeholder="auto-detect"
                />
              </Field>
              <Field label="Timeout (seconds)">
                <input
                  className={`${inputCls} w-24`}
                  type="number"
                  min={5}
                  value={local.ai_timeout_secs}
                  onChange={(e) => patch({ ai_timeout_secs: parseInt(e.target.value, 10) || 0 })}
                />
              </Field>
              <div className="flex items-start gap-2">
                <button className={btnCls} onClick={() => void check()} disabled={busy === "claude"}>
                  {busy === "claude" ? "Checking..." : "Check"}
                </button>
                {claude && (
                  <div className={`text-xs ${claude.available ? "text-ok" : "text-danger"}`}>
                    <div>{claude.message}</div>
                    {claude.path && <div className="text-fg-dim break-all">{claude.path}</div>}
                  </div>
                )}
              </div>
            </Section>

            <Section title="Sync">
              <label className="flex items-center gap-2 text-xs text-fg">
                <input
                  type="checkbox"
                  className="accent-[#8aa4ff]"
                  checked={local.sync_enabled}
                  onChange={(e) => patch({ sync_enabled: e.target.checked })}
                />
                Enable sync
              </label>
              <Field label="Server URL">
                <input
                  className={inputCls}
                  value={local.sync_server_url}
                  onChange={(e) => patch({ sync_server_url: e.target.value })}
                  placeholder="https://sync.example.com"
                />
              </Field>
              <Field label="Bearer token">
                <div className="flex gap-1.5">
                  <input
                    className={inputCls}
                    type={showToken ? "text" : "password"}
                    value={local.sync_token}
                    onChange={(e) => patch({ sync_token: e.target.value })}
                    autoComplete="off"
                  />
                  <button type="button" className={btnCls} onClick={() => setShowToken((v) => !v)}>
                    {showToken ? "Hide" : "Show"}
                  </button>
                </div>
              </Field>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                <dt className="text-fg-dim">Client ID</dt>
                <dd className="text-fg-muted break-all">{sync?.client_id ?? "-"}</dd>
                <dt className="text-fg-dim">Pending changes</dt>
                <dd className="text-fg-muted">{sync ? sync.pending : "-"}</dd>
                <dt className="text-fg-dim">Last synced</dt>
                <dd className="text-fg-muted">
                  {sync?.last_synced_at ? new Date(sync.last_synced_at).toLocaleString() : "never"}
                </dd>
              </dl>
            </Section>
          </div>
        )}

        <footer className="flex justify-end gap-2 px-4 py-2.5 border-t border-line">
          <button className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button
            className="rounded px-3 py-1 text-xs bg-accent text-surface-0 hover:bg-accent-strong disabled:opacity-50"
            onClick={() => void save()}
            disabled={!local || busy === "save"}
          >
            {busy === "save" ? "Saving..." : "Save"}
          </button>
        </footer>
      </div>
    </div>
  );
}
