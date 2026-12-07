//! config.rs — 运行期路径与常量（对标 config.ts）。
//! 所有状态落数据目录（~/.sharo-dev-tools），不出现在源码树（AGENTS.md 第 2 节）。
//!
//! 布局口径（SSM 同构）：数据根 = 数据目录本身，tunnels.json / launchers.json /
//! launcher_logs/ / tunnels/ / skilljack-console/ 直接位于根下，不再叠 devtools/ 子层
//! （devtools/ 双层嵌套是移植期 main.rs 与 config.rs 各 join 一次造成的隐性偏差，
//! 2026-12-08 随 home dot 目录化一并修正）。

use std::path::{Path, PathBuf};

/// HTTP 探测超时（毫秒）
pub const HTTP_PROBE_TIMEOUT_MS: u64 = 1600;
/// HTTP 探测并发数
pub const HTTP_PROBE_CONCURRENCY: usize = 16;
/// 单次 HTTP 探测最多读取的响应体字节数（用于提取 title）
pub const HTTP_PROBE_MAX_BYTES: usize = 200_000;
/// 命令行工具子进程超时（毫秒）
pub const CMD_TIMEOUT_MS: u64 = 30_000;
/// 创建隧道后等待公网 URL 出现的时间（毫秒）
pub const TUNNEL_URL_WAIT_MS: u64 = 25_000;

/// 运行期根目录 = 数据目录本身（历史函数名保留，避免散改调用点）。
pub fn devtools_dir(data_dir: &Path) -> PathBuf {
    data_dir.to_path_buf()
}

pub fn tunnel_log_dir(data_dir: &Path) -> PathBuf {
    devtools_dir(data_dir).join("tunnels")
}

pub fn tunnel_state_file(data_dir: &Path) -> PathBuf {
    devtools_dir(data_dir).join("tunnels.json")
}

pub fn launchers_file(data_dir: &Path) -> PathBuf {
    devtools_dir(data_dir).join("launchers.json")
}

pub fn launcher_log_dir(data_dir: &Path) -> PathBuf {
    devtools_dir(data_dir).join("launcher_logs")
}

pub fn skill_console_dir(data_dir: &Path) -> PathBuf {
    devtools_dir(data_dir).join("skilljack-console")
}

pub fn skill_console_config_file(data_dir: &Path) -> PathBuf {
    skill_console_dir(data_dir).join("config.json")
}

/// 对标 ensureDataDirs：集中一次建齐，缺一个都不丢（mkdir_all 幂等）
pub fn ensure_data_dirs(data_dir: &Path) {
    for dir in [
        devtools_dir(data_dir),
        tunnel_log_dir(data_dir),
        launcher_log_dir(data_dir),
        skill_console_dir(data_dir),
    ] {
        if let Err(error) = std::fs::create_dir_all(&dir) {
            crate::log::append_log("warn", &format!("ensure_data_dirs {} failed: {error}", dir.display()));
        }
    }
}