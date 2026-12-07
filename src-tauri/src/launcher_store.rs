//! launcher_store.rs —— 启动命令保存 / 去重 / 一键后台运行
//!（对标 Electron 版 src/main/services/launcher-store.ts 的 Windows 侧实现）。

use crate::config::{launcher_log_dir, launchers_file};
use crate::parse::hint_from_windows_cmdline;
use crate::process_scan::{get_windows_proc_info, is_pid_alive};
use crate::services::json_store::{read_json, write_json_atomic};
use crate::shared::{Launcher, Listener, OpResult, SaveLauncherRequest, WindowsProcInfo};
use std::path::Path;
use std::process::{Command, Stdio};
use uuid::Uuid;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// 与 SAFE_KILL_TYPES 对齐：可保存启动命令的进程类型
const SAVABLE_TYPES: &[&str] = &["python", "node", "cloudflared"];

fn now() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

pub fn load_launchers(base: &Path) -> Vec<Launcher> {
    let items: Vec<serde_json::Value> = read_json(&launchers_file(base), Vec::new());
    items.into_iter().filter_map(|item| serde_json::from_value(item).ok()).collect()
}

fn save_launchers(base: &Path, items: &[Launcher]) {
    if let Err(error) = write_json_atomic(&launchers_file(base), &items) {
        crate::log::append_log("error", &format!("saveLaunchers failed: {error}"));
    }
}

/// 去重指纹：Windows 侧以完整命令行标识一条启动命令。
pub fn launcher_fingerprint(item: &Launcher) -> String {
    format!("windows|{}", item.cmdline_raw.clone().unwrap_or_default().trim())
}

pub fn add_launcher(base: &Path, item: Launcher) -> (bool, String, bool) {
    let mut items = load_launchers(base);
    let fp = launcher_fingerprint(&item);
    if let Some(existing) = items.iter().find(|row| launcher_fingerprint(row) == fp) {
        return (true, format!("已存在相同启动命令：{}", existing.name), true);
    }
    items.push(item.clone());
    save_launchers(base, &items);
    (true, format!("已保存：{}", item.name), false)
}

pub fn remove_launcher(base: &Path, id: &str) -> bool {
    let items = load_launchers(base);
    let before = items.len();
    let kept: Vec<Launcher> = items.into_iter().filter(|item| item.id != id).collect();
    if kept.len() == before {
        return false;
    }
    save_launchers(base, &kept);
    true
}

fn update_launcher(base: &Path, item: &Launcher) {
    let mut items = load_launchers(base);
    if let Some(index) = items.iter().position(|row| row.id == item.id) {
        items[index] = item.clone();
        save_launchers(base, &items);
    }
}

/// 从扫描条目 + 按需采集的进程信息构造 Launcher。
pub fn make_launcher_from_listener(
    listener: &Listener,
    request: &SaveLauncherRequest,
    proc_info: Option<&WindowsProcInfo>,
) -> Result<Launcher, String> {
    if !SAVABLE_TYPES.contains(&listener.kind.type_.as_str()) {
        return Err("该进程类型不支持保存启动命令（仅 Python / Node.js / Cloudflare）".to_string());
    }
    let info = match proc_info {
        Some(info) if !info.command_line.is_empty() => info,
        _ => return Err("未能获取进程命令行（PowerShell CIM 查询失败），暂不可保存".to_string()),
    };

    let hint = hint_from_windows_cmdline(&info.command_line);
    let auto_name = if hint.is_empty() {
        format!("{} :{}", listener.kind.label, listener.port)
    } else {
        format!("{} :{} {}", listener.kind.label, listener.port, hint)
    };
    Ok(Launcher {
        id: Uuid::new_v4().to_string(),
        name: if request.name.trim().is_empty() { auto_name } else { request.name.trim().to_string() },
        type_: listener.kind.type_.clone(),
        origin: listener.origin,
        port: listener.port,
        proto: proto_label(listener.proto).to_string(),
        cwd: if request.cwd.trim().is_empty() { info.cwd.clone() } else { request.cwd.trim().to_string() },
        command: None,
        cmdline_raw: Some(info.command_line.clone()),
        exe_path: if info.exe_path.is_empty() { None } else { Some(info.exe_path.clone()) },
        source_pid: listener.pid,
        added_at: now(),
        running_pid: None,
        note: String::new(),
        running: None,
    })
}

fn proto_label(proto: crate::shared::Proto) -> &'static str {
    match proto {
        crate::shared::Proto::Tcp => "tcp",
        crate::shared::Proto::Udp => "udp",
    }
}

/// 最近一次启动的进程是否仍存活
pub fn is_launcher_running(item: &Launcher) -> bool {
    is_pid_alive(item.running_pid)
}

/// 后台启动一条已保存命令（cmd /C 解析命令行，输出写日志，PID 可追踪）。
pub fn run_launcher(base: &Path, item: &Launcher) -> OpResult {
    let Some(cmdline) = item.cmdline_raw.as_deref() else {
        return OpResult::fail("该条目缺少 Windows 命令行");
    };
    let cwd = if item.cwd.is_empty() { None } else { Some(item.cwd.as_str()) };
    if let Some(cwd) = cwd {
        if !Path::new(cwd).exists() {
            return OpResult::fail(format!("工作目录不存在：{cwd}"));
        }
    }

    let log_dir = launcher_log_dir(base);
    if let Err(error) = std::fs::create_dir_all(&log_dir) {
        return OpResult::fail(format!("无法创建日志目录：{error}"));
    }
    let log_file = log_dir.join(format!("{}.log", item.id));
    let file = match std::fs::OpenOptions::new().create(true).append(true).open(&log_file) {
        Ok(file) => file,
        Err(error) => return OpResult::fail(format!("无法写日志：{error}")),
    };
    use std::io::Write;
    let mut header = file;
    let _ = writeln!(header, "\n===== {} 启动 {} =====", now(), item.name);
    let stderr = header.try_clone();

    let mut command = Command::new("cmd");
    command
        .arg("/C")
        .arg(cmdline)
        .stdin(Stdio::null())
        .stdout(Stdio::from(header))
        .stderr(match stderr {
            Ok(file) => Stdio::from(file),
            Err(_) => Stdio::null(),
        });
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }

    let child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return OpResult::fail(format!("启动失败：{error}")),
    };
    let running_pid = Some(child.id());
    drop(child);

    let mut updated = item.clone();
    updated.running_pid = running_pid;
    update_launcher(base, &updated);

    OpResult::ok(match running_pid {
        Some(pid) => format!("已启动：{}（PID {}），日志 {}", item.name, pid, log_file.display()),
        None => format!("已启动：{}，日志 {}", item.name, log_file.display()),
    })
}

/// listLaunchers：附加 running 标志（不落盘）。
pub fn list_launchers(base: &Path) -> Vec<Launcher> {
    load_launchers(base)
        .into_iter()
        .map(|mut item| {
            item.running = Some(is_launcher_running(&item));
            item
        })
        .collect()
}

/// saveLauncher：按 PID 采集进程信息后构造并去重落盘。
pub fn save_launcher(base: &Path, request: &SaveLauncherRequest) -> Result<(bool, String), String> {
    let info = match request.listener.pid {
        Some(pid) => get_windows_proc_info(pid),
        None => None,
    };
    let launcher = make_launcher_from_listener(&request.listener, request, info.as_ref())?;
    let (ok, message, _duplicate) = add_launcher(base, launcher);
    Ok((ok, message))
}