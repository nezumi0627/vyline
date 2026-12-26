> **オープンチャットは現在サポート対象外です。** ご利用の際は、仕組みを十分にご理解いただける方、または問題が生じた際にご自身で修正できる方に限らせていただきますようお願いいたします。なお、現在は対応の予定がございません。ご了承ください。
> **OpenChat is currently unsupported.** Please use it only if you fully understand how it works, or if you are able to fix any issues yourself. Please note that we currently have no plans to support it. Thank you for your understanding.

## ダウンロード / Downloads

配布ファイルはこのリリースページ下部の **Assets** に添付されています。ファイル名にはこのリリースのバージョン番号が含まれます。
The release files are attached below in **Assets** on this release page. File names include this release's version number.

| 配布物 / Asset | 対象 / Platform |
| --- | --- |
| Windows x64 インストーラー (`VylineSetup-X.Y.Z.exe`) | Windows x64 installer |
| Windows x64 ポータブル版 (`Vyline-portable-X.Y.Z.exe`) | Windows x64 portable |
| Linux / Ubuntu x64 (`Vyline-linux-x64-X.Y.Z.tar.gz`) | Linux / Ubuntu x64 |
| macOS Apple Silicon (`Vyline-macos-arm64-X.Y.Z.zip`) | macOS Apple Silicon (arm64) |
| macOS Intel (`Vyline-macos-x64-X.Y.Z.zip`) | macOS Intel (x64) |
| `SHA256SUMS.txt` | 配布ファイルのSHA-256確認用 / SHA-256 checksums for downloads |

コマンドラインから取得する場合は、最新リリースの資産をパターン指定でダウンロードできます（バージョン番号の入力は不要です）。
To download from the command line without typing the version number:

```bash
# GitHub CLI
gh release download --repo vyline-dev/vyline --pattern 'VylineSetup-*.exe'

# curl（GitHub API で最新リリースのダウンロード URL を解決します）
curl -s https://api.github.com/repos/vyline-dev/vyline/releases/latest \
  | grep -o '"browser_download_url": *"[^"]*VylineSetup-[^"]*\.exe"' \
  | cut -d'"' -f4 | xargs curl -LO
```

macOS版はad-hoc署名されていますが、Developer ID署名・公証は行っていません。初回起動時にGatekeeperの確認が出る場合があります。配布元とチェックサムを確認してください。
The macOS app has an ad-hoc code signature for integrity verification, but it is not signed with a Developer ID or notarized. Gatekeeper may ask for confirmation on first launch. Verify the source and checksum.

チェックサム確認:

- Linux: `sha256sum -c SHA256SUMS.txt`
- macOS: `shasum -a 256 -c SHA256SUMS.txt`
- Windows PowerShell: `Get-FileHash <file> -Algorithm SHA256` の結果を `SHA256SUMS.txt` と照合

Docker image: `ghcr.io/vyline-dev/vyline:latest`（バージョン指定のタグは `ghcr.io/vyline-dev/vyline:vX.Y.Z` の形式です）

## 変更内容 / Changes

この下に、前回リリース以降にマージされたPRをGitHubが `#番号 PRタイトル` の形式で自動掲載します。PRタイトルは変更内容が伝わる短い文にしてください。
GitHub automatically lists PRs merged since the previous release below, with their `#number` and title. Keep PR titles short and descriptive.
