/**
 * tokenStore.ts
 *
 * authToken とセッションメタのアカウント別ローカル保存。
 * 保存先: <backend>/data/accounts/<accountId>/credentials.json
 * protocol storage: SQLite `protocol_kv`（`protocolSqliteStorage.ts`）。
 * 旧 <backend>/data/accounts/<accountId>/protocol.json は初回アクセス時に
 * 一度だけ protocol_kv へ移行する移行元で、tokenStore からはもう書き込ま
 * ない。移行できない場合（破損した旧ファイルや SQLite 利用不可）は各関数
 * のフォールバックで新しいトークンを失わず、締め出しを防ぐ。
 * 旧 data/tokens.json は読み込み・移行互換のみ。移行済み・上位のアカウント
 * ファイルに置き換わったエントリはファイルから除き、空になったら
 * ファイル自体を削除する。復号できないエントリだけが残る。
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

import { join, resolve } from "node:path";
import { chmod, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync, type Dirent } from "node:fs";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  pbkdf2Sync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { MemoryStorage, type Storage } from "@vyline-dev/protocol/stack/storage";
import { ProtocolSqliteStorage } from "./protocolSqliteStorage.js";
import { childLogger } from "../logger.js";
import { deleteSecret, protectSecret, unprotectSecret } from "./secureStore.js";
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

function protocolStateFromValues(
  refreshToken: unknown,
  expire: unknown,
): { hasRefreshToken: boolean; expire?: number } {
  return {
    hasRefreshToken: typeof refreshToken === "string" && refreshToken.length > 0,
    ...(typeof expire === "number" && Number.isFinite(expire) ? { expire } : {}),
  };
}

/**
 * Last-resort read of the legacy protocol file (pre-unification behavior).
 * Used only when protocol_kv cannot be read at all, so the pre-refresh
 * decision keeps working while SQLite is unavailable.
 */
async function readLegacyProtocolTokenState(
  accountId: string,
  legacyPath: string,
): Promise<{
  hasRefreshToken: boolean;
  expire?: number;
}> {
  const path = legacyPath;
  if (!existsSync(path)) return { hasRefreshToken: false };
  try {
    const protocol = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const base = protocolStateFromValues(protocol.refreshToken, protocol.expire);
    return {
      ...base,
      hasRefreshToken:
        base.hasRefreshToken ||
        (typeof protocol.refreshTokenEncrypted === "string" &&
          protocol.refreshTokenEncrypted.length > 0),
    };
  } catch (err) {
    log.warn({ accountId, err }, "failed to inspect legacy protocol token state");
    return { hasRefreshToken: false };
  }
}

export async function getProtocolTokenState(accountId: string): Promise<{
  hasRefreshToken: boolean;
  expire?: number;
}> {
  assertSafeAccountId(accountId);
  const legacyPath = await protocolLegacyPath(accountId);
  const storage = new ProtocolSqliteStorage(accountId, legacyPath);
  try {
    // First access imports a legacy protocol.json into protocol_kv once,
    // so existing users migrate without re-login.
    return protocolStateFromValues(await storage.get("refreshToken"), await storage.get("expire"));
  } catch (err) {
    log.warn(
      { accountId, err },
      "protocol storage read failed; falling back to direct protocol_kv read",
    );
  }
  try {
    // The legacy import failed (e.g. corrupt protocol.json). Rows already
    // in protocol_kv are still readable without the import.
    return protocolStateFromValues(
      await storage.getDirect("refreshToken"),
      await storage.getDirect("expire"),
    );
  } catch (err) {
    log.warn(
      { accountId, err },
      "direct protocol_kv read failed; falling back to legacy protocol file",
    );
  }
  return readLegacyProtocolTokenState(accountId, legacyPath);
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

/**
 * 空になった旧 tokens.json を削除する。removeLegacyToken と同じ直列化
 * キューで動かすため、除去の書込みと削除が競合しない。エントリが残って
 * いる (復号できない等) 場合は何もしない。
 */
async function removeLegacyFileIfEmpty(): Promise<void> {
  const run = legacyTokenMutationTail
    .catch(() => undefined)
    .then(async () => {
      const legacyFile = tokensFile();
      if (!existsSync(legacyFile)) return;
      try {
        const parsed = JSON.parse(await readFile(legacyFile, "utf8")) as TokenMap;
        if (Object.keys(parsed).length > 0) return;
        await unlink(legacyFile);
        log.info("removed empty legacy tokens.json");
      } catch (error) {
        log.warn({ error }, "failed to remove empty legacy tokens file");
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

/**
 * Legacy protocol file path for the account. It is no longer a write
 * target: it is only the one-time migration source that
 * ProtocolSqliteStorage imports into protocol_kv on first access, and the
 * base for derived paths (ops cursor, content-secondary storage).
 */
export function storagePathForAccount(accountId: string): string {
  return join(accountDir(accountId), "protocol.json");
}

interface TokenEntry {
  authToken: string;
  authTokenProtected?: string;
  /** ストレージ暗号化鍵 (storageKey.ts) で暗号化した authToken。 */
  authTokenEncrypted?: string;
  /** Legacy protocol file path (one-time migration source for protocol_kv). */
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
  // A legacy protocol file at entry.storageFile is left in place: it is
  // the one-time migration source for ProtocolSqliteStorage (clientManager
  // passes it as the legacy path). tokenStore no longer copies it into the
  // account directory. The account-dir file wins when present (previous
  // precedence); otherwise the foreign path is preserved so its keys are
  // still imported instead of silently dropped.
  let legacyStorageFile = targetStorage;
  if (
    !existsSync(targetStorage) &&
    entry?.storageFile &&
    entry.storageFile !== targetStorage &&
    existsSync(entry.storageFile)
  ) {
    legacyStorageFile = entry.storageFile;
  }
  await hardenCredentialFile(legacyStorageFile);
  if (entry?.authTokenProtected && typeof entry.authTokenProtected === "string") {
    const token = await unprotectSecret(entry.authTokenProtected);
    return { ...entry, authToken: token, storageFile: legacyStorageFile };
  }
  if (entry?.authTokenEncrypted && typeof entry.authTokenEncrypted === "string") {
    // 復号に失敗したら throw する。呼び出し元の readTokens がアカウント単位で
    // catch し、警告を出して他のアカウントを隠さない（再ログインで復旧可能）。
    const token = await decryptValue(entry.authTokenEncrypted);
    // storageFile は #547 の移行元パスを維持する。targetStorage にすると
    // 外国パスの移行元が失われ、protocolLegacyPath が見失う。
    return { ...entry, authToken: token, storageFile: legacyStorageFile };
  }
  if (entry?.authToken && typeof entry.authToken === "string") {
    // 旧来の平文エントリ。読めるまま返し、保存時に暗号化形式へ移行する。
    // storageFile は #547 の移行元パスを維持する（外国パスが移行元の場合に限る）。
    return { ...entry, storageFile: legacyStorageFile };
  }
  return undefined;
}

/**
 * 鍵束の項目名。OS ユーザーで共有されるため、同じ accountId を使う別の
 * データの場所を上書きしないよう、場所も含める。読み取りは保存済みの
 * handle の名前で行うので、accountId だけの以前の項目もそのまま読める。
 */
function keyringAccount(accountId: string): string {
  const location = createHash("sha256").update(resolve(getDataDir())).digest("hex").slice(0, 16);
  return `${accountId}-${location}`;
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
    // Windows の DPAPI は blob 方式のため options は無視される。
    const protectedValue = await protectSecret(entry.authToken, {
      account: keyringAccount(accountId),
    });
    const { authToken: _plain, ...rest } = entry;
    return { ...rest, authTokenProtected: protectedValue };
  } catch (error) {
    if (process.platform === "win32") throw error;
    const { authToken: _plain, ...rest } = entry;
    return { ...rest, authTokenEncrypted: await encryptValue(entry.authToken) };
  }
}

/**
 * Resolve the legacy protocol file that ProtocolSqliteStorage should
 * import from for this account: the entry's preserved foreign path when
 * one exists, else the account-dir protocol.json path. Uses the
 * non-migrating read so it is safe inside a credential-mutation queue
 * (see the note above readTokens).
 */
async function protocolLegacyPath(accountId: string): Promise<string> {
  const { tokens } = await readTokens(false);
  return tokens[accountId]?.storageFile || storagePathForAccount(accountId);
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

  // Legacy shared tokens.json remains readable. Account files win. A legacy
  // entry is removed from the file once its account file holds the
  // credentials (migration, or a newer login that superseded it), and
  // the file itself is deleted once it holds no entries, so no
  // plaintext token copy is left behind. Entries that cannot be
  // decoded are kept as a recoverable source.
  const legacyFile = tokensFile();
  if (existsSync(legacyFile)) {
    try {
      await hardenCredentialFile(legacyFile);
      const parsed = JSON.parse(await readFile(legacyFile, "utf8")) as TokenMap;
      for (const [id, entry] of Object.entries(parsed)) {
        if (cleaned[id]) {
          // The account file already holds the winning credentials; the
          // legacy entry is redundant. Read-only callers (migrateLegacy
          // false) must not mutate the file.
          if (migrateLegacy) await removeLegacyToken(id);
          continue;
        }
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
          // Migration succeeded (or a newer login's account file won the
          // race inside the mutation): the account file holds the
          // credentials, so the plaintext legacy entry can go.
          if (migrated) await removeLegacyToken(id);
        }
      }
      await removeLegacyFileIfEmpty();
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

/**
 * Last-resort persistence for a fresh refresh token when SQLite is
 * unavailable: the legacy protocol.json atomic write. The file is no
 * longer a live store; this only preserves the token for the legacy-file
 * fallback read and manual recovery. Note the limit: if the one-time
 * import already ran, a token saved here is not re-imported automatically
 * — the file remains as the recoverable source until it is imported
 * manually or the account re-logs in.
 *
 * The token is stored as the encrypted `refreshTokenEncrypted` envelope
 * (#537), never as plaintext; the legacy import decrypts it on first access.
 */
async function writeLegacyRefreshToken(
  accountId: string,
  refreshToken: string,
  expire?: number,
): Promise<void> {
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
  protocol.refreshTokenEncrypted = await encryptValue(refreshToken);
  // the plaintext field must be gone from the file.
  delete protocol.refreshToken;
  if (typeof expire === "number" && Number.isFinite(expire)) protocol.expire = expire;
  await ensurePrivateDirectory(accountDir(accountId));
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(protocol), "utf8");
  await rename(temporary, path);
  await hardenCredentialFile(path, true);
}

export async function saveRefreshToken(
  accountId: string,
  refreshToken: string,
  expire?: number,
): Promise<void> {
  if (!refreshToken.trim()) throw new Error("refresh token is empty");
  const token = refreshToken.trim();
  const expireValue = typeof expire === "number" && Number.isFinite(expire) ? expire : undefined;
  await withCredentialMutation(accountId, async () => {
    await ensureDataDir();
    const storage = new ProtocolSqliteStorage(accountId, await protocolLegacyPath(accountId));
    try {
      // First access imports a legacy protocol.json into protocol_kv once;
      // the new values then overwrite the imported ones.
      await storage.set("refreshToken", token);
      if (expireValue !== undefined) await storage.set("expire", expireValue);
      return;
    } catch (err) {
      log.warn(
        { accountId, err },
        "protocol storage write failed; trying direct protocol_kv write",
      );
    }
    try {
      // The legacy import failed (e.g. corrupt protocol.json). The fresh
      // token must still land in protocol_kv; the import is retried on the
      // next normal access, so fixing the legacy file later still imports
      // its remaining keys.
      await storage.setDirect("refreshToken", token);
      if (expireValue !== undefined) await storage.setDirect("expire", expireValue);
      return;
    } catch (err) {
      log.warn(
        { accountId, err },
        "direct protocol_kv write failed; falling back to legacy protocol file",
      );
    }
    // 最終手段も平文は書かない (#537): protocol.json へは暗号化エンベロープ
    // (refreshTokenEncrypted) で保存する。取り込み時は ensureLegacyImported が復号する。
    await writeLegacyRefreshToken(accountId, token, expireValue);
  });
}

/**
 * Wait for any in-flight credential mutation for the account to settle,
 * without enqueueing a new one. Callers that decide based on the saved
 * state (e.g. removeClient's protocol wipe) must call this first: the
 * initial saveToken after login is fire-and-forget, so a logout right
 * after login would otherwise read "no saved session" while the save
 * is still queued and wipe rows the fresh session still needs.
 */
export async function waitForCredentialMutations(accountId: string): Promise<void> {
  await (credentialMutationTails.get(accountId) ?? Promise.resolve());
}

/**
 * How many times this account's credentials were deleted. watchAuthToken
 * captures the value at login; a later persist skips its save when the
 * generation moved, so a late profile-enrich or token-refresh write
 * cannot resurrect a session the user deleted mid-login.
 */
export function credentialDeletionGenerationFor(accountId: string): number {
  return credentialDeletionGeneration.get(accountId) ?? 0;
}

/** 鍵束に入れた authToken を消す。消せなくても、ファイルの削除は続ける。 */
async function deleteStoredSecret(accountId: string): Promise<void> {
  const path = accountTokenFile(accountId);
  if (!existsSync(path)) return;
  try {
    const entry = JSON.parse(await readFile(path, "utf8")) as Partial<TokenEntry>;
    if (typeof entry.authTokenProtected === "string") await deleteSecret(entry.authTokenProtected);
  } catch (err) {
    log.warn({ accountId, err }, "failed to remove the auth token from OS secure storage");
  }
}

export async function deleteToken(accountId: string): Promise<void> {
  credentialDeletionGeneration.set(
    accountId,
    (credentialDeletionGeneration.get(accountId) ?? 0) + 1,
  );
  await withCredentialMutation(accountId, async () => {
    await deleteStoredSecret(accountId);
    try {
      await unlink(accountTokenFile(accountId));
    } catch {
      // already absent
    }
    await removeLegacyToken(accountId);
    log.info({ accountId }, "token deleted");
  });
}

/**
 * Wipe the account's protocol credentials after its saved session is gone:
 * protocol_kv rows (refreshToken, E2EE keys, peer pins, …) for the account
 * and its content secondary namespace, plus the legacy protocol files and
 * the ops cursor. Best-effort per item: a corrupt legacy file or an
 * unavailable SQLite must never turn a session/account deletion into a
 * failure, and must never leave a half-wiped state unreported.
 *
 * Callers must only invoke this when no live client needs the rows anymore
 * (see removeClient / deleteAccountCredentials): a still-running client
 * refreshes its token from protocol_kv, so wiping under it would break the
 * live session. Chat history, message logs and media are not credentials
 * and are intentionally left alone.
 */
export async function deleteAccountProtocolData(accountId: string): Promise<void> {
  const base = storagePathForAccount(accountId);
  for (const namespace of [accountId, `${accountId}:content`]) {
    try {
      const storage = new ProtocolSqliteStorage(namespace, base);
      await storage.clearDirect();
    } catch (err) {
      log.warn(
        { accountId, namespace, err },
        "failed to clear protocol storage for deleted account",
      );
    }
  }
  for (const path of [base, `${base}.content-secondary`, `${base}.ops-cursor.json`]) {
    try {
      await unlink(path);
    } catch {
      // already absent
    }
  }
  log.info({ accountId }, "account protocol data deleted");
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
  // Protocol credentials now live in protocol_kv. Export them via
  // ProtocolSqliteStorage (first access imports a legacy protocol.json
  // once), falling back to the legacy file only if SQLite cannot serve.
  let protocol: Record<string, unknown> = {};
  try {
    const storage = new ProtocolSqliteStorage(accountId, entry.storageFile);
    const collected = new MemoryStorage();
    await storage.migrate(collected);
    protocol = collected.getAll() as Record<string, unknown>;
  } catch (err) {
    log.warn(
      { accountId, err },
      "protocol storage export failed; falling back to legacy protocol file",
    );
    if (existsSync(entry.storageFile)) {
      await hardenCredentialFile(entry.storageFile);
      protocol = JSON.parse(await readFile(entry.storageFile, "utf8")) as Record<string, unknown>;
    }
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
  const importedProtocol = payload.protocol ?? {};
  const storage = new ProtocolSqliteStorage(
    targetAccountId,
    storagePathForAccount(targetAccountId),
  );
  try {
    // Merge into protocol_kv (per-key upsert). Unlike the old whole-file
    // replace, keys not present in the bundle are kept; bundle keys win on
    // conflict. First access imports a legacy protocol.json once, so an
    // existing install keeps its keys unless the bundle overrides them.
    // storage.set encrypts at rest, so a plaintext refreshToken in the
    // bundle is stored encrypted (#537).
    for (const [key, value] of Object.entries(importedProtocol)) {
      if (value === undefined) continue;
      await storage.set(key, value as Storage["Value"]);
    }
  } catch (err) {
    log.warn(
      { accountId: targetAccountId, err },
      "protocol storage import failed; falling back to legacy protocol file",
    );
    const target = storagePathForAccount(targetAccountId);
    await ensurePrivateDirectory(accountDir(targetAccountId));
    // 平文は書かない (#537): 平文 refreshToken は暗号化エンベロープへ移す。
    const fallbackProtocol = { ...importedProtocol };
    if (
      typeof fallbackProtocol.refreshToken === "string" &&
      fallbackProtocol.refreshToken.length > 0
    ) {
      fallbackProtocol.refreshTokenEncrypted = await encryptValue(fallbackProtocol.refreshToken);
      // the plaintext field must be gone from the file.
      delete fallbackProtocol.refreshToken;
    }
    await writeJsonAtomic(target, fallbackProtocol);
    await hardenCredentialFile(target, true);
  }
}

export async function getToken(accountId: string): Promise<TokenEntry | undefined> {
  const tokens = await loadTokens();
  return tokens[accountId];
}

/**
 * 保存セッションがあるか。復号できない（鍵束がロック中など）ものも「ある」と
 * 数える。getToken は両者を区別しないため、削除の判断にはこちらを使う。
 */
export async function hasSavedSession(accountId: string): Promise<boolean> {
  if (existsSync(accountTokenFile(accountId))) return true;
  if (!existsSync(tokensFile())) return false;
  const legacy = JSON.parse(await readFile(tokensFile(), "utf8")) as TokenMap;
  return Object.hasOwn(legacy, accountId);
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
