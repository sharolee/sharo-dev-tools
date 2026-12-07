//! data_dir.rs — 运行期数据目录解析（SSM 口径：`~/.config/<name>` + 首启迁移）。
//!
//! 铁律：
//! 1. 数据目录固化为 `~/.config/sharo-dev-tools`（对齐本机 magpie / alma / SSM 的
//!    `~/.config/<name>` 惯例；`.config` 不在安全软件拦截名单，dev/安装/便携同位，
//!    升级换目录不丢数据）；不再使用 %APPDATA%（受信约束下写 Roaming 不可靠）。
//! 2. 探测可写前必须先创建目录——「先建再探」（Electron 版踩坑延续）。
//! 3. 首启迁移从旧位置复制（不移动、不覆盖）：旧 Electron 版状态在
//!    %APPDATA%/sharo-dev-tools/devtools，逐条复制目标缺失的文件/目录。

use std::path::{Path, PathBuf};

/// 显式指定数据目录的启动参数（E2E 隔离与用户自定义用；对标 SSM 的 --ssm-data-dir=）
pub const DATA_DIR_FLAG: &str = "--devtools-data-dir=";

/// `.config` 根目录名（对齐 magpie / alma / SSM 惯例）。
pub const CONFIG_DIR_NAME: &str = ".config";

/// `.config` 下自有数据目录名。
pub const DEFAULT_DATA_DIR_NAME: &str = "sharo-dev-tools";

/// 旧 Electron 版的 Roaming 目录名（状态在 <dir>/devtools 下）
const LEGACY_ELECTRON_DIR: &str = "sharo-dev-tools";
/// Tauri 初版（0.2.0 前期）曾用 identifier 作为 Roaming 目录（同为 <dir>/devtools）
const LEGACY_TAURI_DIR: &str = "com.sharo.dev-tools";

/// home 下自有数据目录绝对路径（Windows 取 %USERPROFILE%；缺失返回 None 走候选链兜底）
pub fn default_data_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .filter(|home| !home.is_empty())
        .map(|home| PathBuf::from(home).join(CONFIG_DIR_NAME).join(DEFAULT_DATA_DIR_NAME))
}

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
fn probe_writable(dir: &Path) -> bool {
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

/// 候选链：显式指定 → ~/.config/sharo-dev-tools → exe 同目录 appdata（便携形态兜底）。
pub fn candidate_dirs(override_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(dir) = override_dir {
        candidates.push(dir);
    }
    if let Some(home_dir) = default_data_dir() {
        candidates.push(home_dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("appdata"));
        }
    }
    candidates
}

/// 旧数据位置（状态根目录）：短期误用的 ~\.sharo-dev-tools、Electron/Tauri 初版
/// 的 Roaming <dir>/devtools、便携形态的 exe/appdata/devtools。
pub fn legacy_data_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
        dirs.push(PathBuf::from(home).join(".sharo-dev-tools"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        let base = PathBuf::from(appdata);
        dirs.push(base.join(LEGACY_ELECTRON_DIR).join("devtools"));
        dirs.push(base.join(LEGACY_TAURI_DIR).join("devtools"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.join("appdata").join("devtools"));
        }
    }
    dirs
}

/// 首启迁移：把 legacy 根下目标缺失的文件/目录**复制**（不移动、不覆盖）进 target。
/// 返回复制条数。目标已存在的条目一律跳过——用户在新区已有数据时旧数据绝不反超。
pub fn migrate_legacy_data(target: &Path, legacy_roots: &[PathBuf]) -> usize {
    let mut copied = 0;
    for legacy in legacy_roots {
        let entries = match std::fs::read_dir(legacy) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            // 探针文件与旧日志不迁移（main.log 归旧版本）
            if name.to_string_lossy().starts_with(".write-probe") || name == "main.log" {
                continue;
            }
            let dest = target.join(&name);
            if dest.exists() {
                continue;
            }
            let ok = if entry.path().is_dir() {
                copy_dir_recursive(&entry.path(), &dest)
            } else {
                std::fs::copy(entry.path(), &dest).is_ok()
            };
            if ok {
                copied += 1;
            }
        }
    }
    copied
}

fn copy_dir_recursive(src: &Path, dest: &Path) -> bool {
    if std::fs::create_dir_all(dest).is_err() {
        return false;
    }
    let entries = match std::fs::read_dir(src) {
        Ok(entries) => entries,
        Err(_) => return false,
    };
    let mut ok = true;
    for entry in entries.flatten() {
        let dest_child = dest.join(entry.file_name());
        if entry.path().is_dir() {
            ok &= copy_dir_recursive(&entry.path(), &dest_child);
        } else if let Err(_) = std::fs::copy(entry.path(), &dest_child) {
            ok = false;
        }
    }
    ok
}

/// 选中第一个真实可写的候选目录；全部不可写时退回第一个候选（让上层日志暴露问题）。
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
        let dirs = parse_data_dir_override(vec![
            "--devtools-data-dir=",
            "--devtools-data-dir=/tmp/a",
            "--devtools-data-dir=/tmp/b",
        ]);
        assert_eq!(dirs, Some(PathBuf::from("/tmp/b")));
        assert_eq!(parse_data_dir_override(vec!["--other"]), None);
    }

    #[test]
    fn resolve_picks_first_writable_and_falls_back() {
        let dirs = vec![
            PathBuf::from("/nonexistent-root-xyz/z"),
            tempfile::tempdir().unwrap().path().to_path_buf(),
        ];
        let resolved = resolve_data_dir(&dirs);
        assert_eq!(resolved, dirs[1]);
        assert_eq!(resolve_data_dir(&[]), PathBuf::from(".devtools-data"));
    }

    #[test]
    fn migrate_copies_missing_only_and_skips_logs() {
        let legacy = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        std::fs::write(legacy.path().join("tunnels.json"), "{}").unwrap();
        std::fs::create_dir_all(legacy.path().join("tunnels")).unwrap();
        std::fs::write(legacy.path().join("tunnels").join("a.log"), "x").unwrap();
        std::fs::write(legacy.path().join("main.log"), "old").unwrap();
        std::fs::write(legacy.path().join(".write-probe"), "p").unwrap();

        let copied = migrate_legacy_data(target.path(), &[legacy.path().to_path_buf()]);
        // tunnels.json + tunnels/ 复制；main.log 与 .write-probe 跳过
        assert_eq!(copied, 2);
        assert!(target.path().join("tunnels.json").exists());
        assert!(target.path().join("tunnels").join("a.log").exists());
        assert!(!target.path().join("main.log").exists());
        assert!(!target.path().join(".write-probe").exists());

        // 二次迁移零复制（不覆盖既有）
        let again = migrate_legacy_data(target.path(), &[legacy.path().to_path_buf()]);
        assert_eq!(again, 0);
    }

    #[test]
    fn migrate_never_overwrites_existing_target_file() {
        let legacy = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        std::fs::write(legacy.path().join("launchers.json"), "old-data").unwrap();
        std::fs::write(target.path().join("launchers.json"), "new-data").unwrap();
        let copied = migrate_legacy_data(target.path(), &[legacy.path().to_path_buf()]);
        assert_eq!(copied, 0);
        let content = std::fs::read_to_string(target.path().join("launchers.json")).unwrap();
        assert_eq!(content, "new-data");
    }

    #[test]
    fn candidate_chain_prefers_config_dir() {
        // 无 override 时首位候选即 ~/.config/<name>
        let dirs = candidate_dirs(None);
        assert!(dirs.len() >= 2);
        assert_eq!(dirs[0], default_data_dir().unwrap());
        // 有 override 时其为首位，.config 退居次位
        let ov = candidate_dirs(Some(PathBuf::from("D:/explicit")));
        assert_eq!(ov[0], PathBuf::from("D:/explicit"));
        assert_eq!(ov[1], default_data_dir().unwrap());
    }
}