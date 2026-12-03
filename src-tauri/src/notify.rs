//! Block-start reminders as system notifications.
//!
//! A background task checks every 30 s for today's (incomplete) blocks that start
//! within the lead time and fires one notification per block start. The lead time
//! comes from Settings (`notifications_enabled` + `notification_lead_minutes`);
//! `schedule_notification` adds a per-block reminder on top of that (kept in
//! memory until the app restarts).

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use chrono::Timelike;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::crud::{blocks_for_date, fetch_live};
use crate::db::{err, time_to_minutes, CmdResult, Db};
use crate::models::{ScheduleBlock, BLOCK_COLS};
use crate::settings::SettingsStore;

const CHECK_EVERY: Duration = Duration::from_secs(30);
const MAX_LEAD_MINUTES: u32 = 24 * 60;

#[derive(Default)]
pub struct Notifier {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// block id -> minutes before start (explicit per-block reminders).
    custom: HashMap<String, u32>,
    /// "{block id}|{date}|{start}" already notified; cleared when the day changes.
    fired: HashSet<String>,
    fired_day: String,
}

impl Notifier {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// Blocks that should be announced now, with minutes until they start.
/// `now_secs` = seconds since local midnight; `default_lead` = None when the
/// global setting is off (only custom reminders apply then).
pub fn due_blocks<'a>(
    blocks: &'a [ScheduleBlock],
    now_secs: i64,
    default_lead: Option<u32>,
    custom: &HashMap<String, u32>,
) -> Vec<(&'a ScheduleBlock, i64)> {
    blocks
        .iter()
        .filter(|b| !b.completed && b.deleted_at.is_none())
        .filter_map(|b| {
            let lead = custom.get(&b.id).copied().or(default_lead)?;
            let until = time_to_minutes(&b.start_time) * 60 - now_secs;
            (until >= 0 && until <= lead as i64 * 60).then(|| (b, (until + 59) / 60))
        })
        .collect()
}

fn check(app: &AppHandle) -> CmdResult<()> {
    let cfg = app.state::<SettingsStore>().get();
    let notifier = app.state::<Notifier>();
    let default_lead = cfg
        .notifications_enabled
        .then(|| cfg.notification_lead_minutes.clamp(1, MAX_LEAD_MINUTES));
    if default_lead.is_none() && notifier.lock().custom.is_empty() {
        return Ok(());
    }

    let now = chrono::Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    let now_secs = now.num_seconds_from_midnight() as i64;
    let blocks = {
        let db = app.state::<Db>();
        let conn = db.lock();
        blocks_for_date(&conn, &today)?
    };

    let to_send: Vec<(String, String)> = {
        let mut inner = notifier.lock();
        if inner.fired_day != today {
            inner.fired.clear();
            inner.fired_day = today.clone();
        }
        let due: Vec<(String, String, String, i64)> = due_blocks(&blocks, now_secs, default_lead, &inner.custom)
            .into_iter()
            .map(|(b, mins)| (format!("{}|{}|{}", b.id, b.date, b.start_time), b.task_name.clone(), b.start_time.clone(), mins))
            .collect();
        due.into_iter()
            .filter(|(key, ..)| inner.fired.insert(key.clone()))
            .map(|(_, task, start, mins)| {
                let when = if mins <= 0 { "now".to_string() } else { format!("in {mins} min") };
                (task, format!("Starts at {start} ({when})"))
            })
            .collect()
    };

    for (title, body) in to_send {
        if let Err(e) = app.notification().builder().title(&title).body(&body).show() {
            log::warn!("could not show notification: {e}");
        }
    }
    Ok(())
}

/// Spawns the 30-second reminder loop. Call once from `setup`.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(CHECK_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            if let Err(e) = check(&app) {
                log::warn!("notification check failed: {}", e.0);
            }
        }
    });
}

/// Reminds about one block `minutes_before` its start, independent of the global
/// setting. `minutes_before = 0` cancels the reminder.
#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_notification(
    db: State<'_, Db>,
    notifier: State<'_, Notifier>,
    block_id: String,
    minutes_before: u32,
) -> CmdResult<()> {
    if minutes_before > MAX_LEAD_MINUTES {
        return err(format!("minutes_before must be at most {MAX_LEAD_MINUTES}"));
    }
    {
        let conn = db.lock();
        fetch_live(&conn, "schedule_blocks", BLOCK_COLS, &block_id, ScheduleBlock::from_row)?;
    }
    let mut inner = notifier.lock();
    if minutes_before == 0 {
        inner.custom.remove(&block_id);
    } else {
        inner.custom.insert(block_id, minutes_before);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(id: &str, start: &str, completed: bool) -> ScheduleBlock {
        ScheduleBlock {
            id: id.into(),
            date: "2026-12-02".into(),
            start_time: start.into(),
            end_time: "23:00".into(),
            goal_id: None,
            milestone_id: None,
            task_name: id.into(),
            completed,
            reflection_notes: None,
            created_at: String::new(),
            updated_at: String::new(),
            deleted_at: None,
            template_id: None,
            tags: Vec::new(),
        }
    }

    #[test]
    fn picks_blocks_inside_the_lead_window() {
        let blocks = vec![
            block("soon", "09:10", false),
            block("later", "09:30", false),
            block("done", "09:05", true),
            block("past", "08:59", false),
        ];
        let now = 9 * 3600; // 09:00:00
        let due = due_blocks(&blocks, now, Some(10), &HashMap::new());
        assert_eq!(due.iter().map(|(b, m)| (b.id.as_str(), *m)).collect::<Vec<_>>(), vec![("soon", 10)]);
        // Global off: only custom reminders.
        assert!(due_blocks(&blocks, now, None, &HashMap::new()).is_empty());
        let custom = HashMap::from([("later".to_string(), 30)]);
        let due = due_blocks(&blocks, now, None, &custom);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].0.id, "later");
    }
}
