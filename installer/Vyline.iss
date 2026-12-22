#ifndef AppVersion
  #define AppVersion "0.0.0-dev"
#endif
#ifndef SourceDir
  #define SourceDir "..\\dist\\windows\\Vyline"
#endif
#ifndef OutputDir
  #define OutputDir "..\\dist\\windows"
#endif
#ifndef SetupIconFile
  #define SetupIconFile SourceDir + "\\icon.ico"
#endif
[Setup]
AppId={{9B8C7F0E-4E4D-4E7A-9C9F-6D6E5E8C8A21}
AppName=Vyline
AppVersion={#AppVersion}
AppPublisher=nezumi0627
AppPublisherURL=https://github.com/nezumi0627/Vyline
DefaultDirName={localappdata}\Programs\Vyline
DefaultGroupName=Vyline
OutputDir={#OutputDir}
OutputBaseFilename=VylineSetup-{#AppVersion}
SetupIconFile={#SetupIconFile}
Compression=lzma2/ultra64
SolidCompression=yes
PrivilegesRequired=lowest
ArchitecturesInstallIn64BitMode=x64compatible
; トレイの無い前の版は終了の合図を受け取れないので、強制で閉じる。
CloseApplications=force
RestartApplications=no
Uninstallable=yes
[Languages]
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"
[InstallDelete]
; Vite asset names are content-hashed. Remove obsolete bundles on upgrade,
; while leaving the separate user data directory untouched.
Type: filesandordirs; Name: "{app}\web"
; 1.2.4 までの別ファイルのバックエンド。Vyline.exe に統合した。
Type: files; Name: "{app}\VylineBackend.exe"
[Files]
Source: "{#SourceDir}\Vyline.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\openapi.yaml"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\data\desktop-profile.fallback.json"; DestDir: "{app}\data"; Flags: ignoreversion
Source: "{#SourceDir}\web\*"; DestDir: "{app}\web"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{autoprograms}\Vyline"; Filename: "{app}\Vyline.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\Vyline"; Filename: "{app}\Vyline.exe"; WorkingDir: "{app}"
[Run]
Filename: "{app}\Vyline.exe"; Description: "Vylineを起動する"; Flags: nowait postinstall skipifsilent
Filename: "{app}\Vyline.exe"; Parameters: "--updated"; Flags: nowait skipifnotsilent; Check: RelaunchRequested
[Code]
{ 前の版を previous へ移してから新しい版を入れ、失敗したら戻す。上書きだと途中で止まったときに }
{ 新旧が混ざる。移すので、古い web の資産や無くなったファイルも残らない。データ領域には触れない。 }
const
  ItemCount = 5;
var
  Moved: Boolean;
  Succeeded: Boolean;

function ItemName(Index: Integer): String;
begin
  case Index of
    0: Result := 'Vyline.exe';
    1: Result := 'VylineBackend.exe';
    2: Result := 'web';
    3: Result := 'data\desktop-profile.fallback.json';
  else
    Result := 'openapi.yaml';
  end;
end;

function RelaunchRequested: Boolean;
begin
  Result := ExpandConstant('{param:relaunch|0}') = '1';
end;

procedure RemoveItem(const Path: String);
begin
  if DirExists(Path) then
    DelTree(Path, True, True, True)
  else
    DeleteFile(Path);
end;

{ 更新が済んだ印を付けて消す。使用中で消し残しても、次の更新で前の版と取り違えない。 }
procedure DiscardPrevious;
var
  Directory: String;
begin
  Directory := ExpandConstant('{app}\previous');
  SaveStringToFile(Directory + '\done', '', False);
  DelTree(Directory, True, True, True);
  if DirExists(Directory) then
    SaveStringToFile(Directory + '\done', '', False);
end;

{ 戻せない項目があれば previous を残し、次に実行したときにやり直す。 }
procedure RestorePrevious;
var
  Index, Attempt: Integer;
  Current, Previous: String;
  Restored: Boolean;
begin
  for Index := 0 to ItemCount - 1 do
  begin
    Current := ExpandConstant('{app}\') + ItemName(Index);
    Previous := ExpandConstant('{app}\previous\') + ItemName(Index);
    if FileExists(Previous) or DirExists(Previous) then
    begin
      Restored := False;
      for Attempt := 1 to 20 do
      begin
        RemoveItem(Current);
        Restored := RenameFile(Previous, Current);
        if Restored then
          Break;
        Sleep(500);
      end;
      if not Restored then
      begin
        Log('Could not restore ' + Current);
        Exit;
      end;
    end;
  end;
  DelTree(ExpandConstant('{app}\previous'), True, True, True);
end;

procedure MovePrevious;
var
  Index: Integer;
  Current: String;
begin
  Moved := True;
  ForceDirectories(ExpandConstant('{app}\previous\data'));
  for Index := 0 to ItemCount - 1 do
  begin
    Current := ExpandConstant('{app}\') + ItemName(Index);
    if (FileExists(Current) or DirExists(Current)) and
      not RenameFile(Current, ExpandConstant('{app}\previous\') + ItemName(Index)) then
      RaiseException('Could not replace ' + Current);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Tray: HWND;
  Remaining: Integer;
begin
  { トレイのある版は自分で終わらせる。残ったプロセスは、この後 CloseApplications が閉じる。 }
  Tray := FindWindowByClassName('VylineTray');
  if Tray <> 0 then
  begin
    PostMessage(Tray, 16 { WM_CLOSE }, 0, 0);
    Remaining := 50;
    while (Remaining > 0) and (FindWindowByClassName('VylineTray') <> 0) do
    begin
      Sleep(200);
      Remaining := Remaining - 1;
    end;
    { backend のファイルが解放されるのを待つ。 }
    Sleep(1000);
  end;
  Result := '';
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
  begin
    { 前回の更新が途中で切れていたら、残っている前の版から始める。 }
    if FileExists(ExpandConstant('{app}\previous\done')) then
      DiscardPrevious
    else
      RestorePrevious;
    if DirExists(ExpandConstant('{app}\previous')) then
      RaiseException('前の Vyline がまだ動いています。PC を再起動してから、もう一度実行してください。');
    MovePrevious;
  end
  else if CurStep = ssPostInstall then
  begin
    Succeeded := True;
    DiscardPrevious;
  end;
end;

procedure DeinitializeSetup;
var
  ResultCode: Integer;
begin
  if Moved and not Succeeded then
    RestorePrevious;
  if not Succeeded and WizardSilent and RelaunchRequested then
    Exec(ExpandConstant('{app}\Vyline.exe'), '--update-failed', ExpandConstant('{app}'), SW_SHOWNORMAL, ewNoWait, ResultCode);
end;
