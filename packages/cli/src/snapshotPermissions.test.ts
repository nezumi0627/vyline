import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "index.ts");

describe.skipIf(process.platform === "win32")("snapshot permissions", () => {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "vyline-snapshot-mode-"));
    await mkdir(join(root, "tmp"));
    await mkdir(join(root, "data"));
    await writeFile(join(root, "data", "secret.json"), "{}", { mode: 0o600 });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const mode = async (...path: string[]) => (await stat(join(root, ...path))).mode & 0o777;
  const vyl = (args: string, path = process.env.PATH) =>
    Bun.spawnSync(["/bin/sh", "-c", `umask 022; exec "$BUN" "$CLI" snapshot ${args}`], {
      cwd: root,
      env: { ...process.env, PATH: path, BUN: process.execPath, CLI: cli, TMPDIR: `${root}/tmp` },
    });
  const create = "create test --data-dir data --snapshots snapshots";

  test("only the owner can read a snapshot", async () => {
    expect(vyl(create).exitCode).toBe(0);
    const [archive] = await readdir(join(root, "snapshots"));
    expect(await mode("snapshots")).toBe(0o700);
    expect(await mode("snapshots", archive as string)).toBe(0o600);

    const listing = Bun.spawnSync(["tar", "-tzf", join(root, "snapshots", archive as string)]);
    expect(listing.stdout.toString()).toContain("payload/secret.json");
    expect(await readdir(join(root, "tmp"))).toEqual([]);
  });

  test("the working copy is private, and removed when tar fails", async () => {
    await mkdir(join(root, "bin"));
    // -czf <archive> -C <stage> .
    await writeFile(
      join(root, "bin", "tar"),
      '#!/bin/sh\nls -ld "$4" > "$TMPDIR/../seen"\nexit 1\n',
      {
        mode: 0o755,
      },
    );
    expect(vyl(create, `${root}/bin:${process.env.PATH}`).exitCode).not.toBe(0);
    expect(await readFile(join(root, "seen"), "utf8")).toStartWith("drwx------");
    expect(await readdir(join(root, "tmp"))).toEqual([]);
  });
});
