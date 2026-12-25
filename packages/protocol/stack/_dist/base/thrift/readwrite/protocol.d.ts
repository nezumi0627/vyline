/**
 * Thrift の Compact / Binary Protocol のうち、read.ts と write.ts が使う部分。
 * 仕様: https://github.com/apache/thrift/tree/master/doc/specs
 */
import { Buffer } from "node:buffer";
export declare const TType: {
    readonly STOP: 0;
    readonly BOOL: 2;
    readonly BYTE: 3;
    readonly DOUBLE: 4;
    readonly I16: 6;
    readonly I32: 8;
    readonly I64: 10;
    readonly STRING: 11;
    readonly STRUCT: 12;
    readonly MAP: 13;
    readonly SET: 14;
    readonly LIST: 15;
    readonly UUID: 16;
};
export interface TMessage {
    fname: string;
    mtype: number;
    rseqid: number;
}
export declare abstract class TProtocol {
    protected readonly input: Buffer;
    protected pos: number;
    private out;
    private outLength;
    constructor(input?: Buffer);
    /** 書き込んだ内容を返す */
    finish(): Buffer;
    /** size バイトぶん進め、書き始める位置を返す */
    private reserve;
    writeByte(value: number): void;
    writeBinary(value: Buffer): void;
    writeString(value: string): void;
    protected view(size: number): DataView;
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
    /** size バイトぶん進め、読み始める位置を返す。足りなければ例外 */
    protected take(size: number): number;
    readByte(): number;
    /** 入力と同じメモリを指す */
    readBinary(): Buffer;
    /** 値としては扱わない型を読み飛ばす */
    skip(type: number): void;
    protected abstract readSize(): number;
    abstract readMessageBegin(): TMessage;
    abstract readStructBegin(): void;
    abstract readStructEnd(): void;
    abstract readFieldBegin(): {
        ftype: number;
        fid: number;
    };
    abstract readMapBegin(): {
        ktype: number;
        vtype: number;
        size: number;
    };
    /** list と set は同じ形 */
    abstract readListBegin(): {
        etype: number;
        size: number;
    };
    abstract readBool(): boolean;
    abstract readI16(): number;
    abstract readI32(): number;
    abstract readI64(): number | bigint;
    abstract readDouble(): number;
}
export declare class TBinaryProtocol extends TProtocol {
    protected writeSize(size: number): void;
    writeStructBegin(): void;
    writeStructEnd(): void;
    writeFieldBegin(type: number, id: number): void;
    writeMapBegin(keyType: number, valueType: number, size: number): void;
    writeListBegin(elemType: number, size: number): void;
    writeBool(value: boolean): void;
    writeI16(value: number): void;
    writeI32(value: number): void;
    writeI64(value: number | bigint): void;
    writeDouble(value: number): void;
    protected readSize(): number;
    readMessageBegin(): TMessage;
    readStructBegin(): void;
    readStructEnd(): void;
    readFieldBegin(): {
        ftype: number;
        fid: number;
    };
    readMapBegin(): {
        ktype: number;
        vtype: number;
        size: number;
    };
    readListBegin(): {
        etype: number;
        size: number;
    };
    readBool(): boolean;
    readI16(): number;
    readI32(): number;
    readI64(): number | bigint;
    readDouble(): number;
}
export declare class TCompactProtocol extends TProtocol {
    private lastFieldId;
    private readonly outerFieldIds;
    private pendingBoolId;
    private fieldBool;
    private structBegin;
    private structEnd;
    private writeVarint;
    protected writeSize(size: number): void;
    writeStructBegin(): void;
    writeStructEnd(): void;
    writeFieldBegin(type: number, id: number): void;
    private writeFieldHeader;
    writeMapBegin(keyType: number, valueType: number, size: number): void;
    writeListBegin(elemType: number, size: number): void;
    writeBool(value: boolean): void;
    writeI16(value: number): void;
    writeI32(value: number): void;
    writeI64(value: number | bigint): void;
    writeDouble(value: number): void;
    /** 上位・下位 32 ビットに分けて返す */
    private readVarint;
    protected readSize(): number;
    readMessageBegin(): TMessage;
    readStructBegin(): void;
    readStructEnd(): void;
    readFieldBegin(): {
        ftype: number;
        fid: number;
    };
    readMapBegin(): {
        ktype: number;
        vtype: number;
        size: number;
    };
    readListBegin(): {
        etype: number;
        size: number;
    };
    readBool(): boolean;
    readI16(): number;
    readI32(): number;
    readI64(): number | bigint;
    readDouble(): number;
}
