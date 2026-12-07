@echo off
rem T-04-001 Tauri port: npm run dev = tauri dev.
rem beforeDevCommand starts vite dev server, then compiles and runs the Rust shell.
rem Long-lived process; for automated smoke use npm run bundle or the debug
rem binary --devtools-scan-once (headless self-check).
rem MSVC link temp files (lnk{GUID}.tmp) in system TEMP are intermittently
rem blocked by AV (LNK1104, seen in SSM): redirect to repo-local tmp/cargo.
set "TMP=%~dp0..\tmp\cargo"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%"
cd /d "%~dp0.."
call npx tauri dev %*
