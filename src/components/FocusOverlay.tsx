import { useEffect, useState } from "react";
import type { JSX } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, FOCUS_EVENT } from "../lib/api";
import type { FocusStatus } from "../lib/types";
import { FocusMode } from "./FocusMode";

/**
 * Root of a `focus-overlay-*` window: one per covered monitor while focus mode
 * is active. Shows the focus clock (time, current task, elapsed).
 */
export function FocusOverlay(): JSX.Element {
  const [status, setStatus] = useState<FocusStatus | null>(null);

  useEffect(() => {
    document.documentElement.style.background = "#000000";
    document.body.style.background = "#000000";
    api.getFocusStatus().then(setStatus).catch(() => undefined);
    const unlisten = listen<FocusStatus>(FOCUS_EVENT, (e) => setStatus(e.payload));
    return () => {
      void unlisten.then((f) => f());
    };
  }, []);

  return <FocusMode startedAt={status?.started_at ?? null} />;
}
