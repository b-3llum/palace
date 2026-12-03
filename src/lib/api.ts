// Typed wrappers around every Tauri command (see src-tauri/src/lib.rs).
// Commands use `rename_all = "snake_case"`, so argument keys are snake_case.
// Rejections are plain strings (AppError serializes to its message).

import { invoke } from "@tauri-apps/api/core";
import type * as T from "./types";
import { record } from "./undo";

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}

/** Window event carrying a non-fatal warning string (e.g. block overlap) for a toast. */
export const WARNING_EVENT = "palace:warning";

function surfaceWarning(b: T.BlockMutation): T.BlockMutation {
  if (b.warning) window.dispatchEvent(new CustomEvent<string>(WARNING_EVENT, { detail: b.warning }));
  return b;
}

/** Tells every data hook to reload (same event the sync engine fires). */
export function announceDataChanged(): void {
  window.dispatchEvent(new Event("palace:data-changed"));
}

/** Every command, unwrapped. Mutations here are NOT recorded for undo. */
export const raw = {
  // goals
  createGoal: (goal: T.NewGoal) => invoke<T.Goal>("create_goal", { goal }),
  updateGoal: (id: string, patch: T.GoalPatch) => invoke<T.Goal>("update_goal", { id, patch }),
  deleteGoal: (id: string) => invoke<void>("delete_goal", { id }),
  listGoals: (status?: T.GoalStatus) => invoke<T.Goal[]>("list_goals", { status: status ?? null }),
  getGoal: (id: string) => invoke<T.Goal>("get_goal", { id }),

  // milestones
  createMilestone: (milestone: T.NewMilestone) => invoke<T.Milestone>("create_milestone", { milestone }),
  updateMilestone: (id: string, patch: T.MilestonePatch) =>
    invoke<T.Milestone>("update_milestone", { id, patch }),
  deleteMilestone: (id: string) => invoke<void>("delete_milestone", { id }),
  listMilestones: () => invoke<T.Milestone[]>("list_milestones"),
  getMilestone: (id: string) => invoke<T.Milestone>("get_milestone", { id }),
  getMilestonesForGoal: (goal_id: string) => invoke<T.Milestone[]>("get_milestones_for_goal", { goal_id }),
  getUnscheduledMilestones: (date: string) => invoke<T.Milestone[]>("get_unscheduled_milestones", { date }),

  // schedule blocks
  /** Overlaps are allowed; a warning toast is raised via WARNING_EVENT. */
  createBlock: (block: T.NewBlock) => invoke<T.BlockMutation>("create_block", { block }).then(surfaceWarning),
  updateBlock: (id: string, patch: T.BlockPatch) =>
    invoke<T.BlockMutation>("update_block", { id, patch }).then(surfaceWarning),
  deleteBlock: (id: string) => invoke<void>("delete_block", { id }),
  listBlocks: (from?: string, to?: string) =>
    invoke<T.ScheduleBlock[]>("list_blocks", { from: from ?? null, to: to ?? null }),
  getBlock: (id: string) => invoke<T.ScheduleBlock>("get_block", { id }),
  getBlocksForDate: (date: string) => invoke<T.ScheduleBlock[]>("get_blocks_for_date", { date }),
  /** Copy (times, goal, milestone, tags, links) onto `date` as a fresh, uncompleted one-off block. */
  duplicateBlock: (id: string, date: string) =>
    invoke<T.BlockMutation>("duplicate_block", { id, date }).then(surfaceWarning),

  // block tags
  /** Replaces the block's tags; returns them normalized (lowercase, sorted). */
  setBlockTags: (block_id: string, tags: string[]) => invoke<string[]>("set_block_tags", { block_id, tags }),
  /** Tags in use on live blocks, most used first. */
  listTags: () => invoke<string[]>("list_tags"),
  getBlocksByTag: (tag: string) => invoke<T.ScheduleBlock[]>("get_blocks_by_tag", { tag }),

  /** Un-deletes a soft-deleted row (and children deleted with it). Used by undo. */
  restoreRow: (entity: RestorableEntity, id: string) => invoke<void>("restore_row", { entity, id }),

  // block links
  createLink: (link: T.NewLink) => invoke<T.BlockLink>("create_link", { link }),
  updateLink: (id: string, patch: T.LinkPatch) => invoke<T.BlockLink>("update_link", { id, patch }),
  deleteLink: (id: string) => invoke<void>("delete_link", { id }),
  listLinks: (block_id?: string) => invoke<T.BlockLink[]>("list_links", { block_id: block_id ?? null }),
  getLink: (id: string) => invoke<T.BlockLink>("get_link", { id }),
  getLinksForDate: (date: string) => invoke<T.BlockLink[]>("get_links_for_date", { date }),

  // recurring block templates
  createBlockTemplate: (template: T.NewTemplate) => invoke<T.BlockTemplate>("create_block_template", { template }),
  updateBlockTemplate: (id: string, patch: T.TemplatePatch) =>
    invoke<T.BlockTemplate>("update_block_template", { id, patch }),
  deleteBlockTemplate: (id: string) => invoke<void>("delete_block_template", { id }),
  listBlockTemplates: () => invoke<T.BlockTemplate[]>("list_block_templates"),
  /** Creates missing instances of active templates in [from_date, to_date]; returns the new blocks. */
  generateRecurringBlocks: (from_date: string, to_date: string) =>
    invoke<T.ScheduleBlock[]>("generate_recurring_blocks", { from_date, to_date }),

  // analytics
  getAnalytics: (from_date: string, to_date: string) => invoke<T.Analytics>("get_analytics", { from_date, to_date }),

  // notifications
  /** Per-block reminder on top of the global setting (in memory until restart). 0 cancels. */
  scheduleNotification: (block_id: string, minutes_before: number) =>
    invoke<void>("schedule_notification", { block_id, minutes_before }),

  // export / import
  exportData: () => invoke<T.PalaceExport>("export_data"),
  /** Inserts rows whose ids are new; existing ids are skipped. */
  importData: (json: T.PalaceExport | string) => invoke<T.ImportResult>("import_data", { json }),
  exportDataToFile: (path: string) => invoke<number>("export_data_to_file", { path }),
  readImportFile: (path: string) => invoke<string>("read_import_file", { path }),

  // settings
  getSettings: () => invoke<T.Settings>("get_settings"),
  saveSettings: (settings: T.Settings) => invoke<T.Settings>("save_settings", { settings }),

  // focus chamber
  /** lockAll: undefined = the configured default mode. */
  enterFocus: (lockAll?: boolean) => invoke<T.FocusStatus>("enter_focus", { lock_all: lockAll ?? null }),
  exitFocus: () => invoke<T.FocusStatus>("exit_focus"),
  getFocusStatus: () => invoke<T.FocusStatus>("get_focus_status"),
  listMonitors: () => invoke<T.MonitorInfo[]>("list_monitors"),

  // ai bridge
  decomposeGoal: (goal_text: string) => invoke<T.Subtask[]>("decompose_goal", { goal_text }),
  synthesizeSchedule: (date: string, tasks: T.Subtask[]) =>
    invoke<T.ProposedBlock[]>("synthesize_schedule", { date, tasks }),
  generateDailyReview: (date: string) => invoke<string>("generate_daily_review", { date }),
  checkClaudeCli: () => invoke<T.ClaudeStatus>("check_claude_cli"),
  /** Free-form planning request; returns proposed (not yet applied) actions. */
  aiAssist: (prompt: string, date: string, history: T.ChatTurn[]) =>
    invoke<T.AssistResponse>("ai_assist", { prompt, date, history }),
  /** Size of the prompt aiAssist would send (no Claude call). */
  estimateAiContext: (prompt: string, date: string, history: T.ChatTurn[]) =>
    invoke<T.ContextEstimate>("estimate_ai_context", { prompt, date, history }),

  // obsidian
  /** Writes `content` to {vault}/Daily Notes/{date}.md (appends under --- if it exists). Returns the path. */
  exportToObsidian: (date: string, content: string, vault_name: string) =>
    invoke<string>("export_to_obsidian", { date, content, vault_name }),

  // sync
  syncStatus: () => invoke<T.SyncStatus>("sync_status"),
  syncPendingChanges: (limit?: number) =>
    invoke<T.OutgoingChange[]>("sync_pending_changes", { limit: limit ?? null }),
  syncMarkPushed: (up_to_seq: number) => invoke<T.SyncStatus>("sync_mark_pushed", { up_to_seq }),
  syncApplyRemote: (changes: T.IncomingChange[], pulled_at: string) =>
    invoke<T.ApplyResult>("sync_apply_remote", { changes, pulled_at }),

  // server deploy (shells out to ssh/scp; output also streams as DEPLOY_LOG_EVENT)
  deployServer: (cfg: T.DeployConfig, secret_key: string) =>
    invoke<string>("deploy_server", {
      host: cfg.host,
      user: cfg.user,
      port: cfg.port,
      key_path: cfg.key_path,
      deploy_dir: cfg.deploy_dir,
      server_port: cfg.server_port,
      secret_key,
      expose_public: cfg.expose_public,
    }),
  checkServerStatus: (cfg: T.DeployConfig) =>
    invoke<string>("check_server_status", {
      host: cfg.host,
      user: cfg.user,
      port: cfg.port,
      key_path: cfg.key_path,
      deploy_dir: cfg.deploy_dir,
    }),
};

export type RestorableEntity = "goals" | "milestones" | "schedule_blocks" | "block_links";

// ---------------------------------------------------------------------------
// Undo recording. Each wrapper performs the mutation through `raw` and pushes
// an entry whose undo/redo also go through `raw` (normal CRUD commands), so
// changes_log and sync stay consistent.
// ---------------------------------------------------------------------------

function quote(s: string): string {
  const t = s.trim();
  return `"${t.length > 40 ? `${t.slice(0, 39)}…` : t}"`;
}

/** The previous values of exactly the fields `patch` touches. */
function inverseOf<P extends object>(prev: object, patch: P): P {
  const out: Record<string, unknown> = {};
  const before = prev as Record<string, unknown>;
  for (const k of Object.keys(patch)) out[k] = before[k] ?? null;
  return out as P;
}

function describeBlockPatch(p: T.BlockPatch, name: string): string {
  const keys = Object.keys(p);
  if (keys.length === 1 && keys[0] === "completed") return `${p.completed ? "complete" : "reopen"} ${quote(name)}`;
  if (keys.length === 1 && keys[0] === "template_id") return `make ${quote(name)} recurring`;
  if (keys.length && keys.every((k) => k === "start_time" || k === "end_time" || k === "date")) return `move ${quote(name)}`;
  return `edit ${quote(name)}`;
}

function describeGoalPatch(p: T.GoalPatch, title: string): string {
  const keys = Object.keys(p);
  if (keys.length === 1 && keys[0] === "status") return `set ${quote(title)} to ${p.status}`;
  if (keys.length === 1 && keys[0] === "notes") return `edit notes of ${quote(title)}`;
  return `edit goal ${quote(title)}`;
}

const recorded = {
  createGoal: async (goal: T.NewGoal) => {
    const g = await raw.createGoal(goal);
    record(`create goal ${quote(g.title)}`, () => raw.deleteGoal(g.id), () => raw.restoreRow("goals", g.id));
    return g;
  },
  updateGoal: async (id: string, patch: T.GoalPatch) => {
    const prev = await raw.getGoal(id);
    const g = await raw.updateGoal(id, patch);
    const back = inverseOf(prev, patch);
    record(describeGoalPatch(patch, prev.title), () => raw.updateGoal(id, back), () => raw.updateGoal(id, patch));
    return g;
  },
  deleteGoal: async (id: string) => {
    const prev = await raw.getGoal(id);
    await raw.deleteGoal(id);
    record(`delete goal ${quote(prev.title)}`, () => raw.restoreRow("goals", id), () => raw.deleteGoal(id));
  },

  createMilestone: async (milestone: T.NewMilestone) => {
    const m = await raw.createMilestone(milestone);
    record(`add milestone ${quote(m.title)}`, () => raw.deleteMilestone(m.id), () => raw.restoreRow("milestones", m.id));
    return m;
  },
  updateMilestone: async (id: string, patch: T.MilestonePatch) => {
    const prev = await raw.getMilestone(id);
    const m = await raw.updateMilestone(id, patch);
    const back = inverseOf(prev, patch);
    const label =
      Object.keys(patch).length === 1 && patch.completed !== undefined
        ? `${patch.completed ? "complete" : "reopen"} milestone ${quote(prev.title)}`
        : `edit milestone ${quote(prev.title)}`;
    record(label, () => raw.updateMilestone(id, back), () => raw.updateMilestone(id, patch));
    return m;
  },
  deleteMilestone: async (id: string) => {
    const prev = await raw.getMilestone(id);
    await raw.deleteMilestone(id);
    record(`delete milestone ${quote(prev.title)}`, () => raw.restoreRow("milestones", id), () => raw.deleteMilestone(id));
  },

  createBlock: async (block: T.NewBlock) => {
    const b = await raw.createBlock(block);
    record(`create ${quote(b.task_name)}`, () => raw.deleteBlock(b.id), () => raw.restoreRow("schedule_blocks", b.id));
    return b;
  },
  duplicateBlock: async (id: string, date: string) => {
    const b = await raw.duplicateBlock(id, date);
    record(`duplicate ${quote(b.task_name)}`, () => raw.deleteBlock(b.id), () => raw.restoreRow("schedule_blocks", b.id));
    return b;
  },
  updateBlock: async (id: string, patch: T.BlockPatch) => {
    const prev = await raw.getBlock(id);
    const b = await raw.updateBlock(id, patch);
    const back = inverseOf(prev, patch);
    record(describeBlockPatch(patch, prev.task_name), () => raw.updateBlock(id, back), () => raw.updateBlock(id, patch));
    return b;
  },
  deleteBlock: async (id: string) => {
    const prev = await raw.getBlock(id);
    await raw.deleteBlock(id);
    record(`delete ${quote(prev.task_name)}`, () => raw.restoreRow("schedule_blocks", id), () => raw.deleteBlock(id));
  },
  setBlockTags: async (block_id: string, tags: string[]) => {
    const prev = await raw.getBlock(block_id);
    const out = await raw.setBlockTags(block_id, tags);
    record(`retag ${quote(prev.task_name)}`, () => raw.setBlockTags(block_id, prev.tags), () => raw.setBlockTags(block_id, out));
    return out;
  },

  createLink: async (link: T.NewLink) => {
    const l = await raw.createLink(link);
    record(`add link ${quote(l.label)}`, () => raw.deleteLink(l.id), () => raw.restoreRow("block_links", l.id));
    return l;
  },
  updateLink: async (id: string, patch: T.LinkPatch) => {
    const prev = await raw.getLink(id);
    const l = await raw.updateLink(id, patch);
    const back = inverseOf(prev, patch);
    record(`edit link ${quote(prev.label)}`, () => raw.updateLink(id, back), () => raw.updateLink(id, patch));
    return l;
  },
  deleteLink: async (id: string) => {
    const prev = await raw.getLink(id);
    await raw.deleteLink(id);
    record(`delete link ${quote(prev.label)}`, () => raw.restoreRow("block_links", id), () => raw.deleteLink(id));
  },
};

/** The app-facing API: `raw` with undo-recorded mutations. */
export const api = { ...raw, ...recorded };

/** One line of deploy / status output (payload: string). */
export const DEPLOY_LOG_EVENT = "deploy-log";

/** Event emitted by the backend whenever focus mode starts or ends (payload: FocusStatus). */
export const FOCUS_EVENT = "focus-changed";
