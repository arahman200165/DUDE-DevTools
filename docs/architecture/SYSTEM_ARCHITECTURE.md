# DUDE System Architecture

The desktop is the privileged local workbench; the Hub is authoritative for synchronized shared state. Delivered paths are described separately from the target package/service architecture. Phase 31C delivered the Hub service foundation and the resident Device Agent ([as built](#as-built-in-phase-31c)) Phase 31D delivered desktop synchronization ([as built](DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31d-synchronization)) and Phase 31E delivered the shared-state Hub web with private access ([as built](#as-built-in-phase-31e-hub-served-web), decisions [PD-050–PD-062](../history/DECISION_LOG.md#phase-31e-implementation-decisions)); Internet mode was released by 31F (Milestones 683–699) and encrypted backup, restore and Hub transfer by 31G (Milestones 700–719, [as built](#as-built-in-phase-31g-backup-restore-and-transfer)); Android shell/sync was delivered in Phase 31H with its acceptance recorded in the 31I gate; the executable mobile tools were delivered in 31I (Milestones 729–786, which declared DUDE 2.0; [as built](#as-built-in-phase-31i-android-tools)).

Workspace implementation and host ownership are documented in [Portable Core](PORTABLE_CORE.md). The Hub service and API client are delivered; Android shell and sync adapters are implemented under Phase 31H with its [remaining passes carried into the Phase 31I gate](../delivery/PHASE31H_ACCEPTANCE.md).

## As built in Phase 31H: Android shell and sync

`apps/mobile` owns an Expo development-build workspace using SDK 57.0.26, React Native 0.86.3, React 19.2.3, Hermes and Expo Router. Local prebuild emits an untracked Android project; Kotlin modules and config plugins remain the native sources of truth. JDK 17, API 29 minimum and compile/target API 36 define the baseline. The preview identity is `top.dudetools.preview` (**DUDE-DevTools Preview**).

Home, Tools, Search, Favorites and Settings consume shared registry metadata, portable search and durable repositories. Tool details explain availability; at the end of 31H the executable mobile binding map was empty (31I populated it, see [below](#as-built-in-phase-31i-android-tools)). The canonical `dude-devtools://open/tool/<id>` form and `dude-devtools://tools/<id>` alias only navigate: they cannot enroll, import input or execute tools. Home layout synchronization and executable native screens are outside 31H.

Dedicated native identity and pinned HTTPS/WebSocket ports implement existing API contracts. Android advertises only verified `secure-storage`, never desktop privileges or recovery trust. Its SQLite repositories and foreground driver reuse shared codecs, scopes, Hub-order last-write-wins policies and limits. Desktop orchestration remains in the Device Agent. Mobile requires Hub category-filtered reads rather than requesting unwanted categories.

The canonical theme JSON generates portable token data and a semantic native resolver alongside web CSS. Native controls expose shared appearance axes, preserve unsupported synchronized choices, use Android system/monospace font fallbacks, honor enlarged text and system motion/contrast preferences, and maintain minimum 48 dp targets.

Preview `versionName` uses the existing root major/minor and full `master` commit count; `versionCode` is that count. Protected signing is mandatory for distributable APK/AAB artifacts. The existing single draft-release writer owns uploads. Hosted Expo builds, OTA delivery, background sync workers, owner administration, Play publication and tool execution are absent (as of 31H; Phase 31I added tool execution, [below](#as-built-in-phase-31i-android-tools)). [Signed/install, accessibility and physical acceptance](../delivery/PHASE31H_ACCEPTANCE.md) remain outstanding and are carried into the Phase 31I final gate.

## As built in Phase 31I: Android tools

Implementation milestones 729–786 landed and DUDE 2.0 was declared at Milestone 786. Decisions are [PD-084–PD-098](../delivery/PHASE31I_PLAN.md) and the as-built deviations are recorded in the [Deviations and implementation notes](../delivery/PHASE31I_PLAN.md#deviations-and-implementation-notes).

**Tool host.** `apps/mobile/src/tools-host` renders a tool route (`app/tools/[id]`) from the generated `MOBILE_BINDINGS` map. Each binding is one literal lazy `import()` of the tool screen, so every tool is its own chunk and the shell entry chunk holds no engine. The host wraps a screen in a tool error boundary (an engine failure stays local to the tool and never reaches the shell), an About panel and an optional settings modal, and the shell root layout mounts one keyboard-back handler so the first Back with the soft keyboard open only dismisses it on every screen. Tool inputs live in an in-memory `ToolInputStore` (`useToolInput`), cleared after at least 5 minutes in the background. Tools and Search list runnable tools first and hide desktop/web-only tools behind a "Show desktop/web-only" toggle; synced favorites of non-runnable tools stay visible with the reason. Home lists local-only Recents.

**Kit.** `apps/mobile/src/kit` is the mobile-owned component and hook layer between a tool screen and the engine: `ToolScreen`, `InputEditor`, `SingleLineField`, `SecretField`, `ModeSegment`, `OptionsSheet` (on React Native `Modal`, no sheet library), `OutputViewer` with Copy, Share and Save, `KeyValueList`, `ResultCard`, `StatusPill`, `ErrorBanner`, an explicit Paste button, file open and save actions, haptics and clipboard (loaded lazily so a missing module is a silent no-op), `useToolPreference`/`useToolPreferences` and `defineTextTool`. `defineTextTool` builds a complete screen for text-in/text-out tools from a declarative spec (modes, options, optional swap and sample); bespoke screens compose the same components. The kit never imports a tool engine: engines load only from `src/tools/**`. Screens call the same engine functions the Angular components call (for example `encodeBase64` from `@dude-devtools/crypto/base64-codec`), never pipeline steps.

**Engine host.** `apps/mobile/src/engine-host` installs `EngineHostPorts` at app entry: `expo-crypto` random values and UUIDs, an `@noble/hashes` digest and HMAC subset, `react-native-url-polyfill` and `fast-text-encoding`. Facilities that cannot run on Hermes fail with `HostFacilityUnavailableError` rather than being stubbed. See [Portable Core](PORTABLE_CORE.md#as-built-in-phase-31i-mobile-engine-host).

**Off-thread runtime.** Six heavy tools (hash, json, yaml-json, xml-formatter, csv-viewer, diff) run on a dedicated `react-native-worklets` worker runtime (`dude-tools`) in Bundle Mode. A tool declares a task with `defineOffThreadTask` in its own folder and a screen runs it through `useOffThreadRun`, which debounces, runs jobs one at a time in submission order, never dispatches a job aborted while queued, drops the result of an aborted running job and keeps the last result visible until the next settles. Payloads and results cross the boundary as JSON text. There is deliberately no JS-thread fallback: a failing worker surfaces an explicit error. The Babel plugin runs with `bundleMode` and `importForwarding` for `@dude-devtools/tool-engine`, `@dude-devtools/crypto`, `@dude-devtools/shared-types` and `@dude-devtools/domain`; worklet bodies are generated modules under `node_modules/react-native-worklets/.worklets`, so a fresh install needs a Metro cache clear.

**Share-to-DUDE.** A local Expo module (`modules/dude-devtools-share`) and a config plugin add an `ACTION_SEND` intent filter. The module reads only `content:` URIs, rejects `file:` and caps the declared and streamed size. A JS `ShareStore` holds the payload in memory. The share route runs the lazily imported curated Smart Paste detectors, filters suggestions to runnable tools (top four) and shows them above a searchable picker; choosing a tool prefills its input in `ToolInputStore` (a small `TEXT_INPUT_KEYS` map names the field for tools whose main field is not `input`) and navigates. Sharing never auto-runs a tool, persists or synchronizes content, and deep links remain navigation-only.

**Binding generation and badge.** `npm run generate:registry` (`scripts/generate-mobile-bindings.mjs`) discovers `apps/mobile/src/tools/<id>/<id>.mobile-bindings.ts` (directories starting `_` are ignored), validates the literal `bindingId`, the lazy import and the manifest ID, and emits both `mobile-bindings.generated.ts` and the portable `packages/tool-registry/src/mobile-tool-ids.generated.ts` (`MOBILE_TOOL_IDS`). The web `ToolShell` reads that list through a token and renders the "Also on Android" badge, so a new binding earns the badge with no core or shell edit.

**Verification.** `npm run test:e2e:mobile` runs 43 Maestro flows (two shell flows, the `03-share` special case and one per tool) on API 29 and API 36 with the font scale raised to 1.5. Expected values cite engine spec vectors. [Quality and Release](../delivery/QUALITY_AND_RELEASE.md) owns the gate; the physical-phone camera pass is still owed.

**Measurement boundary.** The on-device measurement screen (`dude-devtools://dev/measure`, `apps/mobile/src/tools/_measure/`) is compiled in only when a build sets `EXPO_PUBLIC_DUDE_MEASURE=1`; `check:mobile` (`scripts/check-mobile-bundle.mjs`) fails any normal bundle that contains it, and `measure-mobile.mjs --tools` is its only consumer. Its figures are emulator-fixture observations (see [Phase 31I measured budgets](../delivery/PHASE31I_PLAN.md#measured-input-budgets)).

Read [the master PRD](../DUDE_PRD.md) first. Product direction and invariants live there; this document owns the detailed contracts in its domain.

Related: [DUDE Product Specification](../product/PRODUCT_SPEC.md) · [Data, Persistence and Synchronization](DATA_SYNC_ARCHITECTURE.md) · [DUDE Security Architecture](SECURITY_ARCHITECTURE.md) · [Quality and Release Specification](../delivery/QUALITY_AND_RELEASE.md).

## Contents

- [System Overview](#system-overview)
- [Standalone Web Delivery and Routing](#standalone-web-delivery-and-routing)
- [Tool Architecture](#tool-architecture)
- [Worker Execution Layer](#worker-execution-layer)
- [Error and Failure Isolation](#error-and-failure-isolation)
- [Dependency Philosophy](#dependency-philosophy)
- [API Integration Architecture](#api-integration-architecture)
- [Delivered Repository Architecture](#delivered-repository-architecture)
- [Suggested Tool Definition Pattern](#suggested-tool-definition-pattern)
- [Shared Services](#shared-services)
- [Performance Strategy](#performance-strategy)

## System Overview

The user-owned Hub supplies authenticated API, sync, realtime, Angular hosting and canonical persistence. Desktop Client/Agent installations keep local execution and separate Device Stores. Browser and Android clients do not acquire native desktop privileges through Hub connectivity.

[Target Architecture](#target-architecture) contains the system diagram; [DUDE Core / Shared Logic Refactor](#dude-core--shared-logic-refactor) contains the target monorepo/package layout. [Future Remote Execution](SECURITY_ARCHITECTURE.md#future-remote-execution) remains a deferred security contract rather than an ordinary Agent capability.

## Standalone Web Delivery and Routing

The web companion keeps clean, bookmarkable routes with a GitHub Pages SPA fallback. These requirements apply to the secondary web/PWA surface even though desktop is now canonical.

Requirements:

- Angular router with clean routes;
- root base path on the custom domain `dudetools.top` (`baseHref` `/`);
- deployment output suitable for GitHub Pages;
- generated `404.html` fallback (a copy of the client-rendered shell, `scripts/write-spa-fallbacks.mjs`), so the router renders any non-prerendered route;
- direct refresh on a tool URL works;
- back/forward browser navigation works;
- PWA service worker does not break route recovery;
- desktop-only tools/routes degrade to a clear explanatory capability state rather than a broken page;
- shareable web routes remain stable wherever the underlying capability is browser-safe;
- browser-to-desktop handoff through `dude-devtools://` or another explicit protocol must enhance, not replace, the corresponding web route — a browser-safe route must remain independently usable when its capability exists on the web companion.

Hash routing is explicitly not the chosen approach.

### Routing and isolation across the two web modes

| Concern | Standalone web companion | Hub-served web |
|---|---|---|
| Host | GitHub Pages static output | User-owned Hub, directly or behind an operator-controlled reverse proxy |
| Identity | No login required for local utilities | Owner-authenticated environment access |
| Shared data | No automatic canonical sync | Authenticated, scope-controlled Hub APIs |
| Route recovery | Root base path and generated `404.html` (application shell) fallback | Server SPA fallback for valid UI routes |
| API paths | No application backend assumed | API/auth/realtime paths must never be rewritten to Angular HTML |
| Native capabilities | Capability explanation or explicit desktop handoff | Same browser boundary; Hub access is not native access |
| Offline | Cached shell and available local tools | Cached tools where implemented; authenticated data has separate private-cache rules |

Hub builds must support deep links and refresh, an explicit deployment base URL, correct asset URLs and authenticated WebSocket endpoints. Static Pages deployment must not embed a private Hub URL, credentials or environment data. Connecting the standalone Pages origin directly to a Hub is not required for the initial release; using Hub-served same-origin web avoids inventing a second cross-origin credential path.

**Owner's domain (planned, Phase 32-SS1).**
- **One origin.** The Hub-served web runs on the owner's bare domain, with path routes for Home (`/`), SaveSphere (`/savesphere/…`), tools (`/tools/<id>`), search, AI, settings and admin. `www` redirects to the bare domain, and the capture API is the token-only `/api/v1/ingest/…` path on the same origin ([PD-119](../delivery/PHASE32SS_PLAN.md)).
- **Sign-in everywhere.** Every route, tools included, needs a session ([PD-122](../delivery/PHASE32SS_PLAN.md)). The Pages companion row of the table above is unchanged.
- **SaveSphere offline data.** SaveSphere's capture queue and read cache ([PD-126](../delivery/PHASE32SS_PLAN.md)) are origin storage (IndexedDB) owned by the signed-in session, not service-worker caches, so the sign-out wipe below covers them. Pending captures are flushed or explicitly discarded before sign-out completes.

Private API/auth/sync responses and secrets must not be put into the public static-asset service-worker cache. Browser logout and environment switching must clear or lock authenticated state according to the documented session/cache policy. Local browser storage remains subject to the browser's security boundary; durable browser credential vault parity is not implied.

## Tool Architecture

The architecture should be moderately structured rather than rigidly uniform.

Tools should share a common contract where useful, while retaining freedom for different UI patterns.

### Tool metadata

Each tool should define metadata equivalent to:

```ts
// Angular composition shape: portable ToolMetadata plus application UI bindings.
// ToolMetadata itself has no load functions or component types.
interface ToolDefinition {
  id: string;
  title: string;
  shortTitle?: string;
  description: string;
  category: ToolCategory;
  keywords: string[];
  route: string;
  icon?: string;
  load: () => Promise<unknown>;
  persistence?: ToolPersistencePolicy;
  execution?: ToolExecutionPolicy;
  network?: ToolNetworkPolicy;
  status?: 'experimental' | 'stable' | 'verified';
  io: ToolIOCapabilities;
  capabilities?: readonly ToolCapability[];
  pwaShortcut?: { order: number };
  documentation?: ToolDocumentationMetadata;
}
```

This abbreviated shape reflects the shipped manifest contract. `io` is required; `capabilities` uses the closed platform/runtime vocabulary from Phase 26, replacing the former `desktopCapabilities` strings and the conceptual `platforms` field. `pwaShortcut` feeds the generated web manifest. Other fields (verification, file input, settings, consequence class, and desktop opening) live in `tool-definition.model.ts`. Each tool owns one colocated manifest; registry, routes, ToolShell, generated documentation, and discovery read that definition.

### Registry responsibilities

The registry should drive:

- sidebar navigation;
- deck discovery;
- global search;
- command palette;
- route metadata where practical;
- category grouping;
- tool status;
- persistence declarations;
- online/offline hints;
- desktop/web availability and capability indicators;
- network/external-service disclosure metadata;
- shell-visible privacy/native-capability disclosures so the shared UI does not depend on tool-local hard-coded warnings.

The shell must not contain hard-coded conditionals for individual tools.

### Tool categories

Initial category taxonomy:

- Data
- Text
- Encoding
- Security
- Date & Time
- Web
- Developer
- Documents

Avoid creating too many categories in the MVP.

Taxonomy can evolve later.

Each category is assigned one bold color from the shared palette ([Color System](../product/UX_SPEC.md#color-system)) — one per theme, contrast mode and category palette set (Vivid / Soft / Color-blind safe) since Phase 30K — used consistently for that category's sidebar group, deck section, and tool badges. Category color is metadata-driven from the registry, not hard-coded per tool.

### Platform Capability Model

Tool availability must be capability-driven.

Conceptual availability example (not the shipped manifest schema):

```ts
platforms: {
    web: true,
    desktop: true,
    mobile: true
}

capabilities: [
    "clipboard",
    "filesystem",
    "network",
    "windows-system",
    "camera",
    "share-sheet"
]
```

Possible availability:

#### All platforms

```text
JSON
Regex
JWT
UUID
Hash
Base64
Unix Time
Cron
Encoding
Text diff
```

#### Desktop + Web

```text
large structured-data tools
advanced editors
complex visualization
```

#### Desktop-only

```text
Process Viewer
Registry Editor
Services
Event Logs
Port -> Process
Windows ACLs
Dependency Walker
Local Network Inspector
```

#### Mobile-specific

```text
QR/barcode
camera
BLE
NFC
share-sheet
mobile device diagnostics
```

### One portable registry, separate UI bindings

The target capability example in [Platform Capability Model](#platform-capability-model) expresses intent; it does not reinstate a second hand-maintained `platforms` manifest or the removed `desktopCapabilities` field. Extend the shipped closed capability vocabulary through a versioned migration, adding mobile/runtime requirements where justified. Derive availability from registry metadata, runtime support, permissions and installed dependencies.

Extract portable registry metadata from Angular-specific lazy component loaders. The shared registry owns tool ID, titles, category, I/O, execution characteristics, persistence/scope declarations, consequence class, network/privacy disclosures and compatible runtime requirements. Angular and React Native each map the same stable ID to their own presentation/loader. A React Native import must not pull Angular, browser DOM, Electron or Node-only modules into a mobile bundle.

A tool being discoverable or available on a device is separate from authorization to execute a privileged action. A Hub API describing a device capability does not grant it. Unsupported tools remain searchable with accurate availability information where useful; never advertise executable mobile support solely because an engine is written in TypeScript.

## Worker Execution Layer

A reusable worker abstraction is required.

The purpose is not to move every task off the main thread.

The purpose is to make off-main-thread execution easy for tools that need it.

### Worker layer responsibilities

Where practical:

- submit task;
- receive progress/status if needed;
- receive result;
- receive typed error;
- cancel task;
- terminate/restart worker;
- avoid leaking state between unrelated jobs.

### Candidate worker-backed operations

- large JSON parsing/formatting;
- expensive regex testing;
- large diffs;
- hashing;
- large encoding/decoding;
- future compression/decompression;
- future CSV transformation.

### Scope Limit

Build one reusable abstraction and use it in enough showcase tools to prove it.

The local worker layer must not become a generalized distributed job system. Any future Hub/Agent remote-job protocol is a separate, deferred capability ([Future Remote Execution](SECURITY_ARCHITECTURE.md#future-remote-execution), Phase 88).

Do not build a worker pool unless the implementation is trivial.

## Error and Failure Isolation

Failure isolation is mandatory.

### Requirements

A tool-level error should not leave the app unusable.

At minimum:

- parsing errors stay inside the tool;
- rejected worker jobs stay inside the tool;
- failed API calls stay inside the tool;
- the sidebar remains functional;
- route navigation remains functional.

### Recovery

Tools should offer simple recovery where useful:

- clear;
- reset;
- retry;
- cancel;
- return to deck.

The original V1 did not require an elaborate crash-reporting platform, and crash reporting remains nonessential to the local utility baseline. Any later diagnostics/telemetry capability must remain opt-in, privacy-explicit, and consistent with the no-silent-transmission boundary; Phase 93 is a conditional long-horizon proposal rather than a retroactive V1 requirement.

### Distributed failure isolation

A crashed/unreachable Hub, denied session, corrupt replica, failed migration, full disk or incompatible protocol must not freeze the local shell. Show actionable local error state and preserve recoverable data. Realtime reconnection must be bounded; local tool use must not wait for network startup.

Hub lifecycle is independent of Electron UI lifecycle. Client logout, renderer crash, desktop window close and ordinary client updates must not implicitly stop a shared Hub. Deliberately stopping/uninstalling the Hub requires a separate operator action that explains impact on other devices.

## Dependency Philosophy

The project is library-forward.

Use mature third-party libraries where they materially reduce implementation effort or increase correctness.

Examples of acceptable library use:

- Markdown parsing/rendering;
- diffing;
- regex utilities;
- JWT parsing;
- syntax highlighting;
- formatting/parsing;
- UUID generation;
- hashing where browser-native APIs are insufficient;
- PWA helpers already natural to Angular.

### Dependency rule

A dependency is acceptable when:

- it solves a real problem;
- it runs on every platform where the capability is declared available, with browser-compatible dependencies required for web-companion/shared-core paths;
- it does not introduce a mandatory remote server or hosted-cloud dependency for functionality that can reasonably remain local; local bundled services, user-controlled self-hosted services, and capability-specific native dependencies are allowed where the roadmap explicitly calls for them;
- it is reasonably maintained;
- it does not introduce a fundamentally conflicting architecture.

**Historical V1 rule preserved:** when DUDE was browser-first, this was expressed more narrowly as “it works in the browser” and “it does not require a server.” The desktop-first product keeps the intent—portable, local-first dependencies—while allowing native and local-service dependencies for capabilities the browser cannot provide.

### Not a Priority

Do not spend time rewriting mature libraries to reduce dependency count.

**SaveSphere dependencies.** Some SaveSphere dependencies are already decided: Tiptap/ProseMirror with Yjs for rich text and `androidx.ink` for Android ink ([PD-129](../delivery/PHASE32SS_PLAN.md); View-based APIs, [PD-222](../delivery/PHASE32SS4_PLAN.md)). **Decided for Phase 32-SS4 (Milestone 962, [PD-217 to PD-239](../delivery/PHASE32SS4_PLAN.md)) and built by Milestone 997 ([as-built summary](../delivery/PHASE32SS4_PLAN.md#as-built-summary)):**
- PDF rendering is `pdfjs-dist` on every client, a lazy chunk on web and Electron and a locked WebView bundle on Android (PD-225);
- OCR and handwriting recognition use local engines: `tesseract.js-core` (WASM) as the default OCR on every Hub host, the Windows ink recognizer through a Hub-shipped helper where the Hub runs on Windows (amended by the Milestone 964 spike, 2026-12-10), ML Kit Digital Ink Recognition on Android and the Windows ink recognizer in the desktop app; the cloud provider slot (PD-224, PD-229) was built empty and has one adapter since 32-SS5 Milestone 1031, the AI broker, off until the owner turns it on;
- the Android document scanner is the ML Kit scanner from Google Play services, disclosed (PD-228);
- the canvas engine is our own, on Yjs and the ink engine, with `rbush` and a fractional-index helper (PD-233).

**Decided for Phase 32-SS5 (Milestone 1000, [PD-242 to PD-267](../delivery/PHASE32SS5_PLAN.md)) and built by Milestone 1047 ([as-built summary](../delivery/PHASE32SS5_PLAN.md#as-built-summary); versions pinned at the spike that introduced each):**
- AI providers sit behind one interface and a broker in `@dude-devtools/savesphere-ai` (PD-252, PD-253): a local OpenAI-compatible adapter and an Anthropic adapter, both on `fetch` with no vendor SDK, replacing the "cloud OCR or handwriting adapter" candidate; the Hub's egress allowlist gains exactly the cloud provider's hostname;
- the vector index is the already provisioned `sqlite-vec`, with a local ONNX embedding model (spike 1002, PD-255);
- transcription is a whisper.cpp sidecar (spike 1003, PD-256);
- flashcards use `ts-fsrs` (PD-250); the formula language, recurrence engine, quick-add parser and `.apkg` reader are in-house; a force-layout library only if spike 1005 prefers one to a port (PD-263);
- the Android push transport is not planned: reminders use local alarms and no push service (PD-260).

Others are candidates, chosen under this rule when their phase is planned:
- the `cloudflared` binary.

Each must run where its capability is declared, and none may make a hosted service mandatory.

## API Integration Architecture

Network integrations are allowed when they are integral to a tool or workflow, but local execution remains the default whenever practical.

User-supplied API keys are the default credential model for external services. Desktop DUDE may also use OS-level secure storage, local provider configuration, or self-hosted/on-prem credentials where appropriate.

### Rules

- No static private secrets in source control or compiled distributions.
- No DUDE-operated cloud proxy is part of the current architecture/product direction.
- A **local bundled proxy/backend** is allowed and already shipped where browser restrictions or credential isolation make it necessary (for example Phase 8 Stage 4's LLM proxy, which Phase 31B replaced with a sender-checked main-process IPC call).
- User-owned/self-hosted relays, servers, and remote runners are allowed when the user explicitly configures them.
- **Hub-side AI (built, Phase 32-SS5).** SaveSphere's organizer and Copilot run on the Hub through a pluggable provider interface with separate chat, embedding, vision/OCR, handwriting and transcription slots ([PD-135](../delivery/PHASE32SS_PLAN.md)). Provider credentials are owner-supplied Hub secrets, and every task discloses what it sends and to which provider. The choice of providers, and of local versus cloud processing, is deferred to 32-SS5 planning. The desktop LLM IPC bridge stays for developer tools, and Phase 36 may reuse the Hub interface.
- Network activity, persistence behavior, platform/native capabilities, and external-data boundaries must be represented in canonical tool/capability metadata and remain consumable by shell-level disclosure UI rather than being buried only inside individual tool implementations.

Each API-backed tool should declare:

- external service name;
- whether network is required;
- whether an API key/credential is required;
- how the credential is stored;
- what user input is transmitted;
- whether data leaves the machine directly, through a local proxy, or through explicitly configured user-owned infrastructure;
- what happens offline;
- desktop/web availability;
- any destructive or privileged actions exposed by the integration.

## Delivered Repository Architecture

Exact naming may evolve, but keep the separation of responsibilities and the **shared-core rule**. The repository should not fork into unrelated web and desktop implementations.

The implementation uses npm workspaces with the current Node/npm pins, one root lockfile and root-controlled release versioning. See [Portable Core](PORTABLE_CORE.md) for the ownership and acceptance contract.

```text
apps/web/                Angular renderer, assets, UI bindings and browser adapters
apps/desktop/            Electron composition and native adapters
apps/device-agent/      Resident per-user Device Agent process (node:sqlite Device State Store, Hub client); never executes tools
apps/collab-relay/       Existing standalone relay
apps/hub/                Self-hosted DUDE Hub service (Fastify, node:sqlite, Node SEA); delivered in 31C
apps/mobile/             Expo/React Native Android shell, native ports, SQLite and foreground sync
packages/shared-types/  Closed vocabularies
packages/domain/        Workbench entities, metadata and scope
packages/contracts/     Execution, worker and native/host ports
packages/validation/    Portable validation
packages/crypto/        Crypto and host installation
packages/tool-engine/   Transforms, composition, tests and fixtures
packages/tool-registry/  Authoritative manifests and generated metadata
packages/persistence/    Device/environment records, UUIDv7, scoped settings, entity codecs, repository ports and contract suites, secret references
packages/sync/           Outbox op model, sync categories/policies, merge, limits (31D)
packages/api-client/     Portable typed Hub client over an injected transport port (31C)
packages/sqlite-store/   Node-only node:sqlite plumbing shared by the Hub and the Device Agent (31C)
packages/agent-pipe/     Node-only authenticated named-pipe protocol between the desktop and the Agent (31C)
packages/collab-protocol/ Existing Node-only Yjs rooms (not portable core)
infrastructure/          Documented deployment/database/networking/packaging reservations
```

SaveSphere (Phases 32-SS1 to 32-SS6) adds no new application. It adds Hub modules, Device Agent modules (replica and mirror), Android Kotlin Expo modules (larger share capture, and in 32-SS4 ink, the document scanner and a byte server for PDF viewing, plus second and third locked WebView bundles for PDF viewing and the canvas), a shell destination in `apps/web`, and portable contracts and domain code. The planned names follow existing workspace rules and are listed in [SaveSphere architecture](../savesphere/SAVESPHERE_ARCHITECTURE.md); the 32-SS1 to 32-SS4 modules exist (32-SS4 is built, its closure gated on the physical passes).


The original V1 architectural shape — `core/`, `shell/`, `shared/`, and `tools/` under Angular — remains valid and is preserved by this expansion. Not every tool needs every file. Avoid ceremony for small utilities.

#### Distributed manifests and metadata ownership

Phase 22 retired the multi-thousand-line monolithic `TOOL_DEFINITIONS` maintenance pattern in favor of tool-local or category-local manifests composed at build time. A tool owns its metadata beside its implementation. The registry remains the runtime authority, but it is assembled rather than hand-edited as one giant file.

#### Platform adapters

Phase 8 already proved the platform-adapter direction. Browser APIs and Electron/native APIs should implement narrow interfaces behind `PlatformService`/native bridges rather than causing duplicated tool implementations.

The renderer keeps `contextIsolation`; no direct Node access is introduced for convenience. Native behavior goes through preload/IPC or other explicitly reviewed adapters.

#### Shared logic

`apps/web/src/shared-logic/` was established in Phase 8 Stage 5 when Base64/hash logic needed reuse by Electron shell actions. Phase 22 broadens that precedent: if logic can reasonably be framework-neutral, it should be extractable and testable outside Angular so CLI, IDE extensions, browser extensions, SDKs, workers, Electron, and tests can reuse the same implementation.

### Target Architecture

```mermaid
flowchart TD
  E["User-controlled HTTPS / WSS endpoint"] --> H["DUDE Hub on user-owned hardware"]
  H --> DB["Canonical database"]
  W["Angular browser client"] --> E
  M["React Native mobile client"] --> E
  D["Registered desktop clients"] --> H
  D --> A["Device Agents and local tool engines"]
  D --> S["Device stores and offline outboxes"]
```

The Hub contains Angular web hosting, API, authentication, synchronization, device registry, WebSocket/realtime, collaboration, backup coordination, and future job coordination. Desktop A, Desktop B, and Laptop C each contain a Client, Agent, Tool Engine, and Device Store. Browser and mobile are additional clients, not additional authoritative backends.

A Hub machine may simultaneously be a normal desktop client and agent:

| Main Desktop component | Role |
|---|---|
| DUDE Desktop Client | Interactive Angular/Electron UI |
| DUDE Device Agent | Privileged local execution |
| DUDE Device State Store | Cache, device/private state and offline outbox |
| DUDE Hub Service | Web, API, Auth, Sync, Realtime, Device Registry and Canonical DB |

### DUDE Hub Architecture

The Hub is the user-owned control plane. It does not introduce a vendor-hosted "DUDE Cloud."

#### Hub responsibilities

| Hub subsystem | Responsibility |
|---|---|
| Angular Web Host | Browser application delivery |
| API Service | Authenticated application operations |
| Authentication | Owner identity and sessions |
| Device Registry | Registration, identity, capabilities and revocation |
| Sync Service | Canonical revisions and change exchange |
| Realtime/WebSocket Service | Authenticated notifications and updates |
| Collaboration Service | Explicit shared sessions/documents |
| Canonical Repository | Durable shared state |
| Backup Service | Export, restore and transfer |
| Audit/Security Events | Security-relevant records |
| Future Remote Job Coordinator | Deferred capability-scoped device jobs |
| Provisioning (planned, 32-SS1) | Creates and reports the SaveSphere storage tiers and services when a machine is designated Hub ([PD-118](../delivery/PHASE32SS_PLAN.md)) |
| Blob Store (planned, 32-SS1) | Content-addressed originals, attachments and derived files behind a pluggable `BlobStore` interface |
| Job Queue and Workers (planned, 32-SS1) | Durable, leased, retried background work for extraction, OCR, transcription, embedding, import, mirror and backup jobs in isolated workers. Hub-internal work only: owner- or device-initiated privileged execution stays Phase 88 |
| Ingress Supervisor (planned, 32-SS1) | Supervises the managed Cloudflare Tunnel (`cloudflared`) as the Hub's first child process ([PD-120](../delivery/PHASE32SS_PLAN.md)) |
| Identity Providers (planned, 32-SS1) | Google OIDC sign-in and linked owner accounts next to the password path ([PD-121](../delivery/PHASE32SS_PLAN.md)) |
| SaveSphere Services (built, 32-SS2 to 32-SS6; not yet released) | Content store, full-text and vector search, ingest API, AI provider interface and Copilot, reminders, vault, guests and public links ([SaveSphere architecture](../savesphere/SAVESPHERE_ARCHITECTURE.md)) |

#### Hub should be independent of the Electron window

If the Hub runs on a Windows desktop, it should ideally operate as a background service.

Example:

DUDE Hub Service starts automatically and runs whether or not the Electron UI is open.

Closing the DUDE desktop UI should not shut down:

- synchronization;
- web access;
- mobile access;
- other registered devices.

#### Hub installation modes

DUDE should support at least:

```text
Install DUDE
[ ] Desktop Client
[ ] Device Agent
[ ] DUDE Hub
```

Typical main-machine install:

```text
[x] Desktop Client
[x] Device Agent
[x] DUDE Hub
```

Typical secondary machine:

```text
[x] Desktop Client
[x] Device Agent
[ ] DUDE Hub
```

**Designation and provisioning (planned, Phase 32-SS1).** Today a machine becomes the Hub by installing the Hub component and running its setup (owner bootstrap through the setup token). From 32-SS1, designation also runs a provisioning wizard ([PD-118](../delivery/PHASE32SS_PLAN.md)–[PD-124](../delivery/PHASE32SS_PLAN.md)). It covers:

- creating the embedded storage tiers and services;
- binding the owner's bare domain;
- choosing ingress (the managed Cloudflare Tunnel or direct Public mode, both through the existing readiness gate);
- linking Google sign-in;
- choosing a backup destination;
- checking the power policy.

The wizard is re-runnable and reports each component's state. It installs nothing that needs Docker, PostgreSQL or another separately administered server.

### Desktop Application Architecture

The installed desktop application should evolve toward:

| Desktop component | Contents / responsibility |
|---|---|
| Angular Renderer | Tool and workbench UI |
| Electron Shell | Installed application shell |
| Preload / IPC Boundary | Validated capability access |
| DUDE Device Agent | Filesystem, process/system, network, database, container, Git, SSH and local AI services |
| Shared DUDE Core | Framework-neutral tool/domain logic |
| Device SQLite Store | Local persistence and replicas (delivered in 31B and now owned by the resident Device Agent, see [As built in Phase 31C](#as-built-in-phase-31c)) |
| Sync Client | Hub change exchange and offline replay |
| Encrypted Credential Vault | Local secret references |
| Native Windows Helpers | OS-specific capability implementations |

#### Device State Store service vs Device Agent

Two different things have been called an "agent"; this document keeps them apart.

| | Resident Device Agent (delivered, Phases 31B-31C) | Privileged Device Runtime (planned boundary) |
|---|---|---|
| Purpose | Owns the local SQLite database | Privileged local execution: filesystem, process/system, network, database, container, Git, SSH and local AI services |
| Process | Separate per-user Node process from `apps/device-agent` (`dude-devtools-agent.exe` SEA; Electron-as-Node in development) that outlives the desktop window | Not yet a separate process; today's native capabilities are Electron-main bridges and native helpers |
| Privilege | Per-user and unelevated: no tool execution, no shell; typed RPC only. It reaches the configured Hub (and only the Hub) over pinned TLS and holds the DPAPI-wrapped device key | Privileged, with explicit validated, authorized operations |
| Callers | Electron main only, over an authenticated per-user named pipe (the renderer never holds a handle) | Local application today; strongly authorized remote jobs only in a later phase |
| Lifecycle | Resident: started at sign-in and ensured by the desktop; main reconnects with backoff and shows a degraded banner when unreachable; quit detaches rather than stops | Not decided |

**Delivered in Phase 31C.** [PD-026](../history/DECISION_LOG.md#phase-31c-implementation-decisions) (as amended) replaced the Electron-forked `utilityProcess` and `MessagePort` supervision with the resident per-user Agent described in [As built in Phase 31C](#as-built-in-phase-31c). The Agent still never executes tools and grants no remote execution; the privileged Device Runtime column remains a planned boundary, and the Agent is not that boundary until it gains those capabilities.

The directory name `apps/device-agent` is historical from planning. User-facing text calls the process the *background agent* (Settings > This Device); architecture text calls it the *Device Agent* or, where the distinction matters, distinguishes it from the planned privileged runtime.

**Renderer origin.** The packaged renderer loads from the privileged custom scheme `dude-devtools-app://app/` served in-process by main, a fixed origin that keeps localStorage/IndexedDB across launches (the earlier loopback server's per-launch port did not). The web companion keeps its `https://` origin (https://dudetools.top, base path `/`). Both builds run the same Angular code; desktop reads a store snapshot before bootstrap, and the web build reads browser storage through the same repository ports.

| Desktop runtime piece | Role |
|---|---|
| Renderer (`dude-devtools-app://app/`) | Angular UI, synchronous signals over an in-memory cache |
| Electron main | Window, protocol handler, sender-checked IPC, store broker, secrets, LLM bridge, native bridges |
| Device Agent (separate per-user process, over the named pipe) | SQLite Device State Store, Hub enrollment and connection |
| File-walk/fs utility process, native helpers | Existing streamed filesystem and Windows helpers |

The renderer should remain sandboxed.

Native capabilities should remain behind:

- explicit IPC contracts;
- validation;
- allowlists;
- confirmation boundaries;
- least-privilege behavior.

### As built in Phase 31C

Phase 31C (Milestones 628-648) delivered a self-hosted Hub foundation and the resident Device Agent. Decisions are [PD-023 to PD-037](../history/DECISION_LOG.md#phase-31c-implementation-decisions); the amendments to PD-025 and PD-026 are recorded there. Phase 31D (Milestones 649-662) added synchronization: `@dude-devtools/sync` holds the categories, policies, merge and limits; the Hub exposes revision-checked `/api/v1/sync` routes and a compaction timer over migration 0003; the Device Agent runs the sync engine (outbox replay, cursors, conflict inbox, quarantine, first-sync preview) and relays `sync.status` and `sync.applied` frames to the desktop's sender-checked `dude:sync:*` bridge, which feeds live apply and the shell sync indicator in the renderer. Decisions are [PD-038 to PD-049](../history/DECISION_LOG.md#phase-31d-implementation-decisions) and the contract is [As built in Phase 31D](DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31d-synchronization). The shared-state Hub web and private-mode trusted certificates were delivered by Phase 31E ([as built](#as-built-in-phase-31e-hub-served-web)); Internet/public mode was delivered by 31F and backup, restore and transfer by 31G.

**Hub process.** `apps/hub` is plain TypeScript compiled by esbuild to a CJS bundle and packaged as a Node 24 single-executable application (`dude-devtools-hub.exe`, `postject`, unsigned) with a startup self-test of `node:sqlite`, Argon2id, Ed25519 and P-256. It runs as a Windows service (WinSW 2.12.0 under the virtual account `NT SERVICE\DudeDevToolsHub`), a non-root Docker image, or a foreground `dude-devtools-hub run --data-dir <dir>`. Fastify serves HTTPS only (self-signed ECDSA P-256, loopback `127.0.0.1:47600` by default; `0.0.0.0` only in LAN or container mode) with REST under `/api/v1`, static hosting of the Hub web build with SPA fallback that never rewrites `/api/*`, and an authenticated WebSocket at `/api/v1/realtime`. Modules under `apps/hub/src/`:

| Module | Responsibility |
|---|---|
| `server/` | Fastify app, routes (hello, bootstrap, auth, sessions, devices, device auth and recovery, TLS and audit), static hosting, error mapping |
| `security/` | Headers and CSP, Host allowlist, Origin/Fetch-Metadata/CSRF by credential type, rate limits, persisted throttle, audit log, ConfirmationStore |
| `auth/` | Owner password and recovery codes, setup token, cookie and bearer sessions, device-token resolution |
| `devices/` | Pairing codes, Ed25519 keys, device tokens, the registry |
| `realtime/`, `tls/` | WebSocket protocol and presence; certificate generation, SPKI pins and dual-pin rotation |
| `db/` | Canonical SQLite open/migrations and the atomic commit repository |
| `admin/` | Local admin named pipe or Unix socket so CLI commands never open `dude-devtools.db` while the service runs |
| `service/`, `cli/` | Windows service wrapper, LAN toggle and firewall rule, doctor, purge; the hand-parsed `dude-devtools-hub` CLI |

The Hub is the only writer of `data/dude-devtools.db`. Its data directory is `%ProgramData%\DUDE-DevTools\Hub` (`service/`, `data/`, `storage/`, `backups/`, `config/`, with pre-migration copies in `data/pre-migration/`); `backups/` is the default folder for the Hub's `.dudebackup` files and for data a restore moves aside (`backups/replaced-<stamp>/`), delivered in Phase 31G.

**Packaging and install.** `DUDE-DevTools-Hub-Setup.exe` is its own elevated makensis installer with its own Apps & Features entry, installing to Program Files. The desktop installer embeds it behind an interactive, default-off page, never touches the Hub on uninstall, and updates it only by explicit choice (PD-025 amendment 2026-12-31): an interactive install over an older Hub offers "Update the Hub too", and the desktop app shows a notice when the local Hub is older than the app. Update Hub elevates the bundled `DUDE-DevTools-Hub-Setup.exe` in `/UPDATE` mode (stop, replace, start; data migrates when the service starts), offered only from a per-machine (Program Files) desktop install because a per-user install's resources are user-writable. See [Windows setup](../WINDOWS_SETUP.md#the-dude-devtools-hub-optional). Build scripts: `hub:compile`, `hub:sea`, `hub:stage`, `hub:installer`.

**Resident Device Agent.** `apps/device-agent` is a separate per-user Node process (`dude-devtools-agent.exe` SEA; Electron-as-Node in development). The desktop reaches it over `@dude-devtools/agent-pipe`: a per-user named pipe (Unix socket on Linux CI) whose name is derived from a hash of the store directory (per-user by location), length-prefixed JSON with base64 bytes, and a server-first handshake in which the Agent proves knowledge of a per-profile key before the desktop sends anything. The Agent reads the machine fingerprint itself and reopens the store from its last desktop-supplied config, so it runs with no desktop. The desktop spawns it detached; a packaged build with the default "start at sign-in" only checkpoints and detaches on quit. The sign-in start is a per-user `ONLOGON` scheduled task, falling back to the `HKCU` Run key because standard users are denied that task. A version handshake restarts an Agent that differs from the desktop. Settings > This Device shows a Background agent row (state, start at sign-in, stop/start). Store quarantine moved into the Agent because Windows cannot rename files it holds open. It holds the Ed25519 device key wrapped with CurrentUser DPAPI through the `windows-sys` helper, enrolls from a `dude-pair` string, keeps an authenticated realtime connection with heartbeats and backoff, follows staged TLS pins, detects revocation, incompatibility and untrusted TLS, and holds the owner bearer session in memory only. AI secrets stay with Electron main `safeStorage`. The Agent never executes tools; PD-010 holds.

**Desktop Hub bridge.** The renderer reaches `hub.*` Agent RPC only through sender-checked, strictly validated `dude:hub:*` IPC in Electron main (`window.dude.hub`), which scrubs credential-like fields from results and pushes status changes. Admin operations that need elevation (local Hub setup hand-off, Update Hub) use a UAC-elevated command with arguments passed through the environment, never the script text.

**Hub web host mode.** `HostKind` is `desktop | web-standalone | hub-web`. `hub-web` is chosen at build time by the `production,hub` Angular configuration (`npm run build:hub-web`: base href `/`, `index.hub.html`, the Hub's own service worker config from Phase 31E, output `dist/hub-web`); the Pages and desktop bundles do not include the API client. Settings sections declare the hosts they support instead of a desktop-only flag; Environment & Hub, Devices, Security & Sessions, Sync (from 31D/31E) and Endpoint & Exposure (31E) are available on `desktop` and `hub-web`. The `HUB_ADMIN` port has desktop (IPC), hub-web (same-origin fetch with an in-memory CSRF token) and unavailable adapters. `/hub/setup`, `/hub/sign-in` and `/hub/recover` match only on `hub-web`, behind a session guard (shell exception #12). The Hub hashes the `index.html` inline scripts into `script-src`; it never allows `'unsafe-inline'` for scripts. Tools in the Hub web run locally in the browser as on the Pages companion; from Phase 31E the Hub web also serves shared state (see below).

**Contract source.** Hub request/response schemas are TypeBox schemas under `@dude-devtools/contracts/hub` (a subpath, not re-exported from the package index). `@dude-devtools/api-client` is a portable typed client over an injected transport port that validates responses with the same schemas, and `apps/hub/src/server/api-client-parity.spec.ts` fails when a Hub route has no client method or vice versa. Protocol compatibility uses an integer `protocolVersion` and `minClientProtocol` negotiated in the REST and WebSocket hellos (PD-037).

**Not yet at 31C close.** No sync service, record endpoints, collaboration, backup, Hub-served shared state, trusted-CA or public exposure, and no remote execution. Phase 31D since added synchronization and record endpoints for desktops; Phase 31E added the shared-state Hub web, trusted certificates and the exposure model (public mode refused until 31F, which released it behind a readiness gate).

### As built in Phase 31E (Hub-served web)

Phase 31E (Milestones 663-682) made the Hub web the authenticated shared-state Angular app and private-mode access trustworthy. Decisions are [PD-050 to PD-062](../history/DECISION_LOG.md#phase-31e-implementation-decisions) with the amendments recorded there; evidence is in [Phase 31E acceptance](../delivery/PHASE31E_ACCEPTANCE.md). Security details are in [As built in Phase 31E (trust and exposure)](SECURITY_ARCHITECTURE.md#as-built-in-phase-31e-trust-and-exposure) and the data contract in [As built in Phase 31E (Hub web shared state)](DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31e-hub-web-shared-state).

**Host kinds and boot.** `HostKind` is still `desktop | web-standalone | hub-web`, chosen at build time. On `hub-web`, `main.ts` runs the Hub web boot before `bootstrapApplication`: it attaches the browser device row, pages the snapshot and installs the storage seams below, so the app starts already signed in and already seeded. Sign-in, setup and recovery therefore do a full page load on Hub web. If the Hub is unreachable at boot the app starts read-only for shared state and reloads when the Hub answers. The Pages and desktop bundles do not include the Hub web runtime or the `@dude-devtools/api-client`.

**Storage seams.** The Hub web installs a Hub kv backend (syncable `environment` keys in memory, pushed in debounced batches; local-only keys stay in browser storage) and Hub entity collections behind the existing `ENTITY_STORE` token (optimistic with rollback) for every category whose web access is on. The renderer-side seams are `core/hub-web/` (boot, kv backend, entity store, realtime client, retry, sign-out, sync adapter), `SYNC_PORT` has a browser adapter, and pure helpers (record and operation builders, the conflict helper, the origin wipe) live in `@dude-devtools/sync` and `@dude-devtools/persistence`. Tool and registry code is unchanged.

**Sandboxes on every host.** The JS and Python Playground, Template Renderer, HTML Preview and Markdown Workspace plugin sandboxes no longer use `srcdoc`. Each points a `sandbox="allow-scripts"` iframe at a static `sandbox/<kind>.html` loader page (`shared/code-sandbox/sandbox-loader.ts`, `SandboxChannel`) and posts the built document over a loader-initiated one-shot handshake (`dude-sandbox-ready`, `dude-sandbox-load`, `dude-sandbox-loaded`). The inner meta CSPs are unchanged. JSON Schema Validator uses `@cfworker/json-schema`, CBOR decodes through `cbor-x/decode-no-eval` and Protobuf Decoder has a reflection fallback, so the page needs no `'unsafe-eval'`.

**Service worker.** The hub build registers the Angular service worker with its own `ngsw-config.hub.json`: the same public asset groups as Pages, no `dataGroups`, and navigation that never covers `/api` or `/sandbox`. The offline map and cache budget scripts take a dist directory and run after `build:hub-web`. Browsers register it only once they trust the Hub certificate. The Pages and desktop outputs are unchanged. The service worker never holds private data; the one authenticated browser store is the opt-in SaveSphere IndexedDB read cache (PD-172, an amendment of PD-053 for SaveSphere only), which lives outside the service-worker cache.

**Hub modules added.** `apps/hub/src/diagnostics/` (engine and gather), `tls/` grows local CA, leaf issuer, renewal, names, import, proxy pins and the CA key protector, `devices/browsers.ts` and `server/routes/web-records.ts` serve the browser rows and `/api/v1/web` routes, static serving negotiates precompressed variants with ETags, and the Hub serves `/sandbox/*` with per-page headers. Exposure (`exposure` config block: mode, names, canonical origin; plus the trusted-proxy settings) is the single source for the Host allowlist, Origin check, certificate SANs and pairing origin.

**Packaging.** The Docker image is multi-stage and builds the hub web configuration, compiles the Hub and precompresses the web root. `hub:stage` and `hub:sea` build the web UI through `scripts/hub-web.mjs` or fail with `DUDE_SKIP_HUB_WEB=1`, so a Hub is never packaged without UI. CI `docker-smoke` asserts `/` serves the app and the API stays JSON. Share links on Hub web are private Hub links with an optional public Pages companion link; the desktop opens Hub web from the enrolled URL resolved in main.

**Not delivered in 31E.** Public (Internet) mode was configurable but refused to run; external reachability verification, ACME, dynamic-address detection, sync-time revoked-device verification for Internet exposure and the `DUDE_HUB_TEST_*` knob review were delivered by 31F (see below); backup was delivered by 31G (see below); Android is 31H-31I.

### As built in Phase 31F (Internet readiness)

Phase 31F (Milestones 683-699, decisions PD-063-PD-068) is Hub hardening and release verification, not a new surface. The Hub gained persisted flood and IP-block state (migration 0006), owner step-up and session rotation (migration 0007), the closed audit list extended with lockout, address, ACME, reachability, revoked-attempt and public-mode events, an owner alerts read model, a built-in ACME client and renewal job (`apps/hub/src/tls/acme/`), address inventory and watch (`diagnostics/addresses.ts`, `address-watch.ts`), the Windows firewall and listener audit used only by the elevated CLI (`service/firewall.ts`, `service/listeners.ts`), the reachability echo (`diagnostics/reachability.ts`), per-request revocation re-checks inside `commitCanonical`, and the pure public readiness gate (`diagnostics/readiness.ts`). Test knobs live only in the `hub:compile:test` bundle. The Device Agent gained the `hub.reachabilityEcho` call behind Settings › Endpoint & Exposure › "Test from this device". No new tool, host kind or shell change was needed. Evidence: [Phase 31F acceptance](../delivery/PHASE31F_ACCEPTANCE.md).

### As built in Phase 31G (backup, restore and transfer)

Phase 31G (Milestones 700-719, decisions [PD-069-PD-074](../history/DECISION_LOG.md#phase-31g-implementation-decisions) with the amendments recorded there) added encrypted Hub backup, offline restore and manual Hub transfer. It needed no new tool, host kind or shell change. Evidence: [Phase 31G acceptance](../delivery/PHASE31G_ACCEPTANCE.md); the controls are in [Security](SECURITY_ARCHITECTURE.md#as-built-in-phase-31g-backup-restore-and-transfer) and the data contract in [Data and synchronization](DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31g-backup-restore-and-transfer).

- **New package.** `@dude-devtools/hub-backup` (`packages/hub-backup`) is the portable `.dudebackup` format: no Node built-ins, with the KDF, random source and clock injected (the Hub supplies Node's Argon2id). It is a consumer of `@noble/ciphers` and is part of `check:portable`; the Hub and collab-relay Dockerfiles copy its manifest.
- **Hub modules.** `apps/hub/src/backup/` holds the scrubbed `VACUUM INTO` snapshot, `createBackupFile` (verified atomic write through `.part`), retention, the DPAPI-protected scheduled-backup derived key, the scheduler, the offline restore library (`restore.ts`) and the state that feeds the status route; `src/admin/backup-methods.ts` exposes `backup.create.preview|apply`, `list`, `verify`, `schedule.set|off|status` and `backup.reactivate.preview|apply` over the admin pipe; `src/service/backup.ts` and `restore.ts` are the elevated CLI (`dude-devtools-hub backup create|list|verify|schedule|restore|reactivate`, `create --for-transfer`) and `src/cli/passphrase.ts` the no-echo passphrase input. `src/hub/authority.ts` owns `authority_epoch` and `authority_state` in `meta` (default 1 and active, no migration; reported as optional fields in `hello`, the device token response, the realtime welcome and sync responses, so there is no protocol bump). `src/security/transfer-fence.ts` is the first `onRequest` hook. Hub migration 0008 adds `devices.needs_re_pair` and `pairing_codes.reattach_device_id`; `GET /api/v1/backup/status` (owner, read-only) is the read model for the UI. The new routes and the `reattachDeviceId` pairing field have contracts in `@dude-devtools/contracts/hub` and typed `@dude-devtools/api-client` methods (`isHubTransferredError`).
- **Device flow.** The Device Agent checks the Hub's `hello` at the start of every connect (and in refresh, token, welcome and revoke confirmation) with the pure `authority-check.ts`: a transferred Hub, a different instance id or a lower epoch yields the connection state `authority-changed` and the sync phase `needs-reconcile`, before any push or pull. The persisted `sync_reconcile_required` flag (cursor-ahead, epoch-lower, history-regressed) blocks sync the same way, and the rebase in `sync/rebase.ts` refuses to delete or move the cursor when an acknowledged local entity is newer than the snapshot. The agent RPC `hub.reconnect` (`{pairingString, acknowledged: true}`; `reconnectDevice` in `hub/enroll.ts`) replaces the enrollment and resets only sync bookkeeping, then the existing first-sync preview decides. It is reachable through the desktop hub bridge, preload, `DesktopHubBridge` and the Hub admin port. Recovery snapshots are taken once per changed authority (prefixes `authority-changed`, `sync-reconcile`, `rebase`, `reconnect`).
- **UI surfaces.** Settings › Backup & Transfer (`shell/settings/sections/backup/`) is a view-only section on desktop and Hub web: authority state, last backup, schedule, the default folder with its same-machine disclosure, devices needing re-pair, copyable elevated commands and the unrecoverable-passphrase warning. Settings › Devices shows a "Needs re-pair" badge with "Create re-pair code"; Settings › Environment & Hub has the reconnect panel (collapsed under "The Hub moved to a new address?" when the connection is down). Hub web boot gates on the Hub's authority (`core/hub-web/hub-web-authority.ts`, `shell/hub/hub-authority-notice.ts`) and locks on 503 `hub-transferred` or realtime close 4004. Every UI is view-only for backup and exposure actions: they stay elevated admin-pipe commands.
- **Verification.** `e2e/hub/50-backup-transfer.spec.ts`, `e2e/sync/20-restore-reconnect.spec.ts` and `npm run measure:backup` (see the acceptance document).

### DUDE Core / Shared Logic Refactor

The highest-return prerequisite remains extracting framework-independent logic.

Current concepts such as:

```text
apps/web/src/app/tools
apps/web/src/app/core
apps/web/src/app/shared
apps/web/src/shared-logic
```

should evolve toward reusable packages.

Suggested structure:

| Path | Purpose |
|---|---|
| `apps/web/` | Angular browser application |
| `apps/desktop/` | Electron desktop composition |
| `apps/mobile/` | React Native application |
| `apps/hub/` | Authoritative self-hosted service |
| `packages/domain/` | Domain models |
| `packages/tool-engine/` | Framework-neutral tool engines |
| `packages/tool-registry/` | Portable metadata |
| `packages/contracts/` | API and protocol contracts |
| `packages/validation/` | Shared validation |
| `packages/crypto/` | Runtime-compatible cryptographic interfaces/helpers |
| `packages/sync/` | Sync models and client logic |
| `packages/api-client/` | Typed Hub client |
| `packages/shared-types/` | Shared foundational types |
| `native/windows-sys/` | Native Windows helper |
| `infrastructure/packaging/` | Installer/service/mobile packaging |
| `infrastructure/networking/` | Exposure and endpoint configuration |
| `infrastructure/database/` | Database infrastructure and migration tooling |
| `infrastructure/deployment/` | Deployment support |
| `tests/` | Cross-package and integration verification |

npm or pnpm workspaces are appropriate.

The governing rule remains:

> **A tool's transformation logic must not know Angular exists.**

Instead of:

```ts
@Component(...)
export class JsonFormatterComponent {
    formatJson() {
        ...
    }
}
```

prefer:

```ts
export function formatJson(
    input: string,
    options: JsonOptions
): JsonResult
```

Then reuse from:

```text
Angular Desktop
Angular Web
React Native
Node/CLI
Tests
Future integrations
```

### Service and adapter boundaries

Use a single maintainable Hub application with clear internal modules initially; the list of Hub services is a responsibility decomposition, not a requirement to deploy independent microservices. The Hub framework/runtime and packaging are delivered in 31C: Fastify with REST `/api/v1` ([PD-023](../history/DECISION_LOG.md#phase-31c-implementation-decisions)), a Node single-executable application with a Windows service, Docker and foreground modes ([PD-024](../history/DECISION_LOG.md#phase-31c-implementation-decisions)).

Hub modules access canonical state through repository interfaces; clients never mount/open the Hub database. Device repositories manage local persistence; platform adapters own OS/browser/mobile-specific facilities. The local Device Agent starts as the formal boundary around existing Electron/native services; a separately resident Agent process is not automatically required merely because the Hub must be a background service. The Agent process/lifecycle model is delivered in 31C ([PD-026](../history/DECISION_LOG.md#phase-31c-implementation-decisions)): a resident per-user process, preserving local IPC validation and confirmation semantics.

Keep co-located Hub and Agent responsibilities distinct. A Hub service account must not inherit unrestricted native desktop control; local user-vault access, elevated actions and interactive confirmations belong to their explicit device/runtime boundaries. Future remote jobs require a separate reviewed protocol.

Migrate packages incrementally, maintaining buildable desktop and standalone web artifacts at every stage. Keep stable tool IDs/routes, manifests, adapters, native helpers and published vectors. Do not combine package extraction with gratuitous tool rewrites. Reuse shipped collaboration engine code behind an adapter when appropriate; do not claim its existing ephemeral room model already supplies authenticated durable Hub collaboration.

## Suggested Tool Definition Pattern

A tool owns canonical metadata in `packages/tool-registry/src/tools/<id>/<id>.manifest.ts`, portable engines in their package owner, and literal lazy bindings beside the Angular component. Generation joins these owners without manual core/shell registration.

Conceptual example:

```ts
export const manifest: ToolMetadata = {
  id: 'json',
  title: 'JSON Formatter',
  description: 'Validate, format, and minify JSON.',
  category: 'data',
  keywords: ['json', 'format', 'validate', 'pretty', 'minify'],
  route: '/tools/json',
  persistence: {
    input: 'none',
    preferences: 'local'
  },
  execution: {
    worker: 'optional'
  },
  network: {
    required: false
  },
  io: {
    accepts: ['text', 'json'],
    produces: ['text', 'json', 'file']
  },
  capabilities: [], // No native/optional-runtime requirement for this example.
  status: 'stable'
};
```

The shell, routes, ToolShell, search, command palette, platform-capability indicators, generated documentation, pipeline/workspace adapters, privacy/network disclosures, and confidence badges should consume this canonical metadata rather than importing tool-specific behavior or repeating titles/status fields at call sites.

Phase 22 adds structural validation and distributed manifests. Phase 23 expands the status model from the historical `stable | experimental` distinction to include a carefully-defined `verified` tier without implying external certification.

### Shared Contracts

Common TypeScript contracts should include:

```text
Workspace
Project
Pipeline
ToolDefinition
ToolCapability
UserSettings
SettingDefinition
Device
DeviceCapability
SyncOperation
SyncConflict
HistoryEntry
ConnectionDefinition
```

The shared contracts package should be consumed by:

- Hub;
- desktop client;
- device agent;
- web client;
- mobile client;
- tests.

### Contract versioning and compatibility

Version shared entity schemas, sync envelopes and API/protocol compatibility. The Hub, desktop, mobile and web may update at different times. Define a supported version window and migration policy before the first distributed release; incompatible clients receive an actionable upgrade/recovery state without corrupting records or losing outboxes.

Published shared contracts describe data, not broad native function handles. Native IPC contracts, Hub APIs and future remote-job messages have separate validators and authorization boundaries even if they reuse common types. Generate/document types from a canonical contract source rather than duplicating wire models per client.

## Shared Services

### Tool Registry Service

Responsibilities:

- expose tool definitions;
- category grouping;
- keyword search;
- route lookup;
- stable IDs;
- duplicate validation in development.

### Persistence Service

Responsibilities:

- namespace data by tool;
- support session/local/nonpersistent policy;
- explicit handling of sensitive values;
- serialize preferences;
- clear tool state;
- clear all local DUDE state with explicit scope; a local reset must not imply deleting canonical Hub state or all registered-device state.

As built in Phase 31B, `PersistenceService` keeps its synchronous signals but resolves each key's data scope on write and, on desktop, persists through the device key/value backend into the Device State Store (web: browser storage). Entity collections (favorites, pipelines, user scripts, projects, workspace templates) are reached through an `ENTITY_STORE` repository abstraction with optimistic update and rollback. See [Data and synchronization](DATA_SYNC_ARCHITECTURE.md#device-state-store).

### Worker Service

Responsibilities:

- start work;
- cancel work;
- normalize error handling;
- terminate failed jobs;
- expose busy state.

### Connectivity Service

Responsibilities:

- current online/offline signal;
- in the target, distinguish Internet connectivity, Hub reachability, authenticated session state, sync progress and local/native capability availability;
- tool-level network status;
- compact offline UI support.

### Search Service

Responsibilities:

- title matching;
- keyword matching;
- category matching;
- ranking exact/prefix matches ahead of loose matches.

Do not overbuild search.

A straightforward in-memory search is sufficient.

### Platform Service

Added in [Phase 8](../history/DELIVERY_HISTORY.md#phase-8) Stage 1 as the seam every desktop-only stage conditions on. Responsibilities:

- detect the Electron desktop shell via the flag `apps/desktop/preload.ts` injects through `contextBridge` — never `navigator.userAgent` sniffing;
- expose the result as a readonly `isDesktop` signal, same shape as the Connectivity Service's `online` signal;
- stay tool-agnostic — a boolean primitive the shell or any tool can read, never a place for desktop-feature logic itself.

**✅ Extended in Phase 25** (Milestone 448, crash/restart recovery): gained a second static, preload-computed flag, `wasRestoredAfterCrash` — true only for the one launch immediately following an unclean exit — read once at construction the same way `isDesktop` already is.

### Metadata / Manifest Validation

Phase 22 adds build/CI validation for unique IDs/routes, valid categories, I/O declarations, persistence compatibility, pipeline/workspace adapters, lazy-loader existence, confidence/status values, platform availability, capability declarations, and documentation metadata.

**✅ Updated in Phase 26 (Milestone 482):** the conformance harness validates the closed `capabilities` platform/runtime vocabulary against actual native-service imports and runtime references. `desktopCapabilities` was removed.

### Capability / Permission Service

**✅ Platform capability catalog shipped (Milestone 482):** tool manifests declare native features and optional runtimes through a closed vocabulary; registry helpers, generated docs, badges, offline readiness, and pipeline gating consume it. This describes availability, not permission to execute an action. A broader permission service for future native, remote, plugin, and automation operations remains roadmap work; user intent and destructive-action confirmation still gate execution.

**Planned pipeline extension (Phase 32 item 33, not shipped).** Today a pipeline is a sequence in which each step receives the previous step's single output, takes no per-step parameters and runs shared-core logic only. [Phase 32 item 33](../delivery/ROADMAP.md#phase-32) plans a bounded addition: a desktop-only request step declared through the capability catalog, named values kept for the rest of a run, terminal branch steps that read a named value and feed no other step, step parameters, secret parameters resolved from secure storage at run time, and a run confirmation that names each target. When a step does not accept a named value's type, the runner passes a canonical serialization between `json` and `text`; any other mismatch stays a pre-flight error. Branching beyond that, conditions, loops, retries, parallel execution and sub-pipelines remain [Phase 55](../delivery/ROADMAP.md#phase-55). The parity consequences are in [Planned pipeline parity exception](../delivery/QUALITY_AND_RELEASE.md#planned-pipeline-parity-exception-phase-32-item-33).

### Local Usage / Recents Service

**✅ Shipped in Phase 24** (Milestones 407–419): `core/usage/UsageService` (frequency + recents), `core/favorites/FavoritesService` (tools + pipelines), `core/suggestions/` (related-tool + pipeline suggestions), and `core/recents/UnifiedRecentsService` (a derived, read-only merge — never a fifth recording mechanism). All private-by-construction: no analytics, no remote telemetry, mechanically audited in Milestone 420.

### Desktop Native-Service Boundary

Electron preload/main-process services expose narrowly-scoped native primitives. Tool code should not gain broad Node/native access simply because it runs in the desktop product. The permission/capability surface should remain inspectable and testable.

**Upheld through Phase 25**: every new preload/IPC surface that phase added (deep-link forwarding, the registry-driven native-menu snapshot, Quick Launcher hotkey/geometry control, the `dude:open:reopen`/`dude:open:enqueuePath` handlers, the crash-detection flag) stays a narrowly-scoped primitive validated on the main-process side, never a broad capability handed to the renderer wholesale.

### New shared service responsibilities — planned

| Service boundary | Responsibilities |
|---|---|
| Scoped settings/repositories | Scope and sensitivity enforcement, versioned storage, explicit per-device bindings |
| Environment/identity client | Hub endpoint, enrollment, authenticated sessions, recovery/revocation state |
| Sync client | Durable outbox, cursor catch-up, idempotent retries, conflicts and privacy filters |
| Hub canonical repository | Sole normal writer, transactions, migrations, change feed and backup consistency |
| Hub device registry | Device identity, capabilities, last-seen state and revocation |
| Realtime transport | Authenticated notifications/presence; no substitution for durable sync |
| Backup/transfer service | Encrypted export/restore, integrity, compatibility and single-authority transfer |
| Mobile platform adapters | Secure credentials, local store, file/clipboard/share/camera and optional radio capabilities |

These services extend the shipped abstractions; none implies generic public RPC into Electron or automatically synchronizing existing local recents/history.

## Performance Strategy

Performance work should remain pragmatic, but desktop scale, hundreds of tools, large runtimes, and PWA cache growth now justify explicit budgets.

### Required

- route-level lazy loading;
- reusable worker abstraction;
- avoid loading heavy tool libraries before the tool is visited;
- avoid re-rendering the entire shell during tool-local state changes where practical;
- keep navigation responsive;
- measure cold/warm desktop startup where native services are involved;
- stream or lazily inspect large files/directories where practical instead of eagerly buffering by default;
- keep optional runtimes (WASM, Pyodide, local models, language services, etc.) out of the critical startup path;
- map built tool chunks and runtimes to offline readiness, and let users pre-cache them with a size preview.
