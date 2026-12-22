/**
 * chats/officials.ts — fetchChatsInner フェーズ H: 公式（BOT）判定。
 */

import { userTypeToNum } from "../contacts.js";

import type { Chat } from "@vyline/types";
import type { LineClient, UserIndex } from "./types.js";

export async function markOfficialChats(
  client: LineClient,
  result: Chat[],
  userByMid: UserIndex,
): Promise<void> {
  // 公式（BOT）判定: userByMid に無い直接トーク相手は getContactsV3 で userType を取得
  // （fetchUsers はユーザー友達のみで、公式/ボットは含まれない）
  const needType = result
    .filter((c) => c.kind === "direct" && c.mid.startsWith("u") && !userByMid.has(c.mid))
    .map((c) => c.mid)
    .slice(0, 60);
  if (needType.length) {
    for (let i = 0; i < needType.length; i += 10) {
      try {
        const res = await client.base.relation.getContactsV3({ mids: needType.slice(i, i + 10) });
        for (const r of res.responses ?? []) {
          const mid = String((r as { targetUserMid?: unknown }).targetUserMid);
          if (!mid) continue;
          const ut = userTypeToNum((r as { userType?: unknown }).userType);
          if (ut !== 2) continue;
          const c = result.find((x) => x.mid === mid);
          if (c) c.isOfficial = true;
        }
      } catch {
        /* 公式判定はベストエフォート */
      }
    }
  }
}
