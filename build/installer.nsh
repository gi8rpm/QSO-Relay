; A running program keeps its .exe locked, so opening it for writing shows whether it is in use.
; This replaces the stock check, which runs PowerShell.
!macro qsoRelayInUse _RET
  StrCpy ${_RET} 0
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ClearErrors
    FileOpen $R8 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    ${if} ${Errors}
      StrCpy ${_RET} 1
      ClearErrors
    ${else}
      FileClose $R8
    ${endIf}
  ${endIf}
!macroend

!macro customCheckAppRunning
  !insertmacro qsoRelayInUse $R9
  ; An update starts while the program is still closing, so give it a few seconds to finish by itself.
  ${if} ${Silent}
    StrCpy $R6 0
    ${while} $R9 == 1
      IntOp $R6 $R6 + 1
      ${if} $R6 > 20
        ${break}
      ${endIf}
      Sleep 500
      !insertmacro qsoRelayInUse $R9
    ${endWhile}
  ${endIf}
  ${if} $R9 == 1
    ${ifNot} ${Silent}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDOK +2
      Quit
    ${endIf}
    DetailPrint "$(appClosing)"
    nsExec::Exec `"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"`
    Pop $R7
    Sleep 2000
    !insertmacro qsoRelayInUse $R9
    ${if} $R9 == 1
      nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
      Pop $R7
      Sleep 1500
      !insertmacro qsoRelayInUse $R9
      ${if} $R9 == 1
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDOK
        Quit
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

; "Start when I sign in" is stored by the app, so take it away with the app.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.qsorelay.app"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.QSO Relay"
  ${endIf}
!macroend

; The template keeps a full copy of the installer for automatic updates, which this app does not use.
!macro customInstall
  ${if} $installMode == "all"
    SetShellVarContext current
  ${endIf}
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\qso-relay-updater"
  ${if} $installMode == "all"
    SetShellVarContext all
  ${endIf}
!macroend
