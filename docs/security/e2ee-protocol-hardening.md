# E2EE プロトコル層ハードニング（M4・M5・M6・M7・L1・L2・L3）

- 対象レビュー: `~/workspace/vyline-fixes/e2ee-review-5yuim.md`（@5yuim「e2eが甘すぎる」指摘の検証、2026-12-21）
- 対象: `Vyline/packages/protocol`（サブモジュール `vyline-api`）と本ドキュメント
- 範囲外: H1・H2・H4・H5・M1（別 PR で対応）

## コードで直したもの

### M4 — サーバ鍵照合の fail-open を fail-closed に

`E2EE.verifyStoredKeyAgainstServer()` は以前、照合 RPC が例外を投げた場合や
keyId がサーバに無い場合に `true`（＝「正しい」）を返していた。
`decodeE2EEKeyV1()` はそれを信用して keychain 由来の鍵を保存していた。

修正後（`stack/base/e2ee/mod.ts`）：

- 照合 RPC が成功した場合のみ判定する。一致すれば `true`、公開鍵が違う場合と
  その keyId がサーバに無い場合は `false`。
- RPC 自体が失敗した場合は例外を伝播させる。「不明」を `true` とみなさない。
- `verifyStoredKeysAgainstServer()`（複数鍵を RPC 1 回で一括照合）を追加し、
  単鍵版はその委譲にした。
- `decodeE2EEKeyV1()` は照合 `false` の鍵を保存せず、`e2ee:keyMismatch`
  イベントを出して `undefined` を返す。
- `src/login/patchLogin.ts` のラッパー（ログイン時の実際の keychain 取り込み経路）
  も同じ照合を行う。不一致エントリは保存せず、照合不能時は未検証として保存する
  （下記の制約を参照）。フォールバック（ペア不整合時の先頭エントリ保存）も
  照合対象に含めた。

制約 — ログイン時は照合ができない場合がある:

- メールログインでは `decodeE2EEKeyV1` が authToken 取得前に走る（`/LF1` 取得直後、
  `confirmE2EELogin` 前）ため、`getE2EEPublicKeys()` を認証付きで呼べない。
- QR ログインでは `qrCodeLogin` の返却直後に `client.authToken` を立てるよう
  順序を変えた（`stack/base/login/mod.ts` の `requestSQR` / `requestSQR2`）ため、
  こちらでは照合が認証付きで走る。`registerE2EEKeyPair()` のフォールバックも
  同じく認証付きで走るようになった。
- 照合不能時に保存しないとログイン時の keychain 取り込み自体が壊れ、全履歴鍵が
  孤立する。そのため照合不能時は保存したうえで `e2ee:keyUnverified` イベントと
  ログで未検証を明示し、ログイン後の `ensureValidE2EEIdentity` によるサーバ照合
  に委譲する。同関数はサーバ一致鍵のみを送信鍵にするため、未検証の鍵が送信鍵に
  選ばれることはない。
- 残留リスク: 未検証の鍵が `e2eeKeys:{keyId}` に残る。ただしサーバが広告しない
  keyId 宛に正規クライアントが暗号化することはないため、実用上の露出は小さい。
  完全な除去にはログイン後の照合で不一致鍵を削除する処理が必要で、未実装
  （履歴鍵の扱いと切り分けが必要なため別途検討）。

イベント（現状、backend 側のリッスンは無く、ログ＋イベント発行まで。UI への
警告表示は今後の課題）:

| イベント | 意味 |
| --- | --- |
| `e2ee:keyMismatch` | 鍵がサーバ登録と不一致（保存しない） |
| `e2ee:keyUnverified` | 照合不能のため未検証で保存（事後検証に委譲） |
| `e2ee:groupKeyInvalid` | 下記 M5 の unwrap 検証失敗 |

### M6 — V1（AES-256-CBC、認証なし）復号は既定で拒否

`decryptE2EEMessageV1()` と、そこへ分岐する 3 経路
（`decryptE2EETextMessage` / `decryptE2EELocationMessage` /
`decryptE2EEDataMessage` の `specVersion !== "2"` 分岐）を変更した。

- 既定では V1 メッセージを拒否し、`E2EE_V1_UNSUPPORTED` エラーを投げる。
  呼び出し側は従来どおり復号失敗として扱い、平文に落ちることはない。
- 例外的に必要な場合（古い履歴の復号など）のみ環境変数
  `VYLINE_E2EE_ALLOW_V1=1` で明示的に許可する。
- 許可時もパディングエラー時の `setAutoPadding(false)` 再試行はやめた。
  単一試行のみで、パディング不正は例外になる。

互換性の確認:

- 現行 LINE クライアントは specVersion 2（AES-256-GCM）を送る。受信の主経路
  `letterSealing.ts` は GCM 専用で V1 をそもそも扱わないため、通常の受信に
  V1 は不要。V1 経路はプロトコルスタック側のフォールバックにのみ残っていた。
- 影響しうるのは V1 で暗号化された非常に古い履歴メッセージのみで、その場合は
  復号失敗として表示される（従来の「改変可能な平文を JSON として表示する」より安全）。
  必要なら `VYLINE_E2EE_ALLOW_V1=1` で旧動作に戻せる。

### L1 — デバッグログから鍵素材・平文を出さない

`e2eeLog()`（`VYLINE_E2EE_DEBUG=1` 時のみ出力）は以前、有効時に秘密鍵・公開鍵・
共有秘密・GCM 鍵・復号済み平文まで出していた。

- `redactE2EELogValue()` を `e2eeLog()` の出口に入れ、Buffer / Uint8Array と
  base64・hex らしい 24 文字以上の文字列を `{ bytes/length, sha256 }`
  （SHA-256 の先頭 16 桁）に置き換える。数値・短い文字列・keyId はそのまま残る。
- 平文 JSON 文字列は charset 判定をすり抜けるため、平文をログに出していた
  2 箇所（V1 / V2 の復号済みメッセージ）も呼び出し側で長さ＋ハッシュに直した。
- `VYLINE_E2EE_DEBUG` の意味は変わらない（既定オフ、有効時のみ出力）。
  有効時でも鍵素材・平文は出ない。

### L3 — レガシー非スコープ公開鍵キャッシュの読み取りを廃止

`e2eePublicKeys:{keyId}` はユーザーでスコープされておらず、別ユーザーの同
keyId 鍵を誤って使う余地があった。読み取りを 2 箇所とも廃止した。

- `stack/base/e2ee/mod.ts` の `getE2EELocalPublicKey()`（DM 受信）
- `src/e2ee/letterSealing.ts` の `resolvePeerPubKeyForUser()`（DM 受信の主経路）

以後はスコープ付き `e2eePublicKeys:peer:{mid}:{keyId}`（`pubCacheKeys.ts`）のみ
を使う。スコープ付きキャッシュに無ければ by-id RPC / negotiate で取り直す。

移行:

- レガシーキーへの書き込みは既に存在しなかった（grep で確認）ため、読み取り
  廃止で挙動が変わるのは「レガシーにしか鍵が無かった場合に RPC が 1 回増える」
  だけ。復号は壊れない。
- 既存のレガシーエントリは公開鍵のみで無害だが、storage に列挙 API が無く
  削除できないため残置する。新規書き込みはしない。
- 型定義 `stack/base/storage/kvTypes.ts` からもレガシーキーを除去した。

### M5 — グループ鍵ラップの緩和策（厳密な unwrap 検証）

グループ鍵ラップは認証なし・決定的 IV の AES-CBC で、wire 形式は LINE 仕様の
ため Vyline 単独では変えられない。代わりに unwrap 後の検証を厳密にした。

- `stack/base/e2ee/mod.ts` のグループ鍵取得経路と
  `src/login/groupE2EE.ts` の `tryUnwrapWithPriv()` の両方で、復号結果が
  Curve25519 スカラー 32B ちょうどかつ非ゼロであることを検査する。
  旧コードは 32B 以上なら先頭 32B を使っていたため、改変された暗号文が
  たまたま有効なパディングで復号された場合に不正な鍵を採用し得た。
- 検証失敗時は mod.ts 側は `E2EE_GROUP_KEY_INVALID` 例外＋
  `e2ee:groupKeyInvalid` イベント、groupE2EE.ts 側は `null`
  （次のローカル鍵の試行／最終的な unwrap 失敗へ）を返す。

できないこと（仕様制約）:

- unwrap 時点では「正しい鍵で復号できる既知メッセージ」が手元に無いため、
  レビュー提案の「unwrap 後に既知メッセージ 1 件の復号を試す」は実装していない。
- 改変の最終的な検出はメッセージ復号時の GCM タグ検証に依存する（V2 メッセージ
  ではタグ不一致で復号失敗になる）。本修正は「不正な鍵の採用」を狭めるもので、
  改変そのものの検出ではない。

## 仕様制約のため文書化のみ（コードの挙動は変えていない）

### M7 — メンバー変更でグループ鍵がローテーションされない

確認したこと:

- ローテーションの発火点はサーバエラー時（`E2EE_RECREATE_GROUP_KEY`）のみで、
  メンバー参加・退出を契機にした呼び出しはコード内に無い。
- LINE サーバがメンバー変更時にグループ鍵を回転・再配布するかは、コード・
  ドキュメント上に手がかりが無く未確認。
- 検知側の接点は既に存在する。`backend/src/service/lineService/sync.ts` が
  メンバー変更 op（`NOTIFIED_INVITE_INTO_CHAT` / `NOTIFIED_JOIN_CHAT` /
  `NOTIFIED_LEAVE_CHAT` / `NOTIFIED_KICKOUT_FROM_CHAT`）を検知して
  `membership` イベント（`invited` / `joined` / `left` / `kicked`）を出している。
  ここにフックすれば回転を発火できる。

設計提案（未実装）:

1. `left` / `kicked` を検知したら、そのグループの共有鍵を `recreateE2EEGroupKey()`
   で再作成する（退出者に旧鍵で新メッセージを読ませないため）。
   自動化するか、ユーザーへの再作成促進の通知に留めるかは要検討。
   自動化する場合、再作成の失敗・連打を防ぐ抑制（既存の `groupKeyWarm*` 参照）と、
   再作成後の送信可否の扱いを決めること。
2. `joined` を検知したら、新規参加者が参加前の履歴を読めないよう、参加後に
   同様の再作成を検討する（後方秘匿性）。ただし参加直後の再作成は
   `E2EE_RECREATE_GROUP_KEY` の連鎖を招く可能性があるため、参加者への鍵配布が
   完了してから行うこと。
3. 実装前の確認事項: メンバー変更の前後で `getLastE2EEGroupSharedKey` の
   `groupKeyId` が変わるか（＝サーバが既に回転しているか）を実機で観測する。
   サーバが既に回転しているなら Vyline 側の回転は不要で、むしろ二重回転による
   チャーンを招く。観測手順は「グループにメンバーを追加／退出させ、その前後で
   `getLastE2EEGroupSharedKey` を呼んで `groupKeyId` を比較する」。
4. 退出者が旧鍵を保持したままサーバから暗号文を取得できるかも未確認。
   通常、退出者はグループの新メッセージを受信できないため、実害は限定的と
   考えられるが、サーバ挙動の確認とあわせて検討すること。

### L2 — 鍵導出は素の SHA-256 連結（HKDF ではない）

`letterSealing.ts:378` の `SHA256(sharedSecret ‖ salt ‖ "Key")` とグループ鍵
ラップの同型の導出は、LINE との相互運用性のため wire 形式として固定されており、
変更しない。salt はメッセージ毎のランダム値であって KDF の salt ではなく、
用途分離は `"Key"` / `"IV"` という短いラベル頼りである。

方針（新規の暗号用途）:

- 新規の暗号用途では HKDF を使うこと。メディア経路の `deriveKeyMaterial()`
  （`stack/base/e2ee/mod.ts`、HKDF-SHA256、`info = "FileEncryption"`）が
  既存の実装例。`crypto.hkdf("sha256", ikm, salt, info, length)` を使い、
  `info` に用途とバージョンを含めること（例: `"vyline:<用途>:v1"`）。
- 本 PR では新規の暗号用途は追加していないため、HKDF の適用先はない。
  本節は方針の記録である。
- 既存の SHA-256 連結による導出（DM / グループメッセージの GCM 鍵、
  グループ鍵ラップ）は互換性のため変更しない。

## 環境変数

| 変数 | 既定 | 意味 |
| --- | --- | --- |
| `VYLINE_E2EE_ALLOW_V1` | 未設定（拒否） | `1` のときだけ V1（AES-256-CBC）復号を許可する |
| `VYLINE_E2EE_DEBUG` | 未設定（無効） | `1` で E2EE デバッグログを出す（鍵素材・平文は出ない） |

## 関連テスト

- `Vyline/packages/protocol/stack/base/e2ee/e2ee_protocol_hardening.test.ts`
  （M4 / M6 / L1 / L3 / M5 の mod.ts 側）
- `Vyline/packages/protocol/src/login/groupE2EE.test.ts`（M5 の unwrap 側）
- `Vyline/packages/protocol/src/login/patchLogin.test.ts`
  （M4 の keychain ラッパー側）
- `Vyline/packages/protocol/src/e2ee/letterSealing.test.ts`（L3 の受信側）
