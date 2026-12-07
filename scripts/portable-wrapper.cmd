@echo off
rem npm run portable - one-key portable pipeline (mirrors SSM scripts/portable-wrapper.cmd):
rem   tauri build --no-bundle -> re-sign main exe -> verify /pa -> release-portable.ps1 (zip)
rem Why --no-bundle: the bundler otherwise downloads nsis_tauri_utils.dll from GitHub
rem (flaky on this host) before producing the NSIS installer; portable zip needs only
rem the signed exe, so the NSIS step is skipped entirely (npm run bundle = NSIS).
rem Signature: re-sign after tauri build (the bundler's NSIS resource patch invalidates
rem the build-time signature; SSM saw "signed but NotSigned" at package time).
rem signtool path: electron-builder's winCodeSign cache (no Windows Kits SDK on host).
rem NOTE: keep this file ASCII-only. cmd.exe parses batch files in the ANSI codepage
rem (GBK here); UTF-8 Chinese comments corrupt following lines. CRLF required.
set "TMP=%~dp0..\tmp\cargo"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%"
set "ST=C:\Users\Administrator\AppData\Local\electron-builder\Cache\winCodeSign-2.6.0\winCodeSign-2.6.0-5puky\windows-10\x64\signtool.exe"
set "EXE=%~dp0..\src-tauri\target\release\sharoDevTools.exe"

cd /d "%~dp0.."
call npx tauri build --no-bundle %*
if errorlevel 1 (echo [portable] tauri build failed & exit /b 1)
if not exist "%EXE%" (echo [portable] missing %EXE% & exit /b 1)

"%ST%" sign /sha1 AAB01A6BBB5B4CDED4B5EFA33CF6C5D03FDE5AD3 /s My /fd sha256 /d sharoDevTools "%EXE%"
if errorlevel 1 (echo [portable] re-sign failed & exit /b 1)
"%ST%" verify /pa /q "%EXE%"
if errorlevel 1 (echo [portable] signature verify failed & exit /b 1)
echo [portable] main exe re-signed, verify /pa OK

pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\tools\release-portable.ps1"
