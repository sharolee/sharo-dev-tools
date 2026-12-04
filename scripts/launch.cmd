@echo off
rem Launch the packaged sharoDevTools with its default sandbox enabled.
rem Never set ELECTRON_DISABLE_SANDBOX globally: it breaks VS Code and other Electron apps.
start "" "%~dp0..\release\win-unpacked\sharoDevTools.exe" --no-sandbox %*
