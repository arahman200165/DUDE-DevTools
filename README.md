<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/dude-logo-lockup.svg">
    <img src="apps/web/public/brand/dude-logo-lockup-light.svg" alt="DUDE-DevTools" width="400">
  </picture>
</p>

<h1 align="center">DUDE-DevTools</h1>

<p align="center"><strong>Your everyday developer toolbox. Hundreds of tools. One workspace. Your data stays yours.</strong></p>

<p align="center">
  <a href="https://github.com/arahman200165/DUDE-DevTools/actions/workflows/ci.yml"><img src="https://github.com/arahman200165/DUDE-DevTools/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3b82f6.svg" alt="License: MIT"></a>
  <a href="docs/SECURITY.md"><img src="https://img.shields.io/badge/security-policy-informational" alt="Security Policy"></a>
  <a href="https://dudetools.top/"><img src="https://img.shields.io/badge/demo-live-22c55e" alt="Live demo"></a>
</p>

<p align="center">
  <a href="https://dudetools.top"><img src="https://img.shields.io/badge/Try_it_online-dudetools.top-2563eb?style=for-the-badge" alt="Try it online"></a>
  &nbsp;
  <a href="https://github.com/arahman200165/DUDE-DevTools/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-GitHub_Releases-0f766e?style=for-the-badge" alt="Download for Windows"></a>
</p>

<p align="center">
  <img src="docs/screenshots/demo.gif" alt="A short demo: the landing page, opening the app, finding the JWT Debugger with Ctrl+K and decoding a sample token" width="100%">
</p>

<p align="center">
  <img src="docs/screenshots/json-formatter.png" alt="The JSON Formatter pretty-printing a sample object (dark theme)" width="49%">
  <img src="docs/screenshots/jwt-light.png" alt="The JWT Debugger decoding a sample token (light theme)" width="49%">
</p>

DUDE-DevTools (DUDE for short) is a dense, dark-first, themeable developer workbench for JSON, regex, JWT, hashing, diffing and hundreds of other utilities. Use it in any modern browser, or install it as a Windows app.

<p align="center">
  <img src="apps/web/public/screenshots/desktop-dashboard.png" alt="DUDE-DevTools running on Windows with the dashboard, tool categories, and clipboard actions" width="100%">
</p>

## Why DUDE-DevTools

- **Private by default.** Tools run on your machine, in the browser tab or the desktop app. Nothing you paste is uploaded unless a tool says so, and there is no telemetry and no tracking.
- **Works offline.** The web app is an installable PWA and the Windows app is a local install. Tools that need a network, and desktop-only features, are clearly marked.
- **Chain tools into pipelines.** Most tools declare what they accept and produce, so you can compose them into a reusable pipeline instead of copying output to input. Smart Paste recognizes what you pasted (JSON, a JWT, a UUID, a timestamp and more) and opens the right tool.
- **The same tools on desktop and web.** The Windows app adds system, network and file tools that a browser sandbox cannot offer.
- **Yours to tune.** Dark, light and system themes, high contrast, accents, color-blind-safe palettes, three densities and reduced motion.

## Where it is going

Planned, not shipped: beyond single-purpose utilities, DUDE-DevTools aims to be able to replace the separate apps you keep open while you work, such as an API client with webhook receiver and mock server, a database client, a Docker and Kubernetes companion, a Git GUI, and dependency and log tools. The aim is for them to share data with the tools you already use through pipelines, and to stay local-first and self-hosted. The [roadmap](docs/delivery/ROADMAP.md#roadmap-direction) lists each phase and what it will not do.

## Tools at a glance

<!-- tools-summary:start -->
**334 tools ship today**: 277 run in any modern browser and the other 57 are desktop-only (they need the Windows app). The full list, with what each tool does, is in [docs/TOOLS.md](docs/TOOLS.md).

| Category | Tools |
| --- | ---: |
| [Data](https://dudetools.top/tools/category/data/) | 47 |
| [Text](https://dudetools.top/tools/category/text/) | 28 |
| [Encoding](https://dudetools.top/tools/category/encoding/) | 25 |
| [Security](https://dudetools.top/tools/category/security/) | 39 |
| [Date & Time](https://dudetools.top/tools/category/date-time/) | 12 |
| [Web](https://dudetools.top/tools/category/web/) | 23 |
| [Developer](https://dudetools.top/tools/category/developer/) | 147 |
| [Documents](https://dudetools.top/tools/category/documents/) | 13 |
<!-- tools-summary:end -->

## How it compares

| | DUDE-DevTools | [DevToys](https://github.com/DevToys-app/DevToys) | [IT-Tools](https://github.com/CorentinTh/it-tools) | [DevUtils](https://devutils.com) |
| --- | --- | --- | --- | --- |
| Platforms | Windows app and any modern browser | Windows, macOS, Linux | Any browser | macOS |
| Web app | Yes | Not stated | Yes | Not stated |
| Self-hostable | Yes (static build, optional Hub) | Not applicable (desktop app) | Yes (Docker and others) | Not stated |
| Works offline | Yes (installed web app, desktop app) | Yes (default tools) | Not stated | Yes |
| Open source | Yes, MIT | Yes, MIT | Yes, GPL-3.0 | Not stated |
| Price | Free | Free | Not stated | Paid, one-time license from $29 (1 year of updates) |
| Tools | <!--tools-count-->334 (277 in the browser)<!--/tools-count--> | 30 default, more via extensions | Not stated | 47+ |
| Pipelines | Yes | Not stated | Not stated | Not stated |
| Plugins | No (tools are added in the repository) | Yes (extensions and SDK) | Not stated | Not stated |

Checked 2026-12-09 against each project's own README and website. "Not stated" means those pages do not say either way.

## Install

- **Web.** Open [dudetools.top](https://dudetools.top). To use it as an app, choose the install control in your browser or **Settings > Web & Offline**. [How offline works](docs/DEVELOPMENT.md#pwa--offline).
- **Windows.** Download `DUDE-DevTools-Setup-<version>.exe` from [Releases](https://github.com/arahman200165/DUDE-DevTools/releases/latest). The installer is **unsigned**, so SmartScreen shows "Windows protected your PC": choose **More info**, then **Run anyway**. Scoop and WinGet install the same installer:

  ```powershell
  scoop install https://github.com/arahman200165/DUDE-DevTools/releases/latest/download/dude-devtools.json
  winget install arahman200165.DUDE-DevTools   # once accepted into microsoft/winget-pkgs
  ```

  Details: [Desktop app](docs/DESKTOP.md#installing), [Windows setup](docs/WINDOWS_SETUP.md).
- **Self-host.** The web app is a static build you can serve yourself ([deployment](docs/DEVELOPMENT.md#deployment)); an optional [self-hosted Hub](docs/DESKTOP.md#self-hosted-hub) syncs your devices.

## Learn more

| | |
| --- | --- |
| [Tools](docs/TOOLS.md) | Every tool, and what the desktop app adds |
| [Desktop app, Hub and Android](docs/DESKTOP.md) | Installer, updates, the self-hosted Hub, the Android preview |
| [Development guide](docs/DEVELOPMENT.md) | Tech stack, build, test, deployment, PWA and offline |
| [System architecture](docs/architecture/SYSTEM_ARCHITECTURE.md) | How the shell, registry and hosts fit together |
| [Product requirements](docs/DUDE_PRD.md) | Product direction and specifications |
| [Windows setup](docs/WINDOWS_SETUP.md) | Installer presets, file types, verification |
| [Security](SECURITY.md) | Network and native capability disclosure |
| [Adding a tool](ADDING_A_TOOL.md) | The step-by-step recipe |
| [Contributing](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md) | How to propose changes |
| [Changelog](CHANGELOG.md) | What changed in each release |
| [SaveSphere](docs/savesphere/README.md) | The personal knowledge system built on the Hub, including sharing (built, not yet declared released) |

## License

[MIT](LICENSE) © arahman200165
