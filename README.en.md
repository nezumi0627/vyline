<!-- GENERATED FILE. Edit README.en.src.md, then run bun run docs:readme. -->
<!-- Language: en -->

[日本語](README.md)

<p align="center">
  <img src="logo/assets/color/128.png" alt="Vyline logo" width="88" height="88" />
</p>

<h1 align="center">Vyline</h1>

<p align="center">
  <strong>Vision Beyond Limits.</strong><br/>
  An unofficial LINE client for the web, Windows, macOS, and Linux.
</p>

<p align="center">
  <a href="https://github.com/vyline-dev/vyline/releases/tag/v1.2.5"><img alt="Stable 1.2.5" src="https://img.shields.io/badge/version-1.2.5-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <img alt="license MIT" src="https://img.shields.io/badge/license-MIT-eeeeee?style=flat-square&amp;labelColor=181818" />
  <a href="https://技術者倫理.com"><img alt="Engineering ethics observed" src="https://img.shields.io/badge/%E6%8A%80%E8%A1%93%E8%80%85%E5%80%AB%E7%90%86-%E9%81%B5%E5%AE%88%E6%B8%88%E3%81%BF-0a0a0a?style=for-the-badge&amp;labelColor=ffffff" /></a>
  <img alt="runtime Bun" src="https://img.shields.io/badge/runtime-Bun-000000?style=flat-square" />
  <img alt="frontend React" src="https://img.shields.io/badge/frontend-React-61DAFB?style=flat-square" />
  <img alt="backend Hono" src="https://img.shields.io/badge/backend-Hono-E36002?style=flat-square" />
  <img alt="language TypeScript" src="https://img.shields.io/badge/language-TypeScript-3178C6?style=flat-square" />
  <img alt="database SQLite" src="https://img.shields.io/badge/database-SQLite-003B57?style=flat-square" />
</p>

<p align="center"><a href="https://vyline-dev.github.io/vyline/#start">Installation tour</a> · <a href="docs/features.en.md">Explore features</a> · <a href="https://vyline-dev.github.io/vyline/#docs">Find documentation by task</a> · <a href="links/">Related repositories</a> (Japanese only)</p>

> [!CAUTION]
> Vyline is an unofficial client and is not affiliated with LINE Corporation or LY Corporation. Understand the risks to your account and data, as well as LINE's terms, before using it. See [Privacy and Data](docs/user-guide/privacy-and-data.en.md).

> [!NOTE]
> **v1.2.5 is the current stable release and development baseline.** Refreshes the icons, reorganizes the APIs, and fixes security issues. [Release](https://github.com/vyline-dev/vyline/releases/tag/v1.2.5) · [Changelog](CHANGELOG.md) (Japanese only)

## About Vyline

Vyline is an open-source client for sending, receiving, and managing LINE chats. It combines a frontend, backend, and independently implemented protocol package, with local and self-hosted deployment options.

## Main features

- **Chats**: DMs and groups, messaging, read state, search, mentions, and URL previews
- **Media and rendering**: Images, video, audio, files, stickers, emoji, Flex/Rich messages, and reactions
- **Profiles and groups**: Profiles, friend and block management, group creation and settings
- **Personalisation**: VyTheme, typography, notification and privacy settings, streamer mode
- **Data and support**: VylineBackup, Snapshots, history import, diagnostic logs, Agent I support
- **Operations and extensions**: Multiple accounts, subdevices, public API, CLI, and Docker self-hosting

See the [Feature Guide](docs/features.en.md) for descriptions and limitations and the [Capability Matrix](docs/feature-capabilities.md) (Japanese only) for verification evidence. Implemented code and live LINE verification are tracked separately.

## Get started

**The stable release is 1.2.5.** Choose the instructions for your environment.

| Environment | Download or method | Installation guide |
| --- | --- | --- |
| Windows x64 | [Setup.exe](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/VylineSetup-1.2.5.exe) / [Portable EXE](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-portable-1.2.5.exe) (no Bun required) | [Windows](docs/install/windows.md) (Japanese only) |
| Linux x64 | [tar.gz](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-linux-x64-1.2.5.tar.gz) (no Bun required) | [Linux](docs/install/linux.md) (Japanese only) |
| macOS | [Apple Silicon ZIP](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-macos-arm64-1.2.5.zip) / [Intel ZIP](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/Vyline-macos-x64-1.2.5.zip) | [macOS](docs/install/macos.md) (Japanese only) |
| Docker / Web | Run on an amd64 or arm64 server | [Docker](docs/install/docker.md) (Japanese only) |

For a command-first setup, the **Bun + vyl CLI** works the same on Windows, macOS, and Linux. [Register and start vyl](docs/install/cli.md) (Japanese only)

Continue with [Login and initial setup](docs/start-here.md#ログインと初回設定) (Japanese only). Read the [Update Guide](docs/user-guide/update.md) (Japanese only) before updating.
Verify downloads against [SHA256SUMS.txt](https://github.com/vyline-dev/vyline/releases/download/v1.2.5/SHA256SUMS.txt).

## Before you use Vyline

Vyline is not an official LINE app. When using an external server, verify where credentials and chat history are stored. Some AI features send entered or explicitly selected content to Yahoo Agent I. Details and opt-out instructions are in [Privacy and Data](docs/user-guide/privacy-and-data.en.md).

## Documentation

| Topic | Document |
| --- | --- |
| Features | [Feature Guide](docs/features.en.md) |
| Setup and FAQ | [Getting Started](docs/start-here.md) (Japanese only) |
| Windows, macOS, Linux, and Docker | [Distribution Guide](docs/distribution.md) (Japanese only) |
| Register and launch with Bun and vyl | [CLI installation guide](docs/install/cli.md) (Japanese only) |
| API | [OpenAPI and Public API](docs/api/openapi.md) (Japanese only) |
| Contributions and maintainers | [Contribution Guide](docs/CONTRIBUTING.md) (Japanese only) · [Maintainers](docs/maintainers.en.md) |
| Historical behavior such as v0.5.0 | [Release History](docs/history/releases.en.md) |
| All documentation | [Documentation Index](docs/README.md) (Japanese only) |

## Contribute

Bug reports, feature proposals, and help with code, research, or translation are welcome. See the [Contribution Guide](docs/CONTRIBUTING.md) (Japanese only).

## Acknowledgements

Thank you to [@yuz-mc](https://github.com/yuz-mc) for creating Vyline's logo and app icon ([PR #294](https://github.com/vyline-dev/vyline/pull/294)). The logo assets are licensed under CC BY 4.0. App-size PNGs, the Windows ICO, and macOS ICNS are derived formats generated from the original logo. See [`logo/LICENCE`](logo/LICENCE) for the attribution and license terms.

Vyline is built on the work of those who came before us. We are grateful to the earlier LINE client libraries.

- [linejs](https://github.com/evex-dev/linejs) (TypeScript, MIT) — the reference for the protocol's method names and structure patterns. The PLANET call crypto module (`packages/protocol/stack/client/features/call/planet/crypto.ts`) comes from linejs's file of the same name. linejs itself is a TypeScript port of CHRLINE.
- [CHRLINE](https://github.com/DeachSword/CHRLINE) (Python) — an earlier LINE client library.
- [CHRLINE-PatchV2](https://github.com/k4zum4-sk/CHRLINE-PatchV2) (Python) — an earlier LINE client library.

## License

The software is MIT licensed ([LICENSE](LICENSE)); logo and icon assets are separately licensed under CC BY 4.0 ([`logo/LICENCE`](logo/LICENCE)).

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

Only Windows release artifacts built automatically by GitHub Actions from
tagged releases of this public repository are submitted for signing: the
installer (`VylineSetup-<version>.exe`) and the portable exe
(`Vyline-portable-<version>.exe`). No locally built binaries are ever signed.

### Roles

- Authors: [@nezumi0627](https://github.com/nezumi0627), [@youseiushida](https://github.com/youseiushida) — trusted to modify the source code without additional reviews.
- Reviewers: [@nezumi0627](https://github.com/nezumi0627), [@youseiushida](https://github.com/youseiushida), [@5ym](https://github.com/5ym) — every change proposed by non-committers (e.g. pull requests) is reviewed by a team member.
- Approvers: [@nezumi0627](https://github.com/nezumi0627) — every signing request is approved by a team member trusted by the entire team to decide whether a certain release can be code signed.

### Importing history from LINE Desktop

Vyline can import chat history from the official LINE Desktop application installed on the same computer, only when the user explicitly requests the import. It reads only that user's own data, and does not access any other person's data or any remote system.

### Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. See [Privacy and Data](docs/user-guide/privacy-and-data.en.md) for details.

## Deploy

You can deploy to a PaaS using the presets bundled in this repository.

<p align="center">
  <a href="docs/deployment/paas.md#flyio推奨"><img alt="Deploy to Fly.io" src="https://img.shields.io/badge/Deploy-Fly.io-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <a href="docs/deployment/paas.md#render"><img alt="Deploy to Render" src="https://img.shields.io/badge/Deploy-Render-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <a href="docs/deployment/paas.md#railway"><img alt="Deploy on Railway" src="https://img.shields.io/badge/Deploy-Railway-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
  <a href="cloudflare/README.md"><img alt="Deploy to Cloudflare" src="https://img.shields.io/badge/Deploy-Cloudflare-eeeeee?style=flat-square&amp;labelColor=181818" /></a>
</p>

(Deploy guides are in Japanese only, except Cloudflare.)

> [!WARNING]
> Do not expose the backend directly on a public URL. See [Deploying to a PaaS](docs/deployment/paas.md) (Japanese only) for each preset's assumptions and security requirements.
