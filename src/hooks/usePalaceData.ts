import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { BlockLink, Goal, Milestone, ScheduleBlock } from "../lib/types";

export interface PalaceData {
  goals: Goal[];
  milestones: Milestone[];
  blocks: ScheduleBlock[];
  links: BlockLink[];
  /** Ids of milestones not yet tied to a block on `date` (incomplete, live goals only). */
  unscheduledIds: Set<string>;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

/** Loads everything the dashboard needs for one date. Call `reload()` after any mutation. */
export function usePalaceData(date: string): PalaceData {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [links, setLinks] = useState<BlockLink[]>([]);
  const [unscheduledIds, setUnscheduledIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const gen = ++generation.current;
    try {
      const [g, m, b, l, u] = await Promise.all([
        api.listGoals(),
        api.listMilestones(),
        api.getBlocksForDate(date),
        api.getLinksForDate(date),
        api.getUnscheduledMilestones(date),
      ]);
      if (gen !== generation.current) return; // a newer reload superseded this one
      setGoals(g);
      setMilestones(m);
      setBlocks(b);
      setLinks(l);
      setUnscheduledIds(new Set(u.map((x) => x.id)));
      setError(null);
    } catch (e) {
      if (gen === generation.current) setError(errorMessage(e));
    } finally {
      if (gen === generation.current) setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  // Pick up rows written by the sync engine.
  useEffect(() => {
    const onSync = () => void reload();
    window.addEventListener("palace:data-changed", onSync);
    return () => window.removeEventListener("palace:data-changed", onSync);
  }, [reload]);

  return { goals, milestones, blocks, links, unscheduledIds, loading, error, reload };
}
