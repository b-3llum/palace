//! Aggregates for the Analytics panel (D): weekly hours by category, daily
//! completion rate and this week's progress per active goal.

use std::collections::BTreeMap;

use chrono::{Datelike, Duration, NaiveDate};
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::db::{err, time_to_minutes, validate_date, CmdResult, Db};

/// Longest range one call may cover.
const MAX_DAYS: i64 = 400;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WeeklyHours {
    /// Monday of the week, YYYY-MM-DD.
    pub week: String,
    /// Normalized category (lowercase; blocks without a goal are "general").
    pub category: String,
    /// Scheduled hours.
    pub hours: f64,
    /// Hours of blocks marked completed.
    pub completed_hours: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DailyCompletion {
    pub date: String,
    pub completed: i64,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GoalProgress {
    pub goal_id: String,
    pub title: String,
    pub category: String,
    /// Hours of completed blocks in the week containing `to_date`.
    pub actual_hours: f64,
    /// All hours scheduled for the goal in that week (completed or not).
    pub scheduled_hours: f64,
    pub target_hours: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Analytics {
    pub from_date: String,
    pub to_date: String,
    /// Monday of the week `goal_progress` covers.
    pub progress_week: String,
    pub weekly_hours: Vec<WeeklyHours>,
    pub daily_completion: Vec<DailyCompletion>,
    pub goal_progress: Vec<GoalProgress>,
}

pub fn normalize_category(c: Option<&str>) -> String {
    let k = c.unwrap_or("").trim().to_lowercase().replace(['-', '_'], " ");
    match k.as_str() {
        "" => "general".into(),
        "deepwork" => "deep work".into(),
        _ => k,
    }
}

pub fn week_start(d: NaiveDate) -> NaiveDate {
    d - Duration::days(d.weekday().num_days_from_monday() as i64)
}

struct Row {
    date: NaiveDate,
    hours: f64,
    completed: bool,
    goal_id: Option<String>,
    category: String,
}

fn load_rows(conn: &Connection, from: &str, to: &str) -> CmdResult<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT b.date, b.start_time, b.end_time, b.completed, b.goal_id, g.category
         FROM schedule_blocks b LEFT JOIN goals g ON g.id = b.goal_id
         WHERE b.deleted_at IS NULL AND b.date >= ?1 AND b.date <= ?2",
    )?;
    let rows = stmt
        .query_map(params![from, to], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? != 0,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(date, s, e, completed, goal_id, category)| {
            let date = NaiveDate::parse_from_str(&date, "%Y-%m-%d").ok()?;
            let mins = (time_to_minutes(&e) - time_to_minutes(&s)).max(0);
            Some(Row {
                date,
                hours: mins as f64 / 60.0,
                completed,
                goal_id,
                category: normalize_category(category.as_deref()),
            })
        })
        .collect())
}

pub fn compute(conn: &Connection, from: NaiveDate, to: NaiveDate) -> CmdResult<Analytics> {
    let fmt = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
    let progress_from = week_start(to);
    let progress_to = progress_from + Duration::days(6);
    // One query covers both the requested range and the progress week.
    let rows = load_rows(conn, &fmt(from.min(progress_from)), &fmt(to.max(progress_to)))?;

    let mut weekly: BTreeMap<(NaiveDate, String), (f64, f64)> = BTreeMap::new();
    let mut daily: BTreeMap<NaiveDate, (i64, i64)> = BTreeMap::new();
    let mut by_goal: BTreeMap<String, (f64, f64)> = BTreeMap::new();
    for r in &rows {
        if r.date >= from && r.date <= to {
            let w = weekly.entry((week_start(r.date), r.category.clone())).or_default();
            w.0 += r.hours;
            if r.completed {
                w.1 += r.hours;
            }
            let d = daily.entry(r.date).or_default();
            d.1 += 1;
            if r.completed {
                d.0 += 1;
            }
        }
        if r.date >= progress_from && r.date <= progress_to {
            if let Some(g) = &r.goal_id {
                let e = by_goal.entry(g.clone()).or_default();
                e.1 += r.hours;
                if r.completed {
                    e.0 += r.hours;
                }
            }
        }
    }

    let mut stmt = conn.prepare(
        "SELECT id, title, category, COALESCE(target_weekly_hours, 0) FROM goals
         WHERE deleted_at IS NULL AND status = 'active' ORDER BY category, created_at",
    )?;
    let goal_progress = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, f64>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|(id, title, category, target)| {
            let (actual, scheduled) = by_goal.get(&id).copied().unwrap_or_default();
            GoalProgress {
                goal_id: id,
                title,
                category: normalize_category(Some(&category)),
                actual_hours: actual,
                scheduled_hours: scheduled,
                target_hours: target,
            }
        })
        .collect();

    Ok(Analytics {
        from_date: fmt(from),
        to_date: fmt(to),
        progress_week: fmt(progress_from),
        weekly_hours: weekly
            .into_iter()
            .map(|((w, category), (hours, completed_hours))| WeeklyHours {
                week: fmt(w),
                category,
                hours,
                completed_hours,
            })
            .collect(),
        daily_completion: daily
            .into_iter()
            .map(|(d, (completed, total))| DailyCompletion { date: fmt(d), completed, total })
            .collect(),
        goal_progress,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_analytics(db: State<'_, Db>, from_date: String, to_date: String) -> CmdResult<Analytics> {
    validate_date(&from_date)?;
    validate_date(&to_date)?;
    let from = NaiveDate::parse_from_str(&from_date, "%Y-%m-%d")?;
    let to = NaiveDate::parse_from_str(&to_date, "%Y-%m-%d")?;
    if to < from {
        return err("to_date must not be before from_date");
    }
    if (to - from).num_days() > MAX_DAYS {
        return err(format!("date range is limited to {MAX_DAYS} days"));
    }
    let conn = db.lock();
    compute(&conn, from, to)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn aggregates_weeks_days_and_goals() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../migrations/001_core_tables.sql")).unwrap();
        conn.execute_batch(include_str!("../migrations/002_links_milestones_sync_cursors.sql")).unwrap();
        conn.execute_batch(include_str!("../migrations/003_recurring_blocks.sql")).unwrap();
        conn.execute_batch(
            "INSERT INTO goals (id, title, category, target_weekly_hours) VALUES ('g1', 'Rust', 'Coding', 5);
             INSERT INTO goals (id, title, category, target_weekly_hours, status) VALUES ('g2', 'Old', 'Reading', 2, 'paused');
             INSERT INTO schedule_blocks (id, date, start_time, end_time, goal_id, task_name, completed) VALUES
               ('a', '2026-11-30', '09:00', '10:30', 'g1', 'x', 1),
               ('b', '2026-12-01', '09:00', '10:00', 'g1', 'x', 0),
               ('c', '2026-12-01', '11:00', '11:30', NULL, 'x', 1),
               ('d', '2026-11-24', '09:00', '11:00', 'g1', 'x', 1);
             INSERT INTO schedule_blocks (id, date, start_time, end_time, task_name, deleted_at) VALUES
               ('z', '2026-12-01', '13:00', '14:00', 'gone', 'x');",
        )
        .unwrap();
        let a = compute(&conn, d("2026-11-23"), d("2026-12-06")).unwrap();
        assert_eq!(a.progress_week, "2026-11-30");
        assert_eq!(
            a.weekly_hours,
            vec![
                WeeklyHours { week: "2026-11-23".into(), category: "coding".into(), hours: 2.0, completed_hours: 2.0 },
                WeeklyHours { week: "2026-11-30".into(), category: "coding".into(), hours: 2.5, completed_hours: 1.5 },
                WeeklyHours { week: "2026-11-30".into(), category: "general".into(), hours: 0.5, completed_hours: 0.5 },
            ]
        );
        let dec1 = a.daily_completion.iter().find(|x| x.date == "2026-12-01").unwrap();
        assert_eq!((dec1.completed, dec1.total), (1, 2), "deleted block excluded");
        assert_eq!(a.goal_progress.len(), 1, "only active goals");
        assert_eq!(a.goal_progress[0].actual_hours, 1.5);
        assert_eq!(a.goal_progress[0].scheduled_hours, 2.5);
        assert_eq!(a.goal_progress[0].target_hours, 5.0);
    }

    #[test]
    fn categories_normalize() {
        assert_eq!(normalize_category(Some("Deep_Work")), "deep work");
        assert_eq!(normalize_category(Some("deepwork")), "deep work");
        assert_eq!(normalize_category(None), "general");
        assert_eq!(week_start(d("2026-12-06")), d("2026-11-30"));
    }
}
