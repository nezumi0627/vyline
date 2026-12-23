# Vyline プラグインシステム

最終更新: 2026-12-22

プラグインは zip で配布し、設定画面（プラグイン）または
`POST /api/plugins/install` からインストールする。旧プラグイン基盤
（vyline-plugin サブモジュール）は削除済みで、本書が現行仕様。

## パッケージ形式

zip のルートに次を置く。

- `manifest.json` — 下記マニフェスト
- エントリファイル（`main`、TypeScript / JavaScript）

```json
{
  "id": "dev.example.my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "何をするプラグインか",
  "author": { "name": "作者名", "url": "https://example.com" },
  "createdAt": "2026-12-02",
  "license": "MIT",
  "main": "index.ts",
  "permissions": ["messages:read"]
}
```

`id` は `^[a-z0-9][a-z0-9._-]{1,63}$`、`version` は semver が必須。
検証は `@vyline-dev/plugin-sdk` の `validateManifest` が担い、バックエンドと共有する。

## 整合性 (sha256)

sha256 はマニフェストの自己申告を信用しない。インストール時にバックエンドが
zip 実物から計測し、台帳 `data/plugins/installs.json` に記録する。zip 本体は
`data/plugins/<id>/plugin.zip` に保管し、起動（有効化）のたびに再計測して
台帳と照合する。展開済みのファイルも、この zip の中身と照合する。どちらかが
不一致なら有効化しない（入れ直すと直る）。zip に無いファイルが展開先に
増えていても検出しない。設定画面にはこの sha256 を表示する。

## 実行モデルと権限

- 実行はバックエンドと同一プロセスへの動的 import + 例外隔離 + ライフサイクル
  タイムアウト (15 秒)。サンドボックスではないため、**信頼できるプラグインのみ**
  インストールすること。
- 権限は capability 方式。宣言した権限に対応する API だけが `PluginContext`
  に現れる。
  - `messages:read` — `ctx.onMessage(handler)` で受信メッセージを受け取る
  - `settings:read` / `settings:write` — `ctx.settings.get/set`。
    保存先はプラグイン専用の `data/plugins/<id>/settings.json` で、
    アカウント設定とは分離されている
- プラグインはプラグイン全体で有効/無効を切り替える（アカウント単位ではない）。

## API

管理 API は端末ローカル専用（LAN モードでもローカル以外からは到達不可）。

| メソッド | パス | 内容 |
| --- | --- | --- |
| GET | `/api/plugins` | インストール済み一覧（作者・作成日・バージョン・sha256 等） |
| POST | `/api/plugins/install` | zip 本体を送ってインストールし、有効化する |
| POST | `/api/plugins/:id/enable` | 有効化 |
| POST | `/api/plugins/:id/disable` | 無効化 |
| DELETE | `/api/plugins/:id` | 削除 |

## サンプル

`examples/plugins/hello-vyline/` に最小サンプルがある。zip 化するときは
`manifest.json` と `index.ts` が zip ルートに来るように固める。
