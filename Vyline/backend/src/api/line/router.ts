import { Hono } from "hono";

// api/line.ts と機能別モジュール (line/*.ts) が共有するルーター本体。
// モジュールは import された順にこのルーターへルートを登録する。
export const lineRouter = new Hono();
