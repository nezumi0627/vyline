/** Linux の既定のブラウザで開く。開けなくても起動は続け、開く URL を出す。 */
export async function openBrowser(url: string): Promise<void> {
  try {
    // コマンドが無いと Bun.spawn が例外を投げる。画面の無い環境では 0 以外で終わる
    const child = Bun.spawn(["xdg-open", url], {
      env: process.env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await child.exited) === 0) return;
  } catch {}
  console.log(`ブラウザを開けませんでした。次の URL を開いてください: ${url}`);
}
