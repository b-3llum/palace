// Session-only undo/redo for CRUD mutations (goals, milestones, blocks, links, tags).
//
// The recording wrappers in api.ts push an entry for every mutation: `undo`
// and `redo` call the plain CRUD commands again (delete, restore_row, or an
// update with the previous values), so every step still lands in changes_log
// and syncs like any other edit. Nothing here is persisted: a reload clears it.

import { useSyncExternalStore } from "react";

export interface UndoEntry {
  id: number;
  /** e.g. `delete "Deep work"`, shown as "Undid: …". */
  label: string;
  undo: () => Promise<unknown>;
  redo: () => Promise<unknown>;
}

export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

const MAX_ENTRIES = 50;

let undoStack: UndoEntry[] = [];
let redoStack: UndoEntry[] = [];
let nextId = 1;
/** Serializes undo/redo so a held-down Ctrl+Z cannot interleave operations. */
let queue: Promise<unknown> = Promise.resolve();
let snapshot: UndoState = computeState();
const listeners = new Set<() => void>();

function computeState(): UndoState {
  const u = undoStack[undoStack.length - 1];
  const r = redoStack[redoStack.length - 1];
  return { canUndo: !!u, canRedo: !!r, undoLabel: u?.label ?? null, redoLabel: r?.label ?? null };
}

function emit(): void {
  snapshot = computeState();
  for (const l of listeners) l();
}

function dataChanged(): void {
  window.dispatchEvent(new Event("palace:data-changed"));
}

/** Pushes an entry (clearing the redo stack). Returns its id. */
export function record(label: string, undo: () => Promise<unknown>, redo: () => Promise<unknown>): number {
  const id = nextId++;
  undoStack.push({ id, label, undo, redo });
  if (undoStack.length > MAX_ENTRIES) undoStack = undoStack.slice(-MAX_ENTRIES);
  redoStack = [];
  emit();
  return id;
}

/** Id of the most recent entry (e.g. to offer "Undo" on a delete toast). */
export function lastEntryId(): number | null {
  return undoStack[undoStack.length - 1]?.id ?? null;
}

function run<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => undefined);
  return p;
}

/**
 * Undoes the newest entry. Resolves to it, or null if there was nothing to undo.
 * On failure the entry is dropped (the data moved on, e.g. through sync) and the error rethrown.
 */
export function undo(): Promise<UndoEntry | null> {
  return run(async () => {
    const e = undoStack.pop();
    if (!e) return null;
    emit();
    try {
      await e.undo();
    } finally {
      dataChanged();
    }
    redoStack.push(e);
    emit();
    return e;
  });
}

export function redo(): Promise<UndoEntry | null> {
  return run(async () => {
    const e = redoStack.pop();
    if (!e) return null;
    emit();
    try {
      await e.redo();
    } finally {
      dataChanged();
    }
    undoStack.push(e);
    emit();
    return e;
  });
}

/** Undoes one specific entry, even if newer ones were recorded since (it then leaves the stack). */
export function undoEntry(id: number): Promise<UndoEntry | null> {
  return run(async () => {
    const i = undoStack.findIndex((e) => e.id === id);
    if (i === -1) return null;
    const [e] = undoStack.splice(i, 1);
    const wasTop = i === undoStack.length;
    emit();
    try {
      await e.undo();
    } finally {
      dataChanged();
    }
    if (wasTop) {
      redoStack.push(e);
      emit();
    }
    return e;
  });
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useUndoState(): UndoState {
  return useSyncExternalStore(subscribe, () => snapshot);
}
