import { Buffer } from "node:buffer";
/** 秘密鍵から公開鍵を導出する */
export declare function x25519PublicKey(privKey: Uint8Array): Buffer;
export declare function x25519KeyPair(): {
    privKey: Buffer;
    pubKey: Buffer;
};
/** ECDH の共有鍵。全ゼロになる不正な公開鍵 (小さい位数の点) では例外を投げる */
export declare function x25519SharedSecret(privKey: Uint8Array, pubKey: Uint8Array): Buffer;
