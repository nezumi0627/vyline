# vyl CLI

最終更新: 2026-12-18

`vyl` is the lightweight command entrypoint for Vyline setup, repair, and Snapshots.

The goal is to make Vyline easier to try without forcing users to understand the full repository layout or every Bun workspace command first.

## Recommended entrypoints

### New users

Clone the repository and run `vyl` from inside the checkout:

```bash
git clone https://github.com/vyline-dev/vyline.git
cd vyline
bun install
bun run vyl init
```

`vyl install` performs a shallow clone.

To use the short `vyl` command from any folder, register this checkout once:

```bash
bun run vyl register
```

See [Bunとvyl CLIで起動する](../install/cli.md) for the full steps.

> Note: `@vyline-dev/cli` is not published to npm yet, so there is nothing for `bunx` to fetch. Run `vyl` from a checkout as shown above.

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
- install Vyline

### Install without a full manual clone

```bash
bun run vyl install
# or, once the command is registered, from any folder
vyl install
```

The installer shallow-clones the repository. The target must not already exist. Git is required.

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
- desktop app
- protocol package
- root `node_modules`
- `.env`
- configured data directory or its parent accessibility (`VYLINE_DATA_DIR`, default `data`)
- configured storage directory or its parent accessibility (`VYLINE_STORAGE_DIR`, default `storage`)

### Fix

```bash
bun run vyl:fix
bun run vyl fix --build
```

Repairs common setup issues in the same locations used by the Backend. If an older checkout already has files in `Vyline/backend/data/` or `Vyline/backend/storage/`, those locations stay in use instead of `data/` and `storage/`.

- creates the configured data and storage directories (defaults: `data/` and `storage/`)
- creates `.env` from `.env.example` when available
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

Without `--data-dir`, snapshots use `VYLINE_DATA_DIR`, or the Backend's default `data/` directory. Restore stages and validates the replacement before switching directories; with `--force`, the previous data is retained in a `.before-restore-*` directory and restored if the switch fails. The archive contains sensitive local account/session data; store and share it accordingly. On macOS and Linux, new archives are readable only by you. Archives created by older versions may be readable by other users on the same computer; run `chmod 600 snapshots/*.tar.gz` once.

The schedule command stores `.vyline/snapshot-schedule.json`.

On Windows it also tries to register a `VylineSnapshot` scheduled task via `schtasks`:

```powershell
bun run vyl snapshot schedule daily
```

On Linux/macOS it prints a command that can be wired into cron or a systemd timer.

## Current package shape

The CLI provides the setup and diagnostics foundation; the Control Center is intentionally not part of it.

- `packages/cli` provides `vyl` / `vyline`.
- Root scripts expose convenient wrappers: `vyl`, `vyl:init`, `vyl:doctor`, `vyl:fix`, `vyl:snapshot`.
