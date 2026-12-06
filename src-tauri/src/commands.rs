//! commands.rs — Tauri 命令层 + 原生菜单（对标 Electron 版 src/main/ipc/index.ts + menu.ts）。
//!
//! 命令名与 Electron IPC 通道一一对应（scanPorts→scan_ports …kebab→snake_case，与前端
//! src/lib/api.ts 的 invoke 名对齐）。业务逻辑全部在 services/*，本层只做装配、
//! 参数兜底、错误兜底（Electron 版 handler 不 reject 的通道，这里也一律不 reject）。

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::config::skill_console_config_file;
use crate::log::append_log;
use crate::process_scan::{get_windows_proc_info, kill_process as kill_process_impl, scan_listeners};
use crate::services::cloudflared;
use crate::services::skill_console as skill_console_service;
use crate::shared::*;
use crate::launcher_store;

/// 应用状态：解析后的数据目录（main.rs 启动时固化并 manage；命令层全部经 State 取用）
pub struct AppState {
    pub data_dir: std::path::PathBuf,
}

/* ================================================================
 * 菜单事件通道名（与 shared/ipc.ts 的 MENU_COMMANDS 逐字一致）
 * ================================================================ */

pub const MENU_RESCAN: &str = "menu:rescan";
pub const MENU_LAUNCHER_MANAGER: &str = "menu:launcher-manager";
pub const MENU_GOTO: &str = "menu:goto";

/// 菜单项 id 前缀：goto 条目 id = `goto:<tool-key>`
const GOTO_PREFIX: &str = "goto:";

/* ================================================================ *
 * 端口扫描
 * ================================================================ */

/// devtools:scan-ports
#[tauri::command]
pub async fn scan_ports() -> Result<ScanResult, String> {
    let started = std::time::Instant::now();
    // netstat/tasklist/HTTP 探测全是阻塞 IO，转后台线程不占命令线程（对标 Electron async handler）
    let result = tauri::async_runtime::spawn_blocking(scan_listeners)
        .await
        .map_err(|error| format!("扫描任务失败：{error}"))?;
    let listeners = result?;
    Ok(ScanResult {
        listeners,
        scanned_at: chrono::Local::now().format("%H:%M:%S").to_string(),
        duration_ms: started.elapsed().as_millis() as i64,
    })
}

/// devtools:get-proc-info（pid<=0 或查询失败一律 null，对标 Electron 版不 reject）
#[tauri::command]
pub async fn get_proc_info(pid: Option<i64>) -> Result<Option<WindowsProcInfo>, String> {
    let pid = match pid {
        Some(pid) if pid > 0 && pid <= u32::MAX as i64 => pid as u32,
        _ => return Ok(None),
    };
    tauri::async_runtime::spawn_blocking(move || get_windows_proc_info(pid))
        .await
        .map_err(|error| format!("进程信息查询失败：{error}"))
}

/// devtools:kill-process（payload { pid, procName }）
#[tauri::command]
pub async fn kill_process(pid: Option<i64>, proc_name: Option<String>) -> Result<OpResult, String> {
    let pid = match pid {
        Some(pid) if pid > 0 && pid <= u32::MAX as i64 => pid as u32,
        _ => return Ok(OpResult::fail("无有效 PID，无法终止")),
    };
    let proc_name = proc_name.clone();
    match tauri::async_runtime::spawn_blocking(move || kill_process_impl(pid, proc_name.as_deref())).await {
        Ok(result) => Ok(result),
        Err(error) => Ok(OpResult::fail(format!("终止任务失败：{error}"))),
    }
}

/* ================================================================ *
 * 启动命令
 * ================================================================ */

/// devtools:save-launcher（失败转 OpResult{ok:false}，对标 Electron 版）
#[tauri::command]
pub fn save_launcher(state: State<'_, AppState>, payload: SaveLauncherRequest) -> OpResult {
    match launcher_store::save_launcher(&state.data_dir, &payload) {
        Ok((ok, message)) => OpResult { ok, message },
        Err(message) => {
            append_log("error", &format!("saveLauncher failed: {message}"));
            OpResult::fail(message)
        }
    }
}

/// devtools:list-launchers
#[tauri::command]
pub fn list_launchers(state: State<'_, AppState>) -> Vec<Launcher> {
    launcher_store::list_launchers(&state.data_dir)
}

/// devtools:run-launcher
#[tauri::command]
pub fn run_launcher(state: State<'_, AppState>, id: String) -> OpResult {
    match launcher_store::load_launchers(&state.data_dir).into_iter().find(|item| item.id == id) {
        Some(item) => {
            let result = launcher_store::run_launcher(&state.data_dir, &item);
            if !result.ok {
                append_log("error", &format!("runLauncher failed: {}", result.message));
            }
            result
        }
        None => OpResult::fail("启动命令不存在（可能已被删除）"),
    }
}

/// devtools:remove-launcher
#[tauri::command]
pub fn remove_launcher(state: State<'_, AppState>, id: String) -> OpResult {
    let removed = launcher_store::remove_launcher(&state.data_dir, &id);
    OpResult {
        ok: removed,
        message: "已删除".to_string(),
    }
}

/* ================================================================ *
 * Cloudflare 快速通道
 * ================================================================ */

/// devtools:cf-status（cloudflared 二进制定位不依赖状态文件，无需 data_dir）
#[tauri::command]
pub fn cf_status() -> CloudflaredStatus {
    cloudflared::get_status()
}

/// devtools:tunnel-list
#[tauri::command]
pub fn tunnel_list(state: State<'_, AppState>) -> Vec<TunnelEntry> {
    cloudflared::discover_tunnels(&state.data_dir)
}

/// devtools:tunnel-create（对标 Electron 版：不 reject，失败回 OpResult + 可选 tunnel）
#[tauri::command]
pub fn tunnel_create(state: State<'_, AppState>, payload: CreateTunnelRequest) -> CreateTunnelResult {
    let (result, tunnel) = cloudflared::start_tunnel(&state.data_dir, &payload);
    CreateTunnelResult { ok: result.ok, message: result.message, tunnel }
}

/// devtools:tunnel-stop
#[tauri::command]
pub fn tunnel_stop(state: State<'_, AppState>, pid: u32) -> OpResult {
    cloudflared::stop_tunnel(&state.data_dir, pid)
}

/// devtools:tunnel-stop-all
#[tauri::command]
pub fn tunnel_stop_all(state: State<'_, AppState>) -> StopAllResult {
    let (ok, fail) = cloudflared::stop_all_tunnels(&state.data_dir);
    StopAllResult { ok, fail }
}

/// devtools:app-info
#[tauri::command]
pub fn app_info(app: AppHandle, state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        data_dir: state.data_dir.display().to_string(),
        platform: "win32".to_string(),
    }
}

/* ================================================================ *
 * 技能领域控制台
 * ================================================================ */

fn empty_admin_state(config: &AdminConfig, warnings: Vec<String>) -> AdminState {
    AdminState {
        skills_dir: config.skills_dir.clone(),
        map_path: config.map_path.clone(),
        skills: Vec::new(),
        version: 1,
        domains: Vec::new(),
        stats: AdminStats::default(),
        warnings,
        server_time: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    }
}

/// devtools:skill-console-state（渲染端首次加载不传 payload → 兜底空对象后读持久化路径）
#[tauri::command]
pub fn skill_console_state(state: State<'_, AppState>, payload: Option<SkillConsoleStateRequest>) -> AdminState {
    let payload = payload.unwrap_or_default();
    let persisted = skill_console_service::read_persisted_paths(
        &skill_console_config_file(&state.data_dir).to_string_lossy(),
    );
    let config = AdminConfig {
        skills_dir: payload.skills_dir.clone().unwrap_or(persisted.skills_dir),
        map_path: payload.map_path.clone().unwrap_or(persisted.map_path),
    };
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| skill_console_service::compute_state(&config))) {
        Ok(result) => result,
        Err(_) => {
            append_log("error", "skillConsoleState panicked; fallback to empty state");
            empty_admin_state(&config, vec!["技能控制台状态组装失败，已降级为空状态".to_string()])
        }
    }
}

/// devtools:skill-console-config
#[tauri::command]
pub fn skill_console_config(state: State<'_, AppState>, payload: SkillConsoleConfigRequest) -> SkillConsoleSaveResponse {
    let config_file = skill_console_config_file(&state.data_dir).to_string_lossy().to_string();
    match skill_console_service::write_persisted_paths(&config_file, &AdminPersistedPaths {
        skills_dir: payload.skills_dir.clone(),
        map_path: payload.map_path.clone(),
    }) {
        Ok(backup_path) => {
            let config = AdminConfig { skills_dir: payload.skills_dir, map_path: payload.map_path };
            SkillConsoleSaveResponse {
                ok: true,
                backup_path,
                state: Some(skill_console_service::compute_state(&config)),
                error: None,
                warnings: Vec::new(),
                errors: Vec::new(),
            }
        }
        Err(error) => {
            append_log("error", &format!("skillConsoleConfig failed: {error}"));
            SkillConsoleSaveResponse { ok: false, backup_path: None, state: None, error: Some(format!("路径保存失败：{error}")), warnings: Vec::new(), errors: Vec::new() }
        }
    }
}

/// devtools:skill-console-domains（校验不过不写盘；对标 Electron 版）
#[tauri::command]
pub fn skill_console_domains(payload: SkillConsoleDomainsRequest) -> SkillConsoleSaveResponse {
    let config = AdminConfig {
        skills_dir: payload.skills_dir.clone(),
        map_path: payload.map_path.clone(),
    };
    let computed = skill_console_service::compute_state(&config);
    // prefix 口径与 TS 版一致：技能库目录名（空目录时为空串）
    let prefix = std::path::Path::new(&computed.skills_dir)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let raw = serde_json::json!({
        "version": payload.version,
        "domains": payload.domains,
    });
    let validation = skill_console_service::validate_domain_map(&raw, &computed.skills, &prefix);
    if !validation.errors.is_empty() {
        return SkillConsoleSaveResponse {
            ok: false,
            backup_path: None,
            state: None,
            error: None,
            warnings: validation.warnings,
            errors: validation.errors,
        };
    }
    if computed.map_path.is_empty() {
        return SkillConsoleSaveResponse {
            ok: false,
            backup_path: None,
            state: None,
            error: Some("未配置领域映射路径".to_string()),
            warnings: validation.warnings,
            errors: Vec::new(),
        };
    }
    match skill_console_service::write_domain_map(&computed.map_path, &validation.map) {
        Ok(backup_path) => SkillConsoleSaveResponse {
            ok: true,
            backup_path,
            state: Some(skill_console_service::compute_state(&config)),
            error: None,
            warnings: validation.warnings,
            errors: Vec::new(),
        },
        Err(error) => {
            append_log("error", &format!("skillConsoleDomains failed: {error}"));
            SkillConsoleSaveResponse { ok: false, backup_path: None, state: None, error: Some(format!("领域映射保存失败：{error}")), warnings: validation.warnings, errors: Vec::new() }
        }
    }
}

/// devtools:skill-console-files
#[tauri::command]
pub fn skill_console_files(payload: SkillConsoleFilesRequest) -> SkillConsoleFilesResponse {
    match skill_console_service::list_skill_files(&payload.skills_dir, &payload.dir) {
        Ok(files) => SkillConsoleFilesResponse { dir: payload.dir, files, error: None },
        Err(error) => {
            append_log("error", &format!("skillConsoleFiles failed: {error}"));
            SkillConsoleFilesResponse { dir: payload.dir, files: Vec::new(), error: Some(error) }
        }
    }
}

/// skill-console-file 响应（成功返回内容；越界/不存在等返回 error 字段，content=null）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileResult {
    pub path: String,
    pub size: u64,
    pub content: Option<String>,
    pub binary: bool,
    pub oversized: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// devtools:skill-console-file
#[tauri::command]
pub fn skill_console_file(payload: SkillConsoleFileRequest) -> SkillFileResult {
    match skill_console_service::read_skill_file(&payload.skills_dir, &payload.dir_name, &payload.path) {
        Ok(content) => SkillFileResult {
            path: content.path,
            size: content.size,
            content: content.content,
            binary: content.binary,
            oversized: content.oversized,
            error: None,
        },
        Err(error) => {
            append_log("error", &format!("skillConsoleFile failed: {error}"));
            SkillFileResult { path: payload.path, size: 0, content: None, binary: false, oversized: false, error: Some(error) }
        }
    }
}

/* ================================================================ *
 * 原生菜单（对标 menu.ts：文件/工具/Help，常驻菜单栏承担全部工具导航）
 * ================================================================ */

pub fn build_menu<R: Runtime, M: Manager<R>>(manager: &M) -> tauri::Result<Menu<R>> {
    let app = manager.app_handle();

    let rescan = MenuItem::with_id(app, "rescan", "重新扫描端口", true, Some("Ctrl+R"))?;
    let launcher_manager = MenuItem::with_id(app, "launcher-manager", "启动管理…", true, Some("Ctrl+L"))?;
    let quit = PredefinedMenuItem::quit(app, Some("退出"))?;
    let file_menu = Submenu::with_items(app, "文件", true, &[&rescan, &launcher_manager, &quit])?;

    let goto_port = MenuItem::with_id(app, format!("{GOTO_PREFIX}port-scanner"), "端口扫描", true, Some("Ctrl+1"))?;
    let goto_cf = MenuItem::with_id(app, format!("{GOTO_PREFIX}cf-tunnel"), "Cloudflare 快速通道", true, Some("Ctrl+2"))?;
    let goto_skill = MenuItem::with_id(app, format!("{GOTO_PREFIX}skilljack-console"), "技能控制台", true, Some("Ctrl+3"))?;
    let goto_about = MenuItem::with_id(app, format!("{GOTO_PREFIX}about"), "关于 / 扩展指南", true, None::<&str>)?;
    let tools_menu = Submenu::with_items(app, "工具", true, &[&goto_port, &goto_cf, &goto_skill, &goto_about])?;

    let help_about = MenuItem::with_id(app, "help-about", "使用说明", true, Some("F1"))?;
    let help_version = MenuItem::with_id(app, "about-dialog", "关于 sharoDevTools", true, None::<&str>)?;
    let help_menu = Submenu::with_items(app, "帮助", true, &[&help_about, &help_version])?;

    Menu::with_items(manager, &[&file_menu, &tools_menu, &help_menu])
}

/// 菜单事件 → 渲染进程命令（menu:rescan / menu:launcher-manager / menu:goto + 关于弹窗）。
/// 渲染进程经 src/lib/api.ts 的 onMenuCommand 订阅。
pub fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, event: &tauri::menu::MenuEvent) {
    let id = event.id().as_ref();
    match id {
        "rescan" => {
            let _ = app.emit(MENU_RESCAN, ());
        }
        "launcher-manager" => {
            let _ = app.emit(MENU_LAUNCHER_MANAGER, ());
        }
        "help-about" => {
            let _ = app.emit(MENU_GOTO, "about");
        }
        "about-dialog" => {
            use tauri_plugin_dialog::DialogExt;
            app.dialog()
                .message("本机开发工具箱 · Tauri 版\n端口扫描 / Cloudflare 快速通道 / 可扩展工具注册表")
                .title("关于 sharoDevTools")
                .show(|_| {});
        }
        other => {
            if let Some(tool_key) = other.strip_prefix(GOTO_PREFIX) {
                let _ = app.emit(MENU_GOTO, tool_key);
            }
        }
    }
}
