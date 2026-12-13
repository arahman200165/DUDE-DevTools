# SaveSphere Architecture

Status: Phases 32-SS1 to 32-SS4 are built (Milestones 829 to 997; the owed live passes are listed in their acceptance documents: [SS1](../delivery/PHASE32SS1_ACCEPTANCE.md), [SS2](../delivery/PHASE32SS2_ACCEPTANCE.md), [SS3](../delivery/PHASE32SS3_ACCEPTANCE.md), [SS4](../delivery/PHASE32SS4_ACCEPTANCE.md)); 32-SS4 (Ink and PDF, decisions [PD-217 to PD-239](../delivery/PHASE32SS4_PLAN.md), Milestones 962 to 997, [as-built summary](../delivery/PHASE32SS4_PLAN.md#as-built-summary)) is built but its **closure is gated on the physical device passes** and the owner's real Samsung Notes export, and everything it built is specced and gated, not run on a device; 32-SS5 (Structure and Copilot) is planned, with its decisions [PD-242 to PD-267](../delivery/PHASE32SS5_PLAN.md) recorded on 2026-12-13 at Milestone 1000 (Milestones 1000 to 1047) and nothing in it built; 32-SS6 is planned. This document describes how the SaveSphere program (Phases 32-SS1 to 32-SS6) is meant to sit on top of the DUDE that is built today; where it says "planned" or "proposed" about something the SS1, SS2 or SS3 [as-built summaries](../delivery/PHASE32SS3_PLAN.md#ss3-as-built-summary) record as built, the as-built summary is the authority. Statements about existing code were checked against the repository at Milestone 828.

Read [the master PRD](../DUDE_PRD.md) first. Product direction and invariants live there, and the decisions that govern SaveSphere are [PD-116 to PD-140](../delivery/PHASE32SS_PLAN.md). This document owns the technical shape that implements them. Where it and the plan disagree, the plan wins and this document is corrected.

Related: [SaveSphere documentation](README.md) · [SaveSphere Product Specification](SAVESPHERE_PRODUCT_SPEC.md) · [Capture and Import](CAPTURE_AND_IMPORT.md) · [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md) · [DUDE System Architecture](../architecture/SYSTEM_ARCHITECTURE.md) · [Data, Persistence and Synchronization](../architecture/DATA_SYNC_ARCHITECTURE.md) · [DUDE Security Architecture](../architecture/SECURITY_ARCHITECTURE.md).

**Labels.** Three labels are used throughout:

- **As built** means the statement describes code that exists today and names the file or document it was checked against.
- **Planned** means it follows directly from a recorded decision (cited as PD-1xx).
- **Proposed** means it is an architectural shape this document suggests. It is confirmed, changed or rejected when the named phase is planned, and it is not a decision.

The [open items](../delivery/PHASE32SS_PLAN.md#open-items-decided-when-each-phase-is-planned) of the plan stay open here: the exact history tiers, an S3-compatible blob tier, the `.sdocx` parser and the release label (decided at the release gate, PD-265). 32-SS5 decided the rest on 2026-12-13 ([PD-242 to PD-267](../delivery/PHASE32SS5_PLAN.md)): the AI providers and the broker (PD-252, PD-253), the embedding model and vector store (PD-255), transcription (PD-256), and the notification transports and the outbound email path (PD-260). Nothing 32-SS5 decided is built (the five spikes, Milestones 1001 to 1005, ran on 2026-12-13 with GO for all four tracks and changed only spike folders; where this document was written before them it is amended below, and the live passes they owe are listed in the [plan](../delivery/PHASE32SS5_PLAN.md)).

## Contents

- [Placement in DUDE](#placement-in-dude)
- [Hub provisioning and storage](#hub-provisioning-and-storage)
- [Domain, ingress and availability](#domain-ingress-and-availability)
- [Identity](#identity)
- [Content model and storage](#content-model-and-storage)
- [Sync and offline](#sync-and-offline)
- [Processing pipeline](#processing-pipeline)
- [Search and AI](#search-and-ai)
- [Markdown mirror and external editors](#markdown-mirror-and-external-editors)
- [Notifications and reminders](#notifications-and-reminders)
- [Vault](#vault)
- [Sharing](#sharing)
- [Backup v2](#backup-v2)
- [Planned packages and modules](#planned-packages-and-modules)
- [Candidate dependencies](#candidate-dependencies)
- [Performance and limits targets](#performance-and-limits-targets)
- [Questions for phase planning](#questions-for-phase-planning)

## Placement in DUDE

SaveSphere is Hub-backed environment infrastructure presented as a shell destination. It is not a set of registry tools. **Planned (PD-125):** it is shell exception **#15**, a top-level destination at `/savesphere` of the same kind as Settings (#8) and Insights (#10). It adds no tool category, so the eight categories stay closed. `/` stays DUDE Home and gains SaveSphere Home panels, and the command palette gains quick capture and SaveSphere search. **As built:** fourteen shell exceptions exist; #14 is the notification bell (`apps/web/src/app/shell/AGENTS.md`). Because SaveSphere is a sanctioned exception, edits under `apps/web/src/app/shell/` and `core/` are expected for it. The rule that adding or changing a *tool* never needs a shell or core edit is unchanged.

**Proposed (32-SS2):** like Hub collaboration (PD-114), SaveSphere sits behind a port with a desktop adapter (through the Device Agent over sender-checked IPC), a Hub web adapter (same-origin fetch and sockets) and an unavailable adapter. The destination exists on Hub web and on a desktop enrolled in a Hub. On the GitHub Pages companion it is absent: Pages stays the anonymous, Hub-less build ([PD-122](../delivery/PHASE32SS_PLAN.md), PD-007). A standalone desktop shows an explanation rather than an error, the way the bell does.

| Existing layer | As built today | SaveSphere use |
|---|---|---|
| Owner identity, sessions, step-up | Argon2id password, ten hashed recovery codes, `__Host-` cookie and `dob_` bearer sessions, 5-minute step-up with session rotation (`apps/hub/src/auth/`, Hub migration 0007) | Google OIDC is added as the primary sign-in, with the password and recovery codes as fallback (PD-121). Step-up gates vault unlock, purge and account linking |
| Devices and credentials | Registry, Ed25519 device keys, `ddt_` device tokens, key-less browser rows (`apps/hub/src/devices/`, migration 0005) | Desktop and Android replicas sync as devices. Ingest tokens (32-SS3) and guest sessions and share links (32-SS6) are new credential types |
| Sync | `@dude-devtools/sync` outbox model, `commitCanonical`, change feed, `SYNC_LIMITS` (128 KiB per record, 100 operations and 512 KiB per push; `packages/sync/src/limits.ts`), `OUTBOX_MAX_ROWS` 10,000 (`packages/sync/src/outbox/outbox-op.model.ts`) | The protocol rules are reused. Content does not go through the workbench record tables (see [Sync and offline](#sync-and-offline)) |
| Collaboration | `/api/v1/collab`, `collab_docs`/`collab_updates`/`collab_snapshots`/`collab_bases` (migration 0010), closed document kinds in `@dude-devtools/collab-doc` | SaveSphere follows the same persistence pattern for its rich documents, ink, canvases and PDF layers |
| Realtime | `/api/v1/realtime`, JSON-only and nudge-only, never carrying record content | SaveSphere change nudges. Content never travels on this socket |
| Notifications and bell | `notifications` table (migration 0009) fed by a closed producer list (`apps/hub/src/notifications/producers.ts`); bell (#14); Windows toasts raised by Electron main (`apps/desktop/hub-notification-toasts.ts`) | Reminders, resurfacing and digests are added as deliberate new producers (PD-137) |
| Job status | Read-only registry of fourteen jobs as built in 32-SS1, `HUB_JOB_IDS` (`packages/contracts/src/hub/jobs.schema.ts`): the eight 31J timers (PD-112), `restore-drill` and `power-policy` (timers), and, only on a Hub with `savesphere.db`, `queue-runner`, `blobs-verify`, `blobs-staging-sweep` and `uploads-expire`; `GET /api/v1/jobs`, no run-now | Extended by the durable job queue (see below); `GET /api/v1/queue` is its read model |
| Backup | `.dudebackup` through `@dude-devtools/hub-backup`: whole buffers, 512 MiB plaintext and 32-file ceilings (`MAX_BACKUP_PLAINTEXT_BYTES`, `MAX_BACKUP_FILES` in `packages/hub-backup/src/backup-format.ts`) | Replaced by streaming backup v2 that covers blobs (PD-124), built in 32-SS1 (Milestones 846–850; the 31G format and its ceilings are the v1 reader only) |
| Device Agent | Per-user Node process owning the `node:sqlite` Device State Store (device-store migrations 0001 to 0005, `apps/device-agent/src/store/migrations/`), the pinned Hub link and the DPAPI device key; it executes no tools | Holds the desktop replica (PD-126) |
| Android | Expo app, app-private `expo-sqlite` behind a serial gate, local modules `dude-devtools-hub` (pinned HTTPS/WSS client and Keystore identity) and `dude-devtools-share` (`apps/mobile/modules/`) | Holds the Android replica and gains Kotlin modules for larger share capture (32-SS3, PD-127), and in 32-SS4 for ink and document scanning plus a PDF WebView bundle (PD-222, PD-225, PD-228) |
| Design tokens | `theme-tokens.json` generates web CSS and portable native token data | Every SaveSphere surface. Ink and canvas colors chosen by the owner are content data, not theme colors |
| Hub web host | `hub-web` host kind, base href `/`, its own service worker (`ngsw-config.hub.json`, public assets only), `hubSessionGuard` (`apps/web/src/app/core/hub/hub-guards.ts`) | Serves the destination. The cached shell becomes the Hub-offline experience |

**New for SaveSphere:** provisioning, a SaveSphere content store, a content-addressed blob store, a durable job queue with a worker pool, resumable uploads, the ingest API, Google OIDC, a supervised `cloudflared`, a Hub-side AI provider interface, the processing pipeline, search indexes, the vault, guests and share links, the Markdown mirror and backup v2.

## Hub provisioning and storage

**Planned (PD-118).** Designating a machine as a Hub runs a provisioning wizard. The wizard creates every storage tier and service SaveSphere needs, all embedded in the Hub and on its local disks, and the Hub then supervises them. No Docker, PostgreSQL, Redis or other external service is required. Provisioning is re-runnable and reports the status of each component, and an existing Hub upgraded into SaveSphere is provisioned the same way.

**Wizard steps (proposed order, 32-SS1):**

1. **Storage.** Create the content store, the indexes, the blob store, the cache and the queue, and check free space and the volume.
2. **Domain and ingress.** Choose the bare domain, then either the managed tunnel or direct Public mode (PD-119, PD-120).
3. **Google sign-in.** Enter the owner's own OAuth client and link the first Google account (PD-121).
4. **Backup destination.** Choose a destination, run the first verified backup and schedule a restore drill (PD-124).
5. **Power policy check.** Read the sleep and hibernate settings of the active power plan and offer changes (PD-123).
6. **AI provider.** Optional, and possible later. **Decided in 32-SS5 (PD-252, PD-253):** a local OpenAI-compatible endpoint and Anthropic cloud with an owner-supplied key kept as a Hub secret, with the AI settings and disclosure UI on Hub web (Milestone 1033); nothing is built yet.

Each component reports `not provisioned`, `ready`, `degraded` or `failed`, with the exact fix. The status is shown in Settings and on the diagnostics view.

**As built (Milestone 835):** the engine is `apps/hub/src/provisioning/`, run by the elevated `dude-devtools-hub provision` command over the admin pipe and read by `GET /api/v1/provisioning`. Component states are `ready`, `degraded`, `unavailable` (by design, for example vector search on Docker; the 1002 spike plans to retire this with a glibc Docker base at Milestone 1028, PD-263), `not-configured` and `needs-attention`, each with a short sentence and the next action; the overall state adds `not-provisioned` and `needs-provisioning` (a restore or a moved Hub identity, or a secret to enter again). Content store, full-text search, vector, blob store, cache, queue, workers and secrets are built; the tunnel, sign-in, power and backup components appear when their milestones add them. The cache is `storage/cache`. See the [Milestone 835 notes](../delivery/PHASE32SS1_PLAN.md).

**As built:** exposure changes (names, certificates, proxy, mode) are elevated admin-pipe commands, and no owner-session route may widen exposure (`apps/hub/AGENTS.md`). **Proposed (32-SS1):** the wizard keeps that rule. Steps that widen exposure (the domain, the tunnel and direct Public mode) run through the elevated local channel on the Hub machine, as the desktop's local Hub setup hand-off already does. The web wizard shows their status and the copyable commands.

**On-disk layout.** **As built:** `apps/hub/src/config/data-dir.ts` creates `service/` (including `service/web`), `data/` (with `dude-devtools.db` and `pre-migration/`), `storage/`, `backups/`, `config/` (with `hub.json` and `tls/`) and `logs/` under the data directory (`%ProgramData%\DUDE-DevTools\Hub` for the service). `storage/` is created and is removed by `dude-devtools-hub purge`, but nothing writes to it. **Proposed (32-SS1):**

| Path | Holds |
|---|---|
| `data/dude-devtools.db` | Existing canonical database: identity, devices, sessions, audit, workbench sync, collaboration. New identity tables (linked accounts, ingest tokens, guests) arrive here as numbered migrations 0011 and later |
| `data/savesphere.db` | SaveSphere content store: items, types, links, documents, history, search indexes, capture receipts and queue state. It has its own numbered migration sequence and reader floor |
| `storage/blobs/<2 hex>/<2 hex>/<sha256>` | Content-addressed originals, attachments and derived files. Each file is written once and never modified |
| `storage/uploads/` | Partial resumable uploads, expired by a job |
| `storage/staging/` | Import staging (PD-132 stage, preview, commit) |
| `cache/` | Bounded and disposable: previews, thumbnails, transcoding scratch. Never backed up; `purge` gains it as a target |
| `index/` | Only if the chosen vector-index library needs files outside SQLite (open item) |

A separate content store keeps SaveSphere growth, migrations and the `VACUUM INTO` cost out of `dude-devtools.db`. The Hub process remains the only writer of both files, and the CLI still never opens either while the service runs. How a SaveSphere write and its audit row (which stays in `dude-devtools.db`) are ordered is decided (PD-146): there is no `ATTACH` (a transaction across two WAL files is not atomic), and the audit event is written as an `audit_outbox` row in the same `savesphere.db` transaction and drained into `dude-devtools.db` on commit and at start, at-least-once and deduplicated by key.

**SQLite.** Both files open through `@dude-devtools/sqlite-store`. **As built:** that package provides WAL, `synchronous=FULL`, `quick_check` and checksummed numbered migrations. The Node 24 `node:sqlite` build creates FTS5 virtual tables (checked on Node 24.21.0, SQLite 3.53.4). The vector index is `sqlite-vec` (`vec0`): 32-SS1 provisions the place for it and 32-SS5 fills it ([PD-255](../delivery/PHASE32SS5_PLAN.md); not built). *Amended by the 1002 spike, 2026-12-13:* a `vec0` table does survive `VACUUM INTO`, but the Hub's backup scrub cannot open it (no `vec0` module), so the vectors live in a separate Hub-only `data/vectors.db`, never in `savesphere.db`.

**`BlobStore` (planned interface, PD-118; proposed shape):**

```ts
interface BlobStore {
  put(body: ReadableStream<Uint8Array>, opts?: { expectedSha256?: string; sizeHint?: number }): Promise<{ sha256: string; size: number; created: boolean }>;
  get(sha256: string, range?: { start: number; end: number }): Promise<ReadableStream<Uint8Array>>;
  stat(sha256: string): Promise<{ size: number; storedAt: string } | null>;
  list(after?: string, limit?: number): Promise<{ sha256: string; size: number }[]>;
  delete(sha256: string): Promise<void>; // garbage collection only
  verify(sha256: string): Promise<'ok' | 'missing' | 'corrupt'>;
}
```

The local-disk implementation streams to a temporary file on the same volume while hashing, flushes it, then renames it into place without ever overwriting. A hash that already exists is a dedupe hit. References are counted in the content store, and only a garbage-collection job deletes a blob, after its last reference has been gone for a grace period. A periodic verify job re-hashes a sample and reports corruption as a notification. An S3-compatible implementation (R2, B2, MinIO) is a later open item that callers would not notice (PD-118).

**Durable job queue (as built in Milestone 834, PD-118 and PD-147; the sketch below is the original shape, see the [Milestone 834 notes](../delivery/PHASE32SS1_PLAN.md#2026-10-27-milestone-834-durable-job-queue-and-isolated-workers) for what shipped).** A `jobs` table holds:

- id, kind, priority and payload reference;
- state (`queued`, `leased`, `succeeded`, `failed`, `dead`, `canceled`);
- attempts, `run_after`, lease owner and lease expiry;
- a unique idempotency key;
- progress and a short error code.

Workers lease a job and renew the lease while they work. An expired lease returns the job to the queue. Failures retry with exponential backoff up to a cap, then the job goes `dead` and is visible. Cancellation is cooperative. Interactive work (a capture's first processing pass) outranks bulk re-indexing and imports. Queue rows are operational state: they are scrubbed from backups, and a restored Hub re-derives pending work from content state (for example, items that are missing a derived artifact).

The queue extends, and does not replace, the read-only job status of PD-112. The eight original timer jobs stay timers, and the jobs view gains queue depth and failures per kind. **Proposed:** the owner may cancel or retry SaveSphere processing jobs, because these are Hub-internal operations on the owner's own content. This is not device or remote execution, which stays in [Phase 88](../delivery/ROADMAP.md#phase-88) under the [Future Remote Execution](../architecture/SECURITY_ARCHITECTURE.md#future-remote-execution) boundary. The queue dispatches nothing to devices. The "no generalized distributed job system" limit of the [Worker Execution Layer](../architecture/SYSTEM_ARCHITECTURE.md#worker-execution-layer) concerns browser workers and device jobs, and still holds.

**Worker pool isolation (as built in Milestone 834: child processes only; `worker_threads` were not needed yet).** Parsers, OCR, transcription and thumbnailing handle hostile input. They run outside the request-serving process:

- CPU-bound JavaScript work runs in `worker_threads`.
- Native engines and untrusted parsers run in child processes, for example `dude-devtools-hub.exe` re-spawned in an internal worker mode.

Each run gets a wall-clock timeout and a memory ceiling (`--max-old-space-size` for Node children, a Windows Job Object for native ones) and is killed on breach. A crash fails that job attempt, never the Hub. Workers receive file handles or blob paths and return results; they get no database handle and no Hub secret. Whether worker entry points can be packaged inside the Node SEA, and whether OS-level egress blocking for workers is practical on Windows, are checked at 32-SS1 planning.

## Domain, ingress and availability

**Planned (PD-119):** one host on the owner's bare domain (generic `<domain>`; the reference deployment is the owner's own), routed by path:

| Path | Serves |
|---|---|
| `/` | DUDE Home with SaveSphere panels |
| `/savesphere/…` | The SaveSphere destination |
| `/tools/<id>` | Tools. **As built:** already the Hub web route form, since the hub build uses base href `/` |
| `/search`, `/ai`, `/settings`, `/admin` | Shell destinations (`/settings` exists today) |
| `/api/v1/…` | The existing API |
| `/api/v1/ingest/…` | The capture API: scoped ingest tokens only, never cookies, with its own rate limits |

`www.<domain>` redirects to the bare domain. **Proposed:** the Hub's Host guard admits `www.<domain>` only to answer a permanent redirect, before any other handler and without setting a cookie. This behaves the same in tunnel and direct Public mode, and the direct-mode certificate must cover both names. Email capture uses `save@<domain>`; its inbound path belongs to [Capture and Import](CAPTURE_AND_IMPORT.md).

**As built:** the Fastify server's default body limit is 64 KiB (`HUB_BODY_LIMIT` in `apps/hub/src/server/create-server.ts`), the sync and web push routes raise it to 512 KiB, and no non-JSON content-type parser is registered. **Planned (32-SS1):** resumable chunked uploads therefore get their own streaming route family, with a non-JSON body parser scoped to those routes only. **Proposed:** an upload session names its expected SHA-256 and size, and each chunk is idempotent by offset. Chunks stay well below 100 MB, because Cloudflare documents a 100 MB request-body limit on its lower plans. The server hashes the whole stream before it commits the blob.

**Managed Cloudflare Tunnel (planned, PD-120).** **As built:** the Hub supervises no long-running child process. It only runs short-lived helpers, such as the DPAPI protector in `apps/hub/src/tls/ca-key-protector.ts` and the firewall commands in `service/firewall.ts`. `cloudflared` becomes the first supervised child. The Hub starts it with the Hub, restarts it with backoff, health-checks it through its loopback metrics/readiness endpoint, and stops it with the Hub. **Proposed:** a Job Object makes sure `cloudflared` cannot outlive the Hub. Its state, restart count and last error appear on the jobs and diagnostics views, and its logs land in `logs/` without credentials.

The tunnel is mapped onto the **existing reverse-proxy mode**. **As built** (31E): `network proxy on --trusted <cidr> --public-origin <url>` binds the Hub to loopback and trusts forwarded headers from the configured peers, one hop (`apps/hub/src/config/hub-config.ts`). Proxy pins are registered with `tls proxy-pin add|activate|remove`. With the tunnel, the trusted hop is loopback (`cloudflared` on the same machine) and the public origin is `https://<domain>`. **Decided at 32-SS1 planning (PD-142, PD-143):** the tunnel is remotely managed, so ingress and `originRequest` are set in the Cloudflare dashboard (the wizard shows the exact values), and DUDE registers no proxy pin for Cloudflare's edge certificate: devices verify the tunnel domain against the public CA chain, and only the loopback hop is pinned. **Proposed:** `cloudflared` verifies the Hub's loopback certificate against the Hub's local CA rather than skipping origin verification.

The tunnel passes the **same public readiness gate** as any other exposure. **As built:** `evaluatePublicReadiness` (`apps/hub/src/diagnostics/readiness.ts`) applies the `public-firewall-rule` blocker whether or not proxy mode is on, but a tunnel needs no inbound port. **Proposed (32-SS1):** a tunnel-aware check set (tunnel connected and healthy, no inbound rule required) replaces `public-firewall-rule` and `inbound-bind` in tunnel mode and leaves every other blocker unchanged (decided, PD-143). The reachability echo still has to verify an off-LAN client through the public name.

**Disclosure (planned).** Setup states plainly that Cloudflare terminates TLS at its edge and can read the traffic, and that direct Public mode avoids this.

**Tunnel credentials (planned).** The credential is the connector token the owner pastes (PD-142). It is a Hub secret, is never logged and is given to `cloudflared` in its environment only. The Hub holds no Cloudflare API token and still stores no DNS-provider credential for anything else (PD-064). **As built:** the Hub has no general secret store. It protects each machine-bound secret separately with DPAPI LocalMachine and its own entropy: the CA key, the ACME account key and the scheduled-backup derived key (`tls/ca-key-protector.ts`, `backup/schedule-key.ts`). None of these is included in a backup. **Proposed (32-SS1):** a small Hub secrets module generalizes that pattern for the tunnel credential, the OIDC client secret, AI provider keys, backup destination credentials and the vault key wrap. Because that material stays out of backups, a restored Hub asks the owner to re-enter those credentials.

**Direct Public mode (planned, PD-120)** is the 31F mode, unchanged: built-in ACME, the `DUDE-DevTools Hub (Public)` firewall rule, an operator-configured router port-forward and the same gate ([31F](../architecture/SECURITY_ARCHITECTURE.md#as-built-in-phase-31f-internet-readiness)).

**Sign-in gating (planned, PD-122).** Everything on the domain requires an owner session, or a guest session from 32-SS6. The only unauthenticated paths are sign-in, recovery, static assets (including the cached offline shell), the token-only ingest path and public share links, plus the degraded-state page described below. **As built:** every Hub route declares a credential type, and on Hub web `hubSessionGuard` redirects an unauthenticated visitor to sign-in. **Proposed:** the server-side list of unauthenticated paths becomes explicit and is enforced by a spec that enumerates it, and blob downloads always require a session, a grant or a share token.

**Availability and the Hub-offline page (planned, PD-123).** The Hub stays on the owner's PC, and downtime is accepted. Desktop and Android keep working from their replicas, and the PWA keeps its read cache and capture queue. Where the "Hub offline" page can actually come from is limited:

- **Browsers that have loaded the site before.** The Hub web service worker can show the page. **As built:** the service worker caches public assets only and never caches `/api` (`ngsw-config.hub.json`), and Hub web already boots read-only for shared state when the Hub is unreachable (31E). **Proposed:** the offline page is a precached public asset used as the navigation fallback. Next to it, the SaveSphere read cache and capture queue keep working.
- **First-time visitors, cleared caches and other browsers.** When the Hub or the tunnel is down, the Hub cannot answer at all. Visitors get the tunnel provider's error page, or a connection error in direct Public mode. DUDE does not depend on Cloudflare being configurable to show an owner-supplied page; 32-SS1 does not rely on it (PD-144 serves the Hub-offline page from the service worker's precache).
- **The Hub is up but SaveSphere is degraded.** The Hub serves the page itself as an unauthenticated path.

A warm-standby DUDE device can receive backups and be promoted manually through the 31G transfer. Automatic failover, clustering and a hosted fallback stay out of scope ([Phase 96](../delivery/ROADMAP.md#phase-96), [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries)).

## Identity

**Planned (PD-121, amends [PD-027](../history/DECISION_LOG.md#phase-31c-implementation-decisions)):** Google OIDC becomes the primary owner sign-in.

**Proposed flow (32-SS1).** Sign-in uses the authorization code flow with PKCE (S256), `state` and `nonce`, and the owner's own OAuth client. The client secret is a Hub secret, and the redirect URI is a fixed path on `https://<domain>`. The ID token is checked against Google's published keys (cached; a fetch failure disables the button with an explanation, never weakens the check) for `iss`, `aud`, `exp`, `nonce` and `auth_time`.

**Binding.** **Planned:** an identity binds to the owner by `sub` only, never by email, and only after a round-trip that starts from an already signed-in session. **Proposed:** a `linked_identities` table in `dude-devtools.db` holds provider, `sub`, a display hint, the link time and the last-use time. Linking needs step-up, and the last linked account cannot be unlinked. A sign-in from any other Google account is refused and audited (planned). **Proposed:** that audit record holds the provider and the outcome but not the foreign account's address, and failed callbacks count toward the existing flood and IP-block thresholds (`apps/hub/src/security/ip-block.ts`). A successful sign-in issues the same owner cookie session that exists today, so the 31C credential classes and the setup-token bootstrap are unchanged.

**Step-up and fallback.** **As built:** step-up is a 5-minute password confirmation through `POST /auth/step-up`. **Decided at Milestone 842:** Google is never a step-up factor (the `max_age=0` proposal was not adopted); a session a Google sign-in creates starts NOT stepped up, so the owner confirms the password before any step-up-gated action. The Argon2id password and the recovery codes stay as the fallback. The Hub stays fully operable with Google unreachable or the OIDC client removed: sign-in then simply offers the password.

**Other principals.** Replicas authenticate as devices, and a device credential never grants owner rights. Owner-only actions on Android (vault unlock, purge) need an owner session there, which the Android app does not have today. **Decided at Milestone 860 (PD-177):** the phone mints a short-lived, memory-only, vault-scoped bearer by password re-entry, with its own throttle and lockout, authorizing vault routes only; purge stays desktop and web only. Guests (PD-139) arrive in 32-SS6 as a new principal kind with a grant table ([Sharing](#sharing)). Every new route stays contract-first: it declares its credential types, which now also include ingest tokens (32-SS3) and guest sessions and share tokens (32-SS6).

## Content model and storage

**Planned (PD-128):** every entry is an item with a stable ID, and types and properties are data. **Proposed tables in `savesphere.db` (32-SS2, with types, properties and views completed in 32-SS5; the 32-SS5 rows are decided in [PD-243 to PD-246](../delivery/PHASE32SS5_PLAN.md) and not built):**

| Table | Holds |
|---|---|
| `items` | UUIDv7 id, type, title, created and updated times and principal or device, source, trash time, vault flag, revision, schema version, pinned-field set (PD-134) |
| `item_types`, `property_defs` | **Decided in 32-SS5 (PD-243, PD-244):** `items.type` stays the closed base kind and gains `task`, `journal`, `flashcard`, `person` and `event` by one table rebuild (`savesphere.db` 0028, replica version 5, Android `MOBILE_SCHEMA_VERSION` 6). An owner-defined type is a row in `item_types` with base kind `note` and `items.type_id` pointing at it, so it never adds an enum value; a built-in type has a seeded row too (such as `builtin:task`). `property_defs` holds the typed properties of a type, in eight kinds (`text`, `number`, `checkbox`, `date`, `select`, `multi-select`, `url`, `relation`) plus the computed kinds below. Both are synced entities with codecs, and the vault never carries them (PD-264) |
| `item_properties` | **Decided in 32-SS5 (PD-244):** one row per (item, property) with typed value columns and a `merge3` base, validated on every write path; properties are not in the Yjs document, so a property edit never touches the body's size ceiling. A one-time, idempotent job promotes matching SS3 `source_meta` keys into properties and never deletes `source_meta`; relations create `links` rows of a new link kind `property`; values enter FTS as a `property` passage kind |
| Formulas and rollups | **Decided in 32-SS5 (PD-245):** computed property kinds evaluated by an in-house interpreter in `@dude-devtools/savesphere-formula` (no `eval`, `Function` or `import()`; 1,000 characters, depth 32, 10,000 steps, a 64 KiB result). A computed value is derived: never synced, never in the change feed, rebuilt on restore. *Amended by the 1001 spike, 2026-12-13:* replicas and the Android WebView evaluate at read time with one memo per page or scan, and the Hub evaluates at read time and materializes a derived column only for a deterministic computed property that a saved view filters or sorts on (never synced, rebuilt on restore); the Android device figure is owed |
| `links` | Source item and block, target item and optional block, link type, origin (`wikilink`, typed, capture, import, accepted suggestion) |
| `tags`, `item_tags`; `collections`, `memberships` | Tags; notebooks and collections holding items by reference, so one item can appear in several |
| `views`, `saved_searches` | **Decided in 32-SS5 (PD-246):** saved `list`, `table`, `board`, `calendar` and `gallery` view definitions stored as data (a source, filters, sorts, grouping, visible properties, a page size), compiled from one portable query model to SQL on the Hub and the replicas; saved searches and smart collections (a collection whose membership is a saved query, freezable into a normal collection) |
| `attachments`, `derived_artifacts` | Item to blob (name, media type, role `original` or `attachment`); derived output with provenance (see [Processing pipeline](#processing-pipeline)) |
| `doc_state`, `doc_updates`, `doc_snapshots`, `doc_projection` | Yjs persistence and the plain projection (below) |
| `item_revisions` | Metadata changes as reversible patches, each with an author (owner, device, import or "AI"). **Decided in 32-SS5 (PD-257):** an applied AI proposal is one undoable revision attributed to "AI" |
| `reminders`, `task_completions`, `card_state`, `card_reviews` | **Decided in 32-SS5 (PD-247 to PD-250; `savesphere.db` 0029):** reminders computed on every client from synced task and reminder rows; an append-only completion log for recurring tasks (one item, no generated instances); the append-only FSRS review log, which is the source of truth, with `card_state` derived by deterministic replay |
| `capture_receipts`, `import_sources` | Idempotency keys (PD-131); source-system ids mapped to items so a re-run never duplicates (PD-132) |
| `change_feed`, `applied_ops`, `tombstones` | SaveSphere's own revision sequence for replicas |

**Rich documents (planned, PD-129):** Tiptap and ProseMirror bound to Yjs. Every block carries a stable ID (PD-128). **Proposed:** the ID is assigned on creation, kept when a block is edited or moved, given anew to the second half of a split, and regenerated on paste when it would collide. A note body is one Y.Doc per item, reusing the 31J pattern ([as built](../architecture/DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31j-collaborative-documents-and-realtime-depth)):

- a compacted state plus an update tail;
- history snapshots;
- only the Hub seeds content;
- restore applied as a forward edit.

A materializer writes a plain **projection** (text per block for search, Markdown for the mirror and export, a static render for read caches, guests and share links).

This differs from 31J on purpose. 31J materializes the whole document into a sync record through `commitCanonical`, refuses updates that would push the record past 128 KiB, and keeps `@dude-devtools/collab-doc` to a closed list of three kinds. **Proposed:** SaveSphere documents are not squeezed through `SYNC_LIMITS`. The Y.Doc is the source of truth for a document body, the projection lives in the content store and not as a sync record, and three channels carry the data: item metadata uses record-style operations (each within a per-record cap), document bodies use Yjs updates, and attachments use the blob channel. A per-document size ceiling is set by measurement ([targets](#performance-and-limits-targets)); 32-SS4 measures it for ink and canvas documents at Milestones 963 and 966.

**Document kinds (as built in 32-SS4, PD-218; from Milestone 967).** *Amended by PD-218 (Phase 32-SS4), 2026-12-10:* "one Y.Doc per item" holds for note bodies only. Documents get their own identity: the `docs` tables (and both replicas' tables) gain a `doc_id` and a closed `kind`, `note-body`, `canvas` or `pdf-annotations`. Existing rows become `note-body` with a deterministic `doc_id` derived from the item, and the item-keyed routes stay as aliases. A `pdf_annotation_layers` table maps (item, attachment, source SHA-256) to a `doc_id`. `canvas` joins the closed item-type enum in the same table rebuild (`savesphere.db` 0026 and 0027, desktop replica version 3, Android `MOBILE_SCHEMA_VERSION` 4; as built, the derived passages of PD-232 added desktop replica version 4 and Android schema version 5).

**Ink (as built in 32-SS4, PD-219 to PD-224; from Milestone 968).** *Amended by PD-219 and PD-221 (Phase 32-SS4), 2026-12-10:* the 32-SS4 decisions replace the earlier proposal and PD-129's "view-only elsewhere".

- **Model.** Ink is vector stroke data with pressure and tilt. A stroke has a stable stroke ID, a tool (`pen`, `highlighter`), a brush family and size, a color, an optional affine transform and a point stream (position, pressure, tilt, orientation, time offset). The point stream is one `Uint8Array` per stroke. *Amended by the Milestone 963 spike, 2026-12-10:* it is quantized to 1/32 of a unit (pressure, tilt and orientation to 8 bits), delta-of-delta predicted and Golomb-Rice bit-packed in columns (2.89 bytes per point, not the 5.7 to 6.5 of varint), versioned in the codec's first byte, and each stroke is a nested `Y.Map` entry holding the blob, the colour and the transform.
- **Where strokes live.** In a `Y.Map` keyed by stroke ID, one per ink container: an ink block, an image's ink overlay, a PDF page of an annotation layer, or a canvas. In a note the map is named `ink:<blockId>` and sits in the same Y.Doc but outside the `Y.XmlFragment`, so text edits never touch stroke data. Handwriting and typed blocks share one note through the `inkBlock` node, which spans the page width and grows downward (PD-223).
- **Merge.** Concurrent additions are both kept. Erasing a whole stroke deletes its key. A partial erase deletes the key and adds the surviving pieces as new strokes with new IDs. A lasso move or resize writes the stroke's transform and never its points, so a move and an erase of the same stroke resolve by key: **delete wins** and the move is a no-op. A recolor or resize of a deleted stroke is a no-op. A concurrent "delete block" and "add stroke" resolves to the block deleted, and the orphaned map is collected by the materializer.
- **Color.** The default pen color is `auto`, rendered as the theme's foreground on every theme, contrast mode and palette. Explicit colors are content data and render as stored, as before; the picker warns when a chosen color has low contrast on the current theme.
- **One engine.** `@dude-devtools/savesphere-ink` (framework-free) holds the model, codec, `Y.Map` store, brushes, hit testing for the erasers and lasso, shape fitting and the SVG and PNG renderers; every surface uses it for dry strokes. *Amended by the Milestone 963 spike, 2026-12-10:* the renderer is a TypeScript port of the `androidx.ink` stock brushes on every surface (it matched Android renders within the visual-diff bar, with an ink-mass difference of 0.09 to 0.67 %); the open-source C++ stroke core compiled to WASM is kept only as a CI test oracle.
- **Surfaces.** Ink is written on any pen-capable surface: the Android app (an `androidx.ink` wet layer in a local Kotlin module laid over the WebView editor, which converts each finished stroke to the portable form at the native boundary and hands it over the bridge, PD-222), the Windows desktop app and Hub web in a browser (Pointer Events, a `desynchronized` canvas, coalesced and predicted events). Without a pen, ink is view-only unless the per-device "Draw with finger or mouse" toggle is on.
- **Recognition is document content.** Each ink container keeps a recognition record (lines with stroke-ID spans, engine and version, language, a hash of the stroke set it covers) in the same Y.Doc, written by the device that has a local engine (ML Kit Digital Ink on Android, the `recognizeInk` method of the desktop helper on Windows) or, after 10 minutes, by the Hub as a Hub-origin update. It syncs and merges like the strokes, and every replica derives its `ink` passages offline (PD-224).

**PDF annotation (as built in 32-SS4, PD-225 to PD-227; from Milestone 976).** *Amended by PD-226 (Phase 32-SS4), 2026-12-10.* Annotations are a separate layer keyed to the original blob's SHA-256, and the original is never modified, as proposed. The layer is a `pdf-annotations` document (above) with one per-page `Y.Map` of annotations keyed by ID, which merge the way strokes do. The annotation types are text markup (highlight, underline, strike-out, anchored by page index, quads in PDF user space and the quoted text), comments (a sticky note with a `Y.Text` body), text boxes, and ink with the eraser and lasso; each page is an ink container in page space. A different PDF is a different layer, and no annotations transfer between different bytes. The viewer is `pdfjs-dist` on every client (Android in a second locked WebView bundle). **"Export annotated copy" (PD-227)** is a Hub worker job that writes real PDF annotation objects with appearance streams as an incremental update, or burns them into the page content with the **Flatten** option, and creates a new `file` item linked to the source ("<title> (annotated)", app-created, so outside the inbox). The proposal that it "writes a new blob and a new attachment" is replaced: it is a new item. The export library is `@cantoo/pdf-lib` 2.11.1 (chosen at Milestone 965; pdf.js `saveDocument` writes only 3 of the 6 types). **As built:** the viewer and the annotation tools are on Hub web and the Android PDF bundle; the desktop app views a PDF without annotating (a `pdf-annotations` document is not reachable through the replica), and "Export annotated copy" is a Hub web button backed by the Hub job `pdf.export-annotated` (`POST .../attachments/:attachmentId/export-annotated`). Opening the layer is one get-or-create route per attachment.

**Canvas (as built in 32-SS4, PD-233 and PD-234; from Milestone 990).** *Amended by PD-233 (Phase 32-SS4), 2026-12-10:* the engine is our own, `@dude-devtools/savesphere-canvas`, on the ink engine and Yjs; tldraw (a paid production licence) and Excalidraw (a separate ink stack, a React runtime, a Yjs adapter and custom embeds for cards) were rejected, and the Milestone 966 spike gates the choice with numbers. A `canvas` document is a `Y.Map` of elements keyed by ID, each with a type, a transform, a fractional z-index, a style, data and an optional frame parent. The types are `ink`, `text` (a `Y.XmlFragment` per element), `shape`, `connector` (bound to two elements), `image` (an attachment by SHA-256 with an optional ink overlay), `card` and `frame`. Elements merge by key and a delete wins over a move. Ink and shapes are drawn to a tiled 2D canvas culled through `rbush`; text and cards are positioned DOM layers. **Live item cards (PD-234)** reference an item by ID and never copy it: they show the current title, a type icon, up to three tags and the first lines or a thumbnail, update when the item syncs, open the item on tap, create a backlink in the links table, and show a tombstone after a delete. A vault item shows only "Vault item" until the vault is unlocked, and never a preview on Hub web without step-up. **As built:** the engine drags selected elements on a transient layer (a store write per frame failed the benchmark), holds remote updates to a text element while it composes, and caps a canvas at 10,000 elements (the Hub accepts a merge past it and reports it); the Hub derives the card links and backlinks from the merged document (`links` rows with `from_block_id` `canvas-card`, no new link kind) and never trusts a client's; a canvas is created on Hub web and opened and edited offline on desktop (the renderer RPC takes the document id `canvas:<itemId>`) and Android, where it is a second, lazily loaded WebView bundle rather than a mode of the note bundle, with the native `androidx.ink` wet layer mapped into canvas space under a pen-down viewport rule (a stroke uses the viewport captured at pen down, and a gesture that moves the camera cancels it). An unmarked card whose item moved into the vault reads "Item deleted", because the ordinary routes never reveal a vault id; only a card marked as a vault card reads "Vault item".

**History (planned, PD-130).**

- Versions are kept for 90 days, then thin to one per day and then one per month. **Decided at Milestone 860 (PD-165):** all idle snapshots for 90 days, one per day up to one year, then one per month, adjustable by the owner within floors.
- Originals are never thinned or replaced.
- Trash holds deleted items for 30 days. Permanent purge is previewed and needs step-up.
- Restoring a version applies it as a forward edit.

**Proposed:** a version is a Y.Doc snapshot taken when the document goes idle, as in 31J, or a metadata revision. AI-authored changes are separate versions so they can be undone. A daily thinning job keeps the newest version per bucket and never touches blobs with role `original`. Purge follows the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract) with the server-side ConfirmationStore and a confirmation-boundary spec. It removes the item, its history and its derived artifacts, and leaves blobs to garbage collection.

## Sync and offline

**Planned (PD-126):** desktop and Android each keep a full replica: metadata, documents, and attachments within a configurable budget, with the rest fetched on demand. Edits go into a durable outbox and merge through Yjs. The web PWA gets a capture queue plus a read cache of recent and pinned items, and editing on the web needs the Hub. Captures never fail just because the device is offline.

**Why SaveSphere does not use the workbench record tables (proposed, 32-SS2).** `SYNC_LIMITS`, `OUTBOX_MAX_ROWS` (10,000) and Android's 10,000-row ceiling per context are sized for workbench state, not for a knowledge base of tens of thousands of items. SaveSphere therefore gets its own tables, feed and endpoints. It keeps every rule of the [Sync Protocol Minimum Acceptance Contract](../architecture/DATA_SYNC_ARCHITECTURE.md#sync-protocol-minimum-acceptance-contract): outbox writes atomic with the local change, unique operation IDs, Hub-assigned revisions and cursors, tombstones and retention, quarantine instead of silent loss, and backpressure instead of dropped edits.

| Data | Channel (proposed) |
|---|---|
| Item metadata, types, links, tags, memberships, views | Outbox operations with `basedOnRevision`, a SaveSphere change feed, per-field `merge3` rules |
| Document bodies (rich text, ink, canvas, PDF layers) | Yjs updates: live over a collaboration socket; **as decided at Milestone 860 (PD-158) state-vector catch-up applies only on the live socket**: the Hub numbers every update, and the Agent and Android native code push and pull by HTTP batch (`afterSeq`) with Hub-supplied snapshots to rebase logs |
| Originals and attachments | Blob channel: resumable chunked upload, content-addressed ranged download, dedupe by hash |

**Desktop replica.** It lives in the Device Agent's store and arrives through a new numbered device-store migration (0006 or later), with blobs in a folder beside the store. **As built:** the Agent writes a `VACUUM INTO` copy before each store upgrade and keeps the last three. With a large replica that multiplies disk use, so the replica is **a second Agent-owned database, `savesphere-replica.db`, with its own migration sequence** (decided at Milestone 860, PD-169), not tables in `dude-devtools-device.db`. **As built:** in 31J the Y.Doc and editor live in the renderer, and the Agent depends on neither Yjs nor `@dude-devtools/collab-doc`. **Decided (PD-169):** the Agent keeps opaque Yjs updates in the replica, the renderer applies them, and compaction uses the Hub's snapshots, so the Agent stays Yjs-free. **Derived data (passages and links) is supplied by the writer of each update** (PD-158), so no replica needs a headless Y.Doc.

**Android replica.** It uses app-private `expo-sqlite` with a new structural migration, blobs in app-private files, and the existing backup exclusions. **As built:** `@dude-devtools/collab-doc` is forbidden in `apps/mobile` (`docs/architecture/PORTABLE_CORE.md`), and the app has no DOM. Android Yjs (PD-126) therefore needs a SaveSphere document package that is allowed on mobile, and an editor host for Tiptap; a WebView editor bridged to the native app is the obvious candidate. **Decided at Milestone 860 (PD-157, PD-173):** a new `savesphere-doc` package (not allowed on Android) and a bundled, offline WebView hosting Tiptap and Yjs over a message bridge, so Yjs never runs in Hermes.

**Attachment budget (planned).** **Proposed:** least-recently-used eviction of attachments that are not pinned. Metadata and documents are never evicted, and the budget is a `device`-scoped setting.

**PWA.** **As built** (31E): Hub web has no offline outbox, writes are online-only, and sign-out wipes every IndexedDB database. **As built** (32-SS2, Milestone 875): the read cache of PD-172, an amendment of PD-053 for SaveSphere only. It is opt-in per browser (setting `__device__:saveSphereReadCache`, off by default), IndexedDB only (`dude-devtools:v1:savesphere-cache`, never the service-worker cache), holds list rows, collections and tags (no passages, documents, attachments or vault), expires rows 14 days after the Hub last confirmed them, keeps at most 500 rows, and is wiped at sign-out, device reset, any 401 and when turned off. While the Hub is unreachable it serves a read-only list under an "Offline: showing cached copy" banner and search becomes a title and tag filter. **Decided (PD-187, Milestone 889; built from Milestone 900):** a capture queue in its own encrypted IndexedDB (`dude-devtools:v1:savesphere-capture`) on the Hub build only, with one idempotency key per capture; sign-out warns when captures are still unsent (Upload now, Export as a file, Discard and sign out) before it wipes them, a 401 keeps the queue for the same owner, and the read cache is wiped like everything else.

**Consent (planned).** A new **"SaveSphere" sync category** (named at Milestone 860, PD-171), off until enabled, with the first-sync preview and a budget prompt before any download; the vault is never in it. The 31D rules still apply: enrollment, the first-sync preview with Merge, Use Hub or Keep local, and per-category consent on devices, with the web-access toggle on Hub web. Collaboration consent follows PD-103.

**Conflicts (proposed).** Document bodies merge through Yjs without markers. Ink, annotation layers and canvases merge additively, and a delete wins over a move or a recolor (PD-219, PD-226, PD-233). Metadata merges by field rules, and anything that cannot merge produces a conflict copy: a new item linked to the original and flagged in the inbox. Nothing is ever lost silently. An edit to an item deleted elsewhere restores the item to the trash with the edit applied and flags it.

## Processing pipeline

**Proposed (the 32-SS3 part is built, Milestone 917; the OCR and handwriting steps are decided in 32-SS4, PD-229 and PD-230, built from Milestone 983; AI processors in 32-SS5).** *As built in 32-SS3 (PD-198):* the 32-SS3 part is magic-byte detection (`processing/detect-type.ts`) and text extraction through the worker pool (`capture.extract-text`; `pdfjs-dist` for PDF text layers, only for file-item originals, which 32-SS4 widens to note attachments (PD-230); pages without a text layer are badged "awaiting text recognition"), with derived artifacts whose passages enter full-text search. *Decided for 32-SS3 (PD-198, Milestone 889):* the 32-SS3 part is magic-byte type detection and text extraction for PDF text layers, readable HTML, email, Markdown, plain text and code, with derived artifacts whose passages enter full-text search. OCR and handwriting recognition move to 32-SS4, transcription and embeddings to 32-SS5, and DOCX, EPUB and thumbnails wait for a dated need. Each content type has an ordered list of processors, registered as data:

1. Detect the type from content (magic bytes), never from the extension.
2. Extract text and metadata (PDF, DOCX, EPUB, HTML, email, Markdown, code).
3. Run OCR on images, scanned pages and PDF pages without a text layer, rendered at 300 DPI. *Decided in 32-SS4 (PD-229, PD-230; amended by the Milestone 964 spike, 2026-12-10):* the engine is `tesseract.js-core` (WASM, English) on every Hub host, never for vault items, and note attachments are covered as well as file-item originals.
4. Recognize handwriting for search. *Decided in 32-SS4 (PD-224, PD-229, PD-231):* handwriting in SaveSphere ink is recognized when it is written, and the result is stored in the document (see [Ink](#content-model-and-storage)), so it is not a Hub artifact; the Hub recognizes ink only as a fallback, writing its result into the document. This step proper covers Samsung Notes PDF pages (PD-132, PD-231): recovered vector strokes go to the Windows ink recognizer, and a page that cannot be recovered goes to step 3.
5. Transcribe audio and video. *Decided in 32-SS5 (PD-256):* a local whisper.cpp sidecar, covered under the 32-SS5 paragraph below.
6. Make thumbnails and previews (to `cache/`).
7. Compute embeddings per block or passage. *Decided in 32-SS5 (PD-255).*
8. Classify and organize ([PD-134](../delivery/PHASE32SS_PLAN.md); *decided in 32-SS5, PD-257*).

Each processor's output is a derived artifact (stored text, or a blob next to the original) with provenance:

- processor ID and version;
- engine or model ID;
- a hash of the parameters;
- the source SHA-256;
- the creation time.

A job is idempotent on (source hash, processor, version). A new processor version or a model change queues low-priority re-index jobs, and embeddings record model and dimension so two models can coexist during a re-index.

Captured HTML is sanitized before it is stored or rendered. Vault content is excluded from every processor that indexes or reaches AI (PD-138). Untrusted parsers run in the [worker pool](#hub-provisioning-and-storage). With no AI provider configured, the non-AI processors still run and the AI ones show "not configured" (PD-135).

**Recognition framework (as built in 32-SS4, PD-229, PD-230; from Milestone 983).** `apps/hub/src/savesphere/recognition/` holds processors with stable IDs and versions, an engine selector, per-page and per-region confidence, and the derived-artifact provenance above. A new engine or version re-runs only through an owner-triggered "Re-run recognition" action, never automatically over the whole library. OCR is Tesseract on every host, in the worker pool (a 512 MB class with a WebAssembly page cap and a pixel cap; built at Milestone 985: `tesseract.js-core` `simd-lstm` and the `tessdata_fast` English model are inside the Hub bundle, an OCR child reads at most 10 images of at most 25 megapixels and is recycled, and the header and dimension check runs in the Hub first). The Windows ink recognizer lives in a Hub-shipped native helper, `dude-recognizer.exe`, spawned per job like the worker processes (allowlisted environment with `CommonProgramFiles` restored, scratch directory, wall-clock kill, one ink API per process, image-size limits after the header and dimension checks); on a Linux or Docker Hub, ink is rendered to PNG and read by Tesseract. A successful recognition removes the item's "awaiting text recognition" marker; a one-time backfill walks the existing markers, and a standing `savesphere-recognition-sweep` job re-enqueues lost extraction and recognition jobs. Language is English only.

**The 32-SS5 pipeline (decided in [PD-254 to PD-256](../delivery/PHASE32SS5_PLAN.md); nothing built).** The queue gains the kinds `ai.embed`, `ai.transcribe`, `ai.organize`, `ai.summarize`, `ai.recognize-cloud` and an optional `ai.resurface-rank`, each idempotent on (item or block, content hash, processor version), cancellable, resumable and under a per-kind concurrency limit; the SS3 and SS4 queues are reused, and the backfill and sweep jobs of PD-229 extend to the new kinds. A processor version change re-queues derived data lazily and never drops the previous artifact until its replacement exists. The derived-artifact kinds gain `embedding`, `transcript`, `summary`, `proposal` and `thread`; derived artifacts are rebuildable and never synced to replicas, except `transcript` and `summary` text, which become `derived` passages in the change feed like the 32-SS4 recognition passages. A write enqueues `ai.embed` after a 60-second debounce, nothing runs for a task the owner has not enabled, and AI work yields to sync and capture. Transcription (PD-256) is a whisper.cpp sidecar (MIT, an English model chosen per host: `base.en-q5_1` in Docker, `base.en` on the Windows service and `small.en` only as an opt-in on a native Hub; amended by the 1003 spike, 2026-12-13), a native helper like `dude-recognizer` run by the worker pool as a child process with the same sandbox, memory cap and cancellation; the model is downloaded on opt-in and hash-pinned. It covers audio files and the audio tracks of containers the sidecar reads natively, with no bundled `ffmpeg`; the native list is WAV, AIFF, FLAC, MP3 and Ogg Vorbis, and everything else, including M4A, MP4, WebM and Ogg Opus, is marked "needs audio extraction" (amended by the 1003 spike, 2026-12-13; a Windows Media Foundation extraction is an option that needs its own dated PD-140 entry). The output is a `transcript` derived artifact of timestamped segments with no speaker labels, searchable on the Hub and the replicas, at most 4 hours or 200 MB, whichever is smaller, one at a time per Hub, in 5-minute chunks committed one by one so a cancelled job resumes (amended by the 1003 spike, 2026-12-13). Embedding (PD-255) runs one block at a time in a 384 MB child of the worker pool (amended by the 1002 spike, 2026-12-13). The OCR and handwriting engines are local (32-SS4); the cloud recognition adapter is decided as the PD-229 slot filled through the provider interface and broker below (PD-252, PD-253).

## Search and AI

**Full-text (planned, PD-136; proposed shape, 32-SS2).** One FTS5 table over passages: item ID, block ID, field kind and text. *As built in 32-SS3,* derived passages (extracted text) use the kind `snapshot` (`processing/derived-passages.ts`); *decided in 32-SS4 (PD-232, built from Milestone 976)* the closed kinds gain `ink` (recognized handwriting, anchored to a block ID or a canvas element ID), `ocr` (from a derived artifact, anchored to a page or image) and `annotation` (comments, text boxes and annotation ink, anchored to a page), in the same FTS5 table with the kind in the passage row. Transcript text arrives with 32-SS5 as a `transcript` passage kind with a start time, so a result jumps to the moment in the player (PD-256). A result says where it was found ("in handwriting", "in a scan, page 4", "in an annotation") and jumps to that place. The replica feed carries derived passages (text only, bounded per item, never for vault items), so the desktop and Android `passages_fts` find OCR text offline; `ink` passages are derived locally from the in-document recognition records. A `unicode61` word index serves ranked queries and phrases, and an optional trigram index serves substring and code search. Hits are block-level, with `snippet()` highlights. Filters on type, tag, date and property join in SQL, and saved searches are views. The vault is never indexed.

**Vector and hybrid (decided in 32-SS5, [PD-255](../delivery/PHASE32SS5_PLAN.md); nothing built).** Embeddings are stored per block (one vector per passage, long blocks chunked) in a `sqlite-vec` `vec0` table in a separate Hub-only `data/vectors.db` (never in `savesphere.db`; amended by the 1002 spike, 2026-12-13), keyed by model ID so two models never mix. The default model is local: a small English embedding model (bge-small-en-v1.5, 384 dimensions, its int8 ONNX file) run on the Hub through `onnxruntime-node` inside the worker pool, so semantic search works with no provider and no cloud; the file is downloaded on opt-in and hash-pinned, and a cloud embedding slot can replace it. Storage is int8 with one fixed global scale (float32 stays an owner setting), and the Hub Docker image moves from `node:24-alpine` to a glibc base (`node:24-slim`) at Milestone 1028 because the native runtime and the pinned `sqlite-vec` library do not load on Alpine (amended by the 1002 spike, 2026-12-13; the model's licence record and the telemetry check are owed). Vectors are **derived**: excluded from replicas, sync and export, rebuilt by the backfill, and never in `savesphere.db`, a backup, an export or a support copy, so there is nothing for the scrub to drop; a drift check compares `vectors.db` with the passage table by an application query. Hub search is **reciprocal rank fusion** of BM25 (`items_fts`, `doc_blocks_fts` and the derived passages) and vector k-nearest-neighbour lists, with a bounded link-traversal boost for results linked from a top hit (PD-136). Without vectors (no model yet, the backfill running, or a replica) it degrades to FTS and says so in the result header. **Hybrid and semantic search are Hub-only**; the Agent replica and Android keep FTS. The budgets are in [Performance and limits targets](#performance-and-limits-targets).

**Provider interface (decided in 32-SS5, PD-252 and PD-253; proposed shape in the sketch).** `@dude-devtools/savesphere-ai` defines provider **slots**: `chat`, `embeddings`, `vision`, `handwriting` and `transcription`. A provider declares the slots it implements, its egress class (`local` or `cloud`), its models and context limits, and its price table. The two adapters are a local OpenAI-compatible endpoint (Ollama, LM Studio) and Anthropic cloud with an owner-supplied key; both use `fetch` and a small request layer, not a vendor SDK, and a third adapter is out of scope.

```ts
interface AiProvider {
  readonly id: string;
  chat?(req: ChatRequest, ctx: AiTaskContext): Promise<ChatResult>;
  embed?(passages: readonly string[], ctx: AiTaskContext): Promise<EmbeddingBatch>;
  vision?(image: BlobRef, ctx: AiTaskContext): Promise<OcrResult>;
  handwriting?(strokes: StrokeSetRef, ctx: AiTaskContext): Promise<RecognitionResult>;
  transcribe?(media: BlobRef, ctx: AiTaskContext): Promise<TranscriptResult>;
}
```

Every call goes through a Hub-side broker, the only path to a provider, that does the following (decided in 32-SS5, PD-252; this supersedes the earlier "unless the owner allowed that item" wording for the vault):

- checks the per-task enablement (the owner turns each task on, with its own provider choice);
- refuses vault content always (PD-264), and honors the per-item "never send to cloud" flag of PD-229 for cloud providers;
- writes a disclosure record: task, provider, model, byte and token counts and the number of items, never the content;
- meters usage into a ledger and applies the monthly spend cap for cloud providers, whose **default is zero**, so no cloud call is possible until the owner sets a cap; it refuses the call, not the job, when the cap would be exceeded;
- applies timeouts, per-provider concurrency limits and a circuit breaker that pauses a failing provider;
- reads provider keys as Hub secrets, which never reach the browser, a replica, a log, an audit event or an error message.

The local adapter refuses any base URL that is not loopback or a private LAN address unless the owner confirms a named host (a two-step confirmation), resolving and pinning the address at connect time (the link-fetch rules of PD-131); the cloud adapter's egress allowlist gains exactly the provider hostname. AI settings are `environment`-scoped Hub settings, never synced to a device. SaveSphere works fully without any provider: every AI feature is absent or shows "no provider", and nothing fails. **Decided in 32-SS4 (PD-229):** the interface for `vision` and `handwriting` and its settings are built in 32-SS4 with the cloud provider set to `none` and no adapter; it already holds the hooks the 32-SS5 adapters use (a per-item "never send to cloud" flag, the vault always excluded, a monthly page cap and the disclosure text). Local engines do the OCR and handwriting recognition; **32-SS5 fills the cloud recognition slot** through the broker (PD-252, PD-253; Milestone 1031).

**Confidence-gated organization (decided in 32-SS5, [PD-257](../delivery/PHASE32SS5_PLAN.md); planned in PD-134).** For a capture, or on request, `ai.organize` produces a **proposal** (title, type, tags, destination notebook, related links and, for typed items, property values, each with a 0-to-1 confidence and a one-line reason) and never body edits. A proposal is applied only by the **apply layer**, a pure function with an allowlist (`title`, `type_id`, `tags`, `notebook`, `links` and `properties` of the item's type) that cannot delete, merge or rewrite body text or touch pinned fields, by construction and not by prompting; the suites fuzz it with hostile proposals. An applied proposal is one undoable revision attributed to "AI". **The default is suggest first:** proposals land in the inbox as suggestions, and auto-apply is opt-in per field kind behind an owner threshold (default 0.85, range 0.5 to 0.99), only for items still in the inbox state. Owner choices pin a field and AI never overwrites a pin. Near-duplicates are a suggestion with a diff and the existing merge-by-hand flow; the AI never merges. Item content reaches the model as delimited data in a fixed template with a schema-validated JSON response, and an invalid response is dropped, not repaired by a second prompt. The vault is never organized, and an item with "never send to cloud" is organized only by a local provider.

**Copilot (decided in 32-SS5, [PD-258](../delivery/PHASE32SS5_PLAN.md); planned in PD-136).** An Ask panel runs hybrid retrieval over everything except the vault within the owner's scope filters, and at most 20 passages (a 24,000-token budget) become the model's context as delimited data, each with an opaque numeric handle. Answers cite items and blocks. The Hub maps each cited handle back to the retrieved passage, drops any citation that does not map and verifies each cited claim span against its passage; a claim that fails is shown flagged "unsupported", and an answer with no valid citation is labeled as general knowledge. The Copilot has no tool that writes, fetches, sends or opens the vault. Output renders as sanitized text and a closed Markdown subset, with no HTML, no remote resources and links only to SaveSphere items by ID, which closes an exfiltration path through image URLs. Saved conversations are `thread` derived artifacts, Hub-only, never synced and deletable by the owner. Summaries are stored `summary` derived artifacts with provenance and a "Stale" marker, never written into the body.

**Relationship to the desktop LLM bridge.** **As built:** `apps/desktop/llm-bridge.ts` is a sender-checked `dude:llm:chat` IPC call in Electron main to an OpenAI-compatible endpoint. Its base URL and model come from the device-scoped `ai-provider` document, its key is `ai.llmApiKey` in `safeStorage`, and it is non-streaming with a 120-second timeout. It stays as it is for developer tools and does not share configuration with the Hub provider. [Phase 36](../delivery/ROADMAP.md#phase-36) may choose to reuse the Hub interface; nothing here decides that.

## Markdown mirror and external editors

**Planned (PD-133).** A desktop can mirror SaveSphere into a folder the owner chooses, as Markdown files with front matter plus the original attachments, synced both ways. External edits come back as new versions, and conflicts produce conflict copies. Mirror writes are filesystem mutations under a standing authorization the owner grants per folder, under the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract), and the mirror never deletes outside its folder. It is desktop-only: Windows now, Linux after [Phase 39](../delivery/ROADMAP.md#phase-39) (PD-127). The mirror is built (Milestones 919 to 922): the standing grant, the outgoing writer, the incoming watcher and merge, conflict files and deletes to the trash and the Recycle Bin, with a Windows run with real editors and cloud-sync folders still owed ([SS3 acceptance](../delivery/PHASE32SS3_ACCEPTANCE.md), L5). As built, a user rename or folder move is undone by the next outgoing push, bookmark URLs are not in the mirror payloads, file items are not mirrored yet, and table alignment, image titles and soft breaks are lost in Markdown.

**Mapping (proposed).**

- One file per item, named from its sanitized title plus a short ID suffix.
- Front matter holds `savesphere_id`, type, tags, properties, notebooks and timestamps.
- Notebooks are folders. An item in several notebooks lives in its primary notebook's folder and lists the others in its front matter.
- Attachments go in an `_attachments/` folder and are linked relatively.
- Ink, canvases and PDF layers appear as read-only rendered files; edits to those files are not imported. **Decided in 32-SS4 (PD-223, PD-233):** an ink block exports as `![ink](<item>.ink/<blockId>.svg)` plus the SVG, an image as `![alt](<attachment path>)` with its ink overlay flattened into a sibling SVG, and a canvas as a read-only `<title>.canvas.svg` plus a JSON sidecar; all are rendered by the ink engine. Edits to the SVG files are ignored and logged, and `applyMarkdownEdit` and `mergeText3` treat `inkBlock` and `image` lines as opaque blocks keyed by their ` ^id`.

**Two-way sync (proposed).** Outgoing writes are atomic (a temporary file, then a rename). Incoming changes are three-way merged against the last mirrored text (`mergeText3`) and applied to the Y.Doc as a forward edit, which creates a new version. Echo suppression records the hash of each written file and ignores events whose content matches it. When both sides changed and cannot be mapped, the mirror writes `<name> (conflict <device> <time>).md` and never overwrites. A new file becomes a new item. A deleted file moves the item to the trash. An item deleted in SaveSphere moves its file to the Windows Recycle Bin, as the Phase 29 trash operations already do, never a hard delete. Granting a folder is a previewed two-step action with consequence class `filesystem-write`, a confirmation-boundary spec and a journal, and it is revocable.

**Where it runs.** **As built:** Phase 29 watching is `apps/desktop/fs-watch-service.ts` in Electron main. It runs while DUDE runs (window open or in the tray), has no launch-on-login service, and builds on remembered-root grants (`fs-grants.ts`, `resolveInRoot`) and journaled mutation (`fs-mutation.ts`) ([Phase 29](../history/DELIVERY_HISTORY.md#phase-29)). The Device Agent does no file watching and performs no file operations for anyone. **Decided (PD-194, PD-195; Milestone 889):** the mirror engine and watched folders run in Electron main, reuse those pieces and read and write SaveSphere through the replica, so they work offline. Running them inside the Agent, so they work with the desktop closed, would widen the Agent's role and was not chosen; watched folders instead get a journal and a catch-up scan on every start, and the desktop's start-at-login setting is offered when the first folder is added.

**External editors (built, Milestone 921; decided PD-196).** On the Windows desktop, Open in external editor writes a Markdown copy to a DUDE-owned temporary folder, opens it in the default application and watches it; each save comes back as a new version through the mirror's merge path, and the copy is removed when the item is closed or after 24 hours idle. The Android `ACTION_EDIT` round-trip moved out of 32-SS3 by a dated PD-140 entry (Android has no FileProvider path today).

## Notifications and reminders

**Planned (PD-137), decided in 32-SS5 ([PD-248, PD-259, PD-260](../delivery/PHASE32SS5_PLAN.md); nothing built).** Due reminders, resurfaced items and digests reach the owner through a SaveSphere panel on DUDE Home and the bell, Android local notifications, a daily or weekly email digest, and Windows toasts through the 31J path. **There is no push service:** no FCM, no third-party relay, nothing in transit to a notification vendor. Every payload (toast, Android notification, email) is content-free: no item title, text or property, only a count and a deep link by ID that the app resolves after unlock; showing titles is not built in 32-SS5. The vault never produces a reminder.

**Decided (32-SS5), replacing the earlier proposals:**

- **Reminders are computed data on every client** from the synced task and `reminders` rows (kinds `due`, `before` and `custom`; states `pending`, `fired`, `snoozed` and `dismissed`), so delivery needs no Hub round trip. A recurring task is one item: completing it computes the next occurrence (an in-house RFC 5545 subset in `@dude-devtools/savesphere`), never pre-generated. A reminder fired on one replica is marked fired everywhere on the next sync and may fire twice until then. Reminder instants are absolute UTC, and a client reschedules local-time reminders when the time or time zone changes (amended by the 1004 spike, 2026-12-13). The Hub's `notify.reminder-sweep` and `notify.email-digest` queue kinds serve the digest and sweep.
- **Resurfacing is deterministic first.** A rule engine (not-opened-for-N-days, "On this day", links from today's journal or open tasks, due reminders, due flashcards) fills the Resurfaced panel and the Review list, runs on every client from replicated data, and has owner toggles, daily caps and dismiss, snooze and "never resurface this". A model only re-ranks the candidates through the optional `ai.resurface-rank` (Hub-only); with no provider the order is the rules' order.
- **Delivery adapters.**
  - The bell and the Home panel (every client).
  - Windows toasts. **As built:** Agent to Electron main to `hub-notification-toasts.ts`, opt-in per kind and working while the window is in the tray. The Agent computes due reminders from the replica; with the Agent not running, nothing fires and the bell shows it on next start.
  - Android local alarms scheduled on the device from synced `reminders` data when the app syncs or starts (PD-096 foreground-only sync stands; nothing syncs in the background). *Amended by the 1004 spike, 2026-12-13 (API 35 and 36 emulators only):* the **inexact** `setAndAllowWhileIdle` alarm is the default tier (about 45 s late for a 60 s delay, which the settings text states), the **exact** alarm is an owner opt-in that needs `SCHEDULE_EXACT_ALARM` (denied by default; `USE_EXACT_ALARM` is never declared), and a boot receiver on `BOOT_COMPLETED` only (not `LOCKED_BOOT_COMPLETED`) re-reads local data and reschedules with no network I/O. The permission delta is `POST_NOTIFICATIONS` plus `SCHEDULE_EXACT_ALARM` only if the exact opt-in ships, and it is confirmed at Milestone 1040; a physical device pass is owed.
  - The email digest: a daily or weekly digest (default off) sent by the Hub through the owner's connected Gmail or Microsoft 365 account with a new send scope (`gmail.send`, `Mail.Send`) and an explicit re-consent. IMAP-only connections cannot send. The template is fixed (counts and one link to the Hub, no titles or excerpts), the sender and recipient are the owner's own account, headers are built from constants, and each send writes an audit event with the count and the account, never content.
- **Producers.** Reminder, resurfacing and digest kinds are added deliberately to the closed producer and kind lists. The 31J title and body limits and the no-record-content rule ([31J security](../architecture/SECURITY_ARCHITECTURE.md#as-built-in-phase-31j-collaboration-notifications-and-presence)) apply unchanged.

## Vault

**Planned (PD-138).**

- **Contents.** Sensitive notes and files, plus structured credentials and ID records with copy-to-clipboard. It is not an autofill password manager.
- **Encryption.** Encrypted at rest on the server with its own key, separate from the backup passphrase and from the canonical database.
- **Access.** Opening it needs step-up, and it locks again when idle.
- **Exclusions.** It is excluded from AI, OCR-to-index, the mirror, export (unless explicitly included), ingest tokens and sharing.
- **No end-to-end encryption.** That remains [Phase 82](../delivery/ROADMAP.md#phase-82).

**Key scheme (proposed here; the recovery path and the record model were decided at Milestone 860, PD-175 and PD-176).**

- **Wrapping.** A random 256-bit vault data key is wrapped with DPAPI LocalMachine using its own entropy, the same pattern as the CA key.
- **Encryption.** Vault fields, documents and attachments are encrypted with XChaCha20-Poly1305 (`@noble/ciphers`, already used by `@dude-devtools/hub-backup`).
- **Blob identity.** Vault blobs are keyed by ciphertext, so plaintext hashes never reveal or deduplicate against non-vault content.
- **Unlocking.** Step-up unlocks the key into Hub memory for an unlock window. Idle or explicit lock zeroes it.
- **Search.** Vault search runs in memory while unlocked, with no persistent index.
- **Replicas.** Devices do not replicate vault content; it is fetched on demand while unlocked and held in memory only.

This protects the vault against a copied database, a stolen disk or a leaked backup. It does not protect it against code running as the Hub service account. Backups carry vault content as ciphertext. The DPAPI wrap is machine-bound and is not in a backup, so restoring onto another machine cannot open the vault without some other recovery path. **Decided (PD-175):** the path is a one-time, printable vault recovery key that wraps a second copy of the data key, kept in the vault header as ciphertext in backups; vault notes are encrypted whole records, last-writer-wins, with no Yjs and no offline editing (PD-176).

## Sharing

**Planned (PD-139, 32-SS6).**

- **Guests.** Named Google accounts are invited as guest principals with view, comment or edit access to selected notebooks or items.
- **Public links.** Read-only, expiring and revocable.
- **Limits.** Guests never see the vault, AI settings, devices, tools state or admin pages, and cannot invite others. The owner stays the sole admin.
- **Audit.** Every grant, link and access is audited.

This delivers named participants for SaveSphere ahead of [Phase 53](../delivery/ROADMAP.md#phase-53).

**Proposed:**

- **Guest binding and sessions.** A guest binds by Google `sub` when accepting an invitation and gets its own cookie session class, separate from the owner's.
- **Grants.** A `grants` table holds principal, target, level and an optional expiry. One authorization layer resolves every SaveSphere read and write to a principal and checks grants. Guest editing reuses the collaboration socket, where the 31J awareness identity rewriting already applies.
- **Share tokens.** At least 128 random bits, stored hashed, served on an unauthenticated path with `noindex` and their own rate limit. They render the static projection, with no socket. Attachments are reachable only through token-scoped URLs.
- **Audit volume.** Access auditing at link scale has to fit the audit retention of 365 days or 100,000 events; aggregation is settled at 32-SS6 planning.

## Backup v2

**As built in 31G** (superseded for new backups by the as-built v2 below; [data](../architecture/DATA_SYNC_ARCHITECTURE.md#as-built-in-phase-31g-backup-restore-and-transfer), [security](../architecture/SECURITY_ARCHITECTURE.md#as-built-in-phase-31g-backup-restore-and-transfer)):

- one `.dudebackup` file with a plaintext reader header, an XChaCha20-Poly1305 payload in 64 KiB chunks and an Argon2id passphrase key;
- a scrubbed `VACUUM INTO` copy of `dude-devtools.db` plus `hub.json`, held as whole buffers under the 512 MiB and 32-file ceilings;
- verify-before-rename, a DPAPI-protected derived key for schedules, and an offline elevated restore that assigns a new instance ID and epoch + 1;
- TLS and DPAPI material never included.

**Built in 32-SS1 (PD-124; see the [SS1 as-built summary](../delivery/PHASE32SS1_PLAN.md#ss1-as-built-summary)); Google Drive (Milestone 856) and OneDrive (Milestone 857) were built after the gate closed, and their real-account passes are owed.** Backups became streaming and chunked, with no size cap, and include the blob store, deduplicated against earlier backups so they stay incremental. The destinations are a local or second drive, an S3-compatible bucket, a warm-standby DUDE device, and Google Drive or OneDrive. The key model stays the backup passphrase. Every backup is verified before it counts, a restore drill is scheduled, and an overdue or failed backup raises a notification. Backup v2 is delivered in 32-SS1.

**Format as proposed for 32-SS1** (built; where the as-built format differs, [the SS1 entries for Milestones 846–848](../delivery/PHASE32SS1_PLAN.md#deviations-and-implementation-notes) are the authority).

- **Snapshots.** A backup is an encrypted snapshot manifest. It lists streamed `VACUUM INTO` copies of both databases (scrubbed as today, plus queue rows) and the set of referenced blobs.
- **Pack files.** Blobs live in encrypted pack files under random names. A destination index maps keyed hashes (an HMAC of each SHA-256 under a key derived from the passphrase) to packs, so later backups upload only new blobs and a destination never sees plaintext hashes.
- **Format library.** `@dude-devtools/hub-backup` keeps its chunk construction and injected KDF, random source and clock, gains stream interfaces, and stays portable.
- **Verification.** Each run re-reads and authenticates the manifest and new packs. The drill restores to a scratch directory and verifies everything.
- **Retention.** Pruning removes old snapshots, and packs that are no longer referenced are collected afterwards.
- **Destinations.** Destination adapters share one interface. Their credentials are Hub secrets.

**Restore** stays an offline elevated command and now also restores the content store and blobs. The 31G semantics are unchanged (new instance ID, epoch + 1, devices re-pair). Replicas reconcile through the existing `authority-changed` and `needs-reconcile` flow, and the history-regressed guard extends to the SaveSphere feed. **Warm standby** is a destination, and promotion is the manual 31G transfer (`backup create --for-transfer`, restore, re-pair). The standby device pulls the encrypted chunks over a device-token route behind a per-device grant (PD-151). Ingest tokens are scrubbed on restore and reissued (PD-149).

## Planned packages and modules

Every entry here is **Planned**. Names are **proposed**.

| Location | Responsibility | Phase |
|---|---|---|
| `@dude-devtools/contracts/hub` subpaths (`savesphere`, `ingest`, `oidc`, `uploads`, `queue`) | TypeBox request and response schemas, per the Hub rule that contracts live on that subpath | 32-SS1 onward |
| `@dude-devtools/api-client` | A typed method for every new route; `apps/hub/src/server/api-client-parity.spec.ts` must pass | 32-SS1 onward |
| `@dude-devtools/savesphere` (portable, no Yjs) | Item, type and property model, block-ID rules, Markdown mapping, merge rules, projections, view and query representation, persistence codecs; no Node built-ins. Allowed in the Device Agent (PD-157) | 32-SS2 |
| `@dude-devtools/savesphere-doc` (portable, Yjs) and `@dude-devtools/savesphere-editor` (browser-only) | Yjs schemas for rich text, and in 32-SS4 the `inkBlock` and `image` nodes, the document kinds and the Markdown export of ink and images; the Tiptap extension set, the ink tools and the single-file Android WebView bundles (the editor, and in 32-SS4 a second `assets/savesphere-pdf` bundle and a canvas mode). 32-SS4 adds three framework-free packages beside them (PD-220, PD-225, PD-233): `@dude-devtools/savesphere-ink`, `@dude-devtools/savesphere-pdf` and `@dude-devtools/savesphere-canvas`. **Decided (PD-157):** Hub, web and editor only, never the Agent or React Native source; `@dude-devtools/collab-doc` is untouched | 32-SS2 |
| `@dude-devtools/hub-backup` | Streaming v2 format | 32-SS1 |
| `apps/hub/src/` `provisioning/`, `secrets/`, `blobs/`, `uploads/`, `queue/` (separate from the read-only `jobs/job-status.ts`), `workers/`, `tunnel/`, `auth/oidc/` | Platform | 32-SS1 |
| `apps/hub/src/savesphere/` (content store, routes, history, search), `ingest/`, `processors/`, `ai/` (providers, broker, ledger), `sharing/` | Content and services | 32-SS2 to 32-SS6 |
| `@dude-devtools/savesphere-formula`, `@dude-devtools/savesphere-ai`, `@dude-devtools/savesphere-srs`; additions to `@dude-devtools/savesphere`; `apps/hub/src/savesphere/{structure,ai,copilot,notify,srs,graph}/`, `native/dude-transcriber/`, `apps/mobile/modules/dude-devtools-alarms/`, `apps/web/src/app/shell/savesphere/{types,views,tasks,journal,review,graph,ask,ai-settings,notify}/` | **Decided in 32-SS5 (PD-243 to PD-263; not built, [planned structure](../delivery/PHASE32SS5_PLAN.md#planned-structure)):** the formula language, interpreter and rollups; slots, broker, adapters, prompts and the citation verifier; card kinds, `ts-fsrs` wrapping, review-log replay and the Anki reader and writer; and the types, properties, query model, recurrence, quick-add parser and apply layer in the portable package. The Hub, whisper.cpp sidecar, Android alarms module (Kotlin: alarms, boot receiver, notifications) and a lazily loaded Android structure bundle; every web route lazy | 32-SS5 |
| `apps/device-agent/src/savesphere/` | Replica, blob cache, sync driver, new device-store migration | 32-SS2 |
| `apps/desktop/` | Mirror engine and external-editor round-trip in main | 32-SS3 |
| `apps/mobile/` modules | SaveSphere share capture (`modules/dude-devtools-savesphere-capture/`, PD-186), capture widget and Quick Settings tile (32-SS2, 32-SS3); in 32-SS4 `dude-devtools-ink` (the `androidx.ink` wet layer and ML Kit Digital Ink, Milestone 971) and `dude-devtools-scanner` (the ML Kit document scanner, Milestone 981), plus the `assets/savesphere-pdf` WebView bundle (Milestone 979; the PDF viewer is a bundle, not a Kotlin module) | 32-SS2 to 32-SS4 |
| `apps/web/src/app/shell/savesphere/`, `core/savesphere/` | Destination (exception #15), port and adapters, Home panels, palette sources; the editor lazily loaded in `apps/web` only, as PD-107 did for CodeMirror | 32-SS2 onward |

**Repository rules that bind all of this:**

- **Routes.** Every Hub route is contract-first: TypeBox schemas, a declared credential type and an audit event. New audit events are added deliberately to the closed list in `packages/contracts/src/hub/audit.ts`, and audit never carries content or credentials.
- **Destructive actions.** Purge, mirror grants, restore and vault export follow the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract) with confirmation-boundary specs in the high-consequence gate.
- **Data scope.** Every persisted entity declares a scope ([Portable Core](../architecture/PORTABLE_CORE.md#data-scope)). Proposed: SaveSphere content is `environment`, the attachment budget and mirror folder grants are `device`, and queued PWA captures are `local-only` until uploaded. `docs/architecture/data-scope-entities.json` and `check:inventory` gain entries only once the source files exist.
- **Bundles.** The destination, the editor and the viewers are lazy chunks that stay inside the existing prefetch and bundle budgets.

## Candidate dependencies

**Decided:** Yjs (already an `apps/web` dependency since PD-107), Tiptap/ProseMirror with `y-prosemirror` (PD-129), and `androidx.ink` (PD-127, PD-129; View-based APIs in `dude-devtools-ink`, so Compose stays out of the release build, PD-222). **Decided in 32-SS4 (PD-217 to PD-239):** the entries marked so in the table below.

Every other entry below is a candidate. Each is judged against the [Dependency Philosophy](../architecture/SYSTEM_ARCHITECTURE.md#dependency-philosophy) (runs wherever its capability is declared, no mandatory remote service, maintained, compatible architecture), the dependency-minimal default in `AGENTS.md`, and its license.

| Need | Candidates | Evaluated at |
|---|---|---|
| Vector index | **Decided in 32-SS5 (PD-255):** `sqlite-vec` (`vec0`) loaded into `node:sqlite` as an extension (native binary per platform, SEA packaging), already provisioned in 32-SS1 (PD-147), in a separate `data/vectors.db` rather than `savesphere.db` (amended by the 1002 spike, 2026-12-13); on Docker it is the pinned upstream Linux library on a glibc base | 32-SS1 (provision), 32-SS5 (fill) |
| Embedding model | **Decided in 32-SS5 (PD-255):** a small local English embedding model (bge-small-en-v1.5, MIT, 384 dimensions, int8) on `onnxruntime-node` with `@huggingface/tokenizers`, in `apps/hub` only (amended by the 1002 spike, 2026-12-13; the int8 file's licence record is owed) | 32-SS5 |
| Formula language | **Decided in 32-SS5 (PD-245):** in-house parser and interpreter, no library, no code execution | 32-SS5 |
| Recurrence and quick-add | **Decided in 32-SS5 (PD-247, PD-248):** in-house RFC 5545 subset on `Intl.DateTimeFormat` and a deterministic English quick-add parser; no `rrule` library | 32-SS5 |
| AI provider adapters | **Decided in 32-SS5 (PD-252, PD-253):** in-house `fetch` adapters for a local OpenAI-compatible endpoint and Anthropic cloud; no vendor SDK | 32-SS5 |
| Graph layout | **In-house** (no dependency): a grid Barnes-Hut force layout in a Worker, with `d3-force` (ISC) a recorded fallback only (decided at the 1005 spike, 2026-12-13; PD-251) | 32-SS5 |
| Tunnel | The `cloudflared` binary, hash-pinned as WinSW is | 32-SS1 |
| OIDC | `node:crypto` JWT verification with a small hand-written flow, or `openid-client`/`jose` | 32-SS1 |
| PDF | `pdfjs-dist` for viewing and text extraction. **Decided in 32-SS4 (PD-225):** pdf.js on every client, a lazy chunk on web and Electron and a second locked WebView bundle on Android; Android PdfRenderer and `androidx.pdf` are not used | 32-SS3 (text layers on the Hub, PD-198), 32-SS4 (viewing and annotation, built; Android and Electron view-only gaps in the plan summary) |
| PDF export | `@cantoo/pdf-lib` 2.11.1 (MIT), in the Hub export worker only: pdf.js `saveDocument` writes only 3 of the 6 annotation types (PD-227) | 32-SS4, chosen at Milestone 965 |
| Ink | `androidx.ink` (decided, above); the WASM build of its C++ stroke core or a TypeScript port of its brush model for dry rendering (PD-220); `com.google.mlkit:digital-ink-recognition` for on-device handwriting recognition on Android (PD-224) | 32-SS4 (renderer chosen at Milestone 963) |
| OCR and handwriting | **Decided in 32-SS4 (PD-229):** `tesseract.js-core` (WASM, Apache-2.0, English) as the default OCR on every host, and the Windows helper `dude-recognizer.exe` (the Windows ink recognizer, C++/WinRT) for ink when the Hub runs on Windows (amended by the Milestone 964 spike, 2026-12-10); the cloud slot is built empty and 32-SS5 fills it through the broker (PD-252, PD-253); Tesseract built at Milestone 985 (`tesseract.js-core` 7.0.0, the `simd-lstm` build only, with `tessdata_fast` English embedded, about 9 MiB added to the Hub bundle) | 32-SS4 (moved from 32-SS3 by PD-198; backfills scanned pages) |
| Transcription | **Decided in 32-SS5 (PD-256):** a whisper.cpp sidecar (MIT) with an English model chosen per host (`base.en-q5_1`, `base.en` or `small.en`; amended by the 1003 spike, 2026-12-13), downloaded on opt-in and hash-pinned; a cloud slot is optional through the provider interface | 32-SS5 |
| Document text | Email (`postal-mime`) and Hub-side HTML sanitization (`@mozilla/readability`, DOMPurify with `linkedom` or `jsdom`) in 32-SS3; DOCX and EPUB parsers deferred by PD-198 | 32-SS3 (email, HTML); DOCX and EPUB on a dated need |
| Thumbnails | `sharp` (native libvips) or a pure-JS path | Deferred by PD-198 to a dated need |
| Canvas engine | **Decided in 32-SS4 (PD-233):** our own engine on Yjs and the ink engine, with `rbush` for spatial indexing and a fractional-index helper for z-order (small MIT or CC0 blocks, each justified at its milestone); tldraw and Excalidraw rejected | 32-SS4 |
| Document scanning | **Decided in 32-SS4 (PD-228):** the ML Kit document scanner (`play-services-mlkit-document-scanner`), a Google Play services dependency that runs in Google's own activity (no camera permission for DUDE) and is disclosed; the owner chooses at scan time whether a scan becomes a new PDF item or pages of the open note | 32-SS4 |
| Flashcards | **Decided in 32-SS5 (PD-250, PD-263):** `ts-fsrs` (MIT) with default parameters; the `.apkg` reader reuses the SS3 zip and SQLite readers and Node's built-in zstd, and reads `anki21b` (amended by the 1005 spike, 2026-12-13) | 32-SS5 |
| S3-compatible blobs and backup | A minimal SigV4 client or the AWS SDK | When the S3 tier or backup destination is planned |

## Performance and limits targets

These are **proposed** starting targets. In line with the [Sync Protocol Minimum Acceptance Contract](../architecture/DATA_SYNC_ARCHITECTURE.md#sync-protocol-minimum-acceptance-contract), limits are measured and recorded during implementation, and each phase confirms or replaces the values below.

| Target | Proposed value | Confirmed at |
|---|---|---|
| Capture acknowledged locally (desktop, Android, PWA queue) | Under 200 ms, online or offline | 32-SS3 |
| Text capture visible in the Hub inbox when online | Under 5 s | 32-SS3 |
| Search first results at about 50,000 items on the reference Hub | Under 200 ms at p95 for full-text; hybrid under 1 s (the 32-SS5 exit gate asserts both, PD-255, PD-265) | 32-SS2, 32-SS5 |
| Open an item from a local replica | Under 300 ms | 32-SS2 |
| Upload chunk size | 8 MiB, resumable by offset, below the tunnel request-body limit | 32-SS1 |
| Single attachment size | No fixed cap (streaming); bounded by disk and the blob verify job | 32-SS1 |
| Default attachment budget | Desktop 10 GiB, Android 2 GiB, owner-adjustable | 32-SS2 |
| Per-document Y.Doc ceiling | Set by measurement, with a refusal path like 31J's `too-large`. Built in 32-SS2 for note bodies (4 MiB, PD-161). Measured in 32-SS4 for ink at Milestone 963 (strokes per container and encoded ink bytes per note, with "Continue in a new ink block" at the limit, PD-219) and for the `canvas` kind at Milestone 966 (PD-233), any increase over the note ceiling being a recorded PD-161 amendment | 32-SS2, 32-SS4 |
| Worker limits | Per-processor timeout and memory ceiling, measured on representative files | 32-SS1, 32-SS3 |
| Backup v2 | Memory bounded independently of data size; an incremental run proportional to new blobs | 32-SS1 |

## Questions for phase planning

These questions follow from comparing the decisions with the as-built code. None of them is decided here.

- **32-SS1.**
  - Resolved at Milestone 829 ([PD-141-PD-154](../delivery/PHASE32SS1_PLAN.md)): device trust behind the tunnel (public-CA trust for the tunnel domain, loopback hop pinned, PD-143); the tunnel-aware readiness check (PD-143); which wizard steps run on the elevated local channel (the elevated `provision` run, PD-153); worker entry points in the SEA (executable re-spawn, PD-147); ordering between the two databases and the audit log (separate files, `audit_outbox`, PD-146); and how backup bytes reach a warm-standby device (the standby pulls, PD-151). Milestone 830 still gates the SEA, FTS5 and `sqlite-vec` assumptions.
- **32-SS2.**
  - Resolved at Milestone 860 ([PD-155–PD-180](../delivery/PHASE32SS2_PLAN.md)): the replica is a second Agent database (PD-169); the document package is `savesphere-doc`, not allowed on Android, with a WebView editor host (PD-157, PD-173); Android gets a vault-scoped bearer after password re-entry and purge stays desktop and web (PD-177); the vault key survives a restore through a printable recovery key (PD-175); the category is "SaveSphere" (PD-171).
  - **As built at Milestone 888** (the [as-built summary](../delivery/PHASE32SS2_PLAN.md#ss2-as-built-summary) and [acceptance](../delivery/PHASE32SS2_ACCEPTANCE.md) are the authority where the "Proposed (32-SS2)" paragraphs of this document differ): `savesphere.db` runs migrations 0006 to 0014; search is two external-content FTS5 indexes (passages and titles); the Android replica lives in `dude-devtools-mobile.db` migration 2 while the desktop replica is its own Agent-owned file; the Android WebView editor, the vault (with a printable recovery key and an Android vault token) and a tar.gz export with verified re-import are built; the desktop has no vault IPC, purge is Hub web only, and the web and Android export and import screens are not built.
- **32-SS3.**
  - Resolved at Milestone 889 ([PD-181–PD-204](../delivery/PHASE32SS3_PLAN.md)): the mirror and watched folders run in Electron main, with a catch-up scan, and the Agent's role is unchanged (PD-194, PD-195); ingest tokens do not survive a restore (scrubbed and reissued, PD-149), and a token minted before 32-SS3 never gains a scope (PD-189); the Android share target gets a separate durable path with a file-based queue (PD-186); the inbox is an untriaged flag with Needs review folded in (PD-183); links are a `bookmark` type (PD-182); inbound mail is a Cloudflare Email Worker push with a fallback mailbox, Gmail watches one label and Graph covers personal and employer tenants (PD-192); OCR is deferred to 32-SS4 (PD-198); duplicates bump the original and log "seen again" (PD-185); imports land in a review collection, not the inbox (PD-197).
- **32-SS4.**
  - Resolved at Milestone 962 ([PD-217–PD-239](../delivery/PHASE32SS4_PLAN.md)): documents get a `doc_id` and a kind, and `canvas` is added in one table rebuild (PD-218); the ink model and its merge rules (PD-219); one ink engine, with the renderer chosen at Milestone 963 (PD-220); inking on every pen-capable surface and an `androidx.ink` wet layer over the WebView (PD-221, PD-222); handwriting recognition at write time, stored in the document (PD-224); pdf.js everywhere and a separate annotation layer (PD-225, PD-226); the document scanner (PD-228); local recognition engines with the cloud slot empty (PD-229); OCR coverage including note attachments, with a backfill and a sweep (PD-230); the Samsung Notes fidelity pass (PD-231); replica search over derived text (PD-232); our own canvas engine and live item cards (PD-233, PD-234). Four spikes (Milestones 963 to 966) end in a recorded go/no-go (PD-217); a failed proof is recorded and not worked around.
- **32-SS5.**
  - Resolved at Milestone 1000 ([PD-242–PD-267](../delivery/PHASE32SS5_PLAN.md), 2026-12-13): one phase in two halves with four gated tracks and five spikes (1001 to 1005) ending in a go/no-go (PD-242); owner types as `item_types` rows on base kind `note` and eight property kinds (PD-243, PD-244); an in-house formula language, new scope (PD-245); five views, saved searches and smart collections (PD-246); tasks, recurrence and reminders, the journal, flashcards and the graph (PD-247 to PD-251); the provider interface, broker and the two adapters (PD-252, PD-253); the pipeline, local embeddings with `sqlite-vec` and Hub-only hybrid search, and whisper.cpp transcription (PD-254 to PD-256); suggest-first organization and the Copilot (PD-257, PD-258); deterministic resurfacing and content-free notification channels with no push service (PD-259, PD-260); the carried SS4 items (PD-261); and the first-release gate (PD-265). The five spikes (1001 to 1005) then ran on 2026-12-13 with GO for all four tracks and settled the formula evaluation design (1001), the vector store, quantization, embedding runtime and Docker base (1002), the whisper model and container formats (1003), the Android alarm design and permission set (1004), and the in-house graph layout and the `.apkg` hostile corpus (1005); what remains pending is the owed live proofs listed in the [plan](../delivery/PHASE32SS5_PLAN.md).
- **32-SS6.**
  - Aggregating access audit within the audit retention limits.
