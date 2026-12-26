import { type Page, expect, test } from "@playwright/test";
import { PEER_NAME } from "./support/people.js";
import { startVyline } from "./support/vyline.js";

let vyline: Awaited<ReturnType<typeof startVyline>>;

test.beforeAll(async () => {
  vyline = await startVyline();
});

test.afterAll(async () => {
  await vyline?.stop();
});

test("ログインからトーク・設定・再起動まで通しで使える", async ({ page, context }) => {
  // 画面が読むのは Vyline だけ。フォントなどの外部は読み込ませない。
  await context.route(
    (url) => url.origin !== vyline.url,
    (route) => route.abort(),
  );
  const chat = (name: string | RegExp) => page.getByRole("button", { name });
  const messages = messageList(page);
  const input = page.getByLabel("メッセージを入力");
  const compact = page.getByRole("switch", { name: "コンパクト表示" });
  const setting = (name: string) => page.getByRole("switch", { name });

  await test.step("トークンでログインする", async () => {
    await page.goto(vyline.url);
    await page.getByRole("button", { name: "トークン" }).click();
    await page.getByPlaceholder("LINE authToken").fill("e2e-token");
    await page.getByRole("button", { name: "ログイン", exact: true }).click();
  });

  await test.step("規約に同意するまで先へ進めない", async () => {
    const start = page.getByRole("button", { name: "同意して利用を開始する" });
    await expect(start).toBeDisabled();
    await page.getByLabel("上記の利用規約を読み").check();
    await start.click();
  });

  await test.step("初回セットアップを終える", async () => {
    for (let step = 1; step < 5; step++) {
      await expect(page.getByText(`Vyline Setup · ${step}/5`)).toBeVisible();
      const readReceipts = page.getByRole("switch", { name: "既読を送る" });
      if (await readReceipts.isVisible()) await readReceipts.click();
      await page.getByRole("button", { name: "次へ" }).click();
    }
    await page.getByRole("button", { name: "Vylineをはじめる" }).click();
    await page.getByRole("button", { name: "チャットを開く" }).click();
  });

  await test.step("一覧からトークを開き、暗号化された本文を読む", async () => {
    await chat(PEER_NAME).click();
    await expect(messages.getByText("はじめまして")).toBeVisible();
  });

  await test.step("送ったメッセージが、暗号化されて相手に届く", async () => {
    await input.fill("こんにちは");
    await input.press("Enter");
    await expect(messages.getByText("こんにちは")).toBeVisible();
    await expect.poll(() => vyline.sentTexts()).toEqual(["こんにちは"]);
  });

  await test.step("届いたメッセージが、開いているトークと一覧に出る", async () => {
    await vyline.receive("届きました");
    await expect(messages.getByText("届きました")).toBeVisible();
    await expect(chat(/届きました/)).toBeVisible();
  });

  await test.step("一覧とトーク内を検索する", async () => {
    const listSearch = page.getByLabel("チャットを検索");
    await listSearch.fill("いない人");
    await expect(chat(/届きました/)).toBeHidden();
    await listSearch.fill("花子");
    await expect(chat(/届きました/)).toBeVisible();
    await listSearch.fill("");

    await page.getByRole("button", { name: "検索", exact: true }).click();
    await page.getByLabel("トーク内を検索").fill("こんにちは");
    await expect(page.getByText("1/1")).toBeVisible();
  });

  await test.step("設定を変える", async () => {
    await page.getByRole("button", { name: "設定", exact: true }).click();
    // 初回セットアップで切った設定
    await page.getByRole("button", { name: "既読", exact: true }).click();
    await expect(setting("既読を送る")).not.toBeChecked();
    await page.getByRole("button", { name: "表示", exact: true }).click();
    await expect(compact).not.toBeChecked();
    await compact.click();
    await expect(compact).toBeChecked();
    await expect(setting("吹き出しのしっぽ")).toBeChecked();
    await setting("吹き出しのしっぽ").click();
  });

  await test.step("再起動しても、ログイン・トーク・設定が残る", async () => {
    await vyline.restart();
    await page.goto(vyline.url);
    await chat(PEER_NAME).click();
    for (const text of ["はじめまして", "こんにちは", "届きました"]) {
      await expect(messages.getByText(text)).toBeVisible();
    }
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await page.getByRole("button", { name: "表示", exact: true }).click();
    await expect(compact).toBeChecked();
  });

  await test.step("再起動の後も、送受信が続けられる", async () => {
    await page.getByRole("button", { name: "チャットに戻る" }).click();
    await input.fill("また送ります");
    await input.press("Enter");
    await expect.poll(() => vyline.sentTexts()).toEqual(["こんにちは", "また送ります"]);
    await vyline.receive("また届きました");
    await expect(messages.getByText("また届きました")).toBeVisible();
  });
});

test("ほかのブラウザで開いても、サーバーに保存した設定が効く", async ({ page, context }) => {
  await context.route(
    (url) => url.origin !== vyline.url,
    (route) => route.abort(),
  );
  await page.goto(vyline.url);
  await page.getByLabel("上記の利用規約を読み").check();
  await page.getByRole("button", { name: "同意して利用を開始する" }).click();
  await page.getByRole("button", { name: "チャットを開く" }).click();
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "表示", exact: true }).click();
  await expect(page.getByRole("switch", { name: "吹き出しのしっぽ" })).not.toBeChecked();
  // 端末ごとの設定は、引き継がない
  await expect(page.getByRole("switch", { name: "コンパクト表示" })).not.toBeChecked();
});

/** 開いているトークの本文。同じ文字が出る一覧のプレビューと分ける。 */
function messageList(page: Page) {
  return page.locator("[data-pattern]");
}
