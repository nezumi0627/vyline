import { assertEquals, assertThrows } from "@vyline-dev/protocol/stack/assert";
import { type NestedArray, Protocols } from "./declares.ts";
import { readThrift, readThriftStruct } from "./read.ts";
import { writeStruct, writeThrift } from "./write.ts";

const hex = (data: Uint8Array): string => Buffer.from(data).toString("hex");

const VALUE: NestedArray = [
  [2, 1, true],
  [2, 2, false],
  [3, 3, -128],
  [4, 4, 35.6812],
  [6, 5, -32768],
  [8, 6, 2147483647],
  [10, 7, -(1n << 63n)],
  [10, 8, 1734870000123],
  [11, 9, "日本語🔑"],
  [11, 10, Buffer.from([0xff, 0x00])],
  [12, 30, [[8, 1, -1]]],
  [13, 31, [11, 8, { a: 1 }]],
  [13, 32, [11, 8, {}]],
  [14, 33, [11, ["x"]]],
  [15, 34, [8, Array.from({ length: 15 }, (_, i) => i)]],
  [15, 35, [12, [[[2, 1, true]], []]]],
];

// 期待値は npm の thrift 0.23.0 で書き出したもの
const EXPECTED = {
  3: "0200010102000200030003800400044041d7318fc5048106000580000800067fffffff0a000780000000000000000a000800000193ee4f61fb0b00090000000de697a5e69cace8aa9ef09f94910b000a00000002ff000c001e080001ffffffff000d001f0b08000000010000000161000000010d00200b08000000000e00210b0000000100000001780f0022080000000f000000000000000100000002000000030000000400000005000000060000000700000008000000090000000a0000000b0000000c0000000d0000000e0f00230c0000000202000101000000",
  4: "11121380178104c58f31d7414014ffff0315feffffff0f16ffffffffffffffffff0116f687fbe4fd64180de697a5e69cace8aa9ef09f94911802ff000c3c1501001b01850161021b001a18017819f50f00020406080a0c0e10121416181a1c192c11000000",
} as const;

for (const key of [3, 4] as const) {
  const protocol = Protocols[key];

  Deno.test(`protocol ${key}: npm の thrift と同じバイト列になり、元の値に戻る`, () => {
    const bytes = writeStruct(VALUE, protocol);
    assertEquals(hex(bytes), EXPECTED[key]);
    assertEquals(readThriftStruct(bytes, protocol), {
      1: true,
      2: false,
      3: -128,
      4: 35.6812,
      5: -32768,
      6: 2147483647,
      7: -(1n << 63n),
      8: 1734870000123,
      9: "日本語🔑",
      10: Buffer.from([0xff, 0x00]),
      30: { 1: -1 },
      31: { a: 1 },
      32: {},
      33: ["x"],
      34: Array.from({ length: 15 }, (_, i) => i),
      35: [{ 1: true }, {}],
    });
  });

  Deno.test(`protocol ${key}: 途中で切れた入力はどこで切れても例外になる`, () => {
    const bytes = writeThrift(VALUE, "test", protocol).slice(0, -1);
    assertEquals(readThrift(bytes, protocol)._info.fname, "test");
    for (let size = 0; size < bytes.length; size++) {
      assertThrows(() => readThrift(bytes.subarray(0, size), protocol));
    }
  });

  Deno.test(`protocol ${key}: list と map の中の BOOL を読める`, () => {
    const value: NestedArray = [
      [15, 1, [2, [true, false]]],
      [13, 2, [8, 2, { 1: true, 2: false }]],
    ];
    assertEquals(readThriftStruct(writeStruct(value, protocol), protocol), {
      1: [true, false],
      2: { 1: true, 2: false },
    });
  });
}

Deno.test("大きすぎる長さは、確保せずに例外になる", () => {
  for (const [key, bytes] of [
    [3, "0b00017fffffff"],
    [3, "0b0001ffffffff"],
    [3, "0f0001027fffffff"],
    [4, "18ffffffff0f"],
    [4, "19f1ffffffffff01"],
    [4, "18ffffffffffffffffffff01"],
  ] as const) {
    assertThrows(() => readThriftStruct(Buffer.from(bytes, "hex"), Protocols[key]));
  }
});
