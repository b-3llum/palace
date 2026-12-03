import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import type { Notify } from "../lib/toast";
import type { ChatTurn, ClaudeStatus, Goal, Priority, ProposedBlock, Subtask } from "../lib/types";
import { durationLabel } from "../lib/time";
import { AiPlan } from "./AiPlan";
import { ResizeHandle, usePersistentSize } from "./ResizeHandle";

const maxPanelWidth = () => Math.max(420, window.innerWidth - 120);

export interface AiPanelProps {
  open: boolean;
  onClose: () => void;
  date: string;
  goals: Goal[];
  initialGoal: Goal | null;
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
  /** Success toasts (e.g. "Written to Daily Notes/…"). */
  onNotify: Notify;
  /** Obsidian vault name (or folder path) from Settings. */
  vaultName: string;
}

type Tab = "plan" | "decompose" | "schedule" | "review";
type RowState = "pending" | "done" | "skipped";

interface SubtaskRow extends Subtask {
  key: number;
  checked: boolean;
}
interface ProposedRow extends ProposedBlock {
  key: number;
  state: RowState;
}

const PRIORITIES: Priority[] = ["high", "medium", "low"];
const priorityColor: Record<Priority, string> = {
  high: "text-danger",
  medium: "text-warn",
  low: "text-fg-muted",
};

let keyCounter = 0;
const nextKey = () => ++keyCounter;

const btn =
  "rounded border border-line-strong bg-surface-2 px-3 py-1 text-xs text-fg hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40";
const btnPrimary =
  "rounded bg-accent-strong px-3 py-1 text-xs text-white hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40";
const input =
  "rounded px-2 py-1 text-[13px] text-fg";

function Spinner({ label, seconds }: { label: string; seconds: number }): JSX.Element {
  return (
    <div className="flex items-center gap-2 text-xs text-fg-muted">
      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
      {label} {seconds > 0 ? `${seconds}s` : ""}
    </div>
  );
}

function inline(text: string, keyBase: string): ReactNode[] {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
    i % 2 === 1 ? (
      <strong key={`${keyBase}-${i}`} className="font-bold text-fg">
        {part}
      </strong>
    ) : (
      <span key={`${keyBase}-${i}`}>{part}</span>
    ),
  );
}

function Markdown({ source }: { source: string }): JSX.Element {
  const out: ReactNode[] = [];
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let list: string[] = [];
  let para: string[] = [];
  let k = 0;
  const flushList = () => {
    if (!list.length) return;
    const items = list;
    const id = k++;
    out.push(
      <ul key={`ul${id}`} className="my-2 list-disc space-y-1 pl-5 text-xs text-fg-muted">
        {items.map((it, i) => (
          <li key={i}>{inline(it, `li${id}-${i}`)}</li>
        ))}
      </ul>,
    );
    list = [];
  };
  const flushPara = () => {
    if (!para.length) return;
    const id = k++;
    out.push(
      <p key={`p${id}`} className="my-2 text-xs leading-relaxed text-fg-muted">
        {inline(para.join(" "), `p${id}`)}
      </p>,
    );
    para = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (h) {
      flushList();
      flushPara();
      const id = k++;
      const cls =
        h[1].length === 1
          ? "mt-4 mb-2 text-base font-bold text-fg"
          : h[1].length === 2
            ? "mt-3 mb-1 text-sm font-bold text-accent"
            : "mt-3 mb-1 text-xs font-bold text-fg";
      out.push(
        <div key={`h${id}`} className={cls}>
          {inline(h[2], `h${id}`)}
        </div>,
      );
    } else if (li) {
      flushPara();
      list.push(li[1]);
    } else if (line.trim() === "") {
      flushList();
      flushPara();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushList();
  flushPara();
  return <div>{out}</div>;
}

/** ~tokens of the Plan prompt: green < 50k, amber < 100k, red beyond. */
function TokenBadge({ tokens }: { tokens: number | null }): JSX.Element | null {
  if (tokens === null) return null;
  const color =
    tokens < 50_000
      ? "border-emerald-700/60 text-emerald-400"
      : tokens < 100_000
        ? "border-amber-600/60 text-amber-400"
        : "border-red-600/60 text-red-400";
  const k = tokens < 10_000 ? (tokens / 1000).toFixed(1) : String(Math.round(tokens / 1000));
  return (
    <span
      title={`Approximate size of the next Plan request (goals, notes, 7 days of schedule, recent conversation and your draft), at ~4 characters per token. Trim the conversation (close and reopen the panel) if it grows large.`}
      className={`rounded border px-1.5 py-px text-[12px] tabular-nums ${color}`}
    >
      ~{k}k tokens
    </span>
  );
}

function useElapsed(running: boolean): number {
  const [s, setS] = useState(0);
  useEffect(() => {
    if (!running) return;
    setS(0);
    const t0 = Date.now();
    const id = window.setInterval(() => setS(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => window.clearInterval(id);
  }, [running]);
  return s;
}

export function AiPanel(props: AiPanelProps): JSX.Element | null {
  const { open, onClose, date, goals, initialGoal, onChanged, onError, onNotify, vaultName } = props;

  const [tab, setTab] = useState<Tab>("plan");
  const [width, setWidth, resetWidth] = usePersistentSize("ai-panel", 560, 420, maxPanelWidth);
  const [status, setStatus] = useState<ClaudeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [goalText, setGoalText] = useState("");
  const [subtasks, setSubtasks] = useState<SubtaskRow[]>([]);
  const [decomposing, setDecomposing] = useState(false);

  const [linkGoalId, setLinkGoalId] = useState("");
  const [proposed, setProposed] = useState<ProposedRow[]>([]);
  const [scheduling, setScheduling] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const [review, setReview] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pushing, setPushing] = useState(false);

  const [planCtx, setPlanCtx] = useState<{ prompt: string; history: ChatTurn[] }>({ prompt: "", history: [] });
  const [tokens, setTokens] = useState<number | null>(null);
  const [dataTick, setDataTick] = useState(0);
  const onPlanContext = useCallback((prompt: string, history: ChatTurn[]) => setPlanCtx({ prompt, history }), []);

  const decomposeElapsed = useElapsed(decomposing);
  const scheduleElapsed = useElapsed(scheduling);
  const reviewElapsed = useElapsed(reviewing);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const fail = useCallback((e: unknown) => {
    const msg = errorMessage(e);
    setError(msg);
    onErrorRef.current(msg);
  }, []);

  const runDecompose = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t) return;
      setError(null);
      setDecomposing(true);
      try {
        const res = await api.decomposeGoal(t);
        setSubtasks(res.map((s) => ({ ...s, key: nextKey(), checked: true })));
        setProposed([]);
        setCreated(null);
      } catch (e) {
        fail(e);
      } finally {
        setDecomposing(false);
      }
    },
    [fail],
  );

  // Reset + status fetch on open; auto-run decompose once per open when initialGoal is set.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setError(null);
    setCreated(null);
    setCopied(false);
    setStatus(null);
    api
      .checkClaudeCli()
      .then((s) => alive && setStatus(s))
      .catch((e) => alive && setStatus({ available: false, path: null, message: errorMessage(e), model: "default" }));
    setLinkGoalId(initialGoal?.id ?? "");
    if (initialGoal) {
      setTab("decompose");
      setGoalText(initialGoal.title);
      setSubtasks([]);
      setProposed([]);
      void runDecompose(initialGoal.title);
    } else {
      setTab("plan");
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialGoal?.id]);

  // Token estimate for the Plan prompt; refreshed (debounced) as the draft, conversation or data change.
  useEffect(() => {
    if (!open) return;
    const bump = () => setDataTick((n) => n + 1);
    window.addEventListener("palace:data-changed", bump);
    return () => window.removeEventListener("palace:data-changed", bump);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const t = window.setTimeout(() => {
      api
        .estimateAiContext(planCtx.prompt, date, planCtx.history)
        .then((e) => alive && setTokens(e.tokens))
        .catch(() => alive && setTokens(null));
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [open, date, planCtx, dataTick]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const busy = decomposing || scheduling || creating || reviewing || pushing;
  const activeGoals = goals.filter((g) => g.status === "active" && !g.deleted_at);
  const selected = subtasks.filter((s) => s.checked && s.title.trim());

  const updateSub = (key: number, patch: Partial<SubtaskRow>) =>
    setSubtasks((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const propose = async () => {
    setError(null);
    setCreated(null);
    setScheduling(true);
    try {
      const tasks: Subtask[] = selected.map((s) => ({
        title: s.title.trim(),
        estimated_minutes: Math.max(5, Math.round(s.estimated_minutes) || 30),
        priority: s.priority,
      }));
      const res = await api.synthesizeSchedule(date, tasks);
      setProposed(res.map((p) => ({ ...p, key: nextKey(), state: "pending" as RowState })));
    } catch (e) {
      fail(e);
    } finally {
      setScheduling(false);
    }
  };

  const acceptRows = async (rows: ProposedRow[]) => {
    if (!rows.length) return;
    setError(null);
    setCreating(true);
    let ok = 0;
    const errs: string[] = [];
    for (const r of rows) {
      try {
        await api.createBlock({
          date: r.date,
          start_time: r.start_time,
          end_time: r.end_time,
          task_name: r.task_name,
          goal_id: linkGoalId || null,
        });
        ok++;
        setProposed((ps) => ps.map((p) => (p.key === r.key ? { ...p, state: "done" as RowState } : p)));
      } catch (e) {
        errs.push(`${r.task_name}: ${errorMessage(e)}`);
      }
    }
    if (ok > 0) {
      try {
        await onChanged();
      } catch (e) {
        errs.push(errorMessage(e));
      }
      setCreated(`Created ${ok} block${ok === 1 ? "" : "s"}.`);
    }
    if (errs.length) {
      const msg = errs.join("\n");
      setError(msg);
      onErrorRef.current(msg);
    }
    setCreating(false);
  };

  const generateReview = async () => {
    setError(null);
    setCopied(false);
    setReviewing(true);
    try {
      setReview(await api.generateDailyReview(date));
    } catch (e) {
      fail(e);
    } finally {
      setReviewing(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(review);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      fail(e);
    }
  };

  const pushToObsidian = async () => {
    setPushing(true);
    try {
      const path = await api.exportToObsidian(date, review, vaultName);
      onNotify(`Written to ${path}`, "info");
    } catch (e) {
      onNotify(`Obsidian export failed: ${errorMessage(e)}`, "error");
    } finally {
      setPushing(false);
    }
  };

  const pending = proposed.filter((p) => p.state === "pending");

  const tabBtn = (t: Tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(t)}
      className={`border-b-2 px-3 py-2 text-xs ${
        tab === t ? "border-accent text-fg" : "border-transparent text-fg-muted hover:text-fg"
      }`}
    >
      {label}
    </button>
  );

  return (
    <aside
      aria-label="AI Assistant"
      className="absolute inset-y-0 right-0 z-50 flex max-w-full flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl shadow-black/60"
      style={{ width }}
    >
      <ResizeHandle
        axis="x"
        direction={-1}
        size={width}
        onResize={setWidth}
        onReset={resetWidth}
        label="Resize AI panel"
        className="absolute inset-y-0 -left-[3px]"
      />
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="text-[1.125rem] font-semibold text-zinc-200">AI</span>
            <span className="flex items-center gap-1.5 text-xs text-fg-muted">
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  status === null ? "bg-fg-dim" : status.available ? "bg-ok" : "bg-danger"
                }`}
              />
              {status === null
                ? "checking claude CLI…"
                : status.available
                  ? "claude CLI ready"
                  : status.message}
              {status && (
                <span
                  title="Model passed to the claude CLI (Settings → General)"
                  className="rounded border border-zinc-700 px-1.5 py-px text-[12px] text-zinc-400"
                >
                  {status.model === "default" ? "default model" : status.model}
                </span>
              )}
              <TokenBadge tokens={tokens} />
            </span>
          </div>
          <button type="button" onClick={onClose} className="text-fg-muted hover:text-fg" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="flex border-b border-line px-2">
          {tabBtn("plan", "Plan")}
          {tabBtn("decompose", "Decompose")}
          {tabBtn("schedule", "Schedule")}
          {tabBtn("review", "Daily review")}
        </div>

        {tab === "plan" ? (
          <AiPlan date={date} goals={goals} onChanged={onChanged} onError={onError} onContextChange={onPlanContext} />
        ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === "decompose" && (
            <div className="space-y-3">
              {activeGoals.length > 0 && (
                <select
                  className={`${input} w-full`}
                  value=""
                  onChange={(e) => {
                    const g = activeGoals.find((x) => x.id === e.target.value);
                    if (g) {
                      setGoalText(g.title);
                      setLinkGoalId(g.id);
                    }
                  }}
                >
                  <option value="">Prefill from an active goal…</option>
                  {activeGoals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              )}
              <div className="flex gap-2">
                <input
                  className={`${input} flex-1`}
                  value={goalText}
                  placeholder="Describe a goal to break down"
                  onChange={(e) => setGoalText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !busy) void runDecompose(goalText);
                  }}
                />
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={busy || !goalText.trim()}
                  onClick={() => void runDecompose(goalText)}
                >
                  Decompose
                </button>
              </div>
              {decomposing && <Spinner label="Thinking…" seconds={decomposeElapsed} />}

              {subtasks.length > 0 && (
                <div className="space-y-1">
                  <div className="grid grid-cols-[1.5rem_1fr_5rem_6rem_1.5rem] gap-2 px-1 text-[10px] uppercase text-fg-dim">
                    <span />
                    <span>Title</span>
                    <span>Minutes</span>
                    <span>Priority</span>
                    <span />
                  </div>
                  {subtasks.map((s) => (
                    <div
                      key={s.key}
                      className="grid grid-cols-[1.5rem_1fr_5rem_6rem_1.5rem] items-center gap-2"
                    >
                      <input
                        type="checkbox"
                        checked={s.checked}
                        onChange={(e) => updateSub(s.key, { checked: e.target.checked })}
                      />
                      <input
                        className={input}
                        value={s.title}
                        onChange={(e) => updateSub(s.key, { title: e.target.value })}
                      />
                      <input
                        type="number"
                        min={5}
                        step={5}
                        className={input}
                        value={s.estimated_minutes}
                        onChange={(e) => updateSub(s.key, { estimated_minutes: Number(e.target.value) })}
                      />
                      <select
                        className={input}
                        value={s.priority}
                        onChange={(e) => updateSub(s.key, { priority: e.target.value as Priority })}
                      >
                        {PRIORITIES.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="text-fg-dim hover:text-danger"
                        aria-label="Remove"
                        onClick={() => setSubtasks((rows) => rows.filter((r) => r.key !== s.key))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  className={btn}
                  onClick={() =>
                    setSubtasks((rows) => [
                      ...rows,
                      { key: nextKey(), title: "", estimated_minutes: 30, priority: "medium", checked: true },
                    ])
                  }
                >
                  + Add row
                </button>
                {selected.length > 0 && (
                  <button type="button" className={btnPrimary} onClick={() => setTab("schedule")}>
                    Schedule {selected.length} task{selected.length === 1 ? "" : "s"} →
                  </button>
                )}
              </div>
            </div>
          )}

          {tab === "schedule" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                <span>{selected.length} task(s) selected</span>
                <label className="ml-auto flex items-center gap-2">
                  Link created blocks to goal
                  <select
                    className={input}
                    value={linkGoalId}
                    onChange={(e) => setLinkGoalId(e.target.value)}
                  >
                    <option value="">None</option>
                    {activeGoals.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                    {initialGoal && !activeGoals.some((g) => g.id === initialGoal.id) && (
                      <option value={initialGoal.id}>{initialGoal.title}</option>
                    )}
                  </select>
                </label>
              </div>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy || selected.length === 0}
                onClick={() => void propose()}
              >
                Propose schedule for {date}
              </button>
              {selected.length === 0 && (
                <div className="text-xs text-fg-dim">Decompose a goal first and keep at least one task checked.</div>
              )}
              {scheduling && <Spinner label="Scheduling…" seconds={scheduleElapsed} />}

              {proposed.length > 0 && (
                <div className="space-y-1">
                  {proposed.map((p) => (
                    <div
                      key={p.key}
                      className={`flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-xs ${
                        p.state !== "pending" ? "opacity-50" : ""
                      }`}
                    >
                      <span className="w-24 shrink-0 text-fg-muted">
                        {p.start_time}–{p.end_time}
                      </span>
                      <span className="w-10 shrink-0 text-fg-dim">{durationLabel(p.start_time, p.end_time)}</span>
                      <span className="min-w-0 flex-1 truncate text-fg">{p.task_name}</span>
                      <span className={`shrink-0 ${priorityColor[p.priority]}`}>{p.priority}</span>
                      <span
                        className={`shrink-0 rounded border px-1 text-[10px] ${
                          p.source === "claude" ? "border-accent text-accent" : "border-warn text-warn"
                        }`}
                      >
                        {p.source}
                      </span>
                      {p.state === "pending" ? (
                        <>
                          <button
                            type="button"
                            className={btn}
                            disabled={busy}
                            onClick={() => void acceptRows([p])}
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            className={btn}
                            disabled={busy}
                            onClick={() =>
                              setProposed((ps) =>
                                ps.map((x) => (x.key === p.key ? { ...x, state: "skipped" as RowState } : x)),
                              )
                            }
                          >
                            Skip
                          </button>
                        </>
                      ) : (
                        <span className="w-24 shrink-0 text-right text-fg-dim">
                          {p.state === "done" ? "created" : "skipped"}
                        </span>
                      )}
                    </div>
                  ))}
                  <div className="pt-2">
                    <button
                      type="button"
                      className={btnPrimary}
                      disabled={busy || pending.length === 0}
                      onClick={() => void acceptRows(pending)}
                    >
                      Accept all ({pending.length})
                    </button>
                  </div>
                </div>
              )}
              {creating && <Spinner label="Creating blocks…" seconds={0} />}
              {created && <div className="text-xs text-ok">{created}</div>}
            </div>
          )}

          {tab === "review" && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <button type="button" className={btnPrimary} disabled={busy} onClick={() => void generateReview()}>
                  Generate review for {date}
                </button>
                <button type="button" className={btn} disabled={!review} onClick={() => void copy()}>
                  {copied ? "Copied" : "Copy markdown"}
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={!review || busy}
                  onClick={() => void pushToObsidian()}
                  title={
                    vaultName
                      ? `Write to Daily Notes/${date}.md in the "${vaultName}" vault (appends if the note exists)`
                      : "Set your Obsidian vault in Settings → General first"
                  }
                >
                  {pushing ? "Pushing…" : "Push to Obsidian"}
                </button>
              </div>
              {reviewing && <Spinner label="Reviewing…" seconds={reviewElapsed} />}
              {review && (
                <div className="rounded border border-line bg-surface-2 p-3">
                  <Markdown source={review} />
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="mt-3 whitespace-pre-wrap rounded border border-danger bg-surface-2 p-2 text-xs text-danger">
              {error}
            </div>
          )}
        </div>
        )}
      </div>
    </aside>
  );
}
