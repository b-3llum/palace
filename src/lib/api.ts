// Typed wrappers around every Tauri command (see src-tauri/src/lib.rs).
// Commands use `rename_all = "snake_case"`, so argument keys are snake_case.
// Rejections are plain strings (AppError serializes to its message).

import { invoke } from "@tauri-apps/api/core";
import type * as T from "./types";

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

export const api = {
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

/** One line of deploy / status output (payload: string). */
export const DEPLOY_LOG_EVENT = "deploy-log";

/** Event emitted by the backend whenever focus mode starts or ends (payload: FocusStatus). */
export const FOCUS_EVENT = "focus-changed";
