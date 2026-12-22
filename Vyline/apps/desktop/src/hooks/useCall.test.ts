import { describe, expect, test } from "bun:test";
import { callWsUrl, isPlayablePcm } from "./useCall";

describe("callWsUrl", () => {
  const url = (page: string, dev = false) => callWsUrl(new URL(page), dev, "acc/1", "s&1");
  const path = "/line/acc%2F1/call/ws?sessionId=s%261";

  test.each([
    ["Docker", "http://localhost:3000/", "ws://localhost:3000"],
    ["the packaged app", "http://127.0.0.1:18765/chat?x=1", "ws://127.0.0.1:18765"],
    ["a source checkout", "http://192.168.0.10:3001/", "ws://192.168.0.10:3001"],
    ["an https proxy", "https://vyline.example.com/", "wss://vyline.example.com"],
    [
      "an https proxy on another port",
      "https://vyline.example.com:8443/",
      "wss://vyline.example.com:8443",
    ],
  ])("uses the origin of the page on %s", (_name, page, base) => {
    expect(url(page)).toBe(base + path);
  });

  test("connects to the backend port directly in development", () => {
    expect(url("http://localhost:5173/", true)).toBe(`ws://localhost:3001${path}`);
  });
});

describe("isPlayablePcm", () => {
  test("accepts full and partial even-length frames", () => {
    expect(isPlayablePcm(480)).toBe(true);
    expect(isPlayablePcm(1920)).toBe(true);
    expect(isPlayablePcm(482)).toBe(true);
  });

  test("rejects frames too short to play", () => {
    expect(isPlayablePcm(0)).toBe(false);
    expect(isPlayablePcm(2)).toBe(false);
    expect(isPlayablePcm(478)).toBe(false);
  });

  test("rejects odd byte lengths that would throw RangeError in Int16Array (T3-05)", () => {
    expect(isPlayablePcm(481)).toBe(false);
    expect(isPlayablePcm(1921)).toBe(false);
    expect(() => new Int16Array(new ArrayBuffer(481))).toThrow(RangeError);
  });
});
