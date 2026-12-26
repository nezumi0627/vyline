# OpenAPI / Swagger

最終更新: 2026-12-26

Vyline バックエンドは 2 種類の API を持つ。

| API | prefix | 認証 | 仕様 |
| --- | --- | --- | --- |
| 公開 REST API | `/v1` (`/api/v1`) | Bearer トークン | `src/backend/api/public.ts` |
| BFF（フロントエンド内部 API） | `/api` | ローカルセッション | `src/backend/api/routes.ts` から読む各ルーター |

設定・引継ぎ・診断ログも BFF API として実装されている。用途と入出力は [setup-account-handoff-debug.md](../setup-account-handoff-debug.md) を参照する。主な prefix は `/api/settings/accounts`、`/api/handoff`、`/api/diagnostics`。

## ルート

```txt
GET /docs            Swagger UI（両方の仕様を切り替え表示）
GET /swagger         同上（エイリアス）
GET /openapi.json    BFF API の OpenAPI 3.1 JSON
GET /openapi.yaml    公開 REST API の YAML
GET /openapi/v1.yaml /openapi.yaml へのリダイレクト
```

## GitHub Pages

- **Swagger UI**: **<https://vyline-dev.github.io/vyline/api/>**（`scripts/build-api-docs.ts`）
- **ランディングページ**: <https://vyline-dev.github.io/vyline/>（`scripts/build-landing.ts`）

どちらも `pages.yml` が、main で元のファイルが変わったときに公開する。

生成: `bun scripts/build-api-docs.ts <outdir>`（`bun install` が必要。サーバーは起動しない）

Swagger UI は CDN からスクリプトを読み込むため、オフライン環境では `/openapi.json` /
`/openapi.yaml` を直接確認すること。

## 変更フロー

仕様はルートの定義から作る（`src/backend/api/spec.ts`）。手で書く仕様のファイルは無い。

1. ルートを `createRouter().openapi(createRoute({ … }), handler)` で書く。共通の部品は `src/backend/api/openapi.ts` にある
2. パス・クエリ・本文は zod で書く。型・入力の検査・仕様は、そこから出る。検査で落ちると `{ ok: false, error }` の 400 を返す
3. `operationId`・`summary`・`tags` を書く。新しいタグは `spec.ts` に説明を足す
4. 認証など、本文を読む前に断る処理は、ルーターの `use()` かルートの `middleware` に書く。ハンドラーは検査の後に走る

応答の `zod` は型と仕様のためだけで、実行時には検査しない。
載せ忘れや `operationId` の重複は `src/backend/api/spec.test.ts` で落ちる。

## operationId 命名規約

**LINE プロトコルの関数名を尊重する。**

- 対応する LINE RPC がある場合 → canonicalName を使用
  （例: `sendMessage`, `unsendMessage`, `sendChatChecked`, `getMessageReadRange`,
  `getPreviousMessagesV2WithRequest`, `getProfile`, `getMessageBoxes`, `createChat`,
  `inviteIntoChat`, `blockContact` — RPC_DICTIONARY 参照）
- LINE に対応 RPC が無い場合（Vyline 拡張）→ camelCase、description に「Vyline 拡張」と明記
