// Time helpers shared by the matrix, focus view and AI panel.

// The grid spans the whole day so overnight blocks (23:00–02:00) are visible on both days.
export const DAY_START_MIN = 0; // 00:00
export const DAY_END_MIN = 24 * 60; // 24:00
export const DAY_MIN = 24 * 60;
/** Scrolled to when opening a day that is not today. */
export const DEFAULT_SCROLL_MIN = 7 * 60;
export const SLOT_MIN = 30;
export const SNAP_MIN = 15;

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function toHHMM(minutes: number): string {
  const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Like toHHMM, but 24:00 (end of day) becomes "00:00", i.e. an end at midnight. */
export function toEndHHMM(minutes: number): string {
  return minutes >= DAY_MIN ? "00:00" : toHHMM(minutes);
}

/** end <= start means the block ends the next day. */
export function isOvernight(start: string, end: string): boolean {
  return toMinutes(end) <= toMinutes(start);
}

/** Block length in minutes; overnight blocks wrap (23:00–02:00 = 180). */
export function blockMinutes(start: string, end: string): number {
  const s = toMinutes(start);
  const e = toMinutes(end);
  return e > s ? e - s : DAY_MIN - s + e;
}

/** 95 → "1h35m", 60 → "1h", 20 → "20m". */
export function formatMinutes(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? (m ? `${h}h${m}m` : `${h}h`) : `${m}m`;
}

export function snap(minutes: number, step = SNAP_MIN): number {
  return Math.round(minutes / step) * step;
}

/** Local date as YYYY-MM-DD. */
export function isoDate(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(date: string, delta: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return isoDate(new Date(y, m - 1, d + delta));
}

/** Weekday index with Monday = 0 … Sunday = 6 (matches block_templates.days_of_week). */
export function weekdayIndex(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
}

/** Monday of the week containing `date`. */
export function weekStart(date: string): string {
  return addDays(date, -weekdayIndex(date));
}

/** The 7 dates (Mon–Sun) of the week containing `date`. */
export function weekDates(date: string): string[] {
  const mon = weekStart(date);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}

export const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Nov 30 – Dec 6" for the week containing `date`. */
export function weekRangeLabel(date: string): string {
  const days = weekDates(date);
  const fmt = (d: string) => {
    const [y, m, day] = d.split("-").map(Number);
    return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
  return `${fmt(days[0])} – ${fmt(days[6])}`;
}

export function nowMinutes(d: Date = new Date()): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** Seconds → "MM:SS" (minutes keep growing past 59, e.g. "125:04"). */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function durationLabel(start: string, end: string): string {
  return formatMinutes(blockMinutes(start, end));
}

/** "Sep 12" (or "Sep 12, 2025" outside the current year). */
export function shortDateLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  if (y !== new Date().getFullYear()) opts.year = "numeric";
  return new Date(y, m - 1, d).toLocaleDateString(undefined, opts);
}

/** First day of the month containing `date` (YYYY-MM-01). */
export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** `date`'s month shifted by `delta` months, as YYYY-MM-01. */
export function addMonths(date: string, delta: number): string {
  const [y, m] = date.split("-").map(Number);
  return isoDate(new Date(y, m - 1 + delta, 1));
}
