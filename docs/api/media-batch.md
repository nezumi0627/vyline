# Media Batch API（複数メディア一括送信）

最終更新: 2026-12-27

## エンドポイント

```text
POST /api/line/{accountId}/send-media-batch
```

OpenAPI 仕様: `GET /openapi.json`（Swagger UI: `GET /docs`）

## Request

```json
{
  "chatMid": "c1efe9d6cf1848350bc91848a8a29963e",
  "items": [
    { "dataBase64": "<base64>", "mimeType": "image/png", "filename": "a.png", "mediaType": "image" },
    { "dataBase64": "<base64>", "mimeType": "image/png", "filename": "b.png", "mediaType": "image" }
  ]
}
```

| field | 型 | 必須 | 備考 |
| --- | --- | --- | --- |
| chatMid | string | ✓ | 送信先 (u.../c.../r...) |
| items | array | ✓ | 1〜32 件 |
| items[].dataBase64 | string | ✓ | 既定の上限は 15,000,000 Base64 文字（元データで約 11.4 MiB） |
| items[].mimeType | string |  | 既定 `image/png` |
| items[].filename | string |  | 既定 `screenshot.png` 等 |
| items[].mediaType | string |  | image/video/audio/file/gif（mimeType から推論可） |
| allowPlain | boolean / `"unsupported"` |  | 平文での送信の許可。`true` は理由を問わず、`"unsupported"` は相手が暗号化に非対応かサーバー側で無効なときだけ |

## Response

```json
{ "ok": true, "count": 2, "e2ee": false, "messageIds": ["…", "…"] }
```

`count` は送信を確認できたアイテム数で、送った数より少ないことがある。`messageIds` は平文で送ったときだけ付く。エラー時は `4xx` と `{ ok: false, error }`。

平文になるのに `allowPlain` の許可が足りないときは、送らずに 409 と `reason`（`peer-no-e2ee`・`server-disabled`・`encrypt-failed`・`multi-image`）を返す。2 枚以上の画像だけの一括送信は、E2EE が使える相手でも平文になるため、`true` が無ければ `multi-image` を返す。

既定では全アイテム合計 60,000,000 Base64 文字までです。上限は `VYLINE_MAX_MEDIA_BASE64_CHARS`、`VYLINE_MAX_MEDIA_BATCH_BASE64_CHARS`、`VYLINE_MAX_MEDIA_BATCH_ITEMS` で変更できます。

## 送信経路の内部動作

1. **E2EE 可能な相手/グループ** → `uploadMediaByE2EE`（OBS アップロード + `sendMessage` with chunks）。
   失敗時は sender key 再生成 / グループ鍵再作成して 1 回リトライ。
2. **plain 経路**（flow=1 チャット・BOT・E2EE 非対応）→ **OBS `/r/talk/m/reqseq` に連番 reqseq でアップロードし、LINE サーバ側がメッセージを生成する**（公式アプリと同じ経路）。
   thrift `sendMessage` を併用するとサーバ履歴に載らないため使用しないこと。
3. plain 経路のアップロード応答 `x-obs-oid` は生成メッセージ ID と一致するため、
   送信バイトをサーバー側の永続メディアストレージに保存し、自クライアントの再表示に使う。

## グルーピング表示

- 公式クライアントのアルバム（`contentMetadata.GID/GSEQ/GTOTAL`）の再現は未達。
  現状の UI は `sender + chatId + 30 秒窓` で連続 IMAGE をグルーピングするフォールバック実装。
- `relatedMessageId` / `messageRelationType` は E2EE 経路の `sendMessage` では付与されるが、
  reqseq 経路ではサーバ生成のため存在しない。詳細は
  `docs/analysis/multi-image-send-handoff.md` を参照。

## テスト

```bash
bun run test:media -- --chat c1efe9d6cf1848350bc91848a8a29963e --n 3
```

送信先は AGENTS.md の許可されたテスト先のみ。
