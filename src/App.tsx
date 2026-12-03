import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { announceDataChanged, api, errorMessage, FOCUS_EVENT, WARNING_EVENT } from "./lib/api";
import type { FocusStatus, Goal } from "./lib/types";
import { addDays, blockMinutes, formatMinutes, isoDate, weekStart } from "./lib/time";
import type { Notify, ToastAction, ToastKind, ToastOptions } from "./lib/toast";
import { redo, undo } from "./lib/undo";
import { usePalaceData } from "./hooks/usePalaceData";
import { useSyncEngine } from "./hooks/useSyncEngine";
import { useSettings } from "./hooks/useSettings";
import { TimeBlockMatrix } from "./components/TimeBlockMatrix";
import type { MatrixView } from "./components/TimeBlockMatrix";
import { GoalDrawer } from "./components/GoalDrawer";
import { Scratchpad } from "./components/Scratchpad";
import { Settings } from "./components/Settings";
import { Analytics } from "./components/Analytics";
import { formatElapsed } from "./lib/time";
import { usePersistentSize } from "./components/ResizeHandle";
import { AiPanel } from "./components/AiPanel";
import { DatePicker } from "./components/DatePicker";

const maxDrawerWidth = () => Math.max(320, Math.round(window.innerWidth * 0.6));

interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
  action?: ToastAction;
}

const TOAST_MS: Record<ToastKind, number> = { error: 6000, warn: 4000, info: 3000 };

function initialMatrixView(): MatrixView {
  try {
    return localStorage.getItem("matrix-view") === "week" ? "week" : "day";
  } catch {
    return "day";
  }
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
  const [focus, setFocus] = useState<FocusStatus>({ active: false, started_at: null, lock_all: false, covered: 0 });
  const settingsHandle = useSettings();
  const settings = settingsHandle.settings;
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerWidth, setDrawerWidth, resetDrawerWidth] = usePersistentSize("goal-drawer", 360, 280, maxDrawerWidth);
  const [view, setView] = useState<"schedule" | "settings">("schedule");
  const settingsOpen = view === "settings";
  const [aiOpen, setAiOpen] = useState(false);
  const [aiGoal, setAiGoal] = useState<Goal | null>(null);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [matrixView, setMatrixViewState] = useState<MatrixView>(initialMatrixView);
  const [focusBlockId, setFocusBlockId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const dateBtnRef = useRef<HTMLButtonElement>(null);
  /** Matrix shows only blocks with one of these tags (session only). */
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const sync = useSyncEngine(settings);

  const setMatrixView = useCallback((v: MatrixView) => {
    setMatrixViewState(v);
    try {
      localStorage.setItem("matrix-view", v);
    } catch {
      /* ignore */
    }
  }, []);

  const openDay = useCallback(
    (d: string, blockId?: string) => {
      setDate(d);
      setFocusBlockId(blockId ?? null);
      setMatrixView("day");
    },
    [setMatrixView],
  );
  const clearFocusBlock = useCallback(() => setFocusBlockId(null), []);

  const notify = useCallback<Notify>((message, opts) => {
    const o: ToastOptions = typeof opts === "string" ? { kind: opts } : (opts ?? {});
    const kind = o.kind ?? "error";
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, message, kind, action: o.action }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), o.ms ?? TOAST_MS[kind]);
  }, []);
  const notifyError = useCallback((message: string) => notify(message, "error"), [notify]);

  // Undo / redo (session only): Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y. Text fields keep their own undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      const isRedo = (k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey);
      if (k !== "z" && !isRedo) return;
      e.preventDefault();
      (isRedo ? redo() : undo())
        .then((entry) => {
          if (entry) notify(`${isRedo ? "Redid" : "Undid"}: ${entry.label}`, "info");
          else notify(isRedo ? "Nothing to redo" : "Nothing to undo", { kind: "info", ms: 1500 });
        })
        .catch((err) => notify(`${isRedo ? "Redo" : "Undo"} failed: ${errorMessage(err)}`));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notify]);

  const pickDate = useCallback((d: string) => {
    setDate(d);
    setPickerOpen(false);
  }, []);
  const closePicker = useCallback(() => setPickerOpen(false), []);

  // Non-fatal warnings from the API layer (e.g. a block now overlaps another).
  useEffect(() => {
    const onWarn = (e: Event) => notify((e as CustomEvent<string>).detail, "warn");
    window.addEventListener(WARNING_EVENT, onWarn);
    return () => window.removeEventListener(WARNING_EVENT, onWarn);
  }, [notify]);

  // Fill in recurring blocks for the visible week (on start-up and whenever the week changes).
  const weekFrom = weekStart(date);
  useEffect(() => {
    let alive = true;
    api
      .generateRecurringBlocks(weekFrom, addDays(weekFrom, 6))
      .then((created) => {
        if (alive && created.length > 0) announceDataChanged();
      })
      .catch((e) => alive && notify(`Could not create recurring blocks: ${errorMessage(e)}`));
    return () => {
      alive = false;
    };
  }, [weekFrom, notify]);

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

  /** lockAll: undefined = the default mode from Settings. */
  const enterFocus = useCallback(
    (lockAll?: boolean) => {
      api
        .enterFocus(lockAll)
        .then((st) => {
          if (st.active && st.covered === 0) {
            notify("Only one screen is connected, so there is nothing to cover besides your workspace. Use Lock all to cover it.");
          }
        })
        .catch((e) => notify(`Could not enter focus: ${errorMessage(e)}`));
    },
    [notify],
  );
  const exitFocus = useCallback(() => {
    api.exitFocus().catch((e) => notify(`Could not exit focus: ${errorMessage(e)}`));
  }, [notify]);

  // In-app: F = focus (default mode), Shift+F = lock all screens, A = AI, D = analytics dashboard.
  // The global shortcut (default Ctrl+Alt+F) toggles from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (focus.active || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isTypingTarget(e.target)) return;
      if (settingsOpen || aiOpen) return;
      if ((e.key === "d" || e.key === "D") && !e.shiftKey) {
        e.preventDefault();
        setAnalyticsOpen((o) => !o);
        return;
      }
      if (analyticsOpen) return;
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        enterFocus(e.shiftKey ? true : undefined);
      }
      if ((e.key === "a" || e.key === "A") && !e.shiftKey) {
        e.preventDefault();
        setAiGoal(null);
        setAiOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus.active, settingsOpen, aiOpen, analyticsOpen, enterFocus]);

  const completed = data.blocks.filter((b) => b.completed).length;
  const scheduledMinutes = data.blocks.reduce((sum, b) => sum + blockMinutes(b.start_time, b.end_time), 0);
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
            <div className="relative ml-3 flex items-center gap-1">
              <button
                ref={dateBtnRef}
                type="button"
                onClick={() => setPickerOpen((o) => !o)}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                title="Choose a date"
                className={`flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-[1.125rem] font-semibold transition-colors duration-150 hover:bg-zinc-800 ${
                  pickerOpen ? "bg-zinc-800 text-zinc-100" : "text-zinc-200"
                }`}
              >
                {formatDateHeading(date)}
                <span className="text-[12px] text-zinc-500" aria-hidden>
                  ▾
                </span>
              </button>
              {!isToday && (
                <button
                  className="rounded px-1.5 py-0.5 text-[12px] text-cyan-400 transition-all duration-150 ease-out hover:bg-zinc-800"
                  onClick={() => setDate(isoDate())}
                >
                  Today
                </button>
              )}
              {pickerOpen && (
                <DatePicker
                  className="absolute top-full left-0 mt-1.5"
                  value={date}
                  goals={data.goals}
                  anchorRef={dateBtnRef}
                  onSelect={pickDate}
                  onClose={closePicker}
                />
              )}
            </div>

            <div className="ml-4 flex items-center gap-1.5">
              <StatChip>
                {data.blocks.length} block{data.blocks.length === 1 ? "" : "s"}
              </StatChip>
              <StatChip>{formatMinutes(scheduledMinutes)} scheduled</StatChip>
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
                  setAnalyticsOpen(false);
                  setAiOpen(true);
                }}
                title="AI: plan, decompose, schedule, review (A)"
              >
                ✦ AI
              </HeaderButton>
              <HeaderButton
                onClick={() => {
                  setAiOpen(false);
                  setAnalyticsOpen((o) => !o);
                }}
                title="Analytics dashboard (D)"
                active={analyticsOpen}
              >
                ▥ Stats
              </HeaderButton>
              <HeaderButton onClick={() => setDrawerOpen((o) => !o)} title="Toggle goal drawer" active={drawerOpen}>
                 Goals
              </HeaderButton>
            </>
          )}
          {focus.active ? (
            <button
              onClick={exitFocus}
              title={`Exit focus (${settings?.focus_shortcut || "Ctrl+Alt+F"})`}
              className="ml-1 rounded border border-cyan-600/60 px-2.5 py-1 text-[13px] text-cyan-300 transition-all duration-150 ease-out hover:bg-cyan-950"
            >
              Exit Focus
            </button>
          ) : (
            <div className="ml-1 flex overflow-hidden rounded">
              <button
                onClick={() => enterFocus(false)}
                title={`Clock on every screen except your workspace screen (F in-app, ${
                  settings?.focus_shortcut || "Ctrl+Alt+F"
                } globally use your default mode)`}
                className="bg-cyan-600 px-2.5 py-1 text-[13px] font-semibold text-zinc-950 transition-all duration-150 ease-out hover:bg-cyan-500"
              >
                Focus <kbd className="ml-1 opacity-60">F</kbd>
              </button>
              <button
                onClick={() => enterFocus(true)}
                title="Lock every screen, including the workspace (Shift+F in-app, Esc to exit)"
                className="border-l border-cyan-800 bg-cyan-700 px-2 py-1 text-[13px] text-zinc-950 transition-all duration-150 ease-out hover:bg-cyan-500"
              >
                Lock all
              </button>
            </div>
          )}
        </div>
      </header>

      {focus.active && <FocusBanner status={focus} shortcut={settings?.focus_shortcut || "Ctrl+Alt+F"} onExit={exitFocus} />}

      {settingsOpen ? (
        <Settings handle={settingsHandle} sync={sync} onClose={() => setView("schedule")} onError={notifyError} />
      ) : (
        <>
          {/* Main */}
          <main className="relative flex min-h-0 flex-1">
            <section className="min-w-0 flex-1" style={{ marginRight: drawerOpen ? drawerWidth : 0 }}>
              {data.loading && data.blocks.length === 0 ? (
                <div className="p-4 text-zinc-500">Loading…</div>
              ) : (
                <TimeBlockMatrix
                  date={date}
                  blocks={data.blocks}
                  carryover={data.carryover}
                  links={data.links}
                  goals={data.goals}
                  onChanged={data.reload}
                  onError={notifyError}
                  onNotify={notify}
                  tagFilter={tagFilter}
                  onClearTagFilter={() => setTagFilter([])}
                  view={matrixView}
                  onViewChange={setMatrixView}
                  onDateChange={setDate}
                  onOpenDay={openDay}
                  focusBlockId={focusBlockId}
                  onFocusHandled={clearFocusBlock}
                />
              )}
            </section>
            <GoalDrawer
              open={drawerOpen}
              width={drawerWidth}
              onResize={setDrawerWidth}
              onResetWidth={resetDrawerWidth}
              onClose={() => setDrawerOpen(false)}
              goals={data.goals}
              milestones={data.milestones}
              unscheduledIds={data.unscheduledIds}
              onChanged={data.reload}
              onError={notifyError}
              tagFilter={tagFilter}
              onTagFilterChange={setTagFilter}
              onDecompose={(g) => {
                setAnalyticsOpen(false);
                setAiGoal(g);
                setAiOpen(true);
              }}
            />
            <AiPanel
              open={aiOpen}
              onClose={() => setAiOpen(false)}
              date={date}
              goals={data.goals}
              initialGoal={aiGoal}
              onChanged={data.reload}
              onError={notifyError}
              onNotify={notify}
              vaultName={settings?.obsidian_vault ?? ""}
            />
            <Analytics
              open={analyticsOpen}
              onClose={() => setAnalyticsOpen(false)}
              goals={data.goals}
              onError={notifyError}
            />
          </main>

          <Scratchpad
            vaultName={settings?.obsidian_vault ?? ""}
            onError={notifyError}
            onOpenSettings={() => setView("settings")}
          />
        </>
      )}

      {/* Toasts */}
      <div className="pointer-events-none fixed right-3 bottom-12 z-[100] flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.kind === "error" ? "alert" : "status"}
            className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-lg border bg-zinc-900 px-3 py-2 text-[12px] text-zinc-300 shadow-lg ${
              t.kind === "warn" ? "border-amber-500/40" : t.kind === "info" ? "border-zinc-700" : "border-red-500/30"
            }`}
            onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
          >
            <span className="min-w-0">
              {t.kind === "warn" ? (
                <span className="text-amber-400">⚠ </span>
              ) : t.kind === "info" ? (
                <span className="text-cyan-400">• </span>
              ) : (
                <span className="text-red-400">✕ </span>
              )}
              {t.message}
            </span>
            {t.action && (
              <button
                type="button"
                className="shrink-0 rounded-lg border border-zinc-700 px-2 py-0.5 text-[12px] font-semibold text-cyan-300 transition-colors duration-150 hover:bg-zinc-700"
                onClick={(e) => {
                  e.stopPropagation();
                  setToasts((all) => all.filter((x) => x.id !== t.id));
                  void t.action?.run();
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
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

function FocusBanner({ status, shortcut, onExit }: { status: FocusStatus; shortcut: string; onExit: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const started = status.started_at ? Date.parse(status.started_at) : NaN;
  const elapsed = Number.isNaN(started) ? 0 : (now - started) / 1000;
  const what = status.lock_all
    ? "all screens locked"
    : status.covered === 0
      ? "no other screens to cover"
      : `${status.covered} other screen${status.covered === 1 ? "" : "s"} showing the clock`;
  return (
    <div className="flex h-8 shrink-0 items-center gap-3 border-b border-cyan-900/60 bg-cyan-950/40 px-4 text-[12px]">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" />
      <span className="font-semibold text-cyan-300">Focus</span>
      <span className="tabular-nums text-cyan-200">{formatElapsed(elapsed)}</span>
      <span className="text-zinc-500">· {what}</span>
      <span className="ml-auto text-zinc-500">
        {shortcut}
        {status.lock_all ? " or Esc" : ""} to exit
      </span>
      <button onClick={onExit} className="text-cyan-300 transition-all duration-150 ease-out hover:text-cyan-100">
        Exit
      </button>
    </div>
  );
}
