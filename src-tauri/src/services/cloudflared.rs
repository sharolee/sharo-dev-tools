//! cloudflared.rs —— Cloudflare 快速通道（trycloudflare.com）管理器
//!（对标 Electron 版 src/main/services/cloudflared.ts）。

use crate::cmd::{run_cmd, Encoding};
use crate::config::{tunnel_log_dir, tunnel_state_file, CMD_TIMEOUT_MS, TUNNEL_URL_WAIT_MS};
use crate::log::append_log;
use crate::parse::{extract_trycloudflare_url, parse_cf_target, validate_tunnel_target};
use crate::process_scan::is_pid_alive;
use crate::services::json_store::{read_json, write_json_atomic};
use crate::shared::{CloudflaredStatus, CreateTunnelRequest, OpResult, Origin, TunnelEntry};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::OnceLock;
use std::time::Duration;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// 本进程启动的 cloudflared 子进程句柄（保活以轮询退出态）。
fn children() -> &'static Mutex<HashMap<u32, std::process::Child>> {
    static CHILDREN: OnceLock<Mutex<HashMap<u32, std::process::Child>>> = OnceLock::new();
    CHILDREN.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Deserialize, Serialize)]
struct TunnelState {
    #[serde(default)]
    tunnels: Vec<TunnelEntry>,
}

/// 定位 cloudflared.exe：CLOUDFLARED 环境变量 → 常见安装路径 → PATH。
fn locate_binary() -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(env_path) = std::env::var_os("CLOUDFLARED") {
        if !env_path.is_empty() {
            candidates.push(PathBuf::from(env_path));
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        candidates.push(PathBuf::from(home).join(".cloudflared").join("cloudflared.exe"));
    }
    candidates.push(PathBuf::from("C:\\Program Files\\Cloudflare\\cloudflared.exe"));
    candidates.push(PathBuf::from("C:\\Program Files (x86)\\Cloudflare\\cloudflared.exe"));
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    let result = run_cmd("where.exe", &["cloudflared"], 10_000, Encoding::Auto);
    if result.code == 0 {
        for line in result.out.lines() {
            let trimmed = line.trim();
            if trimmed.to_lowercase().ends_with(".exe") && !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// 查询 cloudflared 版本
fn binary_version(binary: &str) -> Option<String> {
    let result = run_cmd(binary, &["--version"], 8_000, Encoding::Auto);
    if result.code == 0 {
        let trimmed = result.out.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub fn get_status() -> CloudflaredStatus {
    let binary = locate_binary();
    let version = binary.as_deref().and_then(binary_version);
    CloudflaredStatus { binary, version }
}

fn load_state(base: &Path) -> TunnelState {
    read_json(&tunnel_state_file(base), TunnelState { tunnels: Vec::new() })
}

fn save_state(base: &Path, state: &TunnelState) {
    crate::config::ensure_data_dirs(base);
    if let Err(error) = write_json_atomic(&tunnel_state_file(base), state) {
        append_log("error", &format!("saveState failed: {error}"));
    }
}

fn read_log_limited(path: &Path, limit: usize) -> String {
    use std::io::Read;
    match std::fs::File::open(path) {
        Ok(file) => {
            let mut buffer = Vec::new();
            if file.take(limit as u64).read_to_end(&mut buffer).is_ok() {
                String::from_utf8_lossy(&buffer).to_string()
            } else {
                String::new()
            }
        }
        Err(_) => String::new(),
    }
}

#[derive(Deserialize)]
struct WinProcessRow {
    #[serde(rename = "ProcessId")]
    process_id: Option<u32>,
    #[serde(rename = "CommandLine")]
    command_line: Option<String>,
    #[serde(rename = "CreationDate")]
    creation_date: Option<String>,
}

/// 通过 PowerShell CIM 发现当前运行中的 cloudflared 隧道进程。
fn discover_windows() -> Vec<TunnelEntry> {
    let script = "Get-CimInstance Win32_Process -Filter \"name='cloudflared.exe'\" | Select-Object ProcessId,CommandLine,CreationDate | ConvertTo-Json -Compress";
    let result = run_cmd(
        "powershell.exe",
        &["-NoProfile", "-NonInteractive", "-Command", script],
        15_000,
        Encoding::Utf8,
    );
    if result.code != 0 || result.out.trim().is_empty() {
        return Vec::new();
    }
    let data: serde_json::Value = match serde_json::from_str(&result.out) {
        Ok(data) => data,
        Err(error) => {
            append_log("error", &format!("discoverWindows parse failed: {error}"));
            return Vec::new();
        }
    };
    let items = match data {
        serde_json::Value::Array(items) => items,
        serde_json::Value::Object(_) => vec![data],
        _ => Vec::new(),
    };
    let mut tunnels: Vec<TunnelEntry> = Vec::new();
    for item in items {
        let row: WinProcessRow = match serde_json::from_value(item) {
            Ok(row) => row,
            Err(_) => continue,
        };
        let pid = row.process_id.unwrap_or(0);
        let target = parse_cf_target(&row.command_line.clone().unwrap_or_default());
        let (Some(target), true) = (target, pid > 0) else {
            continue;
        };
        tunnels.push(TunnelEntry {
            pid,
            target,
            url: None,
            log_path: None,
            origin: Origin::Windows,
            started: row.creation_date.unwrap_or_default(),
            name: None,
        });
    }
    tunnels
}

/// 发现运行中的隧道，并与登记表合并（名称、URL、日志路径）。
pub fn discover_tunnels(base: &Path) -> Vec<TunnelEntry> {
    let discovered = discover_windows();
    let state = load_state(base);
    let state_by_pid: HashMap<u32, TunnelEntry> =
        state.tunnels.into_iter().map(|tunnel| (tunnel.pid, tunnel)).collect();
    discovered
        .into_iter()
        .map(|tunnel| {
            let Some(meta) = state_by_pid.get(&tunnel.pid) else {
                return tunnel;
            };
            TunnelEntry {
                pid: tunnel.pid,
                target: tunnel.target,
                url: tunnel.url.clone().or_else(|| meta.url.clone()),
                log_path: tunnel.log_path.clone().or_else(|| meta.log_path.clone()),
                origin: tunnel.origin,
                started: tunnel.started,
                name: meta.name.clone().or_else(|| tunnel.name.clone()),
            }
        })
        .collect()
}

fn remove_state_entry(base: &Path, pid: u32) {
    let mut state = load_state(base);
    state.tunnels.retain(|tunnel| tunnel.pid != pid);
    save_state(base, &state);
}

/// 创建一条快速通道：启动 cloudflared → 轮询日志捕获公网 URL → 写登记表。
pub fn start_tunnel(base: &Path, request: &CreateTunnelRequest) -> (OpResult, Option<TunnelEntry>) {
    let (valid, message) = validate_tunnel_target(&request.target);
    if !valid {
        return (OpResult::fail(message), None);
    }
    let Some(binary) = locate_binary() else {
        return (
            OpResult::fail("未找到 cloudflared.exe。请安装并加入 PATH，或设置 CLOUDFLARED 环境变量指向二进制。"),
            None,
        );
    };

    crate::config::ensure_data_dirs(base);
    let log_dir = tunnel_log_dir(base);
    if let Err(error) = std::fs::create_dir_all(&log_dir) {
        return (OpResult::fail(format!("创建隧道日志目录失败：{error}")), None);
    }
    let log_path = log_dir.join(format!("tunnel_{}.log", chrono::Local::now().format("%Y%m%d-%H%M%S-%f")));

    let mut command = Command::new(&binary);
    command
        .args(["tunnel", "--url", request.target.trim(), "--no-autoupdate", "--logfile"])
        .arg(&log_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return (OpResult::fail(format!("启动 cloudflared 失败：{error}")), None),
    };
    let pid = child.id();

    let deadline = Duration::from_millis(TUNNEL_URL_WAIT_MS);
    let started = std::time::Instant::now();
    // loop 表达式直接产出 url：提前退出 return，超时/拿到 URL 才 break（对标 TS 的 while 轮询）
    let url: Option<String> = loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let _ = children().lock().unwrap().remove(&pid);
                return (
                    OpResult::fail(format!(
                        "cloudflared 进程提前退出（code={:?}），请查看日志：{}",
                        status.code(),
                        log_path.display()
                    )),
                    None,
                );
            }
            Ok(None) => {}
            Err(_) => {}
        }
        let found = extract_trycloudflare_url(&read_log_limited(&log_path, 512 * 1024));
        if found.is_some() || started.elapsed() >= deadline {
            break found;
        }
        std::thread::sleep(Duration::from_millis(500));
    };
    children().lock().unwrap().insert(pid, child);

    let tunnel = TunnelEntry {
        pid,
        target: request.target.trim().to_string(),
        url: url.clone(),
        log_path: Some(log_path.to_string_lossy().to_string()),
        origin: Origin::Windows,
        started: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        name: if request.name.trim().is_empty() { None } else { Some(request.name.trim().to_string()) },
    };
    let mut state = load_state(base);
    state.tunnels.retain(|row| row.pid != pid);
    state.tunnels.push(tunnel.clone());
    save_state(base, &state);

    match url {
        Some(url) => (OpResult::ok(format!("通道已创建：{url}")), Some(tunnel)),
        None => (
            OpResult::fail(format!("通道已启动但未在 25 秒内获取到公网 URL，日志：{}", log_path.display())),
            Some(tunnel),
        ),
    }
}

/// 停止指定隧道进程
pub fn stop_tunnel(base: &Path, pid: u32) -> OpResult {
    if pid == 0 {
        return OpResult::fail("无效的进程 PID");
    }
    if !is_pid_alive(Some(pid)) {
        remove_state_entry(base, pid);
        return OpResult::ok("进程已不在运行（已清理登记表）");
    }
    let result = run_cmd("taskkill", &["/PID", &pid.to_string(), "/T", "/F"], CMD_TIMEOUT_MS, Encoding::Auto);
    remove_state_entry(base, pid);
    if result.code == 0 {
        return OpResult::ok(format!("已停止隧道进程 {pid}"));
    }
    let lowered = result.out.to_lowercase();
    if lowered.contains("not found") || lowered.contains("不存在") || lowered.contains("没有找到") {
        return OpResult::ok(format!("进程 {pid} 已不存在"));
    }
    OpResult::fail(if result.out.trim().is_empty() {
        format!("taskkill 失败（rc={}）", result.code)
    } else {
        result.out.trim().to_string()
    })
}

/// 停止全部隧道，返回 (成功数, 失败数)
pub fn stop_all_tunnels(base: &Path) -> (u32, u32) {
    let tunnels = discover_tunnels(base);
    let mut ok = 0;
    let mut fail = 0;
    for tunnel in tunnels {
        if stop_tunnel(base, tunnel.pid).ok {
            ok += 1;
        } else {
            fail += 1;
        }
    }
    (ok, fail)
}

/// 清理登记表中已不存在的进程（启动时调用），返回清理条数。
pub fn cleanup_stale_state(base: &Path) -> usize {
    let mut state = load_state(base);
    let before = state.tunnels.len();
    state.tunnels.retain(|tunnel| is_pid_alive(Some(tunnel.pid)));
    let removed = before - state.tunnels.len();
    if removed > 0 {
        save_state(base, &state);
    }
    removed
}

