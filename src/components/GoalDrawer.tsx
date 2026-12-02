import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { api, errorMessage } from "../lib/api";
import { setMilestoneDrag } from "../lib/dnd";
import { goalColor } from "../lib/colors";
import type { Goal, GoalStatus, Milestone } from "../lib/types";

export interface GoalDrawerProps {
  open: boolean;
  onClose: () => void;
  goals: Goal[];
  milestones: Milestone[];
  unscheduledIds: Set<string>;
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
  onDecompose: (goal: Goal) => void;
}

type Filter = "active" | "completed" | "all";
const STATUSES: GoalStatus[] = ["active", "paused", "completed", "archived"];

const statusClass: Record<GoalStatus, string> = {
  active: "text-ok border-ok/40",
  paused: "text-warn border-warn/40",
  completed: "text-accent border-accent/40",
  archived: "text-fg-dim border-line",
};

const inputCls =
  "bg-surface-0 border border-line rounded px-1.5 py-1 text-xs text-fg placeholder:text-fg-dim focus:outline-none focus:border-accent min-w-0";
const btnCls =
  "border border-line rounded px-2 py-1 text-xs text-fg-muted hover:text-fg hover:border-line-strong bg-surface-2";

export function GoalDrawer(props: GoalDrawerProps): JSX.Element {
  const { open, onClose, goals, milestones, unscheduledIds, onChanged, onError, onDecompose } = props;
  const [filter, setFilter] = useState<Filter>("active");
  const [expanded, setExpanded] = useState<string | null>(null);

  // add goal form
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] = useState("general");
  const [newHours, setNewHours] = useState("5");

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      await onChanged();
      return true;
    } catch (e) {
      onError(errorMessage(e));
      return false;
    }
  }

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);

  const categories = useMemo(
    () => Array.from(new Set(goals.map((g) => g.category).filter(Boolean))).sort(),
    [goals],
  );

  const msByGoal = useMemo(() => {
    const m = new Map<string, Milestone[]>();
    for (const ms of milestones) {
      const arr = m.get(ms.goal_id);
      if (arr) arr.push(ms);
      else m.set(ms.goal_id, [ms]);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.sort_order - b.sort_order);
    return m;
  }, [milestones]);

  const groups = useMemo(() => {
    const visible = goals.filter((g) =>
      filter === "all" ? true : filter === "completed" ? g.status === "completed" : g.status === "active" || g.status === "paused",
    );
    const m = new Map<string, Goal[]>();
    for (const g of visible) {
      const c = g.category || "general";
      const arr = m.get(c);
      if (arr) arr.push(g);
      else m.set(c, [g]);
    }
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [goals, filter]);

  async function addGoal() {
    const title = newTitle.trim();
    if (!title) return;
    const hours = parseFloat(newHours);
    const ok = await run(() =>
      api.createGoal({
        title,
        category: newCategory.trim() || "general",
        target_weekly_hours: Number.isFinite(hours) && hours >= 0 ? hours : 0,
      }),
    );
    if (ok) setNewTitle("");
  }

  return (
    <aside
      aria-hidden={!open}
      className={`fixed top-0 right-0 bottom-0 z-40 w-[360px] max-w-full flex flex-col bg-surface-1 border-l border-line-strong shadow-2xl transition-transform duration-200 ${
        open ? "translate-x-0" : "translate-x-full"
      }`}
    >
      <header className="flex items-center gap-2 px-3 py-2 border-b border-line">
        <h2 className="text-sm font-semibold text-fg flex-1">Goals</h2>
        <div className="flex border border-line rounded overflow-hidden">
          {(["active", "completed", "all"] as Filter[]).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-2 py-0.5 text-xs capitalize ${
                filter === f ? "bg-accent text-surface-0" : "text-fg-muted hover:text-fg bg-surface-2"
              }`}
            >
              {f}
            </button>
          ))}
        </div>
        <button onClick={onClose} aria-label="Close" className="text-fg-muted hover:text-fg text-lg leading-none px-1">
          ×
        </button>
      </header>

      <div className="px-3 py-2 border-b border-line flex flex-col gap-1.5 bg-surface-0">
        <div className="flex gap-1.5">
          <input
            className={`${inputCls} flex-1`}
            placeholder="New goal title"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void addGoal()}
          />
          <button className={btnCls} onClick={() => void addGoal()} disabled={!newTitle.trim()}>
            Add Goal
          </button>
        </div>
        <div className="flex gap-1.5 items-center">
          <input
            className={`${inputCls} flex-1`}
            list="goal-categories"
            placeholder="category"
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
          />
          <datalist id="goal-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <input
            className={`${inputCls} w-16`}
            type="number"
            min={0}
            step={0.5}
            value={newHours}
            onChange={(e) => setNewHours(e.target.value)}
            title="Target weekly hours"
          />
          <span className="text-xs text-fg-dim">h/wk</span>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {groups.length === 0 && <p className="p-4 text-xs text-fg-dim">No goals here.</p>}
        {groups.map(([cat, list]) => (
          <section key={cat}>
            <div className="sticky top-0 z-10 flex items-center justify-between px-3 py-1 bg-surface-2 border-y border-line text-xs uppercase tracking-wide text-fg-muted">
              <span>{cat}</span>
              <span className="text-fg-dim">{list.length}</span>
            </div>
            {list.map((g) => (
              <GoalRow
                key={g.id}
                goal={g}
                milestones={msByGoal.get(g.id) ?? []}
                unscheduledIds={unscheduledIds}
                expanded={expanded === g.id}
                onToggle={() => setExpanded(expanded === g.id ? null : g.id)}
                run={run}
                onDecompose={onDecompose}
              />
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}

interface GoalRowProps {
  goal: Goal;
  milestones: Milestone[];
  unscheduledIds: Set<string>;
  expanded: boolean;
  onToggle: () => void;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
  onDecompose: (goal: Goal) => void;
}

function GoalRow({ goal, milestones, unscheduledIds, expanded, onToggle, run, onDecompose }: GoalRowProps) {
  const done = milestones.filter((m) => m.completed).length;
  const color = goalColor(goal.id);

  const [title, setTitle] = useState(goal.title);
  const [category, setCategory] = useState(goal.category);
  const [hours, setHours] = useState(String(goal.target_weekly_hours));
  const [newMs, setNewMs] = useState("");
  const [editingMs, setEditingMs] = useState<string | null>(null);
  const [editMsText, setEditMsText] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const confirmTimer = useRef<number | null>(null);

  useEffect(() => {
    setTitle(goal.title);
    setCategory(goal.category);
    setHours(String(goal.target_weekly_hours));
  }, [goal.title, goal.category, goal.target_weekly_hours]);

  useEffect(
    () => () => {
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    },
    [],
  );

  function saveGoalFields() {
    const patch: { title?: string; category?: string; target_weekly_hours?: number } = {};
    const t = title.trim();
    const c = category.trim() || "general";
    const h = parseFloat(hours);
    if (t && t !== goal.title) patch.title = t;
    if (c !== goal.category) patch.category = c;
    if (Number.isFinite(h) && h >= 0 && h !== goal.target_weekly_hours) patch.target_weekly_hours = h;
    if (Object.keys(patch).length) void run(() => api.updateGoal(goal.id, patch));
  }

  function clickDelete() {
    if (!confirmDel) {
      setConfirmDel(true);
      confirmTimer.current = window.setTimeout(() => setConfirmDel(false), 3000);
      return;
    }
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    setConfirmDel(false);
    void run(() => api.deleteGoal(goal.id));
  }

  async function addMilestone() {
    const t = newMs.trim();
    if (!t) return;
    const next = milestones.reduce((mx, m) => Math.max(mx, m.sort_order), -1) + 1;
    const ok = await run(() => api.createMilestone({ goal_id: goal.id, title: t, sort_order: next }));
    if (ok) setNewMs("");
  }

  function commitRename(m: Milestone) {
    const t = editMsText.trim();
    setEditingMs(null);
    if (t && t !== m.title) void run(() => api.updateMilestone(m.id, { title: t }));
  }

  return (
    <div className="border-b border-line">
      <div
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onToggle();
          }
        }}
        className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-surface-2"
      >
        <span className="text-fg-dim text-xs w-3">{expanded ? "▾" : "▸"}</span>
        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: color }} />
        <span className={`flex-1 truncate text-sm ${goal.status === "completed" || goal.status === "archived" ? "text-fg-dim" : "text-fg"}`}>
          {goal.title}
        </span>
        <span className={`text-[10px] border rounded px-1 ${statusClass[goal.status]}`}>{goal.status}</span>
        <span className="text-xs text-fg-dim w-8 text-right">{goal.target_weekly_hours}h</span>
        <span className="text-xs text-fg-muted w-8 text-right">
          {done}/{milestones.length}
        </span>
      </div>

      {expanded && (
        <div className="px-3 pb-3 pt-1 bg-surface-0 flex flex-col gap-2" style={{ borderLeft: `2px solid ${color}` }}>
          <ul className="flex flex-col gap-0.5">
            {milestones.map((m) => {
              const draggable = unscheduledIds.has(m.id);
              return (
                <li
                  key={m.id}
                  draggable={draggable && editingMs !== m.id}
                  onDragStart={
                    draggable
                      ? (e) => setMilestoneDrag(e, { milestone_id: m.id, goal_id: m.goal_id, title: m.title })
                      : undefined
                  }
                  className={`group flex items-center gap-1.5 px-1 py-0.5 rounded hover:bg-surface-2 ${
                    draggable ? "cursor-grab" : ""
                  }`}
                >
                  <span className={`text-xs w-3 ${draggable ? "text-fg-muted" : "text-transparent"}`} title={draggable ? "Drag onto the timeline" : undefined}>
                    ⠿
                  </span>
                  <input
                    type="checkbox"
                    checked={m.completed}
                    onChange={() => void run(() => api.updateMilestone(m.id, { completed: !m.completed }))}
                    className="accent-[#8aa4ff]"
                  />
                  {editingMs === m.id ? (
                    <input
                      autoFocus
                      className={`${inputCls} flex-1`}
                      value={editMsText}
                      onChange={(e) => setEditMsText(e.target.value)}
                      onBlur={() => commitRename(m)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename(m);
                        else if (e.key === "Escape") setEditingMs(null);
                      }}
                    />
                  ) : (
                    <span
                      className={`flex-1 text-xs truncate ${m.completed ? "line-through text-fg-dim" : "text-fg"}`}
                      title="Double-click to rename"
                      onDoubleClick={() => {
                        setEditingMs(m.id);
                        setEditMsText(m.title);
                      }}
                    >
                      {m.title}
                    </span>
                  )}
                  {draggable && editingMs !== m.id && <span className="text-[10px] text-fg-dim italic">unscheduled</span>}
                  <button
                    onClick={() => void run(() => api.deleteMilestone(m.id))}
                    aria-label="Delete milestone"
                    className="text-fg-dim hover:text-danger px-1 leading-none"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
          <input
            className={inputCls}
            placeholder="+ Add Milestone (Enter)"
            value={newMs}
            onChange={(e) => setNewMs(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void addMilestone()}
          />

          <div className="border-t border-line pt-2 flex flex-col gap-1.5">
            <div className="flex gap-1.5">
              <input
                className={`${inputCls} flex-1`}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={saveGoalFields}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                aria-label="Goal title"
              />
            </div>
            <div className="flex gap-1.5 items-center">
              <input
                className={`${inputCls} flex-1`}
                list="goal-categories"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                onBlur={saveGoalFields}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                aria-label="Category"
              />
              <input
                className={`${inputCls} w-16`}
                type="number"
                min={0}
                step={0.5}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
                onBlur={saveGoalFields}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                aria-label="Target weekly hours"
              />
              <span className="text-xs text-fg-dim">h/wk</span>
            </div>
            <div className="flex gap-1.5 items-center flex-wrap">
              <select
                className={inputCls}
                value={goal.status}
                onChange={(e) => void run(() => api.updateGoal(goal.id, { status: e.target.value as GoalStatus }))}
                aria-label="Status"
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <button className={`${btnCls} text-accent`} onClick={() => onDecompose(goal)}>
                ✦ Decompose with AI
              </button>
              <button
                className={`${btnCls} ml-auto ${confirmDel ? "text-danger border-danger" : ""}`}
                onClick={clickDelete}
              >
                {confirmDel ? "Confirm?" : "Delete goal"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
