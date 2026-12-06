//! process_scan.rs —— Windows 宿主监听端口采集 + HTTP 探测 + 分类 + 安全终止
//!（对标 Electron 版 src/main/services/process-scan.ts）。
//! netstat -ano + tasklist /FO CSV → 解析去重 → 分类 → 有界并发 HTTP 探测；
//! 命令行按需通过 PowerShell CIM 采集（带 PID 缓存）。

use crate::cmd::{run_cmd, Encoding};
use crate::config::{CMD_TIMEOUT_MS, HTTP_PROBE_CONCURRENCY, HTTP_PROBE_MAX_BYTES, HTTP_PROBE_TIMEOUT_MS};
use crate::parse::{
    classify, empty_probe_info, extract_title, is_killable, norm_host, parse_netstat_line, parse_tasklist_csv,
};
use crate::shared::{HttpProbeInfo, Listener, OpResult, Origin, Proto, WindowsProcInfo};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

fn proc_info_cache() -> &'static Mutex<HashMap<u32, Option<WindowsProcInfo>>> {
    static CACHE: OnceLock<Mutex<HashMap<u32, Option<WindowsProcInfo>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 探测 (host, port) 是否为 HTTP 服务（对标 Electron 版 probeHttp）。
/// 用裸 TCP 手写 GET/1.1 完成，避免为一次探测引入 HTTP 客户端依赖树。
pub fn probe_http(host: &str, port: u16, timeout_ms: u64) -> HttpProbeInfo {
    let mut info = empty_probe_info();
    let addr_iter = match (host, port).to_socket_addrs() {
        Ok(iter) => iter,
        Err(error) => {
            info.error = Some(format!("地址解析失败：{error}"));
            return info;
        }
    };
    let Some(addr) = addr_iter.into_iter().next() else {
        info.error = Some("地址解析结果为空".to_string());
        return info;
    };

    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)) {
        Ok(stream) => stream,
        Err(error) => {
            info.error = Some(format!("连接失败：{error}"));
            return info;
        }
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(timeout_ms)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(timeout_ms)));

    let request = format!(
        "GET / HTTP/1.1\r\nHost: {host}:{port}\r\nUser-Agent: SharoDevTools-Probe/1.0\r\nAccept: text/html,application/json,*/*\r\nConnection: close\r\n\r\n"
    );
    if let Err(error) = stream.write_all(request.as_bytes()) {
        info.error = Some(format!("发送探测请求失败：{error}"));
        return info;
    }

    let mut raw: Vec<u8> = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                if raw.len() >= HTTP_PROBE_MAX_BYTES {
                    raw.truncate(HTTP_PROBE_MAX_BYTES);
                    break;
                }
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                info.error = Some("探测超时".to_string());
                break;
            }
            Err(error) => {
                info.error = Some(error.to_string());
                break;
            }
        }
    }

    let split = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|idx| idx + 4);
    let (head, body) = match split {
        Some(idx) => (&raw[..idx], &raw[idx..]),
        None => (&raw[..], &raw[raw.len()..]),
    };
    let head_text = String::from_utf8_lossy(head).to_string();

    let mut lines = head_text.lines();
    if let Some(status_line) = lines.next() {
        // "HTTP/1.1 200 OK"
        let mut parts = status_line.split_whitespace();
        let _ = parts.next();
        info.status = parts.next().and_then(|code| code.parse::<i64>().ok());
    }
    let mut content_type: Option<String> = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim();
            match name.as_str() {
                "server" => info.server = Some(value.to_string()),
                "content-type" => content_type = Some(value.to_string()),
                _ => {}
            }
        }
    }
    info.content_type = content_type;

    if info.status.is_some() {
        info.is_http = true;
        info.url = Some(format!("http://{host}:{port}/"));
        info.size = Some(body.len() as u64);
        let ct = info.content_type.clone().unwrap_or_default().to_ascii_lowercase();
        let body_text = String::from_utf8_lossy(body).to_string();
        if ct.contains("html") || body_text.trim_start().starts_with('<') {
            info.title = extract_title(&body_text);
        }
    }
    info
}

/// 全量扫描：netstat + tasklist 并行采集 → 解析去重 → 分类 → 并发 HTTP 探测。
pub fn scan_listeners() -> Result<Vec<Listener>, String> {
    let netstat = run_cmd("netstat", &["-ano"], CMD_TIMEOUT_MS, Encoding::Auto);
    let tasklist = run_cmd("tasklist", &["/FO", "CSV"], CMD_TIMEOUT_MS, Encoding::Auto);
    if netstat.code != 0 {
        return Err(format!(
            "netstat 执行失败（rc={}）：{}",
            netstat.code,
            netstat.out.chars().take(200).collect::<String>()
        ));
    }

    eprintln!(
        "[scan-debug] tasklist code={} len={} rows={} tail={:?}",
        tasklist.code,
        tasklist.out.len(),
        tasklist.out.lines().count(),
        tasklist.out.chars().rev().take(80).collect::<Vec<_>>().into_iter().rev().collect::<String>()
    );
    let name_table = if tasklist.code == 0 {
        parse_tasklist_csv(&tasklist.out)
    } else {
        HashMap::new()
    };

    let mut seen: HashSet<String> = HashSet::new();
    let mut listeners: Vec<Listener> = Vec::new();
    for line in netstat.out.lines() {
        let Some(row) = parse_netstat_line(line) else {
            continue;
        };
        let key = format!("windows:{}:{}:{}:{:?}", proto_key(row.proto), row.address, row.port, row.pid);
        if !seen.insert(key.clone()) {
            continue;
        }
        let proc_name = name_table.get(&row.pid).cloned();
        let kind = classify(proc_name.as_deref(), None);
        let killable = is_killable(Some(row.pid), proc_name.as_deref(), &kind);
        listeners.push(Listener {
            port: row.port,
            proto: row.proto,
            address: row.address,
            pid: Some(row.pid),
            proc_name,
            proc_cmd: None,
            http: None,
            kind,
            origin: Origin::Windows,
            killable,
            key,
        });
    }

    let tcp_listeners: Vec<(usize, &Listener)> = listeners
        .iter()
        .enumerate()
        .filter(|(_, ln)| ln.proto == Proto::Tcp)
        .collect();
    // 探测结果按 port 索引回填（map_pool 只借不可变引用）
    let results: Mutex<Vec<(usize, HttpProbeInfo)>> = Mutex::new(Vec::with_capacity(tcp_listeners.len()));
    map_pool_ref(&tcp_listeners, HTTP_PROBE_CONCURRENCY, |(idx, ln)| {
        let info = probe_http(&norm_host(&ln.address), ln.port, HTTP_PROBE_TIMEOUT_MS);
        results.lock().unwrap().push((*idx, info));
    });
    for (idx, info) in results.into_inner().unwrap() {
        listeners[idx].http = Some(info);
    }

    Ok(listeners)
}

fn proto_key(proto: Proto) -> &'static str {
    match proto {
        Proto::Tcp => "tcp",
        Proto::Udp => "udp",
    }
}

fn map_pool_ref<T, F>(items: &[T], limit: usize, f: F)
where
    T: Sync,
    F: Fn(&T) + Send + Sync,
{
    if items.is_empty() {
        return;
    }
    let index = AtomicUsize::new(0);
    let f = &f;
    let worker = || {
        loop {
            let i = index.fetch_add(1, Ordering::SeqCst);
            if i >= items.len() {
                break;
            }
            f(&items[i]);
        }
    };
    let workers = std::cmp::min(limit, items.len());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(worker);
        }
    });
}

/// 按需采集 Windows 进程命令行 + 可执行路径（PowerShell CIM，按 PID 缓存）。
pub fn get_windows_proc_info(pid: u32) -> Option<WindowsProcInfo> {
    if pid == 0 {
        return None;
    }
    if let Some(cached) = proc_info_cache().lock().unwrap().get(&pid) {
        return cached.clone();
    }

    let separator = "|||SHARO_SEP|||";
    let script = format!(
        "$ErrorActionPreference='SilentlyContinue';$p = Get-CimInstance Win32_Process -Filter \"ProcessId={pid}\";if ($p) {{ $p.CommandLine; '{separator}'; $p.ExecutablePath }}"
    );
    let result = run_cmd(
        "powershell.exe",
        &["-NoProfile", "-NonInteractive", "-Command", &script],
        25_000,
        Encoding::Utf8,
    );
    let mut info: Option<WindowsProcInfo> = None;
    if result.code == 0 && !result.out.trim().is_empty() {
        let mut parts = result.out.splitn(2, separator);
        let command_line = parts.next().unwrap_or("").trim().to_string();
        let exe_path = parts.next().unwrap_or("").trim().to_string();
        if !command_line.is_empty() {
            let cwd = match exe_path.rfind('\\') {
                Some(idx) => exe_path[..idx].to_string(),
                None => String::new(),
            };
            info = Some(WindowsProcInfo { command_line, exe_path, cwd });
        }
    }
    proc_info_cache().lock().unwrap().insert(pid, info.clone());
    info
}

/// 进程存活探测（tasklist 查询；Node 版用 signal=0 查询，Windows 语义等价）。
pub fn is_pid_alive(pid: Option<u32>) -> bool {
    let pid = match pid {
        Some(pid) if pid > 0 => pid,
        _ => return false,
    };
    let result = run_cmd("tasklist", &["/FI", &format!("PID eq {pid}"), "/NH"], 10_000, Encoding::Auto);
    if result.code != 0 {
        return false;
    }
    // 输出包含该 PID 的行即为存活（tasklist 无匹配时输出提示性文本）
    result
        .out
        .lines()
        .any(|line| line.split_whitespace().any(|token| token == pid.to_string()))
}

/// 安全终止进程以释放端口（任务类型检查 + 拦截名单 + taskkill）。
pub fn kill_process(pid: u32, proc_name: Option<&str>) -> OpResult {
    if pid == 0 {
        return OpResult::fail("无有效 PID，无法终止");
    }
    let kind = classify(proc_name, None);
    if !is_killable(Some(pid), proc_name, &kind) {
        return OpResult::fail("该进程不属于可安全终止类型（或属于系统关键进程），已拦截");
    }
    let result = run_cmd("taskkill", &["/PID", &pid.to_string(), "/T", "/F"], 20_000, Encoding::Auto);
    if result.code == 0 {
        let out = result.out.trim();
        return OpResult::ok(if out.is_empty() { format!("已终止进程 {pid}") } else { out.to_string() });
    }
    let not_found = |needle: &str| result.out.to_lowercase().contains(&needle.to_lowercase());
    if not_found("not found") || not_found("不存在") || not_found("没有找到") {
        return OpResult::ok(format!("进程 {pid} 已不存在"));
    }
    OpResult::fail(if result.out.trim().is_empty() {
        format!("taskkill 失败（rc={}）", result.code)
    } else {
        result.out.trim().to_string()
    })
}

