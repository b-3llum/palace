import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX, RefObject } from "react";
import { api } from "../lib/api";
import { categoryColor } from "../lib/colors";
import { WEEKDAY_SHORT, addDays, addMonths, isoDate, monthStart, weekStart } from "../lib/time";
import type { Goal } from "../lib/types";

export interface DatePickerProps {
  /** Selected date (YYYY-MM-DD); its month is shown first. */
  value: string;
  onSelect: (date: string) => void;
  onClose: () => void;
  /** Goals for the block dots' category colors; omit to hide the dots. */
  goals?: Goal[];
  /** Clicks on this element don't count as "outside" (e.g. the button that toggles the picker). */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Positioning classes, e.g. "absolute left-0 top-full mt-1". */
  className?: string;
  /** Optional heading above the month, e.g. "Duplicate to…". */
  title?: string;
}

const MIXED_DOT = "#f4f4f5";

/** Month calendar (Mon–Sun) with a dot under days that have blocks. */
export function DatePicker({ value, onSelect, onClose, goals, anchorRef, className, title }: DatePickerProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const [month, setMonth] = useState(() => monthStart(value));
  const [today, setToday] = useState(() => isoDate());
  const [dots, setDots] = useState<Map<string, string>>(new Map());

  useEffect(() => setMonth(monthStart(value)), [value]);

  // Days of the grid: whole weeks covering the month (5 or 6 rows).
  const days = useMemo(() => {
    const first = weekStart(month);
    const last = addDays(addMonths(month, 1), -1);
    const out: string[] = [];
    for (let d = first; d <= last || out.length % 7 !== 0; d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);

  const goalCategory = useMemo(() => new Map((goals ?? []).map((g) => [g.id, g.category])), [goals]);
  const showDots = !!goals;
  const from = days[0];
  const to = days[days.length - 1];

  useEffect(() => {
    if (!showDots) return;
    let alive = true;
    const load = () =>
      api
        .listBlocks(from, to)
        .then((blocks) => {
          if (!alive) return;
          // listBlocks is ordered by date, start_time: the first block of a day comes first.
          const firstColor = new Map<string, string>();
          const mixed = new Set<string>();
          for (const b of blocks) {
            const c = categoryColor(b.goal_id ? goalCategory.get(b.goal_id) : null);
            const prev = firstColor.get(b.date);
            if (prev === undefined) firstColor.set(b.date, c);
            else if (prev !== c) mixed.add(b.date);
          }
          const m = new Map<string, string>();
          for (const [d, c] of firstColor) m.set(d, mixed.has(d) ? MIXED_DOT : c);
          setDots(m);
        })
        .catch(() => alive && setDots(new Map()));
    void load();
    window.addEventListener("palace:data-changed", load);
    return () => {
      alive = false;
      window.removeEventListener("palace:data-changed", load);
    };
  }, [from, to, showDots, goalCategory]);

  // Midnight rollover while open.
  useEffect(() => {
    const t = window.setInterval(() => setToday(isoDate()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // Close on outside pointerdown or Escape.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t || rootRef.current?.contains(t) || anchorRef?.current?.contains(t)) return;
      // The click that dismisses the picker should not also act on what is under it
      // (e.g. create a block on the time grid).
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 400);
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose, anchorRef]);

  const [y, m] = month.split("-").map(Number);
  const monthLabel = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const navBtn =
    "flex h-7 w-7 items-center justify-center rounded-lg text-[14px] text-zinc-400 transition-colors duration-150 hover:bg-zinc-700 hover:text-zinc-100";

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Choose a date"
      className={`z-[60] w-[16.5rem] rounded-lg border border-zinc-700 bg-zinc-800 p-2 shadow-2xl shadow-black/50 ${className ?? ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      {title && <div className="px-1 pb-1.5 text-[12px] text-zinc-400">{title}</div>}
      <div className="mb-1 flex items-center justify-between">
        <button type="button" className={navBtn} onClick={() => setMonth((cur) => addMonths(cur, -1))} aria-label="Previous month">
          ‹
        </button>
        <span className="text-[13px] font-semibold text-zinc-100">{monthLabel}</span>
        <button type="button" className={navBtn} onClick={() => setMonth((cur) => addMonths(cur, 1))} aria-label="Next month">
          ›
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {WEEKDAY_SHORT.map((d) => (
          <div key={d} className="py-1 text-center text-[12px] text-zinc-500">
            {d.slice(0, 2)}
          </div>
        ))}
        {days.map((d) => {
          const inMonth = d.slice(0, 7) === month.slice(0, 7);
          const selected = d === value;
          const isToday = d === today;
          const dot = dots.get(d);
          return (
            <button
              key={d}
              type="button"
              onClick={() => onSelect(d)}
              aria-pressed={selected}
              aria-label={d}
              className={`relative flex h-8 flex-col items-center justify-center rounded-lg text-[13px] tabular-nums transition-colors duration-150 ${
                selected
                  ? "bg-cyan-500 font-semibold text-zinc-950"
                  : `hover:bg-zinc-700 ${inMonth ? "text-zinc-200" : "text-zinc-600"}`
              } ${isToday && !selected ? "ring-1 ring-cyan-400 ring-inset" : ""}`}
            >
              <span className="leading-none">{Number(d.slice(8))}</span>
              <span
                aria-hidden
                className="mt-1 h-1 w-1 rounded-full"
                style={{ background: dot ? (selected ? "#09090b" : dot) : "transparent" }}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
