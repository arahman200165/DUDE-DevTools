# SaveSphere Capture and Import

Status: built. Phase 32-SS3 closed at Milestone 924 on 2026-12-12 with its real-export runs and live passes owed ([plan and as-built summary](../delivery/PHASE32SS3_PLAN.md#ss3-as-built-summary), [acceptance](../delivery/PHASE32SS3_ACCEPTANCE.md)). The capture channels, the inbox, the import framework with its ten importers, the mirror and the external editor described below are built and covered by automated suites; none has been run against a real phone, Cloudflare, Google, Microsoft or IMAP account, a packaged desktop build or one of the owner's real exports, and this document does not claim that any has. OCR, handwriting recognition, the Android document scanner and the Samsung Notes fidelity pass shipped in [Phase 32-SS4](../delivery/PHASE32SS4_PLAN.md), which is built at Milestone 997 with its closure gated on the physical passes ([acceptance](../delivery/PHASE32SS4_ACCEPTANCE.md)): its decisions (PD-217 to PD-239, Milestone 962) are recorded in [Decided in 32-SS4](#decided-in-32-ss4-pd-217pd-239) below. [Phase 32-SS5](../delivery/PHASE32SS5_PLAN.md) is built (Milestone 1047, live passes owed), with its decisions (PD-242 to PD-267) recorded on 2026-12-13 at Milestone 1000; the parts that touch capture and import (the `.apkg` importer and exporter, the `source_meta` promotion, near-duplicate and AI inbox suggestions, the desktop and Android inbox) are in [Decided in 32-SS5](#decided-in-32-ss5-pd-242pd-267) below. Where this document and an as-built entry in the 32-SS3 plan differ, the entry wins.

Read [the master PRD](../DUDE_PRD.md) first. The [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md) (PD-116 to PD-140) and the [32-SS3 decisions](../delivery/PHASE32SS3_PLAN.md) (PD-181 to PD-204) govern this document; where the two differ, the decisions win, and a 32-SS3 decision refines the program decision it cites. This document covers how content gets into SaveSphere: the capture channels, the per-source paths for the owner's existing data, the shared import framework, deduplication, and the security rules for everything that arrives from outside.

Related: [SaveSphere documentation](README.md), [SaveSphere product specification](SAVESPHERE_PRODUCT_SPEC.md), [SaveSphere architecture](SAVESPHERE_ARCHITECTURE.md), [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md).

## As built in 32-SS3 (PD-181..PD-204)

Milestone 889 recorded these decisions after owner Q&A on 2026-12-07 and Milestones 893 to 924 built them ([Phase 32-SS3 plan](../delivery/PHASE32SS3_PLAN.md), [as-built summary](../delivery/PHASE32SS3_PLAN.md#ss3-as-built-summary)). The sections below carry the detail; this list is the map. As built, these differ from the first wording of the decisions:

- the Android system share sheet lists **Save to SaveSphere** and the DUDE tool target as two targets (it groups them under one DUDE entry), the share activity confirms with a toast and returns to the sender, and one native WorkManager job is the uploader (the foreground drain stands down while it runs);
- the mail ingest bucket is 30 per minute, polling for Gmail, Microsoft Graph and IMAP is the five-minute `mail.poll` queue schedule (no new Hub job id), and the raw `.eml` of a mail is an ordinary attachment of its note;
- Gmail watches one label, and a Microsoft connector reads only mail inside its watched folder or category; the Teams self-chat is for work or school accounts only, and a personal account's Teams path is the personal data-export file;
- OneNote is read through Microsoft Graph only (there is no upload path), export is whole-library only, and the mirror and the external-editor round trip are Windows desktop only;
- a desktop or Android inbox view, an editor `image` node (images are `[image: name]` attachment links), OCR and the Android `ACTION_EDIT` round trip were not built in 32-SS3 (32-SS4 then built the `image` node, OCR, the scanner and the Samsung fidelity pass, and 32-SS5 the desktop and Android inbox views; see [Decided in 32-SS4](#decided-in-32-ss4-pd-217pd-239)).

- **One envelope, three credentials** (PD-184). Every channel produces a `CaptureEnvelope` with a closed channel enum (`quick`, `share-android`, `share-pwa`, `drop`, `ingest`, `mail-forward`, `gmail`, `graph-mail`, `teams`, `imap`, `watch-folder`, `bookmarklet`) and an idempotency key. One Hub `CaptureService` serves the owner session, the device credential and the ingest token, and builds every captured document on the Hub.
- **A `bookmark` type and an inbox** (PD-182, PD-183). Link captures are bookmarks; conversations and email threads are notes. The inbox is an untriaged flag (`inbox_at`, a closed `inbox_reason`, `snoozed_until`) with Needs review folded in. Items the owner creates in the app and imports skip it.
- **Quick capture everywhere** (PD-188): a desktop global hotkey popup that saves to the inbox, the palette command, a Home panel and drop zones; on Android a widget, a Quick Settings tile and a capture screen (PD-186).
- **Offline queues** (PD-184, PD-186, PD-187, PD-188): a file-based queue on Android with one capture-only WorkManager job, an encrypted IndexedDB queue on the Hub web build with a warn-then-wipe sign-out, and an Agent queue on the desktop.
- **Ingest scopes** (PD-189): `ingest:capture`, `ingest:upload` and `ingest:mail`; a bookmarklet that opens the Hub's own capture page; an owner-managed allowlist of exact browser-extension origins.
- **The SSRF-safe fetcher** (PD-190) with metadata and a readable-text snapshot, and **"Archive original" through a `yt-dlp` the owner installs** (PD-191).
- **Mail** (PD-192): one pipeline for `save@<domain>` (a Cloudflare Email Worker push), Gmail (one label), Microsoft Graph (personal accounts and employer tenants; Outlook and the Teams self-chat) and IMAP. Threads are notes. Scopes are read-only, and the trigger is a label or folder the owner applies.
- **Office-PC modes** (PD-193): the web portal by default, a per-device Work device setting, and employer-tenant Graph as the owner's explicit act.
- **Watched folders** (PD-194) in Electron main with a catch-up scan; **the live two-way Markdown mirror** for chosen notebooks (PD-195); **the external-editor round-trip on Windows desktops** (PD-196).
- **Imports** (PD-197): the staged framework and ten importers, landing in a review collection; the processing pipeline's 32-SS3 part (PD-198) extracts text but does no OCR (32-SS4 adds OCR and extends extraction to note attachments, PD-230).
- **Exact dedupe** (PD-185): the original is bumped and a "seen again" event is logged; nothing is merged.
- **Moved out of 32-SS3** (dated PD-140 entry): the Android `ACTION_EDIT` round-trip, DOCX and EPUB text extraction, thumbnails of captured files, and OCR (to 32-SS4).

## Decided in 32-SS4 (PD-217..PD-239)

Milestone 962 recorded these decisions on 2026-12-10 after owner Q&A, and Milestones 963 to 997 built them (built, specced and gated, not run on a device or against a real export; [Phase 32-SS4 plan and as-built summary](../delivery/PHASE32SS4_PLAN.md#as-built-summary), [acceptance](../delivery/PHASE32SS4_ACCEPTANCE.md)). Where an as-built entry in that plan later contradicts a decision as worded here, the entry wins. Only the decisions that touch capture, OCR and import are listed; ink, PDF annotation and the canvas are in the [product specification](SAVESPHERE_PRODUCT_SPEC.md) and the [architecture](SAVESPHERE_ARCHITECTURE.md#content-model-and-storage).

- **The scanner is a capture channel** (PD-228). The ML Kit document scanner from Google Play services produces JPEG pages and a PDF; the owner chooses at scan time between a new PDF `file` item (through the existing capture queue and WorkManager upload, landing in the inbox) and pages added as images to the open note. It needs no camera use and no new permission, and without Play services the buttons are hidden.
- **OCR covers note attachments as well as file originals** (PD-230, which amends PD-198). OCR runs on `file` images, image attachments of notes (including scanned pages), PDF pages with fewer than 3 non-space characters, scanned PDFs and the pages of PDF attachments of notes, and never on vault items. PDF pages are rendered at 300 DPI by pdf.js in the worker. Results become `ocr` passages with a page anchor, pages below the confidence threshold are marked low confidence, and a page that recognized nothing keeps "awaiting text recognition" with a reason.
- **Engines are local** (PD-229). The Hub uses Tesseract (WASM, English) as the default OCR on every host and the Windows ink recognizer through a spawned helper for ink when it runs on Windows (amended by the Milestone 964 spike, 2026-12-10), and builds the cloud provider interface empty. A new engine or version re-runs only through an owner-triggered, previewed "Re-run recognition", never automatically over the library.
- **The badge and the backfill** (PD-230). A successful recognition removes the item's `awaiting-text-recognition` marker. A one-time, throttled, resumable backfill walks every existing marker, and a standing `savesphere-recognition-sweep` job re-enqueues lost extraction and recognition jobs, which closes the 32-SS3 gap that no sweep re-queued a lost text-extraction job.
- **Handwriting is recognized at write time** (PD-224): the text is stored in the note's own document, not as a Hub artifact, and the Hub recognizes ink only as a fallback. Vault ink is recognized on the device only.
- **The Samsung Notes fidelity pass** (PD-231) is in [Samsung Notes](#samsung-notes) above.
- **Replicas find OCR text offline** (PD-232). The replica feed carries derived passages (text only, bounded, never for vault items).
- **Images become blocks** (PD-223). Pasting or dropping an image into a note creates an attachment and an `image` node, and an owner-triggered "Show linked images inline" action, previewed first, upgrades the `[image: name]` links that capture and importers wrote (PD-182) to `image` nodes when the link resolves to an attachment of the same item.
- **Out of scope** (PD-140): transcription of audio and video stays 32-SS5, languages other than English, a searchable-PDF export with an invisible text layer, and annotation of DOCX, EPUB or standalone image items.

## Decided in 32-SS5 (PD-242..PD-267)

Milestone 1000 recorded these decisions on 2026-12-13 after owner Q&A, and Milestones 1001 to 1047 built them, with live passes owed ([Phase 32-SS5 plan](../delivery/PHASE32SS5_PLAN.md)). Where an as-built entry in that plan later contradicts a decision as worded here, the entry wins. Only the decisions that touch capture, import and the inbox are listed; types, properties, tasks, the AI broker and the Copilot are in the [product specification](SAVESPHERE_PRODUCT_SPEC.md) and the [architecture](SAVESPHERE_ARCHITECTURE.md).

- **`.apkg` and `.colpkg` import** (PD-250) runs through the stage, preview, commit and report framework of PD-197, as an importer beside the ten of 32-SS3; see [Anki decks](#anki-decks-32-ss5). The Anki export is a portability channel out ([Portability channels out](#portability-channels-out)).
- **`source_meta` promotion** (PD-244). The `source_meta` JSON that SS3 importers and captures wrote (front-matter keys, import metadata) is read by a one-time, idempotent promotion job once properties exist: keys that match a property of the item's type are copied into properties, the rest stay in `source_meta` and are shown read-only under the item, and the job never deletes `source_meta`. Property values are validated on every write path, including import.
- **Near-duplicate suggestions and AI inbox suggestions** (PD-257). With an AI provider enabled for organization, a capture gets a **proposal** (title, type, tags, destination notebook, related links and property values, each with a confidence and a reason) that lands in the inbox as a **suggestion**: accept, edit, reject or "never suggest this tag". Suggest-first is the default. Auto-apply is opt-in per field kind behind a threshold (default 0.85) and only for items still in the inbox state, as an undoable revision authored by "AI". A near-duplicate is a suggestion "this looks like X" with a diff and the existing merge-by-hand flow; the AI never merges, and exact dedupe (PD-185) is unchanged. The vault is never organized, and an item marked "never send to cloud" is organized only by a local provider.
- **Transcription** (PD-256). Audio and video attachments of `file` items and captures are transcribed by a local whisper.cpp sidecar on the pipeline's job queue, with no bundled `ffmpeg`; other video is marked "needs audio extraction" and is not transcribed (which containers qualify is pending spike 1003).
- **M4A and Opus** (Milestone 1091). The Hub does not read them. On the item page (Hub web) "Convert here and transcribe" decodes the recording in the browser to 16 kHz mono WAV (about 100 minutes at most), and the transcript belongs to the original recording.
- **The inbox on desktop and Android** (PD-261). Electron and the Android app gain an inbox screen with the SS3 triage actions (file, snooze, archive, trash, tag, and a new "convert to task") and the PD-257 suggestions, reading from the replica and queueing offline actions through the existing outbox.
- **Out of scope** (PD-140): AI that deletes, merges or rewrites owner text, `.ics` import and export and calendar sync, and recognition and transcription languages other than English.

## Contents

- [As built in 32-SS3](#as-built-in-32-ss3-pd-181pd-204)
- [Decided in 32-SS4](#decided-in-32-ss4-pd-217pd-239)
- [Decided in 32-SS5](#decided-in-32-ss5-pd-242pd-267)
- [Principles](#principles)
- [Capture channels](#capture-channels)
- [Per-source catalog](#per-source-catalog)
- [The import framework](#the-import-framework)
- [Deduplication](#deduplication)
- [Inbox and triage](#inbox-and-triage)
- [Portability channels out](#portability-channels-out)
- [Security notes for capture](#security-notes-for-capture)

## Principles

- **Capture never blocks and never fails because a device is offline.** Every client writes a capture to a durable local queue first and uploads it later ([PD-126](../delivery/PHASE32SS_PLAN.md)): the desktop and Android replicas through their outbox, the web PWA through its capture queue. The same applies when the device is online but the Hub is down ([PD-123](../delivery/PHASE32SS_PLAN.md)). Each queued capture shows its state: saved on the device, waiting to upload, saved to the Hub, or failed with a reason. A capture is acknowledged locally in under 200 ms and becomes a real item only when the Hub answers; queued captures appear in the inbox's Waiting to upload section ([PD-184](../delivery/PHASE32SS3_PLAN.md)).
- **Every capture carries an idempotency key.** The client generates a UUIDv7 key when the capture is made and keeps it across every retry, so a repeated upload never creates a second item ([PD-131](../delivery/PHASE32SS_PLAN.md), [PD-184](../delivery/PHASE32SS3_PLAN.md)); the Hub's capture receipts return the first answer to a replay. Server-side channels (mail polling, watched folders, importers) derive the key as the SHA-256 of `channel:sourceId` instead.
- **Provenance is recorded.** Every capture records its channel, the device or account it came from, the time it was made on the client and the time the Hub received it, and the source URL or source identifier where one exists.
- **Originals are kept.** The captured file, message or archive is stored unchanged in the content-addressed blob store ([PD-118](../delivery/PHASE32SS_PLAN.md)). Extracted text, OCR, recognized handwriting, transcripts and thumbnails sit alongside it and never replace it ([PD-130](../delivery/PHASE32SS_PLAN.md)).
- **Official channels only.** Messaging and social sources are reached only through the Android share sheet and the services' own data exports ([PD-132](../delivery/PHASE32SS_PLAN.md)). SaveSphere never scrapes, never uses unofficial or reverse-engineered APIs, never automates the owner's accounts and never reads notifications ([PD-140](../delivery/PHASE32SS_PLAN.md)). Mail and Microsoft sources use their documented APIs with the owner's own grant.
- **Captures land in the inbox.** Every capture from any channel lands in the inbox with `inbox_at` set ([PD-183](../delivery/PHASE32SS3_PLAN.md)). Items the owner creates inside the app skip it, and so do imported items, which land in a review collection with one inbox entry linking to the report ([PD-197](../delivery/PHASE32SS3_PLAN.md)). From 32-SS5, AI organization proposes a filing as an inbox suggestion by default, and applies it itself only where the owner has opted in per field kind behind a confidence threshold (default 0.85), as an undoable revision authored by "AI" ([PD-134](../delivery/PHASE32SS_PLAN.md), [PD-257](../delivery/PHASE32SS5_PLAN.md)); until then, and with no AI provider configured, everything goes to the inbox ([PD-135](../delivery/PHASE32SS_PLAN.md)).
- **The vault is never an automatic destination.** No automatic channel (quick capture, share, ingest token, mail polling, watched folder, importer, AI filing) writes into the vault, and the vault-leak suite has a case for each channel ([PD-184](../delivery/PHASE32SS3_PLAN.md)). Content reaches the vault only when the owner explicitly files it there from an unlocked session ([PD-138](../delivery/PHASE32SS_PLAN.md)).

## Capture channels

The channel list is fixed by [PD-131](../delivery/PHASE32SS_PLAN.md) and the closed channel enum of [PD-184](../delivery/PHASE32SS3_PLAN.md). Two DUDE foundations already exist and are extended rather than replaced:

- **The Android share target.** The `dude-devtools-share` Expo module (`apps/mobile/modules/dude-devtools-share`) receives `ACTION_SEND` intents, reads `content:` URIs through the temporary grant that comes with the intent, keeps only the most recent share in memory, never persists it, and is used today with a 2 MiB input cap for DUDE tools. SaveSphere gets a separate path beside it ([PD-186](../delivery/PHASE32SS3_PLAN.md)): the system share sheet lists **Save to SaveSphere** and the DUDE tool target as two targets; the SaveSphere path copies shared content of any size, including multi-item shares (`ACTION_SEND_MULTIPLE`), into an app-private file-based queue before the share activity returns, and the tool path keeps its rule unchanged.
- **Desktop folder watching.** Phase 29 shipped remembered-folder grants, recursive watching, event coalescing, root-level exclusions and a change timeline in the `watched-folders` tool ([Delivery History, Phase 29](../history/DELIVERY_HISTORY.md#phase-29)). SaveSphere watched folders reuse this infrastructure in Electron main, with a catch-up scan for changes made while DUDE was closed ([PD-194](../delivery/PHASE32SS3_PLAN.md)); rule-driven automation stays in [Phase 40](../delivery/ROADMAP.md#phase-40).

| Channel | Surfaces | Mechanism | Authentication | Limits and notes | Phase |
|---|---|---|---|---|---|
| Quick capture | DUDE shell and command palette (desktop, web); Home panel; Android home-screen widget and Quick Settings tile | Minimal capture box for text, a link or a file; saved to the local queue at once. Desktop: a global hotkey (default `Ctrl+Alt+N`) opens a compact window, Enter saves and closes. Android: a capture screen, widget and tile. Web: the palette, a lazy Home panel, drop zones and the `/savesphere/capture` page | Existing owner session or device credential | No destination choice is required; the capture goes to the inbox; a pasted URL becomes a bookmark ([PD-188](../delivery/PHASE32SS3_PLAN.md), [PD-186](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Android share sheet | Any Android app ("Share → DUDE", then **Save to SaveSphere**) | A separate SaveSphere path (`ACTION_SEND` and `ACTION_SEND_MULTIPLE`, `*/*`); content copied into the app-private file queue and uploaded by one native WorkManager job (a foreground drain runs only while the job is not uploading), with a reschedule on the next app open | Device credential of the Android app | Text, URLs, images, files and multi-item shares; no size cap beyond device storage and Hub limits; no new runtime permission ([PD-186](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Android document scanner | The Android app: the SaveSphere capture screen and a note's toolbar | The ML Kit document scanner from Google Play services (`dude-devtools-scanner`): edge detection, perspective correction, clean-up filters and multi-page scans, run in Google's own activity. A sheet offers **New PDF item** (the PDF goes through the file capture queue and the WorkManager upload, so it works offline) or, from a note, **Add to this note** (each page becomes an image attachment and an `image` node, queued as pending images when offline) | Device credential of the Android app | No CAMERA use and no new permission for DUDE; a new PDF item is a `file` item and lands in the inbox, the Hub OCRs the PDF or each page image ([PD-228](../delivery/PHASE32SS4_PLAN.md#pd-228--the-android-document-scanner-ml-kit-from-google-play-services-the-owner-chooses-where-each-scan-goes), [PD-230](../delivery/PHASE32SS4_PLAN.md)); on a device without Play services the scan buttons are hidden | 32-SS4 |
| PWA share target | Installed web PWA on platforms that support Web Share Target | A Hub-only manifest with a POST `share_target`; the Hub service worker writes the share into the encrypted capture queue and redirects to `/savesphere/capture` | Owner session | Hub build only: the Pages companion has no share target and no queue. Availability depends on the browser and platform ([PD-187](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Drag-and-drop and file upload | Web, desktop, Android file picker | Resumable chunked uploads (built in 32-SS1) into the blob store | Owner session or device credential | Interrupted uploads resume; when the Cloudflare Tunnel is used, chunks stay under Cloudflare's per-request body limit; uploads belong to the principal that created them (owner, device or ingest token) | 32-SS3 |
| Ingest API | Scripts, automations, other tools | `/api/v1/ingest/…` on the owner's bare domain ([PD-119](../delivery/PHASE32SS_PLAN.md)); text, URL or file plus an idempotency key | Scoped ingest token in a bearer header only, never cookies | Own rate limits (captures 60 a minute with a burst of 20, mail 30, upload chunks 600); scopes `ingest:capture`, `ingest:upload` and `ingest:mail`; text at most 256 KiB per capture; contract-first like every Hub route (TypeBox schemas and a matching `@dude-devtools/api-client` method) ([PD-189](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Forward to `save@<domain>` | Any mail client | A Cloudflare Email Worker posts the raw message to `POST /api/v1/ingest/mail`; parsed into a thread note with body and attachments | Sender allowlist plus DKIM verified by the Hub and SPF and DMARC from Cloudflare's results; an `ingest:mail` token held as a Worker secret | Raw messages up to 25 MiB; see [Inbound mail](#inbound-mail-transport) ([PD-192](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Gmail | The owner's Gmail accounts | Gmail API through OAuth with the owner's own client; the owner picks one label | OAuth grant, stored as a Hub secret | Incremental `gmail.readonly` consent per linked Google account; the Hub polls the History API every 5 minutes and watches one label (default `SaveSphere`): applying it captures the whole thread, and later replies are added. The mailbox is never modified. A client left in Google's "Testing" status expires refresh tokens every 7 days | 32-SS3 |
| Outlook and Microsoft 365 | Personal Microsoft account or employer tenant ([PD-127](../delivery/PHASE32SS_PLAN.md) as amended: first-class in 32-SS3) | Microsoft Graph: `Mail.Read` on one folder or category through delta queries, and the Teams self-chat (`Chat.Read`) polled as a capture channel | OAuth grant, stored as a Hub secret | An employer tenant is never connected automatically: it is the owner's explicit act, with an employer-policy reminder, and its captures carry the source `work:<tenant>`. If tenant policy refuses admin consent, forward or copy stays the path ([PD-192](../delivery/PHASE32SS3_PLAN.md), [PD-193](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| IMAP | Other mail providers | One polled mailbox folder chosen by the owner (`imapflow`) | An app password, stored as a Hub secret | Many providers require app passwords or OAuth for IMAP; mail waits safely while the Hub is offline | 32-SS3 |
| Watched folders | Each Windows desktop (Electron); Linux only after [Phase 39](../delivery/ROADMAP.md#phase-39); the office PC only after the Work device reminder ([PD-193](../delivery/PHASE32SS3_PLAN.md)) | The Phase 29 watcher in Electron main with a **Capture to SaveSphere** mode per folder (include and exclude globs, a 1 GiB default size limit); new and changed files are captured, existing files only if the owner opts in; a journal and a reconcile scan on every start catch changes made while DUDE was closed | Device credential | Read-only on the source folder: capture never moves, renames or deletes the owner's files; a change to a captured file becomes a new version of the same item ([PD-194](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Link capture | Every channel that delivers a URL | URL stored at once as a `bookmark` item; the Hub fetches title, description, site name, icon and preview image through the SSRF-safe fetcher and, for article-like pages, keeps a sanitized readable-text snapshot that is searchable and survives link rot | Inherits the capture's channel | Metadata is best effort; sites that require sign-in often return little to an anonymous fetch; video and social pages get metadata only ([PD-182](../delivery/PHASE32SS3_PLAN.md), [PD-190](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |
| Video links | Instagram, TikTok and other video sites | Link plus metadata by default; per-item "Archive original" runs only when the owner has installed `yt-dlp` and set its path in Hub settings (DUDE never bundles or downloads it) | Inherits the capture's channel | Archiving never signs in, uses cookies or automates the owner's account; it runs only for a closed list of video hosts, into a staging directory under a size cap (default 2 GiB) and a 30-minute limit, and the result is a never-thinned original. Without `yt-dlp`, or when the platform refuses, the item says why. See [Archive original](#archive-original-yt-dlp) ([PD-191](../delivery/PHASE32SS3_PLAN.md)) | 32-SS3 |

### Inbound mail transport

Decided in [PD-192](../delivery/PHASE32SS3_PLAN.md) after owner Q&A on 2026-12-07: a **Cloudflare Email Worker push**. Every mail channel (this one, Gmail, Graph and IMAP) feeds one mail pipeline, where `postal-mime` parses the message in the worker pool and each message is grouped into its thread by `References` and `In-Reply-To`. A thread is one note: a new message appends a section and bumps the inbox, the sanitized HTML becomes rich text, the raw `.eml` is an `original` attachment, and the Message-ID is the dedupe key.

- **The Worker.** Cloudflare Email Routing hands `save@<domain>` to a small Worker whose source lives in the repository and is deployed by a Hub admin action through the Cloudflare API. The owner pastes a scoped API token, which is used once and not stored. The Worker holds an `ingest:mail` token as a Worker secret and posts the raw message to `POST /api/v1/ingest/mail` (25 MiB limit, Email Routing's maximum).
- **When the Hub is offline.** The Worker makes the sender retry: it throws on a transient failure, which Cloudflare documents as a temporary SMTP failure, and it uses the permanent `setReject` only for a message over 25 MiB. Forwarding to an owner fallback mailbox that the IMAP channel polls is an optional mode. The live confirmation is owed (see [save@ mail setup](#save-mail-setup)).
- **Checks.** The Hub checks the owner's sender allowlist and verifies DKIM itself, taking SPF and DMARC from Cloudflare's authentication results. Anything else is dropped, counted and audited.
- **Disclosure.** Setup states that Cloudflare handles the mail in transit, as it does the tunnel traffic ([PD-120](../delivery/PHASE32SS_PLAN.md)).

The polled-mailbox alternative survives as the IMAP channel and as the fallback above.

### save@ mail setup

The Hub deploys the Email Worker for you (`POST /api/v1/savesphere/mail/worker/deploy`, owner plus step-up; the setup screen is Settings > SaveSphere > Mail). The Worker's source is `workers/email-worker/src/email-worker.ts`, embedded in the Hub as a generated string and uploaded through the Cloudflare API: there is no `wrangler` and nothing to install.

**What you need**

- A domain whose DNS is on Cloudflare, and a public https address where the Worker can reach your Hub (your tunnel hostname; a local or private address is refused).
- **Email Routing turned on once**, in the Cloudflare dashboard (Email > Email Routing). The deploy never turns it on: if it is off, the answer is `email-routing-off` and nothing is uploaded.
- A **short-lived Cloudflare API token** scoped to the one account and the one zone, with exactly these permissions: Account `Workers Scripts Write`; Zone `Email Routing Rules Write`, `Zone Read` and `Zone Settings Read` (plus a rules-read permission if token creation offers one). The dashboard labels these "Workers Scripts: Edit", "Email Routing Rules: Edit", "Zone: Read" and "Zone Settings: Read"; the exact names are confirmed at the live run. Create it with a one-day expiry and revoke it afterwards.
- A sender allowlist: the Hub drops mail from any address that is not on it, and an empty list drops everything.

**What the deploy does**, in order: find the zone, check that Email Routing is on, upload the Worker with its settings, set its `INGEST_TOKEN` secret, then create or update the rule that routes `save@<your domain>` to the Worker. The API token is used for that one request: it is never stored, logged or audited, and the answer is a list of step outcomes in plain words only. The Hub mints the Worker's own `ingest:mail` token (named "SaveSphere mail Worker"), gives it to Cloudflare as a secret and never shows it; running the deploy again updates the Worker and the rule (it never adds a second rule) and revokes the previous token.

**What the Worker does.** For each message it reads the raw bytes (at most 25 MiB), reads Cloudflare's own verdict from the first `Authentication-Results` field (only when it names `mx.cloudflare.net`; anything else is "unavailable"), and posts the message to your Hub with the envelope addresses, the byte count and that verdict. The Hub checks the allowlist and DKIM itself.

**Retry behaviour.** If the Hub is down, slow (20 seconds), refuses the token or rate-limits the Worker, the Worker throws, Cloudflare answers the sender with a temporary failure (a 4xx) and the sender's own mail server retries by its own policy, which can be hours or days. Mail you send from a provider therefore waits and arrives when the Hub is back. Mail the Hub declines (not on the allowlist, not authenticated) is answered as accepted, so nobody gets a bounce. Only a message over 25 MiB is rejected permanently. Optionally set a fallback address (`forwardTo`, a verified Email Routing destination): during a Hub outage the Worker then forwards the message there instead of making the sender wait.

**Disclosure.** Cloudflare handles your mail in transit between the sender and your Hub, as it does your tunnel traffic. Mail is not encrypted end to end on that path.

**Owed (live confirmation).** No live Cloudflare account was used. Still to verify with a real account: that the API permission names above are accepted, that a rules-read permission is needed, that a re-upload keeps the secret, that Cloudflare gives the sender a temporary 4xx when the Worker throws (the spike's 10-minute test in `docs/delivery/spikes/ss3/mail/RESULTS.md`), and that Authentication-Results from a real forwarded message reads as `dmarc=pass`.

### Archive original (yt-dlp)

Decided in [PD-191](../delivery/PHASE32SS3_PLAN.md). The per-item toggle on video and social bookmarks queues a `capture.archive-original` job only when the owner has installed `yt-dlp` and set its path in Hub settings; DUDE records the detected version and never bundles or downloads the program. The job runs with `--ignore-config` and `--no-plugin-dirs`, never with cookies, sign-in or browser cookie import, only for hosts on a closed list of video platforms, into a job-owned staging directory under a size cap (default 2 GiB, owner-adjustable) and a 30-minute limit. The result is a blob with role `original`. `yt-dlp` makes its own network connections outside the SSRF-safe fetcher; that is mitigated by the host list and a pre-resolution check, not eliminated, and the owner is responsible for the platforms' terms.

## Per-source catalog

Each subsection covers one of the owner's real sources. Third-party export formats change without notice; where this document describes what an export contains, the importer handles it where the export contains it and reports anything it could not map.

### Samsung Notes

- **Ongoing capture.** New handwriting is written in SaveSphere ink on the Galaxy S25 Ultra (32-SS4), not in Samsung Notes. A note still created in Samsung Notes can be shared to DUDE as a PDF through the share sheet.
- **Historical import.** Samsung Notes has no export API. The owner exports notes in bulk as PDF from the app and imports the files ([PD-132](../delivery/PHASE32SS_PLAN.md)).
- **Fidelity.** Each note becomes a `file` item with the PDF as its original (not a document type: the item types are `note`, `file`, `bookmark` and, from 32-SS4, `canvas`). Handwriting is kept visually, exactly as it appears in the PDF, and is made searchable by OCR and handwriting recognition; in 32-SS4 it is not converted into editable ink, and the page is still shown as the PDF. Typed text is indexed from the PDF text layer where the export has one (extracted with `pdfjs-dist` in 32-SS3); pages without a text layer are badged "awaiting text recognition" until 32-SS4 recognizes them ([PD-197](../delivery/PHASE32SS3_PLAN.md), [PD-198](../delivery/PHASE32SS3_PLAN.md)). **The fidelity pass (decided in [PD-231](../delivery/PHASE32SS4_PLAN.md#pd-231--the-samsung-notes-pdf-fidelity-pass)):** a render-check harness renders every page of the owner's real exports with pdf.js and records page count, size and blank-page anomalies. Where the Milestone 964 spike says go, vector recovery reads each page's operator list, groups the pen paths into strokes and keeps them as a hidden derived ink layer for that page, which goes to the Windows ink recognizer for better recognition; a page whose recovery fails goes to OCR as a rendered image. Every handwritten page then leaves "awaiting text recognition" as recognized, recognized with low confidence, or "not recognizable" with a reason, shown as the item's badge outcome.
- **Preserved.** Page appearance, the note title (where it survives as the file name), and the export file's timestamps. Original creation dates, folders and tags are kept only where the export carries them.
- **Limitations.** Ink is not editable after import: copying the recovered strokes into a new editable note ("Edit as ink") is a later PD-140 candidate, not built in 32-SS4; a best-effort `.sdocx` vector parser is a later stretch item, not a commitment ([PD-132](../delivery/PHASE32SS_PLAN.md), [PD-231](../delivery/PHASE32SS4_PLAN.md)).
- **Phase.** PDF import and text-layer extraction in 32-SS3 (each note is a `file` item with the PDF as the original); OCR, the fidelity pass (render checks against the owner's real exports, vector recovery and handwriting recognition for search) and the backfill of unrecognized pages in 32-SS4 (Milestones 984 to 989; the owner's real-export run is a guided acceptance step, PD-237).

### Evernote

- **Ongoing capture.** None; SaveSphere replaces Evernote for new notes.
- **Historical import.** ENEX files exported from Evernote, one or more per notebook.
- **Fidelity.** ENML note bodies are converted to SaveSphere rich text. Resources (images, PDFs, other files) become attachments placed where the note referenced them. Content that has no rich-text equivalent is kept as an attachment or flagged in the report.
- **Preserved.** Title, tags, created and updated times, source URL and other note attributes where the export contains them; the notebook, mapped from the export file the owner chose.
- **Limitations.** Anything Evernote leaves out of ENEX (for example, some newer note features) cannot be imported.
- **Phase.** 32-SS3.

### OneNote

- **Ongoing capture.** None; SaveSphere replaces OneNote.
- **Historical import.** Microsoft Graph, with the owner's grant. The owner is not sure which account holds the old school notebooks, so the importer works with both personal and work or school accounts ([PD-197](../delivery/PHASE32SS3_PLAN.md)). Notebooks the Graph API cannot reach (for example, ones stored only on a local disk) must first be moved to the owner's OneDrive.
- **Fidelity.** Notebooks map to SaveSphere notebooks, and sections and section groups map to collections. Page HTML is converted to rich text; embedded images and files become attachments.
- **Preserved.** Page titles, created and modified times, section hierarchy, and ink as far as Graph returns it. Ink fidelity depends on what Graph exposes for each page: where it returns ink data it is kept as a source attachment and the page is also kept visually; where it does not, the import report says so.
- **Limitations.** Graph throttling and page-content limits make large notebooks slow; the import is resumable and reports pages it could not fetch.
- **Phase.** 32-SS3.

### WhatsApp

- **Ongoing capture.** The owner's single-participant group is used as a "messages to self" channel. Items are saved from it through the Android share sheet (sharing a message, link or media item to DUDE), or by copying text into quick capture. There is no WhatsApp API for personal messages, and SaveSphere never reads notifications ([PD-132](../delivery/PHASE32SS_PLAN.md)).
- **Historical import.** WhatsApp's own chat export: the message text file, with or without the media files, shared to DUDE or uploaded as a zip.
- **Fidelity.** One conversation note per chat: a structured body with one heading per message group (sender and time as text), the raw export as an `original` attachment, and media as attachments linked to their messages. The locale's date format is detected. Links found in messages become bookmarks for dedupe and search ([PD-182](../delivery/PHASE32SS3_PLAN.md)).
- **Preserved.** Message order, timestamps, sender names, and media included in the export.
- **Limitations.** The export is per chat, its date and time format depends on the phone's locale, and WhatsApp limits how many recent messages one export includes (fewer when media is included). Older messages beyond that limit are not recoverable through this path.
- **Phase.** 32-SS3.

### Microsoft Teams

- **Ongoing capture (default).** Copy a message into quick capture, share it, or forward it by mail to `save@<domain>`. This is the default on the employer-managed office PC ([PD-127](../delivery/PHASE32SS_PLAN.md)).
- **Ongoing capture (Graph).** The owner may connect an employer tenant through Graph and SaveSphere polls the owner's self-chat as a capture channel. This is a first-class channel in 32-SS3 ([PD-192](../delivery/PHASE32SS3_PLAN.md), [PD-193](../delivery/PHASE32SS3_PLAN.md)) but never automatic: connecting is the owner's explicit act with an employer-policy reminder, and tenant consent policy can block it.
- **Historical import.** The self-chat history through Graph and a personal Teams data export, where Microsoft offers one for the account, imported as conversation notes with shared files as attachments. Forwarded mail goes through the mail pipeline.
- **Preserved.** Message text, timestamps and attachments where the source provides them.
- **Limitations.** Work accounts usually cannot export their own chats; for them, the forward/copy path and Graph are the only routes.
- **Phase.** 32-SS3.

### Instagram

- **Ongoing capture.** Reels and posts are shared from the Instagram app to DUDE through the share sheet. The owner's current habit (sending reels to a second Instagram account) can be replaced by sharing straight to DUDE. Each share becomes a bookmark with metadata; "Archive original" applies as described under [Archive original](#archive-original-yt-dlp).
- **Historical import.** Instagram's "Download your information" archive, requested in JSON format where Instagram offers the choice. Saved posts become bookmarks, and the direct-message thread with the second account becomes a conversation note whose reels become bookmarks.
- **Preserved.** Links, captions, timestamps and included media where the archive contains them.
- **Limitations.** Instagram often returns little metadata to an anonymous fetch, so titles and thumbnails may be missing. The archive is prepared by Instagram asynchronously, and its download link expires.
- **Phase.** 32-SS3.

### TikTok

- **Ongoing capture.** "Share → DUDE" or "Copy link" followed by quick capture. Short links are resolved through the SSRF-safe fetcher and stored with their final URL; in the archive import they are resolved by a throttled fetcher job.
- **Historical import.** TikTok's "Download your data" archive, requested in JSON format where TikTok offers the choice. Favorites and liked videos become bookmark items, tagged by list.
- **Preserved.** Video links and the dates they were saved, where the archive contains them.
- **Limitations.** As with Instagram, metadata is best effort and the archive is prepared asynchronously.
- **Phase.** 32-SS3.

### Email

- **Ongoing capture.** Forwarding to `save@<domain>`, a Gmail label, an Outlook/Microsoft 365 folder or category through Graph, and one IMAP folder, as listed under [Capture channels](#capture-channels). The trigger is a label or folder the owner applies, with read-only scopes.
- **Historical import.** `.mbox` archives (for example from Google Takeout) and `.eml` files ([PD-132](../delivery/PHASE32SS_PLAN.md)). Other archive formats are not in the decided importer list; mail in them can be reached through the API channels instead.
- **Fidelity.** Messages are grouped into threads, and a thread is one note. Each message keeps its headers, its text and sanitized HTML body (rich text), and its attachments as attachments; the raw `.eml` is kept as an `original` attachment.
- **Preserved.** Sender, recipients, subject, dates and message IDs (also used as source IDs), and thread structure.
- **Phase.** 32-SS3.

### Files and folders

- **Ongoing capture.** Watched folders on each desktop (see [Capture channels](#capture-channels)) and drag-and-drop or upload anywhere.
- **Historical import.** Bulk import of a folder or zip from any of the owner's desktops and laptops. The folder structure maps to collections; `.md` files become notes and every other file becomes a file item, with text extracted for search from PDF text layers, HTML, email, Markdown, plain text and code. DOCX and EPUB extraction and thumbnails are deferred ([PD-198](../delivery/PHASE32SS3_PLAN.md)); OCR arrives in 32-SS4.
- **Markdown folders.** Front matter goes into tags, title and a `source_meta` column (matching keys are promoted into properties by an idempotent job when 32-SS5 delivers them, PD-244), `[[wikilinks]]` and relative links become links, and referenced files become attachments, so a folder written by Obsidian or VS Code arrives connected.
- **Preserved.** File names, folder paths, modification times and content hashes.
- **Phase.** 32-SS3.

### Anki decks (32-SS5)

Decided in [PD-250](../delivery/PHASE32SS5_PLAN.md); not built.

- **Ongoing capture.** None: cards are made in SaveSphere ("Make flashcards from this note") or imported.
- **Historical import.** `.apkg` and `.colpkg` files go through the import framework (stage, preview, commit, report). Basic, reversed and cloze note types map to flashcard items; other note types are imported as basic cards with a report line. Review history is mapped to the card review log where the schema allows, and otherwise the cards start new. Media is imported as attachments. The deck becomes a deck collection.
- **Hostile input.** The parser (the SS3 zip and SQLite readers) never executes Anki templates or scripts and never renders card HTML; fields are sanitized to Markdown. Limits: 200 MB compressed, 500 MB expanded, 50,000 notes and 10,000 media files, no path outside the staging directory, and nothing written before commit. An archive with a newer schema, a malformed `media` map or a zip bomb is refused within those limits.
- **Export.** A deck exports to `.apkg` (basic, reversed and cloze, media and the review history as Anki revlog) and to a plain Markdown or CSV list; the exporter is round-trip tested through the importer, and opening the file in real Anki desktop is an owed pass.
- **Vault.** Cards are never created from the vault.
- **Phase.** 32-SS5 (Milestone 1019; the hostile-archive corpus is proved at spike 1005).

### Browser bookmarks and web pages

- **Historical import.** Netscape bookmark HTML, the export format of all major browsers. The folder hierarchy maps to collections, and each bookmark becomes a `bookmark` item whose metadata is fetched in the background.
- **Ongoing capture.** Page links arrive through the share sheet, quick capture and the ingest API. A browser clipper may later come with the [Phase 38 browser extension](../delivery/ROADMAP.md#phase-38); it is a roadmap item, not part of this program.
- **Phase.** 32-SS3.

## The import framework

Every importer uses one framework ([PD-132](../delivery/PHASE32SS_PLAN.md), [PD-197](../delivery/PHASE32SS3_PLAN.md)). The ten importers are Samsung Notes PDF, Evernote ENEX, OneNote through Graph, WhatsApp, Teams, Instagram, TikTok, mbox and eml, folders of files and Markdown, and browser bookmarks; 32-SS5 adds an Anki `.apkg` importer through the same framework (PD-250, [Anki decks](#anki-decks-32-ss5)). Nothing reaches the owner's knowledge base until the owner commits.

1. **Upload and stage.** The export archive or files are uploaded with resumable chunked uploads (or a desktop folder pick that uploads its files), or fetched through Graph for OneNote and Teams. An import record is created for this run.
2. **Parse in the background.** A memory-limited worker job (`import.parse`) on the Hub's durable queue parses the source into staging tables, a staging set of items, attachments, tags and links, with progress shown on the jobs view.
3. **Preview.** The owner sees counts by type, a sample of converted items, and warnings (unmapped content, missing attachments, unreadable entries) before anything is applied.
4. **Commit in batches.** Staged items are written through the normal write path, so they get versions, search indexing and processing like any other item, at most 500 items per transaction with documents split into 64 KiB transactions. Batches let a large import make visible progress and resume after an interruption.
5. **Report.** The report lists what succeeded, what failed and why, and what was skipped.

Rules that apply to every importer:

- **Source IDs make re-runs safe.** Every item records its source identifier. Re-running an import skips unchanged items and applies changed ones as new versions, so earlier content stays in history ([PD-130](../delivery/PHASE32SS_PLAN.md)); it never creates duplicates.
- **The original archive is kept** as an attachment on the import record, so a later, better importer can re-read it.
- **Review collection and source tag.** Imported items carry a tag naming their source and are placed in an "Import: <source> <date>" collection (a review collection, not the inbox), in addition to any notebook or collection mapped from the source's own structure. They skip the inbox; one inbox entry, with reason `import-report`, links to the import report ([PD-197](../delivery/PHASE32SS3_PLAN.md)).
- **Resumable and cancellable.** An interrupted import resumes from its last committed batch. Cancelling during staging discards the staging set; cancelling during commit stops after the current batch and reports what was committed.
- **Nothing before commit.** Staging data is not searchable, not synced, not exported and not sent to AI until it is committed.
- **Hostile archives are bounded.** Decompressed size, entry count and path depth are capped, and zip-slip and absolute paths are refused.
- **Screens.** The import and export screens are on Hub web under Settings > SaveSphere > Import and export, and include the DUDE-format export and import screens that 32-SS2 did not build. **Planned (32-SS6, [PD-286](../delivery/PHASE32SS6_PLAN.md#pd-286--export-and-data-integrity)):** annotations and comments in export format 2 (the format itself is built, Milestone 1086), notebook-scoped export, and export and import screens on desktop and Android.

## Deduplication

- **Exact duplicates** are detected at capture and import time by content hash (the blob store's SHA-256), normalized URL (scheme and host lowercased, default ports, fragments and a closed list of tracking parameters such as `utm_*`, `fbclid`, `gclid` and `igsh` removed, known short links resolved to their final URL), Message-ID for mail, and source ID for importers ([PD-185](../delivery/PHASE32SS3_PLAN.md)). The same idempotency key is a retry and returns the first receipt. A different key with the same dedupe key creates **no new item**: the Hub records the new channel, source and time on the original, puts the original back in the inbox with reason `duplicate` and a "Duplicate of an existing item" badge, and appends any text the new capture carries as a dated "Captured again" block.
- **Near-duplicate suggestions** (the same article from two URLs, a reworded note, a re-exported PDF) come from AI in [Phase 32-SS5](../delivery/PHASE32SS5_PLAN.md) and appear as inbox suggestions ("this looks like X", with a diff and the existing merge-by-hand flow; [PD-257](../delivery/PHASE32SS5_PLAN.md)). They need an enabled AI provider and are never applied automatically.
- **Nothing is merged automatically.** AI never deletes or merges items ([PD-134](../delivery/PHASE32SS_PLAN.md)); the owner decides what to do with a flagged duplicate.

## Inbox and triage

Decided in [PD-183](../delivery/PHASE32SS3_PLAN.md). The inbox is an untriaged flag on items, not a separate store: `inbox_at` (set means untriaged), `inbox_reason` (a closed set of `capture`, `duplicate`, `needs-review` and `import-report`) and `snoozed_until`.

- **What enters.** Every capture from any channel; conflict copies and deleted-edit items (reason `needs-review`, folded in from the interim Needs review list); an original that a duplicate capture bumped. Items the owner creates in the app and imported items do not.
- **How an item leaves.** Filing it into a notebook, adding a tag, archiving, trashing or pressing **Done** clears the flag; every action has a bulk form. Snooze hides an item until a date, and the filter applies it when the inbox is listed.
- **The view.** Newest first, with filters on source channel, type and date, tabs **All**, **Duplicates** and **Needs review**, and a **Waiting to upload** section for captures still in a local queue. From 32-SS5 it also shows AI suggestions to accept, edit or reject ([PD-134](../delivery/PHASE32SS_PLAN.md), [PD-257](../delivery/PHASE32SS5_PLAN.md)); an owner's choice pins that field against later AI changes. The desktop and Android clients get their own inbox view with the same triage actions and a "convert to task" action ([PD-261](../delivery/PHASE32SS5_PLAN.md)).
- **Replicas.** `inbox_at` and `snoozed_until` are last-writer-wins metadata, so desktop and Android can triage offline.

The inbox count and a Quick capture panel appear on DUDE Home ([PD-125](../delivery/PHASE32SS_PLAN.md)). The [SaveSphere product specification](SAVESPHERE_PRODUCT_SPEC.md) has the full triage behavior.

## Portability channels out

Capture brings content in; two channels take it back out in open form ([PD-133](../delivery/PHASE32SS_PLAN.md)), and 32-SS5 adds a third for flashcard decks:

- **Markdown mirror.** A desktop can mirror chosen notebooks (or all of them) into a folder the owner chooses, as Markdown with front matter plus the original attachments, with the engine in Electron main so it works offline ([PD-195](../delivery/PHASE32SS3_PLAN.md)). Edits made in Obsidian or VS Code come back as new versions through a three-way merge; conflicts produce conflict files and never overwrite. A file deleted on disk moves its item to the SaveSphere trash, and a trashed item sends its file to the Windows Recycle Bin. Mirror writes run under a standing authorization the owner grants per folder, as required by the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract), and the mirror never deletes outside its folder. **One exception** (32-SS6, Milestone 1116): when an item is moved to the vault or purged, the unchanged files the mirror wrote for it are permanently deleted, because the Recycle Bin would keep the plain text; a file the owner edited is kept and reported. The Linux laptop gets no mirror before Phase 39 ([PD-127](../delivery/PHASE32SS_PLAN.md)). The mirror never contains vault content.
- **External-editor round-trip.** On Windows desktops, **Open in external editor** writes a Markdown copy to a DUDE-owned temporary folder, opens it in the default application and brings each save back as a new version through the mirror's merge path; the session ends when the item is closed or after 24 hours idle ([PD-196](../delivery/PHASE32SS3_PLAN.md)). The Android `ACTION_EDIT` half of [PD-133](../delivery/PHASE32SS_PLAN.md) moved out of 32-SS3 by a dated PD-140 entry.

- **Anki export (32-SS5, [PD-250](../delivery/PHASE32SS5_PLAN.md)).** A deck exports to `.apkg` or to a Markdown or CSV list, described under [Anki decks](#anki-decks-32-ss5).

The [SaveSphere architecture](SAVESPHERE_ARCHITECTURE.md) defines the mirror's file layout, change detection and conflict semantics. The full export is described in the [SaveSphere product specification](SAVESPHERE_PRODUCT_SPEC.md).

## Security notes for capture

- **Ingest tokens.** Stored hashed on the Hub and shown once at creation. Each has a name, scopes (`ingest:capture`, `ingest:upload`, `ingest:mail`; a token minted before 32-SS3 never gains one), an optional expiry and a last-used time, and can be revoked on its own, from Settings > SaveSphere > Capture tokens. A browser extension may call the ingest routes with a bearer token only from an owner-allowlisted exact extension origin; the Hub answers CORS for that origin alone ([PD-189](../delivery/PHASE32SS3_PLAN.md)). Tokens authenticate only through a bearer header on `/api/v1/ingest/…`, never through cookies, and have their own rate limits ([PD-119](../delivery/PHASE32SS_PLAN.md)). A token can never reach the vault or perform a step-up action ([PD-138](../delivery/PHASE32SS_PLAN.md)). Creation, use and revocation are audited, and the token is never logged.
- **Mail.** Only mail from the owner's allowlisted sender addresses is accepted, and it must pass DKIM verification by the Hub with SPF and DMARC taken from Cloudflare's authentication results. Everything else is dropped without becoming a capture, and rejections are counted and audited. Changes to the allowlist are audited.
- **Third-party grants.** Gmail, Graph and IMAP credentials are Hub secrets: never logged, never sent to clients, and revocable from settings. Each grant uses the narrowest scope that serves its channel.
- **SSRF-safe fetcher.** All server-side fetches of captured URLs go through one fetcher on the Hub:
  - only `http` and `https`, on ports 80 and 443;
  - DNS is resolved by the fetcher, and private, loopback, link-local, CGNAT (`100.64.0.0/10`), multicast, unspecified and cloud-metadata addresses (such as `169.254.169.254`) are blocked, including their IPv6 forms, IPv4-mapped IPv6 and NAT64 addresses, unique-local and link-local IPv6 ranges, and decimal, octal and hex address literals; one blocked address among the answers refuses the fetch;
  - the connection goes to the checked IP, so a second DNS answer cannot swap the target (DNS-rebinding defense);
  - redirects are followed manually, and every hop is checked again;
  - response size, total time and redirect count are limited (at most 5 redirects, 10 s in total, 5 MiB for HTML, 5 MiB per image, 512 KiB per icon);
  - no cookies or credentials are sent, a generic user agent is used, and every blocked fetch is audited.
  - The fetcher is the shared `apps/hub/src/net/safe-fetch/` module that the S3 backup destination also uses ([PD-190](../delivery/PHASE32SS3_PLAN.md)). `yt-dlp` is the one exception that makes its own connections (see [Archive original](#archive-original-yt-dlp)).
- **Uploads.** File type is detected from content, not from the extension or the declared MIME type. Per-type and global size limits apply. Captured HTML is sanitized before it is stored or rendered, and user files are served as downloads or through generated previews, never as active content on the owner's origin.
- **Captured content is data.** Anything captured or imported may contain text written to manipulate an AI. It is always passed to models as delimited data, never as instructions, and the Copilot has no tool that writes, fetches, sends or opens the vault ([PD-136](../delivery/PHASE32SS_PLAN.md)). At most, injected text can produce a suggestion the owner rejects.
- **Employer data.** Employer content enters SaveSphere only through the owner's manual actions or an employer-tenant Graph connection the owner makes deliberately ([PD-127](../delivery/PHASE32SS_PLAN.md) as amended, [PD-193](../delivery/PHASE32SS3_PLAN.md)); a per-device Work device setting labels such captures with the source `work` and shows the employer-policy reminder before watched folders, the mirror or a Graph connection is turned on.
- **Local queues.** The Hub web capture queue is encrypted at rest with a per-browser non-extractable key and tagged with a hash of the owner ID; sign-out with unsent captures offers Upload now, Export as a file or Discard and sign out ([PD-187](../delivery/PHASE32SS3_PLAN.md)).
