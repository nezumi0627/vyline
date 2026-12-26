<!-- GENERATED FILE. Edit README.src.md, then run bun run docs:readme. -->
<!-- Language: ja -->

[English](README.en.md)

<p align="center">
  <img src="logo/assets/color/128.png" alt="Vyline logo" width="88" height="88" />
</p>

<h1 align="center">Vyline</h1>

<p align="center">
  <strong>Vision Beyond Limits.</strong><br/>
  LINE向けの非公式クライアント。Web・Windows・macOS・Linuxで利用できます。
</p>

<p align="center">
  <a href="https://github.com/vyline-dev/vyline/releases/tag/v1.2.5"><img alt="安定版 1.2.5" src="https://img.shields.io/badge/version-1.2.5-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <img alt="license MIT" src="https://img.shields.io/badge/license-MIT-eeeeee?style=flat-square&amp;labelColor=181818" />
  <a href="https://技術者倫理.com"><img alt="技術者倫理 遵守済み" src="https://img.shields.io/badge/%E6%8A%80%E8%A1%93%E8%80%85%E5%80%AB%E7%90%86-%E9%81%B5%E5%AE%88%E6%B8%88%E3%81%BF-0a0a0a?style=for-the-badge&amp;labelColor=ffffff" /></a>
  <img alt="runtime Bun" src="https://img.shields.io/badge/runtime-Bun-000000?style=flat-square" />
  <img alt="frontend React" src="https://img.shields.io/badge/frontend-React-61DAFB?style=flat-square" />
  <img alt="backend Hono" src="https://img.shields.io/badge/backend-Hono-E36002?style=flat-square" />
  <img alt="language TypeScript" src="https://img.shields.io/badge/language-TypeScript-3178C6?style=flat-square" />
  <img alt="database SQLite" src="https://img.shields.io/badge/database-SQLite-003B57?style=flat-square" />
</p>

<p align="center"><a href="https://vyline-dev.github.io/vyline/#start">導入ツアー</a> · <a href="docs/features.md">機能を知る</a> · <a href="https://vyline-dev.github.io/vyline/#docs">目的からドキュメントを探す</a> · <a href="links/">関連リポジトリ</a></p>

> [!CAUTION]
> VylineはLINE株式会社およびLY Corporationとは関係のない非公式クライアントです。利用規約やアカウント、データに関するリスクを理解したうえで使用してください。[プライバシーとデータ](docs/user-guide/privacy-and-data.md)

> [!NOTE]
> **v1.2.5を現在の安定版・開発の基準点とします。** アイコン刷新と API の整理、セキュリティの修正を行いました。[リリース](https://github.com/vyline-dev/vyline/releases/tag/v1.2.5) · [変更履歴](CHANGELOG.md)

## Vylineについて

VylineはLINEのトークを送受信・管理するオープンソースクライアントです。フロントエンド、Backend、独自プロトコルを組み合わせ、ローカル利用とセルフホストに対応します。

## 主な機能

- **トーク**: DM・グループ、メッセージ、既読管理、検索、メンション、URLプレビュー
- **メディアと表示**: 画像・動画・音声・ファイル、スタンプ・絵文字、Flex/Rich、リアクション
- **プロフィールとグループ**: プロフィール、友だち・ブロック管理、グループ作成・設定
- **自分向けの調整**: VyTheme、文字サイズ、通知・プライバシー設定、ストリーマーモード
- **データとサポート**: VylineBackup、Snapshot、履歴取り込み、診断ログ、Agent Iサポート
- **運用と拡張**: 複数アカウント、サブデバイス、公開API、CLI、Dockerセルフホスト

詳細と制限は[機能ガイド](docs/features.md)、機能ごとの検証状況は[機能検証表](docs/feature-capabilities.md)を参照してください。実装の有無と実LINE環境での検証済みは区別しています。

## はじめる

**安定版は1.2.5です。** 環境に合った手順を選んでください。

| 環境 | 入手方法 | インストール手順 |
| --- | --- | --- |
| Windows x64 | [Setup.exe](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/VylineSetup-1.2.5.exe) / [ポータブルEXE](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-portable-1.2.5.exe)／Bun不要 | [Windows](docs/install/windows.md) |
| Linux x64 | [tar.gz](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-linux-x64-1.2.5.tar.gz)／Bun不要 | [Linux](docs/install/linux.md) |
| macOS | [Apple Silicon ZIP](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-macos-arm64-1.2.5.zip) / [Intel ZIP](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-macos-x64-1.2.5.zip) | [macOS](docs/install/macos.md) |
| Docker / Web | amd64 / arm64のサーバーで動かす | [Docker](docs/install/docker.md) |

コマンドから始めるなら、Windows・macOS・Linuxで共通の **Bun + vyl CLI** が使えます。[vylを登録して起動する](docs/install/cli.md)

導入後は[ログインと初回設定](docs/start-here.md#ログインと初回設定)へ。更新前は[アップデートガイド](docs/user-guide/update.md)を確認してください。
配布物の整合性は[SHA256SUMS.txt](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/SHA256SUMS.txt)で確認できます。

## 利用前の注意

VylineはLINEの公式アプリではありません。外部サーバー利用時は認証情報や履歴の保管先を確認してください。AI機能では、入力または明示的に選択した内容がYahooのAgent Iへ送信される場合があります。詳細と無効化方法は[プライバシーとデータ](docs/user-guide/privacy-and-data.md)をご覧ください。

## ドキュメント

| 知りたいこと | ドキュメント |
| --- | --- |
| できること | [機能ガイド](docs/features.md) |
| セットアップとFAQ | [使い始める](docs/start-here.md) |
| Windows・macOS・Linux・Docker配布 | [配布ガイド](docs/distribution.md) |
| Bunとvyl CLIを登録して起動する | [CLI導入ガイド](docs/install/cli.md) |
| API | [OpenAPI・公開API](docs/api/openapi.md) |
| 開発への参加 | [コントリビューション](docs/CONTRIBUTING.md) · [メンテナー募集](docs/maintainers.md) |
| v0.5.0など過去仕様 | [リリース履歴](docs/history/releases.md) |
| すべてのドキュメント | [ドキュメント索引](docs/README.md) |

## 開発に参加する

バグ報告、機能提案、コード・調査・翻訳の協力を歓迎します。[コントリビューションガイド](docs/CONTRIBUTING.md)をご覧ください。

## 謝辞

Vylineのロゴ・アイコンを制作してくださった [@yuz-mc](https://github.com/yuz-mc) さんに感謝します。[PR #294](https://github.com/vyline-dev/vyline/pull/294) のロゴ素材はCC BY 4.0で提供されています。アプリ用の各サイズ画像・Windows ICO・macOS ICNSは元のロゴから生成した派生形式です。著作権・ライセンス表記は [`logo/LICENCE`](logo/LICENCE) をご確認ください。

We would like to thank the developers of the earlier LINE client libraries, on whose work Vyline is built.

- [linejs](https://github.com/evex-dev/linejs) (TypeScript, MIT) — the reference for the protocol's method names and structure patterns. The PLANET call crypto module (`packages/protocol/stack/client/features/call/planet/crypto.ts`) comes from linejs's file of the same name. linejs itself is a TypeScript port of CHRLINE.
- [CHRLINE](https://github.com/DeachSword/CHRLINE) (Python) — an earlier LINE client library.
- [CHRLINE-PatchV2](https://github.com/k4zum4-sk/CHRLINE-PatchV2) (Python) — an earlier LINE client library.

## ライセンス

ソフトウェア本体はMIT（[LICENSE](LICENSE)）、ロゴ・アイコン素材は別途CC BY 4.0（[`logo/LICENCE`](logo/LICENCE)）です。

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

このプログラムは、ユーザーまたはインストール・操作する人が明示的に求めた場合を除き、他のネットワークシステムへ情報を転送しません。詳細は[プライバシーとデータ](docs/user-guide/privacy-and-data.md)をご覧ください。

## デプロイ

PaaS へはリポジトリ同梱のプリセットでデプロイできます。

<p align="center">
  <a href="docs/deployment/paas.md#flyio推奨"><img alt="Deploy to Fly.io" src="https://img.shields.io/badge/Deploy-Fly.io-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <a href="docs/deployment/paas.md#render"><img alt="Deploy to Render" src="https://img.shields.io/badge/Deploy-Render-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <a href="docs/deployment/paas.md#railway"><img alt="Deploy on Railway" src="https://img.shields.io/badge/Deploy-Railway-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <a href="cloudflare/README.md"><img alt="Deploy to Cloudflare" src="https://img.shields.io/badge/Deploy-Cloudflare-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
</p>

> [!WARNING]
> バックエンドを公開 URL にそのまま晒してはいけません。各プリセットの前提とセキュリティ要件は [PaaS へのデプロイ](docs/deployment/paas.md) を参照してください。
