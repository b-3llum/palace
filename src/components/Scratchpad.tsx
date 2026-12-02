import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { obsidianUri } from "../lib/actions";
import { ResizeHandle, usePersistentSize } from "./ResizeHandle";

export interface ScratchpadProps {
  vaultName: string;
  onError: (message: string) => void;
  onOpenSettings: () => void;
}

const KEY = "scratchpad";
const maxScratchpad = () => Math.max(120, Math.round(window.innerHeight * 0.6));
const OPEN_KEY = "scratchpad:open";

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function readLS(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

const btn = "px-1.5 py-0.5 text-[12px] text-zinc-500 hover:text-zinc-300 transition-all duration-150 ease-out";

export function Scratchpad({ vaultName, onError, onOpenSettings }: ScratchpadProps): JSX.Element {
  const [text, setText] = useState<string>(() => readLS(KEY));
  const [open, setOpen] = useState<boolean>(() => readLS(OPEN_KEY) === "1");
  const [height, setHeight, resetHeight] = usePersistentSize("scratchpad", 200, 80, maxScratchpad);
  const [linkMode, setLinkMode] = useState(false);
  const [fileName, setFileName] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const latest = useRef(text);
  const dirty = useRef(false);
  const fbTimer = useRef<number | null>(null);

  function flush() {
    if (!dirty.current) return;
    try {
      localStorage.setItem(KEY, latest.current);
      dirty.current = false;
    } catch (e) {
      onError(`Could not save scratchpad: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    latest.current = text;
    dirty.current = true;
    const t = window.setTimeout(() => flushRef.current(), 300);
    return () => window.clearTimeout(t);
  }, [text]);

  useEffect(() => {
    // initial load is not a change; avoid rewriting identical content
    dirty.current = false;
    const h = () => flushRef.current();
    window.addEventListener("beforeunload", h);
    return () => {
      window.removeEventListener("beforeunload", h);
      flushRef.current();
      if (fbTimer.current) window.clearTimeout(fbTimer.current);
    };
  }, []);

  function toggle() {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  function flash(msg: string) {
    setFeedback(msg);
    if (fbTimer.current) window.clearTimeout(fbTimer.current);
    fbTimer.current = window.setTimeout(() => setFeedback(null), 1500);
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      flash("Copied");
    } catch (e) {
      onError(`Copy failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function confirmLink() {
    const name = fileName.trim() || `Scratchpad ${today()}`;
    await copy(obsidianUri(vaultName, name));
    setLinkMode(false);
  }

  function startLink() {
    setFileName(`Scratchpad ${today()}`);
    setLinkMode(true);
  }

  return (
    <div className="relative border-t border-zinc-800 bg-surface-1 flex flex-col shrink-0">
      {open && (
        <ResizeHandle
          axis="y"
          direction={-1}
          size={height}
          onResize={setHeight}
          onReset={resetHeight}
          label="Resize scratchpad"
          className="absolute inset-x-0 -top-[3px]"
        />
      )}
      <div className="h-8 flex items-center gap-2 px-3 text-[12px]">
        <button
          onClick={toggle}
          className="flex items-center gap-1.5 text-zinc-500 hover:text-zinc-300 transition-all duration-150 ease-out"
          aria-expanded={open}
        >
          <span>{open ? "▾" : "▸"}</span>
          <span>Scratchpad · {text.length} chars</span>
        </button>
        <div className="flex-1 flex items-center gap-2 justify-end min-w-0">
          {feedback && <span className="text-ok">{feedback}</span>}
          {linkMode && vaultName ? (
            <>
              <input
                autoFocus
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void confirmLink();
                  else if (e.key === "Escape") setLinkMode(false);
                }}
                placeholder="Note file name"
                className="rounded px-1.5 py-0.5 text-[13px] text-zinc-200 w-56"
              />
              <button className={`${btn} text-cyan-500`} onClick={() => void confirmLink()}>
                Copy
              </button>
              <button className={btn} onClick={() => setLinkMode(false)}>
                Cancel
              </button>
            </>
          ) : linkMode ? (
            <>
              <span className="text-warn">Set your Obsidian vault in Settings</span>
              <button
                className={btn}
                onClick={() => {
                  setLinkMode(false);
                  onOpenSettings();
                }}
              >
                Open Settings
              </button>
              <button className={btn} onClick={() => setLinkMode(false)}>
                Dismiss
              </button>
            </>
          ) : (
            <>
              <button className={btn} onClick={startLink}>
                Copy as Obsidian Link
              </button>
              <button className={btn} onClick={() => void copy(text)}>
                Copy text
              </button>
            </>
          )}
        </div>
      </div>
      {open && (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Quick notes..."
          spellCheck={false}
          style={{ height }}
          className="overflow-y-auto resize-none bg-transparent focus:bg-transparent focus:shadow-none border-0 border-t border-zinc-800 rounded-none text-zinc-300 text-[13px] p-3"
        />
      )}
    </div>
  );
}
