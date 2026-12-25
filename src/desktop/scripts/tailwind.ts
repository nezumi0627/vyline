import { compile } from "tailwindcss";
import { dirname, join } from "node:path";

async function loadStylesheet(id: string, base: string) {
  const path = id.startsWith("tailwindcss") ? Bun.resolveSync(id, base) : join(base, id);
  return { path, base: dirname(path), content: await Bun.file(path).text() };
}

/** src/index.css を、画面のコードにあるクラスの分だけの CSS にする。 */
export default {
  name: "tailwind",
  setup(build) {
    build.onLoad({ filter: /src[\\/]index\.css$/ }, async ({ path }) => {
      const src = dirname(path);
      const words = new Set<string>();
      for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({ cwd: src, absolute: true })) {
        const code = await Bun.file(file).text();
        // クラスでない単語は Tailwind が無視する。2 つ目は content-['…'] のように ' を含むクラスの分
        for (const separator of [/[\s"'`]+/, /[\s"`]+/])
          for (const word of code.split(separator)) words.add(word);
      }
      const css = await Bun.file(path).text();
      const tailwind = await compile(css, { base: src, loadStylesheet });
      return { contents: tailwind.build([...words]), loader: "css" };
    });
  },
} satisfies Bun.BunPlugin;
