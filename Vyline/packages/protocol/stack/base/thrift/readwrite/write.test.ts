import { assertEquals } from "@vyline-dev/protocol/stack/assert";
import { writeStruct, writeThrift } from "./write.ts";
import { readThrift } from "./read.ts";
import { type NestedArray, Protocols } from "./declares.ts";

// Thrift type id for I64.
const I64 = 10;

const hex = (data: Uint8Array): string =>
  Array.from(data)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const i64Field = (fid: number, value: bigint): NestedArray => [[I64, fid, value]] as NestedArray;

// Regression for #193: bigint I64 fields (e.g. a message ID in talk.react)
// were passed to node-int64 as a decimal string, which that library parsed as
// hex, silently corrupting the value and making LINE return MESSAGE_NOT_FOUND.
Deno.test("writeThrift round-trips a large bigint I64 without corruption", () => {
  // 618946633287860670 > Number.MAX_SAFE_INTEGER, taken straight from #193.
  const messageId = 618946633287860670n;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(i64Field(1, messageId), "react", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], messageId);
  }
});

Deno.test("writeStruct encodes the exact 64-bit big-endian I64 octets", () => {
  // Binary protocol writes the field header (0a=I64, 0001=fid) followed by
  // the raw 8 bytes and a trailing field stop (00). The corrupt decimal-as-hex
  // path produced different bytes, so this pins the correct wire encoding.
  const bytes = writeStruct(i64Field(1, 618946633287860670n), Protocols[3]);
  assertEquals(hex(bytes), "0a0001" + "0896f0af040c01be" + "00");
});

Deno.test("writeStruct encodes negative I64 as two's complement", () => {
  // asUintN(64) keeps negative I64 values correct (full 0xff.. byte fill)
  // rather than zero-extending the low 32 bits.
  const bytes = writeStruct(i64Field(1, -5n), Protocols[3]);
  assertEquals(hex(bytes), "0a0001" + "fffffffffffffffb" + "00");
});

Deno.test("writeThrift round-trips a small bigint I64", () => {
  // Values within Number.MAX_SAFE_INTEGER come back as a number on read.
  const bytes = writeThrift(i64Field(1, 5n), "x", Protocols[4]);
  const parsed = readThrift(bytes, Protocols[4]);
  assertEquals(parsed.data[1], 5);
});

// The writer/reader were unified around the NestedArray schema; these pin the
// behaviors that previously broke or silently corrupted the wire.

Deno.test("negative I64 round-trips signed on both protocols", () => {
  // The old reader parsed the 8 bytes as an unsigned hex string, so -5 came
  // back as 18446744073709551611n. Small magnitudes come back as numbers.
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(i64Field(1, -5n), "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], -5);
  }
});

Deno.test("bigint I64 works inside list elements", () => {
  // The old element writer only accepted numbers for I64 and threw on bigint,
  // e.g. a list of subscription ids ([15, fid, [10, [...]]]).
  const value: NestedArray = [[15, 2, [10, [1n, 9007199254740993n]]]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[2], [1, 9007199254740993n]);
  }
});

Deno.test("BYTE fields are written instead of silently dropped", () => {
  // struct.ts declares byte fields (e.g. Message.sessionId [3, 19, …]) that
  // the old writer never emitted. thrift BYTE is signed (-128..127).
  const value: NestedArray = [[3, 1, 100]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], 100);
  }
});

Deno.test("I16 fields round-trip", () => {
  const value: NestedArray = [[6, 1, -1234]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], -1234);
  }
});

Deno.test("a list of structs keeps an empty struct element on the wire", () => {
  // Collections declare their element count up front, so skipping an empty
  // struct element desyncs the wire. It must be written as a bare empty
  // struct instead.
  const value: NestedArray = [[15, 1, [12, [[[8, 1, 7]], []]]]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], [{ 1: 7 }, {}]);
  }
});

Deno.test("STRING fields decode once: utf8 becomes string, invalid utf8 stays Buffer", () => {
  const value: NestedArray = [
    [11, 1, Buffer.from([0xff, 0x00, 0xde, 0xad])],
    [11, 2, "hello"],
  ] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1] instanceof Buffer, true);
    assertEquals(Array.from(parsed.data[1] as Buffer), [0xff, 0x00, 0xde, 0xad]);
    assertEquals(parsed.data[2], "hello");
  }
});

Deno.test("map numeric keys are coerced and round-trip", () => {
  const value: NestedArray = [[13, 1, [8, 11, { 5: "five" }]]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], { 5: "five" });
  }
});

Deno.test("a leading U+FEFF in a STRING field survives the round-trip", () => {
  // TextDecoder strips a leading BOM by default, unlike the legacy
  // bin.toString("utf8"); message text starting with U+FEFF must not lose it.
  const value: NestedArray = [[11, 1, "\uFEFFhello"]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], "\uFEFFhello");
  }
});

Deno.test("I16 map keys are coerced and round-trip", () => {
  const value: NestedArray = [[13, 1, [6, 11, { 5: "five" }]]] as NestedArray;
  for (const protocol of [Protocols[3], Protocols[4]]) {
    const bytes = writeThrift(value, "x", protocol);
    const parsed = readThrift(bytes, protocol);
    assertEquals(parsed.data[1], { 5: "five" });
  }
});
