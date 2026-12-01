/**
 * pushStore.ts
 *
 * VAPID 鍵と Web Push 購読の永続化。保存先はデータディレクトリの push/ 配下。
 * VAPID 秘密鍵はサーバー外に出さない（公開鍵だけを API で返す）。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDataDir } from "../storage/dataDir.js";
import { generateVapidKeys, type VapidKeys } from "./webPush.js";

export interface PushSubscriptionRecord {
  accountId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: string;
}

function pushDir(): string {
  return join(getDataDir(), "push");
}

async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(join(pushDir(), name), "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(name: string, value: unknown): Promise<void> {
  await mkdir(pushDir(), { recursive: true });
  const tmp = join(pushDir(), `${name}.tmp`);
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, join(pushDir(), name));
}

let vapidCache: VapidKeys | null = null;

export async function getVapidKeys(): Promise<VapidKeys> {
  if (vapidCache) return vapidCache;
  const stored = await readJson<VapidKeys | null>("vapid.json", null);
  if (stored?.publicKey && stored?.privateJwk) {
    vapidCache = stored;
    return stored;
  }
  const created = generateVapidKeys();
  await writeJson("vapid.json", created);
  vapidCache = created;
  return created;
}

async function readSubscriptions(): Promise<PushSubscriptionRecord[]> {
  const list = await readJson<PushSubscriptionRecord[]>("subscriptions.json", []);
  return Array.isArray(list) ? list : [];
}

export async function listSubscriptions(accountId: string): Promise<PushSubscriptionRecord[]> {
  return (await readSubscriptions()).filter((s) => s.accountId === accountId);
}

export async function addSubscription(record: PushSubscriptionRecord): Promise<void> {
  const list = await readSubscriptions();
  const next = list.filter((s) => s.endpoint !== record.endpoint);
  next.push(record);
  await writeJson("subscriptions.json", next);
}

export async function removeSubscription(accountId: string, endpoint: string): Promise<void> {
  const list = await readSubscriptions();
  const next = list.filter((s) => !(s.accountId === accountId && s.endpoint === endpoint));
  if (next.length !== list.length) await writeJson("subscriptions.json", next);
}
