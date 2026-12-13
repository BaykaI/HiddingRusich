Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
Name "Скрытный Русич"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Rusich"
SetCompressor zlib
Icon "${ROOT}/rusich.ico"
UninstallIcon "${ROOT}/rusich.ico"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1049 "ProductName" "Скрытный Русич"
VIAddVersionKey /LANG=1049 "FileDescription" "Установщик Скрытного Русича"
VIAddVersionKey /LANG=1049 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1049 "LegalCopyright" "Скрытный Русич"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"
Var portable
Function .onInit
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NOINTEGRATION" $1
  IfErrors +2
  StrCpy $portable "1"
  ClearErrors
  ${GetOptions} $0 "/WAITPID=" $1
  IfErrors done
  System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i r1)p.r2'
  StrCmp $2 0 done
  System::Call 'kernel32::WaitForSingleObject(p r2, i 120000)i.r3'
  System::Call 'kernel32::CloseHandle(p r2)'
  IntCmp $3 0 done
  Abort
  done:
FunctionEnd
Section
  SetShellVarContext current
  IfFileExists "$INSTDIR\no-integration" 0 +2
  StrCpy $portable "1"
  SetOutPath "$INSTDIR\app-${VERSION}"
  ClearErrors
  File /r "${ROOT}/win-x64/*"
  IfErrors error
  FileOpen $0 "$OUTDIR\rusich-package.id" w
  FileWrite $0 "PM-Dock x64"
  FileClose $0
  WriteUninstaller "$INSTDIR\uninstall.exe"
  IfErrors error
  IfFileExists "$INSTDIR\release-source.txt" sourceReady
  FileOpen $0 "$INSTDIR\release-source.txt" w
  FileWriteUTF16LE /BOM $0 "$EXEDIR"
  FileClose $0
  sourceReady:
  StrCmp $portable "1" 0 integrate
  FileOpen $0 "$INSTDIR\no-integration" w
  FileClose $0
  Goto finish
  integrate:
  CreateShortcut "$SMPROGRAMS\Скрытный Русич.lnk" "$OUTDIR\Скрытный Русич.exe" "" "$OUTDIR\Скрытный Русич.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PM-Dock" "DisplayName" "Скрытный Русич"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PM-Dock" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PM-Dock" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PM-Dock" "InstallLocation" "$INSTDIR"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/RESTART" $1
  IfErrors finish
  Exec '"$OUTDIR\Скрытный Русич.exe"'
  Goto finish
  error:
  SetErrorLevel 1
  Abort
  finish:
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  ; Only delete named payload files inside a version directory carrying our marker.
  FindFirst $0 $1 "$INSTDIR\app-*"
  loop:
    StrCmp $1 "" done
    StrCpy $3 "$INSTDIR\$1"
    IfFileExists "$3\rusich-package.id" 0 next
    !include "${REMOVE}"
    Delete "$3\rusich-package.id"
    RMDir "$3"
    next:
    FindNext $0 $1
    Goto loop
  done:
  FindClose $0
  ReadRegStr $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PM-Dock" "InstallLocation"
  StrCmp $4 "$INSTDIR" 0 keepRegistration
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PM-Dock"
  Delete "$SMPROGRAMS\Скрытный Русич.lnk"
  keepRegistration:
  Delete "$INSTDIR\no-integration"
  Delete "$INSTDIR\release-source.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
