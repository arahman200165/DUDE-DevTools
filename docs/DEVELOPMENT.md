# Development guide

Architecture, tech stack, build, test, deployment and the PWA/offline model for DUDE-DevTools. The product overview is in the [README](../README.md). Before non-trivial changes, read the [PRD](DUDE_PRD.md) and the specification for the affected domain, and the `AGENTS.md` of the directory you are editing.

## Design principles

DUDE is not a race to ship the most tools. It's a framework built to make adding **tool 36, 37, or 45** routine instead of architectural work — a new simple utility with existing transformation logic can be added in **under 30 minutes**, without touching navigation, routing, search, the command palette, persistence, or the PWA layer. Milestone 10's timed proof (see [`ADDING_A_TOOL.md`](../ADDING_A_TOOL.md)) added a full tool, tests included, in **2 minutes 50 seconds** — a claim then validated at scale across Milestone 11's 8-tool batch, Milestone 12's structured-data batch, and Milestone 13's web/API batch, which added two new shared UI primitives (`app-copy-button`, `app-key-value-editor`) without touching the shell.

Most transforms run locally in the browser or desktop renderer. Native desktop features use a bundled local backend; network-enabled tools disclose when they contact external services. DUDE has no telemetry and no DUDE-operated account service. The only sign-in is to your own optional self-hosted Hub, and SaveSphere (built on that Hub) adds optional Google sign-in beside the Hub password.

- **Local-first** — browser-safe tools work offline once their code and optional runtimes are cached; network-dependent modes and desktop-only features are clearly marked.
- **Dense, not decorative** — bold, functional color-coding by category and status, built for daily use, not for demos.
- **Dark by default, yours to tune** — Settings › Appearance offers Dark / Light / System themes, high contrast, six accents, Vivid / Soft / Color-blind-safe category palettes, color-blind-safe status colors, three densities, UI and data font choices, and reduced motion. Every option is first-party and contrast-checked in every combination; there are no free color pickers or user-authored themes.
- **Framework-first** — the registry, shell, persistence, and worker layers were built before the tools, so new tools are cheap and safe to add.

## Architecture

The shell is generated entirely from tool metadata — no file under `apps/web/src/app/shell/` or `apps/web/src/app/core/` contains a single hard-coded tool ID. Adding a tool means creating a folder under `apps/web/src/app/tools/` with a literal lazy `<id>.bindings.ts` loader, plus one authoritative metadata manifest under `packages/tool-registry/src/tools/<id>/` and portable engines/tests in their package owner; a generator script (`npm run generate:registry`) assembles every tool's manifest into the registry, and the sidebar, deck, search, command palette, and routes all update automatically. Transformation Pipelines (`apps/web/src/app/shell/pipelines/`, `apps/web/src/app/core/pipeline/`), Smart Paste (`apps/web/src/app/shell/smart-paste/`, `apps/web/src/app/core/paste-detect/`), the Workspace (`apps/web/src/app/shell/workspace/`, `apps/web/src/app/core/workspace/`), Local History (`apps/web/src/app/shell/history/`, `apps/web/src/app/core/history/`), Quick Run (`apps/web/src/app/shell/quick-run/`), Projects (`apps/web/src/app/shell/projects/`, `apps/web/src/app/core/project/`), deep links (`apps/web/src/app/core/deep-link/`), Settings (`apps/web/src/app/shell/settings/`), Browse Tools (`apps/web/src/app/shell/browse-tools/`), and the user-designed Home (`apps/web/src/app/shell/deck/home-canvas/`, `apps/web/src/app/core/home-layout/`) are the deliberate exceptions: composing tools into a chained workflow, recognizing pasted content, mounting more than one tool at once in tabs/panels, recording a cross-tool history, running a tool's transform in place, bundling saved layouts, resolving `dude-devtools://` links, app-wide preferences, and a dedicated searchable/filterable/sortable catalog of the complete registry all change what "using a tool" means rather than adding one, so these are the only features allowed to add their own routes and sidebar entries (tools contribute their own Settings panels through a manifest `settingsSection`, never by editing `shell/settings/`; features contribute Home panels through a colocated `<kind>.panel-manifest.ts` that `npm run generate:registry` assembles into `core/registry/panel-definitions.ts`, never by editing Home — see `ADDING_A_TOOL.md` and the Home/Workbench shell contract in `apps/web/src/app/shell/deck/AGENTS.md`) — in every case, a tool id referenced is still just data resolved generically through the registry, never hard-coded.

```
apps/web/src/app/
  core/
    registry/       metadata/UI composition, registry service, search, route generation
    persistence/    per-tool session/local/none storage policy, scope resolution, boot snapshot, device key/value backend and entity repositories (desktop: Device Store; web: browser storage)
    device/         device identity, store health and reset services
    workers/        browser Worker adapter for portable execution contracts
    connectivity/   online/offline signal, update-available detection
    routing/        the one root route table (lazy-loads every tool)
    pipeline/       pipeline UI/worker adapters and saved pipeline/script stores
    workspace/      Persistent Workspace — the shared <id>.workspace-step.ts adapter, tab/panel layout, scratchpad
    history/        Persistent Local History — IndexedDB store, retention, click-to-restore
    storage/        generic Promise-wrapped native IndexedDB helpers, shared by history/
  shell/            sidebar, deck, command palette, root layout, and pipelines/ + smart-paste/ + workspace/ + history/ + quick-run/ + projects/ + settings/ + browse-tools/ (the sanctioned exceptions — see above)
  shared/           tool-shell frame, error panel, split-pane, tree-view, data-table, copy-button, key-value-editor, and other cross-tool primitives
  tools/            one folder per tool — Angular component, bindings and host adapters
```

Key design choices:

- **Per-tool persistence policy** (`none` / `session` / `local`) — sensitive tools like the JWT Debugger persist nothing by default; UI preferences like indent size persist locally. Every persisted key also has a data scope (`environment`, `workspace`, `device` or `local-only`) derived from its policy or a manifest `settingScopes` override; scope classifies ownership and never grants permission to synchronize.
- **Shared worker layer** — heavy or unbounded work (hashing, regex, diffing, large JSON) can opt into a Web Worker without each tool reinventing message-passing, cancellation, or error handling.
- **Failure isolation** — a worker crash or a tool bug stays inside that tool's route; the sidebar and navigation keep working.
- **Lazy loading** — every tool is a separate `loadComponent` chunk, so visiting one tool never downloads another's code or libraries.
- **Appearance is generated from one token file** — `apps/web/src/styles/theme/theme-tokens.json` is the single source for every theme, contrast mode, accent, palette set, density and font stack; `scripts/generate-theme-css.mjs` turns it into plain CSS custom properties keyed by `data-*` attributes on `<html>`, which an inline pre-paint script sets before first paint and `core/appearance/` owns afterwards. Tools and shell use only theme tokens, and `npm run lint` proves the palette's WCAG contrast across all 144 color combinations. The choice is global to the device (live across tabs), exportable as a `*.dude-theme.json` file, and on desktop also drives the native window theme and background.
- **Workspace/History never outlive a tool's own persistence policy** — tab/panel layout is metadata-only (which tools, in what arrangement) and always persists; a tool's actual content only ever reappears (across a tab switch, a full relaunch, or a History restore) because that tool's own `PersistenceService.signal(...)` policy already allowed it, never because either feature promoted or copied it.

See [`ADDING_A_TOOL.md`](../ADDING_A_TOOL.md) for the full, step-by-step guide to adding a new tool, written against the real `base64` tool as a worked example.

The repository is an npm-workspaces monorepo. Apps: `apps/web` (Angular), `apps/desktop` (Electron), `apps/device-agent` (resident per-user Device Agent), `apps/hub` (self-hosted Hub) and `apps/collab-relay`. Packages include `packages/tool-registry`, `tool-engine`, `contracts`, `persistence`, `sync`, `domain`, `shared-types`, `validation`, `crypto`, `collab-protocol` and, from Phase 31C, `sqlite-store` (Node-only `node:sqlite` plumbing shared by the Hub and the Agent), `agent-pipe` (the authenticated named-pipe protocol between the desktop and the Agent), `api-client` (the portable typed Hub client) and, from Phase 31G, `hub-backup` (the portable encrypted Hub backup file format). See [Portable core](architecture/PORTABLE_CORE.md).

On desktop, durable state lives in the Device State Store: a `node:sqlite` database (`userData/device-store/dude-devtools-device.db`, WAL) owned by the resident per-user Device Agent process in `apps/device-agent` (`dude-devtools-agent.exe`), which only Electron main talks to over an authenticated per-user named pipe. It holds the stable device identity (a UUIDv7, with clone detection), scoped settings, entity records with a durable local outbox (recorded for a later sync phase, never sent yet), Local History, network runs, mutation journals and secret references, with versioned migrations and pre-upgrade backups. The renderer reads a boot snapshot before Angular starts, loads from the fixed `dude-devtools-app://app/` origin, and shows store health and the two-step *Clear data* / *Reset this device* actions in Settings › This Device. The web companion has no store: it keeps browser storage behind the same repository ports plus a stable per-browser installation ID. The portable persistence and outbox model live in `packages/persistence` and `packages/sync`; see [Data, Persistence and Synchronization](architecture/DATA_SYNC_ARCHITECTURE.md#device-state-store).

The Phase 29 filesystem boundary lives under `apps/desktop/`: `fs-grants.ts` owns session and remembered picker grants; `fs-worker.ts` runs the streamed walker and heavy jobs in an Electron utility process; `fs-mutation.ts` validates previewed plans, applies operations and keeps journal/undo backups; `fs-watch-service.ts` owns opt-in background watches. The renderer reaches them only through the preload bridge and generic platform services. Pure filesystem filters live in `packages/tool-engine/src/shared/fs/` and filesystem contracts in `packages/contracts/src/fs/`; streaming hash logic lives in `packages/crypto/src/hash-compute.ts`. The renderer, main process and utility process use those shared rules.

## Tech stack

Angular 22 (standalone components, signals) · Tailwind CSS v4 · Vitest · Playwright · `@angular/service-worker` · TypeScript · Electron (Windows desktop build)

The optional self-hosted Hub (`apps/hub`) adds Fastify (REST under `/api/v1`) with TypeBox schemas, `@fastify/websocket`/`ws` for the realtime socket, Node's built-in `node:sqlite` (shared with the Device Agent through `packages/sqlite-store`) and `crypto.argon2`, packaged as a Node 24 single-executable application with `postject` and run as a Windows service through WinSW 2.12.0, a Docker container or a foreground process.

Library-forward by design — Markdown rendering, diffing, sanitization, color-space math, slug transliteration, structured-data parsing, cron scheduling, and User-Agent parsing all lean on mature libraries (`markdown-it`, `diff-match-patch`, `dompurify`, `colord`, `@sindresorhus/slugify`, `js-yaml`, `fast-xml-parser`, `papaparse`, `jsonpath-plus`, `jmespath`, `cron-parser`, `cronstrue`, `ua-parser-js`, `fflate` for ZIP's DEFLATE + central-directory format, and `iconv-lite` for Phase 29 text transcoding in the Electron fs worker only) rather than reimplementing them. Gzip/deflate in the Compression Lab and TAR/TAR.GZ's own layout lean on the native Compression Streams API and a small hand-rolled USTAR reader/writer instead, since neither is fiddly enough to justify a dependency. The desktop build's real-time collaboration (Phase 8 Stage 6/7) is the same story: `yjs`/`y-protocols`/`lib0` for CRDT sync/awareness, `ws` for the WebSocket transport, rather than hand-rolling a conflict-resolution protocol — as is its packaging and update pipeline (Stage 8): `electron-builder` for the NSIS installer and `electron-updater` for the update check/download/install flow, rather than a hand-rolled installer or update mechanism. The shared workbench chart primitive (Phase 30C.3 — a sparkline and horizontal ranked bars for Home's activity insights) leans on `echarts` via its tree-shaken `echarts/core` build (only the Canvas renderer plus the line/bar chart and grid/tooltip components are registered) rather than hand-rolling chart rendering, and loads it through a dynamic `import()` on first use so no tool or shell chunk pays its cost unless a chart actually renders. The Home layout's optional drag-and-resize surface (Phase 30I) leans on `gridstack` (exact-pinned, MIT) behind a thin adapter and imported only inside the Settings editor, so it is never part of the Home or initial bundle; the grid math itself (snapping, collisions, narrow derivation) is a small pure module with no dependency. The shared multi-line editor behind scratchpad notes, user-script bodies and the Markdown Workspace source (Phase 31J, PD-107) leans on CodeMirror 6 (`@codemirror/state`, `view`, `commands`, `language`, `search`, `lang-markdown`, `lang-javascript` and `@lezer/highlight`, exact-pinned, MIT) with `y-codemirror.next` for the Yjs binding, rather than hand-rolling an editor or a textarea-diff binding; it exists only in `apps/web` as a lazily imported chunk behind a plain-textarea fallback, so no shell or tool chunk and none of the PWA prefetch pays for it, and `yjs`/`y-protocols`/`lib0` are direct `apps/web` dependencies for it. Barcodes on every surface are drawn by `bwip-js` (via `bwip-js/generic`, no canvas), which replaced `jsbarcode` and adds DataMatrix, PDF417, Aztec and GS1-128. The Android workspace adds the libraries its engines need on Hermes: `expo-crypto` (random values and UUIDs), `@noble/hashes` (a SHA-1/2 digest and HMAC subset), `react-native-url-polyfill` and `fast-text-encoding` (`URL`, `TextEncoder`), `react-native-svg` with `qrcode` (QR matrix rendering) and `react-native-worklets` in Bundle Mode (the off-thread worker runtime for the six heavy tools), plus `expo-camera`, `expo-document-picker`, `expo-image-picker` (Photo Picker), `expo-file-system`, `expo-sharing`, `expo-haptics`, `expo-clipboard`, `expo-device` and `expo-network`. Adding a mobile polyfill or native module is a recorded decision.

## Getting started

```bash
git clone https://github.com/arahman200165/DUDE-DevTools.git
cd DUDE-DevTools
npm install
npm start
```

Open `http://localhost:4200/`. The app reloads automatically as you edit source files.

## Building

```bash
npm run build
```

Production output goes to `dist/dude-devtools/browser`, optimized and with the service worker enabled.

## Testing

```bash
npm test         # Vitest unit tests — registry, persistence, worker wrapper, tool transforms, keyboard nav
npm run test:e2e # Playwright, against a real production build: SPA-fallback routing + PWA offline behavior
npm run test:appearance # Playwright appearance matrix: every theme/contrast/accent/palette/density/motion combination, production build
npm run lint     # ESLint boundary rules (application/process boundaries and portable package exports) + check:design (design tokens, generated theme CSS freshness, WCAG theme-contrast matrix)
```

Testing follows a "protect the framework, not chase coverage" posture: pure transforms have unit tests, registry-wide web/desktop parity compares pipeline steps, and Playwright exercises production routing, caching, sharing, bundle restore, and PWA behavior.

## Scripts

The root `package.json` is the full list. The ones used most often:

| Command | Purpose |
| --- | --- |
| `npm start` | Package watchers plus `ng serve` on `http://localhost:4200/` |
| `npm run build` | Production build (`production,pages` configuration, prerendered public pages) |
| `npm test` | Package tests, then the Angular unit tests |
| `npm run lint` | ESLint, package boundaries, design tokens and theme contrast, workspace inventory, stale-name check |
| `npm run generate:registry` | Regenerates the registry, theme CSS, tool table, security document, web manifest, SEO data and inventories |
| `npm run check:generated` | Fails when any generated output is stale |
| `npm run generate:social` | Regenerates the social preview and `og-image.png` (manual) |
| `npm run electron:dev` / `electron:start` / `electron:package` | Desktop development, run from a build, local NSIS packaging ([Desktop app](DESKTOP.md)) |
| `npm run hub:dev` | Run the Hub from source ([Hub](DESKTOP.md#self-hosted-hub)) |

## Deployment

Every push to `master` that changes more than Markdown runs [`.github/workflows/ci.yml`](../.github/workflows/ci.yml): parallel check, test and build jobs (the Android emulator journeys only when the change reaches the Android app), then deploy `dist/dude-devtools/browser` to GitHub Pages once the web gates pass and, after every gate, prepare one draft release with the Windows, Hub and protected Android preview artifacts. Missing Android preview signing configuration fails preview packaging explicitly. Existing desktop, Hub and Pages verification gates remain in place.

The web companion is served from the custom domain **https://dudetools.top/** by GitHub Pages ([PD-206](delivery/PHASE32DX_PLAN.md)). Details that make clean, bookmarkable routes work on static hosting:

- **Domain and base path** — `apps/web/public/CNAME` (`dudetools.top`) ships in the deployed output, and the production build is configured with `baseHref: '/'` (see `angular.json`). The DNS and repository-settings steps only the owner can do are in [the domain runbook](delivery/DOMAIN_RUNBOOK.md).
- **Prerendered pages and the 404 fallback** — `npm run build` (`ng build --configuration production,pages`) statically prerenders a few public routes (`/`, `/tools/json`, ...) to plain `index.html` files and emits the client-rendered shell as `index.csr.html`. GitHub Pages has no server-side rewrite, so a route that is not prerendered would 404; `scripts/write-spa-fallbacks.mjs` copies the shell to `404.html`, which GitHub Pages serves for unknown paths, and the Angular router then renders the requested URL. This is exercised end-to-end by `e2e/production-direct-route.spec.ts` and `e2e/route-fidelity.spec.ts` against the real built output.

The old GitHub Pages project address redirects to the custom domain (GitHub does this automatically once a custom domain is set).

## PWA & Offline

The GitHub Pages build is an installable PWA. Its small app shell is prefetched; tool chunks and optional Pyodide, sql.js, xmllint, and EJS runtimes download when first needed. The production build generates an `offline-map.json` for per-tool readiness, enforces a 1600 kB shell-prefetch budget (raised from 800 kB in Milestone 999: the Angular 22.3 builder folds the shared initial chunks into `main`, so the raw size of the group grew while the initial total and the transfer size did not), and checks that every built asset belongs to a service-worker group.

**Prepare for offline work:** open **Settings → Web & Offline**. It shows storage usage, persistence status, and cached runtime sizes. **Make available offline** previews the download size for a tool, a category, or all tools before fetching; progress can be cancelled. A previously visited tool can also be ready without using this action. Offline discovery dims uncached tools, and a direct load explains how to cache them. Network-dependent features still require a connection; the tool's other local modes remain available where supported. See [Security](SECURITY.md) for network disclosures and the [capability matrix](TOOLS.md#web-vs-desktop-capability-matrix) for desktop-only features.

**Install:** use **Install app** in Web & Offline when the browser offers it, or the browser's install control. The generated manifest provides shortcuts to common tools, supported file types, and a `web+dudedevtools` protocol handler where the browser supports them. The home deck offers a one-time install hint. The page ships light- and dark-scheme `theme-color` metas and, once loaded, replaces them with one carrying the chosen theme's background. The web manifest's `theme_color`/`background_color` stay dark, because the manifest format has no per-color-scheme member — a known limitation for anything the browser paints from the manifest before the page loads.

**Share and open in desktop:** a tool header can copy its bare route. Text-input tools also offer **Copy link with input**; the compressed text lives in the URL fragment and is limited to 8 KB. Anyone with that URL can read the input, so use the bare link for sensitive text. **Open in Desktop DUDE** launches a navigation-only `dude-devtools://` link and offers GitHub Releases if the app is not detected. No file or saved state crosses that link; state handoff belongs to Phase 59.

**Manage caches:** Web & Offline can clear an optional runtime or repair the service-worker installation. Both actions preview the affected cache entries and require a separate Confirm. They leave saved inputs, preferences, workspaces, and pipelines intact. DUDE prompts before applying an available update; a stale or unrecoverable install offers repair.

**Test locally:** the service worker is enabled in a production build, not `ng serve`. `npm run test:e2e` builds the app and runs Chromium against a static server that emulates GitHub Pages on a custom domain (site root, real files first, otherwise a 404 carrying `404.html`). For manual inspection, run `npm run build`, then from `e2e/` run `node scripts/prepare-static-site.mjs` followed by `node scripts/static-server.mjs`, and open `http://localhost:4310/`. DevTools Offline can then check cached and uncached routes.

## Sample data sessions

The opt-in Sample Data Generator (PD-240) opens a disposable session with fictional workbench and SaveSphere data for UI development, acceptance and screenshots. Enable **Enable sample data generator** in Settings → General, open **Sample Data**, choose a scenario and select **Launch sample session**. The public web also accepts the `?dude-sample=...` activation route with hash routing.

- **Quick Simulation** runs locally in a separate tab or window marked with a **Sample** badge, with no Hub sync. Its storage is an isolated, journal-backed IndexedDB, not the ordinary workspace. Refresh keeps edits, and restart or exit need a separate confirmation.
- **Real Hub** (Windows desktop only) starts a temporary loopback Hub and Device Agent from a Sample Data-enabled installed runtime. It is not generally available and its live acceptance is owed.

Limitations and the full behaviour are in the [Sample Data Generator plan](delivery/Sample%20DataGen%20PLAN.md).

## Delivery history

The product was built in phases, each shipped as numbered milestone commits to `master` (`Milestone N: <Tool Name>`). In outline: the framework and the first tool batches (Phases 1 to 7), the Windows desktop app (Phase 8), the Persistent Workspace, History, pipelines and Smart Paste, networking, DNS and TLS, filesystem and Windows tools (Phases 21 to 31), the Hub, desktop synchronization and the Android preview (Phases 31A to 31I, with **DUDE 2.0 declared at Milestone 786**), collaboration persistence (31J), and the SaveSphere program on the Hub (32-SS1 to 32-SS5, Milestones 829 to 1047: platform, notes, capture, ink, PDF, recognition and the canvas, and structure, the AI foundation, the Copilot and notification channels; 32-SS4 has its closure and 32-SS5 its first-release declaration gated on physical and live passes). Phase 32-DX (discoverability, the rename to DUDE-DevTools and the `dudetools.top` domain) is complete and live. The shipped detail is in [Delivery history](history/DELIVERY_HISTORY.md) and the future sequencing is in the [Roadmap](delivery/ROADMAP.md).

## Documentation

Start with [the master PRD](DUDE_PRD.md) for product direction, invariants, current status and the immediate delivery sequence. Detailed requirements have their own homes:

- [Product behavior](product/PRODUCT_SPEC.md) and [UX](product/UX_SPEC.md).
- [System architecture](architecture/SYSTEM_ARCHITECTURE.md), [data and sync](architecture/DATA_SYNC_ARCHITECTURE.md), and [security architecture](architecture/SECURITY_ARCHITECTURE.md).
- [Roadmap](delivery/ROADMAP.md) and [quality/release acceptance](delivery/QUALITY_AND_RELEASE.md).
- [SaveSphere](savesphere/README.md) (the personal knowledge system, built through 32-SS6; the release is not declared) and its [program decisions](delivery/PHASE32SS_PLAN.md).
- [Delivery history](history/DELIVERY_HISTORY.md) and [decision provenance](history/DECISION_LOG.md).

The [root PRD index](../DUDE_PRD.md) preserves former section references.

## Adding a new tool

Read [`ADDING_A_TOOL.md`](../ADDING_A_TOOL.md) — it walks through creating a tool folder, defining metadata, choosing a persistence/worker/network policy, and verifying discovery, using the real `base64` tool as the worked example. If following it ever requires editing the shell, routing, or a core service, that's an architecture bug, not something to work around.
