; HexPad v2.3.0 — Multi-Language NSIS Installer & Uninstaller Hooks
; Respects installMode ("both" -> currentUser or perMachine via SHCTX)

!macro NSIS_HOOK_POSTINSTALL
  ; Localized Explorer context menu label based on chosen installer $LANGUAGE
  StrCpy $R0 "Open with HexPad"
  StrCmp $LANGUAGE 1031 0 +2
    StrCpy $R0 "Mit HexPad öffnen"
  StrCmp $LANGUAGE 1036 0 +2
    StrCpy $R0 "Ouvrir avec HexPad"
  StrCmp $LANGUAGE 1034 0 +2
    StrCpy $R0 "Abrir con HexPad"
  StrCmp $LANGUAGE 3082 0 +2
    StrCpy $R0 "Abrir con HexPad"
  StrCmp $LANGUAGE 1040 0 +2
    StrCpy $R0 "Apri con HexPad"
  StrCmp $LANGUAGE 1045 0 +2
    StrCpy $R0 "Otwórz w HexPad"
  StrCmp $LANGUAGE 1043 0 +2
    StrCpy $R0 "Openen met HexPad"

  ; Explorer right-click "Open with HexPad" for all files
  WriteRegStr SHCTX "Software\Classes\*\shell\HexPad" "" "$R0"
  WriteRegStr SHCTX "Software\Classes\*\shell\HexPad" "Icon" "$INSTDIR\hexpad.exe,0"
  WriteRegStr SHCTX "Software\Classes\*\shell\HexPad\command" "" '"$INSTDIR\hexpad.exe" "%1"'

  ; Register HexPad as an Open-With application & ProgID
  WriteRegStr SHCTX "Software\Classes\HexPad.File" "" "HexPad Document"
  WriteRegStr SHCTX "Software\Classes\HexPad.File\DefaultIcon" "" "$INSTDIR\hexpad.exe,0"
  WriteRegStr SHCTX "Software\Classes\HexPad.File\shell\open\command" "" '"$INSTDIR\hexpad.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\Applications\hexpad.exe\shell\open\command" "" '"$INSTDIR\hexpad.exe" "%1"'

  ; Register OpenWithProgids for Core text, config & code formats
  WriteRegStr SHCTX "Software\Classes\.txt\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.md\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.json\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.yaml\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.yml\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.toml\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.xml\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.ini\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.sql\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.csv\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.log\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.js\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.ts\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.py\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.rs\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.css\OpenWithProgids" "HexPad.File" ""
  WriteRegStr SHCTX "Software\Classes\.html\OpenWithProgids" "HexPad.File" ""
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Cleanly remove bundled plugins & catalog installed by optional sections
  RMDir /r "$INSTDIR\plugins"
  RMDir /r "$INSTDIR\official-plugins"

  ; Cleanly remove context menu and OpenWith registrations on uninstall
  DeleteRegKey SHCTX "Software\Classes\*\shell\HexPad"
  DeleteRegKey SHCTX "Software\Classes\HexPad.File"
  DeleteRegKey SHCTX "Software\Classes\Applications\hexpad.exe"

  DeleteRegValue SHCTX "Software\Classes\.txt\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.json\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.yaml\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.yml\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.toml\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.xml\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.ini\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.sql\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.csv\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.log\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.js\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.ts\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.py\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.rs\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.css\OpenWithProgids" "HexPad.File"
  DeleteRegValue SHCTX "Software\Classes\.html\OpenWithProgids" "HexPad.File"
!macroend
