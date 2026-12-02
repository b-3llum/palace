import { useEffect, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, DEPLOY_LOG_EVENT, errorMessage } from "../lib/api";
import type { ClaudeStatus, DeployConfig, MonitorInfo, Settings as SettingsT } from "../lib/types";
import type { SettingsHandle } from "../hooks/useSettings";
import { normalizeSettings } from "../hooks/useSettings";
import type { SyncEngine } from "../hooks/useSyncEngine";
import { testConnection } from "../hooks/useSyncEngine";

export interface SettingsProps {
  handle: SettingsHandle;
  sync: SyncEngine;
  onClose: () => void;
  onError: (message: string) => void;
}

type Tab = "general" | "sync" | "deploy";
const TABS: { id: Tab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "sync", label: "Sync Server" },
  { id: "deploy", label: "Server Deploy" },
];

const inputCls = "w-full rounded px-2 py-1.5 text-zinc-200 placeholder:text-zinc-600";
const btnCls =
  "rounded border border-zinc-700 px-2.5 py-1 text-[13px] text-zinc-400 transition-all duration-150 ease-out hover:border-zinc-500 hover:text-zinc-200 disabled:opacity-40 disabled:hover:border-zinc-700 disabled:hover:text-zinc-400";
const primaryCls =
  "rounded bg-cyan-600 px-3 py-1 text-[13px] font-semibold text-zinc-950 transition-all duration-150 ease-out hover:bg-cyan-500 disabled:opacity-40";

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameSettings(a: SettingsT | null, b: SettingsT | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-baseline gap-3">
        <h3 className="text-[1.125rem] font-semibold text-zinc-200">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] text-zinc-500">{label}</span>
      {children}
      {hint && <span className="text-[12px] text-zinc-600">{hint}</span>}
    </label>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex items-center gap-2.5 text-[13px] text-zinc-300"
    >
      <span
        className={`relative inline-block h-4 w-7 rounded-full transition-all duration-150 ease-out ${
          checked ? "bg-cyan-600" : "bg-zinc-700"
        }`}
      >
        <span
          className={`absolute top-0.5 h-3 w-3 rounded-full bg-zinc-100 transition-all duration-150 ease-out ${
            checked ? "left-3.5" : "left-0.5"
          }`}
        />
      </span>
      {label}
    </button>
  );
}

function Result({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span className={`flex items-start gap-1.5 text-[12px] ${ok ? "text-emerald-400" : "text-red-400"}`}>
      <span>{ok ? "✓" : "✕"}</span>
      <span className="break-words">{children}</span>
    </span>
  );
}

export function Settings({ handle, sync, onClose, onError }: SettingsProps): JSX.Element {
  const saved = handle.settings;
  const [draft, setDraft] = useState<SettingsT | null>(saved);
  const [tab, setTab] = useState<Tab>("general");
  const [saving, setSaving] = useState(false);
  const dirty = !!draft && !!saved && !sameSettings(normalizeSettings(draft), saved);

  // Adopt the store's value when it first loads or is changed elsewhere, unless mid-edit.
  const lastSaved = useRef(saved);
  useEffect(() => {
    if (saved && !sameSettings(saved, lastSaved.current)) {
      setDraft((d) => (d && lastSaved.current && !sameSettings(normalizeSettings(d), lastSaved.current) ? d : saved));
    }
    lastSaved.current = saved;
  }, [saved]);

  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      latestClose.current();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  function patch(p: Partial<SettingsT>) {
    setDraft((d) => (d ? { ...d, ...p } : d));
  }
  function patchDeploy(p: Partial<DeployConfig>) {
    setDraft((d) => (d ? { ...d, deploy: { ...d.deploy, ...p } } : d));
  }

  async function persist(next: SettingsT): Promise<boolean> {
    setSaving(true);
    try {
      const s = await handle.save(next);
      setDraft(s);
      return true;
    } catch (e) {
      onError(`Could not save settings: ${errorMessage(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-zinc-950">
      <div className="flex min-h-0 flex-1">
        {/* Tab rail */}
        <nav className="flex w-48 shrink-0 flex-col gap-0.5 border-r border-zinc-800 px-2 py-4">
          <button
            onClick={onClose}
            className="mb-3 flex items-center gap-1.5 rounded px-2 py-1 text-left text-[12px] text-zinc-500 transition-all duration-150 ease-out hover:text-zinc-300"
          >
            ‹ Back to schedule
          </button>
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`rounded px-2.5 py-1.5 text-left text-[13px] transition-all duration-150 ease-out ${
                tab === t.id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        {/* Panel */}
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-2xl flex-col gap-8 px-8 py-6">
            {!draft ? (
              <p className="text-zinc-500">{handle.error ? `Could not load settings: ${handle.error}` : "Loading settings…"}</p>
            ) : tab === "general" ? (
              <GeneralTab draft={draft} patch={patch} onError={onError} />
            ) : tab === "sync" ? (
              <SyncTab draft={draft} patch={patch} sync={sync} />
            ) : (
              <DeployTab draft={draft} patchDeploy={patchDeploy} persist={persist} />
            )}
          </div>
        </div>
      </div>

      {/* Save bar */}
      <footer
        className={`flex h-12 shrink-0 items-center gap-3 border-t px-6 transition-all duration-150 ease-out ${
          dirty ? "border-zinc-700 bg-zinc-900" : "border-zinc-800 bg-zinc-950"
        }`}
      >
        <span className="text-[12px] text-zinc-500">
          {dirty ? "Unsaved changes" : "Settings are saved to the app config folder and persist across restarts."}
        </span>
        <div className="ml-auto flex gap-2">
          <button className={btnCls} disabled={!dirty || saving} onClick={() => setDraft(saved)}>
            Discard
          </button>
          <button className={primaryCls} disabled={!dirty || saving} onClick={() => draft && void persist(draft)}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// General
// ---------------------------------------------------------------------------

function GeneralTab({
  draft,
  patch,
  onError,
}: {
  draft: SettingsT;
  patch: (p: Partial<SettingsT>) => void;
  onError: (m: string) => void;
}) {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [monitors, setMonitors] = useState<MonitorInfo[] | null>(null);
  const [busy, setBusy] = useState<"claude" | "monitors" | null>(null);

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

  useEffect(() => {
    api.listMonitors().then(setMonitors).catch(() => undefined);
  }, []);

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

  return (
    <>
      <Section title="Obsidian">
        <Field label="Vault name" hint="Used to build obsidian:// deep links (Scratchpad → Copy as Obsidian Link).">
          <input
            className={inputCls}
            value={draft.obsidian_vault}
            onChange={(e) => patch({ obsidian_vault: e.target.value })}
            placeholder="My Vault"
          />
        </Field>
      </Section>

      <Section title="Focus mode">
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] text-zinc-500">Default layout (F, and the global shortcut)</span>
          <div className="flex flex-col gap-1.5">
            {(
              [
                ["workspace", "Workspace", "Clock on every screen except your workspace screen, which stays free for work."],
                ["lock_all", "Lock all", "Clock on every screen, including the workspace. Esc exits."],
              ] as const
            ).map(([value, label, desc]) => (
              <label key={value} className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="radio"
                  name="focus_mode"
                  className="mt-1 accent-cyan-500"
                  checked={(draft.focus_mode || "workspace") === value}
                  onChange={() => patch({ focus_mode: value })}
                />
                <span className="flex flex-col">
                  <span className="text-[13px] text-zinc-300">{label}</span>
                  <span className="text-[12px] text-zinc-600">{desc}</span>
                </span>
              </label>
            ))}
          </div>
          <span className="text-[12px] text-zinc-600">The header has buttons for both layouts. In-app, Shift+F always locks all.</span>
        </div>

        <Field label="Workspace screen" hint="The screen you work on. It stays uncovered in Workspace mode.">
          <div className="flex gap-2">
            <select
              className={`${inputCls} max-w-md`}
              value={draft.focus_workspace_monitor}
              onChange={(e) => patch({ focus_workspace_monitor: e.target.value })}
            >
              <option value="">Primary display (auto)</option>
              {(monitors ?? [])
                .filter((m) => m.name)
                .map((m) => (
                  <option key={m.index} value={m.name ?? ""}>
                    Screen {m.index + 1}: {m.width}×{m.height}
                    {m.is_primary ? " (primary)" : ""} {m.name}
                  </option>
                ))}
              {draft.focus_workspace_monitor &&
                !(monitors ?? []).some((m) => m.name === draft.focus_workspace_monitor) && (
                  <option value={draft.focus_workspace_monitor}>{draft.focus_workspace_monitor} (not connected)</option>
                )}
            </select>
            <button className={btnCls} onClick={() => void detect()} disabled={busy === "monitors"}>
              {busy === "monitors" ? "Detecting…" : "Refresh"}
            </button>
          </div>
        </Field>
        {monitors && monitors.length === 1 && (
          <p className="text-[12px] text-amber-400/80">
            Only one screen detected. Workspace mode has nothing to cover; use Lock all.
          </p>
        )}

        <Field label="Global shortcut" hint="Toggles focus from any app (enter and exit).">
          <input
            className={`${inputCls} max-w-xs`}
            value={draft.focus_shortcut}
            onChange={(e) => patch({ focus_shortcut: e.target.value })}
            placeholder="Ctrl+Alt+F"
          />
        </Field>
      </Section>

      <Section title="AI / Claude CLI">
        <Field
          label="Claude CLI path"
          hint="Leave blank to auto-detect from PATH, ~/.local/bin and %APPDATA%/npm."
        >
          <input
            className={inputCls}
            value={draft.claude_path}
            onChange={(e) => patch({ claude_path: e.target.value })}
            placeholder="auto-detect"
            spellCheck={false}
          />
        </Field>
        <Field label="Command timeout (seconds)">
          <input
            className={`${inputCls} w-28`}
            type="number"
            min={5}
            value={Number.isFinite(draft.ai_timeout_secs) ? draft.ai_timeout_secs : ""}
            onChange={(e) => patch({ ai_timeout_secs: e.target.valueAsNumber })}
          />
        </Field>
        <div className="flex items-start gap-3">
          <button className={btnCls} onClick={() => void check()} disabled={busy === "claude"}>
            {busy === "claude" ? "Checking…" : "Check CLI"}
          </button>
          {claude && (
            <div className="flex flex-col gap-0.5 pt-1">
              <Result ok={claude.available}>{claude.message}</Result>
              {claude.path && <span className="break-all text-[12px] text-zinc-600">{claude.path}</span>}
            </div>
          )}
        </div>
        <p className="text-[12px] text-zinc-600">The check uses the saved path. Save first if you changed it.</p>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Sync Server
// ---------------------------------------------------------------------------

function SyncTab({ draft, patch, sync }: { draft: SettingsT; patch: (p: Partial<SettingsT>) => void; sync: SyncEngine }) {
  const [showToken, setShowToken] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [syncResult, setSyncResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await testConnection(draft.sync_server_url, draft.sync_token));
    } finally {
      setTesting(false);
    }
  }

  async function runSync() {
    setSyncResult(null);
    try {
      const r = await sync.syncNow({ server: draft.sync_server_url, token: draft.sync_token });
      setSyncResult({ ok: true, message: `Pushed ${r.pushed}, applied ${r.applied} remote change${r.applied === 1 ? "" : "s"}` });
    } catch (e) {
      setSyncResult({ ok: false, message: errorMessage(e) });
    }
  }

  const st = sync.status;
  const canTalk = !!draft.sync_server_url.trim();

  return (
    <>
      <Section
        title="Sync server"
        aside={
          <span className="text-[12px] text-zinc-500">
            {sync.enabled ? (sync.lastError ? "retrying" : "active") : "off"}
          </span>
        }
      >
        <Toggle
          checked={draft.sync_enabled}
          onChange={(v) => patch({ sync_enabled: v })}
          label="Sync in the background"
        />
        <Field label="Server URL" hint="e.g. http://127.0.0.1:8080 through an SSH tunnel, or https://sync.example.com behind TLS.">
          <input
            className={inputCls}
            value={draft.sync_server_url}
            onChange={(e) => patch({ sync_server_url: e.target.value })}
            placeholder="https://sync.example.com"
            spellCheck={false}
          />
        </Field>
        <Field label="Auth token" hint="The server's SYNC_SECRET_KEY.">
          <div className="flex gap-2">
            <input
              className={inputCls}
              type={showToken ? "text" : "password"}
              value={draft.sync_token}
              onChange={(e) => patch({ sync_token: e.target.value })}
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className={btnCls} onClick={() => setShowToken((v) => !v)}>
              {showToken ? "Hide" : "Show"}
            </button>
          </div>
        </Field>
        <Field label="Sync interval (seconds)">
          <input
            className={`${inputCls} w-28`}
            type="number"
            min={10}
            value={Number.isFinite(draft.sync_interval_secs) ? draft.sync_interval_secs : ""}
            onChange={(e) => patch({ sync_interval_secs: e.target.valueAsNumber })}
          />
        </Field>

        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <button className={btnCls} disabled={!canTalk || testing} onClick={() => void runTest()}>
              {testing ? "Testing…" : "Test Connection"}
            </button>
            <button
              className={btnCls}
              disabled={!canTalk || !draft.sync_token.trim() || sync.running}
              onClick={() => void runSync()}
            >
              {sync.running ? "Syncing…" : "Sync Now"}
            </button>
          </div>
          {test && <Result ok={test.ok}>{test.message}</Result>}
          {syncResult && <Result ok={syncResult.ok}>{syncResult.message}</Result>}
        </div>
      </Section>

      <Section title="Status">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
          <dt className="text-[12px] text-zinc-500">Last synced</dt>
          <dd className="text-zinc-300">{st?.last_synced_at ? new Date(st.last_synced_at).toLocaleString() : "never"}</dd>
          <dt className="text-[12px] text-zinc-500">Pending changes</dt>
          <dd className="text-zinc-300">{st ? st.pending : "–"}</dd>
          <dt className="text-[12px] text-zinc-500">Client ID</dt>
          <dd className="break-all text-zinc-500">{st?.client_id ?? "–"}</dd>
          {sync.lastError && (
            <>
              <dt className="text-[12px] text-zinc-500">Last error</dt>
              <dd className="break-words text-red-400/80">{sync.lastError}</dd>
            </>
          )}
        </dl>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Server Deploy
// ---------------------------------------------------------------------------

function DeployTab({
  draft,
  patchDeploy,
  persist,
}: {
  draft: SettingsT;
  patchDeploy: (p: Partial<DeployConfig>) => void;
  persist: (next: SettingsT) => Promise<boolean>;
}) {
  const d = draft.deploy;
  // Defaults to the current sync token so redeploys keep working clients.
  const [secret, setSecret] = useState(draft.sync_token);
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState<"deploy" | "status" | null>(null);
  const [log, setLog] = useState("");
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);
  const logRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  async function withLog(kind: "deploy" | "status", fn: () => Promise<void>) {
    setBusy(kind);
    setLog("");
    setOutcome(null);
    const unlisten = await listen<string>(DEPLOY_LOG_EVENT, (e) => setLog((l) => l + e.payload + "\n"));
    try {
      await fn();
    } finally {
      unlisten();
      setBusy(null);
    }
  }

  const cfg = normalizeSettings(draft).deploy;
  const ready = !!cfg.host;

  async function deploy() {
    const key = secret.trim() || randomSecret();
    setSecret(key);
    await withLog("deploy", async () => {
      try {
        const out = await api.deployServer(cfg, key);
        setLog(out);
        const url = cfg.expose_public
          ? `http://${cfg.host}:${cfg.server_port}`
          : `http://127.0.0.1:${cfg.server_port}`;
        const ok = await persist({ ...draft, deploy: cfg, sync_server_url: url, sync_token: key });
        setOutcome({
          ok: true,
          message: ok
            ? `Deployed. Sync Server URL set to ${url} and the auth token saved.${
                cfg.expose_public ? "" : " Start the SSH tunnel shown in the log before enabling sync."
              }`
            : "Deployed, but saving the new URL/token failed. Copy them from here into Sync Server.",
        });
      } catch (e) {
        setLog(errorMessage(e));
        setOutcome({ ok: false, message: "Deploy failed. See the log above." });
      }
    });
  }

  async function status() {
    await withLog("status", async () => {
      try {
        setLog(await api.checkServerStatus(cfg));
        setOutcome({ ok: true, message: "Status retrieved." });
      } catch (e) {
        setLog(errorMessage(e));
        setOutcome({ ok: false, message: "Status check failed." });
      }
    });
  }

  return (
    <>
      <Section title="Deploy sync server">
        <p className="text-[12px] leading-relaxed text-zinc-500">
          Copies the Palace sync server to your VPS over <code className="text-zinc-400">scp</code> and starts it with{" "}
          <code className="text-zinc-400">docker compose up -d --build</code>. Uses your local OpenSSH client with key auth
          (no password prompts). The host needs Docker with the compose plugin.
        </p>
        <div className="grid grid-cols-[1fr_8rem_6rem] gap-3">
          <Field label="SSH host">
            <input
              className={inputCls}
              value={d.host}
              onChange={(e) => patchDeploy({ host: e.target.value })}
              placeholder="203.0.113.10"
              spellCheck={false}
            />
          </Field>
          <Field label="SSH user">
            <input className={inputCls} value={d.user} onChange={(e) => patchDeploy({ user: e.target.value })} spellCheck={false} />
          </Field>
          <Field label="SSH port">
            <input
              className={inputCls}
              type="number"
              min={1}
              max={65535}
              value={Number.isFinite(d.port) ? d.port : ""}
              onChange={(e) => patchDeploy({ port: e.target.valueAsNumber })}
            />
          </Field>
        </div>
        <Field label="SSH key path" hint="Blank = ssh's defaults / agent. Passphrase-protected keys must be loaded in ssh-agent.">
          <input
            className={inputCls}
            value={d.key_path}
            onChange={(e) => patchDeploy({ key_path: e.target.value })}
            placeholder="~/.ssh/id_ed25519"
            spellCheck={false}
          />
        </Field>
        <div className="grid grid-cols-[1fr_8rem] gap-3">
          <Field label="Deploy directory">
            <input
              className={inputCls}
              value={d.deploy_dir}
              onChange={(e) => patchDeploy({ deploy_dir: e.target.value })}
              spellCheck={false}
            />
          </Field>
          <Field label="Server port">
            <input
              className={inputCls}
              type="number"
              min={1}
              max={65535}
              value={Number.isFinite(d.server_port) ? d.server_port : ""}
              onChange={(e) => patchDeploy({ server_port: e.target.valueAsNumber })}
            />
          </Field>
        </div>
        <Field label="Sync secret key" hint="Blank = generate a random 64-char hex key. Becomes the Sync Server auth token.">
          <div className="flex gap-2">
            <input
              className={inputCls}
              type={showSecret ? "text" : "password"}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="auto-generate"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className={btnCls} onClick={() => setShowSecret((v) => !v)}>
              {showSecret ? "Hide" : "Show"}
            </button>
            <button type="button" className={btnCls} onClick={() => setSecret(randomSecret())}>
              Generate
            </button>
          </div>
        </Field>
        <div className="flex flex-col gap-1">
          <Toggle
            checked={d.expose_public}
            onChange={(v) => patchDeploy({ expose_public: v })}
            label="Expose the port publicly (plain HTTP)"
          />
          <span className={`pl-9 text-[12px] ${d.expose_public ? "text-amber-400/80" : "text-zinc-600"}`}>
            {d.expose_public
              ? "The token and your data would cross the internet unencrypted. Use only on a trusted network."
              : "Recommended: bound to 127.0.0.1 on the host; reach it through an SSH tunnel or a TLS reverse proxy."}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button className={primaryCls} disabled={!ready || busy !== null} onClick={() => void deploy()}>
            {busy === "deploy" ? "Deploying…" : "Deploy"}
          </button>
          <button className={btnCls} disabled={!ready || busy !== null} onClick={() => void status()}>
            {busy === "status" ? "Checking…" : "Check Status"}
          </button>
          {busy === "deploy" && <span className="text-[12px] text-zinc-500">The first build can take a few minutes.</span>}
        </div>
      </Section>

      <Section title="Output">
        <textarea
          ref={logRef}
          readOnly
          value={log}
          placeholder="Deploy and status output appears here."
          spellCheck={false}
          className="h-72 w-full resize-y rounded bg-zinc-900p-3 font-mono text-[12px] leading-relaxed text-zinc-400"
        />
        {outcome && <Result ok={outcome.ok}>{outcome.message}</Result>}
      </Section>
    </>
  );
}
