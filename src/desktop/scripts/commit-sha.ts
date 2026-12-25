/** ビルド時に、マクロとして呼ばれる。 */
export function commitSha(): string {
  const configured = process.env.VYLINE_COMMIT_SHA?.trim();
  if (configured && /^[\da-f]{7,40}$/i.test(configured)) return configured;
  try {
    const git = Bun.spawnSync(["git", "rev-parse", "--short=12", "HEAD"], {
      cwd: import.meta.dir,
      stderr: "ignore",
    });
    return git.stdout.toString().trim() || "unknown";
  } catch {
    return "unknown";
  }
}
