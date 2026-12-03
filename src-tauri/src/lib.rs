mod ai_assist;
mod ai_bridge;
mod analytics;
mod crud;
mod data_io;
mod db;
mod deploy;
mod focus;
mod models;
mod notify;
mod obsidian;
mod settings;
mod sync;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    focus::handle_shortcut(app, shortcut, event.state());
                })
                .build(),
        )
        .manage(focus::FocusState::default())
        .manage(notify::Notifier::default())
        .setup(|app| {
            // PALACE_DATA_DIR keeps the database and settings in another folder
            // (demos, screenshots, testing without touching real data).
            let override_dir = std::env::var_os("PALACE_DATA_DIR").map(std::path::PathBuf::from);
            let data_dir = match &override_dir {
                Some(d) => d.clone(),
                None => app.path().app_data_dir()?,
            };
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("palace.db");
            let db = db::Db::open(&db_path)
                .map_err(|e| format!("failed to open database {}: {}", db_path.display(), e.0))?;
            log::info!("database at {} (client {})", db_path.display(), db.client_id);
            app.manage(db);

            let config_dir = match override_dir {
                Some(d) => d,
                None => app.path().app_config_dir()?,
            };
            app.manage(settings::SettingsStore::load(config_dir.join("settings.json")));

            focus::register_focus_shortcut(app.handle());
            notify::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // goals
            crud::create_goal,
            crud::update_goal,
            crud::delete_goal,
            crud::list_goals,
            crud::get_goal,
            // milestones
            crud::create_milestone,
            crud::update_milestone,
            crud::delete_milestone,
            crud::list_milestones,
            crud::get_milestone,
            crud::get_milestones_for_goal,
            crud::get_unscheduled_milestones,
            // schedule blocks
            crud::create_block,
            crud::update_block,
            crud::delete_block,
            crud::list_blocks,
            crud::get_block,
            crud::get_blocks_for_date,
            crud::duplicate_block,
            // block tags
            crud::set_block_tags,
            crud::list_tags,
            crud::get_blocks_by_tag,
            // undo support
            crud::restore_row,
            // block links
            crud::create_link,
            crud::update_link,
            crud::delete_link,
            crud::list_links,
            crud::get_link,
            crud::get_links_for_date,
            // recurring block templates
            crud::create_block_template,
            crud::update_block_template,
            crud::delete_block_template,
            crud::list_block_templates,
            crud::generate_recurring_blocks,
            // analytics
            analytics::get_analytics,
            // notifications
            notify::schedule_notification,
            // export / import
            data_io::export_data,
            data_io::import_data,
            data_io::export_data_to_file,
            data_io::read_import_file,
            // settings
            settings::get_settings,
            settings::save_settings,
            // focus chamber
            focus::enter_focus,
            focus::exit_focus,
            focus::get_focus_status,
            focus::list_monitors,
            // ai bridge
            ai_bridge::decompose_goal,
            ai_bridge::synthesize_schedule,
            ai_bridge::generate_daily_review,
            ai_bridge::check_claude_cli,
            ai_assist::ai_assist,
            ai_assist::estimate_ai_context,
            // obsidian
            obsidian::export_to_obsidian,
            // sync
            sync::sync_status,
            sync::sync_pending_changes,
            sync::sync_mark_pushed,
            sync::sync_apply_remote,
            // server deploy
            deploy::deploy_server,
            deploy::check_server_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Palace");
}
