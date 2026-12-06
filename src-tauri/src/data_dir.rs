//! data_dir.rs — 运行期数据目录解析（对标 Electron 版 index.ts 的 resolveUserData + data_dir 固化思路）。
//!
//! 铁律（来自 Electron 版踩坑）：探测可写性前必须先创建目录——首次运行的打包版
//! appdata/ 不存在时若直接回退到被安全软件拦截的 %APPDATA%，Chromium 会在 JS
//! 运行前 access violation（见 basic-memory gotcha/electron-blocked-userdata-crash）。
//! Tauri 侧 WebView2 无此崩溃路径，但「先建再探」的口径保留，行为一致。

use std::path::PathBuf;

/// 显式指定数据目录的启动参数（E2E 隔离与用户自定义用；对标 SSM 的 --ssm-data-dir=）
pub const DATA_DIR_FLAG: &str = "--devtools-data-dir=";

/// Electron 版 userData 的目录名（package.json name）：数据延续读取源
const ELECTRON_LEGACY_DIR: &str = "sharo-dev-tools";
/// Tauri 版 userData 目录名（tauri.conf.json identifier）
const TAURI_USER_DIR: &str = "com.sharo.dev-tools";

/// 从 argv 取 `--devtools-data-dir=<path>`；多个取最后一个，空值视为未指定。
pub fn parse_data_dir_override<I, S>(argv: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut picked: Option<String> = None;
    for arg in argv {
        let arg = arg.as_ref();
        if let Some(value) = arg.strip_prefix(DATA_DIR_FLAG) {
            let value = value.trim();
            if !value.is_empty() {
                picked = Some(value.to_string());
            }
        }
    }
    picked.map(PathBuf::from)
}

/// 探测目录可写：不存在先创建，写探针文件再删（对标 probeWritable）。
fn probe_writable(dir: &std::path::Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-probe");
    match std::fs::write(&probe, "ok") {
        Ok(()) => {
            let _ = std::fs::remove_file(probe);
            true
        }
        Err(_) => false,
    }
}

/// 候选链：显式指定 → Electron 版 userData（数据延续）→ Tauri 版 userData → exe 同目录 appdata。
/// （Electron 版是 [userData, exe 同目录 appdata]，Tauri 侧插入 Electron 旧目录保延续。）
pub fn candidate_dirs(override_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(dir) = override_dir {
        candidates.push(dir);
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let base = PathBuf::from(appdata);
        candidates.push(base.join(ELECTRON_LEGACY_DIR));
        candidates.push(base.join(TAURI_USER_DIR));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("appdata"));
        }
    }
    candidates
}

/// 选中第一个真实可写的候选目录；全部不可写时退回第一个候选（与 Electron 一致，
/// 让上层日志/告警能暴露问题而不是静默换目录）。
pub fn resolve_data_dir(candidates: &[PathBuf]) -> PathBuf {
    for dir in candidates {
        if probe_writable(dir) {
            return dir.clone();
        }
    }
    candidates
        .first()
        .cloned()
        .unwrap_or_else(|| PathBuf::from(".devtools-data"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_flag_last_wins_and_empty_ignored() {
        let dirs = parse_data_dir_override(vec!["--devtools-data-dir=", "--devtools-data-dir=/tmp/a", "--devtools-data-dir=/tmp/b"]);
        assert_eq!(dirs, Some(PathBuf::from("/tmp/b")));
        assert_eq!(parse_data_dir_override(vec!["--other"]), None);
    }

    #[test]
    fn resolve_picks_first_writable_and_falls_back() {
        let dirs = vec![PathBuf::from("/nonexistent-root-xyz/z"), tempfile::tempdir().unwrap().path().to_path_buf()];
        let resolved = resolve_data_dir(&dirs);
        assert_eq!(resolved, dirs[1]);
        assert_eq!(resolve_data_dir(&[]), PathBuf::from(".devtools-data"));
    }
}