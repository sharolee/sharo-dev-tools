//! shared.rs — 主/渲染共享数据契约的 Rust 侧镜像（对标 shared/types.ts）。
//!
//! 铁律：`src/shared/types.ts` 是唯一事实源，本文件只做形状对齐，禁止在此发明新字段；
//! `#[serde(rename_all = "camelCase")]` 与 TS 字段名一一对应，Tauri IPC 序列化后
//! 前端无需任何字段名改写。Proto/Origin 用枚举 + 小写序列化，与 TS 字面量联合类型一致。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// 传输协议（TS: proto: 'tcp' | 'udp'）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Proto {
    Tcp,
    Udp,
}

/// 采集来源（TS: origin: 'windows' | 'wsl'，wsl 预留未来扩展）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Windows,
    Wsl,
}

/// HTTP 探测结果（对标 devtools services/process_scan.probe_http）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProbeInfo {
    #[serde(rename = "isHttp")]
    pub is_http: bool,
    pub status: Option<i64>,
    pub server: Option<String>,
    #[serde(rename = "contentType")]
    pub content_type: Option<String>,
    pub title: Option<String>,
    pub size: Option<u64>,
    pub url: Option<String>,
    pub error: Option<String>,
}

/// 进程类型分类结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcKind {
    #[serde(rename = "type")]
    pub type_: String,
    pub label: String,
    pub icon: String,
}

/// 一个监听端口条目（Windows 宿主采集；origin 预留 wsl 以便未来扩展）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listener {
    pub port: u16,
    pub proto: Proto,
    /// 绑定 IP（原始展示用） */
    pub address: String,
    pub pid: Option<u32>,
    #[serde(rename = "procName")]
    pub proc_name: Option<String>,
    /// 完整命令行（懒加载，仅详情弹窗按需采集） */
    #[serde(rename = "procCmd")]
    pub proc_cmd: Option<String>,
    pub http: Option<HttpProbeInfo>,
    pub kind: ProcKind,
    pub origin: Origin,
    /// 主进程判定的可安全终止标志（权威口径；渲染进程只用于显示按钮） */
    pub killable: bool,
    pub key: String,
}

/// PowerShell CIM 按需采集的 Windows 进程信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsProcInfo {
    #[serde(rename = "commandLine")]
    pub command_line: String,
    #[serde(rename = "exePath")]
    pub exe_path: String,
    /// Windows 无可靠 cwd 来源，以 exe 目录近似 */
    pub cwd: String,
}

/// 一条可复用的启动命令
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Launcher {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub origin: Origin,
    pub port: u16,
    pub proto: String,
    pub cwd: String,
    pub command: Option<Vec<String>>,
    #[serde(rename = "cmdlineRaw")]
    pub cmdline_raw: Option<String>,
    #[serde(rename = "exePath")]
    pub exe_path: Option<String>,
    #[serde(rename = "sourcePid")]
    pub source_pid: Option<u32>,
    #[serde(rename = "addedAt")]
    pub added_at: String,
    #[serde(rename = "runningPid")]
    pub running_pid: Option<u32>,
    pub note: String,
    /// 最近一次启动的进程是否仍存活（由主进程查询后附加，不落盘） */
    pub running: Option<bool>,
}

/// Cloudflare 快速通道条目（运行中发现 + 登记表合并）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelEntry {
    pub pid: u32,
    pub target: String,
    pub url: Option<String>,
    #[serde(rename = "logPath")]
    pub log_path: Option<String>,
    pub origin: Origin,
    pub started: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CloudflaredStatus {
    pub binary: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpResult {
    pub ok: bool,
    pub message: String,
}

impl OpResult {
    pub fn ok(message: impl Into<String>) -> Self {
        Self { ok: true, message: message.into() }
    }
    pub fn fail(message: impl Into<String>) -> Self {
        Self { ok: false, message: message.into() }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveLauncherRequest {
    pub listener: Listener,
    /// 用户可修改的名称；空则自动生成 */
    pub name: String,
    /// 用户可修改的工作目录；空则用 exe 目录近似 */
    pub cwd: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTunnelRequest {
    pub target: String,
    pub name: String,
}

/// tunnel-create 返回值（OpResult + 可选条目；对标 Electron 版 OpResult & { tunnel?: TunnelEntry }）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTunnelResult {
    pub ok: bool,
    pub message: String,
    pub tunnel: Option<TunnelEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub listeners: Vec<Listener>,
    #[serde(rename = "scannedAt")]
    pub scanned_at: String,
    #[serde(rename = "durationMs")]
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppInfo {
    pub version: String,
    #[serde(rename = "dataDir")]
    pub data_dir: String,
    pub platform: String,
}

/// tunnel-stop-all 返回值 { ok, fail }
#[derive(Debug, Clone, Serialize)]
pub struct StopAllResult {
    pub ok: u32,
    pub fail: u32,
}

// ---------------------------------------------------------------------------
// 技能领域控制台（对标 skilljack admin/core.ts + admin/server.ts）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainDefinition {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub triggers: Vec<String>,
    #[serde(default, rename = "antiTriggers")]
    pub anti_triggers: Vec<String>,
    pub skills: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DomainMap {
    pub version: u32,
    pub domains: Vec<DomainDefinition>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRecord {
    #[serde(rename = "dirName")]
    pub dir_name: String,
    /// Frontmatter `name`（非限定名） */
    pub name: String,
    pub description: String,
    /// SKILL.md 绝对路径 */
    #[serde(rename = "skillPath")]
    pub skill_path: String,
    #[serde(default)]
    pub frontmatter: serde_json::Value,
    /// SKILL.md 全文，供详情页预览 */
    pub content: String,
    #[serde(rename = "fileCount")]
    pub file_count: u64,
    #[serde(rename = "totalBytes")]
    pub total_bytes: u64,
    #[serde(rename = "topDirs")]
    pub top_dirs: Vec<String>,
    /// 符号链接 / junction：服务端发现时会跳过 */
    #[serde(rename = "isLink")]
    pub is_link: bool,
    pub valid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue: Option<String>,
    /// disable-model-invocation: true 时不参与模型自动发现/路由 */
    #[serde(rename = "modelInvocable")]
    pub model_invocable: bool,
    /// 归入的领域（null = 全局） */
    pub domain: Option<String>,
    /// 分配依据：map / frontmatter / null */
    #[serde(rename = "domainSource")]
    pub domain_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AdminStats {
    pub total: usize,
    pub valid: usize,
    pub linked: usize,
    pub eligible: usize,
    pub global: usize,
    /// 标记 disable-model-invocation，仅用户手动触发 */
    #[serde(rename = "userCommand")]
    pub user_command: usize,
    #[serde(rename = "domainCount")]
    pub domain_count: usize,
    #[serde(rename = "byDomain")]
    pub by_domain: BTreeMap<String, usize>,
    #[serde(rename = "flatCatalogBytes")]
    pub flat_catalog_bytes: usize,
    #[serde(rename = "routedCatalogBytes")]
    pub routed_catalog_bytes: usize,
    #[serde(rename = "savedPercent")]
    pub saved_percent: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminConfig {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    #[serde(rename = "mapPath")]
    pub map_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminState {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    #[serde(rename = "mapPath")]
    pub map_path: String,
    pub skills: Vec<SkillRecord>,
    pub version: u32,
    pub domains: Vec<DomainDefinition>,
    pub stats: AdminStats,
    pub warnings: Vec<String>,
    #[serde(rename = "serverTime")]
    pub server_time: String,
}

/// 校验结果（对标 ValidationResult）
#[derive(Debug, Clone, Serialize)]
pub struct ValidationResult {
    /// 校验通过且可安全写入的规范化映射 */
    pub map: DomainMap,
    /// 阻塞性错误：非空时不得写入 */
    pub errors: Vec<String>,
    /// 非阻塞提示，值得在 UI 展示 */
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileEntry {
    /// 相对技能目录的 POSIX 风格路径 */
    pub path: String,
    pub name: String,
    /// 所在顶级子目录，根目录下文件为 "" */
    pub group: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileContent {
    pub path: String,
    pub size: u64,
    /// UTF-8 文本；二进制或超限时为 null */
    pub content: Option<String>,
    pub binary: bool,
    pub oversized: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminPersistedPaths {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    #[serde(rename = "mapPath")]
    pub map_path: String,
}

/* ---------- 控制台 IPC 请求 payload ---------- */

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillConsoleStateRequest {
    #[serde(rename = "skillsDir")]
    pub skills_dir: Option<String>,
    #[serde(rename = "mapPath")]
    pub map_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillConsoleConfigRequest {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    #[serde(rename = "mapPath")]
    pub map_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SkillConsoleDomainsRequest {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    #[serde(rename = "mapPath")]
    pub map_path: String,
    pub version: u32,
    pub domains: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillConsoleFilesRequest {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    pub dir: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillConsoleFileRequest {
    #[serde(rename = "skillsDir")]
    pub skills_dir: String,
    #[serde(rename = "dirName")]
    pub dir_name: String,
    pub path: String,
}

/// skill-console-config / skill-console-domains 响应（ok + backupPath + state，或 error）
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SkillConsoleSaveResponse {
    pub ok: bool,
    #[serde(rename = "backupPath", default, skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<AdminState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
}

/// skill-console-files 响应（dir + files，或 error）
#[derive(Debug, Clone, Serialize)]
pub struct SkillConsoleFilesResponse {
    pub dir: String,
    pub files: Vec<SkillFileEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}