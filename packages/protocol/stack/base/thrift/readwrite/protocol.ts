/**
 * Thrift の Compact / Binary Protocol のうち、read.ts と write.ts が使う部分。
 * 仕様: https://github.com/apache/thrift/tree/master/doc/specs
 */
import { Buffer } from "node:buffer";

export const TType = {
  STOP: 0,
  BOOL: 2,
  BYTE: 3,
  DOUBLE: 4,
  I16: 6,
  I32: 8,
  I64: 10,
  STRING: 11,
  STRUCT: 12,
  MAP: 13,
  SET: 14,
  LIST: 15,
  UUID: 16,
} as const;

export interface TMessage {
  fname: string;
  mtype: number;
  rseqid: number;
}

const EMPTY = Buffer.alloc(0);

function toI64(value: number | bigint): bigint {
  if (typeof value === "bigint") return BigInt.asIntN(64, value);
  if (Math.abs(value) > 2 ** 64) throw new RangeError(`thrift: ${value} is outside I64 range`);
  return BigInt.asIntN(64, BigInt(Math.trunc(value) || 0));
}

/** Number で正確に表せる値は number、それ以外は bigint にする */
function fromI64(value: bigint): number | bigint {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
}

export abstract class TProtocol {
  protected pos = 0;
  private out: Buffer = EMPTY;
  private outLength = 0;

  constructor(protected readonly input: Buffer = EMPTY) {}

  // ── 書き込み ──

  /** 書き込んだ内容を返す */
  finish(): Buffer {
    return this.out.subarray(0, this.outLength);
  }

  /** size バイトぶん進め、書き始める位置を返す */
  private reserve(size: number): number {
    const at = this.outLength;
    const end = at + size;
    if (end > this.out.length) {
      const grown = Buffer.alloc(Math.max(end, this.out.length * 2, 256));
      this.out.copy(grown, 0, 0, at);
      this.out = grown;
    }
    this.outLength = end;
    return at;
  }

  writeByte(value: number): void {
    const at = this.reserve(1);
    this.out[at] = value;
  }

  writeBinary(value: Buffer): void {
    this.writeSize(value.length);
    const at = this.reserve(value.length);
    this.out.set(value, at);
  }

  writeString(value: string): void {
    const size = Buffer.byteLength(value, "utf8");
    this.writeSize(size);
    const at = this.reserve(size);
    this.out.write(value, at, "utf8");
  }

  protected view(size: number): DataView {
    const at = this.reserve(size);
    return new DataView(this.out.buffer, this.out.byteOffset + at, size);
  }

  protected abstract writeSize(size: number): void;
  abstract writeStructBegin(): void;
  abstract writeStructEnd(): void;
  abstract writeFieldBegin(type: number, id: number): void;
  abstract writeMapBegin(keyType: number, valueType: number, size: number): void;
  /** list と set は同じ形 */
  abstract writeListBegin(elemType: number, size: number): void;
  abstract writeBool(value: boolean): void;
  abstract writeI16(value: number): void;
  abstract writeI32(value: number): void;
  abstract writeI64(value: number | bigint): void;
  abstract writeDouble(value: number): void;

  // ── 読み込み ──

  /** size バイトぶん進め、読み始める位置を返す。足りなければ例外 */
  protected take(size: number): number {
    const at = this.pos;
    if (at + size > this.input.length) throw new RangeError("thrift: unexpected end of input");
    this.pos = at + size;
    return at;
  }

  readByte(): number {
    return this.input.readInt8(this.take(1));
  }

  /** 入力と同じメモリを指す */
  readBinary(): Buffer {
    const size = this.readSize();
    const at = this.take(size);
    return this.input.subarray(at, at + size);
  }

  /** 値としては扱わない型を読み飛ばす */
  skip(type: number): void {
    if (type !== TType.UUID) throw new Error(`thrift: invalid type ${type}`);
    this.take(16);
  }

  protected abstract readSize(): number;
  abstract readMessageBegin(): TMessage;
  abstract readStructBegin(): void;
  abstract readStructEnd(): void;
  abstract readFieldBegin(): { ftype: number; fid: number };
  abstract readMapBegin(): { ktype: number; vtype: number; size: number };
  /** list と set は同じ形 */
  abstract readListBegin(): { etype: number; size: number };
  abstract readBool(): boolean;
  abstract readI16(): number;
  abstract readI32(): number;
  abstract readI64(): number | bigint;
  abstract readDouble(): number;
}

export class TBinaryProtocol extends TProtocol {
  protected writeSize(size: number): void {
    this.writeI32(size);
  }
  writeStructBegin(): void {}
  writeStructEnd(): void {}
  writeFieldBegin(type: number, id: number): void {
    this.writeByte(type);
    this.writeI16(id);
  }
  writeMapBegin(keyType: number, valueType: number, size: number): void {
    this.writeByte(keyType);
    this.writeByte(valueType);
    this.writeI32(size);
  }
  writeListBegin(elemType: number, size: number): void {
    this.writeByte(elemType);
    this.writeI32(size);
  }
  writeBool(value: boolean): void {
    this.writeByte(value ? 1 : 0);
  }
  writeI16(value: number): void {
    this.view(2).setInt16(0, value);
  }
  writeI32(value: number): void {
    this.view(4).setInt32(0, value);
  }
  writeI64(value: number | bigint): void {
    this.view(8).setBigInt64(0, toI64(value));
  }
  writeDouble(value: number): void {
    this.view(8).setFloat64(0, value);
  }

  protected readSize(): number {
    const size = this.readI32();
    if (size < 0) throw new RangeError(`thrift: negative size ${size}`);
    return size;
  }
  readMessageBegin(): TMessage {
    const first = this.readI32();
    if (first >= 0) {
      // 版の無い古い形: 名前の長さから始まる
      const at = this.take(first);
      const fname = this.input.toString("utf8", at, at + first);
      return { fname, mtype: this.readByte(), rseqid: this.readI32() };
    }
    if (first >>> 16 !== 0x8001) throw new Error(`thrift: bad binary version ${first}`);
    return {
      fname: this.readBinary().toString("utf8"),
      mtype: first & 0xff,
      rseqid: this.readI32(),
    };
  }
  readStructBegin(): void {}
  readStructEnd(): void {}
  readFieldBegin(): { ftype: number; fid: number } {
    const ftype = this.readByte();
    return { ftype, fid: ftype === TType.STOP ? 0 : this.readI16() };
  }
  readMapBegin(): { ktype: number; vtype: number; size: number } {
    return { ktype: this.readByte(), vtype: this.readByte(), size: this.readI32() };
  }
  readListBegin(): { etype: number; size: number } {
    return { etype: this.readByte(), size: this.readI32() };
  }
  readBool(): boolean {
    return this.readByte() !== 0;
  }
  readI16(): number {
    return this.input.readInt16BE(this.take(2));
  }
  readI32(): number {
    return this.input.readInt32BE(this.take(4));
  }
  readI64(): number | bigint {
    return fromI64(this.input.readBigInt64BE(this.take(8)));
  }
  readDouble(): number {
    return this.input.readDoubleBE(this.take(8));
  }
}

const COMPACT_TRUE = 1;
const COMPACT_FALSE = 2;
/** 添字が Compact の型番号。BOOL は 1 (true) と 2 (false) の両方 */
const COMPACT_TO_TTYPE: readonly number[] = [
  TType.STOP,
  TType.BOOL,
  TType.BOOL,
  TType.BYTE,
  TType.I16,
  TType.I32,
  TType.I64,
  TType.DOUBLE,
  TType.STRING,
  TType.LIST,
  TType.SET,
  TType.MAP,
  TType.STRUCT,
  TType.UUID,
];

function toCompactType(type: number): number {
  return Math.max(COMPACT_TO_TTYPE.indexOf(type), 0);
}

function fromCompactType(type: number): number {
  const ttype = COMPACT_TO_TTYPE[type];
  if (ttype === undefined) throw new Error(`thrift: unknown compact type ${type}`);
  return ttype;
}

export class TCompactProtocol extends TProtocol {
  // フィールド番号は、同じ struct の 1 つ前との差で表す
  private lastFieldId = 0;
  private readonly outerFieldIds: number[] = [];
  // BOOL のフィールドは、値がヘッダーの型に入る
  private pendingBoolId: number | undefined;
  private fieldBool: boolean | undefined;

  private structBegin(): void {
    this.outerFieldIds.push(this.lastFieldId);
    this.lastFieldId = 0;
  }
  private structEnd(): void {
    this.lastFieldId = this.outerFieldIds.pop() ?? 0;
  }

  private writeVarint(low: number, high = 0): void {
    let lo = low >>> 0;
    let hi = high >>> 0;
    while (hi !== 0 || lo > 0x7f) {
      this.writeByte((lo & 0x7f) | 0x80);
      lo = ((lo >>> 7) | (hi << 25)) >>> 0;
      hi >>>= 7;
    }
    this.writeByte(lo);
  }
  protected writeSize(size: number): void {
    this.writeVarint(size);
  }
  writeStructBegin(): void {
    this.structBegin();
  }
  writeStructEnd(): void {
    this.structEnd();
  }
  writeFieldBegin(type: number, id: number): void {
    if (type === TType.BOOL) this.pendingBoolId = id;
    else this.writeFieldHeader(toCompactType(type), id);
  }
  private writeFieldHeader(compactType: number, id: number): void {
    const delta = id - this.lastFieldId;
    if (delta > 0 && delta <= 15) {
      this.writeByte((delta << 4) | compactType);
    } else {
      this.writeByte(compactType);
      this.writeI16(id);
    }
    this.lastFieldId = id;
  }
  writeMapBegin(keyType: number, valueType: number, size: number): void {
    this.writeVarint(size);
    if (size > 0) this.writeByte((toCompactType(keyType) << 4) | toCompactType(valueType));
  }
  writeListBegin(elemType: number, size: number): void {
    const compactType = toCompactType(elemType);
    if (size < 15) {
      this.writeByte((size << 4) | compactType);
    } else {
      this.writeByte(0xf0 | compactType);
      this.writeVarint(size);
    }
  }
  writeBool(value: boolean): void {
    const compact = value ? COMPACT_TRUE : COMPACT_FALSE;
    if (this.pendingBoolId === undefined) {
      this.writeByte(compact);
    } else {
      this.writeFieldHeader(compact, this.pendingBoolId);
      this.pendingBoolId = undefined;
    }
  }
  writeI16(value: number): void {
    this.writeI32(value);
  }
  writeI32(value: number): void {
    this.writeVarint((value << 1) ^ (value >> 31));
  }
  writeI64(value: number | bigint): void {
    const n = toI64(value);
    const zigzag = BigInt.asUintN(64, (n << 1n) ^ (n >> 63n));
    this.writeVarint(Number(zigzag & 0xffffffffn), Number(zigzag >> 32n));
  }
  writeDouble(value: number): void {
    this.view(8).setFloat64(0, value, true);
  }

  /** 上位・下位 32 ビットに分けて返す */
  private readVarint(): { lo: number; hi: number } {
    let lo = 0;
    let hi = 0;
    for (let shift = 0; shift < 70; shift += 7) {
      const byte = this.readByte();
      const bits = byte & 0x7f;
      if (shift < 32) lo |= bits << shift;
      if (shift === 28) hi = bits >>> 4;
      if (shift > 28) hi |= bits << (shift - 32);
      if (byte >= 0) return { lo: lo >>> 0, hi: hi >>> 0 };
    }
    throw new Error("thrift: varint is longer than 10 bytes");
  }
  protected readSize(): number {
    const { lo, hi } = this.readVarint();
    if (hi !== 0) throw new RangeError("thrift: size is too large");
    return lo;
  }
  readMessageBegin(): TMessage {
    const protocolId = this.readByte() & 0xff;
    if (protocolId !== 0x82) throw new Error(`thrift: bad compact protocol id ${protocolId}`);
    const versionAndType = this.readByte();
    const version = versionAndType & 0x1f;
    if (version !== 1) throw new Error(`thrift: bad compact version ${version}`);
    return {
      mtype: (versionAndType >> 5) & 0x07,
      rseqid: this.readVarint().lo,
      fname: this.readBinary().toString("utf8"),
    };
  }
  readStructBegin(): void {
    this.structBegin();
  }
  readStructEnd(): void {
    this.structEnd();
  }
  readFieldBegin(): { ftype: number; fid: number } {
    const header = this.readByte();
    const compactType = header & 0x0f;
    if (compactType === 0) return { ftype: TType.STOP, fid: 0 };
    const delta = (header >> 4) & 0x0f;
    const fid = delta === 0 ? this.readI16() : this.lastFieldId + delta;
    const ftype = fromCompactType(compactType);
    if (ftype === TType.BOOL) this.fieldBool = compactType === COMPACT_TRUE;
    this.lastFieldId = fid;
    return { ftype, fid };
  }
  readMapBegin(): { ktype: number; vtype: number; size: number } {
    const size = this.readSize();
    const types = size === 0 ? 0 : this.readByte();
    return {
      ktype: fromCompactType((types >> 4) & 0x0f),
      vtype: fromCompactType(types & 0x0f),
      size,
    };
  }
  readListBegin(): { etype: number; size: number } {
    const header = this.readByte();
    const short = (header >> 4) & 0x0f;
    const size = short === 15 ? this.readSize() : short;
    return { etype: fromCompactType(header & 0x0f), size };
  }
  readBool(): boolean {
    const value = this.fieldBool ?? this.readByte() === COMPACT_TRUE;
    this.fieldBool = undefined;
    return value;
  }
  readI16(): number {
    return this.readI32();
  }
  readI32(): number {
    const { lo } = this.readVarint();
    return (lo >>> 1) ^ -(lo & 1);
  }
  readI64(): number | bigint {
    const { lo, hi } = this.readVarint();
    const zigzag = (BigInt(hi) << 32n) | BigInt(lo);
    return fromI64((zigzag >> 1n) ^ -(zigzag & 1n));
  }
  readDouble(): number {
    return this.input.readDoubleLE(this.take(8));
  }
}
