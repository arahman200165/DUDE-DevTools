# DUDE Roadmap

Phase identifiers remain stable. This document owns future feature inventories, dependencies and priorities; complete delivered narratives live in Delivery History.

Read [the master PRD](../DUDE_PRD.md) first. Product direction and invariants live there; this document owns the detailed contracts in its domain.

Related: [DUDE — Product Requirements](../DUDE_PRD.md) · [Quality and Release Specification](QUALITY_AND_RELEASE.md) · [DUDE Delivery History](../history/DELIVERY_HISTORY.md) · [DUDE Product Decision Log](../history/DECISION_LOG.md).

## Contents

- [Status Legend](#status-legend)
- [Current Position](#current-position)
- [Roadmap Direction](#roadmap-direction)
- [Completed Phases](#completed-phases)
- [Post-Phase-31 Priority — Self-Hosted Distributed Foundation (Complete)](#near-term-roadmap)
- [SaveSphere Program — Phases 32-SS1 to 32-SS6, with Phase 32-DX inserted (32-SS1 to 32-SS3 Complete; 32-SS4 built, closure gated on physical passes; 32-SS5 built, release declaration owed; 32-SS6 built, declaration pending)](#savesphere-program)
- [Core Expansion Roadmap](#core-expansion-roadmap)
- [Utility Catalog Backlog (Unscheduled)](#utility-catalog-backlog)
- [Long-Horizon Roadmap](#long-horizon-roadmap)
- [Roadmap Rule Beyond Phase 21](#roadmap-rule-beyond-phase-21)
- [Roadmap Sequencing Rationale](#roadmap-sequencing-rationale)
- [Commercialization Policy and Historical Context](#commercialization-policy-and-historical-context)
- [Domain and Category Map](#domain-and-category-map)

## Status Legend

- **Complete:** delivered in the supplied baseline; implementation evidence is historical.
- **Planned:** a requirement or future gate, not a shipped claim.
- **Conditional:** requires an explicit product-boundary decision before a conflicting hosted-service variant is authorized.

## Current Position

| Horizon | Status |
|---|---|
| Phases 0–31 | Complete; Phase 31 closed at Milestone 614 |
| Phases 31A–31J | Distributed foundation and collaboration depth, delivered in order; 31A (Milestone 615) and 31B (Milestones 616–627) and 31C (Milestones 628–648) and 31D (Milestones 649–662) and 31E (Milestones 663–682) and 31F (Milestones 683–699) and 31G (Milestones 700–719) complete, 31H (Milestones 720–728) and 31I (Milestones 729–786) complete; DUDE 2.0 was declared at Milestone 786 on 2026-10-23, with 31H's carried passes recorded in the 31I gate (the missing-Keystore and corrupt/full-storage cases are automated-only under PD-098); 31J (Milestones 787–815) complete on 2026-10-24 ([decisions PD-099–PD-115](PHASE31J_PLAN.md), [acceptance](PHASE31J_ACCEPTANCE.md); its physical and installed passes are owed and do not gate Phase 32) |
| Phases 32-SS1 to 32-SS6 | Next: the SaveSphere program, planned 2026-10-25 ([decisions PD-116–PD-140](PHASE32SS_PLAN.md), [entries](#savesphere-program)); 32-SS1 (Hub platform) is complete at Milestone 855, with its live passes owed and not gating 32-SS2 ([plan](PHASE32SS1_PLAN.md), [acceptance](PHASE32SS1_ACCEPTANCE.md)); 32-SS2 (Notes Core) is complete at Milestone 888 (Milestones 860–888, decisions PD-155–PD-180), with its live passes owed and not gating 32-SS3 ([plan and as-built summary](PHASE32SS2_PLAN.md#ss2-as-built-summary), [acceptance](PHASE32SS2_ACCEPTANCE.md)); 32-SS3 (Capture and Inbox) is complete at Milestone 924 (Milestones 889–924, closed 2026-12-12, decisions PD-181–PD-204), with the owner's real-export runs and the live passes owed and not gating 32-SS4 ([plan and as-built summary](PHASE32SS3_PLAN.md#ss3-as-built-summary), [acceptance](PHASE32SS3_ACCEPTANCE.md)); Phase 32-DX (Discoverability and Public Presence) is complete at Milestone 941 with the owner-approved steps and live passes owed ([acceptance](PHASE32DX_ACCEPTANCE.md)), and 32-SS4 (Ink and PDF) is built at Milestone 997 (Milestones 962–997, 2026-12-10 to 2026-12-13, decisions PD-217–PD-239), with its closure gated on the physical device passes, the owner's real Samsung Notes export and the other owed proofs ([plan and as-built summary](PHASE32SS4_PLAN.md#as-built-summary), [acceptance](PHASE32SS4_ACCEPTANCE.md)); **32-SS5 (Structure and Copilot) is built at Milestone 1047** (2026-12-18; Milestones 1000–1047, decisions PD-242–PD-267, [plan and as-built summary](PHASE32SS5_PLAN.md#as-built-summary), [acceptance and release checklist](PHASE32SS5_ACCEPTANCE.md)), with its owed passes gating the SaveSphere release declaration ([PD-265](PHASE32SS5_PLAN.md)); **32-SS6 (Sharing and wrap-up) is built through Milestone 1116** (decisions PD-268–PD-295, [plan and as-built summary](PHASE32SS6_PLAN.md#as-built-summary)), with its sharing gate passed on 2027-01-01 and the single release declaration, including sharing, pending the owner's passes ([acceptance](PHASE32SS6_ACCEPTANCE.md)) |
| Phase 32-DX | Complete at Milestone 941 (Milestones 925–941, 2026-12-09 to 2026-12-10), inserted between 32-SS3 and 32-SS4: decisions PD-205–PD-216; the repository rename (B4) and repository settings (F7) were **done on 2026-12-10** with the owner's approval; the phase is pushed and live, the owner's steps are done, and the live passes are closed except the WinGet catalog install and the outreach posts ([plan](PHASE32DX_PLAN.md#as-built-milestones-925941), [acceptance](PHASE32DX_ACCEPTANCE.md), [entry](#phase-32-dx)); 32-SS4 followed and is built |
| Phase 32 | Begins after 32-SS6; every phase from 31A through 31J is complete |
| Phases 33–100 | Retained long-horizon scope, subject to dependencies and product boundaries |

## Roadmap Direction

The roadmap deliberately extends beyond what any single delivery phase covers.

Phase 0 was the weekend commitment; it is complete. **Phases 1–31 are also complete.** Phase 8 established the Windows desktop track, Phase 21 established the cross-tool workflow foundations, and Phase 22 hardened the platform (distributed manifests, single-sourced metadata, structural validation, generated docs, dependency boundaries, chunk/cache budgets) for the next several hundred tools. Phase 30 (30A–30L) shipped the workbench shell, discovery, insights, appearance, and verification program. Phase 31 (Milestones 593–614) shipped the Windows process/system troubleshooting tools and the second local mutation engine. Phases 31A–31J were completed strictly in order. On 2026-10-25 the owner inserted the SaveSphere program, Phases 32-SS1 to 32-SS6, ahead of Phase 32 tool expansion ([SaveSphere Program](#savesphere-program)). Existing Phase 32–100 identifiers and feature inventories are retained; delivered milestones remain 593–614 for Phase 31. Milestone 615 records the Phase 31A implementation; Phases 31A–31J are complete (31I's 40-tool Android set is delivered and DUDE 2.0 was declared at Milestone 786; 31J's Hub collaboration and realtime depth closed at Milestone 815).

From Phase 22 onward, the roadmap deliberately stops treating raw tool count as the primary measure of progress. Platform trust, correctness, composition, native capability, local/offline strength, automation safety, discoverability, and reuse across surfaces matter more.

**Workbench ambition (2026-12-11).** Beyond a catalog of utilities, DUDE aims to be capable of replacing the separate applications a developer keeps open for everyday work: an API client with webhook receiver and mock server ([Phase 32](#phase-32)), a database client ([Phase 33](#phase-33)), a Docker and Kubernetes companion ([Phases 34 and 50](#phase-34)), a Git GUI ([Phase 41](#phase-41)), dependency and SBOM tooling ([Phase 44](#phase-44)), a log viewer ([Phase 46](#phase-46)), plus the [workbench bundles](#utility-catalog-bundles) for AI engineering, API contracts, SQL over local files, diagrams, supply chain and delivery quality, privacy and identity, messaging and events, Android devices, infrastructure and policy, and performance and reliability. The differentiator is interconnection: the same data flows between these workbenches and the existing tools through pipelines, with the API debugging pipeline in Phase 32 as the flagship interconnection scenario. Each workbench must also pass a minimum scenario on its own, without the pipeline and without any later capability ([standalone replacement acceptance](#standalone-replacement-acceptance)). This is an ambition, not a shipped claim. It relaxes none of the [eight durable boundaries](../DUDE_PRD.md#durable-product-boundaries), and each phase keeps an explicit ceiling in its **Goal** note: no DBA console, container runtime or cluster provisioner, hosting-platform client, DUDE-hosted receiver or service, or source-code-IDE-first product. The dated record is in the [Decision Log](../history/DECISION_LOG.md#workbench-ambition-decision--2026-12-11).

<a id="standalone-replacement-acceptance"></a>

### Standalone replacement acceptance (2026-12-11)

A workbench is not claimed to replace a separate application until its minimum scenario passes **on its own**. The flagship pipeline in [Phase 32](#phase-32) tests interconnection; these scenarios test that each workbench is useful without it. A scenario uses no pipeline, no other workbench and no capability scheduled later than its own entry, and it runs on the surface its entry names (desktop where the entry says desktop). The scenarios are minimums, not feature lists: the entries keep their full scope. A backlog entry that a scenario needs is planned before or with that scenario's entry, and the bundles introduction names each one.

| Workbench | Owner | Minimum standalone scenario | Needs only |
|---|---|---|---|
| API client, webhook receiver and mock server | [Phase 32](#phase-32) items 1–3, 17–21, 28 | Import a Postman collection, run a request with an environment and a secret variable, assert on the response and chain a second request. Start the webhook listener, receive a signed test webhook, verify its signature and replay it. Start the mock server and call it. | Phase 32 |
| Database client | [Phase 33](#phase-33) | For each explorer that ships, against a local instance and wherever the database supports the step: connect through a saved profile in the default read-only session, browse, run a query, view its explain plan and export CSV. A write is refused in the read-only session, and a mutable session shows its preview before anything runs. | Phase 33 |
| Container and cluster companion | [Phase 34](#phase-34) | Against a local daemon, list containers, read the logs, stats and environment of one and restart it with the target shown and confirmed. Against a local cluster, switch context and namespace and read pod logs and events. | Phase 34 |
| Git GUI | [Phase 41](#phase-41) | In a scratch repository: stage by hunk, commit with the command preview, browse history and the graph, blame a file, resolve a merge conflict, stash and pop, and add and remove a worktree. Every mutating step shows its command and needs explicit execution. | Phase 41 |
| Dependency and SBOM tooling | [Phase 44](#phase-44) | Open a project with a lockfile: dependency tree, license inventory, a deny-list policy result, a CycloneDX SBOM and an SBOM diff. Run the vulnerability lookup from an imported advisory snapshot with no network. | Phase 44 |
| Log viewer | [Phase 46](#phase-46) | Open a large local log, filter it, merge two files by timestamp, group repeated errors and follow one correlation ID. | Phase 46 |
| AI Engineering | [Bundle 1](#bundle-ai-engineering) | With no model, key or network once assets are cached: count tokens (an exact raw count with its asset version for an open family, a labelled estimate for a closed one), compute context use and cost with the complete request count labelled as an estimate, validate a structured output against a schema and chunk a document. | Bundle 1 foundations and the [Text 1–3](#utility-catalog-text) entries it extends |
| API and Protocol Contracts | [Bundle 2](#bundle-api-contracts) | Open an OpenAPI document, validate it, compare two versions into a compatibility report (including an inconclusive finding), generate a client stub, explore a GraphQL SDL file and analyze a HAR file. | Bundle 2, and [Phase 32](#phase-32) items 22 and 32 for the HAR file |
| Local SQL Workbench | [Bundle 3](#bundle-sql-data) item 1 | Open a SQLite file and a CSV file, load the CSV as a session table, join the two in one query on the default engine, view the engine's plan and export the result, with no network and without modifying either file. No second engine is needed. | The default engine |
| Diagrams | [Bundle 4](#bundle-diagrams) | Write flowchart, sequence and ER diagrams in Mermaid with live preview and export SVG and PNG. | Bundle 4 |
| Supply Chain and Delivery Quality | [Bundle 5](#bundle-supply-chain) items 2, 5, 6, 10 | Validate a workflow file, map a position through a source map, view a bundle stats file as a treemap and browse a SARIF file. | Bundle 5 |
| Privacy and Identity | [Bundle 6](#bundle-privacy) | Detect personal data in a JSON file and report it, mask it irreversibly and pseudonymize it with a device-local mapping, and decode a WebAuthn registration. | Phase 32 item 32 and Bundle 6 |
| Messaging and Events | [Bundle 7](#bundle-messaging) | For each broker that ships: connect with a saved profile, browse, inspect a message using that broker's class in the [message inspection semantics](#message-inspection-semantics), publish with a preview and open a dead-letter queue. Validate an AsyncAPI payload. Capture a message on the local SMTP listener and preview its HTML. | Phase 33 item 8, Bundle 7 and the EML parser ([Web 2](#utility-catalog-web)) |
| Mobile Device | [Bundle 8](#bundle-mobile) | With ADB installed and a device attached: list the device, read Logcat, open the application and permission views and install an APK after confirmation. Without ADB: the "ADB not found" state, and the APK and manifest inspector still works. | Bundle 8, and Phase 46's log engine for Logcat |
| Infrastructure and Policy | [Bundle 9](#bundle-infrastructure) | Open a `terraform show -json` plan to see the change tree with destroy and replace highlighted and state secrets redacted. Evaluate an IAM policy for one action and resource. | Bundle 9 |
| Performance and Reliability | [Bundle 10](#bundle-performance) | Authorize one target, run a ramp profile from a Phase 32 collection and read P95 and the threshold result. Run a latency fault scenario through the fault proxy against an authorized target. Confirm that both runs are refused for a target that was not authorized, a local-network one included. Import an OTLP trace into a waterfall. | Phase 32 collections and Bundle 10 |

**Dependency rules for the workbench amendment.**

- Nothing in Phases 32–49 requires a capability scheduled in a later phase. Where [Phase 32](#phase-32) needs something [Phase 55](#phase-55) owns, the named subset is brought forward into Phase 32 (item 33) and Phase 55 generalizes it.
- A bundle entry is unscheduled, not unordered. An entry that reuses a capability of a numbered phase is planned after that capability exists, or names the part it brings forward. The dependencies are listed in the [Workbench Bundles](#utility-catalog-bundles) introduction.
- A utility that a mandatory acceptance scenario needs is scheduled in the phase that needs it: the PII Detector's detection is [Phase 32 item 32](#phase-32).

## Completed Phases

| Phase | Status | Released capabilities | Detailed implementation history |
|---|---|---|---|
| Phase 0 | ✅ Complete | Framework showcase and the timed extension-speed proof. | [Phase 0](../history/DELIVERY_HISTORY.md#phase-0) |
| Phase 1 | ✅ Complete | Daily encoding, IDs, text and formatting utilities. | [Phase 1](../history/DELIVERY_HISTORY.md#phase-1) |
| Phase 2 | ✅ Complete | Structured-data converters and viewers. | [Phase 2](../history/DELIVERY_HISTORY.md#phase-2) |
| Phase 3 | ✅ Complete | Browser-safe URL, request and web helpers. | [Phase 3](../history/DELIVERY_HISTORY.md#phase-3) |
| Phase 4 | ✅ Complete | Developer workflow helpers. | [Phase 4](../history/DELIVERY_HISTORY.md#phase-4) |
| Phase 5 | ✅ Complete | Richer editors and advanced document tooling. | [Phase 5](../history/DELIVERY_HISTORY.md#phase-5) |
| Phase 6 | ✅ Complete | Sandboxed executable tools. | [Phase 6](../history/DELIVERY_HISTORY.md#phase-6) |
| Phase 7 | ✅ Complete | Remaining showcase backlog closed. | [Phase 7](../history/DELIVERY_HISTORY.md#phase-7) |
| Phase 8 | ✅ Complete | Electron packaging, native access, secure storage, AI proxy and BYO collaboration. | [Phase 8](../history/DELIVERY_HISTORY.md#phase-8) |
| Phase 9 | ✅ Complete | Structured-data inspection and transformation depth. | [Phase 9](../history/DELIVERY_HISTORY.md#phase-9) |
| Phase 10 | ✅ Complete | Text processing depth. | [Phase 10](../history/DELIVERY_HISTORY.md#phase-10) |
| Phase 11 | ✅ Complete | Encoding and numeric representation tools. | [Phase 11](../history/DELIVERY_HISTORY.md#phase-11) |
| Phase 12 | ✅ Complete | Security, cryptography and certificate inspection. | [Phase 12](../history/DELIVERY_HISTORY.md#phase-12) |
| Phase 13 | ✅ Complete | Authentication/JWT tooling. | [Phase 13](../history/DELIVERY_HISTORY.md#phase-13) |
| Phase 14 | ✅ Complete | Date/time tools. | [Phase 14](../history/DELIVERY_HISTORY.md#phase-14) |
| Phase 15 | ✅ Complete | Web/HTTP tooling. | [Phase 15](../history/DELIVERY_HISTORY.md#phase-15) |
| Phase 16 | ✅ Complete | Regex tooling. | [Phase 16](../history/DELIVERY_HISTORY.md#phase-16) |
| Phase 17 | ✅ Complete | Design, markup and media utilities. | [Phase 17](../history/DELIVERY_HISTORY.md#phase-17) |
| Phase 18 | ✅ Complete | Code generators and references. | [Phase 18](../history/DELIVERY_HISTORY.md#phase-18) |
| Phase 19 | ✅ Complete | IDs, mock data and Git/SQL/container configuration. | [Phase 19](../history/DELIVERY_HISTORY.md#phase-19) |
| Phase 20 | ✅ Complete | File and binary inspection. | [Phase 20](../history/DELIVERY_HISTORY.md#phase-20) |
| Phase 21 | ✅ Complete | Universal I/O, pipelines, scripts, Smart Paste, workspaces, sessions and history. | [Phase 21](../history/DELIVERY_HISTORY.md#phase-21) |
| Phase 22 | ✅ Complete | Distributed manifests, registry/conformance, dependency and cache hardening. | [Phase 22](../history/DELIVERY_HISTORY.md#phase-22) |
| Phase 23 | ✅ Complete | Correctness verification and high-consequence gates. | [Phase 23](../history/DELIVERY_HISTORY.md#phase-23) |
| Phase 24 | ✅ Complete | Private discovery, favorites, suggestions, Quick Run and recents. | [Phase 24](../history/DELIVERY_HISTORY.md#phase-24) |
| Phase 25 | ✅ Complete | Projects, native Home, deep links, menus, launcher and recovery. | [Phase 25](../history/DELIVERY_HISTORY.md#phase-25) |
| Phase 26 | ✅ Complete | Selective offline readiness, PWA and parity. | [Phase 26](../history/DELIVERY_HISTORY.md#phase-26) |
| Phase 27 | ✅ Complete | Native network diagnostics. | [Phase 27](../history/DELIVERY_HISTORY.md#phase-27) |
| Phase 28 | ✅ Complete | DNS, live TLS and certificate inspection. | [Phase 28](../history/DELIVERY_HISTORY.md#phase-28) |
| Phase 29 | ✅ Complete | Filesystem scans, watching and previewed mutation. | [Phase 29](../history/DELIVERY_HISTORY.md#phase-29) |
| Phase 30 | ✅ Complete | Workbench Home, Browse Tools, insights, appearance and integrated verification. | [Phase 30](../history/DELIVERY_HISTORY.md#phase-30) |
| Phase 31 | ✅ Complete | Windows process/system troubleshooting and the system mutation engine. | [Phase 31](../history/DELIVERY_HISTORY.md#phase-31) |
| Phase 31A | ✅ Complete | npm workspaces, portable core packages, registry-owned manifests, platform ports and data-scope types (Milestone 615). | [Phase 31A acceptance](PHASE31A_ACCEPTANCE.md) |
| Phase 31B | ✅ Complete | Stable device identity, the SQLite Device State Store, scoped persistence codecs, durable outbox, secret references and Settings › This Device (Milestones 616–627). | [Phase 31B acceptance](PHASE31B_ACCEPTANCE.md) |
| Phase 31C | ✅ Complete | Self-hosted Hub: Fastify service, canonical SQLite, owner identity and recovery, Ed25519 device pairing, realtime WebSocket, resident Device Agent and Hub installer/service packaging (Milestones 628–648). | [Phase 31C acceptance](PHASE31C_ACCEPTANCE.md) |
| Phase 31D | ✅ Complete | Revision-based synchronization with offline reconciliation, three-way merge, conflict inbox and first-sync preview (Milestones 649–662). | [Phase 31D acceptance](PHASE31D_ACCEPTANCE.md) |
| Phase 31E | ✅ Complete | Hub-served Angular web with shared state, private access, built-in local CA, reverse-proxy mode and endpoint diagnostics (Milestones 663–682). | [Phase 31E acceptance](PHASE31E_ACCEPTANCE.md) |
| Phase 31F | ✅ Complete | Internet readiness: step-up re-authentication, session rotation, ACME, dynamic addresses, reachability echo, sync-time revocation checks and the gated public mode (Milestones 683–699). | [Phase 31F acceptance](PHASE31F_ACCEPTANCE.md) |
| Phase 31G | ✅ Complete | Encrypted `.dudebackup` backup, offline restore, authority epoch and fence, manual Hub transfer and device reconnect (Milestones 700–719). | [Phase 31G acceptance](PHASE31G_ACCEPTANCE.md) |
| Phase 31H | ✅ Complete | React Native Android shell with QR/paste enrollment, pinned transport, synchronized favorites/settings and local APK/AAB packaging (Milestones 720–728); its physical/signing/accessibility passes were carried into and recorded in 31I. | [Phase 31H acceptance](PHASE31H_ACCEPTANCE.md) |
| Phase 31I | ✅ Complete | 40 executable Android tools, Share-to-DUDE, camera scanning, on-device journeys and the DUDE 2.0 declaration (Milestones 729–786). | [Phase 31I acceptance](PHASE31I_ACCEPTANCE.md) |
| Phase 31J | ✅ Complete | Hub collaboration and realtime depth: protocol 3, presence, live views, read-only job status, Hub notifications with the shell bell and desktop OS notifications, and Hub-persisted Yjs collaboration with history (Milestones 787–815). | [Phase 31J acceptance](PHASE31J_ACCEPTANCE.md) |
| Phase 32-SS1 | ✅ Complete (live passes owed) | SaveSphere Hub platform: provisioning wizard, embedded storage, queue and blob store, managed Cloudflare Tunnel, Google sign-in, whole-domain gating, resumable uploads, streaming backup v2 with local, S3, Google Drive and OneDrive destinations, warm standby, restore drills and the power policy (Milestones 829–857, all shipped; the Drive and OneDrive real-account passes S19 and S20 are owed and may slip). | [Phase 32-SS1 acceptance](PHASE32SS1_ACCEPTANCE.md) |
| Phase 32-SS2 | ✅ Complete (live passes owed) | SaveSphere Notes Core: items, notebooks, tags, links and block IDs, the Tiptap and Yjs editor, tiered history and trash, full-text search, the vault, desktop and Android replicas, the web read cache, export with verified re-import, and the `/savesphere` destination (Milestones 860–888, closed 2026-12-07; decisions PD-155–PD-180). | [Phase 32-SS2 plan](PHASE32SS2_PLAN.md#ss2-as-built-summary), [acceptance](PHASE32SS2_ACCEPTANCE.md) |
| Phase 32-SS3 | Complete at Milestone 924 (2026-12-12), Milestones 889–924; the owner's real-export runs and the live passes are owed ([acceptance](PHASE32SS3_ACCEPTANCE.md)); Phase 32-DX followed and is complete; 32-SS4 followed and is built | SaveSphere Capture and Inbox: capture on every surface, the inbox and the `bookmark` type, the ingest API, mail and watched folders, ten importers and the Markdown mirror (Milestones 889–924, decisions PD-181–PD-204; [plan](PHASE32SS3_PLAN.md)) |
| Phase 32-DX | Complete at Milestone 941 (Milestones 925–941, 2026-12-09 to 2026-12-10); the repository rename and settings (B4, F7) were done on 2026-12-10 with the owner's approval; the phase is live, and only the WinGet catalog install and the outreach posts remain ([acceptance](PHASE32DX_ACCEPTANCE.md)); 32-SS4 followed and is built | Discoverability and public presence: the rename to DUDE-DevTools, `dudetools.top`, 288 prerendered public pages, the landing page with the Deck at `/app`, a landing-page README, contribution files, release notes and unsigned Scoop and WinGet packaging (Milestones 925–941, decisions PD-205–PD-216; [plan](PHASE32DX_PLAN.md#as-built-milestones-925941)) |
| Phase 32-SS4 | Built at Milestone 997 (Milestones 962–997, 2026-12-10 to 2026-12-13); closure is gated on the physical passes (a Galaxy S25 Ultra, a Galaxy Tab with S Pen and a Windows pen device), the owner's real Samsung Notes export and the other owed proofs ([acceptance](PHASE32SS4_ACCEPTANCE.md)); none has been run; 32-SS5 is built (Milestones 1000–1047; the release declaration follows 32-SS6, [acceptance](PHASE32SS5_ACCEPTANCE.md)) | SaveSphere Ink and PDF: ink on every pen-capable surface with `androidx.ink` on Android, hybrid notes (`inkBlock`, `image`), the pdf.js viewer and a separate annotation layer with "Export annotated copy", the Android document scanner, local recognition (Tesseract, the Windows ink recognizer, ML Kit Digital Ink) with an empty cloud slot and the Samsung Notes fidelity pass, search over handwriting, scans and annotations on the Hub and the replicas, and the infinite canvas with live item cards (decisions PD-217–PD-239; [plan and as-built summary](PHASE32SS4_PLAN.md#as-built-summary)) |

<a id="near-term-roadmap"></a>

## Post-Phase-31 Priority — Self-Hosted Distributed Foundation (31A–31J Complete)

**Decision:** complete the distributed foundation and collaboration depth in Phases **31A–31J**, strictly in order, before beginning Phase 32 tool expansion. These inserted IDs preserve all historical Phase 0–31 and future Phase 32–100 references. They are new planned phases, not additional completed Phase 31 milestones. Do not reuse shipped Milestones 593–614 or assign new milestone numbers until implementation planning does so.

The required sequence is **31A → 31B → 31C → 31D → 31E → 31F → 31G → 31H → 31I → 31J → Phase 32**. Complete each phase and its exit gate before starting the next. 31A–31J are complete; 31H's physical, signing and accessibility passes were carried into the 31I final gate ([PD-084](PHASE31I_PLAN.md)) and recorded there, DUDE 2.0 was declared at Milestone 786 (2026-10-23), and 31J closed at Milestone 815 (2026-10-24; [acceptance](PHASE31J_ACCEPTANCE.md)). The first distributed release gate closed at 31I and the collaboration depth at 31J. The SaveSphere program (32-SS1 to 32-SS6) is next, then Phase 32 ([SaveSphere Program](#savesphere-program)). There is no fixed calendar commitment.

Backup/transfer is deliberately moved ahead of mobile delivery, and security controls begin with the first authenticated Hub endpoint. The planning sequence listed backup late and placed collaboration differently in its two summaries; this sequence resolves that inconsistency by making durable recovery part of the first usable release and delivering richer collaboration afterward, before Phase 32. The WebSocket/realtime foundation remains required in 31C–31D.

### Strict phase progression

- **During 31A–31J (all complete):** one phase at a time, including its full scope and exit gate, before moving to the next lettered phase. Maintenance, regression fixes and security fixes to shipped work remain permitted.
- **Phase 32 entry gate:** every phase from 31A through 31J is complete (met 2026-10-24) **and** 32-SS1 to 32-SS6 are complete (added 2026-10-25, [PD-117](PHASE32SS_PLAN.md)). All REST Client and request-collection work stays in Phase 32.
- **After 31J (now):** the [SaveSphere program](#savesphere-program) proceeds one phase at a time, each with its exit gate; 32-SS1 (Milestone 855) and 32-SS2 (Milestone 888) are complete, each with live passes owed, and 32-SS3 (Milestone 924, 2026-12-12) is complete with its real-export runs and live passes owed; Phase 32-DX (inserted between 32-SS3 and 32-SS4 on 2026-12-09, [PD-205](PHASE32DX_PLAN.md)) is complete at Milestone 941 with its owner-approved steps and live passes owed, and 32-SS4 is built at Milestone 997 with its closure gated on the physical passes ([plan](PHASE32SS4_PLAN.md), [acceptance](PHASE32SS4_ACCEPTANCE.md)); 32-SS5 is built at Milestone 1047, with its owed passes gating the release declaration ([plan](PHASE32SS5_PLAN.md), [acceptance](PHASE32SS5_ACCEPTANCE.md)); 32-SS6 (sharing and wrap-up) is built through Milestone 1116, with its gate and the release declaration pending ([plan](PHASE32SS6_PLAN.md)) and ends with the release declaration. After 32-SS6 begin the retained Phase 32 backlog. Local listeners, raw protocols, mTLS, mutation-sensitive features and durable snippet sharing keep their own security/acceptance gates.

<a id="phase-31a"></a>

### Phase 31A — DUDE Core and Workspace Extraction (Complete)

**Depends on:** Phase 31 complete.

**Implementation status:** complete. Milestone 615 records the workspace/core extraction; the inherited dependency-audit blocker was then closed by upgrading Angular and DOMPurify and accepting one unpatched node-forge advisory under `npm run audit:prod`. See [acceptance evidence](PHASE31A_ACCEPTANCE.md). Phase 31B followed it.

- formalize monorepo/workspaces;
- extract framework-neutral tool engines;
- extract domain contracts;
- extract tool registry;
- introduce platform capability interfaces;
- create explicit data-scope types.

**Exit gate:** Portable engines/contracts/registry build without Angular/Electron imports; existing routes, IDs, web/desktop parity and release gates pass.

<a id="phase-31b"></a>

### Phase 31B — Device Identity, Scoped State and Migration (Complete)

**Depends on:** 31A.

**Implementation status:** complete. Milestones 616–626 and a gate-fix commit deliver the stable `dude-devtools-app://` renderer origin, LLM chat over IPC, `@dude-devtools/persistence`, the `apps/device-agent` SQLite Device State Store with its main-process broker, desktop state/journal and secret-reference migration, renderer hydration and scoped key/value persistence, entity repositories with a durable standalone outbox, history/network-run repositories and Settings › This Device with two-step resets; Milestone 627 closes the phase with inventory, documentation, decision records and evidence. See [acceptance evidence](PHASE31B_ACCEPTANCE.md), including the owed installed-build manual pass. No Hub, registration, replay or sync exists yet. Phase 31C is next.

- device ID and registration *model* (the registration handshake itself is 31C);
- local SQLite Device State Store;
- repository abstractions;
- settings scoping;
- local sync journal/outbox (recorded, never replayed, in this phase);
- secure credential storage.

**Exit gate:** Stable device IDs, scoped settings, repository adapters, secure secret references, recoverable migration and durable local outbox work without a Hub.

<a id="phase-31c"></a>

### Phase 31C — Self-Hosted Hub, Identity and Canonical Persistence (Complete)

**Depends on:** 31A–31B.

**Implementation status:** complete (Milestones 628–648; decisions [PD-023–PD-037](../history/DECISION_LOG.md#phase-31c-implementation-decisions), implemented as recorded with amendments to PD-025 and PD-026). Milestones 629–646 deliver `@dude-devtools/sqlite-store`, the `apps/hub` Fastify service with pinned self-signed TLS, the canonical SQLite skeleton and atomic commit repository, the security baseline, audit and local admin channel, owner bootstrap, sessions and recovery, the Node SEA executable, Docker image and Windows service, the device registry with Ed25519 pairing, the authenticated realtime WebSocket with dual-pin TLS rotation, the resident Device Agent over `@dude-devtools/agent-pipe`, Hub enrollment in the Device Store, the Agent Hub client and desktop Hub bridge, the `hub-web` host kind with the Hub admin UI, the local Hub setup wizard, Update Hub, device-assisted owner recovery and the optional Hub installer component; Milestone 647 adds Hub end-to-end, CSP sweep and measurement gates (`npm run test:e2e:hub`, `npm run measure:hub`, CI job `hub-e2e`) and Milestone 648 closes the phase with documentation. See [acceptance evidence](PHASE31C_ACCEPTANCE.md), including the owed installed-build, elevated and manual passes. The Hub holds identity, devices, sessions and audit and a canonical skeleton only: no record endpoints, synchronization or replay existed at this phase's close (delivered in 31D), the Hub web is an admin surface rather than the shared-state web (31E), trusted certificates and public exposure are 31E/31F and backup is 31G.

- self-hosted Hub service (Fastify, per [PD-023](../history/DECISION_LOG.md#phase-31c-implementation-decisions));
- canonical SQLite repository;
- migrations;
- owner authentication;
- device registry;
- API;
- Angular web hosting;
- background-service packaging.

**Exit gate:** A user-owned private Hub starts independently of Electron, supports owner bootstrap/recovery and device registration, owns SQLite WAL through APIs, and remains running with the UI closed.

<a id="phase-31d"></a>

### Phase 31D — Synchronization and Offline Reconciliation (Complete)

**Depends on:** 31B–31C.

**Implementation status:** complete (Milestones 649–662; decisions [PD-038–PD-049](../history/DECISION_LOG.md#phase-31d-implementation-decisions), implemented as recorded with amendments). Milestones 650–653 deliver `@dude-devtools/sync` (categories, `SYNC_POLICIES`, three-way merge, `SYNC_LIMITS`), the sync contracts and protocol version 2, Hub migration 0003, revision and policy enforcement in the commit repository, the `/api/v1/sync` routes, retention compaction and typed `@dude-devtools/api-client` methods; 654–657 deliver device-store migration 0003, the Agent sync engine with its quarantine and conflict inbox, the first-sync preview and the revoked, unenroll and clear-data lifecycle; 658–660 deliver the desktop sync bridge with live apply, Hub admin sync statistics, Settings › Sync and the shell sync indicator; Milestone 661 adds the exit-gate suites and measurements (`npm run test:sync`, `npm run test:e2e:sync`, `npm run measure:sync`) and Milestone 662 closes the phase with documentation. See [acceptance evidence](PHASE31D_ACCEPTANCE.md), including the owed two-machine pass. Synchronization covers enrolled desktops only: Android is 31H, the shared-state Hub web is 31E, sync-time revoked-device verification for Internet exposure is 31F and encrypted backup is 31G.

- environment settings;
- favorites;
- projects;
- workspaces;
- pipelines;
- revision model;
- offline queue;
- conflicts;
- synchronization cursors.

**Exit gate:** Two desktop clients converge through the Hub; offline edits survive restart; revision conflicts, duplicate replay, deletes and revoked devices behave as specified in [Persistence Policy](../architecture/DATA_SYNC_ARCHITECTURE.md#persistence-policy).

<a id="phase-31e"></a>

### Phase 31E — Hub-Served Angular Web and Private Access (Complete)

**Depends on:** 31C–31D.

**Implementation status:** complete (Milestones 663–682; decisions [PD-050–PD-062](../history/DECISION_LOG.md#phase-31e-implementation-decisions), implemented as recorded with amendments to PD-050, PD-053, PD-055, PD-056, PD-058, PD-060 and PD-061). Milestones 664–665 deliver pin-only Hub TLS verification and configured Hub names with the SAN and Host allowlist; 666–667 move every sandboxed tool to static `sandbox/*.html` loader pages loaded by `src` and relax the Hub page CSP without `'unsafe-eval'`; 668 and 673 deliver the built-in local CA (default for new Hubs), certificate import and proxy pins; 669–672 deliver the Hub web service worker for public assets only, static serving upgrades, packaging that always ships the web UI and the Hub share links with the desktop Hub link; 674 makes the Hub e2e trust the Hub certificate; 675 delivers reverse-proxy mode, the gated public mode and per-principal rate limits; 676 and 678 deliver the diagnostics engine and Settings › Endpoint & Exposure; 677 and 679–680 deliver browser device rows, the cookie-only `/api/v1/web` routes, Hub web shared state with the in-browser three-way merge and realtime client, the Hub web Sync UI, the sign-out wipe and the read-only offline boot; Milestone 681 adds the exit-gate suites (`npm run test:e2e:hub`) and Milestone 682 closes the phase with documentation. See [acceptance evidence](PHASE31E_ACCEPTANCE.md), including the owed two-machine, second-PC, reverse-proxy, elevated and first-CI passes. Private mode is delivered; public (Internet) mode can be configured but the Hub refuses to run it until 31F, which also owns external reachability verification, ACME/DNS/dynamic-address support, sync-time revoked-device verification for Internet exposure and the review of the `DUDE_HUB_TEST_*` knobs.

- authenticated Angular application served by Hub;
- browser-safe local execution;
- public/private Hub modes;
- HTTPS configuration;
- endpoint diagnostics.

**Exit gate:** Authenticated Hub web serves shared state, runs browser-safe tools locally, recovers direct routes, and preserves standalone Pages/PWA behavior. Internet mode was not released until 31F passed; 31F released it behind an elevated readiness gate.

<a id="phase-31f"></a>

### Phase 31F — Internet Readiness and Security Hardening (Complete)

**Depends on:** 31C–31E; security design begins in 31C.

**Implementation status:** complete (Milestones 683–699; decisions [PD-063–PD-068](../history/DECISION_LOG.md#phase-31f-implementation-decisions), with the amendments recorded there). Milestone 684 compiles the `DUDE_HUB_TEST_*` knobs out of release builds; 685 persists the flood guard with an automatic IP block and `dude-devtools-hub security blocks list|clear` (Hub migration 0006); 686–687 add owner step-up re-authentication and cookie session rotation (migration 0007) with the Hub web prompt; 688–689 add the throttle lockout audit, optional client-address truncation and owner security alerts on web and desktop; 690–691 add the built-in ACME client (http-01, source `acme`, renewal through the dual-pin rotation); 692 detects dynamic addresses and resolves configured names; 693 adds the Public and ACME firewall rules and the native-listener audit; 694–695 add the Hub-observed external reachability echo and the desktop "Test from this device" probe; 696 verifies revoked devices at sync time with an Internet scenario suite; 697 releases public mode behind the elevated readiness gate (the `--i-understand-unreleased` flag and `DUDE_HUB_UNRELEASED_PUBLIC` variable are removed); 698 fixes operator-certificate name coverage and adds the real Caddy proxy check (`npm run check:caddy-proxy`, a local gate); Milestone 699 closes the phase with documentation. See [acceptance evidence](PHASE31F_ACCEPTANCE.md), including the owed installed-service and elevated runs, a real Let's Encrypt issuance, a real off-LAN reachability pass from a phone on cellular, and the first CI runs of the new suites.

- TLS;
- firewall guidance;
- session security;
- brute-force protection;
- rate limits;
- audit events;
- WebSocket authentication;
- device revocation;
- dynamic address support.

**Exit gate:** TLS, session/origin/CSRF controls, authenticated WebSockets, audit, rate limits, revocation and reachable-endpoint diagnostics pass; public mode is deliberate and no Agent port is exposed.

<a id="phase-31g"></a>

### Phase 31G — Encrypted Backup, Restore and Hub Transfer (Complete)

**Depends on:** 31C–31F; backup design begins with canonical persistence.

**Implementation status:** complete (Milestones 700–719; decisions [PD-069–PD-074](../history/DECISION_LOG.md#phase-31g-implementation-decisions), with the amendments recorded there). Milestone 701 adds the Hub authority epoch and state, reported as optional fields in `hello`, the device token response, the realtime welcome and sync responses; 702 adds `@dude-devtools/hub-backup` (the passphrase-encrypted `.dudebackup` format); 703 and 705 make devices detect a changed Hub authority (device-store migration 0005), stop syncing before any traffic and refuse a destructive rebase when the Hub's history regressed; 704 and 706–707 add the Hub backup core (scrubbed `VACUUM INTO` snapshot, verified atomic write, retention, a DPAPI-protected derived schedule key), the admin methods, scheduler and `dude-devtools-hub backup create|list|verify|schedule` CLI; 708–709 add the offline staged restore (Hub migration 0008, new instance id, epoch + 1, devices marked needs-re-pair) with `backup restore`, `--for-transfer` and `reactivate`; 710–711 add the transfer fence (503 `hub-transferred`, sockets closed 4004), re-attach pairing codes and the owner `GET /api/v1/backup/status`; 712 and 717 add `hub.reconnect` through the Agent, desktop bridge and Settings, so a device keeps its data and pending edits and the first-sync preview decides; 713 adds the Hub web authority gate; 714 adds the view-only Settings › Backup & Transfer and the Devices re-pair actions; 715–716 add the Hub and sync end-to-end drills; 718 adds `npm run measure:backup`; Milestone 719 closes the phase with documentation. See [acceptance evidence](PHASE31G_ACCEPTANCE.md), including the owed real second-machine pass, installed-service and elevated runs and the first CI runs of the new suites. Transfer is manual: there is no automatic failover, and backups are whole-buffer (about five times the database in Hub memory; see the measured limits).

- encrypted backup/export;
- restore;
- promote a new Hub machine;
- endpoint/device reconnection flow.

**Exit gate:** Restore a consistent encrypted backup on another owned machine, keep exactly one active authority and reconnect devices without losing pending edits or replaying stale history blindly.

<a id="phase-31h"></a>

### Phase 31H — React Native Android Shell and Sync (Complete; Passes Recorded in the 31I Gate)

**Depends on:** 31A–31G.

- Expo Android preview with Home, Tools, Search, Favorites and Settings;
- explicit QR/paste enrollment, native signing and pinned HTTPS/WebSocket transport;
- shared registry/search, generated lazy binding discovery and shared native design tokens;
- contract-first Hub category filtering and favorites/settings consent previews;
- isolated app-private SQLite contexts, durable outbox and foreground-only synchronization;
- confirmed recovery, archive, cache clearing, disconnect and restore/re-pair;
- local APK/AAB packaging, native/emulator acceptance and measured performance evidence.

**Implementation record:** Milestones 720–728 are described in [Phase 31H acceptance](PHASE31H_ACCEPTANCE.md) and [the decisions](PHASE31H_PLAN.md). Local debug APK compilation and seven native security tests on each of API 29 and API 36 have passed. Local automated regressions, disposable-key APK/AAB builds and both Maestro journeys on each API have passed. Protected signing/install evidence, manual accessibility and a physical Android pass remain required and are carried into the single 31I/DUDE 2.0 final gate ([PD-084](PHASE31I_PLAN.md)); they are not closed by this phase. Tool screens are metadata-only in this phase; the executable binding map is initially empty.

**Exit gate:** Android connects/authenticates/registers, uses shared registry/design tokens/API/sync contracts, isolates environment state and handles local cache/offline/session failure cleanly. The documented regressions, signed APK/AAB/install evidence, accessibility and physical LAN/off-LAN/offline/restore passes are recorded at the 31I final gate rather than before 31I starts. Recording them does not by itself complete DUDE 2.0.

<a id="phase-31i"></a>

### Phase 31I — Initial Mobile Tool Set and DUDE 2.0 Gate (Complete)

**Depends on:** 31H implementation; 31H's owed passes are part of this phase's exit gate.

- first 30-50 portable tools;
- mobile-native controls;
- QR/barcode/share-sheet/device utilities where appropriate.

**Acceptance status (2026-10-23):** the final automated gate passed on `9f0575ce` (691 package files / 4,686 tests, 778 Angular files / 8,380 tests, lint, mobile, portable and Electron gates). Protected signing (group A) passed: the protected key signs the local `0.0.1017` build and the CI-built draft `v0.0.1018`. The first CI run of the Android journeys is green (run 39889069778, 43 journeys on API 29 and API 36); CI was then sped up with sharded emulators, a once-built APK, Gradle/ccache caching, arm64-v8a-only preview builds, Markdown-only and path-based gating and cancelled superseded pull-request runs. On a Galaxy S25 Ultra (API 37, arm64) with the protected preview, **43 of 43 journeys passed with no retries**; Share-to-DUDE, file open/save, camera scanning and TalkBack (owner-reported), LAN and Tailscale pairing, offline replay, restore and re-pair, revocation, changed authority with a regressed Hub and the incompatible-Hub refusal are recorded; startup was 105–135 ms with 106,384 KiB PSS. The published arm64-v8a preview (draft `v0.0.1029`) is APK 97,681,008 B and AAB 43,081,033 B. The owner then reported the remaining sessions complete (owner-reported; per-step detail not recorded): the pin active/next rotation, font scale 2.0 and bare links, the per-tool physical measurements and all of group G (installed NSIS and Hub, elevated runs, second PC, real Let's Encrypt with a phone on cellular, second-machine transfer). Not exercised on the phone: the missing-Keystore and corrupt/full-storage failure cases (they need a rooted or debuggable build); they are carried forward as automated-only by [PD-098](../history/DECISION_LOG.md), and the enrolled catch-up figures are not recorded. **Milestone 786 landed (2026-10-23):** every Definition of Done box is ticked, the root version base is `2.0.0` and DUDE 2.0 is declared ([close-out](PHASE31I_ACCEPTANCE.md#milestone-786-close-out)).

**Implementation record:** Implementation milestones 729–786 landed ([Phase 31I acceptance](PHASE31I_ACCEPTANCE.md) holds the recorded verification, the DUDE 2.0 Definition of Done status and the guided manual script). The decisions are in [the Phase 31I plan](PHASE31I_PLAN.md) (PD-084–PD-098) and its as-built map and deviations; the plan promised: a locked 40-tool list with a reserve and swap rule, a mobile-owned declarative kit, a fixed host-polyfill set, worklet off-thread execution for six heavy tools, Share-to-DUDE, camera scanning, bwip-js barcodes on every surface, a new all-surface `device-info` tool and on-device Maestro journeys. As built, all 40 tools and the framework landed with no reserve swap and 43 on-device journeys pass on API 29 and API 36. Milestone 782 fixed the first-launch SQLite crash with a serial statement gate and Milestone 783 measured and set the per-tool input budgets and emulator-fixture release thresholds. Documentation (784), acceptance evidence (785) and DUDE 2.0 (786) then landed. DUDE 2.0 was declared at Milestone 786, after every Definition of Done item had recorded evidence.

**Exit gate:** The 40 listed compatible tools (or recorded reserve swaps) have usable native UI and shared-engine verification on API 29, API 36 and a physical phone; the carried Phase 31H passes (protected signed install, physical LAN/off-LAN/offline/restore/re-pair, failure cases, TalkBack, native measurements and first CI runs) and the owed 31B–31G manual passes are recorded (met at Milestone 786; two failure cases are automated-only under PD-098); APK/AAB build/install evidence and all [DUDE 2.0 Distributed Release Definition of Done — All Planned](QUALITY_AND_RELEASE.md#dude-20-distributed-release-definition-of-done--all-planned) release checks are recorded.

<a id="phase-31j"></a>

### Phase 31J — Hub Collaboration and Realtime Depth (Complete)

**Depends on:** 31D–31I for delivery; realtime transport foundation starts in 31C.

**Implementation status:** complete (Milestones 787–815, closed 2026-10-24; [acceptance](PHASE31J_ACCEPTANCE.md)). Decisions PD-099–PD-115 were recorded at Milestone 787 in [Phase 31J decisions](PHASE31J_PLAN.md): Yjs only for scratchpad snippets, user-script bodies and Markdown Workspace Hub rooms, over a separate authenticated `/api/v1/collab` socket with Hub-persisted state materialized into the existing sync records; presence for every principal; a persisted Hub notification inbox with a shell bell; read-only job status; and live views. The foundation is the authenticated Hub realtime WebSocket (31C) and its Hub web client (31E).

- presence;
- Yjs where appropriate;
- realtime document updates;
- notifications/job status.

**Exit gate:** Presence, selected Yjs collaboration, realtime document updates and notifications/job-status contracts honor authorization, content consent and retention. Future privileged job execution remains deferred to Phase 88. **Met at Milestone 815:** the Hub suites, the two-browser drill and the two-desktop sync drill passed ([acceptance](PHASE31J_ACCEPTANCE.md)); the physical and installed passes (two PCs over LAN and in public mode, the installed Hub and Docker image, a real backup-failure notification and toast, NVDA, cursor colors, a real offline edit, restore onto a second machine, a Hub memory watch and the phone shown as online) are owed and recorded there as a guided script. Named participants and guest permissions stay in Phase 53, and remote job execution in Phase 88.

### Deferred stage — Remote Device Execution (Phase 88)

- authenticated Agent channels;
- capability-scoped commands;
- confirmations;
- audit;
- secure job protocol.

This preserves the planning sequence's eleventh stage as optional later work. Phase 32 local services, registered-device presence, mobile notifications and synchronization are not authorization to activate remote privileged execution.

### Foundation traceability and later-phase overlap

| Earlier planning stage | Authoritative schedule | Later roadmap ownership |
|---|---|---|
| 1. Core extraction | 31A | CLI/SDK/extensions reuse it in Phases 37–38, 56–63 and 97–98 |
| 2. Device identity/local data | 31B | Device/runtime depth remains capability-specific |
| 3. Hub foundation | 31C | Phase 81 deepens identity; Phase 96 adds organizational operations |
| 4. Sync | 31D | Phase 82 adds E2EE/extended categories; Phase 83 adds continuity depth |
| 5. Web self-hosting | 31E | Phase 92 expands browser/device compatibility |
| 6. Networking/security | 31F | Phase 86 adds enterprise security/policy |
| 7. React Native shell | 31H | Phase 91 expands mobile/iOS |
| 8. Mobile tools | 31I | Phase 91 adds remaining mobile capabilities |
| 9. Collaboration/realtime | Foundation 31C–31D; depth 31J | Phase 53 expands self-hosted/accountless collaboration; vendor-hosted Phase 84 remains conditional |
| 10. Backup/Hub transfer | Pulled forward to 31G | Later standby and organization-scale operations in Phase 96 |
| 11. Remote execution | Deferred to Phase 88 | Phases 89–90 extend remote environments/placement |

### Relative effort and planning posture

Planning estimate for one capable developer working heavily with AI assistance:

| Area | Relative effort |
|---|---:|
| Repository/package refactor | Medium |
| Core logic extraction | Large |
| Device data-scope model | Medium |
| Device SQLite integration | Medium |
| Self-hosted Hub | Large |
| Authentication | Medium |
| Canonical SQLite repository | Medium |
| Sync engine | Large |
| Offline conflict handling | Large |
| Angular Hub integration | Medium |
| Internet exposure/setup UX | Medium/Large |
| Security hardening | Large |
| React Native shell | Large |
| Mobile tool UI | Very large |
| Backup/Hub transfer | Medium |
| Remote Device Agent | Very large |
| Automatic standby/failover | Very large / deferred |

The full vision remains more like building a small distributed platform than merely adding a backend to an Angular application.

These are relative engineering-effort estimates from planning, not elapsed-time promises or evidence of completion. Re-estimate each stage after inspecting its affected code and dependencies; mobile UI and sync/conflict correctness are major workstreams even with AI assistance.

<a id="savesphere-program"></a>

## SaveSphere Program — Phases 32-SS1 to 32-SS6, with Phase 32-DX inserted (32-SS1 to 32-SS3 Complete; 32-SS4 built, closure gated on physical passes; 32-SS5 built, release declaration owed; 32-SS6 built, declaration pending)

**Decision (2026-10-25):** SaveSphere, the owner's personal knowledge system, is built inside DUDE as six inserted phases, **32-SS1 to 32-SS6**. They run strictly in order after 31J and before Phase 32 ([PD-117](PHASE32SS_PLAN.md)). As with 31A–31J, the inserted identifiers keep every historical Phase 0–31J reference and every retained Phase 32–100 identifier. The decisions are [PD-116–PD-140](PHASE32SS_PLAN.md), the product and design are in [SaveSphere documentation](../savesphere/README.md), and the release checklist is the [SaveSphere First Release Definition of Done](QUALITY_AND_RELEASE.md#savesphere-first-release-definition-of-done--all-planned). 32-SS1 and 32-SS2 are built (below; 32-SS2 is Milestones 860–888, decisions PD-155–PD-180), 32-SS3 is built (PD-181–PD-204; Milestones 889–924), 32-SS4 is built (PD-217–PD-239; Milestones 962–997, [plan](PHASE32SS4_PLAN.md), [acceptance](PHASE32SS4_ACCEPTANCE.md)) with its closure gated on the physical passes, 32-SS5 is built (PD-242–PD-267; Milestones 1000–1047, [plan](PHASE32SS5_PLAN.md), [acceptance](PHASE32SS5_ACCEPTANCE.md)) with the release declaration owed, and 32-SS6 is built through Milestone 1116 (PD-268–PD-295; [plan](PHASE32SS6_PLAN.md)) with its sharing gate passed and the release declaration pending the owner's passes. Each phase gets its milestone numbers, a decisions section and an acceptance document when it is planned. Any further capability enters scope only by a dated decision ([PD-140](PHASE32SS_PLAN.md)).

The required sequence is **31J → 32-SS1 → 32-SS2 → 32-SS3 → 32-DX → 32-SS4 → 32-SS5 → 32-SS6 → Phase 32**. Phase 32-DX is not part of SaveSphere; it is inserted into the same sequence by [PD-205](PHASE32DX_PLAN.md) (2026-12-09) and keeps its own label, so no SaveSphere identifier changes. There is one SaveSphere release declaration, at the end of 32-SS6, and it includes sharing ([PD-117](PHASE32SS_PLAN.md)). Maintenance, regression and security fixes to shipped work remain permitted throughout. The 31J owed passes did not gate 32-SS1, the 32-SS1 owed passes do not gate 32-SS2, and the 32-SS2 owed passes do not gate 32-SS3, and the 32-SS3 owed passes gate neither 32-DX nor 32-SS4 ([PD-201](PHASE32SS3_PLAN.md)). Unlike them, the 32-SS4 physical passes gate that phase's closure ([PD-237](PHASE32SS4_PLAN.md)); they do not gate starting 32-SS5.

**Dated scope:** On 2026-12-12, [PD-240](PHASE32SS_PLAN.md#2026-12-12-sample-data-generator) adds the opt-in Sample Data Generator. Quick Simulation is the delivered public-web slice; its current usage, isolation behavior and limitations are recorded in the [generator plan](Sample%20DataGen%20PLAN.md#using-sample-data-2026-12-12). Real Hub remains limited to a Sample Data-enabled installed runtime and its linked temporary Hub/agent flow; ink overlay and full shared Workbench model sync are not yet verified.

<a id="phase-32-ss1"></a>

### Phase 32-SS1 — Hub Platform for SaveSphere (Complete; live passes owed)

**Status:** complete at Milestone 855 (started 2026-10-27, closed 2026-10-30), with the live passes owed; Milestones 856 and 857 then shipped the Google Drive and OneDrive destinations, so **all of Milestones 829–857 are shipped**. Milestones **829–857**, with decisions PD-141–PD-154, the as-built summary and the milestone map in the [Phase 32-SS1 plan](PHASE32SS1_PLAN.md#ss1-as-built-summary) and the automated evidence and the guided owner script (S1 to S20, blocking and may-slip marked) in the [Phase 32-SS1 acceptance](PHASE32SS1_ACCEPTANCE.md). The scope additions (public-CA trust mode for the Agent, desktop and Android, the standby pull grant, the power-policy change, ingest-token scrub and reissue, the Hub-offline page and the Hub-internal job queue) are the [dated PD-140 entry of 2026-10-27](PHASE32SS_PLAN.md#dated-scope-entries-pd-140). **Milestone numbers:** 829 decisions; 830–835 feasibility, secrets, `savesphere.db`, blob store, queue and provisioning; 836–840 tunnel, public-CA trust and Android acceptance; 841–845 Google sign-in, ingest, route gating and uploads; 846–850 backup v2, destinations, standby and the restore drill; 851–853 power policy, Hub-web status and the desktop wizard; 854 exit suites; 855 as-built documentation and the acceptance script; 856 Google Drive and 857 OneDrive plus the acceptance amendment (both built 2026-10-30 after the gate closed; real-account passes S19 and S20, may slip to a named follow-up without reopening the gate) ([PD-150](PHASE32SS1_PLAN.md)). As with 31E–31J, the real Cloudflare, Google, Windows-service, second-machine, standby, Android-device and browser passes are owed and recorded as a guided script; 32-SS2 is not gated on them ([PD-154](PHASE32SS1_PLAN.md)).

**Depends on:** 31C–31J (Hub, sync, web, Internet readiness, backup, collaboration).

- provisioning wizard run when a machine is designated Hub: embedded SQLite content store, FTS5, vector index, content-addressed blob store behind a pluggable `BlobStore`, cache and a durable job queue with isolated workers; re-runnable with per-component status ([PD-118](PHASE32SS_PLAN.md));
- the owner's bare domain with path routing, a `www` redirect and the token-only ingest path ([PD-119](PHASE32SS_PLAN.md));
- DUDE-managed, remotely managed Cloudflare Tunnel (supervised `cloudflared`, owner-pasted connector token) as the default ingress and direct Public mode as the alternative, both through the readiness gate with tunnel-aware blockers, public-CA trust for the tunnel domain on the Agent, desktop and Android, and the edge-TLS disclosure ([PD-120](PHASE32SS_PLAN.md), [PD-142](PHASE32SS1_PLAN.md), [PD-143](PHASE32SS1_PLAN.md));
- Google OIDC owner sign-in with linked accounts and the password/recovery fallback ([PD-121](PHASE32SS_PLAN.md));
- sign-in for every page and API on the domain (static assets public, the allowlist enforced by a probe spec); the Pages companion unchanged ([PD-122](PHASE32SS_PLAN.md), [PD-144](PHASE32SS1_PLAN.md));
- power-policy check with a two-step elevated change, the cached Hub-offline page and warm-standby (pull) promotion guidance ([PD-123](PHASE32SS_PLAN.md), [PD-151](PHASE32SS1_PLAN.md), [PD-152](PHASE32SS1_PLAN.md));
- resumable chunked uploads into the blob store;
- streaming, chunked backup v2 without the 512 MiB ceiling, covering the blob store, with 7/4/6 retention, verify-on-write and a monthly restore drill, to local, S3-compatible, standby-device (pull), Google Drive (Milestone 856, built; its real-Drive pass is S19) and OneDrive (Milestone 857, built; its real-account pass is S20) destinations ([PD-124](PHASE32SS_PLAN.md), [PD-150](PHASE32SS1_PLAN.md)).

**Exit gate:** a fresh Windows install designated as Hub completes the wizard, and the owner's domain serves the full DUDE web behind Google sign-in through the tunnel and, separately, through direct Public mode. The Hub stays usable with Google unreachable. A backup larger than 512 MiB, including blobs, verifies and restores on a second machine under the 31G authority rules. New routes keep contract-first parity, closed-list audit events and the confirmation-boundary specs. **Met by automated evidence at Milestone 855** (the real-process `70-platform` suite with a fake OpenID provider and a stub `cloudflared`, the generated 591 MiB backup and restore with bounded memory, MinIO, the route-gating probe and the crash and fault suites; [acceptance](PHASE32SS1_ACCEPTANCE.md#automated-exit-gate-evidence)); the live passes S1 to S19 are owed.

<a id="phase-32-ss2"></a>

### Phase 32-SS2 — SaveSphere Notes Core (Complete; live passes owed)

**Status:** complete at Milestone 888 (started 2026-10-31, closed 2026-12-07), with the live passes owed. Milestones **860–888**, with decisions PD-155–PD-180 in the [Phase 32-SS2 plan](PHASE32SS2_PLAN.md), its [as-built summary](PHASE32SS2_PLAN.md#ss2-as-built-summary) (the corrected milestone map, every deviation, the known gaps and what 32-SS3 inherits) and the automated evidence and the guided owner script (V1 to V11) in the [Phase 32-SS2 acceptance](PHASE32SS2_ACCEPTANCE.md). **Milestone numbers:** 860 decisions; 861–863 the go/no-go spikes; 864–869 the Hub store, documents, routes, attachments and search; 870–875 the web slice, editor, organizing UI, history, trash, Home panels and the opt-in read cache; 876–879 the desktop replica and the two-desktop e2e; 880–881 the Android replica and editor host; 882–884 the vault (core, routes, web UI, Android screens); 885–886 export and verified re-import; 887 the exit suites and the as-built audit; 888 the as-built documentation and the acceptance script. The scope additions (vault recovery key, Android vault token, verified re-import, vault export passphrase, the opt-in web read cache, the SaveSphere sync category and replica database, math, three new packages) are the [dated PD-140 entry of 2026-10-31](PHASE32SS_PLAN.md#dated-scope-entries-pd-140). As with 31E–32-SS1, live Android, desktop and browser passes are owed and do not gate 32-SS3 ([PD-180](PHASE32SS2_PLAN.md)).

**Depends on:** 32-SS1.

- the item model, notebooks and collections by reference, tags, typed links, `[[wikilinks]]`, backlinks and stable block IDs ([PD-128](PHASE32SS_PLAN.md));
- the Tiptap/ProseMirror editor bound to Yjs, with autosave and visible save state ([PD-129](PHASE32SS_PLAN.md));
- attachments and originals in the blob store;
- tiered version history, restore as a forward edit, a 30-day trash and step-up purge ([PD-130](PHASE32SS_PLAN.md));
- full-text search (FTS5, PD-168);
- the vault, with a recovery key and an Android vault token ([PD-138](PHASE32SS_PLAN.md), PD-175–PD-177);
- full desktop and Android replicas with an outbox and Yjs merge, plus the web read cache ([PD-126](PHASE32SS_PLAN.md));
- full open-format export with verified re-import of DUDE's own format ([PD-133](PHASE32SS_PLAN.md), PD-178, PD-179); as built, a Hub owner-route and typed-client feature: the web and Android export and import screens are not built;
- the `/savesphere` shell destination (exception #15), SaveSphere Home panels and palette commands ([PD-125](PHASE32SS_PLAN.md)).

**Exit gate:** typed notes are created, edited offline on a desktop and on Android, and merged without loss. History thins without touching originals. The vault stays out of indexes and replicas. Export round-trips. The as-built constraints recorded for 32-SS2 in [PHASE32SS_PLAN](PHASE32SS_PLAN.md#as-built-constraints-the-phases-must-resolve) are resolved by recorded decisions. **Met by automated evidence at Milestone 888** (the two-desktop offline-merge e2e, the Android offline-merge spec, the thinning-beside-originals, vault-leak and export round-trip suites, the confirmation-boundary specs, the 50,000-item search harness with p95 about 95 ms against 200 ms, and the constraint audit with 10 of 10 rows holding; [acceptance](PHASE32SS2_ACCEPTANCE.md#automated-exit-gate-evidence)); the live passes V1 to V11 are owed.

**Where 32-SS3 started from.** The `SAVESPHERE` port and store, the replica outbox and driver on desktop and Android, the Hub notes services and document store, the Needs review list (to fold into the inbox), the verified-import pipeline (the base for third-party importers) and the ingest scaffold of 32-SS1. Open items it inherits: the web and Android export and import screens are not built (routes and typed client only), the web initial bundle is over its 1.35 MB warning budget (decision open), Android has no `FLAG_SECURE` on the vault screens, the desktop has no vault IPC, `items.type` holds only `note` and `file` (a new built-in type needs a table rebuild), and 32-SS3 records its own Android permissions and the PD-053 amendment for the capture queue. See [what 32-SS3 inherits](PHASE32SS2_PLAN.md#what-32-ss3-inherits). Milestone 889 decided each of these: the screens are built in 32-SS3 (PD-197, PD-203), `bookmark` arrives by a table rebuild (PD-182), the Android permissions are PD-186, the PD-053 amendment is PD-187 and the Needs review list folds into the inbox (PD-183); `FLAG_SECURE`, the desktop vault IPC and the bundle budget stay open (PD-203).

<a id="phase-32-ss3"></a>

### Phase 32-SS3 — SaveSphere Capture and Inbox (Complete; real-export runs and live passes owed)

**Depends on:** 32-SS2.

**Status:** complete at Milestone 924 (started 2026-12-07, closed 2026-12-12), with the owner's ten real-export runs and the live passes owed. Milestones **889–924**, with decisions PD-181–PD-204 in the [Phase 32-SS3 plan](PHASE32SS3_PLAN.md), its [as-built summary](PHASE32SS3_PLAN.md#ss3-as-built-summary) (what shipped, the planned structure confirmed or corrected, the status of every decision, the constraint audit, the known limitations and the gate record) and the automated evidence, the guided real-export runs (R1 to R10) and the owed live passes (L1 to L8) in the [Phase 32-SS3 acceptance](PHASE32SS3_ACCEPTANCE.md). **Milestone numbers:** 889 decisions; 890–892 the spikes and the go/no-go; **Track A** capture core 893–904; **Track B** mail and folders 905–911; **Track C** import and mirror 912–922; 923 the exit suites; 924 the as-built documentation. The scope changes are the [dated PD-140 entry of 2026-12-07](PHASE32SS_PLAN.md#dated-scope-entries-pd-140).

The list below is what was built. Where the build differed from the decisions as first worded, the plan's as-built entries win: for example the `save@` mail pipeline keeps the raw message as an ordinary attachment, polling is the `mail.poll` queue schedule rather than a new Hub job id, OneNote is read through Microsoft Graph only, export is whole-library only, and the mirror and the external editor are Windows desktop only.

- quick capture on every surface (a desktop global hotkey, the palette and Home panel, an Android home-screen widget and Quick Settings tile), the Android share target with a file-based queue and one capture-only WorkManager job, the Hub-only PWA share target and encrypted capture queue, drag-and-drop, the ingest API with scoped tokens, `save@<domain>` (a Cloudflare Email Worker), Gmail, Outlook/Microsoft 365 including employer tenants, Teams self-chat, IMAP and per-device watched folders ([PD-131](PHASE32SS_PLAN.md), [PD-184](PHASE32SS3_PLAN.md)–[PD-194](PHASE32SS3_PLAN.md));
- the `bookmark` item type and an inbox with an untriaged flag, snooze, bulk triage and Needs review folded in ([PD-182](PHASE32SS3_PLAN.md), [PD-183](PHASE32SS3_PLAN.md));
- the import framework and ten importers (Samsung Notes PDF, Evernote, OneNote, WhatsApp, Teams, Instagram, TikTok, mbox and eml, folders and Markdown, browser bookmarks) through official channels only, plus the export and import screens 32-SS2 did not build ([PD-132](PHASE32SS_PLAN.md), [PD-197](PHASE32SS3_PLAN.md));
- exact dedupe and idempotent capture ([PD-185](PHASE32SS3_PLAN.md));
- the SSRF-safe link/metadata fetcher with a readable-text snapshot, and the per-item "Archive original" for video through a `yt-dlp` the owner installs ([PD-190](PHASE32SS3_PLAN.md), [PD-191](PHASE32SS3_PLAN.md));
- the two-way Markdown mirror and the external-editor round-trip on Windows desktops ([PD-133](PHASE32SS_PLAN.md), [PD-195](PHASE32SS3_PLAN.md), [PD-196](PHASE32SS3_PLAN.md));
- the office-PC modes, with employer-tenant Graph first-class by the owner's decision ([PD-127](PHASE32SS_PLAN.md), [PD-193](PHASE32SS3_PLAN.md)).

**Moved out of this phase (dated PD-140 entry of 2026-12-07):** the Android `ACTION_EDIT` round-trip, DOCX and EPUB text extraction, thumbnails of captured files, and OCR and handwriting recognition (32-SS4 picks the local engines and backfills text recognition for scanned pages and Samsung Notes PDFs, [PD-229](PHASE32SS4_PLAN.md), [PD-230](PHASE32SS4_PLAN.md); transcription is 32-SS5).

**Exit gate (met by automated evidence; the live passes and real-export runs are owed):** each channel captures while offline and replays without duplicates. Each importer passes its synthetic-fixture suite with preview, idempotent re-run and a report, and the owner's real-export run of each is recorded in the acceptance document (blank until run). The mirror round-trips both ways under the Destructive-Action Contract. The SSRF, ingest-token, mail and hostile-archive suites pass and the vault-leak suite stays green. Live Android, mail, Gmail, Graph and mirror passes are owed as a guided script and do not gate 32-SS4 ([PD-201](PHASE32SS3_PLAN.md)).

<a id="phase-32-dx"></a>

### Phase 32-DX — Discoverability and Public Presence (Complete and live)

**Depends on:** 32-SS3 (closed at Milestone 924). It does not depend on, or block, any SaveSphere work beyond its place in the sequence.

**Status:** complete at Milestone 941 (Milestones 925–941, 2026-12-09 to 2026-12-10), with decisions PD-205–PD-216 in the [Phase 32-DX plan](PHASE32DX_PLAN.md) and its [as-built summary](PHASE32DX_PLAN.md#as-built-milestones-925941). Two outward-facing steps were **done on 2026-12-10** with the owner's approval: B4 (`gh repo rename DUDE-DevTools` and the local remote) and F7 (`gh repo edit` description, homepage and topics, Discussions, labels, seed `good first issue` issues #29 to #33). The phase is pushed and live at `dudetools.top`. The owner's DNS, Pages, Search Console, social-preview, WinGet-token and publishing steps are done, and the live passes closed on 2026-12-10 except the WinGet catalog install (waiting for the catalog to accept the first submission) and the outreach posts (the owner's). Milestone 960 fixed the public pages' layout shift that PageSpeed measured. The evidence, the gate record and the owner's checklist are in the [Phase 32-DX acceptance](PHASE32DX_ACCEPTANCE.md). [Phase 32-SS4](#phase-32-ss4) followed and is built (closure gated on physical passes). The product boundary it amends is recorded in [PD-212](PHASE32DX_PLAN.md) and in the PRD's [Dense over decorative](../DUDE_PRD.md#dense-over-decorative) principle.

DUDE has no public entry points: the web build is a client-only SPA whose deep links answer HTTP 404, and the README reads as an engineering log. This phase makes the product findable and describable without changing what the workbench is.

- a public landing page, `/tools` browse, eight category pages, a `/desktop` page and one prerendered page per web-capable tool (273 of 334 at planning time, plus a small allow-list), with per-route titles, canonical URLs, Open Graph tags, JSON-LD, a sitemap and `robots.txt`, through Angular's static prerender with a go/no-go spike and a static-generator fallback ([PD-207](PHASE32DX_PLAN.md), [PD-208](PHASE32DX_PLAN.md));
- an optional literal-only `seo` manifest field, hand-written for about 40 tools and derived for the rest ([PD-209](PHASE32DX_PLAN.md));
- the public domain `dudetools.top` on GitHub Pages, retiring the github.io address and the 404-redirect trick ([PD-206](PHASE32DX_PLAN.md));
- a landing route in every host with the Deck moved to `/app`, a documented shell exception in `core/routing/app.routes.ts` ([PD-210](PHASE32DX_PLAN.md));
- the rename of everything to DUDE-DevTools, scripted and guarded by a stale-name lint, with no migrations ([PD-211](PHASE32DX_PLAN.md));
- a landing-page README with a docs split, contribution files and templates, generated release notes and a public changelog, and unsigned Scoop and WinGet packaging ([PD-213](PHASE32DX_PLAN.md), [PD-214](PHASE32DX_PLAN.md));
- generated social images, screenshots and a demo GIF, and an outreach checklist the owner executes ([PD-216](PHASE32DX_PLAN.md)).

**Scope ceiling:** public pages for discoverability only. No advertising, analytics or tracking, no account wall, no blog or article pages, no server rendering of the application itself, and no DUDE-operated hosted service. New scope needs a dated PD-140-style entry.

**Deferred (PD-215):** Microsoft Store listing, Store (MSIX/appx) packaging and Authenticode code signing are deferred entirely and unscheduled. The installer stays an unsigned NSIS `.exe` distributed through GitHub Releases, Scoop and WinGet; the appx target was dropped in Phase 31C ([PD-025](../history/DECISION_LOG.md#phase-31c-implementation-decisions)).

**Exit gate (met by automated evidence; the live passes and the owner's steps are owed):** the prerendered `json` page and the landing page return their own title, description, canonical URL, Open Graph tags, valid JSON-LD and visible text without JavaScript; the sitemap count equals the in-scope pages; the production build's direct routes (`/`, `/app`, a tool route, a non-prerendered route and an offline reload) work with no 404 redirect; Electron, the Hub and Android land on `/app`; the offline cache budget holds; the landing page passes the theme-contrast matrix in every theme; the stale-name guard passes. The owner's DNS, Search Console, Rich Results and social-unfurl checks are owed as a guided script in `PHASE32DX_ACCEPTANCE.md` and do not gate 32-SS4.

<a id="phase-32-ss4"></a>

### Phase 32-SS4 — SaveSphere Ink and PDF (Built; closure gated on physical passes)

**Depends on:** 32-SS2 (32-SS3 for the Samsung Notes fidelity pass).

**Status:** built at Milestone 997 (2026-12-13); **closure is gated on the physical passes** ([PD-237](PHASE32SS4_PLAN.md)). Milestones **962–997**, with decisions PD-217–PD-239 in the [Phase 32-SS4 plan](PHASE32SS4_PLAN.md) and its [as-built summary](PHASE32SS4_PLAN.md#as-built-summary): decisions (962), **four spikes** with a recorded go/no-go (963 ink, 964 recognition, 965 PDF and scanner, 966 canvas), then **four gated tracks**: **A** ink core and hybrid notes (967–975), **B** PDF and scanner (976–982), **C** recognition and Samsung Notes (983–989) and **D** canvas (990–995); exit suites at 996 and the as-built documentation with the acceptance script at 997. Every track gate and the exit suites are green for what ran; nothing has run on a physical device, a pen, a packaged build, a Docker daemon, an elevated terminal, a real PDF viewer or one of the owner's real exports, and ink recognition on a Windows Hub is not claimed until the owner's elevated service-account run passes. The 13 owed proofs are guided scripts in [PHASE32SS4_ACCEPTANCE.md](PHASE32SS4_ACCEPTANCE.md). The [32-SS3 owed passes](PHASE32SS3_ACCEPTANCE.md) do not gate this phase ([PD-201](PHASE32SS3_PLAN.md)). 32-SS5 is built at Milestone 1047, with its owed passes gating the release declaration ([plan](PHASE32SS5_PLAN.md), [acceptance](PHASE32SS5_ACCEPTANCE.md)).

**Spike outcome (Milestones 963–966, 2026-12-10): go for all four tracks.** The TypeScript brush port is the one ink renderer (the WASM core is only a CI oracle), Tesseract is the default OCR engine on every Hub host with the Windows helper reserved for ink, `@cantoo/pdf-lib` writes the annotated copy, and our own canvas engine is confirmed with a transient drag layer. The Hub service-account proof, the real Samsung export, ML Kit digital ink, the three PDF viewers and the S25 Ultra, Tab and Windows-pen device checks are owed live proofs that block only the live confirmations named ([spike results and owed list](PHASE32SS4_PLAN.md#milestone-966--canvas-spike-and-the-gono-go)); the build followed in four tracks and is recorded in the plan's as-built summary.

- vector ink with pressure and tilt on **any pen-capable surface**: `androidx.ink` on the Galaxy S25 Ultra and Samsung S Pen tablets (a Kotlin wet layer over the WebView editor), Pointer Events in the Windows desktop app **and in Hub web in a browser**, and ink that is view-only without a pen unless the per-device "Draw with finger or mouse" toggle is on ([PD-129](PHASE32SS_PLAN.md), [PD-221](PHASE32SS4_PLAN.md), [PD-222](PHASE32SS4_PLAN.md));
- hybrid ink and typed notes: an `inkBlock` node between paragraphs, an **`image` node** with an optional ink overlay (closing the 32-SS3 deferral), paper backgrounds, shape snapping and convert-to-text ([PD-223](PHASE32SS4_PLAN.md));
- the PDF viewer (pdf.js on every client) and a separate annotation layer (text markup, comments, text boxes, ink, eraser, lasso, a page outline panel), with "Export annotated copy" writing **real PDF annotations plus a "Flatten" option** ([PD-225](PHASE32SS4_PLAN.md)–[PD-227](PHASE32SS4_PLAN.md));
- the Android document scanner (the ML Kit scanner from Google Play services, no new permission), where **the owner chooses at scan time** between a new PDF item and pages added to the open note ([PD-228](PHASE32SS4_PLAN.md));
- infinite canvases with live item cards, on **our own engine** over Yjs and the shared ink engine, scheduled as the last track ([PD-233](PHASE32SS4_PLAN.md), [PD-234](PHASE32SS4_PLAN.md));
- OCR of scanned pages and images and handwriting recognition for search, with **local engines and an empty cloud slot**: Tesseract WASM as the default OCR on every Hub host (the Milestone 964 spike measured it equal to Windows OCR on clean text and much better on photographed and handwriting-like images), the Windows ink recognizer when the Hub runs on Windows, ML Kit Digital Ink on Android, handwriting recognized at write time and stored with the ink, **English only**; it backfills text recognition for the PDF pages that 32-SS3 marks "awaiting text recognition", extracts note attachments too and adds a recognition sweep ([PD-224](PHASE32SS4_PLAN.md), [PD-229](PHASE32SS4_PLAN.md), [PD-230](PHASE32SS4_PLAN.md); amends [PD-198](PHASE32SS3_PLAN.md)). The cloud provider interface and its settings are built with no adapter; whether one is used stays 32-SS5 ([PD-135](PHASE32SS_PLAN.md));
- search over handwriting, scans and annotations on the Hub **and on the offline replicas** ([PD-232](PHASE32SS4_PLAN.md));
- the Samsung Notes PDF fidelity pass, with a spike on recovering vector ink as strokes ([PD-132](PHASE32SS_PLAN.md), [PD-231](PHASE32SS4_PLAN.md)).

**Out of scope (dated PD-140 entry of 2026-12-10):** transcription of audio and video (32-SS5), any cloud recognition adapter, languages other than English, the native `.sdocx` parser (a stretch item), a searchable-PDF export with an OCR text layer, annotation of non-PDF documents and of standalone image items, offline editing on Hub web in a browser, and "Edit as ink" for recovered Samsung strokes (a later candidate).

**Exit gate:** physical passes on the S25 Ultra, an S Pen tablet and a Windows pen **gate the closure of this phase** ([PD-237](PHASE32SS4_PLAN.md)), together with the owner's Samsung Notes real-export run, recorded as a guided script in [`PHASE32SS4_ACCEPTANCE.md`](PHASE32SS4_ACCEPTANCE.md) (Milestone 997, written; every pass OWED). Ink merges additively offline across the Agent replica, Android and the Hub. Originals stay untouched by annotation. Handwriting, scans and annotations are found by search on the Hub and on both replicas.

<a id="phase-32-ss5"></a>

### Phase 32-SS5 — SaveSphere Structure and Copilot (Built; release declaration owed at the end of 32-SS6)

**Depends on:** 32-SS2–32-SS4 (the 32-SS4 physical passes gate that phase's closure, not the start of this one).

**Status:** built at Milestone 1047 (2026-12-18; Milestones 1000–1047), **the release declaration owed**: its passes are run or waived in 32-SS6, which ends with the declaration ([PD-265](PHASE32SS5_PLAN.md#pd-265--closure-and-the-first-release-gate), [PD-294](PHASE32SS6_PLAN.md)). Decisions were recorded at Milestone 1000 (2026-12-13), the five spikes are done (GO), and Tracks A (1006–1014), B (1015–1024), C (1025–1034) and D (1035–1045) are built and each gated; the exit suites are Milestone 1046 and the as-built documentation, the acceptance document and the final gate record are Milestone 1047. What shipped, the planned structure confirmed or corrected and the known limits are in the [As built (summary)](PHASE32SS5_PLAN.md#as-built-summary); the release-gate checklist, the guided scripts for the 15 OWED ids and the other owed passes and the owner decisions are in [PHASE32SS5_ACCEPTANCE.md](PHASE32SS5_ACCEPTANCE.md). Unlike 32-SS4, the physical and live passes do not gate this phase's BUILT status; nothing has run on a physical device, a real mail account, a real provider or the reference Hub host.

**Track A, types, properties and views:**

- owner-defined types and eight property kinds over an `item_types` table, with built-in task, journal, flashcard, person and event types ([PD-128](PHASE32SS_PLAN.md), [PD-243](PHASE32SS5_PLAN.md), [PD-244](PHASE32SS5_PLAN.md));
- **formulas and rollups** in a small typed expression language run by our own interpreter, with no code execution (new scope, dated PD-140 entry, [PD-245](PHASE32SS5_PLAN.md));
- the five database views (list, table, board, calendar, gallery), saved searches and smart collections ([PD-246](PHASE32SS5_PLAN.md)).

**Track B, work and memory (built, Milestones 1015–1024; the as-built notes are in the [plan](PHASE32SS5_PLAN.md#milestone-1015--tasks); the Anki real-deck and desktop passes and the graph device frame-rate pass are owed):**

- tasks, a recurring task being one item, with recurrence (a small in-house RFC 5545 subset) and content-free reminders ([PD-247](PHASE32SS5_PLAN.md), [PD-248](PHASE32SS5_PLAN.md));
- the daily and weekly journal with deterministic entry IDs ([PD-249](PHASE32SS5_PLAN.md));
- flashcards with `ts-fsrs` scheduling and `.apkg` import and export through the 32-SS3 import framework ([PD-250](PHASE32SS5_PLAN.md));
- the graph view, local and global ([PD-251](PHASE32SS5_PLAN.md)).

**Track C, AI foundation:**

- the Hub AI provider interface and broker (per-task enablement, vault exclusion, spend cap, disclosure and ledger) with two adapters, a local OpenAI-compatible endpoint and Anthropic cloud with an owner-supplied key ([PD-135](PHASE32SS_PLAN.md), [PD-252](PHASE32SS5_PLAN.md), [PD-253](PHASE32SS5_PLAN.md));
- the processing pipeline for embeddings, transcription, organization and summaries ([PD-254](PHASE32SS5_PLAN.md));
- `sqlite-vec` and a local embedding model on the Hub, so hybrid search works with no provider ([PD-255](PHASE32SS5_PLAN.md)), and transcription by a local whisper.cpp sidecar ([PD-256](PHASE32SS5_PLAN.md));
- confidence-gated organization that suggests first, with auto-apply opt-in behind a threshold and every apply an undoable "AI" revision ([PD-134](PHASE32SS_PLAN.md), [PD-257](PHASE32SS5_PLAN.md)).

**Track D, Copilot, delivery and carried items:**

- the Copilot, an Ask panel with saved threads, hybrid retrieval, verified citations, summaries, related items and resurfacing ([PD-136](PHASE32SS_PLAN.md), [PD-258](PHASE32SS5_PLAN.md), [PD-259](PHASE32SS5_PLAN.md));
- reminder and resurfacing delivery through Home and the bell, Windows toasts, Android local alarms and an email digest through the owner's connected mail account, every payload content-free and no push service ([PD-137](PHASE32SS_PLAN.md), [PD-260](PHASE32SS5_PLAN.md));
- the four 32-SS4 items carried by owner choice (new scope, dated PD-140 entry): `FLAG_SECURE` on the vault screens, the desktop vault IPC, desktop purge, and the desktop and Android inbox views ([PD-261](PHASE32SS5_PLAN.md)).

Dated scope entries of 2026-12-13 (PD-140): formulas and rollups (PD-245), the carried 32-SS4 items (PD-261), and the initial bundle budget raise to 1.5 MB warning and 1.6 MB error with a 40 kB growth ceiling over the 1,427.57 kB baseline measured at Milestone 1000, all SS5 UI being lazy ([PD-262](PHASE32SS5_PLAN.md)).

**Out of scope (PD-140):** guest principals and public links (32-SS6), AI that deletes, merges or rewrites owner text, any DUDE-operated hosted service, Copilot tools that write, fetch, send or read the vault, languages other than English, a push service, SMS and any reminder channel that carries item content, SMTP-only email send, AI on the web without a Hub and offline AI on Android, calendar sync and `.ics`, time tracking, a plugin or script API, and a release label (decided at the release gate). The desktop LLM bridge stays separate.

**Spikes (1001–1005): done on 2026-12-13, GO for all four tracks** ([go/no-go](PHASE32SS5_PLAN.md#pd-242--sequencing-decisions-five-spikes-with-a-gono-go-then-four-gated-tracks-in-two-halves), [spike README](spikes/ss5/README.md)). No fallback was triggered: PD-245 does not defer, PD-255 is not reopened (its mechanism changes, its design stands), transcription does not defer and the Android part of PD-260 is not reopened. Five sub-proofs failed as stated and were resolved by plan change, not worked around: the vector scrub mechanism, the native onnxruntime runtime on the Alpine base, `setAlarmClock` as a permission-free exact route, `small.en` at 512 MB and the 4x software-raster graph harness. The plan changes are marked "Amended by spike" in the plan: vectors live in a separate `vectors.db` and the Hub Docker base moves to a glibc base (1002), transcription chunks are 5 minutes (1003), the inexact alarm is the default with the exact alarm an owner opt-in (1004), and the graph layout is in-house (1005). A failed proof in a later milestone is still recorded and not worked around ([PD-242](PHASE32SS5_PLAN.md)). The owed live proofs are listed at the bottom of the plan and do not block starting Track A.

**Exit gate ([PD-265](PHASE32SS5_PLAN.md)):** 32-SS5 is **BUILT** at Milestone 1047 when its **automated gate** (Milestone 1046) is green, as with 32-SS3 and 32-SS4: search over 50,000 items within budget (full-text p95 under 200 ms, hybrid p95 under 1 s), the AI limits, citation integrity, prompt-injection fixtures, disclosure and spend-cap enforcement, content-free reminder payloads, the offline merge matrices, formula and rollup limits, recurrence across DST, hostile `.apkg` fixtures, the apply-layer allowlist fuzz, the vault-leak suite extended to every new path, the bundle budgets, and the carried items' suites. Unlike 32-SS4, **the physical passes do not gate the closure of this phase**. The **release checklist** is a separate gate, begun in [`PHASE32SS5_ACCEPTANCE.md`](PHASE32SS5_ACCEPTANCE.md) and completed by [32-SS6](#phase-32-ss6), following the [SaveSphere First Release Definition of Done](QUALITY_AND_RELEASE.md#savesphere-first-release-definition-of-done--all-planned): every owed pass from 32-SS1 to 32-SS6 is run or waived by the owner under a dated PD-140 entry, and only then may SaveSphere be declared released; the release label is decided there.

<a id="phase-32-ss6"></a>

### Phase 32-SS6 — SaveSphere Sharing and Wrap-up (Built; release declaration pending)

**Depends on:** 32-SS5 built (Milestone 1047). Its owed passes, and those of the earlier phases, do not gate starting; they are run or waived inside this phase.

**Status:** built through Milestone 1116; **the sharing gate (Milestone 1085) passed on 2027-01-01; the release is not declared**, pending the owner's passes. Decisions PD-268–PD-295 and Milestones **1048–1118** are in the [Phase 32-SS6 plan](PHASE32SS6_PLAN.md), what shipped in its [as-built summary](PHASE32SS6_PLAN.md#as-built-summary) and what is owed in [acceptance](PHASE32SS6_ACCEPTANCE.md). It is the last SaveSphere phase, in two halves; the wrap-up started on the owner's go-ahead of 2026-12-31, ahead of the sharing gate.

**Added 2027-01-01 (Milestone 1118, [dated entry](PHASE32SS_PLAN.md#dated-scope-entries-pd-140)):** a Hub maintenance screen in the desktop app, so running the Hub needs no command line.

**Half 1, sharing (1048–1085).** Sharing stays behind an owner switch, off by default, until the sharing gate passes (passed 2027-01-01).

- named Google guests, invited by email or a copied link, on single items, notebooks, smart collections and views, and task lists ([PD-139](PHASE32SS_PLAN.md));
- built-in and owner-saved capability presets with per-share toggles, guest editing with a who-is-here list, and comments anchored in notes, PDF, ink and canvas;
- public read-only, live, expiring, revocable links with optional password, view limit, photo metadata removal and download blocking;
- a separate guest app that also offers the browser-capable developer tools, and sharing management on Hub web, desktop and Android, with Android owner sign-in.

**Half 2, wrap-up (1086–1118).**

- every open SaveSphere code gap from 32-SS1 to 32-SS5: export format 2, vault move and unpin, the desktop and native Android Copilot, and desktop and Android parity;
- the owner's owed passes, each run or waived by a dated note, and a roadmap home for deferred items;
- the SaveSphere release declaration, including sharing.

**Scope ceiling:** sharing with a few close people. Not a team wiki or multi-tenant: one owner and sole administrator, at most 25 guests, no guest-to-guest invitations, no sign-in without Google, no public links that write, no live cursors. New scope needs a dated entry ([PD-140](PHASE32SS_PLAN.md)).

**Exit gate:** 32-SS6 is BUILT when all of these hold ([PD-294](PHASE32SS6_PLAN.md)):

- a green automated gate;
- guest and public isolation: no vault, journal, flashcard, Copilot, admin, device, sync, tools state, AI settings or owner realtime topic access;
- link expiry and revocation;
- audit coverage;
- the real outside-network pass: a guest on an outside network signs in, edits, comments and is revoked, and a public link opens and expires. This pass cannot be waived.

The release is declared at Milestone 1118, once every other owed pass is run or waived. SaveSphere-content participants are delivered here; Phase 53 keeps general workbench participants.

<a id="savesphere-backlog"></a>

### SaveSphere backlog (unscheduled, [PD-292](PHASE32SS6_PLAN.md#pd-292--deferred-items-get-a-home))

Recorded, not built, and in no phase. Bringing one into scope needs a dated [PD-140](PHASE32SS_PLAN.md) entry.

**Deferred by PD-292:**

- the `.sdocx` parser;
- DOCX and EPUB text extraction and thumbnails;
- the Android external-editor round trip;
- non-English AI and OCR;
- calendar sync and `.ics`;
- "Edit as ink";
- searchable-PDF export;
- annotating DOCX and images;
- push notifications;
- the S3 blob tier;
- code signing with MS Store packaging.

**Left open by the 32-SS6 build** ([notes](PHASE32SS6_PLAN.md#deviations-and-implementation-notes)):

- desktop has no "Move to vault" (Hub web only), and Android has neither it nor export and import screens (the latter needs a decision on the phone's routes);
- desktop notes cannot create a File item or paste an image into the note body;
- Android alarms do not apply the reminder settings' own quiet window;
- an existing `vectors.db` gets the faster filtered search only after its vectors are rebuilt;
- an intermittent end-to-end failure (the vault transfer drill once found an empty note body), cause unknown;
- the `glob` Dependabot advisory and the Expo dependency upgrade ([dependency notes](../SECURITY.md)).

## Core Expansion Roadmap

<a id="phase-32"></a>

### Phase 32 — Local API & Server Toolkit

**Dependency and execution split:** implementation begins only after every phase from 31A through 31J is complete, including each exit gate (met 2026-10-24). These are local Client/Agent tools; Hub hosting must not silently relocate REST requests, listening sockets, OAuth callbacks or other native execution onto the Hub. Collections and non-secret workspace definitions may synchronize only under declared scopes. Credentials, local endpoints, bind settings and executable paths retain explicit device/private handling. Snippet sharing may reuse authenticated Hub persistence later but remains a separately authorized durable-sharing feature with its original retention/access requirements.

Build a **local-first API workbench** capable of replacing a Postman/Bruno-class REST client, a webhook.site-style receiver, a Mockoon-style mock server and a WebSocket/SSE/gRPC client for everyday API work, plus localhost servers/listeners, without requiring a hosted DUDE account (workbench ambition, 2026-12-11; see [Roadmap Direction](#roadmap-direction)).

1. **REST Client** — request builder, collections, environment variables, request variables, secret variables, request history, authentication helpers, pre-request scripts, post-request tests, and request timing
2. **Local Mock HTTP Server** — static/dynamic responses, configurable delay, error simulation (`500`, timeout, rate limit, malformed response), route variables, and request logging
3. **Local Webhook Listener** — request inspector/history, replay, modify-and-replay, test-webhook generation, and signature verification
4. **WebSocket Client** — message history, JSON formatting, binary-message inspection, auto-reconnect, and ping/pong inspection (shares its client core with the lightweight WebSocket Tester in the [Utility Catalog Backlog](#utility-catalog-networking))
5. **Local Static HTTP Server** — serve a selected folder over HTTP with one click
6. **Local HTTPS Static Server**
7. **CORS Proxy**
8. **OpenAPI Live Introspection / Mock Server** — including mock-server-from-spec (the static spec editor, validator and compatibility checker is the OpenAPI and Swagger Studio in the [API and Protocol Contracts bundle](#utility-catalog-bundles), which hands its spec to this item)
9. **GraphQL Playground** — live query execution against a running endpoint (schema exploration from SDL or an introspection result is the GraphQL Schema Explorer in the same bundle)
10. **Self-Hosted/BYO Snippet Sharing Service** — user-operated, never DUDE-hosted under the current [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries) boundary; unlike the ephemeral collaboration relay, snippets require durable storage, retention/expiry rules, share-token/access semantics, and deletion semantics
11. **Server-Sent Events Client**
12. **gRPC Client**
13. **gRPC-Web Client**
14. **MQTT Client**
15. **Raw TCP Client**
16. **Raw UDP Client**
17. **Request Collections**
18. **Environment / Variable Sets**
19. **Request Chaining**
20. **Test Assertions**
21. **Import Postman Collections** where practical
22. **HAR Import / Export** — including analysis of a HAR file (waterfall and timing, slowest and failed requests, size by content type, and a scan for secrets and personal data using the Secret Detector and the item 32 PII Detector), which is browser-safe and may ship ahead of the rest of this phase as a standalone tool once item 32 exists (see the [API and Protocol Contracts bundle](#utility-catalog-bundles))
23. **Authentication Profiles**
24. **mTLS Client Support**
25. **Proxy Configuration**
26. **Network Timing Breakdown**
27. **Request Comparison**
28. **Response Snapshot / Diff**
29. **Local OAuth Callback Catcher**
30. **Local Redirect Inspector**
31. **MCP Inspector** — a client that connects to a Model Context Protocol server and lists its tools, resources, prompts and schemas, calls a tool with a built request and shows the exchange. Remote (HTTP/SSE) servers are the default transport. Starting a local stdio server means spawning a process, so it requires an explicit per-server confirmation under the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract), never starts on open or import, and never inherits secrets implicitly. The agent-facing counterpart, DUDE as an MCP server, is [Phase 62](#phase-62) item 12.
32. **PII Detector (detection and findings report)** — scheduled here because the flagship scenario below needs it; it was an unscheduled backlog entry ([Security 28](#utility-catalog-security)). It detects email addresses, phone numbers, payment-card numbers and names in `text` and `json` input and returns a findings report (category and location, values redacted by default) as `json`, so it works as a pipeline step. It is browser-safe and sends nothing anywhere. CSV and log input, irreversible masking and pseudonymization stay unscheduled in Security 28 and the [Privacy and Identity bundle](#bundle-privacy), and extend this tool instead of replacing it.
33. **Pipeline prerequisites brought forward from Phase 55** — only what the flagship scenario needs, so that Phase 32 never waits on [Phase 55](#phase-55), which keeps its full scope and generalizes these. The shipped runner is sequential, passes each step the previous step's single output, gives steps no parameters, runs shared-core logic only and confirms a run by listing consequence classes. Each of those holds except as follows:
    - **(a) Request step, a native step** (Phase 55 item 13, minimal). A saved REST Client request can be a pipeline step. It produces `http-response`, and its JSON body continues as `json`. It runs on desktop only, because the REST Client is a local Client/Agent tool; elsewhere the existing capability gate explains why the pipeline cannot run. Every other step keeps the shared-core rule, and the registry-wide pipeline parity suite gets an explicit, declared carve-out for this one step ([Planned pipeline parity exception](QUALITY_AND_RELEASE.md#planned-pipeline-parity-exception-phase-32-item-33)).
    - **(b) Named values and terminal branch steps** (Phase 55 items 1, 2, 9 and 17, minimal). A trunk step replaces the current value, and the value after each trunk step is kept under a name for the rest of the run. A branch step reads any named value instead of the previous output, produces a report or an artifact kept with the run, and feeds no other step. When a step does not accept a named value's type, the runner passes a canonical serialization between `json` and `text` (the Secret Detector, for example, accepts only `text`); any other mismatch stays a pre-flight error. There is no fan-in, condition, loop, retry, parallel execution or sub-pipeline.
    - **(c) Step parameters** (item 11, minimal). A step's parameters, such as the contract schema, an expression, a target language or an export format, are saved with the pipeline. They are parameters, not extra input streams.
    - **(d) Secret parameters** (item 14, minimal). REST Client secret variables resolve from secure storage at run time and never appear in the saved pipeline, the run result, an intermediate value, history or synchronization.
    - **(e) Run confirmation** (item 12, minimal). The existing run confirmation also names each request step's method, host and path and its authentication profile (never the secret) and an export's destination. Every run needs it, and restoring a workspace, synchronization, import, a deep link, Quick Run and Smart Paste never satisfy or skip it. The consequence-class vocabulary has no outbound-request class today, so this item adds one.

#### Notes

**Flagship acceptance scenario — the API debugging pipeline (2026-12-11).** DUDE's advantage over a standalone API client is that the response can flow straight into the tools it already ships. The phase is not accepted until one saved pipeline, built only from items 32 and 33 and shipped tools and run on desktop, completes the chain below. It cannot be a plain sequence: the shipped validator and detectors return reports, not the data they inspected, so each step reads the value it needs by name.

Trunk steps replace the current value, and each result is kept under the name shown:

1. **REST Client request** (item 33a) produces `http-response`; its JSON body continues as `response`.
2. **JSON Formatter** normalizes `response` into `normalized` (`json`).
3. **JSONPath / JMESPath Tester** extracts the record array from `normalized` into `records` (`json`).
4. **Export** reads `records`: the Universal Structured Data Converter writes CSV, or the CSV ↔ SQL Converter writes `INSERT` statements. The file goes through the standard Save flow to the destination shown in the confirmation.

Branch steps each read `normalized` and produce a result that is kept with the run and never feeds another step:

- **JSON Schema Validator** checks it against the contract schema parameter and reports per-error paths.
- **Secret Detector** and **PII Detector** (item 32) scan it and report findings with values redacted.
- **Model Generator** infers a TypeScript or C# type from it (a type for the response shape that the validator checks; the export uses `records`).

The run result shows the trunk values, the branch reports and the generated types. Findings are reported and do not change or block the trunk, because a gating policy would be new scope. The request step is a network step, so the pipeline asks for the confirmation in item 33e before it runs. The pipeline-compatibility rule is in the [Utility Catalog Backlog](#utility-catalog-backlog); [Phase 55](#phase-55) generalizes these capabilities later and must keep this saved pipeline running unchanged.

**Planning obligations carried by this phase (2026-12-11).** The Phase 32 implementation plan must: specify the parity carve-out and confirmation-boundary tests in [Planned pipeline parity exception](QUALITY_AND_RELEASE.md#planned-pipeline-parity-exception-phase-32-item-33); define the outbound-request consequence class and its confirmation; and set a per-run size cap for named values. These are obligations, not yet decisions.

**Standalone replacement acceptance.** The phase is also accepted on the API client scenario in [Standalone replacement acceptance](#standalone-replacement-acceptance), which uses no pipeline.

Static OpenAPI/Swagger viewing, validation, diffing, and client/doc generation from an already-downloaded specification are browser-safe parsing/generation concerns. Phase 32 is specifically where **live endpoint interaction, local listening sockets, protocol clients, callback listeners, and running mock/static servers** belong.

Local servers should bind conservatively by default, clearly display bind address/port and exposure state, and require explicit user action before becoming reachable beyond loopback. Secret variables/authentication profiles inherit the secure-storage rules in [Offline Behaviour](../product/PRODUCT_SPEC.md#offline-behaviour), [API Integration Architecture](../architecture/SYSTEM_ARCHITECTURE.md#api-integration-architecture), and [Sensitive Inputs](../architecture/SECURITY_ARCHITECTURE.md#sensitive-inputs).

The snippet-sharing service follows the same self-hosted/BYO philosophy as collaboration but is **not** the same implementation or trust model as the ephemeral Yjs relay: durable snippets require persistence, deletion, retention/expiry, and access-token semantics that need their own design/security pass.

**Goal:** replace a separate REST client, webhook receiver, mock server and protocol client for everyday API work, without requiring a hosted account.

**Ceiling:** collections and non-secret environments synchronize only under declared scopes, and there is no team workspace. A webhook listener is reachable from outside the machine only through a tunnel the user operates, never through a DUDE-hosted public URL. There is no distributed load-generation fleet, API gateway or uptime-monitoring service. Bounded load testing from one machine is the API Load and Performance Testing Studio in the [Performance and Reliability bundle](#bundle-performance), under that bundle's [target authorization rule](#target-authorization) and caps.

<a id="phase-33"></a>

### Phase 33 — Database Toolkit

Provide a **database client** that covers the inspection, query and data-movement workflows developers otherwise open a DBeaver-class tool for: connect, browse, query, explain, diff, import and export, local-first, with read-only as the safe default session mode (workbench ambition, 2026-12-11; see [Roadmap Direction](#roadmap-direction)).

1. **PostgreSQL Explorer**
2. **SQL Server Explorer**
3. **MySQL / MariaDB Explorer**
4. **Oracle Explorer**
5. **Redis Explorer** — including a static RESP protocol inspector that decodes a pasted or captured Redis command/reply transcript without a connection (browser-safe; see the [SQL and Data bundle](#utility-catalog-bundles))
6. **MongoDB Explorer**
7. **Live SQLite Explorer** — connects to an actively used/locked database file, distinct from the static uploaded-file viewer in Phase 9
8. **Connection Profiles** stored through appropriate secret tiers
9. **Schema Search**
10. **Schema Diff**
11. **Table Data Diff**
12. **Query History**
13. **Saved Queries**
14. **Explain Plan Viewer** — for a live query and for a pasted plan (PostgreSQL, MySQL, SQL Server and SQLite output). The pasted-plan visualizer is browser-safe and ships ahead of the live connection in the [SQL and Data bundle](#utility-catalog-bundles).
15. **Transaction Controls**
16. **Safe Read-Only Mode**
17. **Parameterized Query Runner**
18. **CSV/JSON Export**
19. **CSV/JSON Import with preview**
20. **Database Metadata Inspector**
21. **Index Inspector**
22. **Foreign-Key Graph**
23. **Query Timing / Basic Profiling**
24. **Data Generator Integration**
25. **Database Snapshot Metadata Comparison**

#### Common explorer workflow

For relational/document database explorers where the database supports the concept: **connect → browse schemas/databases/tables/collections → inspect metadata → preview rows/documents → execute an explicit query/command → export results**.

<a id="notes-2"></a>

#### Notes

The read-only SQLite File Viewer in Phase 9 opens a user-selected `.sqlite` file as static content and requires no live database connection. Phase 33 is for **live database sessions** and connection profiles, including network/database drivers and transaction state.

SQL text-only operations — formatting, dialect conversion, CREATE TABLE generation, query explanation from pasted text, and similar deterministic transforms — remain separate browser-safe tools and should not require a live connection. Running SQL against **local files** (SQLite, CSV, Parquet, JSON, XLSX) with no database server is the Local SQL Workbench in the [SQL and Data bundle](#utility-catalog-bundles); it shares the result grid, query history, saved queries and export surfaces of this phase. Neither blocks the other: whichever ships first builds those surfaces as shared components and the other adopts them.

Write-capable actions must clearly distinguish read-only vs. mutable sessions. Import, DDL/DML, transaction commit/rollback, and other mutating operations require explicit user intent and should provide previews/row counts/transaction boundaries where practical.

**Goal:** replace a separate database client for everyday development work: inspecting schemas and data, running and explaining queries, comparing schemas and data, and moving data in and out.

**Ceiling:** server administration (user, role and grant management, backup, replication and failover, server tuning and monitoring dashboards), production schema design and migration orchestration across vendors, and executing DDL or DML without the explicit session mode and previews in the notes above stay out of scope. DUDE is a developer's database client, not a DBA console. Accepted on its own by the [standalone replacement scenario](#standalone-replacement-acceptance).

<a id="phase-34"></a>

### Phase 34 — Containers & Local Orchestration

Build a **local container and Kubernetes companion** that can replace opening Docker Desktop or a Kubernetes dashboard for everyday inspection, logs, stats, resource lifecycle and troubleshooting, talking to explicitly configured local or connected daemons and clusters (workbench ambition, 2026-12-11; see [Roadmap Direction](#roadmap-direction)).

1. **Live Docker Image/Container Inspector** — size, ports, environment variables, state, and other runtime metadata from a running daemon
2. **Docker Command Builder + Execution** — execute deliberately constructed commands against the selected local/connected daemon
3. **Live Kubernetes Resource Viewer** — against a real, connected cluster
4. **kubectl Command Builder + Execution**
5. **Container Logs**
6. **Container Stats**
7. **Container Environment Inspector**
8. **Port Mapping Viewer**
9. **Volume Viewer**
10. **Network Viewer**
11. **Image Layer Explorer**
12. **Container Diff / Configuration Comparison**
13. **Compose Project Viewer**
14. **Start/Stop/Restart selected local resources**
15. **Kubernetes Pod Log Viewer**
16. **Kubernetes Events Viewer**
17. **Resource YAML → structured tree**
18. **Context/Namespace Switcher**
19. **Port-Forward Manager**
20. **Local Cluster Diagnostics**

<a id="notes-3"></a>

#### Notes

Phase 19 already covers static Dockerfile/Compose linting, formatting, validation, `docker run`↔Compose conversion, Kubernetes manifest validation/formatting/diffing, and kubeconfig inspection; further static conversions and generators (Compose→Kubernetes/Quadlets, `docker inspect`→`docker run` and similar) are in the [Utility Catalog Backlog](#utility-catalog-devops). Phase 34 is specifically the **live daemon/cluster** layer: querying runtime state, reading logs/stats/events, changing selected resource state, and managing port forwards/contexts.

Mutating daemon/cluster operations must display the target context/namespace/resource prominently and require explicit confirmation for destructive or state-changing actions.

**Goal:** replace the Docker Desktop and cluster-dashboard windows a developer keeps open for everyday container and cluster work.

**Ceiling:** DUDE is not a container runtime or engine, an image-build or registry platform, a cluster provisioner or a multi-cluster fleet manager. Phase 49 deepens diagnostics "without trying to become the runtime itself", and Phase 50 carries the Kubernetes depth. The target context, namespace and resource rules above are unchanged. Accepted on its own by the [standalone replacement scenario](#standalone-replacement-acceptance).

<a id="phase-35"></a>

### Phase 35 — System Diagnostics, Clipboard & OS Integration

Create the “why doesn't this work on my machine?” surface and the native conveniences that make DUDE feel like part of the operating system rather than a website contained in one window.

1. **System Information Dashboard** — OS, architecture, CPU, RAM, GPU, disks, network adapters, monitors, installed runtimes, hostname, logged-in user, uptime, and virtualization status
2. **Export Diagnostic Bundle** — one explicit action packages the selected diagnostic information for a bug/support report (the system-wide bundle; the per-process bundle already shipped in Phase 31 as Process Diagnostic Bundle, and this item builds on Phase 31's `sys-bundle` ZIP-writing code, `apps/desktop/sys-bundle.ts`)
3. **Clipboard History**
4. **Clipboard Monitor** — continuous monitoring, for example detecting/optionally offering to format copied JSON
5. **Screen Ruler**
6. **Live Pixel Color Picker** — screen-coordinate based, distinct from Phase 17's upload-image Pixel Color Picker
7. **Context-Menu Actions** — e.g. “Hash file,” “Format JSON” as new Explorer right-click entries (distinct from “Open with DUDE,” already available today via Phase 25's File Association Framework, which registers DUDE as an Explorer “Open with” candidate per file extension)
8. **Global Keyboard Shortcuts** — system-wide, not merely in-app (three fixed global hotkeys already exist and are independently rebindable: Phase 8 Stage 5's clipboard quick-actions, Phase 24's Smart Paste hotkey, and Phase 25's Quick Launcher hotkey; this item is about arbitrary user-defined global bindings beyond those three)
9. **System Tray Presence and Actions** — already shipped in Phase 8 Stage 5 (`apps/desktop/tray.ts`); nothing left here unless a later item needs new tray behavior
10. **Drag-and-Drop File Handling / “Open With” Integration** — in-window drop routing and Explorer “Open with” both already shipped (Phase 25 items 8–9); what remains is OS-shell-level drop targets (e.g. dropping a file onto DUDE's taskbar/desktop icon to launch-and-open, rather than dropping into an already-open window)
11. **Batch Processing Across Dropped Files**
12. **Multi-Window Workflows** — multiple DUDE windows/process-backed windows as genuine OS/window-management behavior, distinct from Phase 21's in-app tabs/panels
13. **Local Secrets Vault** — general-purpose local secrets management built on the `secure-local`/OS-keychain tier shipped in Phase 8 Stage 3; not a hosted secret-storage service
14. **Developer Environment Inspector** — installed Git/Node/Python/Java/.NET/Docker/PowerShell/Go/Rust versions and other relevant developer-runtime state — **✅ delivered by Phase 31 (M600)** as `runtime-detector`
15. **Runtime Version Conflict Detector** — including multiple-runtime/PATH conflicts — **✅ delivered by Phase 31 (M599–M600)** through `path-editor` (PATH Conflict Detector) and `runtime-detector`
16. **Disk Space / Mount Inspector**
17. **Monitor/DPI Inspector**
18. **Default Application Inspector**
19. **Clipboard Rules**
20. **Global Quick Transform Palette**
21. **Native Notification Center**
22. **User-configurable native action bindings**

<a id="notes-4"></a>

#### Notes

One-shot clipboard read/write — such as a tool's Copy button — already works in the web companion. Clipboard **history** and **continuous background monitoring** require native/background capability and belong here.

Saved Sessions remain a Phase 21 workspace/session-persistence capability; they are not OS/tray integration. Likewise, native file-watch automation is developed further in Phase 40 rather than being hidden inside this phase.

The Local Secrets Vault must reuse the secure credential boundary rather than inventing plaintext/localStorage persistence. Native quick actions and clipboard rules must remain explicit about whether they merely inspect/transform clipboard content or perform a system action.

**Goal:** make DUDE feel integrated into the operating system rather than contained inside a single application window.

<a id="phase-36"></a>

### Phase 36 — AI-Assisted Utilities

Phase 8 Stage 4 already shipped the provider-agnostic LLM bridge (a localhost-only proxy then, a sender-checked main-process IPC call since Phase 31B) plus AI regex generation/explanation. Phase 36 uses that established explicit AI path for interpretation/debugging tasks where an LLM materially reduces effort, without turning deterministic utilities into LLM wrappers.

1. **Stack Trace Explainer**
2. **SQL Explainer**
3. **Git Command Explainer**
4. **Cron Expression Explainer (AI-based)** — alongside the existing rule-based Cron Expression Parser / Next-Run Preview
5. **JSON Schema Explainer**
6. **Mock Data Schema Explainer**
7. **Log Analyzer**
8. **Error Diagnosis Assistant**
9. **Code Conversion Assistant**
10. **Regex Repair Assistant**
11. **Config Explanation Assistant**
12. **Dockerfile/Compose Explanation**
13. **Kubernetes Manifest Explanation**
14. **HTTP Failure Explanation**
15. **Certificate/TLS Explanation**
16. **Query Optimization Suggestions**
17. **Diff Summary**
18. **Structured Data Transformation Generator**
19. **Pipeline-from-Natural-Language Drafting**
20. **Explicit AI data-boundary disclosures** — every AI action states what context leaves the machine and which configured model/provider/runtime receives it

<a id="notes-5"></a>

#### Notes

Phase 36 is where a model does the interpreting. The deterministic tools that measure, validate and inspect LLM inputs and outputs (token counts, context budgets, structured-output validation, chunking, dataset checks) are not AI-assisted features; they are the deterministic tier of the [AI Engineering bundle](#bundle-ai-engineering) and need no model to run. That bundle's optional model-dependent entries (provider-reported counts, generated embeddings, benchmark and evaluation runs) are separate, disclosed and desktop-only, and are not Phase 36 assistants.

Desktop dependency here is about the currently shipped **local LLM chat bridge/credential boundary**, not about native sockets/filesystem/process access. Where a capability can later run through Phase 69's on-device model runtime, the same AI feature should be able to stay fully local.

Non-AI deterministic/heuristic alternatives remain valuable and should coexist where they already exist: e.g. the heuristic Regex Generator in Phase 16, static Stack Trace Formatters in Phase 18, and the rule-based Cron parser.

AI actions must be user-initiated or explicitly configured, must respect the no-silent-transmission boundary, and must never silently replace a deterministic implementation that can provide an exact answer.

**SaveSphere overlap (2026-10-25).** Phase 32-SS5 adds a Hub-side AI provider interface with per-task disclosure and spend caps for SaveSphere's organizer and Copilot ([PD-135](PHASE32SS_PLAN.md)). This phase may run its assistants through that interface or keep the desktop LLM bridge. It does not inherit SaveSphere's confidence-gated auto-apply: AI-assisted utilities stay user-initiated.

**Goal:** apply AI where it meaningfully reduces interpretation/debugging effort without turning every deterministic utility into an LLM wrapper.

<a id="phase-37"></a>

### Phase 37 — VS Code Integration

Ship a VS Code extension that surfaces DUDE's pure, framework-neutral transform/workflow logic directly inside the editor, reducing context switching without turning DUDE itself into a VS Code clone.

1. **Format/transform current selection**
2. **Decode/inspect selected JWT**
3. **Hash current selection/file**
4. **Generate identifiers**
5. **Open selection in DUDE**
6. **Run saved DUDE pipeline on selection**
7. **Smart Paste / Smart Selection recommendations**
8. **Sidebar DUDE tool launcher**
9. **Command Palette commands**
10. **Desktop hand-off for native-only actions**
11. **Shared-core implementation/tests** — use the same framework-free transform logic and semantic tests as the main application

<a id="notes-6"></a>

#### Notes

This is a separate distribution/integration target, not merely another Angular tool. It needs its own packaging, permissions, lifecycle, compatibility, and release design.

The architecture is supported by existing precedent: most deterministic tool logic is framework-free/unit-testable, and Phase 8 Stage 5 established `apps/web/src/shared-logic/` specifically so non-Angular runtimes can reuse transforms. Phase 22 expands that boundary, and the parity invariant in [Build and Deployment](QUALITY_AND_RELEASE.md#build-and-deployment) requires shared semantics not to fork.

**Goal:** bring DUDE's most useful deterministic transformations to where developers already spend much of their time.

<a id="phase-38"></a>

### Phase 38 — Browser Extension

Ship a browser extension for quick DUDE actions directly in browser workflows without requiring the full web application to be opened first.

1. **Selection/context-menu transformations**
2. **Clipboard quick actions**
3. **Compact popup utilities**
4. **Smart page/selection detection**
5. **Open selected data in DUDE Web**
6. **Open selected data in DUDE Desktop**
7. **URL/header/cookie inspection helpers** subject to browser permissions
8. **Saved pipeline quick actions**
9. **Explicit permissions model**
10. **Minimal-permission defaults**
11. **Save to SaveSphere** — clip the current URL, a selection or a page into SaveSphere through the token-only ingest API delivered in 32-SS3 (added 2026-10-25; [PD-131](PHASE32SS_PLAN.md))

<a id="notes-7"></a>

#### Notes

The browser extension is intentionally separate from the VS Code extension because their host APIs, lifecycle, packaging, permission models, and security boundaries are materially different. Their commonality should be the shared DUDE transform/workflow core, not a forced shared host implementation.

Permissions must be requested narrowly and justified by a concrete feature. Page content, headers, cookies, clipboard data, or selections must not be collected or transmitted silently.

**Goal:** reduce the friction between browser debugging and the full DUDE workbench.

<a id="phase-39"></a>

### Phase 39 — Cross-Platform Desktop

The Windows-first decision should establish the product, not permanently limit it.

1. macOS Electron build
2. Linux Electron build
3. Platform adapter layer cleanup
4. macOS keychain integration
5. Linux secret-service/keyring integration
6. Native file dialogs per platform
7. Platform-specific context menus
8. Platform-specific autostart
9. Platform-specific notifications
10. Platform-specific protocol/file associations
11. Signed macOS distribution
12. Signed Windows non-Store distribution
13. Linux packaging: AppImage/deb/rpm where practical
14. Cross-platform native CI

**SaveSphere overlap (2026-10-25).** Until this phase delivers a Linux desktop, a Linux machine uses SaveSphere through the PWA, without the Markdown mirror or watched folders ([PD-127](PHASE32SS_PLAN.md)). The Linux build should bring the SaveSphere replica, mirror and watched folders with it.

Goal: make “desktop-first” mean desktop generally while retaining Windows as the initial reference platform.

<a id="phase-40"></a>

### Phase 40 — Filesystem Automation & Watch Rules

1. Watched file/folder rules
2. Auto-format on safe file changes
3. Auto-validate configuration
4. Auto-run pipelines
5. Output-to-file actions
6. Debounce/coalescing
7. Conflict detection
8. Dry-run mode
9. Ignore patterns
10. Rule history
11. Desktop notifications
12. Per-rule permissions

**Phase 29 foundation and remaining scope:** Phase 29 shipped remembered-folder grants, recursive watching, event coalescing, root-level exclusions, a timeline, notifications and a previewed mutation engine. The 12 items above remain the Phase 40 roadmap for rule-driven behavior: rules still need their own triggers, debounce and ignore settings, conflict handling, dry-run review, history, notification settings and permissions. A watch event by itself does not authorize a write; Phase 40 must define how automatic actions meet [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract) or an explicitly specified standing authorization contract without silently overwriting work.

**SaveSphere overlap (2026-10-25).** Phase 32-SS3 builds two SaveSphere-specific uses on the Phase 29 watcher: read-only capture from per-device watched folders, and the two-way Markdown mirror under a standing per-folder authorization ([PD-131](PHASE32SS_PLAN.md), [PD-133](PHASE32SS_PLAN.md)). General rule-driven automation, auto-format, auto-run pipelines and output-to-file actions stay here.

Goal: turn the file-watch infrastructure into useful automation without surprising users or overwriting work silently.

<a id="phase-41"></a>

### Phase 41 — Git Workstation

Build substantially beyond the existing read-oriented Git Repo Browser.

1. Working tree status
2. Branch browser
3. Commit graph
4. Commit search
5. File history
6. Blame viewer
7. Staging inspector
8. Structured diff/stage chunks
9. Branch comparison
10. Tag explorer
11. Remote inspector
12. Reflog viewer
13. Merge conflict workspace
14. Commit-message helper
15. Git command preview
16. Explicit execution for mutating operations
17. Repository diagnostics
18. Repository size/object analysis
19. Stash inspection (list, diff, apply, pop and drop with preview)
20. Worktree management (list, add and remove, with the branch each worktree has checked out)

Goal: make DUDE capable of replacing a standalone Git GUI for everyday work: status, interactive staging, history and commit graph, blame, reflog, stash, worktrees, branch comparison and merge-conflict resolution, with explicit execution for every mutating operation (workbench ambition, 2026-12-11).

Ceiling: hosting-platform work (pull requests, issues, reviews) belongs to [Phase 64](#phase-64). Mutating operations keep the explicit-execution and Git command preview in items 15 and 16, and DUDE still does not become a source-code-IDE-first product ([PRD boundary 8](../DUDE_PRD.md#durable-product-boundaries)). Accepted on its own by the [standalone replacement scenario](#standalone-replacement-acceptance).

<a id="phase-42"></a>

### Phase 42 — SSH & Remote Systems

1. SSH connection profiles
2. Host-key inspection
3. SSH config editor
4. Known-hosts inspector
5. Secure terminal session
6. Remote command runner
7. SFTP file browser
8. Remote file inspector
9. Port forwarding manager
10. SSH tunnel builder
11. Remote environment inspector
12. Remote process snapshot
13. Jump-host support
14. Agent/keychain integration

Goal: extend DUDE's local troubleshooting model to machines developers explicitly connect to.

<a id="phase-43"></a>

### Phase 43 — Local Development Services Manager

1. Define local service profiles
2. Start/stop commands
3. Health checks
4. Port availability checks
5. Log capture
6. Environment-variable profiles
7. Dependency ordering
8. Restart policies
9. Workspace-linked service groups
10. Browser/open-endpoint actions
11. One-click development stack diagnostics

Goal: manage development-time services without turning DUDE into a general service supervisor.

<a id="phase-44"></a>

### Phase 44 — Package & Dependency Workbench

1. npm/package.json explorer
2. NuGet project/package explorer
3. Python/pip/pyproject explorer
4. Maven/Gradle dependency explorer
5. Cargo dependency explorer
6. Go module explorer
7. Dependency-tree visualization
8. Version conflict detection
9. Duplicate dependency detection
10. License inventory
11. Update candidate inspection
12. Lockfile diff
13. Package metadata lookup
14. Dependency-size analysis where available
15. SBOM generation from manifests and lockfiles (CycloneDX and SPDX), and viewing or diffing an SBOM produced elsewhere
16. Vulnerability lookup for the inventory against an advisory source (for example OSV) as an explicit, disclosed network action that sends only package names and versions, with an optional imported advisory snapshot for offline use
17. License compliance policy: allow and deny lists applied to the item 10 inventory, with the backlog's Software License Compatibility Checker for compatibility questions

Goal: make dependency troubleshooting and supply-chain review a first-class DUDE workflow, so a developer does not need a separate dependency-graph, SBOM or license-scanning tool for a local project (workbench ambition, 2026-12-11). Ceiling: no continuous monitoring service, no hosted advisory database, and no package publishing or registry hosting. The Supply Chain and Delivery Quality bundle in the [Utility Catalog Backlog](#utility-catalog-bundles) groups these items with the static build-artifact tools. Accepted on its own by the [standalone replacement scenario](#standalone-replacement-acceptance).

<a id="phase-45"></a>

### Phase 45 — Build & Test Intelligence

1. Parse common compiler output
2. Test-result viewers
3. JUnit/TRX/etc. result inspection — a report file is static input, so the viewer is browser-safe and may ship ahead of this phase as a standalone tool (see the [Supply Chain and Delivery Quality bundle](#utility-catalog-bundles))
4. Build log summarization
5. Failure clustering
6. Flaky-test history from local imported results
7. Coverage-file viewers — lcov, Cobertura, JaCoCo and Istanbul JSON, with the same browser-safe, ship-ahead note as item 3
8. Benchmark-result comparison
9. Build artifact inspection
10. Saved diagnostic pipelines

Goal: help developers understand build/test output rather than replacing their build systems.

<a id="phase-46"></a>

### Phase 46 — Logs & Observability Workbench

1. Large log viewer
2. Streaming local log tail
3. Multi-file log merge
4. Timestamp normalization
5. Structured log detection
6. Filtering/query language
7. Correlation-ID tracking
8. Severity visualization
9. Pattern extraction
10. Log diff
11. Timeline view
12. JSON log expansion
13. Regex extraction
14. Saved filters
15. Optional AI explanation
16. Error grouping: cluster similar messages and stack traces by a normalized signature, with counts and first/last seen, so repeated errors collapse into one row

Goal: make DUDE useful when the problem is hidden inside thousands or millions of lines of logs, replacing a separate log viewer for local files (workbench ambition, 2026-12-11). Accepted on its own by the [standalone replacement scenario](#standalone-replacement-acceptance).

<a id="phase-47"></a>

### Phase 47 — HTTP Debugging Proxy

1. Explicit local HTTP proxy
2. Request/response capture
3. Timing view
4. Header/body inspection
5. Search/filter
6. Replay
7. Modify and replay
8. HAR export
9. WebSocket capture where feasible
10. Local certificate setup workflow for HTTPS debugging
11. Domain allowlists
12. Session-scoped interception
13. Prominent security state while interception is enabled

Goal: provide an opt-in developer debugging proxy with much stricter safety boundaries than silently intercepting traffic.

<a id="phase-48"></a>

### Phase 48 — Advanced Database Workflows

1. Cross-database schema diff
2. Migration preview
3. Query-plan comparison
4. Data profiling
5. Referential-integrity inspection
6. Table relationship visualization
7. Sample-data generation
8. Redaction/anonymization pipeline
9. Data export workflows
10. Database health snapshot
11. Slow-query import/analyzer
12. Reusable database workspaces

Goal: extend the database toolkit into deeper development/debugging workflows. Item 8 is the database-side counterpart of the PII Detector and Data Anonymizer in the [Privacy and Identity bundle](#utility-catalog-bundles).

<a id="phase-49"></a>

### Phase 49 — Advanced Containers

1. Image vulnerability metadata integration where explicitly configured
2. Layer-size analysis
3. Build history viewer
4. Registry image metadata
5. Compose dependency graph
6. Container filesystem diff
7. Resource-usage history
8. Docker event stream
9. Container-to-process correlation
10. Saved local container dashboards

Goal: deepen diagnostics without trying to become the runtime itself.

<a id="utility-catalog-backlog"></a>

## Utility Catalog Backlog (Unscheduled)

This unscheduled inventory records gaps found in the IT-Tools and JellyKit catalogs and in an external gap review of the 334-tool inventory (2026-12-11), which produced the [workbench bundles](#utility-catalog-bundles) at the end of this section. Items receive a phase and milestone only during implementation planning and follow the [Phase 32 entry gate](#strict-phase-progression). Use `ADDING_A_TOOL.md`, the eight closed registry categories in the [Domain and Category Map](#domain-and-category-map) and the [Roadmap Rule Beyond Phase 21](#roadmap-rule-beyond-phase-21). Extend an existing tool with a mode, preset or target when it already owns the underlying workflow.

The JellyKit comparison (2026-12-10) covered 549 distinct tool pages across 12 categories. The category listings matched the published sitemap. The comparison used DUDE’s [shipped tool inventory](../TOOLS.md), [desktop and Android capabilities](../DESKTOP.md) and existing roadmap. Repeated listings and narrow presets share an entry, and gaps already in the backlog keep their existing entry. JellyKit’s Career page contains a sponsored referral. [JellyKit catalog](https://jellykit.site/), [tool index](https://jellykit.site/llms-full.txt), [sitemap](https://jellykit.site/sitemap.xml) and [Career](https://jellykit.site/career/).

Standing rules for the whole backlog:

- **Network-dependent items** (third-party lookups, downloads, translation, dictionaries, live URL checks) follow [Network-dependent tools](../product/PRODUCT_SPEC.md#network-dependent-tools). Requests are explicit, user-initiated and disclosed, with desktop-native transport where browser CORS forbids the request. DUDE never adds a hosted proxy or service for them.
- **Model-dependent items** (OCR, Math OCR, ML-based background removal and ML-based vectorization) ship only with an on-device runtime (see [Phase 69](#phase-69)) and never upload content silently.
- **Command generators and builders produce text only.** Executing a generated command is out of scope; any later execution would have to meet the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract).
- **Secret inputs** (passphrases, private keys, vault passwords, PDF passwords) follow [Sensitive Inputs](../architecture/SECURITY_ARCHITECTURE.md#sensitive-inputs) and are never persisted automatically.
- **Libraries** are allowed only where the [Dependency Philosophy](../architecture/SYSTEM_ARCHITECTURE.md#dependency-philosophy) justifies them, for example XLSX, PDF, phone-number metadata, PGP, Argon2 and non-Gregorian calendars.
- **Heavy engines load lazily, per tool** (added 2026-12-11). A large engine or data asset (DuckDB-WASM, Mermaid, a PCAP parser, a tokenizer vocabulary, an accessibility rule set) loads only when its tool opens, stays out of the main bundle, is cached for offline use and has its download size recorded in the tool's plan. An engine that needs a runtime the browser lacks (PlantUML needs Java) is desktop-only or deferred; DUDE never sends a diagram, query or document to a public rendering server.
- **New workbench tools are pipeline-compatible** (added 2026-12-11). A tool declares its `DudeDataType` inputs and outputs and works as a pipeline source or step wherever that is meaningful. A step that performs a network request, spawns a process or writes outside the app needs run confirmation: the minimal form is brought forward in [Phase 32 item 33](#phase-32), and [Phase 55](#phase-55) generalizes it. The flagship scenario is the API debugging pipeline in [Phase 32](#phase-32).
- **One owner per workflow** (added 2026-12-11). When an existing roadmap entry or shipped tool already owns a workflow, a new request extends that entry instead of adding a parallel one, and the bundles below only cross-link it. A new entry is added when no entry owns the workflow, including a static, browser-safe tool whose live counterpart sits in a later phase.

<a id="utility-catalog-security"></a>

### Cryptography, Security and Validation

1. AGE Cryptography
2. Argon2 Hasher
3. Bcrypt
4. BIP39 Passphrase Generator
5. PGP Encryption / Decryption
6. PGP File Encryption
7. PGP Key Generator
8. Paseto / PASERK Local Encryption
9. Paseto / PASERK Public-Key Tokens
10. RSA Text Encryption / Decryption
11. RSA / DSA / ECDSA Message Signer and Verifier
12. Shamir's Secret Sharing
13. Self-Signed X.509 Certificate Generator
14. Ansible Vault Encrypt / Decrypt
15. Jasypt String Encryption
16. WPA PSK Generator
17. Htpasswd Generator
18. Luhn Validator / Check-Digit Generator
19. Bech32 / Bech32m Encoder and Decoder
20. Niceware Bytes-to-Passphrase Converter
21. OTP Code Generator and Validator (TOTP / HOTP)
22. SAML Parser and Signature Validator
23. Credit Card Checker
24. IBAN Validator / Parser
25. VAT Number Validator
26. GTIN Validator
27. Password-based file encryption and decryption with AES-256-GCM, including local download of the encrypted or restored file
28. Text redaction for email addresses, phone numbers, payment-card numbers and names, with preview and plain-text export. Also the owner of the PII Detector and Data Anonymizer in the [Privacy and Identity bundle](#bundle-privacy): detection in structured JSON, CSV and log input, a findings report, and irreversible masking or consistent pseudonymization with a mapping that stays on the device. The detection and findings report for text and JSON input are scheduled as [Phase 32 item 32](#phase-32), because the flagship acceptance scenario needs them; the rest of this item stays unscheduled
29. EdDSA (Ed25519) in the JWT Signer
30. Single-file checksum verification against a pasted expected digest in the File Hash Generator
31. Cryptographically secure random bytes and secret keys exported as hex, Base64 or Base64URL, including a 256-bit key preset

**Notes:** DUDE already ships password generation (including diceware passphrases), general digests, HMAC, AES, ChaCha20-Poly1305, JWT signing and verification, RSA/EC/Ed25519 key generation, CSR generation and certificate inspection. The items above are the functions those tools do not provide. The Self-Signed X.509 Certificate Generator only generates the certificate in the browser. Trust-store installation and renewal stay in [Phase 52](#phase-52) item 13. The Credit Card Checker and the Luhn Validator share one check-digit core and must not fork it. The QR Code Generator's TOTP provisioning preset neither generates nor validates codes, so item 21 remains a gap.

The OTP backlog entry above covers JellyKit’s live TOTP codes and provisioning links. The existing NanoID custom alphabet and password generator already cover arbitrary-character random strings and digits-only passwords. [Security](https://jellykit.site/security/) and [Developer](https://jellykit.site/developer/).

<a id="utility-catalog-networking"></a>

### Networking, DNS and IP Administration

1. DNS Propagation Tester
2. DNSBL / Blacklist Checker
3. DMARC Report Analyzer
4. DKIM DNS Record Generator
5. DMARC DNS Record Generator
6. BIMI DNS Record Generator
7. SPF DNS Record Generator
8. IP Geolocation Lookup
9. IPv6 Subnet Calculator
10. IPv4 / IPv6 Range-to-CIDR Calculator
11. IPv4 / IPv6 CIDR-to-Range Calculator
12. IP Range / CIDR Containment Checker
13. IP Subnets Exclusion Calculator
14. IPv4 Subnets Lister
15. Visual Subnet Calculator
16. MAC Address Generator
17. MAC Address EUI-48 / EUI-64 Converter
18. Random Port Generator
19. Port Number Lookup
20. ARPA Decoder
21. PTR DNS Record Generator
22. WireGuard Configuration Generator
23. DHCP Option 43 Generator
24. WebSocket Tester
25. TCP / UDP Payload Tester via WebSocket Bridge
26. Nmap Command Builder
27. TCPDump Command Generator
28. IPv4 conversion from hex or binary and generation of the IPv4-mapped IPv6 form in the IP Address Inspector or IPv4 converter

**Notes:** This group leaves out the capabilities DUDE already ships: DNS lookup, reverse DNS, WHOIS, IPv4 CIDR calculation and splitting, port scanning, TCP/UDP port testing, ping and traceroute (some of them desktop-only). The shipped `dns-propagation` tool (Phase 28) already covers most of the DNS Propagation Tester. Item 1 is kept so the list stays complete. Before building it, scope only what that tool lacks, or extend the tool instead. The SPF, DKIM, DMARC and BIMI record generators author records, while the shipped Email Auth Inspector only inspects them. The MAC generator and EUI-48/EUI-64 converter complement the MAC Address Inspector. The IPv6 and range/CIDR items extend the IPv4-only CIDR and Subnet calculators and IPv6 Explorer. The WebSocket Tester is a lightweight browser-safe tester. [Phase 32](#phase-32) item 4's WebSocket Client owns history, reconnect and binary inspection, and the two must share one client core. The TCP/UDP Payload Tester relies on a bridge the user runs. DUDE's native raw TCP/UDP clients remain Phase 32 items 15–16.

The shipped IP tools display IPv4 in several number bases and inspect an existing mapped address. The IPv6 prefix and range-to-CIDR gaps are already captured above. [Developer](https://jellykit.site/developer/).

<a id="utility-catalog-devops"></a>

### Docker, Kubernetes, Linux and DevOps

1. Docker Compose Format Converter
2. Docker Compose to Kubernetes
3. Docker Run to Kubernetes
4. Docker Compose to Quadlets
5. Docker Run to Quadlets
6. Docker Compose to .env
7. Docker Inspect to Docker Run
8. Docker Pangolin Labels / Blueprints Converter
9. Docker Image Downloader
10. Dockerfile Label Generator
11. Traefik Docker Compose Maker
12. Kubernetes RBAC Generator
13. Fstab Generator
14. .htaccess Generator
15. iptables Command Generator
16. firewalld Command Generator
17. UFW Command Generator
18. RSync Command Generator
19. Sed Command Generator
20. Shutdown Command Generator
21. Restic Command Generator
22. Shell Commands Formatter
23. Shell Commands Linearizer
24. Explain Shell Command
25. CLI Command Editor
26. K6 Load Testing Script Generator (text only; exports the same scenario the API Load and Performance Testing Studio runs, see the [Performance and Reliability bundle](#bundle-performance))
27. Gitattributes Generator
28. Software License Compatibility Checker
29. RAID Calculator
30. RAID Reliability / MTTDL Calculator
31. ZPOOL RAID Calculator
32. SMART Raw Values Converter
33. SLA Calculator
34. Umask calculator in the Unix Permissions Converter with effective permissions for newly created files and directories
35. Semantic version bump controls for major, minor, patch and prerelease versions in the Semantic Version Comparator
36. GitHub file and directory URL parsing for ref and path, with links to raw content, clone and repository ZIP downloads
37. Next.js template in the Gitignore Generator

**Notes:** Phase 19 shipped Dockerfile linting, Compose validation, `docker run`↔Compose conversion and Kubernetes manifest validation and diffing. DUDE's Kubernetes tools validate, inspect and compare manifests, while these items are static conversion and policy-generation utilities. They are not the live daemon/cluster layer ([Phases 34](#phase-34), [49](#phase-49) and [50](#phase-50)). Docker Inspect to Docker Run converts pasted `docker inspect` JSON without querying a daemon. Docker Image Downloader pulls registry layers and is a disclosed network action. Browsing registry metadata remains Phase 49 item 4. The Kubernetes RBAC Generator authors Role and Binding YAML; the live RBAC explorer is Phase 50 item 6. Explain Shell Command is deterministic, and AI explanation belongs to [Phase 36](#phase-36). The Software License Compatibility Checker complements [Phase 44](#phase-44) item 10's license inventory.

Git remote parsing, Conventional Commits, branch names, general version comparison and Gitignore template composition are already shipped. The Git command reference, including undo recipes, belongs with the [Git Cheatsheet](#utility-catalog-reference). [Developer](https://jellykit.site/developer/).

<a id="utility-catalog-documents-media"></a>

### PDF, Documents, Images, Video and Hardware

1. PDF Encrypt
2. PDF Decrypt / Unlock
3. PDF Linearizer
4. PDF Concatenator / Merger
5. PDF Page Extractor (selected pages or ranges, with odd/even presets)
6. PDF Text Extractor
7. PDF Compressor (lossless structural optimization or rasterization at adjustable DPI and quality, with output size comparison)
8. PDF Digital Signature Checker
9. HTML / URL to PDF
10. OCRize Image and PDF
11. Math OCR (formula image to LaTeX)
12. EPUB to Markdown
13. Image to SVG
14. Remove Image Background
15. Image to ASCII Art
16. Image to CSS
17. Image Color Inverter
18. Image Watermarker (single image or batch)
19. SVG Placeholder Generator
20. Favicon Generator (logo, initials or emoji to ICO, PNG, Apple touch and PWA icons)
21. ICO / PNG Converter
22. Mermaid Exporter (copyable Mermaid from DUDE data, handing off to the Diagram and Architecture Studio in the [Diagrams bundle](#utility-catalog-bundles))
23. GIF to MP4
24. Camera Recorder
25. Microphone Tester
26. Serial Port Console
27. Multi-Link Downloader
28. Dead Pixel Tester
29. Keyboard Keycode Information (key, code, modifiers and a DUDE shortcut reference)
30. Keyboard Layout Converter
31. Font Comparison Tool
32. RSVP Speed Reader
33. Standalone local PDF workspace for opening, combining, viewing and editing PDFs and images, with text search, zoom, full-screen presentation, text markup, drawing and comments
34. PDF editing for positioned text and images, shapes, whiteout, drawn or typed visual signatures, interactive form filling and form flattening
35. PDF page organizer with thumbnails, keyboard reordering, blank-page insertion, splitting by range or fixed page count, deletion by page or range, duplication, reversal and per-page rotation
36. Recovery of an in-progress PDF edit after a tab closure or crash through a local document-and-edits draft
37. PDF password changes and independent edit, print and copy permissions in the existing protect/unlock scope
38. PDF redaction of searched text or selected regions, with an output that removes the underlying content
39. PDF comparison with side-by-side, overlay, blink and rendered differences, including per-page change scores
40. PDF properties and structure inspection for page count, dimensions, rotation, orientation and page boxes, PDF version and encryption/tagging/linearization flags, fonts and embedding, attachments, annotations and image color spaces
41. PDF metadata editing and removal, including author, producer and XMP, plus attachment and embedded-image extraction
42. PDF size breakdown by pages, images and fonts, and text statistics by page with word count, character count and reading time
43. PDF stamping for text watermarks, headers and footers, date and page numbers, and sequential Bates labels
44. PDF print layout for multiple pages per sheet, booklet imposition, page cropping with whitespace detection, resizing to paper formats and margin adjustment
45. Duplex scan assembly by interleaving separate front and back PDFs
46. PDF creation from ordered images, paginated plain text, styled Markdown, DOCX, PPTX, XLSX and CSV
47. PDF export to text-derived HTML and page rendering to PNG, JPEG or WebP at a selected resolution, with region screenshots
48. LaTeX editor with autocomplete and local TeX Live compilation, including pdfLaTeX, XeLaTeX, BibTeX, TikZ and Beamer support
49. Image editing with perspective correction, exposure and color adjustments, drawing and erasing, text and shape annotations, image layers with opacity, undo and full-resolution export
50. Rotate by angle, straighten, flip horizontally or vertically, crop to a circle, and add rounded corners, borders, padding, shadows or backgrounds to images
51. Batch image resize, crop to aspect ratio, rotate, flip, convert and compress, with combined operations and ZIP export
52. One-action WebP optimization and selectable JPEG background color when flattening transparency
53. Image region masking with blur or pixelation and whole-image pixelation
54. Split images into a tile grid, combine or stitch images horizontally or vertically, and assemble captioned contact sheets
55. Local image gallery with zoom, pan and keyboard navigation, plus a slider overlay mode for Advanced Diff’s image comparison
56. EXIF and GPS removal without re-encoding where the format supports it, including batch removal
57. Photo filters and effects for grayscale, sepia, warm/matte film looks, duotone, posterization, threshold, emboss, Sobel edges, pencil sketch, halftone, tint, vignette, film grain, blur, sharpen, gamma, hue shifts and solarization, with inversion shared with the existing backlog entry
58. Deterministic solid or white background removal and green/blue chroma key with spill suppression, including transparent extraction of a handwritten signature image
59. SVG rasterization to PNG at a selected size, plus a document inspection report for viewBox, element types and unsafe content
60. Raster placeholder images in PNG, JPEG and WebP, complementing the SVG placeholder entry above
61. App icon bundles for iOS and Android, and multi-resolution ICO creation from raster images or SVG
62. Sprite-sheet packing with a PNG atlas and CSS and JSON coordinates
63. Webcam still photos with a countdown

**Notes:** This group leaves out SVG viewing, image cropping, resizing and compression, metadata inspection and basic format conversion, which DUDE already ships. PDF operations run locally on the user's file. In IT-Tools, some PDF and AI-image operations need downloaded models or a configured backend, and here they fall under the model-dependent rule above. HTML / URL to PDF fetches the URL as a disclosed network action and may need the desktop renderer. Camera Recorder, Microphone Tester and Serial Port Console use browser device APIs (MediaDevices, Web Serial) behind explicit permission prompts. They show an unavailable state where the host lacks the API. The Serial Port Console sends only bytes the user enters. The Multi-Link Downloader saves only to a location the user chooses. Tools that preview the user's images or documents use the shared preview-background primitive.

[Phase 32-SS4](#phase-32-ss4) owns SaveSphere’s PDF viewing, annotation and annotated export, and its PDF work can inform a standalone utility. Apply the per-tool persistence policy to crash recovery. Visual signatures and whiteout are separate operations from certificate verification and permanent redaction. [PDF](https://jellykit.site/pdf/), [PDF Editor](https://jellykit.site/tools/pdf-editor/), [PDF Studio](https://jellykit.site/tools/pdf-studio/), [Images](https://jellykit.site/images/) and [Photo Editor](https://jellykit.site/tools/photo-editor/).

<a id="utility-catalog-data"></a>

### Data, Databases, JSON, XML and Code Conversion

1. JSON to PHP Array
2. JSON to PHP Classes / Code
3. JSON to Protobuf Schema
4. JSON to MongoDB / Mongoose Schema
5. JSON to ClickHouse Schema
6. JSON to BigQuery Schema
7. JSON Schema Generator
8. JSON Size Analyzer
9. JSON to MessagePack
10. JSON to TOON
11. TOON to JSON
12. jq Tester
13. YAML Flatten / Unflatten
14. XSLT Tester
15. CSS Selector to XPath Converter
16. Database Connection String Builder and Parser (build a string per driver, or parse one into host, port, database, options and a redacted display)
17. Database Creation Builder
18. Visual Database Table Generator
19. SQL Parameters Generator (parameter substitution, the reverse of DUDE's parameterizer)
20. MongoDB ObjectId Converter
21. HTML Table to Data
22. Markdown Table to Data
23. Excel / XLSX to Structured Data
24. Structured Data to XLSX
25. HTML to XHTML
26. ObjGen to HTML
27. ObjGen to JSON
28. JavaScript Obfuscator
29. JavaScript Unpacker / Deobfuscator
30. CSS / JavaScript Prettify and Minify
31. Nginx Formatter
32. CSV workspace for editing a table and moving between profiling, cleanup, charting and export using the existing CSV engines
33. CSV profiling with inferred column types, missing-value profiles, distributions and outliers, and bar, line, scatter, histogram and pie charts
34. CSV column editing to rename, split on a separator, merge with a chosen separator and convert column values
35. CSV diagnostics for ragged rows and duplicate headers, plus direct delimiter, quoting and line-ending normalization across comma, tab, semicolon and pipe formats
36. Flatten nested JSON objects into column paths during JSON-to-CSV export
37. JSON and CSV mock-data presets for users, orders and similar entities, plus TypeScript export from Mock Data Studio
38. SQL `IN` clause builder from a list of values, with dialect-aware literal quoting
39. Input and output byte counts and size savings in JSON minify mode
40. JSON Schema-driven mock data in Mock Data Studio: generate valid instances from a pasted schema with constraint-aware values (format, enum, min/max, pattern, `$ref`) and seeded, repeatable output

**Notes:** This group leaves out functions DUDE already ships: JSON-to-model generation (TypeScript, C#, Java, Kotlin, Swift, Python, Rust, Go, SQL), JSON/YAML/XML/TOML/CSV conversion, MessagePack decoding, JSON Schema validation and CREATE TABLE generation from sample data. Items 1–6 should be added as Model Generator targets that reuse its type inference, not as forks of it. Item 9 is the encode direction of the existing MessagePack decoder. Item 19 is the reverse of the SQL Parameterizer. CSS formatting already ships in the CSS Formatter, so item 30's gap is JavaScript. The connection-string and database-creation builders generate text only; live connection profiles are [Phase 33](#phase-33) item 8. The JavaScript Unpacker must never evaluate its input outside the Phase 6 sandboxed executable-tool model.

JSON Schema inference is already listed above. JSON Studio’s advertised formatting, validation, tree editing, structural comparison and conversion are covered by the existing DUDE tools. The shipped CSV ↔ SQL converter and CREATE TABLE Generator cover `INSERT` and `CREATE TABLE` from tabular samples. [Data](https://jellykit.site/data/) and [Developer](https://jellykit.site/developer/).

<a id="utility-catalog-web"></a>

### Email, Websites, URLs and Web-Specific Tools

1. Bounce Email Parser
2. EML Email Parser
3. Outlook MSG Parser
4. Email Normalizer
5. MIME Encoded-Word Converter
6. X-VR-SpamCause Decoder
7. URL Redirect Checker (hop-by-hop chain with status, `Location`, timing and total latency, plus loop and mixed-protocol detection)
8. Short URL Expander
9. URL Cleaner (tracking-parameter removal)
10. URL Defang / Refang
11. URL Text Fragment Generator
12. UTM URL Generator
13. Social Link Sharer
14. SharePoint URL Decoder
15. Outlook SafeLinks Decoder
16. EPC / SEPA Payment QR Code Generator
17. Phone Number Parser and Formatter
18. iCal / ICS Generator
19. iCal / ICS Parser
20. iCal / ICS Merger
21. HTTPie command export from the existing HTTP request model and code generators
22. Lightweight browser HTTP client for CORS-enabled endpoints, with request method, headers and body plus response inspection
23. CSS playground with separate HTML and stylesheet editors and a live preview using the existing isolated HTML renderer
24. Vector SVG download in the QR Code Generator alongside the existing PNG export

**Notes:** These go further than the shipped URL Inspector, URL Normalizer, query-string builder, QR Code Generator and HTTP diagnostic tools. The URL Redirect Checker and Short URL Expander make live requests, which are disclosed network actions that never run automatically on paste. The email parsers render untrusted content sanitized, with no scripts and no remote image loading. The iCal/ICS tools complement the shipped Recurrence Rule expander and should share its RRULE handling.

cURL, Fetch and Axios export already ship. The desktop TCP/HTTP Connectivity Tester already sends requests. Keep a browser client mode aligned with the REST Client in [Phase 32](#phase-32), using direct requests from the user’s browser. [Developer](https://jellykit.site/developer/) and [Utilities](https://jellykit.site/utilities/).

<a id="utility-catalog-text"></a>

### Text, Language and AI Utilities

1. AI Prompt Splitter (also the owner of the RAG Chunking Playground: chunk size, overlap and boundary strategies, with token counts, see the [AI Engineering bundle](#utility-catalog-bundles))
2. GPT Token Estimator (also the owner of the LLM Token Counter: model-specific counts from the shared tokenizer engine in the AI Engineering bundle)
3. GPT Token Encoder / Decoder (also the owner of the Tokenizer Playground: token boundaries and ids compared across model families)
4. Pack Files for AI
5. Text Translator
6. Text to NATO Phonetic Alphabet
7. Morse Code Converter
8. Rune Converter
9. Roman Numeral Converter
10. RMB Uppercase Converter
11. Unicode Formatter / Stylized Fonts
12. Unicode to GSM-7
13. Unicode Characters to Java Entities Converter
14. Zalgo Generator / Cleaner
15. Markdown Lorem Ipsum Generator
16. HTML Text Extractor
17. Markdown to Plain Text
18. Markdown Table Generator
19. Online Dictionary / Wiktionary
20. Emoji Picker
21. Active Directory / LDAP Properties Searcher
22. ISO 639 Language Code Searcher
23. ISBN Validator / Parser
24. ISO Country Code Searcher
25. Structured text extraction presets for URLs, email addresses, phone numbers, numbers, hashtags and mentions, with unique results where useful
26. Repeated phrase finder and adjacent duplicate-word detection in the existing frequency and duplicate tools
27. Text metrics for blank lines, longest line, paragraphs, words per paragraph and average sentence length, plus separate reading and speaking time estimates
28. Markdown source formatter, link/image/reference extraction, and copyable table-of-contents markup with GitHub-compatible anchors
29. Sanitized HTML-to-Markdown conversion
30. Decode Unicode display styles back to plain text alongside the styled-text entry above
31. Ready-made regex patterns for everyday validation and extraction, plus literal escaping, regex splitting and match or capture-group list export
32. Decimal ASCII byte and octal byte conversion between text and numeric codes
33. Strict JSON string literal encoding and decoding in the Escape / Unescape Toolkit, including the enclosing quotes

**Notes:** DUDE already offers Unicode inspection, normalization and tables, ROT ciphers and ordinary Lorem Ipsum generation. Those do not cover GSM-7 conversion, decorative Unicode fonts or formatted Markdown placeholder text. The token estimator and token encoder/decoder run a deterministic tokenizer locally. The Prompt Splitter and Pack Files for AI prepare content locally and send nothing anywhere. None of the four is an AI-assisted feature in the [Phase 36](#phase-36) sense. The Text Translator and Online Dictionary are disclosed network actions, or run locally through Phase 69. Item 13 may extend the Escape / Unescape Toolkit instead of becoming a new route. The AD/LDAP Properties Searcher searches a bundled attribute reference; querying a live directory is out of scope.

The Markdown Workspace already previews, renders a TOC and downloads HTML. Reuse DUDE’s existing regex engine and bundled references. Existing case, line order, whitespace, Markdown diff, and character/word counts cover the corresponding single-purpose routes. The styled-text entry above covers bold, italic, script, strike-through, small caps, inverted lettering and circled or squared Unicode presets. [Text](https://jellykit.site/text/) and [Developer](https://jellykit.site/developer/).

<a id="utility-catalog-math-units"></a>

### Mathematics, Science, Finance and Unit Conversion

1. Amortization Calculator (loan, EMI and mortgage payments, total interest and payment schedule)
2. Tip Calculator and Bill Splitter
3. Fitness Computer (BMI, BMR, TDEE, body fat, ideal weight, heart rate)
4. Running Pace Calculator
5. Geo Distance Calculator
6. Geographic Coordinates Converter
7. Energy Consumption and Expense Calculator
8. Resistor Calculator
9. dBm / mW Converter
10. Trigonometric / Equation Curve Visualizer
11. Math Format Converter (AsciiMath / LaTeX / MathML)
12. Acceleration Converter
13. Angle Units Converter
14. Area Units Converter
15. Data Storage Units Converter
16. Data Transfer Rate Converter
17. Energy Units Converter
18. Food Energy Converter
19. Force Units Converter
20. Frequency Converter
21. Illuminance Converter
22. Length Units Converter
23. Mass Units Converter
24. Power Units Converter
25. Pressure Units Converter
26. Speed Units Converter
27. Temperature Units Converter
28. Volume Units Converter
29. Volume Flow Rate Converter
30. SI Prefixes Converter
31. CSS Pixel / REM Unit Converter
32. Scientific calculator controls for common functions and combinations (`nCr`), with calculator memory and calculation history
33. Custom percentiles, explicit outlier listing and weighted mean in the Statistics Calculator
34. Next-prime lookup in the Number Theory Toolkit
35. Quotient and remainder alongside modulo for distinct signed-integer division conventions
36. Exact fraction arithmetic with reduced rational output and a quadratic solver with real and complex roots
37. Fuel cost for a trip from distance, efficiency and fuel price
38. English number-to-words conversion and currency amounts in words for cheques and invoices
39. Unit price comparison for packs sold by weight, volume or count

**Notes:** DUDE includes general mathematics, percentages, statistics, numeric representations and time utilities. It does not offer these specialist calculators and unit converters as tools of their own. The Expression Evaluator already evaluates unit expressions, so the converters in items 12–30 should share one unit-conversion core rather than each embedding its own tables. The Kubernetes Quantity Converter remains the Kubernetes-specific variant. The Data Storage Units Converter states decimal (kB) and binary (KiB) units explicitly. Calculators show their formulas and assumptions, and Fitness Computer results are informational only. The Curve Visualizer re-reads token colors when the appearance revision changes.

The general evaluator already provides expressions and units, the arbitrary-precision calculator provides factorials and integer arithmetic, and the statistics tool provides quartiles and standard deviation. [Utilities](https://jellykit.site/utilities/) and [Data](https://jellykit.site/data/).

<a id="utility-catalog-time-random"></a>

### Time, Scheduling, Randomization and Other Utilities

1. Calendar Converter (Gregorian, Julian, Hebrew, Islamic, Persian, Mayan and others)
2. Cron Expression Builder
3. Pomodoro Timer
4. Time Alarm
5. ETA Calculator
6. Which Day? (weekday of a date over multiple years)
7. Random Line Picker
8. Random Number Generator (bounded sampling with unique and sorted modes)
9. Unique PIN Generator
10. Dice Roller
11. Card Picker
12. Coin Flipper
13. Fortune Wheel
14. Benchmark Builder
15. Torrent File to Magnet Link Converter
16. Ethereum Transaction Decoder
17. Live clock board with the current local time in multiple cities
18. Duration addition and subtraction across clock notation and human-readable units with ISO 8601 output
19. Stopwatch lap recording and countdown to a date/time, with an audible finish signal and elapsed time since an expired target
20. Exact calendar age in years, months and days, with the next birthday
21. One-step random CSS color generation with HEX, RGB and HSL outputs
22. Day-of-year ordinal and week start/end dates in the existing Week Number Calculator

**Notes:** This group leaves out countdowns, stopwatches, date arithmetic and cron parsing, which DUDE already offers. The Cron Expression Builder writes expressions and shares the shipped Cron parser's validation. The Calendar Converter uses `Intl` calendars where they cover a system, and a vetted library only for systems they lack, such as Julian and Mayan. Items 7–13 use a CSPRNG with unbiased range reduction. The Benchmark Builder runs user code only inside the Phase 6 sandbox, while comparing imported benchmark results stays in [Phase 45](#phase-45) item 8. The Torrent and Ethereum decoders are offline parsers that query no network or blockchain node.

Use the random picker for selecting winners. The Date Calculator already handles manual holidays and business-day counting. [Utilities](https://jellykit.site/utilities/).

<a id="utility-catalog-reference"></a>

### Reference and Cheatsheet Tools

These are informational tools rather than processors, but each is a distinct entry in the IT-Tools inventory.

1. Git Cheatsheet (including undo recipes)
2. Sed Cheatsheet
3. Vim Cheatsheet
4. Nano Cheatsheet
5. PowerShell Cheatsheet
6. Screen Command Cheatsheet
7. Tmux Command Cheatsheet
8. Zellij Command Cheatsheet
9. ZPool / OpenZFS Cheatsheet
10. RJ45 Cat6 Wiring Cheatsheet
11. Docker and Docker Swarm Cheatsheets
12. Kubernetes Cheatsheet
13. Nginx Cheatsheet

**Notes:** DUDE builds and explains Git commands, but a searchable reference sheet is a different experience. The shipped Dev Snippets Reference already contains some Git and Docker commands. Before building, decide whether each cheatsheet gets its own route or a section in one shared reference surface, so search and the command palette stay useful. Bundled reference content must be license-compatible and available offline. [JellyKit Git reference](https://jellykit.site/tools/git-commands/).

<a id="utility-catalog-design"></a>

### Design, CSS and Typography

1. Palette extraction from images, ranked by dominant color, with CSS-ready export
2. Interactive color selection and OKLCH input in the Color Converter, which already emits OKLCH
3. Editable tint/shade scales and exportable color ramps in the Palette Generator
4. Palette-level color-vision preview and an achromatopsia mode for the existing image simulator
5. Live layered text-shadow editor for standard, raised and hard-shadow styles
6. CSS style generators for frosted glass, neumorphic and neo-brutalist surfaces and CSS buttons with hover states
7. Organic CSS blob shapes, mesh gradients, geometric patterns, grain and noise, with CSS/SVG or raster background export as appropriate
8. Font pairing and local font file inspection with editable specimens
9. Modular type and spacing scales with CSS tokens, including golden-ratio scales
10. Responsive type and spacing with CSS `clamp()`, conversion among px, rem, em and viewport units, and measurement snapping to a configurable spacing grid
11. Highlighted source-code screenshots with framing and image export
12. Screenshot composition from a file or the clipboard, with aspect presets, light/dark browser and device frames, shadows, perspective tilt, annotations and privacy masks

Extend the [CSS Pixel / REM Unit Converter](#utility-catalog-math-units) for the additional CSS units and share the font pairing library with the [Font Comparison Tool](#utility-catalog-documents-media). DUDE already ships box shadows, border radii, standard linear/radial/conic gradients, contrast between two colors and pixel color sampling. [Design](https://jellykit.site/design/), [Images](https://jellykit.site/images/), [Screenshot Studio](https://jellykit.site/tools/screenshot-studio/) and [Developer](https://jellykit.site/developer/).

<a id="utility-catalog-local-files"></a>

### Local Files and Archives

1. Browser folder overview from a dropped or picked folder, with counts and sizes by file type
2. Browser-local detection of duplicate files across a selection, using content hashes
3. Browser batch renaming with preview and download as a ZIP
4. ZIP creation from folder selections with relative paths, plus pre-extraction archive browsing and download of a selected set of entries
5. Search and interactive inspection in the browser Hex Dump Viewer

Reuse the shared file comparison and archive logic. Desktop Folder Size Analyzer, Duplicate Files, Batch Rename, and Large-File Streaming Inspector already cover the corresponding native workflows. Hex Diff already compares two files byte by byte. The browser Archive Creator already makes ZIPs from individual files and downloads extracted members one at a time. [Files](https://jellykit.site/files/).

<a id="utility-catalog-audio-video"></a>

### Audio, Video and Recording

1. Inspect audio format, duration, sample rate and tags, with waveform and spectrogram views, dominant-frequency inspection and waveform image export
2. Trim and join audio with gaps or crossfades, change gain, apply fades, normalize peaks, remove silence and reverse playback
3. Adjust audio speed with linked pitch, stretch tempo with pitch preserved, and shift pitch without changing duration
4. Stereo/mono conversion, including downmix, duplication, channel swaps and individual channel export
5. Decode supported audio to WAV with sample-rate and bit-depth choices, and extract WAV audio from video with optional trim and fade
6. Video metadata and frame preview, frame extraction at a point or interval, and contact sheets from evenly spaced video frames
7. Local video trimming, cropping, rotating and flipping, resizing, compression controls, muting, speed changes with pitch preservation, and transcoding to supported WebM or MP4 formats
8. Make an animated GIF from images or a video clip, and extract GIF frames
9. Screen, window and tab recording with separately chosen microphone or system audio, and microphone-only audio recording with browser-supported export plus WAV
10. Generate sine, square, sawtooth and triangle tones, white/pink/brown noise, frequency sweeps, binaural beats and DTMF keypad sounds
11. Metronome with tempo and beat accents

The existing [Camera Recorder and GIF-to-MP4 entries](#utility-catalog-documents-media) cover webcam video and the inverse GIF conversion. Share media code across these capabilities. Recording follows explicit browser capture permissions and exposes host-dependent format and audio support. [Media](https://jellykit.site/media/), [Images](https://jellykit.site/images/) and [Utilities](https://jellykit.site/utilities/).

<a id="utility-catalog-business"></a>

### Business Documents and Financial Calculators

1. Local printable PDFs for invoices, receipts, quotes and simple bills, with reusable line items, discounts, tax and quote expiry as appropriate
2. Expense reports, packing slips, purchase orders, pro forma invoices and credit notes
3. Timesheet-to-invoice conversion from hours and rates
4. Profit, profit margin and markup, break-even point, revenue and revenue-growth projections, and sales commission
5. Salary conversions across hourly, weekly, monthly and annual pay, and freelance rates from income, costs and tax assumptions
6. Simple and compound interest, recurring investment contributions (SIP), CAGR, inflation and purchasing power, savings goals, and Rule-of-72 doubling estimates
7. ROI and annualized ROI, ROAS, conversion rate, CTR, CPM and CPC
8. Sale discounts including stacking, and adding or backing out VAT, GST or sales tax

Share PDF export with the [document utilities](#utility-catalog-documents-media) and loan, mortgage and EMI calculations with the [Amortization Calculator](#utility-catalog-math-units). Keep document templates and calculator inputs local. [Business](https://jellykit.site/business/) and [Utilities](https://jellykit.site/utilities/).

<a id="utility-catalog-social"></a>

### Social Publishing Assets and Text

1. Social image composition and resizing with platform presets and safe-area overlays for Instagram posts, Stories and Reels covers, X posts and headers, LinkedIn posts and banners, and YouTube thumbnails and channel art
2. Open Graph artwork composition and downloadable images for link previews, complementing the existing meta-tag and card preview
3. Square and circular profile-picture composition, with reuse of the image crop modes
4. Meme captions and image text placement with font, outline and positioning controls, including a caption band above or below the image
5. Character and length checks with presets for X, Instagram, LinkedIn, TikTok, YouTube, SEO fields and SMS
6. Social captions with preserved paragraph breaks, plus formatting and deduplication of `#CamelCase` hashtags
7. Thread splitting into numbered posts with length limits for X, Threads, Bluesky and Mastodon

Share image transforms with the [image utilities](#utility-catalog-documents-media) and hashtag/mention extraction with the [text tools](#utility-catalog-text). Tracking-link cleanup and UTM building are already listed under [web utilities](#utility-catalog-web). [Social](https://jellykit.site/social/) and [Images](https://jellykit.site/images/).

<a id="utility-catalog-discovery"></a>

### Catalog and File Reopening

1. Tool browsing filtered by accepted input type, with per-type tool counts derived from existing registry metadata
2. Browser recent files with local thumbnails and opt-in retention of a bounded file copy for reopening. JellyKit caps each stored copy at 25 MB. Apply DUDE’s existing per-tool persistence policy.
3. Language switching for the catalog, tool UI and help, with the 24 languages reported by JellyKit as a comparison point for [Phase 94](#phase-94)
4. Public most-used catalog view across devices. JellyKit bases its public list on aggregate visits. DUDE’s current analytics boundary in the [discoverability plan](PHASE32DX_PLAN.md) still applies to proposals under [Phase 93](#phase-93).

Catalog matching should reuse the registry’s existing input metadata. Language switching and a public popularity view belong to the linked platform phases. [JellyKit catalog](https://jellykit.site/), [Settings](https://jellykit.site/settings/) and [About](https://jellykit.site/about/).

<a id="utility-catalog-localization"></a>

### Localization Engineering (added 2026-12-11)

Tools for localizing other software projects, not DUDE itself (that is [Phase 94](#phase-94)).

1. Localization file conversion between JSON, RESX, XLIFF, PO, ARB and Android XML, extending the shipped Resx Tool for cross-format migration
2. Missing translation key detection against a base locale
3. Unused translation key detection against a source folder (a folder selection in the browser, a folder on disk on desktop)
4. Placeholder consistency validation across locales for ICU, printf-style and named placeholders
5. ICU MessageFormat tester with select, plural and formatting arguments and a chosen locale
6. Pluralization validation against the CLDR plural categories of each locale, using `Intl.PluralRules` where it is enough
7. Pseudolocalization with accented characters, text expansion, bracketing and mirrored text
8. Translation coverage dashboard per locale and file
9. Right-to-left layout test fixtures

**Notes:** This is not a translation management platform: there is no hosted translation service, translation memory server or default machine translation. The Text Translator in [Text](#utility-catalog-text) is a separate, disclosed network action.

<a id="utility-catalog-specialized"></a>

### Specialized Domains (added 2026-12-11)

Geospatial, design-system, feature-flag and documentation tools. Category assignment follows the [Domain and Category Map](#domain-and-category-map) at planning.

1. GeoJSON inspector and validator against RFC 7946, with a map preview that defaults to a blank basemap; tile basemaps are a disclosed network action
2. Conversion between WKT, GeoJSON and GPX
3. Coordinate projection between WGS 84, Web Mercator and UTM and other EPSG systems, where a projection library is justified against the Dependency Philosophy
4. Geometry validation and basic spatial operations (bounding box, distance, area, point in polygon, simple intersection)
5. Design-token import and export for the W3C Design Tokens format and Style Dictionary JSON
6. Design-token alias dependency graph with cycle detection
7. Theme comparison between two token sets
8. Cross-platform token generation as CSS custom properties, Tailwind configuration, Android XML and iOS Swift
9. Feature Flag Simulator: targeting rules, deterministic user bucketing, percentage rollouts and flag dependency graphs, simulated over a sample population
10. OpenFeature evaluation playground: an evaluation context run against a flag definition, with the result and the rule that matched
11. Offline Documentation Browser: import Dash and Zeal docsets, search them, switch versions and look up from a DUDE tool. Bundled content must be license-compatible; otherwise docsets are imported by the user, and downloading one is a disclosed network action

**Notes:** The geospatial tools are not a GIS. Items 9 and 10 are pure logic and browser-safe. The Offline Documentation Browser complements the shipped Dev Snippets Reference and the [Reference and Cheatsheet Tools](#utility-catalog-reference) group.

<a id="utility-catalog-bundles"></a>

### Workbench Bundles (added 2026-12-11)

An external gap review of the 334-tool inventory found that DUDE covers conventional utilities broadly but offers few **interactive workbenches** that stay open through a working day. The bundles below group the gaps that should be planned and shipped together because they share an engine, a data model or a hand-off. A second external review the same day found gaps in messaging, mobile devices, infrastructure and policy, performance and reliability, and several specialized domains. It added bundles 7–10 and two inventory groups ([Localization Engineering](#utility-catalog-localization) and [Specialized Domains](#utility-catalog-specialized)), and extended bundles 1, 3, 5 and 6. The bundles carry no priority, effort or impact ranking. Phase and milestone numbers are assigned only during implementation planning, after the [Phase 32 entry gate](#strict-phase-progression).

Each bundle lists **new** entries and cross-references to the entry that already owns a workflow ([One owner per workflow](#utility-catalog-backlog)). The review also proposed TOTP and SAML tools, a JSON-to-JSON-Schema generator, an XLSX viewer and converter, a favicon and app-icon generator, SVG-to-PNG conversion, PDF inspection and editing, a database connection string builder and a CSS unit converter. Those are already owned by the entries [Security 21–22](#utility-catalog-security), [Data 7](#utility-catalog-data), [Data 16](#utility-catalog-data), [Data 23–24](#utility-catalog-data), [Documents 20](#utility-catalog-documents-media), [Documents 33–47 and 59](#utility-catalog-documents-media) and [Design 10](#utility-catalog-design), so they are not repeated here. The live Docker, Git and Kubernetes dashboards are [Phases 34, 41 and 50](#core-expansion-roadmap), and the API client, webhook receiver and mock server are [Phase 32](#phase-32).

The engine and data rules in the standing rules above apply to every bundle. Where a bundle needs an AI model, the model comes from the provider-agnostic LLM bridge shipped in [Phase 8](../history/DELIVERY_HISTORY.md#phase-8) (Phase 36 builds its assistants on the same bridge, and an entry that needs more than the bridge offers extends it) or, once it exists, the on-device runtime of [Phase 69](#phase-69), and nothing leaves the machine without disclosure. [Bundle 1](#bundle-ai-engineering) marks which entries need one.

**Dependencies of bundle entries on numbered phases.** Bundles are unscheduled, not unordered. Phase numbers and milestones are still assigned at planning; these are the orderings that planning must respect.

- The PII detection that [Bundle 1](#bundle-ai-engineering) item 15, [Bundle 6](#bundle-privacy) and [Phase 32 item 22](#phase-32) use is [Phase 32 item 32](#phase-32).
- [Bundle 7](#bundle-messaging) item 1 is planned after [Phase 33](#phase-33) item 8 (connection profiles and secret tiers) and the common explorer workflow it reuses.
- The Logcat view of [Bundle 8](#bundle-mobile) item 1 is planned after the log engine of [Phase 46](#phase-46) items 1, 5 and 6. The rest of that item and items 2 and 3 do not depend on it.
- [Bundle 10](#bundle-performance) item 1 reuses [Phase 32](#phase-32) items 1 and 17; its regression comparison extends [Phase 45](#phase-45) item 8 and follows it, while running a scenario does not. Trace-to-log correlation in item 2 follows [Phase 46](#phase-46) item 7; the trace viewer and receiver do not.
- [Bundle 7](#bundle-messaging) item 5 (Email Development Studio) is planned with or after the EML parser, [Web 2](#utility-catalog-web), whose MIME parsing it shares.
- [Bundle 1](#bundle-ai-engineering) items 1 and 9 extend the backlog entries [Text 1–3](#utility-catalog-text); those entries are not shipped, and they are planned with the bundle's foundations.
- The span waterfall is shared by [Bundle 1](#bundle-ai-engineering) item 14 and [Bundle 10](#bundle-performance) item 2: whichever ships first builds it as a shared component.
- Hand-offs from static tools to live ones (the OpenAPI and Swagger Studio to [Phase 32](#phase-32) items 8 and 17, the AsyncAPI Studio to the Message Broker Workbench) activate when the live item ships. The static tool does not wait for it.

<a id="bundle-ai-engineering"></a>

#### Bundle 1 — AI Engineering

Tools to measure, validate and inspect LLM inputs and outputs. They are not a chatbot and are not the AI-assisted utilities of [Phase 36](#phase-36). **Registry category: deferred** to implementation planning (an open question in the [Domain and Category Map](#domain-and-category-map)); the category set stays closed until then.

**Two tiers.** Every entry below is marked deterministic or model-dependent.

- **Deterministic.** Runs on the user's machine with no model, no provider key and no network call (a tokenizer asset is downloaded once and then cached). It is browser-safe unless the entry says otherwise and works as a pipeline step. Counts, calculators, validators, template rendering, diffs, transcript and trace viewers, dataset tools, similarity math on supplied vectors, chunking and scoring of imported results are in this tier. It is complete without the other tier and never falls back to a provider call.
- **Model-dependent (optional).** Anything that sends content to a model provider or runs a model: a provider-reported token count, generated embeddings, benchmark and evaluation runs and a model-graded judge. It is desktop-only, uses the user's own key through the provider bridge, is user-initiated for each run, and shows what leaves the machine and to which provider before it runs. It never runs on open, import, synchronization or a schedule. In a pipeline it is a network step and needs the run confirmation of [Phase 32 item 33](#phase-32).

Shared foundations, built first:

- **Tokenizer engine and assets.** Open vocabularies (OpenAI tiktoken encodings, Llama, Mistral) are versioned assets, loaded lazily and cached, each with an identifier, version, source, license and content hash. A result records the asset and catalog versions it used and is not silently recomputed when either updates; the tool offers to recompute. Closed families (Claude, Gemini) and every family before its asset has downloaded use a clearly labelled **estimate**. On desktop, an explicit user-initiated count through a provider's count-tokens endpoint with the user's own key is allowed, disclosed and model-dependent.
- **Two kinds of count, never merged.** A **raw token count** is the tokens of a given text under a named tokenizer asset. It is *exact* only when that asset is the model's real tokenizer, and an *estimate* for closed families and for the fallback. A **complete request count** is the tokens of the whole request: role and chat-template framing, the system prompt, tool and function definitions, images and files, special tokens and the reserved output. A vocabulary cannot reproduce that offline, because the rules are provider-specific, so it is always labelled **estimated** with its basis stated, unless a provider reported it, in which case it is labelled **provider-reported** with the model and date. Every calculator that totals a request uses the complete request count and shows its label; none presents an estimate as exact.
- **Model catalog and mappings.** Context window, input and output prices (including cached input), and the tokenizer asset each model maps to, shipped as a dated snapshot with a snapshot version, a visible "as of" date and a mapping version. Users can edit and add models, persisted as a tool preference, and an edited mapping is marked as user-edited in every result that uses it. A model with no mapping uses the labelled fallback estimate and says so. An optional refresh from a URL the user supplies is an explicit action. DUDE never hosts the catalog as a service.

Entries:

1. **Tokenizer Playground and LLM Token Counter** — owned by [Text 2–3](#utility-catalog-text), which are extended to use the shared engine: token boundaries and ids per family, side-by-side comparison, and raw token counts per model. Deterministic.
2. **Context Window Calculator** — new. Remaining capacity from system prompt, history, tool definitions and a reserved output budget, per model, using the complete request count (an estimate unless a provider reported it). Deterministic.
3. **Prompt Cost Calculator** — new. Input, output and cached-token cost by model, volume and price, from the editable catalog. A cost computed from an estimated count says so. Deterministic.
4. **Prompt Template Editor** — new. Variables, templates and test datasets, rendered with per-model raw token counts and an estimated complete request count. Deterministic.
5. **Prompt Diff** — extends the shipped Advanced Diff / Merge with token counts and token overhead between two prompts. Deterministic.
6. **LLM Response Validator** — new. Validates structured output and tool calls against a JSON Schema, building on the shipped JSON Schema Validator, with per-error paths. Deterministic.
7. **Conversation Inspector** — new. Message roles, tool calls and context usage from a pasted or opened chat transcript in the common provider formats. Deterministic.
8. **Embedding Similarity Lab** — new. Deterministic: cosine, dot-product and Euclidean comparison of vectors pasted or opened as files, and retrieval metrics (recall@k, MRR) against a labelled query set to evaluate chunking and retrieval. The tool itself runs no model. Generating the vectors is model-dependent and optional: the user supplies them from elsewhere, runs a configured provider (desktop, per run, disclosed) or, later, uses the Phase 69 runtime.
9. **RAG Chunking Playground** — owned by [Text 1](#utility-catalog-text), the AI Prompt Splitter: chunk size, overlap and boundary strategies visualized with token boundaries. Deterministic.
10. **AI Dataset Studio** — new. Validate, clean, deduplicate, split (train, validation, test) and convert JSONL datasets between chat, completion and fine-tuning formats, reusing the CSV and JSON engines. Deterministic.
11. **LLM Benchmark Studio** — new, desktop. **Model-dependent.** Latency, throughput and structured-output reliability across configured providers and models, using the user's own keys through the provider bridge. Each run is user-initiated and shows its data boundary first. Results export locally and are never uploaded.
12. **MCP Inspector** and **MCP server** — owned by [Phase 32 item 31](#phase-32) and [Phase 62 item 12](#phase-62); listed here for discoverability.
13. **LLM Evaluation Studio** — new. Evaluation datasets of inputs with expected outputs or assertions (built on item 10) and side-by-side response comparison. **Deterministic:** scoring imported results by exact match, regular expression, JSON Schema or embedding similarity over supplied vectors, and comparing runs, in the browser or on desktop. **Model-dependent (optional, desktop):** running a provider through item 11's runner and an optional model-graded judge using a configured provider, each run user-initiated and disclosed. Structured-output reliability (the share of runs that return valid output) is measured by item 11 and reported here.
14. **Agent Trace Viewer** — new. Visualize an AI agent run (model calls, tool calls, steps, latency and tokens) from an imported trace file in OpenTelemetry GenAI span form or a common agent-framework trace JSON. It shares the span waterfall with the Distributed Tracing Studio in the [Performance and Reliability bundle](#bundle-performance). Deterministic.
15. **Coding-Agent Session and Cost Analyzer** — new. Token use, tool calls and cost (from the model catalog) for an AI coding-agent session transcript. It opens only files the user selects and never scans an agent's history folders. It runs the Secret Detector and PII Detector before display, stores nothing by default and sends nothing anywhere. It does not duplicate [Phase 71](#phase-71), which is about DUDE running agents. Deterministic.

<a id="bundle-api-contracts"></a>

#### Bundle 2 — API and Protocol Contracts

Static, browser-safe tools for API contracts and wire formats. They feed the live tools in [Phase 32](#phase-32) and work without a running server.

1. **OpenAPI and Swagger Studio** — new. Edit and validate a specification, report compatibility between two versions (the OpenAPI evaluator behind the [shared compatibility report](#schema-compatibility-reporting)), preview endpoint documentation, generate client and server stubs, and validate a request or response against its schema. Hands the specification to the Phase 32 mock server (item 8) and REST Client collections (item 17) when those items ship.
2. **GraphQL Schema Explorer** — new. Explore an SDL file or an introspection result as a type graph, with query validation against the schema. The live playground is [Phase 32 item 9](#phase-32).
3. **JSON Schema Compatibility Checker** — new. Backward and forward compatibility between two schema versions, with the changes that break consumers or producers. It is the JSON Schema evaluator behind the [shared compatibility report](#schema-compatibility-reporting), and the OpenAPI and AsyncAPI evaluators reuse it for payload schemas.
4. **HAR File Analyzer** — owned by [Phase 32 item 22](#phase-32), with the HAR capture in [Phase 47](#phase-47).
5. **HTTP Redirect Chain Analyzer** — owned by [Web 7](#utility-catalog-web), URL Redirect Checker, and [Phase 32 item 30](#phase-32).
6. **Packet Capture Viewer** — new. Open a PCAP or PCAPNG file the user selects: packet list, protocol tree, follow a TCP or UDP stream, and summaries for HTTP, DNS and TLS. It parses a file only. Live capture is outside this bundle and would need its own decision, because it needs a driver and elevation. Large effort; the parser loads lazily.
7. **JSON Schema-driven mock data** — owned by [Data 40](#utility-catalog-data).
8. **Redis RESP Inspector** — owned by [Phase 33 item 5](#phase-33).

<a id="schema-compatibility-reporting"></a>

**Shared schema compatibility reporting.** One report model, several format-specific evaluators. This applies here and to [Bundle 7](#bundle-messaging).

- **Shared report model.** The formats and versions compared, the direction mode (backward, forward or full, with the transitive variants where a history of versions is compared), a list of findings and an overall verdict. A finding has a location, a rule identifier, a plain-language meaning, which side it breaks (a consumer reading old data with the new schema, or a producer writing new data for the old one) and a severity.
- **Format-specific evaluators.** The rules are not shared, because compatibility means different things per format: Avro resolves a reader schema against a writer schema, Protobuf depends on field numbers, wire types and reserved ranges, and JSON Schema is an open-world constraint language. There is one evaluator each for JSON Schema, OpenAPI, AsyncAPI, Avro and Protobuf. Each documents its rules and is tested against fixtures. OpenAPI and AsyncAPI hand payload schemas to the JSON Schema evaluator and add their own structural rules (operations, parameters, required fields, status codes, channels).
- **Verdicts.** *Compatible*, *incompatible* or *inconclusive*. An evaluator returns inconclusive, with the reason, whenever it cannot prove the answer: an unresolved or external reference, a construct it does not model (for example `not`, conditional `if`/`then`/`else` schemas, dynamic references or custom keywords), or a dialect it does not support. It never reports compatible by omission, and findings it did detect are listed beside an inconclusive verdict.

Webhook receiving, signature verification and mock servers (including from a specification) are [Phase 32 items 2, 3 and 8](#phase-32).

<a id="bundle-sql-data"></a>

#### Bundle 3 — SQL and Data

1. **Local SQL Workbench** — new. Run SQL against SQLite and against CSV, Parquet, JSON, NDJSON and XLSX files opened locally, with no database server. It is also the file-native analytical workbench for DUDE's data utilities (a DuckDB-style playground). **Required on every engine:** a schema browser and visualization, a result grid, query history and saved queries, a query plan view (whatever plan the engine supplies), export to CSV and JSON, interactive charts, pivot tables and data profiling shared with [Data 32–33](#utility-catalog-data), a visual query builder, a transformation history, hand-off of a result to other tools and pipelines, and joins across several files by loading each as a session table. "Without importing" here means that no persistent database is created and no source file is modified. **Engine-agnostic by design.** The workbench is built on an engine port, not on one engine. The grid, schema browser, history, saved queries, plan view, charts, profiling and exports depend only on the port, and the port reports for each engine which sources it opens (SQLite file, CSV, JSON, NDJSON, XLSX, Parquet), its SQL dialect, whether it supplies a plan and its limits. Each engine is a lazy adapter, loaded only when selected, with its download size recorded. The shipped sql.js is the default adapter. It opens a SQLite file and loads CSV, JSON, NDJSON and XLSX data into in-memory session tables, supplies `EXPLAIN QUERY PLAN`, and is bounded by browser memory, a limit the plan records. Those capabilities and the required list above are the workbench's acceptance. **Adapter-specific capabilities** stay in the approved scope but are accepted per adapter, only when an adapter that declares them ships: Parquet, querying files in place without loading them into tables, and analytical scans beyond the default's memory limit. Until one ships, the workbench shows them as unavailable. DuckDB-WASM (tens of MB) is the candidate second adapter, and it ships only after a recorded size and benefit check against the default. Whether the default can also open Parquet, through a reader that loads rows into its tables, is decided at planning. A query records the engine and dialect it ran on, and a saved query asks before it runs on a different engine. A feature that needs a capability an engine does not declare is shown as unavailable on that engine and is not emulated. No other roadmap entry may assume DuckDB. It never opens a network database connection (that is [Phase 33](#phase-33)) and persists dropped files only as the per-tool persistence policy allows.
2. **SQL Execution Plan Visualizer** — owned by [Phase 33 item 14](#phase-33), whose pasted-plan form ships first.
3. **Redis RESP Inspector** — owned by [Phase 33 item 5](#phase-33).
4. **Connection String Builder and Parser** — owned by [Data 16](#utility-catalog-data).
5. **XLSX conversion and the shipped Parquet Viewer** — owned by [Data 23–24](#utility-catalog-data). Both are inputs to the workbench.
6. **Query-plan comparison and table relationship visualization** — [Phase 48 items 3 and 6](#phase-48).

<a id="bundle-diagrams"></a>

#### Bundle 4 — Diagrams

1. **Diagram and Architecture Studio** — new. A Mermaid editor with live preview for flowcharts, sequence, ER, state, class and C4 diagrams, with templates and SVG and PNG export. It is a pipeline source and sink for Mermaid text, so the [Mermaid Exporter (Documents 22)](#utility-catalog-documents-media) and the shipped tools that already emit Mermaid (Services Viewer, Directory Tree Generator) open in it. PlantUML is desktop-only with a local Java runtime, or deferred; there is no hosted renderer.
2. **SVG rasterization to PNG** — owned by [Documents 59](#utility-catalog-documents-media).

<a id="bundle-supply-chain"></a>

#### Bundle 5 — Supply Chain and Delivery Quality

1. **SBOM, vulnerability lookup and license policy** — owned by [Phase 44 items 15–17](#phase-44).
2. **GitHub Actions Validator and Workflow Builder** — new, two tools sharing one workflow model. The validator is static and actionlint-style: syntax, expressions, `needs` and `uses` references, permissions and unpinned actions. The builder produces workflow text only and never runs a workflow.
3. **Terraform Plan Visualizer** — owned by the Infrastructure-as-Code Workbench in the [Infrastructure and Policy bundle](#bundle-infrastructure), where its plan view ships first.
4. **IAM Policy Inspector** — owned by the Authorization and Policy Workbench in the same bundle.
5. **Source Map Explorer** — new. Load a `.map` file (and optionally the generated file): map a position to its original source, browse the original sources with sizes, and validate the mappings.
6. **JavaScript Bundle Analyzer** — new. A treemap of module and package size from a source map or a webpack, esbuild or Vite stats file, with duplicate-module detection. Shares its engine with the Source Map Explorer.
7. **JUnit, TRX and coverage report viewers** — owned by [Phase 45 items 3 and 7](#phase-45).
8. **Accessibility HTML Auditor** — extends the shipped Contrast Checker / WCAG Compliance Checker: audit pasted or opened HTML for WCAG issues in the isolated HTML renderer, with each finding linked to its rule. Whether to use a library such as axe-core (MPL-2.0) or a smaller rule set is decided against the Dependency Philosophy at planning time.
9. **Semantic code diff** — owned by [Phase 73 item 9](#phase-73).
10. **SARIF Report Viewer** — new. Explore static-analysis findings from a SARIF file by rule, severity, file and location, with code-flow display and a diff between two runs. Browser-safe.
11. **Repository secret scanning** — extends the shipped Secret Detector to a selected folder or repository, honouring `.gitignore`, with findings shown redacted by default. Browser from a folder selection; desktop for a repository on disk including history.
12. **Artifact signature verification and provenance inspection** — new. Verify a signature against a key or certificate the user supplies (Sigstore and cosign bundles, minisign) and inspect SLSA and in-toto provenance attestations. It verifies offline and fetches no transparency-log data unless the user starts a disclosed lookup. PGP tooling stays in [Security 5–7](#utility-catalog-security).
13. **Dependency License Obligation Analyzer** — extends the Software License Compatibility Checker ([DevOps 28](#utility-catalog-devops)) from "are these licenses compatible" to "what must we do": attribution, notice files, source disclosure and network-use clauses for a dependency inventory.

The SBOM comparison between releases is covered by [Phase 44 item 15](#phase-44), which includes SBOM diffing.

<a id="bundle-privacy"></a>

#### Bundle 6 — Privacy and Identity

1. **PII Detector and Data Anonymizer** — owned by [Security 28](#utility-catalog-security), with the database-side counterpart in [Phase 48 item 8](#phase-48) and the credential detection of the shipped Secret Detector. Its detection is scheduled in [Phase 32 item 32](#phase-32) as the privacy step of the API debugging pipeline; masking and pseudonymization follow in this bundle.
2. **OTP and SAML tools** — owned by [Security 21–22](#utility-catalog-security); listed here because they belong with the other identity inspectors.
3. **WebAuthn and Passkey Inspector** — new. Decode registration and authentication data (`clientDataJSON`, authenticator data, attestation objects, COSE public keys and assertion signatures), verify an assertion against a public key, and explain each flag and field. Pure parsing and verification, browser-safe, and no authenticator is invoked.

<a id="bundle-messaging"></a>

#### Bundle 7 — Messaging and Events

Brokers, event contracts and mail capture, grouped because they share connection profiles, a message inspector and the [shared schema compatibility report](#schema-compatibility-reporting). The live broker and mail pieces are desktop-only; the contract tools are static and browser-safe.

1. **Message Broker Workbench** — new, desktop. One workbench for Apache Kafka (with a schema registry), RabbitMQ, Azure Service Bus, Amazon SQS and SNS, and NATS with JetStream, using the common explorer workflow of [Phase 33](#phase-33): connect, browse topics, queues, exchanges and subscriptions, inspect messages, filter, publish and replay. It adds consumer-group lag visualization and dead-letter queue inspection. Connection profiles and cloud credentials use the same secret tiers as Phase 33 item 8. Browsing topics, queues, exchanges and subscriptions and reading broker metadata are read-only. Looking at message contents is not assumed to be: each broker's inspection is classed by the [message inspection semantics](#message-inspection-semantics) below, and only a non-destructive peek runs without confirmation. Publishing, replay, purge and delete go through the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract) with a preview of the target broker, destination and message count, and a rate cap on replay. Each broker's client library loads lazily and only on desktop. Whether the six brokers ship together or in waves is decided at planning; the roadmap does not split them. MQTT stays in [Phase 32 item 14](#phase-32).
2. **AsyncAPI Studio** — new. Validate and edit an AsyncAPI 2 or 3 document, explore channels and messages, validate a payload against its message schema, and show the event topology as a graph. It shares its specification engine with the OpenAPI and Swagger Studio in [Bundle 2](#bundle-api-contracts) and hands a message to the Message Broker Workbench for publishing.
3. **Pact Contract Viewer** — new. Inspect consumer and provider contracts and diff two versions.
4. **Protocol Schema Compatibility Tester** — new. Backward, forward and full compatibility between two revisions of a Protobuf or Avro schema, for event schema evolution. It supplies the Avro and Protobuf evaluators behind the [shared compatibility report](#schema-compatibility-reporting) in Bundle 2 and shares that report model, not the JSON Schema rules.
5. **Email Development Studio** — new, desktop for capture. A local SMTP capture server with an inbox, HTML and plain-text preview in the isolated renderer, MIME and attachment inspection (sharing the parsers of [Web 1–3](#utility-catalog-web)), a template editor with variable substitution from test data, link and image validation (explicit, disclosed network action), simulated SMTP delivery failures and delays, and a comparison between two captured messages. The listener follows the [Phase 32](#phase-32) rule for local servers: loopback by default, with the bind address and port shown, and reachable beyond loopback only after an explicit user action. It only captures: it never relays a message to a real recipient. The template preview with test data is browser-safe.

<a id="message-inspection-semantics"></a>

**Message inspection semantics.** Consuming a message is not one operation. Some brokers can show a message without changing anything, and others can only deliver it, which changes delivery state. Every inspect action is shown with one of three classes, and the Message Broker Workbench never labels a broker's inspection read-only unless it is class 1.

1. **Non-destructive peek.** Nothing another client can observe changes: no acknowledgement, lock, offset commit, delivery-count change or visibility change. It runs in the default read-only session without confirmation.
2. **Side-effecting inspection.** The broker offers no true peek, so inspecting changes delivery state: a lock or visibility timeout, a delivery or receive count, a redelivered flag, redelivery order, or dead-lettering when a limit is reached. It is a mutating action. Its preview names the side effects, it needs explicit confirmation each time, it never runs on open, refresh or an automatic poll, and it uses the least disruptive options the broker allows and states what remains.
3. **Destructive.** It removes or acknowledges messages or changes topology or content: receive-and-delete, acknowledge, discard, purge, delete, publish, replay, and committing or resetting the offsets of an existing consumer group. It follows the Destructive-Action Contract.

How each broker maps, to be verified at planning against the broker versions the workbench supports. An inspection mode that cannot be shown to meet a class is placed in the next higher class. **Planning obligation:** the Message Broker Workbench plan records, per broker and supported version, a verified class for each inspection mode and an automated test that a class 1 mode leaves broker state unchanged. Until a mapping is verified, its mode is treated as class 2.

- **Kafka.** Assigning partitions directly and seeking, with no group membership and no offset commit, is class 1, and so is reading committed offsets for lag. Joining or reusing an existing consumer group, committing offsets or resetting them is class 3.
- **RabbitMQ.** A queue has no peek. A get with requeue returns the message but sets its redelivered flag and can count toward a quorum queue's delivery limit, so it is class 2; a get with acknowledgement is class 3. A stream is read by offset and is class 1.
- **Azure Service Bus.** Peek by sequence number, in a queue, a subscription or a dead-letter subqueue, takes no lock and does not change the delivery count: class 1. Receive in peek-lock mode is class 2, and receive-and-delete is class 3.
- **Amazon SQS and SNS.** SQS has no peek. A receive hides the message for the visibility timeout, increments its receive count and can move it to a dead-letter queue at the maximum receive count, so it is class 2; deleting is class 3. An SNS topic holds no messages to read. Inspecting SNS traffic means inspecting a subscribed queue, under SQS's classes, and publishing to a topic is class 3.
- **NATS.** Reading a JetStream stream by sequence through the message get API is class 1. A consumer that creates or advances acknowledgement state is class 2, and class 3 on a work-queue or interest-retention stream, where acknowledgement removes the message. A core NATS subscription observes live traffic only and cannot show history.

<a id="bundle-mobile"></a>

#### Bundle 8 — Mobile Device

1. **Android Device Workbench** — new, desktop. Discover devices over USB and wireless ADB; live Logcat with structured filters (sharing the log engine of [Phase 46](#phase-46), so the Logcat view is planned after that engine); an installed-application explorer and permission viewer; a device filesystem browser; screen mirroring and recording; an activity and intent launcher with a deep-link tester; and battery, memory and CPU diagnostics. ADB is **detected from a user-installed platform-tools** (as the Developer Environment Inspector detects runtimes) and is never bundled, so the live pieces report a clear "ADB not found" state. APK installation and removal, clearing app data, and pushing or deleting device files go through the Destructive-Action Contract with the target device and package shown. The screen-mirroring engine is an open planning decision. Ceiling: no building, signing or debugger attach, no emulator management, and no iOS (see [Phase 91](#phase-91)).
2. **APK and Android Manifest Inspector** — new. Open an APK or a manifest and inspect package metadata, permissions, components, intent filters, SDK levels and signing information. It is static, browser-safe and ships without ADB.
3. **Android Intent Builder** — new. Build and validate an intent or deep-link definition and emit the `adb` command and the manifest filter as text only; running it is the workbench's launcher in item 1.

<a id="bundle-infrastructure"></a>

#### Bundle 9 — Infrastructure and Policy

Static analysis of infrastructure and authorization files. Nothing here runs Terraform, OpenTofu, Ansible, Pulumi or a cloud API, and nothing calls a cloud policy simulator: evaluation is local, on files the user selects. State files and stack exports can hold secrets, so they are scanned by the Secret Detector and shown redacted by default under [Sensitive Inputs](../architecture/SECURITY_ARCHITECTURE.md#sensitive-inputs).

1. **Infrastructure-as-Code Workbench** — new. Terraform and OpenTofu plan visualization from `show -json` (a change tree and graph with destroy and replace actions highlighted), resource dependency graphs, state inspection and comparison, AWS CloudFormation template inspection, Ansible playbook validation, Pulumi stack export inspection, visualization of an infrastructure drift report, and cost estimates from a dated, editable pricing snapshot the user can refresh from a URL they supply (the model catalog rule, never a DUDE-hosted service). The plan view ships first.
2. **Authorization and Policy Workbench** — new. AWS IAM policy inspection and local simulation (effective allow and deny, wildcard and over-broad statements, and evaluation of an action, resource and condition), Azure role definition inspection, an Open Policy Agent (Rego) playground, Cedar policy evaluation, role and permission matrix visualization, effective-permission calculation, permission inheritance graphs, policy comparison and authorization test-case generation. The Rego and Cedar engines are lazy and chosen against the Dependency Philosophy at planning. The live Kubernetes RBAC explorer is [Phase 50 item 6](#phase-50).
3. **Supply-chain additions** — owned by [Bundle 5](#bundle-supply-chain) items 10–13.

<a id="bundle-performance"></a>

#### Bundle 10 — Performance and Reliability

Two entries here, items 1 and 3, act on a target the user names, so they share one rule.

<a id="target-authorization"></a>

**Target authorization (load testing and network fault injection).** No target is trusted because of its class. Loopback, private-range (local-network), link-local and public hosts are treated alike: a run starts only against a target the user has explicitly authorized, and there is no default-allowed host, no wildcard authorization and no local-network shortcut.

- **The authorization record.** It names the exact host or address and port, the run types it covers, who created it and when, and an expiry. The user creates it by a deliberate action in the Studio, never as a side effect of importing a collection, opening a workspace or synchronizing settings. Authorizations are device-local and never synchronize.
- **Each run is confirmed.** The confirmation states the authorized target and the address it resolves to now, the virtual users or the injected fault, the duration and the request or bandwidth rate.
- **Authorization is re-checked at run time.** A name that resolves to an address that is not authorized, a redirect to a host that is not authorized, or a scenario request to a host that is not authorized stops the run before traffic is sent, or stops it at once if it has started.
- **Caps and stop.** Hard caps on users, rate and duration apply to every authorized target. **Planning obligation:** the Studio plan sets the numeric defaults and maximums before any run feature ships, and a test asserts that no setting or authorization raises them. Authorization never raises them. A one-click stop is always available, and every run is recorded in the audit trail (target, resolved address, parameters and outcome) under the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract).
- **The fault proxy.** It applies the rule to its upstream target and listens on loopback by default.

1. **API Load and Performance Testing Studio** — new, desktop. Reuse [Phase 32](#phase-32) request collections as scenarios, with virtual-user configuration, ramp-up, spike, stress and endurance profiles, P50, P95 and P99 latency, throughput and error-rate charts, pass/fail thresholds, and regression comparison against earlier runs (extending [Phase 45 item 8](#phase-45)). It exports the same scenario as a k6 script ([DevOps 26](#utility-catalog-devops)). **Safety ceiling:** every run follows the [target authorization rule](#target-authorization) above, and no host is authorized by default, loopback and local-network hosts included. Hard caps, a one-click stop and the audit trail apply to every target. Running a scenario does not depend on regression comparison, which extends Phase 45 item 8 and follows it. This is a single-machine tool, never a distributed load fleet.
2. **Distributed Tracing Studio** — new. Import OTLP JSON, Jaeger and Zipkin trace files into a span waterfall, service dependency map, trace comparison, critical-path analysis and error-propagation view, with trace-to-log correlation through [Phase 46](#phase-46) correlation IDs (item 7), planned after that item; the viewer and the receiver do not depend on it. The static **OpenTelemetry Trace Viewer** ships first and is browser-safe. The desktop **local OTLP receiver** binds to loopback by default, keeps a bounded store and is not a persistent collector or backend. Phase 75's Chrome trace viewer is for profiler artifacts, not spans.
3. **Network Fault Simulation Studio** — new, desktop. A Toxiproxy-style TCP proxy in front of services the user explicitly selects: added latency, bandwidth throttling, intermittent failures, connection resets, slow close and upstream unavailability, as saved, seeded, repeatable scenarios with recovery testing. It is transport-level, unlike the HTTP mock failures in Phase 32 and the HTTP capture in [Phase 47](#phase-47). It listens on loopback by default and applies the target authorization rule, caps and audit rules above to its upstream target.
4. **Web Performance Budget Analyzer** — new. Import Lighthouse JSON and browser performance reports, apply budgets, show pass/fail per metric and compare two runs. Browser-safe.
5. **WebAssembly Inspector** — new. Inspect a `.wasm` module's imports, exports, sections, memory and table limits, custom and name sections, and size by section. Browser-safe.

**Notes.** A bundle ships as a set only where the foundations listed for it are shared; otherwise its entries can ship in any order. Tools that open a file the user selects (packet captures, source maps, HAR, reports, datasets, traces, SBOMs) are browser-safe unless an entry says otherwise. Entries that make network requests (vulnerability lookup, provider token counts, benchmarks, link validation) are disclosed, user-initiated actions under the standing rules above. Live entries that talk to brokers, devices, mail clients or other services, or that listen on a port, are desktop-only and follow the Phase 32 rules for local servers. Entries that load or perturb a target (load testing, fault injection) also follow the [target authorization rule](#target-authorization), and entries that read broker messages follow the [message inspection semantics](#message-inspection-semantics).

## Long-Horizon Roadmap

<a id="phase-50"></a>

### Phase 50 — Kubernetes & Cloud-Native Workbench

1. Resource relationship graph
2. Deployment rollout viewer
3. Pod restart/error analysis
4. Events timeline
5. ConfigMap/Secret metadata inspection
6. RBAC explorer (authoring Role/Binding YAML is the Kubernetes RBAC Generator in the [Utility Catalog Backlog](#utility-catalog-devops))
7. Service/Ingress relationship viewer
8. Resource diff
9. Namespace health dashboard
10. Port-forward manager
11. Manifest → live-resource comparison
12. Helm values inspection
13. Kustomize preview
14. CRD explorer

Goal: make cluster debugging coherent enough that developers do not need to assemble every answer from multiple CLI invocations.

<a id="phase-51"></a>

### Phase 51 — Secrets & Credential Workbench

1. Expand Local Secrets Vault
2. Named secret collections
3. Environment-variable injection
4. Secret references in API profiles
5. Pipeline secret parameters
6. SSH key references
7. Database credential references
8. Certificate/private-key pairing
9. Clipboard timeout/auto-clear
10. Secret rotation reminders
11. Export only through explicitly encrypted mechanisms
12. No plaintext automatic synchronization

Goal: give native workflows access to credentials without normalizing unsafe plaintext storage.

<a id="phase-52"></a>

### Phase 52 — PKI & Certificate Workbench

1. Certificate/key inventory
2. Key-pair matching
3. CSR workflows
4. Certificate-chain construction
5. Trust-chain analysis
6. Local trust-store inspection
7. Certificate expiration dashboard
8. Keystore conversion
9. PKCS formats
10. SSH certificate inspection
11. mTLS profile builder
12. Certificate renewal workflow hooks
13. Self-signed local-development certificate workflow (the browser-safe certificate generator itself is in the [Utility Catalog Backlog](#utility-catalog-security))

Goal: consolidate DUDE's scattered certificate utilities into a coherent PKI troubleshooting surface.

<a id="phase-53"></a>

### Phase 53 — Collaboration 2.0

**Foundation reuse:** Phase 31J provides Hub presence/realtime/collaborative-document integration. Retain all richer collaboration scope here and the existing accountless/BYO relay path; authenticated Hub rooms and accountless relay rooms are distinct access modes. Do not replace the shipped ephemeral relay with an automatically persistent service.

1. Named accountless participants
2. Presence
3. Cursor/selection awareness
4. Collaborative pipelines
5. Collaborative scratchpads
6. Collaborative structured-data inspection
7. Session permissions
8. Read-only participants
9. Session export
10. Self-hosted relay persistence options
11. Optional end-to-end encrypted session payloads
12. Explicitly separate user-hosted relay from any later DUDE-operated service.

**SaveSphere overlap (2026-10-25).** Named guests and read-only public links for SaveSphere content are delivered earlier, in Phase 32-SS6 ([PD-139](PHASE32SS_PLAN.md)). This phase keeps named participants, permissions and read-only participants for the rest of the workbench (pipelines, scratchpads, structured-data inspection and relay sessions), and should reuse the 32-SS6 guest principal rather than invent a second one.

Goal: generalize the successful Markdown collaboration foundation into workbench-level collaboration.

<a id="phase-54"></a>

### Phase 54 — Workspace 2.0

1. Arbitrary multi-tool layouts
2. Named workspace templates
3. Linked inputs/outputs between panels
4. Shared scratch variables
5. Workspace-level files
6. Workspace command palette
7. Per-workspace pipelines
8. Per-workspace secrets references
9. Workspace export/import
10. Workspace cloning
11. Recovery snapshots
12. Project-linked workspaces

Goal: make the workspace the primary unit of serious DUDE usage rather than an individual tool page.

<a id="phase-55"></a>

### Phase 55 — Pipeline 2.0: Graph Workflows

Phase 21 intentionally shipped sequential pipelines only. This phase removes that ceiling. [Phase 32 item 33](#phase-32) brings forward a minimal subset (a desktop request step, named values with terminal branch steps, step parameters, secret parameters and a run confirmation) so that Phase 32 does not wait for this phase. Items 1, 2, 9, 11, 12, 13, 14 and 17 below keep their full scope: this phase generalizes that subset, does not redo it and keeps the Phase 32 saved pipeline running unchanged.

1. Branching
2. Fan-out
3. Fan-in
4. Conditional steps
5. Loops with explicit bounds
6. Error branches
7. Retry policies
8. Parallel execution
9. Typed variables
10. File/directory values
11. Multi-input steps
12. Human confirmation steps
13. Native desktop steps
14. Secret parameters
15. Sub-pipelines
16. Pipeline debugging
17. Intermediate-value inspection
18. Versioning
19. Import/export

Goal: evolve pipelines from convenient transformation chains into a safe local automation engine.

<a id="phase-56"></a>

### Phase 56 — Local Plugin SDK

1. Formal plugin manifest
2. Tool registration API
3. Pipeline-step API
4. Command registration
5. Workspace panel API
6. Shared UI component API
7. Capability declarations
8. Permission declarations
9. Sandboxed plugin runtime where possible
10. Local developer mode
11. Plugin packaging
12. Compatibility/version contract
13. Plugin test harness
14. Documentation and examples

Goal: make DUDE extensible by people other than the original repository author without giving arbitrary plugins unrestricted native power.

<a id="phase-57"></a>

### Phase 57 — Signed Extension Marketplace

A major expansion of scope and no longer a permanent non-goal.

1. Extension catalog
2. Signed packages
3. Publisher identity
4. Capability/permission display
5. Version compatibility
6. Updates
7. Rollback
8. Disable/uninstall
9. Security review metadata
10. Report mechanism
11. Local sideloading for development
12. Strict distinction between sandboxed and native-capability extensions

Goal: build an ecosystem without turning remote plugin installation into arbitrary-code roulette.

<a id="phase-58"></a>

### Phase 58 — Workflow & Template Gallery

1. Share pipeline templates
2. Share workspace templates
3. Share tool presets
4. Share regex/test fixtures
5. Share request collections
6. Share mock server definitions
7. Version templates
8. Import preview
9. Required-capability disclosure
10. Fully local template files first
11. Optional hosted gallery later

Goal: let users share reusable DUDE workflows without requiring full plugins.

<a id="phase-59"></a>

### Phase 59 — Browser ↔ Desktop Handoff

1. Open web tool state in desktop
2. Open selected browser content in desktop
3. Safe ephemeral handoff tokens
4. File handoff where browser permissions allow
5. URL handoff
6. Pipeline handoff
7. Workspace-template handoff
8. Return generated result to invoking browser extension where explicitly authorized

Phase 26 already shipped navigation-only Open in Desktop links. Phase 59 owns state, file, token, result, and cross-surface workflow handoff. Goal: make web, extension, and desktop surfaces feel like one product.

<a id="phase-60"></a>

### Phase 60 — DUDE CLI

1. "dude json format"
2. "dude jwt inspect"
3. "dude hash"
4. "dude pipeline run"
5. File/stdin/stdout support
6. Structured JSON output mode
7. Shared transform logic
8. Pipeline invocation
9. Desktop handoff commands
10. Shell completion
11. Explicit exit-code contract

Goal: expose deterministic DUDE capabilities to terminals and scripts with zero duplicated transformation logic.

<a id="phase-61"></a>

### Phase 61 — Headless Automation

1. Scheduled local pipelines
2. File-triggered pipelines
3. Clipboard-triggered workflows
4. Process-exit triggers
5. Local HTTP-triggered workflows
6. Cron-like scheduling
7. Retry policies
8. Execution history
9. Desktop notifications
10. Resource limits
11. Explicit permissions per automation

Goal: make DUDE useful even when the main window is closed.

<a id="phase-62"></a>

### Phase 62 — Local SDK & Automation API

1. Versioned local API
2. Tool invocation
3. Pipeline invocation
4. Workspace opening
5. Smart detection
6. Health/status endpoint
7. Event stream
8. Capability querying
9. Permission tokens
10. SDKs beginning with TypeScript
11. API version compatibility policy
12. **MCP server** — expose a curated, permission-scoped set of DUDE's deterministic transforms and saved pipelines to coding agents over the Model Context Protocol. It shares the CLI's transform core ([Phase 60](#phase-60)) and item 9's permission tokens, lists only capabilities the user enabled, and never exposes a mutating or network capability without the same confirmation the in-app action requires. The client-side counterpart, inspecting someone else's MCP server, is [Phase 32](#phase-32) item 31.

Goal: make DUDE scriptable by local developer tooling, including coding agents, without exposing an unauthenticated general-purpose control surface.

<a id="phase-63"></a>

### Phase 63 — IDE Ecosystem

Expand beyond VS Code.

1. JetBrains integration
2. Visual Studio integration
3. Neovim integration
4. Sublime Text integration where practical
5. Shared CLI/SDK transport
6. Selection transformations
7. Smart selection
8. Pipeline execution
9. Desktop handoff
10. Project workspace handoff

Goal: make DUDE editor-agnostic.

<a id="phase-64"></a>

### Phase 64 — Source Hosting Integrations

1. GitHub repositories
2. GitLab repositories
3. Azure DevOps repositories
4. Pull-request diff handoff
5. CI log import
6. Workflow/pipeline metadata inspection
7. Issue/commit linkage
8. Release artifact inspection
9. User-supplied credentials only
10. Network activity explicitly shown

Goal: bring remote development artifacts into DUDE without making remote hosting services mandatory.

<a id="phase-65"></a>

### Phase 65 — Developer Task Context

1. Link workspace to issue/task URL
2. Attach notes
3. Attach local files by reference
4. Relevant Git branch
5. Relevant logs
6. Relevant requests
7. Saved pipeline set
8. Session timeline
9. Exportable debugging bundle

Goal: preserve debugging context across interruptions without trying to replace issue trackers.

<a id="phase-66"></a>

### Phase 66 — Monitoring & Watchers

1. Certificate expiration watches — **partly shipped in Phase 28** (the Certificate Watch List). This item is now to *generalize* that watcher (its scheduler, thresholds, notifications and tray badge) as the basis for the other watch types below, and to add the cross-cutting features (quiet hours, a notification center) rather than to rebuild certificate watching.
2. Endpoint health watches
3. Local service watches
4. File change watches
5. Port availability watches
6. Local database availability
7. Container health
8. Configurable desktop notifications
9. Quiet hours
10. Watch history
11. Local-only execution by default

**Phase 29 foundation and remaining scope:** Phase 28 shipped certificate expiration watches; Phase 29 shipped opt-in file-change watches, a folder timeline, notifications and a tray summary. The 11 items above remain in their original scope and order. Phase 66 generalizes those existing implementations into a common monitoring surface, adds the other target types, and provides cross-watch notification controls, quiet hours and history. These watches remain opt-in and active only while DUDE runs unless a later phase explicitly changes that lifecycle.

Goal: extend one-shot diagnostics into low-overhead developer monitoring, building on the Phase 28 certificate watcher.

<a id="phase-67"></a>

### Phase 67 — Unified Local Search & Index

1. Search tools
2. Search commands
3. Search pipelines
4. Search workspaces
5. Search history metadata
6. Search notes
7. Search explicitly indexed project files
8. Search Git metadata
9. Search logs
10. Search documentation
11. Permission-scoped local indexing
12. Index exclusion rules

**Phase 29 foundation and remaining scope:** Tree Search already streams content, metadata and structured queries within a user-granted tree, and DUDE already has tool discovery. The 12 items above still describe a unified search surface across DUDE data and explicitly indexed project files. Phase 67 may reuse Phase 29's walker, grants and exclusions; it must show what is indexed and let users remove it. Opening a project does not silently grant access or create an index.

Goal: make hundreds of capabilities and accumulated local context discoverable through one search model.

<a id="phase-68"></a>

### Phase 68 — Developer Knowledge Workbench

1. Local Markdown knowledge base
2. Snippet library
3. Command cookbook
4. Saved explanations
5. Architecture notes
6. Link notes to projects/tools
7. Full-text search
8. Exportable standard formats
9. Optional Git-backed storage
10. No proprietary lock-in

**SaveSphere overlap (2026-10-25).** SaveSphere (32-SS2 to 32-SS5) delivers the general knowledge base: items 1, 7, 8 and 10 for all of the owner's content, with a two-way Markdown mirror (an alternative to item 9's Git-backed storage). This phase keeps the developer-specific layer on top of SaveSphere: snippets, command cookbook, saved explanations, architecture notes, links to projects and tools, and optional Git-backed storage. It must use SaveSphere items rather than a second notes store.

Goal: capture the durable knowledge produced while debugging, not just the transient transformations.

<a id="phase-69"></a>

### Phase 69 — On-Device AI

Reduce dependence on external LLM providers.

1. Local model runtime abstraction
2. Hardware capability detection
3. Download/manage local models
4. Small-model task routing
5. Offline explanations
6. Local log analysis
7. Local code explanation
8. Embeddings for local search
9. Local semantic retrieval
10. Clear model/storage/resource controls

**SaveSphere overlap (2026-10-25).** Items 8 and 9 overlap SaveSphere's semantic search. SaveSphere's OCR and handwriting recognition run locally on the Hub with an empty cloud-provider slot ([PD-229](PHASE32SS4_PLAN.md), built in 32-SS4); its embeddings run locally by default (`sqlite-vec` and a local model, with an optional cloud slot) and transcription runs through a local whisper.cpp sidecar, both planned in 32-SS5 ([PD-252](PHASE32SS5_PLAN.md), [PD-255](PHASE32SS5_PLAN.md), [PD-256](PHASE32SS5_PLAN.md); [PD-135](PHASE32SS_PLAN.md)). This phase remains the home for device-local model management.

Goal: let privacy-sensitive AI workflows remain entirely on-device where hardware makes that practical.

<a id="phase-70"></a>

### Phase 70 — AI Workflow Assistant

1. Suggest tools from intent
2. Suggest pipeline steps
3. Draft pipelines
4. Explain pipeline failures
5. Choose deterministic tools rather than generating transformations when possible
6. Ask permission before external network/native/destructive actions
7. Show proposed actions before execution
8. Prefer registered DUDE capabilities over arbitrary shell execution
9. Maintain explicit audit trail

Goal: use AI as an orchestrator over trusted deterministic tools rather than replacing trusted tools with probabilistic answers.

<a id="phase-71"></a>

### Phase 71 — Agentic Developer Workflows

1. Multi-step goal execution
2. Tool planning
3. Local file inspection
4. API/database/container diagnostics
5. Iterative validation
6. Human approval checkpoints
7. Sandboxed command execution
8. Rollback-aware operations where practical
9. Recorded execution trace
10. Workspace-scoped context

Goal: move from “assistant recommends what to do” to “assistant can safely perform a bounded debugging workflow.”

<a id="phase-72"></a>

### Phase 72 — Project Workspaces

1. Open project directory
2. Detect languages/frameworks
3. Detect Git repository
4. Detect package managers
5. Detect local services
6. Detect containers
7. Detect configuration
8. Project-specific tools
9. Project-specific pipelines
10. Project-specific notes/history
11. Project-specific secrets references
12. Saved project dashboard

Goal: make DUDE understand the working context around utilities rather than treating every invocation as isolated.

<a id="phase-73"></a>

### Phase 73 — Static Code Intelligence

1. Language-aware file inspection
2. AST explorers
3. Symbol indexes
4. Dependency graphs
5. Import analysis
6. Dead-code hints where reliable
7. Complexity inspection
8. Code search
9. Structural diff — AST-based semantic code diff that ignores formatting and reports moved, renamed and changed symbols, extending the shipped semantic JSON/YAML/XML diff in Advanced Diff / Merge
10. Rule-driven diagnostics

Goal: expand into source-code understanding without yet becoming a full editor.

<a id="phase-74"></a>

### Phase 74 — Refactoring & Code Transformation Workbench

1. AST-based transformations
2. Bulk import changes
3. Structured rename previews
4. Config migrations
5. Framework migration helpers
6. API migration recipes
7. Codemod runner
8. Dry-run diff
9. Per-change approval
10. Pipeline integration

Goal: reuse DUDE's transformation philosophy at project scale.

<a id="phase-75"></a>

### Phase 75 — Profiling & Runtime Diagnostics

1. CPU profile viewers
2. Heap snapshot viewers
3. Chrome trace viewer
4. Node diagnostic report viewer
5. .NET diagnostic import
6. JVM diagnostic import where practical
7. Memory comparison
8. Timeline visualization
9. Performance regression comparison
10. Runtime-specific adapters

Goal: bring common profiler artifacts into the same diagnostic workbench.

<a id="phase-76"></a>

### Phase 76 — Integrated Terminal & Shell Workflows

1. Desktop terminal panel
2. Multiple shells
3. Working-directory integration
4. Command history scoped appropriately
5. Generated command preview
6. Send command from tool
7. Capture command output into tool
8. Pipeline terminal steps with explicit permissions
9. SSH terminal integration
10. Safe paste protections

Goal: reduce context switching while preserving a very explicit boundary between displayed commands and executed commands.

#### Workbench identity gate before editor/IDE-like phases

Phases 77–80 are preserved exactly as a long-horizon expansion of DUDE, but they do **not** authorize turning the product into a conventional VS Code clone. Editor/LSP/terminal/project surfaces must remain subordinate to DUDE's broader artifact/problem/workflow model and its deterministic utility core.

<a id="phase-77"></a>

### Phase 77 — Code Editor Surface

This introduces a code-editor surface under the workbench-identity gate above; it does not authorize a conventional VS Code clone.

1. Monaco-based editor
2. Multi-file tabs
3. Syntax highlighting
4. Search/replace
5. Diff editor
6. File tree
7. Tool handoffs
8. Formatter integration
9. Linter integration
10. Workspace integration

Goal: provide a real editing surface for developer-workbench workflows, while still not yet claiming to replace a full IDE.

<a id="phase-78"></a>

### Phase 78 — Language Services

1. LSP client infrastructure
2. Diagnostics
3. Hover information
4. Go-to-definition
5. References
6. Symbol search
7. Completion
8. Rename
9. Per-language service adapters
10. Project-aware configuration

Goal: establish the architecture required for editor intelligence without reimplementing language tooling.

<a id="phase-79"></a>

### Phase 79 — Development Environment Manager

1. Runtime discovery
2. Version-manager integration
3. Environment comparison
4. PATH repair assistance
5. SDK inventory
6. Toolchain health checks
7. Project runtime requirements
8. Missing dependency detection
9. Environment export
10. Reproducibility diagnostics

Goal: answer “why does this project work on one machine but not another?”

<a id="phase-80"></a>

### Phase 80 — Integrated Developer Workspace

A genuinely large change in product scope.

Combine:

1. Project workspaces
2. Code editor
3. Language services
4. Terminal
5. Git
6. Logs
7. API client
8. Databases
9. Containers
10. Pipelines
11. AI assistant
12. Diagnostics
13. Notes
14. Search
15. Multiple windows

Goal: DUDE becomes a developer workbench broad enough to perform substantial engineering tasks end-to-end, while retaining the utility-first design that differentiates it from conventional IDEs.

#### Conditional hosted-cloud / account horizon gate

Only **DUDE-operated vendor-hosted variants** in this horizon are conditional and blocked by [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries). User-owned identity, device registration, canonical persistence, sync, web access and Android mobile are now near-term requirements in Phases 31A–31I. The retained phase inventories below describe additional maturity or deployment variants; an item already delivered in the foundation is reused and is not implemented a second time. Self-hosted teams, enterprise policy and user-owned remote execution remain compatible with the product boundary, subject to their own delivery gates.

<a id="phase-81"></a>

### Phase 81 — Identity Maturity and Optional Account Variants

**Remaining scope:** identity and recovery maturity beyond Phase 31C. Optional vendor-hosted account infrastructure is still blocked; basic local tools require no login.

Owner identity/device registration first arrive in Phase 31C. This phase deepens that foundation; the historical list below remains the continuing acceptance contract, not a second identity implementation. Google OIDC owner sign-in with linked accounts arrives earlier, in Phase 32-SS1 ([PD-121](PHASE32SS_PLAN.md)), and SaveSphere guests in 32-SS6. Passkeys/WebAuthn and TOTP remain here.

1. DUDE remains fully usable locally without login.
2. Account creation is optional.
3. Device identity
4. Session management
5. Recovery strategy
6. No account requirement for basic tools
7. Local-only mode remains first-class

Goal: create the minimum identity layer needed for optional cross-device services without converting DUDE into an account-first SaaS product.

<a id="phase-82"></a>

### Phase 82 — End-to-End Encrypted Sync

**Remaining scope:** client-side/end-to-end encryption, extended data categories and controls. Phase 31D already supplies scoped revision-based Hub sync. TLS transport encryption in that foundation must not be called end-to-end encrypted storage; secret sync remains separate and deferred. SaveSphere notes sync through the Hub from 32-SS2 without end-to-end encryption. Its vault is encrypted at rest on the Hub with a separate key ([PD-138](PHASE32SS_PLAN.md)), which is also not end-to-end, so item 6 ("Notes") here means end-to-end encryption for them.

1. Preferences
2. Themes
3. Favorites
4. Pipelines
5. Workspace templates
6. Notes
7. Snippets
8. Selected history
9. Explicitly selected project metadata
10. Client-side encryption
11. Per-category sync controls
12. Conflict resolution
13. Export/delete capability

Goal: enable multi-device continuity while preserving DUDE's privacy model as far as technically possible.

<a id="phase-83"></a>

### Phase 83 — Advanced Cross-Device Workspace Continuity

**Remaining scope:** deeper resume/layout portability, missing-file handling, capability adaptation and handoff. Foundation favorites/settings/pipelines/projects/workspaces and registered-device state reuse Phases 31B–31I.

1. Resume workspace on another device
2. Synced layouts
3. Synced pipeline definitions
4. Synced project references where meaningful
5. Missing-file handling
6. Platform-capability adaptation
7. Desktop/web handoff
8. Device presence

Goal: allow the workbench to follow the developer without pretending every device exposes identical capabilities.

<a id="phase-84"></a>

### Phase 84 — Hosted Collaboration Service

**Hosting boundary:** this phase refers to a potential vendor-operated collaboration service and remains conditional. User-owned Hub collaboration is already allocated to Phase 31J and further Phase 53 work.

Only after the self-hosted collaboration model has matured.

1. Hosted rooms
2. Optional accounts
3. End-to-end encrypted documents where practical
4. Presence
5. Session permissions
6. Expiring rooms
7. Shared workspaces
8. Shared pipelines
9. Explicit retention controls
10. Self-hosted relay remains supported

Goal: remove infrastructure friction for collaboration without taking away local/BYO deployment.

<a id="phase-85"></a>

### Phase 85 — Teams & Organizations

1. Organizations
2. Team workspaces
3. Shared templates
4. Shared pipeline libraries
5. Shared extension allowlists
6. Shared environment definitions
7. Roles
8. Audit events
9. Project collections
10. Administrative policies

Goal: support groups that want DUDE as shared developer infrastructure.

<a id="phase-86"></a>

### Phase 86 — Enterprise Security & Policy

1. SSO/OIDC/SAML
2. Managed configuration
3. Extension allow/block policy
4. Network integration policy
5. Local AI/provider policy
6. Data retention controls
7. Audit logging
8. Secret-storage integrations
9. Proxy configuration
10. Offline/air-gapped mode
11. Signed deployment artifacts
12. Administrative update rings

Item 1 means organizational SSO. The owner's personal Google OIDC sign-in is delivered in Phase 32-SS1 ([PD-121](PHASE32SS_PLAN.md)).

Goal: make organizational adoption possible without weakening the standalone local product.

<a id="phase-87"></a>

### Phase 87 — Hosted Extension Ecosystem

1. Publisher portal
2. Signing infrastructure
3. Automated security scanning
4. Compatibility testing
5. Reviews/ratings if useful
6. Version channels
7. Private organization extensions
8. Paid extension support if ever appropriate
9. Revocation
10. Emergency disable mechanism

Goal: mature the plugin marketplace into trustworthy infrastructure.

<a id="phase-88"></a>

### Phase 88 — Secure Remote Execution

**Deferred foundation extension:** this is the home of the planning sequence’s optional remote-device-execution stage. It is not a prerequisite for the first distributed release or Phase 32. Before implementation, satisfy [Future Remote Execution](../architecture/SECURITY_ARCHITECTURE.md#future-remote-execution) and [Security Boundaries](../architecture/SECURITY_ARCHITECTURE.md#security-boundaries), including established outbound authenticated Agent channels, per-device/action authorization, replay protection, confirmation, audit, revocation and least privilege. A remote request must never bypass the existing mutation engines.

1. User-owned remote runners
2. Sandboxed execution
3. Capability-limited jobs
4. Ephemeral environments
5. Uploaded-input controls
6. Secret injection
7. Artifact return
8. Resource limits
9. Execution logs
10. Local approval

Goal: permit workflows that need more compute or a different environment without assuming DUDE should silently ship data to a general cloud backend.

<a id="phase-89"></a>

### Phase 89 — Remote Development Workspaces

1. Connect to remote machine/project
2. Remote filesystem adapter
3. Remote terminal
4. Remote language services
5. Remote tool execution
6. Remote containers
7. Remote database access
8. Remote logs
9. Local UI / remote computation separation
10. Reconnect/session recovery

Goal: allow the desktop workbench to operate against explicit user-controlled remote environments.

<a id="phase-90"></a>

### Phase 90 — Hybrid Local/Cloud Execution Planner

**Hosting boundary:** user-owned Hub/runner placement is compatible with this PRD. Vendor-hosted execution remains blocked without a new explicit product decision.

1. Capability-aware execution
2. Local-by-default placement
3. User-owned remote runner support
4. Optional hosted execution
5. Privacy labels
6. Cost/resource labels
7. Explicit data movement visualization
8. Offline fallback
9. Per-workflow placement policies
10. Reproducible execution metadata

Goal: choose where work runs without obscuring where user data goes.

<a id="phase-91"></a>

### Phase 91 — Mobile Depth, Continuity and iOS Expansion

**Remaining scope:** the React Native Android shell, registration/sync and approximately 30–50 compatible tools move to Phases 31H–31I. This phase deepens mobile continuity, native integrations, safe pipeline UX and notifications, and may deliver iOS. Approving a privileged remote action remains blocked until Phase 88’s execution/security gate, even if the mobile UI exists earlier.

Not a mobile-first redesign of every tool.

1. View synced notes
2. View monitoring alerts
3. Inspect simple data
4. Run safe pipelines
5. Approve pending actions
6. Receive collaboration notifications
7. Scan QR/barcodes into a desktop workspace
8. Secure device handoff

Item 1 is delivered for SaveSphere in Phases 32-SS2 to 32-SS4: a full Android SaveSphere replica with editing and ink, beyond "view" ([PD-126](PHASE32SS_PLAN.md)). Android push for SaveSphere reminders arrives in 32-SS5 ([PD-137](PHASE32SS_PLAN.md)).

Goal: make mobile useful as a companion without pretending a phone is the ideal interface for the full DUDE workstation.

<a id="phase-92"></a>

### Phase 92 — Universal Web Platform

At this horizon, browser compatibility can become a deliberate product investment.

1. Firefox parity
2. Safari parity
3. Responsive tablet layout
4. Better touch interactions
5. Mobile web companion
6. Web capability fallbacks
7. Broader accessibility testing
8. Cross-browser CI matrix

Goal: extend the zero-install companion well beyond its original Chromium-first constraint.

<a id="phase-93"></a>

### Phase 93 — Privacy-Preserving Product Insights

Telemetry remains opt-in rather than assumed.

1. Explicit opt-in diagnostics
2. Crash reports
3. Performance metrics
4. Anonymous feature-use counters
5. Local preview of exactly what will be sent
6. No user payload collection
7. Disable permanently
8. Enterprise-disable policy
9. Separate operational metrics from product analytics

Goal: learn where the product fails without undermining the privacy posture that made DUDE attractive.

<a id="phase-94"></a>

### Phase 94 — Internationalization & Accessibility Maturity

The original permanent i18n exclusion is finally revisited at a very distant horizon.

1. Externalized UI strings
2. Locale-aware formatting
3. Initial translated UI
4. RTL capability
5. WCAG-focused audit
6. Screen-reader regression testing
7. Keyboard-navigation test suite
8. High-contrast validation
9. Accessible charts/visualizations
10. Accessibility documentation

Goal: make DUDE genuinely usable by a broader global developer population.

<a id="phase-95"></a>

### Phase 95 — Sustainable Commercial Model

Only after product value clearly justifies it.

1. Local utilities remain free.
2. Desktop core remains useful without subscription.
3. Optional paid hosted services
4. Optional team features
5. Optional enterprise management
6. Possibly paid hosted compute
7. Possibly paid collaboration/storage
8. Transparent limits
9. No privacy-hostile advertising model
10. No artificial removal of formerly-local capabilities to manufacture a paid tier

Goal: fund long-term development without damaging the local-first product.

<a id="phase-96"></a>

### Phase 96 — Organizational Self-Hosted / On-Premises DUDE Platform

**Remaining scope:** personal self-hosting, canonical SQLite, basic sync, web hosting and backup/transfer move to Phases 31C–31G; this phase scales those foundations for organizations/on-prem deployments, identity integrations, mirrors, policy, air-gapped operations and controlled standby support. No personal user must wait until Phase 96 to own and run a Hub.

1. Self-hosted sync
2. Self-hosted collaboration
3. Self-hosted marketplace mirror
4. Self-hosted update channel
5. Self-hosted remote runners
6. Organization identity integration
7. Air-gapped installation
8. Offline extension bundles
9. Administrative policies
10. Backup/restore

Phase 32-SS1 adds personal backup destinations, including another DUDE device as a warm standby promoted by hand ([PD-124](PHASE32SS_PLAN.md)). Automatic standby and failover remain here.

Goal: let organizations operate the complete DUDE platform under their own infrastructure.

<a id="phase-97"></a>

### Phase 97 — Public DUDE Platform SDK

1. Stable transformation SDK
2. Tool SDK
3. Pipeline SDK
4. Workspace SDK
5. Plugin SDK
6. Automation SDK
7. CLI protocol
8. Local service protocol
9. Remote-runner protocol
10. Versioned public documentation
11. Compatibility guarantees

Goal: formally transform internal seams that proved useful into supported public platform contracts.

<a id="phase-98"></a>

### Phase 98 — Third-Party DUDE Applications

1. Build standalone apps using DUDE core
2. Embed DUDE tool surfaces
3. Embed pipeline runtime
4. Custom enterprise distributions
5. Domain-specific DUDE workbenches
6. Branded/self-hosted deployments
7. Shared component packages
8. Shared transform packages

Goal: let DUDE's architecture become infrastructure other software can build upon rather than only an application.

<a id="phase-99"></a>

### Phase 99 — Federated Developer Workbench Ecosystem

1. Multiple DUDE-compatible runtimes
2. Discoverable capability providers
3. User-owned remote execution nodes
4. Organization tool registries
5. Portable workspace definitions
6. Portable pipelines
7. Portable plugin manifests
8. Cross-instance handoff
9. Standardized capability/security metadata
10. Local, self-hosted, and hosted installations interoperating where explicitly authorized

Goal: make a DUDE workflow portable across machines, organizations, and execution environments without requiring one central service to own the entire ecosystem.

<a id="phase-100"></a>

### Phase 100 — DUDE Developer Operating Environment

Extremely beyond current scope. Not a commitment, schedule, or near-term architectural requirement.

At this point DUDE is no longer adequately described as a developer utility dashboard. It has become a programmable developer operating environment built around the principles established by the original weekend project: local-first execution, explicit capabilities, reusable transformations, dense interfaces, interoperability, failure isolation, and tools that compose rather than live as isolated pages.

Potential scope:

1. Utilities
2. Workspaces
3. Code editing
4. Language services
5. Terminals
6. Git/source control
7. API development
8. Databases
9. Containers
10. Kubernetes
11. Local and remote environments
12. Networking
13. System diagnostics
14. Filesystem automation
15. Secrets
16. Collaboration
17. Knowledge management
18. Pipelines
19. Extensions
20. CLI/API/SDK surfaces
21. Local AI
22. Agentic workflows
23. Remote runners
24. Optional encrypted sync
25. Team/enterprise capabilities
26. Self-hosted infrastructure
27. A third-party extension/application ecosystem
28. Portable developer workflows capable of moving between desktop, browser, terminal, editor, and user-controlled remote infrastructure.

The defining experience should be:

«Give DUDE data, code, a file, a directory, a URL, a service, a repository, a database, a container, a machine, or a development problem. DUDE identifies what it is, exposes the right deterministic tools, connects those tools into a reusable workflow, and—only with explicit permission—can carry that workflow through local or remote systems.»

Goal: evolve the original “developer utility deck” into a cohesive developer environment without losing the speed, privacy, explicitness, and composability that justified building DUDE in the first place.
## Roadmap Rule Beyond Phase 21

From Phase 22 onward, raw tool count is not itself a success metric.

Every phase should be evaluated against one or more of:

- greater correctness or trust;
- deeper workflows;
- better composition between existing capabilities;
- native capability that the web companion cannot provide;
- less repeated developer context switching;
- stronger local/offline capability;
- more reusable platform infrastructure;
- safer automation;
- improved discoverability;
- extension of DUDE into another developer surface without duplicating core logic.

A phase that adds five deeply-integrated capabilities may therefore be more valuable than one that adds fifty isolated tools.

The GitHub Pages build remains important throughout this roadmap, but from Phase 22 forward the product hierarchy is explicit:

«DUDE Desktop is the canonical privileged local workbench. The user-owned Hub is authoritative for synchronized environment state. Hub-served Angular web and the standalone Pages/PWA companion provide browser-safe access in their respective modes; React Native provides mobile-native access. Shared capabilities use the same framework-neutral engines wherever the platform allows it.»

## Roadmap Sequencing Rationale

The progression is deliberate. Phases 22–26 slow raw feature accumulation to decompose registry/metadata debt, strengthen correctness and release confidence, improve discovery, mature the desktop shell, and harden the web companion before DUDE adds significantly more native power.

Phases 27–31 delivered the native/workbench expansion. The inserted Phases 31A–31J established the distributed architecture and collaboration depth strictly in order. The inserted Phases 32-SS1 to 32-SS6 then build SaveSphere, the owner's personal knowledge system, on that foundation ([SaveSphere Program](#savesphere-program)). Phases 32–38 then resume the core expansion. Their authoritative text is intentionally self-contained: each phase states the static/browser-safe capabilities it complements, the live/native boundary it crosses, the relevant safety rules, and the full feature scope. No phase in this range depends on an obsolete numbering scheme or an archived roadmap definition to explain what it means.

The longer progression remains: 39–55 deepen the interconnected workbench; 56–68 turn DUDE into an extensible automation platform; 69–80 move into AI/project/IDE-adjacent territory under the workbench-identity gate; 81–96 retain advanced identity/encryption/continuity, team, enterprise, mobile and commercial depth, with only vendor-hosted variants blocked behind the explicit product boundary; and 97–100 describe DUDE as a platform/ecosystem.

The [Utility Catalog Backlog](#utility-catalog-backlog) is unsequenced: once the Phase 32 entry gate passes, its items may be interleaved with any phase and are scheduled individually on their merits.

Phase 100 provides the intentionally extreme long-horizon endpoint without requiring distant platform scope in the immediate Phase 31A–31J foundation and collaboration work.

### Desktop-platform continuity

The remaining desktop-platform work is explicitly assigned within the current roadmap rather than left in an unnumbered backlog:

- macOS/Linux desktop builds, platform keychains, native packaging, and signed non-Store Windows distribution — **Phase 39**;
- file-watch-driven automation and safe write workflows — **Phase 40** (read-only auto-rescan shipped in Phase 29);
- named/accountless collaboration and richer self-hosted relay behavior — **Phase 53**;
- broader local/on-device model support and AI routing — **Phases 69–71**.

## Commercialization Policy and Historical Context

Basic local utilities remain free under [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries). Phase 95 contains the commercial horizon, but under the current no-DUDE-hosted-cloud direction only local, self-hosted, on-premises, support, packaging, or other non-hosted commercial models are presently compatible without another explicit product decision. No future business model may remove formerly-local functionality merely to manufacture a subscription.

[Commercialization Context](../history/DECISION_LOG.md#commercialization-context) records the non-authoritative monetization sketch without changing these standing boundaries.

### Distributed sequencing rationale and end state

The critical milestone is to **separate canonical environment state from device execution and local state**, not merely add a backend. Extract DUDE Core; introduce explicit scopes and Device Stores; build Hub authentication, canonical persistence, sync, registry, web and realtime; connect multiple desktops; harden private/Internet access; prove backup and Hub transfer; deliver native Android; deepen collaboration; and only later consider secure remote execution.

Main Desktop, Second Desktop, Laptop and Phone should feel like one environment while retaining privileged local execution, offline capability, synchronized selected state, Internet browser access, mobile access and user ownership of server/database. No Azure, AWS or other external application-hosting provider becomes mandatory. This positioning does not authorize the full Phase 100 vision for the first distributed release.

## Domain and Category Map

The registry taxonomy remains closed at eight categories. Roadmap domains do not introduce new category values; consult this map and the actual tool’s purpose before choosing metadata.

| Registry category | Examples of domain ownership |
|---|---|
| Data | Structured formats, serialization and data transformation |
| Text | Text analysis, normalization and comparison |
| Encoding | Encodings, numeric representations and color conversion |
| Security | Authentication, cryptography, certificates and secrets |
| Date & Time | Timestamps, calendars, time zones and schedules |
| Web | URLs, HTTP and browser-safe web utilities |
| Developer | Code, native networking, filesystem and Windows troubleshooting |
| Documents | Markdown, rich text, markup previews and image/document workflows |

SaveSphere (Phases 32-SS1 to 32-SS6) is a shell destination, not registry tools, so it adds no category and needs no entry in this map ([PD-125](PHASE32SS_PLAN.md)).

**Open question (2026-12-11): a category for AI Engineering.** The [AI Engineering bundle](#bundle-ai-engineering) (tokenizer, context and cost calculators, prompt and conversation tools, response and dataset validators, embedding and chunking labs, and the optional model-dependent benchmark and evaluation runs) has no obvious home among the eight categories. Until a dated decision picks one, each of its tools is assigned an existing category when it is planned, using the tool's actual purpose and this map: most fit Text or Developer, and the validators fit Data. Adding a ninth category is a larger decision than adding a tool: it changes the registry type, the closed-category rule in `AGENTS.md`, the generated sidebar, landing and category pages, and this map, and it needs its own decision before any AI Engineering tool ships under it.

[Tool Categories](../architecture/SYSTEM_ARCHITECTURE.md#tool-categories) defines registry behavior. Phase inventories above and in Delivery History retain individual tool requirements.
