/**
 * api/line/restore.ts — api.line の デスクトップ復元・自己鍵。
 *
 * api/client.ts から挙動を変えずに切り出したもの。
 */

import { encodeParams, rpc, rpcJson } from "../http.js";
import type { e2eeRouter } from "../../../../backend/api/line/e2ee.js";
import type { restoreRouter } from "../../../../backend/api/line/restore.js";

const restore = rpc<typeof restoreRouter>("/line")[":accountId"].restore;
const selfKey = rpc<typeof e2eeRouter>("/line")[":accountId"].e2ee["self-key"];

export const lineRestore = {
  /** Desktop E2EE 鍵などから復元 */
  restoreFromDesktop: (accountId: string) =>
    rpcJson(restore.desktop.$post({ param: encodeParams({ accountId }) })),

  getRestoreStatus: (accountId: string) =>
    rpcJson(restore.status.$get({ param: encodeParams({ accountId }) })),

  /** E2EE 自己鍵の照合状態 (#541)。mismatch は自分の鍵がサーバと不一致。 */
  getSelfKeyStatus: (accountId: string) =>
    rpcJson(selfKey.$get({ param: encodeParams({ accountId }) })),

  /** E2EE 自己鍵の再確認。送信鍵の選び直しを行い、照合状態を返す（新規登録しない）。 */
  recheckSelfKey: (accountId: string) =>
    rpcJson(selfKey.recheck.$post({ param: encodeParams({ accountId }) })),

  /** Windows LINE Desktop の EDB/WAL 履歴をメモリ上で確認・復元 */
  getDesktopHistoryOptions: (accountId: string) =>
    rpcJson(restore.desktop.history.$get({ param: encodeParams({ accountId }) })),
  restoreDesktopHistory: (
    accountId: string,
    databaseId: string,
    acceptedMemoryScan: boolean,
    confirmedSameAccount: boolean,
  ) =>
    rpcJson(
      restore.desktop.history.$post({
        param: encodeParams({ accountId }),
        json: { databaseId, acceptedMemoryScan, confirmedSameAccount },
      }),
    ),
};
