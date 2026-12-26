/**
 * pushHide.ts
 *
 * Web Push（および画面内通知）の「内容を隠す」実効フラグ。
 * 「通知の内容を隠す」設定と配信者モードのどちらか一方が ON なら隠す。
 * 既存の隠す設定は残し、配信者モードはそれに OR で統合する。
 *
 * サーバー側は購読ごとの hideContent フラグだけを見るため、クライアント
 * がこの実効値を購読時に送る。隠すときはペイロード自体に送信者名・
 * アイコンを含めない（表示時に使わないだけではプッシュサーバー経由で
 * 情報が漏れる）。
 */
export function shouldHidePushContent(settings: {
  hideNotificationContent?: boolean;
  streamerMode: boolean;
}): boolean {
  return (settings.hideNotificationContent ?? true) || settings.streamerMode;
}
