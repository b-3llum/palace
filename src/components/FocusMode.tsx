import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { api } from "../lib/api";
import type { ScheduleBlock } from "../lib/types";
import { formatElapsed, isOvernight, isoDate, nowMinutes, toMinutes } from "../lib/time";

export interface FocusModeProps {
  startedAt: string | null;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function FocusMode({ startedAt }: FocusModeProps): JSX.Element {
  const [now, setNow] = useState(() => new Date());
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [cursorHidden, setCursorHidden] = useState(false);
  const mountRef = useRef(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .getBlocksForDate(isoDate())
        .then((b) => alive && setBlocks(b))
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void api.exitFocus().catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let timer = window.setTimeout(() => setCursorHidden(true), 3000);
    const onMove = () => {
      setCursorHidden(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setCursorHidden(true), 3000);
    };
    window.addEventListener("mousemove", onMove);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.clearTimeout(timer);
    };
  }, []);

  const nowMin = nowMinutes(now);
  const live = blocks
    .filter((b) => !b.deleted_at)
    .sort((a, b) => toMinutes(a.start_time) - toMinutes(b.start_time));
  // An overnight block (23:00–02:00) is active from its start until midnight on its own day.
  const active = live.find(
    (b) => toMinutes(b.start_time) <= nowMin && (isOvernight(b.start_time, b.end_time) || nowMin < toMinutes(b.end_time)),
  );
  const next = live.find((b) => toMinutes(b.start_time) > nowMin);

  const parsed = startedAt ? Date.parse(startedAt) : NaN;
  const startMs = Number.isNaN(parsed) ? mountRef.current : parsed;
  const elapsed = (now.getTime() - startMs) / 1000;

  return (
    <div
      className="flex flex-col items-center justify-center text-white select-none"
      style={{
        position: "fixed",
        inset: 0,
        background: "#000000",
        cursor: cursorHidden ? "none" : "default",
      }}
    >
      <div
        className="font-mono leading-none"
        style={{ fontSize: "clamp(6rem, 18vw, 16rem)", fontVariantNumeric: "tabular-nums", color: "#fff" }}
      >
        {pad(now.getHours())}
        <span style={{ opacity: now.getSeconds() % 2 === 0 ? 1 : 0.25 }}>:</span>
        {pad(now.getMinutes())}
      </div>
      <div className="mt-10 text-center">
        {active ? (
          <>
            <div className="text-[2.5rem] leading-tight text-white">{active.task_name}</div>
            <div className="mt-2 text-sm text-fg-dim">
              {active.start_time} – {active.end_time}
            </div>
          </>
        ) : (
          <div className="text-3xl text-fg-muted">No active task</div>
        )}
        {next && (
          <div className="mt-4 text-sm text-fg-dim">
            Next: {next.task_name} at {next.start_time}
          </div>
        )}
      </div>
      <div
        className="mt-10 text-xl text-fg-muted"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {formatElapsed(elapsed)}
      </div>
      <button
        type="button"
        onClick={() => void api.exitFocus().catch(() => {})}
        className="absolute bottom-6 right-6 rounded border border-line-strong px-3 py-1 text-xs text-fg-muted opacity-15 transition-opacity hover:opacity-100"
        style={{ background: "transparent" }}
      >
        Exit Focus
      </button>
    </div>
  );
}
