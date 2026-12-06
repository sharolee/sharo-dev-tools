//! parse.rs — 纯解析函数集合（对标 services/parse.ts，无 IO 依赖，可单测）。
//! 对标 devtools services/process_scan.py 的解析逻辑，移植到 Windows 宿主场景。

use crate::shared::{HttpProbeInfo, ProcKind, Proto};

/// 把 '127.0.0.1:8899' / '[::]:3000' / '*:3000' 拆成 (host, port)
pub fn split_host_port(addr: &str) -> (String, Option<u16>) {
    let a = addr.trim();
    if a.is_empty() {
        return (String::new(), None);
    }
    // [v6]:port 形态必须先剥方括号，否则 lastIndexOf(':') 切错
    if a.starts_with('[') {
        if let Some(close) = a.find(']') {
            let host_inner = &a[1..close];
            let rest = &a[close + 1..];
            if let Some(port_str) = rest.strip_prefix(':') {
                if port_str.chars().all(|c| c.is_ascii_digit()) && !port_str.is_empty() {
                    return (format!("[{host_inner}]"), port_str.parse().ok());
                }
            }
        }
        return (a.to_string(), None);
    }
    if let Some(idx) = a.rfind(':') {
        let port_str = &a[idx + 1..];
        if !port_str.is_empty() && port_str.chars().all(|c| c.is_ascii_digit()) {
            return (a[..idx].to_string(), port_str.parse().ok());
        }
    }
    (a.to_string(), None)
}

/// 把通配地址归一化为可探测的回环地址
pub fn norm_host(host: &str) -> String {
    let h = host.trim().replace(['[', ']'], "");
    if h.is_empty() || h == "*" || h == "0.0.0.0" || h == "::" || h == "::1" {
        return "127.0.0.1".to_string();
    }
    h
}

pub struct NetstatRow {
    pub proto: Proto,
    pub address: String,
    pub port: u16,
    pub pid: u32,
    /// netstat 原始 state 列（LISTENING 才入库；UDP 为空串）。保留供诊断/测试比对。
    #[allow(dead_code)]
    pub state: String,
}

/// 解析一行 netstat -ano 输出；非监听行返回 None
pub fn parse_netstat_line(line: &str) -> Option<NetstatRow> {
    let parts: Vec<&str> = line.trim().split_whitespace().collect();
    if parts.len() < 4 {
        return None;
    }
    let proto_raw = parts[0].to_ascii_uppercase();
    if proto_raw != "TCP" && proto_raw != "UDP" {
        return None;
    }
    let (address, port) = split_host_port(parts[1]);
    let port = port?;
    let state = if proto_raw == "TCP" { parts.get(3).copied().unwrap_or("") } else { "" };
    let pid_str = parts[parts.len() - 1];
    if pid_str.is_empty() || !pid_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    if proto_raw == "TCP" && state != "LISTENING" {
        return None;
    }
    Some(NetstatRow {
        proto: if proto_raw == "TCP" { Proto::Tcp } else { Proto::Udp },
        address,
        port,
        pid: pid_str.parse().unwrap_or(0),
        state: state.to_string(),
    })
}

/// 解析 tasklist /FO CSV 的一块输出 → pid → 进程名。
/// CSV 字段可能含引号包裹的逗号（如 "foo, bar.exe"），逐字符状态机解析。
pub fn parse_tasklist_csv(text: &str) -> std::collections::HashMap<u32, String> {
    let mut table = std::collections::HashMap::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let chars: Vec<char> = text.chars().collect();

    let push_field = |row: &mut Vec<String>, field: &mut String| {
        row.push(std::mem::take(field));
    };
    let push_row = |table: &mut std::collections::HashMap<u32, String>, row: &mut Vec<String>| {
        // TS 版口径：第 0 列进程名、第 1 列 PID（数字）才登记
        if row.len() >= 2 && row[1].chars().all(|c| c.is_ascii_digit()) && !row[1].is_empty() {
            if let Ok(pid) = row[1].parse::<u32>() {
                table.insert(pid, std::mem::take(&mut row[0]));
            }
        }
        row.clear();
    };

    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' {
                // 引号内双引号转义（"" → "）；否则视为结束
                if chars.get(i + 1) == Some(&'"') {
                    field.push('"');
                    i += 1;
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            push_field(&mut row, &mut field);
        } else if ch == '\n' || ch == '\r' {
            if ch == '\r' && chars.get(i + 1) == Some(&'\n') {
                i += 1;
            }
            push_field(&mut row, &mut field);
            push_row(&mut table, &mut row);
        } else {
            field.push(ch);
        }
        i += 1;
    }
    push_field(&mut row, &mut field);
    push_row(&mut table, &mut row);
    table
}

/// 根据进程名/命令行判断进程类型（对标 devtools classify）
pub fn classify(proc_name: Option<&str>, proc_cmd: Option<&str>) -> ProcKind {
    let name = proc_name.unwrap_or("").to_lowercase();
    let cmd = proc_cmd.unwrap_or("").to_lowercase();
    let has = |subs: &[&str]| -> bool { subs.iter().any(|s| name.contains(*s) || cmd.contains(*s)) };

    let kind = |t: &str, label: &str, icon: &str| ProcKind {
        type_: t.to_string(),
        label: label.to_string(),
        icon: icon.to_string(),
    };

    if has(&["cloudflared"]) {
        return kind("cloudflared", "Cloudflare 隧道", "🌐");
    }
    if has(&["docker", "containerd", "dockerd"]) {
        return kind("docker", "Docker", "🐳");
    }
    if name.starts_with("python") || has(&["python", "uvicorn", "gunicorn", "flask", "fastapi", "streamlit", "django"]) {
        return kind("python", "Python", "🐍");
    }
    if name.starts_with("node") || has(&["node", "npm", "vite", "next", "nuxt", "tsx", "bun", "deno", "pnpm", "yarn"]) {
        return kind("node", "Node.js", "🟢");
    }
    if name == "nginx" || name == "nginx.exe" || has(&["nginx"]) {
        return kind("nginx", "Nginx", "🚀");
    }
    if name.starts_with("java") || has(&["java", "spring", "tomcat", "jar"]) {
        return kind("java", "Java", "☕");
    }
    if name.starts_with("go") || has(&["go run", "gin", "fiber"]) {
        return kind("go", "Go", "🔷");
    }
    if name.starts_with("httpd") || name == "apache2" || name == "httpd.exe" || has(&["apache"]) {
        return kind("http", "Apache", "🛠️");
    }
    if has(&["mariadbd", "mysqld", "mysql", "postgres", "postgresql", "redis-server", "mongod"]) {
        return kind("db", "数据库服务", "🗄️");
    }
    ProcKind {
        type_: "other".to_string(),
        label: if proc_name.unwrap_or("").is_empty() { "未知进程".to_string() } else { proc_name.unwrap().to_string() },
        icon: "⚙️".to_string(),
    }
}

/// 可安全终止的进程类型（用户级开发进程）
pub fn safe_kill_types() -> &'static [&'static str] {
    &["python", "node", "cloudflared"]
}

/// 明确不可终止的系统/关键进程名（即使属于可安全终止类型也拦截）
pub fn blocked_kill_proc() -> &'static [&'static str] {
    &[
        "systemd",
        "systemd-resolve",
        "systemd-network",
        "systemd-timesyncd",
        "init",
        "kthreadd",
        "dbus-daemon",
        "containerd",
        "dockerd",
        "wininit.exe",
        "winlogon.exe",
        "csrss.exe",
        "services.exe",
        "lsass.exe",
        "smss.exe",
        "svchost.exe",
        "explorer.exe",
        "system",
    ]
}

/// 是否可安全终止（真实 PID + 安全类型 + 不在拦截名单）
pub fn is_killable(pid: Option<u32>, proc_name: Option<&str>, kind: &ProcKind) -> bool {
    match pid {
        Some(pid) if pid > 0 => pid,
        _ => return false,
    };
    if !safe_kill_types().contains(&kind.type_.as_str()) {
        return false;
    }
    let name = proc_name.unwrap_or("").trim().to_lowercase();
    if blocked_kill_proc().contains(&name.as_str()) {
        return false;
    }
    if name.starts_with("systemd") || name == "init" || name == "kthreadd" {
        return false;
    }
    true
}

/// 从文本中提取 trycloudflare 公网 URL（对标 extractTrycloudflareUrl）
pub fn extract_trycloudflare_url(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let needle = "https://";
    let mut from = 0;
    while let Some(start) = lower[from..].find(needle) {
        let begin = from + start;
        // 从 scheme 之后开始取主机名段：允许字符 = 小写字母/数字/连字符/点
        let host = &text[begin + needle.len()..];
        let host_end = host
            .find(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.'))
            .unwrap_or(host.len());
        let candidate = &host[..host_end];
        if let Some(dot) = candidate.find(".trycloudflare.com") {
            // 确认是「<label>.trycloudflare.com」且 label 非空，整体即候选 URL
            let label = &candidate[..dot];
            if !label.is_empty()
                && label.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            {
                let mut url = text[begin..begin + needle.len()].to_string();
                url.push_str(candidate);
                return Some(url);
            }
        }
        from = begin + needle.len();
    }
    None
}

/// 从 cloudflared 命令行中解析 --url 目标（对标 parseCfTarget）
pub fn parse_cf_target(cmdline: &str) -> Option<String> {
    let parts: Vec<&str> = cmdline.trim().split_whitespace().collect();
    for (i, part) in parts.iter().enumerate() {
        if *part == "--url" {
            if i + 1 < parts.len() {
                return Some(parts[i + 1].to_string());
            }
        } else if let Some(value) = part.strip_prefix("--url=") {
            return Some(value.to_string());
        }
    }
    None
}

/// 校验隧道目标（http/https + 主机名 + 端口）（对标 validateTunnelTarget）
pub fn validate_tunnel_target(target: &str) -> (bool, String) {
    let t = target.trim();
    if t.is_empty() {
        return (false, "目标地址不能为空".to_string());
    }
    // 最小可用 URL 解析：协议 + 主机 + 端口。Electron 版用 new URL，这里手写等价校验，
    // 口径：scheme://host:port（端口必须显式存在——trycloudflare 目标必须带端口）。
    let (scheme, rest) = match t.split_once("://") {
        Some(pair) => pair,
        None => return (false, format!("目标地址无法解析：{t}")),
    };
    if scheme != "http" && scheme != "https" {
        return (false, format!("仅支持 http/https 协议，收到：{scheme}"));
    }
    if rest.is_empty() {
        return (false, format!("目标地址缺少主机名：{t}"));
    }
    let (host_part, port_part) = match rest.rsplit_once(':') {
        Some(pair) => pair,
        None => return (false, format!("目标地址缺少端口号：{t}")),
    };
    let host = host_part.trim_end_matches('/');
    if host.is_empty() {
        return (false, format!("目标地址缺少主机名：{t}"));
    }
    let port_ok = !port_part.is_empty()
        && port_part.chars().all(|c| c.is_ascii_digit())
        && port_part.parse::<u32>().map(|p| p > 0).unwrap_or(false);
    if !port_ok {
        return (false, format!("目标地址无法解析：{t}"));
    }
    (true, String::new())
}

/// 空探测结果（对标 emptyProbeInfo）
pub fn empty_probe_info() -> HttpProbeInfo {
    HttpProbeInfo {
        is_http: false,
        status: None,
        server: None,
        content_type: None,
        title: None,
        size: None,
        url: None,
        error: None,
    }
}

/// 从 HTML 正文中提取 <title>（最多 120 字符）（对标 extractTitle）
pub fn extract_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let open = lower.find("<title")?;
    let after_open = &html[open + "<title".len()..];
    // 跳过 <title ...> 的属性段
    let gt = after_open.find('>')?;
    let rest = &after_open[gt + 1..];
    let close_rel = rest.to_ascii_lowercase().find("</title>")?;
    let raw = &rest[..close_rel];
    // TS 版：\s+ → 单空格、trim、截断 120；空串视为 None
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let collapsed = collapsed.trim();
    if collapsed.is_empty() {
        return None;
    }
    let truncated: String = collapsed.chars().take(120).collect();
    if truncated.is_empty() {
        None
    } else {
        Some(truncated)
    }
}

/// 从 Windows 完整命令行中提取脚本/模块提示（跳过引号内的 exe 路径与选项）（对标 hintFromWindowsCmdline）
pub fn hint_from_windows_cmdline(cmdline_raw: &str) -> String {
    let rest: String;
    if let Some(after) = cmdline_raw.strip_prefix('"') {
        match after.find('"') {
            Some(end) => rest = after[end + 1..].trim().to_string(),
            None => rest = String::new(),
        }
    } else {
        match cmdline_raw.find(' ') {
            Some(first_space) => rest = cmdline_raw[first_space + 1..].trim().to_string(),
            None => rest = String::new(),
        }
    }
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    for (i, tok) in tokens.iter().enumerate() {
        if tok.starts_with('-') {
            if (*tok == "-m" || *tok == "--module") && i + 1 < tokens.len() {
                return tokens[i + 1].to_string();
            }
            continue;
        }
        // 去掉引号后取文件名部分（\ 与 / 都算分隔符，对齐 TS 的 [\\/]）
        let bare = tok.replace('"', "");
        let name = bare.rsplit(['\\', '/']).next().unwrap_or(&bare);
        return name.to_string();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_host_port_cases() {
        assert_eq!(split_host_port("127.0.0.1:8899"), ("127.0.0.1".to_string(), Some(8899)));
        assert_eq!(split_host_port("[::]:3000"), ("[::]".to_string(), Some(3000)));
        assert_eq!(split_host_port("*:8080"), ("*".to_string(), Some(8080)));
        assert_eq!(split_host_port("no-port"), ("no-port".to_string(), None));
    }

    #[test]
    fn norm_host_wildcards() {
        assert_eq!(norm_host("0.0.0.0"), "127.0.0.1");
        assert_eq!(norm_host("::"), "127.0.0.1");
        assert_eq!(norm_host("[::1]"), "127.0.0.1");
        assert_eq!(norm_host("192.168.1.5"), "192.168.1.5");
    }

    #[test]
    fn netstat_only_listening() {
        let row = parse_netstat_line("  TCP    0.0.0.0:8899     0.0.0.0:0      LISTENING     12345").unwrap();
        assert_eq!(row.proto, Proto::Tcp);
        assert_eq!(row.address, "0.0.0.0");
        assert_eq!(row.port, 8899);
        assert_eq!(row.pid, 12345);
        assert_eq!(row.state, "LISTENING");
        assert!(parse_netstat_line("  TCP    0.0.0.0:8899     1.2.3.4:5000    ESTABLISHED     12345").is_none());
        assert!(parse_netstat_line("  UDP    0.0.0.0:5353     *:55312                  4000").is_some());
        assert!(parse_netstat_line("garbage").is_none());
    }

    #[test]
    fn tasklist_csv_quoted_commas() {
        let csv = "\"Image Name\",\"PID\",\"Session Name\"\r\n\"foo, bar.exe\",\"4242\",\"Console\"\r\n";
        let table = parse_tasklist_csv(csv);
        assert_eq!(table.get(&4242).map(String::as_str), Some("foo, bar.exe"));
    }

    #[test]
    fn classify_and_killable() {
        assert_eq!(classify(Some("node.exe"), None).type_, "node");
        assert_eq!(classify(Some("python3.12"), None).type_, "python");
        assert_eq!(classify(Some("svchost.exe"), None).type_, "other");
        assert_eq!(classify(None, Some("C:\\x\\cloudflared.exe tunnel")).type_, "cloudflared");
        let node = classify(Some("node.exe"), None);
        assert!(is_killable(Some(100), Some("node.exe"), &node));
        assert!(!is_killable(Some(100), Some("svchost.exe"), &classify(Some("node"), None)));
        assert!(!is_killable(None, Some("node.exe"), &node));
        assert!(!is_killable(Some(4), Some("System"), &classify(Some("node"), None)));
    }

    #[test]
    fn trycloudflare_url_extraction() {
        let text = "INF | 2026\nurl: https://abc-123.trycloudflare.com/\nmore";
        assert_eq!(
            extract_trycloudflare_url(text).as_deref(),
            Some("https://abc-123.trycloudflare.com")
        );
        assert_eq!(extract_trycloudflare_url("nothing here"), None);
    }

    #[test]
    fn cf_target_and_validation() {
        assert_eq!(parse_cf_target("cloudflared tunnel --url http://localhost:3000").as_deref(), Some("http://localhost:3000"));
        assert_eq!(parse_cf_target("cloudflared tunnel --url=https://a.b:80").as_deref(), Some("https://a.b:80"));
        assert_eq!(validate_tunnel_target("http://localhost:3000"), (true, String::new()));
        assert_eq!(validate_tunnel_target("ftp://a:20").0, false);
        assert_eq!(validate_tunnel_target("localhost:3000").0, false);
        assert_eq!(validate_tunnel_target("").0, false);
    }

    #[test]
    fn title_extraction() {
        assert_eq!(extract_title("<html><head><title> Hello </title></head>").as_deref(), Some("Hello"));
        assert_eq!(extract_title("<TITLE>x</TITLE>").as_deref(), Some("x"));
        assert_eq!(extract_title("<title>  </title>"), None);
        assert_eq!(extract_title("no title"), None);
    }

    #[test]
    fn hint_from_cmdline() {
        assert_eq!(hint_from_windows_cmdline("\"C:\\Python\\python.exe\" -m uvicorn main:app"), "uvicorn");
        assert_eq!(hint_from_windows_cmdline("\"C:\\node\\node.exe\" server.js"), "server.js");
        assert_eq!(hint_from_windows_cmdline("node"), "");
    }
}