/**
 * lineService/stickers.ts — スタンプ/emoji カタログ。
 * pack メタ取得、owned package 列挙、catalog キャッシュ。
 */

import { LINEStruct } from "@vyline/protocol/stack/thrift";
import type { getClient } from "../../line/clientManager.js";
import { log, requireClient } from "./runtime.js";
import { TtlCache } from "./cache.js";
import { fetchPremiumStatus } from "./contacts.js";

// ─── Stickers / LINE emoji (sticon) catalog ───────────────────────────────

type CatalogStickerItem = {
  id: string;
  url: string;
  alt?: string;
  /** 動くスタンプ（パック単位で判定） */
  animated?: boolean;
};

type CatalogPack = {
  packageId: string;
  name: string;
  type: "sticker" | "emoji";
  tabUrl: string;
  items: CatalogStickerItem[];
};

type StickersCatalog = {
  premium: {
    active: boolean;
    planType?: string | number;
    validUntil?: number;
    onFreeTrial?: boolean;
    willExpire?: boolean;
  };
  stickerPacks: CatalogPack[];
  emojiPacks: CatalogPack[];
};

const DEFAULT_STICKER_PACKS = ["11537", "11538", "11539"];

const DEFAULT_EMOJI_PACKS = ["5ac1bfd5040ab15980c9b435"];

type StickerMeta = {
  packageId?: number | string;
  title?: Record<string, string> | string;
  stickers?: Array<{ id: number | string }>;
  hasAnimation?: boolean;
};

type SticonMeta = {
  productId?: string;
  orders?: Array<string | number>;
  altTexts?: Record<string, string>;
};

async function fetchJsonSafe<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function packTitle(title: StickerMeta["title"], fallback: string): string {
  if (!title) return fallback;
  if (typeof title === "string") return title;
  return title.ja || title.en || Object.values(title)[0] || fallback;
}

const PACK_META_TTL = 3_600_000; // 1h

/** null は「存在しないパック」の negative cache */
const packMetaCache = new TtlCache<CatalogPack | null>({ ttlMs: PACK_META_TTL, maxSize: 512 });

async function loadStickerPack(packageId: string): Promise<CatalogPack | null> {
  const cached = packMetaCache.freshEntry(`stk:${packageId}`);
  if (cached) return cached.value;
  const meta = await fetchJsonSafe<StickerMeta>(
    `https://stickershop.line-scdn.net/stickershop/v1/product/${packageId}/android/productInfo.meta`,
  );
  if (!meta?.stickers?.length) {
    packMetaCache.set(`stk:${packageId}`, null);
    return null;
  }
  const animated = Boolean(meta.hasAnimation);
  const result: CatalogPack = {
    packageId: String(meta.packageId ?? packageId),
    name: packTitle(meta.title, `スタンプ ${packageId}`),
    type: "sticker",
    tabUrl: `https://stickershop.line-scdn.net/stickershop/v1/sticker/${meta.stickers[0]!.id}/android/sticker.png`,
    items: meta.stickers.map((s) => {
      const id = String(s.id);
      return {
        id,
        url: animated
          ? `https://stickershop.line-scdn.net/stickershop/v1/sticker/${id}/ANDROID/sticker_animation.png`
          : `https://stickershop.line-scdn.net/stickershop/v1/sticker/${id}/android/sticker.png`,
        animated,
      };
    }),
  };
  packMetaCache.set(`stk:${packageId}`, result);
  return result;
}

async function loadEmojiPack(packageId: string): Promise<CatalogPack | null> {
  const cached = packMetaCache.freshEntry(`emoji:${packageId}`);
  if (cached) return cached.value;
  const meta = await fetchJsonSafe<SticonMeta>(
    `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${packageId}/ANDROID/meta.json`,
  );
  if (!meta?.orders?.length) {
    packMetaCache.set(`emoji:${packageId}`, null);
    return null;
  }
  const first = String(meta.orders[0]);
  const result: CatalogPack = {
    packageId: String(meta.productId ?? packageId),
    name: `絵文字 ${String(meta.productId ?? packageId).slice(0, 8)}`,
    type: "emoji",
    tabUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${packageId}/android/${first}.png`,
    items: meta.orders.map((oid) => {
      const id = String(oid);
      const alt = meta.altTexts?.[id];
      const item: CatalogStickerItem = {
        id,
        url: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${packageId}/android/${id}.png`,
      };
      if (alt) item.alt = alt;
      return item;
    }),
  };
  packMetaCache.set(`emoji:${packageId}`, result);
  return result;
}

async function listOwnedPackageIds(
  client: NonNullable<ReturnType<typeof getClient>>,
  shopId: string,
): Promise<string[]> {
  const locale = { language: "ja", country: "JP" };
  const ids: string[] = [];
  const seenIds = new Set<string>();
  const PAGE = 100;

  // getOwnedProductSummaries をページネーションで全件取得
  try {
    let offset = 0;
    let totalSize = Number.POSITIVE_INFINITY;
    while (offset < totalSize) {
      const owned = (await client.base.request.request(
        LINEStruct.getOwnedProductSummaries_args({
          shopId,
          offset,
          limit: PAGE,
          locale,
          request: {} as never,
        }),
        "getOwnedProductSummaries",
        4,
        true,
        "/TSHOP4",
      )) as Record<string, unknown>;

      // ProductSummaryList: { productList, totalSize, offset }
      // sticon の場合は sticonList に格納
      let list: Array<{ id?: string }> = [];
      const candidates = [
        (owned as Record<string, unknown>)?.productList,
        (owned as Record<string, unknown>)?.products,
        (owned as Record<string, unknown>)?.productSummaries,
        (owned as Record<string, unknown>)?.sticonList,
        ((owned as Record<string, unknown>)?.result as Record<string, unknown>)?.productList,
        ((owned as Record<string, unknown>)?.result as Record<string, unknown>)?.products,
      ];
      for (const c of candidates) {
        if (Array.isArray(c) && c.length > 0) {
          list = c as Array<{ id?: string }>;
          break;
        }
      }
      for (const p of list) {
        const id = String(p?.id ?? "");
        if (id && !seenIds.has(id)) {
          seenIds.add(id);
          ids.push(id);
        }
      }
      totalSize = Number((owned as Record<string, unknown>)?.totalSize ?? 0);
      if (list.length < PAGE) break;
      offset += PAGE;
      if (offset >= 1000) break; // safety cap
    }
    log.debug({ shopId, count: ids.length }, "getOwnedProductSummaries result");
  } catch (err) {
    log.debug(
      { shopId, err: err instanceof Error ? err.message : String(err) },
      "getOwnedProductSummaries failed",
    );
  }

  // getPurchasedProducts もページネーション
  try {
    let offset = 0;
    let totalSize = Number.POSITIVE_INFINITY;
    while (offset < totalSize) {
      const purchased = (await client.base.request.request(
        LINEStruct.getPurchasedProducts_args({
          shopId,
          offset,
          limit: PAGE,
          locale,
          request: {} as never,
        }),
        "getPurchasedProducts",
        4,
        true,
        "/TSHOP4",
      )) as {
        purchaseRecords?: Array<{ productDetail?: { id?: string } }>;
        totalSize?: number;
      };
      for (const rec of purchased?.purchaseRecords ?? []) {
        const id = String(rec?.productDetail?.id ?? "");
        if (id && !seenIds.has(id)) {
          seenIds.add(id);
          ids.push(id);
        }
      }
      totalSize = Number(purchased?.totalSize ?? 0);
      if ((purchased?.purchaseRecords ?? []).length < PAGE) break;
      offset += PAGE;
      if (offset >= 1000) break;
    }
  } catch (err) {
    log.debug(
      { shopId, err: err instanceof Error ? err.message : String(err) },
      "getPurchasedProducts failed",
    );
  }
  return ids;
}

const CATALOG_CACHE_TTL_MS = 10 * 60_000;

/** 所持スタンプ / LINE 絵文字 + プレミアム状態。10分間キャッシュ */
const catalogCache = new TtlCache<StickersCatalog>({ ttlMs: CATALOG_CACHE_TTL_MS, maxSize: 32 });

export async function fetchStickersCatalog(
  accountId: string,
  opts?: { force?: boolean },
): Promise<StickersCatalog> {
  const cached = catalogCache.get(accountId);
  if (!opts?.force && cached) {
    return cached;
  }

  const client = requireClient(accountId);

  const premium = await fetchPremiumStatus(accountId);

  const stickerIds = [
    ...DEFAULT_STICKER_PACKS,
    ...(await listOwnedPackageIds(client, "stickershop")),
  ];
  const emojiIds = [...DEFAULT_EMOJI_PACKS, ...(await listOwnedPackageIds(client, "sticonshop"))];

  const uniqueStickers = [...new Set(stickerIds)].slice(0, 40);
  const uniqueEmojis = [...new Set(emojiIds)].slice(0, 40);

  const stickerPacks = (await Promise.all(uniqueStickers.map((id) => loadStickerPack(id)))).filter(
    (p): p is CatalogPack => Boolean(p),
  );

  const emojiPacks = (await Promise.all(uniqueEmojis.map((id) => loadEmojiPack(id)))).filter(
    (p): p is CatalogPack => Boolean(p),
  );

  const result: StickersCatalog = { premium, stickerPacks, emojiPacks };
  catalogCache.set(accountId, result);

  log.info(
    {
      accountId,
      stickers: stickerPacks.length,
      emojis: emojiPacks.length,
      premium: premium.active,
    },
    "stickers catalog loaded",
  );

  return result;
}
