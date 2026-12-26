# Release History and Baseline

Last updated: 2026-12-18

The current stable baseline is **v1.2.3**. Future fixes and features are developed on main from this stable release. Published tags are not overwritten; new releases use new version numbers.

## v1.2.3 — Error display and recovery guidance improvements

Desktop history import now shows which step failed — process detection, decryption key, SQLite validation, or account matching — with a safe error code. Startup, login, send, backup, support, and updater results are shown on screen, and raw transport exceptions and response bodies are excluded from error displays. The macOS distribution is now ad-hoc signed, with signature verification and a launch check added to CI. See the [changelog](../../CHANGELOG.md) and [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.2.3).

## v1.2.2 — OpenChat trial feature expansion

Adds fetching and copying OpenChat room invite links, and listing, creating from text messages, and deleting (with confirmation) announcements, cached in Square SQLite. Updates the OpenChat Beta description as a trial implementation derived from the primary device, and turns the old consent version 1 off until re-confirmed. Sub-device compatibility is unverified, and OpenChat Beta use is not recommended. See the [changelog](../../CHANGELOG.md) and [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.2.2).

## v1.2.1 — OpenChat and chat improvements

Adds the opt-in OpenChat (Square) beta foundation, sticker/read/reaction actions, PWA support, and separate Stable/Beta update channels. Improves unread and read-state synchronization, chat-list previews, profile navigation, and account switching. See the [changelog](../../CHANGELOG.md) and [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.2.1).

## v1.1.0 — macOS distribution, history restore, and multilingual UI

Adds local macOS apps, in-app update guidance, multilingual UI settings, and Desktop SQLite/WAL history restoration. Fixes Linux package startup, Docker storage paths, account-scoped drafts, and retries for E2EE chat previews. See the [changelog](../../CHANGELOG.md) and [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.1.0).

## v1.0.3 — Distribution and validation improvements

Docker images build natively for amd64 and arm64 in parallel, followed by platform validation. SHA-256 checksums cover release archives including Windows portable. See the [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.0.3).

## v1.0.2 — Settings and diagnostics fixes

Fixed diagnostic logging enablement and stale status during account switching. Beta features and settings categories were reorganized, and the unreleased plugin entry points were removed from the app. See the [changelog](../../CHANGELOG.md) and [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.0.2).

## v1.0.1 — Windows distribution startup fix

Fixed a silent exit in the v1.0.0 Windows Setup: the packaged backend could not resolve the pino-pretty transport. Startup logs are now preserved, and the required protocol fallback profile is included in the distribution. See the [changelog](../../CHANGELOG.md) and [GitHub Release](https://github.com/vyline-dev/vyline/releases/tag/v1.0.1).

## v1.0.0 — Stable release

Consolidated functionality and quality improvements since v0.8.0-beta and established a stable baseline. Major areas included message and read-state persistence, search and rendering, settings and backups, profile and group management, support, and distribution.

## v0.5.0-beta — Sync and public API transition

v0.5.0-beta was a breaking migration from v0.4.x. Current users generally do not need this historical information. See the [legacy migration note](./v0.5.0.en.md).

## Full changelog

See the [changelog](../../CHANGELOG.md) for version-by-version additions, changes, and fixes.
