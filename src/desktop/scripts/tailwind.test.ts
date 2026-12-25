import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import tailwind from "./tailwind.ts";

let dir: string;
let css: string;

beforeAll(async () => {
  // tailwindcss を解決できるよう、リポジトリの中に置く
  dir = await mkdtemp(join(import.meta.dir, ".tailwind-test-"));
  await Bun.write(
    join(dir, "src/index.css"),
    '@import "tailwindcss/utilities.css";\n.own { gap: 7px }',
  );
  await Bun.write(
    join(dir, "src/components/a.tsx"),
    `const on = true;
export const A = () => (
  <p className={\`flex \${on ? "p-[13px]" : 'hover:underline'}\`}>
    <b className="[&>svg]:w-[17px] before:content-['x'] data-[state=open]:block" />
  </p>
);`,
  );
  const { outputs } = await Bun.build({
    entrypoints: [join(dir, "src/index.css")],
    plugins: [tailwind],
  });
  css = await outputs[0]!.text();
});
afterAll(() => rm(dir, { recursive: true, force: true }));

test.each([
  ["普通のクラス", "display: flex"],
  ['` の中の " のクラス', "padding: 13px"],
  ["` の中の ' のクラス", "text-decoration-line: underline"],
  ["> を含むクラス", "width: 17px"],
  ["' を含むクラス", '--tw-content: "x"'],
  ["= を含むクラス", '[data-state="open"]'],
  ["index.css に書いた CSS", "gap: 7px"],
])("%s が CSS に入る", (_, expected) => {
  expect(css).toContain(expected);
});

test("使っていないクラスは入らない", () => {
  expect(css).not.toContain("display: grid");
});
