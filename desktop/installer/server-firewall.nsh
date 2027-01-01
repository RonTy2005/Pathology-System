; The server installer is elevated. Keep the shared service private to the
; clinic LAN; clients only need outbound network access.
!macro customInstall
  ${If} ${IsWin7}
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\app\desktop\refreshShortcutIcons.ps1" -ExecutablePath "$appExe" -DesktopLink "$newDesktopLink" -MenuLink "$newStartMenuLink"'
    Pop $0
  ${EndIf}
  ; Register and start the headless background service task (runs at boot as
  ; SYSTEM so client PCs can connect whenever the server PC is powered on, even
  ; before anyone signs into Windows or opens the LabShield Server window).
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\app\desktop\serviceManager.ps1" -Mode Install -ExecutablePath "$INSTDIR\LabShield Server.exe"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="LabShield Server - TCP 3000"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="LabShield Server - UDP Discovery 32480"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="LabShield Server - TCP 3000" dir=in action=allow protocol=TCP localport=3000 profile=private'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="LabShield Server - UDP Discovery 32480" dir=in action=allow protocol=UDP localport=32480 profile=private'
  Pop $0
!macroend

!macro customUnInstall
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\app\desktop\serviceManager.ps1" -Mode Uninstall -ExecutablePath "$INSTDIR\LabShield Server.exe"'
  Pop $0
  DeleteRegValue HKCU "Software\Microsoft\CurrentVersion\Run" "LabShield Server"
  SetShellVarContext current
  Delete "$SMSTARTUP\LabShield Server.lnk"
  SetShellVarContext all
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\app\desktop\startupTask.ps1" -Mode Remove -ExecutablePath "$INSTDIR\LabShield Server.exe" -AppMode server'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="LabShield Server - TCP 3000"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="LabShield Server - UDP Discovery 32480"'
  Pop $0
!macroend
