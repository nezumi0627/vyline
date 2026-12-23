# Vyline 配布・更新ガイド（Windows / macOS / Linux / Docker）

最終更新: 2026-12-22

安定版は **1.2.4** です。初回導入はOS別ガイドへ進んでください。
[Windows](./install/windows.md) / [Linux](./install/linux.md) / [macOS](./install/macos.md) / [Docker](./install/docker.md)
このページでは配布の仕組みとローカルビルドを扱います。

`v<version>` タグを push すると GitHub Actions が品質チェック後に Windows Setup.exe、Windows portable EXE、macOS（Apple Silicon / Intel）ZIP、Linux x64 tar.gz、SHA-256チェックサム、GHCR Docker imageを作成します。なお、GHCR の `latest` はタグの push 時だけでなく `main` への push でも更新されます（`.github/workflows/container.yml`）。Dockerはlinux/amd64とlinux/arm64を各ネイティブRunnerでビルドし、単一のマルチアーキテクチャmanifestとして公開します。

アプリの情報画面はGitHub Releasesを確認し、対応する公式配布物・SHA-256・更新内容を表示します。Windowsのインストール版は、1.2.4より後の版なら、確認後に公式インストーラーを取得・検証し、画面を出さずに更新して起動し直します。Linuxは利用者がファイルをダウンロードし、展開先の `install.sh` を手動で実行して更新します。ダウンロードしたファイルをアプリが無確認で実行することはありません。

バージョン表示は `V<version>(<7桁のGit commit SHA>)` です。括弧内のSHAからGitHubコミットを確認できます。リリースタグはGitHub Actionsとの互換性を保ち `v<version>` を使います。

GitHub Releaseの `SHA256SUMS.txt` でWindows Setup.exe、Windows portable EXE、macOS ZIP、Linux x64 tar.gzの完全性を確認できます。Docker manifestはリリース処理内で両platformを検証します。

```bash
docker compose pull
docker compose up -d
```

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

署名対象は、この公開リポジトリのタグ付きリリースから GitHub Actions で
自動ビルドされた Windows 向けリリース成果物（インストーラー
`VylineSetup-<version>.exe` とポータブル exe
`Vyline-portable-<version>.exe`）のみです。ローカルでビルドしたバイナリに
署名することはありません。

### Roles

- Authors: [@nezumi0627](https://github.com/nezumi0627)、[@youseiushida](https://github.com/youseiushida) — 追加レビューなしにソースコードを変更してよいと信頼される人。
- Reviewers: [@nezumi0627](https://github.com/nezumi0627)、[@youseiushida](https://github.com/youseiushida)、[@5ym](https://github.com/5ym) — コミッターでない人の変更提案（プルリクエストなど）はすべてチームメンバーがレビューします。
- Approvers: [@nezumi0627](https://github.com/nezumi0627) — 各署名リクエストは、あるリリースに署名してよいかを判断できるとチーム全員から信頼されるチームメンバーが承認します。

### LINE Desktop からの履歴取り込みについて

Vyline には、同じ PC にインストールされた公式 LINE Desktop アプリから、利用者本人のチャット履歴を利用者本人の求めに応じて取り込む機能があります。読み取るのは利用者本人自身のデータのみで、他の人のデータやリモートのシステムにはアクセスしません。

### Privacy policy

このプログラムは、ユーザーまたはインストール・操作する人が明示的に求めた場合を除き、他のネットワークシステムへ情報を転送しません。詳細は[プライバシーとデータ](./user-guide/privacy-and-data.md)をご覧ください。

## OS別の利用方法

- **Windows**: `VylineSetup-<version>.exe` でインストールするか、`Vyline-portable-<version>.exe` をそのまま実行します。同じAppIdとインストール先を維持し、ユーザーデータ領域を更新対象に含めません。
- **macOS**: CPUに合わせて `Vyline-macos-arm64-<version>.zip`（Apple Silicon）または `Vyline-macos-x64-<version>.zip`（Intel）を取得し、展開した `Vyline.app` を「アプリケーション」へ移動します。アプリはそのMac内でBackendを起動し、ブラウザで `127.0.0.1` のVylineを開きます。配布版はad-hoc署名されていますがDeveloper ID署名・公証はなく、初回にGatekeeperの確認が出る場合があります。
- **Linux / Ubuntu x64**: `Vyline-linux-x64-<version>.tar.gz` を展開し、`./install.sh` を実行します。インストールスクリプトは新しいパッケージをステージングしてから切り替え、失敗時は直前の実行ファイルを戻します。

各OSの単体版はそのPC内でBackendを起動します。データはそのPCに保存され、Bunの事前インストールは不要です。macOS版のad-hoc署名はバイナリの整合性確認用で、Apple Developer IDによる署名・公証ではありません。Gatekeeperの警告が出る場合は、配布元とSHA-256チェックサムを確認してから初回起動してください。

## ローカルビルド

```bash
bun run package:linux
```

Windowsでは Inno Setup 6 を導入して `bun run package:windows` を実行します。macOSでは対象CPU上で `bun run package:mac` を実行します。

データ保存先は Windows が `%APPDATA%\\Vyline\\`、macOS が `~/Library/Application Support/Vyline/`、Linux が `${XDG_DATA_HOME:-~/.local/share}/Vyline/`、Docker が Compose の `./data/` と `./storage/` です。tokens、セッション、E2EE鍵を配布物やDockerイメージに含めないでください。
