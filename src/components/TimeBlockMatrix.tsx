import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { api, errorMessage } from "../lib/api";
import { categoryColor, withAlpha } from "../lib/colors";
import { isMilestoneDrag, readMilestoneDrag } from "../lib/dnd";
import { PX_PER_MIN, SLOT_COUNT, SLOT_PX, TOTAL_PX, clamp, layoutColumns, slotStart, yOf } from "../lib/grid";
import {
  DAY_END_MIN,
  DAY_MIN,
  DAY_START_MIN,
  DEFAULT_SCROLL_MIN,
  SNAP_MIN,
  addDays,
  blockMinutes,
  durationLabel,
  isOvernight,
  isoDate,
  nowMinutes,
  shortDateLabel,
  snap,
  toEndHHMM,
  toHHMM,
  toMinutes,
  weekRangeLabel,
} from "../lib/time";
import type { Notify } from "../lib/toast";
import type { BlockLink, Goal, ScheduleBlock } from "../lib/types";
import { lastEntryId, undoEntry } from "../lib/undo";
import { BlockEditor } from "./BlockEditor";
import { DatePicker } from "./DatePicker";
import { LinkChips } from "./LinkChips";
import { WeekView } from "./WeekView";

export type MatrixView = "day" | "week";

export interface TimeBlockMatrixProps {
  date: string;
  blocks: ScheduleBlock[];
  /** Yesterday's overnight blocks that run into `date` (drawn from 00:00). */
  carryover: ScheduleBlock[];
  links: BlockLink[];
  goals: Goal[];
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
  /** Toasts with actions (delete → Undo, duplicate → Open). */
  onNotify: Notify;
  view: MatrixView;
  onViewChange: (view: MatrixView) => void;
  /** Change the selected date (week navigation). */
  onDateChange: (date: string) => void;
  /** Week view → day view for `date`, scrolling to `blockId` if given. */
  onOpenDay: (date: string, blockId?: string) => void;
  /** Day view scrolls to (and briefly highlights) this block once it is loaded. */
  focusBlockId?: string | null;
  onFocusHandled?: () => void;
  /** Only blocks carrying at least one of these tags are shown (empty = all). */
  tagFilter: string[];
  onClearTagFilter: () => void;
}

/** The editor opens this far right of / below the point that opened it (so it never covers it)… */
const POP_OFFSET = 10;
/** …and keeps at least this far inside the window. */
const POP_MARGIN = 8;
/** Hold this long (or move a few px) on a card body to start moving it. */
const LONG_PRESS_MS = 200;
const DRAG_SLOP_PX = 4;
/** How long the delete toast offers "Undo". */
const DELETE_UNDO_MS = 3000;
const NEW_BLOCK_MIN = 30;

/** Viewport point (clientX / clientY) the block editor is anchored to. */
interface Anchor {
  x: number;
  y: number;
}

interface Preview {
  id: string;
  start: number;
  /** Visible end in grid minutes (may be 1440 = midnight). */
  end: number;
}

/** One block as drawn on this day. */
interface Seg {
  /** Layout key (a carried-over block and its own day never share a grid). */
  key: string;
  block: ScheduleBlock;
  /** Continuation of yesterday's overnight block. */
  carry: boolean;
  s: number;
  e: number;
  /** This day's part of an overnight block that continues after midnight. */
  continues: boolean;
}

function matchesTags(b: ScheduleBlock, filter: string[]): boolean {
  return filter.length === 0 || b.tags.some((t) => filter.includes(t));
}

export function TimeBlockMatrix(props: TimeBlockMatrixProps): JSX.Element {
  const { date, view, onViewChange, onDateChange, goals, onError, tagFilter, onClearTagFilter } = props;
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
        {tagFilter.length > 0 && (
          <span className="flex min-w-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 py-px pr-1 pl-2 text-[12px] text-zinc-300">
            <span className="text-zinc-500">tags</span>
            <span className="truncate">{tagFilter.map((t) => `#${t}`).join(" ")}</span>
            <button
              type="button"
              onClick={onClearTagFilter}
              title="Show all blocks"
              className="rounded px-1 text-zinc-500 transition-colors duration-150 hover:bg-zinc-700 hover:text-zinc-200"
            >
              ×
            </button>
          </span>
        )}
        <span className="ml-auto truncate text-[12px] text-zinc-600">
          {view === "week"
            ? "Click a day or block to open it"
            : "Drag to move · edges resize · right-click for more · ↑↓ Enter Space Del N"}
        </span>
      </div>
      {view === "week" ? (
        <WeekView date={date} goals={goals} onError={onError} onOpenDay={props.onOpenDay} tagFilter={tagFilter} />
      ) : (
        <DayGrid {...props} />
      )}
    </div>
  );
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

function DayGrid({
  date,
  blocks,
  carryover,
  links,
  goals,
  onChanged,
  onError,
  onNotify,
  onOpenDay,
  focusBlockId,
  onFocusHandled,
  tagFilter,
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
  /** Where the editor was opened from; null = anchor to the block card (keyboard). */
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [popPos, setPopPos] = useState<{ left: number; top: number } | null>(null);
  /** Resolved anchor point and flip direction of the open editor. */
  const popPoint = useRef<Anchor | null>(null);
  const popUp = useRef(false);
  const [recurringFor, setRecurringFor] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [menu, setMenu] = useState<{ block: ScheduleBlock; x: number; y: number } | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ghost, setGhost] = useState<Preview | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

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
    const target = isToday ? nowMinutes() : DEFAULT_SCROLL_MIN;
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
    setSelectedId(b.id);
    onFocusHandled?.();
  }, [focusBlockId, blocks, onFocusHandled]);

  useEffect(() => {
    if (!flashId) return;
    const t = window.setTimeout(() => setFlashId(null), 1500);
    return () => window.clearTimeout(t);
  }, [flashId]);

  // close editor on Escape / outside pointerdown
  useEffect(() => {
    if (!editingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeEditor(true);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (popRef.current?.contains(t)) return;
      if (t instanceof Element && t.closest("[data-block-card]")) return;
      closedAt.current = Date.now();
      closeEditor(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [editingId]);

  // reset transient state (and the keyboard selection) when switching days
  useEffect(() => {
    setEditingId(null);
    setRecurringFor(null);
    setSelectedId(null);
    setMenu(null);
    setPreview(null);
    previewRef.current = null;
  }, [date]);

  // the selection follows deletions / filters
  useEffect(() => {
    if (selectedId && !blocks.some((b) => b.id === selectedId && matchesTags(b, tagFilter))) setSelectedId(null);
  }, [blocks, selectedId, tagFilter]);

  /** Closes the editor; `refocus` puts keyboard focus back on the matrix. */
  function closeEditor(refocus: boolean) {
    setEditingId(null);
    setRecurringFor(null);
    if (refocus) scrollRef.current?.focus({ preventScroll: true });
  }

  /** Opens the editor for `id` at `at` (a click point), or by its card when opened from the keyboard. */
  function openEditor(id: string, at: Anchor | null) {
    setAnchor(at);
    setEditingId(id);
  }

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

  const visibleBlocks = useMemo(() => blocks.filter((b) => matchesTags(b, tagFilter)), [blocks, tagFilter]);

  /** Blocks in keyboard order. */
  const ordered = useMemo(
    () => [...visibleBlocks].sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time)),
    [visibleBlocks],
  );

  const segs = useMemo<Seg[]>(() => {
    const out: Seg[] = [];
    for (const b of carryover) {
      if (!matchesTags(b, tagFilter)) continue;
      out.push({ key: `carry:${b.id}`, block: b, carry: true, s: 0, e: toMinutes(b.end_time), continues: false });
    }
    for (const b of visibleBlocks) {
      const overnight = isOvernight(b.start_time, b.end_time);
      const continues = overnight && toMinutes(b.end_time) > 0;
      if (preview && preview.id === b.id) {
        out.push({ key: b.id, block: b, carry: false, s: preview.start, e: preview.end, continues });
      } else {
        const s = toMinutes(b.start_time);
        out.push({ key: b.id, block: b, carry: false, s, e: overnight ? DAY_MIN : toMinutes(b.end_time), continues });
      }
    }
    return out;
  }, [carryover, visibleBlocks, preview, tagFilter]);

  const placements = useMemo(() => layoutColumns(segs.map((g) => ({ id: g.key, s: g.s, e: g.e }))), [segs]);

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

  const createAt = async (s: number, at: Anchor | null = null) => {
    try {
      const b = await api.createBlock({
        date,
        start_time: toHHMM(s),
        end_time: toEndHHMM(Math.min(s + NEW_BLOCK_MIN, DAY_END_MIN)),
        task_name: "New block",
      });
      await onChanged();
      if (!at) scrollToBlock(b);
      setSelectedId(b.id);
      openEditor(b.id, at);
    } catch (err) {
      onError(errorMessage(err));
    }
  };

  const createAtSlot = async (i: number, at: Anchor) => {
    if (Date.now() - closedAt.current < 400) return; // click only dismissed an open editor
    if (editingId) {
      closeEditor(false);
      return;
    }
    await createAt(slotStart(i), at);
  };

  /** First free NEW_BLOCK_MIN gap from now (today) or 09:00, wrapping to the start of the day. */
  const nextFreeStart = (): number | null => {
    const busy = segs.map((g) => [g.s, g.e] as const);
    const free = (t: number) => !busy.some(([a, b]) => a < t + NEW_BLOCK_MIN && b > t);
    const from = isToday ? Math.ceil(nowMinutes() / SNAP_MIN) * SNAP_MIN : 9 * 60;
    for (let t = from; t + NEW_BLOCK_MIN <= DAY_MIN; t += SNAP_MIN) if (free(t)) return t;
    for (let t = 0; t < from && t + NEW_BLOCK_MIN <= DAY_MIN; t += SNAP_MIN) if (free(t)) return t;
    return null;
  };

  const deleteWithUndo = async (b: ScheduleBlock) => {
    try {
      await api.deleteBlock(b.id);
      const entry = lastEntryId();
      await onChanged();
      onNotify(`Deleted "${b.task_name}"`, {
        kind: "info",
        ms: DELETE_UNDO_MS,
        action:
          entry === null
            ? undefined
            : {
                label: "Undo",
                run: () => undoEntry(entry).catch((e) => onError(`Undo failed: ${errorMessage(e)}`)),
              },
      });
    } catch (e) {
      onError(errorMessage(e));
    }
  };

  const duplicateTo = async (b: ScheduleBlock, target: string) => {
    try {
      const copy = await api.duplicateBlock(b.id, target);
      await onChanged();
      onNotify(`Duplicated "${b.task_name}" to ${shortDateLabel(target)}`, {
        kind: "info",
        action: target === date ? undefined : { label: "Open", run: () => onOpenDay(target, copy.id) },
      });
    } catch (e) {
      onError(errorMessage(e));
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
        end_time: toEndHHMM(Math.min(s + 60, DAY_END_MIN)),
        goal_id: p.goal_id,
        milestone_id: p.milestone_id,
        task_name: p.title,
      }),
    );
  };

  // ---- resize ----
  // Top edge moves the start; bottom edge moves the end. An overnight block's
  // first-day part has no bottom edge (its end is tomorrow) and its start stays
  // after its end, so it remains overnight.
  const startResize = (e: ReactPointerEvent<HTMLDivElement>, sg: Seg, edge: "top" | "bottom") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const b = sg.block;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const os = sg.s;
    const oe = sg.e;
    const overnight = isOvernight(b.start_time, b.end_time);
    const endMin = toMinutes(b.end_time);
    previewRef.current = { id: b.id, start: os, end: oe };

    const compute = (clientY: number): Preview => {
      const delta = (clientY - y0) / PX_PER_MIN;
      if (edge === "top") {
        const lo = overnight ? endMin + SNAP_MIN : DAY_START_MIN;
        const hi = overnight ? DAY_MIN - SNAP_MIN : oe - SNAP_MIN;
        return { id: b.id, start: clamp(snap(os + delta), lo, hi), end: oe };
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
        await mutate(() =>
          api.updateBlock(b.id, edge === "top" ? { start_time: toHHMM(p.start) } : { end_time: toEndHHMM(p.end) }),
        );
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
  // Duration is preserved; an overnight block may slide across midnight.
  const startMove = (e: ReactPointerEvent<HTMLDivElement>, b: ScheduleBlock) => {
    if (e.button !== 0 || previewRef.current || ghostRef.current) return;
    if ((e.target as Element).closest("button, a, input, select, textarea")) return;
    const pid = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const os = toMinutes(b.start_time);
    const dur = blockMinutes(b.start_time, b.end_time);
    const maxStart = isOvernight(b.start_time, b.end_time) ? DAY_MIN - SNAP_MIN : Math.max(0, DAY_END_MIN - dur);
    let active = false;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;

    const activate = () => {
      if (active) return;
      active = true;
      const g: Preview = { id: b.id, start: os, end: os + dur };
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
      const start = clamp(snap(os + (ev.clientY - y0) / PX_PER_MIN), DAY_START_MIN, maxStart);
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
          await mutate(() =>
            api.updateBlock(b.id, { start_time: toHHMM(g.start), end_time: toHHMM((g.start + dur) % DAY_MIN) }),
          );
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
      const s = toMinutes(b.start_time);
      const g = { id: b.id, start: s, end: s + blockMinutes(b.start_time, b.end_time) };
      ghostRef.current = g;
      setGhost(g);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ghost, blocks]);

  // ---- keyboard ----
  const scrollToBlock = (b: ScheduleBlock) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = yOf(toMinutes(b.start_time));
    const bottom = top + Math.min(blockMinutes(b.start_time, b.end_time), DAY_MIN) * PX_PER_MIN;
    if (top < el.scrollTop + 8) el.scrollTop = Math.max(0, top - 24);
    else if (bottom > el.scrollTop + el.clientHeight - 8) el.scrollTop = Math.min(top - 24, bottom - el.clientHeight + 24);
  };

  const select = (b: ScheduleBlock | undefined) => {
    if (!b) return;
    setSelectedId(b.id);
    scrollToBlock(b);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t !== e.currentTarget) {
      // Keys typed into the editor, a menu, or a focused button are theirs.
      if (isTypingTarget(t) || t.closest("[data-block-editor], [data-block-menu]") || t.tagName === "BUTTON") return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const idx = ordered.findIndex((b) => b.id === selectedId);
    const sel = idx >= 0 ? ordered[idx] : undefined;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        if (!ordered.length) return;
        if (!sel) {
          // Start at the block in progress / next up today, else at the top or bottom.
          const nowHM = toHHMM(nowMinutes());
          const upcoming = isToday ? ordered.find((b) => b.end_time > nowHM || isOvernight(b.start_time, b.end_time)) : undefined;
          select(upcoming ?? (e.key === "ArrowDown" ? ordered[0] : ordered[ordered.length - 1]));
          return;
        }
        const next = e.key === "ArrowDown" ? Math.min(ordered.length - 1, idx + 1) : Math.max(0, idx - 1);
        select(ordered[next]);
        return;
      }
      case "Enter":
        if (!sel) return;
        e.preventDefault();
        openEditor(sel.id, null);
        return;
      case " ":
        e.preventDefault();
        if (sel) void mutate(() => api.updateBlock(sel.id, { completed: !sel.completed }));
        return;
      case "Delete":
      case "Backspace": {
        if (!sel) return;
        e.preventDefault();
        const neighbour = ordered[idx + 1] ?? ordered[idx - 1];
        void deleteWithUndo(sel).then(() => setSelectedId(neighbour?.id ?? null));
        return;
      }
      case "n":
      case "N": {
        if (e.shiftKey) return;
        e.preventDefault();
        const s = nextFreeStart();
        if (s === null) onError("No free 30-minute slot left on this day.");
        else void createAt(s);
        return;
      }
      case "Escape":
        if (editingId || menu) return; // those close themselves
        e.preventDefault();
        setSelectedId(null);
        scrollRef.current?.blur();
        return;
    }
  };

  const editing = editingId ? blocks.find((b) => b.id === editingId) ?? null : null;

  /** Keyboard-opened editors anchor to the card's title, as if it had been clicked there. */
  const cardAnchor = (id: string): Anchor => {
    const card = scrollRef.current?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`);
    const box = (card ?? scrollRef.current)?.getBoundingClientRect();
    if (!box) return { x: window.innerWidth / 2, y: window.innerHeight / 3 };
    return { x: box.left + 24, y: clamp(box.top + 20, POP_MARGIN, window.innerHeight - POP_MARGIN) };
  };

  /**
   * Places the editor beside its anchor point like a context menu: below-right of it, flipped
   * left / upward when it would cross the window edge, then clamped inside the window.
   * `reflip` re-decides the vertical direction (on open); later size changes keep it, so the
   * editor does not jump from below the click to above it while it is being used.
   */
  const placeEditor = (reflip: boolean) => {
    const el = popRef.current;
    const pt = popPoint.current;
    if (!el || !pt) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (reflip) popUp.current = pt.y + POP_OFFSET + h > vh - POP_MARGIN && pt.y - POP_OFFSET - h >= POP_MARGIN;
    let left = pt.x + POP_OFFSET;
    if (left + w > vw - POP_MARGIN) left = pt.x - POP_OFFSET - w;
    const top = popUp.current ? pt.y - POP_OFFSET - h : pt.y + POP_OFFSET;
    const pos = {
      left: clamp(left, POP_MARGIN, Math.max(POP_MARGIN, vw - w - POP_MARGIN)),
      top: clamp(top, POP_MARGIN, Math.max(POP_MARGIN, vh - h - POP_MARGIN)),
    };
    setPopPos((p) => (p && p.left === pos.left && p.top === pos.top ? p : pos));
  };

  const editorShown = editing !== null;
  // Position before paint whenever the editor opens (or is re-opened elsewhere); follow its size.
  useLayoutEffect(() => {
    if (!editingId || !editorShown) {
      popPoint.current = null;
      setPopPos(null);
      return;
    }
    popPoint.current = anchor ?? cardAnchor(editingId);
    placeEditor(true);
    const el = popRef.current;
    const ro = new ResizeObserver(() => placeEditor(false));
    if (el) ro.observe(el);
    const onResize = () => placeEditor(false);
    window.addEventListener("resize", onResize);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId, anchor, editorShown]);

  const yesterday = addDays(date, -1);

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      role="grid"
      aria-label={`Schedule for ${date}. Arrow keys select blocks, Enter edits, Space completes, Delete removes, N adds.`}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-surface-0 text-fg outline-none"
    >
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
                onClick={(ev) => void createAtSlot(i, { x: ev.clientX, y: ev.clientY })}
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
            {segs.map((sg) => {
              const b = sg.block;
              const { s, e } = sg;
              const pl = placements.get(sg.key) ?? { col: 0, cols: 1 };
              const goal = b.goal_id ? goalsById.get(b.goal_id) : undefined;
              const color = categoryColor(goal?.category);
              const h = Math.max(12, (e - s) * PX_PER_MIN - 1);
              const compact = h < 52;
              const geometry = {
                top: yOf(s),
                height: h,
                left: `calc(${(pl.col / pl.cols) * 100}% + 2px)`,
                width: `calc(${100 / pl.cols}% - 4px)`,
                borderLeftColor: color,
                background: `linear-gradient(${withAlpha(color, 0.05)}, ${withAlpha(color, 0.05)}), rgb(24 24 27 / 0.8)`,
              };

              if (sg.carry) {
                return (
                  <div
                    key={sg.key}
                    data-block-card
                    onClick={() => onOpenDay(yesterday, b.id)}
                    title={`Continued from yesterday: ${b.task_name} (${b.start_time}–${b.end_time}). Click to open ${shortDateLabel(yesterday)}.`}
                    className={`pointer-events-auto absolute z-[5] cursor-pointer select-none overflow-hidden rounded-sm border-l-[3px] border-dashed px-2 text-[12px] leading-5 transition-[opacity,box-shadow] duration-150 ease-out hover:ring-1 hover:ring-zinc-600 ${
                      b.completed ? "opacity-60" : ""
                    }`}
                    style={geometry}
                  >
                    <div className="flex min-w-0 items-center gap-1 pt-0.5">
                      <span className="shrink-0 text-zinc-500" aria-hidden>
                        ↳
                      </span>
                      <span className={`truncate text-[14px] font-medium ${b.completed ? "line-through text-zinc-500" : "text-zinc-300"}`}>
                        {b.task_name}
                      </span>
                    </div>
                    {!compact && (
                      <div className="truncate text-[12px] text-zinc-500">
                        continued from yesterday · until {b.end_time}
                      </div>
                    )}
                  </div>
                );
              }

              const bl = linksByBlock.get(b.id) ?? [];
              const startHM = toHHMM(s);
              const endHM = sg.continues || isOvernight(b.start_time, b.end_time) ? b.end_time : toEndHHMM(e);
              const dragging = preview?.id === b.id;
              const moving = ghost?.id === b.id;
              const selected = selectedId === b.id;
              return (
                <div
                  key={sg.key}
                  data-block-card
                  data-block-id={b.id}
                  aria-selected={selected}
                  onPointerDown={(ev) => startMove(ev, b)}
                  onContextMenu={(ev) => {
                    ev.preventDefault();
                    closeEditor(false);
                    setSelectedId(b.id);
                    setMenu({ block: b, x: ev.clientX, y: ev.clientY });
                  }}
                  onClick={(ev) => {
                    const sc = suppressClick.current;
                    if (sc && sc.id === b.id && Date.now() < sc.until) {
                      suppressClick.current = null;
                      return;
                    }
                    setSelectedId(b.id);
                    setRecurringFor(null);
                    if (editingId === b.id) closeEditor(false);
                    else openEditor(b.id, { x: ev.clientX, y: ev.clientY });
                  }}
                  className={`pointer-events-auto absolute cursor-pointer select-none overflow-hidden rounded-sm border-l-[3px] px-2 text-[12px] leading-5 transition-[opacity,box-shadow] duration-150 ease-out ${
                    selected && focused
                      ? "z-10 outline-2 outline-offset-1 outline-cyan-400"
                      : flashId === b.id
                        ? "z-10 ring-2 ring-cyan-400"
                        : dragging || editingId === b.id
                          ? "z-10 ring-1 ring-cyan-500/50"
                          : "z-[5]"
                  } ${moving ? "opacity-40" : b.completed ? "opacity-60" : ""}`}
                  style={{ ...geometry, outlineStyle: selected && focused ? "solid" : undefined }}
                >
                  <div
                    className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-ns-resize touch-none"
                    onPointerDown={(ev) => startResize(ev, sg, "top")}
                    onClick={(ev) => ev.stopPropagation()}
                  />
                  <div className="flex min-w-0 items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      tabIndex={-1}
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
                        {sg.continues && <span className="text-zinc-400"> · ends tomorrow ↓</span>}
                      </div>
                      {b.tags.length > 0 && (
                        <div className="flex min-w-0 flex-wrap gap-1 overflow-hidden" style={{ maxHeight: 18 }}>
                          {b.tags.map((t) => (
                            <span key={t} className="rounded bg-zinc-700 px-1 text-[10px] leading-4 text-zinc-300">
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                      {goal && h >= 72 && <div className="truncate text-[12px] text-zinc-500">{goal.title}</div>}
                      {bl.length > 0 && (
                        <div className="mt-0.5">
                          <LinkChips links={bl} onError={onError} />
                        </div>
                      )}
                    </>
                  )}
                  {!sg.continues && (
                    <div
                      className="absolute inset-x-0 bottom-0 z-10 h-1.5 cursor-ns-resize touch-none"
                      onPointerDown={(ev) => startResize(ev, sg, "bottom")}
                      onClick={(ev) => ev.stopPropagation()}
                    />
                  )}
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
                const endHM = toHHMM(ghost.end % DAY_MIN);
                const visEnd = Math.min(ghost.end, DAY_MIN);
                return (
                  <div
                    className="pointer-events-none absolute z-30 overflow-hidden rounded-sm border border-l-[3px] border-dashed px-2 text-[12px] leading-5 shadow-lg shadow-black/40"
                    style={{
                      top: yOf(ghost.start),
                      height: Math.max(12, (visEnd - ghost.start) * PX_PER_MIN - 1),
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
                      {ghost.end > DAY_MIN ? " · ends tomorrow" : ""}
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
              style={{
                position: "fixed",
                // Before the first measurement it sits inside the window (not hidden, so the
                // name field's autoFocus still lands); the layout effect moves it before paint.
                left: popPos?.left ?? POP_MARGIN,
                top: popPos?.top ?? POP_MARGIN,
                zIndex: 55,
              }}
              initialRecurringOpen={recurringFor === editing.id}
              onClose={() => closeEditor(true)}
              onChanged={onChanged}
              onError={onError}
              onDuplicate={(d) => void duplicateTo(editing, d)}
            />
          )}
        </div>
      </div>

      {menu && (
        <BlockMenu
          block={menu.block}
          x={menu.x}
          y={menu.y}
          goals={goals}
          onClose={() => setMenu(null)}
          onDuplicate={(d) => {
            setMenu(null);
            void duplicateTo(menu.block, d);
          }}
          onDelete={() => {
            setMenu(null);
            void deleteWithUndo(menu.block);
          }}
          onMakeRecurring={() => {
            setMenu(null);
            setRecurringFor(menu.block.id);
            openEditor(menu.block.id, { x: menu.x, y: menu.y });
          }}
        />
      )}
    </div>
  );
}

interface BlockMenuProps {
  block: ScheduleBlock;
  x: number;
  y: number;
  goals: Goal[];
  onClose: () => void;
  onDuplicate: (date: string) => void;
  onDelete: () => void;
  onMakeRecurring: () => void;
}

/** Right-click menu on a block card. */
function BlockMenu({ block, x, y, goals, onClose, onDuplicate, onDelete, onMakeRecurring }: BlockMenuProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onScroll = () => onClose();
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onScroll);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onScroll);
    };
  }, [onClose]);

  useEffect(() => {
    if (!picking) ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [picking]);

  const w = picking ? 272 : 200;
  const hgt = picking ? 340 : 120;
  const left = Math.max(4, Math.min(x, window.innerWidth - w - 8));
  const top = Math.max(4, Math.min(y, window.innerHeight - hgt - 8));
  const item =
    "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] text-zinc-300 transition-colors duration-150 hover:bg-zinc-700 hover:text-zinc-100 focus-visible:bg-zinc-700 outline-none disabled:cursor-default disabled:text-zinc-600 disabled:hover:bg-transparent";

  return (
    <div
      ref={ref}
      data-block-menu
      role="menu"
      className="fixed z-[70]"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? []);
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}
    >
      {picking ? (
        <DatePicker
          value={block.date}
          goals={goals}
          title={`Duplicate "${block.task_name}" to…`}
          onSelect={onDuplicate}
          onClose={() => setPicking(false)}
        />
      ) : (
        <div className="w-[200px] rounded-lg border border-zinc-700 bg-zinc-800 p-1 shadow-2xl shadow-black/50">
          <div className="truncate px-2 pt-1 pb-1.5 text-[12px] text-zinc-500">{block.task_name}</div>
          <button type="button" role="menuitem" className={item} onClick={() => setPicking(true)}>
            <span className="w-4 text-zinc-500">⧉</span> Duplicate to…
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={!!block.template_id}
            title={block.template_id ? "Already part of a recurring series" : undefined}
            onClick={onMakeRecurring}
          >
            <span className="w-4 text-zinc-500">↻</span> {block.template_id ? "Recurring" : "Make recurring"}
          </button>
          <button type="button" role="menuitem" className={`${item} !text-red-400 hover:!text-red-300`} onClick={onDelete}>
            <span className="w-4">✕</span> Delete
          </button>
        </div>
      )}
    </div>
  );
}
