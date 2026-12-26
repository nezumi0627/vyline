export const SESSION_REAUTH_MESSAGE =
  "LINEセッションの有効期限が切れました。再認証すると履歴・E2EE鍵・設定はそのまま引き継がれます。";

const LINE_ERROR_CODE_BY_NUMBER: Record<number, string> = {
  1: "AUTHENTICATION_FAILED",
  8: "NOT_AUTHORIZED_DEVICE",
  14: "NOT_AUTHORIZED_SESSION",
  119: "MUST_REFRESH_V3_TOKEN",
};

export interface LineErrorDetails {
  code: string;
  reason: string;
  message: string;
}

export type LineSessionErrorKind = "expired_device" | "revoked_session";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function normalizeCode(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return LINE_ERROR_CODE_BY_NUMBER[raw] ?? String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return LINE_ERROR_CODE_BY_NUMBER[numeric] ?? trimmed;
    }
    return trimmed;
  }
  return "";
}

function normalizeReason(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function extractLineErrorDetails(err: unknown): LineErrorDetails {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const root = asRecord(err);
  const data = asRecord(root?.data);
  const nestedData = asRecord(data?.e);
  const cause = asRecord(root?.cause);
  const causeData = asRecord(cause?.data);
  const causeNestedData = asRecord(causeData?.e);

  const candidates = [data, nestedData, causeData, causeNestedData, root, cause];
  let code = "";
  let reason = "";

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!code) {
      code = normalizeCode(candidate.code);
    }
    if (!reason) {
      reason = normalizeReason(candidate.reason);
    }
    if (code && reason) break;
  }

  return { code, reason, message };
}

/** LINE が利用者向けに返した文 (alertMessage)。無ければ null。 */
export function extractLineAlertMessage(err: unknown): string | null {
  const alertMessage = asRecord(asRecord(err)?.data)?.alertMessage;
  return (typeof alertMessage === "string" && alertMessage.trim()) || null;
}

export function classifyLineSessionError(err: unknown): LineSessionErrorKind | null {
  const { code, reason, message } = extractLineErrorDetails(err);
  const upperCode = code.toUpperCase();
  const upperReason = reason.toUpperCase();
  const upperMsg = message.toUpperCase();

  const isNotAuthorizedDevice =
    upperCode === "NOT_AUTHORIZED_DEVICE" || upperMsg.includes("NOT_AUTHORIZED_DEVICE");
  if (isNotAuthorizedDevice && (upperReason.includes("EXPIRED") || upperMsg.includes("EXPIRED"))) {
    return "expired_device";
  }
  if (
    upperCode === "NOT_AUTHORIZED_SESSION" ||
    upperMsg.includes("NOT_AUTHORIZED_SESSION") ||
    upperCode === "MUST_REFRESH_V3_TOKEN" ||
    upperMsg.includes("MUST_REFRESH_V3_TOKEN")
  ) {
    return "expired_device";
  }
  if (
    isNotAuthorizedDevice ||
    upperCode === "AUTHENTICATION_FAILED" ||
    upperMsg.includes("AUTHENTICATION_FAILED") ||
    message.includes("Authentication Failed") ||
    upperCode === "V3_TOKEN_CLIENT_LOGGED_OUT" ||
    upperMsg.includes("V3_TOKEN_CLIENT_LOGGED_OUT") ||
    message.includes("status=403") ||
    message.toLowerCase().includes("logged out")
  ) {
    return "revoked_session";
  }
  return null;
}

export function isLineSessionInvalidError(err: unknown): boolean {
  return classifyLineSessionError(err) !== null;
}
