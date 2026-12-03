import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { api, errorMessage } from "../lib/api";
import { categoryColor } from "../lib/colors";
import type { AssistAction, ChatTurn, Goal } from "../lib/types";
import { durationLabel } from "../lib/time";

export interface AiPlanProps {
  date: string;
  goals: Goal[];
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
  /** Reports the draft and conversation so the panel can estimate the prompt size. */
  onContextChange?: (prompt: string, history: ChatTurn[]) => void;
}

type RowState = "pending" | "done" | "failed";

interface Row extends AssistAction {
  key: number;
  checked: boolean;
  state: RowState;
  error?: string;
}

interface Turn {
  id: number;
  role: "user" | "assistant";
  content: string;
  rows?: Row[];
  warnings?: string[];
}

const SUGGESTIONS = [
  "Plan the rest of my day around my active goals",
  "Add a goal to learn Rust, 4h a week, with 4 milestones",
  "Fill tomorrow morning with two deep work blocks and a reading block",
  "What should I focus on this week?",
];

let seq = 0;
const next = () => ++seq;

function shortDate(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function AiPlan({ date, goals, onChanged, onError, onContextChange }: AiPlanProps): JSX.Element {
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    onContextChange?.(
      input,
      turns.map((t) => ({ role: t.role, content: t.content })),
    );
  }, [input, turns, onContextChange]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy]);

  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const t0 = Date.now();
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => window.clearInterval(id);
  }, [busy]);

  const goalsById = new Map(goals.map((g) => [g.id, g]));

  async function send(text: string) {
    const prompt = text.trim();
    if (!prompt || busy) return;
    const history: ChatTurn[] = turns.map((t) => ({ role: t.role, content: t.content }));
    setTurns((ts) => [...ts, { id: next(), role: "user", content: prompt }]);
    setInput("");
    setBusy(true);
    try {
      const res = await api.aiAssist(prompt, date, history);
      setTurns((ts) => [
        ...ts,
        {
          id: next(),
          role: "assistant",
          content: res.message || (res.actions.length ? "Here's what I'd add:" : "No changes proposed."),
          rows: res.actions.map((a) => ({ ...a, key: next(), checked: true, state: "pending" as RowState })),
          warnings: res.warnings,
        },
      ]);
    } catch (e) {
      const msg = errorMessage(e);
      setTurns((ts) => [...ts, { id: next(), role: "assistant", content: `Request failed: ${msg}` }]);
      onError(msg);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function updateRow(turnId: number, key: number, patch: Partial<Row>) {
    setTurns((ts) =>
      ts.map((t) => (t.id === turnId ? { ...t, rows: t.rows?.map((r) => (r.key === key ? { ...r, ...patch } : r)) } : t)),
    );
  }

  /** Applies checked rows in order, mapping create_goal refs to the new ids. */
  async function apply(turn: Turn) {
    const rows = (turn.rows ?? []).filter((r) => r.checked && r.state === "pending");
    if (!rows.length) return;
    setApplying(turn.id);
    const refs = new Map<string, string>();
    const resolveGoal = (g: string | null): { id: string | null; missing: boolean } => {
      if (!g) return { id: null, missing: false };
      if (goalsById.has(g)) return { id: g, missing: false };
      const id = refs.get(g);
      return id ? { id, missing: false } : { id: null, missing: true };
    };
    let ok = 0;
    const orderBase = Math.floor(Date.now() / 1000);
    for (const r of rows) {
      try {
        if (r.kind === "create_goal") {
          const g = await api.createGoal({
            title: r.title,
            category: r.category ?? "general",
            target_weekly_hours: r.target_weekly_hours ?? 0,
          });
          if (r.ref) refs.set(r.ref, g.id);
        } else if (r.kind === "create_milestone") {
          const { id, missing } = resolveGoal(r.goal);
          if (!id || missing) throw new Error("its goal was not created (unchecked or failed)");
          // After any existing milestones (those use small 0..n orders), in proposal order.
          await api.createMilestone({ goal_id: id, title: r.title, sort_order: orderBase + ok });
        } else {
          const { id } = resolveGoal(r.goal);
          await api.createBlock({
            date: r.date!,
            start_time: r.start_time!,
            end_time: r.end_time!,
            task_name: r.title,
            goal_id: id,
          });
        }
        ok++;
        updateRow(turn.id, r.key, { state: "done" });
      } catch (e) {
        updateRow(turn.id, r.key, { state: "failed", error: errorMessage(e) });
      }
    }
    if (ok) {
      try {
        await onChanged();
      } catch (e) {
        onError(errorMessage(e));
      }
    }
    setApplying(null);
  }

  function goalLabel(g: string | null, rows: Row[]): { text: string; category: string | null } | null {
    if (!g) return null;
    const existing = goalsById.get(g);
    if (existing) return { text: existing.title, category: existing.category };
    const created = rows.find((r) => r.kind === "create_goal" && r.ref === g);
    return created ? { text: `${created.title} (new)`, category: created.category } : { text: g, category: null };
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {turns.length === 0 && !busy && (
          <div className="space-y-3">
            <p className="text-[13px] leading-relaxed text-zinc-400">
              Ask in plain language. Claude sees your goals, open milestones and the next 7 days of schedule, and
              proposes goals, milestones and time blocks. Nothing changes until you apply what you keep.
            </p>
            <div className="flex flex-col gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => void send(s)}
                  className="rounded border border-zinc-800 px-3 py-2 text-left text-[13px] text-zinc-400 transition-all duration-150 ease-out hover:border-zinc-600 hover:text-zinc-200"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((t) =>
          t.role === "user" ? (
            <div key={t.id} className="flex justify-end">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-zinc-800 px-3 py-2 text-[13px] text-zinc-200">
                {t.content}
              </div>
            </div>
          ) : (
            <div key={t.id} className="space-y-2">
              <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-300">{t.content}</div>
              {t.rows && t.rows.length > 0 && (
                <div className="rounded-lg border border-zinc-800">
                  <ul className="divide-y divide-zinc-800/70">
                    {t.rows.map((r) => {
                      const goal = goalLabel(r.goal, t.rows!);
                      const color = categoryColor(r.kind === "create_goal" ? r.category : goal?.category);
                      return (
                        <li key={r.key} className={`flex items-start gap-2.5 px-3 py-2 ${r.state === "done" ? "opacity-50" : ""}`}>
                          <input
                            type="checkbox"
                            className="mt-1 accent-cyan-500"
                            checked={r.checked}
                            disabled={r.state !== "pending" || applying !== null}
                            onChange={(e) => updateRow(t.id, r.key, { checked: e.target.checked })}
                          />
                          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2">
                              <span className="shrink-0 text-[11px] uppercase tracking-widest text-zinc-500">
                                {r.kind === "create_goal" ? "Goal" : r.kind === "create_milestone" ? "Milestone" : "Block"}
                              </span>
                              <span className="truncate text-[14px] font-medium text-zinc-300">{r.title}</span>
                            </div>
                            <div className="text-[12px] text-zinc-500">
                              {r.kind === "create_goal" && (
                                <>
                                  {r.category ?? "general"} · {r.target_weekly_hours ?? 0}h/wk
                                </>
                              )}
                              {r.kind === "create_milestone" && goal && <>→ {goal.text}</>}
                              {r.kind === "create_block" && (
                                <>
                                  {r.date === date ? "" : `${shortDate(r.date!)} · `}
                                  {r.start_time}–{r.end_time} · {durationLabel(r.start_time!, r.end_time!)}
                                  {goal && <> · {goal.text}</>}
                                </>
                              )}
                            </div>
                            {r.state === "failed" && <div className="text-[12px] text-red-400">Failed: {r.error}</div>}
                          </div>
                          {r.state === "done" && <span className="text-[12px] text-emerald-400">✓ added</span>}
                        </li>
                      );
                    })}
                  </ul>
                  {t.rows.some((r) => r.state === "pending") && (
                    <div className="flex items-center gap-2 border-t border-zinc-800 px-3 py-2">
                      <button
                        disabled={applying !== null || !t.rows.some((r) => r.checked && r.state === "pending")}
                        onClick={() => void apply(t)}
                        className="rounded bg-cyan-600 px-3 py-1 text-[13px] font-semibold text-zinc-950 transition-all duration-150 ease-out hover:bg-cyan-500 disabled:opacity-40"
                      >
                        {applying === t.id
                          ? "Applying…"
                          : `Apply ${t.rows.filter((r) => r.checked && r.state === "pending").length} selected`}
                      </button>
                      <button
                        disabled={applying !== null}
                        onClick={() =>
                          setTurns((ts) =>
                            ts.map((x) =>
                              x.id === t.id
                                ? { ...x, rows: x.rows?.map((r) => (r.state === "pending" ? { ...r, checked: !x.rows!.every((y) => y.state !== "pending" || y.checked) } : r)) }
                                : x,
                            ),
                          )
                        }
                        className="text-[12px] text-zinc-500 transition-all duration-150 ease-out hover:text-zinc-300"
                      >
                        Toggle all
                      </button>
                    </div>
                  )}
                </div>
              )}
              {t.warnings && t.warnings.length > 0 && (
                <ul className="space-y-0.5 text-[12px] text-amber-400/70">
                  {t.warnings.map((w, i) => (
                    <li key={i}>⚠ {w}</li>
                  ))}
                </ul>
              )}
            </div>
          ),
        )}

        {busy && (
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-zinc-700 border-t-cyan-500" />
            Thinking… {elapsed > 0 ? `${elapsed}s` : ""}
          </div>
        )}
      </div>

      <div className="border-t border-zinc-800 p-3">
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
            placeholder="e.g. Add a goal to ship the API docs by Friday and block time for it this week"
            className="max-h-40 min-h-[2.5rem] flex-1 resize-y rounded px-3 py-2 text-[13px] text-zinc-200 placeholder:text-zinc-600"
          />
          <button
            disabled={busy || !input.trim()}
            onClick={() => void send(input)}
            className="rounded bg-cyan-600 px-3 py-2 text-[13px] font-semibold text-zinc-950 transition-all duration-150 ease-out hover:bg-cyan-500 disabled:opacity-40"
          >
            Send
          </button>
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-zinc-600">
          <span>Enter to send · Shift+Enter for a new line</span>
          {turns.length > 0 && (
            <button
              onClick={() => setTurns([])}
              disabled={busy}
              className="transition-all duration-150 ease-out hover:text-zinc-400"
            >
              New conversation
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
