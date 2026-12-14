; Extra NSIS steps for the ViewCraft installer (electron-builder includes this file).

!macro customUnInstall
  ; "Start ViewCraft when I sign in to Windows" (Electron writes it under the app's AppUserModelId).
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.majorhavoc257.viewcraft"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ViewCraft"
!macroend
