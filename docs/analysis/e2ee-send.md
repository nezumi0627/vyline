# e2ee-send — 調査メモ

最終更新: 2026-08-24

確認ポイント:

- `encryptE2EEMessage` / `negotiateE2EEPublicKey`
- `E2EE_UPDATE_SENDER_KEY` → sender 鍵ローテート後再送

Vyline: `ensureE2EE.ts`, `e2ee/letterSealing.ts`, backend `lineService.ts`

## 実装方針 (2026-07 更新)

`lineService.sendMessage()` は linejs 標準の
「`e2ee: true` を渡して内部で `encryptE2EEMessage` → 自分自身を再帰呼び出し」
という実装には依存しない。代わりに `@vyline-dev/protocol` の
`encryptLetterSealingMessage()` で chunks を自前に組み立て、
`client.base.talk.sendMessage({ chunks, contentMetadata, relatedMessageId })`
を 1 回で呼ぶ明示的な実装に置き換えた。

- 暗号アルゴリズム自体 (AES-256-GCM, salt=16B, nonce=12B, AAD構成) は
  linejs / 公式クライアントと bit-for-bit 互換 — 相互運用性のため変更しない
- グループ宛の共有鍵解決は linejs の単一キャッシュではなく Vyline の
  by-id マルチキャッシュ (`login/groupE2EE.ts`) を直接使う
- `relatedMessageId` (返信) を含む thrift フィールドをそのまま渡せるようになった
  (以前は API 層で受け付けておらず、フロントは返信をテキスト先頭への引用埋め込みで代替していた)
- ネイティブ調査 (`source/desktop/recovered/src/native/sendMessage/README.md`)
  で確認した `encryptE2EEMessageInternal` の構造 (specVersion 0/1 チェック、
  contentType 分岐、`e2eeMark` 定数) と一致することを確認済み

## contentMetadata は暗号化されない（平文仕様、E2EE レビュー L7）

E2EE 送信で暗号化されるのはメッセージ本文（`chunks`）のみで、
`contentMetadata` は LINE プロトコル上つねに平文で送られる。
サーバー（および TLS 終端者）は本文を読めなくても、以下の情報は読める。
これは LINE の仕様であり、Vyline 単独で秘匿化することはできない
（メタデータを暗号化すると公式クライアントとの相互運用が壊れる）。
送信時に送られる平文メタデータの一覧：

| 送信種別 | 平文メタデータ | 用途（送らないと表示できない理由） |
| --- | --- | --- |
| テキスト（E2EE） | `REPLACE`（絵文字置換情報：置換位置と絵文字 ID） | 受信側が本文中の絵文字を描画するために必要。`send.ts:212` のコメント参照 |
| テキスト（ミュート時） | `NOTIFICATION_DISABLED="true"` | サーバー側で通知抑制を行うための指示 |
| スタンプ | `STKPKGID` / `STKID` / `STKVER` / `STKTXT`（`"[スタンプ]"`）/ `STKOPT="A"`（Premium のみ） | どのスタンプを表示するかの指定そのもの |
| LINE 絵文字 | `REPLACE` / `STICON_OWNERSHIP`（所持パック ID） | 絵文字の描画位置と所持確認に必要 |
| 組み合わせスタンプ | `CSSTKID` | 作成済み組み合わせスタンプの指定 |

不要なメタデータを送らない方針：上記はすべて受信側の描画・サーバー側の
通知制御に必要なもので、削減できるものはない。送信側が独自に付け足す
メタデータ（診断情報や内部 ID 等）を `contentMetadata` に載せてはならない。
本文・画像・音声などの中身は E2EE（`chunks`）またはメディア暗号化の対象で、
メタデータとは別に保護される。
