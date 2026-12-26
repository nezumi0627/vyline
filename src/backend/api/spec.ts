/**
 * api/spec.ts — ルートの定義から OpenAPI 3.1 の仕様を作る。
 *
 * operationId は可能な限り LINE プロトコルの関数名（RPC_DICTIONARY の
 * canonicalName、linejs 相当）を尊重する。LINE に対応 RPC が無いものは
 * Vyline 拡張として camelCase で定義する。
 */
import { createRouter } from "./openapi.js";
import { publicRouter } from "./public.js";
import { bffRouter, statusRouter } from "./routes.js";

export type Spec = ReturnType<ReturnType<typeof createRouter>["getOpenAPI31Document"]>;

/** 起動を遅くしないように、最初に求められたときに 1 度だけ作る。 */
const once = <T>(make: () => T) => {
  let value: T | undefined;
  return () => (value ??= make());
};

/** 画面用 API (BFF) */
export const bffSpec: () => Spec = once(() => {
  const router = createRouter();
  router.route("/", statusRouter);
  router.route("/", bffRouter);
  return router.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Vyline BFF API",
      version: "0.6.0",
      license: { name: "MIT" },
      description:
        "Vyline フロントエンドが利用する内部 BFF API。セッション Cookie / ローカル実行を前提とし、" +
        "外部公開は想定していない。安定した公開 API は /v1 (openapi.yaml) を使用すること。\n\n" +
        "operationId は LINE プロトコルの関数名（sendMessage / unsendMessage / sendChatChecked など、" +
        "RPC_DICTIONARY canonicalName 準拠）を尊重している。",
    },
    servers: [{ url: "{baseUrl}", variables: { baseUrl: { default: "http://127.0.0.1:3001" } } }],
    security: [],
    tags: [
      { name: "session", description: "セッション・プロフィール・ヘルスチェック" },
      { name: "auth", description: "ログイン・アカウントの切り替え" },
      { name: "subdevices", description: "LAN の端末のペアリング" },
      { name: "chats", description: "チャット一覧・グループ管理・起動時 hydrate" },
      { name: "messages", description: "メッセージ取得・送信・既読・編集・リアクション" },
      { name: "media", description: "メディア送受信（複数一括含む）" },
      { name: "stickers", description: "スタンプ・絵文字・コンビネーションスタンプ" },
      { name: "contacts", description: "連絡先・ブロック" },
      { name: "square", description: "オープンチャット" },
      { name: "notes", description: "ノート" },
      { name: "albums", description: "アルバム" },
      { name: "polls", description: "アンケート" },
      { name: "schedule", description: "予定" },
      { name: "announcements", description: "アナウンス" },
      { name: "calls", description: "通話" },
      { name: "recordings", description: "通話の記録" },
      { name: "backup", description: "VylineBackup の作成・復元" },
      { name: "credentials", description: "認証情報の安全な引き継ぎ・再発行" },
      { name: "storage", description: "キャッシュ・ストレージ管理" },
      { name: "settings", description: "アカウントごとの設定" },
      { name: "handoff", description: "別の端末への設定の引き継ぎ" },
      { name: "push", description: "プッシュ通知" },
      { name: "plugins", description: "プラグイン" },
      { name: "agent-i", description: "Agent i" },
      { name: "cdn", description: "LINE の CDN の画像" },
      { name: "updater", description: "更新" },
      { name: "diagnostics", description: "診断記録・不具合報告" },
      { name: "debug", description: "動作の確認" },
      { name: "misc", description: "その他（プロキシ・復元など Vyline 拡張）" },
    ],
  });
});

/** 公開 REST API (/v1) */
export const publicSpec: () => Spec = once(() =>
  publicRouter.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Vyline Public API",
      version: "1.0.0",
      description: `Vyline セルフホスト型 LINE クライアントの公開 REST API。
Bearer トークン認証が必要です（\`VYLINE_API_ADMIN_SECRET\` でトークンを作成）。

## クイックスタート

1. \`VYLINE_API_ADMIN_SECRET=<secret>\` で Vyline を起動
2. 管理者トークンを作成:
   \`\`\`
   curl -X POST http://localhost:3001/v1/tokens \\
     -H "Authorization: Bearer <secret>" \\
     -H "Content-Type: application/json" \\
     -d '{"name":"my-bot","accountIds":["main"]}'
   \`\`\`
3. 取得した \`vyl_...\` トークンを Bearer として使用
`,
    },
    servers: [
      {
        url: "{baseUrl}/v1",
        variables: {
          baseUrl: { default: "http://localhost:3001", description: "Vyline サーバー URL" },
        },
      },
    ],
    security: [{ bearerAuth: [] }],
  }),
);

export const publicSpecYaml = once(() => Bun.YAML.stringify(publicSpec(), null, 2));
