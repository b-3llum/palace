// Background sync worker (Phase 5).
//
// Every `settings.sync_interval_secs` (default 60s) while online (and once on start / when the network comes back):
//   push: local changes_log rows after the push cursor  -> POST /api/v1/sync/push
//   pull: remote changes after the pull cursor          -> GET  /api/v1/sync/pull
//         applied locally with Last-Write-Wins on updated_at (in Rust, see sync.rs)
//
// Failures are logged to the console and retried next interval; they never
// surface as user-facing errors.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { IncomingChange, Settings, SyncStatus } from "../lib/types";

const DEFAULT_INTERVAL_SECS = 60;
const PUSH_BATCH = 500;
const MAX_PUSH_BATCHES = 20;
const REQUEST_TIMEOUT_MS = 15_000;

interface PullResponse {
  changes: IncomingChange[];
  server_time: string | null;
}

export interface SyncEngineState {
  enabled: boolean;
  running: boolean;
  lastError: string | null;
  status: SyncStatus | null;
}

export interface SyncEngine extends SyncEngineState {
  /**
   * Runs one push+pull cycle now. Uses `target` if given (e.g. unsaved values in
   * the Settings form), otherwise the saved settings; works even while the
   * background loop is disabled. Rejects with the error message on failure.
   */
  syncNow: (target?: SyncTarget) => Promise<{ pushed: number; applied: number }>;
}

export interface SyncTarget {
  server: string;
  token: string;
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
}

function baseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function request(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} from ${url}: ${body.slice(0, 200)}`);
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function push(server: string, token: string, clientId: string): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_PUSH_BATCHES; i++) {
    const pending = await api.syncPendingChanges(PUSH_BATCH);
    if (pending.length === 0) break;
    const res = await request(`${server}/api/v1/sync/push`, token, {
      method: "POST",
      body: JSON.stringify({
        client_id: clientId,
        changes: pending.map((c) => ({
          entity: c.entity,
          entity_id: c.entity_id,
          operation: c.operation,
          payload: c.payload,
          timestamp: c.timestamp,
        })),
      }),
    });
    const { accepted } = (await res.json()) as { accepted: number };
    if (accepted !== pending.length) {
      throw new Error(`server accepted ${accepted}/${pending.length} changes; will retry`);
    }
    await api.syncMarkPushed(pending[pending.length - 1].seq);
    total += pending.length;
    if (pending.length < PUSH_BATCH) break;
  }
  return total;
}

async function pull(server: string, token: string, status: SyncStatus): Promise<number> {
  const params = new URLSearchParams({ client_id: status.client_id });
  if (status.last_pulled_at) params.set("since", status.last_pulled_at);
  const res = await request(`${server}/api/v1/sync/pull?${params}`, token);
  const body = (await res.json()) as PullResponse;
  const cursor = body.server_time ?? status.last_pulled_at;
  if (body.changes.length === 0) {
    return 0;
  }
  if (!cursor) throw new Error("server returned changes without a server_time cursor");
  const result = await api.syncApplyRemote(body.changes, cursor);
  if (result.errors.length) console.warn("[sync] some remote changes were skipped:", result.errors);
  return result.applied;
}

/** Checks reachability (`GET /api/v1/health`) and that the token is accepted. */
export async function testConnection(serverUrl: string, token: string): Promise<ConnectionTest> {
  const server = baseUrl(serverUrl);
  if (!server) return { ok: false, message: "Enter a server URL" };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`${server}/api/v1/health`, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return { ok: false, message: `Health check returned HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { status?: string } | null;
    if (body?.status !== "ok") return { ok: false, message: "Unexpected health response (is this a Palace sync server?)" };
  } catch (e) {
    const msg = e instanceof DOMException && e.name === "AbortError" ? "timed out" : errorMessage(e);
    return { ok: false, message: `Server unreachable: ${msg}` };
  }
  if (!token.trim()) return { ok: true, message: "Server reachable (no token entered, auth not checked)" };
  try {
    // An authenticated pull with a cursor of "now" returns nothing but proves the token.
    const params = new URLSearchParams({ client_id: "palace-connection-test", since: new Date().toISOString() });
    await request(`${server}/api/v1/sync/pull?${params}`, token.trim());
    return { ok: true, message: "Connected: server reachable and token accepted" };
  } catch (e) {
    const msg = errorMessage(e);
    return { ok: false, message: msg.includes("HTTP 401") ? "Server reachable, but the auth token was rejected" : msg };
  }
}

async function cycle(server: string, token: string): Promise<{ pushed: number; applied: number; status: SyncStatus }> {
  let status = await api.syncStatus();
  const pushed = await push(server, token, status.client_id);
  status = await api.syncStatus();
  const applied = await pull(server, token, status);
  status = await api.syncStatus();
  if (pushed || applied) console.info(`[sync] pushed ${pushed}, applied ${applied}`);
  if (applied > 0) window.dispatchEvent(new Event("palace:data-changed"));
  return { pushed, applied, status };
}

/** Runs the sync loop while `settings.sync_enabled` and a server URL + token are configured. */
export function useSyncEngine(settings: Settings | null): SyncEngine {
  const [state, setState] = useState<SyncEngineState>({
    enabled: false,
    running: false,
    lastError: null,
    status: null,
  });
  const busy = useRef(false);

  const server = settings ? baseUrl(settings.sync_server_url) : "";
  const token = settings?.sync_token.trim() ?? "";
  const enabled = !!settings?.sync_enabled && !!server && !!token;
  const intervalMs = Math.max(10, settings?.sync_interval_secs || DEFAULT_INTERVAL_SECS) * 1000;
  const saved = useRef<SyncTarget>({ server, token });
  saved.current = { server, token };

  // Local status (pending count, last synced) even while sync is off.
  useEffect(() => {
    api
      .syncStatus()
      .then((status) => setState((s) => ({ ...s, status })))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!settings) return;
    if (!enabled) {
      if (settings.sync_enabled) {
        console.info("[sync] disabled: set both a server URL and a token in Settings → Sync Server");
      }
      setState((s) => ({ ...s, enabled: false, running: false }));
      return;
    }

    let cancelled = false;
    const tick = async () => {
      if (busy.current || cancelled) return;
      if (!navigator.onLine) {
        console.info("[sync] offline; will retry next interval");
        return;
      }
      busy.current = true;
      setState((s) => ({ ...s, enabled: true, running: true }));
      try {
        const { status } = await cycle(server, token);
        if (!cancelled) setState({ enabled: true, running: false, lastError: null, status });
      } catch (e) {
        const msg = errorMessage(e);
        console.warn(`[sync] failed, retrying in ${intervalMs / 1000}s: ${msg}`);
        if (!cancelled) setState((s) => ({ ...s, enabled: true, running: false, lastError: msg }));
      } finally {
        busy.current = false;
      }
    };

    void tick();
    const id = window.setInterval(() => void tick(), intervalMs);
    const onOnline = () => void tick();
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      window.removeEventListener("online", onOnline);
    };
  }, [settings, enabled, server, token, intervalMs]);

  const syncNow = useCallback(async (target?: SyncTarget) => {
    const t = target ? { server: baseUrl(target.server), token: target.token.trim() } : saved.current;
    if (!t.server || !t.token) throw new Error("Set a server URL and auth token first");
    if (busy.current) throw new Error("A sync is already running");
    busy.current = true;
    setState((s) => ({ ...s, running: true }));
    try {
      const { pushed, applied, status } = await cycle(t.server, t.token);
      setState((s) => ({ ...s, running: false, lastError: null, status }));
      return { pushed, applied };
    } catch (e) {
      const msg = errorMessage(e);
      setState((s) => ({ ...s, running: false, lastError: msg }));
      throw new Error(msg);
    } finally {
      busy.current = false;
    }
  }, []);

  return { ...state, syncNow };
}
