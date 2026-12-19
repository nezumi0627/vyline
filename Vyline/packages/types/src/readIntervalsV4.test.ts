import { describe, expect, it } from "bun:test";
import { indexReadIntervalsV4, readersAtMessageV4 } from "./readIntervalsV4.js";

describe("read interval V4 helpers", () => {
  it("indexes overlapping intervals and finds all readers at a message", () => {
    const index = indexReadIntervalsV4([
      { readerMid: "u1", startMessageId: "10", endMessageId: "20" },
      { readerMid: "u1", startMessageId: "15", endMessageId: "30" },
      { readerMid: "u2", startMessageId: "25", endMessageId: "35" },
    ]);

    expect(readersAtMessageV4(index, "18")).toEqual(["u1"]);
    expect(readersAtMessageV4(index, 27n)).toEqual(["u1", "u2"]);
    expect(readersAtMessageV4(index, "36")).toEqual([]);
  });

  it("ignores malformed intervals and malformed message IDs", () => {
    const index = indexReadIntervalsV4([
      { readerMid: "u1", startMessageId: "bad", endMessageId: "20" },
      { readerMid: "u2", startMessageId: "10", endMessageId: "20" },
    ]);

    expect(readersAtMessageV4(index, "bad")).toEqual([]);
    expect(readersAtMessageV4(index, "15")).toEqual(["u2"]);
  });
});
