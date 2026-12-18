; BRINGAS RENDER v2.0.0 — installer NSIS manual.
; Kenapa manual: electron-builder butuh wine untuk tahap uninstaller,
; dan wine tidak bisa jalan di VM build (seccomp "Bad system call").
; Script ini dikompilasi pakai makensis Linux native dari cache
; electron-builder, hasilnya installer Windows biasa: per-user,
; tanpa admin, shortcut desktop + start menu, uninstaller resmi.
; Semua sudah termasuk di dalam: Electron + ffmpeg + ffprobe.

Unicode True
RequestExecutionLevel user
SetCompressor zlib
BrandingText "HYDRA TEAM BRINGAS"

!define APPNAME "BRINGAS RENDER"
!define APPVERSION "2.0.0"
!define PUBLISHER "HYDRA TEAM BRINGAS"
!define EXENAME "BRINGAS RENDER.exe"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BringasRender"

Name "${APPNAME}"
OutFile "..\dist\BRINGAS-RENDER-Setup-${APPVERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"
ShowInstDetails show
ShowUnInstDetails show

VIProductVersion "2.0.0.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "ProductVersion" "${APPVERSION}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${APPVERSION}"
VIAddVersionKey "LegalCopyright" "${PUBLISHER}"

!include "MUI2.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXENAME}"
!define MUI_FINISHPAGE_RUN_TEXT "Buka ${APPNAME} sekarang"
!define MUI_WELCOMEPAGE_TITLE "Selamat datang di ${APPNAME}"
!define MUI_WELCOMEPAGE_TEXT "Installer ini akan memasang ${APPNAME} v${APPVERSION} di PC kamu.$\r$\n$\r$\nSemua sudah termasuk di dalam, termasuk ffmpeg. Tidak perlu install apa pun lagi, tidak perlu internet, tidak perlu admin.$\r$\n$\r$\nKlik Lanjut untuk mulai."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Pilih folder pemasangan ${APPNAME}. Folder bawaan sudah pas untuk kebanyakan orang."
!define MUI_FINISHPAGE_TITLE "${APPNAME} sudah terpasang"
!define MUI_FINISHPAGE_TEXT "${APPNAME} v${APPVERSION} siap dipakai. Shortcut sudah dibuat di Desktop dan Start Menu.$\r$\n$\r$\nSelamat render, bro."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "Indonesian"

Section "Install"
  ; Tutup app kalau lagi jalan biar file tidak terkunci.
  nsExec::ExecToLog 'taskkill /IM "${EXENAME}" /F'
  Sleep 500

  SetOutPath "$INSTDIR"
  File /r "..\dist\win-unpacked\*.*"

  CreateShortcut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXENAME}" "" "$INSTDIR\${EXENAME}" 0
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortcut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${EXENAME}" "" "$INSTDIR\${EXENAME}" 0
  CreateShortcut "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\Uninstall.exe" 0

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /IM "${EXENAME}" /F'
  Sleep 500

  RMDir /r "$INSTDIR"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APPNAME}"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
