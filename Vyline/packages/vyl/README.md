# vyl

Short package name for the Vyline CLI.

## Usage

`vyl` is not published to npm, so `bunx vyl` does not work. Run the CLI from a Vyline checkout instead:

```bash
git clone --recurse-submodules https://github.com/nezumi0627/vyline.git
cd vyline
bun install
bun run vyl init
bun run vyl install
bun run vyl doctor
```

`vyl install` requires Git and a new destination directory; it clones required submodules. Snapshots include account data only and exclude saved media in the storage directory.

To use the short `vyl` command from any folder, register the checkout once with `bun run vyl register`. See `docs/install/cli.md` for the full steps.

This package forwards to `@vyline/cli`, which is also unpublished for now.
