# Vyline のアップデート方法

最終更新: 2026-12-22

**安定版: 1.2.4** — [リリース一覧と各 OS の配布物](https://github.com/nezumi0627/vyline/releases/tag/v1.2.4)

## ソースから実行している場合

### 1 コマンドで更新

```bash
bun run update
```

内部で以下が順に実行されます:

1. `git pull --ff-only` — 本体の最新化
2. `bun install` — 依存関係の更新
3. `bun run build` — フロントエンド再ビルド

実行後、backend / frontend を再起動してください（`bun run dev` の再起動、または
`bun run server` のプロセス再起動）。

#### サブモジュールがあった版から更新するとき

1.2.4 以前の版など、サブモジュールがあった版からは、そのまま更新すると、止まるか、古いフォルダが残ります。最初に 1 度だけ、次を実行してください。

```bash
git submodule deinit --all
git checkout -- Vyline/packages/cli/src/index.ts   # Linux と macOS だけ
git pull --ff-only
bun install && bun run build
```

`git submodule deinit` は、`tools/` の中 (`tools/data/` の解析結果など) も消します。要るものは先に別の場所へ移してください。

#### `Vyline/` フォルダがあった版から更新するとき

`bun run update` で更新できます。サブモジュールがあった版なら、先に上の手順を行ってください。ログイン情報と履歴は移しません。`Vyline/backend/data/` か `Vyline/backend/storage/` にファイルがあれば、更新後もそこを使い続けるので、`Vyline/` フォルダを消さないでください。

次に当てはまる人は、更新の後に 1 度だけ作業が要ります。

- `vyl register` をした人: `bun run vyl register` をもう 1 度実行する
- `vyl snapshot schedule` をした人: `bun run vyl snapshot schedule daily` などをもう 1 度実行する (cron や systemd に登録したコマンドも書き換える)
- `.env` などに `Vyline/apps/desktop/dist` と書いた人: `src/desktop/dist` に直す
- Cloudflare 版を使う人: `Vyline/cloudflare/.dev.vars` を `cloudflare/` に移し、`npm install --prefix cloudflare --workspaces=false` を実行する

> [!TIP]
> `git pull` で競合が出た場合はローカル変更がないか確認してください。
> 設定・データ（`data/` と `storage/`、以前からの環境では `Vyline/backend/` の下）は git 管理外なので更新で失われません。

ソースから安定版 1.2.4 を使う場合は、最初に `git checkout v1.2.4` でタグを選びます。タグ上では `bun run update` を使わず、次の安定版へ移るときに新しいタグへ切り替えてください。

## Docker の場合

```bash
export VYLINE_IMAGE=ghcr.io/vyline-dev/vyline:v1.2.4
docker compose pull
docker compose up -d
```

ソースコードから再ビルドする場合は `docker compose up -d --build` を使います。

## Windows の場合

1.2.4 以前から更新するときは、新しい Setup.exe を一度手で実行してください。次の更新からは、以下の方法が使えます。

通知領域（タスクバー右端）の Vyline アイコンを右クリックして **更新を確認** を選びます。新しい版があると **Vyline 〈版〉 に更新** に変わり、選ぶと更新が始まります。アプリの更新画面の **更新して再起動** でも同じです。トレイから更新したときは、開いていた画面を再読み込みしてください。

公式インストーラーを取得して SHA-256 を検証し、Vyline を終了して置き換え、起動し直します。途中で失敗したときは前の版に戻します。履歴やログイン情報は `%APPDATA%\Vyline\` に残ります。

トレイアイコンは起動時と 1 日ごとにも更新を確認し、新しい版があれば通知します。今の版が Beta 版なら Beta 版、それ以外は Stable 版を確認します。

ポータブル版は自動で置き換えません。Vyline を終了し、新しい exe に置き換えてください。

## macOS の場合

GitHub ReleasesからCPUに合うZIPを取得します。Apple Silicon（M1以降）は `arm64`、Intel Macは `x64` です。`Vyline.app` を「アプリケーション」へ置き、起動します。アプリはそのMac内でサービスを起動し、ローカルブラウザを開きます。履歴やログイン情報は `~/Library/Application Support/Vyline/` に残ります。

更新時はVylineを終了して新しい `Vyline.app` に置き換えてください。データフォルダを削除しないでください。macOS版はad-hoc署名されていますがDeveloper ID署名・公証はなく、初回だけGatekeeperの確認が表示される場合があります。詳細は[配布ガイド](../distribution.md)を参照してください。

## 更新前のバックアップ（推奨)

- アプリ内: 設定 > 詳細・復元 > **VylineBackup** でスナップショット作成
- または `data/` と `storage/`（以前からの環境では `Vyline/backend/` の下）を Vyline 停止後にコピー

## 更新後の確認

更新後はアプリを開き、次を確認します:

- ログイン状態が維持されている（プロフィールが表示される）
- チャット一覧・メッセージ履歴が表示される
- 画像の送受信ができる

## うまくいかないとき

| 症状 | 対処 |
| --- | --- |
| `git pull` がサブモジュールのファイルで止まる | [サブモジュールがあった版から更新するとき](#サブモジュールがあった版から更新するとき) |
| 型エラーで build 失敗 | `rm -rf node_modules && bun install` 後に再試行 |
| 起動しない | `data/logs/backend-debug.log`（以前からの環境では `Vyline/backend/data/logs/`） を確認し Issue へ |

ロールバック:

本体が `Vyline/` フォルダの中にあった版まで戻すときは、先に環境変数 `VYLINE_DATA_DIR` と `VYLINE_STORAGE_DIR` に、今使っている `data` と `storage` の絶対パスを設定し、新しい版に戻した後もそのままにしてください。設定しないと、戻した版は別の空のデータで始まり、新しい版に戻してもそちらを使い続けます。

```bash
git log --oneline -5          # 戻りたいコミットを探す
git checkout <commit>
bun install && bun run build
```
