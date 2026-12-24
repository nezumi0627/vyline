import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";

/** レイヤー境界: api → service → line → storage。テストは対象外。 */
const FORBIDDEN = [
  { from: /^storage\//, to: /^(api|service|line)\// },
  { from: /^service\//, to: /^api\// },
];

/** 直すまで残す既知の違反。直したらここからも消す。 */
const KNOWN_LAYER_VIOLATIONS = ["service/androidBackupService.ts → api/requestLimits.ts"];
const KNOWN_CIRCULAR = [
  "storage/chatStore/preview.ts → storage/chatStore/state.ts",
  "storage/chatStore/restore.ts → storage/chatStore/preview.ts",
  "storage/chatStore/restore.ts → storage/chatStore/state.ts",
  "storage/chatStore/state.ts → storage/chatStore/preview.ts",
  "storage/chatStore/state.ts → storage/chatStore/restore.ts",
];

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** 相対 import の一覧。`import("./x").T` のような型の中の import だけは拾えない。 */
function relativeImports(source: string): string[] {
  // Transpiler は型だけの import を捨てるので、先に `type` を外して値の import に見せる。
  const untyped = source
    .replace(/^(import|export) type (?=[{*]|\w+ from)/gm, "$1 ")
    .replace(/^(import|export) \{[^}]*\}/gm, (clause) => clause.replace(/\btype (?=\w)/g, ""));
  return transpiler
    .scan(untyped)
    .imports.map((entry) => entry.path)
    .filter((path) => path.startsWith("."));
}

function loadGraph(root: string): Map<string, string[]> {
  const toKey = (path: string) => relative(root, path).replaceAll("\\", "/");
  const graph = new Map<string, string[]>();
  for (const file of new Bun.Glob("**/*.ts").scanSync({ cwd: root, absolute: true })) {
    if (file.endsWith(".test.ts")) continue;
    const targets = relativeImports(readFileSync(file, "utf8")).map((path) =>
      toKey(Bun.resolveSync(path, dirname(file))),
    );
    graph.set(toKey(file), [...new Set(targets)]);
  }
  return graph;
}

function reaches(graph: Map<string, string[]>, start: string, goal: string): boolean {
  const seen = new Set([start]);
  // Set は反復中に足した要素もたどる。
  for (const file of seen) {
    if (file === goal) return true;
    for (const next of graph.get(file) ?? []) seen.add(next);
  }
  return false;
}

describe("backend のレイヤー境界", () => {
  const graph = loadGraph(import.meta.dir);
  const edges = [...graph].flatMap(([from, targets]) => targets.map((to) => ({ from, to })));
  const format = (list: typeof edges) => list.map(({ from, to }) => `${from} → ${to}`).sort();

  test("型だけの import も拾う", () => {
    const source = [
      'import type { A } from "./a";',
      'import type {\n  B,\n} from "./b";',
      'import { type C } from "./c";',
      'import type D from "./d";',
      'import type * as E from "./e";',
      'export type { F } from "./f";',
      'export { type G } from "./g";',
      'export type * from "./h";',
      "export type I = { type: string };",
      'const j = await import("./j");',
      'import { bun } from "bun";',
    ].join("\n");
    expect(relativeImports(source).sort()).toEqual(
      ["a", "b", "c", "d", "e", "f", "g", "h", "j"].map((name) => `./${name}`),
    );
  });

  test("下の層から上の層を import しない", () => {
    const violations = edges.filter(({ from, to }) =>
      FORBIDDEN.some((rule) => rule.from.test(from) && rule.to.test(to)),
    );
    expect(format(violations)).toEqual(KNOWN_LAYER_VIOLATIONS);
  });

  test("循環する import を増やさない", () => {
    const circular = edges.filter(({ from, to }) => reaches(graph, to, from));
    expect(format(circular)).toEqual(KNOWN_CIRCULAR);
  });
});
