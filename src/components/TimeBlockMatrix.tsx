import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX, PointerEvent as ReactPointerEvent } from "react";
import { api, errorMessage } from "../lib/api";
import { categoryColor, withAlpha } from "../lib/colors";
import { isMilestoneDrag, readMilestoneDrag } from "../lib/dnd";
import {
  DAY_END_MIN,
  DAY_START_MIN,
  SLOT_MIN,
  SNAP_MIN,
  durationLabel,
  isoDate,
  nowMinutes,
  snap,
  toHHMM,
  toMinutes,
} from "../lib/time";
import type { BlockLink, Goal, ScheduleBlock } from "../lib/types";
import { BlockEditor } from "./BlockEditor";
import { LinkChips } from "./LinkChips";

export interface TimeBlockMatrixProps {
  date: string;
  blocks: ScheduleBlock[];
  links: BlockLink[];
  goals: Goal[];
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
}

const SLOT_PX = 34;
const PX_PER_MIN = SLOT_PX / SLOT_MIN;
const SLOT_COUNT = (DAY_END_MIN - DAY_START_MIN) / SLOT_MIN;
const TOTAL_PX = SLOT_COUNT * SLOT_PX;
const POPOVER_W = 320;

const yOf = (min: number) => (min - DAY_START_MIN) * PX_PER_MIN;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface Placement {
  col: number;
  cols: number;
}

/** Interval-graph column assignment: overlapping clusters share columns side by side. */
function layoutColumns(items: { id: string; s: number; e: number }[]): Map<string, Placement> {
  const sorted = [...items].sort((a, b) => a.s - b.s || b.e - a.e);
  const out = new Map<string, Placement>();
  let cluster: { id: string; col: number }[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    for (const m of cluster) out.set(m.id, { col: m.col, cols: colEnds.length });
    cluster = [];
    colEnds = [];
  };
  for (const it of sorted) {
    if (it.s >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= it.s);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(it.e);
    } else {
      colEnds[col] = it.e;
    }
    cluster.push({ id: it.id, col });
    clusterEnd = cluster.length === 1 ? it.e : Math.max(clusterEnd, it.e);
  }
  flush();
  return out;
}

interface Preview {
  id: string;
  start: number;
  end: number;
}

export function TimeBlockMatrix({ date, blocks, links, goals, onChanged, onError }: TimeBlockMatrixProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const closedAt = useRef(0);
  const previewRef = useRef<Preview | null>(null);

  const [now, setNow] = useState(() => nowMinutes());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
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

  const slotStart = (i: number) => DAY_START_MIN + i * SLOT_MIN;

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
    <div ref={scrollRef} className="relative h-full overflow-y-auto overflow-x-hidden bg-surface-0 text-fg">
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
              return (
                <div
                  key={b.id}
                  data-block-card
                  onClick={() => setEditingId((cur) => (cur === b.id ? null : b.id))}
                  className={`pointer-events-auto absolute cursor-pointer overflow-hidden rounded-sm border-l-[3px] px-2 text-[12px] leading-5 transition-[opacity,box-shadow] duration-150 ease-out ${
                    dragging || editingId === b.id ? "z-10 ring-1 ring-cyan-500/50" : "z-[5]"
                  } ${b.completed ? "opacity-60" : ""}`}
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
