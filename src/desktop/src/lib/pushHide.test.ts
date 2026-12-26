import { describe, expect, test } from "bun:test";
import { shouldHidePushContent } from "./pushHide.js";

describe("shouldHidePushContent", () => {
  test("隠すモード OFF・配信者モード OFF: 表示する", () => {
    expect(shouldHidePushContent({ hideNotificationContent: false, streamerMode: false })).toBe(
      false,
    );
  });

  test("隠すモード ON・配信者モード OFF: 隠す", () => {
    expect(shouldHidePushContent({ hideNotificationContent: true, streamerMode: false })).toBe(
      true,
    );
  });

  test("隠すモード OFF・配信者モード ON: 隠す", () => {
    expect(shouldHidePushContent({ hideNotificationContent: false, streamerMode: true })).toBe(
      true,
    );
  });

  test("隠すモード ON・配信者モード ON: 隠す", () => {
    expect(shouldHidePushContent({ hideNotificationContent: true, streamerMode: true })).toBe(true);
  });

  test("隠すモード未設定: 既定は隠す", () => {
    expect(shouldHidePushContent({ streamerMode: false })).toBe(true);
  });
});
