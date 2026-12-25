import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import type { Location, Message } from "@vyline-dev/protocol/line-types";
import { InternalError } from "../core/utils/error.js";
import * as LINETypes from "@vyline-dev/protocol/line-types";
import type { BaseClient } from "../core/mod.ts";
import { ContentType } from "../thrift/readwrite/struct.js";
import type { LooseType } from "@vyline-dev/protocol/loose-types";
import { createMediaMac, type MediaMacType } from "./mediaMac.js";
import {
  assertPeerPublicKey,
  x25519KeyPair,
  x25519PublicKey,
  x25519SharedSecret,
} from "./x25519.js";

interface GroupKey {
  privKey: string;
  keyId: number;
}

export class E2EE {
  readonly client: BaseClient;
  constructor(client: BaseClient) {
    this.client = client;
  }
  public verifyE2EEKeyPair(privKey: Buffer, registeredPubKey: Buffer): boolean {
    return x25519PublicKey(privKey).equals(registeredPubKey);
  }

  /**
   * keychain 由来の自己鍵をサーバ登録公開鍵と照合する。
   *
   * - サーバ応答が取得でき、keyId が登録済みで、秘密鍵から導出した公開鍵が
   *   一致する場合のみ true。
   * - 不一致（公開鍵が違う／その keyId がサーバに無い）の場合は false。
   * - サーバ応答自体が取得できない場合（ネットワーク障害・ログイン時の
   *   auth 前など）は例外を伝播させる。「不明」を true とみなさない。
   *   呼び出し側が「不明」時の扱い（保存しない／保存して事後検証に委譲する）
   *   を決める。{@link decodeE2EEKeyV1} 参照。
   */
  public async verifyStoredKeyAgainstServer(
    keyId: number | string,
    privKey: Buffer,
  ): Promise<boolean> {
    const results = await this.verifyStoredKeysAgainstServer([{ keyId, privKey }]);
    return results.get(String(keyId)) ?? false;
  }

  /**
   * 複数の自己鍵をサーバ登録公開鍵と一括照合する（RPC は1回）。
   * keyId -> 照合結果（true: 一致、false: 不一致またはサーバ未登録）。
   * getE2EEPublicKeys() 自体が失敗した場合は例外を伝播させる。
   */
  public async verifyStoredKeysAgainstServer(
    entries: Array<{ keyId: number | string; privKey: Buffer }>,
  ): Promise<Map<string, boolean>> {
    const registeredKeys = await this.client.talk.getE2EEPublicKeys();
    const registeredById = new Map<string, Buffer>();
    for (const key of registeredKeys) {
      const regKeyId = key.keyId ?? (key as unknown as { "2"?: number })[2];
      if (regKeyId == null) continue;
      const regKeyData = key.keyData ?? (key as unknown as { "4"?: string })[4];
      if (!regKeyData) continue;
      registeredById.set(String(regKeyId), decodePublicKeyBytes(regKeyData));
    }
    const results = new Map<string, boolean>();
    for (const { keyId, privKey } of entries) {
      const registeredPubKey = registeredById.get(String(keyId));
      results.set(
        String(keyId),
        registeredPubKey ? this.verifyE2EEKeyPair(privKey, registeredPubKey) : false,
      );
    }
    return results;
  }

  public async getE2EESelfKeyData(mid: string): Promise<LooseType> {
    try {
      const keyData = JSON.parse((await this.client.storage.get("e2eeKeys:" + mid)) as string);
      if (keyData && keyData.privKey && keyData.pubKey) return keyData;
    } catch (_e) {
      /* Do Nothing */
    }
    const keys = await this.client.talk.getE2EEPublicKeys();
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const keyId = key.keyId ?? (key as unknown as { "2"?: string })[2];
      const _keyData = await this.getE2EESelfKeyDataByKeyId(keyId);
      if (_keyData) {
        await this.saveE2EESelfKeyData(_keyData);
        return _keyData;
      }
    }
    throw new InternalError(
      "NoE2EEKey",
      "E2EE Key has not been saved, try register `saveE2EESelfKeyDataByKeyId` or use E2EE Login",
    );
  }
  public async getE2EESelfKeyDataByKeyId(keyId: string | number): Promise<LooseType> {
    try {
      return JSON.parse((await this.client.storage.get("e2eeKeys:" + keyId)) as string);
    } catch (_e) {
      /* Do Nothing */
    }
  }
  public async saveE2EESelfKeyDataByKeyId(keyId: string | number, value: LooseType) {
    await this.client.storage.set("e2eeKeys:" + keyId, JSON.stringify(value));
  }
  public async saveE2EESelfKeyData(value: LooseType) {
    await this.client.storage.set("e2eeKeys:" + this.client.profile?.mid, JSON.stringify(value));
  }
  public async getE2EELocalPublicKey(
    mid: string,
    keyId?: string | number | undefined,
  ): Promise<Buffer | GroupKey> {
    const toType = this.client.getToType(mid);

    if (toType === LINETypes.enums.MIDType.USER) {
      let key: string | undefined = undefined;
      const scopedPeerKey = `e2eePublicKeys:peer:${mid}:${keyId}`;
      if (keyId !== undefined) {
        key = (await this.client.storage.get(scopedPeerKey)) as string;
      }
      let receiverKeyData: LINETypes.E2EENegotiationResult;
      if (!key) {
        if (keyId !== undefined) {
          try {
            const pk = await this.client.talk.getE2EEPublicKey({
              mid,
              keyVersion: 1,
              keyId: Number(keyId),
            });
            const keyData = pk?.keyData ?? (pk as { 4?: Uint8Array | string })?.[4];
            if (keyData) {
              key = decodePublicKeyBytes(keyData).toString("base64");
              await this.client.storage.set(scopedPeerKey, key);
            }
          } catch {
            /* negotiate fallback */
          }
        }
      }
      if (!key) {
        receiverKeyData = await this.client.talk.negotiateE2EEPublicKey({ mid });
        const specVersion = receiverKeyData.specVersion;
        if (specVersion === -1) {
          throw new InternalError("Not support E2EE", `${mid}`);
        }
        const publicKey = receiverKeyData.publicKey;
        const receiverKeyId = publicKey.keyId;
        if (receiverKeyId == keyId) {
          key = Buffer.from(publicKey.keyData).toString("base64");
          await this.client.storage.set(scopedPeerKey, key);
        } else {
          throw new InternalError(
            "No E2EEKey",
            `E2EE key id ${keyId} not found on ${mid}, key id should be ${receiverKeyId}`,
          );
        }
      }
      return Buffer.from(key, "base64");
    } else {
      let key: string | undefined;
      key = (await this.client.storage.get(`e2eeGroupKeys:${mid}`)) as string;
      if (keyId && key) {
        const keyData = JSON.parse(key);
        if (keyId !== keyData["keyId"]) {
          this.e2eeLog("getE2EELocalPublicKeykeyIdMismatch", mid);
          key = undefined;
        } else {
          return keyData;
        }
      } else {
        key = undefined;
      }
      if (!key) {
        let e2eeGroupSharedKey: LINETypes.Pb1_U3 | undefined;
        try {
          e2eeGroupSharedKey = await this.client.talk.getLastE2EEGroupSharedKey({
            keyVersion: 2,
            chatMid: mid,
          });
        } catch (error) {
          if (error instanceof InternalError && error.data.code == "NOT_FOUND") {
            e2eeGroupSharedKey = await this.tryRegisterE2EEGroupKey(mid);
          } else {
            throw error;
          }
        }
        const groupKeyId = e2eeGroupSharedKey.groupKeyId;
        const creator = e2eeGroupSharedKey.creator;
        const creatorKeyId = e2eeGroupSharedKey.creatorKeyId;
        const receiverKeyId = e2eeGroupSharedKey.receiverKeyId;
        const encryptedSharedKey = Buffer.from(e2eeGroupSharedKey.encryptedSharedKey);
        const selfKey = Buffer.from(
          (await this.getE2EESelfKeyDataByKeyId(receiverKeyId))["privKey"],
          "base64",
        );
        const creatorKey = await this.getE2EELocalPublicKey(creator, creatorKeyId);

        const aesKey = this.generateSharedSecret(selfKey, creatorKey as Buffer);
        const aes_key = this.getSHA256Sum(Buffer.from(aesKey), "Key");
        const aes_iv = this.xor(this.getSHA256Sum(Buffer.from(aesKey), "IV"));

        this.e2eeLog("getE2EELocalPublicKeyAESInfo", {
          aes_key,
          aes_iv,
          encryptedSharedKey,
        });
        const decipher = crypto.createDecipheriv("aes-256-cbc", aes_key, aes_iv);
        const plainText = Buffer.concat([decipher.update(encryptedSharedKey), decipher.final()]);
        this.e2eeLog("getE2EELocalPublicKeyDecryptedLength", plainText.length);
        // M5 緩和策: グループ鍵ラップは認証なし AES-CBC のため、改変された暗号文が
        // たまたま有効なパディングで復号される場合がある。共有鍵は Curve25519
        // スカラー 32B のはずなので、長さ・非ゼロを厳密に検査し、不正な鍵を
        // 採用しない（改変検出時は例外にして呼び出し側の再取得に委ねる）。
        // wire 形式は LINE 仕様のため変えられない。完全な改変検出は
        // メッセージ復号時の GCM タグ検証に依存する。docs/security/e2ee-protocol-hardening.md 参照。
        if (plainText.length !== 32 || plainText.every((b) => b === 0)) {
          this.e2eeLog("getE2EELocalPublicKeyGroupKeyInvalid", {
            mid,
            keyId: groupKeyId,
            length: plainText.length,
          });
          this.client.emit("e2ee:groupKeyInvalid" as LooseType, {
            chatMid: mid,
            groupKeyId,
            reason: "unwrapped group key failed validation (length must be 32, non-zero)",
          });
          throw new InternalError(
            "E2EE_GROUP_KEY_INVALID",
            `unwrapped group key for ${mid} failed validation`,
          );
        }
        const decrypted = plainText.toString("base64");
        this.e2eeLog("getE2EELocalPublicKeyDecrypted", decrypted);
        const data = {
          privKey: decrypted,
          keyId: groupKeyId,
        };
        key = JSON.stringify(data);
        await this.client.storage.set(`e2eeGroupKeys:${mid}`, key);
        return data;
      }
      return JSON.parse(key);
    }
  }
  public async tryRegisterE2EEGroupKey(chatMid: string): Promise<LINETypes.Pb1_U3> {
    const e2eePublicKeys = await this.client.talk.getLastE2EEPublicKeys({
      chatMid,
    });
    const members: string[] = [];
    const keyIds: number[] = [];
    const encryptedSharedKeys: Buffer[] = [];
    const selfKeyId = e2eePublicKeys[this.client.profile!.mid].keyId;
    const selfKeyData = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
    if (!selfKeyData) {
      throw new InternalError(
        "NoE2EEKey",
        "E2EE Key has not been saved, try register `saveE2EESelfKeyDataByKeyId` or use E2EE Login",
      );
    }
    const selfKey = Buffer.from(selfKeyData.privKey, "base64");
    const private_key = crypto.randomBytes(32);
    for (const mid in e2eePublicKeys) {
      if (Object.prototype.hasOwnProperty.call(e2eePublicKeys, mid)) {
        const key = e2eePublicKeys[mid];
        members.push(mid);
        const { keyId, keyData } = key;
        keyIds.push(keyId);
        assertPeerPublicKey(mid, keyId, Buffer.from(keyData));

        const aesKey = this.generateSharedSecret(selfKey, Buffer.from(keyData));
        const aes_key = this.getSHA256Sum(Buffer.from(aesKey), "Key");
        const aes_iv = this.xor(this.getSHA256Sum(Buffer.from(aesKey), "IV"));
        const cipher = crypto.createCipheriv("aes-256-cbc", aes_key, aes_iv);
        const encryptedSharedKey = Buffer.concat([cipher.update(private_key), cipher.final()]);
        encryptedSharedKeys.push(encryptedSharedKey);
      }
    }
    return this.client.talk.registerE2EEGroupKey({
      keyVersion: 1,
      chatMid,
      keyIds,
      members,
      encryptedSharedKeys,
    });
  }
  public generateSharedSecret(privateKey: Buffer, publicKey: Buffer): Uint8Array {
    this.e2eeLog("generateSharedSecretKeyInfo", {
      privateKey: privateKey.length,
      publicKey: publicKey.length,
    });
    return x25519SharedSecret(privateKey, publicKey);
  }

  public xor(buf: Buffer): Buffer {
    const bufLength = Math.floor(buf.length / 2);
    const buf2 = Buffer.alloc(bufLength);
    for (let i = 0; i < bufLength; i++) {
      buf2[i] = buf[i] ^ buf[bufLength + i];
    }
    return buf2;
  }

  public getSHA256Sum(...args: (string | Buffer)[]): Buffer {
    const hash = crypto.createHash("sha256");
    for (let arg of args) {
      if (typeof arg === "string") {
        arg = Buffer.from(arg);
      }
      hash.update(arg);
    }
    return hash.digest();
  }

  public encryptAESECB(aesKey: Buffer, plainData: Buffer): Buffer {
    const cipher = crypto.createCipheriv("aes-256-ecb", aesKey, new Uint8Array(0));
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plainData), cipher.final()]);
  }

  private decryptKeyChainEntries(
    publicKey: Buffer,
    privateKey: Buffer,
    encryptedKeyChain: Buffer,
  ): Array<{ keyId?: number | string; privKey: Buffer; pubKey: Buffer }> {
    this.e2eeLog("decryptKeyChainKeyInfo", {
      decryptKeyChain: {
        publicKey: publicKey.toString("base64"),
        privateKey: privateKey.toString("base64"),
        encryptedKeyChain: encryptedKeyChain.toString("base64"),
      },
    });
    const sharedSecret = this.generateSharedSecret(privateKey, publicKey);
    const aesKey = this.getSHA256Sum(Buffer.from(sharedSecret), "Key");
    const aesIv = this.xor(this.getSHA256Sum(Buffer.from(sharedSecret), "IV"));
    const decipher = crypto.createDecipheriv("aes-256-cbc", aesKey, aesIv);
    decipher.setAutoPadding(false);
    const keychainData = Buffer.concat([decipher.update(encryptedKeyChain), decipher.final()]);
    this.e2eeLog("decryptKeyChainBinKeyInfo", {
      binkey: keychainData.toString("hex"),
    });
    const rawEntries = (this.client.thrift.readThriftStruct(keychainData)[1] ?? []) as Array<
      Record<number, unknown>
    >;
    const entries: Array<{ keyId?: number | string; privKey: Buffer; pubKey: Buffer }> = [];
    for (const raw of rawEntries) {
      if (!raw?.[4] || !raw?.[5]) continue;
      entries.push({
        ...(raw[2] != null ? { keyId: raw[2] as number | string } : {}),
        pubKey: decodePublicKeyBytes(raw[4] as string | Uint8Array),
        privKey: decodePublicKeyBytes(raw[5] as string | Uint8Array),
      });
    }
    return entries;
  }

  public async decodeE2EEKeyV1(
    rawInput: LooseType,
    secret: Buffer,
  ): Promise<
    | {
        keyId: LooseType;
        privKey: Buffer;
        pubKey: Buffer;
        e2eeVersion: LooseType;
      }
    | undefined
  > {
    let data: LooseType = rawInput;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return undefined;
      }
    }
    if (
      data &&
      typeof data === "object" &&
      !data.encryptedKeyChain &&
      typeof data.e2eeInfo === "string"
    ) {
      try {
        data = JSON.parse(data.e2eeInfo);
      } catch {
        return undefined;
      }
    }
    if (!data?.encryptedKeyChain) return undefined;

    const encryptedKeyChain = Buffer.from(data.encryptedKeyChain, "base64");
    const metadataKeyId = data.keyId;
    const publicKey = Buffer.from(data.publicKey, "base64");
    const e2eeVersion = data.e2eeVersion;
    const entries: Array<{ keyId?: number | string; privKey: Buffer; pubKey: Buffer }> =
      Object.hasOwn(this, "decryptKeyChain")
        ? (() => {
            const [privKey, pubKey] = this.decryptKeyChain(publicKey, secret, encryptedKeyChain);
            return [{ keyId: metadataKeyId, privKey, pubKey }];
          })()
        : this.decryptKeyChainEntries(publicKey, secret, encryptedKeyChain);

    const candidates: Array<{
      keyId: number | string;
      privKey: Buffer;
      pubKey: Buffer;
      derivedPub: Buffer;
    }> = [];
    for (let idx = 0; idx < entries.length; idx++) {
      const entry = entries[idx]!;
      const entryKeyId = entry.keyId ?? (entries.length === 1 ? metadataKeyId : undefined);
      const derivedPub = x25519PublicKey(entry.privKey);
      if (!derivedPub.equals(entry.pubKey)) {
        this.e2eeLog("decodeE2EEKeyV1KeyMismatch", {
          keyId: entryKeyId ?? idx,
          derivedPub: derivedPub.toString("base64"),
          chainPub: entry.pubKey.toString("base64"),
        });
        this.client.emit("e2ee:keyMismatch" as LooseType, {
          keyId: entryKeyId ?? idx,
          reason: "privKey does not derive to pubKey in chain",
        });
        continue;
      }
      if (entryKeyId == null) continue;
      candidates.push({
        keyId: entryKeyId,
        privKey: entry.privKey,
        pubKey: entry.pubKey,
        derivedPub,
      });
    }
    if (candidates.length === 0) return undefined;

    // サーバ登録公開鍵と一括照合する（RPC 1回）。
    // 照合不能（ログイン時の auth 前で getE2EEPublicKeys が呼べない場合や一時的なネットワーク障害）は
    // M4 方針に従い keyUnverified を emit して保存し、ログイン後の ensureValidE2EEIdentity に委譲する。
    let registeredById: Map<string, Buffer> | null = null;
    try {
      const registeredKeys = await this.client.talk.getE2EEPublicKeys();
      registeredById = new Map<string, Buffer>();
      for (const key of registeredKeys) {
        const regKeyId = key.keyId ?? (key as unknown as { "2"?: number })[2];
        if (regKeyId == null) continue;
        const regKeyData = key.keyData ?? (key as unknown as { "4"?: string })[4];
        if (!regKeyData) continue;
        registeredById.set(String(regKeyId), decodePublicKeyBytes(regKeyData));
      }
    } catch (error) {
      const errText = error instanceof Error ? error.message : String(error);
      for (const c of candidates) {
        this.e2eeLog("decodeE2EEKeyV1ServerVerifyUnavailable", {
          keyId: c.keyId,
          error: errText,
        });
        this.client.emit("e2ee:keyUnverified" as LooseType, {
          keyId: c.keyId,
          reason: "server verification unavailable; deferred to post-login check",
        });
      }
      registeredById = null;
    }

    const anyServerMatched =
      registeredById !== null &&
      candidates.some((c) => {
        const reg = registeredById.get(String(c.keyId));
        return reg ? this.verifyE2EEKeyPair(c.privKey, reg) : false;
      });

    let preferred:
      | { keyId: LooseType; privKey: Buffer; pubKey: Buffer; e2eeVersion: LooseType }
      | undefined;
    let latestValid:
      | { keyId: LooseType; privKey: Buffer; pubKey: Buffer; e2eeVersion: LooseType }
      | undefined;

    for (const c of candidates) {
      if (registeredById !== null) {
        const regPub = registeredById.get(String(c.keyId));
        const isMetadataTarget = String(c.keyId) === String(metadataKeyId);
        if (regPub) {
          if (!this.verifyE2EEKeyPair(c.privKey, regPub)) {
            this.e2eeLog("decodeE2EEKeyV1ServerKeyMismatch", {
              keyId: c.keyId,
              derivedPub: c.derivedPub.toString("base64"),
            });
            this.client.emit("e2ee:keyMismatch" as LooseType, {
              keyId: c.keyId,
              reason: "privKey does not match server-registered pubKey",
            });
            continue;
          }
        } else if (!anyServerMatched || isMetadataTarget) {
          this.e2eeLog("decodeE2EEKeyV1ServerKeyMismatch", {
            keyId: c.keyId,
            derivedPub: c.derivedPub.toString("base64"),
          });
          this.client.emit("e2ee:keyMismatch" as LooseType, {
            keyId: c.keyId,
            reason: "privKey does not match server-registered pubKey",
          });
          continue;
        }
      }

      await this.client.storage.set(
        "e2eeKeys:" + c.keyId,
        JSON.stringify({
          keyId: c.keyId,
          privKey: c.privKey.toString("base64"),
          pubKey: c.pubKey.toString("base64"),
          e2eeVersion,
        }),
      );
      const item = {
        keyId: c.keyId,
        privKey: c.privKey,
        pubKey: c.pubKey,
        e2eeVersion,
      };
      latestValid = item;
      if (String(c.keyId) === String(metadataKeyId)) {
        preferred = item;
      }
    }

    const selected = preferred ?? latestValid;
    if (selected) {
      this.e2eeLog("decodeE2EEKeyV1E2EEKeyInfo", {
        e2eeKey: selected,
        totalEntries: entries.length,
      });
      return selected;
    }
    return undefined;
  }
  public decryptKeyChain(
    publicKey: Buffer,
    privateKey: Buffer,
    encryptedKeyChain: Buffer,
  ): Buffer[] {
    const entries = this.decryptKeyChainEntries(publicKey, privateKey, encryptedKeyChain);
    const chosen = entries[entries.length - 1];
    if (!chosen) {
      throw new InternalError("DecodeE2EEKeyError", "encryptedKeyChain had no key entries");
    }
    return [chosen.privKey, chosen.pubKey];
  }

  public encryptDeviceSecret(
    publicKey: Buffer,
    privateKey: Buffer,
    encryptedKeyChain: Buffer,
  ): Buffer {
    const sharedSecret = this.generateSharedSecret(privateKey, publicKey);
    const aesKey = this.getSHA256Sum(Buffer.from(sharedSecret), "Key");
    encryptedKeyChain = this.xor(this.getSHA256Sum(encryptedKeyChain));
    const cipher = crypto.createCipheriv("aes-256-ecb", aesKey, new Uint8Array(0));
    cipher.setAutoPadding(false);
    const keychainData = Buffer.concat([cipher.update(encryptedKeyChain), cipher.final()]);
    return keychainData;
  }

  public generateAAD(a: string, b: string, c: number, d: number, e = 2, f = 0): Buffer {
    let aad = Buffer.alloc(0);
    aad = Buffer.concat([aad, Buffer.from(a)]);
    aad = Buffer.concat([aad, Buffer.from(b)]);
    aad = Buffer.concat([aad, this.getIntBytes(c)]);
    aad = Buffer.concat([aad, this.getIntBytes(d)]);
    aad = Buffer.concat([aad, this.getIntBytes(e)]);
    aad = Buffer.concat([aad, this.getIntBytes(f)]);
    return aad;
  }
  public getIntBytes(i: number): Uint8Array {
    const j = 4;
    let res: Uint8Array;

    if (j ** 2 === 16) {
      const buffer = new ArrayBuffer(4);
      const view = new DataView(buffer);
      view.setInt32(0, i);
      res = new Uint8Array(buffer);
    } else {
      const buffer = new ArrayBuffer(8);
      const view = new DataView(buffer);
      view.setBigInt64(0, BigInt(i));
      res = new Uint8Array(buffer);
    }
    return res;
  }

  public async encryptE2EEMessage(
    to: string,
    data: string | Location | Record<string, LooseType>,
    contentType: LINETypes.ContentType = 0,
    specVersion = 2,
  ): Promise<Buffer[]> {
    contentType = ContentType(contentType) ?? 0;
    const _from = this.client.profile?.mid as string;
    const selfKeyData = await this.getE2EESelfKeyData(_from);

    if (to.length === 0 || ![0, 1, 2].includes(this.client.getToType(to) ?? -1)) {
      throw new InternalError("Invalid mid", to);
    }

    const senderKeyId = selfKeyData.keyId;
    let receiverKeyId, keyData;

    if (this.client.getToType(to) === LINETypes.enums.MIDType.USER) {
      const privateKey = Buffer.from(selfKeyData.privKey, "base64");
      const receiverKeyData = await this.client.talk.negotiateE2EEPublicKey({
        mid: to,
      });
      specVersion = receiverKeyData.specVersion;

      if (specVersion === -1) {
        throw new InternalError("Not support E2EE", `${to}`);
      }

      const publicKey = receiverKeyData.publicKey;
      receiverKeyId = publicKey.keyId;
      const receiverKeyDataBuffer = Buffer.from(publicKey.keyData);
      keyData = this.generateSharedSecret(privateKey, receiverKeyDataBuffer);
    } else {
      const groupK = (await this.getE2EELocalPublicKey(to, undefined)) as GroupKey;
      const privK = Buffer.from(groupK.privKey, "base64");
      const pubK = Buffer.from(selfKeyData.pubKey, "base64");
      receiverKeyId = groupK.keyId;
      keyData = this.generateSharedSecret(privK, pubK);
    }
    if (contentType === LINETypes.enums.ContentType.LOCATION && typeof data === "object") {
      return this.encryptE2EELocationMessage(
        senderKeyId,
        receiverKeyId,
        Buffer.from(keyData),
        specVersion,
        data as Location,
        to,
        _from,
      );
    } else if (typeof data === "string" || data instanceof Buffer) {
      return this.encryptE2EETextMessage(
        senderKeyId,
        receiverKeyId,
        Buffer.from(keyData),
        specVersion,
        data,
        to,
        _from,
      );
    } else {
      return this.encryptE2EEMessageByData(
        senderKeyId,
        receiverKeyId,
        Buffer.from(keyData),
        specVersion,
        data,
        to,
        _from,
        contentType,
      );
    }
  }

  public encryptE2EETextMessage(
    senderKeyId: number,
    receiverKeyId: number,
    keyData: Buffer,
    specVersion: number,
    text: string | Buffer,
    to: string,
    _from: string,
  ): Buffer[] {
    const salt = crypto.randomBytes(16);
    const gcmKey = this.getSHA256Sum(keyData, salt, Buffer.from("Key"));
    const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, 0);
    const sign = crypto.randomBytes(12);
    const data = Buffer.from(JSON.stringify({ text: text.toString() }));
    const encData = this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

    const bSenderKeyId = Buffer.from(this.getIntBytes(senderKeyId));
    const bReceiverKeyId = Buffer.from(this.getIntBytes(receiverKeyId));

    this.e2eeLog(
      "encryptE2EETextMessageSenderKeyId",
      `${senderKeyId} (${bSenderKeyId.toString("hex")})`,
    );
    this.e2eeLog(
      "encryptE2EETextMessageReceiverKeyId",
      `${receiverKeyId} (${bReceiverKeyId.toString("hex")})`,
    );

    return [salt, encData, sign, bSenderKeyId, bReceiverKeyId];
  }

  public encryptE2EEMessageByData(
    senderKeyId: number,
    receiverKeyId: number,
    keyData: Buffer,
    specVersion: number,
    rawdata: Record<string, LooseType>,
    to: string,
    _from: string,
    contentType: number,
  ): Buffer[] {
    const salt = crypto.randomBytes(16);
    const gcmKey = this.getSHA256Sum(keyData, salt, Buffer.from("Key"));
    const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, contentType);
    const sign = crypto.randomBytes(12);
    const data = Buffer.from(JSON.stringify(rawdata));
    const encData = this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

    const bSenderKeyId = Buffer.from(this.getIntBytes(senderKeyId));
    const bReceiverKeyId = Buffer.from(this.getIntBytes(receiverKeyId));

    this.e2eeLog(
      "encryptE2EEDataMessageSenderKeyId",
      `${senderKeyId} (${bSenderKeyId.toString("hex")})`,
    );
    this.e2eeLog(
      "encryptE2EEDataMessageReceiverKeyId",
      `${receiverKeyId} (${bReceiverKeyId.toString("hex")})`,
    );

    return [salt, encData, sign, bSenderKeyId, bReceiverKeyId];
  }

  public encryptE2EELocationMessage(
    senderKeyId: number,
    receiverKeyId: number,
    keyData: Buffer,
    specVersion: number,
    location: Location,
    to: string,
    _from: string,
  ): Buffer[] {
    const salt = crypto.randomBytes(16);
    const gcmKey = this.getSHA256Sum(keyData, salt, Buffer.from("Key"));
    const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, 15);
    const sign = crypto.randomBytes(12);
    const data = Buffer.from(JSON.stringify({ location: location }));
    const encData = this.encryptE2EEMessageV2(data, gcmKey, sign, aad);

    const bSenderKeyId = Buffer.from(this.getIntBytes(senderKeyId));
    const bReceiverKeyId = Buffer.from(this.getIntBytes(receiverKeyId));

    this.e2eeLog(
      "encryptE2EELocationMessageSenderKeyId",
      `${senderKeyId} (${bSenderKeyId.toString("hex")})`,
    );
    this.e2eeLog(
      "encryptE2EELocationMessageReceiverKeyId",
      `${receiverKeyId} (${bReceiverKeyId.toString("hex")})`,
    );

    return [salt, encData, sign, bSenderKeyId, bReceiverKeyId];
  }

  public encryptE2EEMessageV2(data: Buffer, gcmKey: Buffer, nonce: Buffer, aad: Buffer): Buffer {
    this.e2eeLog("createCipheriv", { data, gcmKey, nonce, aad });
    const cipher = crypto.createCipheriv("aes-256-gcm", gcmKey, nonce);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([encrypted, tag]);
  }

  public async decryptE2EEMessage(messageObj: Message): Promise<Message> {
    if (
      (messageObj.contentType === "NONE" ||
        messageObj.contentType === LINETypes.enums.ContentType.NONE) &&
      messageObj.chunks
    ) {
      const [text, meta] = await this.decryptE2EETextMessage(messageObj);
      messageObj.text = text;
      messageObj.contentMetadata = {
        ...messageObj.contentMetadata,
        ...meta,
      };
    } else if (
      (messageObj.contentType === "LOCATION" ||
        messageObj.contentType === LINETypes.enums.ContentType.LOCATION) &&
      messageObj.chunks
    ) {
      messageObj.location = await this.decryptE2EELocationMessage(messageObj);
    }

    return messageObj;
  }

  public async decryptE2EETextMessage(
    messageObj: Message,
    isSelf = false,
  ): Promise<[string, Record<string, string>]> {
    const _from = messageObj.from;
    const to = messageObj.to;
    if (_from === this.client.profile?.mid) {
      isSelf = true;
    }
    const toType = messageObj.toType;
    const metadata = messageObj.contentMetadata;
    const specVersion = metadata.e2eeVersion || "2";
    const contentType = messageObj.contentType;
    const chunks = messageObj.chunks.map((chunk) =>
      typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk,
    );
    const senderKeyId = byte2int(chunks[3]);
    const receiverKeyId = byte2int(chunks[4]);
    this.e2eeLog("decryptE2EETextMessageSenderKeyId", senderKeyId);
    this.e2eeLog("decryptE2EETextMessageReceiverKeyId", receiverKeyId);

    let privK: Buffer;
    let pubK: LooseType;
    let selfPubKey: Buffer | undefined;

    if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
      // #88: pin self-key by id from envelope.
      const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
      let selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
      if (!selfKey) {
        selfKey = await this.getE2EESelfKeyData(this.client.profile!.mid);
      }
      privK = Buffer.from(selfKey.privKey, "base64");
      selfPubKey = Buffer.from(selfKey.pubKey, "base64");
      pubK = await this.getE2EELocalPublicKey(
        isSelf ? to : _from,
        isSelf ? receiverKeyId : senderKeyId,
      );
    } else {
      // グループ: 自分の送信分は envelope の senderKeyId で自己鍵をピンする。
      // 鍵ローテ後の履歴は mid 既定の最新鍵では開かない (#88 の DM 側と同じ理由)。
      // 呼び出し側が e2eeKeys:{mid} を復号中に一時書き換えする必要をなくすための変更。
      let selfKey: LooseType | undefined;
      if (_from === this.client.profile?.mid) {
        selfKey = await this.getE2EESelfKeyDataByKeyId(senderKeyId);
      }
      if (!selfKey) {
        selfKey = await this.getE2EESelfKeyData(this.client.profile!.mid);
      }
      selfPubKey = Buffer.from(selfKey.pubKey, "base64");
      const groupK = (await this.getE2EELocalPublicKey(to, receiverKeyId)) as GroupKey;
      privK = Buffer.from(groupK.privKey, "base64");
      pubK = selfPubKey;
      if (_from !== this.client.profile?.mid) {
        pubK = await this.getE2EELocalPublicKey(_from, senderKeyId);
      }
    }

    let decrypted;
    if (specVersion === "2") {
      decrypted = this.decryptE2EEMessageV2(
        to,
        _from,
        chunks,
        privK,
        pubK,
        parseInt(specVersion),
        contentType as number,
      );
    } else {
      decrypted = this.decryptE2EEMessageV1(chunks, privK, pubK);
    }
    const text = decrypted.text || "";
    const meta: Record<string, string> = {};
    for (const key in decrypted) {
      if (key === "text") {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(decrypted, key)) {
        const val = decrypted[key];
        if (typeof val === "string") {
          meta[key] = val;
        } else {
          meta[key] = JSON.stringify(val);
        }
      }
    }
    return [text, meta];
  }
  public async decryptE2EELocationMessage(messageObj: Message, isSelf = true): Promise<Location> {
    const _from = messageObj.from;
    const to = messageObj.to;
    const toType = messageObj.toType;
    const metadata = messageObj.contentMetadata;
    const specVersion = metadata.e2eeVersion || "2";
    // 文字列で来た場合は数値へ正規化する (DataMessage と同じ)。AAD は暗号化側が
    // 数値 15 で生成しており、文字列のままだと getIntBytes で 0 になり一致しない。
    const contentType =
      typeof messageObj.contentType === "string"
        ? LINETypes.enums.ContentType[messageObj.contentType]
        : messageObj.contentType;
    const chunks = messageObj.chunks.map((chunk) =>
      typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk,
    );

    const senderKeyId = byte2int(chunks[3]);
    const receiverKeyId = byte2int(chunks[4]);
    this.e2eeLog("decryptE2EELocationMessageSenderKeyId", senderKeyId);
    this.e2eeLog("decryptE2EELocationMessageReceiverKeyId", receiverKeyId);

    // mid 既定の自己鍵は、グループ送信分では senderKeyId のピンで代替できる。
    // 履歴鍵が keyId 別にしか保存されていない状態 (デスクトップ鍵インポート直後
    // など) では既定鍵を解決できないことがあるため、ここでは失敗を許容し、
    // 本当に必要な経路でのみ従来どおり NoE2EEKey で失敗させる。
    let selfKey: LooseType | undefined;
    try {
      selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
    } catch {
      selfKey = undefined;
    }
    let privK: Buffer;
    let pubK: LooseType;

    if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
      if (!selfKey) {
        selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
      }
      privK = Buffer.from(selfKey.privKey, "base64");
      pubK = await this.getE2EELocalPublicKey(to, isSelf ? receiverKeyId : senderKeyId);
    } else {
      const groupK = (await this.getE2EELocalPublicKey(to, receiverKeyId)) as GroupKey;
      privK = Buffer.from(groupK.privKey, "base64");
      if (_from !== this.client.profile?.mid) {
        pubK = await this.getE2EELocalPublicKey(_from, senderKeyId);
      } else {
        // 自分の送信分: envelope の senderKeyId で自己公開鍵をピンする (mid 既定は最新鍵)
        const pinned = await this.getE2EESelfKeyDataByKeyId(senderKeyId);
        const selfPubKey = pinned?.pubKey ?? selfKey?.pubKey;
        if (!selfPubKey) {
          throw new InternalError(
            "NoE2EEKey",
            "E2EE Key has not been saved, try register `saveE2EESelfKeyDataByKeyId` or use E2EE Login",
          );
        }
        pubK = Buffer.from(selfPubKey, "base64");
      }
    }

    let decrypted;
    if (specVersion === "2") {
      decrypted = this.decryptE2EEMessageV2(
        to,
        _from,
        chunks,
        privK,
        pubK,
        parseInt(specVersion),
        contentType as number,
      );
    } else {
      decrypted = this.decryptE2EEMessageV1(chunks, privK, pubK);
    }

    return decrypted.location || undefined;
  }
  public async decryptE2EEDataMessage(
    messageObj: Message,
    isSelf = false,
  ): Promise<Record<string, LooseType>> {
    const _from = messageObj.from;
    const to = messageObj.to;
    if (_from === this.client.profile?.mid) {
      isSelf = true;
    }
    const toType = messageObj.toType;
    const metadata = messageObj.contentMetadata;
    const specVersion = metadata.e2eeVersion || "2";
    const contentType =
      typeof messageObj.contentType === "string"
        ? LINETypes.enums.ContentType[messageObj.contentType]
        : messageObj.contentType;
    const chunks = messageObj.chunks.map((chunk) =>
      typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk,
    );

    const senderKeyId = byte2int(chunks[3]);
    const receiverKeyId = byte2int(chunks[4]);

    let privK: Buffer;
    let pubK: LooseType;

    if (toType === LINETypes.enums.MIDType.USER || toType === "USER") {
      // #88: pin self-key by id from envelope.
      const selfKeyId = isSelf ? senderKeyId : receiverKeyId;
      let selfKey = await this.getE2EESelfKeyDataByKeyId(selfKeyId);
      if (!selfKey) {
        selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
      }
      privK = Buffer.from(selfKey.privKey, "base64");
      pubK = await this.getE2EELocalPublicKey(
        isSelf ? to : _from,
        isSelf ? receiverKeyId : senderKeyId,
      );
    } else {
      // グループ: 自分の送信分は envelope の senderKeyId で自己鍵をピンする (#88 と同じ理由)
      let selfKey: LooseType | undefined;
      if (_from === this.client.profile?.mid) {
        selfKey = await this.getE2EESelfKeyDataByKeyId(senderKeyId);
      }
      if (!selfKey) {
        selfKey = await this.getE2EESelfKeyData(this.client.profile?.mid as string);
      }
      const groupK = (await this.getE2EELocalPublicKey(to, receiverKeyId)) as GroupKey;
      privK = Buffer.from(groupK.privKey, "base64");
      pubK = Buffer.from(selfKey.pubKey, "base64");
      if (_from !== this.client.profile?.mid) {
        pubK = await this.getE2EELocalPublicKey(_from, senderKeyId);
      }
    }

    let decrypted;
    if (specVersion === "2") {
      decrypted = this.decryptE2EEMessageV2(
        to,
        _from,
        chunks,
        privK,
        pubK,
        parseInt(specVersion),
        contentType as number,
      );
    } else {
      decrypted = this.decryptE2EEMessageV1(chunks, privK, pubK);
    }

    return decrypted || {};
  }

  public decryptE2EEMessageV1(chunks: Buffer[], privK: Buffer, pubK: Buffer): LooseType {
    // M6: V1（AES-256-CBC、認証なし）は既定で拒否する。現行 LINE は specVersion 2
    // (AES-256-GCM) を送るため、通常の受信に V1 は不要。古い履歴の復号など
    // 例外的に必要な場合のみ VYLINE_E2EE_ALLOW_V1=1 で明示的に許可する。
    if (!isV1DecryptAllowed()) {
      throw new InternalError(
        "E2EE_V1_UNSUPPORTED",
        "Letter Sealing specVersion 1 (AES-256-CBC, unauthenticated) is rejected by default; " +
          "set VYLINE_E2EE_ALLOW_V1=1 to allow legacy decrypt",
      );
    }
    this.e2eeLog("decryptE2EEMessageV1_arg", {
      chunks,
      privK,
      pubK,
    });
    const salt = chunks[0];
    const message = chunks[1];
    const _sign = chunks[2];
    const aesKey = this.generateSharedSecret(privK, pubK);
    const aes_key = this.getSHA256Sum(Buffer.from(aesKey), salt, "Key");
    const aes_iv = this.xor(this.getSHA256Sum(Buffer.from(aesKey), salt, "IV"));
    this.e2eeLog("decryptE2EEMessageV1", {
      aes_key,
      aes_iv,
      message,
    });

    // 単一試行のみ。パディングエラー時の setAutoPadding(false) 再試行は
    // パディングオラクルの観測面になるため行わない（失敗時は例外）。
    const decipher = crypto.createDecipheriv("aes-256-cbc", aes_key, aes_iv);
    const decrypted = Buffer.concat([decipher.update(message), decipher.final()]);

    this.e2eeLog("decryptE2EEMessageV1DecryptedMessage", {
      length: decrypted.length,
      sha256: sha256HexPrefix(decrypted),
    });
    return JSON.parse(decrypted.toString("utf-8"));
  }

  public decryptE2EEMessageV2(
    to: string,
    _from: string,
    chunks: Buffer[],
    privK: Buffer,
    pubK: Buffer,
    specVersion = 2,
    contentType = 0,
  ): LooseType {
    const salt = chunks[0];
    const message = chunks[1];
    const ciphertext = message.subarray(0, -16);
    const tag = message.subarray(-16);
    const sign = chunks[2];
    const senderKeyId = byte2int(chunks[3]);
    const receiverKeyId = byte2int(chunks[4]);
    const aesKey = this.generateSharedSecret(privK, pubK);
    const gcmKey = this.getSHA256Sum(Buffer.from(aesKey), salt, "Key");
    const aad = this.generateAAD(to, _from, senderKeyId, receiverKeyId, specVersion, contentType);

    let decrypted;

    this.e2eeLog("decryptE2EEMessageV2Info", {
      iv: sign.length,
      key: gcmKey.length,
      tag: tag.length,
      aad: aad.length,
      encrypted: ciphertext.length,
    });

    // 単一試行（decipher を作り直しても鍵が同じなら結果は同じ）
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", gcmKey, sign);
      decipher.setAuthTag(tag);
      decipher.setAAD(aad);
      decipher.setAutoPadding(false);
      decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (error) {
      if (error instanceof Error) {
        this.e2eeLog("decryptE2EEMessageV2DecryptionFailed", error.message);
      }
      throw error;
    }

    this.e2eeLog("decryptE2EEMessageV2DecryptedMessage", {
      length: decrypted.length,
      sha256: sha256HexPrefix(decrypted),
    });
    return JSON.parse(decrypted.toString());
  }

  private e2eeLog(type: string, message: LooseType) {
    // 平文メッセージ・鍵素材を含むため、明示的なデバッグ有効時のみログに出す。
    // 有効時でも鍵素材・平文は出さない（長さ・ハッシュ・keyId のみ）。
    // redactE2EELogValue が Buffer / base64 らしい長い文字列を長さ＋
    // SHA-256 先頭 16 桁に置き換える。平文 JSON 文字列は charset 判定を
    // すり抜けるため、平文をログに出す呼び出し側も長さ＋ハッシュに直すこと。
    if (process.env["VYLINE_E2EE_DEBUG"] !== "1") return;
    this.client.log("e2ee", { type, message: redactE2EELogValue(message) });
  }

  public createSqrSecret(base64Only: boolean = false): [Uint8Array, string] {
    const { privKey, pubKey } = x25519KeyPair();
    const secret = encodeURIComponent(pubKey.toString("base64"));
    const version = 1;

    if (base64Only) {
      return [privKey, pubKey.toString("base64")];
    }
    return [privKey, `?secret=${secret}&e2eeVersion=${version}`];
  }

  public async registerE2EEKeyPair(): Promise<
    { keyId: number; privKey: Buffer; pubKey: Buffer; e2eeVersion: number } | undefined
  > {
    const { privKey, pubKey } = x25519KeyPair();
    try {
      const pubBuf = Buffer.from(pubKey);
      const registered = await this.client.talk.registerE2EEPublicKey({
        publicKey: {
          version: 1,
          keyId: 0,
          // Thrift field 4 (keyData) は 32B 生バイナリ。Buffer を渡して writeBinary させる。
          keyData: pubBuf as unknown as string,
          createdTime: 0,
        },
      });
      const keyId = registered.keyId;
      const keyData = {
        keyId,
        privKey: privKey.toString("base64"),
        pubKey: pubKey.toString("base64"),
        e2eeVersion: 1,
      };
      await this.client.storage.set("e2eeKeys:" + keyId, JSON.stringify(keyData));
      await this.saveE2EESelfKeyData(keyData);
      this.e2eeLog("registerE2EEKeyPairSuccess", { keyId });
      return { keyId, privKey, pubKey, e2eeVersion: 1 };
    } catch (e) {
      this.e2eeLog("registerE2EEKeyPairFailed", e);
      return undefined;
    }
  }

  // for e2ee next

  _encryptAESCTR(aesKey: Buffer, nonce: Buffer, data: Buffer): Buffer {
    // deno not support ctr !
    const cipher = crypto.createCipheriv("aes-256-ctr", aesKey, nonce);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return encrypted;
  }

  async __encryptAESCTR(aesKey: Buffer, nonce: Buffer, data: Buffer): Promise<Buffer> {
    const aesKeyArrayBuffer = aesKey.buffer.slice(
      aesKey.byteOffset,
      aesKey.byteOffset + aesKey.byteLength,
    );
    const dataArrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

    return Buffer.from(
      await globalThis.crypto.subtle.encrypt(
        {
          name: "AES-CTR",
          counter: new Uint8Array(nonce),
          length: 32,
        },
        await globalThis.crypto.subtle.importKey(
          "raw",
          new Uint8Array(aesKeyArrayBuffer as ArrayBuffer),
          "AES-CTR",
          false,
          ["encrypt"],
        ),
        new Uint8Array(dataArrayBuffer as ArrayBuffer),
      ),
    );
  }

  _decryptAESCTR(aesKey: Buffer, nonce: Buffer, data: Buffer): Buffer {
    const decipher = crypto.createDecipheriv("aes-256-ctr", aesKey, nonce);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted;
  }

  async ___decryptAESCTR(aesKey: Buffer, nonce: Buffer, data: Buffer): Promise<Buffer> {
    return Buffer.from(
      await globalThis.crypto.subtle.decrypt(
        {
          name: "AES-CTR",
          counter: nonce,
          length: 32,
        } as AlgorithmIdentifier,
        await globalThis.crypto.subtle.importKey("raw", new Uint8Array(aesKey), "AES-CTR", false, [
          "decrypt",
        ]),
        new Uint8Array(data),
      ),
    );
  }

  signData(data: Buffer, key: Buffer): Buffer {
    const hmac = crypto.createHmac("sha256", key);
    hmac.update(data);
    return hmac.digest();
  }

  async deriveKeyMaterial(
    keyMaterial: Buffer,
  ): Promise<{ encKey: Buffer; macKey: Buffer; nonce: Buffer }> {
    if (keyMaterial.byteLength !== 32) {
      throw new Error("E2EE media key material must be exactly 32 bytes");
    }
    const derived = await new Promise<Buffer>((resolve, reject) => {
      // ???
      crypto.hkdf(
        "sha256",
        keyMaterial,
        new Uint8Array(0),
        "FileEncryption",
        76,
        (err, derivedKey) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(Buffer.from(derivedKey));
        },
      );
    });
    return {
      encKey: derived.slice(0, 32),
      macKey: derived.slice(32, 64),
      // ???
      nonce: Buffer.concat([derived.slice(64, 76), new Uint8Array(4)]),
    };
  }

  async encryptByKeyMaterial(
    rawData: Buffer,
    keyMaterial?: Buffer,
    mediaType: MediaMacType = "file",
  ): Promise<{ keyMaterial: string; encryptedData: Buffer }> {
    // Encrypt file for E2EE Next
    if (!keyMaterial) {
      keyMaterial = crypto.randomBytes(32);
    }
    const keys = await this.deriveKeyMaterial(keyMaterial);
    const encData = await this.__encryptAESCTR(keys.encKey, keys.nonce, rawData);
    const mac = createMediaMac(keys.macKey, mediaType);
    mac.update(encData);
    const sign = mac.digest();

    return {
      keyMaterial: keyMaterial.toString("base64"),
      encryptedData: Buffer.concat([encData, sign]),
    };
  }

  async decryptByKeyMaterial(
    rawData: Buffer,
    keyMaterial: Buffer | string,
    mediaType: MediaMacType = "file",
  ): Promise<Buffer> {
    // Decrypt file for E2EE Next
    if (typeof keyMaterial === "string") {
      keyMaterial = Buffer.from(keyMaterial, "base64");
    }
    if (rawData.byteLength < 32) throw new Error("E2EE media authentication tag is missing");
    const keys = await this.deriveKeyMaterial(keyMaterial);
    const ciphertext = rawData.subarray(0, -32);
    const tag = rawData.subarray(-32);
    const mac = createMediaMac(keys.macKey, mediaType);
    mac.update(ciphertext);
    const matches = crypto.timingSafeEqual(mac.digest(), tag);
    // Older Vyline versions sent video with the file MAC. Still authenticate
    // those attachments, while producing the official video MAC for new sends.
    const legacyMatches = !matches && mediaType === "video" &&
      crypto.timingSafeEqual(this.signData(ciphertext, keys.macKey), tag);
    if (!matches && !legacyMatches) {
      throw new Error("E2EE media authentication failed");
    }
    return await this.___decryptAESCTR(keys.encKey, keys.nonce, ciphertext);
  }
}

function decodePublicKeyBytes(raw: string | Uint8Array): Buffer {
  if (typeof raw !== "string") return Buffer.from(raw);
  const utf8 = Buffer.from(raw, "utf8");
  if (utf8.length === 32) return utf8;
  const b64 = Buffer.from(raw, "base64");
  return b64.length === 32 ? b64 : utf8;
}

/** V1（AES-256-CBC、認証なし）の復号を許可するか。既定は拒否。 */
function isV1DecryptAllowed(): boolean {
  return process.env.VYLINE_E2EE_ALLOW_V1 === "1";
}

function sha256HexPrefix(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
}

/**
 * E2EE デバッグログ用のサニタイザ（L1）。
 *
 * 鍵素材・平文がログに漏れないよう、Buffer / Uint8Array と base64・hex らしい
 * 長い文字列を { bytes/length, sha256 } に置き換える。数値・短い文字列・
 * keyId・Error の message はそのまま通す。平文 JSON 文字列は charset 判定を
 * すり抜けるため、平文を渡す呼び出し側は別途 長さ＋ハッシュに直すこと。
 */
function redactE2EELogValue(value: unknown): unknown {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const buf = Buffer.from(value);
    return { bytes: buf.length, sha256: sha256HexPrefix(buf) };
  }
  if (typeof value === "string") {
    if (value.length >= 24 && /^[A-Za-z0-9+/=_-]+$/.test(value)) {
      return { redacted: true, length: value.length, sha256: sha256HexPrefix(value) };
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactE2EELogValue(v));
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactE2EELogValue(v);
    }
    return out;
  }
  return value;
}

export default E2EE;

function byte2int(t: Buffer) {
  let e = 0;
  const s = t.length;
  for (let i = 0; i < s; i++) {
    e = 256 * e + t[i];
  }
  return e;
}

function _bin2bytes(k: string) {
  const e: number[] = [];
  for (let i = 0; i < k.length / 2; i++) {
    const _i = parseInt(k.substring(i * 2, i * 2 + 2), 16);
    e.push(_i);
  }
  return new Uint8Array(e);
}
