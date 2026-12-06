@echo off
rem T-04-001 Tauri 移植：打包脚本包装。
rem 用途：`npm run bundle` 等价于 `tauri build`（beforeBuildCommand 先跑 vite 构建，
rem   再编译 release 版 Rust 壳并产出 NSIS 安装包到 src-tauri/target/release/bundle/nsis/）。
rem 产物：src-tauri/target/release/bundle/nsis/sharoDevTools_<version>_x64-setup.exe
call npx tauri build %*
