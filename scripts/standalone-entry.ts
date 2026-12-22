/**
 * standalone-entry.ts — Windows / Linux 配布版の実行ファイルを作る
 *
 * 画面のファイルと設定ファイルを実行ファイルに埋め込み、1 ファイルで動くようにする。
 */
import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

function run(command: string, args: string[]) {
  const result = Bun.spawnSync([command, ...args], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) throw new Error(`${command} failed with exit code ${result.exitCode}`);
}

export async function buildStandalone(
  outfile: string,
  workDir: string,
  compileArgs: string[],
): Promise<void> {
  run("bun", ["run", "build"]);
  await mkdir(join(workDir, "data"), { recursive: true });
  await cp(join(root, "Vyline", "apps", "desktop", "dist"), join(workDir, "web"), {
    recursive: true,
  });
  await cp(join(root, "openapi.yaml"), join(workDir, "data", "openapi.yaml"));
  await cp(
    join(root, "Vyline", "packages", "protocol", "data", "desktop-profile.fallback.json"),
    join(workDir, "data", "desktop-profile.fallback.json"),
  );

  const files = (await readdir(workDir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(workDir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort();
  const entry = join(workDir, "Vyline.ts");
  await writeFile(
    entry,
    [
      ...files.map((file) => `import ${JSON.stringify(`./${file}`)} with { type: "file" };`),
      `import ${JSON.stringify(join(root, "scripts", "standalone.ts"))};`,
    ].join("\n"),
  );
  run("bun", [
    "build",
    "--compile",
    "--minify",
    // 使わない bun コマンド (パッケージ管理・テストなど) を外す。実験的な機能なので、問題が出たら次の行を消す。
    "--trim",
    // 置いた場所の .env や bunfig.toml を読み込ませない。
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    ...compileArgs,
    // 埋め込んだファイルを元の相対パスのまま読めるようにする。
    `--root=${workDir}`,
    "--asset-naming=[dir]/[name].[ext]",
    "--outfile",
    outfile,
    entry,
  ]);
  await rm(workDir, { recursive: true, force: true });
}
