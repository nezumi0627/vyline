import { Buffer } from "node:buffer";
/** 秘密鍵から公開鍵を導出する */
export declare function x25519PublicKey(privKey: Uint8Array): Buffer;
export declare function x25519KeyPair(): {
    privKey: Buffer;
    pubKey: Buffer;
};
/** ECDH の共有鍵。全ゼロになる不正な公開鍵 (小さい位数の点) では例外を投げる */
export declare function x25519SharedSecret(privKey: Uint8Array, pubKey: Uint8Array): Buffer;
/**
 * 相手公開鍵が不正 (共有鍵が全ゼロになる、または長さが違う) なときに投げる。
 * 平文にも落とさず送信を止めるための合図で、呼び出し側は code で見分ける。
 */
export declare class InvalidPeerKeyError extends Error {
    readonly code = "E2EE_PEER_KEY_INVALID";
    constructor(mid: string, keyId: number);
}
/** 不正な公開鍵はどの秘密鍵とでも失敗するので、乱数の鍵で確かめる。鍵が空のときは何もしない */
export declare function assertPeerPublicKey(mid: string, keyId: number, pubKey: Uint8Array): void;
