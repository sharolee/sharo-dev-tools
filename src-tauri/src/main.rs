//! sharoDevTools —— Tauri v2 桌面壳（T-04-001 自 Electron 移植）。
//!
//! 职责：窗口、原生菜单、命令注册、数据目录固化、日志。
//! 业务逻辑按域拆分在 `services/`（端口扫描 / Cloudflare 通道 / 启动命令 / 技能控制台），
//! 本壳只做装配与 IPC 适配，对标 Electron 版 src/main/index.ts + ipc/index.ts。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cmd;
mod commands;
mod config;
mod data_dir;
mod launcher_store;
mod log;
mod parse;
mod process_scan;
mod shared;
mod services;

use commands::AppState;
use tauri::Manager;

/// 无头自检开关：`sharoDevTools.exe --devtools-scan-once`。
/// 动因：tauri dev CLI 不透传应用参数（basic-memory gotcha/tauri-v2-windows-packaging-and-ipc-gotchas），
/// GUI 冒烟之外的功能证据（端口扫描真实跑通）走这个通道；release 构建无控制台窗口，仅 debug 有意义。
fn headless_scan_once() -> bool {
    let listeners = match process_scan::scan_listeners() {
        Ok(listeners) => listeners,
        Err(error) => {
            eprintln!("scan failed: {error}");
            std::process::exit(2);
        }
    };
    let scanned_at = chrono::Local::now().format("%H:%M:%S").to_string();
    let payload = serde_json::json!({ "scannedAt": scanned_at, "count": listeners.len(), "listeners": listeners });
    println!("{payload}");
    true
}

fn main() {
    if std::env::args().any(|arg| arg == "--devtools-scan-once") {
        headless_scan_once();
        return;
    }

    // 数据目录固化（SSM 口径）：~/.sharo-dev-tools 为主，候选链见 data_dir.rs；
    // 首启从旧位置（Electron 版 %APPDATA%/sharo-dev-tools/devtools 等）复制不覆盖。
    let override_dir = data_dir::parse_data_dir_override(std::env::args());
    let candidates = data_dir::candidate_dirs(override_dir);
    let resolved = data_dir::resolve_data_dir(&candidates);
    let legacy = data_dir::legacy_data_dirs();
    let copied = data_dir::migrate_legacy_data(&resolved, &legacy);

    let data_dir = resolved.clone();
    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        eprintln!("[devtools] create data dir failed: {error}");
    }
    log::init_logger(&data_dir);
    log::append_log(
        "info",
        &format!(
            "app ready, dataDir={} migratedFromLegacy={copied} legacyCandidates={}?",
            data_dir.display(),
            legacy.len()
        ),
    );

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState { data_dir })
        .invoke_handler(tauri::generate_handler![
            // 端口扫描
            commands::scan_ports,
            commands::get_proc_info,
            commands::kill_process,
            // 启动命令
            commands::save_launcher,
            commands::list_launchers,
            commands::run_launcher,
            commands::remove_launcher,
            // Cloudflare 快速通道
            commands::cf_status,
            commands::tunnel_list,
            commands::tunnel_create,
            commands::tunnel_stop,
            commands::tunnel_stop_all,
            // 应用信息
            commands::app_info,
            // 技能领域控制台
            commands::skill_console_state,
            commands::skill_console_config,
            commands::skill_console_domains,
            commands::skill_console_files,
            commands::skill_console_file,
        ])
        .setup(|app| {
            let menu = match commands::build_menu(app) {
                Ok(menu) => menu,
                Err(error) => {
                    log::append_log("error", &format!("build_menu failed: {error}"));
                    return Err(Box::new(error));
                }
            };
            log::append_log("info", "menu built");
            if let Err(error) = app.set_menu(menu) {
                log::append_log("error", &format!("set_menu failed: {error}"));
                return Err(Box::new(error));
            }
            log::append_log("info", "menu set");
            app.on_menu_event(|app, event| commands::handle_menu_event(app, &event));
            let data_dir = app.state::<AppState>().data_dir.clone();
            log::append_log("info", &format!("data root: {}", data_dir.display()));
            // 对标 Electron 版 bootstrap 的 cleanupStaleState
            let stale = services::cloudflared::cleanup_stale_state(&data_dir);
            log::append_log("info", &format!("cleanupStaleState: removed {stale}"));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building sharoDevTools")
        .run(|_app, _event| {});
}