; The installer's progress window runs on a thread of its plug-in's, SpiderBanner. NSIS closes the window and unloads the plug-in
; without waiting for that thread, which can still be at work or asleep: whatever it did next crashed the installer, with Daylens
; already installed and open. So the window is closed here first, and its thread woken and waited for while the plug-in is there.
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Var bannerThread
    Var bannerThreadId
    ; Called before NSIS closes the progress window: until then its thread can't end.
    Function .onGUIEnd
      ${if} $bannerThread != ""
        SpiderBanner::Destroy
        ${For} $R8 1 50
          System::Call 'user32::PostThreadMessageW(i $bannerThreadId, i 0, p 0, p 0)'
          System::Call 'kernel32::WaitForSingleObject(p $bannerThread, i 100) i .R9'
          ${if} $R9 != 258 ; WAIT_TIMEOUT
            ${ExitFor}
          ${endIf}
        ${Next}
      ${endIf}
    FunctionEnd
  !endif
!macroend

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
  ${ifNot} ${Silent}
    ; The installer's own page is a dialog in there too, without the progress window's label.
    FindWindow $R8 "#32770" "" $HWNDPARENT
    GetDlgItem $R9 $R8 1000
    ${if} $R9 == 0
      FindWindow $R8 "#32770" "" $HWNDPARENT $R8
    ${endIf}
    System::Call 'user32::GetWindowThreadProcessId(p $R8, p 0) i .s'
    Pop $bannerThreadId
    System::Call 'kernel32::OpenThread(i 0x100000, i 0, i $bannerThreadId) p .s' ; SYNCHRONIZE
    Pop $bannerThread
  ${endIf}

  ReadRegStr $R9 HKCU "Software\${APP_ID}" "Startup"
  ${if} $R9 != ""
    ; Not the entry set aside: one from V1 names V1's folder, and this may be another.
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}" '"$appExe" --at-login'
    DeleteRegKey HKCU "Software\${APP_ID}"
  ${endIf}
!macroend
