; Uninstalling takes Marrow's hook and status line out of Claude's settings; an update leaves them.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\Marrow.exe" --remove-hook'
  ${endIf}
!macroend
