//! skill_console.rs —— 技能领域控制台服务（对标 Electron 版 src/main/services/skill-console.ts）。
//!
//! 职责：扫描技能库、解析 SKILL.md 前置、组装领域映射状态、校验并原子写回
//! domains.json、列出/读取技能文件用于预览、持久化控制台路径配置。
//! 行为口径逐函数对齐 TS 版，使控制台展示与服务端路由一致。

use crate::shared::{
    AdminConfig, AdminPersistedPaths, AdminState, AdminStats, DomainDefinition, DomainMap,
    SkillFileContent, SkillFileEntry, SkillRecord, ValidationResult,
};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

/// 预览窗格最大读取字节数（超限只标记，不抛异常）
pub const MAX_PREVIEW_BYTES: u64 = 1024 * 1024;

const MAX_WALK_DEPTH: usize = 12;

/// 二进制扩展名，不值得以文本渲染
const BINARY_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff",
    "pdf", "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar", "whl", "egg",
    "exe", "dll", "so", "dylib", "bin", "wasm", "class", "o", "a", "lib",
    "mp3", "wav", "ogg", "flac", "mp4", "mov", "avi", "mkv", "webm",
    "woff", "woff2", "ttf", "otf", "eot", "psd", "sketch", "sqlite", "db",
];

// ---------------------------------------------------------------------------
// 极简 YAML 前置解析器（skilljack 前置仅为 key: value 标量与一级数组）
// ---------------------------------------------------------------------------

fn parse_scalar(text: &str) -> Value {
    let t = text.trim();
    if t.len() >= 2 && (t.starts_with('"') && t.ends_with('"') || t.starts_with('\'') && t.ends_with('\'')) {
        return Value::String(t[1..t.len() - 1].to_string());
    }
    let lower = t.to_lowercase();
    match lower.as_str() {
        "true" => return Value::Bool(true),
        "false" => return Value::Bool(false),
        "null" | "~" => return Value::Null,
        _ => {}
    }
    if let Ok(n) = t.parse::<f64>() {
        if !n.is_nan() {
            // JS Number 输出整数不带小数点，对齐 JSON.stringify 表现
            if n.fract() == 0.0 && n.abs() < 9.007_199_254_740_992e15 {
                return Value::from(n as i64);
            }
            return serde_json::Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null);
        }
    }
    Value::String(t.to_string())
}

/// key: 侧的 key 只允许 [A-Za-z0-9_-]，其余行跳过（与 TS 正则同口径）
fn split_yaml_key(line: &str) -> Option<(String, &str)> {
    let idx = line.find(':')?;
    let key = &line[..idx];
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    let rest = line[idx + 1..].trim_start_matches(|c: char| c.is_whitespace());
    Some((key.to_string(), rest))
}

/// block 数组行：`- item`（缩进任意，"-" 后必须至少一个空白）
fn block_list_item(line: &str) -> Option<String> {
    let stripped = line.trim_start_matches(|c: char| c.is_whitespace());
    let after_dash = stripped.strip_prefix('-')?;
    let item = after_dash.strip_prefix(|c: char| c.is_whitespace())?;
    Some(item.trim().to_string())
}

fn parse_simple_yaml(text: &str) -> Map<String, Value> {
    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let mut result = Map::new();
    let mut i = 0;
    while i < lines.len() {
        let Some((key, rest)) = split_yaml_key(lines[i]) else {
            i += 1;
            continue;
        };
        let t = rest.trim();
        // flow 数组：key: [a, b]，内层不允许出现右括号（对齐 TS 正则）
        if t.starts_with('[') && t.ends_with(']') {
            let inner = &t[1..t.len() - 1];
            if !inner.contains(']') {
                let items: Vec<Value> = inner
                    .split(',')
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| Value::String(s.to_string()))
                    .collect();
                result.insert(key, Value::Array(items));
                i += 1;
                continue;
            }
        }
        // block 数组：key: 空值后跟若干 "- item" 行
        if t.is_empty() {
            let mut arr: Vec<Value> = Vec::new();
            let mut j = i + 1;
            while j < lines.len() {
                match block_list_item(lines[j]) {
                    Some(item) => {
                        arr.push(Value::String(item));
                        j += 1;
                    }
                    None => break,
                }
            }
            result.insert(key, Value::Array(arr));
            i = j;
            continue;
        }
        result.insert(key, parse_scalar(t));
        i += 1;
    }
    result
}

/// 对齐 TS FRONTMATTER_RE：开闭各为一整行 ---（允许可选空白），前置取首行到闭合行之间。
fn parse_frontmatter(content: &str) -> Result<(Map<String, Value>, String), String> {
    if !content.starts_with("---") {
        return Err("SKILL.md 必须以 YAML 前置（---）开头".to_string());
    }
    let bytes = content.as_bytes();
    let mut i = 3;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    let line_start = match bytes.get(i) {
        Some(b'\n') => i + 1,
        Some(b'\r') if bytes.get(i + 1) == Some(&b'\n') => i + 2,
        _ => return Err("SKILL.md 前置未被 --- 正确闭合".to_string()),
    };
    let mut pos = line_start;
    loop {
        let line_end = content[pos..].find('\n').map(|off| pos + off).unwrap_or(bytes.len());
        let raw_line = &content[pos..line_end];
        let trimmed_line = raw_line.trim_end_matches(|c| c == '\r' || c == ' ' || c == '\t');
        if trimmed_line == "---" {
            let mut fm_text = &content[line_start..pos];
            if let Some(stripped) = fm_text.strip_suffix('\n') {
                fm_text = stripped.strip_suffix('\r').unwrap_or(stripped);
            }
            // 前置正文不含闭合行，body 从闭合行下一行起（对齐 match[0].length 语义）
            let body_start = if line_end < bytes.len() { line_end + 1 } else { bytes.len() };
            let body = content[body_start..].trim().to_string();
            return Ok((parse_simple_yaml(fm_text), body));
        }
        if line_end == bytes.len() {
            return Err("SKILL.md 前置未被 --- 正确闭合".to_string());
        }
        pos = line_end + 1;
    }
}

// ---------------------------------------------------------------------------
// 技能发现（与 skilljack src/skill-discovery.ts 规则一致）
// ---------------------------------------------------------------------------

fn find_skill_md(dir: &Path) -> Option<PathBuf> {
    for name in ["SKILL.md", "skill.md"] {
        let candidate = dir.join(name);
        if let Ok(meta) = std::fs::metadata(&candidate) {
            if meta.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

struct DirSummary {
    file_count: u64,
    total_bytes: u64,
    top_dirs: Vec<String>,
}

fn summarize_walk(current: &Path, depth: usize, is_top: bool, summary: &mut DirSummary) {
    if depth > MAX_WALK_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if is_top && file_type.is_dir() && !summary.top_dirs.contains(&name) {
            summary.top_dirs.push(name.clone());
        }
        let full = current.join(entry.file_name());
        if file_type.is_dir() {
            summarize_walk(&full, depth + 1, false, summary);
        } else if file_type.is_file() {
            summary.file_count += 1;
            if let Ok(meta) = std::fs::metadata(&full) {
                summary.total_bytes += meta.len();
            }
        }
    }
}

fn summarize_files(dir: &Path) -> DirSummary {
    let mut summary = DirSummary { file_count: 0, total_bytes: 0, top_dirs: Vec::new() };
    summarize_walk(dir, 0, true, &mut summary);
    summary.top_dirs.sort();
    summary
}

fn blank_record(dir_name: String, is_link: bool, issue: &str) -> SkillRecord {
    SkillRecord {
        dir_name,
        name: String::new(),
        description: String::new(),
        skill_path: String::new(),
        frontmatter: Value::Object(Map::new()),
        content: String::new(),
        file_count: 0,
        total_bytes: 0,
        top_dirs: Vec::new(),
        is_link,
        valid: false,
        issue: Some(issue.to_string()),
        model_invocable: false,
        domain: None,
        domain_source: None,
    }
}

/// 前置字段中可给技能打一个或多个领域标签的键。
fn frontmatter_domains(skill: &SkillRecord) -> Vec<String> {
    let fm = &skill.frontmatter;
    // 与 TS `a ?? b` 对齐：domain 键存在且非 null 才生效，否则回退 domains 键
    let raw = match fm.get("domain") {
        Some(v) if !v.is_null() => v,
        _ => fm.get("domains").unwrap_or(&Value::Null),
    };
    let values: Vec<&Value> = match raw {
        Value::String(_) => vec![raw],
        Value::Array(items) => items.iter().collect(),
        _ => Vec::new(),
    };
    values
        .into_iter()
        .filter_map(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_lowercase())
        .collect()
}

/// 扫描技能库根目录：只看直接子目录，要求 SKILL.md（或 skill.md）且前置含非空
/// name 与 description；符号链接列出但标记为跳过，方便 UI 曝光而非静默隐藏。
pub fn scan_skills(skills_dir: &str) -> Vec<SkillRecord> {
    if skills_dir.is_empty() || !Path::new(skills_dir).exists() {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(skills_dir) else {
        return Vec::new();
    };
    let mut records: Vec<SkillRecord> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            records.push(blank_record(name, true, "符号链接 / junction：服务端发现时会跳过"));
            continue;
        }
        if !file_type.is_dir() {
            continue;
        }
        let skill_dir = Path::new(skills_dir).join(&name);
        let Some(skill_md) = find_skill_md(&skill_dir) else {
            records.push(blank_record(name, false, "缺少 SKILL.md / skill.md"));
            continue;
        };
        let content = match std::fs::read_to_string(&skill_md) {
            Ok(content) => content,
            Err(error) => {
                records.push(blank_record(name, false, &format!("读取失败：{error}")));
                continue;
            }
        };
        let metadata = match parse_frontmatter(&content) {
            Ok((metadata, _)) => metadata,
            Err(message) => {
                records.push(blank_record(name, false, &message));
                continue;
            }
        };
        let get_str = |key: &str| -> String {
            metadata.get(key).and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default()
        };
        let name_field = get_str("name");
        let description = get_str("description");
        if name_field.is_empty() || description.is_empty() {
            records.push(blank_record(name, false, "frontmatter 缺少 name 或 description"));
            continue;
        }
        let summary = summarize_files(&skill_dir);
        let model_invocable = metadata.get("disable-model-invocation") != Some(&Value::Bool(true));
        records.push(SkillRecord {
            dir_name: name,
            name: name_field,
            description,
            skill_path: skill_md.to_string_lossy().to_string(),
            frontmatter: Value::Object(metadata),
            content,
            file_count: summary.file_count,
            total_bytes: summary.total_bytes,
            top_dirs: summary.top_dirs,
            is_link: false,
            valid: true,
            issue: None,
            model_invocable,
            domain: None,
            domain_source: None,
        });
    }
    // TS 用 localeCompare；Rust 无 locale 排序，退化为小写比较 + 原名决胜负
    records.sort_by(|a, b| {
        a.dir_name
            .to_lowercase()
            .cmp(&b.dir_name.to_lowercase())
            .then_with(|| a.dir_name.cmp(&b.dir_name))
    });
    records
}

// ---------------------------------------------------------------------------
// 路径解析
// ---------------------------------------------------------------------------

/// 与 TS path.resolve 对齐：空串返回空串；相对路径按进程 cwd 解析；词法归一化（不吃 symlink）。
fn resolve_path_str(p: &str) -> String {
    if p.is_empty() {
        return String::new();
    }
    let path = Path::new(p);
    let resolved = if path.is_absolute() {
        path.to_path_buf()
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(path),
            Err(_) => path.to_path_buf(),
        }
    };
    normalize_lexical(&resolved).to_string_lossy().to_string()
}

/// 词法归一化：去掉 "."、消化 ".."，保留盘符/根等结构
fn normalize_lexical(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            other => result.push(other.as_os_str()),
        }
    }
    result
}

fn is_within(base: &Path, target: &Path) -> bool {
    let base_n = normalize_lexical(base);
    let target_n = normalize_lexical(target);
    target_n != base_n && target_n.starts_with(&base_n)
}

/// 解析 <skillsDir>/<dirName>，拒绝越界。
fn resolve_skill_dir(skills_dir: &str, dir_name: &str) -> Result<PathBuf, String> {
    if skills_dir.is_empty() {
        return Err("尚未配置技能库目录".to_string());
    }
    let root = PathBuf::from(resolve_path_str(skills_dir));
    let trimmed = dir_name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.contains('/') || trimmed.contains('\\') {
        let shown = if dir_name.is_empty() { "(空)" } else { dir_name };
        return Err(format!("非法的技能目录名：{shown}"));
    }
    let dir = root.join(trimmed);
    if !is_within(&root, &dir) {
        return Err(format!("技能目录超出了技能库范围：{trimmed}"));
    }
    let meta = std::fs::metadata(&dir).map_err(|_| format!("技能目录不存在：{trimmed}"))?;
    if !meta.is_dir() {
        return Err(format!("不是目录：{trimmed}"));
    }
    Ok(dir)
}

// ---------------------------------------------------------------------------
// 技能文件（详情页：SKILL.md 自带，附件 lazy 加载）
// ---------------------------------------------------------------------------

fn walk_skill_files(current: &Path, rel_prefix: &str, depth: usize, files: &mut Vec<SkillFileEntry>) {
    if depth > MAX_WALK_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let rel = if rel_prefix.is_empty() { name.clone() } else { format!("{rel_prefix}/{name}") };
        if file_type.is_dir() {
            walk_skill_files(&current.join(&name), &rel, depth + 1, files);
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let size = std::fs::metadata(current.join(&name)).map(|m| m.len()).unwrap_or(0);
        let group = match rel.find('/') {
            Some(idx) => rel[..idx].to_string(),
            None => String::new(),
        };
        files.push(SkillFileEntry { path: rel, name, group, size });
    }
}

/// 列出技能目录下全部文件（递归，隐藏文件与 node_modules 跳过）。
/// 排序用代码单元顺序（String Ord）而非 locale，跨机器稳定。
pub fn list_skill_files(skills_dir: &str, dir_name: &str) -> Result<Vec<SkillFileEntry>, String> {
    let dir = resolve_skill_dir(skills_dir, dir_name)?;
    let mut files: Vec<SkillFileEntry> = Vec::new();
    walk_skill_files(&dir, "", 0, &mut files);
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// 读取技能目录下单一文件作预览。越界、目录、二进制、超限均不抛，而是标记。
pub fn read_skill_file(skills_dir: &str, dir_name: &str, rel_path: &str) -> Result<SkillFileContent, String> {
    let dir = resolve_skill_dir(skills_dir, dir_name)?;
    let rel = rel_path.trim();
    if rel.is_empty() {
        return Err("缺少文件路径".to_string());
    }
    // 对齐 TS：拒绝绝对路径与盘符写法（C:/...、C:...）
    if Path::new(rel).is_absolute()
        || (rel.len() >= 2 && rel.as_bytes()[0].is_ascii_alphabetic() && rel.as_bytes()[1] == b':')
    {
        return Err(format!("不允许读取绝对路径：{rel}"));
    }
    let target = dir.join(rel);
    if !is_within(&dir, &target) {
        return Err(format!("文件路径超出了技能目录：{rel}"));
    }
    let meta = std::fs::metadata(&target).map_err(|_| format!("文件不存在：{rel}"))?;
    if !meta.is_file() {
        return Err(format!("不是文件：{rel}"));
    }
    let size = meta.len();
    if size > MAX_PREVIEW_BYTES {
        return Ok(SkillFileContent { path: rel.to_string(), size, content: None, binary: false, oversized: true });
    }
    let buffer = std::fs::read(&target).map_err(|_| format!("文件不存在：{rel}"))?;
    let ext = target
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let head_end = buffer.len().min(8192);
    let binary = BINARY_EXTENSIONS.contains(&ext.as_str()) || buffer[..head_end].contains(&0);
    let content = if binary {
        None
    } else {
        // TS toString("utf-8") 会把非法字节替换为 U+FFFD，lossy 语义一致
        Some(String::from_utf8_lossy(&buffer).to_string())
    };
    Ok(SkillFileContent { path: rel.to_string(), size, content, binary, oversized: false })
}

// ---------------------------------------------------------------------------
// 领域映射：读取、校验、原子写
// ---------------------------------------------------------------------------

fn to_string_array(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect(),
        _ => Vec::new(),
    }
}

/// 严格读取并校验领域映射文件，有问题则返回 Err。
fn read_domain_map(map_path: &str) -> Result<DomainMap, String> {
    let text =
        std::fs::read_to_string(map_path).map_err(|error| format!("无法读取领域映射 {map_path}: {error}"))?;
    let parsed: Value = serde_json::from_str(&text).map_err(|error| format!("{map_path} 不是合法 JSON: {error}"))?;
    let Some(domains_raw) = parsed.as_object().and_then(|root| root.get("domains")) else {
        return Err(format!("{map_path}: 需要包含 domains 数组的对象"));
    };
    let Some(domains_raw) = domains_raw.as_array() else {
        return Err(format!("{map_path}: 需要包含 domains 数组的对象"));
    };
    let version = parsed.as_object().and_then(|root| root.get("version")).and_then(Value::as_u64).unwrap_or(1);
    let mut domains: Vec<DomainDefinition> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (i, raw) in domains_raw.iter().enumerate() {
        let Some(def) = raw.as_object() else {
            return Err(format!("{map_path}: domains[{i}] 不是对象"));
        };
        let name = def.get("name").and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default();
        if name.is_empty() {
            return Err(format!("{map_path}: domains[{i}] 缺少非空 name"));
        }
        let lowered = name.to_lowercase();
        if seen.contains(&lowered) {
            return Err(format!("{map_path}: 领域名重复 \"{name}\""));
        }
        seen.insert(lowered);
        let description = def.get("description").and_then(Value::as_str).map(|s| s.trim().to_string());
        domains.push(DomainDefinition {
            name,
            description,
            triggers: to_string_array(def.get("triggers")),
            anti_triggers: to_string_array(def.get("antiTriggers")),
            skills: to_string_array(def.get("skills")),
        });
    }
    Ok(DomainMap { version: version as u32, domains })
}

/// 技能已知标识：基名、目录名、限定名（prefix__name）。
fn skill_keys(skill: &SkillRecord, prefix: &str) -> Vec<String> {
    let mut keys = vec![skill.name.to_lowercase(), skill.dir_name.to_lowercase()];
    if !prefix.is_empty() {
        keys.push(format!("{prefix}__{}", skill.name).to_lowercase());
    }
    let mut unique: Vec<String> = Vec::new();
    for key in keys {
        if !unique.contains(&key) {
            unique.push(key);
        }
    }
    unique
}

/// 校验并规范化来自 UI 的领域映射。
///
/// 阻塞错误：结构错误、空/重复领域名、同一技能出现在多个领域（服务端会保留第一个）。
/// 未知技能名仅警告（可移植的映射可能引用尚未安装的技能）。
pub fn validate_domain_map(raw: &Value, skills: &[SkillRecord], prefix: &str) -> ValidationResult {
    let mut errors: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    let Some(candidate) = raw.as_object() else {
        return ValidationResult {
            map: DomainMap { version: 1, domains: Vec::new() },
            errors: vec!["请求体必须是对象".to_string()],
            warnings,
        };
    };
    let Some(domains_raw) = candidate.get("domains").and_then(Value::as_array) else {
        return ValidationResult {
            map: DomainMap { version: 1, domains: Vec::new() },
            errors: vec!["domains 必须是数组".to_string()],
            warnings,
        };
    };

    // key -> (dirName, modelInvocable)
    let mut known: HashMap<String, (String, bool)> = HashMap::new();
    for skill in skills {
        for key in skill_keys(skill, prefix) {
            known.insert(key, (skill.dir_name.clone(), skill.model_invocable));
        }
    }

    let mut seen_domains: HashSet<String> = HashSet::new();
    let mut assigned: HashMap<String, String> = HashMap::new();
    let mut normalized: Vec<DomainDefinition> = Vec::new();

    for (i, item) in domains_raw.iter().enumerate() {
        let Some(def) = item.as_object() else {
            errors.push(format!("domains[{i}] 不是对象"));
            continue;
        };
        let name = def.get("name").and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default();
        if name.is_empty() {
            errors.push(format!("domains[{i}] 缺少非空 name"));
            continue;
        }
        let name_lowered = name.to_lowercase();
        if seen_domains.contains(&name_lowered) {
            errors.push(format!("领域名重复：\"{name}\""));
            continue;
        }
        seen_domains.insert(name_lowered.clone());

        if let Some(description) = def.get("description") {
            if !description.is_string() {
                warnings.push(format!("领域 \"{name}\" 的 description 不是字符串，已忽略"));
            }
        }
        for field in ["triggers", "antiTriggers"] {
            if let Some(value) = def.get(field) {
                if !value.is_array() {
                    warnings.push(format!("领域 \"{name}\" 的 {field} 不是数组，已忽略"));
                }
            }
        }
        let Some(skills_raw) = def.get("skills").and_then(Value::as_array) else {
            errors.push(format!("领域 \"{name}\" 的 skills 必须是数组"));
            continue;
        };

        let mut members: Vec<String> = Vec::new();
        let mut seen_in_domain: HashSet<String> = HashSet::new();
        for raw_name in skills_raw {
            let Some(raw_str) = raw_name.as_str() else {
                errors.push(format!("领域 \"{name}\" 的 skills 含非字符串或空值"));
                continue;
            };
            let trimmed = raw_str.trim();
            if trimmed.is_empty() {
                errors.push(format!("领域 \"{name}\" 的 skills 含非字符串或空值"));
                continue;
            }
            let key = trimmed.to_lowercase();
            match known.get(&key) {
                None => warnings.push(format!(
                    "领域 \"{name}\" 引用的技能 \"{trimmed}\" 在当前技能库中不存在（服务端会忽略）"
                )),
                Some((_, false)) => warnings.push(format!(
                    "领域 \"{name}\" 引用的技能 \"{trimmed}\" 标记为 disable-model-invocation（仅用户手动触发），不参与路由，建议从领域移除"
                )),
                Some(_) => {}
            }
            let identity = known
                .get(&key)
                .map(|(dir_name, _)| dir_name.clone())
                .unwrap_or_else(|| key.clone());
            if !seen_in_domain.insert(identity.clone()) {
                continue;
            }
            match assigned.get(&identity) {
                Some(previous) if previous.to_lowercase() != name_lowered => {
                    errors.push(format!(
                        "技能 \"{trimmed}\" 同时出现在领域 \"{previous}\" 和 \"{name}\"；一个技能只能属于一个领域"
                    ));
                }
                _ => {
                    assigned.insert(identity, name.clone());
                }
            }
            members.push(trimmed.to_string());
        }

        normalized.push(DomainDefinition {
            name: name.clone(),
            description: def.get("description").and_then(Value::as_str).map(|s| s.trim().to_string()),
            triggers: to_string_array(def.get("triggers")),
            anti_triggers: to_string_array(def.get("antiTriggers")),
            skills: members,
        });
    }

    let version = candidate.get("version").and_then(Value::as_u64).unwrap_or(1) as u32;
    ValidationResult { map: DomainMap { version, domains: normalized }, errors, warnings }
}

fn backup_stamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S%3f").to_string()
}

/// 备份文件名口径：`<file>.bak-YYYYMMDD-HHMMSSmmm[-N]`
fn is_backup_file_name(name: &str, base: &str) -> bool {
    let Some(rest) = name.strip_prefix(base) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix(".bak-") else {
        return false;
    };
    let bytes = rest.as_bytes();
    if bytes.len() < 18 {
        return false;
    }
    let all_digits = |slice: &[u8]| slice.iter().all(|b| b.is_ascii_digit());
    if !all_digits(&bytes[..8]) || bytes[8] != b'-' || !all_digits(&bytes[9..18]) {
        return false;
    }
    let tail = &bytes[18..];
    if tail.is_empty() {
        return true;
    }
    tail[0] == b'-' && tail.len() >= 2 && all_digits(&tail[1..])
}

/// 保留最近 5 份备份（按文件名倒序），多余的删除。
fn prune_backups(map_path: &str) {
    let path = Path::new(map_path);
    let Some(dir) = path.parent() else {
        return;
    };
    let Some(base) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<String> = entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| is_backup_file_name(name, &base))
        .collect();
    files.sort();
    files.reverse();
    for file in files.iter().skip(5) {
        let _ = std::fs::remove_file(dir.join(file));
    }
}

/// 原文件存在时复制为带时间戳备份；无原文件返回 None。
fn backup_existing(file: &str) -> Result<Option<String>, String> {
    if !Path::new(file).exists() {
        return Ok(None);
    }
    let stamp = backup_stamp();
    let mut candidate = format!("{file}.bak-{stamp}");
    let mut suffix = 1u32;
    while Path::new(&candidate).exists() {
        candidate = format!("{file}.bak-{stamp}-{suffix}");
        suffix += 1;
    }
    std::fs::copy(file, &candidate).map_err(|error| error.to_string())?;
    Ok(Some(candidate))
}

/// 临时文件 + rename 的原子写；失败时清理临时文件。
fn write_atomic(file: &str, payload: &str) -> Result<(), String> {
    let tmp = format!("{file}.tmp-{}", std::process::id());
    let result = std::fs::write(&tmp, payload).and_then(|()| std::fs::rename(&tmp, file));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|error| error.to_string())
}

/// 原子写入映射，旧文件保留带时间戳备份。Ok 值为备份路径或 None。
pub fn write_domain_map(map_path: &str, map: &DomainMap) -> Result<Option<String>, String> {
    if let Some(dir) = Path::new(map_path).parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
        }
    }
    let backup_path = backup_existing(map_path)?;
    if backup_path.is_some() {
        prune_backups(map_path);
    }
    let body = serde_json::to_string_pretty(map).map_err(|error| error.to_string())?;
    write_atomic(map_path, &format!("{body}\n"))?;
    Ok(backup_path)
}

// ---------------------------------------------------------------------------
// 状态组装
// ---------------------------------------------------------------------------

fn estimate_skill_xml_bytes(skill: &SkillRecord, prefix: &str) -> usize {
    let xml = format!(
        "<skill>\n<name>{}</name>\n<description>{}</description>\n<uri>skill://{}/{}/SKILL.md</uri>\n<location>{}</location>\n</skill>\n",
        skill.name, skill.description, prefix, skill.name, skill.skill_path
    );
    xml.len()
}

fn estimate_domain_index_bytes(def: &DomainDefinition, count: usize) -> usize {
    let xml = format!(
        "<domain>\n<name>{}</name>\n<description>{}</description>\n<skill_count>{}</skill_count>\n<triggers>{}</triggers>\n<anti_triggers>{}</anti_triggers>\n</domain>\n",
        def.name,
        def.description.clone().unwrap_or_default(),
        count,
        def.triggers.join(", "),
        def.anti_triggers.join(", ")
    );
    xml.len()
}

/// 组装 UI 渲染所需完整状态。领域分配与 routeSkills 一致：映射条目优先，
/// frontmatter domain/domains 作为可移植回退，先匹配优先，未标记的为全局。
pub fn compute_state(config: &AdminConfig) -> AdminState {
    let mut warnings: Vec<String> = Vec::new();
    let skills_dir = resolve_path_str(&config.skills_dir);
    let map_path = resolve_path_str(&config.map_path);
    let prefix = if skills_dir.is_empty() {
        String::new()
    } else {
        Path::new(&skills_dir)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default()
    };

    let mut skills = scan_skills(&skills_dir);
    if skills_dir.is_empty() {
        warnings.push("尚未配置技能库目录：请在设置中填写，或在启动时指定。".to_string());
    } else if !Path::new(&skills_dir).exists() {
        warnings.push(format!("技能库目录不存在：{skills_dir}"));
    } else if skills.is_empty() {
        warnings.push(format!("技能库目录为空或未发现技能：{skills_dir}"));
    }

    let mut map = DomainMap { version: 1, domains: Vec::new() };
    if map_path.is_empty() {
        warnings.push("尚未配置领域映射路径。".to_string());
    } else {
        match read_domain_map(&map_path) {
            Ok(loaded) => map = loaded,
            Err(message) => warnings.push(format!("{message}；将以空映射启动，保存时会创建文件。")),
        }
    }

    // 分配技能到领域（与服务端 routeSkills 同一优先级）。
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut all_valid_by_key: HashMap<String, usize> = HashMap::new();
    for (i, skill) in skills.iter().enumerate() {
        if !skill.valid || skill.is_link {
            continue;
        }
        for key in skill_keys(skill, &prefix) {
            all_valid_by_key.insert(key, i);
        }
        if !skill.model_invocable {
            continue;
        }
        for key in skill_keys(skill, &prefix) {
            by_key.insert(key, i);
        }
    }
    let mut claimed: HashSet<String> = HashSet::new();

    for def in &map.domains {
        for raw_name in &def.skills {
            let lowered = raw_name.to_lowercase();
            let Some(&index) = by_key.get(&lowered) else {
                let unavailable = match all_valid_by_key.get(&lowered) {
                    Some(&i) => !skills[i].model_invocable,
                    None => false,
                };
                if unavailable {
                    warnings.push(format!(
                        "领域 \"{}\" 引用的技能 \"{}\" 标记为 disable-model-invocation（仅用户手动触发），服务端会忽略",
                        def.name, raw_name
                    ));
                } else {
                    warnings.push(format!(
                        "领域 \"{}\" 引用的技能 \"{}\" 未发现（目录不存在或无效，服务端会忽略）",
                        def.name, raw_name
                    ));
                }
                continue;
            };
            let dir_name = skills[index].dir_name.clone();
            if claimed.contains(&dir_name) {
                warnings.push(format!(
                    "领域 \"{}\" 中的 \"{}\" 已被其他领域认领（服务端取首个）",
                    def.name, raw_name
                ));
                continue;
            }
            skills[index].domain = Some(def.name.clone());
            skills[index].domain_source = Some("map".to_string());
            claimed.insert(dir_name);
        }
        for i in 0..skills.len() {
            let frontmatter_match = {
                let skill = &skills[i];
                skill.valid
                    && skill.model_invocable
                    && !claimed.contains(&skill.dir_name)
                    && frontmatter_domains(skill).contains(&def.name.to_lowercase())
            };
            if frontmatter_match {
                claimed.insert(skills[i].dir_name.clone());
                skills[i].domain = Some(def.name.clone());
                skills[i].domain_source = Some("frontmatter".to_string());
            }
        }
    }

    let eligible: Vec<usize> = (0..skills.len())
        .filter(|&i| skills[i].valid && skills[i].model_invocable && !skills[i].is_link)
        .collect();
    let user_command = skills
        .iter()
        .filter(|s| s.valid && !s.model_invocable && !s.is_link)
        .count();
    let global: Vec<usize> = eligible.iter().copied().filter(|&i| skills[i].domain.is_none()).collect();
    let mut by_domain: BTreeMap<String, usize> =
        map.domains.iter().map(|def| (def.name.clone(), 0)).collect();
    for &i in &eligible {
        if let Some(domain) = &skills[i].domain {
            if let Some(count) = by_domain.get_mut(domain) {
                *count += 1;
            }
        }
    }

    let mut flat_catalog_bytes = 0usize;
    for &i in &eligible {
        flat_catalog_bytes += estimate_skill_xml_bytes(&skills[i], &prefix);
    }
    let mut routed_catalog_bytes = 0usize;
    for &i in &global {
        routed_catalog_bytes += estimate_skill_xml_bytes(&skills[i], &prefix);
    }
    for def in &map.domains {
        let count = by_domain.get(&def.name).copied().unwrap_or(0);
        routed_catalog_bytes += estimate_domain_index_bytes(def, count);
    }

    // TS Math.round(x * 1000) / 10 的等价写法（保留一位小数）
    let saved_percent = if flat_catalog_bytes > 0 {
        ((flat_catalog_bytes - routed_catalog_bytes) as f64 / flat_catalog_bytes as f64 * 1000.0).round() / 10.0
    } else {
        0.0
    };

    let stats = AdminStats {
        total: skills.len(),
        valid: skills.iter().filter(|s| s.valid).count(),
        linked: skills.iter().filter(|s| s.is_link).count(),
        eligible: eligible.len(),
        global: global.len(),
        user_command,
        domain_count: map.domains.len(),
        by_domain,
        flat_catalog_bytes,
        routed_catalog_bytes,
        saved_percent,
    };

    AdminState {
        skills_dir,
        map_path,
        skills,
        version: map.version,
        domains: map.domains,
        stats,
        warnings,
        server_time: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    }
}

// ---------------------------------------------------------------------------
// 控制台路径持久化（fork，落 sharoDevTools userData）
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PersistedPayload {
    skills_dir: String,
    map_path: String,
}

/// 读取控制台已保存的路径。缺失/不可读不报错。
pub fn read_persisted_paths(config_path: &str) -> AdminPersistedPaths {
    if config_path.is_empty() || !Path::new(config_path).exists() {
        return AdminPersistedPaths::default();
    }
    let Ok(text) = std::fs::read_to_string(config_path) else {
        return AdminPersistedPaths::default();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
        return AdminPersistedPaths::default();
    };
    let Some(root) = parsed.as_object() else {
        return AdminPersistedPaths::default();
    };
    let raw_skills =
        root.get("skillsDir").and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default();
    let raw_map = root.get("mapPath").and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default();
    AdminPersistedPaths {
        skills_dir: resolve_path_str(&raw_skills),
        map_path: resolve_path_str(&raw_map),
    }
}

/// 将路径原子写入配置文件，旧文件备份。
pub fn write_persisted_paths(config_path: &str, paths: &AdminPersistedPaths) -> Result<Option<String>, String> {
    if config_path.is_empty() {
        return Err("未配置文件存储路径".to_string());
    }
    let payload = PersistedPayload {
        skills_dir: resolve_path_str(paths.skills_dir.trim()),
        map_path: resolve_path_str(paths.map_path.trim()),
    };
    if let Some(dir) = Path::new(config_path).parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
        }
    }
    let backup_path = backup_existing(config_path)?;
    let body = serde_json::to_string_pretty(&payload).map_err(|error| error.to_string())?;
    write_atomic(config_path, &format!("{body}\n"))?;
    Ok(backup_path)
}

// ---------------------------------------------------------------------------
// 单测（对标 tests/skill-console.test.mjs，用 tempfile 建内存技能库）
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn make_record(name: &str, dir_name: &str, model_invocable: bool) -> SkillRecord {
        SkillRecord {
            dir_name: dir_name.to_string(),
            name: name.to_string(),
            description: "desc".to_string(),
            skill_path: format!("/skills/{dir_name}/SKILL.md"),
            frontmatter: Value::Object(Map::new()),
            content: String::new(),
            file_count: 1,
            total_bytes: 10,
            top_dirs: Vec::new(),
            is_link: false,
            valid: true,
            issue: None,
            model_invocable,
            domain: None,
            domain_source: None,
        }
    }

    fn write_skill_md(dir: &Path, frontmatter_body: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("SKILL.md"), format!("---\n{frontmatter_body}\n---\nbody")).unwrap();
    }

    // ---------- validateDomainMap ----------

    #[test]
    fn validate_legal_map_passes_and_normalizes() {
        let skills = vec![make_record("alpha", "alpha", true)];
        let raw = serde_json::json!(
            {
                "version": 1,
                "domains": [
                    { "name": "Dom1", "skills": ["alpha"], "triggers": ["a", "b"] }
                ]
            }
        );
        let result = validate_domain_map(&raw, &skills, "");
        assert!(result.errors.is_empty(), "errors: {:?}", result.errors);
        assert_eq!(result.map.domains.len(), 1);
        assert_eq!(result.map.domains[0].name, "Dom1");
        assert_eq!(result.map.domains[0].skills, vec!["alpha"]);
        assert_eq!(result.map.domains[0].triggers, vec!["a", "b"]);
        assert!(result.warnings.is_empty());
    }

    #[test]
    fn validate_skill_in_two_domains_blocks() {
        let skills = vec![make_record("alpha", "alpha", true)];
        let raw = serde_json::json!(
            {
                "domains": [
                    { "name": "A", "skills": ["alpha"] },
                    { "name": "B", "skills": ["alpha"] }
                ]
            }
        );
        let result = validate_domain_map(&raw, &skills, "");
        assert!(
            result.errors.iter().any(|e| e.contains("只能属于一个领域")),
            "errors: {:?}", result.errors
        );
    }

    #[test]
    fn validate_duplicate_domain_name_case_insensitive_blocks() {
        let raw = serde_json::json!(
            {
                "domains": [
                    { "name": "Dup", "skills": [] },
                    { "name": "dup", "skills": [] }
                ]
            }
        );
        let result = validate_domain_map(&raw, &[], "");
        assert!(result.errors.iter().any(|e| e.contains("重复")));
    }

    #[test]
    fn validate_unknown_skill_warns_not_blocks() {
        let raw = serde_json::json!(
            {
                "domains": [
                    { "name": "A", "skills": ["ghost", "beta"] }
                ]
            }
        );
        let skills = vec![make_record("beta", "beta", false)];
        let result = validate_domain_map(&raw, &skills, "");
        assert!(result.errors.is_empty());
        assert!(result
            .warnings
            .iter()
            .any(|w| w.contains("ghost") && w.contains("在当前技能库中不存在（服务端会忽略）")));
        assert!(result
            .warnings
            .iter()
            .any(|w| w.contains("beta") && w.contains("disable-model-invocation")));
    }

    #[test]
    fn validate_structure_errors_block() {
        let result = validate_domain_map(&Value::String("x".into()), &[], "");
        assert_eq!(result.errors, vec!["请求体必须是对象".to_string()]);

        let no_domains = serde_json::json!( { "version": 1 } );
        let result = validate_domain_map(&no_domains, &[], "");
        assert_eq!(result.errors, vec!["domains 必须是数组".to_string()]);

        let empty_name = serde_json::json!(
            { "domains": [ { "name": "  ", "skills": [] } ] }
        );
        let result = validate_domain_map(&empty_name, &[], "");
        assert!(result.errors.iter().any(|e| e.contains("缺少非空 name")));

        let skills_not_array = serde_json::json!(
            { "domains": [ { "name": "A", "skills": "alpha" } ] }
        );
        let result = validate_domain_map(&skills_not_array, &[], "");
        assert!(result.errors.iter().any(|e| e.contains("的 skills 必须是数组")));

        let non_string_member = serde_json::json!(
            { "domains": [ { "name": "A", "skills": [42] } ] }
        );
        let result = validate_domain_map(&non_string_member, &[], "");
        assert!(result.errors.iter().any(|e| e.contains("skills 含非字符串或空值")));

        let not_object = serde_json::json!( { "domains": [ "oops" ] } );
        let result = validate_domain_map(&not_object, &[], "");
        assert!(result.errors.iter().any(|e| e.contains("domains[0] 不是对象")));
    }

    #[test]
    fn validate_prefix_qualified_name_resolves() {
        let skills = vec![make_record("alpha", "alpha-dir", true)];
        let raw = serde_json::json!(
            { "domains": [ { "name": "A", "skills": ["skills__alpha"] } ] }
        );
        let result = validate_domain_map(&raw, &skills, "skills");
        assert!(result.errors.is_empty(), "errors: {:?}", result.errors);
        assert_eq!(result.map.domains[0].skills, vec!["skills__alpha"]);
    }

    // ---------- computeState ----------

    #[test]
    fn compute_state_map_priority_over_frontmatter() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");
        write_skill_md(&skills_dir.join("alpha"), "name: alpha\ndescription: A");
        write_skill_md(&skills_dir.join("beta"), "name: beta\ndescription: B\ndomains: [solo]");
        write_skill_md(&skills_dir.join("gamma"), "name: gamma\ndescription: G");
        let map_path = dir.path().join("domains.json");
        fs::write(
            &map_path,
            serde_json::to_string(&serde_json::json!(
                {
                    "version": 1,
                    "domains": [
                        { "name": "dom-a", "skills": ["alpha"] },
                        { "name": "solo", "skills": [] }
                    ]
                }
            ))
            .unwrap(),
        )
        .unwrap();

        let config = AdminConfig {
            skills_dir: skills_dir.to_string_lossy().to_string(),
            map_path: map_path.to_string_lossy().to_string(),
        };
        let state = compute_state(&config);
        let by_name: HashMap<&str, &SkillRecord> =
            state.skills.iter().map(|s| (s.name.as_str(), s)).collect();

        // alpha 由映射 dom-a 认领
        let alpha = by_name.get("alpha").unwrap();
        assert_eq!(alpha.domain.as_deref(), Some("dom-a"));
        assert_eq!(alpha.domain_source.as_deref(), Some("map"));
        // beta 由 frontmatter 回退到 solo
        let beta = by_name.get("beta").unwrap();
        assert_eq!(beta.domain.as_deref(), Some("solo"));
        assert_eq!(beta.domain_source.as_deref(), Some("frontmatter"));
        // gamma 未标记 → 全局
        let gamma = by_name.get("gamma").unwrap();
        assert_eq!(gamma.domain, None);
        assert_eq!(gamma.domain_source, None);

        // 统计口径
        assert_eq!(state.stats.by_domain.get("dom-a"), Some(&1));
        assert_eq!(state.stats.by_domain.get("solo"), Some(&1));
        assert_eq!(state.stats.eligible, 3);
        assert_eq!(state.stats.global, 1);
        assert_eq!(state.stats.total, 3);
        assert_eq!(state.stats.valid, 3);
        assert_eq!(state.stats.linked, 0);
        assert_eq!(state.stats.user_command, 0);
        assert_eq!(state.stats.domain_count, 2);
        assert!(state.warnings.is_empty(), "warnings: {:?}", state.warnings);
        assert!(state.stats.flat_catalog_bytes > 0);
        assert!(state.stats.saved_percent > 0.0 && state.stats.saved_percent <= 100.0);
    }

    #[test]
    fn compute_state_user_command_and_map_warning() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");
        write_skill_md(&skills_dir.join("alpha"), "name: alpha\ndescription: A");
        write_skill_md(
            &skills_dir.join("delta"),
            "name: delta\ndescription: D\ndisable-model-invocation: true",
        );
        let map_path = dir.path().join("domains.json");
        fs::write(
            &map_path,
            serde_json::to_string(&serde_json::json!(
                {
                    "version": 1,
                    "domains": [
                        { "name": "dom-a", "skills": ["alpha", "delta"] }
                    ]
                }
            ))
            .unwrap(),
        )
        .unwrap();

        let config = AdminConfig {
            skills_dir: skills_dir.to_string_lossy().to_string(),
            map_path: map_path.to_string_lossy().to_string(),
        };
        let state = compute_state(&config);
        assert_eq!(state.stats.eligible, 1);
        assert_eq!(state.stats.user_command, 1);
        assert_eq!(state.stats.global, 0); // alpha 已被 map 认领，无剩余全局技能
        assert_eq!(state.stats.by_domain.get("dom-a"), Some(&1));
        // delta 被 map 引用但不可被模型调用 → 警告且不分配
        let delta = state.skills.iter().find(|s| s.name == "delta").unwrap();
        assert_eq!(delta.domain, None);
        assert!(state
            .warnings
            .iter()
            .any(|w| w.contains("delta") && w.contains("disable-model-invocation")));
    }

    #[test]
    fn compute_state_warnings_for_missing_paths() {
        // 未配置技能库目录
        let state = compute_state(&AdminConfig { skills_dir: String::new(), map_path: String::new() });
        assert!(state
            .warnings
            .iter()
            .any(|w| w == "尚未配置技能库目录：请在设置中填写，或在启动时指定。"));
        assert!(state.warnings.iter().any(|w| w == "尚未配置领域映射路径。"));

        // 目录不存在
        let dir = tempdir().unwrap();
        let state = compute_state(&AdminConfig {
            skills_dir: dir.path().join("nope").to_string_lossy().to_string(),
            map_path: String::new(),
        });
        assert!(state.warnings.iter().any(|w| w.contains("技能库目录不存在：")));

        // 目录存在但为空
        let empty = dir.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        let map_path = dir.path().join("domains.json");
        fs::write(&map_path, "not json").unwrap();
        let state = compute_state(&AdminConfig {
            skills_dir: empty.to_string_lossy().to_string(),
            map_path: map_path.to_string_lossy().to_string(),
        });
        assert!(state.warnings.iter().any(|w| w.contains("技能库目录为空或未发现技能：")));
        // 坏映射文件 → 警告不抛
        assert!(state
            .warnings
            .iter()
            .any(|w| w.contains("不是合法 JSON") && w.contains("将以空映射启动，保存时会创建文件。")));
    }

    // ---------- scanSkills ----------

    #[test]
    fn scan_skills_reports_invalid_dirs() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");
        // 缺 SKILL.md
        fs::create_dir_all(skills_dir.join("broken")).unwrap();
        // 缺 description
        write_skill_md(&skills_dir.join("no-desc"), "name: x");
        // 合法
        write_skill_md(&skills_dir.join("ok"), "name: ok\ndescription: fine");
        // 前置未闭合
        fs::create_dir_all(skills_dir.join("unclosed")).unwrap();
        fs::write(skills_dir.join("unclosed").join("SKILL.md"), "---\nname: y\ndescription: z").unwrap();

        let records = scan_skills(&skills_dir.to_string_lossy());
        assert_eq!(records.len(), 4);
        let by_dir: HashMap<&str, &SkillRecord> =
            records.iter().map(|r| (r.dir_name.as_str(), r)).collect();
        let broken = by_dir.get("broken").unwrap();
        assert!(!broken.valid);
        assert_eq!(broken.issue.as_deref(), Some("缺少 SKILL.md / skill.md"));
        let no_desc = by_dir.get("no-desc").unwrap();
        assert_eq!(no_desc.issue.as_deref(), Some("frontmatter 缺少 name 或 description"));
        let unclosed = by_dir.get("unclosed").unwrap();
        assert_eq!(unclosed.issue.as_deref(), Some("SKILL.md 前置未被 --- 正确闭合"));
        let ok = by_dir.get("ok").unwrap();
        assert!(ok.valid);
        assert_eq!(ok.name, "ok");
        assert_eq!(ok.description, "fine");
        assert_eq!(ok.file_count, 1);
        assert!(ok.model_invocable);
        // 排序稳定（小写比较口径）
        let names: Vec<&str> = records.iter().map(|r| r.dir_name.as_str()).collect();
        assert_eq!(names, vec!["broken", "no-desc", "ok", "unclosed"]);
    }

    #[test]
    fn scan_skills_respects_disable_model_invocation() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");
        write_skill_md(
            &skills_dir.join("manual"),
            "name: manual\ndescription: M\ndisable-model-invocation: true",
        );
        let records = scan_skills(&skills_dir.to_string_lossy());
        assert_eq!(records.len(), 1);
        assert!(!records[0].model_invocable);
    }

    // ---------- listSkillFiles / readSkillFile ----------

    #[test]
    fn list_and_read_skill_files() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");
        let skill = skills_dir.join("demo");
        fs::create_dir_all(skill.join("assets")).unwrap();
        fs::create_dir_all(skill.join("docs")).unwrap();
        fs::create_dir_all(skill.join("node_modules")).unwrap();
        fs::write(skill.join("SKILL.md"), "---\nname: demo\ndescription: D\n---\nbody").unwrap();
        fs::write(skill.join("assets").join("logo.png"), [0x89, 0x00, 0x01]).unwrap();
        fs::write(skill.join("docs").join("readme.txt"), "hello").unwrap();
        fs::write(skill.join("node_modules").join("junk.txt"), "junk").unwrap();
        fs::write(skill.join(".hidden.txt"), "hidden").unwrap();

        let files = list_skill_files(&skills_dir.to_string_lossy(), "demo").unwrap();
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        // 代码单元排序，隐藏与 node_modules 跳过
        assert_eq!(paths, vec!["SKILL.md", "assets/logo.png", "docs/readme.txt"]);
        let logo = files.iter().find(|f| f.path == "assets/logo.png").unwrap();
        assert_eq!(logo.group, "assets");
        assert_eq!(logo.name, "logo.png");

        let base = &skills_dir.to_string_lossy().to_string();
        // 文本文件
        let text = read_skill_file(base, "demo", "docs/readme.txt").unwrap();
        assert_eq!(text.content.as_deref(), Some("hello"));
        assert!(!text.binary);
        assert!(!text.oversized);
        // 二进制判定：扩展名命中
        let bin = read_skill_file(base, "demo", "assets/logo.png").unwrap();
        assert!(bin.binary);
        assert_eq!(bin.content, None);
        // 二进制判定：扩展名未知但头部含 0x00
        fs::write(skill.join("weird.dat"), [0x41, 0x00, 0x42]).unwrap();
        let bin2 = read_skill_file(base, "demo", "weird.dat").unwrap();
        assert!(bin2.binary);
        // 越界
        let err = read_skill_file(base, "demo", "../outside.txt").unwrap_err();
        assert!(err.contains("文件路径超出了技能目录"));
        // 绝对路径（盘符写法，与 TS /^[a-zA-Z]:/ 同口径）
        let err = read_skill_file(base, "demo", "C:/x.txt").unwrap_err();
        assert!(err.contains("不允许读取绝对路径"));
        // 根相对路径在 Windows 上与 TS path.resolve 同样落到盘符根 → 超范围
        let err = read_skill_file(base, "demo", "/etc/passwd").unwrap_err();
        assert!(err.contains("文件路径超出了技能目录"));
        // 目录当文件读
        let err = read_skill_file(base, "demo", "docs").unwrap_err();
        assert!(err.contains("不是文件"));
        // 不存在的技能目录
        let err = list_skill_files(base, "ghost").unwrap_err();
        assert!(err.contains("技能目录不存在"));
        // 反斜杠目录名
        let err = list_skill_files(base, "a\\b").unwrap_err();
        assert!(err.contains("非法的技能目录名"));
    }

    #[test]
    fn oversized_file_marks_not_throws() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");
        let skill = skills_dir.join("big");
        fs::create_dir_all(&skill).unwrap();
        let big = vec![b'a'; (MAX_PREVIEW_BYTES + 1) as usize];
        fs::write(skill.join("huge.txt"), big).unwrap();
        let content = read_skill_file(&skills_dir.to_string_lossy(), "big", "huge.txt").unwrap();
        assert!(content.oversized);
        assert_eq!(content.content, None);
        assert!(!content.binary);
        assert_eq!(content.size, MAX_PREVIEW_BYTES + 1);
    }

    // ---------- read/writePersistedPaths ----------

    #[test]
    fn persisted_paths_roundtrip_with_backup() {
        let dir = tempdir().unwrap();
        let config_path = dir.path().join("console").join("config.json");

        // 缺失文件 → 默认空
        let read = read_persisted_paths(&config_path.to_string_lossy());
        assert!(read.skills_dir.is_empty() && read.map_path.is_empty());

        let paths = AdminPersistedPaths {
            skills_dir: dir.path().join("skills").to_string_lossy().to_string(),
            map_path: dir.path().join("domains.json").to_string_lossy().to_string(),
        };
        let backup = write_persisted_paths(&config_path.to_string_lossy(), &paths).unwrap();
        assert!(backup.is_none(), "首次写无备份");

        let read = read_persisted_paths(&config_path.to_string_lossy());
        assert_eq!(read.skills_dir, paths.skills_dir);
        assert_eq!(read.map_path, paths.map_path);

        // 再次写入 → 产生备份文件
        let backup = write_persisted_paths(&config_path.to_string_lossy(), &paths).unwrap();
        let backup = backup.expect("第二次写应产生备份");
        assert!(Path::new(&backup).exists());
        assert!(backup.contains(".bak-"));

        // 坏 JSON → 默认空
        fs::write(&config_path, "not json").unwrap();
        let read = read_persisted_paths(&config_path.to_string_lossy());
        assert!(read.skills_dir.is_empty() && read.map_path.is_empty());
    }

    // ---------- writeDomainMap / pruneBackups ----------

    #[test]
    fn write_domain_map_backs_up_and_prunes() {
        let dir = tempdir().unwrap();
        let map_path = dir.path().join("domains.json");
        let map = DomainMap {
            version: 2,
            domains: vec![DomainDefinition {
                name: "A".to_string(),
                description: Some("first".to_string()),
                triggers: vec!["t".to_string()],
                anti_triggers: vec![],
                skills: vec!["alpha".to_string()],
            }],
        };

        // 首写无备份；文件内容末尾带换行
        let backup = write_domain_map(&map_path.to_string_lossy(), &map).unwrap();
        assert!(backup.is_none());
        let text = fs::read_to_string(&map_path).unwrap();
        assert!(text.ends_with('\n'));
        let parsed: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed.get("version"), Some(&Value::from(2)));
        assert_eq!(parsed["domains"][0]["name"], Value::from("A"));

        // 预置 6 份旧备份，再写一次：新增 1 份后按 keep=5 收敛
        for i in 0..6 {
            let name = format!("domains.json.bak-20240101-000000{:02}0", i);
            fs::write(dir.path().join(name), "old").unwrap();
        }
        let backup = write_domain_map(&map_path.to_string_lossy(), &map).unwrap();
        let backup = backup.expect("旧文件存在时应产生备份");
        assert!(backup.contains(".bak-"));
        let backups: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| is_backup_file_name(n, "domains.json"))
            .collect();
        assert_eq!(backups.len(), 5, "备份应收敛到 5 份：{:?}", backups);
    }

    // ---------- readDomainMap 严格口径 ----------

    #[test]
    fn read_domain_map_strict_errors_surface_in_compute_state() {
        let dir = tempdir().unwrap();
        let map_path = dir.path().join("domains.json");
        // domains 不是数组
        fs::write(&map_path, "{ \"version\": 1 }").unwrap();
        let err = read_domain_map(&map_path.to_string_lossy()).unwrap_err();
        assert!(err.contains("需要包含 domains 数组的对象"));
        // 空 name
        fs::write(&map_path, "{ \"domains\": [ { \"name\": \"\", \"skills\": [] } ] }").unwrap();
        let err = read_domain_map(&map_path.to_string_lossy()).unwrap_err();
        assert!(err.contains("domains[0] 缺少非空 name"));
        // 重复领域名
        fs::write(
            &map_path,
            "{ \"domains\": [ { \"name\": \"A\", \"skills\": [] }, { \"name\": \"a\", \"skills\": [] } ] }",
        )
        .unwrap();
        let err = read_domain_map(&map_path.to_string_lossy()).unwrap_err();
        // TS 口径：报错用的是第二个重复项的 name
        assert!(err.contains("领域名重复 \"a\""));
    }
}
