import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX, PointerEvent as ReactPointerEvent } from "react";

/**
 * A size in px persisted to localStorage, clamped to [min, max].
 * `max` may be a function so it can follow the window size.
 */
export function usePersistentSize(
  key: string,
  initial: number,
  min: number,
  max: number | (() => number),
): [number, (v: number) => void, () => void] {
  const maxOf = useCallback(() => (typeof max === "function" ? max() : max), [max]);
  const clamp = useCallback((v: number) => Math.round(Math.min(Math.max(v, min), Math.max(min, maxOf()))), [min, maxOf]);
  const [size, setSize] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(`size:${key}`));
      return v > 0 ? clamp(v) : clamp(initial);
    } catch {
      return clamp(initial);
    }
  });
  const set = useCallback(
    (v: number) => {
      const c = clamp(v);
      setSize(c);
      try {
        localStorage.setItem(`size:${key}`, String(c));
      } catch {
        /* ignore */
      }
    },
    [clamp, key],
  );
  const reset = useCallback(() => set(initial), [set, initial]);

  // Re-clamp when the window shrinks.
  useEffect(() => {
    const onResize = () => setSize((s) => clamp(s));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clamp]);

  return [size, set, reset];
}

export interface ResizeHandleProps {
  /** "x" = drag horizontally (vertical bar), "y" = drag vertically (horizontal bar). */
  axis: "x" | "y";
  size: number;
  onResize: (next: number) => void;
  /** +1: dragging right/down grows; -1: dragging left/up grows. */
  direction: 1 | -1;
  /** Double-click restores the default. */
  onReset?: () => void;
  /** Extra positioning classes (e.g. "absolute left-0 inset-y-0"). */
  className?: string;
  label: string;
}

/** Thin drag handle; highlights on hover/drag. Double-click resets. */
export function ResizeHandle({ axis, size, onResize, direction, onReset, className = "", label }: ResizeHandleProps): JSX.Element {
  const [dragging, setDragging] = useState(false);
  const start = useRef({ pos: 0, size: 0 });

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    start.current = { pos: axis === "x" ? e.clientX : e.clientY, size };
    setDragging(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    const move = (ev: PointerEvent) => {
      const pos = axis === "x" ? ev.clientX : ev.clientY;
      onResize(start.current.size + (pos - start.current.pos) * direction);
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setDragging(false);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      title={`${label} (double-click to reset)`}
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      className={`group z-30 touch-none ${axis === "x" ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize"} ${className}`}
    >
      <div
        className={`pointer-events-none transition-all duration-150 ease-out ${
          axis === "x" ? "mx-auto h-full w-px" : "my-auto h-px w-full"
        } ${dragging ? "bg-cyan-500" : "bg-transparent group-hover:bg-cyan-500/60"}`}
        style={axis === "x" ? undefined : { marginTop: 2 }}
      />
    </div>
  );
}
