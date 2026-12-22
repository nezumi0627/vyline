// deno-lint-ignore-file no-explicit-any
import { Buffer } from "node:buffer";
import type { ParsedThrift } from "./declares.ts";
import { type TBinaryProtocol, TCompactProtocol, type TProtocol, TType } from "./protocol.js";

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

/**
 * @returns {any}
 */
function readStruct(input: TProtocol): any {
  const returnData: Record<PropertyKey, any> = {};
  input.readStructBegin();
  while (true) {
    const { ftype, fid } = input.readFieldBegin();
    if (ftype == TType.STOP) {
      break;
    }
    returnData[fid] = readValue(input, ftype);
  }
  input.readStructEnd();
  return returnData;
}

function readValue(input: TProtocol, ftype: number): any {
  if (ftype == TType.STRUCT) {
    return readStruct(input);
  } else if (ftype == TType.I32) {
    return input.readI32();
  } else if (ftype == TType.I16) {
    return input.readI16();
  } else if (ftype == TType.BYTE) {
    return input.readByte();
  } else if (ftype == TType.I64) {
    return input.readI64();
  } else if (ftype == TType.STRING) {
    return decodeString(input.readBinary());
  } else if (ftype == TType.LIST) {
    const returnData: any[] = [];
    const { size, etype } = input.readListBegin();
    for (let _i = 0; _i < size; ++_i) {
      returnData.push(readValue(input, etype));
    }
    return returnData;
  } else if (ftype == TType.MAP) {
    const returnData: Record<PropertyKey, any> = {};
    const { size, ktype, vtype } = input.readMapBegin();
    for (let _i = 0; _i < size; ++_i) {
      const key = readValue(input, ktype);
      const val = readValue(input, vtype);
      returnData[key] = val;
    }
    return returnData;
  } else if (ftype == TType.SET) {
    const returnData: any[] = [];
    const { size, etype } = input.readListBegin();
    for (let _i = 0; _i < size; ++_i) {
      returnData.push(readValue(input, etype));
    }
    return returnData;
  } else if (ftype == TType.BOOL) {
    return input.readBool();
  } else if (ftype == TType.DOUBLE) {
    return input.readDouble();
  } else {
    input.skip(ftype);
    return;
  }
}

export function readThrift(
  data: Uint8Array | Buffer,
  Protocol: typeof TCompactProtocol | typeof TBinaryProtocol = TCompactProtocol,
): ParsedThrift {
  const proto = new Protocol(data instanceof Buffer ? data : Buffer.from(data));
  const msg_info = proto.readMessageBegin();
  const tdata = readStruct(proto);
  return { data: tdata, _info: msg_info };
}

export function readThriftStruct(
  data: Uint8Array | Buffer,
  Protocol: typeof TCompactProtocol | typeof TBinaryProtocol = TCompactProtocol,
): any {
  const proto = new Protocol(data instanceof Buffer ? data : Buffer.from(data));
  return readStruct(proto);
}
