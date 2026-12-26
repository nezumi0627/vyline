# Multi Account Design（複数アカウント分離）

最終更新: 2026-11-03

## 現状（安定版 1.2.4）

Vyline はログインセッションの `accountId` と、設定・引継ぎ・診断 API の LINE MID を用途ごとに使い分けます。設定を扱う API は MID を必須にし、別アカウントの設定を誤って読み書きしないようにしています。

| データ | パス | 分離 |
| --- | --- | --- |
| アカウント設定 | SQLite `account_settings`（`data/vyline.sqlite`） | ✅ MID ごと。1 項目を 1 行で保存する。旧 `data/accounts/<safe-mid>/settings.json` は初回移行元のみ |
| Setup 進捗 | アカウント設定の `setup` | ✅ MID ごと。途中再開・完了済み判定に使用 |
| 引継ぎ記録 | `data/accounts/<safe-mid>/handoff.json` | ✅ MID ごと。認証情報は含めない |
| 診断ログ | `data/logs/diagnostics-<safe-mid>.jsonl` | ✅ MID ごと。保存前にマスキング |
| Primary セッション / auth token | `data/accounts/<accountId>/credentials.json` | ✅ accountId ごと。Windows は DPAPI(CurrentUser) で暗号化して保存 |
| Protocol credential | SQLite `protocol_kv`（`data/vyline.sqlite`） | ✅ refresh token / channel token / E2EE・device credential を accountId ごとに分離。旧 `data/accounts/<accountId>/protocol.json` は初回移行元のみ |
| チャット / メッセージ DB | `data/accounts/<safe-id>/chatdb.sqlite`（旧 JSON は移行元として保持） | ✅ SQLite ファイル単位 |
| プロフィール等キャッシュ | `data/vyline-cache-{accountId}.json` | ✅ |
| 既読レンジ | `data/vyline-readRanges-{accountId}.json` | ✅ |
| 保存メディア | `storage/saved-media/{type}/...`（accountId + chatMid + messageId をハッシュ化） | ✅ キー単位 |
| メッセージ詳細ログ | `data/logs/message-log-{accountId}.jsonl` | ✅ |
| バックアップ | `data/backups/` (スナップショットに accountId を記録) | ✅ メタで分離 |
| プラグイン有効状態 | `data/plugins/installs.json`（プラグインごとの `enabled`） | ❌ アカウント単位ではない／プラグイン全体で有効/無効を切り替える |

バックエンドの全ストレージ API は第一引数に `accountId` を受け、
クライアント管理 (`clientManager`) もアカウントごとに client / ops loop / token watcher を持つ。
ログアウト時はタイマー・ループを確実に停止する（perf ブランチで修正済み）。

`safe-mid` はファイル名として安全な形式へ正規化した値です。パス結合は共有ユーティリティを通し、`..` などを含む外部入力をパスとして使いません。

## 設定のライフサイクル

1. ログイン直後、Vyline Setup が未完了なら 3 ステップ画面を表示する
2. 各ステップは `PATCH /api/settings/accounts/:mid/setup` で保存する
3. 完了時に `setup.completed` を記録し、次回は自動表示しない
4. 設定画面からはいつでも再実行・変更できる
5. アカウント切替時はチャット、既読、下書きなどの一時 UI 状態をクリアし、前アカウントの表示を残さない

設定は変えた項目だけを保存するため、2 台で同時に変えても、別の項目は両方残ります。同じ項目は、後からサーバーに届いたほうが残ります。読み込み時、値が無い項目と形の合わない項目は既定値になります。

ブラウザは設定の写しを持ち、サーバーにつながらない間の変更は、つながったときに送ります。サーバーの設定を読めるまで、既読は自動で送りません。サイドバーの幅や文字の大きさなど、端末ごとの設定はブラウザだけに保存します。どの項目をサーバーに置くかは `src/backend/service/preferencesSchema.ts` にあります。

## 移行方針

既存の accountId サフィックス付きストレージは、互換性を壊さないため継続して読み取ります。`storage/accountDirs.ts` を使う領域は、新レイアウトを優先し、旧フラットファイルを見つけた場合に新レイアウトへコピーします。元ファイルは削除しません。

旧 `data/tokens.json` は読み込み時に `data/accounts/<accountId>/credentials.json` へ遅延コピーします。旧ファイルは復旧用として削除せず、既存 `storage-<accountId>.json` 参照も維持します。新規セッションの protocol storage は SQLite `protocol_kv` を使います。旧 `data/accounts/<accountId>/protocol.json` は初回アクセス時に一度だけ `protocol_kv` へ移行する移行元で、もう書き込みません。

認証情報を別 PC へ引き継ぐ場合は通常の引継ぎ ZIP / VylineBackup へ混ぜず、専用の encrypted credential handoff を使用します。AES-256-GCM + PBKDF2-SHA256 で auth / refresh / channel / E2EE・device credential をまとめて暗号化し、passphrase は保存しません。詳細は [token-lifecycle.md](../analysis/token-lifecycle.md) を参照してください。

## セキュリティ上の注意

- 認証トークン、Cookie、E2EE 鍵、パスワード、秘密鍵は通常の引継ぎ ZIP / VylineBackup / 診断ログに含めない。移行が必要な場合だけ encrypted credential handoff を使う
- Windows のトークン暗号化は現在の Windows ユーザーに結び付く。別ユーザー・別 PC へファイルだけをコピーしても復号できない
- アカウント削除・全データ削除は、既存ストレージを含むため明示的なバックアップ確認を伴う別操作として扱う
- Web／サブデバイスからの接続は、そのブラウザのランダムなインストール ID と有効セッションの両方を検証する
