import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { api, errorMessage } from "../lib/api";
import { setMilestoneDrag } from "../lib/dnd";
import { categoryColor } from "../lib/colors";
import type { Goal, GoalStatus, Milestone } from "../lib/types";
import { ResizeHandle } from "./ResizeHandle";

export interface GoalDrawerProps {
  open: boolean;
  /** Width in px (resizable from the left edge). */
  width: number;
  onResize: (width: number) => void;
  onResetWidth: () => void;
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
  active: "text-emerald-400",
  paused: "text-amber-400",
  completed: "text-cyan-400",
  archived: "text-zinc-500",
};

const inputCls = "rounded px-1.5 py-1 text-[13px] text-zinc-200 min-w-0";
const btnCls =
  "rounded px-2 py-1 text-[13px] text-zinc-400 hover:text-zinc-200 transition-all duration-150 ease-out disabled:opacity-40";

export function GoalDrawer(props: GoalDrawerProps): JSX.Element {
  const { open, onClose, goals, milestones, unscheduledIds, onChanged, onError, onDecompose, width, onResize, onResetWidth } = props;
  const [filter, setFilter] = useState<Filter>("active");
  const [expanded, setExpanded] = useState<string | null>(null);

  // add goal form
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] = useState("general");
  const [newHours, setNewHours] = useState("5");
  const [formOpen, setFormOpen] = useState(false);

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

  function formKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      setFormOpen(false);
    }
  }

  return (
    <aside
      aria-hidden={!open}
      className={`absolute top-0 right-0 bottom-0 z-40 max-w-full flex flex-col bg-surface-1 border-l border-zinc-800 transition-transform duration-200 ${
        open ? "translate-x-0" : "translate-x-full"
      }`}
      style={{ width }}
    >
      {open && (
        <ResizeHandle
          axis="x"
          direction={-1}
          size={width}
          onResize={onResize}
          onReset={onResetWidth}
          label="Resize goals panel"
          className="absolute inset-y-0 -left-[3px]"
        />
      )}
      <header className="flex items-center gap-2 px-3 py-2 border-b border-zinc-800">
        <h2 className="text-[1.125rem] font-semibold text-zinc-200 flex-1">Goals</h2>
        <div className="flex rounded overflow-hidden bg-zinc-800/50">
          {(["active", "completed", "all"] as Filter[]).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-2 py-0.5 text-xs capitalize transition-all duration-150 ease-out ${
                filter === f ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {f}
            </button>
          ))}
        </div>
        <button onClick={onClose} aria-label="Close" className="text-zinc-500 hover:text-zinc-200 text-lg leading-none px-1 transition-all duration-150 ease-out">
          ×
        </button>
      </header>

      <div className="border-b border-zinc-800 px-3 py-2">
        {!formOpen && (
          <button
            onClick={() => setFormOpen(true)}
            className="text-[13px] text-zinc-400 hover:text-zinc-200 transition-all duration-150 ease-out"
          >
            + New Goal
          </button>
        )}
        <div
          className={`grid transition-all duration-150 ease-out ${
            formOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
          }`}
        >
          <div className="overflow-hidden">
            <div className="flex flex-col gap-1.5 p-px">
              <div className="flex gap-1.5">
                <input
                  className={`${inputCls} flex-1`}
                  placeholder="New goal title"
                  value={newTitle}
                  tabIndex={formOpen ? 0 : -1}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => {
                    formKeyDown(e);
                    if (e.key === "Enter") void addGoal();
                  }}
                />
                <button className={btnCls} onClick={() => void addGoal()} disabled={!newTitle.trim()} tabIndex={formOpen ? 0 : -1}>
                  Add Goal
                </button>
              </div>
              <div className="flex gap-1.5 items-center">
                <input
                  className={`${inputCls} flex-1`}
                  list="goal-categories"
                  placeholder="category"
                  value={newCategory}
                  tabIndex={formOpen ? 0 : -1}
                  onChange={(e) => setNewCategory(e.target.value)}
                  onKeyDown={formKeyDown}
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
                  tabIndex={formOpen ? 0 : -1}
                  onChange={(e) => setNewHours(e.target.value)}
                  onKeyDown={formKeyDown}
                  title="Target weekly hours"
                />
                <span className="text-xs text-zinc-500">h/wk</span>
                <button className={btnCls} onClick={() => setFormOpen(false)} tabIndex={formOpen ? 0 : -1}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {groups.length === 0 && <p className="p-4 text-xs text-zinc-500">No goals here.</p>}
        {groups.map(([cat, list]) => (
          <section key={cat}>
            <div className="sticky top-0 z-10 flex items-center gap-2 px-3 pt-3 pb-1 bg-surface-1 text-[11px] uppercase tracking-widest text-zinc-500">
              <span>{cat}</span>
              <span className="rounded-full bg-zinc-800 px-1.5 text-[11px] leading-4 tracking-normal text-zinc-500">
                {list.length}
              </span>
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
  const color = categoryColor(goal.category);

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
    <div>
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
        className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-zinc-800/40 transition-all duration-150 ease-out"
      >
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
        <span
          className={`flex-1 truncate text-[14px] font-medium ${
            goal.status === "completed" || goal.status === "archived" ? "text-zinc-500" : "text-zinc-300"
          }`}
        >
          {goal.title}
        </span>
        <span className={`text-xs rounded bg-zinc-800 px-1.5 ${statusClass[goal.status]}`}>{goal.status}</span>
        <span className="text-xs text-zinc-500 text-right">{goal.target_weekly_hours}h</span>
        <span className="text-xs text-zinc-500 text-right">
          {done}/{milestones.length}
        </span>
      </div>

      {expanded && (
        <div className="pl-[19px] pr-3 pb-3 pt-1 flex flex-col gap-2">
          <ul className="flex flex-col gap-0.5 border-l border-zinc-700">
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
                  className={`group relative flex items-center gap-1.5 pl-3 pr-1 py-0.5 rounded hover:bg-zinc-800/40 transition-all duration-150 ease-out ${
                    draggable ? "cursor-grab" : ""
                  }`}
                >
                  <span aria-hidden className="absolute left-0 top-1/2 w-2.5 border-t border-zinc-700" />
                  <span className={`text-xs w-3 ${draggable ? "text-zinc-500" : "text-transparent"}`} title={draggable ? "Drag onto the timeline" : undefined}>
                    ⠿
                  </span>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={m.completed}
                    aria-label={m.completed ? "Mark milestone incomplete" : "Mark milestone complete"}
                    onClick={() => void run(() => api.updateMilestone(m.id, { completed: !m.completed }))}
                    className="h-3.5 w-3.5 shrink-0 rounded-full border border-zinc-600 transition-all duration-150 ease-out hover:border-zinc-400 focus-visible:ring-1 focus-visible:ring-cyan-500/50 outline-none"
                    style={m.completed ? { background: color, borderColor: color } : undefined}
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
                      className={`flex-1 text-[14px] font-medium truncate ${m.completed ? "line-through text-zinc-600" : "text-zinc-300"}`}
                      title="Double-click to rename"
                      onDoubleClick={() => {
                        setEditingMs(m.id);
                        setEditMsText(m.title);
                      }}
                    >
                      {m.title}
                    </span>
                  )}
                  {draggable && editingMs !== m.id && <span className="text-xs text-zinc-500 italic">unscheduled</span>}
                  <button
                    onClick={() => void run(() => api.deleteMilestone(m.id))}
                    aria-label="Delete milestone"
                    className="text-zinc-600 hover:text-red-400 px-1 leading-none transition-all duration-150 ease-out"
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

          <div className="border-t border-zinc-800 pt-2 flex flex-col gap-1.5">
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
              <span className="text-xs text-zinc-500">h/wk</span>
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
              <button
                className="text-zinc-400 border border-zinc-700 rounded px-2 py-1 text-xs hover:text-zinc-200 transition-all duration-150 ease-out"
                onClick={() => onDecompose(goal)}
              >
                ✦ Decompose with AI
              </button>
            </div>
            <div className="pt-1">
              <button
                className={`text-xs transition-all duration-150 ease-out ${
                  confirmDel ? "text-red-400" : "text-red-400/50 hover:text-red-400"
                }`}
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
