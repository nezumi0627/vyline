import { expect, test } from "bun:test";
import { hostname } from "node:os";
import { join } from "node:path";

const LOGGER = JSON.stringify(join(import.meta.dir, "logger.ts"));

function spawnLogger(script: string, level = "info") {
  return Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { logger, childLogger } = await import(${LOGGER}); const log = childLogger("test"); ${script}`,
    ],
    { env: { ...process.env, LOG_LEVEL: level }, stdout: "pipe", stderr: "pipe" },
  );
}

async function run(script: string, level?: string) {
  const child = spawnLogger(script, level);
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const lines = out.split("\n").slice(0, -1);
  return { pid: child.pid, code: await child.exited, err, lines };
}

test("1 行 1 件の JSON を、level・time・pid・hostname・subsystem・項目・msg の順で出す", async () => {
  const before = Date.now();
  const { pid, lines } = await run(`
    log.warn({ count: 1, skip: undefined, fn() {}, nan: NaN, msg: "inner" }, "a\\n\\"b\\" 100% %s");
    logger.info("root");
  `);
  const time = Number(/"time":(\d{13})/.exec(lines[0]!)?.[1]);
  expect(time).toBeGreaterThanOrEqual(before);
  expect(time).toBeLessThanOrEqual(Date.now());
  const head = `"pid":${pid},"hostname":${JSON.stringify(hostname())}`;
  expect(lines.map((line) => line.replace(/"time":\d{13}/, '"time":0'))).toEqual([
    `{"level":40,"time":0,${head},"subsystem":"test","count":1,"nan":null,"msg":"inner","msg":"a\\n\\"b\\" 100% %s"}`,
    `{"level":30,"time":0,${head},"msg":"root"}`,
  ]);
});

test("項目・入れ子・配列・Error・メッセージのどこにあっても秘密を出さない", async () => {
  const keys = ["token", "cookie", "password", "sessionId", "privateKey", "accessKey", "auth"];
  const pii = ["accountId", "chatMid", "email", "displayName", "text", "url", "deviceId", "lanIp"];
  const { lines, code } = await run(`
    const secret = "Bearer LEAK token=LEAK LEAK@example.com C:\\\\LEAK\\\\x /home/data/LEAK";
    const error = Object.assign(new Error(secret, { cause: new Error(secret) }), { token: "LEAK", pin: "LEAK" });
    const values = [secret, error, [secret, { token: "LEAK" }], { a: { b: [{ mid: "LEAK", c: secret }] } }];
    for (const value of values) {
      log.info({ value }, secret);
      log.info({ err: value });
      log.info(value, secret);
      log.info({}, value);
      logger.error({ reason: value, big: 1n }, secret);
    }
    for (const key of ${JSON.stringify([...keys, ...pii])}) {
      log.info({ [key]: "LEAK", nested: [{ [key]: { x: "LEAK" } }] }, "key");
    }
  `);
  expect(code).toBe(0);
  expect(lines).toHaveLength(20 + keys.length + pii.length);
  expect(lines.join("\n")).not.toContain("LEAK");
  expect(JSON.parse(lines[8]!).msg).toEqual({
    name: "Error",
    message: expect.stringContaining("[REDACTED_SECRET]"),
    stack: expect.any(String),
  });
  const byKey = lines.slice(20).map((line) => JSON.parse(line));
  for (const [i, key] of [...keys, ...pii].entries()) {
    const mark = i < keys.length ? "[REDACTED_SECRET]" : "[REDACTED_PII]";
    expect(byKey[i]).toMatchObject({ [key]: mark, nested: [{ [key]: mark }] });
  }
});

test("Error は name・message・stack だけを出し、JSON にできない値でも落ちない", async () => {
  const { lines, code } = await run(`
    log.error({ err: Object.assign(new TypeError("boom"), { code: "X" }) }, "failed");
    log.info({ big: 12345678901234567890n, bad: { toJSON() { throw new Error("x"); } } }, "odd");
    const loop = {};
    loop.self = loop;
    log.info({ loop }, loop);
  `);
  expect(code).toBe(0);
  const [first, second, third] = lines.map((line) => JSON.parse(line));
  expect(first.err).toEqual({ name: "TypeError", message: "boom", stack: expect.any(String) });
  expect(second).toMatchObject({ big: "12345678901234567890", bad: "[unable to serialize]" });
  expect(third).toMatchObject({ loop: "[unable to serialize]", msg: "[unable to serialize]" });
});

test("LOG_LEVEL より低いログは出さず、知らない値なら起動しない", async () => {
  const script = `for (const level of ["trace", "debug", "info", "warn", "error"]) log[level](level);`;
  const levels = async (level: string) =>
    (await run(script, level)).lines.map((line) => JSON.parse(line).level);
  expect(await levels("trace")).toEqual([10, 20, 30, 40, 50]);
  expect(await levels("WARN")).toEqual([40, 50]);
  expect(await levels("silent")).toEqual([]);
  const unknown = await run(script, "verbose");
  expect(unknown.code).not.toBe(0);
  expect(unknown.err).toContain("unknown LOG_LEVEL: verbose");
});

test("大量に出しても、少し出して直後に終了しても、行を落とさない", async () => {
  const script = (count: number) =>
    `for (let i = 0; i < ${count}; i++) log.info({ i, pad: "あ".repeat(100) }, "bulk");`;
  const ids = (lines: string[]) => lines.map((line) => JSON.parse(line).i);
  const bulk = await run(script(5000));
  expect(ids(bulk.lines)).toEqual(Array.from({ length: 5000 }, (_, i) => i));
  const exited = await run(`${script(20)} process.exit(0);`);
  expect(ids(exited.lines)).toEqual(Array.from({ length: 20 }, (_, i) => i));
});

test("stdout を閉じられても、ログの呼び出し元は落ちない", async () => {
  const child = spawnLogger(`
    await Bun.sleep(300);
    for (let i = 0; i < 100; i++) log.info("closed");
    process.exit(7);
  `);
  await child.stdout.cancel();
  expect(await child.exited).toBe(7);
});
