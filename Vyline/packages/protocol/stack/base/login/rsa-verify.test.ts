import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { getRSACrypto } from "./rsa-verify.js";

test.each([1024, 2048])("RSA %d ビットの暗号文を秘密鍵で元に戻せる", (modulusLength) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength });
  const { n } = publicKey.export({ format: "jwk" });
  const message = "\u0004sess\u0010user@example.com\u0008pässword";
  const { credentials, keyname } = getRSACrypto(message, {
    keynm: "key-1",
    nvalue: Buffer.from(n as string, "base64url").toString("hex"),
    evalue: "10001",
    sessionKey: "sess",
  });
  expect(keyname).toBe("key-1");
  expect(credentials).toHaveLength(modulusLength / 4);

  // Bun の privateDecrypt は PKCS#1 v1.5 に対応していないので、詰め物は自分で外す
  const raw = privateDecrypt(
    { key: privateKey, padding: constants.RSA_NO_PADDING },
    Buffer.from(credentials, "hex"),
  );
  expect(raw.subarray(0, 2)).toEqual(Buffer.from([0, 2]));
  expect(raw.subarray(raw.indexOf(0, 2) + 1).toString("utf8")).toBe(message);
});
