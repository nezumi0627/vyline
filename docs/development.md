# Development Workflow

最終更新: 2026-11-03

---

## セットアップ

```powershell
# Bun 1.5 以上 (推奨環境・engines で強制はしない)
# https://bun.sh

git clone https://github.com/nezumi0627/vyline.git
cd vyline
bun install
bun run typecheck
```

backend / frontend の依存はルートの `package.json` にあり、`bun install` 一回で足りる。

---

## 開発サーバー

```powershell
bun run dev              # backend :3001 + frontend :5173
bun run dev:backend
bun run dev:frontend
```

---

## よく使うコマンド

```powershell
bun run typecheck
bun run lint
bun run test
bun run test:e2e                         # 偽の LINE につないだ画面の通しテスト (先に bun run build)
bunx playwright install chromium         # test:e2e の初回だけ
bun run db:generate --name <名前>        # vyline.sqlite の表を変えたとき (下の「データベースの表を変えるとき」)

# protocol stack 型定義
cd packages/protocol && bun run stack:types

# Desktop 調査
bun run vyline:delta

# Desktop 調査 (vyline-search をクローンしたフォルダで)
bun run check                     # Desktop のインストール版/実行版を確認
bun run versions                  # インストール済み Desktop の一覧
bun run update                    # Desktop を最新版へ更新
bun run find -- sendMessage --list-only --skip-setup
bun run focus -- sendMessage
```

---

## データベースの表を変えるとき

`vyline.sqlite` の表は `src/backend/storage/schema.ts` に [Drizzle](https://orm.drizzle.team/) で定義し、変更は起動後に初めて DB を開くときに当たる。

1. `schema.ts` を直す
2. `bun run db:generate --name <名前>` で差分の SQL を `src/backend/storage/migrations/` に作る
3. できた SQL を読み、`migrations/index.ts` に import を足す（配布版の実行ファイルに埋め込むため）

- 公開した SQL は書き換えない。直すときは、もう 1 つ作る
- 当てたかどうかは `migrations/meta/_journal.json` の `when` で見分けるので、`when` も変えない。並行する PR で前後しても、まだの SQL は飛ばさない
- 検索用の `chat_messages_fts_v1`（FTS5）と、`migrateOnce()` で行うデータの移行は手書きのまま
- オープンチャット（`square.sqlite`）と通話録音の DB は別のファイルで、対象外

---

## プロトコル機能を足すとき

1. [protocol/dictionary.md](./protocol/dictionary.md) で RPC 名を確認
2. vyline-search の `bun run find` で Desktop 検証
3. `protocol/src/domain/` に facade
4. `src/backend/service/lineService.ts` + `api/line.ts`
5. `dictionary/rpcMap.ts` + docs 更新

詳細: [CONTRIBUTING.md](./CONTRIBUTING.md)

---

## 環境変数

| 変数                     | 用途                                                                  | デフォルト                         |
| ------------------------ | --------------------------------------------------------------------- | ---------------------------------- |
| `VYLINE_DEVICE`          | `IOSIPAD` / `ANDROIDSECONDARY` / `DESKTOPWIN` / `DESKTOPMAC`          | `IOSIPAD`                          |
| `VYLINE_DATA_DIR`        | backend データ（token, storage, chatdb, feature-locks, vyline-cache） | `data/`                            |
| `VYLINE_STORAGE_DIR`     | 永続ストレージ（保存メディア、バックアップ等）                         | `storage/`                         |
| `VYLINE_CHAT_CACHE_ACCOUNTS` | 完全履歴をメモリに保持するアカウント数（LRU、dirty時は退避しない） | `1` |
| `VYLINE_CDN_CACHE_DIR`   | スタンプ / sticon CDN キャッシュ                                      | `storage/cache/cdn-cache/`         |
| `VYLINE_MEDIA_STORAGE_DIR` | 送信済み・取得済みメディアの永続ストレージ                     | `storage/saved-media/`             |
| `VYLINE_HOST`            | バックエンドの bind アドレス                                          | `127.0.0.1`（Docker は `0.0.0.0`） |
| `VYLINE_LAN_ACCESS`      | 同一LANのサブデバイス接続を有効化／未設定時は非 loopback bind で有効化・`false` はlocalhostのみ | `false`                            |
| `PORT`                   | バックエンドの listen ポート                                          | `3001`                             |
| `VYLINE_CORS_ORIGIN`     | CORS 許可オリジン（dev は 5173）。loopback で待ち受けるときは、ここに書いたホスト名も通す | `http://localhost:5173`            |
| `VYLINE_STATIC_DIR`      | 本番で配信するフロントビルドの場所                                    | `src/desktop/dist/`                |
| `VYLINE_LINE_ROOT`       | LINE Desktop インストールルート（`%LOCALAPPDATA%\LINE`）の上書き      | `%LOCALAPPDATA%\LINE`              |
| `VYLINE_DISABLE_WATCH`   | `1` で Desktop 更新監視（VylineUpdater watcher）を無効化              | 未設定（有効）                     |

> 以前の `Vyline/backend/data/` か `Vyline/backend/storage/` にファイルがあるときは、`data/` と `storage/` の代わりに `Vyline/backend/` の下を使い続ける。
> Docker Compose も同じ `data/` と `storage/` を使うので、ソースからの実行と同時に動かさない。分けるときは `VYLINE_DATA_DIR` と `VYLINE_STORAGE_DIR` を設定する。
> セルフホストの詳細は [selfhosting.md](./selfhosting.md) を参照。
> サブデバイスのQR接続は [サブデバイス接続ガイド](./subdevices.md) を参照。

ストレージ表示の「Vyline 使用量」は、キャッシュや保存メディアだけでなく、
`VYLINE_DATA_DIR` と `VYLINE_STORAGE_DIR` 配下の永続データも合算します。
両方が同じパスを指す場合は二重計上しません。

`VYLINE_MEDIA_CACHE_DIR` も旧設定として読み込まれますが、新規環境では
`VYLINE_MEDIA_STORAGE_DIR` を使用してください。

---

## バックエンドログ解説 (VylineUpdater)

`bun run dev:backend` で定期的に出る `VylineUpdater` ログはエラーではなく正常動作。

```text
[backend] INFO  [VylineUpdater] refreshed Desktop profile 26.4.2.3954 via scan
[backend] WARN  LINE Desktop updated — Vyline profile refreshed reason="ini-changed" appVersion="26.4.2.3954" xLineApplication="DESKTOPWIN\t26.4.2.3954\tWINDOWS\t10.0.26100-11NT"
```

### 何をしているか

Vyline は LINE サーバに送る `User-Agent` / `X-Line-Application` を実機の LINE Desktop と完全一致させる必要がある（不一致だと弾かれる）。`VylineUpdater` が起動時にインストール版 `LINE.exe` からプロファイル（`desktop-profile.json`）を確定し、以後はファイル監視で追従する。— `packages/protocol/src/updater/VylineUpdater.ts:118` / `src/backend/vyline/profileBridge.ts:28`

| ログ | 意味 |
| ---- | ---- |
| `refreshed Desktop profile 26.4.2.3954 via scan` | `LINE.exe` をスキャンして Desktop プロファイルを再生成した（`VylineUpdater.ts:208`）／`via scan` = PE スキャン、`via runtime` = 起動中 `LINE.exe` メモリダンプ |
| `LINE Desktop updated — Vyline profile refreshed` + `reason` | `watcher` が更新トリガーを検知して `refresh()` を呼んだ（`profileBridge.ts:57`）／`appVersion` が変わっていなければ再同期のみ |

### `reason` 一覧

`packages/protocol/src/updater/watcher.ts:30,42,50,58`

| `reason` | 監視対象 | パス |
| -------- | -------- | ---- |
| `ini-changed` | `LINE.ini` の更新 | `%LOCALAPPDATA%\LINE\Data\LINE.ini` (`desktop/paths.ts:25`) |
| `bin-folder-changed` | `bin/` 配下の変更（バージョン追加/削除） | `%LOCALAPPDATA%\LINE\bin\` |
| `update-log-changed` | 更新ログの変更 | `%LOCALAPPDATA%\LINE\bin\update_log.txt` |

監視は `fsWatch` + `pollIntervalMs: 30_000` のポーリング併用、発火は `debounceMs: 2_000` でまとめられる（`watcher.ts:32,88`）。LINE 本体が起動中は `LINE.ini` が頻繁に書き換わるため、同じバージョンで `ini-changed` が連続して出るのは正常。`WARN` は「気づけるように」意図的に上げているだけで異常ではない。

### 止めたい場合

開発中にログが騒がしい場合は一時的に無効化できるが、Desktop が自動更新された時にヘッダがズレるため常用は非推奨。

```powershell
$env:VYLINE_DISABLE_WATCH = "1"
bun run dev:backend
```

---

## 新規参入

[onboarding.md](./onboarding.md) のチェックリストから始める。
