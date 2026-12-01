; "Open in Maurf" shell verbs for folders, folder backgrounds, and drives.
; HKCU matches installer currentUser scope. %V = clicked path.
; NoWorkingDirectory keeps Explorer from overriding %V (System32 on Drive).

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInMaurf" "" "Open in Maurf"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInMaurf" "Icon" '"$INSTDIR\maurf.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInMaurf" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInMaurf\command" "" '"$INSTDIR\maurf.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInMaurf" "" "Open in Maurf"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInMaurf" "Icon" '"$INSTDIR\maurf.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInMaurf" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInMaurf\command" "" '"$INSTDIR\maurf.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInMaurf" "" "Open in Maurf"
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInMaurf" "Icon" '"$INSTDIR\maurf.exe",0'
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInMaurf" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInMaurf\command" "" '"$INSTDIR\maurf.exe" "%V"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenInMaurf"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenInMaurf"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\OpenInMaurf"
!macroend
