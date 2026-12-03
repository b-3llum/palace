// Mirrors src-tauri/src/models.rs (snake_case, 1:1 with SQLite columns).

export type GoalStatus = "active" | "paused" | "completed" | "archived";
export type LinkActionType = "uri" | "shell" | "obsidian";
export type Priority = "high" | "medium" | "low";

export interface Goal {
  id: string;
  title: string;
  category: string;
  target_weekly_hours: number;
  status: GoalStatus;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** Free-form notes (also given to the AI planner). */
  notes: string;
  /** Stats frozen when the goal was last completed or archived. */
  snapshot: GoalSnapshot | null;
}
export interface GoalSnapshot {
  total_hours: number;
  completed_blocks: number;
  total_blocks: number;
  /** 0..1 */
  completion_rate: number;
  first_block_date: string | null;
  last_block_date: string | null;
  milestones_completed: number;
  milestones_total: number;
  status: GoalStatus;
  computed_at: string;
}
export interface NewGoal {
  id?: string;
  title: string;
  category?: string;
  target_weekly_hours?: number;
  status?: GoalStatus;
  notes?: string;
}
export type GoalPatch = Partial<Pick<Goal, "title" | "category" | "target_weekly_hours" | "status" | "notes">>;

export interface Milestone {
  id: string;
  goal_id: string;
  title: string;
  completed: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface NewMilestone {
  id?: string;
  goal_id: string;
  title: string;
  completed?: boolean;
  sort_order?: number;
}
export type MilestonePatch = Partial<Pick<Milestone, "goal_id" | "title" | "completed" | "sort_order">>;

export interface ScheduleBlock {
  id: string;
  date: string; // YYYY-MM-DD
  start_time: string; // HH:MM
  end_time: string; // HH:MM
  goal_id: string | null;
  milestone_id: string | null;
  task_name: string;
  completed: boolean;
  reflection_notes: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** Recurring template this block was generated from; null = one-off. */
  template_id: string | null;
  /** Normalized (lowercase) tags, sorted. */
  tags: string[];
}
/** create_block / update_block result: the row plus a non-fatal overlap warning. */
export interface BlockMutation extends ScheduleBlock {
  /** e.g. "Overlaps with: Standup". Only set on create, or when an update moved the block. */
  warning: string | null;
}
export interface NewBlock {
  id?: string;
  date: string;
  start_time: string;
  end_time: string;
  goal_id?: string | null;
  milestone_id?: string | null;
  task_name: string;
  completed?: boolean;
  reflection_notes?: string | null;
  template_id?: string | null;
}
/** Omitted = unchanged; `null` = clear the field (goal_id, milestone_id, reflection_notes, template_id). */
export interface BlockPatch {
  date?: string;
  start_time?: string;
  end_time?: string;
  goal_id?: string | null;
  milestone_id?: string | null;
  task_name?: string;
  completed?: boolean;
  reflection_notes?: string | null;
  template_id?: string | null;
}

export type Recurrence = "daily" | "weekdays" | "weekly" | "custom";

export interface BlockTemplate {
  id: string;
  task_name: string;
  goal_id: string | null;
  milestone_id: string | null;
  start_time: string; // HH:MM
  end_time: string; // HH:MM
  recurrence: Recurrence;
  /** Comma-separated weekdays, Mon=0 … Sun=6 (custom; weekly stores its one day). */
  days_of_week: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface NewTemplate {
  id?: string;
  task_name: string;
  goal_id?: string | null;
  milestone_id?: string | null;
  start_time: string;
  end_time: string;
  recurrence: Recurrence;
  days_of_week?: string | null;
  active?: boolean;
}
export type TemplatePatch = Partial<
  Pick<
    BlockTemplate,
    "task_name" | "goal_id" | "milestone_id" | "start_time" | "end_time" | "recurrence" | "days_of_week" | "active"
  >
>;

export interface BlockLink {
  id: string;
  block_id: string;
  label: string;
  action_type: LinkActionType;
  target_uri: string;
  created_at: string | null;
  updated_at: string;
  deleted_at: string | null;
}
export interface NewLink {
  id?: string;
  block_id: string;
  label: string;
  action_type: LinkActionType;
  target_uri: string;
}
export type LinkPatch = Partial<Pick<BlockLink, "label" | "action_type" | "target_uri">>;

export interface Settings {
  obsidian_vault: string;
  sync_server_url: string;
  sync_token: string;
  sync_enabled: boolean;
  claude_path: string;
  /** "default" (no --model flag), "opus" or "sonnet". */
  claude_model: string;
  ai_timeout_secs: number;
  focus_shortcut: string;
  /** Default focus layout. */
  focus_mode: FocusModeKind;
  /** Monitor name kept free in workspace mode; "" = OS primary display. */
  focus_workspace_monitor: string;
  sync_interval_secs: number;
  deploy: DeployConfig;
  /** System notification shortly before each of today's blocks starts. */
  notifications_enabled: boolean;
  /** Minutes of lead time (5, 10, 15 or 30). */
  notification_lead_minutes: number;
}

/** Last-used values of Settings → Server Deploy (the secret lives in `sync_token`). */
export interface DeployConfig {
  host: string;
  user: string;
  port: number;
  key_path: string;
  deploy_dir: string;
  server_port: number;
  /** Bind the sync port on 0.0.0.0 (plain HTTP). false = 127.0.0.1 only. */
  expose_public: boolean;
}

/** "workspace": clock on every screen except the workspace one. "lock_all": every screen. */
export type FocusModeKind = "workspace" | "lock_all";

export interface FocusStatus {
  active: boolean;
  started_at: string | null;
  lock_all: boolean;
  /** Monitors covered by a clock overlay. */
  covered: number;
}

export interface MonitorInfo {
  index: number;
  name: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
  /** OS primary display. */
  is_primary: boolean;
  /** Left free in workspace mode (per current settings). */
  is_workspace: boolean;
}

export interface Subtask {
  title: string;
  estimated_minutes: number;
  priority: Priority;
}

export interface ProposedBlock {
  date: string;
  start_time: string;
  end_time: string;
  task_name: string;
  priority: Priority;
  source: "claude" | "fallback";
}

export interface ClaudeStatus {
  available: boolean;
  path: string | null;
  message: string;
  /** Model passed to the CLI; "default" = the CLI's own default. */
  model: string;
}

export interface SyncStatus {
  client_id: string;
  last_synced_at: string | null;
  last_pushed_seq: number;
  last_pulled_at: string | null;
  pending: number;
}

export interface OutgoingChange {
  seq: number;
  entity: string;
  entity_id: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface IncomingChange {
  entity: string;
  entity_id: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  payload: Record<string, unknown> | string;
  timestamp?: string;
}

export interface ApplyResult {
  applied: number;
  skipped: number;
  errors: string[];
}

// ---- AI planning assistant (ai_assist) ----

export type AssistKind = "create_goal" | "create_milestone" | "create_block";

/** `goal` is an existing goal id or the `ref` of a create_goal earlier in the list. */
export interface AssistAction {
  kind: AssistKind;
  ref: string | null;
  goal: string | null;
  title: string;
  category: string | null;
  target_weekly_hours: number | null;
  date: string | null;
  start_time: string | null;
  end_time: string | null;
}

/** estimate_ai_context: size of the prompt the Plan tab would send. */
export interface ContextEstimate {
  chars: number;
  tokens: number;
}

export interface AssistResponse {
  message: string;
  actions: AssistAction[];
  warnings: string[];
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

// ---- analytics ----

export interface WeeklyHours {
  /** Monday of the week, YYYY-MM-DD. */
  week: string;
  /** Normalized (lowercase) category; blocks without a goal are "general". */
  category: string;
  hours: number;
  completed_hours: number;
}

export interface DailyCompletion {
  date: string;
  completed: number;
  total: number;
}

export interface GoalProgress {
  goal_id: string;
  title: string;
  category: string;
  /** Completed hours in `progress_week`. */
  actual_hours: number;
  /** All scheduled hours in `progress_week`. */
  scheduled_hours: number;
  target_hours: number;
}

export interface Analytics {
  from_date: string;
  to_date: string;
  /** Monday of the week goal_progress covers (the week containing to_date). */
  progress_week: string;
  weekly_hours: WeeklyHours[];
  daily_completion: DailyCompletion[];
  goal_progress: GoalProgress[];
}

// ---- export / import ----

export interface PalaceExport {
  format: "palace-export";
  version: number;
  exported_at: string;
  goals: Goal[];
  milestones: Milestone[];
  block_templates: BlockTemplate[];
  schedule_blocks: ScheduleBlock[];
  block_links: BlockLink[];
}

export interface ImportResult {
  inserted: Record<string, number>;
  skipped: Record<string, number>;
  /** References to rows missing from both the file and the database that were cleared. */
  detached: number;
  errors: string[];
}
