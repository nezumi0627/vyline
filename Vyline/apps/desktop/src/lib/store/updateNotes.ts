import { PRODUCT_VERSION } from "../productVersion.js";

export const UPDATE_NOTES = {
  version: PRODUCT_VERSION,
  title: `Vyline ${PRODUCT_VERSION} — エラー表示と復旧案内を改善`,
  items: [
    "Desktop履歴取り込みの失敗段階を安全なコードで表示し、再現時の診断を改善",
    "起動・ログイン・送信・バックアップなどの失敗を画面内に表示",
    "通信・応答解析エラーから内部情報が表示されないよう改善",
    "macOS配布版の署名を修復し、arm64・x64でZIP展開後の検証を追加",
  ],
};
