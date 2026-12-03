import { useMemo, useRef, useState } from "react";
import type { JSX } from "react";

/** Same normalization as the backend (crud.rs::normalize_tag). */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim().toLowerCase().split(/\s+/).filter(Boolean).join("-").slice(0, 32);
}

export interface TagInputProps {
  tags: string[];
  /** Existing tags for autocomplete (most used first). */
  suggestions: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
}

/** Pills with ×, plus an input: Enter / comma adds, Backspace on empty removes the last. */
export function TagInput({ tags, suggestions, onChange, disabled }: TagInputProps): JSX.Element {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  /** Highlighted suggestion; -1 until the arrow keys pick one (Enter then adds the typed text). */
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);

  const query = normalizeTag(text);
  const matches = useMemo(
    () => suggestions.filter((s) => !tags.includes(s) && (!query || s.includes(query))).slice(0, 6),
    [suggestions, tags, query],
  );

  const add = (raw: string) => {
    const t = normalizeTag(raw);
    setText("");
    setActive(-1);
    if (!t || tags.includes(t)) return;
    onChange([...tags, t]);
  };

  return (
    <div className="relative">
      <div
        className="flex min-h-[28px] flex-wrap items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5"
        onClick={() => inputRef.current?.focus()}
      >
        {tags.map((t) => (
          <span key={t} className="flex items-center gap-0.5 rounded bg-zinc-700 py-px pr-0.5 pl-1.5 text-[11px] text-zinc-200">
            #{t}
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove tag ${t}`}
              onClick={(e) => {
                e.stopPropagation();
                onChange(tags.filter((x) => x !== t));
              }}
              className="rounded px-0.5 leading-none text-zinc-400 transition-colors duration-150 hover:bg-zinc-600 hover:text-zinc-100"
            >
              ×
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          value={text}
          disabled={disabled}
          placeholder={tags.length ? "" : "Add tags…"}
          aria-label="Add tag"
          onChange={(e) => {
            const v = e.target.value;
            if (v.endsWith(",")) add(v.slice(0, -1));
            else {
              setText(v);
              setOpen(true);
              setActive(-1);
            }
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            if (text.trim()) add(text);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              if (open && active >= 0 && matches[active]) add(matches[active]);
              else if (text.trim()) add(text);
            } else if (e.key === "Backspace" && !text && tags.length) {
              onChange(tags.slice(0, -1));
            } else if (e.key === "ArrowDown" && matches.length) {
              e.preventDefault();
              setOpen(true);
              setActive((i) => (i + 1) % matches.length);
            } else if (e.key === "ArrowUp" && matches.length) {
              e.preventDefault();
              setActive((i) => (i <= 0 ? matches.length - 1 : i - 1));
            } else if (e.key === "Escape" && open && (text || matches.length)) {
              e.stopPropagation();
              setOpen(false);
              setText("");
            }
          }}
          className="min-w-[5rem] flex-1 !border-0 !bg-transparent px-1 py-0.5 text-[13px] text-zinc-200 outline-none !ring-0"
        />
      </div>
      {open && matches.length > 0 && (
        <ul
          role="listbox"
          className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800 py-1 shadow-xl shadow-black/40"
        >
          {matches.map((m, i) => (
            <li key={m} role="option" aria-selected={i === active}>
              <button
                type="button"
                // mousedown: pick before the input's blur closes the list
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(m);
                }}
                className={`block w-full px-2 py-1 text-left text-[12px] transition-colors duration-150 ${
                  i === active ? "bg-zinc-700 text-zinc-100" : "text-zinc-300 hover:bg-zinc-700"
                }`}
              >
                #{m}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
