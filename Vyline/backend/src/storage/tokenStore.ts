/**
 * tokenStore.ts
 *
 * authToken とセッションメタのアカウント別ローカル保存。
 * 保存先: <backend>/data/accounts/<accountId>/credentials.json
 * protocol storage: <backend>/data/accounts/<accountId>/protocol.json
 * 旧 data/tokens.json は読み込み・移行互換のみ。
 *
 * 秘密情報の保護:
 * - authToken は OS セキュアストレージが使える環境では DPAPI / Keychain /
 *   Secret Service で保護 (`authTokenProtected`) し、使えない環境では
 *   ストレージ暗号化鍵で暗号化 (`authTokenEncrypted`) して保存する。
 *   平文の authToken をファイルに書くことはない。
 * - refreshToken は protocol.json に `refreshTokenEncrypted` として暗号化
 *   保存する（旧来の平文 `refreshToken` は読み取り互換のみ）。
 * - 既存の平文エントリは読み取り時に受け入れ、次回保存時（および
 *   loadTokens 時の移行）に暗号化形式へ書き換える。移行に失敗しても
 *   トークンは読めるままにし、警告を出す（締め出し防止）。
 */

import { join } from "node:path";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { existsSync, type Dirent } from "node:fs";
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { childLogger } from "../logger.js";
import { protectSecret, unprotectSecret } from "./secureStore.js";
import { decryptValue, encryptValue } from "./storageKey.js";
import { writeJsonAtomic } from "./safeFile.js";
import { getDataDir } from "./dataDir.js";

const log = childLogger("tokenStore");

function tokensFile(): string {
  return join(getDataDir(), "tokens.json");
}
function accountsDir(): string {
  return join(getDataDir(), "accounts");
}
const HANDOFF_SCHEMA = "vyline-credential-handoff";
const HANDOFF_VERSION = 1;
/**
 * 新規ハンドオフ作成時のパスフレーズ要件（E2EE レビュー L4）。
 * 8 文字では PBKDF2 210,000 回でもオフライン総当りが現実的なため、
 * 12 文字以上＋2 種類以上の文字種を要求する。読み取り側には適用しない
 * （旧 8 文字バンドルの後方互換は importCredentialHandoff で維持）。
 */
export const HANDOFF_PASSPHRASE_MIN_LENGTH = 12;

export function validateHandoffPassphrase(passphrase: string): void {
  const length = [...passphrase].length;
  if (length < HANDOFF_PASSPHRASE_MIN_LENGTH) {
    throw new Error(`引き継ぎパスフレーズは${HANDOFF_PASSPHRASE_MIN_LENGTH}文字以上にしてください`);
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((pattern) =>
    pattern.test(passphrase),
  ).length;
  if (classes < 2) {
    throw new Error(
      "引き継ぎパスフレーズは英小文字・英大文字・数字・記号のうち2種類以上を含めてください",
    );
  }
}
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const credentialMutationTails = new Map<string, Promise<void>>();
const credentialDeletionGeneration = new Map<string, number>();

function assertSafeAccountId(accountId: string): string {
  if (
    typeof accountId !== "string" ||
    accountId.length < 1 ||
    accountId.length > 128 ||
    accountId === "." ||
    accountId === ".." ||
    !/^[A-Za-z0-9._:-]+$/.test(accountId)
  ) {
    throw new Error("invalid accountId");
  }
  return accountId;
}

export async function getProtocolTokenState(accountId: string): Promise<{
  hasRefreshToken: boolean;
  expire?: number;
}> {
  assertSafeAccountId(accountId);
  const path = storagePathForAccount(accountId);
  if (!existsSync(path)) return { hasRefreshToken: false };
  try {
    const protocol = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const refreshToken = protocol.refreshToken;
    const refreshTokenEncrypted = protocol.refreshTokenEncrypted;
    const expire = protocol.expire;
    return {
      hasRefreshToken:
        (typeof refreshToken === "string" && refreshToken.length > 0) ||
        (typeof refreshTokenEncrypted === "string" && refreshTokenEncrypted.length > 0),
      ...(typeof expire === "number" && Number.isFinite(expire) ? { expire } : {}),
    };
  } catch (err) {
    log.warn({ accountId, err }, "failed to inspect protocol token state");
    return { hasRefreshToken: false };
  }
}
let legacyTokenMutationTail: Promise<void> = Promise.resolve();

async function withCredentialMutation<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  const previous = credentialMutationTails.get(accountId) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(work);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  credentialMutationTails.set(accountId, tail);
  try {
    return await result;
  } finally {
    if (credentialMutationTails.get(accountId) === tail) credentialMutationTails.delete(accountId);
  }
}

async function removeLegacyToken(accountId: string): Promise<void> {
  const run = legacyTokenMutationTail
    .catch(() => undefined)
    .then(async () => {
      const legacyFile = tokensFile();
      if (!existsSync(legacyFile)) return;
      try {
        const parsed = JSON.parse(await readFile(legacyFile, "utf8")) as TokenMap;
        if (!Object.prototype.hasOwnProperty.call(parsed, accountId)) return;
        delete parsed[accountId];
        await writeJsonAtomic(legacyFile, parsed);
        await hardenCredentialFile(legacyFile, true);
      } catch (error) {
        log.warn({ error, accountId }, "failed to remove legacy token entry");
      }
    });
  legacyTokenMutationTail = run.then(
    () => undefined,
    () => undefined,
  );
  await run;
}

function accountDir(accountId: string): string {
  return join(accountsDir(), encodeURIComponent(assertSafeAccountId(accountId)));
}

function accountTokenFile(accountId: string): string {
  return join(accountDir(accountId), "credentials.json");
}

export function storagePathForAccount(accountId: string): string {
  return join(accountDir(accountId), "protocol.json");
}

interface TokenEntry {
  authToken: string;
  authTokenProtected?: string;
  /** ストレージ暗号化鍵 (storageKey.ts) で暗号化した authToken。 */
  authTokenEncrypted?: string;
  /** VylineFileStorage のパス */
  storageFile: string;
  savedAt: string;
  mid?: string;
  displayName?: string;
  picturePath?: string;
  statusMessage?: string;
  /** セッション発行時のデバイス種別。復元時に別端末種別へ化けるのを防ぐ。 */
  deviceMode?: string;
  /** access tokenが期限切れで、同じaccountIdの再認証が必要。 */
  reauthRequired?: boolean;
  premium?: {
    active: boolean;
    planType?: string | number;
    validUntil?: number;
    onFreeTrial?: boolean;
    willExpire?: boolean;
  };
}

type TokenMap = Record<string, TokenEntry>;

type SessionMeta = {
  storageFile?: string;
  mid?: string;
  displayName?: string;
  picturePath?: string;
  statusMessage?: string;
  deviceMode?: string;
  reauthRequired?: boolean;
  premium?: {
    active: boolean;
    planType?: string | number;
    validUntil?: number;
    onFreeTrial?: boolean;
    willExpire?: boolean;
  };
};

async function correctPrivateMode(
  path: string,
  mode: number,
  kind: "directory" | "credential file",
  required: boolean,
): Promise<void> {
  // POSIX modes are not an ACL boundary on Windows. Preserve the existing
  // DPAPI + user-profile ACL behavior instead of pretending chmod secures it.
  if (process.platform === "win32") return;
  try {
    await chmod(path, mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    if (required) throw error;
    log.warn({ error, path }, `could not tighten existing ${kind} permissions`);
  }
}

async function ensurePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  await correctPrivateMode(path, PRIVATE_DIRECTORY_MODE, "directory", true);
}

async function hardenCredentialFile(path: string, required = false): Promise<void> {
  if (!existsSync(path)) return;
  await correctPrivateMode(path, PRIVATE_FILE_MODE, "credential file", required);
}

async function ensureDataDir(): Promise<void> {
  const root = getDataDir();
  const created = !existsSync(root);
  await ensurePrivateDirectory(root);
  if (created) {
    log.debug({ dir: root }, "created data dir");
  }
  await ensurePrivateDirectory(accountsDir());
}

async function decodePersistedEntry(
  accountId: string,
  entry: TokenEntry,
): Promise<TokenEntry | undefined> {
  const targetStorage = storagePathForAccount(accountId);
  await ensurePrivateDirectory(accountDir(accountId));
  await hardenCredentialFile(accountTokenFile(accountId));
  await hardenCredentialFile(targetStorage);
  if (
    entry?.storageFile &&
    entry.storageFile !== targetStorage &&
    existsSync(entry.storageFile) &&
    !existsSync(targetStorage)
  ) {
    await hardenCredentialFile(entry.storageFile);
    await copyFile(entry.storageFile, targetStorage);
    await hardenCredentialFile(targetStorage, true);
    log.info({ accountId }, "migrated protocol storage into account directory");
  }
  if (entry?.authTokenProtected && typeof entry.authTokenProtected === "string") {
    const token = await unprotectSecret(entry.authTokenProtected);
    return { ...entry, authToken: token, storageFile: targetStorage };
  }
  if (entry?.authTokenEncrypted && typeof entry.authTokenEncrypted === "string") {
    // 復号に失敗したら throw する。呼び出し元の readTokens がアカウント単位で
    // catch し、警告を出して他のアカウントを隠さない（再ログインで復旧可能）。
    const token = await decryptValue(entry.authTokenEncrypted);
    return { ...entry, authToken: token, storageFile: targetStorage };
  }
  if (entry?.authToken && typeof entry.authToken === "string") {
    // 旧来の平文エントリ。読めるまま返し、保存時に暗号化形式へ移行する。
    return { ...entry, storageFile: targetStorage };
  }
  return undefined;
}

/**
 * 永続化する直前に authToken の平文を取り除き、保護済み形式だけを残す。
 * 優先順位: 既存の authTokenProtected / authTokenEncrypted を維持し、
 * なければ OS セキュアストレージを試し、使えなければストレージ暗号化鍵で
 * 暗号化する。Windows で DPAPI が失敗した場合は従来通り throw する。
 * 平文のままファイルへ書く経路は存在しない。
 */
type PersistedTokenEntry = Omit<TokenEntry, "authToken"> & { authToken?: string };

async function protectAuthTokenForPersist(
  accountId: string,
  entry: TokenEntry,
): Promise<PersistedTokenEntry> {
  if (entry.authTokenProtected || entry.authTokenEncrypted) {
    const { authToken: _plain, ...rest } = entry;
    return rest;
  }
  if (!entry.authToken) return entry;
  try {
    // OS キーリング側はアカウント単位のアイテムにする（既定のままでは全ア
    // カウントが同じアイテムに衝突する）。Windows の DPAPI は blob 方式の
    // ため options は無視される。
    const protectedValue = await protectSecret(entry.authToken, { account: accountId });
    const { authToken: _plain, ...rest } = entry;
    return { ...rest, authTokenProtected: protectedValue };
  } catch (error) {
    if (process.platform === "win32") throw error;
    const { authToken: _plain, ...rest } = entry;
    return { ...rest, authTokenEncrypted: await encryptValue(entry.authToken) };
  }
}

async function persistAccount(accountId: string, entry: TokenEntry): Promise<void> {
  await ensurePrivateDirectory(accountDir(accountId));
  const persisted = await protectAuthTokenForPersist(accountId, entry);
  const path = accountTokenFile(accountId);
  await writeJsonAtomic(path, persisted);
  await hardenCredentialFile(path, true);
}

export async function loadTokens(): Promise<TokenMap> {
  const { tokens, plaintextAuthTokenAccounts } = await readTokens(true);
  // 平文で残っているアカウント別ファイルを暗号化形式へ移行する。読み取りは
  // 既に済んでいるので、移行に失敗してもトークンは使えるまま（警告のみ）。
  for (const accountId of plaintextAuthTokenAccounts) {
    const entry = tokens[accountId];
    if (!entry) continue;
    try {
      await withCredentialMutation(accountId, async () => {
        await persistAccount(accountId, entry);
      });
      log.info({ accountId }, "migrated plaintext auth token to encrypted storage");
    } catch (err) {
      log.warn(
        { accountId, err },
        "failed to migrate plaintext auth token to encrypted storage; the token still works but remains unencrypted on disk",
      );
    }
  }
  return tokens;
}

// Writers already hold their account queue. They may read legacy metadata, but
// must not enqueue a nested migration that waits for the writer itself.
async function readTokens(migrateLegacy: boolean): Promise<{
  tokens: TokenMap;
  /** 平文 authToken のまま残っているアカウント別ファイル。loadTokens が移行する。 */
  plaintextAuthTokenAccounts: string[];
}> {
  await ensureDataDir();
  const cleaned: TokenMap = {};
  const plaintextAuthTokenAccounts: string[] = [];
  let accountDirs: Dirent[] = [];
  try {
    accountDirs = await readdir(accountsDir(), { withFileTypes: true });
  } catch (err) {
    log.warn({ err }, "failed to list account credential files");
  }
  for (const dir of accountDirs) {
    try {
      if (!dir.isDirectory()) continue;
      const id = assertSafeAccountId(decodeURIComponent(dir.name));
      const path = accountTokenFile(id);
      if (!existsSync(path)) continue;
      await ensurePrivateDirectory(accountDir(id));
      await hardenCredentialFile(path);
      const entry = JSON.parse(await readFile(path, "utf8")) as TokenEntry;
      const decoded = await decodePersistedEntry(id, entry);
      if (decoded) {
        cleaned[id] = decoded;
        if (
          typeof entry.authToken === "string" &&
          entry.authToken.length > 0 &&
          !entry.authTokenProtected &&
          !entry.authTokenEncrypted
        ) {
          plaintextAuthTokenAccounts.push(id);
        }
      }
    } catch (err) {
      log.warn({ err, accountDirectory: dir.name }, "failed to read account credential file");
    }
  }

  // Legacy shared tokens.json remains readable. Account files win, and a legacy
  // entry is migrated lazily without deleting the recoverable source file.
  const legacyFile = tokensFile();
  if (existsSync(legacyFile)) {
    try {
      await hardenCredentialFile(legacyFile);
      const parsed = JSON.parse(await readFile(legacyFile, "utf8")) as TokenMap;
      for (const [id, entry] of Object.entries(parsed)) {
        if (cleaned[id]) continue;
        const deletionGeneration = credentialDeletionGeneration.get(id) ?? 0;
        const decoded = await decodePersistedEntry(id, entry);
        if (decoded) {
          if ((credentialDeletionGeneration.get(id) ?? 0) !== deletionGeneration) continue;
          if (!migrateLegacy) {
            cleaned[id] = decoded;
            continue;
          }
          const migrated = await withCredentialMutation(id, async () => {
            if ((credentialDeletionGeneration.get(id) ?? 0) !== deletionGeneration) return;
            // A new login may have saved credentials while this legacy read was
            // pending. Its account file takes precedence over the old snapshot.
            if (existsSync(accountTokenFile(id))) {
              return decodePersistedEntry(
                id,
                JSON.parse(await readFile(accountTokenFile(id), "utf8")) as TokenEntry,
              );
            }
            const currentLegacy = JSON.parse(await readFile(legacyFile, "utf8")) as TokenMap;
            if (!Object.prototype.hasOwnProperty.call(currentLegacy, id)) return;
            if ((credentialDeletionGeneration.get(id) ?? 0) !== deletionGeneration) return;
            await persistAccount(id, decoded);
            return decoded;
          });
          // Deletion uses the same queue and will remove a preceding migration.
          // Never unlink outside it: that could remove a subsequent fresh login.
          if (migrated && (credentialDeletionGeneration.get(id) ?? 0) === deletionGeneration)
            cleaned[id] = migrated;
        }
      }
    } catch (err) {
      log.warn({ err }, "failed to parse legacy tokens.json");
    }
  }
  return { tokens: cleaned, plaintextAuthTokenAccounts };
}

function normalizeAuthToken(authToken: unknown): string | null {
  if (typeof authToken === "string" && authToken.trim()) return authToken.trim();
  if (authToken && typeof authToken === "object") {
    const obj = authToken as Record<string, unknown>;
    const access =
      (typeof obj.accessToken === "string" && obj.accessToken) ||
      (typeof obj.authToken === "string" && obj.authToken) ||
      (typeof obj.token === "string" && obj.token);
    if (access) return access;
  }
  return null;
}

export async function saveToken(
  accountId: string,
  authToken: unknown,
  meta?: SessionMeta,
): Promise<void> {
  const token = normalizeAuthToken(authToken);
  if (!token) {
    log.warn({ accountId }, "skip token save — empty authToken");
    return;
  }

  await withCredentialMutation(accountId, async () => {
    await ensureDataDir();
    const { tokens } = await readTokens(false);
    const existing = tokens[accountId];
    const entry: TokenEntry = {
      authToken: token,
      storageFile: storagePathForAccount(accountId),
      savedAt: new Date().toISOString(),
    };
    // 保護は persistAccount が行う。OS セキュアストレージが使えればそれを、
    // 使えなければストレージ暗号化鍵で暗号化する。平文では保存しない。
    const mid = meta?.mid ?? existing?.mid;
    const displayName = meta?.displayName ?? existing?.displayName;
    const picturePath = meta?.picturePath ?? existing?.picturePath;
    const statusMessage = meta?.statusMessage ?? existing?.statusMessage;
    const deviceMode = meta?.deviceMode ?? existing?.deviceMode;
    const premium = meta?.premium ?? existing?.premium;
    if (mid) entry.mid = mid;
    if (displayName) entry.displayName = displayName;
    if (picturePath) entry.picturePath = picturePath;
    if (statusMessage) entry.statusMessage = statusMessage;
    if (deviceMode) entry.deviceMode = deviceMode;
    // saveTokenは認証成功後だけ呼ばれるため、期限切れ状態を解除する。
    entry.reauthRequired = meta?.reauthRequired ?? false;
    if (premium) entry.premium = premium;
    tokens[accountId] = entry;
    await persistAccount(accountId, entry);
    log.info(
      { accountId, hasDisplayName: Boolean(entry.displayName), hasMid: Boolean(entry.mid) },
      "token saved",
    );
  });
}

export async function updateSessionMeta(accountId: string, meta: SessionMeta): Promise<void> {
  await withCredentialMutation(accountId, async () => {
    const { tokens } = await readTokens(false);
    const existing = tokens[accountId];
    if (!existing) return;
    if (meta.mid != null) existing.mid = meta.mid;
    if (meta.displayName != null) existing.displayName = meta.displayName;
    if (meta.picturePath != null) existing.picturePath = meta.picturePath;
    if (meta.statusMessage != null) existing.statusMessage = meta.statusMessage;
    if (meta.deviceMode != null) existing.deviceMode = meta.deviceMode;
    if (meta.reauthRequired != null) existing.reauthRequired = meta.reauthRequired;
    if (meta.premium != null) existing.premium = meta.premium;
    existing.savedAt = new Date().toISOString();
    await persistAccount(accountId, existing);
  });
}

export async function saveRefreshToken(
  accountId: string,
  refreshToken: string,
  expire?: number,
): Promise<void> {
  if (!refreshToken.trim()) throw new Error("refresh token is empty");
  const token = refreshToken.trim();
  await withCredentialMutation(accountId, async () => {
    await ensureDataDir();
    const path = storagePathForAccount(accountId);
    let protocol: Record<string, unknown> = {};
    if (existsSync(path)) {
      try {
        protocol = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      } catch {
        protocol = {};
      }
    }
    // refreshToken は protocol.json に暗号化して保存する。旧来の平文フィールド
    // が残っていたら消す（読み取り互換は getProtocolTokenState が持つ）。
    // biome-ignore lint/performance/noDelete: the plaintext field must be gone from the file.
    delete protocol.refreshToken;
    protocol.refreshTokenEncrypted = await encryptValue(token);
    if (typeof expire === "number" && Number.isFinite(expire)) protocol.expire = expire;
    await ensurePrivateDirectory(accountDir(accountId));
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(protocol), "utf8");
    await rename(temporary, path);
    await hardenCredentialFile(path, true);
    // protocol ストレージへの legacy import は初回アクセス時に一度だけ走る
    // ため、後からの refreshToken 保存が protocol.json だけに残って
    // protocol_kv へ届かないことがある。ライブ側もここで同期する。
    try {
      const { ProtocolSqliteStorage } = await import("./protocolSqliteStorage.js");
      const storage = new ProtocolSqliteStorage(accountId, path);
      await storage.set("refreshToken", token);
      if (typeof expire === "number" && Number.isFinite(expire)) {
        await storage.set("expire", expire);
      }
    } catch (err) {
      log.warn(
        { accountId, err },
        "refresh token saved to protocol.json but protocol storage sync failed",
      );
    }
  });
}

export async function deleteToken(accountId: string): Promise<void> {
  credentialDeletionGeneration.set(
    accountId,
    (credentialDeletionGeneration.get(accountId) ?? 0) + 1,
  );
  await withCredentialMutation(accountId, async () => {
    try {
      await unlink(accountTokenFile(accountId));
    } catch {
      // already absent
    }
    await removeLegacyToken(accountId);
    log.info({ accountId }, "token deleted");
  });
}

export interface CredentialHandoffBundle {
  schema: typeof HANDOFF_SCHEMA;
  version: typeof HANDOFF_VERSION;
  accountId: string;
  createdAt: string;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

function handoffKey(passphrase: string, salt: Buffer): Buffer {
  // 強度チェックは新規作成時（export）のみ。読み取り時は旧 8 文字バンドルも
  // 復号できるよう、ここでは長さ・文字種を検証しない。
  return pbkdf2Sync(passphrase, salt, 210_000, 32, "sha256");
}

/** Auth/refresh/channel tokens and protocol credentials as an encrypted portable bundle. */
export async function exportCredentialHandoff(
  accountId: string,
  passphrase: string,
): Promise<CredentialHandoffBundle> {
  validateHandoffPassphrase(passphrase);
  const entry = await getToken(accountId);
  if (!entry) throw new Error("保存済みセッションがありません");
  let protocol: Record<string, unknown> = {};
  if (existsSync(entry.storageFile)) {
    await hardenCredentialFile(entry.storageFile);
    protocol = JSON.parse(await readFile(entry.storageFile, "utf8")) as Record<string, unknown>;
  }
  const payload = JSON.stringify({
    authToken: entry.authToken,
    meta: {
      mid: entry.mid,
      displayName: entry.displayName,
      picturePath: entry.picturePath,
      statusMessage: entry.statusMessage,
      deviceMode: entry.deviceMode,
      premium: entry.premium,
    },
    protocol,
  });
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", handoffKey(passphrase, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  return {
    schema: HANDOFF_SCHEMA,
    version: HANDOFF_VERSION,
    accountId,
    createdAt: new Date().toISOString(),
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export async function importCredentialHandoff(
  bundle: CredentialHandoffBundle,
  passphrase: string,
  targetAccountId = bundle.accountId,
): Promise<void> {
  // 新規作成時の強度チェックはここでは行わない。12 文字要件の導入前に
  // 8 文字で作られたバンドルも読み取れるよう、復号は鍵導出のみで行う。
  if (bundle.schema !== HANDOFF_SCHEMA || bundle.version !== HANDOFF_VERSION) {
    throw new Error("未対応の引き継ぎファイルです");
  }
  const salt = Buffer.from(bundle.salt, "base64");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    handoffKey(passphrase, salt),
    Buffer.from(bundle.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(bundle.tag, "base64"));
  const raw = Buffer.concat([
    decipher.update(Buffer.from(bundle.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  const payload = JSON.parse(raw) as {
    authToken: string;
    meta?: SessionMeta;
    protocol?: Record<string, unknown>;
  };
  await saveToken(targetAccountId, payload.authToken, payload.meta);
  const target = storagePathForAccount(targetAccountId);
  await ensurePrivateDirectory(accountDir(targetAccountId));
  await writeJsonAtomic(target, payload.protocol ?? {});
  await hardenCredentialFile(target, true);
  // 引き継ぎ元が旧形式（平文 refreshToken）の場合、暗号化形式へ移行する。
  const importedProtocol = payload.protocol ?? {};
  if (
    typeof importedProtocol.refreshToken === "string" &&
    importedProtocol.refreshToken.length > 0
  ) {
    await saveRefreshToken(
      targetAccountId,
      importedProtocol.refreshToken,
      typeof importedProtocol.expire === "number" ? importedProtocol.expire : undefined,
    );
  }
}

export async function getToken(accountId: string): Promise<TokenEntry | undefined> {
  const tokens = await loadTokens();
  return tokens[accountId];
}

/** ログイン画面用のセッション一覧 */
export async function listSavedSessions(): Promise<
  Array<{
    accountId: string;
    savedAt: string;
    mid?: string;
    displayName?: string;
    picturePath?: string;
    statusMessage?: string;
    reauthRequired?: boolean;
    hasToken: boolean;
  }>
> {
  const tokens = await loadTokens();
  return Object.entries(tokens)
    .filter(([accountId]) => !accountId.endsWith(":content"))
    .map(([accountId, entry]) => {
      const row: {
        accountId: string;
        savedAt: string;
        mid?: string;
        displayName?: string;
        picturePath?: string;
        statusMessage?: string;
        reauthRequired?: boolean;
        premium?: TokenEntry["premium"];
        hasToken: boolean;
      } = {
        accountId,
        savedAt: entry.savedAt,
        hasToken: Boolean(entry.authToken || entry.authTokenProtected || entry.authTokenEncrypted),
      };
      if (entry.mid) row.mid = entry.mid;
      if (entry.displayName) row.displayName = entry.displayName;
      if (entry.picturePath) row.picturePath = entry.picturePath;
      if (entry.statusMessage) row.statusMessage = entry.statusMessage;
      if (entry.reauthRequired) row.reauthRequired = true;
      if (entry.premium) row.premium = entry.premium;
      return row;
    })
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
}
