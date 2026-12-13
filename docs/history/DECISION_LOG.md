# DUDE Product Decision Log

This document preserves the original interview, scope evolution, commercial context and complete source reconciliation. Historical or superseded decisions do not override active specifications.

Read [the master PRD](../DUDE_PRD.md) first. Product direction and invariants live there; this document owns provenance only and does not override active requirements.

Related: [DUDE — Product Requirements](../DUDE_PRD.md) · [DUDE Delivery History](DELIVERY_HISTORY.md) · [DUDE Roadmap](../delivery/ROADMAP.md).

## Contents

- [Decision Index](#decision-index)
- [Interview Questions and Answers](#interview-questions-and-answers)
- [V1 Scope in One Sentence (Delivered)](#v1-scope-in-one-sentence-delivered)
- [Scope Evolution Record](#scope-evolution-record)
- [Commercialization Context](#commercialization-context)
- [Reconciliation Decisions and Requirement Traceability](#reconciliation-decisions-and-requirement-traceability)
- [Original Consolidated PRD Header](#original-consolidated-prd-header)

## Decision Index

| ID | Decision | Current authority / provenance |
|---|---|---|
| PD-001 | Angular selected for the shared desktop/web UI | [Interview decisions](#interview-questions-and-answers) |
| PD-002 | Local-first execution and selective persistence | [Local First](../DUDE_PRD.md#local-first) / [Persistence Policy](../architecture/DATA_SYNC_ARCHITECTURE.md#persistence-policy) |
| PD-003 | Desktop becomes the canonical privileged workbench | [Desktop and Web Positioning](../DUDE_PRD.md#desktop-is-canonical-web-preserves-zero-install-reach) |
| PD-004 | Self-hosted user-owned Hub; no mandatory vendor runtime | [Self-hosted by Default](../DUDE_PRD.md#self-hosted-by-default) |
| PD-005 | Exactly one authoritative Hub for synchronized state | [Architectural Invariants](../DUDE_PRD.md#architectural-invariants) |
| PD-006 | Standalone operation remains supported | [Standalone Operation and Enrollment](../DUDE_PRD.md#standalone-operation-and-environment-enrollment) |
| PD-007 | GitHub Pages/PWA retained alongside Hub web | [Two Web Modes](../architecture/SYSTEM_ARCHITECTURE.md#routing-and-isolation-across-the-two-web-modes) |
| PD-008 | React Native Android shares portable core, separate UI | [React Native Mobile Application](../product/PRODUCT_SPEC.md#react-native-mobile-application) |
| PD-009 | No DUDE-operated hosted SaaS under current boundaries | [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries) |
| PD-010 | Registration/sync do not authorize remote native jobs | [Future Remote Execution](../architecture/SECURITY_ARCHITECTURE.md#future-remote-execution) |
| PD-011 | Initial SQLite authority, separate device replicas | [Canonical Hub Database](../architecture/DATA_SYNC_ARCHITECTURE.md#canonical-hub-database) |
| PD-012 | Backup/transfer precedes the Android-inclusive gate | [Phase 31G](../delivery/ROADMAP.md#phase-31g) / [Phase 31I](../delivery/ROADMAP.md#phase-31i) |
| PD-013 | `node:sqlite` is the Device State Store engine | [Phase 31B decisions](#phase-31b-implementation-decisions) |
| PD-014 | Utility-process state service; Electron main is the only broker (lifecycle superseded by PD-026) | [Phase 31B decisions](#phase-31b-implementation-decisions) / [System Architecture](../architecture/SYSTEM_ARCHITECTURE.md#device-state-store-service-vs-device-agent) |
| PD-015 | Renderer origin is the privileged `dude-app://app/` scheme | [Phase 31B decisions](#phase-31b-implementation-decisions) |
| PD-016 | Collaboration transport unchanged (pinned `wss://` fallback not needed) | [Phase 31B decisions](#phase-31b-implementation-decisions) |
| PD-017 | Always-on coalesced standalone outbox with an explicit journaled list | [Phase 31B decisions](#phase-31b-implementation-decisions) / [Device State Store](../architecture/DATA_SYNC_ARCHITECTURE.md#device-state-store) |
| PD-018 | Tool `local` preferences default to environment scope | [Phase 31B decisions](#phase-31b-implementation-decisions) / [Settings scope](../architecture/DATA_SYNC_ARCHITECTURE.md#settings-must-be-scope-aware) |
| PD-019 | Usage/insights and Home layout are environment-scoped | [Phase 31B decisions](#phase-31b-implementation-decisions) |
| PD-020 | LLM chat over sender-checked IPC | [Phase 31B decisions](#phase-31b-implementation-decisions) / [Security boundaries](../architecture/SECURITY_ARCHITECTURE.md#renderer-origin-and-device-store-boundary-phase-31b) |
| PD-021 | Best-effort one-shot import; legacy-compat code removed | [Phase 31B decisions](#phase-31b-implementation-decisions) |
| PD-022 | Two separate two-step resets; display name never the hostname | [Phase 31B decisions](#phase-31b-implementation-decisions) |
| PD-023 | Hub runtime: Fastify, REST `/api/v1`, TypeBox contracts | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-024 | Hub packaging: Node SEA, Windows service (WinSW), Docker and foreground modes | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-025 | Hub install, update and uninstall independent of the desktop client; appx dropped | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-026 | State service becomes the resident per-user Device Agent (supersedes PD-014 lifecycle) | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-027 | One owner: Argon2id password plus single-use recovery codes | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-028 | Owner bootstrap by one-time setup token and ACL'd hand-off | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-029 | Owner recovery: codes, elevated reset, recovery-trusted device (client-side gate) | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-030 | Cookie sessions for browsers; device-bound bearer session for the Agent | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-031 | Ed25519 device credential and pairing-code enrollment | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-032 | Pinned self-signed HTTPS, loopback default, explicit LAN mode, `tls rotate` | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-033 | Security baseline from the first endpoint | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-034 | Minimal authenticated WebSocket realtime foundation | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-035 | Hub web: `hub` build, `hub-web` host kind, Settings sections, shell exception #12 | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-036 | Hub-minted environment identity; canonical SQLite skeleton; `@dude/sqlite-store` | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-037 | Single release train with negotiated protocol versions | [Phase 31C decisions](#phase-31c-implementation-decisions) |
| PD-038 | Nine sync categories with per-category consent | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-039 | REST push/changes/snapshot, WebSocket nudge, protocol v2 | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-040 | Hub revision/conflict enforcement per entity policy | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-041 | Device 3-way field merge and permanent conflict inbox | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-042 | Per-device usage summed on read | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-043 | First-sync preview (Merge / Use Hub / Keep local) | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-044 | Retention, compaction and snapshot rebase without resurrection | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-045 | Revoked or unenrolled devices freeze and keep data | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-046 | Clear data on an enrolled device; Hub delete is a separate two-step; Reset = unenroll | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-047 | Quarantine of rejected operations | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-048 | Live apply, Settings › Sync section and shell sync indicator | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-049 | Hub admin per-device sync statistics | [Phase 31D decisions](#phase-31d-implementation-decisions) |
| PD-050 | Browsers are owner sessions plus a key-less browser device row | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-051 | Owner-session web record routes and per-category web access | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-052 | Browser three-way merge with an inline conflict dialog; no browser outbox | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-053 | Hub web caches public assets only; shared writes are online-only; sign-out wipes the origin (amended for SaveSphere only: read cache, PD-172; capture queue, PD-187) | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-054 | Owner sockets receive the sync nudge; full-parity Sync UI on Hub web | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-055 | Sandboxed tools load static sandbox pages by `src` on every host | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-056 | Hub web CSP relaxations without `'unsafe-eval'` | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-057 | Private and public exposure modes; public refused until 31F | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-058 | Certificate sources: names, built-in local CA (default), import, reverse proxy | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-059 | Leaf-SPKI pinning kept; pin-only verifier at `secureConnect` | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-060 | One endpoint diagnostics engine; exposure changes stay elevated | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-061 | Per-principal rate limits and trusted-proxy client addresses | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-062 | Hub web packaging, share links and the desktop link | [Phase 31E decisions](#phase-31e-implementation-decisions) |
| PD-063 | Public certificates come from built-in ACME, import or a reverse proxy | [Phase 31F decisions](#phase-31f-implementation-decisions) |
| PD-064 | Dynamic addresses are detected and explained, never updated by the Hub | [Phase 31F decisions](#phase-31f-implementation-decisions) |
| PD-065 | External reachability is verified by an off-LAN enrolled client | [Phase 31F decisions](#phase-31f-implementation-decisions) |
| PD-066 | Public mode is released behind an elevated readiness gate; no second factor ships | [Phase 31F decisions](#phase-31f-implementation-decisions) |
| PD-067 | Internet hardening: session rotation, step-up, persisted flood state, alerts and audit completeness | [Phase 31F decisions](#phase-31f-implementation-decisions) |
| PD-068 | Firewall: validated rule for public mode, no UPnP; test knobs compiled out of releases | [Phase 31F decisions](#phase-31f-implementation-decisions) |

PD-001 to PD-012 index existing decisions without inventing new decisions or dates. PD-013 to PD-022 are implementation decisions taken during Phase 31B and dated in [their own section](#phase-31b-implementation-decisions). PD-023 to PD-037 are Phase 31C decisions recorded before implementation in [their own section](#phase-31c-implementation-decisions); PD-026 supersedes the lifecycle question left open in PD-014. PD-038 to PD-049 are Phase 31D decisions in [their own section](#phase-31d-implementation-decisions), implemented across Milestones 649–661 and closed by 662. PD-050 to PD-062 are Phase 31E decisions recorded before implementation in [their own section](#phase-31e-implementation-decisions); PD-050 amends PD-030, PD-054 amends PD-034, and PD-057/PD-058 amend PD-032. PD-063 to PD-068 are Phase 31F decisions in [their own section](#phase-31f-implementation-decisions); PD-066 amends PD-057 and PD-068 amends PD-049. Detailed dated evidence and the full reconciliation table follow.

The reconciliation record below describes the 2026-10-01 consolidation of the baseline and amendment. References to “this master document” in that record describe the consolidated source. The current authority order is now defined by [the master PRD](../DUDE_PRD.md#authority-order).

## Interview Questions and Answers

This appendix captures the requirements interview that determined the original weekend PRD, condensed to a decision log.

| # | Topic | Decision |
|---|---|---|
| Q1 | Primary goal | Hybrid — genuinely useful personally, structured and polished enough to share. |
| Q2 | Hard scope constraint | Build the framework first; tool count is secondary. |
| Q3 | Frontend stack | Angular — strong conventions, TypeScript, DI, routing, structured organization. |
| Q4 | Architecture strictness | Moderately structured — shared conventions/metadata contracts, but tools may diverge where UX requires it. |
| Q5 | Privacy/runtime model | Local-first by default, with optional public API integrations later that degrade gracefully offline. |
| Q6 | Definition of done | A polished, deployable foundation with a limited number of good tools. |
| Q7 | Primary UX success metric | Balanced — prioritize speed and consistency, add keyboard acceleration where valuable. |
| Q8 | Persistence | Per-tool choice, with selective persistence as the default (safe preferences persist, sensitive payloads don't). |
| Q9 | Mandatory edge cases | Failure isolation, offline behavior, and GitHub Pages routing/deployment reliability are mandatory; large and sensitive inputs must be allowed, not rejected by policy. |
| Q10 | Initial tool-set strategy | A framework-showcase set exercising different patterns, with the broader set organized into a roadmap. |
| Q11 | Navigation | Hybrid — deck + sidebar + global search/command palette + dedicated routes, no IDE-style persistent tabs. **Amended 2026-09-21:** narrowed, not reversed — multi-tool tabs and resizable workbench panels shipped in Phase 21; the boundary is "a multi-tool workbench, not a source-code IDE." A Monaco-style full IDE remains explicitly out of scope ([Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries)). **Current standing boundary:** later editor/LSP/terminal surfaces may exist (Phases 77–80), but DUDE must not become a conventional VS Code clone or editor-first IDE ([Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries)). |
| Q12 | Visual style | Minimal developer console, dark-only, super dense. **Amended 2026-09-18:** dark-only stays fixed, but the theme became explicitly bright and colorful rather than muted/monochrome — bold, saturated accent colors used functionally (categories, status, active state) against a dark base. "Minimal ornamentation" applies to shapes/effects, not color intensity. See [Appearance System](../product/UX_SPEC.md#appearance-system) for the current, authoritative visual spec. **Resolved 2026-09-29 (Phase 30K, Milestones 577–585):** DUDE is no longer dark-only. Dark stays the default and the bright, colorful, dense identity is unchanged, while Light/System themes, high contrast, accent and category palettes, color-blind-safe status colors, density presets, UI and data font preferences, and reduced motion are controlled first-party options ([Theme](../product/UX_SPEC.md#theme), [Color System](../product/UX_SPEC.md#color-system), [Accessibility](../product/UX_SPEC.md#accessibility)). Customization means composing first-party, pre-validated options per axis. Free color pickers, a user token editor, arbitrary user themes, per-tool themes, and bundled web fonts remain out of scope. |
| Q13 | Dependency strategy | Library-forward — prefer mature libraries where they accelerate reliable delivery. |
| Q14 | Offline/PWA depth | Installable PWA with offline shell and local tools; network-dependent tools explicitly expose connectivity requirements. |
| Q15 | Testing/accessibility quality bar | Ship first — test architecture-critical pieces and obvious regressions, not exhaustive coverage. |
| Q16 | API-backed tool credential policy | User-supplied API keys only; never bundle private keys; session-only by default with explicit opt-in persistence. |
| Q17 | GitHub Pages routing | Clean bookmarkable routes with a `404.html` SPA fallback, not hash routing. |
| Q18 | Browser/device target | Original V1 target: desktop Chromium web/PWA. **Current product hierarchy:** Windows desktop Electron is canonical; desktop Chromium/GitHub Pages is the secondary zero-install companion; cross-platform desktop and broader web parity are future roadmap work. |
| Q19 | Computational isolation | A shared worker execution layer tools can opt into, with cancellation/termination support. |
| Q20 | Executable tools | Deferred for the weekend; sandboxing allowed later. (Later shipped — see [Phase 6](DELIVERY_HISTORY.md#phase-6).) |
| Q21 | Measurable framework success criteria | Extension speed and deployment reliability as hard pass/fail; performance/isolation and architecture clarity as strong targets. |

## V1 Scope in One Sentence (Delivered)

> Ship a dark-only but highly colorful, dense, desktop-Chromium Angular PWA on GitHub Pages with a reusable tool registry, clean routes, command/search navigation, per-tool persistence, worker-based failure isolation, offline support, documentation, and exactly enough varied utilities to prove the framework—then stop.

This was the goal for V1 specifically, not a permanent stopping point — the “then stop” reflected the original weekend scope gate. Its “dark-only” is likewise V1 history: Phase 30K later added first-party appearance options with Dark as the default ([Theme](../product/UX_SPEC.md#theme)). It also preserves the historical fact that V1 was defined around the Chromium/GitHub Pages PWA before the desktop track existed. With V1 and Phases 1–21 delivered, the current product hierarchy is desktop-canonical/web-companion and work continues per the [Roadmap Direction](../delivery/ROADMAP.md#roadmap-direction) roadmap (see [Delivered Baseline through Phase 31](DELIVERY_HISTORY.md#delivered-baseline-through-phase-31)).

## Scope Evolution Record

This appendix records how the original weekend-era exclusions evolved into the durable boundaries in [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries)–[Historical Exclusions Now Treated as Roadmap Territory](../product/PRODUCT_SPEC.md#historical-exclusions-now-treated-as-roadmap-territory). It is historical context only; all phase references below use the **current roadmap numbering** so the appendix cannot conflict with the authoritative roadmap.

### Weekend-era exclusions

The original scope intentionally excluded:

- user accounts;
- cloud synchronization;
- a DUDE-operated cloud backend;
- a DUDE-operated always-on product database;
- telemetry/analytics platforms;
- collaborative editing;
- a DUDE-operated hosted snippet service;
- extension marketplaces and remotely installed plugins;
- third-party authentication;
- multi-device preferences;
- mobile-first layout;
- Firefox/Safari-specific optimization;
- a Monaco-style full IDE workspace;
- cloud-hosted API proxies;
- cloud-hosted secret storage;
- elaborate onboarding/tutorial tours;
- social sharing;
- SEO-heavy content pages;
- a public API documentation portal;
- design-system extraction/component package publishing;
- broad accessibility certification;
- exhaustive cross-browser/E2E/unit-test coverage;
- a dedicated bundle-size optimization project;
- localization/i18n.

Those exclusions were useful for protecting the weekend MVP, but many were later reclassified as shipped capabilities, distant roadmap items, or conditional concepts rather than permanent prohibitions.

### Desktop and native-capability decision — 2026-09-20

Native desktop packaging was opened because useful capabilities such as raw networking, arbitrary/background filesystem access, processes, OS integration, local servers, secure OS-backed credentials, and live database/container access cannot be reproduced faithfully by a browser tab.

The decision allowed:

- the shipped Electron application in Phase 8;
- a local bundled backend where a native capability genuinely requires one;
- OS-backed `secure-local` storage;
- native filesystem/process/network/OS integration;
- LAN services and user-operated/self-hosted infrastructure.

The current boundary is stricter and clearer than the early carve-out language: **DUDE Desktop is canonical; DUDE Web is the browser-safe companion; no DUDE-operated hosted cloud is authorized while [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries) stands.**

### Collaboration decision — 2026-09-20

Phase 8 Stages 6–7 shipped real-time Markdown collaboration through:

- a same-machine/LAN collaboration server; and
- a user-operated BYO relay for cross-network sessions.

The relay is not a DUDE-operated service. Broader accountless collaboration is tracked in Phase 53. A DUDE-hosted collaboration service remains blocked by [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries) unless the product owner explicitly changes that boundary.

### Broader scope reopening — 2026-09-21 onward

The following capabilities moved from blanket exclusion into explicit shipped/current roadmap scope:

- **multi-tool tabs, panels, Saved Sessions, scripted workflow steps, and local history** — shipped in Phase 21;
- **multi-window OS workflows** — Phase 35;
- **self-hosted/BYO snippet sharing** — Phase 32;
- **local secrets vault** — Phase 35, with deeper secrets work in Phase 51;
- **VS Code integration** — Phase 37;
- **browser extension** — Phase 38;
- **light mode/theme customization/accessibility appearance controls** — shipped in Phase 30K (Milestones 577–585);
- **macOS/Linux desktop support** — Phase 39;
- **mobile companion** — originally Phase 91; the initial React Native Android release now moves to Phases 31H–31I, with advanced mobile/iOS retained at Phase 91;
- **Firefox/Safari parity and broader web compatibility** — Phase 92;
- **local plugin SDK / signed extension ecosystem** — Phases 56–57;
- **public SDK/documentation/component surfaces** — Phases 97–98;
- **localization/i18n and accessibility maturity** — Phase 94.

These roadmap entries do not erase the standing boundaries in [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries). In particular, editor/LSP/terminal/project work remains subordinate to the developer-workbench identity, and hosted-account/cloud concepts in the distant horizon remain conditional while the no-DUDE-hosted-cloud boundary stands.

### Phase 31B implementation decisions

These decisions were made while delivering Phase 31B (Milestones 616–627, recorded 2026-10-02). Each is current unless a later decision supersedes it. Evidence is in the [Phase 31B acceptance record](../delivery/PHASE31B_ACCEPTANCE.md).

**PD-013 — `node:sqlite` is the Device State Store engine.** *Context:* the store needs transactional, crash-safe local SQL without a native build step. *Decision:* use Node's built-in `node:sqlite` (`DatabaseSync`), verified in the shipped Electron/Node (SQLite 3.53.4) in WAL mode with `synchronous=FULL`. *Why not an addon:* a native module (for example `better-sqlite3`) adds a per-Electron-ABI rebuild and packaging burden for a capability the runtime already ships. *Consequence:* a Node runtime without `node:sqlite` cannot host the store; the web and later mobile builds use other adapters behind the same repository ports.

**PD-014 — A utility-process state service, with Electron main as the only broker.** *Decision:* the database is owned by an Electron `utilityProcess` (`apps/device-agent`), supervised by main with 0.5/2/8 s backoff and a degraded in-memory mode after more than three crashes in two minutes. Main forks it and posts a private `MessagePort` to the child only; renderer calls go renderer, preload, main (sender-checked and validated), then the child. *Why:* a crash or long query cannot freeze main or the renderer, and the renderer never holds a database handle or port. *Naming:* the docs call it the *state service* because "Device Agent" already names the privileged execution boundary; the two are distinct (see [System Architecture](../architecture/SYSTEM_ARCHITECTURE.md#device-state-store-service-vs-device-agent)). The privileged Device Agent's own lifecycle stayed open for 31C. *Superseded by PD-026:* the process is now the resident per-user Device Agent; the closed RPC and the renderer-never-holds-a-handle rule remain.

**PD-015 — The renderer origin is the privileged scheme `dude-app://app/`.** *Context:* the loopback static server listened on port 0, so each production launch had a new origin and the renderer lost localStorage/IndexedDB on every restart. *Decision:* serve the build in-process through a privileged custom scheme (standard, secure, fetch, CORS, stream, code cache; never `bypassCSP` or service-worker permission), with the navigation guard comparing protocol and host explicitly because the origin of a custom scheme is `'null'`. *Consequence:* a fixed origin and no listening socket. *Limit:* data written at earlier random-port origins is unrecoverable (PD-021).

**PD-016 — The collaboration transport is unchanged.** *Context:* the plan allowed that `ws://` might be blocked from a custom-scheme origin and reserved a per-session self-signed `wss://` with a pinned certificate fingerprint as a fallback. *Evidence:* a spike showed `ws://` to loopback and LAN peers, secure-context APIs, WebCrypto, storage and the sandbox CSP host-source all work from `dude-app://app/`. *Decision:* keep the existing session-code-protected `ws://` collaboration server; the pinned-`wss://` fallback is **not needed and was not built**. Revisit only if a future Chromium/Electron change blocks it.

**PD-017 — The standalone outbox is always on, coalesced and limited to an explicit journaled list.** *Decision:* every journaled change writes its record and one outbox op in the same transaction, coalesced per entity (latest upsert wins, an unsent upsert then a delete leaves no op, a delete then an upsert becomes an upsert), bounded with visible backpressure instead of dropped edits, status `unsent-standalone`. Only favorites, pipelines, user scripts, projects, workspace templates, appearance, reopen-on-restart, home layout (with notes) and usage/insights journal; the store, not the renderer, decides. *Why:* a Hub joined later must find the pending edits durable, without every other key bloating the log. *Ceiling:* nothing replays or transmits ops before 31D.

**PD-018 — A tool's `local` preference defaults to environment scope.** *Decision:* a `local` persistence policy is a preference and resolves to `environment`; `session`, `user-choice` and `none` are inputs and resolve to `local-only`; `secure-local` resolves to `device`; a manifest `settingScopes` entry overrides one key (for example to make a path-like preference `device`). *Why:* the policy already encodes whether the user considers a value a setting or content, so the default needs no per-tool edit. Classification is not consent to synchronize.

**PD-019 — Usage/insights and Home layout are environment-scoped.** *Context:* earlier planning text kept "usage/recents" local-only. *Decision (explicitly requested by the product owner):* usage/insights aggregates and the Home layout with its notes are `environment`-scoped and sync-eligible **only after explicit enrollment consent** in 31D; native recents, history, journals, crash recovery and scratch inputs stay local. *Ceiling:* aggregates only, never tool inputs or outputs; enrollment must let the user keep usage local; local analytics never become Hub telemetry. The rewritten statement is in [Data, Persistence and Synchronization](../architecture/DATA_SYNC_ARCHITECTURE.md#persistence-policy-scope-and-consent-are-separate-dimensions).

**PD-020 — LLM chat runs over sender-checked IPC.** *Decision:* the OpenAI-compatible request is made by main through `dude:llm:chat` (message and size caps, 120 s timeout, key scrubbed from errors); the loopback HTTP proxy was deleted. *Why:* a `dude-app://` renderer cannot call a loopback proxy cross-origin, and the API key should never leave main. The capability id `llm-proxy` is retained as a stable identifier but is labelled "Local LLM chat".

**PD-021 — Migration is best-effort and one-shot, and legacy-compat code is removed.** *Context:* the product owner stated there are no existing production users to protect. *Decision:* import current-origin renderer keys, IndexedDB history databases, legacy `userData` files and `secure-store.json` once, keep the moved legacy files as the untouched `legacy-import/<timestamp>/` recovery copy, and delete the compatibility layer (`storageMigrations`, `moveLocalValue`, every `migrateX`, the legacy Home panel, the bundle `homePanel`); repository codecs replace them for hydration and bundle import. *Consequence:* data from earlier random-port production origins is not recovered. The store's own schema upgrades remain fully versioned, checksummed and backed up. First-sync import/merge is still owned by 31D.

**PD-022 — There are two separate, two-step resets.** *Decision:* **Clear data** wipes rows but keeps the device identity and secrets; **Reset this device** also mints a new identity and wipes secrets. Both follow the Destructive-Action Contract (preview, then a single-use 60-second token bound to the window and a digest; no incidental triggering; `ConsequenceClass` coverage through the high-consequence gate; boundary specs). The device display name defaults to "Windows PC" and is never the hostname.

### Phase 31C implementation decisions

These decisions were taken while planning Phase 31C (recorded 2026-10-02). **PD-023 to PD-037 are implemented** across Milestones 628–648 as of 2026-10-02 (see the [Phase 31C roadmap entry](../delivery/ROADMAP.md#phase-31c) and [acceptance evidence](../delivery/PHASE31C_ACCEPTANCE.md)), with the two amendments recorded under PD-025 and PD-026 below; the other decisions were implemented as written. Each is current unless a later decision supersedes it. PD-026 supersedes the open lifecycle question in PD-014.

**PD-023 — The Hub runs on Fastify with a versioned REST API.** *Decision:* Fastify serves REST under `/api/v1`. Request/response schemas are TypeBox schemas on a `@dude/contracts` hub subpath (not re-exported from the package index); clients validate with `Value.Check`. `@dude/api-client` runs over an injected transport port because portable packages may not use `fetch` or Node built-ins. *Context:* the Hub is a security-sensitive listener that must bundle into a single executable. *Alternatives considered:* NestJS (heavy, decorator metadata fights esbuild, against the dependency-minimal default); raw `node:http` (hand-rolled routing, parsing, limits and header plumbing in exactly the code that must be correct). *Consequences:* every route carries a schema; no pino transports (synchronous destination only); optional native WebSocket accelerators (`bufferutil`, `utf-8-validate`) stay external to the bundle.

**PD-024 — The Hub ships as a Node 24 single-executable application with Windows-service, Docker and foreground modes.** *Decision:* `dude-hub.exe` is an esbuild CJS bundle injected with `postject` (declared as a direct dev dependency); Angular assets ship as files in `service/web/`. On Windows it runs as a service wrapped by WinSW 2.12.0 (sha256-pinned) under the virtual account `NT SERVICE\DudeHub`. Data lives in `%ProgramData%\DUDE\Hub` (`service/`, `data/`, `storage/`, `backups/`, `config/`); pre-migration copies go in `data/pre-migration/` because `backups/` belongs to Phase 31G. A Docker/Linux image (container mode binds `0.0.0.0`, published with `-p 127.0.0.1:...`) and foreground `dude-hub run --data-dir <dir>` complete the set. *Context:* the exit gate needs a Hub that starts without Electron and survives with the UI closed. *Alternatives considered:* a Node-install prerequisite (not zero-friction); a hand-written service shim (security-sensitive plumbing); `LocalSystem` (needless privilege). *Consequences:* the service account needs explicit ACLs on its data directory; the SEA binary needs a startup self-test of `node:sqlite` and Argon2.

**PD-025 — Installation, update and uninstall of the Hub are independent of the desktop client.** *Decision:* the desktop NSIS installer offers an optional Hub checkbox (default off) that launches an embedded, separate, elevated `DUDE-Hub-Setup.exe` with its own uninstall entry, installed to `%ProgramFiles%\DUDE Hub`. A client update or uninstall never stops or removes the Hub. Hub data is kept on uninstall; the uninstaller shows the registered-device count and its purge option defaults off. `dude-hub purge` follows the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract). Hub updates happen only through an explicit user-initiated "Update Hub" prompt (stop, pre-migration copy, replace, migrate, start) that states the downtime and affected-device count. The appx/MSIX target is dropped: MSIX virtualizes `AppData`, so a resident agent and the packaged app would see different stores. Binaries remain unsigned; SmartScreen, Smart App Control and checksums are documented. *Alternatives considered:* a single combined installer (couples client and server lifecycles); silent auto-update (restarts a user's authority without consent). *Consequences:* the desktop only enrolls and shows status; it controls the service solely through the first-run elevated hand-off and "Update Hub". *Amendment (2026-10-02, Milestones 645-646):* Update Hub elevates the bundled `DUDE-Hub-Setup.exe` in `/UPDATE` mode (stop, replace, start; data migrates when the service starts) instead of running `resources\hub\dude-hub.exe` directly, and it is offered only from a per-machine (Program Files) desktop install, because a per-user install's resources are user-writable and an elevated run of them would be a privilege-escalation path. A per-user install can still run the newer `DUDE-Hub-Setup.exe` by hand. The desktop installer previously deleted all of `HKLM\Software\DUDE` on uninstall and update; Milestone 646 stopped that so a desktop update can no longer drop the Hub's registration.

**PD-026 — The state-service process becomes the resident per-user Device Agent (supersedes the lifecycle question in PD-014).** *Decision:* `apps/device-agent` is built as a per-user SEA `dude-agent.exe`, started by a per-user logon scheduled task and ensured by the desktop; quitting the desktop detaches and does not stop it. The desktop talks to it over a named pipe whose name derives from the user SID and a hash of the store directory (Unix-socket fallback for Linux CI), with length-prefixed JSON and bytes as base64; `v8.serialize` is never used because Electron's V8 differs from Node's. The server proves itself first with an HMAC over a secret kept in an ACL'd `%LOCALAPPDATA%` file, and no events are sent before that handshake; a version handshake restarts the Agent on skew. The desktop never opens the database. The Agent holds the Ed25519 device key, DPAPI-wrapped through the native `windows-sys` helper; AI secrets stay with Electron main `safeStorage`. *PD-014 still holds where true:* the closed RPC table, and the rule that the renderer never holds a handle or channel and reaches the Agent only through sender-checked main IPC. *Superseded:* Electron-main-forked `utilityProcess` and `MessagePort` supervision, and the "unprivileged, no network" description, since the Agent now reaches the Hub (and only the Hub) and holds keys. *Ceiling:* it still never executes tools and grants no remote execution (PD-010 holds). *Consequences:* the 0.5/2/8 s backoff and the degraded banner remain for an unreachable Agent; store reset/quarantine moves into the Agent because Windows cannot rename files the Agent has open. *Amendment (2026-10-02, Milestones 638 and 640):* the sign-in start is a per-user `ONLOGON` scheduled task that falls back to the `HKCU` Run key, because standard users are denied `ONLOGON` tasks (as on the development machine); and the pipe name derives from a hash of the store directory (per-user by location) rather than the user SID, with the same server-first HMAC handshake and key file. Neither change alters the closed RPC table, the sender-checked IPC rule or the execution ceiling.

**PD-027 — The Hub has one owner, authenticated by an Argon2id password and recovery codes.** *Decision:* a single owner account with an Argon2id password (Node `crypto.argon2`) and 10 single-use recovery codes stored as SHA-256 hashes. No external OAuth. *Context:* the docs forbid dependence on a third-party provider and unprotected bootstrap. *Alternatives considered:* passkeys/WebAuthn and TOTP (deferred, addable later without changing the owner model); external OAuth (rejected by the architecture). *Ceiling:* one owner; identity evolution is Phase 81 and organizational identity Phase 96. *Amendment (2026-10-25, Milestone 828, planned for Phase 32-SS1):* [PD-121](../delivery/PHASE32SS_PLAN.md) makes Google OIDC the owner's primary sign-in. A Google identity binds to the existing owner by its stable subject only after a signed-in round-trip, and the owner may link several of their own Google accounts. The Argon2id password and recovery codes stay as the fallback, step-up accepts either, and the Hub must stay fully operable without Google, so the original concern (no dependence on a third-party provider) still holds. Guest principals arrive in 32-SS6 ([PD-139](../delivery/PHASE32SS_PLAN.md)), and the owner stays the sole administrator. Until 32-SS1 ships, the decision above describes the as-built Hub.

**PD-028 — Owner bootstrap requires a one-time setup token.** *Decision:* the Hub writes a one-time setup token to an ACL'd file. `dude-hub setup-token [--deliver-to <SID> --nonce <n>]` resolves the target profile from the `HKLM` `ProfileList` entry for that SID (an over-the-shoulder UAC elevation runs as a different administrator) and writes `{token, spkiSha256, port}` to a hand-off file ACL'd to that SID. The desktop first-run wizard UAC-elevates this command. *Consequences:* no unprotected bootstrap and no default credentials; the token is subject to persisted throttling and is consumed on use.

**PD-029 — Owner recovery has three paths and one explicitly client-side gate.** *Decision:* (1) recovery codes; (2) an elevated `dude-hub owner reset` through the local admin named pipe; (3) device-assisted recovery only from a device the owner explicitly marked recovery-trusted, after a desktop two-step confirm plus a Windows Hello prompt (`IUserConsentVerifierInterop` with the window handle) with a CredUI fallback. *Honest limit:* the Hello/CredUI step is a client-side UI gate that the Hub cannot verify; the Hub-side guards are the trust flag, rate limiting, audit and a realtime notice to other sessions. *Alternatives considered:* a waiting-period delay before recovery completes (declined). *Consequences:* the trust flag is off by default and revocable; device-assisted recovery is covered by a confirmation-boundary test.

**PD-030 — Browsers use cookie sessions; the Agent uses a device-bound bearer session.** *Decision:* browser sessions are server-side, in a `__Host-` cookie (HttpOnly, SameSite=Strict, Secure) with hashed IDs in SQLite, idle and absolute expiry, listable and revocable. The Agent holds an in-memory owner bearer session bound to the device key. CSRF and Fetch-Metadata checks apply by credential type: cookie sessions get them, bearer sessions do not. A device credential alone never grants owner rights. Browsers are sessions, not devices, in 31C; 31E may revisit. *Alternatives considered:* stateless JWTs (no server-side revocation); keeping the owner password on devices (see PD-031).

*Amendment (2026-10-03, Phase 31E):* amended by PD-050: a signed-in browser also has a key-less browser device row for attribution; the cookie session stays its only credential.

**PD-031 — Devices authenticate with an enrolled Ed25519 key, enrolled by pairing code.** *Decision:* each device generates an Ed25519 keypair (filling `DeviceRegistrationRequest.publicKey`; capabilities become a closed `DeviceCapability` vocabulary) and authenticates by signing a server challenge to obtain a short-lived access token stored hashed. Enrollment uses a pairing code minted by an owner session (10 minutes, single use, 5 attempts), delivered as `dude-pair:v1:<host>:<port>:<code>:<spki>` and a QR code. 31C ships register, list, last-seen, rename, revoke and unenroll; 31D adds revoked-device sync semantics and 31F verifies. A revoked key is permanent; rejoining requires re-pairing with a new key. *Alternatives considered:* typing the owner password on devices (spreads the highest-value secret); mTLS (certificate lifecycle burden, poor mobile/browser fit). *Ceiling:* registration grants no sync and no remote execution (PD-010).

**PD-032 — The Hub speaks pinned self-signed HTTPS on loopback by default.** *Decision:* on first start the Hub generates a self-signed ECDSA P-256 certificate with `node:crypto` and a small DER writer (no `node-forge`), with SANs for `127.0.0.1`, `::1`, `localhost` and the hostname. It serves HTTPS only, from the first endpoint, on `127.0.0.1:47600` by default. Clients pin the SPKI: a raw `tls.connect` pin check before any bytes at enrollment, then `ca` plus a `checkServerIdentity` pin check. LAN mode (`0.0.0.0` plus a Private-profile firewall rule) is set only by the installer checkbox or elevated `dude-hub network lan on|off`. `dude-hub tls rotate` pre-announces the next pin (dual pin with per-device acknowledgement); activation waits for every device or uses `--force`, which lists the devices that must re-pair. *Ceiling:* trusted-CA, reverse-proxy and public modes remain Phases 31E/31F.

*Amendment (2026-10-03, Phase 31E):* amended by PD-057 to PD-059: new Hubs issue a local-CA leaf by default, devices verify the pinned leaf at `secureConnect`, and imported certificates, configured names and reverse-proxy mode exist. Loopback-by-default and dual-pin rotation are unchanged.

**PD-033 — The security baseline applies from the first endpoint.** *Decision (resolves the 31C/31F timing ambiguity):* security headers; Origin, Fetch-Metadata and CSRF checks; body limits and schema validation; rate limits; persisted throttling and lockout (password, recovery code, pairing, setup token); append-only `audit_events` that never store credentials or payloads, with documented retention; and a server-side ConfirmationStore for destructive Hub actions. A local admin named pipe serves CLI commands so the CLI never opens `dude.db` while the service runs. *Consequences:* Phase 31F verifies and hardens this baseline for Internet exposure rather than retrofitting it.

**PD-034 — A minimal authenticated WebSocket is the realtime foundation.** *Decision:* `/api/v1/realtime` authenticates by credential type, negotiates protocol in a hello, derives last-seen/online from heartbeats, carries only `device-registry-changed`, `session-revoked` and `tls-next-pin` events, and disconnects on revoke. *Ceiling:* no synchronization and no Yjs; those belong to 31D and 31J.

**PD-035 — Hub web in 31C is the shared Angular app behind sign-in, with a small admin surface.** *Decision:* a new `hub` Angular configuration (`outputPath` `dist/hub-web`, base href `/`, service worker off because 31E owns Hub web caching). `HostKind` becomes `desktop | web-standalone | hub-web`. The admin surface is three hand-listed Settings sections (Environment & Hub, Devices, Security & Sessions) inside the existing Settings shell exception, plus `/hub/setup`, `/hub/sign-in` and `/hub/recover` pages as new shell exception #12. Hub-web routes require sign-in, static assets stay public, and SPA fallback never rewrites `/api/*`. Tools run locally. *Ceiling:* the full authenticated shared-state Hub web is Phase 31E.

*Amendment (2026-10-03, Phase 31E):* the "no service worker" and admin-surface scope here is superseded by PD-053 (a public-asset-only service worker) and PD-050 to PD-054 (the shared-state Hub web).

**PD-036 — The Hub mints the canonical environment; the canonical database is a skeleton in 31C.** *Decision:* the Hub mints `environmentId` and `hubInstanceId`. A device keeps its standalone `environment_id` and records a separate `enrolledEnvironmentId`; local records are untouched until the 31D import. The canonical SQLite database (`data/dude.db`, WAL, `synchronous=FULL`) holds identity tables plus a canonical skeleton (`records` with revision and tombstone, `change_feed`, `applied_ops`) written by an atomic commit repository; there are no public record endpoints until 31D. Shared SQLite plumbing moves to a new Node-only `@dude/sqlite-store` package. *Alternatives considered:* adopting the device's environment ID (cannot be reconciled when a second device with its own ID enrolls). *Ceiling:* the Hub process is the only writer of the canonical database (PD-011 holds).

**PD-037 — One release train with negotiated protocol versions.** *Decision:* client and Hub ship together; an integer `protocolVersion` and `minClientProtocol` are negotiated in the REST hello and the WebSocket hello, and the database refuses to open under a downgrade via `minReaderVersion`. *Alternatives considered:* independent versions per component (a compatibility matrix with no current need). *Consequence:* an incompatible client is told to update rather than partially working.

### Phase 31D implementation decisions

These decisions were taken while planning Phase 31D (recorded 2026-10-03) and are implemented across Milestones 649–661 and closed by Milestone 662, with the amendments recorded below the affected decisions. Each is current unless a later decision supersedes it. The contract is [As built in Phase 31D](../architecture/DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31d-synchronization).

**PD-038 — Synchronization is split into nine categories with per-category consent.** *Decision:* the categories are settings, favorites, pipelines, projects, workspaces, home, usage, workspace-layout and scratchpad. Usage, workspace-layout and scratchpad are off by default; the rest are on once the environment is enrolled and the first sync is confirmed. Consent is per category and revocable; a disabled category's journaled operations are held, not sent. Tool `local` preferences whose resolved scope is `environment` sync as per-key `setting` records (`<namespace>:<key>`); `session`, `user-choice` and `local-only` keys never sync. *Alternatives considered:* one global sync switch (cannot keep usage or a scratchpad local); syncing whole settings blobs (a stale device overwrites unrelated keys). *Consequences:* the manifest `settingScopes` override and `SETTING_DEFINITIONS` remain the only scope authority, and the Hub re-checks every setting key against them.

*Amendment (2026-10-03, Milestone 654/652):* the device journals a key when its policy is `local`, its stored scope is `environment` and its namespace is tool-id-shaped (plus `SETTING_DEFINITIONS` entries marked `journal`); the device agent may not depend on `@dude/tool-registry`, so the Hub's `isSyncableSettingKey` (built from tool manifests) is the authority and rejects anything else, which the device quarantines. Non-tool app namespaces do not synchronize in 31D. Categories whose consent is off hold their operations: *held* is derived (a pending operation in a disabled category, or any pending operation before first sync), not a stored status, and re-enabling a category forces a full snapshot rebase (`sync_rebase_pending`).

**PD-039 — REST carries synchronization; a WebSocket only nudges.** *Decision:* devices push with `POST /sync/push`, pull with `GET /sync/changes`, rebuild with `GET /sync/snapshot` and report state with `PUT /sync/state`; the realtime socket sends a `changes-available` event to the environment's device sockets, and a poll backs it up. The protocol version becomes 2 and `minClientProtocol` stays 1; an Agent that sees a Hub below 2 reports `hub-outdated` and does not sync. *Alternatives considered:* streaming operations over the socket (loses idempotent retry and replay); polling only (latency). *Consequences:* a lost nudge costs latency, never data, because the change feed stays authoritative.

**PD-040 — The Hub enforces revision and conflict policy per entity type.** *Decision:* `SYNC_POLICIES` assigns each entity type one policy. `lww` always applies; `per-device` applies only when the entity id equals the acting device id; `merge3` rejects an operation whose `basedOnRevision` differs from the record's current revision (live or tombstone) and returns the current record as a conflict. Oversize records, unknown or non-syncable setting keys, invalid payloads and a schema newer than the codec are rejected with a closed reason. *Alternatives considered:* last-write-wins everywhere (silently loses pipeline edits, forbidden by the acceptance contract); server-side merging (the Hub would need to understand every payload). *Consequences:* the Hub stays a revision arbiter; merging happens on devices.

**PD-041 — Devices three-way merge by field and keep unresolved conflicts in an inbox that never expires.** *Decision:* for `merge3` entities a device merges top-level fields against the last Hub version it saw (`hub_payload_json`); a field changed on both sides to different values is a conflict, except `max-iso` fields (a project's `lastActivatedAt` takes the later time). An unresolvable record applies the Hub version locally and parks the local version in a conflict inbox. Resolution is **Keep Hub**, **Keep mine** (re-journaled against the current Hub revision) or **Keep both** (a fork named "… (conflict copy)", not offered for the singleton Home layout and scratchpad). Entries never expire or auto-resolve. *Alternatives considered:* operational transforms or CRDTs for definitions (Yjs is reserved for approved collaborative surfaces); an expiry on the inbox (violates "never silently discard an offline pipeline edit"). *Ceiling:* applying a definition never executes anything.

*Amendment (2026-10-03, Milestone 655):* an automatic merge assigns the operation a new `opId`, so an in-flight push of the older payload cannot clear it. Standalone conversion (PD-045/PD-046) drops all outbox rows; the data stays in `records` and a later enrollment's first sync re-journals local-only data.

**PD-042 — Usage is stored per device and summed on read.** *Decision:* each device owns one usage record whose entity id is its device id (web standalone keeps `default`); aggregate insights add the per-device records when read, and the Hub rejects a usage write to another device's record. *Alternatives considered:* a shared counter record (every increment would conflict). *Consequences:* usage needs no merge and a revoked device's totals persist as history.

**PD-043 — Enrolment is followed by a first-sync preview that the user decides.** *Decision:* before anything is sent, a device that holds local records shows a preview and the user chooses **Merge**, **Use Hub** or **Keep local**. The device re-keys to the Hub's environment id, and a recovery snapshot of the pre-sync local state is taken first. Until the first sync completes, operations are held. A device that joins an empty Hub only uploads. *Alternatives considered:* automatic merge on enrolment (hides data loss); wiping local data on join (destroys a standalone user's work). *Consequences:* the PD-036 promise that local records are untouched until the 31D import is kept.

*Amendment (2026-10-03, Milestone 656):* the preview recommends Merge for the default-on categories and Keep local for usage, workspace layout and scratchpad. **Use Hub** runs behind a `VACUUM INTO` recovery snapshot and a single-use token, is resumable per category, and every enrollment restarts the first sync; `standalone_environment_id` is kept after re-keying.

**PD-044 — Retention compacts the Hub; a stale device rebases from a snapshot without resurrecting deletes.** *Decision:* the Hub keeps 90 days of change history by default (`retentionDays`), then raises a `sync_floor`, drops older feed rows and applied operations and keeps no tombstone at or below the floor. A device whose cursor is below the floor gets `cursor-expired`, pulls a snapshot (live records only) and then changes from the snapshot's `asOfRevision`. *Alternatives considered:* infinite retention (unbounded growth); full re-import on expiry (loses pending edits). *Consequences:* the algorithm is specified in the [retention and rebase algorithm](../architecture/DATA_SYNC_ARCHITECTURE.md#retention-and-rebase-algorithm); pending operations survive a rebase.

*Amendment (2026-10-03, Milestone 654/661):* a schema-newer remote record is deferred (the cursor advances and `lastError` is `needs-update`) and returns on a later snapshot rebase. The Hub head revision is `max(feed, floor)` after compaction, and an upsert based on a compacted tombstone conflicts rather than resurrecting the record. Compaction runs at startup and every six hours.

**PD-045 — A revoked or unenrolled device freezes and keeps its data.** *Decision:* revocation stops all Hub calls. Journaled operations become `stranded`; nothing is deleted and nothing is sent. The owner of that device chooses **Continue standalone** (stranded operations return to `unsent-standalone`, the Hub link is dropped) or **Re-pair** with a new key. A revoked key is permanent (PD-031). *Alternatives considered:* wiping the device on revoke (a lost Hub would destroy local work); letting a revoked device keep pushing (breaks PD-031). *Ceiling:* the Hub cannot reach into a revoked device and never remote-wipes.

**PD-046 — Clear data on an enrolled device wipes locally and re-pulls; deleting from the Hub is a separate two-step; Reset equals unenroll.** *Decision:* **Clear data** wipes local rows, keeps identity (PD-022) and, because the device is enrolled, re-pulls from the Hub, so it does not delete shared data. An owner session may additionally offer **Also delete from Hub**, a preview then a single-use confirmation through the ConfirmationStore that tombstones every live record so devices delete through the normal change feed. **Reset this device** unenrolls. Both follow the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract) with a confirmation-boundary spec. *Alternatives considered:* Clear data deleting from the Hub (one device could erase the environment).

*Amendment (2026-10-03, Milestone 657):* **Clear data** on an enrolled device keeps the enrollment and rebases; **Also delete from Hub** is an owner-session, digest-bound preview and apply where a Hub failure wipes nothing locally; **Reset this device** unenrolls best-effort. Previews disclose unsent operations.

**PD-047 — Rejected operations are quarantined, never looped or dropped.** *Decision:* an operation the Hub rejects (`unknown-entity`, `non-syncable-scope`, `invalid-payload`, `too-large`, `unknown-setting`, `not-owner-device`, `schema-too-new`) becomes `quarantined` with its reason and is shown in Settings › Sync, where the user can **Retry**, **Discard** or **Export** it. A quarantined operation never blocks later operations on other entities. *Consequences:* the acceptance contract's "quarantine rather than loop silently or discard" is met by an observable, user-controlled state.

*Amendment (2026-10-03, Milestone 655):* remote kv deletes remove the cache entry but do not reset open signals until reload.

**PD-048 — Remote changes apply live into renderer signals, with a Settings section and a shell indicator.** *Decision:* applying a record updates the owning service's signals in the running renderer (`live` apply mode); only workspace layout applies on the next launch. Sync status and controls live in a new Settings › Sync section. A compact shell sync indicator (phase, pending, conflicts) is a new **shell exception** because it renders on every route. *Alternatives considered:* a restart or reload to see remote changes (breaks the live Home and favorites); a Settings-only status (an unnoticed conflict inbox).

**PD-049 — The Hub admin sees per-device sync statistics, never content.** *Decision:* `GET /sync/summary` (owner) returns the floor, head revision, retention days, record counts per category and, per device, cursor, lag, last push/pull times and counts of pending, quarantined and conflicting items, as reported through `PUT /sync/state`. Audit events record counts and ids only, never payloads. *Alternatives considered:* letting the admin browse records (a public record endpoint is outside 31D; shared-state Hub web is 31E).

*Amendment (2026-10-03, Milestone 653/659):* audit policy: a push is audited with counts only, a snapshot only on its first page, and `changes` and `state` reports are not audited (they are polled); environment clear preview and apply are audited. The summary lists only active devices. Test-only environment knobs (`DUDE_HUB_TEST_RELAX_RATE_LIMITS`, `DUDE_HUB_TEST_SYNC_RETENTION_DAYS`, `DUDE_HUB_TEST_SYNC_COMPACTION_MS`) exist in the shipped Hub, inert unless set; Phase 31F reviews them.

### Phase 31E implementation decisions

These decisions were taken while planning Phase 31E (recorded 2026-10-03) for Milestones 663–682 and implemented as recorded, with the amendments below. Each is current unless a later decision supersedes it.

**PD-050 — A browser is an owner session plus a key-less browser device row.** *Decision:* the Hub web keeps the PD-030 cookie session as its only credential, and each signed-in browser also attaches a `kind: 'browser'` device row with no key. The row is keyed by the browser's installation ID and reused across sessions from that browser. It owns usage records and audit attribution and appears in Devices, where the owner can remove it; removing it ends its bound sessions. A row with no session for 90 days is pruned. *Alternatives considered:* enrolling the browser as a full device with a WebCrypto key (a second credential beside the `__Host-` cookie, plus key-in-browser lifecycle and revocation UX); session-only attribution (loses per-device usage ownership under PD-042). *Consequences:* amends PD-030's "browsers are sessions, not devices": a browser row is attribution, never a credential, and grants nothing a device token grants.

*Amendment (2026-10-03, Milestones 677 and 680):* sign-out wipes the origin including the installation id, so each sign-in after a sign-out creates a new browser row (rows idle for 90 days are pruned, and the owner can remove them in Devices). The web routes use a cookie-only resolver: bearer and device credentials get 401.

**PD-051 — The browser reads and writes canonical records through owner-session web routes.** *Decision:* new cookie+CSRF routes under `/api/v1/web` (attach, snapshot, changes, commit, state, access) run through the same `commitCanonical` policy enforcement and change feed as device sync. Every category is available, behind an environment-level web-access toggle per category whose defaults match the desktop consent defaults (usage, workspace-layout and scratchpad off). Usage writes are accepted only for the session's own browser row. *Alternatives considered:* opening the device routes to owner credentials (mixes the device revision cursor model with browser sessions); read-only web (does not satisfy "serves shared state"). *Consequences:* the Hub stays a revision arbiter (PD-040); desktops see browser edits as ordinary changes.

*Amendment (2026-10-03, Milestone 677):* the routes are `POST /web/attach`, `GET /web/snapshot`, `GET /web/changes`, `POST /web/push`, `PUT /web/state` and `GET/PUT /web/access`; they reuse the sync contracts and `commitCanonical` with the browser row as the acting device, and a disabled category is rejected as `category-disabled`.

**PD-052 — The browser merges in place and asks immediately.** *Decision:* on a revision conflict the browser runs the `@dude/sync` three-way merge against the base it read. A clean merge re-commits. A real conflict opens an inline Keep Hub / Keep mine / Keep both dialog at once. Nothing is parked, because the browser has no outbox. *Alternatives considered:* Hub wins (silently discards edits); a server-side conflict inbox (changes PD-040). *Consequences:* the never-silently-discard contract holds without a durable browser outbox.

**PD-053 — Hub web caches public assets only, writes only while online and wipes on sign-out.** *Decision:* the hub build enables the Angular service worker for the app shell and tool chunks only, never `/api` or `/sandbox`, and becomes installable. Shared state lives in memory, seeded from the Hub. While the Hub is unreachable, shared edits are refused and shown as paused; loaded tools keep working. Sign-out clears every origin store (local storage, IndexedDB, the installation ID) except the public service-worker caches. Session expiry locks to sign-in without wiping. On first sign-in the Hub wins and origin-local copies of shared keys are dropped, with no first-sync preview. *Alternatives considered:* no service worker; a browser offline outbox (needs private-cache isolation and clear-on-sign-out design the release does not need). *Consequences:* closes the PRODUCT_SPEC cache/offline-write policy item; no private data enters the asset cache.

*Amendment (2026-12-06, Milestone 875, PD-172):* PD-053 is amended for SaveSphere only. An owner may opt a browser in to an IndexedDB read cache of recent and pinned SaveSphere list rows, collections and tags (setting `__device__:saveSphereReadCache`, `local-only`, off by default; 14-day last-seen time to live; 500 rows; never the vault, documents or the service-worker cache), wiped at sign-out, device reset, a 401 and when turned off. Offline it is read-only with a title and tag filter. Everything else in this decision, the public-asset-only service worker and online-only shared writes included, stands.

*Amendment (2026-12-07, Milestone 889, PD-187):* PD-053 is amended a second time for SaveSphere only, for the capture queue (Phase 32-SS3). Hub web may keep unsent captures in their own IndexedDB (`dude:v1:savesphere-capture`, never the read cache), encrypted at rest with a per-browser non-extractable key and tagged with a hash of the owner ID, and the Hub-only service worker may write that database and nothing else. Sign-out with unsent captures warns (Upload now, Export as a file, Discard and sign out) before wiping; a 401 keeps the queue until the same owner signs in; a different owner, Clear all data or 30 days wipes it. The public-asset-only caches and online-only shared writes still stand for everything else.

*Amendment (2026-10-03, Milestone 680 and fix 5279b9d8):* if the Hub is unreachable at boot, Hub web starts read-only for shared state (writes are refused with a notice and never written locally) and reloads when the Hub answers. A 5xx (including the service worker's 504 offline answer or a proxy's 502/503) counts as unreachable, not incompatible, and the realtime heartbeat probes the change feed while not live so an HTTP-only failure recovers.

**PD-054 — Owner sockets receive the sync nudge, and Hub web has full Sync parity.** *Decision:* the Hub sends `changes-available` to owner and browser sockets as well as device sockets; the browser pulls `/web/changes` and applies live, polling only while the socket is down. Settings › Sync and the shell sync indicator run on Hub web through a browser `SyncPort`, with a per-device status table built from Agent-reported counts (pending, conflicts, quarantined, paused, last push/pull); desktop conflicts and quarantine are resolved on the owning desktop. *Alternatives considered:* polling only; an indicator-only Hub web. *Consequences:* amends PD-034 (record nudges reach owner sockets) and extends `PUT /sync/state` with `paused`. Record content still never leaves a device beyond what already syncs.

**PD-055 — Sandboxed tools load static sandbox pages by `src` on every host.** *Decision:* the code, Python, HTML-preview and Markdown-plugin sandboxes load static `sandbox/*.html` pages with `sandbox="allow-scripts"` (opaque origin) and receive their document through a nonce'd `postMessage` channel, on Pages, desktop and Hub web alike. The Hub serves `/sandbox/*` with each page's own CSP and `frame-ancestors 'self'`. *Alternatives considered:* switching only the hub build (two code paths); a separate sandbox port (more TLS, Host and firewall configuration). *Consequences:* closes the 31C sandboxed-playground CSP finding without loosening the page CSP.

*Amendment (2026-10-03, Milestones 666 and 674):* the handshake is loader-initiated (`dude-sandbox-ready`, then `dude-sandbox-load`, then `dude-sandbox-loaded`) instead of a nonce'd channel set up by the parent. The loader pages' own CSP and frame headers also apply to 304 responses (a revalidation had merged the app's `X-Frame-Options: DENY` into the cached response and blocked re-created frames), and only the Pyodide vendor files under `/assets/vendor/pyodide/*` are CORS-readable.

**PD-056 — Hub web CSP relaxations, never `'unsafe-eval'` on the page.** *Decision:* the page CSP gains `connect-src https: wss:` (the network-declared tools fetch from the browser as on Pages), `img-src https:` (remote images in previews) and `camera=(self)` (QR and barcode scanners). Code that needs `eval` or `new Function` is moved to a non-eval path or into the opaque-origin sandbox. *Alternatives considered:* marking those tools unavailable on Hub web; a global `'unsafe-eval'`. *Consequences:* network use stays disclosed by tool metadata, as on Pages.

*Amendment (2026-10-03, Milestone 667 and fix 5279b9d8):* JSON Schema Validator moved from ajv to `@cfworker/json-schema` on every host (error wording changed), CBOR decoding imports `cbor-x/decode-no-eval` (its `new Function` probe reported a CSP violation) and Protobuf Decoder gained a reflection fallback when a CSP forbids code generation. EJS keeps running inside the code sandbox.

**PD-057 — Private and public exposure modes; public is refused until 31F.** *Decision:* the Hub configuration gains an exposure model. Private covers loopback, LAN, VPN and custom private names and ships in 31E. Public (a public hostname, optionally behind a reverse proxy) can be configured but is refused unless an elevated `--i-understand-unreleased` flag is given, and every UI shows it as not released until 31F passes. HSTS is sent only with a trusted certificate. *Alternatives considered:* private only (defers the model the roadmap places in 31E); public with a warning (contradicts "Internet mode is not released until 31F"). *Consequences:* amends PD-032; changing exposure stays an elevated admin-pipe action. *Superseded in part by PD-066:* the `--i-understand-unreleased` flag and the start-time refusal were replaced by the readiness gate.

**PD-058 — Certificate sources: configured names, a built-in local CA by default, import, reverse proxy.** *Decision:* operators configure Hub names, which with detected LAN IPs join the Host allowlist, the Origin allowlist and the certificate SAN. New Hubs create a local root CA (10 years, critical name constraints over private namespaces and address ranges) and issue a 397-day leaf from it; existing Hubs opt in with `dude-hub tls ca init`. The CA key is ACL'd to the service account and DPAPI-machine protected and used only by admin-pipe commands and an isolated renewal timer that stages a renewal 30 days before expiry, never by request handlers. Operators may import a certificate and key, or run behind a reverse proxy with an explicit trusted-proxy list and public origin. *Alternatives considered:* a public CA via ACME (external dependency, 31F at earliest); exact-name constraints (every new name re-issues the root). *Consequences:* amends PD-032; browsers stop warning once the root is installed.

*Amendment (2026-10-03, Milestones 665, 668 and 675):* in proxy mode the public host is not added to the Hub's own certificate. The local-CA leaf skips IP SANs outside the name constraints, and a DNS name outside them is an error. `tls ca init` requires a running Hub (it uses the admin pipe).

**PD-059 — Devices keep leaf-SPKI pinning, verified at `secureConnect`.** *Decision:* every certificate change (re-issue, renewal, import) goes through the dual-pin stage/activate rotation, so devices learn the next pin first. Behind a proxy the operator registers the proxy's leaf with `dude-hub tls proxy-pin`. Agent transports no longer depend on the TLS library accepting the leaf as a trust anchor: they verify the SPKI on `secureConnect` before writing any byte, and self-signed leaves also gain corrected extensions. *Alternatives considered:* pinning the CA (imported and proxy certificates would still need leaf pins); accepting WebPKI-valid certificates (weaker against mis-issuance). *Consequences:* fixes the 31D BoringSSL enrollment failure for unpackaged desktops.

**PD-060 — One endpoint diagnostics engine; exposure changes stay elevated.** *Decision:* a single Hub diagnostics engine reports exposure mode, bind, port, names against SANs, certificate source, expiry and chain, CA renewal, proxy trust and pin match, firewall rule state, realtime health and versions, with a readiness checklist that marks each item claimed or verified. It backs `GET /api/v1/diagnostics` (owner), `dude-hub doctor --json` and an Endpoint & Exposure settings section; the browser adds its own checks and the Agent adds a device-side report. Every UI is view-only with copyable elevated commands. *Alternatives considered:* changing names or certificates from the owner session (a browser session could then widen exposure). *Consequences:* external reachability verification remains 31F.

*Amendment (2026-10-03, Milestone 676):* plain `dude-hub doctor` prints the checklist followed by a `--- details ---` JSON block; `doctor --json` prints the report only.

**PD-061 — Rate limits are per principal; client addresses come only from trusted proxies.** *Decision:* authenticated requests are bucketed per session or device, with higher limits for web read routes. Unauthenticated and authentication routes are bucketed per client address, which is taken from `X-Forwarded-For` only when the peer is a configured trusted proxy. *Alternatives considered:* raising the global per-IP limit. *Consequences:* 31F verifies and tunes the limits.

*Amendment (2026-10-03, Milestone 675):* requests that present a bad credential are metered only by the per-address flood guard, not a per-principal bucket.

**PD-062 — Hub web packaging, share links and the desktop link.** *Decision:* the Docker image builds the hub web itself, and local Hub packaging fails rather than shipping without UI. Static serving adds precompressed assets, ETags and streaming. Share links on Hub web point at the Hub origin, labelled as private links, with an optional public Pages companion link. The desktop gains an "Open Hub web" action and, for a local-CA Hub, "Install root on this PC" (current-user store, no elevation). *Alternatives considered:* always linking to Pages (loses environment links); hiding share links on Hub web.

*Amendment (2026-10-03, Milestone 672):* the desktop button is labelled "Install root certificate" (Settings › Environment & Hub); main resolves the enrolled URL and fetches the root over the Agent's pinned channel, previews its subject and SHA-256 and runs `certutil -user` only with the single-use, 60-second token from that preview.

### Phase 31F implementation decisions

These decisions were taken while planning Phase 31F (recorded 2026-10-04); the phase shipped as Milestones 683–699 (the plan's twelve milestones grew to seventeen as the ACME, reachability and gate work was split). Each is current unless a later decision supersedes it.

**PD-063 — Public certificates come from built-in ACME, import or a reverse proxy.** *Decision:* the Hub gains an ACME client (Let's Encrypt-compatible) so a public-mode Hub can obtain a browser-trusted certificate for a public name, because the local CA is name-constrained to private space and cannot vouch for one. The ACME account key is protected like the CA key (DPAPI on Windows). Issued and renewed certificates enter the existing dual-pin stage, device acknowledgement and activate rotation with source `acme`. Import and reverse-proxy mode remain supported paths. *Alternatives considered:* import and proxy only (no zero-configuration trusted path); DNS-01 provider adapters (stores a DNS credential). *Consequences:* the Hub makes an outbound call to the CA only when ACME is configured, and challenge listeners bind only in public mode.

*Amendment (2026-10-04):* the http-01 listener binds only for the duration of an issuance or renewal order (never idle, in any mode), because public mode requires a trusted certificate to exist first. TLS-ALPN-01 and DNS-01 are not implemented.

**PD-064 — Dynamic addresses are detected and explained, never updated by the Hub.** *Decision:* the Hub detects public-address, interface and certificate-name drift and reports it in diagnostics; setup documentation explains dynamic DNS and router configuration. The Hub stores no DNS provider credential and runs no DDNS updater. *Alternatives considered:* a built-in DDNS updater; a webhook updater. *Consequences:* the user's router or DDNS client owns address publication. *Clarified 2026-10-27 (Milestone 829):* PD-064 still stands for the SaveSphere tunnel. The Hub stores no Cloudflare API token; the only Cloudflare credential it holds is the owner-pasted tunnel connector token, which runs `cloudflared` and cannot edit DNS ([PD-142](../delivery/PHASE32SS1_PLAN.md)).

**PD-065 — External reachability is verified by an off-LAN enrolled client.** *Decision:* an enrolled desktop or browser that is outside the Hub's LAN probes the public URL and reports the result to the Hub; the diagnostics check is `verified` only for an off-LAN probe and `claimed` otherwise. No third-party probe service is used. *Alternatives considered:* an optional external checker (sends the hostname off-machine); a Hub self-check (hairpin NAT false results). *Consequences:* the readiness gate can require a verified probe or an explicit acknowledgement. *Amendment (31F implementation):* the Hub itself observes the request source instead of trusting a client report: a client outside the network calls `GET /api/v1/reachability/echo` through the public name, and the Hub records a verification only when the observed source is a public address and the Host is a configured name (or the proxy public origin host). The check is `pass` (verified) for 7 days after that.

**PD-066 — Public mode is released behind an elevated readiness gate; no second factor ships.** *Decision:* the `--i-understand-unreleased` flag and `DUDE_HUB_UNRELEASED_PUBLIC` variable are removed. `network mode public` stays an elevated admin-pipe action and every UI stays view-only (PD-060). It refuses unless readiness passes (trusted public certificate, authentication active, no Agent or other native port exposed, a validated firewall rule, reachability verified or explicitly acknowledged) and the operator types an acknowledgement. Owner authentication stays password plus recovery codes with the hardening in PD-067; TOTP and passkeys remain Phase 81. *Alternatives considered:* enabling public mode from the owner session (reverses PD-060); requiring TOTP first. *Amends:* PD-057.

*Amendment (2026-10-04):* the final gate. `network mode public [--accept-unverified-reachability] --type "EXPOSE HUB TO THE INTERNET"` calls the admin method `network.mode.set`, which builds the running Hub's diagnostics report as if public (the CLI supplies the Windows firewall-rule inspection and native-listener audit) and evaluates it with the pure `evaluatePublicReadiness`. **Blockers:** the active certificate is not browser-trustable (source must be `acme` or `imported`, or the Hub is in reverse-proxy mode; self-signed and `local-ca` block); no public DNS name (the ACME name rules decide); the certificate does not cover the configured names, is expired or expires within 7 days; authentication is not active; on a Windows service the Public firewall rule is missing, invalid or was not inspected; an Agent TCP listener; the bind cannot accept inbound traffic (loopback without proxy mode); external reachability not verified within 7 days. **Warnings:** address stability, DNS resolution, HSTS not active. `--accept-unverified-reachability` downgrades only the reachability blocker to a warning and the acceptance is audited with the warning ids in `network.exposure-mode-changed`. With no blocker the exact phrase `EXPOSE HUB TO THE INTERNET` is still required; the refusal carries the blocker list in the error detail so the CLI prints each reason with its fix, and without `--type` the CLI is a dry run. The gate needs the live report, so with no running Hub the CLI refuses. Starting a configured public Hub is refused only when the bind cannot accept inbound traffic (pointing at `network lan on` / `network proxy on`); certificate state never blocks start, so a renewal problem is not an outage. Switching back to private stays unrestricted. The Public firewall rule can be added before the mode is switched with `network firewall public on --force`.

**PD-067 — Internet hardening: session rotation, step-up, persisted flood state, alerts and audit completeness.** *Decision:* owner sessions are re-issued on privilege events and sensitive actions (revoke all, recovery and password changes) require the password again; the per-address flood guard persists across restarts and repeated failures across credential kinds produce a temporary address block; the owner sees new-address sign-ins, lockouts and revocations as in-app alerts; the audit list gains the events that were defined but never written plus public-mode, ACME and backup events, with an option to truncate stored client addresses. *Consequences:* the closed audit list is extended deliberately and 31F records the measured limits.

**PD-068 — Firewall: validated rule for public mode, no UPnP; test knobs compiled out of releases.** *Decision:* the elevated CLI creates and validates an inbound rule for the Hub port for public mode, diagnostics verify it and that no Agent or other native port is reachable, and documentation covers router forwarding. The Hub never asks a router to map ports. The `DUDE_HUB_TEST_*` knobs are honoured only in a test build; release, service and Docker builds ignore them and public mode refuses to start if one is set. *Amends:* PD-049.

### Phase 31G implementation decisions

These decisions were taken while planning Phase 31G (recorded 2026-10-04), numbered from Milestone 700 (the plan's M695 slot moved when 31F grew); the phase shipped as Milestones 700–719. Each is current unless a later decision supersedes it.

**PD-069 — Encrypted backup format.** *Decision:* a backup is one file (`dude-hub-<UTC stamp>.dudebackup`) produced by a new portable package (`@dude/hub-backup`: no Node built-ins; the key-derivation function, the random source and the clock are injected, and the Hub supplies Node's Argon2id). A plaintext header carries only what a reader needs before it has a key: a magic string, `formatVersion`, `minReaderVersion`, the KDF name with its cost parameters and salt, the cipher name, the chunk size and a random 16-byte stream id. The payload is one stream sealed in 64 KiB chunks with XChaCha20-Poly1305 (`@noble/ciphers`): the nonce is the stream id plus an 8-byte chunk counter, and the associated data is the SHA-256 of the header plus a final-chunk flag, so reordering, truncation, header tampering and a wrong passphrase all fail authentication. Inside the stream sit the manifest and the files. The manifest (inside the encryption, never plaintext) holds `formatVersion`, `minReaderVersion`, `createdAt`, the Hub version, the source `hubInstanceId`, `authorityEpoch`, the database `schema_version` and `min_reader_version`, a `forTransfer` flag, and each file's name, size and SHA-256. Readers refuse a `minReaderVersion` above their own and a database `min_reader_version` above their schema. The key is Argon2id (64 MiB, 3 passes, 1 lane, 32 bytes) over the NFKC-normalized passphrase with a per-file random salt (PD-074 describes the one exception). The passphrase is never stored, written to a file, put on a command line or audited; the UI and CLI state that losing it makes the backup unrecoverable. *Alternatives considered:* a recovery key file (a second secret to lose); a tar or zip container (no authenticated ordering). *Consequences:* the library works on whole buffers per file (a Hub database is small) and records a documented size ceiling.

**PD-070 — What a backup contains and what it deliberately does not.** *Decision:* the contents are the canonical database taken with `VACUUM INTO` (a transactionally consistent single file), scrubbed in the copy of transient state (`sessions`, `device_tokens`, `challenges`, `pairing_codes`, `setup_state`, and the meta keys `csrf_key`, `alerts_seen_seq`, `hub_addresses`, `reachability_last`, `acme_last_attempt` and the `revoked_attempt:*` throttle keys), plus `hub.json`. The audit log is a table in the database, so it travels with it. TLS certificates, the local CA key, the ACME account key and any DPAPI-protected material are never included: they are machine-bound and a restored Hub issues its own identity. `throttle` and `ip_blocks` are kept. The manifest lists file hashes and counts only; no credential, token or key appears in it, and the database holds only the hashes and public keys it already holds. Restore clears the same transient state again, the per-device sync cursors (`device_sync_state`, because every device re-pairs and reconciles) and the TLS tables (`tls_pins`, `tls_pin_acks`, `tls_proxy_pins`, `tls_proxy_pin_acks`) so a restored Hub starts with a fresh trust root. *Consequences:* a restore always needs device re-pairing (PD-072).

**PD-071 — Authority epoch, instance identity and fencing.** *Decision:* the Hub keeps `authority_epoch` (a positive integer, `1` when absent, in `meta`) and `authority_state` (`active` or `transferred`). Restore generates a new `hub_instance_id` and sets the epoch to the backup's epoch plus one. The epoch is reported in `hello`, the device token response, the realtime welcome and the sync responses (all optional fields, so there is no protocol version bump and an older Hub reads as epoch 1). A device or browser refuses a Hub whose epoch is lower than the highest it has seen and treats a different instance id as a different Hub (PD-073); the instance id is the second guard when two restores from one backup land on the same epoch. `backup create --for-transfer` writes and verifies the backup, then retires the Hub: `authority_state` becomes `transferred`, it answers `hello` and status but refuses sign-in, sync, web record routes and pairing, and shows a transferred banner. `backup reactivate` (elevated, two-step) returns a retired Hub to service and bumps its epoch. A backup that was not made with `--for-transfer` restores only after the operator types `THE OLD HUB IS GONE`, because the old Hub may still be answering. *Alternatives considered:* automatic failover and leader election (deferred in the PRD); a wall-clock fencing token (clock trust); reusing the old instance id (two Hubs with one identity).

*Amendment (2026-10-04, Milestones 710 and 713):* the transfer fence answers 503 `hub-transferred` (an error code added to `HUB_ERROR_CODES`; `isHubTransferredError` in `@dude/api-client`) from the first `onRequest` hook, before the IP block, rate limit and authentication, and closes realtime sockets with code 4004. `GET /api/v1/hello` (which reports the state) and static assets stay available, so a browser can still load the page that explains the move. The browser keeps a local-only authority record (`__device__:hubAuthority`: instance id and highest epoch seen) and refuses a transferred Hub or a lower epoch at boot, and a running page locks on a 503 `hub-transferred` or a 4004 close; sign-out wipes the record.

**PD-072 — Restore model.** *Decision:* restore is an elevated offline CLI action (`dude-hub backup restore --file <path> [--data-dir <dir>]`), refused while a Hub is running on that data directory and, for a non-empty directory, without the phrase `REPLACE HUB DATA` (the existing database and configuration are moved to `backups/replaced-<stamp>/` first, never deleted). It follows the purge pattern: a preview decrypts and validates the file and prints the source, epoch, counts and whether it was made for transfer, then stores a hashed single-use token bound to the file hash and manifest digest, and apply requires that token. The passphrase is read from a no-echo prompt, standard input or `DUDE_HUB_BACKUP_PASSPHRASE`, never a flag. Restore writes the database, applies the migrations up to the running Hub's schema, clears transient state and the TLS tables, assigns the new instance id and epoch, marks every non-revoked device `needs_re_pair` (Hub migration 0008) and revokes its key, writes `hub.json` with public mode and reverse-proxy mode off (names and port are kept; the operator re-enables exposure with the usual elevated commands) and audits `backup.restored`. Owner credentials and recovery-code hashes are restored, so the owner signs in with the old password. Re-pairing a device attaches its new key to its old row through a pairing code created for that row. *Consequences:* a restored Hub never exposes itself to the Internet until the readiness gate passes again.

*Amendment (2026-10-04, Milestone 708):* `webRoot` is dropped from the restored `hub.json` along with the exposure, proxy, ACME and schedule settings (only the port and the configured names are kept). `needs_re_pair` applies to desktop device rows only: a browser row is not marked and the browser simply signs in again. `backup.restore-previewed` and `backup.restored` are both written at apply, because an offline preview has no database to audit into.

**PD-073 — Devices reconcile with a preview; nothing is deleted silently.** *Decision:* a device stores the Hub's `authorityEpoch` (device-store migration 0005) next to the instance id it already stores and checks both on `hello`, on every token and on the realtime welcome. On a transferred Hub, a different instance id, a lower epoch, or a stored cursor ahead of the Hub's head revision, it stops syncing before any push or pull (a `needs-reconcile` blocked phase with the reason), keeps its local data and outbox and takes a recovery snapshot once. The owner then reconnects: the device re-enrolls with a pairing code (the re-pair code, or a new Hub's ordinary code, which carries the Hub's URL and pin so the URL changes with it), local bookkeeping resets without touching entities or the outbox, and the existing first-sync preview offers Merge, Use Hub or Keep local. Independently, the rebase that deletes acknowledged local entities missing from a Hub snapshot is made safe: an entity whose acknowledged revision is above the snapshot's `asOfRevision` is un-acknowledged and kept (the Hub regressed), and a rebase that deletes anything takes a recovery snapshot first. *Alternatives considered:* trusting the Hub's snapshot (the current silent behavior); wiping the device on mismatch.

*Amendment (2026-10-04, Milestone 705):* a regressed entity is **not** un-acknowledged. When the rebase finds an acknowledged local entity newer than the snapshot's `asOfRevision`, it aborts untouched, the pull cursor does not move and the persisted `sync_reconcile_required` flag (`history-regressed`) blocks sync until the device is reconnected (together with `cursor-ahead` and `epoch-lower`, the other two reasons). A rebase that legitimately deletes anything takes a `rebase` recovery snapshot first.

*Amendment (2026-10-04, Milestones 712 and 717):* `hub.reconnect` is allowed from `offline`, `connecting`, `authority-changed`, `untrusted-tls`, `revoked` and `incompatible` (or while the reconcile flag is set) but never from `online` or standalone. `offline` and `connecting` were added in 717 because a device whose Hub moved to a new address while the old one is gone only ever sees its Hub as offline and was otherwise forced to unenroll.

**PD-074 — Operations: manual and scheduled backups, retention, consequence classes.** *Decision:* `backup create`, `backup create --for-transfer`, `backup reactivate`, `backup schedule set|off|status` and `backup list|verify` are elevated CLI commands over admin-pipe methods (restore is the offline command of PD-072). `create`, `--for-transfer` and `reactivate` use the Hub's ConfirmationStore two-step (the preview names the target file, its folder and whether it is on the same machine as the Hub; apply writes it). Each of create, transfer, reactivate and restore has a confirmation-boundary spec registered with the high-consequence gate, is tagged with a consequence class (`filesystem-write` and `secret-management` for create; transfer and reactivate add `system-config`; restore adds `database-write`) and is audited (`backup.created`, `backup.transferred`, `backup.reactivated`, `backup.restore-previewed`, `backup.restored`, `backup.scheduled`, `backup.pruned`). No sync route and no restore path can mint a confirmation token. The passphrase reaches the Hub over the local owner-only admin pipe at apply time and is zeroed after use; the audit sanitizer already refuses `pass`-named keys. The target is a user-chosen folder (default `<root>/backups`, flagged in every preview and in the UI as the same machine as the Hub, so no protection against disk loss). A schedule (interval in hours, folder, retention count) keeps the folder, interval and retention in `hub.json` and a **DPAPI-protected derived key, never the passphrase**, so unattended runs can encrypt: every scheduled file reuses that derived key and the salt it was derived with, with a fresh random stream id, so a restore with the passphrase re-derives the same key from the salt in the header. Retention deletes only files this Hub wrote under its own name pattern, never the newest, and does not run when the latest backup failed its verification. A schedule can be set only from the elevated CLI; the owner UI is view-only (PD-060). *Consequences:* the stored derived key is as strong as DPAPI LocalMachine protection, and the UI says so; a derived key stored on the Hub is the one deliberate exception to "the secret is never stored" and it is scoped to scheduled backups only.

*Amendment (2026-10-04, Milestones 706 and 710):* `backup reactivate` carries the transfer consequence classes (`filesystem-write`, `secret-management`, `system-config`) and its preview writes no audit event (the closed audit list has no event for it). `backup.create.apply` validates the folder and the passphrase before it consumes the confirmation token, so a typo does not spend the preview. The scheduler retries a failed run after the smaller of the interval and 6 hours, and `backup_last` is cleared on restore (a restored Hub has taken no backup yet).

### Phase 31H implementation decisions

PD-075–PD-083 govern the Android shell and durable sync work beginning at Milestone 720. The exact baseline, dependency compatibility pins and implementation decisions are recorded in [Phase 31H decisions](../delivery/PHASE31H_PLAN.md); verified results and outstanding exit gates are in [Phase 31H acceptance](../delivery/PHASE31H_ACCEPTANCE.md).

| Decision | Scope |
|---|---|
| PD-075 | Expo SDK 57 / React Native 0.86 / React 19.2, Hermes, JDK 17, API 29 minimum and compile/target API 36 |
| PD-076 | Separate DUDE Preview identity, local prebuild/Gradle, no hosted build or OTA |
| PD-077 | Compiled shared exports and enforceable mobile host/engine boundaries |
| PD-078 | Native Keystore-wrapped signing, dedicated TLS pinning, explicit pairing and memory-only tokens |
| PD-079 | Hub category filtering before serialization and capability-required favorites/settings consent |
| PD-080 | Isolated SQLite contexts, exclusive transactions, claimed outbox identities and per-context shared ceiling |
| PD-081 | Foreground-only Android driver, shared policies/limits and guarded staged snapshot recovery |
| PD-082 | Credential-free recovery, retained archives and confirmation-bound lifecycle operations |
| PD-083 | Protected signed preview packaging, existing release writer and evidence-bound phase closure |

The Android-inclusive DUDE 2.0 gate remains 31I. Local compilation or automated tests alone do not establish physical-device or protected signing acceptance. Phase 31H's automated scope is implemented; its owed physical, signing and accessibility passes are carried into the 31I final gate (PD-084).

### Phase 31I implementation decisions

PD-084–PD-098 govern the initial Android tool set and the DUDE 2.0 gate beginning at Milestone 729. The locked tool list, reserve and swap rule, host facilities, off-thread requirement and milestone map are recorded in [Phase 31I decisions](../delivery/PHASE31I_PLAN.md); evidence will be recorded in the Phase 31I acceptance document at the acceptance-evidence milestone (planned as 783, 785 as built). The as-built milestone map and deviations are in the plan.

| Decision | Scope |
|---|---|
| PD-084 | Single final gate: 31H's automated scope implemented, its owed passes carried into the 31I/DUDE 2.0 gate |
| PD-085 | Locked 40-tool list, bespoke-screen set, reserve list and recorded swap rule |
| PD-086 | Mobile-owned declarative kit plus bespoke screens calling engine functions, lazy per-tool chunks only |
| PD-087 | Fixed polyfill set through `EngineHostPorts`; unavailable facilities fail explicitly; no xxhash on mobile |
| PD-088 | Heavy tools must run on a worklets worker runtime or be swapped for a reserve tool |
| PD-089 | Manifest `local` preferences persist and sync as settings; session inputs memory-only; 5-minute background wipe |
| PD-090 | Copy, Share and SAF save on every output; SAF/Photo Picker input; storage and media permissions stay blocked |
| PD-091 | Share-to-DUDE inbound with size caps, Smart Paste suggestions, never auto-run, persisted or synced |
| PD-092 | Camera scanning, `qrcode` and bwip-js generation (replacing `jsbarcode` on all surfaces), portable scan classification, new `device-info` tool |
| PD-093 | Runnable-first catalog, local-only Recents, native controls and generated "Also on Android" badge |
| PD-094 | On-device Maestro journeys on API 29/API 36 every push plus physical phone, with engine-sourced expected values |
| PD-095 | Root version becomes 2.0 only at the final milestone (planned as 784, 786 as built) after every Definition of Done item has evidence |
| PD-096 | NFC, BLE, camera OCR, network diagnostics, pipelines/Smart Paste page, background work and iOS deferred to Phase 91 (amended 2026-12-07, PD-186: one capture-only WorkManager job; replica sync stays foreground-only) |
| PD-097 | Owed 31B–31G manual passes executed in the close-out through a guided script |
| PD-098 | Missing-Keystore and corrupt/full-storage Android failure cases are carried forward as automated-only at DUDE 2.0 (they need a rooted or debuggable build) |

As built, PD-090 and PD-091 resolve to a 2 MiB default because manifest `fileInput` has no size field, PD-092's scan classification is new portable code rather than a move and desktop Device Info uses one new read-only IPC (`dude:deviceInfo:osFacts`), and no PD-085 reserve swap occurred. See the [deviations](../delivery/PHASE31I_PLAN.md#deviations-and-implementation-notes).

### Phase 31J implementation decisions

PD-099–PD-115 govern Hub collaboration and realtime depth beginning at Milestone 787; the phase closed at Milestone 815 (2026-10-24). They are recorded in full in [Phase 31J decisions](../delivery/PHASE31J_PLAN.md), with the as-built milestone map and deviations; verified results, the owed physical and installed passes and the close-out are in [Phase 31J acceptance](../delivery/PHASE31J_ACCEPTANCE.md).

| Decision | Scope |
|---|---|
| PD-099 | Yjs only for scratchpad snippets, user-script bodies and Markdown Workspace Hub rooms |
| PD-100 | Separate authenticated `/api/v1/collab` socket with binary y-protocols frames; one WebSocket registration; protocol 3 gates new events |
| PD-101 | Hub-persisted, compacted Y.Doc materialized into the existing sync record through `commitCanonical` |
| PD-102 | Non-Yjs edits merged three ways against the stored base; opt-in `merged` push result; text and keyed-list merge3 rules. As built, `mergeText3` is dependency-free (a code-point Myers diff), not diff-match-patch |
| PD-103 | Collaboration requires the same category consent as sync; new `collab-documents` category off by default; Hub-rewritten awareness identity |
| PD-104 | Ephemeral Markdown Hub rooms (8 × 8, closed 5 minutes after empty); "Keep on Hub" documents never auto-expire; relay unchanged |
| PD-105 | 30-day snapshot history, restore as a forward edit, compaction and backup inclusion |
| PD-106 | Desktop renderer holds the Y.Doc; the Agent relays opaque frames behind its authority gate |
| PD-107 | CodeMirror 6 and `y-codemirror.next` on every host, lazily loaded and token-themed, in `apps/web` only |
| PD-108 | Presence for every principal; ephemeral awareness; opt-in, memory-only active-tool presence |
| PD-109 | Persisted Hub notifications from a closed producer list, deduplicated, with their own retention |
| PD-110 | Per-device notification-reader grant; opt-in desktop OS notifications. As built, the grant does not open `GET /api/v1/jobs` (reading the job list needs the owner) |
| PD-111 | Notification bell as shell exception #14 |
| PD-112 | Read-only job status for the Hub's existing timers; job execution stays in Phase 88. As built, there is no `job-status` event: a job run sends the contentless `owner-view-changed` topic `jobs` and views refetch |
| PD-113 | Live merges in open editors and contentless `owner-view-changed` topics; no record content on `/api/v1/realtime` |
| PD-114 | Hub collaboration is environment infrastructure behind `HUB_COLLAB`, not a platform capability |
| PD-115 | Exit gate suites and drills, plus the owed physical and installed passes |

As built (see the [deviations](../delivery/PHASE31J_PLAN.md#deviations-and-implementation-notes)): PD-112 has no `job-status` event (`owner-view-changed` topic `jobs` instead); PD-102's `mergeText3` is dependency-free rather than built on diff-match-patch; PD-110's notification-reader grant opens the notification routes, `notification` events and the `notifications` view topic but not `GET /api/v1/jobs`; and the `markdown-doc` codec is not journaled on devices, so a desktop keeps a Markdown document or room as a local draft after the 10-second grace (PD-106). The milestone numbers differ from the plan (history is 809a and 810, the exit suites 812 and 813, documentation 814 and the acceptance close-out 815). The collaboration limitations carried forward (the scratchpad `drawerExpanded` conflict dialog, the `audit:prod` advisories and the bundle budget warnings) and the nine owed passes are in the [acceptance close-out](../delivery/PHASE31J_ACCEPTANCE.md#milestone-815-close-out).

### SaveSphere program decision — 2026-10-25

The product owner widened DUDE's product scope. Besides being a personally owned developer environment, DUDE becomes the owner's **personal knowledge system**. The owner's information was scattered across Samsung Notes (S Pen handwriting), Evernote, OneNote, WhatsApp and Teams messages to self, Instagram and TikTok saves, email chains, and folders on several computers. The owner wants a single place to capture, preserve, organize and retrieve it, and wants that place to replace Samsung Notes, Evernote and OneNote for everyday notes. The result is **SaveSphere**: a Hub-backed shell destination, served with the rest of DUDE from the owner's own domain and signed in with Google. An earlier standalone SaveSphere codebase is discarded; only its feature set is kept as reference.

The decision is planned, not delivered. It is recorded at Milestone 828 as PD-116–PD-140 in [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md) and scheduled as Phases 32-SS1 to 32-SS6 before Phase 32 ([Roadmap](../delivery/ROADMAP.md#savesphere-program)). What it changes and what it keeps:

- **Boundaries unchanged.** Every item in [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries) still stands. The Hub remains user-owned (no DUDE-operated hosted service). Cloud AI, Google sign-in, the Cloudflare Tunnel and offsite backup destinations are optional, disclosed, owner-configured integrations. None of them becomes a mandatory dependency, and each has a no-third-party alternative (local providers, the password fallback, direct Public mode, local or standby backups).
- **Local-first refined, not reversed.** Utility inputs still stay local by default. Content the owner explicitly saves into SaveSphere is the consented exception, and that save is the disclosure.
- **Identity amended.** PD-027 is amended for Google OIDC as the primary owner sign-in (PD-121), and guest principals for shared SaveSphere content are planned in 32-SS6 (PD-139).
- **Scope ceiling.** New SaveSphere capabilities enter scope only through dated decisions. PD-140 lists what stays out of scope.

| Decision | Scope |
|---|---|
| PD-116 | SaveSphere rebuilt inside DUDE; old codebase and data discarded; no importer from it |
| PD-117 | Phases 32-SS1 to 32-SS6 inserted after 31J; first SaveSphere release gate at the end of 32-SS5; Phase 32 after 32-SS6 |
| PD-118 | Hub provisioning: embedded SQLite, FTS5, vector index, content-addressed blob store behind a pluggable `BlobStore`, cache, durable job queue; no Docker or PostgreSQL |
| PD-119 | One host on the owner's bare domain with path routes; `www` redirect; ingest API as a token-only path; `save@<domain>` |
| PD-120 | DUDE-managed, remotely managed Cloudflare Tunnel by default (supervised `cloudflared`, owner-pasted connector token, no API token), direct Public mode as the alternative; same readiness gate with tunnel-aware blockers; devices use public-CA trust for the tunnel domain and only the loopback hop is pinned; edge-TLS disclosure (amended 2026-10-27) |
| PD-121 | Google OIDC primary owner sign-in with linked accounts; password and recovery codes as fallback; amends PD-027 |
| PD-122 | Every page and API behind sign-in; static assets public, API, websocket and admin routes gated by an allowlist, SPA guard for tool pages; GitHub Pages companion stays anonymous (reworded 2026-10-27) |
| PD-123 | Hub on the owner's PC; downtime accepted and mitigated (two-step power policy change, precached Hub-offline page); manual warm standby pulling backups; failover stays Phase 96 (reworded 2026-10-27) |
| PD-124 | Backup v2: streaming and chunked, no 512 MiB cap, covers the blob store, four destination kinds, passphrase key model; 7/4/6 retention, verify-on-write, monthly drill, overdue at 2x, standby pull, Drive and OneDrive cut line (amended 2026-10-27) |
| PD-125 | SaveSphere is shell exception #15 at `/savesphere`; `/` stays DUDE Home with SaveSphere panels; no new category |
| PD-126 | Full replicas on desktop and Android with outbox and Yjs; PWA capture queue and read cache |
| PD-127 | Electron Windows, Android Expo with Kotlin modules, Linux via PWA until Phase 39; office PC web-first with opt-in employer Graph (amended 2026-12-07, PD-192/PD-193: employer-tenant Graph is first-class in 32-SS3, always an explicit owner act; amended 2026-12-10, PD-222/PD-228: the 32-SS4 Kotlin modules are `dude-devtools-ink` and `dude-devtools-scanner`) |
| PD-128 | Item model with types, properties and database views, notebooks, tags, links and graph, tasks, journal, flashcards, block IDs |
| PD-129 | Rich text on Yjs, S Pen and Windows-pen ink, PDF annotation layer, infinite canvas (amended 2026-12-10, PD-221: ink is editable on any pen-capable surface including Hub web, with a finger or mouse toggle; PD-223: hybrid notes are `inkBlock` and `image` nodes; PD-226 and PD-227: the annotation layer and the real-annotation export; PD-233: the canvas engine is our own on Yjs) |
| PD-130 | Tiered version history; originals never thinned; 30-day trash; step-up purge |
| PD-131 | Capture channels, including email, watched folders and the video "Archive original" toggle (refined 2026-12-07 by PD-184, PD-189, PD-190: one capture envelope, token scopes, SSRF-safe fetcher; Archive original needs an owner-installed `yt-dlp`, PD-191) |
| PD-132 | Official channels only for messaging and social sources; Samsung Notes by PDF + OCR; the shared import framework (refined 2026-12-07 by PD-197: ten importers, imports land in a review collection and skip the inbox; Samsung Notes OCR moves to 32-SS4; refined 2026-12-10 by PD-231: a fidelity pass with a vector-ink recovery spike, falling back to OCR, and `.sdocx` stays a stretch item) |
| PD-133 | Live two-way Markdown folder mirror, external-editor round-trip and open export (refined 2026-12-07 by PD-195 and PD-196; the Android `ACTION_EDIT` half moves out of 32-SS3) |
| PD-134 | Confidence-gated AI organization; owner choices pinned; AI never deletes, merges or rewrites owner text |
| PD-135 | Pluggable Hub AI provider; provider choice and local-versus-cloud processing deferred to 32-SS5 planning (amended 2026-12-10, PD-229: 32-SS4 picks the local OCR and handwriting engines and builds the provider interface with an empty cloud slot; whether a cloud adapter is used stays 32-SS5) |
| PD-136 | Copilot: hybrid search, cited answers, summaries, related items, resurfacing |
| PD-137 | Reminders and resurfacing on Home and the bell, Android push, email digest and desktop notifications |
| PD-138 | Server-side encrypted vault with its own key and step-up unlock; not an autofill password manager |
| PD-139 | 32-SS6 guests and public read-only links; owner stays sole admin |
| PD-140 | Scope grows only by dated decision; explicit out-of-scope list (dated entries of 2026-12-07 for 32-SS3 and 2026-12-10 for 32-SS4) |

### Phase 32-SS1 implementation decisions

PD-141–PD-154 govern the Hub platform work for SaveSphere beginning at Milestone 829 (2026-10-27); the phase is in progress. They are recorded in full in [Phase 32-SS1 decisions](../delivery/PHASE32SS1_PLAN.md) with the milestone map (829–857) and deviations. This is also the dated PD-140 scope entry for the additions listed in the [program decisions](../delivery/PHASE32SS_PLAN.md#dated-scope-entries-pd-140): public-CA trust mode for the Agent, desktop and Android, the standby pull grant, the power policy change, ingest-token scrub and reissue, the Hub-offline page and the Hub-internal job queue. PD-064, PD-120, PD-122, PD-123 and PD-124 were clarified or reworded in place at the same milestone.

| Decision | Scope |
|---|---|
| PD-141 | Windows first; Docker keeps storage, queue, uploads and backup v2, and documents tunnel, power policy and vector search as Windows-only; no new workspace packages |
| PD-142 | Tunnel credential is an owner-pasted connector token in a new DPAPI Hub secrets module; `cloudflared` hash-pinned, token in env only; ingress lives in the Cloudflare dashboard; no API token (PD-064 intact) |
| PD-143 | Public-CA trust for the tunnel domain on Agent, desktop and Android; only the loopback hop pinned; tunnel-aware readiness; elevated `network tunnel on\|off`; `www` redirect |
| PD-144 | Gating rule: static assets public, API, websocket and admin gated by a documented allowlist, SPA guard for tool pages, enumerate-and-probe spec, narrow OIDC callback exemption, precached Hub-offline page |
| PD-145 | Google OIDC on `jose` with PKCE, bound by `sub`, multi-account link with step-up; password sign-in can never be disabled |
| PD-146 | Separate `savesphere.db` with its own migrations, no `ATTACH`, `audit_outbox`, every table classified scrubbed or kept |
| PD-147 | Hub-internal durable queue with isolated workers (exe re-spawn); privileged execution stays Phase 88; vector slot and `sqlite-vec` load proof, otherwise "vector unavailable" |
| PD-148 | Content-addressed blob store with two-step GC; resumable 8 MiB uploads with no fixed cap; S3 blob tier deferred |
| PD-149 | Ingest scaffold only (token class, bucket, audit, `ping`); ingest tokens scrubbed on restore and reissued |
| PD-150 | Backup v2 format and engine; destination order; 7/4/6 retention, verify-on-write, monthly drill, overdue at 2x; Drive and OneDrive may slip |
| PD-151 | Warm standby pulls encrypted chunks over a device-token route behind a per-device, step-up, audited grant; promotion with `--old-hub-gone` |
| PD-152 | Power policy detected with `powercfg`; two-step elevated change with revert; re-checked on start |
| PD-153 | Idempotent `dude-hub provision`, desktop wizard over stdin, read-only Hub-web status; backup creation and scheduling stay on the elevated pipe |
| PD-154 | Automated exit gate plus a guided owner script; SS1 complete with owed live passes; Android in SS1 |

### Phase 32-SS2 implementation decisions

PD-155–PD-180 govern the SaveSphere Notes Core work beginning at Milestone 860 (2026-10-31); the phase is complete at Milestone 888 (2026-12-07) with its live passes owed ([acceptance](../delivery/PHASE32SS2_ACCEPTANCE.md)). They are recorded in full in [Phase 32-SS2 decisions](../delivery/PHASE32SS2_PLAN.md) with the milestone map (860–888), the [as-built summary](../delivery/PHASE32SS2_PLAN.md#ss2-as-built-summary) and the deviations. This is also the dated PD-140 scope entry for the additions listed in the [program decisions](../delivery/PHASE32SS_PLAN.md#dated-scope-entries-pd-140): the vault recovery key, the Android vault token, verified re-import and the vault export passphrase, the opt-in web read cache, the SaveSphere sync category and replica database, math in the editor, three new packages and owner-reachable blob garbage collection through step-up purge. PD-053 is amended for SaveSphere only, the as-built PD-099 constraint is resolved without changing `@dude/collab-doc`, and PD-126, PD-130, PD-133 and PD-138 were reworded in place at the same milestone.

| Decision | Scope |
|---|---|
| PD-155 | Sequencing: decisions, spikes with a go/no-go, Hub store, web, history and trash, desktop, Android, vault, export; failed proofs recorded, not worked around |
| PD-156 | Item types: Note, File, and vault Secure note, Credential and ID record; type immutable (amended 2026-12-07, PD-182: `bookmark` added in 32-SS3; amended 2026-12-10, PD-218: `canvas` added in 32-SS4) |
| PD-157 | New packages `savesphere` (no Yjs), `savesphere-doc` (Yjs, Hub, web and editor only) and `savesphere-editor` (browser-only); `@dude/collab-doc` stays PD-099-only |
| PD-158 | SaveSphere's own sync tables and endpoints, three channels (metadata outbox with its own field-merge rules, numbered Yjs updates over a socket or HTTP batch, blobs with Range), writer-supplied derived data, migrations 0006–0013 and `dude.db` 0014 as decided; as built `savesphere.db` runs 0006–0014 (export is 0013, import 0014) and `dude.db` 0014 is `vault_tokens` |
| PD-159 | Conflicts: Yjs bodies merge, metadata `merge3`, unmergeable becomes a `conflict-of` copy flagged `needs_review`, an edit to a deleted item keeps it in the trash with the edit applied |
| PD-160 | A "Needs review" list on the destination and Home replaces the inbox flag until 32-SS3 (superseded 2026-12-07 by PD-183: the inbox folds it in as a tab) |
| PD-161 | Document ceiling 4 MiB state and 256 KiB per update, confirmed by measurement at Milestone 861; bulk inserts split by the writer into 64 KiB transactions; 413 `doc-too-large` and `update-too-large`; amended 2026-12-10, PD-219 and PD-233: ink counts against the ceilings (4,000 strokes per container and 3 MiB of encoded ink per note, from the Milestone 963 spike) and a `canvas` document keeps 4 MiB (Milestone 966 spike: 10,000-element cap, no amendment filed) |
| PD-162 | Block-ID rules: assigned at creation, kept through edit, move and merge, second half of a split new, paste collisions regenerated, duplicates repaired on open |
| PD-163 | Editor scope is all of PD-129 rich text, including lazy offline-cached math (KaTeX), in `apps/web` only |
| PD-164 | Save-state vocabulary: locally saved, pending upload, saved to Hub, failed (web omits locally saved) |
| PD-165 | History: all idle snapshots 90 days, one per day to one year, one per month; owner-adjustable within floors; originals never touched |
| PD-166 | Idle snapshot after 5 minutes of quiet, at most once per 5 minutes; restore forks a snapshot, forward transaction, `pre-restore` snapshot first |
| PD-167 | Trash expiry only marks `purge_eligible`; deletion by previewed step-up bulk purge, bypassing the blob-GC grace for its own SHAs, the first owner-reachable blob-GC trigger |
| PD-168 | FTS5 `unicode61`, ranked, prefix; trigram only on measured need; vault never indexed; 50,000-item p95 under 200 ms |
| PD-169 | Desktop replica is a separate Agent-owned `savesphere-replica.db`; the Agent stores Yjs updates as opaque bytes and never imports Yjs |
| PD-170 | Replica history list, compare and restore are online-only |
| PD-171 | New "SaveSphere" sync category, off until enabled, 31D first-sync preview and budget prompt; the vault is never in it |
| PD-172 | Web read cache amends PD-053 for SaveSphere only: opt-in per browser, IndexedDB, recent and pinned, wiped at sign-out, device reset and 401, vault never cached |
| PD-173 | Android editor is a bundled offline WebView hosting Tiptap and Yjs over a message bridge; fallback is read-only rich text plus plain capture |
| PD-174 | Android attachments view and download only, no new permissions, foreground-only sync; budgets 10 GiB desktop and 2 GiB Android with LRU (amended 2026-12-07, PD-186: captures attach files from the phone; one capture-only WorkManager job) |
| PD-175 | Vault: DPAPI primary wrap plus a one-time printable recovery key wrapping a second copy of the data key; XChaCha20-Poly1305; step-up and idle lock |
| PD-176 | Vault notes are encrypted whole records, last-writer-wins, about 10 ciphertext revisions, no Yjs, no passages, no offline editing |
| PD-177 | Android vault access through a short-lived, memory-only, vault-scoped bearer after password re-entry; purge stays desktop and web only (as built, Hub web only: the desktop replica adapter has no purge) |
| PD-178 | Vault export needs step-up, an unlocked vault and an export passphrase; the manifest records the vault part |
| PD-179 | Export (Markdown, structure JSON, originals, checksummed manifest) plus verified re-import of DUDE's own format; third-party importers stay 32-SS3 |
| PD-180 | Automated exit gate, guided owner script, live passes owed and not gating 32-SS3 |

### Phase 32-SS3 implementation decisions

PD-181–PD-204 govern the SaveSphere Capture and Inbox work beginning at Milestone 889 (2026-12-07); Milestone 889 recorded the decisions and changed documentation only, the spikes (Milestones 890–892) ended in a go for all three tracks, and the phase is complete at Milestone 924 (2026-12-12) with the owner's real-export runs and its live passes owed ([acceptance](../delivery/PHASE32SS3_ACCEPTANCE.md)). They are recorded in full in [Phase 32-SS3 decisions](../delivery/PHASE32SS3_PLAN.md) with the milestone map (889–924, three tracks), the [as-built summary](../delivery/PHASE32SS3_PLAN.md#ss3-as-built-summary) (the status of every decision below, the deviations and the known limitations) and the per-milestone entries. Where an as-built entry contradicts the wording below, the entry wins; the rows marked "as built" name the amendments. This is also the dated PD-140 scope entry for the additions listed in the [program decisions](../delivery/PHASE32SS_PLAN.md#dated-scope-entries-pd-140): the `bookmark` type, the inbox fields, the SS2 export and import screens pulled into 32-SS3, employer-tenant Graph as first-class, and the moves out of scope (the Android `ACTION_EDIT` round-trip, DOCX and EPUB extraction and thumbnails, and OCR to 32-SS4). PD-053, PD-096, PD-127, PD-131 to PD-133, PD-156 and PD-160 were amended or refined in place at the same milestone.

| Decision | Scope |
|---|---|
| PD-181 | Sequencing: decisions, three spikes with a go/no-go, then Track A capture core, Track B mail and folders, Track C import and mirror, each gated; failed proofs recorded, not worked around |
| PD-182 | `bookmark` added to the closed item-type enum (table rebuild in all three stores); conversations and email threads are notes with `source_meta`; PDF imports are file items (as built: images are `[image: name]` attachment links, an editor `image` node is deferred (dated PD-140 entry); migrations 0015, desktop replica 2, Android 3); amended 2026-12-10, PD-223: the `image` node deferral is closed in 32-SS4 |
| PD-183 | Inbox: `inbox_at`, `inbox_reason` and `snoozed_until` on items; Needs review folded in as a tab; replicas triage offline (last-writer-wins) (as built: the inbox UI is Hub web only, the replicas hold and sync the fields without a view) |
| PD-184 | One `CaptureEnvelope`, one Hub `CaptureService`, three credentials (owner, device, ingest token); the Hub builds every document; receipts make replays idempotent; local queue first; no channel writes into the vault (as built: ingest receipts are scoped by token, the five server-side channels are refused on the public routes) |
| PD-185 | Exact dedupe by SHA-256, normalized URL, Message-ID and source ID: bump the original, log "seen again", never merge |
| PD-186 | Android capture: separate SaveSphere share path with a file-based queue, widget, Quick Settings tile, one capture-only WorkManager job; `WAKE_LOCK` and `RECEIVE_BOOT_COMPLETED` accepted, `FOREGROUND_SERVICE` stripped (amends PD-096 for captures) (as built: a native Kotlin WorkManager worker (headless JS rejected), a launch trampoline, two share targets kept; device verification owed) |
| PD-187 | PWA share target and capture queue on the Hub build only: own encrypted IndexedDB, warn-then-wipe at sign-out (amends PD-053 for the queue) (as built: sign-out offers Export, Cancel or Sign out and delete, a different owner's queue is held and offered Export or Discard) |
| PD-188 | Quick capture: desktop global hotkey window and tray, `GlobalDropRouter` target, Agent capture queue; web palette command, Home panel and drop zone |
| PD-189 | Ingest scopes `ingest:capture`, `ingest:upload` and `ingest:mail`; rates revised; token screen; bookmarklet through the Hub's own capture page; exact extension-origin allowlist for CORS (as built: the mail bucket is 30 per minute (not 120); the token and origin screens were built in Milestone 900) |
| PD-190 | Shared SSRF-safe fetcher (`apps/hub/src/net/safe-fetch/`), link metadata and a readable-text snapshot as a derived artifact that enters FTS (as built: `linkedom` and an allowlist converter, no DOMPurify or `jsdom`; the fetcher returns a capped buffer) |
| PD-191 | "Archive original" runs only with a `yt-dlp` the owner installs; no cookies, closed host list, staging cap, result is a never-thinned original |
| PD-192 | One mail pipeline: Cloudflare Email Worker for `save@<domain>`, Gmail label watch, Microsoft Graph (personal and employer tenants) and IMAP; threads are notes; read-only scopes; owner-managed sender allowlist (as built: DKIM in its own worker kind, the raw `.eml` is an ordinary attachment, Microsoft has its own table, polling is the `mail.poll` queue schedule with no new Hub job id, six mail audit events; never run against real services) |
| PD-193 | Office-PC modes: web portal by default; a per-device Work device setting; employer-tenant Graph is the owner's explicit act |
| PD-194 | Per-device watched folders in Electron main with a journal and catch-up scan; sources are read-only; changes become new versions |
| PD-195 | Live two-way Markdown mirror in Electron main: chosen notebooks, standing authorization with confirmation-boundary spec, three-way merge, deletes to the trash and the Recycle Bin, conflict files, never an overwrite (as built: the renderer drives the initial sync, bookmark URLs are omitted from payloads, table alignment, image titles and soft breaks are lost, a user rename is undone by the next push) |
| PD-196 | External-editor round-trip on Windows desktops; the Android `ACTION_EDIT` half of PD-133 moves out of 32-SS3 (as built: delivered for Windows desktops, one-way after open; Android `ACTION_EDIT` moved out) |
| PD-197 | Import framework (stage, preview, commit, report; idempotent) and ten importers; imports land in a review collection and skip the inbox; export and import screens built (as built: all ten importers shipped; OneNote is Graph only, export is whole-library only) |
| PD-198 | Processing pipeline, 32-SS3 part: type detection, text extraction, derived artifacts into FTS; no OCR, DOCX, EPUB or thumbnails; amended 2026-12-10, PD-229 and PD-230: OCR and handwriting recognition are 32-SS4 with local engines, note attachments are extracted too, and transcription is 32-SS5 |
| PD-199 | New queue kinds, jobs, audit events, settings keys and data scopes (as built: queue kinds add `mail.poll` and `import.resolve-links`; `HUB_JOB_IDS` grew to 17 with `savesphere-import-staging-sweep` only; 19 audit events) |
| PD-200 | Security suites: ingest token, SSRF, mail, hostile archive, vault leak per channel, mirror confirmation boundary |
| PD-201 | Automated exit gate, the owner's ten real-export runs and owed live passes that do not gate 32-SS4 (closed at Milestone 924: automated gate recorded, real-export runs and live passes owed in `PHASE32SS3_ACCEPTANCE.md`) |
| PD-202 | As-built constraint resolutions: nine rows of the program table resolved by named decisions (confirmed by `savesphere-ss3-asbuilt-audit.spec.ts` (nine of nine hold)) |
| PD-203 | Inherited 32-SS2 gaps: export and import screens closed; `FLAG_SECURE`, desktop vault IPC, desktop purge and the bundle budget stay open (as built: the export and import screens are built (Milestone 913); the other four stay open and are recorded again in the as-built summary) |
| PD-204 | Document size rule for captured and imported text: bodies written with `applyDelta`; a note over 2 MiB of Markdown source (or 3.5 MiB encoded) is stored as a `file` item with the Markdown as the original (as built: a capture never becomes a file for size (plain-text fallback); mail has three section modes) |

### Phase 32-SS4 implementation decisions

PD-217–PD-239 govern the SaveSphere Ink and PDF work beginning at Milestone 962 (2026-12-10); Milestone 962 recorded the decisions and changed documentation only, the four spikes (Milestones 963–966, done 2026-12-10) ended in a go for all four tracks, and the phase was built by Milestone 997 (2026-12-13) with its closure gated on the physical device passes and the owner's real Samsung export ([acceptance](../delivery/PHASE32SS4_ACCEPTANCE.md)). They are recorded in full in [Phase 32-SS4 decisions](../delivery/PHASE32SS4_PLAN.md) with the milestone map (962–997: four spikes, then four tracks), the [as-built summary](../delivery/PHASE32SS4_PLAN.md#as-built-summary) and the per-milestone entries; where an entry contradicts the wording below, the entry wins. This is also the dated PD-140 scope entry for the additions listed in the [program decisions](../delivery/PHASE32SS_PLAN.md#dated-scope-entries-pd-140): the `canvas` type and document kinds, ink on Hub web, the `image` node, note-attachment OCR, the two Kotlin modules, the Hub recognition helper and the empty cloud slot, and replica derived passages. Out of scope: transcription (32-SS5), any cloud adapter, languages other than English, the `.sdocx` parser, a searchable-PDF export, annotation of non-PDF documents, offline editing on Hub web, and "Edit as ink" for recovered Samsung strokes (a later candidate). PD-127, PD-129, PD-132, PD-135, PD-140, PD-156, PD-161, PD-182 and PD-198 were amended or refined in place at the same milestone.

| Decision | Scope |
|---|---|
| PD-217 | Sequencing: decisions, four spikes with a go/no-go (ink, recognition, PDF and scanner, canvas), then Track A ink and hybrid notes, Track B PDF and scanner, Track C recognition and Samsung, Track D canvas, each gated; failed proofs recorded, not worked around |
| PD-218 | Document kinds (`note-body`, `canvas`, `pdf-annotations`) with a `doc_id`; `pdf_annotation_layers` keyed by the exact bytes; the `canvas` item type added in one table rebuild per store (`savesphere.db` 0026 and 0027, desktop replica 3, Android schema 4); item-keyed routes stay as aliases |
| PD-219 | Portable ink model: strokes in a keyed `Y.Map` per ink container (nested-map entries), 1/32-unit delta-of-delta Golomb-Rice point encoding (amended by the Milestone 963 spike, 2026-12-10), add-wins merge with erase and partial erase, a lasso transform that never rewrites points, `auto` colour, ink counted against the document ceilings with limits of 4,000 strokes per container and 3 MiB per note |
| PD-220 | One framework-free ink engine, `@dude/savesphere-ink`, and one renderer everywhere (the TypeScript port of the stock brushes, chosen at Milestone 963; the WASM stroke core is only a CI test oracle); Android wet strokes come from `androidx.ink` |
| PD-221 | Ink on every pen-capable surface (Android, the Windows app, Hub web in a browser), a per-device finger or mouse toggle, palm rejection, S Pen and Windows eraser buttons, undo in the Yjs `UndoManager` |
| PD-222 | Android: a local `dude-devtools-ink` Expo module with an `androidx.ink` wet layer over the WebView editor; the WebView commits and merges; bridge ink messages; no new permission |
| PD-223 | Hybrid notes: `inkBlock` and `image` nodes, paper backgrounds, shape snapping and convert-to-text; editor schema and bridge versions bumped together; Markdown export with SVG sidecars; "Show linked images inline" with preview and confirm |
| PD-224 | Handwriting recognition at write time, stored in the document beside the strokes (ML Kit Digital Ink on Android after a consent prompt, the Windows ink recognizer through `recognizeInk` on desktop, a Hub fallback job); vault ink recognized on the device only |
| PD-225 | `@dude/savesphere-pdf`: pdf.js on every client, lazy chunks on the web, a second locked WebView bundle on Android served by a native request interceptor (Milestone 965), the page outline panel, the viewer never navigates to the blob |
| PD-226 | The PDF annotation layer: a separate document per exact bytes, text markup, comments, text boxes, ink, eraser and lasso; the original is never rewritten; `annotation` passages |
| PD-227 | "Export annotated copy": a Hub worker job writing real PDF annotations as an incremental update with `@cantoo/pdf-lib` 2.11.1 (chosen at Milestone 965; pdf.js `saveDocument` writes 3 of 6 types), a "Flatten" option, a new linked `file` item |
| PD-228 | Android document scanner: a local `dude-devtools-scanner` module wrapping the ML Kit scanner from Google Play services, no new permission, the owner chooses at scan time between a new PDF item and pages added to the open note |
| PD-229 | Recognition engines on the Hub: the framework, Tesseract WASM as the default OCR on every host, the Windows `dude-recognizer.exe` helper for ink recognition, English only, and the cloud provider interface built with an empty slot (amends PD-135 for OCR and handwriting; amended by the Milestone 964 spike, 2026-12-10, which reversed the first ranking of Windows OCR first) |
| PD-230 | OCR coverage: images, note attachments, PDF pages without a text layer and scans; the backfill of "awaiting text recognition" and a recognition sweep for lost jobs (amends PD-198) |
| PD-231 | Samsung Notes PDF fidelity pass: a render check, vector-ink recovery into strokes if the spike says go, OCR as the fallback; `.sdocx` stays a stretch item (refines PD-132) |
| PD-232 | Search over handwriting, scans and annotations: closed passage kinds `ink`, `ocr` and `annotation`, "found in" results with a jump, and derived passages in the replica feeds (never for vault items) |
| PD-233 | The infinite canvas on our own engine, `@dude/savesphere-canvas`, over Yjs and the shared ink engine (tldraw and Excalidraw considered and rejected); the Milestone 966 spike gated it (go, with a transient drag layer, held remote updates during IME composition and a 10,000-element cap); the 4 MiB ceiling is kept |
| PD-234 | Live item cards: previews that open the item, a backlink, tombstones after a delete, vault rules, per-surface data sources |
| PD-235 | New queue kinds, jobs, audit events, settings keys, data scopes and dependencies; no new Android permission |
| PD-236 | Security suites: originals untouched, hostile input, vault leak, bridge and IPC fuzzing, confirmation boundaries for bulk actions |
| PD-237 | Closure: an automated gate, three physical device passes (S25 Ultra, a Galaxy Tab with S Pen, a Windows pen device) and the owner's Samsung run **gate the phase**; the 32-SS3 owed passes still do not |
| PD-238 | As-built constraint resolutions: the twenty rows of its table, including the program table's 32-SS4 rows, resolved by named decisions and each audited by `savesphere-ss4-asbuilt-audit.spec.ts` (Milestone 996) |
| PD-239 | Inherited gaps: the `image` node, recognition and its backfill, the extraction sweep, note-attachment extraction and replica search close; `FLAG_SECURE`, a desktop vault IPC, desktop purge, the bundle warning budget, the inbox views and transcription stay open |

**Implementation decisions made during the 32-SS4 build (not PDs; recorded at Milestone 997).** Each is in the named milestone's entry in the [plan](../delivery/PHASE32SS4_PLAN.md#deviations-and-implementation-notes); none changes a PD-217 to PD-239 decision's intent, and each narrows or corrects its wording.

| Date | Milestone | Decision |
|---|---|---|
| 2026-12-10 | 972 | "Show linked images inline" is an editor action (preview, confirm, one undoable transaction) with no Hub route; a device-credential attach route, `POST /replica/items/:id/attachments`, is added so the phone can finish an image or scan |
| 2026-12-11 | 972, 973 | The `image-links-upgraded` and `handwriting-model-consent` audit events are not built: no client-to-Hub audit path for SaveSphere UI actions exists and the Hub sees only an opaque document update; a stale `inktext:<blockId>` handwriting record is still indexed ("stale text beats none") |
| 2026-12-11 | 978 | Freehand ink needs a pen or the finger toggle, but text markup, comments and text boxes work with any pointer; one document-wide `Y.UndoManager` covers the PDF tools and the ink controller |
| 2026-12-11 | 979 | The Android PDF is served in place from the replica's blob file by a native `WebViewClient` wrapper answering one URL with byte ranges; the annotation layer is bound to the bytes by the attachment's SHA-256 (the page never holds all the bytes); a first open needs a connection |
| 2026-12-11 | 980 | The export's audit event is `savesphere.pdf-export-annotated` (not `annotated-copy-exported`); Flatten keeps an annotation it cannot burn (a link) instead of deleting all of `/Annots`; the job is a queue kind with no `HUB_JOB_ID` |
| 2026-12-12 | 981 | Scan pages added to a note are recorded as pending images on the phone (a deviation from "queued as note attachments") and the scanner's one non-exported component is a recorded security decision in the privacy test's allowlist |
| 2026-12-12 | 987 | Samsung vector recovery is triggered only for PDFs the Samsung Notes importer made, and its text is stored as `ocr` passages (an `ink` passage comes from strokes in a document), with the recovered strokes kept in a hidden derived layer never shown or searched |
| 2026-12-12 | 991 | The canvas drags selected elements on a transient layer, not through a store write per frame (the spike's drag case failed the GPU path); remote updates to a text element are held until `compositionend` |
| 2026-12-12 | 992 | The viewport-at-pen-down rule: an Android wet stroke on a canvas uses the viewport captured when the stylus goes down, and a gesture that changes the viewport cancels the stroke |
| 2026-12-12 | 993 | Card links are derived by a Hub indexer from the merged canvas document (`links` rows with `from_block_id` `canvas-card`, no new link kind, vault ids dropped), never from a client's word |
| 2026-12-12 | 994 | The desktop renderer RPC reaches a canvas by the document id `canvas:<itemId>` and no other kind; the canvas is a second, lazily loaded Android WebView bundle because the note bundle could not absorb it inside its budget (the budget was not loosened); "New canvas" is Hub web only; canvas text passages are `paragraph` derived rows the replicas derive themselves |
| 2026-12-13 | 996 | An `ink.recognize` job answers `already-recognized` when a record already covers the container's stroke hash; the SaveSphere bundle budgets are a `postbuild` script that fails if ink, PDF, canvas, Yjs or Tiptap code enters the entry closure; the Hub accepts a canvas merge past the 10,000-element cap and a client reports it |


### Discoverability and public presence decision — 2026-12-09

The product owner asked for DUDE to be findable and describable outside the app. At planning time the web build was a client-only SPA whose deep links answered HTTP 404, the README read as an engineering log, and several documents still claimed an MSIX/appx package that the Windows release does not contain (the appx target was dropped in Phase 31C, PD-025). The result is **Phase 32-DX, Discoverability and Public Presence**, inserted between 32-SS3 and 32-SS4.

The decision is planned, not delivered. It is recorded at Milestone 925 as PD-205–PD-216 in [Phase 32-DX decisions](../delivery/PHASE32DX_PLAN.md) and scheduled in the [Roadmap](../delivery/ROADMAP.md#phase-32-dx). What it changes and what it keeps:

- **Product boundary amended.** The PRD's "not a marketing site" principle now has one bounded exception: public landing, browse, category, `/desktop` and per-tool pages for discoverability (PD-212). The ceiling is explicit: no advertising, no analytics or tracking, no account wall, no blog or article pages, no DUDE-operated hosted service.
- **Public domain and rename.** The public web build moves to `dudetools.top` on GitHub Pages, and everything is renamed DUDE-DevTools, with no migrations and with tool IDs unchanged (PD-206, PD-211).
- **Routing.** A landing route in every host with the Deck at `/app`, a documented shell exception in `core/routing/app.routes.ts` (PD-210).
- **Deferred entirely.** Microsoft Store listing and code signing are not scheduled (PD-215). The stale MSIX/appx statements were corrected at Milestone 925.
- **Sequence.** 32-SS4 to 32-SS6 keep their identifiers and numbering; PD-117's sequence gains 32-DX between 32-SS3 and 32-SS4 (PD-205).

### Workbench ambition decision — 2026-12-11

The product owner reviewed an external gap analysis of the 334-tool inventory. It found broad utility coverage but few interactive workbenches, and it set the goal of replacing many separate developer applications instead of adding tool count. The owner answered three rounds of questions and decided the following. The decision is planned, not delivered; no tool ships from it until implementation planning, which stays behind the [Phase 32 entry gate](../delivery/ROADMAP.md#strict-phase-progression). No PD numbers are assigned until planning.

- **Boundaries raised, with ceilings.** The goals of Phases 32, 33, 34, 41, 44 and 46 now state that each aims to replace a separate application (API client, database client, Docker and Kubernetes companion, Git GUI, dependency and SBOM tooling, log viewer) rather than stay "lightweight" or "read-leaning". The earlier rationale ("avoid becoming a DBA suite", "not competing with Docker Desktop", "not replacing Git clients") is removed and replaced by an explicit ceiling in each phase. The ceilings keep out DBA administration, a container runtime or cluster provisioner, hosting-platform work, DUDE-hosted receivers and services, and a source-code-IDE-first product. None of the eight durable boundaries changes, and the Phase 77–80 IDE ceiling ("a real editing surface … not yet claiming to replace a full IDE") is untouched.
- **Placement.** Small tools extend the Utility Catalog Backlog; large workbenches are grouped into [bundles](../delivery/ROADMAP.md#utility-catalog-bundles) that name what ships together: six at first (AI Engineering, API and Protocol Contracts, SQL and Data, Diagrams, Supply Chain and Delivery Quality, Privacy and Identity) and four after a second gap review the same day (Messaging and Events, Mobile Device, Infrastructure and Policy, Performance and Reliability). No new numbered phase was created.
- **One owner per workflow.** A request that overlaps an existing entry or shipped tool extends it instead of adding a parallel entry (for example the token counter extends the backlog's GPT Token Estimator entry, and the PII Detector extends the backlog's text redaction entry).
- **No priorities recorded.** The review's P0/P1/P2 ranking and impact scores were not adopted; the phase sequence is unchanged.
- **AI category deferred.** The AI Engineering tools get no ninth category yet. The question is recorded in the Domain and Category Map, and each tool takes an existing category until a dated decision says otherwise.
- **Technical rules.** Tokenizers: versioned lazy assets with versioned model mappings; exact raw token counts only for open vocabularies, labelled estimates for closed families, the fallback and every complete request count, and a provider-reported count on desktop with the user's key. Model prices and limits: a dated bundled snapshot the user can edit, with an optional refresh from a user-supplied URL and never a DUDE-hosted service. Heavy engines (DuckDB-WASM, Mermaid, PCAP parsing, XLSX) load lazily per tool on web and desktop, with PlantUML desktop-only or deferred. MCP is split by trust model: the MCP Inspector is a Phase 32 client and the MCP server is a Phase 62 item. New workbench tools must be pipeline-compatible, and Phase 32 gains the API debugging pipeline as a flagship acceptance scenario, built from a bounded subset of Phase 55 brought forward as Phase 32 item 33 and the PII Detector's detection scheduled as Phase 32 item 32.
- **Second gap review (same day).** It added a message broker workbench for six brokers, an Android device workbench, an infrastructure-as-code and an authorization-policy workbench, API load testing, distributed tracing, network fault simulation, an email capture studio, and Localization Engineering and Specialized Domains inventory groups (geospatial, design tokens, feature flags, offline documentation). The owner chose new bundles over amending Phases 43, 45, 47 and 50, whose ceilings those domains would conflict with. The Phase 32 ceiling "no load-testing platform" was narrowed to "no distributed load-generation fleet". Browser QA was left out. Safety rules: load testing and fault injection need an explicit target authorization for every run, loopback and local-network targets included, plus a per-run confirmation, hard caps, a one-click stop and an audit trail (the first wording defaulted to loopback and local-network targets and was replaced by the consistency review below). The broker workbench is one item, not waves, its message inspection is classed per broker instead of assumed read-only, and its publish, replay, purge and delete actions follow the Destructive-Action Contract. ADB is detected from a user-installed platform-tools and never bundled. Coding-agent session analysis reads only files the user selects.
- **Consistency and dependency review (same day).** The owner asked for a final review of the amendment, which changed no approved scope, phase identifier, bundle assignment, tool count, completion status or milestone number. It resolved eleven points. (1) Phase 32 no longer depends on Phase 55: the minimum subset is Phase 32 item 33. (2) The flagship pipeline now has a trunk and terminal branch steps, because the shipped validator and detectors return reports and the model generator and export need the response and the extracted records. (3) The PII Detector's detection is Phase 32 item 32. (4) Broker message inspection has three classes, mapped per broker. (5) AI Engineering entries are marked deterministic or model-dependent. (6) Load testing and fault injection need target authorization for every run, local-network targets included. (7) The Local SQL Workbench sits on an engine port, with sql.js the default and DuckDB-WASM an optional adapter. (8) Schema compatibility has one report model with per-format evaluators and an inconclusive verdict. (9) Tokenizer assets and model mappings are versioned, and raw token counts are kept apart from estimated complete request counts. (10) Each major workbench has a standalone replacement scenario. (11) Links, anchors, item references and phase dependencies were verified, and the Phase 8 bridge, not Phase 36, is the stated source of the provider bridge.
- **Closure (same day).** The amendment was checked against the approved requirements and committed as documentation only. Closure changed three things: the Local SQL Workbench now separates requirements every engine meets from adapter-specific capabilities (Parquet, querying files in place, large scans), because sql.js loads data into in-memory tables and cannot query files in place; the Phase 32 request step is recorded as a declared exception to the shared-core pipeline parity rule in the Quality and Release, System Architecture, Security Architecture and Product specifications; and the runner serializes between `json` and `text` for named values, because the Secret Detector accepts only `text`. One shipped-versus-planned wording error was fixed: the GPT Token Estimator and text redaction are backlog entries, not shipped tools.
- **Status of each item.**
  - *Approved (planned, none shipped):* the raised boundaries and per-phase ceilings; ten bundles and two inventory groups, with no new phases; one owner per workflow; no priority ranking; tokenizer, model-catalog and heavy-engine rules; the MCP split; target authorization for every load and fault run; per-broker message inspection classes; the two-tier AI Engineering split; the engine-agnostic Local SQL Workbench; the shared compatibility report with an inconclusive verdict; standalone replacement scenarios; Phase 32 items 32 and 33.
  - *Deferred to implementation planning (not decided):* the registry category for AI Engineering tools (an open question in the Domain and Category Map); the numeric load-testing and fault-injection caps; whether the six brokers ship together or in waves; the screen-mirroring engine; whether DuckDB-WASM ships at all, and whether the default engine opens Parquet; the Rego, Cedar, accessibility-rule and projection engines; PlantUML; the phase and milestone of every bundle entry; the detailed design of Phase 32 item 33.
  - *Implementation obligations:* the parity carve-out and confirmation-boundary tests for the request step, the outbound-request consequence class and a per-run size cap for named values (Phase 32 plan); a verified class and a state-unchanged test for each broker inspection mode (Message Broker Workbench plan); numeric caps and a test that authorization cannot raise them (Performance and Reliability plan); a recorded memory limit for the default SQL engine; a size and benefit record for any second engine; fixtures for each compatibility evaluator.
- **Documents changed.** `ROADMAP.md`, the PRD's boundaries section, the Product Specification's pipelines paragraph, the Quality and Release, System Architecture and Security Architecture specifications (planned-only notes), this log and the README. The public landing page keeps its current copy: it describes what ships today, and this decision is a plan.

### Testing, accessibility, and performance evolution

The original MVP deliberately rejected exhaustive coverage targets. The modern PRD keeps that pragmatic stance while replacing blanket exclusions with risk-based quality requirements:

- Phase 22 introduces registry/dependency/chunk/cache structural controls;
- Phase 23 introduces vectors, independent cross-checks, property tests, fuzzing, golden corpora, destructive-action tests, sandbox regressions, performance fixtures, and capability-specific release gates;
- Phase 26 shipped registry-wide pipeline parity and filesystem-adapter parity;
- [Build and Deployment](../delivery/QUALITY_AND_RELEASE.md#build-and-deployment) makes shared-core parity and desktop release verification standing build invariants;
- Phase 30 expands appearance/accessibility controls;
- Phase 92 introduces deliberate cross-browser CI at the universal-web horizon;
- Phase 94 introduces mature i18n/accessibility auditing.

The goal is stronger confidence where risk justifies it, not coverage percentages for their own sake.

## Commercialization Context

### Non-authoritative monetization sketch

A free/pro/team-style structure remains only a possible business-model sketch, not a committed roadmap requirement.

A compatible model could keep:

- **free/local:** every ordinary local-first utility and the useful local desktop core, including basic native conveniences such as drag-and-drop, Open With, context-menu actions, and deterministic transformations;
- **advanced individual:** optional advanced workflow/automation, packaging/support, or other value that does not remove formerly-local capabilities;
- **organization/self-hosted:** on-premises management, policy, support, deployment, enterprise integration, self-hosted collaboration/sync/runners, and similar organization-controlled capabilities.

Under the current [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries) boundary, a DUDE-operated hosted account/sync/collaboration/compute service is **not authorized**. Only the vendor-operated hosted-service variants retained in Phases 81–95 require a separate explicit product decision. User-owned Hub identity, synchronization and Android delivery are already planned in Phases 31A–31I; this commercial boundary does not defer them.

Two constraints are non-negotiable while the current PRD stands:

1. basic developer utilities must never be paywalled merely to force adoption of a paid tier; and
2. no formerly-local capability may be intentionally removed or crippled to manufacture subscription value.

## Reconciliation Decisions and Requirement Traceability

### Document authority and scope

This master PRD combines the supplied `DUDE_PRD(2).md` codebase baseline and `DUDE_PRD_amendment(1).md` planning document. The owner confirms delivery through Phase 31 and prioritizes the newer architecture before bulk Phase 32 expansion. The planning meeting is identified as 2026-09-30 from the owner's “yesterday” instruction; the supplied baseline contains its own dated historical records, which remain unchanged. Its age is not used to infer a repository commit or new verification date.

The newer planning direction governs conflicts about the target architecture; the baseline governs delivered implementation/history. Additions concerning migration, protocol reliability, release gates and operational safety are reconciliation specifications that make the combined requirements actionable, not claims that either source already implemented them. Nothing in this document reports a fresh codebase audit.

### Resolved conflicts

| Topic | Unified decision |
|---|---|
| Desktop canonical versus Hub canonical | Desktop is the privileged local workbench; Hub is the authority for synchronized shared state |
| Static Pages versus Hub-hosted Angular | Retain standalone Pages/PWA; add authenticated Hub web as a separate deployment mode of the shared Angular/core architecture |
| No cloud/accounts/database versus distributed environment | No vendor-operated runtime dependency; optional enrollment into a user-owned Hub with owner identity, canonical SQLite and sync |
| One Hub versus no-login standalone use | One authority per configured distributed environment; standalone local utilities do not require a Hub |
| Existing local backend versus Device Agent/Hub | Preserve native execution behind Client/Agent boundaries; introduce a separate persistent Hub service |
| SQLite versus PostgreSQL | SQLite WAL initially for personal canonical Hub; local device stores separate; PostgreSQL remains an optional future repository implementation |
| Ordinary persistence versus synchronization | Retention policy, authority/scope, sensitivity and consent are distinct; local persistence does not automatically authorize upload |
| Shared connection versus machine-local endpoint/secret | Separate logical definition from device binding and secure credential reference |
| Existing capabilities versus conceptual platform flags | Extend the closed registry vocabulary; derive availability and keep separate UI bindings, not competing metadata systems |
| End-to-end encryption versus initial sync | Initial scoped Hub-readable sync uses authenticated encrypted transport; E2EE and credential synchronization are later distinct work |
| Mobile only at Phase 91 | Initial React Native Android moves to 31H–31I; advanced mobile/iOS remains Phase 91 |
| Self-hosting only at Phase 96 | Personal Hub foundation moves to 31C–31G; organizational/on-prem maturity remains Phase 96 |
| Backup late in planning | Pull forward to 31G before declaring the distributed release complete |
| Collaboration order differs between planning summaries | Realtime foundation in 31C–31D; deeper collaboration in 31J after initial release, reusable by Phase 53 |
| Remote execution enabled by device registration | Registration is foundational for sync; privileged remote jobs remain deferred to Phase 88 |
| Linear phase order versus new priority | Preserve Phase 0–100 IDs, insert 31A–31J, allow one bounded Phase 32 validation slice, resume bulk Phase 32 after 31I |
| Planning checkmarks versus shipped status | Convert the proposed 2.0 scope into planned requirements; keep V1/Phases 1–31 completed records intact |

### Planning-document section coverage

Every numbered section of the planning document has a home below. Requirements are incorporated in the body; this table is navigation and provenance, not a substitute for the requirements.

| Source section | Subject | Master location |
|---|---|---|
| 1 | Purpose | [Purpose](../DUDE_PRD.md#purpose) |
| 2 | Executive Summary | [Executive Summary](../DUDE_PRD.md#executive-summary) |
| 3 | Architectural Principles | [Architectural Principles](../DUDE_PRD.md#architectural-principles) |
| 4 | Terminology | [Terminology](../product/PRODUCT_SPEC.md#terminology) |
| 5 | Target Architecture | [Target Architecture](../architecture/SYSTEM_ARCHITECTURE.md#target-architecture) |
| 6 | Device Roles | [Device Roles](../product/PRODUCT_SPEC.md#device-roles) |
| 7 | Multi-Device Ownership Model | [Multi-Device Ownership Model](../product/PRODUCT_SPEC.md#multi-device-ownership-model) |
| 8 | Canonical Data vs Device Data | [Canonical Data vs Device Data](../architecture/DATA_SYNC_ARCHITECTURE.md#canonical-data-vs-device-data) |
| 9 | Data Scope Model | [Data Scope Model](../architecture/DATA_SYNC_ARCHITECTURE.md#data-scope-model) |
| 10 | Settings Must Be Scope-Aware | [Settings Must Be Scope-Aware](../architecture/DATA_SYNC_ARCHITECTURE.md#settings-must-be-scope-aware) |
| 11 | DUDE Hub Architecture | [DUDE Hub Architecture](../architecture/SYSTEM_ARCHITECTURE.md#dude-hub-architecture) |
| 12 | Canonical Hub Database | [Canonical Hub Database](../architecture/DATA_SYNC_ARCHITECTURE.md#canonical-hub-database) |
| 13 | Device State Store | [Device State Store](../architecture/DATA_SYNC_ARCHITECTURE.md#device-state-store) |
| 14 | Synchronization Architecture | [Synchronization Protocol](../architecture/DATA_SYNC_ARCHITECTURE.md#synchronization-protocol) |
| 15 | Example Synchronization Flow | [Example Synchronization Flow](../architecture/DATA_SYNC_ARCHITECTURE.md#example-synchronization-flow) |
| 16 | Offline-First Behavior | [Offline-First Behavior](../product/PRODUCT_SPEC.md#offline-first-behavior) |
| 17 | Conflict Resolution | [Conflict Resolution](../architecture/DATA_SYNC_ARCHITECTURE.md#conflict-resolution) |
| 18 | Authentication and Identity | [Authentication and Identity](../architecture/SECURITY_ARCHITECTURE.md#authentication-and-identity) |
| 19 | Desktop Application Architecture | [Desktop Application Architecture](../architecture/SYSTEM_ARCHITECTURE.md#desktop-application-architecture) |
| 20 | Credentials and Secrets | [Credentials and Secrets](../architecture/SECURITY_ARCHITECTURE.md#credentials-and-secrets) |
| 21 | Angular Web Application | [Angular Web Application](../product/PRODUCT_SPEC.md#angular-web-application) |
| 22 | Internet Accessibility Without External Hosting | [Internet Accessibility Without External Hosting](../architecture/SECURITY_ARCHITECTURE.md#internet-accessibility-without-external-hosting) |
| 23 | Hub Accessibility Modes | [Hub Accessibility Modes](../architecture/SECURITY_ARCHITECTURE.md#hub-accessibility-modes) |
| 24 | Optional VPN-Only Deployment | [Optional VPN-Only Deployment](../architecture/SECURITY_ARCHITECTURE.md#optional-vpn-only-deployment) |
| 25 | React Native Mobile Application | [React Native Mobile Application](../product/PRODUCT_SPEC.md#react-native-mobile-application) |
| 26 | Platform Capability Model | [Platform Capability Model](../architecture/SYSTEM_ARCHITECTURE.md#platform-capability-model) |
| 27 | DUDE Core / Shared Logic Refactor | [DUDE Core / Shared Logic Refactor](../architecture/SYSTEM_ARCHITECTURE.md#dude-core--shared-logic-refactor) |
| 28 | Shared Contracts | [Shared Contracts](../architecture/SYSTEM_ARCHITECTURE.md#shared-contracts) |
| 29 | Remote Device Execution — Future Phase | [Future Remote Execution](../architecture/SECURITY_ARCHITECTURE.md#future-remote-execution) |
| 30 | Hub Backup and Transfer | [Hub Backup and Transfer](../architecture/DATA_SYNC_ARCHITECTURE.md#hub-backup-and-transfer) |
| 31 | Standby Hub — Later | [Standby Hub — Later](../architecture/DATA_SYNC_ARCHITECTURE.md#standby-hub--later) |
| 32 | Web and Mobile During Hub Outage | [Web and Mobile During Hub Outage](../product/PRODUCT_SPEC.md#web-and-mobile-during-hub-outage) |
| 33 | Deployment and Packaging | [Deployment and Packaging](../delivery/QUALITY_AND_RELEASE.md#deployment-and-packaging) |
| 34 | Security Boundaries | [Trust Boundaries](../architecture/SECURITY_ARCHITECTURE.md#trust-boundaries) |
| 35 | Non-Goals for the First Distributed Release | [Non-Goals for the First Distributed Release](../DUDE_PRD.md#non-goals-for-the-first-distributed-release) |
| 36 | DUDE 2.0 Release Scope — Planned, Not Delivered | [DUDE 2.0 Release Scope — Delivered (Milestone 786)](../DUDE_PRD.md#dude-20-release-scope--delivered-milestone-786) |
| 37 | Suggested Implementation Sequence | [Roadmap Direction](../delivery/ROADMAP.md#roadmap-direction) / Phases 31A–31J and 88 |
| 38 | Relative Effort | [Roadmap Direction](../delivery/ROADMAP.md#roadmap-direction) / Relative effort |
| 39 | Architectural Invariants | [Architectural Invariants](../DUDE_PRD.md#architectural-invariants) |
| 40 | Product Positioning | [Product Positioning](../DUDE_PRD.md#product-positioning) |
| 41 | Final Recommendation | [Roadmap Direction](../delivery/ROADMAP.md#roadmap-direction) / Roadmap Sequencing Rationale |

### Preservation rule

The main PRD's numbered sections, V1 showcase, Phases 0–100 feature inventories, delivered milestones, implementation notes, UX/security/build contracts and historical appendices remain represented. Later phase titles and scheduling notes change where work is pulled forward; their detailed feature lists remain so advanced scope is not lost. Historical statements explicitly marked as such describe their date, while this master document's current requirements and reconciled roadmap govern future work.

## Original Consolidated PRD Header

The original opening metadata and consolidation note are reproduced verbatim below, from the pre-split PRD at commit `b51fd71b785aea04774ab5d6decffc1bbf366c9a` (lines 5–18). This preserves source wording that the first split condensed. Its references to the unified document and global sections describe the former layout; the [root compatibility index](../../DUDE_PRD.md#legacy-section-index) resolves those references. Current authority remains with the [master PRD](../DUDE_PRD.md).

The [content preservation audit](PRD_SPLIT_AUDIT.md) accounts for every original section and records the corrections.

**Project name:** DUDE  
**Expanded name:** Developer Utility Dashboard Engine
**Product type:** local-first developer workbench evolving into a personally owned distributed developer environment  
**Current desktop target:** Windows, Angular + Electron, GitHub Releases / prepared Microsoft Store packaging  
**Target distributed surfaces:** Windows Client/Agent; independently running user-owned Hub; Hub-served Angular web; React Native Android AAB/APK, with iOS later  
**Permanent standalone surface:** GitHub Pages / installable browser-safe PWA  
**Primary audience:** the developer building and using it first; later, other developers  
**Delivery horizon:** the original weekend framework and first 10 tools are delivered; dependency-led expansion retains the Phase 100 horizon  
**Next priority:** planned Phases 31A–31I before bulk Phase 32; collaboration depth in 31J; constrained Phase 32 interleaving permitted by §21  
**Status convention:** delivered facts are the supplied baseline; new distributed requirements are planned, not implemented claims

**Project resources:** [Repository](https://github.com/arahman200165/DUDE) · [Repository PRD location](https://github.com/arahman200165/DUDE/blob/master/DUDE_PRD.md) · [Standalone web companion](https://arahman200165.github.io/DUDE/)

This document is the unified planning reference. The separate planning amendment is fully incorporated into the relevant sections. Appendix E records the resolved conflicts and source-to-section map. Detailed historical implementation notes are deliberately retained so consolidation does not erase delivery evidence or roadmap scope.
