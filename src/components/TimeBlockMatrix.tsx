import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX, PointerEvent as ReactPointerEvent } from "react";
import { api, errorMessage } from "../lib/api";
import { categoryColor, withAlpha } from "../lib/colors";
import { isMilestoneDrag, readMilestoneDrag } from "../lib/dnd";
import { PX_PER_MIN, SLOT_COUNT, SLOT_PX, TOTAL_PX, clamp, layoutColumns, slotStart, yOf } from "../lib/grid";
import {
  DAY_END_MIN,
  DAY_START_MIN,
  SLOT_MIN,
  SNAP_MIN,
  addDays,
  durationLabel,
  isoDate,
  nowMinutes,
  snap,
  toHHMM,
  toMinutes,
  weekRangeLabel,
} from "../lib/time";
import type { BlockLink, Goal, ScheduleBlock } from "../lib/types";
import { BlockEditor } from "./BlockEditor";
import { LinkChips } from "./LinkChips";
import { WeekView } from "./WeekView";

export type MatrixView = "day" | "week";

export interface TimeBlockMatrixProps {
  date: string;
  blocks: ScheduleBlock[];
  links: BlockLink[];
  goals: Goal[];
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
  view: MatrixView;
  onViewChange: (view: MatrixView) => void;
  /** Change the selected date (week navigation). */
  onDateChange: (date: string) => void;
  /** Week view → day view for `date`, scrolling to `blockId` if given. */
  onOpenDay: (date: string, blockId?: string) => void;
  /** Day view scrolls to (and briefly highlights) this block once it is loaded. */
  focusBlockId?: string | null;
  onFocusHandled?: () => void;
}

const POPOVER_W = 320;
/** Hold this long (or move a few px) on a card body to start moving it. */
const LONG_PRESS_MS = 200;
const DRAG_SLOP_PX = 4;

interface Preview {
  id: string;
  start: number;
  end: number;
}

export function TimeBlockMatrix(props: TimeBlockMatrixProps): JSX.Element {
  const { date, view, onViewChange, onDateChange, goals, onError } = props;
  const isToday = date === isoDate();
  const segBtn = (v: MatrixView, label: string) => (
    <button
      type="button"
      onClick={() => onViewChange(v)}
      aria-pressed={view === v}
      className={`px-2.5 py-0.5 text-[12px] transition-colors duration-150 ${
        view === v ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-3">
        <div className="flex overflow-hidden rounded-lg border border-zinc-700" role="group" aria-label="Schedule view">
          {segBtn("day", "Day")}
          {segBtn("week", "Week")}
        </div>
        {view === "week" && (
          <>
            <button
              type="button"
              title="Previous week"
              onClick={() => onDateChange(addDays(date, -7))}
              className="rounded px-2 py-0.5 text-[13px] text-zinc-400 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-200"
            >
              ‹
            </button>
            <button
              type="button"
              title="Next week"
              onClick={() => onDateChange(addDays(date, 7))}
              className="rounded px-2 py-0.5 text-[13px] text-zinc-400 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-200"
            >
              ›
            </button>
            <button
              type="button"
              disabled={isToday}
              onClick={() => onDateChange(isoDate())}
              className="rounded px-1.5 py-0.5 text-[12px] text-cyan-400 transition-colors duration-150 hover:bg-zinc-800 disabled:text-zinc-600 disabled:hover:bg-transparent"
            >
              Today
            </button>
            <span className="ml-1 text-[13px] text-zinc-300">{weekRangeLabel(date)}</span>
          </>
        )}
        <span className="ml-auto text-[12px] text-zinc-600">
          {view === "week" ? "Click a day or block to open it" : "Drag a block to move it · edges resize"}
        </span>
      </div>
      {view === "week" ? (
        <WeekView
          date={date}
          goals={goals}
          onError={onError}
          onOpenDay={props.onOpenDay}
        />
      ) : (
        <DayGrid {...props} />
      )}
    </div>
  );
}

function DayGrid({
  date,
  blocks,
  links,
  goals,
  onChanged,
  onError,
  focusBlockId,
  onFocusHandled,
}: TimeBlockMatrixProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const closedAt = useRef(0);
  const previewRef = useRef<Preview | null>(null);
  const ghostRef = useRef<Preview | null>(null);
  /** A move just ended on this card; swallow the click that follows the pointerup. */
  const suppressClick = useRef<{ id: string; until: number } | null>(null);

  const [now, setNow] = useState(() => nowMinutes());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ghost, setGhost] = useState<Preview | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [gridW, setGridW] = useState(600);

  const isToday = date === isoDate();

  // now line
  useEffect(() => {
    const t = setInterval(() => setNow(nowMinutes()), 60_000);
    return () => clearInterval(t);
  }, []);

  // initial scroll
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = isToday ? nowMinutes() : DAY_START_MIN + 60;
    el.scrollTop = Math.max(0, yOf(clamp(target, DAY_START_MIN, DAY_END_MIN)) - el.clientHeight / 3);
  }, [date, isToday]);

  // scroll to a block opened from the week view (runs after the initial scroll, and again once blocks load)
  useLayoutEffect(() => {
    if (!focusBlockId) return;
    const b = blocks.find((x) => x.id === focusBlockId);
    const el = scrollRef.current;
    if (!b || !el) return;
    el.scrollTop = Math.max(0, yOf(toMinutes(b.start_time)) - el.clientHeight / 3);
    setFlashId(b.id);
    onFocusHandled?.();
  }, [focusBlockId, blocks, onFocusHandled]);

  useEffect(() => {
    if (!flashId) return;
    const t = window.setTimeout(() => setFlashId(null), 1500);
    return () => window.clearTimeout(t);
  }, [flashId]);

  // grid width for popover placement
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    setGridW(el.clientWidth);
    const ro = new ResizeObserver(() => setGridW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // close editor on Escape / outside pointerdown
  useEffect(() => {
    if (!editingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEditingId(null);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (popRef.current?.contains(t)) return;
      if (t instanceof Element && t.closest("[data-block-card]")) return;
      closedAt.current = Date.now();
      setEditingId(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [editingId]);

  useEffect(() => {
    popRef.current?.scrollIntoView({ block: "nearest" });
  }, [editingId]);

  // reset transient state when switching days
  useEffect(() => {
    setEditingId(null);
    setPreview(null);
    previewRef.current = null;
  }, [date]);

  const linksByBlock = useMemo(() => {
    const m = new Map<string, BlockLink[]>();
    for (const l of links) {
      const arr = m.get(l.block_id);
      if (arr) arr.push(l);
      else m.set(l.block_id, [l]);
    }
    return m;
  }, [links]);

  const goalsById = useMemo(() => new Map(goals.map((g) => [g.id, g])), [goals]);

  const times = (b: ScheduleBlock) =>
    preview && preview.id === b.id
      ? { s: preview.start, e: preview.end }
      : { s: toMinutes(b.start_time), e: toMinutes(b.end_time) };

  const placements = useMemo(
    () => layoutColumns(blocks.map((b) => ({ id: b.id, ...times(b) }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blocks, preview],
  );

  const mutate = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      await fn();
      await onChanged();
      return true;
    } catch (e) {
      onError(errorMessage(e));
      return false;
    }
  };

  const createAtSlot = async (i: number) => {
    if (Date.now() - closedAt.current < 400) return; // click only dismissed an open editor
    if (editingId) {
      setEditingId(null);
      return;
    }
    const s = slotStart(i);
    const e = Math.min(s + SLOT_MIN, DAY_END_MIN);
    try {
      const b = await api.createBlock({ date, start_time: toHHMM(s), end_time: toHHMM(e), task_name: "New block" });
      await onChanged();
      setEditingId(b.id);
    } catch (err) {
      onError(errorMessage(err));
    }
  };

  const dropAtSlot = async (e: React.DragEvent, i: number) => {
    setDropSlot(null);
    if (!isMilestoneDrag(e)) return;
    e.preventDefault();
    const p = readMilestoneDrag(e);
    if (!p) return;
    const s = slotStart(i);
    await mutate(() =>
      api.createBlock({
        date,
        start_time: toHHMM(s),
        end_time: toHHMM(Math.min(s + 60, DAY_END_MIN)),
        goal_id: p.goal_id,
        milestone_id: p.milestone_id,
        task_name: p.title,
      }),
    );
  };

  // ---- resize ----
  const startResize = (e: ReactPointerEvent<HTMLDivElement>, b: ScheduleBlock, edge: "top" | "bottom") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const os = toMinutes(b.start_time);
    const oe = toMinutes(b.end_time);
    const init: Preview = { id: b.id, start: os, end: oe };
    previewRef.current = init;

    const compute = (clientY: number): Preview => {
      const delta = (clientY - y0) / PX_PER_MIN;
      if (edge === "top") {
        return { id: b.id, start: clamp(snap(os + delta), DAY_START_MIN, oe - SNAP_MIN), end: oe };
      }
      return { id: b.id, start: os, end: clamp(snap(oe + delta), os + SNAP_MIN, DAY_END_MIN) };
    };
    const move = (ev: PointerEvent) => {
      const p = compute(ev.clientY);
      const cur = previewRef.current;
      if (cur && cur.start === p.start && cur.end === p.end) return;
      previewRef.current = p;
      setPreview(p);
    };
    const finish = async (ev: PointerEvent, commit: boolean) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId);
      const p = previewRef.current;
      previewRef.current = null;
      if (commit && p && (p.start !== os || p.end !== oe)) {
        await mutate(() => api.updateBlock(b.id, { start_time: toHHMM(p.start), end_time: toHHMM(p.end) }));
      }
      setPreview(null);
    };
    const up = (ev: PointerEvent) => void finish(ev, true);
    const cancel = (ev: PointerEvent) => void finish(ev, false);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
  };

  // ---- move (body drag) ----
  // pointerdown on the card body arms a move. It starts after LONG_PRESS_MS or
  // once the pointer travels DRAG_SLOP_PX; releasing before either is a plain
  // click (opens the editor). Edge handles stop propagation, so resize is unaffected.
  const startMove = (e: ReactPointerEvent<HTMLDivElement>, b: ScheduleBlock) => {
    if (e.button !== 0 || previewRef.current || ghostRef.current) return;
    if ((e.target as Element).closest("button, a, input, select, textarea")) return;
    const pid = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const os = toMinutes(b.start_time);
    const oe = toMinutes(b.end_time);
    const dur = oe - os;
    let active = false;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;

    const activate = () => {
      if (active) return;
      active = true;
      const g: Preview = { id: b.id, start: os, end: oe };
      ghostRef.current = g;
      setGhost(g);
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";
    };
    const timer = window.setTimeout(activate, LONG_PRESS_MS);

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_SLOP_PX) return;
        window.clearTimeout(timer);
        activate();
      }
      const start = clamp(snap(os + (ev.clientY - y0) / PX_PER_MIN), DAY_START_MIN, Math.max(DAY_START_MIN, DAY_END_MIN - dur));
      if (ghostRef.current?.start === start) return;
      const g: Preview = { id: b.id, start, end: start + dur };
      ghostRef.current = g;
      setGhost(g);
    };
    const finish = async (ev: PointerEvent, commit: boolean) => {
      if (ev.pointerId !== pid) return;
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (!active) return; // a click: the card's onClick opens the editor
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      const g = ghostRef.current;
      if (g && g.start !== os) {
        suppressClick.current = { id: b.id, until: Date.now() + 400 };
        if (commit) {
          await mutate(() => api.updateBlock(b.id, { start_time: toHHMM(g.start), end_time: toHHMM(g.end) }));
        }
      }
      ghostRef.current = null;
      setGhost(null);
    };
    const up = (ev: PointerEvent) => void finish(ev, true);
    const cancel = (ev: PointerEvent) => void finish(ev, false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  // Esc while moving: snap the ghost back (the release then commits nothing).
  useEffect(() => {
    if (!ghost) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !ghostRef.current) return;
      const b = blocks.find((x) => x.id === ghostRef.current?.id);
      if (!b) return;
      const g = { id: b.id, start: toMinutes(b.start_time), end: toMinutes(b.end_time) };
      ghostRef.current = g;
      setGhost(g);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ghost, blocks]);

  const editing = editingId ? blocks.find((b) => b.id === editingId) ?? null : null;

  const popoverStyle = (b: ScheduleBlock) => {
    const p = placements.get(b.id) ?? { col: 0, cols: 1 };
    const { s } = times(b);
    const colW = gridW / p.cols;
    const left = p.col * colW;
    const right = left + colW;
    let x: number;
    if (right + 8 + POPOVER_W <= gridW) x = right + 8;
    else if (left - 8 - POPOVER_W >= 0) x = left - 8 - POPOVER_W;
    else x = Math.max(0, gridW - POPOVER_W);
    return { position: "absolute" as const, left: x, top: clamp(yOf(s), 0, Math.max(0, TOTAL_PX - 430)) };
  };

  return (
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-surface-0 text-fg">
      <div className="relative flex" style={{ height: TOTAL_PX }}>
        {/* gutter */}
        <div className="relative w-10 shrink-0">
          {Array.from({ length: SLOT_COUNT }, (_, i) => {
            const m = slotStart(i);
            if (m % 60 !== 0) return null;
            return (
              <div
                key={i}
                className="absolute right-1 -translate-y-1/2 text-[12px] leading-none text-zinc-600"
                style={{ top: i * SLOT_PX === 0 ? 7 : i * SLOT_PX }}
              >
                {toHHMM(m)}
              </div>
            );
          })}
        </div>

        {/* grid */}
        <div ref={gridRef} className="relative min-w-0 flex-1">
          {Array.from({ length: SLOT_COUNT }, (_, i) => {
            const hourLine = slotStart(i) % 60 === 0;
            return (
              <div
                key={i}
                title={`Add block at ${toHHMM(slotStart(i))}`}
                className={`group absolute inset-x-0 flex cursor-pointer items-center justify-center border-t transition-all duration-150 ease-out ${
                  hourLine ? "border-zinc-700" : "border-zinc-800/50"
                } ${dropSlot === i ? "bg-accent/25" : "hover:bg-zinc-800/30"}`}
                style={{ top: i * SLOT_PX, height: SLOT_PX }}
                onClick={() => void createAtSlot(i)}
                onDragOver={(e) => {
                  if (!isMilestoneDrag(e)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  if (dropSlot !== i) setDropSlot(i);
                }}
                onDragLeave={() => setDropSlot((cur) => (cur === i ? null : cur))}
                onDrop={(e) => void dropAtSlot(e, i)}
              >
                <span className="pointer-events-none text-[14px] leading-none text-zinc-500 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                  +
                </span>
              </div>
            );
          })}

          {/* now line */}
          {isToday && now >= DAY_START_MIN && now <= DAY_END_MIN && (
            <div
              className="pointer-events-none absolute inset-x-0 z-20 h-0.5 -translate-y-px bg-cyan-500"
              style={{ top: yOf(now) }}
            >
              <span className="absolute -left-1 -top-[3px] h-2 w-2 rounded-full bg-cyan-500" />
            </div>
          )}

          {/* blocks */}
          <div className="pointer-events-none absolute inset-0">
            {blocks.map((b) => {
              const { s, e } = times(b);
              const pl = placements.get(b.id) ?? { col: 0, cols: 1 };
              const color = categoryColor(b.goal_id ? goalsById.get(b.goal_id)?.category : null);
              const h = Math.max(12, (e - s) * PX_PER_MIN - 1);
              const compact = h < 52;
              const bl = linksByBlock.get(b.id) ?? [];
              const goal = b.goal_id ? goalsById.get(b.goal_id) : undefined;
              const startHM = toHHMM(s);
              const endHM = toHHMM(e);
              const dragging = preview?.id === b.id;
              const moving = ghost?.id === b.id;
              return (
                <div
                  key={b.id}
                  data-block-card
                  onPointerDown={(ev) => startMove(ev, b)}
                  onClick={() => {
                    const sc = suppressClick.current;
                    if (sc && sc.id === b.id && Date.now() < sc.until) {
                      suppressClick.current = null;
                      return;
                    }
                    setEditingId((cur) => (cur === b.id ? null : b.id));
                  }}
                  className={`pointer-events-auto absolute cursor-pointer select-none overflow-hidden rounded-sm border-l-[3px] px-2 text-[12px] leading-5 transition-[opacity,box-shadow] duration-150 ease-out ${
                    flashId === b.id
                      ? "z-10 ring-2 ring-cyan-400"
                      : dragging || editingId === b.id
                        ? "z-10 ring-1 ring-cyan-500/50"
                        : "z-[5]"
                  } ${moving ? "opacity-40" : b.completed ? "opacity-60" : ""}`}
                  style={{
                    top: yOf(s),
                    height: h,
                    left: `calc(${(pl.col / pl.cols) * 100}% + 2px)`,
                    width: `calc(${100 / pl.cols}% - 4px)`,
                    borderLeftColor: color,
                    background: `linear-gradient(${withAlpha(color, 0.05)}, ${withAlpha(color, 0.05)}), rgb(24 24 27 / 0.8)`,
                  }}
                >
                  <div
                    className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-ns-resize touch-none"
                    onPointerDown={(ev) => startResize(ev, b, "top")}
                    onClick={(ev) => ev.stopPropagation()}
                  />
                  <div className="flex min-w-0 items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      title={b.completed ? "Mark incomplete" : "Mark complete"}
                      onPointerDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void mutate(() => api.updateBlock(b.id, { completed: !b.completed }));
                      }}
                      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border text-[9px] leading-none ${
                        b.completed
                          ? "border-ok bg-ok text-surface-0"
                          : "border-line-strong text-transparent hover:border-ok hover:text-ok"
                      }`}
                    >
                      ✓
                    </button>
                    <span className={`truncate text-[14px] font-medium ${b.completed ? "line-through text-zinc-500" : "text-zinc-300"}`}>
                      {b.task_name}
                    </span>
                    {b.template_id && (
                      <span title="Recurring block" className="shrink-0 text-[12px] leading-none text-zinc-500">
                        ↻
                      </span>
                    )}
                    {compact && bl.length > 0 && (
                      <div className="ml-auto min-w-0 shrink overflow-hidden">
                        <LinkChips links={bl} onError={onError} />
                      </div>
                    )}
                  </div>
                  {!compact && (
                    <>
                      <div className="truncate text-[12px] text-zinc-500">
                        {startHM}–{endHM} · {durationLabel(startHM, endHM)}
                      </div>
                      {goal && h >= 72 && <div className="truncate text-[12px] text-zinc-500">{goal.title}</div>}
                      {bl.length > 0 && (
                        <div className="mt-0.5">
                          <LinkChips links={bl} onError={onError} />
                        </div>
                      )}
                    </>
                  )}
                  <div
                    className="absolute inset-x-0 bottom-0 z-10 h-1.5 cursor-ns-resize touch-none"
                    onPointerDown={(ev) => startResize(ev, b, "bottom")}
                    onClick={(ev) => ev.stopPropagation()}
                  />
                </div>
              );
            })}

            {/* move ghost: where the block lands on release (snapped to the grid) */}
            {ghost &&
              (() => {
                const b = blocks.find((x) => x.id === ghost.id);
                if (!b) return null;
                const pl = placements.get(b.id) ?? { col: 0, cols: 1 };
                const color = categoryColor(b.goal_id ? goalsById.get(b.goal_id)?.category : null);
                const startHM = toHHMM(ghost.start);
                const endHM = toHHMM(ghost.end);
                return (
                  <div
                    className="pointer-events-none absolute z-30 overflow-hidden rounded-sm border border-l-[3px] border-dashed px-2 text-[12px] leading-5 shadow-lg shadow-black/40"
                    style={{
                      top: yOf(ghost.start),
                      height: Math.max(12, (ghost.end - ghost.start) * PX_PER_MIN - 1),
                      left: `calc(${(pl.col / pl.cols) * 100}% + 2px)`,
                      width: `calc(${100 / pl.cols}% - 4px)`,
                      borderColor: withAlpha(color, 0.7),
                      borderLeftColor: color,
                      borderLeftStyle: "solid",
                      background: `linear-gradient(${withAlpha(color, 0.18)}, ${withAlpha(color, 0.18)}), rgb(24 24 27 / 0.95)`,
                    }}
                  >
                    <div className="truncate pt-0.5 text-[14px] font-medium text-zinc-100">{b.task_name}</div>
                    <div className="truncate text-[12px] text-zinc-400">
                      {startHM}–{endHM}
                    </div>
                  </div>
                );
              })()}
          </div>

          {editing && (
            <BlockEditor
              key={editing.id}
              ref={popRef}
              block={editing}
              links={linksByBlock.get(editing.id) ?? []}
              goals={goals}
              style={popoverStyle(editing)}
              onClose={() => setEditingId(null)}
              onChanged={onChanged}
              onError={onError}
            />
          )}
        </div>
      </div>
    </div>
  );
}
