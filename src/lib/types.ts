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
}
export interface NewGoal {
  id?: string;
  title: string;
  category?: string;
  target_weekly_hours?: number;
  status?: GoalStatus;
}
export type GoalPatch = Partial<Pick<Goal, "title" | "category" | "target_weekly_hours" | "status">>;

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
}
/** Omitted = unchanged; `null` = clear the field (goal_id, milestone_id, reflection_notes). */
export interface BlockPatch {
  date?: string;
  start_time?: string;
  end_time?: string;
  goal_id?: string | null;
  milestone_id?: string | null;
  task_name?: string;
  completed?: boolean;
  reflection_notes?: string | null;
}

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
  ai_timeout_secs: number;
  focus_shortcut: string;
  sync_interval_secs: number;
  deploy: DeployConfig;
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

export interface FocusStatus {
  active: boolean;
  started_at: string | null;
}

export interface MonitorInfo {
  index: number;
  name: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
  is_primary: boolean;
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
