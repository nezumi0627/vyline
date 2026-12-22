#!/usr/bin/env bun
import { chmod, cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { buildStandalone } from "./standalone-entry.js";

const root = resolve(import.meta.dir, "..");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
  version: string;
};
const outputParent = join(root, "dist");
const releaseDir = join(outputParent, "linux");
const stagingDir = join(outputParent, `linux-staging-${randomUUID()}`);
const previousDir = join(outputParent, "linux.previous");
const packageName = `Vyline-linux-x64-${version}`;
const packageDir = join(stagingDir, packageName);
let previousMoved = false;

function run(command: string, args: string[]) {
  const result = Bun.spawnSync([command, ...args], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) throw new Error(`${command} failed with exit code ${result.exitCode}`);
}

try {
  await mkdir(packageDir, { recursive: true });
  await cp(join(root, "logo", "assets", "color", "128.png"), join(packageDir, "icon.png"));
  await buildStandalone(join(packageDir, "Vyline"), join(stagingDir, "embed"), [
    "--target=bun-linux-x64",
  ]);
  await cp(join(root, "installer", "install-linux.sh"), join(packageDir, "install.sh"));
  await chmod(join(packageDir, "install.sh"), 0o755);
  await chmod(join(packageDir, "Vyline"), 0o755);
  const archivePath = join(stagingDir, `${packageName}.tar.gz`);
  run("tar", ["-czf", archivePath, "-C", stagingDir, packageName]);

  await rm(previousDir, { recursive: true, force: true });
  if (existsSync(releaseDir)) {
    await rename(releaseDir, previousDir);
    previousMoved = true;
  }
  try {
    await rename(stagingDir, releaseDir);
  } catch (error) {
    if (previousMoved && !existsSync(releaseDir)) await rename(previousDir, releaseDir);
    previousMoved = false;
    throw error;
  }
} catch (error) {
  await rm(stagingDir, { recursive: true, force: true });
  if (previousMoved && !existsSync(releaseDir) && existsSync(previousDir)) {
    await rename(previousDir, releaseDir);
  }
  throw error;
}

if (previousMoved) {
  await rm(previousDir, { recursive: true, force: true }).catch((error) => {
    console.warn(`New Linux package is ready; old package cleanup deferred: ${String(error)}`);
  });
}
console.log(`Linux release package created at ${releaseDir}`);
