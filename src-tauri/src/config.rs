//! config.rs — 运行期路径与常量（对标 config.ts）。
//! 所有状态落 dataDir/devtools/，不出现在源码树（AGENTS.md 第 2 节）。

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

/// data_dir() 下 devtools/ 运行期根目录（Electron 版 userData/devtools 同位延续）
pub fn devtools_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("devtools")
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