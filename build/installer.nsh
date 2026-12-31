; Habillage de l'installeur Windows, repris par electron-builder (nsis.include). Images : scripts/make-installer-images.cjs.
;  - pages d'accueil et de fin sombres, avec l'image de Lioro ;
;  - page de fin : lancer Lioro, et icône sur le Bureau, au choix. Electron-builder ne crée donc pas ce raccourci
;    lui-même (createDesktopShortcut: false) ; le menu Démarrer, lui, a toujours le sien.

!define /redef MUI_BGCOLOR 0B0B0D
!define /redef MUI_TEXTCOLOR F2F2F5

!ifndef BUILD_UNINSTALLER
  Var runLabel
  Var desktopLabel
  Var desktopWanted ; case cochée au départ : première installation, ou icône déjà là avant la mise à jour

  !macro customInit
    ; avant l'installation, qui retire parfois l'icône de l'ancienne version
    StrCpy $desktopWanted "1"
    ${if} $hasPerUserInstallation == "1"
    ${orIf} $hasPerMachineInstallation == "1"
      StrCpy $desktopWanted "0"
      Push $0
      SetShellVarContext all
      ${if} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
        StrCpy $desktopWanted "1"
      ${endIf}
      SetShellVarContext current
      ${if} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
        StrCpy $desktopWanted "1"
      ${endIf}
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endIf}
      Pop $0
    ${endIf}
  !macroend

  !macro customWelcomePage
    Function welcomePre
      ; relancé en administrateur (« pour tous les utilisateurs ») : l'accueil est déjà passé
      ${if} ${UAC_IsInnerInstance}
      ${orIf} ${isUpdated}
        Abort
      ${endIf}
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE welcomePre
    !define MUI_WELCOMEPAGE_TITLE "$(welcomeTitle)"
    !define MUI_WELCOMEPAGE_TEXT "$(welcomeText)"
    !insertmacro MUI_PAGE_WELCOME
  !macroend

  ; hauteurs des deux cases : celles de la page de fin de NSIS (90 et 110)
  !macro checkLabel BOX LABEL TOP TEXT CLICK
    System::Call 'user32::SetWindowPos(p${BOX}, p0, i0, i0, i16, i16, i0x16)'
    ${NSD_CreateLabel} 132u ${TOP}u 183u 10u "${TEXT}"
    Pop ${LABEL}
    SetCtlColors ${LABEL} "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ${NSD_OnClick} ${LABEL} ${CLICK}
  !macroend

  !macro customFinishPage
    Function StartApp
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    FunctionEnd

    Function addDesktopIcon
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    FunctionEnd

    !define MUI_FINISHPAGE_TITLE "$(finishTitle)"
    !define MUI_FINISHPAGE_TEXT "$(finishText)"
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION StartApp
    !define MUI_FINISHPAGE_SHOWREADME
    !define MUI_FINISHPAGE_SHOWREADME_TEXT "$(desktopIcon)"
    !define MUI_FINISHPAGE_SHOWREADME_FUNCTION addDesktopIcon
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW finishShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE finishLeave
    !insertmacro MUI_PAGE_FINISH

    ; après la page, qui déclare ses cases.
    ; Windows écrit toujours en noir le texte de ses cases modernes, illisible sur le fond sombre : on ne garde que le
    ; carré (16 pixels), et le texte devient une étiquette à côté, cliquable aussi
    Function clickRun
      Pop $0
      SendMessage $mui.FinishPage.Run ${BM_CLICK} 0 0
    FunctionEnd

    Function clickDesktop
      Pop $0
      SendMessage $mui.FinishPage.ShowReadme ${BM_CLICK} 0 0
    FunctionEnd

    Function finishShow
      !insertmacro checkLabel $mui.FinishPage.Run $runLabel 91 "$(runLioro)" clickRun
      !insertmacro checkLabel $mui.FinishPage.ShowReadme $desktopLabel 111 "$(desktopIcon)" clickDesktop
      ${if} $desktopWanted != "1"
        SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_UNCHECKED} 0
      ${endIf}
    FunctionEnd

    ; appelée quand on quitte la page, avant les deux cases : sans la case, pas d'icône, même ancienne
    Function finishLeave
      SendMessage $mui.FinishPage.ShowReadme ${BM_GETCHECK} 0 0 $0
      ${if} $0 != ${BST_CHECKED}
      ${andIf} ${FileExists} "$newDesktopLink"
        WinShell::UninstShortcut "$newDesktopLink"
        Delete "$newDesktopLink"
        System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
      ${endIf}
    FunctionEnd
  !macroend
!endif

; l'icône du Bureau part avec Lioro ; pendant une mise à jour, on n'y touche pas
!macro customUnInstall
  ${ifNot} ${isKeepShortcuts}
  ${andIf} ${FileExists} "$oldDesktopLink"
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${endIf}
!macroend

; après le chargement des langues
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    LangString welcomeTitle ${LANG_ENGLISH} "Lioro ${VERSION}"
    LangString welcomeTitle ${LANG_FRENCH} "Lioro ${VERSION}"
    LangString welcomeText ${LANG_ENGLISH} "Audio and timecode for live shows.$\r$\n$\r$\nIf Lioro is open, close it before you continue. Your shows and settings are kept."
    LangString welcomeText ${LANG_FRENCH} "Le son et le timecode de vos spectacles.$\r$\n$\r$\nSi Lioro est ouvert, fermez-le avant de continuer. Vos shows et vos réglages sont conservés."
    LangString finishTitle ${LANG_ENGLISH} "Lioro is ready"
    LangString finishTitle ${LANG_FRENCH} "Lioro est prêt"
    LangString finishText ${LANG_ENGLISH} "You can always find it in the Start menu."
    LangString finishText ${LANG_FRENCH} "Vous le retrouverez toujours dans le menu Démarrer."
    LangString runLioro ${LANG_ENGLISH} "Open Lioro"
    LangString runLioro ${LANG_FRENCH} "Ouvrir Lioro"
    LangString desktopIcon ${LANG_ENGLISH} "Put an icon on the desktop"
    LangString desktopIcon ${LANG_FRENCH} "Mettre une icône sur le Bureau"
  !endif

  ; textes d'electron-builder qui tutoient en français : Lioro vouvoie partout
  !pragma warning push
  !pragma warning disable 6030 ; texte défini deux fois
  LangString chooseInstallationOptions ${LANG_FRENCH} "Choisissez les options d'installation"
  LangString chooseUninstallationOptions ${LANG_FRENCH} "Choisissez les options de désinstallation"
  LangString selectUserMode ${LANG_FRENCH} "Choisissez pour qui installer Lioro : tous les utilisateurs de cet ordinateur, ou vous seulement."
  LangString whichInstallationRemove ${LANG_FRENCH} "Lioro est installé pour tous les utilisateurs, et aussi pour vous seulement.$\r$\nQuelle installation voulez-vous supprimer ?"
  LangString loginWithAdminAccount ${LANG_FRENCH} "Connectez-vous avec un compte administrateur pour continuer."
  !pragma warning pop
!macroend
