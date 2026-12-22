#!/usr/bin/env bun
import { cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
const root = resolve(import.meta.dir, "..");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
  version: string;
};
const releaseDir = join(root, "dist", "windows");
const stagingDir = join(root, "dist", `windows-staging-${randomUUID()}`);
const previousDir = join(root, "dist", "windows.previous");
const packageDir = join(stagingDir, "Vyline");
const webDir = join(packageDir, "web");
const appIcon = join(root, "logo", "assets", "color", "vyline.ico");
const skipInstaller = Bun.argv.includes("--skip-installer") || Bun.argv.includes("--portable");
function run(command: string, args: string[]) {
  const r = Bun.spawnSync([command, ...args], { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${command} failed`);
}
function findIscc() {
  for (const p of [
    "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
    "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
    join(process.env.LOCALAPPDATA ?? "", "Programs", "Inno Setup 6", "ISCC.exe"),
  ])
    if (existsSync(p)) return p;
  const onPath = Bun.which("iscc");
  if (onPath) return onPath;
  throw new Error("Inno Setup (ISCC.exe) is not installed");
}
async function sha256File(filePath: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(filePath).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}
await rm(stagingDir, { recursive: true, force: true });
let previousMoved = false;
try {
  await mkdir(webDir, { recursive: true });
  run("bun", ["run", "build"]);
  await cp(join(root, "Vyline", "apps", "desktop", "dist"), webDir, { recursive: true });
  await cp(join(root, "openapi.yaml"), join(packageDir, "openapi.yaml"));
  await cp(appIcon, join(packageDir, "icon.ico"));
  const fallbackProfile = join(
    root,
    "Vyline",
    "packages",
    "protocol",
    "data",
    "desktop-profile.fallback.json",
  );
  if (!existsSync(fallbackProfile))
    throw new Error(`Required protocol data is missing: ${fallbackProfile}`);
  await mkdir(join(packageDir, "data"), { recursive: true });
  await cp(fallbackProfile, join(packageDir, "data", "desktop-profile.fallback.json"));
  const args = [
    "build",
    "--compile",
    "--minify",
    // 指定しないと Bun が "development" に置き換え、アプリ内の更新が無効になる。
    "--define",
    'process.env.NODE_ENV="production"',
    "--target=bun-windows-x64",
    `--windows-version=${version.match(/^\d+\.\d+\.\d+/)?.[0] ?? "0.0.0"}.0`,
    "--windows-hide-console",
    `--windows-icon=${appIcon}`,
    "--outfile",
  ];
  run("bun", [
    ...args,
    join(packageDir, "VylineBackend.exe"),
    join(root, "Vyline", "backend", "src", "index.ts"),
  ]);
  run("bun", [
    ...args,
    join(packageDir, "Vyline.exe"),
    join(root, "scripts", "windows-launcher.ts"),
  ]);
  if (!skipInstaller) {
    run(findIscc(), [
      `/DAppVersion=${version}`,
      `/DSourceDir=${packageDir}`,
      `/DOutputDir=${stagingDir}`,
      `/DSetupIconFile=${join(packageDir, "icon.ico")}`,
      join(root, "installer", "Vyline.iss"),
    ]);
    const installerName = `VylineSetup-${version}.exe`;
    const installerPath = join(stagingDir, installerName);
    const installerDigest = await sha256File(installerPath);
    await Bun.write(`${installerPath}.sha256`, `${installerDigest}  ${installerName}\n`);
  }

  // Keep the last successful package recoverable until the new package is complete.
  await rm(previousDir, { recursive: true, force: true });
  if (existsSync(releaseDir)) {
    await rename(releaseDir, previousDir);
    previousMoved = true;
  }
  await rename(stagingDir, releaseDir);
} catch (error) {
  await rm(stagingDir, { recursive: true, force: true });
  if (previousMoved && !existsSync(releaseDir) && existsSync(previousDir)) {
    await rename(previousDir, releaseDir);
  }
  throw error;
}

if (skipInstaller) {
  console.log(`Portable Windows package created at ${join(releaseDir, "Vyline")}`);
} else {
  console.log(`Windows installer created at ${join(releaseDir, `VylineSetup-${version}.exe`)}`);
}
