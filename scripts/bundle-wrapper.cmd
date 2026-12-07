@echo off
rem T-04-001 Tauri port: npm run bundle = tauri build.
rem beforeBuildCommand runs the vite build, then compiles the release Rust shell
rem and produces the NSIS installer at:
rem src-tauri/target/release/bundle/nsis/sharoDevTools_<version>_x64-setup.exe
rem Note: Tauri bundle targets support only nsis/msi (no Electron portable target).
set "TMP=%~dp0..\tmp\cargo"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%"
cd /d "%~dp0.."
call npx tauri build %*
