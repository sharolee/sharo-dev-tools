//! services/ —— 主进程业务逻辑分区（对标 Electron 版 src/main/services/）。
//! 只依赖共享契约与系统调用，不依赖 Tauri；commands.rs 负责 IPC 适配。

pub mod cloudflared;
pub mod json_store;
pub mod skill_console;