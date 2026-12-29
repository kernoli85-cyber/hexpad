Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName

; HexPad v2.6.1: Clean crash heartbeat & write clean.exit marker so next start never triggers false Safe Mode
!macro HexPadCleanCrashSentinel
  Push $R8
  SetShellVarContext current
  IfFileExists "$APPDATA\HexPad\*.*" 0 +5
    Delete "$APPDATA\HexPad\heartbeat"
    FileOpen $R8 "$APPDATA\HexPad\clean.exit" w
    FileWrite $R8 "1"
    FileClose $R8
  IfFileExists "$INSTDIR\HexPad-Data\*.*" 0 +5
    Delete "$INSTDIR\HexPad-Data\heartbeat"
    FileOpen $R8 "$INSTDIR\HexPad-Data\clean.exit" w
    FileWrite $R8 "1"
    FileClose $R8
  !if "${INSTALLMODE}" == "both"
    ${If} $MultiUser.InstallMode == "AllUsers"
      SetShellVarContext all
    ${EndIf}
  !else if "${INSTALLMODE}" == "perMachine"
    SetShellVarContext all
  !endif
  Pop $R8
!macroend

; HexPad v2.6.1: Graceful WM_CLOSE first (up to 3s), then fallback KillProcess, then clean crash sentinel
!macro HexPadCloseRunningApp executableName productName
  !define HpCloseID ${__LINE__}
  nsis_tauri_utils::StrReplace "$(appRunning)" "\{{product_name}}" "${productName}"
  Pop $R1
  nsis_tauri_utils::StrReplace "$(appRunningOkKill)" "\{{product_name}}" "${productName}"
  Pop $R2
  nsis_tauri_utils::StrReplace "$(failedToKillApp)" "\{{product_name}}" "${productName}"
  Pop $R3
  !if "${INSTALLMODE}" == "currentUser"
    nsis_tauri_utils::FindProcessCurrentUser "${executableName}"
  !else
    nsis_tauri_utils::FindProcess "${executableName}"
  !endif
  Pop $R0
  ${If} $R0 = 0
    IfSilent hp_close_${HpCloseID} 0
    ${IfThen} $PassiveMode != 1 ${|} MessageBox MB_OKCANCEL $R2 IDOK hp_close_${HpCloseID} IDCANCEL hp_cancel_${HpCloseID} ${|}
    hp_close_${HpCloseID}:
      ; Step 1: Graceful close via WM_CLOSE (taskkill without /F)
      nsExec::ExecToStack 'taskkill /IM "${executableName}"'
      Pop $R4
      Pop $R5
      StrCpy $R6 0
      hp_wait_${HpCloseID}:
        Sleep 250
        !if "${INSTALLMODE}" == "currentUser"
          nsis_tauri_utils::FindProcessCurrentUser "${executableName}"
        !else
          nsis_tauri_utils::FindProcess "${executableName}"
        !endif
        Pop $R0
        ${If} $R0 <> 0
          Goto hp_sentinel_${HpCloseID}
        ${EndIf}
        IntOp $R6 $R6 + 1
        IntCmp $R6 12 hp_force_${HpCloseID} hp_wait_${HpCloseID} hp_force_${HpCloseID}
      ; Step 2: Fallback force-kill only if still running after 3s
      hp_force_${HpCloseID}:
        !if "${INSTALLMODE}" == "currentUser"
          nsis_tauri_utils::KillProcessCurrentUser "${executableName}"
        !else
          nsis_tauri_utils::KillProcess "${executableName}"
        !endif
        Pop $R0
        Sleep 500
        ${If} $R0 = 0
        ${OrIf} $R0 = 2
          Goto hp_sentinel_${HpCloseID}
        ${Else}
          IfSilent hp_silent_${HpCloseID} hp_ui_${HpCloseID}
          hp_silent_${HpCloseID}:
            System::Call 'kernel32::AttachConsole(i -1)i.r0'
            ${If} $0 <> 0
              System::Call 'kernel32::GetStdHandle(i -11)i.r0'
              System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)'
              FileWrite $0 "$R1$\n"
            ${EndIf}
            Abort
          hp_ui_${HpCloseID}:
            Abort $R3
        ${EndIf}
      hp_sentinel_${HpCloseID}:
        !insertmacro HexPadCleanCrashSentinel
        Goto hp_done_${HpCloseID}
    hp_cancel_${HpCloseID}:
      Abort $R1
  ${EndIf}
  hp_done_${HpCloseID}:
    !undef HpCloseID
!macroend

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages, must be ordered as they appear
; 1. Welcome Page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 2b. HexPad v2.7.0: Installed vs. Portable
Var HexPadPortable
Var HexPadModeInstalledRadio
Var HexPadModePortableRadio
Var HexPadSavedInstDir
Page custom PageHexPadMode PageLeaveHexPadMode

Function PageHexPadMode
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  ${IfThen} $UpdateMode = 1 ${|} Abort ${|}
  !insertmacro MUI_HEADER_TEXT "$(HexPadMode0)" "$(HexPadMode1)"
  nsDialogs::Create 1018
  Pop $0
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}
  ${NSD_CreateRadioButton} 10u 20u -10u 30u "$(HexPadMode2)"
  Pop $HexPadModeInstalledRadio
  Push $HexPadModeInstalledRadio
  Call HexPadRadioMultilineTop
  ${NSD_CreateRadioButton} 10u 56u -10u 30u "$(HexPadMode3)"
  Pop $HexPadModePortableRadio
  Push $HexPadModePortableRadio
  Call HexPadRadioMultilineTop
  ${If} $HexPadPortable = 1
    ${NSD_Check} $HexPadModePortableRadio
  ${Else}
    ${NSD_Check} $HexPadModeInstalledRadio
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function PageLeaveHexPadMode
  ${NSD_GetState} $HexPadModePortableRadio $0
  ${If} $0 == ${BST_CHECKED}
    ${If} $HexPadPortable <> 1
      StrCpy $HexPadSavedInstDir $INSTDIR
      StrCpy $INSTDIR "$PROFILE\HexPad-Portable"
    ${EndIf}
    StrCpy $HexPadPortable 1
  ${Else}
    ${If} $HexPadPortable = 1
    ${AndIf} $HexPadSavedInstDir != ""
      StrCpy $INSTDIR $HexPadSavedInstDir
    ${EndIf}
    StrCpy $HexPadPortable 0
  ${EndIf}
FunctionEnd

Function SkipIfPassiveOrPortable
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  ${IfThen} $HexPadPortable = 1 ${|} Abort ${|}
FunctionEnd

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassiveOrPortable
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall
; v2.6.3: make the radio button on top of the stack multi-line + top aligned.
; Input: control handle on stack. Clobbers $4.
Function HexPadRadioMultilineTop
  Exch $4 ; $4 = hwnd
  Push $5
  System::Call 'user32::GetWindowLongW(p r4, i -16) i .r5'
  ; clear BS_VCENTER/BS_BOTTOM (0x0C00), set BS_MULTILINE (0x2000) | BS_TOP (0x0400)
  IntOp $5 $5 & 0xFFFFF3FF
  IntOp $5 $5 | 0x2400
  System::Call 'user32::SetWindowLongW(p r4, i -16, i r5)'
  ; SWP_NOSIZE|SWP_NOMOVE|SWP_NOZORDER|SWP_FRAMECHANGED = 0x37
  System::Call 'user32::SetWindowPos(p r4, p 0, i 0, i 0, i 0, i 0, i 0x37)'
  Pop $5
  Pop $4
FunctionEnd

Function PageReinstall
  ${IfThen} $HexPadPortable = 1 ${|} Abort ${|}
  ; Uninstall previous WiX installation if exists.
  ;
  ; A WiX installer stores the installation info in registry
  ; using a UUID and so we have to loop through all keys under
  ; `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`
  ; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
  ;
  ; This has a potential issue that there maybe another installation that matches
  ; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
  ; however, this should be fine since the user will have to confirm the uninstallation
  ; and they can chose to abort it if doesn't make sense.
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $WixMode 1
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    Goto compare_version
  wix_loop_done:

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$R0$R1" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0
  ; Reinstalling the same version
  ${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading — HexPad v2.6.1 defaults to In-Place Update (no prior uninstall)
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    ${If} $LANGUAGE = 1031
      StrCpy $R2 "Bestehende Installation direkt aktualisieren (empfohlen — Einstellungen & offene Tabs bleiben erhalten)"
    ${Else}
      StrCpy $R2 "Update existing installation in-place (recommended — keeps settings, tabs & custom plugins)"
    ${EndIf}
    StrCpy $R3 "$(uninstallBeforeInstalling)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ; Downgrading
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ${Else}
    Abort
  ${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the begining
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $R4
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 28u $R1
    Pop $R1

    ; v2.6.3: the first option text wraps onto several lines — give both radios
    ; enough height and top-align multi-line text (BS_MULTILINE | BS_TOP) so it is
    ; no longer vertically centred and clipped.
    ${NSD_CreateRadioButton} 30u 32u -30u 34u $R2
    Pop $R2
    Push $R2
    Call HexPadRadioMultilineTop
    ${NSD_OnClick} $R2 PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 22u $R3
    Pop $R3
    Push $R3
    Call HexPadRadioMultilineTop
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
    !endif
    ${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    ${If} $ReinstallPageCheck <> 2
      SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $R3 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $R2
    nsDialogs::Show
  ${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  ${NSD_GetState} $R2 $R1
  ${If} $R1 == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd
Function PageLeaveReinstall
  ${NSD_GetState} $R2 $R1

  ; If migrating from Wix, always uninstall
  ${If} $WixMode = 1
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; $R0 holds whether same(0)/upgrading(1)/downgrading(-1) version
  ; $R1 holds the radio buttons state:
  ;   1 => first choice was selected
  ;   0 => second choice was selected
  ${If} $R0 = 0 ; Same version, proceed with in-place update/repair
    ${If} $R1 = 1              ; User chose to update/reinstall in-place
      StrCpy $UpdateMode 1
      Goto reinst_done
    ${Else}                    ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $R0 = 1 ; Upgrading — Radio 1 is In-Place Update (default)
    ${If} $R1 = 1              ; User chose In-Place Update (no uninstall)
      StrCpy $UpdateMode 1
      Goto reinst_done
    ${Else}                    ; User explicitly chose Uninstall first
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $R0 = -1 ; Downgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    HideWindow
    ClearErrors

    ${If} $WixMode = 1
      ReadRegStr $R1 HKLM "$R6" "UninstallString"
      ExecWait '$R1' $0
    ${Else}
      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $R1 "$R1 /P" ${|} ; append /P
      StrCpy $R1 "$R1 _?=$4" ; append uninstall directory
      ExecWait '$R1' $0
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $0 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $0 <> 0
    ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixMode = 1
      ${AndIf} $0 = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $0 = 1
        Abort
      ${EndIf}

      ; Other erros? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}
  reinst_done:
FunctionEnd

; 5. Choose install directory page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_DIRECTORY

; Optional Plugins Components Page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_COMPONENTS

; 6. Start menu shortcut page
Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassiveOrPortable
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

; 7. Installation page
!insertmacro MUI_PAGE_INSTFILES

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
!define MUI_FINISHPAGE_NOAUTOCLOSE
; Use show readme button in the finish page as a button create a desktop shortcut
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
; Show run app after installation.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a `Delete app data` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

LangString HexPadMode0 ${LANG_ENGLISH} "Installation type"
LangString HexPadMode1 ${LANG_ENGLISH} "Choose how HexPad should be set up."
LangString HexPadMode2 ${LANG_ENGLISH} "Installed (recommended) — Start menu entry, file associations and uninstaller."
LangString HexPadMode3 ${LANG_ENGLISH} "Portable — everything stays in one folder, no system changes."
LangString HexPadMode0 ${LANG_GERMAN} "Installationsart"
LangString HexPadMode1 ${LANG_GERMAN} "Wähle, wie HexPad eingerichtet werden soll."
LangString HexPadMode2 ${LANG_GERMAN} "Installiert (empfohlen) — Startmenü-Eintrag, Dateizuordnungen und Deinstallation."
LangString HexPadMode3 ${LANG_GERMAN} "Portabel — alles bleibt in einem Ordner, keine Systemänderungen."
LangString HexPadMode0 ${LANG_FRENCH} "Type d'installation"
LangString HexPadMode1 ${LANG_FRENCH} "Choisissez comment installer HexPad."
LangString HexPadMode2 ${LANG_FRENCH} "Installé (recommandé) — menu Démarrer, associations de fichiers et désinstallation."
LangString HexPadMode3 ${LANG_FRENCH} "Portable — tout reste dans un seul dossier, sans modification du système."
LangString HexPadMode0 ${LANG_SPANISH} "Tipo de instalación"
LangString HexPadMode1 ${LANG_SPANISH} "Elige cómo configurar HexPad."
LangString HexPadMode2 ${LANG_SPANISH} "Instalado (recomendado) — menú Inicio, asociaciones de archivos y desinstalador."
LangString HexPadMode3 ${LANG_SPANISH} "Portátil — todo queda en una carpeta, sin cambios en el sistema."
LangString HexPadMode0 ${LANG_ITALIAN} "Tipo di installazione"
LangString HexPadMode1 ${LANG_ITALIAN} "Scegli come configurare HexPad."
LangString HexPadMode2 ${LANG_ITALIAN} "Installato (consigliato) — menu Start, associazioni file e disinstallazione."
LangString HexPadMode3 ${LANG_ITALIAN} "Portatile — tutto resta in una cartella, nessuna modifica al sistema."
LangString HexPadMode0 ${LANG_POLISH} "Typ instalacji"
LangString HexPadMode1 ${LANG_POLISH} "Wybierz sposób konfiguracji HexPad."
LangString HexPadMode2 ${LANG_POLISH} "Zainstalowany (zalecane) — menu Start, skojarzenia plików i deinstalator."
LangString HexPadMode3 ${LANG_POLISH} "Przenośny — wszystko w jednym folderze, bez zmian w systemie."
LangString HexPadMode0 ${LANG_DUTCH} "Installatietype"
LangString HexPadMode1 ${LANG_DUTCH} "Kies hoe HexPad wordt ingesteld."
LangString HexPadMode2 ${LANG_DUTCH} "Geïnstalleerd (aanbevolen) — Startmenu, bestandskoppelingen en verwijderprogramma."
LangString HexPadMode3 ${LANG_DUTCH} "Draagbaar — alles blijft in één map, geen systeemwijzigingen."
LangString HexPadMode0 ${LANG_RUSSIAN} "Тип установки"
LangString HexPadMode1 ${LANG_RUSSIAN} "Выберите способ установки HexPad."
LangString HexPadMode2 ${LANG_RUSSIAN} "Установка (рекомендуется) — меню Пуск, ассоциации файлов и удаление."
LangString HexPadMode3 ${LANG_RUSSIAN} "Портативный — всё в одной папке, без изменений системы."
LangString HexPadMode0 ${LANG_SIMPCHINESE} "安装类型"
LangString HexPadMode1 ${LANG_SIMPCHINESE} "选择 HexPad 的安装方式。"
LangString HexPadMode2 ${LANG_SIMPCHINESE} "安装版（推荐）— 开始菜单、文件关联和卸载程序。"
LangString HexPadMode3 ${LANG_SIMPCHINESE} "便携版 — 所有内容保存在一个文件夹中，不修改系统。"
LangString HexPadMode0 ${LANG_JAPANESE} "インストールの種類"
LangString HexPadMode1 ${LANG_JAPANESE} "HexPad のセットアップ方法を選択してください。"
LangString HexPadMode2 ${LANG_JAPANESE} "インストール（推奨）— スタートメニュー、ファイルの関連付け、アンインストーラー。"
LangString HexPadMode3 ${LANG_JAPANESE} "ポータブル — すべて 1 つのフォルダーに保存し、システムを変更しません。"
LangString HexPadMode0 ${LANG_PORTUGUESE} "Tipo de instalação"
LangString HexPadMode1 ${LANG_PORTUGUESE} "Escolha como o HexPad será configurado."
LangString HexPadMode2 ${LANG_PORTUGUESE} "Instalado (recomendado) — menu Iniciar, associações de arquivos e desinstalador."
LangString HexPadMode3 ${LANG_PORTUGUESE} "Portátil — tudo fica em uma pasta, sem alterações no sistema."
LangString HexPadMode0 ${LANG_KOREAN} "설치 유형"
LangString HexPadMode1 ${LANG_KOREAN} "HexPad 설치 방식을 선택하세요."
LangString HexPadMode2 ${LANG_KOREAN} "설치형(권장) — 시작 메뉴, 파일 연결 및 제거 프로그램."
LangString HexPadMode3 ${LANG_KOREAN} "포터블 — 모든 항목이 한 폴더에 저장되며 시스템을 변경하지 않습니다."
LangString HexPadMode0 ${LANG_TURKISH} "Kurulum türü"
LangString HexPadMode1 ${LANG_TURKISH} "HexPad'in nasıl kurulacağını seçin."
LangString HexPadMode2 ${LANG_TURKISH} "Kurulu (önerilen) — Başlat menüsü, dosya ilişkilendirmeleri ve kaldırıcı."
LangString HexPadMode3 ${LANG_TURKISH} "Taşınabilir — her şey tek klasörde kalır, sistem değiştirilmez."

Function .onInit
  ${GetOptions} $CMDLINE "/XPORTABLE" $HexPadPortable
  ${IfNot} ${Errors}
    StrCpy $HexPadPortable 1
  ${Else}
    StrCpy $HexPadPortable 0
  ${EndIf}
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  StrCpy $HexPadSavedInstDir ""
  ${If} $INSTDIR != "${PLACEHOLDER_INSTALL_DIR}"
    StrCpy $HexPadSavedInstDir $INSTDIR
  ${EndIf}
  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif
  ${If} $HexPadPortable = 1
    ${If} $HexPadSavedInstDir == ""
      StrCpy $INSTDIR "$PROFILE\HexPad-Portable"
    ${Else}
      StrCpy $INSTDIR $HexPadSavedInstDir
    ${EndIf}
  ${EndIf}
  StrCpy $HexPadSavedInstDir ""
FunctionEnd


Section -EarlyChecks
  ; Abort silent installer if downgrades is disabled
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
    ; If downgrading
    ${If} $R0 = -1
      System::Call 'kernel32::AttachConsole(i -1)i.r0'
      ${If} $0 <> 0
        System::Call 'kernel32::GetStdHandle(i -11)i.r0'
        System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
        FileWrite $0 "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif

SectionEnd

Section -WebView2
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
SectionEnd

Section "HexPad Core (Required)" SecCore
  SectionIn RO
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  !insertmacro HexPadCloseRunningApp "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Copy main executable
  File "${MAINBINARYSRCPATH}"

  ; Copy resources

  ; Copy external binaries

  ; Create file associations
  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  ${If} $HexPadPortable <> 1
  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Register deep links

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif
  Delete "$INSTDIR\portable.flag"
  ${Else}
    CreateDirectory "$INSTDIR\HexPad-Data"
    ClearErrors
    FileOpen $0 "$INSTDIR\portable.flag" w
    ${IfNot} ${Errors}
      FileWrite $0 "HexPad Portable Mode$\n"
      FileClose $0
    ${EndIf}
  ${EndIf}

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
  ; Copy lightweight official plugin catalog metadata
  SetOutPath "$INSTDIR\official-plugins"
  File "..\..\..\..\..\official-plugins\catalog.json"
  File "..\..\..\..\..\official-plugins\catalog-i18n.json"
  SetOutPath "$INSTDIR"
SectionEnd

SectionGroup "Text && Dev Plugins" SecGrpJs
Section "Regex Lab" SecP_regex_lab
  RMDir /r "$INSTDIR\plugins\regex-lab"
  SetOutPath "$INSTDIR\plugins\regex-lab"
  File "..\..\..\..\..\official-plugins\regex-lab\manifest.json"
  File "..\..\..\..\..\official-plugins\regex-lab\plugin.js"
  File "..\..\..\..\..\official-plugins\regex-lab\i18n.json"
  File "..\..\..\..\..\official-plugins\regex-lab\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\regex-lab\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Format Converter" SecP_format_converter
  RMDir /r "$INSTDIR\plugins\format-converter"
  SetOutPath "$INSTDIR\plugins\format-converter"
  File "..\..\..\..\..\official-plugins\format-converter\manifest.json"
  File "..\..\..\..\..\official-plugins\format-converter\plugin.js"
  File "..\..\..\..\..\official-plugins\format-converter\i18n.json"
  File "..\..\..\..\..\official-plugins\format-converter\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\format-converter\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "CSV Power-Tools" SecP_csv_tools
  RMDir /r "$INSTDIR\plugins\csv-tools"
  SetOutPath "$INSTDIR\plugins\csv-tools"
  File "..\..\..\..\..\official-plugins\csv-tools\manifest.json"
  File "..\..\..\..\..\official-plugins\csv-tools\plugin.js"
  File "..\..\..\..\..\official-plugins\csv-tools\i18n.json"
  File "..\..\..\..\..\official-plugins\csv-tools\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\csv-tools\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Text Toolbox" SecP_text_toolbox
  RMDir /r "$INSTDIR\plugins\text-toolbox"
  SetOutPath "$INSTDIR\plugins\text-toolbox"
  File "..\..\..\..\..\official-plugins\text-toolbox\manifest.json"
  File "..\..\..\..\..\official-plugins\text-toolbox\plugin.js"
  File "..\..\..\..\..\official-plugins\text-toolbox\i18n.json"
  File "..\..\..\..\..\official-plugins\text-toolbox\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\text-toolbox\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Markdown Live-TOC && Diagrams" SecP_markdown_toc
  RMDir /r "$INSTDIR\plugins\markdown-toc"
  SetOutPath "$INSTDIR\plugins\markdown-toc"
  File "..\..\..\..\..\official-plugins\markdown-toc\manifest.json"
  File "..\..\..\..\..\official-plugins\markdown-toc\plugin.js"
  File "..\..\..\..\..\official-plugins\markdown-toc\i18n.json"
  File "..\..\..\..\..\official-plugins\markdown-toc\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\markdown-toc\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Hex Structure Templates" SecP_hex_templates
  RMDir /r "$INSTDIR\plugins\hex-templates"
  SetOutPath "$INSTDIR\plugins\hex-templates"
  File "..\..\..\..\..\official-plugins\hex-templates\manifest.json"
  File "..\..\..\..\..\official-plugins\hex-templates\plugin.js"
  File "..\..\..\..\..\official-plugins\hex-templates\i18n.json"
  File "..\..\..\..\..\official-plugins\hex-templates\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\hex-templates\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Hash && Encoding" SecP_hash_encoding
  RMDir /r "$INSTDIR\plugins\hash-encoding"
  SetOutPath "$INSTDIR\plugins\hash-encoding"
  File "..\..\..\..\..\official-plugins\hash-encoding\manifest.json"
  File "..\..\..\..\..\official-plugins\hash-encoding\plugin.js"
  File "..\..\..\..\..\official-plugins\hash-encoding\i18n.json"
  File "..\..\..\..\..\official-plugins\hash-encoding\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\hash-encoding\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Data Tree" SecP_data_tree
  RMDir /r "$INSTDIR\plugins\data-tree"
  SetOutPath "$INSTDIR\plugins\data-tree"
  File "..\..\..\..\..\official-plugins\data-tree\manifest.json"
  File "..\..\..\..\..\official-plugins\data-tree\plugin.js"
  File "..\..\..\..\..\official-plugins\data-tree\i18n.json"
  File "..\..\..\..\..\official-plugins\data-tree\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\data-tree\README.md"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Diff && Compare" SecP_diff_compare
  RMDir /r "$INSTDIR\plugins\diff-compare"
  SetOutPath "$INSTDIR\plugins\diff-compare"
  File "..\..\..\..\..\official-plugins\diff-compare\manifest.json"
  File "..\..\..\..\..\official-plugins\diff-compare\plugin.js"
  File "..\..\..\..\..\official-plugins\diff-compare\i18n.json"
  File "..\..\..\..\..\official-plugins\diff-compare\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\diff-compare\README.md"
  SetOutPath "$INSTDIR"
SectionEnd
SectionGroupEnd

Section "Office Studio (.xlsx / .docx)" SecP_office_studio
  RMDir /r "$INSTDIR\plugins\office-studio"
  SetOutPath "$INSTDIR\plugins\office-studio"
  File "..\..\..\..\..\official-plugins\office-studio\manifest.json"
  File "..\..\..\..\..\official-plugins\office-studio\plugin.js"
  File "..\..\..\..\..\official-plugins\office-studio\i18n.json"
  File "..\..\..\..\..\official-plugins\office-studio\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\office-studio\README.md"
  File "..\..\..\..\..\official-plugins\office-studio\hexpad-plugin-office.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "PDF Studio (.pdf)" SecP_pdf_studio
  RMDir /r "$INSTDIR\plugins\pdf-studio"
  SetOutPath "$INSTDIR\plugins\pdf-studio"
  File "..\..\..\..\..\official-plugins\pdf-studio\manifest.json"
  File "..\..\..\..\..\official-plugins\pdf-studio\plugin.js"
  File "..\..\..\..\..\official-plugins\pdf-studio\i18n.json"
  File "..\..\..\..\..\official-plugins\pdf-studio\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\pdf-studio\README.md"
  File "..\..\..\..\..\official-plugins\pdf-studio\pdf.min.mjs"
  File "..\..\..\..\..\official-plugins\pdf-studio\pdf.worker.min.mjs"
  File "..\..\..\..\..\official-plugins\pdf-studio\hexpad-plugin-pdf.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Local Offline OCR" SecP_local_ocr
  RMDir /r "$INSTDIR\plugins\local-ocr"
  SetOutPath "$INSTDIR\plugins\local-ocr"
  File "..\..\..\..\..\official-plugins\local-ocr\manifest.json"
  File "..\..\..\..\..\official-plugins\local-ocr\plugin.js"
  File "..\..\..\..\..\official-plugins\local-ocr\i18n.json"
  File "..\..\..\..\..\official-plugins\local-ocr\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\local-ocr\README.md"
  File "..\..\..\..\..\official-plugins\local-ocr\hexpad-plugin-ocr.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "SQLite Browser (.db / .sqlite)" SecP_sqlite_browser
  RMDir /r "$INSTDIR\plugins\sqlite-browser"
  SetOutPath "$INSTDIR\plugins\sqlite-browser"
  File "..\..\..\..\..\official-plugins\sqlite-browser\manifest.json"
  File "..\..\..\..\..\official-plugins\sqlite-browser\plugin.js"
  File "..\..\..\..\..\official-plugins\sqlite-browser\i18n.json"
  File "..\..\..\..\..\official-plugins\sqlite-browser\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\sqlite-browser\README.md"
  File "..\..\..\..\..\official-plugins\sqlite-browser\hexpad-plugin-sqlite.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Archive Inspector (.zip / .tar.gz)" SecP_archive_inspector
  RMDir /r "$INSTDIR\plugins\archive-inspector"
  SetOutPath "$INSTDIR\plugins\archive-inspector"
  File "..\..\..\..\..\official-plugins\archive-inspector\manifest.json"
  File "..\..\..\..\..\official-plugins\archive-inspector\plugin.js"
  File "..\..\..\..\..\official-plugins\archive-inspector\i18n.json"
  File "..\..\..\..\..\official-plugins\archive-inspector\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\archive-inspector\README.md"
  File "..\..\..\..\..\official-plugins\archive-inspector\hexpad-plugin-archive.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "HTTP / REST Scratchpad (.http)" SecP_http_scratchpad
  RMDir /r "$INSTDIR\plugins\http-scratchpad"
  SetOutPath "$INSTDIR\plugins\http-scratchpad"
  File "..\..\..\..\..\official-plugins\http-scratchpad\manifest.json"
  File "..\..\..\..\..\official-plugins\http-scratchpad\plugin.js"
  File "..\..\..\..\..\official-plugins\http-scratchpad\i18n.json"
  File "..\..\..\..\..\official-plugins\http-scratchpad\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\http-scratchpad\README.md"
  File "..\..\..\..\..\official-plugins\http-scratchpad\hexpad-plugin-http.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Text Reader" SecP_text_reader
  RMDir /r "$INSTDIR\plugins\text-reader"
  SetOutPath "$INSTDIR\plugins\text-reader"
  File "..\..\..\..\..\official-plugins\text-reader\manifest.json"
  File "..\..\..\..\..\official-plugins\text-reader\plugin.js"
  File "..\..\..\..\..\official-plugins\text-reader\i18n.json"
  File "..\..\..\..\..\official-plugins\text-reader\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\text-reader\README.md"
  File "..\..\..\..\..\official-plugins\text-reader\hexpad-plugin-tts.exe"
  SetOutPath "$INSTDIR"
SectionEnd

Section "Dictation" SecP_dictation
  RMDir /r "$INSTDIR\plugins\dictation"
  SetOutPath "$INSTDIR\plugins\dictation"
  File "..\..\..\..\..\official-plugins\dictation\manifest.json"
  File "..\..\..\..\..\official-plugins\dictation\plugin.js"
  File "..\..\..\..\..\official-plugins\dictation\i18n.json"
  File "..\..\..\..\..\official-plugins\dictation\CHANGELOG.md"
  File "..\..\..\..\..\official-plugins\dictation\README.md"
  File "..\..\..\..\..\official-plugins\dictation\hexpad-plugin-dictation.exe"
  SetOutPath "$INSTDIR"
SectionEnd

; HexPad v2.6.4: Remove deselected official plugins & write .installer-selection.json for AppData sync
Section "-SyncPluginSelection" SecSyncPluginSelection
  CreateDirectory "$INSTDIR\plugins"
  StrCpy $R1 "" ; selected JSON array items
  StrCpy $R2 "" ; deselected JSON array items

  ${If} ${SectionIsSelected} ${SecP_regex_lab}
    StrCpy $R1 '$R1"regex-lab",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\regex-lab"
    StrCpy $R2 '$R2"regex-lab",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_format_converter}
    StrCpy $R1 '$R1"format-converter",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\format-converter"
    StrCpy $R2 '$R2"format-converter",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_csv_tools}
    StrCpy $R1 '$R1"csv-tools",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\csv-tools"
    StrCpy $R2 '$R2"csv-tools",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_text_toolbox}
    StrCpy $R1 '$R1"text-toolbox",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\text-toolbox"
    StrCpy $R2 '$R2"text-toolbox",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_markdown_toc}
    StrCpy $R1 '$R1"markdown-toc",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\markdown-toc"
    StrCpy $R2 '$R2"markdown-toc",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_hex_templates}
    StrCpy $R1 '$R1"hex-templates",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\hex-templates"
    StrCpy $R2 '$R2"hex-templates",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_office_studio}
    StrCpy $R1 '$R1"office-studio",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\office-studio"
    StrCpy $R2 '$R2"office-studio",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_pdf_studio}
    StrCpy $R1 '$R1"pdf-studio",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\pdf-studio"
    StrCpy $R2 '$R2"pdf-studio",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_local_ocr}
    StrCpy $R1 '$R1"local-ocr",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\local-ocr"
    StrCpy $R2 '$R2"local-ocr",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_sqlite_browser}
    StrCpy $R1 '$R1"sqlite-browser",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\sqlite-browser"
    StrCpy $R2 '$R2"sqlite-browser",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_archive_inspector}
    StrCpy $R1 '$R1"archive-inspector",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\archive-inspector"
    StrCpy $R2 '$R2"archive-inspector",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_http_scratchpad}
    StrCpy $R1 '$R1"http-scratchpad",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\http-scratchpad"
    StrCpy $R2 '$R2"http-scratchpad",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_hash_encoding}
    StrCpy $R1 '$R1"hash-encoding",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\hash-encoding"
    StrCpy $R2 '$R2"hash-encoding",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_data_tree}
    StrCpy $R1 '$R1"data-tree",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\data-tree"
    StrCpy $R2 '$R2"data-tree",'
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecP_diff_compare}
    StrCpy $R1 '$R1"diff-compare",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\diff-compare"
    StrCpy $R2 '$R2"diff-compare",'
  ${EndIf}

  ${If} ${SectionIsSelected} ${SecP_text_reader}
    StrCpy $R1 '$R1"text-reader",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\text-reader"
    StrCpy $R2 '$R2"text-reader",'
  ${EndIf}

  ${If} ${SectionIsSelected} ${SecP_dictation}
    StrCpy $R1 '$R1"dictation",'
  ${Else}
    RMDir /r "$INSTDIR\plugins\dictation"
    StrCpy $R2 '$R2"dictation",'
  ${EndIf}

  ; Trim trailing commas from $R1 and $R2
  StrLen $R3 $R1
  ${If} $R3 > 0
    IntOp $R3 $R3 - 1
    StrCpy $R1 $R1 $R3
  ${EndIf}
  StrLen $R3 $R2
  ${If} $R3 > 0
    IntOp $R3 $R3 - 1
    StrCpy $R2 $R2 $R3
  ${EndIf}

  ; Unique 64-bit FILETIME stamp for this installer run
  System::Call 'kernel32::GetSystemTimeAsFileTime(*l.r9)'

  ClearErrors
  FileOpen $R8 "$INSTDIR\plugins\.installer-selection.json" w
  ${IfNot} ${Errors}
    FileWrite $R8 '{"version":"${VERSION}","stamp":"$9","selected":[$R1],"deselected":[$R2]}'
    FileClose $R8
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecCore} "Lean HexPad Core editor: Text, Dual-Hex, Large-File Streaming, Diff Studio, Git-Gutter, Theme Editor & Plugin Manager."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecGrpJs} "Lightweight text and developer plugins."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_regex_lab} "v2.8.0 — Live regex tester with presets, saved patterns, match highlighting, replace preview and a cheat sheet."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_format_converter} "v3.0.0 — Two-way conversion between JSON, YAML, TOML, XML, INI, CSV, TSV, Properties and NDJSON, plus Base64, URL and Hex."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_csv_tools} "v2.8.0 — Inspect, sort, filter, clean and reshape CSV data and export it to JSON, Markdown, HTML or SQL."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_text_toolbox} "v2.8.0 — Over 30 text transforms for lines, case and cleanup, plus prefix/suffix, line filters, wrapping and inserts."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_markdown_toc} "v2.8.0 — Clickable Markdown outline with TOC insertion, task list, link overview, table tools and offline Mermaid diagrams."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_hex_templates} "v3.0.0 — Inspect binary file structures with 18 built-in templates and create, edit, import and export your own."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_office_studio} "v2.6.5 — WYSIWYG Word (.docx) editor and multi-sheet Excel (.xlsx) spreadsheet with a live formula engine."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_pdf_studio} "v2.8.0 — PDF viewer and page toolkit with multi-page selection, per-page rotation, reordering, extraction, splitting and merging."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_local_ocr} "v2.9.0 — Offline neural OCR with optional language packs for many scripts and RAM-only screen snipping."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_sqlite_browser} "v3.0.0 — Create, browse and edit SQLite databases with inline row editing, SQL console, import/export and optional password encryption."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_archive_inspector} "v2.7.0 — Browse ZIP, TAR and TAR.GZ archives, preview files and extract them safely."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_http_scratchpad} "v2.8.0 — HTTP/REST client with headers, variables, saved requests, history and .http and cURL import/export."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_hash_encoding} "v1.0.0 — Hashes and HMAC, encoding and decoding, JWT decoding, password generation and timestamp conversion."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_data_tree} "v1.0.0 — Explore JSON, XML and NDJSON as a collapsible tree with search and path queries."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_diff_compare} "v1.0.0 — Compare two open tabs or files line by line and export a unified diff."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_text_reader} "v1.0.0 — Read documents aloud with offline system voices, sentence and word highlighting and WAV export."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecP_dictation} "v1.0.0 — Dictate text into the editor with offline speech recognition and automatic punctuation."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !insertmacro MUI_UNGETLANGUAGE

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro HexPadCloseRunningApp "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Delete resources

  ; Delete external binaries

  ; Delete app associations
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}
  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete deep links


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $4 == ""
    ReadRegStr $4 HKLM "${MANUPRODUCTKEY}" ""
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "${MANUPRODUCTKEY}" ""
  ${EndIf}
  ${If} $4 != ""
    StrCpy $INSTDIR $4
  ${EndIf}
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ${IfThen} $HexPadPortable = 1 ${|} Return ${|}
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd


