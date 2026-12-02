import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, FOCUS_EVENT } from "./lib/api";
import type { FocusStatus, Goal } from "./lib/types";
import { addDays, durationLabel, isoDate } from "./lib/time";
import { usePalaceData } from "./hooks/usePalaceData";
import { useSyncEngine } from "./hooks/useSyncEngine";
import { useSettings } from "./hooks/useSettings";
import { TimeBlockMatrix } from "./components/TimeBlockMatrix";
import { GoalDrawer } from "./components/GoalDrawer";
import { Scratchpad } from "./components/Scratchpad";
import { Settings } from "./components/Settings";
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
  const settingsHandle = useSettings();
  const settings = settingsHandle.settings;
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [view, setView] = useState<"schedule" | "settings">("schedule");
  const settingsOpen = view === "settings";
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
    api.getFocusStatus().then(setFocus).catch(() => undefined);
    const unlisten = listen<FocusStatus>(FOCUS_EVENT, (e) => setFocus(e.payload));
    return () => {
      void unlisten.then((f) => f());
    };
  }, [notify]);

  useEffect(() => {
    if (data.error) notify(data.error);
  }, [data.error, notify]);

  useEffect(() => {
    if (settingsHandle.error) notify(`Could not load settings: ${settingsHandle.error}`);
  }, [settingsHandle.error, notify]);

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
    <div className="flex h-full flex-col bg-zinc-950 text-zinc-300">
      {/* Header */}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-3">
        <span className="text-[13px] font-semibold tracking-wide text-cyan-400"> palace</span>
        <button
          onClick={() => setView((v) => (v === "settings" ? "schedule" : "settings"))}
          title="Settings"
          aria-label="Settings"
          aria-pressed={settingsOpen}
          className={`flex h-7 w-7 items-center justify-center rounded text-[15px] transition-all duration-150 ease-out ${
            settingsOpen ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
          }`}
        >
          ⚙
        </button>

        {settingsOpen ? (
          <span className="ml-3 text-[1.125rem] font-semibold text-zinc-200">Settings</span>
        ) : (
          <>
            <div className="ml-3 flex items-center gap-1">
              <HeaderButton onClick={() => setDate((d) => addDays(d, -1))} title="Previous day">
                ‹
              </HeaderButton>
              <input
                type="date"
                value={date}
                onChange={(e) => e.target.value && setDate(e.target.value)}
                className="rounded px-1.5 py-0.5 text-[12px] text-zinc-400"
              />
              <HeaderButton onClick={() => setDate((d) => addDays(d, 1))} title="Next day">
                ›
              </HeaderButton>
              {!isToday && (
                <button
                  className="rounded px-1.5 py-0.5 text-[12px] text-cyan-400 transition-all duration-150 ease-out hover:bg-zinc-800"
                  onClick={() => setDate(isoDate())}
                >
                  today
                </button>
              )}
              <span className="ml-3 text-[1.125rem] font-semibold text-zinc-200">{formatDateHeading(date)}</span>
            </div>

            <div className="ml-4 flex items-center gap-1.5">
              <StatChip>
                {data.blocks.length} block{data.blocks.length === 1 ? "" : "s"}
              </StatChip>
              <StatChip>{durationLabel("00:00", minutesToHHMM(scheduledMinutes))} scheduled</StatChip>
              <StatChip highlight={completed > 0 && completed === data.blocks.length}>
                {completed}/{data.blocks.length} done
              </StatChip>
            </div>
          </>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <SyncIndicator state={sync} />
          {!settingsOpen && (
            <>
              <HeaderButton
                onClick={() => {
                  setAiGoal(null);
                  setAiOpen(true);
                }}
                title="AI: decompose, schedule, review"
              >
                ✦ AI
              </HeaderButton>
              <HeaderButton onClick={() => setDrawerOpen((o) => !o)} title="Toggle goal drawer" active={drawerOpen}>
                 Goals
              </HeaderButton>
            </>
          )}
          <button
            onClick={enterFocus}
            title={`Enter focus (F in-app, ${settings?.focus_shortcut || "Ctrl+Alt+F"} globally)`}
            className="ml-1 rounded bg-cyan-600 px-2.5 py-1 text-[13px] font-semibold text-zinc-950 transition-all duration-150 ease-out hover:bg-cyan-500"
          >
            Enter Focus <kbd className="ml-1 opacity-60">F</kbd>
          </button>
        </div>
      </header>

      {settingsOpen ? (
        <Settings handle={settingsHandle} sync={sync} onClose={() => setView("schedule")} onError={notify} />
      ) : (
        <>
          {/* Main */}
          <main className="relative flex min-h-0 flex-1">
            <section className={`min-w-0 flex-1 transition-[margin] duration-200 ${drawerOpen ? "mr-[360px]" : ""}`}>
              {data.loading && data.blocks.length === 0 ? (
                <div className="p-4 text-zinc-500">Loading…</div>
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
            onOpenSettings={() => setView("settings")}
          />
        </>
      )}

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
            className="pointer-events-auto max-w-md rounded border border-red-500/30 bg-zinc-900 px-3 py-2 text-[12px] text-zinc-300 shadow-lg"
            onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
          >
            <span className="text-red-400">✕ </span>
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
      className={`rounded px-2 py-1 text-[13px] transition-all duration-150 ease-out hover:bg-zinc-800 hover:text-zinc-200 ${
        props.active ? "bg-zinc-800 text-zinc-200" : "text-zinc-400"
      }`}
    >
      {props.children}
    </button>
  );
}

function StatChip({ children, highlight }: { children: React.ReactNode; highlight?: boolean }) {
  return (
    <span
      className={`whitespace-nowrap rounded bg-zinc-800 px-2 py-0.5 text-[12px] ${
        highlight ? "text-emerald-400" : "text-zinc-400"
      }`}
    >
      {children}
    </span>
  );
}

function SyncIndicator({ state }: { state: ReturnType<typeof useSyncEngine> }) {
  if (!state.enabled) return null;
  const color = state.lastError ? "bg-amber-400" : state.running ? "bg-cyan-400 animate-pulse" : "bg-emerald-400";
  const title = state.lastError
    ? `Sync retrying: ${state.lastError}`
    : `Synced ${state.status?.last_synced_at ?? "—"} · ${state.status?.pending ?? 0} pending`;
  return (
    <span className="flex items-center gap-1.5 px-1 text-[12px] text-zinc-500" title={title}>
      <span className={`inline-block h-1.5 w-1.5 rounded-full ${color}`} /> sync
    </span>
  );
}
