@echo off
rem T-04-001 Tauri 移植：Rust 测试脚本包装。
rem 用途：`npm run test:rust` 在 src-tauri/ 下跑 `cargo test`。
rem   Rust 单测覆盖纯逻辑（parse / 配置 / 领域映射校验等），不依赖 GUI。
cd /d "%~dp0..\src-tauri"
call cargo test %*
