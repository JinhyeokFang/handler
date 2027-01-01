Unicode true
ManifestDPIAware true
RequestExecutionLevel user
!ifdef FAST
  SetCompressor zlib
!else
  SetCompressor /SOLID lzma
  SetCompressorDictSize 64
!endif

!include "MUI2.nsh"
!include "LogicLib.nsh"

Name "Handler"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Handler"
BrandingText "Handler ${VERSION}"
VIProductVersion "${NUMBERS}"
VIAddVersionKey "ProductName" "Handler"
VIAddVersionKey "FileDescription" "Handler"
VIAddVersionKey "CompanyName" "Handler contributors"
VIAddVersionKey "LegalCopyright" "Apache-2.0"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION StartHandler

!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Korean"

LangString SetupFailed ${LANG_ENGLISH} "Handler could not finish installing."
LangString SetupFailed ${LANG_KOREAN} "Handler 를 끝까지 설치하지 못했습니다."

!macro RunSetup ARGS
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
  nsExec::ExecToLog '"$INSTDIR\versions\${NAME}\Handler.exe" "$INSTDIR\versions\${NAME}\resources\app\dist\setup.js" ${ARGS}'
  Pop $0
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t n)'
!macroend

Section
  ${IfNot} ${FileExists} "$INSTDIR\versions\${NAME}\Handler.exe"
    RMDir /r "$INSTDIR\versions\${NAME}.copying"
    SetOutPath "$INSTDIR\versions\${NAME}.copying"
    File /r "${APP}\*.*"
    SetOutPath "$INSTDIR"
    Rename "$INSTDIR\versions\${NAME}.copying" "$INSTDIR\versions\${NAME}"
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall Handler.exe"
  !insertmacro RunSetup 'install --from "$INSTDIR\versions\${NAME}"'
  ${If} $0 != 0
    SetErrorLevel 1
    Abort "$(SetupFailed)"
  ${EndIf}
SectionEnd

Function StartHandler
  !insertmacro RunSetup "start"
FunctionEnd

Section "Uninstall"
  SetOutPath "$TEMP"
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
  nsExec::ExecToLog '"$INSTDIR\current\Handler.exe" "$INSTDIR\current\resources\app\dist\setup.js" remove'
  Pop $0
  RMDir "$INSTDIR\current"
  RMDir /r "$INSTDIR\versions"
  Delete "$INSTDIR\Uninstall Handler.exe"
  RMDir "$INSTDIR"
SectionEnd
