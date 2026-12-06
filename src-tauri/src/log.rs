//! log.rs — 运行期日志（对标 logger.ts）。
//! Windows 打包版 exe 无控制台输出，崩溃与 IPC 失败只能靠这些日志诊断（沿用 SSM 的做法）。
//! 日志写盘失败退化到 stderr，绝不让日志本身拖垮主流程。

use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::sync::OnceLock;

static LOG_FILE: OnceLock<Mutex<Option<std::fs::File>>> = OnceLock::new();

/// 初始化日志（dataDir/devtools/main.log）；失败时保持 None，后续降级到 stderr。
pub fn init_logger(base_dir: &Path) {
    if let Err(error) = std::fs::create_dir_all(base_dir) {
        eprintln!("[logger] mkdir {} failed: {error}", base_dir.display());
        return;
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(base_dir.join("main.log"));
    let _ = LOG_FILE.set(Mutex::new(match file {
        Ok(file) => Some(file),
        Err(error) => {
            eprintln!("[logger] open main.log failed: {error}");
            None
        }
    }));
}

pub fn append_log(level: &str, message: &str) {
    let line = format!(
        "[{}] [{}] {}\n",
        chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
        level,
        message
    );
    if let Some(slot) = LOG_FILE.get() {
        if let Ok(mut guard) = slot.lock() {
            if let Some(file) = guard.as_mut() {
                if file.write_all(line.as_bytes()).is_ok() {
                    return;
                }
            }
        }
    }
    eprint!("{line}");
}