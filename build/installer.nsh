; Chromium sandbox cannot initialize on this machine; main.js's appendSwitch
; runs too late. Recreate shortcuts with --no-sandbox so the app launches.
!macro customInstall
  ${ifNot} ${isNoDesktopShortcut}
    Delete "$DESKTOP\sharoDevTools.lnk"
    CreateShortCut "$DESKTOP\sharoDevTools.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--no-sandbox" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "sharoDevTools"
  ${endIf}
  Delete "$SMPROGRAMS\sharoDevTools.lnk"
  CreateShortCut "$SMPROGRAMS\sharoDevTools.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--no-sandbox" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "sharoDevTools"
  ; covers direct exe launch from Explorer in fresh login sessions
  WriteRegExpandStr HKCU "Environment" "ELECTRON_DISABLE_SANDBOX" "1"
  SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro customUnInstall
  Delete "$DESKTOP\sharoDevTools.lnk"
  Delete "$SMPROGRAMS\sharoDevTools.lnk"
!macroend
