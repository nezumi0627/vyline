/**
 * stack の型定義 (stack/_dist) を書き出す。
 * stack は strict でないため、利用側には .ts ではなくこの .d.ts を見せる。
 */
import { rm } from "node:fs/promises";

const stack = `${import.meta.dir}/../stack`;
const sources = [...new Bun.Glob("{base,client}/**/*.ts").scanSync(stack)].filter(
  (path) => !path.endsWith(".test.ts"),
);

const { outputs } = await Bun.build({
  entrypoints: sources.map((path) => `${stack}/${path}`),
  root: stack,
  tsconfig: `${stack}/tsconfig.build.json`,
  target: "bun",
  dts: true,
});

await rm(`${stack}/_dist`, { recursive: true, force: true });
for (const output of outputs) {
  if (output.path.endsWith(".d.ts")) await Bun.write(`${stack}/_dist/${output.path}`, output);
}
