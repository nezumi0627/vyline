import { describe, expect, test } from "bun:test";
import { InternalError } from "@vyline-dev/protocol/stack/base";
import {
  classifyLineSessionError,
  extractLineAlertMessage,
  extractLineErrorDetails,
  isLineSessionInvalidError,
} from "./sessionErrors.js";

describe("sessionErrors", () => {
  test("detects NOT_AUTHORIZED_DEVICE + EXPIRED inside InternalError.data", () => {
    const err = new InternalError("RequestError", "Request internal failed, getProfile(/S4)", {
      code: "NOT_AUTHORIZED_DEVICE",
      reason: "EXPIRED",
    });

    expect(extractLineErrorDetails(err)).toEqual({
      code: "NOT_AUTHORIZED_DEVICE",
      reason: "EXPIRED",
      message: "Request internal failed, getProfile(/S4)",
    });
    expect(classifyLineSessionError(err)).toBe("expired_device");
    expect(isLineSessionInvalidError(err)).toBe(true);
  });

  test("normalizes numeric LINE error codes in data", () => {
    const expired = new InternalError("RequestError", "Request internal failed, sync(/SYNC4)", {
      code: 8,
      reason: "EXPIRED",
    });
    const authFailed = new InternalError("RequestError", "Request internal failed, sync(/SYNC4)", {
      code: 1,
    });
    const sessionExpired = new InternalError(
      "RequestError",
      "Request internal failed, getProfile(/S4)",
      { code: 14 },
    );
    const mustRefresh = new InternalError(
      "RequestError",
      "Request internal failed, getProfile(/S4)",
      { code: 119 },
    );

    expect(classifyLineSessionError(expired)).toBe("expired_device");
    expect(classifyLineSessionError(authFailed)).toBe("revoked_session");
    expect(classifyLineSessionError(sessionExpired)).toBe("expired_device");
    expect(classifyLineSessionError(mustRefresh)).toBe("expired_device");
  });

  test("detects nested TalkException payloads under data.e", () => {
    const nested = new InternalError(
      "RequestError",
      "Request internal failed, getContactsV3(/RE4)",
      {
        e: { code: "NOT_AUTHORIZED_DEVICE", reason: "EXPIRED" },
      },
    );

    expect(extractLineErrorDetails(nested)).toMatchObject({
      code: "NOT_AUTHORIZED_DEVICE",
      reason: "EXPIRED",
    });
    expect(classifyLineSessionError(nested)).toBe("expired_device");
    expect(isLineSessionInvalidError(nested)).toBe(true);
  });

  test("classifies revoked device without EXPIRED reason as revoked_session", () => {
    const revoked = new InternalError("RequestError", "Request internal failed, sendMessage(/S4)", {
      code: "NOT_AUTHORIZED_DEVICE",
    });

    expect(classifyLineSessionError(revoked)).toBe("revoked_session");
    expect(isLineSessionInvalidError(revoked)).toBe(true);
  });

  test("ignores non-session protocol errors and timeouts", () => {
    const e2eeRetry = new InternalError(
      "RequestError",
      "Request internal failed, sendMessage(/S4)",
      { code: "E2EE_RETRY_PLAIN" },
    );
    const timeout = new Error("The operation timed out.");
    const notFound = new InternalError("RequestError", "Request internal failed, getChats(/S4)", {
      code: 5,
    });

    expect(classifyLineSessionError(e2eeRetry)).toBeNull();
    expect(isLineSessionInvalidError(e2eeRetry)).toBe(false);
    expect(classifyLineSessionError(timeout)).toBeNull();
    expect(isLineSessionInvalidError(timeout)).toBe(false);
    expect(classifyLineSessionError(notFound)).toBeNull();
    expect(isLineSessionInvalidError(notFound)).toBe(false);
  });

  test("does not treat QR login exceptions as a lost session", () => {
    for (const code of ["ILLEGAL_ARGUMENT", "NOT_ALLOWED_QR_CODE_LOGIN", "INVALID_CONTEXT"]) {
      const qrError = new InternalError(
        "RequestError",
        `Request internal failed, qrCodeLoginForSecure(/acct/lgn/sq/v1): ${code} 理由`,
        { code, alertMessage: "理由" },
      );
      expect(classifyLineSessionError(qrError)).toBeNull();
    }
  });

  test("extracts only the message LINE wrote for users", () => {
    const withData = (data: Record<string, unknown>) =>
      new InternalError("RequestError", "Request internal failed, qrCodeLoginForSecure", data);

    expect(extractLineAlertMessage(withData({ code: 100, alertMessage: "理由" }))).toBe("理由");
    expect(extractLineAlertMessage(withData({ code: 100, alertMessage: " " }))).toBeNull();
    expect(extractLineAlertMessage(withData({ code: 100, reason: "internal" }))).toBeNull();
    expect(extractLineAlertMessage(new Error("internal"))).toBeNull();
  });
});
