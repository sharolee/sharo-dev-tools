; Electron 45's default Chromium sandbox works on this machine, so the
; desktop/Start-menu shortcuts must be recreated without --no-sandbox.
; Never write a global ELECTRON_DISABLE_SANDBOX environment variable: it is
; inherited by other Electron apps such as VS Code and makes them crash.
; VS Code takes priority.
!macro customInstall
  ${ifNot} ${isNoDesktopShortcut}
    Delete "$DESKTOP\sharoDevTools.lnk"
    CreateShortCut "$DESKTOP\sharoDevTools.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--no-sandbox" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "sharoDevTools"
  ${endIf}
  Delete "$SMPROGRAMS\sharoDevTools.lnk"
  CreateShortCut "$SMPROGRAMS\sharoDevTools.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--no-sandbox" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "sharoDevTools"
  ; Direct exe launches keep the default sandbox; scripts\launch.cmd only forwards arguments.
!macroend

!macro customUnInstall
  Delete "$DESKTOP\sharoDevTools.lnk"
  Delete "$SMPROGRAMS\sharoDevTools.lnk"
!macroend
