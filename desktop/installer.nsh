; Lists OpenPlan3D under "Abrir com" for .json files without taking .json over: other
; programs (Bloco de Notas, VS Code) keep opening them by default. .dwg and .dxf are
; associated by electron-builder (fileAssociations in package.json).

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\OpenPlan3D.json" "" "Projeto OpenPlan3D"
  WriteRegStr SHELL_CONTEXT "Software\Classes\OpenPlan3D.json\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\OpenPlan3D.json\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.json\OpenWithProgids" "OpenPlan3D.json"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".json" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".dwg" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".dxf" ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.json\OpenWithProgids" "OpenPlan3D.json"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\OpenPlan3D.json"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
