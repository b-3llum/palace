// Time-grid geometry shared by the day view (TimeBlockMatrix) and the week view.
import { DAY_END_MIN, DAY_START_MIN, SLOT_MIN } from "./time";

export const SLOT_PX = 34;
export const PX_PER_MIN = SLOT_PX / SLOT_MIN;
export const SLOT_COUNT = (DAY_END_MIN - DAY_START_MIN) / SLOT_MIN;
export const TOTAL_PX = SLOT_COUNT * SLOT_PX;

export const yOf = (min: number) => (min - DAY_START_MIN) * PX_PER_MIN;
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const slotStart = (i: number) => DAY_START_MIN + i * SLOT_MIN;

export interface Placement {
  col: number;
  cols: number;
}

/** Interval-graph column assignment: overlapping clusters share columns side by side. */
export function layoutColumns(items: { id: string; s: number; e: number }[]): Map<string, Placement> {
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
