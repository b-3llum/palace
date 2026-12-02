import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { obsidianUri } from "../lib/actions";

export interface ScratchpadProps {
  vaultName: string;
  onError: (message: string) => void;
  onOpenSettings: () => void;
}

const KEY = "scratchpad";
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

const btn =
  "border border-line rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg hover:border-line-strong bg-surface-2";

export function Scratchpad({ vaultName, onError, onOpenSettings }: ScratchpadProps): JSX.Element {
  const [text, setText] = useState<string>(() => readLS(KEY));
  const [open, setOpen] = useState<boolean>(() => readLS(OPEN_KEY) === "1");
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
    <div className="border-t border-line-strong bg-surface-1 flex flex-col shrink-0">
      <div className="h-7 flex items-center gap-2 px-3 text-xs">
        <button onClick={toggle} className="flex items-center gap-1.5 text-fg-muted hover:text-fg" aria-expanded={open}>
          <span>{open ? "▾" : "▸"}</span>
          <span className="font-semibold">Scratchpad</span>
        </button>
        <span className="text-fg-dim">{text.length} chars</span>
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
                className="bg-surface-0 border border-line rounded px-1.5 py-0.5 text-xs text-fg w-56 focus:outline-none focus:border-accent"
              />
              <button className={`${btn} text-accent`} onClick={() => void confirmLink()}>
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
          className="h-[192px] resize-none bg-surface-0 text-fg text-sm p-3 border-t border-line focus:outline-none placeholder:text-fg-dim"
        />
      )}
    </div>
  );
}
