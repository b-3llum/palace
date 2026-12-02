import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, FOCUS_EVENT } from "./lib/api";
import type { FocusStatus, Goal, Settings } from "./lib/types";
import { addDays, durationLabel, isoDate } from "./lib/time";
import { usePalaceData } from "./hooks/usePalaceData";
import { useSyncEngine } from "./hooks/useSyncEngine";
import { TimeBlockMatrix } from "./components/TimeBlockMatrix";
import { GoalDrawer } from "./components/GoalDrawer";
import { Scratchpad } from "./components/Scratchpad";
import { SettingsDialog } from "./components/SettingsDialog";
import { FocusMode } from "./components/FocusMode";
import { AiPanel } from "./components/AiPanel";

interface Toast {
  id: number;
  message: string;
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

function formatDateHeading(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export default function App() {
  const [date, setDate] = useState(isoDate());
  const data = usePalaceData(date);
  const [focus, setFocus] = useState<FocusStatus>({ active: false, started_at: null });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiGoal, setAiGoal] = useState<Goal | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const sync = useSyncEngine(settings);

  const notify = useCallback((message: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, message }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  // Initial settings + focus state; follow backend focus events.
  useEffect(() => {
    api.getSettings().then(setSettings).catch((e) => notify(errorMessage(e)));
    api.getFocusStatus().then(setFocus).catch(() => undefined);
    const unlisten = listen<FocusStatus>(FOCUS_EVENT, (e) => setFocus(e.payload));
    return () => {
      void unlisten.then((f) => f());
    };
  }, [notify]);

  useEffect(() => {
    if (data.error) notify(data.error);
  }, [data.error, notify]);

  const enterFocus = useCallback(() => {
    api.enterFocus().catch((e) => notify(`Could not enter focus: ${errorMessage(e)}`));
  }, [notify]);

  // In-app plain `F` enters focus (the global shortcut is configurable, default Ctrl+Alt+F).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (focus.active || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isTypingTarget(e.target)) return;
      if (settingsOpen || aiOpen) return;
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        enterFocus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus.active, settingsOpen, aiOpen, enterFocus]);

  if (focus.active) {
    return <FocusMode startedAt={focus.started_at} />;
  }

  const completed = data.blocks.filter((b) => b.completed).length;
  const scheduledMinutes = data.blocks.reduce((sum, b) => {
    const [sh, sm] = b.start_time.split(":").map(Number);
    const [eh, em] = b.end_time.split(":").map(Number);
    return sum + (eh * 60 + em - (sh * 60 + sm));
  }, 0);
  const isToday = date === isoDate();

  return (
    <div className="flex h-full flex-col bg-surface-0 text-fg">
      {/* Header */}
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface-1 px-3">
        <span className="font-bold tracking-wide text-accent"> palace</span>
        <div className="ml-3 flex items-center gap-1">
          <button
            className="rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-3 hover:text-fg"
            onClick={() => setDate((d) => addDays(d, -1))}
            title="Previous day"
          >
            ‹
          </button>
          <input
            type="date"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="rounded border border-line bg-surface-2 px-1.5 py-0.5 text-xs"
          />
          <button
            className="rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-3 hover:text-fg"
            onClick={() => setDate((d) => addDays(d, 1))}
            title="Next day"
          >
            ›
          </button>
          {!isToday && (
            <button
              className="rounded px-1.5 py-0.5 text-xs text-accent hover:bg-surface-3"
              onClick={() => setDate(isoDate())}
            >
              today
            </button>
          )}
          <span className="ml-2 text-xs text-fg-muted">{formatDateHeading(date)}</span>
        </div>

        <div className="ml-4 flex items-center gap-3 text-xs text-fg-muted">
          <span>
            {data.blocks.length} blocks · {durationLabel("00:00", minutesToHHMM(scheduledMinutes))}
          </span>
          <span className={completed && completed === data.blocks.length ? "text-ok" : ""}>
            {completed}/{data.blocks.length} done
          </span>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <SyncIndicator state={sync} />
          <HeaderButton onClick={() => { setAiGoal(null); setAiOpen(true); }} title="AI: decompose, schedule, review">
            ✦ AI
          </HeaderButton>
          <HeaderButton onClick={() => setDrawerOpen((o) => !o)} title="Toggle goal drawer" active={drawerOpen}>
             Goals
          </HeaderButton>
          <HeaderButton onClick={() => setSettingsOpen(true)} title="Settings">
             Settings
          </HeaderButton>
          <button
            onClick={enterFocus}
            title={`Enter focus (F in-app, ${settings?.focus_shortcut || "Ctrl+Alt+F"} globally)`}
            className="rounded bg-accent-strong px-2.5 py-1 text-xs font-bold text-white hover:bg-accent"
          >
            Enter Focus <kbd className="ml-1 opacity-70">F</kbd>
          </button>
        </div>
      </header>

      {/* Main */}
      <main className="relative flex min-h-0 flex-1">
        <section className={`min-w-0 flex-1 transition-[margin] duration-200 ${drawerOpen ? "mr-[360px]" : ""}`}>
          {data.loading && data.blocks.length === 0 ? (
            <div className="p-4 text-fg-dim">Loading…</div>
          ) : (
            <TimeBlockMatrix
              date={date}
              blocks={data.blocks}
              links={data.links}
              goals={data.goals}
              onChanged={data.reload}
              onError={notify}
            />
          )}
        </section>
        <GoalDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          goals={data.goals}
          milestones={data.milestones}
          unscheduledIds={data.unscheduledIds}
          onChanged={data.reload}
          onError={notify}
          onDecompose={(g) => {
            setAiGoal(g);
            setAiOpen(true);
          }}
        />
      </main>

      <Scratchpad
        vaultName={settings?.obsidian_vault ?? ""}
        onError={notify}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSaved={setSettings}
        onError={notify}
      />
      <AiPanel
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        date={date}
        goals={data.goals}
        initialGoal={aiGoal}
        onChanged={data.reload}
        onError={notify}
      />

      {/* Toasts */}
      <div className="pointer-events-none fixed right-3 bottom-12 z-[100] flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto max-w-md rounded border border-danger/40 bg-surface-2 px-3 py-2 text-xs text-fg shadow-lg"
            onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
          >
            <span className="text-danger">✕ </span>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}

function minutesToHHMM(total: number): string {
  const m = Math.max(0, Math.min(23 * 60 + 59, total));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function HeaderButton(props: { onClick: () => void; title: string; active?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      title={props.title}
      className={`rounded px-2 py-1 text-xs hover:bg-surface-3 hover:text-fg ${
        props.active ? "bg-surface-3 text-fg" : "text-fg-muted"
      }`}
    >
      {props.children}
    </button>
  );
}

function SyncIndicator({ state }: { state: ReturnType<typeof useSyncEngine> }) {
  if (!state.enabled) return null;
  const color = state.lastError ? "bg-warn" : state.running ? "bg-accent animate-pulse" : "bg-ok";
  const title = state.lastError
    ? `Sync retrying: ${state.lastError}`
    : `Synced ${state.status?.last_synced_at ?? "—"} · ${state.status?.pending ?? 0} pending`;
  return (
    <span className="flex items-center gap-1 px-1 text-[11px] text-fg-dim" title={title}>
      <span className={`inline-block h-1.5 w-1.5 rounded-full ${color}`} /> sync
    </span>
  );
}
