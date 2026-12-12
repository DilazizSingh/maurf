pub mod modules;

#[cfg(target_os = "macos")]
use modules::app_menu;
use modules::{
    agent, control, fs, git, history, lsp, net, pty, secrets, shell, vibrancy, workspace,
};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
#[cfg(target_os = "macos")]
use tauri::{PhysicalPosition, WindowEvent};
use tauri_plugin_window_state::StateFlags;

/// Drained on first read so HMR / re-mounts can't replay the launch dir.
#[derive(Default)]
struct LaunchDir(Mutex<Option<String>>);

/// Drained on first read so HMR / re-mounts can't replay the launch files.
#[derive(Default)]
struct LaunchFiles(Mutex<Vec<String>>);

#[tauri::command]
fn get_launch_dir(state: State<'_, LaunchDir>) -> Option<String> {
    state.0.lock().expect("LaunchDir mutex poisoned").take()
}

#[tauri::command]
fn get_launch_files(state: State<'_, LaunchFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().expect("LaunchFiles mutex poisoned"))
}

enum LaunchEntry {
    Dir(PathBuf),
    File(PathBuf),
}

#[derive(Default, Debug, PartialEq)]
struct LaunchTarget {
    dir: Option<String>,
    files: Vec<String>,
}

/// First dir arg (else the first file's parent) becomes the workspace; every
/// file arg is opened. Kept free of fs/env access so it stays unit-testable.
fn resolve_launch_target(entries: Vec<LaunchEntry>) -> LaunchTarget {
    let mut dir = None;
    let mut files = Vec::new();
    for entry in entries {
        match entry {
            LaunchEntry::Dir(path) => {
                if dir.is_none() {
                    dir = Some(fs::to_canon(&path));
                }
            }
            LaunchEntry::File(path) => {
                if dir.is_none() {
                    dir = path.parent().map(fs::to_canon);
                }
                files.push(fs::to_canon(&path));
            }
        }
    }
    LaunchTarget { dir, files }
}

fn parse_launch_target() -> LaunchTarget {
    let entries = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .filter_map(|arg| std::fs::canonicalize(arg).ok())
        .filter_map(|path| {
            let meta = std::fs::metadata(&path).ok()?;
            Some(if meta.is_dir() {
                LaunchEntry::Dir(path)
            } else {
                LaunchEntry::File(path)
            })
        })
        .collect();
    resolve_launch_target(entries)
}

/// The OS log folder (rotated files, secrets masked), for About > Open logs folder.
#[tauri::command]
fn open_logs_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Stops child servers and shells. On exit, and before the Windows updater
/// replaces the app (which skips the normal exit).
pub(crate) fn shutdown(app: &tauri::AppHandle) {
    modules::telemetry::on_exit();
    #[cfg(target_os = "macos")]
    modules::window_presentation::macos::uninstall();
    if let Some(state) = app.try_state::<lsp::LspState>() {
        state.kill_all();
    }
    if let Some(state) = app.try_state::<shell::ShellState>() {
        state.kill_all();
    }
    if let Some(state) = app.try_state::<control::ControlState>() {
        state.shutdown();
    }
}

const fn settings_always_on_top(is_macos: bool) -> bool {
    !is_macos
}

#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    let url_path = match tab.as_deref() {
        Some(t) if !t.is_empty() => format!("settings.html?tab={}", t),
        _ => "settings.html".to_string(),
    };

    if let Some(window) = app.get_webview_window("settings") {
        #[cfg(not(target_os = "macos"))]
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        let _ = window.set_focus();
        if let Some(t) = tab.as_deref().filter(|s| !s.is_empty()) {
            // emit() serializes via JSON — no string-escape footgun, unlike
            // eval() with format!(). Frontend listens via Tauri event API.
            let _ = window.emit("maurf:settings-tab", t);
        }
        return Ok(());
    }

    let builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(url_path.into()))
        .title("Settings")
        .inner_size(900.0, 700.0)
        .min_inner_size(820.0, 620.0)
        .resizable(true)
        .visible(false)
        .always_on_top(settings_always_on_top(cfg!(target_os = "macos")));

    // A normal-level child stays above Maurf but recedes with the app on macOS.
    // Never combine the macOS parent with always_on_top; that breaks WebView
    // compositing and can hide Settings behind the main window (#33, #957).
    let builder = if let Some(main) = app.get_webview_window("main") {
        builder.parent(&main).map_err(|e| e.to_string())?
    } else {
        builder
    };

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    // On Linux/Windows we render our own titlebar, so drop native chrome
    // and make the window transparent.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.decorations(false).transparent(true);

    #[cfg_attr(windows, allow(unused_variables))]
    let window = builder.build().map_err(|e| e.to_string())?;

    // Some Linux compositors (GNOME/Mutter with CSD-by-default) ignore the
    // builder-time decorations flag — re-assert it after realize.
    #[cfg(target_os = "linux")]
    {
        let _ = window.set_decorations(false);
    }

    #[cfg(target_os = "macos")]
    if let Some(main) = app.get_webview_window("main") {
        if let (Ok(main_pos), Ok(main_size), Ok(settings_size)) = (
            main.outer_position(),
            main.outer_size(),
            window.outer_size(),
        ) {
            let x = main_pos.x
                + ((main_size.width as i32).saturating_sub(settings_size.width as i32)) / 2;
            let y = main_pos.y
                + ((main_size.height as i32).saturating_sub(settings_size.height as i32)) / 2;
            let _ = window.set_position(PhysicalPosition::new(x, y));
        } else {
            let _ = window.center();
        }
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().collect();
        if args.get(1).map(String::as_str) == Some("__maurf_notify") {
            if let (Some(agent), Some(event)) = (args.get(2), args.get(3)) {
                agent::emit_conout_marker(agent, event);
            }
            use std::io::Write;
            let mut out = std::io::stdout();
            let _ = out.write_all(b"{}");
            let _ = out.flush();
            std::process::exit(0);
        }
    }

    modules::runtime::install();

    let launch = parse_launch_target();
    let cli_dir = launch.dir.clone();
    workspace::init_launch_cwd(cli_dir.as_deref());
    let control_state = control::ControlState::default();
    let control_for_setup = control_state.clone();

    let builder = tauri::Builder::default();
    let builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(app_menu::build)
        .on_menu_event(app_menu::handle_event);
    builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Skip restoring VISIBLE — frontend calls window.show() after first
        // paint so the user never sees a transparent window-shadow flash on
        // Windows/Linux.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(tauri_plugin_log::log::LevelFilter::Info)
                .max_file_size(5 * 1024 * 1024)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                // Same masking as command output: keys and tokens never reach a log file.
                .format(|out, message, record| {
                    let now = time::OffsetDateTime::now_utc();
                    out.finish(format_args!(
                        "[{}][{:02}:{:02}:{:02}][{}][{}] {}",
                        now.date(),
                        now.hour(),
                        now.minute(),
                        now.second(),
                        record.target(),
                        record.level(),
                        shell::redact::redact(&message.to_string())
                    ))
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // One async scheme multiplexes every terminal's output; see pty/hub.rs.
        .register_asynchronous_uri_scheme_protocol("maurf-pty", pty::stream_protocol)
        .register_asynchronous_uri_scheme_protocol("asset", fs::assets::serve)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(grants) = webview.try_state::<fs::assets::AssetGrants>() { grants.revoke_owner(webview.label()); }
                if let Some(state) = webview.try_state::<net::AiStreamState>() {
                    state.cancel_window(webview.window().label());
                }
                if let Some(state) = webview.try_state::<pty::PtyState>() {
                    state.reset_webview(webview.label());
                }
                // The reloaded page has no decision UI until it announces one.
                if let Some(state) = webview.try_state::<control::ControlState>() {
                    state
                        .hooks()
                        .broker
                        .set_window_ready(webview.label(), false);
                }
            }
        })
        .setup(move |_app| {
            // Before anything reads user data.
            modules::data_version::run(_app.handle());
            #[cfg(feature = "bench")]
            modules::bench::guard(_app.handle())?;
            #[cfg(target_os = "macos")]
            modules::window_presentation::macos::install(_app.handle());
            modules::usage::init(_app.handle());
            modules::telemetry::init(_app.handle());
            modules::updater::start(_app.handle());
            if let Err(error) = control::start(_app.handle().clone(), control_for_setup.clone()) {
                log::warn!("could not start Maurf control server: {error}");
            }
            #[cfg(target_os = "macos")]
            if let Some(main) = _app.get_webview_window("main") {
                let handle = _app.handle().clone();
                main.on_window_event(move |event| {
                    // CloseRequested can be cancelled by the frontend guard.
                    if matches!(event, WindowEvent::Destroyed) {
                        if let Some(settings) = handle.get_webview_window("settings") {
                            let _ = settings.destroy();
                        }
                    }
                });
            }
            Ok(())
        })
        .manage(pty::PtyState::default())
        .manage(modules::agent_terminal::AgentTerminalState::default())
        .manage(modules::run::RunState::default())
        .manage(net::AiStreamState::default())
        .manage(modules::ai_sessions::SessionFilesState::default())
        .manage(modules::agent_checkpoints::CheckpointState::default())
        .manage(modules::window_presentation::WindowPresentationState::default())
        .manage(control_state)
        .manage(modules::updater::UpdaterState::default())
        .manage(shell::ShellState::default())
        .manage(secrets::SecretsState::default())
        .manage(fs::watch::FsWatchState::default())
        .manage(fs::assets::AssetGrants::default())
        .manage(git::watch::GitWatchState::default())
        .manage(history::HistoryState::default())
        .manage(lsp::LspState::default())
        .manage(fs::supersede::Supersede::default())
        .manage(fs::index::FileIndexState::default())
        .manage(modules::code_intel::CodeIntelState::default())
        .manage(modules::embedded::EmbeddedState::default())
        .manage(modules::embedded::serial::SerialState::default())
        .manage({
            let registry = workspace::WorkspaceRegistry::default();
            workspace::bootstrap_registry(&registry);
            if let Some(ref launch_dir) = cli_dir {
                let _ = registry.authorize(launch_dir);
            }
            registry
        })
        .manage(LaunchDir(Mutex::new(cli_dir)))
        .manage(LaunchFiles(Mutex::new(launch.files)))
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
            pty::pty_write,
            pty::pty_stream_open,
            pty::pty_set_presentation,
            pty::pty_set_colors,
            pty::pty_diagnostics,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_close_all,
            pty::pty_has_foreground_process,
            pty::pty_has_foreground_job,
            pty::pty_shell_name,
            pty::pty_session_shell,
            pty::pty_list_shells,
            modules::run::run_check,
            modules::run::run_prepare,
            modules::run::run_project_prepare,
            modules::run::run_stop,
            modules::run::run_settings_get,
            modules::run::run_settings_set,
            fs::tree::list_subdirs,
            fs::tree::fs_read_dir,
            fs::file::fs_read_file,
            fs::ai::ai_read_file,
            fs::ai::ai_read_dir,
            fs::ai::ai_grep,
            fs::ai::ai_glob,
            fs::assets::asset_grant,
            fs::assets::asset_revoke,
            fs::media::media_info,
            fs::media::media_poster,
            fs::media::fs_open_default,
            fs::project_memory::fs_read_project_memory,
            fs::file::fs_write_file,
            fs::file::fs_stat,
            fs::file::fs_canonicalize,
            fs::mutate::fs_create_file,
            fs::mutate::fs_create_dir,
            fs::mutate::fs_rename,
            fs::mutate::fs_move,
            fs::mutate::fs_delete,
            fs::mutate::fs_delete_batch,
            fs::copy::fs_copy,
            fs::clipboard::fs_clipboard_paths,
            fs::watch::fs_watch_add,
            fs::watch::fs_watch_remove,
            lsp::lsp_detect,
            lsp::lsp_host_pid,
            lsp::lsp_resolve_root,
            lsp::lsp_spawn,
            lsp::lsp_send,
            lsp::lsp_kill,
            fs::search::fs_search,
            fs::search::fs_warm_index,
            fs::search::fs_list_files,
            fs::grep::fs_grep,
            fs::grep::fs_grep_interactive,
            fs::grep::fs_glob,
            modules::embedded::embedded_open,
            modules::embedded::embedded_project,
            modules::embedded::embedded_focus,
            modules::embedded::embedded_settings_get,
            modules::embedded::embedded_settings_set,
            modules::embedded::embedded_mode,
            modules::embedded::embedded_cancel,
            modules::embedded::arduino_cli_status,
            modules::embedded::arduino_cli_install,
            modules::embedded::arduino_cores,
            modules::embedded::arduino_core,
            modules::embedded::platformio_status,
            modules::embedded::embedded_ports,
            modules::embedded::arduino_boards,
            modules::embedded::embedded_choice_get,
            modules::embedded::embedded_choice_set,
            modules::embedded::embedded_run,
            modules::embedded::serial_open,
            modules::embedded::serial_close,
            modules::embedded::serial_write,
            modules::embedded::serial_status,
            modules::embedded::serial_snapshot,
            modules::embedded::serial_clear,
            modules::embedded::serial_save_log,
            modules::embedded::serial_export_csv,
            modules::embedded::serial_settings_get,
            modules::embedded::serial_settings_set,
            modules::embedded::platformio_boards,
            modules::embedded::embedded_libraries,
            modules::embedded::embedded_library_search,
            modules::embedded::embedded_library_deps,
            modules::embedded::embedded_library,
            modules::embedded::embedded_library_zip,
            modules::embedded::embedded_examples,
            modules::embedded::embedded_open_example,
            modules::embedded::embedded_new_defaults,
            modules::embedded::embedded_new_project,
            modules::embedded::agent::embedded_agent_assess,
            modules::embedded::agent::embedded_agent_approve,
            modules::embedded::agent::embedded_agent_boards,
            modules::embedded::agent::embedded_agent_compile,
            modules::embedded::agent::embedded_agent_upload,
            modules::embedded::agent::embedded_agent_read_serial,
            modules::embedded::agent::embedded_agent_cancel,
            modules::embedded::agent::embedded_agent_write_serial,
            modules::embedded::agent::embedded_agent_install_library,
            modules::embedded::agent::embedded_agent_context,
            modules::embedded::agent::embedded_serial_for_ai,
            modules::embedded::secrets::embedded_secret_view,
            modules::embedded::secrets::embedded_secret_restore,
            modules::embedded::secrets::embedded_redact_model,
            modules::code_intel::code_index_status,
            modules::code_intel::code_query,
            modules::code_intel::code_import_report,
            modules::code_intel::code_reindex,
            modules::code_intel::live::code_buffer_set,
            modules::code_intel::live::code_buffer_diff,
            modules::code_intel::live::ai_context_snapshot,
            modules::code_intel::context::ai_context_build,
            modules::code_intel::context::ai_symbol_search,
            modules::code_intel::context::ai_symbol_read,
            modules::code_intel::context::ai_redact,
            modules::ai_budget::ai_context_fit,
            modules::ai_models::ai_models_resolve,
            modules::ai_models::ai_models_refresh,
            modules::ai_models::ai_model_detail,
            modules::ai_models::ai_model_override,
            modules::ai_models::ai_model_profile,
            modules::ai_models::ai_autocomplete_model,
            modules::ai_models::ai_adapters_load,
            modules::ai_models::routing::ai_route,
            modules::ai_models::routing::ai_route_plan,
            modules::ai_models::routing::ai_route_classify,
            modules::ai_models::scores::ai_scores_save,
            modules::ai_models::scores::ai_scores,
            modules::ai_models::scores::ai_scores_export,
            modules::ai_models::judge::ai_judge,
            modules::memory::memory_list,
            modules::memory::memory_change,
            modules::code_intel::code_preview,
            modules::code_intel::project::project_architecture,
            modules::code_intel::project::project_graph,
            modules::code_intel::project::project_graph_text,
            modules::code_intel::project::project_summary,
            modules::code_intel::project::project_summary_plan,
            modules::code_intel::project::project_summary_store,
            modules::code_intel::project::project_summary_export,
            git::clone::git_clone,
            git::commands::git_resolve_repo,
            git::commands::git_panel_snapshot,
            git::commands::git_status,
            git::commands::git_diff,
            git::commands::git_diff_content,
            git::commands::git_stage,
            git::commands::git_unstage,
            git::commands::git_discard,
            git::commands::git_commit,
            git::commands::git_fetch,
            git::commands::git_pull_ff_only,
            git::commands::git_push,
            git::commands::git_log,
            git::commands::git_show_commit,
            git::commands::git_commit_files,
            git::commands::git_commit_file_diff,
            git::commands::git_remote_url,
            git::commands::git_list_branches,
            git::commands::git_checkout_branch,
            git::commands_review::git_merge_base,
            git::commands_review::git_diff_summary,
            git::commands_review::git_diff_file,
            git::commands_review::git_apply_hunks,
            git::commands_review::git_worktree_list,
            git::commands_review::git_worktree_add,
            git::commands_tasks::task_project_config,
            git::commands_tasks::task_worktree_list,
            git::commands_tasks::task_worktree_create,
            git::commands_tasks::task_worktree_prepare_archive,
            git::commands_tasks::task_worktree_archive,
            git::commands_tasks::task_worktree_restore,
            git::commands_tasks::task_worktree_disk_usage,
            git::commands_review::git_worktree_remove,
            git::commands_review::git_worktree_prune,
            git::commands_review::git_checkpoint_create,
            git::commands_review::git_checkpoint_list,
            git::commands_review::git_checkpoint_restore,
            git::commands_review::git_checkpoint_prune,
            git::commands_review::git_branch_create,
            git::commands_review::git_branch_rename,
            git::commands_review::git_upstream_info,
            git::commands_review::git_watch,
            git::commands_review::git_unwatch,
            shell::shell_run_command,
            shell::shell_session_open,
            shell::shell_session_run,
            shell::shell_session_run_live,
            shell::shell_run_cancel,
            shell::shell_write_run_log,
            shell::shell_session_close,
            shell::shell_bg_spawn,
            shell::shell_bg_logs,
            shell::shell_bg_kill,
            shell::shell_bg_restart,
            shell::shell_bg_kill_session,
            shell::shell_bg_kill_under,
            shell::project_detect_commands,
            shell::shell_bg_list,
            workspace::wsl_list_distros,
            workspace::wsl_default_distro,
            workspace::ipc::wsl_home,
            workspace::workspace_authorize,
            workspace::workspace_current_dir,
            control::control_frontend_ready,
            control::control_respond,
            modules::agent_events::agent_decisions_ready,
            modules::agent_events::agent_decision_respond,
            modules::agent_terminal::agent_terminal_list,
            modules::agent_terminal::agent_terminal_create,
            modules::agent_terminal::agent_terminal_adopt,
            modules::agent_terminal::agent_terminal_relaunch,
            modules::agent_terminal::agent_terminal_close,
            modules::agent_terminal::agent_terminal_forget,
            modules::agent_terminal::agent_terminal_detect,
            modules::jump::jump_rank,
            modules::jump::jump_worktrees,
            get_launch_dir,
            get_launch_files,
            open_settings_window,
            open_logs_folder,
            modules::telemetry::telemetry_settings,
            modules::telemetry::telemetry_set_enabled,
            modules::telemetry::telemetry_notice_seen,
            modules::telemetry::telemetry_track,
            modules::updater::update_state,
            modules::updater::update_check,
            modules::updater::update_download,
            modules::updater::update_skip,
            modules::updater::update_settings,
            modules::updater::update_install,
            agent::agent_enable_hooks,
            agent::agent_disable_hooks,
            agent::agent_hooks_plan,
            agent::agent_hooks_apply,
            agent::agent_hooks_status,
            secrets::secrets_get,
            secrets::secrets_set,
            secrets::secrets_delete,
            secrets::secrets_get_all,
            net::lm_ping,
            net::ai_http_stream,
            net::ai_http_cancel,
            net::ai_http_ack,
            modules::ai_providers::ai_model_stream,
            modules::ai_providers::ai_provider_check,
            modules::ai_providers::access::ai_access_check,
            modules::usage::usage_summary,
            modules::usage::usage_spend,
            modules::usage::usage_settings,
            modules::usage::usage_settings_save,
            modules::usage::usage_prices,
            modules::usage::usage_price_set,
            modules::usage::usage_prices_refresh,
            modules::usage::usage_export,
            modules::usage::usage_clear,
            modules::ai_sessions::ai_session_load,
            modules::ai_sessions::ai_session_save,
            modules::ai_images::ai_image_sniff,
            modules::ai_images::ai_image_attach_path,
            modules::ai_images::ai_image_attach_bytes,
            modules::ai_images::ai_image_preview,
            modules::ai_sessions::ai_session_delete,
            modules::ai_sessions::ai_session_finish_migration,
            modules::ai_sessions::ai_session_prune_backup,
            modules::agent_guard::agent_assess_action,
            modules::agent_checkpoints::agent_checkpoint_record,
            modules::agent_checkpoints::agent_checkpoint_list,
            modules::agent_checkpoints::agent_checkpoint_preview,
            modules::agent_checkpoints::agent_checkpoint_restore,
            modules::agent_checkpoints::agent_checkpoint_delete_session,
            modules::agent_tasks::agent_task_save,
            modules::agent_tasks::agent_task_load,
            modules::agent_tasks::agent_task_check,
            modules::agent_tasks::agent_task_delete,
            modules::agent_history::agent_history_save,
            modules::agent_history::agent_history_list,
            modules::agent_history::agent_history_get,
            modules::agent_history::agent_history_clear,
            modules::agent_roles::agent_roles_load,
            modules::agent_board::agent_board_plan,
            modules::agent_board::agent_board_start,
            modules::agent_board::agent_board_attach,
            modules::agent_board::agent_board_finish,
            modules::agent_board::agent_board_edit,
            modules::agent_board::agent_board_act,
            modules::agent_board::agent_board_get,
            modules::agent_board::agent_board_list,
            modules::agent_defs::agent_defs_load,
            modules::agent_defs::agent_defs_check,
            modules::agent_defs::agent_defs_save,
            modules::agent_defs::agent_defs_delete,
            modules::agent_defs::agent_defs_trust,
            modules::agent_defs::agent_defs_import,
            modules::agent_defs::agent_defs_export,
            modules::agent_defs::agent_defs_draft,
            modules::team::team_instructions,
            modules::team::team_instructions_trust,
            modules::team::team_instructions_save,
            modules::team::team_models,
            modules::team::team_models_choose,
            modules::team::team_models_save,
            modules::team::team_models_export,
            modules::share::share_preview,
            modules::share::share_save,
            modules::share::share_list,
            modules::share::share_open,
            modules::agent_board::agent_board_restore,
            modules::agent_merge::agent_board_merge,
            modules::agent_bus::agent_bus_ask,
            modules::agent_bus::agent_bus_answer,
            modules::agent_bus::agent_bus_handoff,
            modules::agent_bus::agent_bus_share,
            modules::agent_bus::agent_bus_read,
            modules::agent_bus::agent_bus_claim,
            modules::agent_bus::agent_bus_inbox,
            modules::agent_bus::agent_bus_get,
            modules::agent_bus::agent_bus_reply,
            modules::agent_bus::agent_bus_edit,
            modules::agent_bus::agent_bus_digest,
            modules::agent_bus::agent_bus_delete,
            modules::agent_workspace::agent_workspace_unsupported,
            modules::agent_workspace::agent_workspace_is_git,
            modules::agent_workspace::agent_workspace_create,
            modules::agent_workspace::agent_workspace_changes,
            modules::agent_workspace::agent_workspace_review,
            modules::agent_workspace::agent_workspace_apply,
            modules::agent_workspace::agent_workspace_discard,
            modules::agent_workspace::agent_workspace_list,
            modules::agent_workspace::agent_workspace_diffs,
            modules::agent_workspace::agent_workspace_discard_plan,
            modules::agent_workspace::agent_workspace_leftovers,
            modules::agent_workspace::agent_workspace_settle_leftovers,
            modules::agent_workspace::agent_workspace_usage,
            modules::agent_confine::agent_confine,
            modules::agent_merge::agent_board_resolve,
            modules::agent_merge::agent_board_verify,
            modules::agent_merge::agent_board_verify_stop,
            history::history_suggest,
            history::history_commands,
            history::history_record,
            history::history_list,
            vibrancy::window_backdrop_kind,
            vibrancy::window_set_backdrop,
            modules::window_presentation::window_presentation_state,
            #[cfg(feature = "bench")]
            modules::bench::bench_config,
            #[cfg(feature = "bench")]
            modules::bench::bench_window,
            #[cfg(feature = "bench")]
            modules::bench::bench_exit,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::Destroyed,
                    ..
                } => {
                    if let Some(grants) = app.try_state::<fs::assets::AssetGrants>() { grants.revoke_owner(&label); }
                    if let Some(state) = app.try_state::<net::AiStreamState>() {
                        state.cancel_window(&label);
                    }
                    if let Some(state) = app.try_state::<pty::PtyState>() {
                        state.destroy_webview(&label);
                    }
                }
                // Servers exit on stdin EOF, but destructors are not guaranteed
                // on process exit; kill explicitly.
                tauri::RunEvent::Exit => shutdown(app),
                // macOS delivers "Open With" files here, not as argv (cold and
                // warm start, several at once). Seed the drain-once state and
                // emit; canonicalize so the /tmp -> /private/tmp symlink can't
                // defeat openFileTab's path dedupe against a CLI launch.
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Opened { urls } => {
                    let entries = urls
                        .iter()
                        .filter_map(|u| u.to_file_path().ok())
                        .filter_map(|p| std::fs::canonicalize(p).ok())
                        .filter(|p| p.is_file())
                        .map(LaunchEntry::File)
                        .collect();
                    let target = resolve_launch_target(entries);
                    if target.files.is_empty() {
                        return;
                    }
                    if let Some(dir) = &target.dir {
                        if let Some(registry) = app.try_state::<workspace::WorkspaceRegistry>() {
                            let _ = registry.authorize(dir);
                        }
                        if let Some(state) = app.try_state::<LaunchDir>() {
                            *state.0.lock().expect("LaunchDir mutex poisoned") = Some(dir.clone());
                        }
                    }
                    if let Some(state) = app.try_state::<LaunchFiles>() {
                        *state.0.lock().expect("LaunchFiles mutex poisoned") = target.files.clone();
                    }
                    let _ = app.emit("maurf:open-file", target.files);
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod launch_target_tests {
    use super::{resolve_launch_target, settings_always_on_top, LaunchEntry, LaunchTarget};
    use std::path::PathBuf;

    #[test]
    fn no_entries_resolves_to_empty() {
        assert_eq!(resolve_launch_target(vec![]), LaunchTarget::default());
    }

    #[test]
    fn dir_arg_sets_workspace_and_opens_nothing() {
        let out = resolve_launch_target(vec![LaunchEntry::Dir(PathBuf::from("/home/u/proj"))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert!(out.files.is_empty());
    }

    #[test]
    fn file_arg_opens_file_and_uses_parent_as_workspace() {
        let out = resolve_launch_target(vec![LaunchEntry::File(PathBuf::from(
            "/home/u/proj/main.rs",
        ))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert_eq!(out.files, vec!["/home/u/proj/main.rs".to_string()]);
    }

    #[test]
    fn multiple_files_all_open_and_first_parent_wins() {
        let out = resolve_launch_target(vec![
            LaunchEntry::File(PathBuf::from("/a/one.txt")),
            LaunchEntry::File(PathBuf::from("/b/two.txt")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/a"));
        assert_eq!(
            out.files,
            vec!["/a/one.txt".to_string(), "/b/two.txt".to_string()]
        );
    }

    #[test]
    fn explicit_dir_takes_precedence_over_file_parent() {
        let out = resolve_launch_target(vec![
            LaunchEntry::Dir(PathBuf::from("/workspace")),
            LaunchEntry::File(PathBuf::from("/other/x.rs")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/workspace"));
        assert_eq!(out.files, vec!["/other/x.rs".to_string()]);
    }

    #[test]
    fn settings_float_only_outside_macos() {
        assert!(!settings_always_on_top(true));
        assert!(settings_always_on_top(false));
    }
}
