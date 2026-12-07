@echo off
rem T-04-001 Tauri port: npm run test:rust = cargo test in src-tauri.
set "TMP=%~dp0..\tmp\cargo"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%"
cd /d "%~dp0..\src-tauri"
call cargo test %*
