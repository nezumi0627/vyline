import { Buffer } from "node:buffer";
import { genHeader, type NestedArray, type ProtocolKey, type Protocols } from "./declares.js";
import { TBinaryProtocol, type TProtocol, TType } from "./protocol.js";
import type { LooseType } from "@vyline-dev/protocol/loose-types";

type WritableValue =
  | undefined
  | null
  | NestedArray
  | string
  | boolean
  | number
  | bigint
  | Buffer
  | [number, Array<LooseType>?]
  | [number, number, object?];

// JS object keys are always strings, but the wire format needs the declared
// key type (often I32/I64). Coerce strings → numbers for the numeric key
// types so callers can pass plain `Record<number, V>` ergonomically.
function coerceMapKey(keyType: number, key: string): string | number {
  switch (keyType) {
    case TType.I32:
    case TType.I64:
    case TType.I16:
    case TType.DOUBLE:
    case TType.BYTE:
      return Number(key);
    default:
      return key;
  }
}

export function writeThrift(
  value: NestedArray,
  name: string,
  Protocol: (typeof Protocols)[ProtocolKey],
): Uint8Array {
  const body = writeStructBuffer(value, Protocol);
  const header = genHeader[Protocol == TBinaryProtocol ? 3 : 4](name);
  const writedBinary = new Uint8Array(header.length + body.length + 1);
  writedBinary.set(header, 0);
  writedBinary.set(body, header.length);
  return writedBinary;
}

export function writeStruct(
  value: NestedArray,
  Protocol: (typeof Protocols)[ProtocolKey],
): Uint8Array {
  return writeStructBuffer(value, Protocol);
}

function writeStructBuffer(value: NestedArray, Protocol: (typeof Protocols)[ProtocolKey]): Buffer {
  const output = new Protocol();
  // 空の struct は上位の互換のため何も書かない (STOP すら出さない)
  if (value.length) {
    writeFields(output, value);
  }
  const buf = output.finish();
  // compact ではフィールドが全て省略された struct が STOP 1 バイトだけに
  // なる。フィールドなしと同じ扱いに揃える。
  return buf.length === 1 && buf[0] === 0 ? Buffer.from([]) : buf;
}

function writeFields(output: TProtocol, value: NestedArray): void {
  output.writeStructBegin();
  for (let i = 0, L = value.length; i < L; i++) {
    const e = value[i];
    if (e === null || e === undefined) {
      continue;
    }
    writeField(output, e[0], e[1], e[2]);
  }
  output.writeByte(TType.STOP);
  output.writeStructEnd();
}

// フィールド位置の書き込み。空の struct/map/list はフィールド自体を省略する
// (thrift の optional フィールド相当の意味論)。未知の型はヘッダを出すと
// wire がずれるので、従来どおりフィールド自体を書かない。
function writeField(output: TProtocol, ftype: number, fid: number, val: WritableValue): void {
  if (val === undefined || val === null) {
    return;
  }
  switch (ftype) {
    case TType.STRUCT: {
      if (!Array.isArray(val)) {
        throw new TypeError(`ftype=${ftype}: value is not struct`);
      }
      if (!val.length) {
        return;
      }
      output.writeFieldBegin(ftype, fid);
      writeFields(output, val as NestedArray);
      return;
    }
    case TType.MAP: {
      const [keyType, valueType, obj] = val as [number, number, Record<string, LooseType>?];
      if (!obj) {
        return;
      }
      output.writeFieldBegin(ftype, fid);
      writeMapBody(output, keyType, valueType, obj);
      return;
    }
    case TType.LIST:
    case TType.SET: {
      const [elemType, arr] = val as [number, Array<LooseType>?];
      if (!arr) {
        return;
      }
      output.writeFieldBegin(ftype, fid);
      writeCollectionBody(output, elemType, arr);
      return;
    }
    case TType.STRING:
    case TType.DOUBLE:
    case TType.I64:
    case TType.I32:
    case TType.BOOL:
    case TType.BYTE:
    case TType.I16:
      output.writeFieldBegin(ftype, fid);
      writeValue(output, ftype, val);
      return;
    default:
      // STOP / 未知の型: 従来どおりフィールドごと書かない
      return;
  }
}

// コレクションのキー/要素位置の書き込み。フィールドヘッダは付かない。
// コレクションは件数を先に宣言するため、要素側では空 struct も省略できない
// (省略すると wire がずれる)。null/undefined 要素は従来どおりスキップする。
function writeValue(output: TProtocol, ftype: number, val: WritableValue): void {
  if (val === undefined || val === null) {
    return;
  }
  switch (ftype) {
    case TType.STRING:
      if (val instanceof Buffer) {
        output.writeBinary(val);
      } else {
        if (typeof val !== "string") {
          throw new TypeError(`ftype=${ftype}: value is not string`);
        }
        output.writeString(val.toString());
      }
      break;

    case TType.DOUBLE:
      if (typeof val !== "number") {
        throw new TypeError(`ftype=${ftype}: value is not number`);
      }
      output.writeDouble(val);
      break;

    case TType.I64:
      if (typeof val !== "number" && typeof val !== "bigint") {
        throw new TypeError(`ftype=${ftype}: value is not number`);
      }
      output.writeI64(val);
      break;

    case TType.I32:
      if (typeof val !== "number") {
        throw new TypeError(`ftype=${ftype}: value is not number`);
      }
      output.writeI32(val);
      break;

    case TType.I16:
      if (typeof val !== "number") {
        throw new TypeError(`ftype=${ftype}: value is not number`);
      }
      output.writeI16(val);
      break;

    case TType.BYTE:
      if (typeof val !== "number") {
        throw new TypeError(`ftype=${ftype}: value is not number`);
      }
      output.writeByte(val);
      break;

    case TType.BOOL:
      if (typeof val !== "boolean" && typeof val !== "number") {
        throw new TypeError(`ftype=${ftype}: value is not boolean`);
      }
      output.writeBool(Boolean(val));
      break;

    case TType.STRUCT: {
      if (!Array.isArray(val)) {
        throw new TypeError(`ftype=${ftype}: value is not struct`);
      }
      writeFields(output, val as NestedArray);
      break;
    }

    case TType.MAP: {
      const [keyType, valueType, obj] = val as [number, number, Record<string, LooseType>];
      writeMapBody(output, keyType, valueType, obj);
      break;
    }

    case TType.LIST:
    case TType.SET: {
      const [elemType, arr] = val as [number, Array<LooseType>];
      writeCollectionBody(output, elemType, arr);
      break;
    }

    default:
      break;
  }
}

function writeMapBody(
  output: TProtocol,
  keyType: number,
  valueType: number,
  obj: Record<string, LooseType>,
): void {
  const keys = Object.keys(obj);
  output.writeMapBegin(keyType, valueType, keys.length);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    writeValue(output, keyType, coerceMapKey(keyType, k));
    writeValue(output, valueType, obj[k]);
  }
}

function writeCollectionBody(output: TProtocol, elemType: number, arr: Array<LooseType>): void {
  output.writeListBegin(elemType, arr.length);
  for (let i = 0, L = arr.length; i < L; i++) {
    writeValue(output, elemType, arr[i]);
  }
}
