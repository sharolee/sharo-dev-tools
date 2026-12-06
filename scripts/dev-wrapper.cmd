@echo off
rem T-04-001 Tauri 移植：dev 脚本包装。
rem 用途：`npm run dev` 等价于 `tauri dev`（beforeDevCommand 起 vite，再编译并运行 Rust 壳）。
rem 说明：tauri dev 是长驻进程，属交互式命令；自动化冒烟验证请改走
rem   `npm run bundle`（tauri build，可正常退出）或 debug 版 --devtools-scan-once（无头自检），
rem   避免长驻进程占用会话（参见 tmp/ 构建日志）。
call npx tauri dev %*
