; Breeze TTS 2 安装器定制
; 1) 默认目录 D:\BreezeTTS2（无空格）
; 2) 安装子目录名统一为 BreezeTTS2，不带空格
; 3) 用户只选到盘符（D: 或 D:\）时，目录页当场补成 D:\BreezeTTS2 并写回输入框

!include "LogicLib.nsh"

; electron-builder 用命令行 /D 传 APP_FILENAME；这里改掉，
; 让它在“只选了盘符”时补的子目录也不带空格
!undef APP_FILENAME
!define APP_FILENAME "BreezeTTS2"

!macro preInit
  StrCpy $INSTDIR "D:\BreezeTTS2"
!macroend

!macro customInit
  ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R0 != ""
    StrCpy $INSTDIR $R0
  ${ElseIf} ${FileExists} "D:\*.*"
    StrCpy $INSTDIR "D:\BreezeTTS2"
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
Var UpgradeSource
Var UpgradeBackup
Var UpgradeActive
Var RollbackBlocked

; One manifest for protection, conflict checks, restoration and rollback.
!macro VoiceTrackItems ACTION
  !insertmacro ${ACTION} "models"
  !insertmacro ${ACTION} "voices"
  !insertmacro ${ACTION} "voices-meta.json"
  !insertmacro ${ACTION} "design-presets.json"
  !insertmacro ${ACTION} "model-path.txt"
  !insertmacro ${ACTION} "chapter-jobs"
  !insertmacro ${ACTION} "ai-provider.json"
  !insertmacro ${ACTION} "runtime-settings.json"
  !insertmacro ${ACTION} "synth-settings.json"
  !insertmacro ${ACTION} "cast-sheets.json"
  !insertmacro ${ACTION} "lexicon.json"
  !insertmacro ${ACTION} "watch-config.json"
  !insertmacro ${ACTION} "plugins"
  !insertmacro ${ACTION} "plugin-data"
  !insertmacro ${ACTION} "outputs"
  ; Chromium stores IndexedDB metadata AND external audio blobs here.
  !insertmacro ${ACTION} "cache"
  !insertmacro ${ACTION} "logs"
!macroend

!macro VoiceTrackStage ITEM
  ${If} ${FileExists} "$UpgradeSource\${ITEM}"
    ${If} ${FileExists} "$UpgradeBackup\${ITEM}"
      Goto protect_failed
    ${EndIf}
    ClearErrors
    Rename "$UpgradeSource\${ITEM}" "$UpgradeBackup\${ITEM}"
    IfErrors protect_failed
  ${EndIf}
!macroend

!macro VoiceTrackCheckTarget ITEM
  ${If} ${FileExists} "$UpgradeBackup\${ITEM}"
  ${AndIf} ${FileExists} "$INSTDIR\${ITEM}"
    Goto restore_failed
  ${EndIf}
!macroend

!macro VoiceTrackRestore ITEM
  ${If} ${FileExists} "$UpgradeBackup\${ITEM}"
    ClearErrors
    Rename "$UpgradeBackup\${ITEM}" "$INSTDIR\${ITEM}"
    IfErrors restore_failed
    Push "${ITEM}"
  ${EndIf}
!macroend

!macro VoiceTrackUndo ITEM
  ${If} ${FileExists} "$UpgradeBackup\${ITEM}"
    ClearErrors
    Rename "$UpgradeBackup\${ITEM}" "$UpgradeSource\${ITEM}"
    ${If} ${Errors}
      StrCpy $RollbackBlocked "yes"
    ${EndIf}
  ${EndIf}
!macroend

; electron-builder defines APP_EXECUTABLE_FILENAME after including this file.
!macro VoiceTrackCallbacks
Function VoiceTrackRollback
  ; Never merge an earlier interrupted upgrade, or write into an uninstalled tree.
  ${If} $UpgradeActive != "yes"
    Return
  ${EndIf}
  StrCpy $UpgradeActive ""
  ${IfNot} ${FileExists} "$UpgradeSource\${APP_EXECUTABLE_FILENAME}"
  ${AndIfNot} ${FileExists} "$UpgradeSource\Breeze TTS 2.exe"
    Return
  ${EndIf}
  StrCpy $RollbackBlocked ""
  !insertmacro VoiceTrackItems VoiceTrackUndo
  ${If} $RollbackBlocked == ""
    Delete "$UpgradeBackup\.voicetrack-upgrade"
    RMDir "$UpgradeBackup"
  ${EndIf}
FunctionEnd

Function .onInstFailed
  Call VoiceTrackRollback
FunctionEnd

Function .onGUIEnd
  Call VoiceTrackRollback
FunctionEnd
!macroend

; NSIS Quit does not invoke .onInstFailed in silent mode. Check the result
; before electron-builder exits on a failed previous-version uninstall.
!macro customUnInstallCheck
  ${If} ${Errors}
  ${OrIf} $R0 != 0
    Call VoiceTrackRollback
    MessageBox MB_OK|MB_ICONSTOP "旧版卸载未完成，已停止升级。请退出旧版后重试，并保留尚未恢复的备份目录：$UpgradeBackup" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend

!macro customHeader
  !insertmacro VoiceTrackCallbacks
  Section "-Protect voice and model data"
    ReadRegStr $UpgradeSource SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $UpgradeSource == ""
      StrCpy $UpgradeSource $INSTDIR
    ${EndIf}
    GetFullPathName $UpgradeSource "$UpgradeSource\."
    StrCpy $UpgradeBackup "$UpgradeSource.voicetrack-backup"

    ${If} ${FileExists} "$UpgradeBackup\*.*"
      ${IfNot} ${FileExists} "$UpgradeBackup\.voicetrack-upgrade"
        MessageBox MB_OK|MB_ICONSTOP "备份位置已被占用：$UpgradeBackup" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${ElseIf} ${FileExists} "$UpgradeSource\Breeze TTS 2.exe"
    ${OrIf} ${FileExists} "$UpgradeSource\${APP_EXECUTABLE_FILENAME}"
      ClearErrors
      CreateDirectory "$UpgradeBackup"
      IfErrors protect_failed
      FileOpen $R0 "$UpgradeBackup\.voicetrack-upgrade" w
      IfErrors protect_failed
      FileClose $R0
      StrCpy $UpgradeActive "yes"
    ${Else}
      StrCpy $UpgradeBackup ""
      Goto protect_done
    ${EndIf}

    ; A directory rename cannot restore data to another volume.
    StrCpy $R0 "$UpgradeSource" 2
    StrCpy $R1 "$INSTDIR" 2
    ${If} $R0 != $R1
      Call VoiceTrackRollback
      MessageBox MB_OK|MB_ICONSTOP "无法跨盘转移已有数据，请选择原安装位置。" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    ; Stage only after the existing process has released Chromium's files.
    !ifdef nsProcess::FindProcess
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 == 0
        Sleep 1500
        ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
        ${If} $R0 == 0
          Call VoiceTrackRollback
          MessageBox MB_OK|MB_ICONSTOP "请先保存待处理作品并完全退出声轨工坊，再重试升级。" /SD IDOK
          SetErrorLevel 2
          Quit
        ${EndIf}
      ${EndIf}
    !endif
    !insertmacro VoiceTrackItems VoiceTrackStage
    Goto protect_done

    protect_failed:
      Call VoiceTrackRollback
      ${If} ${FileExists} "$UpgradeBackup\.voicetrack-upgrade"
        MessageBox MB_OK|MB_ICONSTOP "无法保护全部升级数据。请保留原目录和备份，检查文件占用后重试。备份位置：$UpgradeBackup" /SD IDOK
      ${Else}
        MessageBox MB_OK|MB_ICONSTOP "无法保护全部升级数据。已停止安装，请退出旧应用后重试。" /SD IDOK
      ${EndIf}
      SetErrorLevel 2
      Quit
    protect_done:
  SectionEnd
!macroend

!macro customInstall
  StrCpy $UpgradeActive ""
  ${If} $UpgradeBackup != ""
    ; Record only successful moves. On failure, put these items back without
    ; touching any pre-existing or newly created files in the destination.
    Push ""
    !insertmacro VoiceTrackItems VoiceTrackCheckTarget
    !insertmacro VoiceTrackItems VoiceTrackRestore
    clear_restore_stack:
      Pop $R0
      StrCmp $R0 "" +2
      Goto clear_restore_stack
    Delete "$UpgradeBackup\.voicetrack-upgrade"
    RMDir "$UpgradeBackup"
  ${EndIf}
  Goto restore_done

  restore_failed:
    Pop $R0
    ${If} $R0 != ""
      ${IfNot} ${FileExists} "$UpgradeBackup\$R0"
        Rename "$INSTDIR\$R0" "$UpgradeBackup\$R0"
      ${EndIf}
      Goto restore_failed
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "安装后未能恢复全部数据。请勿覆盖同名文件，尚未恢复的数据保留在：$UpgradeBackup" /SD IDOK
    SetErrorLevel 2
    Quit
  restore_done:
!macroend
!endif

; 目录页每次校验都调用：把盘符根补成完整目录
Function .onVerifyInstDir
  StrLen $R1 "$INSTDIR"
  ${If} $R1 == 2
    StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    Call BreezeSyncDirField
  ${ElseIf} $R1 == 3
    StrCpy $R0 "$INSTDIR" 1 -1
    ${If} $R0 == "\"
      StrCpy $INSTDIR "$INSTDIR${APP_FILENAME}"
      Call BreezeSyncDirField
    ${EndIf}
  ${EndIf}
FunctionEnd

; 把 $INSTDIR 写回目录页输入框（MUI2 是 ComboBox + 内嵌 Edit）
Function BreezeSyncDirField
  StrCpy $R3 0
  System::Call 'user32::FindWindowEx(p $HWNDPARENT, p 0, t "ComboBox", p 0) -> p .R2'
  ${If} $R2 != 0
    System::Call 'user32::FindWindowEx(p $R2, p 0, t "Edit", p 0) -> p .R3'
  ${EndIf}
  ${If} $R3 == 0
    System::Call 'user32::FindWindowEx(p $HWNDPARENT, p 0, t "Edit", p 0) -> p .R3'
  ${EndIf}
  ${If} $R3 != 0
    System::Call 'user32::SendMessageW(p $R3, i 12, p 0, w "$INSTDIR")'
  ${EndIf}
FunctionEnd
