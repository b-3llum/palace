import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { api, errorMessage } from "../lib/api";
import { categoryColor, withAlpha } from "../lib/colors";
import { PX_PER_MIN, SLOT_COUNT, SLOT_PX, TOTAL_PX, clamp, layoutColumns, slotStart, yOf } from "../lib/grid";
import {
  DAY_END_MIN,
  DAY_MIN,
  DAY_START_MIN,
  DEFAULT_SCROLL_MIN,
  WEEKDAY_SHORT,
  addDays,
  isOvernight,
  isoDate,
  nowMinutes,
  toHHMM,
  toMinutes,
  weekDates,
} from "../lib/time";
import type { Goal, ScheduleBlock } from "../lib/types";

export interface WeekViewProps {
  /** Any date in the week to show (the selected day). */
  date: string;
  goals: Goal[];
  /** Switch to the day view for `date`, optionally scrolling to a block. */
  onOpenDay: (date: string, blockId?: string) => void;
  onError: (message: string) => void;
  /** Only blocks with at least one of these tags (empty = all). */
  tagFilter: string[];
}

/** A block as drawn in one day column (overnight blocks get two). */
interface Seg {
  key: string;
  block: ScheduleBlock;
  s: number;
  e: number;
  /** Continuation of the previous day's overnight block. */
  carry: boolean;
}

/** Seven compressed day columns (Mon–Sun) on the same time grid as the day view. */
export function WeekView({ date, goals, onOpenDay, onError, tagFilter }: WeekViewProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const days = useMemo(() => weekDates(date), [date]);
  const from = days[0];
  const to = days[6];
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => nowMinutes());
  const [today, setToday] = useState(() => isoDate());
  const generation = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reload = useCallback(async () => {
    const gen = ++generation.current;
    try {
      // From the day before Monday, for overnight blocks that run into it.
      const b = await api.listBlocks(addDays(from, -1), to);
      if (gen === generation.current) {
        setBlocks(b);
        setLoaded(true);
      }
    } catch (e) {
      if (gen === generation.current) onErrorRef.current(errorMessage(e));
    }
  }, [from, to]);

  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener("palace:data-changed", onChange);
    return () => window.removeEventListener("palace:data-changed", onChange);
  }, [reload]);

  useEffect(() => {
    const t = setInterval(() => {
      setNow(nowMinutes());
      setToday(isoDate());
    }, 60_000);
    return () => clearInterval(t);
  }, []);

  const showsToday = days.includes(today);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = showsToday ? nowMinutes() : DEFAULT_SCROLL_MIN;
    el.scrollTop = Math.max(0, yOf(clamp(target, DAY_START_MIN, DAY_END_MIN)) - el.clientHeight / 3);
  }, [from, showsToday]);

  const goalsById = useMemo(() => new Map(goals.map((g) => [g.id, g])), [goals]);

  const byDay = useMemo(() => {
    const m = new Map<string, Seg[]>(days.map((d) => [d, []]));
    for (const b of blocks) {
      if (tagFilter.length && !b.tags.some((t) => tagFilter.includes(t))) continue;
      const s = toMinutes(b.start_time);
      const e = toMinutes(b.end_time);
      if (isOvernight(b.start_time, b.end_time)) {
        m.get(b.date)?.push({ key: b.id, block: b, s, e: DAY_MIN, carry: false });
        if (e > 0) m.get(addDays(b.date, 1))?.push({ key: `carry:${b.id}`, block: b, s: 0, e, carry: true });
      } else {
        m.get(b.date)?.push({ key: b.id, block: b, s, e, carry: false });
      }
    }
    return m;
  }, [blocks, days, tagFilter]);

  const placementsByDay = useMemo(() => {
    const m = new Map<string, ReturnType<typeof layoutColumns>>();
    for (const [d, segs] of byDay) m.set(d, layoutColumns(segs.map((g) => ({ id: g.key, s: g.s, e: g.e }))));
    return m;
  }, [byDay]);

  return (
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-surface-0 text-fg">
      {/* day headers */}
      <div className="sticky top-0 z-30 flex border-b border-zinc-800 bg-zinc-950">
        <div className="w-10 shrink-0" />
        {days.map((d, i) => {
          const isToday = d === today;
          const selected = d === date;
          const count = byDay.get(d)?.filter((g) => !g.carry).length ?? 0;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onOpenDay(d)}
              title={`Open ${d} in day view`}
              className={`flex min-w-0 flex-1 items-baseline justify-center gap-1.5 border-l border-zinc-800 py-1.5 text-[12px] transition-colors duration-150 hover:bg-zinc-800 ${
                selected ? "bg-zinc-900" : ""
              }`}
            >
              <span className={isToday ? "text-cyan-400" : "text-zinc-500"}>{WEEKDAY_SHORT[i]}</span>
              <span className={`text-[14px] font-semibold ${isToday ? "text-cyan-300" : "text-zinc-200"}`}>
                {Number(d.slice(8))}
              </span>
              {loaded && count > 0 && <span className="text-[12px] text-zinc-600">{count}</span>}
            </button>
          );
        })}
      </div>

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

        {days.map((d) => {
          const isToday = d === today;
          const placements = placementsByDay.get(d);
          return (
            <div key={d} className={`relative min-w-0 flex-1 border-l border-zinc-800 ${isToday ? "bg-cyan-950/10" : ""}`}>
              {Array.from({ length: SLOT_COUNT }, (_, i) => (
                <div
                  key={i}
                  className={`pointer-events-none absolute inset-x-0 border-t ${
                    slotStart(i) % 60 === 0 ? "border-zinc-700" : "border-zinc-800/50"
                  }`}
                  style={{ top: i * SLOT_PX, height: SLOT_PX }}
                />
              ))}

              {isToday && now >= DAY_START_MIN && now <= DAY_END_MIN && (
                <div
                  className="pointer-events-none absolute inset-x-0 z-20 h-0.5 -translate-y-px bg-cyan-500"
                  style={{ top: yOf(now) }}
                >
                  <span className="absolute -left-1 -top-[3px] h-2 w-2 rounded-full bg-cyan-500" />
                </div>
              )}

              {(byDay.get(d) ?? []).map(({ key, block: b, s, e, carry }) => {
                const pl = placements?.get(key) ?? { col: 0, cols: 1 };
                const color = categoryColor(b.goal_id ? goalsById.get(b.goal_id)?.category : null);
                const h = Math.max(6, (e - s) * PX_PER_MIN - 1);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onOpenDay(b.date, b.id)}
                    title={`${carry ? "Continued from the day before: " : ""}${b.task_name}\n${b.start_time}–${b.end_time}${
                      b.template_id ? " · recurring" : ""
                    }`}
                    className={`absolute z-[5] flex min-w-0 items-start gap-1 overflow-hidden rounded-sm border-l-[3px] px-1 text-left text-[12px] leading-4 transition-colors duration-150 hover:brightness-125 ${
                      b.completed ? "opacity-60" : ""
                    } ${carry ? "border-dashed" : ""}`}
                    style={{
                      top: yOf(s),
                      height: h,
                      left: `calc(${(pl.col / pl.cols) * 100}% + 1px)`,
                      width: `calc(${100 / pl.cols}% - 2px)`,
                      borderLeftColor: color,
                      background: `linear-gradient(${withAlpha(color, 0.08)}, ${withAlpha(color, 0.08)}), rgb(24 24 27 / 0.9)`,
                    }}
                  >
                    {h >= 14 && (
                      <>
                        {carry && <span className="shrink-0 text-zinc-500">↳</span>}
                        <span
                          className={`min-w-0 flex-1 truncate ${b.completed ? "text-zinc-500 line-through" : "text-zinc-300"}`}
                        >
                          {b.task_name}
                        </span>
                        {b.template_id && <span className="shrink-0 text-zinc-500">↻</span>}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
