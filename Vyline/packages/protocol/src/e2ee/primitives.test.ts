import { describe, expect, test } from "bun:test";
import { createKeyPair, generateSharedSecret, verifyE2EEKeyPair } from "./primitives.js";

const hex = (s: string) => Buffer.from(s, "hex");

describe("Curve25519", () => {
  // RFC 7748 §5.2。2 つ目は公開鍵の最上位ビットが立っていて、無視されることも確かめる
  test.each([
    [
      "a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4",
      "e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c",
      "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552",
    ],
    [
      "4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d",
      "e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493",
      "95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957",
    ],
  ])("RFC 7748 の共有鍵と一致する", (priv, pub, shared) => {
    expect(generateSharedSecret(hex(priv), hex(pub)).toString("hex")).toBe(shared);
  });

  test("RFC 7748 §6.1 の鍵ペアを照合できる", () => {
    const priv = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const pub = hex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
    expect(verifyE2EEKeyPair(priv, pub)).toBe(true);
    pub[0] = (pub[0] as number) ^ 1;
    expect(verifyE2EEKeyPair(priv, pub)).toBe(false);
    expect(verifyE2EEKeyPair(priv.subarray(1), pub)).toBe(false);
  });

  test.each([0, 31, 33])("32 バイトでない鍵は例外にする (%d)", (size) => {
    const { privKey, pubKey } = createKeyPair();
    expect(() => generateSharedSecret(Buffer.alloc(size, 9), pubKey)).toThrow("32 bytes");
    expect(() => generateSharedSecret(privKey, Buffer.alloc(size, 9))).toThrow("32 bytes");
  });

  test("生成した鍵ペア同士で同じ共有鍵になる", () => {
    const a = createKeyPair();
    const b = createKeyPair();
    expect(verifyE2EEKeyPair(a.privKey, a.pubKey)).toBe(true);
    expect(generateSharedSecret(a.privKey, b.pubKey)).toEqual(
      generateSharedSecret(b.privKey, a.pubKey),
    );
  });

  test.each([
    ["0", "0000000000000000000000000000000000000000000000000000000000000000"],
    ["1", "0100000000000000000000000000000000000000000000000000000000000000"],
    ["位数 8", "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800"],
    ["位数 8", "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157"],
    ["p - 1", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"],
    ["p", "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"],
    ["p + 1", "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"],
  ])("共有鍵が全ゼロになる公開鍵は例外にする (%s)", (_name, pub) => {
    expect(() => generateSharedSecret(createKeyPair().privKey, hex(pub))).toThrow();
  });
});
