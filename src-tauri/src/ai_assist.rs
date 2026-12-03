//! Free-form planning assistant ("Plan" tab in the AI panel).
//!
//! The user writes a request in plain language. Claude gets the current goals,
//! open milestones and the next 7 days of schedule, and answers with a short
//! message plus a list of proposed actions (create goal / milestone / block).
//! Every action is validated here; nothing is written until the user applies
//! the actions they keep (the frontend calls the normal CRUD commands).

use std::collections::{HashMap, HashSet};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use crate::ai_bridge::run_claude_min;
use crate::crud::blocks_for_date;
use crate::db::{err, time_to_minutes, validate_date, validate_time, CmdResult, Db};
use crate::settings::SettingsStore;

/// The timeline shows 06:00–23:00; blocks outside it would be invisible.
const DAY_START: i64 = 6 * 60;
const DAY_END: i64 = 23 * 60;
const PLAN_DAYS: i64 = 7;
const MAX_ACTIONS: usize = 60;
const MIN_TIMEOUT_SECS: u64 = 120;

#[derive(Debug, Clone, Deserialize)]
pub struct ChatTurn {
    /// "user" or "assistant"
    pub role: String,
    pub content: String,
}

/// One proposed change. `kind` is create_goal | create_milestone | create_block.
/// `goal` is an existing goal id, or the `ref` of a create_goal earlier in the list.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AssistAction {
    pub kind: String,
    #[serde(rename = "ref")]
    pub ref_id: Option<String>,
    pub goal: Option<String>,
    pub title: String,
    pub category: Option<String>,
    pub target_weekly_hours: Option<f64>,
    pub date: Option<String>,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AssistResponse {
    pub message: String,
    pub actions: Vec<AssistAction>,
    /// Actions that were dropped or adjusted, explained.
    pub warnings: Vec<String>,
}

struct GoalRef {
    id: String,
    title: String,
}

// ---------------------------------------------------------------------
// parsing + validation
// ---------------------------------------------------------------------

/// First balanced top-level JSON object in model output (tolerates fences/prose).
fn extract_json_object(raw: &str) -> Option<Value> {
    let t = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        if v.is_object() {
            return Some(v);
        }
    }
    let start = t.find('{')?;
    let end = t.rfind('}')?;
    (end > start)
        .then(|| serde_json::from_str::<Value>(&t[start..=end]).ok())
        .flatten()
        .filter(|v| v.is_object())
}

fn s(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
}

/// Accepts "9:00" as "09:00".
fn norm_time(t: &str) -> Option<String> {
    let (h, m) = t.split_once(':')?;
    let fixed = format!("{:0>2}:{:0>2}", h.trim(), m.trim());
    validate_time(&fixed).ok().map(|_| fixed)
}

/// Validates and normalizes the model's actions against existing goals.
fn validate_actions(raw: &[Value], goals: &[GoalRef], warnings: &mut Vec<String>) -> Vec<AssistAction> {
    let existing_ids: HashSet<&str> = goals.iter().map(|g| g.id.as_str()).collect();
    let by_title: HashMap<String, &str> = goals.iter().map(|g| (g.title.to_lowercase(), g.id.as_str())).collect();
    // ref -> title of goals created earlier in this list
    let mut new_refs: Vec<(String, String)> = Vec::new();
    let mut out = Vec::new();

    // Resolves a goal reference to an existing id or a new ref.
    let resolve = |g: &str, new_refs: &[(String, String)]| -> Option<String> {
        if existing_ids.contains(g) || new_refs.iter().any(|(r, _)| r == g) {
            return Some(g.to_string());
        }
        let low = g.to_lowercase();
        if let Some(id) = by_title.get(&low) {
            return Some(id.to_string());
        }
        new_refs.iter().find(|(_, t)| t.to_lowercase() == low).map(|(r, _)| r.clone())
    };

    for (i, v) in raw.iter().enumerate().take(MAX_ACTIONS) {
        let kind = s(v, "type").or_else(|| s(v, "kind")).unwrap_or_default();
        let n = i + 1;
        match kind.as_str() {
            "create_goal" => {
                let Some(title) = s(v, "title") else {
                    warnings.push(format!("#{n}: goal without a title, skipped"));
                    continue;
                };
                if by_title.contains_key(&title.to_lowercase()) {
                    warnings.push(format!("#{n}: goal \"{title}\" already exists, skipped"));
                    continue;
                }
                let r = s(v, "ref").unwrap_or_else(|| format!("new-goal-{n}"));
                let hours = v
                    .get("target_weekly_hours")
                    .and_then(|h| h.as_f64())
                    .unwrap_or(0.0)
                    .clamp(0.0, 80.0);
                new_refs.push((r.clone(), title.clone()));
                out.push(AssistAction {
                    kind,
                    ref_id: Some(r),
                    goal: None,
                    title,
                    category: Some(s(v, "category").unwrap_or_else(|| "general".into()).to_lowercase()),
                    target_weekly_hours: Some(hours),
                    date: None,
                    start_time: None,
                    end_time: None,
                });
            }
            "create_milestone" => {
                let Some(title) = s(v, "title") else {
                    warnings.push(format!("#{n}: milestone without a title, skipped"));
                    continue;
                };
                let Some(goal) = s(v, "goal").or_else(|| s(v, "goal_id")).and_then(|g| resolve(&g, &new_refs)) else {
                    warnings.push(format!("#{n}: milestone \"{title}\" refers to an unknown goal, skipped"));
                    continue;
                };
                out.push(AssistAction {
                    kind,
                    ref_id: None,
                    goal: Some(goal),
                    title,
                    category: None,
                    target_weekly_hours: None,
                    date: None,
                    start_time: None,
                    end_time: None,
                });
            }
            "create_block" => {
                let title = s(v, "task_name").or_else(|| s(v, "title")).unwrap_or_default();
                if title.is_empty() {
                    warnings.push(format!("#{n}: block without a task name, skipped"));
                    continue;
                }
                let date = s(v, "date").unwrap_or_default();
                if validate_date(&date).is_err() {
                    warnings.push(format!("#{n}: \"{title}\" has an invalid date '{date}', skipped"));
                    continue;
                }
                let (Some(st), Some(en)) = (
                    s(v, "start_time").as_deref().and_then(norm_time),
                    s(v, "end_time").as_deref().and_then(norm_time),
                ) else {
                    warnings.push(format!("#{n}: \"{title}\" has invalid times, skipped"));
                    continue;
                };
                let (a, b) = (time_to_minutes(&st), time_to_minutes(&en));
                if a >= b || a < DAY_START || b > DAY_END {
                    warnings.push(format!("#{n}: \"{title}\" {st}–{en} is outside 06:00–23:00 or empty, skipped"));
                    continue;
                }
                let goal = match s(v, "goal").or_else(|| s(v, "goal_id")) {
                    None => None,
                    Some(g) => {
                        let r = resolve(&g, &new_refs);
                        if r.is_none() {
                            warnings.push(format!("#{n}: \"{title}\": unknown goal '{g}', block kept without a goal"));
                        }
                        r
                    }
                };
                out.push(AssistAction {
                    kind,
                    ref_id: None,
                    goal,
                    title,
                    category: None,
                    target_weekly_hours: None,
                    date: Some(date),
                    start_time: Some(st),
                    end_time: Some(en),
                });
            }
            other => warnings.push(format!("#{n}: unsupported action '{other}', skipped")),
        }
    }
    if raw.len() > MAX_ACTIONS {
        warnings.push(format!("only the first {MAX_ACTIONS} actions are shown"));
    }
    out
}

// ---------------------------------------------------------------------
// command
// ---------------------------------------------------------------------

/// Goal notes longer than this are cut in the prompt.
const MAX_NOTES_CHARS: usize = 1500;

/// Builds the full prompt sent to Claude (also used by estimate_ai_context).
fn build_prompt(
    conn: &rusqlite::Connection,
    prompt: &str,
    date: &str,
    history: &[ChatTurn],
) -> CmdResult<(String, Vec<GoalRef>)> {
    validate_date(date)?;
    let start = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")?;

    let mut stmt = conn.prepare(
        "SELECT id, title, category, target_weekly_hours, status, COALESCE(notes, '') FROM goals
         WHERE deleted_at IS NULL AND status IN ('active','paused') ORDER BY created_at",
    )?;
    let rows: Vec<(String, String, String, f64, String, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
        .collect::<Result<_, _>>()?;
    let goals: Vec<GoalRef> = rows.iter().map(|r| GoalRef { id: r.0.clone(), title: r.1.clone() }).collect();
    let goals_json: Vec<Value> = rows
        .iter()
        .map(|r| {
            let mut g = json!({"id": r.0, "title": r.1, "category": r.2, "target_weekly_hours": r.3, "status": r.4});
            let notes = r.5.trim();
            if !notes.is_empty() {
                let mut cut: String = notes.chars().take(MAX_NOTES_CHARS).collect();
                if cut.len() < notes.len() {
                    cut.push('…');
                }
                g["notes"] = json!(cut);
            }
            g
        })
        .collect();

    let mut stmt = conn.prepare(
        "SELECT m.goal_id, m.title FROM milestones m JOIN goals g ON g.id = m.goal_id
         WHERE m.deleted_at IS NULL AND m.completed = 0 AND g.deleted_at IS NULL
         ORDER BY m.goal_id, m.sort_order",
    )?;
    let milestones_json: Vec<Value> = stmt
        .query_map(params![], |r| Ok(json!({"goal_id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?})))?
        .collect::<Result<_, _>>()?;

    let mut schedule_json = Vec::new();
    for d in 0..PLAN_DAYS {
        let day = (start + chrono::Duration::days(d)).format("%Y-%m-%d").to_string();
        for b in blocks_for_date(conn, &day)? {
            schedule_json.push(json!({
                "date": b.date, "start_time": b.start_time, "end_time": b.end_time,
                "task_name": b.task_name, "goal_id": b.goal_id, "completed": b.completed,
            }));
        }
    }

    let now = chrono::Local::now();
    let mut convo = String::new();
    for turn in history.iter().rev().take(8).rev() {
        let who = if turn.role == "assistant" { "Assistant" } else { "User" };
        convo.push_str(&format!("{who}: {}\n", turn.content.trim()));
    }

    let full_prompt = format!(
        "You are the planning assistant inside Palace, a personal goal & time-blocking app.\n\
         Today is {today} ({weekday}), local time {time}. The user is looking at {date}.\n\n\
         Current goals (JSON; \"notes\" are the user's own notes on a goal): {goals}\n\
         Open milestones (JSON): {milestones}\n\
         Schedule blocks for {date} and the following {extra} days (JSON; end_time <= start_time means the block ends the next day): {schedule}\n\n\
         {convo_hdr}{convo}\
         User request: {prompt}\n\n\
         Reply with ONLY a JSON object, no markdown fences:\n\
         {{\"message\": string (short, plain-text reply to the user: what you propose and why),\n\
           \"actions\": array of zero or more of:\n\
             {{\"type\":\"create_goal\",\"ref\":\"g1\",\"title\":string,\"category\":string,\"target_weekly_hours\":number}}\n\
             {{\"type\":\"create_milestone\",\"goal\":\"<existing goal id OR a ref from a create_goal above>\",\"title\":string}}\n\
             {{\"type\":\"create_block\",\"date\":\"YYYY-MM-DD\",\"start_time\":\"HH:MM\",\"end_time\":\"HH:MM\",\"task_name\":string,\"goal\":\"<goal id or ref, optional>\"}}\n\
         }}\n\
         Rules: categories are one of systems, coding, analytics, deep work, reading, general (or another single word).\n\
         Blocks must lie within 06:00-23:00, use 15-minute boundaries, and must not overlap existing blocks or each other.\n\
         Never schedule blocks earlier than the current time today. Do not duplicate existing goals or milestones.\n\
         Prefer linking blocks to a goal. Keep plans realistic (breaks between long blocks).\n\
         If the user only asks a question, answer in \"message\" with \"actions\": [].",
        today = now.format("%Y-%m-%d"),
        weekday = now.format("%A"),
        time = now.format("%H:%M"),
        goals = serde_json::to_string(&goals_json)?,
        milestones = serde_json::to_string(&milestones_json)?,
        schedule = serde_json::to_string(&schedule_json)?,
        extra = PLAN_DAYS - 1,
        convo_hdr = if convo.is_empty() { "" } else { "Conversation so far:\n" },
    );
    Ok((full_prompt, goals))
}

#[derive(Debug, Clone, Serialize)]
pub struct ContextEstimate {
    pub chars: usize,
    /// ~4 characters per token.
    pub tokens: usize,
}

/// Size of the prompt ai_assist would send for this request, without calling Claude.
#[tauri::command(rename_all = "snake_case")]
pub async fn estimate_ai_context(
    db: State<'_, Db>,
    prompt: Option<String>,
    date: String,
    history: Option<Vec<ChatTurn>>,
) -> CmdResult<ContextEstimate> {
    let conn = db.lock();
    let prompt = prompt.unwrap_or_default();
    let (full, _) = build_prompt(&conn, prompt.trim(), &date, &history.unwrap_or_default())?;
    let chars = full.chars().count();
    Ok(ContextEstimate { chars, tokens: chars.div_ceil(4) })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ai_assist(
    db: State<'_, Db>,
    settings: State<'_, SettingsStore>,
    prompt: String,
    date: String,
    history: Option<Vec<ChatTurn>>,
) -> CmdResult<AssistResponse> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return err("prompt is empty");
    }
    let (full_prompt, goals) = {
        let conn = db.lock();
        build_prompt(&conn, &prompt, &date, &history.unwrap_or_default())?
    };

    let raw = run_claude_min(&settings, &full_prompt, MIN_TIMEOUT_SECS).await?;
    let Some(obj) = extract_json_object(&raw) else {
        // Plain prose answer: show it, no actions.
        return Ok(AssistResponse {
            message: raw,
            actions: vec![],
            warnings: vec!["The reply was not structured, so no actions were proposed.".into()],
        });
    };
    let message = s(&obj, "message").unwrap_or_default();
    let raw_actions = obj.get("actions").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    let mut warnings = Vec::new();
    let actions = validate_actions(&raw_actions, &goals, &mut warnings);
    Ok(AssistResponse { message, actions, warnings })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn goals() -> Vec<GoalRef> {
        vec![GoalRef { id: "g-rust".into(), title: "Learn Rust".into() }]
    }

    #[test]
    fn extracts_fenced_object() {
        let v = extract_json_object("```json\n{\"message\":\"hi\",\"actions\":[]}\n```").unwrap();
        assert_eq!(v["message"], "hi");
        assert!(extract_json_object("no json here").is_none());
    }

    #[test]
    fn resolves_refs_titles_and_rejects_bad_actions() {
        let raw: Vec<Value> = serde_json::from_str(
            r#"[
              {"type":"create_goal","ref":"g1","title":"Read more","category":"Reading","target_weekly_hours":3},
              {"type":"create_goal","title":"learn rust"},
              {"type":"create_milestone","goal":"g1","title":"Pick a book"},
              {"type":"create_milestone","goal":"Learn Rust","title":"Finish chapter 4"},
              {"type":"create_milestone","goal":"nope","title":"Orphan"},
              {"type":"create_block","date":"2026-12-03","start_time":"9:00","end_time":"10:30","task_name":"Rust","goal":"g-rust"},
              {"type":"create_block","date":"2026-12-03","start_time":"05:00","end_time":"06:00","task_name":"Too early"},
              {"type":"create_block","date":"2026-12-03","start_time":"11:00","end_time":"10:00","task_name":"Backwards"},
              {"type":"create_block","date":"2026-12-03","start_time":"14:00","end_time":"15:00","task_name":"Reading","goal":"Read more"},
              {"type":"delete_everything"}
            ]"#,
        )
        .unwrap();
        let mut w = vec![];
        let a = validate_actions(&raw, &goals(), &mut w);
        let kinds: Vec<&str> = a.iter().map(|x| x.kind.as_str()).collect();
        assert_eq!(kinds, ["create_goal", "create_milestone", "create_milestone", "create_block", "create_block"]);
        assert_eq!(a[0].category.as_deref(), Some("reading"));
        assert_eq!(a[1].goal.as_deref(), Some("g1"));
        assert_eq!(a[2].goal.as_deref(), Some("g-rust"));
        assert_eq!(a[3].start_time.as_deref(), Some("09:00"));
        assert_eq!(a[4].goal.as_deref(), Some("g1"));
        assert_eq!(w.len(), 5, "{w:?}");
    }
}
