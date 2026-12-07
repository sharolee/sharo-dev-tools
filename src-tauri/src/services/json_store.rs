//! json_store.rs —— JSON 状态文件读写（原子写 + 损坏降级；
//! 对标 Electron 版 src/main/services/json-store.ts，AGENTS.md 第 7 节）。

use std::fs;
use std::path::Path;

/// 读取 JSON 文件；缺失/损坏一律降级为 fallback，不让状态文件拖垮工具。
pub fn read_json<T: serde::de::DeserializeOwned>(file: &Path, fallback: T) -> T {
    match fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).unwrap_or(fallback),
        Err(_) => fallback,
    }
}

/// 原子写：tmp + rename。
pub fn write_json_atomic(file: &Path, value: &impl serde::Serialize) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let tmp = file.with_extension(format!("tmp{}", std::process::id()));
    let text = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    fs::write(&tmp, text).map_err(|error| error.to_string())?;
    fs::rename(&tmp, file).map_err(|error| {
        let _ = fs::remove_file(&tmp);
        error.to_string()
    })
}