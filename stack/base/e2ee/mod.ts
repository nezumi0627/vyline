import { sharedKey } from "curve25519-js";
import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import type { Location, Message } from "@vyline/line-types";
import nacl from "tweetnacl";
import { InternalError } from "../core/utils/error.js";
import * as LINETypes from "@vyline/line-types";
import type { BaseClient } from "../core/mod.ts";
import { ContentType } from "../thrift/readwrite/struct.js";
import CryptoJS from "crypto-js";
import { gcmsiv } from "@noble/ciphers/aes.js";
import type { LooseType } from "@vyline/loose-types";
import { createMediaMac, type MediaMacType } from "./mediaMac.js";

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
    const derivedPub = nacl.scalarMult.base(new Uint8Array(privKey));
    return Buffer.from(derivedPub).equals(registeredPubKey);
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
      registeredById.set(String(regKeyId), Buffer.from(regKeyData));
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
            const keyData = pk?.keyData ?? (pk as { 4?: Uint8Array })?.[4];
            if (keyData) {
              key = Buffer.from(keyData as Uint8Array).toString("base64");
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
    return sharedKey(Uint8Array.from(privateKey), Uint8Array.from(publicKey));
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

  public async decodeE2EEKeyV1(
    data: LooseType,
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
    if (data.encryptedKeyChain) {
      const encryptedKeyChain = Buffer.from(data.encryptedKeyChain, "base64");
      const keyId = data.keyId;
      const publicKey = Buffer.from(data.publicKey, "base64");
      const e2eeVersion = data.e2eeVersion;
      const [privKey, pubKey] = this.decryptKeyChain(publicKey, secret, encryptedKeyChain);
      this.e2eeLog("decodeE2EEKeyV1E2EEKeyInfo", {
        e2eeKey: {
          keyId,
          privKey,
          pubKey,
          e2eeVersion,
        },
      });
      const derivedPub = Buffer.from(nacl.scalarMult.base(new Uint8Array(privKey)));
      if (!derivedPub.equals(pubKey)) {
        this.e2eeLog("decodeE2EEKeyV1KeyMismatch", {
          keyId,
          derivedPub: derivedPub.toString("base64"),
          chainPub: pubKey.toString("base64"),
        });
        this.client.emit("e2ee:keyMismatch" as LooseType, {
          keyId,
          reason: "privKey does not derive to pubKey in chain",
        });
        return undefined;
      }
      const verified = await this.verifyStoredKeyAgainstServer(keyId, privKey).catch(
        (error: unknown) => {
          // 照合不能（ログイン時の auth 前で getE2EEPublicKeys が呼べない場合や
          // 一時的なネットワーク障害）。保存しないとログイン時の keychain
          // 取り込み自体が壊れるため保存はするが、未検証であることをイベントと
          // ログで明示し、ログイン後の ensureValidE2EEIdentity によるサーバ照合
          // に委譲する。未検証の鍵が送信鍵に選ばれることはない（同関数は
          // サーバ一致鍵のみを送信鍵にする）。不一致が確定した場合は下で保存しない。
          this.e2eeLog("decodeE2EEKeyV1ServerVerifyUnavailable", {
            keyId,
            error: error instanceof Error ? error.message : String(error),
          });
          this.client.emit("e2ee:keyUnverified" as LooseType, {
            keyId,
            reason: "server verification unavailable; deferred to post-login check",
          });
          return null;
        },
      );
      if (verified === false) {
        this.e2eeLog("decodeE2EEKeyV1ServerKeyMismatch", {
          keyId,
          derivedPub: derivedPub.toString("base64"),
        });
        this.client.emit("e2ee:keyMismatch" as LooseType, {
          keyId,
          reason: "privKey does not match server-registered pubKey",
        });
        return undefined;
      }
      await this.client.storage.set(
        "e2eeKeys:" + keyId,
        JSON.stringify({
          keyId,
          privKey: privKey.toString("base64"),
          pubKey: pubKey.toString("base64"),
          e2eeVersion,
        }),
      );
      return {
        keyId,
        privKey,
        pubKey,
        e2eeVersion,
      };
    }
  }
  public decryptKeyChain(
    publicKey: Buffer,
    privateKey: Buffer,
    encryptedKeyChain: Buffer,
  ): Buffer[] {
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
    const key = this.client.thrift.readThriftStruct(keychainData)[1];
    const publicKeyBytes = Buffer.from(key[0][4]);
    const privateKeyBytes = Buffer.from(key[0][5]);
    return [privateKeyBytes, publicKeyBytes];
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
    const { secretKey, publicKey } = nacl.box.keyPair();
    const secret = encodeURIComponent(Buffer.from(publicKey).toString("base64"));
    const version = 1;

    if (base64Only) {
      return [Buffer.from(secretKey), Buffer.from(publicKey).toString("base64")];
    }
    return [Buffer.from(secretKey), `?secret=${secret}&e2eeVersion=${version}`];
  }

  public async registerE2EEKeyPair(): Promise<
    { keyId: number; privKey: Buffer; pubKey: Buffer; e2eeVersion: number } | undefined
  > {
    const keyPair = nacl.box.keyPair();
    const privKey = Buffer.from(keyPair.secretKey);
    const pubKey = Buffer.from(keyPair.publicKey);
    try {
      const registered = await this.client.talk.registerE2EEPublicKey({
        publicKey: {
          version: 1,
          keyId: 0,
          keyData: pubKey.toString("base64"),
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
          // @ts-expect-error: will fix cuz typescript version change
          counter: nonce,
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

  ___encryptAESCTR(aesKey: Buffer, nonce: Buffer, data: Buffer): Buffer {
    // Convert Buffer to WordArray
    const key = CryptoJS.lib.WordArray.create(aesKey);
    const iv = CryptoJS.lib.WordArray.create(nonce);
    const plaintext = CryptoJS.lib.WordArray.create(data);

    // Encrypt using AES-CTR
    const encrypted = CryptoJS.AES.encrypt(plaintext, key, {
      iv: iv,
      mode: CryptoJS.mode.CTR,
      padding: CryptoJS.pad.NoPadding, // No padding for AES-CTR
    });

    // Convert WordArray ciphertext back to Buffer
    const ciphertext = Buffer.from(encrypted.ciphertext.toString(CryptoJS.enc.Hex), "hex");

    return ciphertext;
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

  __decryptAESCTR(aesKey: Buffer, nonce: Buffer, data: Buffer): Buffer {
    const keyWordArray = CryptoJS.lib.WordArray.create(aesKey);
    const nonceWordArray = CryptoJS.lib.WordArray.create(nonce);

    const encryptedData = CryptoJS.lib.WordArray.create(data);

    const decrypted = CryptoJS.AES.decrypt(
      {
        ciphertext: encryptedData,
      } as CryptoJS.lib.CipherParams,
      keyWordArray,
      {
        mode: CryptoJS.mode.CTR,
        iv: nonceWordArray,
        padding: CryptoJS.pad.NoPadding, // No padding
      },
    );

    return Buffer.from(decrypted.toString(CryptoJS.enc.Hex), "hex");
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

  /**
   * AES-GCM-SIV authenticated decryption. RFC 8452.
   *
   * Used as a low-level primitive by {@link decryptEncryptedQrIdentifier}
   * (LINE's newer secure-login / QR-identity flow). Matches CHRLINE-Patch's
   * `e2ee._decryptAESGCMSIV`.
   *
   * @param gcmsivKey - 16 or 32-byte symmetric key.
   * @param nonce     - 12-byte nonce.
   * @param data      - ciphertext concatenated with the 16-byte tag.
   * @param aad       - optional additional authenticated data.
   */
  decryptAESGCMSIV(gcmsivKey: Buffer, nonce: Buffer, data: Buffer, aad?: Buffer): Buffer {
    const aead = gcmsiv(toU8(gcmsivKey), toU8(nonce), aad ? toU8(aad) : undefined);
    return Buffer.from(aead.decrypt(toU8(data)));
  }

  /**
   * Decrypt an encrypted QR identifier received during LINE's
   * secure-login / secondary-device handshake.
   *
   * The wire layout is `<12-byte nonce><ciphertext+16-byte tag>` keyed by
   * an ECDH-derived shared secret over Curve25519 (the same shared-secret
   * helper {@link generateSharedSecret} returns).
   *
   * Mirrors CHRLINE-Patch's `e2ee.decryptEncryptedQrIdentifier`.
   */
  decryptEncryptedQrIdentifier(
    encryptedQrIdentifier: Buffer,
    privateKey: Buffer,
    publicKey: Buffer,
  ): Buffer {
    const sharedSecret = this.generateSharedSecret(privateKey, publicKey);
    const NONCE_SIZE = 12;
    return this.decryptAESGCMSIV(
      Buffer.from(sharedSecret),
      encryptedQrIdentifier.subarray(0, NONCE_SIZE),
      encryptedQrIdentifier.subarray(NONCE_SIZE),
    );
  }
}

// Coerce a Node Buffer (subclass of Uint8Array but flagged by TS as a
// distinct type) into the plain Uint8Array view that @noble/ciphers expects.
function toU8(b: Buffer | Uint8Array): Uint8Array {
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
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
