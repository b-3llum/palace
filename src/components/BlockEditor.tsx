import { forwardRef, useEffect, useRef, useState } from "react";
import type { CSSProperties, JSX } from "react";
import { announceDataChanged, api, errorMessage } from "../lib/api";
import { guessActionType } from "../lib/actions";
import { WEEKDAY_SHORT, addDays, durationLabel, isOvernight, weekStart, weekdayIndex } from "../lib/time";
import type { BlockLink, Goal, LinkActionType, Recurrence, ScheduleBlock } from "../lib/types";
import { DatePicker } from "./DatePicker";
import { LINK_ICONS } from "./LinkChips";
import { TagInput } from "./TagInput";

export interface BlockEditorProps {
  block: ScheduleBlock;
  links: BlockLink[];
  goals: Goal[];
  style: CSSProperties;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
  onError: (message: string) => void;
  /** Open with the "Make recurring" form expanded (context menu). */
  initialRecurringOpen?: boolean;
  /** "Duplicate to…": copy this block onto the chosen date. */
  onDuplicate?: (date: string) => void;
}

const FIELD =
  "w-full rounded px-1.5 py-1 text-[13px] text-fg";
const BTN =
  "rounded border border-line-strong bg-surface-2 px-2 py-1 text-xs text-fg-muted hover:text-fg disabled:opacity-50";

const TYPES: LinkActionType[] = ["uri", "shell", "obsidian"];

const RECURRENCES: { value: Recurrence; label: string }[] = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays (Mon–Fri)" },
  { value: "weekly", label: "Weekly" },
  { value: "custom", label: "Custom days" },
];

/** "Make recurring": turns the block into a template and fills the rest of its week. */
function RecurringForm({
  block,
  initialOpen,
  onDone,
  onError,
}: {
  block: ScheduleBlock;
  initialOpen?: boolean;
  onDone: () => Promise<void>;
  onError: (m: string) => void;
}) {
  const ownDay = weekdayIndex(block.date);
  const [open, setOpen] = useState(!!initialOpen);
  const [recurrence, setRecurrence] = useState<Recurrence>("weekdays");
  const [days, setDays] = useState<Set<number>>(() => new Set([ownDay]));
  const [busy, setBusy] = useState(false);

  if (block.template_id) {
    return (
      <div className="flex items-center gap-1.5 border-t border-line pt-2 text-fg-muted">
        <span aria-hidden>↻</span>
        <span>Recurring block · pause or delete the series in Settings → General</span>
      </div>
    );
  }
  if (!open) {
    return (
      <div className="border-t border-line pt-2">
        <button type="button" className={BTN} onClick={() => setOpen(true)}>
          ↻ Make recurring
        </button>
      </div>
    );
  }

  const create = async () => {
    if (recurrence === "custom" && days.size === 0) {
      onError("Pick at least one day.");
      return;
    }
    setBusy(true);
    try {
      const t = await api.createBlockTemplate({
        task_name: block.task_name,
        goal_id: block.goal_id,
        milestone_id: block.milestone_id,
        start_time: block.start_time,
        end_time: block.end_time,
        recurrence,
        days_of_week:
          recurrence === "weekly"
            ? String(ownDay)
            : recurrence === "custom"
              ? [...days].sort((a, b) => a - b).join(",")
              : null,
      });
      // This block becomes the series' instance for its own date (so it is not duplicated).
      await api.updateBlock(block.id, { template_id: t.id });
      const mon = weekStart(block.date);
      await api.generateRecurringBlocks(mon, addDays(mon, 6));
      announceDataChanged();
      await onDone();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-2">
      <div className="text-[10px] uppercase tracking-wider text-fg-dim">Repeat</div>
      <select className={FIELD} value={recurrence} onChange={(e) => setRecurrence(e.target.value as Recurrence)}>
        {RECURRENCES.map((r) => (
          <option key={r.value} value={r.value}>
            {r.value === "weekly" ? `Weekly on ${WEEKDAY_SHORT[ownDay]}` : r.label}
          </option>
        ))}
      </select>
      {recurrence === "custom" && (
        <div className="flex gap-1">
          {WEEKDAY_SHORT.map((d, i) => {
            const on = days.has(i);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setDays((cur) => {
                    const next = new Set(cur);
                    if (next.has(i)) next.delete(i);
                    else next.add(i);
                    return next;
                  })
                }
                className={`flex-1 rounded border px-0 py-0.5 text-[11px] transition-colors duration-150 ${
                  on ? "border-cyan-600 bg-cyan-950 text-cyan-300" : "border-line-strong text-fg-muted hover:bg-surface-3"
                }`}
              >
                {d.slice(0, 2)}
              </button>
            );
          })}
        </div>
      )}
      <div className="text-fg-dim">
        {block.start_time}–{block.end_time} · new copies start today and are created as you browse weeks.
      </div>
      <div className="flex justify-end gap-1">
        <button type="button" className={BTN} onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button type="button" className={BTN} disabled={busy} onClick={() => void create()}>
          {busy ? "Creating…" : "Create series"}
        </button>
      </div>
    </div>
  );
}

interface LinkFormProps {
  initial?: BlockLink;
  submitLabel: string;
  onSubmit: (v: { label: string; target: string; type: LinkActionType }) => Promise<void>;
  onCancel?: () => void;
}

function LinkForm({ initial, submitLabel, onSubmit, onCancel }: LinkFormProps): JSX.Element {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [target, setTarget] = useState(initial?.target_uri ?? "");
  const [type, setType] = useState<LinkActionType>(initial?.action_type ?? "uri");
  const [touched, setTouched] = useState(!!initial);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const t = target.trim();
    if (!t) return;
    setBusy(true);
    try {
      await onSubmit({ label: label.trim() || t, target: t, type });
      if (!initial) {
        setLabel("");
        setTarget("");
        setType("uri");
        setTouched(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex flex-col gap-1"
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <div className="flex gap-1">
        <input className={FIELD} placeholder="label" value={label} onChange={(e) => setLabel(e.target.value)} />
        <select
          className={`${FIELD} !w-24 shrink-0`}
          value={type}
          onChange={(e) => {
            setType(e.target.value as LinkActionType);
            setTouched(true);
          }}
        >
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>
      <div className="flex gap-1">
        <input
          className={FIELD}
          placeholder="target (url, command, obsidian://...)"
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            if (!touched) setType(guessActionType(e.target.value));
          }}
        />
        <button type="button" className={BTN} disabled={busy || !target.trim()} onClick={() => void submit()}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className={BTN} onClick={onCancel}>
            ×
          </button>
        )}
      </div>
    </div>
  );
}

export const BlockEditor = forwardRef<HTMLDivElement, BlockEditorProps>(function BlockEditor(
  { block, links, goals, style, onClose, onChanged, onError, initialRecurringOpen, onDuplicate },
  ref,
) {
  const [name, setName] = useState(block.task_name);
  const [goalId, setGoalId] = useState(block.goal_id ?? "");
  const [start, setStart] = useState(block.start_time);
  const [end, setEnd] = useState(block.end_time);
  const [completed, setCompleted] = useState(block.completed);
  const [notes, setNotes] = useState(block.reflection_notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingLink, setEditingLink] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>(block.tags);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const dupBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => setTags(block.tags), [block.tags]);
  useEffect(() => {
    api.listTags().then(setTagSuggestions).catch(() => undefined);
  }, []);

  const changeTags = async (next: string[]) => {
    const before = tags;
    setTags(next);
    try {
      setTags(await api.setBlockTags(block.id, next));
      await onChanged();
    } catch (e) {
      setTags(before);
      onError(errorMessage(e));
    }
  };

  const overnight = !!start && !!end && isOvernight(start, end);

  const save = async () => {
    if (!start || !end || start === end) {
      setError("Start and end must differ.");
      return;
    }
    if (!name.trim()) {
      setError("Task name is required.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api.updateBlock(block.id, {
        task_name: name.trim(),
        goal_id: goalId || null,
        start_time: start,
        end_time: end,
        completed,
        reflection_notes: notes.trim() ? notes : null,
      });
      await onChanged();
      onClose();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteBlock(block.id);
      await onChanged();
      onClose();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const linkOp = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await onChanged();
    } catch (e) {
      onError(errorMessage(e));
    }
  };

  return (
    <div
      ref={ref}
      style={style}
      data-block-editor
      className="z-30 flex w-80 flex-col gap-2 rounded border border-line-strong bg-surface-1 p-3 text-xs text-fg shadow-2xl"
      onClick={(e) => e.stopPropagation()}
    >
      <input
        className={`${FIELD} text-sm font-semibold`}
        value={name}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
        }}
        placeholder="Task name"
      />
      <TagInput tags={tags} suggestions={tagSuggestions} onChange={(t) => void changeTags(t)} />
      <label className="flex items-center gap-2 text-fg-muted">
        <span className="w-10 shrink-0">Goal</span>
        <select className={FIELD} value={goalId} onChange={(e) => setGoalId(e.target.value)}>
          <option value="">— none —</option>
          {goals.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-2 text-fg-muted">
        <span className="w-10 shrink-0">Time</span>
        <input type="time" step={900} className={FIELD} value={start} onChange={(e) => setStart(e.target.value)} />
        <span>→</span>
        <input type="time" step={900} className={FIELD} value={end} onChange={(e) => setEnd(e.target.value)} />
      </div>
      {overnight && start !== end && (
        <div className="pl-12 text-fg-dim">
          Ends the next day · {durationLabel(start, end)}
        </div>
      )}
      <label className="flex items-center gap-2 text-fg-muted">
        <input type="checkbox" checked={completed} onChange={(e) => setCompleted(e.target.checked)} />
        Completed
      </label>
      <textarea
        className={`${FIELD} h-16 resize-y`}
        placeholder="Reflection notes"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />

      <div className="flex flex-col gap-1 border-t border-line pt-2">
        <div className="text-[10px] uppercase tracking-wider text-fg-dim">Links</div>
        {links.map((l) =>
          editingLink === l.id ? (
            <LinkForm
              key={l.id}
              initial={l}
              submitLabel="ok"
              onCancel={() => setEditingLink(null)}
              onSubmit={async (v) => {
                await linkOp(() =>
                  api.updateLink(l.id, { label: v.label, target_uri: v.target, action_type: v.type }),
                );
                setEditingLink(null);
              }}
            />
          ) : (
            <div key={l.id} className="flex items-center gap-1.5">
              <span aria-hidden className="shrink-0 text-fg-muted">
                {LINK_ICONS[l.action_type]}
              </span>
              <span className="truncate text-fg" title={l.target_uri}>
                {l.label}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-dim">{l.target_uri}</span>
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => setEditingLink(l.id)}>
                edit
              </button>
              <button
                type="button"
                className="text-fg-muted hover:text-danger"
                onClick={() => void linkOp(() => api.deleteLink(l.id))}
              >
                ×
              </button>
            </div>
          ),
        )}
        <LinkForm
          submitLabel="Add"
          onSubmit={(v) =>
            linkOp(() =>
              api.createLink({ block_id: block.id, label: v.label, action_type: v.type, target_uri: v.target }),
            )
          }
        />
      </div>

      <RecurringForm
        block={block}
        initialOpen={initialRecurringOpen}
        onError={onError}
        onDone={async () => {
          await onChanged();
        }}
      />

      {onDuplicate && (
        <div className="relative border-t border-line pt-2">
          <button ref={dupBtnRef} type="button" className={BTN} aria-expanded={picking} onClick={() => setPicking((p) => !p)}>
            ⧉ Duplicate to…
          </button>
          {picking && (
            <DatePicker
              className="mt-2"
              value={block.date}
              goals={goals}
              anchorRef={dupBtnRef}
              title="Copy this block (time, goal, tags, links) to:"
              onSelect={(d) => {
                setPicking(false);
                onDuplicate(d);
              }}
              onClose={() => setPicking(false)}
            />
          )}
        </div>
      )}

      {error && <div className="text-danger">{error}</div>}
      <div className="flex items-center justify-between border-t border-line pt-2">
        <button
          type="button"
          disabled={busy}
          className={`rounded border px-2 py-1 text-xs disabled:opacity-50 ${
            confirmDelete ? "border-danger bg-danger text-surface-0" : "border-line-strong text-danger hover:border-danger"
          }`}
          onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}
          onBlur={() => setConfirmDelete(false)}
        >
          {confirmDelete ? "Confirm delete" : "Delete"}
        </button>
        <div className="flex gap-1">
          <button type="button" className={BTN} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            className="rounded bg-accent px-3 py-1 text-xs font-semibold text-surface-0 hover:bg-accent-strong disabled:opacity-50"
            onClick={() => void save()}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
});
