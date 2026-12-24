import { Buffer } from "node:buffer";
import { constants, createPublicKey, publicEncrypt } from "node:crypto";
import type { RSAKey } from "@vyline-dev/protocol/line-types";

function hexToBase64Url(hex: string): string {
  return Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex").toString("base64url");
}

export function getRSACrypto(message: string, json: RSAKey) {
  const key = createPublicKey({
    format: "jwk",
    key: { kty: "RSA", n: hexToBase64Url(json.nvalue), e: hexToBase64Url(json.evalue) },
  });
  const credentials = publicEncrypt(
    { key, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(message, "utf8"),
  ).toString("hex");
  const keyname = json.keynm;
  return { keyname, credentials, message };
}
