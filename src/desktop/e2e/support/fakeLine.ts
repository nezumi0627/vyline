/**
 * e2e/support/fakeLine.ts — E2E 用の偽 LINE サーバー
 *
 * Vyline のバックエンドが LINE へ送る thrift RPC に、同じ wire 形式で応える。
 * 友だち 1 人 (PEER) とのトークだけを持ち、本文は Letter Sealing で
 * 暗号化してやり取りする。テストからは /__fake/* で操作する。
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Thrift } from "../../../../packages/protocol/line-types/thrift.js";
import {
  createKeyPair,
  generateSharedSecret,
  getSHA256Sum,
} from "../../../../packages/protocol/src/e2ee/primitives.js";
import {
  type NestedArray,
  Protocols,
} from "../../../../packages/protocol/stack/base/thrift/readwrite/declares.js";
import { readThrift } from "../../../../packages/protocol/stack/base/thrift/readwrite/read.js";
import { writeThrift } from "../../../../packages/protocol/stack/base/thrift/readwrite/write.js";
import { ME, PEER, PEER_NAME } from "./people.js";

type Json = Record<string, unknown>;
type Field = {
  fid: number;
  name: string;
  type?: number;
  key?: number;
  struct?: string;
  list?: string | number;
  set?: string | number;
  map?: string | number;
};

const [port, dataDir] = process.argv.slice(2);
if (!port || !dataDir) throw new Error("usage: bun fakeLine.ts <port> <dataDir>");

/** LINE の構造体定義 (Thrift) に沿って、名前つきの値を wire 用の配列へ直す。 */
function encode(struct: string, value: Json): NestedArray {
  const fields = Thrift[struct] as Field[];
  for (const name of Object.keys(value)) {
    if (!fields.some((f) => f.name === name)) throw new Error(`${struct} has no field ${name}`);
  }
  const elementType = (t: string | number) =>
    typeof t === "number" ? t : Array.isArray(Thrift[t]) ? 12 : 8;
  const element = (t: string | number, v: unknown) =>
    elementType(t) === 12 ? encode(t as string, v as Json) : v;
  return fields
    .filter((f) => value[f.name] !== undefined)
    .map((f) => {
      const v = value[f.name];
      const items = f.list ?? f.set;
      if (items !== undefined) {
        const values = (v as unknown[]).map((e) => element(items, e));
        return [f.list === undefined ? 14 : 15, f.fid, [elementType(items), values]];
      }
      if (f.map !== undefined) return [13, f.fid, [f.key, elementType(f.map), v]];
      const type = f.struct ?? (f.type as number);
      return [elementType(type), f.fid, element(type, v)];
    }) as NestedArray;
}

const SELF_KEY_ID = 101;
const PEER_KEY_ID = 202;
const selfKey = createKeyPair();
const peerKey = createKeyPair();
const secret = generateSharedSecret(peerKey.privKey, selfKey.pubKey);

// 本人の秘密鍵は、公式 Desktop から取り込んだときと同じファイルで渡す。
writeFileSync(
  join(dataDir, "desktop-e2ee-keys.json"),
  JSON.stringify({
    mid: ME,
    keys: [
      {
        keyId: SELF_KEY_ID,
        privKey: selfKey.privKey.toString("base64"),
        pubKey: selfKey.pubKey.toString("base64"),
        e2eeVersion: 1,
      },
    ],
  }),
);

function int32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeInt32BE(value);
  return out;
}

/** 認証する付帯情報。取り違えに気づけるよう、本体の実装は使わず自前で組む。 */
function aad(to: string, from: string, fromKeyId: number, toKeyId: number): Buffer {
  const [specVersion, contentType] = [2, 0];
  return Buffer.concat([
    Buffer.from(to + from),
    ...[fromKeyId, toKeyId, specVersion, contentType].map(int32),
  ]);
}

function sealFromPeer(text: string): Buffer[] {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getSHA256Sum(secret, salt, "Key"), nonce);
  cipher.setAAD(aad(ME, PEER, PEER_KEY_ID, SELF_KEY_ID));
  const body = Buffer.concat([
    cipher.update(JSON.stringify({ text })),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return [salt, body, nonce, int32(PEER_KEY_ID), int32(SELF_KEY_ID)];
}

function openAtPeer(chunks: (string | Buffer)[]): string {
  const [salt, body, nonce] = chunks.map((c) => Buffer.from(c as string)) as [
    Buffer,
    Buffer,
    Buffer,
  ];
  const decipher = createDecipheriv("aes-256-gcm", getSHA256Sum(secret, salt, "Key"), nonce);
  decipher.setAAD(aad(PEER, ME, SELF_KEY_ID, PEER_KEY_ID));
  decipher.setAuthTag(body.subarray(-16));
  const plain = Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()]);
  return (JSON.parse(plain.toString()) as { text: string }).text;
}

const FIRST_REVISION = 1_000;
const messages: Json[] = [];
const operations: Json[] = [];
const sentTexts: string[] = [];
let nextMessageId = 600_000_000_000_000_001n;

function addMessage(message: Json): Json {
  const now = Date.now();
  const saved = {
    toType: 0,
    contentType: 0,
    hasContent: false,
    ...message,
    id: String(nextMessageId++),
    createdTime: now,
    deliveredTime: now,
    contentMetadata: { e2eeVersion: "2", contentType: "0", e2eeMark: "2" },
  };
  messages.push(saved);
  return saved;
}

function receive(text: string): void {
  const message = addMessage({ from: PEER, to: ME, chunks: sealFromPeer(text) });
  operations.push({
    revision: FIRST_REVISION + operations.length + 1,
    createdTime: message.createdTime,
    type: 26, // RECEIVE_MESSAGE
    message,
  });
}

function publicKey(mid: string): Json {
  const key = mid === ME ? { id: SELF_KEY_ID, pair: selfKey } : { id: PEER_KEY_ID, pair: peerKey };
  return { version: 1, keyId: key.id, keyData: key.pair.pubKey, createdTime: 1_700_000_000_000 };
}

async function sync(args: Json): Promise<Json> {
  const revision = Number((args.request as Json).lastRevision ?? 0);
  if (revision < FIRST_REVISION) {
    return { fullSyncResponse: { reasons: [0], nextRevision: FIRST_REVISION } };
  }
  const pending = () => operations.filter((op) => Number(op.revision) > revision);
  // 本物と同じ長ポール。新着が無ければ少し待ってから空で返す。
  for (let i = 0; i < 100 && pending().length === 0; i++) await Bun.sleep(50);
  return { operationResponse: { operations: pending(), hasMoreOps: false } };
}

const methods: Record<string, (args: Json) => unknown> = {
  getProfile: () => ({ mid: ME, displayName: "E2E 本人", regionCode: "JP" }),
  getE2EEPublicKeys: () => [publicKey(ME)],
  getE2EEPublicKey: (args) => publicKey(String(args.mid)),
  negotiateE2EEPublicKey: (args) => ({
    allowedTypes: [0],
    publicKey: publicKey(String(args.mid)),
    specVersion: 2,
  }),
  getAllContactIds: () => [PEER],
  getUserFriendIds: () => ({ userFriendMids: [PEER] }),
  getBlockedContactIds: () => [],
  getContactsV3: () => ({
    responses: [
      { targetUserMid: PEER, userType: 1, targetProfileDetail: { profileName: PEER_NAME } },
    ],
  }),
  getAllChatMids: () => ({ memberChatMids: [], invitedChatMids: [] }),
  getChats: () => ({ chats: [] }),
  getMessageBoxes: (args) => {
    const { minChatId, maxChatId } = args.messageBoxListRequest as Record<string, string>;
    if ((minChatId && PEER < minChatId) || (maxChatId && PEER > maxChatId)) {
      return { messageBoxes: [], hasNext: false };
    }
    const last = messages[messages.length - 1] as Json;
    return {
      messageBoxes: [
        {
          id: PEER,
          midType: 0,
          lastDeliveredMessageId: {
            deliveredTime: last.deliveredTime,
            messageId: BigInt(last.id as string),
          },
          unreadCount: 0,
          lastMessages: [last],
        },
      ],
      hasNext: false,
    };
  },
  // 履歴としては最初の 1 通だけを返す。以降の本文が再起動後も見えるなら、
  // それは Vyline 自身が保存したもの。
  getPreviousMessagesV2WithRequest: () => messages.slice(0, 1),
  getLastOpRevision: () => FIRST_REVISION + operations.length,
  sync,
  sendMessage: (args) => {
    const message = args.message as Json;
    const text = openAtPeer(message.chunks as (string | Buffer)[]);
    sentTexts.push(text);
    return addMessage({ from: ME, to: message.to, chunks: message.chunks });
  },
};

/** 番号つきの引数を、LINE の構造体定義に沿って名前つきへ直す。 */
function decode(struct: string, value: Json): Json {
  const out: Json = {};
  for (const field of (Thrift[struct] as Field[] | undefined) ?? []) {
    const v = value[field.fid];
    if (v === undefined) continue;
    const nested = field.struct !== undefined && Array.isArray(Thrift[field.struct]);
    out[field.name] = nested ? decode(field.struct as string, v as Json) : v;
  }
  return out;
}

async function rpc(request: Request): Promise<Response> {
  const body = Buffer.from(await request.arrayBuffer());
  const protocol = body[0] === 0x82 ? Protocols[4] : Protocols[3];
  const { data, _info } = readThrift(body, protocol);
  const name = _info.fname;
  const method = methods[name];
  const result: NestedArray = method
    ? encode(`${name}_result`, { success: await method(decode(`${name}_args`, data)) })
    : [[12, 1, encode("TalkException", { code: 0, reason: `fake LINE has no ${name}` })]];
  return new Response(new Uint8Array(writeThrift(result, name, protocol)));
}

addMessage({ from: PEER, to: ME, chunks: sealFromPeer("はじめまして") });

Bun.serve({
  hostname: "127.0.0.1",
  port: Number(port),
  idleTimeout: 60,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/__fake/receive") {
      receive(await request.text());
      return new Response();
    }
    if (pathname === "/__fake/sent") return Response.json(sentTexts);
    try {
      return await rpc(request);
    } catch (error) {
      console.error("fake LINE failed", pathname, error);
      return new Response(null, { status: 500 });
    }
  },
});
