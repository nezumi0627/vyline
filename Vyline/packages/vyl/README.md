# @vyline-dev/vyl

Short entrypoint package for the Vyline CLI.

## Usage

`@vyline-dev/vyl` is not published to npm yet, so `bunx @vyline-dev/vyl` does not work yet. Run the CLI from a Vyline checkout instead:

```bash
git clone https://github.com/nezumi0627/vyline.git
cd vyline
bun install
bun run vyl init
bun run vyl install
bun run vyl doctor
```

`vyl install` requires Git and a new destination directory. Snapshots include account data only and exclude saved media in the storage directory.

To use the short `vyl` command from any folder, register the checkout once with `bun run vyl register`. See `docs/install/cli.md` for the full steps.

This package forwards to `@vyline-dev/cli`, which is also unpublished for now.
