// HTML5 drag-and-drop contract between GoalDrawer (source) and TimeBlockMatrix (target).
import type { DragEvent as ReactDragEvent } from "react";

export const MILESTONE_MIME = "application/x-palace-milestone";

export interface MilestoneDragPayload {
  milestone_id: string;
  goal_id: string;
  title: string;
}

type AnyDragEvent = DragEvent | ReactDragEvent;

export function setMilestoneDrag(e: AnyDragEvent, p: MilestoneDragPayload): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.setData(MILESTONE_MIME, JSON.stringify(p));
  e.dataTransfer.setData("text/plain", p.title);
  e.dataTransfer.effectAllowed = "copy";
}

export function readMilestoneDrag(e: AnyDragEvent): MilestoneDragPayload | null {
  const raw = e.dataTransfer?.getData(MILESTONE_MIME);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MilestoneDragPayload;
  } catch {
    return null;
  }
}

/** Usable during dragover (when getData is not yet readable). */
export function isMilestoneDrag(e: AnyDragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(MILESTONE_MIME);
}
