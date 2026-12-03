//! AI Agent Bridge: shells out to the user's `claude` CLI (`claude -p`), so the app
//! never handles an API key. The prompt is written to stdin to avoid any
//! command-line quoting issues (especially with `.cmd` shims on Windows).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::crud::blocks_for_date;
use crate::db::{block_minutes, err, minutes_to_time, time_to_minutes, validate_date, AppError, CmdResult, Db, DAY_MINUTES};
use crate::settings::SettingsStore;

const DAY_START: i64 = 9 * 60;
const DAY_END: i64 = 18 * 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Subtask {
    pub title: String,
    pub estimated_minutes: u32,
    pub priority: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProposedBlock {
    pub date: String,
    pub start_time: String,
    pub end_time: String,
    pub task_name: String,
    pub priority: String,
    /// "claude" when placed by the model, "fallback" when placed by the local packer.
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClaudeStatus {
    pub available: bool,
    pub path: Option<String>,
    pub message: String,
    /// Model passed to the CLI ("default" = the CLI's own default).
    pub model: String,
}

// =====================================================================
// CLI resolution + invocation
// =====================================================================

fn candidate_names() -> &'static [&'static str] {
    if cfg!(windows) {
        &["claude.exe", "claude.cmd", "claude.bat", "claude"]
    } else {
        &["claude"]
    }
}

/// Finds the `claude` executable: explicit setting → PATH → well-known install dirs.
fn resolve_claude(configured: &str) -> Option<PathBuf> {
    let configured = configured.trim();
    if !configured.is_empty() {
        let p = PathBuf::from(configured);
        return p.is_file().then_some(p);
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home = PathBuf::from(home);
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".claude").join("local"));
        dirs.push(home.join(".npm-global").join("bin"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    for dir in dirs {
        for name in candidate_names() {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn not_found_message() -> String {
    "The `claude` CLI was not found. Install Claude Code (https://claude.com/claude-code), \
     make sure `claude` is on your PATH, or set its full path in Settings → Claude CLI path."
        .into()
}

async fn run_claude(settings: &SettingsStore, prompt: &str) -> CmdResult<String> {
    run_claude_min(settings, prompt, 5).await
}

/// Like `run_claude`, but never waits less than `min_secs` (multi-step planning
/// prompts routinely need longer than the default 30 s).
pub(crate) async fn run_claude_min(settings: &SettingsStore, prompt: &str, min_secs: u64) -> CmdResult<String> {
    let cfg = settings.get();
    let Some(path) = resolve_claude(&cfg.claude_path) else {
        return Err(AppError(not_found_message()));
    };
    let timeout = Duration::from_secs(cfg.ai_timeout_secs.max(min_secs));
    run_claude_at(&path, prompt, timeout, model_flag(&cfg.claude_model)).await
}

/// The `--model` value for a configured model, or None for "default"/empty.
/// Only plain alias/model-id characters are accepted (settings.json is hand-editable).
pub(crate) fn model_flag(model: &str) -> Option<&str> {
    let m = model.trim();
    let valid = !m.is_empty()
        && !m.eq_ignore_ascii_case("default")
        && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '[' | ']'));
    valid.then_some(m)
}

async fn run_claude_at(path: &Path, prompt: &str, timeout: Duration, model: Option<&str>) -> CmdResult<String> {
    let mut cmd = Command::new(path);
    cmd.args(["-p", "--output-format", "text"]);
    if let Some(m) = model {
        cmd.args(["--model", m]);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: don't flash a console window.
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| AppError(format!("failed to start claude CLI at {}: {e}", path.display())))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(prompt.as_bytes()).await?;
        stdin.shutdown().await?;
    }

    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(res) => res?,
        Err(_) => {
            return err(format!(
                "claude CLI timed out after {}s (adjust in Settings → AI timeout)",
                timeout.as_secs()
            ))
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return err(format!(
            "claude CLI exited with {}: {}",
            output.status,
            failure_detail(&stderr, &stdout)
        ));
    }
    if stdout.is_empty() {
        return err("claude CLI returned no output");
    }
    Ok(stdout)
}

/// Error text for a failed CLI run: stderr and stdout combined, minus the
/// "Warning: this sign-in ends…" notice that otherwise hides the real error.
fn failure_detail(stderr: &str, stdout: &str) -> String {
    let keep = |l: &&str| {
        let t = l.trim();
        !t.is_empty() && !t.starts_with("Warning: this sign-in ends")
    };
    let lines: Vec<&str> = stderr.lines().filter(keep).chain(stdout.lines().filter(keep)).collect();
    if lines.is_empty() {
        "no error output (try running `claude -p` in a terminal)".into()
    } else {
        lines.join("\n").chars().take(1500).collect()
    }
}

/// Pulls the first JSON array out of model output (tolerates ``` fences and prose).
fn extract_json_array(raw: &str) -> Option<serde_json::Value> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if v.is_array() {
            return Some(v);
        }
    }
    let start = trimmed.find('[')?;
    let end = trimmed.rfind(']')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(&trimmed[start..=end])
        .ok()
        .filter(|v| v.is_array())
}

fn normalize_priority(p: Option<&str>) -> String {
    match p.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("high") => "high".into(),
        Some("low") => "low".into(),
        _ => "medium".into(),
    }
}

// =====================================================================
// decompose_goal
// =====================================================================

fn parse_subtasks(raw: &str) -> Option<Vec<Subtask>> {
    let arr = extract_json_array(raw)?;
    let items: Vec<Subtask> = arr
        .as_array()?
        .iter()
        .filter_map(|v| {
            let title = v.get("title")?.as_str()?.trim().to_string();
            if title.is_empty() {
                return None;
            }
            let minutes = v
                .get("estimated_minutes")
                .and_then(|m| m.as_f64())
                .unwrap_or(30.0)
                .clamp(5.0, 8.0 * 60.0) as u32;
            Some(Subtask {
                title,
                estimated_minutes: minutes,
                priority: normalize_priority(v.get("priority").and_then(|p| p.as_str())),
            })
        })
        .collect();
    (!items.is_empty()).then_some(items)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn decompose_goal(
    settings: State<'_, SettingsStore>,
    goal_text: String,
) -> CmdResult<Vec<Subtask>> {
    let goal_text = goal_text.trim().to_string();
    if goal_text.is_empty() {
        return err("goal text is empty");
    }
    let prompt = format!(
        "Given this goal: '{goal_text}', return a JSON array of 3-5 subtasks. \
         Each subtask: {{title: string, estimated_minutes: number, priority: 'high'|'medium'|'low'}}. \
         Return ONLY valid JSON, no markdown."
    );
    let raw = run_claude(&settings, &prompt).await?;
    Ok(parse_subtasks(&raw).unwrap_or_else(|| {
        log::warn!("decompose_goal: non-JSON output from claude, using fallback");
        vec![Subtask {
            title: goal_text,
            estimated_minutes: 60,
            priority: "medium".into(),
        }]
    }))
}

// =====================================================================
// synthesize_schedule
// =====================================================================

/// Free [start, end) minute ranges between 09:00 and 18:00 not covered by `busy`.
fn open_slots(mut busy: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    busy.sort();
    let mut slots = Vec::new();
    let mut cursor = DAY_START;
    for (s, e) in busy {
        let (s, e) = (s.max(DAY_START), e.min(DAY_END));
        if e <= cursor {
            continue;
        }
        if s > cursor {
            slots.push((cursor, s));
        }
        cursor = cursor.max(e);
    }
    if cursor < DAY_END {
        slots.push((cursor, DAY_END));
    }
    slots.into_iter().filter(|(s, e)| e - s >= 5).collect()
}

fn overlaps(a: (i64, i64), b: (i64, i64)) -> bool {
    a.0 < b.1 && b.0 < a.1
}

fn priority_rank(p: &str) -> u8 {
    match p {
        "high" => 0,
        "medium" => 1,
        _ => 2,
    }
}

/// Deterministic first-fit packing, highest priority first. Used for tasks the
/// model did not (validly) place.
fn greedy_place(
    date: &str,
    tasks: &[Subtask],
    slots: &mut Vec<(i64, i64)>,
    taken: &mut Vec<(i64, i64)>,
) -> Vec<ProposedBlock> {
    let mut ordered: Vec<&Subtask> = tasks.iter().collect();
    ordered.sort_by_key(|t| priority_rank(&t.priority));
    let mut out = Vec::new();
    for t in ordered {
        let need = t.estimated_minutes.max(5) as i64;
        for slot in slots.iter_mut() {
            if slot.1 - slot.0 >= need {
                let range = (slot.0, slot.0 + need);
                slot.0 += need;
                taken.push(range);
                out.push(ProposedBlock {
                    date: date.to_string(),
                    start_time: minutes_to_time(range.0),
                    end_time: minutes_to_time(range.1),
                    task_name: t.title.clone(),
                    priority: t.priority.clone(),
                    source: "fallback".into(),
                });
                break;
            }
        }
    }
    out
}

#[tauri::command(rename_all = "snake_case")]
pub async fn synthesize_schedule(
    db: State<'_, Db>,
    settings: State<'_, SettingsStore>,
    date: String,
    tasks: Vec<Subtask>,
) -> CmdResult<Vec<ProposedBlock>> {
    validate_date(&date)?;
    if tasks.is_empty() {
        return Ok(vec![]);
    }
    let busy: Vec<(i64, i64)> = {
        let conn = db.lock();
        blocks_for_date(&conn, &date)?
            .iter()
            .map(|b| {
                // An overnight block occupies the rest of this day.
                let s = time_to_minutes(&b.start_time);
                (s, (s + block_minutes(&b.start_time, &b.end_time)).min(DAY_MINUTES))
            })
            .collect()
    };
    let slots = open_slots(busy);
    if slots.is_empty() {
        return err(format!("no open time between 09:00 and 18:00 on {date}"));
    }

    let slots_json: Vec<serde_json::Value> = slots
        .iter()
        .map(|(s, e)| serde_json::json!({"start": minutes_to_time(*s), "end": minutes_to_time(*e)}))
        .collect();
    let prompt = format!(
        "You are scheduling a workday ({date}). Open time slots (24h, HH:MM):\n{}\n\n\
         Unscheduled tasks:\n{}\n\n\
         Place as many tasks as fit, highest priority first, each entirely inside ONE open slot, \
         with no overlaps and duration equal to estimated_minutes. Prefer high-priority work earlier in the day. \
         Return ONLY a JSON array, no markdown: \
         [{{\"task_name\": string (exactly a task title), \"start_time\": \"HH:MM\", \"end_time\": \"HH:MM\"}}]",
        serde_json::to_string_pretty(&slots_json)?,
        serde_json::to_string_pretty(&tasks)?,
    );
    let raw = run_claude(&settings, &prompt).await?;

    // Validate model proposals against the real free time; anything invalid or
    // missing is placed by the deterministic packer.
    let mut taken: Vec<(i64, i64)> = Vec::new();
    let mut placed_titles: Vec<String> = Vec::new();
    let mut proposals = Vec::new();
    if let Some(arr) = extract_json_array(&raw) {
        for v in arr.as_array().into_iter().flatten() {
            let (Some(name), Some(st), Some(en)) = (
                v.get("task_name").and_then(|x| x.as_str()),
                v.get("start_time").and_then(|x| x.as_str()),
                v.get("end_time").and_then(|x| x.as_str()),
            ) else {
                continue;
            };
            let Some(task) = tasks
                .iter()
                .find(|t| t.title == name && !placed_titles.contains(&t.title))
            else {
                continue;
            };
            if crate::db::validate_time(st).is_err() || crate::db::validate_time(en).is_err() {
                continue;
            }
            let range = (time_to_minutes(st), time_to_minutes(en));
            let fits = range.0 < range.1
                && slots.iter().any(|s| range.0 >= s.0 && range.1 <= s.1)
                && !taken.iter().any(|t| overlaps(*t, range));
            if !fits {
                continue;
            }
            taken.push(range);
            placed_titles.push(task.title.clone());
            proposals.push(ProposedBlock {
                date: date.clone(),
                start_time: st.to_string(),
                end_time: en.to_string(),
                task_name: task.title.clone(),
                priority: task.priority.clone(),
                source: "claude".into(),
            });
        }
    } else {
        log::warn!("synthesize_schedule: non-JSON output from claude, packing locally");
    }

    // Remaining free time = slots minus what the model took.
    let mut remaining: Vec<(i64, i64)> = Vec::new();
    for slot in &slots {
        let mut pieces = vec![*slot];
        for t in &taken {
            pieces = pieces
                .into_iter()
                .flat_map(|p| {
                    if !overlaps(p, *t) {
                        vec![p]
                    } else {
                        let mut v = Vec::new();
                        if t.0 > p.0 {
                            v.push((p.0, t.0));
                        }
                        if t.1 < p.1 {
                            v.push((t.1, p.1));
                        }
                        v
                    }
                })
                .collect();
        }
        remaining.extend(pieces);
    }
    remaining.sort();
    let leftover: Vec<Subtask> = tasks
        .iter()
        .filter(|t| !placed_titles.contains(&t.title))
        .cloned()
        .collect();
    proposals.extend(greedy_place(&date, &leftover, &mut remaining, &mut taken));
    proposals.sort_by(|a, b| a.start_time.cmp(&b.start_time));
    Ok(proposals)
}

// =====================================================================
// generate_daily_review
// =====================================================================

#[tauri::command(rename_all = "snake_case")]
pub async fn generate_daily_review(
    db: State<'_, Db>,
    settings: State<'_, SettingsStore>,
    date: String,
) -> CmdResult<String> {
    validate_date(&date)?;
    let (blocks, goal_titles) = {
        let conn = db.lock();
        let blocks = blocks_for_date(&conn, &date)?;
        let mut stmt = conn.prepare("SELECT id, title FROM goals")?;
        let titles: std::collections::HashMap<String, String> = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<_, _>>()?;
        (blocks, titles)
    };

    let total_minutes: i64 = blocks
        .iter()
        .map(|b| block_minutes(&b.start_time, &b.end_time))
        .sum();
    let completed = blocks.iter().filter(|b| b.completed).count();
    let rate = if blocks.is_empty() {
        0.0
    } else {
        completed as f64 / blocks.len() as f64 * 100.0
    };
    let rows: Vec<serde_json::Value> = blocks
        .iter()
        .map(|b| {
            serde_json::json!({
                "time": format!("{}-{}", b.start_time, b.end_time),
                "task": b.task_name,
                "goal": b.goal_id.as_ref().and_then(|g| goal_titles.get(g)),
                "completed": b.completed,
                "reflection": b.reflection_notes,
            })
        })
        .collect();

    let prompt = format!(
        "Write a concise daily review in Markdown for {date}, suitable for an Obsidian daily note.\n\
         Stats: total scheduled hours = {:.2}, blocks = {}, completed = {}, completion rate = {:.0}%.\n\
         Blocks (JSON):\n{}\n\n\
         Sections: '## Summary' (2-3 sentences), '## Wins', '## Missed / Carry over', '## Notes for tomorrow'. \
         Use bullet lists. Return ONLY the Markdown, no code fences.",
        total_minutes as f64 / 60.0,
        blocks.len(),
        completed,
        rate,
        serde_json::to_string_pretty(&rows)?,
    );
    let md = run_claude(&settings, &prompt).await?;
    // Strip an accidental ```markdown fence.
    let md = md
        .strip_prefix("```markdown")
        .or_else(|| md.strip_prefix("```md"))
        .or_else(|| md.strip_prefix("```"))
        .map(|s| s.trim_end().trim_end_matches("```").trim().to_string())
        .unwrap_or(md);
    Ok(md)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_claude_cli(settings: State<'_, SettingsStore>) -> CmdResult<ClaudeStatus> {
    let cfg = settings.get();
    let model = model_flag(&cfg.claude_model).unwrap_or("default").to_string();
    Ok(match resolve_claude(&cfg.claude_path) {
        Some(p) => ClaudeStatus {
            available: true,
            path: Some(p.display().to_string()),
            message: "claude CLI found".into(),
            model,
        },
        None => ClaudeStatus {
            available: false,
            path: None,
            message: not_found_message(),
            model,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_between_blocks() {
        let s = open_slots(vec![(10 * 60, 11 * 60), (13 * 60, 14 * 60)]);
        assert_eq!(s, vec![(540, 600), (660, 780), (840, 1080)]);
    }

    #[test]
    fn slots_ignore_outside_hours() {
        assert_eq!(open_slots(vec![(6 * 60, 8 * 60)]), vec![(540, 1080)]);
        assert!(open_slots(vec![(8 * 60, 19 * 60)]).is_empty());
    }

    #[test]
    fn parses_fenced_json() {
        let raw = "```json\n[{\"title\":\"a\",\"estimated_minutes\":45,\"priority\":\"HIGH\"}]\n```";
        let v = parse_subtasks(raw).unwrap();
        assert_eq!(v[0].estimated_minutes, 45);
        assert_eq!(v[0].priority, "high");
        assert!(parse_subtasks("not json").is_none());
    }

    #[test]
    fn model_flag_filters_default_and_junk() {
        assert_eq!(model_flag("default"), None);
        assert_eq!(model_flag(""), None);
        assert_eq!(model_flag(" sonnet "), Some("sonnet"));
        assert_eq!(model_flag("opus"), Some("opus"));
        assert_eq!(model_flag("opus; rm -rf"), None);
    }

    #[test]
    fn greedy_respects_slots() {
        let tasks = vec![
            Subtask { title: "low".into(), estimated_minutes: 60, priority: "low".into() },
            Subtask { title: "hi".into(), estimated_minutes: 30, priority: "high".into() },
        ];
        let mut slots = vec![(540, 600)];
        let mut taken = vec![];
        let out = greedy_place("2026-01-01", &tasks, &mut slots, &mut taken);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].task_name, "hi");
        assert_eq!(out[0].start_time, "09:00");
        assert_eq!(out[0].end_time, "09:30");
    }
}
