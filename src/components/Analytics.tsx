import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import { GENERAL_CATEGORY_COLOR, categoryColor, withAlpha } from "../lib/colors";
import { addDays, isoDate, weekStart } from "../lib/time";
import type { Analytics as AnalyticsData, Goal } from "../lib/types";
import { ResizeHandle, usePersistentSize } from "./ResizeHandle";

export interface AnalyticsProps {
  open: boolean;
  onClose: () => void;
  goals: Goal[];
  onError: (message: string) => void;
}

const WEEKS = 4;
const DAYS = 30;
const maxPanelWidth = () => Math.max(480, window.innerWidth - 120);

/** Fixed category order: color follows the category, never its rank. */
const CATEGORY_ORDER = ["systems", "coding", "analytics", "deep work", "reading", "general"];
const catRank = (c: string) => {
  const i = CATEGORY_ORDER.indexOf(c);
  return i === -1 ? CATEGORY_ORDER.length : i;
};
const titleCase = (c: string) => c.replace(/\b\w/g, (m) => m.toUpperCase());

/**
 * Categories outside the named palette share General's zinc. To keep them
 * distinguishable from "general" (and from each other in a stack, alongside
 * the 2px gaps), they get a diagonal hatch over the same zinc.
 */
const isHatched = (c: string) => c !== "general" && categoryColor(c) === GENERAL_CATEGORY_COLOR;
const barFill = (c: string) => (isHatched(c) ? "url(#hatch-zinc)" : categoryColor(c));
const swatch = (c: string) =>
  isHatched(c)
    ? `repeating-linear-gradient(45deg, ${GENERAL_CATEGORY_COLOR} 0 2px, #d4d4d88c 2px 4px)`
    : categoryColor(c);

function shortDate(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function fmtHours(h: number): string {
  if (h === 0) return "0h";
  return h < 10 ? `${Math.round(h * 10) / 10}h` : `${Math.round(h)}h`;
}

/** Round axis maximum: 1, 2, 5 × 10^n, and the tick step that goes with it. */
function niceScale(max: number, ticks = 4): { top: number; step: number } {
  const raw = Math.max(max, 1) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: Math.ceil(max / step) * step || step * ticks, step };
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(480);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-zinc-700 bg-zinc-900 p-4">
      <div className="flex items-baseline gap-3">
        <h3 className="text-[1.125rem] font-semibold text-zinc-200">{title}</h3>
        {aside && <span className="text-[12px] text-zinc-500">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function Tooltip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-zinc-700 bg-zinc-950/95 px-2.5 py-1.5 text-[12px] text-zinc-300 shadow-lg shadow-black/50"
      style={{ left: x, top: y, transform: "translate(-50%, calc(-100% - 8px))" }}
    >
      {children}
    </div>
  );
}

export function Analytics({ open, onClose, goals, onError }: AnalyticsProps): JSX.Element | null {
  const [width, setWidth, resetWidth] = usePersistentSize("analytics-panel", 640, 480, maxPanelWidth);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const today = isoDate();
  const thisWeek = weekStart(today);
  const weeks = useMemo(() => Array.from({ length: WEEKS }, (_, i) => addDays(thisWeek, (i - WEEKS + 1) * 7)), [thisWeek]);
  const from = useMemo(() => {
    const a = weeks[0];
    const b = addDays(today, -(DAYS - 1));
    return a < b ? a : b;
  }, [weeks, today]);
  const to = addDays(thisWeek, 6);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.getAnalytics(from, to));
    } catch (e) {
      onErrorRef.current(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    if (!open) return;
    void load();
    const onChange = () => void load();
    window.addEventListener("palace:data-changed", onChange);
    return () => window.removeEventListener("palace:data-changed", onChange);
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeGoals = goals.filter((g) => g.status === "active" && !g.deleted_at && g.target_weekly_hours > 0);

  return (
    <aside
      aria-label="Analytics"
      className="absolute inset-y-0 right-0 z-50 flex max-w-full flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl shadow-black/60"
      style={{ width }}
    >
      <ResizeHandle
        axis="x"
        direction={-1}
        size={width}
        onResize={setWidth}
        onReset={resetWidth}
        label="Resize analytics panel"
        className="absolute inset-y-0 -left-[3px]"
      />
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
        <div className="flex items-baseline gap-3">
          <span className="text-[1.125rem] font-semibold text-zinc-200">Analytics</span>
          <span className="text-[12px] text-zinc-500">{loading ? "loading…" : `through ${shortDate(today)}`}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded px-2 py-1 text-[12px] text-zinc-400 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close (D or Esc)"
            className="rounded px-2 py-1 text-zinc-400 transition-colors duration-150 hover:bg-zinc-800 hover:text-zinc-200"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {!data ? (
          <p className="text-zinc-500">{loading ? "Loading…" : "No data."}</p>
        ) : (
          <>
            <WeeklyHoursChart data={data} weeks={weeks} goals={activeGoals} />
            <CompletionChart data={data} today={today} />
            <GoalProgressList data={data} />
          </>
        )}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Weekly hours by category: stacked bars + dashed per-goal targets
// ---------------------------------------------------------------------------

function WeeklyHoursChart({ data, weeks, goals }: { data: AnalyticsData; weeks: string[]; goals: Goal[] }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const categories = useMemo(() => {
    const set = new Set(data.weekly_hours.filter((r) => weeks.includes(r.week)).map((r) => r.category));
    return [...set].sort((a, b) => catRank(a) - catRank(b) || a.localeCompare(b));
  }, [data, weeks]);

  const byWeek = useMemo(
    () =>
      weeks.map((wk) => {
        const rows = data.weekly_hours.filter((r) => r.week === wk);
        const segs = categories
          .map((c) => ({ category: c, hours: rows.find((r) => r.category === c)?.hours ?? 0 }))
          .filter((s) => s.hours > 0);
        return { week: wk, segs, total: segs.reduce((a, s) => a + s.hours, 0) };
      }),
    [data, weeks, categories],
  );

  const targets = goals.map((g) => ({ id: g.id, title: g.title, hours: g.target_weekly_hours, color: categoryColor(g.category) }));
  const maxVal = Math.max(...byWeek.map((b) => b.total), ...targets.map((t) => t.hours), 1);
  const { top, step } = niceScale(maxVal * 1.08);

  const LABEL_GAP = 13;
  // Tall enough that every target label gets its own row.
  const H = Math.max(220, targets.length * LABEL_GAP + 60);
  const pad = { l: 34, r: targets.length ? 128 : 8, t: 10, b: 22 };
  const plotW = Math.max(120, w - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;
  const band = plotW / weeks.length;
  const barW = Math.min(56, band * 0.56);
  const y = (v: number) => pad.t + plotH - (v / top) * plotH;

  // Target labels: >= LABEL_GAP apart and inside the plot. Pass 1 pushes down,
  // pass 2 pushes back up from the bottom; a leader line joins any label that
  // moved to the end of its dashed line.
  const labels = targets.map((t) => ({ ...t, y: y(t.hours), ly: y(t.hours) })).sort((a, b) => a.y - b.y);
  const lo = pad.t + 4;
  const hi = pad.t + plotH;
  for (let i = 0; i < labels.length; i++) {
    labels[i].ly = Math.max(labels[i].y, i ? labels[i - 1].ly + LABEL_GAP : lo);
  }
  for (let i = labels.length - 1; i >= 0; i--) {
    labels[i].ly = Math.min(labels[i].ly, i === labels.length - 1 ? hi : labels[i + 1].ly - LABEL_GAP);
  }

  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const empty = byWeek.every((b) => b.total === 0);

  return (
    <Section title="Weekly hours by category" aside={`scheduled · last ${weeks.length} weeks`}>
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-zinc-400">
          {categories.map((c) => (
            <span key={c} className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch(c) }} />
              {titleCase(c)}
            </span>
          ))}
          {targets.length > 0 && (
            <span className="flex items-center gap-1.5">
              <svg width="16" height="4" aria-hidden>
                <line x1="0" y1="2" x2="16" y2="2" stroke="#a1a1aa" strokeWidth="2" strokeDasharray="3 3" />
              </svg>
              weekly target
            </span>
          )}
        </div>
      )}
      <div ref={ref} className="relative">
        <svg width={w} height={H} role="img" aria-label="Stacked bar chart of scheduled hours per week by category">
          <defs>
            <pattern id="hatch-zinc" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill={GENERAL_CATEGORY_COLOR} />
              <line x1="0" y1="0" x2="0" y2="6" stroke="#d4d4d8" strokeOpacity={0.55} strokeWidth={2} />
            </pattern>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={pad.l + plotW} y1={y(t)} y2={y(t)} stroke="#27272a" strokeWidth={1} />
              <text x={pad.l - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="#71717a">
                {t}h
              </text>
            </g>
          ))}

          {byWeek.map((b, i) => {
            const cx = pad.l + band * i + band / 2;
            let acc = 0;
            return (
              <g key={b.week}>
                {/* hit target: the whole band */}
                <rect
                  x={pad.l + band * i}
                  y={pad.t}
                  width={band}
                  height={plotH}
                  fill={hover === i ? "#ffffff08" : "transparent"}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                />
                {b.segs.map((s, si) => {
                  const y0 = y(acc);
                  acc += s.hours;
                  const y1 = y(acc);
                  const isTop = si === b.segs.length - 1;
                  // 2px surface gap between stacked segments.
                  const h = Math.max(0, y0 - y1 - (si > 0 ? 2 : 0));
                  return (
                    <rect
                      key={s.category}
                      x={cx - barW / 2}
                      y={y1}
                      width={barW}
                      height={h}
                      rx={isTop ? 3 : 0}
                      fill={barFill(s.category)}
                      pointerEvents="none"
                    />
                  );
                })}
                <text x={cx} y={H - 6} textAnchor="middle" fontSize={11} fill={i === byWeek.length - 1 ? "#e4e4e7" : "#71717a"}>
                  {i === byWeek.length - 1 ? "this week" : shortDate(b.week)}
                </text>
              </g>
            );
          })}

          {labels.map((t) => (
            <g key={t.id} pointerEvents="none">
              <line
                x1={pad.l}
                x2={pad.l + plotW}
                y1={t.y}
                y2={t.y}
                stroke={t.color}
                strokeOpacity={0.85}
                strokeWidth={1.5}
                strokeDasharray="5 4"
              />
              <path
                d={`M${pad.l + plotW},${t.y} L${pad.l + plotW + 6},${t.y} L${pad.l + plotW + 12},${t.ly}`}
                fill="none"
                stroke={t.color}
                strokeOpacity={0.85}
                strokeWidth={1}
              />
              <text x={pad.l + plotW + 15} y={t.ly} dy="0.32em" fontSize={11} fill="#a1a1aa">
                <title>{`${t.title}: ${fmtHours(t.hours)} / week`}</title>
                {t.title.length > 12 ? `${t.title.slice(0, 11)}…` : t.title} {fmtHours(t.hours)}
              </text>
            </g>
          ))}
          <line x1={pad.l} x2={pad.l + plotW} y1={y(0)} y2={y(0)} stroke="#3f3f46" strokeWidth={1} />
        </svg>

        {hover !== null && (
          <Tooltip x={pad.l + band * hover + band / 2} y={y(byWeek[hover].total)}>
            <div className="mb-1 text-zinc-100">Week of {shortDate(byWeek[hover].week)}</div>
            {byWeek[hover].segs.length === 0 && <div className="text-zinc-500">nothing scheduled</div>}
            {[...byWeek[hover].segs].reverse().map((s) => (
              <div key={s.category} className="flex items-center gap-2">
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: swatch(s.category) }} />
                <span className="flex-1">{titleCase(s.category)}</span>
                <span className="tabular-nums text-zinc-100">{fmtHours(s.hours)}</span>
              </div>
            ))}
            {byWeek[hover].segs.length > 1 && (
              <div className="mt-1 flex border-t border-zinc-800 pt-1">
                <span className="flex-1 text-zinc-500">Total</span>
                <span className="tabular-nums text-zinc-100">{fmtHours(byWeek[hover].total)}</span>
              </div>
            )}
          </Tooltip>
        )}
        {empty && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-zinc-600">
            No blocks in the last {weeks.length} weeks
          </div>
        )}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Daily completion rate: cyan line, gaps on days with nothing scheduled
// ---------------------------------------------------------------------------

function CompletionChart({ data, today }: { data: AnalyticsData; today: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const days = useMemo(() => {
    const byDate = new Map(data.daily_completion.map((d) => [d.date, d]));
    return Array.from({ length: DAYS }, (_, i) => {
      const date = addDays(today, i - DAYS + 1);
      const d = byDate.get(date);
      return { date, completed: d?.completed ?? 0, total: d?.total ?? 0, rate: d && d.total > 0 ? d.completed / d.total : null };
    });
  }, [data, today]);

  const withData = days.filter((d) => d.rate !== null);
  const totals = withData.reduce((a, d) => ({ c: a.c + d.completed, t: a.t + d.total }), { c: 0, t: 0 });
  const overall = totals.t ? Math.round((totals.c / totals.t) * 100) : null;

  const H = 160;
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  const plotW = Math.max(120, w - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;
  const x = (i: number) => pad.l + (i / (DAYS - 1)) * plotW;
  const y = (r: number) => pad.t + plotH - r * plotH;

  // Line segments break across days with no blocks.
  const paths: string[] = [];
  let cur = "";
  days.forEach((d, i) => {
    if (d.rate === null) {
      if (cur) paths.push(cur);
      cur = "";
      return;
    }
    cur += `${cur ? "L" : "M"}${x(i).toFixed(1)},${y(d.rate).toFixed(1)}`;
  });
  if (cur) paths.push(cur);
  const isolated = days
    .map((d, i) => ({ d, i }))
    .filter(({ d, i }) => d.rate !== null && days[i - 1]?.rate == null && days[i + 1]?.rate == null);

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - rect.left) / rect.width) * (DAYS - 1));
    setHover(Math.max(0, Math.min(DAYS - 1, i)));
  };
  const h = hover !== null ? days[hover] : null;

  return (
    <Section
      title="Completion rate"
      aside={overall === null ? `last ${DAYS} days` : `last ${DAYS} days · ${overall}% of ${totals.t} blocks done`}
    >
      <div ref={ref} className="relative">
        <svg width={w} height={H} role="img" aria-label="Line chart of daily block completion rate">
          {[0, 0.5, 1].map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={pad.l + plotW} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#3f3f46" : "#27272a"} />
              <text x={pad.l - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="#71717a">
                {t * 100}%
              </text>
            </g>
          ))}
          {[0, Math.floor((DAYS - 1) / 2), DAYS - 1].map((i) => (
            <text
              key={i}
              x={x(i)}
              y={H - 6}
              textAnchor={i === 0 ? "start" : i === DAYS - 1 ? "end" : "middle"}
              fontSize={11}
              fill="#71717a"
            >
              {i === DAYS - 1 ? "today" : shortDate(days[i].date)}
            </text>
          ))}
          {paths.map((p, i) => (
            <path key={i} d={p} fill="none" stroke="#06b6d4" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {isolated.map(({ d, i }) => (
            <circle key={d.date} cx={x(i)} cy={y(d.rate ?? 0)} r={2.5} fill="#06b6d4" />
          ))}
          {h && hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + plotH} stroke="#52525b" strokeDasharray="2 3" />
              {h.rate !== null && <circle cx={x(hover)} cy={y(h.rate)} r={4} fill="#06b6d4" stroke="#18181b" strokeWidth={2} />}
            </g>
          )}
          <rect
            x={pad.l - 6}
            y={pad.t}
            width={plotW + 12}
            height={plotH}
            fill="transparent"
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
          />
        </svg>
        {h && hover !== null && (
          <Tooltip x={Math.min(Math.max(x(hover), 80), w - 80)} y={h.rate !== null ? y(h.rate) : pad.t + plotH / 2}>
            <div className="text-zinc-100">{shortDate(h.date)}</div>
            {h.rate === null ? (
              <div className="text-zinc-500">nothing scheduled</div>
            ) : (
              <div>
                <span className="tabular-nums text-zinc-100">{Math.round(h.rate * 100)}%</span> · {h.completed}/{h.total} blocks
              </div>
            )}
          </Tooltip>
        )}
        {withData.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-zinc-600">
            No blocks in the last {DAYS} days
          </div>
        )}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Goal progress: completed hours vs weekly target
// ---------------------------------------------------------------------------

function GoalProgressList({ data }: { data: AnalyticsData }) {
  const rows = data.goal_progress;
  return (
    <Section title="Goal progress" aside={`week of ${shortDate(data.progress_week)} · completed vs target`}>
      {rows.length === 0 ? (
        <p className="text-[12px] text-zinc-500">No active goals.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((g) => {
            const color = categoryColor(g.category);
            const hasTarget = g.target_hours > 0;
            const scale = hasTarget ? g.target_hours : Math.max(g.scheduled_hours, 1);
            const pct = hasTarget ? Math.round((g.actual_hours / g.target_hours) * 100) : null;
            const done = Math.min(1, g.actual_hours / scale);
            const planned = Math.min(1, g.scheduled_hours / scale);
            return (
              <div key={g.goal_id} className="flex flex-col gap-1">
                <div className="flex items-baseline gap-2 text-[13px]">
                  <span className="inline-block h-2 w-2 shrink-0 rounded-sm" style={{ background: color }} />
                  <span className="min-w-0 flex-1 truncate text-zinc-200" title={g.title}>
                    {g.title}
                  </span>
                  <span className="shrink-0 text-[12px] tabular-nums text-zinc-400">
                    {fmtHours(g.actual_hours)}
                    {hasTarget ? ` / ${fmtHours(g.target_hours)}` : " done"}
                    {g.scheduled_hours > g.actual_hours && (
                      <span className="text-zinc-600"> · {fmtHours(g.scheduled_hours)} planned</span>
                    )}
                  </span>
                  <span
                    className={`w-11 shrink-0 text-right text-[12px] tabular-nums ${
                      pct !== null && pct >= 100 ? "text-emerald-400" : "text-zinc-300"
                    }`}
                  >
                    {pct === null ? "—" : `${pct}%`}
                  </span>
                </div>
                <div
                  className="relative h-2 overflow-hidden rounded-full bg-zinc-800"
                  role="progressbar"
                  aria-label={`${g.title} progress`}
                  aria-valuenow={pct ?? undefined}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="absolute inset-y-0 left-0 rounded-full transition-all duration-150"
                    style={{ width: `${planned * 100}%`, background: withAlpha(color, 0.3) }}
                  />
                  <div
                    className="absolute inset-y-0 left-0 rounded-full transition-all duration-150"
                    style={{ width: `${done * 100}%`, background: color }}
                  />
                </div>
              </div>
            );
          })}
          <p className="text-[12px] text-zinc-600">Solid = completed blocks. Faded = scheduled but not yet done.</p>
        </div>
      )}
    </Section>
  );
}
