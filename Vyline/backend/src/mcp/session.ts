/**
 * mcp/session.ts — MCP ツールが使う LINE セッションの管理。
 *
 * 保存済みアカウントのセッション復元 (loginWithToken) と、終了時の
 * トークン再保存・片付けを担う。バックエンドのストア群への動的 import
 * もここに集約し、mcp/server.ts はツール定義に専念する。
 */

const [lineClient, lineService, chatStore, tokenStore, sqliteStore] = await Promise.all([
  import("../line/clientManager.js"),
  import("../service/lineService.js"),
  import("../storage/chatStore.js"),
  import("../storage/tokenStore.js"),
  import("../storage/sqlite.js"),
]);

const sessionInflight = new Map<string, Promise<void>>();
const connectedAccounts = new Set<string>();
let cleanupTask: Promise<void> | undefined;

export { chatStore, lineClient, lineService, sqliteStore, tokenStore };
export async function requireAccount(
  accountId: string,
  allowedAccountIds?: readonly string[],
): Promise<void> {
  if (allowedAccountIds && !allowedAccountIds.includes(accountId)) {
    throw new Error("account is not allowed for this token");
  }
  const accounts = await tokenStore.loadTokens();
  if (!Object.hasOwn(accounts, accountId)) throw new Error("saved account not found");
}

export async function ensureSession(
  accountId: string,
  allowedAccountIds?: readonly string[],
): Promise<void> {
  await requireAccount(accountId, allowedAccountIds);
  if (connectedAccounts.has(accountId) && lineClient.getAuthToken(accountId)) return;
  const existing = sessionInflight.get(accountId);
  if (existing) return existing;

  const task = (async () => {
    await lineClient.loginWithToken(accountId);
    try {
      // ログイン処理中にアカウントが削除されていたら、復元した
      // セッションを破棄して資格情報を再保存させない。
      await requireAccount(accountId, allowedAccountIds);
    } catch (error) {
      lineClient.removeClient(accountId);
      throw error;
    }
    connectedAccounts.add(accountId);
  })();
  sessionInflight.set(accountId, task);
  try {
    await task;
  } catch (error) {
    connectedAccounts.delete(accountId);
    throw error;
  } finally {
    sessionInflight.delete(accountId);
  }
}

export async function closeVylineMcpSessions(): Promise<void> {
  if (cleanupTask) return cleanupTask;
  cleanupTask = (async () => {
    await Promise.allSettled([...sessionInflight.values()]);
    const accounts = [...connectedAccounts];
    const savedAccounts = await tokenStore.loadTokens();
    await Promise.all(
      accounts.map(async (accountId) => {
        // 終了処理中に削除されたアカウントの資格情報は再保存しない。
        if (!Object.hasOwn(savedAccounts, accountId)) {
          lineClient.removeClient(accountId);
          return;
        }
        const refreshedToken = lineClient.getAuthToken(accountId);
        try {
          if (refreshedToken) await tokenStore.saveToken(accountId, refreshedToken);
        } catch (error) {
          console.error("Vyline MCP token update failed for an account.");
        } finally {
          lineClient.removeClient(accountId);
        }
      }),
    );
    sqliteStore.closeSqlite();
  })();
  return cleanupTask;
}

