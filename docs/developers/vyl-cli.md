# vyl CLI

最終更新: 2026-12-18

`vyl` is the lightweight command entrypoint for Vyline setup, repair, and Snapshots.

The goal is to make Vyline easier to try without forcing users to understand the full repository layout, Git submodules, or every Bun workspace command first.

## Recommended entrypoints

### New users

Clone the repository and run `vyl` from inside the checkout:

```bash
git clone --recurse-submodules https://github.com/nezumi0627/vyline.git
cd vyline
bun install
bun run vyl init
```

`vyl install` performs a shallow clone including the required submodules. Source archives are not used because GitHub source archives omit submodule contents required to run Vyline.

To use the short `vyl` command from any folder, register this checkout once:

```bash
bun run vyl register
```

See [Bunとvyl CLIで起動する](../install/cli.md) for the full steps.

> Note: `bunx vyl` does not work. The `vyl` and `@vyline/cli` packages are not published to npm, so there is nothing for `bunx` to fetch. Run `vyl` from a checkout as shown above.

### Existing repository checkout

From a Vyline checkout:

```bash
bun install
bun run vyl init
bun run vyl:doctor
bun run vyl:fix
bun run vyl:snapshot -- create manual
```

The package exposes both `vyl` and `vyline` bin names; the preferred short command is `vyl`.

## Commands

### Interactive setup

```bash
bun run vyl init
```

Starts a small interactive setup menu for common actions:

- start the development server
- run doctor
- repair setup
- create a Snapshot
- install Vyline with required submodules

### Install without a full manual clone

```bash
bun run vyl install
# or, once the command is registered, from any folder
vyl install
```

The installer shallow-clones the repository and its submodules. The target must not already exist. Git is required.

### Doctor

```bash
bun run vyl:doctor
# or
bun run vyl doctor
```

Checks the local environment without creating directories or probe files:

- Bun
- Git
- repository root
- backend entrypoint
- desktop package
- protocol package / submodule state
- root `node_modules`
- `.env`
- configured data directory or its parent accessibility (`VYLINE_DATA_DIR`, default `Vyline/backend/data`)
- configured storage directory or its parent accessibility (`VYLINE_STORAGE_DIR`, default `Vyline/backend/storage`)

### Fix

```bash
bun run vyl:fix
bun run vyl fix --build
```

Repairs common setup issues in the same locations used by the Backend:

- creates the configured data and storage directories (defaults: `Vyline/backend/data/` and `Vyline/backend/storage/`)
- creates `.env` from `.env.example` when available
- initializes submodules when running inside a Git checkout
- runs `bun install`
- optionally runs `bun run build`

### Development start

```bash
bun run vyl dev
```

Starts the usual backend + frontend development flow. Direct scripts such as `bun run dev`, `bun run typecheck`, `bun run lint`, and `bun run build` are still available for lower-level work.

## Snapshots

Backup/restore is rebranded as **Snapshot**. A Snapshot archives `VYLINE_DATA_DIR` only. It does not include `VYLINE_STORAGE_DIR` (saved media/cache). Stop Vyline before creating or restoring one for a consistent point-in-time copy.

```bash
bun run vyl snapshot create manual
bun run vyl snapshot list
bun run vyl snapshot restore snapshots/vyline-snapshot-xxxx.tar.gz --force
bun run vyl snapshot schedule daily
```

Snapshot commands support custom directories:

```bash
bun run vyl snapshot create auto --data-dir ./data --snapshots ./snapshots
```

Without `--data-dir`, snapshots use `VYLINE_DATA_DIR`, or the Backend's default `Vyline/backend/data/` directory. Restore stages and validates the replacement before switching directories; with `--force`, the previous data is retained in a `.before-restore-*` directory and restored if the switch fails. The archive contains sensitive local account/session data; store and share it accordingly.

The schedule command stores `.vyline/snapshot-schedule.json`.

On Windows it also tries to register a `VylineSnapshot` scheduled task via `schtasks`:

```powershell
bun run vyl snapshot schedule daily
```

On Linux/macOS it prints a command that can be wired into cron or a systemd timer.

## Current package shape

The CLI provides the setup and diagnostics foundation; the Control Center is intentionally not part of it.

- `Vyline/packages/cli` provides `vyl` / `vyline`.
- Root scripts expose convenient wrappers: `vyl`, `vyl:init`, `vyl:doctor`, `vyl:fix`, `vyl:snapshot`.
