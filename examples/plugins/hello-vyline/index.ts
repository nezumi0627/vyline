import { definePlugin } from "@vyline-dev/plugin-sdk";

// サンプル: 受信メッセージをログに出し、累計件数をプラグイン設定に保存する。
export default definePlugin({
  async activate(ctx) {
    const current = await ctx.settings.get("receivedCount");
    let count = typeof current === "number" ? current : 0;
    ctx.log("hello-vyline activated", { receivedCount: count });
    ctx.onMessage(async (message) => {
      count += 1;
      await ctx.settings.set("receivedCount", count);
      ctx.log("message received", { chatId: message.chatId, count });
    });
  },
});
