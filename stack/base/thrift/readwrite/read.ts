// deno-lint-ignore-file no-explicit-any
// @ts-types="thrift-types"
import * as thrift from "thrift";

import { Buffer } from "node:buffer";
import type { ParsedThrift } from "./declares.ts";

// 共有デコーダ。fatal: true で不正な UTF-8 を例外にし、STRING フィールドが
// テキストかバイナリかを 1 回のデコードで判定する (decode してから
// bin.toString() でもう一度デコードする二重デコードを避ける)。
// ignoreBOM: true — TextDecoder は既定で先頭の U+FEFF を BOM として除去するが、
// 従来の bin.toString("utf8") は保持していたので、メッセージ本文先頭の
// U+FEFF を失わないよう明示的に保持する。
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeString(bin: Buffer): string | Buffer {
  try {
    return utf8Decoder.decode(bin);
  } catch {
    return bin;
  }
}

// readI64 が返す Int64 の buffer は 8 バイト big-endian の two's complement。
// hex 文字列にして BigInt("0x…") で読むと負数が巨大な正数化して round-trip
// が壊れるので、readBigInt64BE で符号付きのまま直接読む。
function decodeI64(bin: Buffer): number | bigint {
  const value = bin.readBigInt64BE(0);
  if (value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= -BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  return value;
}

/**
 * @returns {any}
 */
function readStruct(input: thrift.TCompactProtocol | thrift.TBinaryProtocol): any {
  const Thrift = thrift.Thrift;
  const returnData: Record<PropertyKey, any> = {};
  input.readStructBegin();
  while (true) {
    const { ftype, fid } = input.readFieldBegin();
    if (ftype == Thrift.Type.STOP) {
      break;
    }
    returnData[fid] = readValue(input, ftype);
    input.readFieldEnd();
  }
  input.readStructEnd();
  return returnData;
}

function readValue(
  input: thrift.TCompactProtocol | thrift.TBinaryProtocol,
  ftype: thrift.Thrift.Type,
): any {
  const Thrift = thrift.Thrift;
  if (ftype == Thrift.Type.STRUCT) {
    return readStruct(input);
  } else if (ftype == Thrift.Type.I32) {
    return input.readI32();
  } else if (ftype == Thrift.Type.I16) {
    return input.readI16();
  } else if (ftype == Thrift.Type.BYTE) {
    return input.readByte();
  } else if (ftype == Thrift.Type.I64) {
    return decodeI64(input.readI64().buffer);
  } else if (ftype == Thrift.Type.STRING) {
    return decodeString(input.readBinary());
  } else if (ftype == Thrift.Type.LIST) {
    const returnData: any[] = [];
    const { size, etype } = input.readListBegin();
    for (let _i = 0; _i < size; ++_i) {
      returnData.push(readValue(input, etype));
    }
    input.readListEnd();
    return returnData;
  } else if (ftype == Thrift.Type.MAP) {
    const returnData: Record<PropertyKey, any> = {};
    const { size, ktype, vtype } = input.readMapBegin();
    for (let _i = 0; _i < size; ++_i) {
      const key = readValue(input, ktype);
      const val = readValue(input, vtype);
      returnData[key] = val;
    }
    input.readMapEnd();
    return returnData;
  } else if (ftype == Thrift.Type.SET) {
    const returnData: any[] = [];
    const { size, etype } = input.readSetBegin();
    for (let _i = 0; _i < size; ++_i) {
      returnData.push(readValue(input, etype));
    }
    input.readSetEnd();
    return returnData;
  } else if (ftype == Thrift.Type.BOOL) {
    return input.readBool();
  } else if (ftype == Thrift.Type.DOUBLE) {
    return input.readDouble();
  } else {
    input.skip(ftype);
    return;
  }
}

export function readThrift(
  data: Uint8Array | Buffer,
  Protocol:
    | typeof thrift.TCompactProtocol
    | typeof thrift.TBinaryProtocol = thrift.TCompactProtocol,
): ParsedThrift {
  const bufTrans = new thrift.TFramedTransport(data instanceof Buffer ? data : Buffer.from(data));
  const proto = new Protocol(bufTrans);
  const msg_info = proto.readMessageBegin();
  const tdata = readStruct(proto);
  proto.readMessageEnd();
  return { data: tdata, _info: msg_info };
}

export function readThriftStruct(
  data: Uint8Array | Buffer,
  Protocol:
    | typeof thrift.TCompactProtocol
    | typeof thrift.TBinaryProtocol = thrift.TCompactProtocol,
): any {
  const bufTrans = new thrift.TFramedTransport(data instanceof Buffer ? data : Buffer.from(data));
  const proto = new Protocol(bufTrans);
  return readStruct(proto);
}
