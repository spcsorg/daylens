; Electron names Daylens's startup entry by its app ID, and Windows keeps listing an uninstalled app until the entry goes.
; An update runs this uninstaller too, and must keep it. Uninstalling keeps the record, so installing again skips the
; onboarding that adds the entry: it is set aside here and put back then. One turned off in Settings isn't there to set aside,
; and one turned off in Windows stays off, by the StartupApproved value left in place.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $R9 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${if} $R9 != ""
      WriteRegStr HKCU "Software\${APP_ID}" "Startup" $R9
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${endIf}
  ${endIf}
!macroend

!macro customInstall
  ReadRegStr $R9 HKCU "Software\${APP_ID}" "Startup"
  ${if} $R9 != ""
    ; Not the entry set aside: one from V1 names V1's folder, and this may be another.
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}" '"$appExe" --at-login'
    DeleteRegKey HKCU "Software\${APP_ID}"
  ${endIf}
!macroend
