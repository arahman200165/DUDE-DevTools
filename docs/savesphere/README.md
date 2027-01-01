# SaveSphere

SaveSphere is the owner's personal knowledge system inside DUDE: one place to capture, preserve, organize and find anything the owner decides to keep, whatever its source or format. It also replaces Samsung Notes, Evernote and OneNote for everyday typed notes, handwriting, PDF annotation and canvases. It is not a separate product or stack; it runs on the owner's own Hub, is reached over the owner's own domain, and reuses DUDE's Hub, identity, sync, backup, desktop app, Android app and design system.

**Status:** Phase 32-SS1 (the Hub platform) is built, complete at Milestone 855 with its live passes owed ([plan and as-built summary](../delivery/PHASE32SS1_PLAN.md#ss1-as-built-summary), [acceptance](../delivery/PHASE32SS1_ACCEPTANCE.md)) and Phase 32-SS2 (the Notes Core) is built, complete at Milestone 888 with its live passes owed ([plan and as-built summary](../delivery/PHASE32SS2_PLAN.md#ss2-as-built-summary), [acceptance](../delivery/PHASE32SS2_ACCEPTANCE.md)); Phase 32-SS3 (Capture and Inbox) is built, complete at Milestone 924 (2026-12-12) with the owner's real-export runs and its live passes owed ([plan and as-built summary](../delivery/PHASE32SS3_PLAN.md#ss3-as-built-summary), [acceptance](../delivery/PHASE32SS3_ACCEPTANCE.md)); Phase 32-SS4 (Ink and PDF) is **built**, Milestones 962 to 997 (2026-12-10 to 2026-12-13, decisions PD-217 to PD-239): four spikes (963 to 966) and four gated tracks (ink and hybrid notes, PDF and scanner, recognition, canvas) ([plan and as-built summary](../delivery/PHASE32SS4_PLAN.md#as-built-summary)). **Its closure is gated on the physical device passes** (a Galaxy S25 Ultra, a Galaxy Tab with S Pen and a Windows pen device), the owner's real Samsung Notes export and the other owed proofs, none of which has been run ([acceptance](../delivery/PHASE32SS4_ACCEPTANCE.md)); what is built is built, specced and gated, and not run on a device. Phase 32-SS5 (Structure and Copilot) is **built** (Milestones 1000 to 1047, 2026-12-13 to 2026-12-18; decisions PD-242 to PD-267; five spikes and four gated tracks, Structure and then AI and Copilot; [plan and as-built summary](../delivery/PHASE32SS5_PLAN.md#as-built-summary), [acceptance](../delivery/PHASE32SS5_ACCEPTANCE.md)) at a green automated gate; nothing in it has run on a device, a real mail account or a real provider. 32-SS6 (sharing and SaveSphere wrap-up; decisions PD-268 to PD-295, Milestones 1048 to 1118; [plan](../delivery/PHASE32SS6_PLAN.md), approved 2026-12-29) is **built** through Milestone 1116 ([as-built summary](../delivery/PHASE32SS6_PLAN.md#as-built-summary)); its sharing gate is **not passed** until the owner's OWED-SHARE-OUTSIDE pass is run, and the release declaration waits for the owner's passes ([Turning sharing on](SHARING_SETUP.md), [acceptance](../delivery/PHASE32SS6_ACCEPTANCE.md)). There is one SaveSphere release declaration, at the end of 32-SS6 and including sharing, made only when every owed pass is run or waived ([PD-294](../delivery/PHASE32SS6_PLAN.md#pd-294--closure-and-release), which changes PD-117 and PD-265's timing). [Capture and Import](CAPTURE_AND_IMPORT.md) describes what 32-SS3 built and what 32-SS4 decided for capture. Statements in this folder about the platform, the notes core, capture and ink, PDF, recognition and the canvas describe the as-built product where they are marked "as built" and the plan otherwise; the SS1 to SS4 as-built summaries are the authority where they differ. Where this folder describes 32-SS5 as decided or planned, the [32-SS5 as-built summary](../delivery/PHASE32SS5_PLAN.md#as-built-summary) is the authority where they differ; where it calls 32-SS6 work planned or not built, the [32-SS6 as-built summary](../delivery/PHASE32SS6_PLAN.md#as-built-summary) is the authority.

Read [the master PRD](../DUDE_PRD.md) first. Product direction and invariants live there; the [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md) (PD-116–PD-140) govern the program, and the documents in this folder own the detailed SaveSphere contracts within them.

Related: [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md) · [Roadmap: SaveSphere program](../delivery/ROADMAP.md#savesphere-program) · [DUDE Product Specification](../product/PRODUCT_SPEC.md) · [DUDE UX Specification](../product/UX_SPEC.md) · [Data, Persistence and Synchronization](../architecture/DATA_SYNC_ARCHITECTURE.md) · [DUDE Security Architecture](../architecture/SECURITY_ARCHITECTURE.md) · [Decision Log](../history/DECISION_LOG.md#savesphere-program-decision--2026-10-25).

## Contents

- [Documents](#documents)
- [Authority](#authority)
- [Phase map](#phase-map)
- [Glossary](#glossary)
- [Reading order](#reading-order)

## Documents

| Document | Owns | Link |
|---|---|---|
| SaveSphere Product Specification | Vision and principles, target journeys, surfaces and offline behavior, the domain model, editing, organization, search and the Copilot, reminders, preservation and history, the vault, sharing, scope ceilings and product-level acceptance themes | [SAVESPHERE_PRODUCT_SPEC.md](SAVESPHERE_PRODUCT_SPEC.md) |
| Capture and Import | Every capture channel, the ingest API and its tokens, email capture, the per-source importer catalog, the import framework (stage, preview, commit, report), dedupe and idempotency | [CAPTURE_AND_IMPORT.md](CAPTURE_AND_IMPORT.md) |
| SaveSphere Architecture | Hub provisioning, the SaveSphere content store, indexes, blob store, job queue and processing pipeline, replicas and Yjs merge, the AI provider interface, the Markdown mirror, the vault's encryption, and how SaveSphere uses the shared Hub contracts | [SAVESPHERE_ARCHITECTURE.md](SAVESPHERE_ARCHITECTURE.md) |
| Turning sharing on | The owner's setup steps for sharing: storage, ingress, the Google client, the switch, invites, pausing and troubleshooting | [SHARING_SETUP.md](SHARING_SETUP.md) |
| SaveSphere program decisions | The dated decisions PD-116–PD-140, the phase map, the open items each phase decides, and per-phase deviations. The per-phase plans (for 32-SS4, [PD-217–PD-239](../delivery/PHASE32SS4_PLAN.md); for 32-SS5, [PD-242–PD-267](../delivery/PHASE32SS5_PLAN.md); for 32-SS6, [PD-268–PD-295](../delivery/PHASE32SS6_PLAN.md)) refine them | [PHASE32SS_PLAN.md](../delivery/PHASE32SS_PLAN.md) |

## Authority

1. [The master PRD](../DUDE_PRD.md) governs product direction, durable boundaries and architectural invariants. SaveSphere changes none of the [Durable Product Boundaries](../DUDE_PRD.md#durable-product-boundaries).
2. The [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md) govern the program. A capability enters scope only through a dated decision added there and to the roadmap ([PD-140](../delivery/PHASE32SS_PLAN.md)); a phase description never implies one.
3. The specifications in this folder sit at the product and architecture level for SaveSphere. They elaborate the decisions and must not contradict them; where a detail is unspecified, it is decided when the relevant phase is planned and recorded in the plan.
4. The existing DUDE specifications keep authority over every contract SaveSphere shares with the rest of DUDE: [Data, Persistence and Synchronization](../architecture/DATA_SYNC_ARCHITECTURE.md) for authority, scopes, sync, Yjs documents and backup; [DUDE Security Architecture](../architecture/SECURITY_ARCHITECTURE.md) for identity, credentials, exposure, step-up and the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract); [DUDE UX Specification](../product/UX_SPEC.md) for appearance, navigation and accessibility.
5. [Quality and Release](../delivery/QUALITY_AND_RELEASE.md) governs acceptance and holds the formal [SaveSphere First Release Definition of Done](../delivery/QUALITY_AND_RELEASE.md#savesphere-first-release-definition-of-done--all-planned). The [Roadmap](../delivery/ROADMAP.md#savesphere-program) governs sequencing.

## Phase map

The phases run strictly in order after Phase 31J; Phase 32 begins after 32-SS6. The one SaveSphere release declaration comes at the end of 32-SS6 and includes sharing ([PD-294](../delivery/PHASE32SS6_PLAN.md#pd-294--closure-and-release)).

| Phase | Delivers |
|---|---|
| [32-SS1](../delivery/ROADMAP.md#phase-32-ss1) Hub Platform (**built**; live passes owed) | Provisioning wizard and embedded storage and services, Google sign-in with linked accounts, bare-domain hosting, managed Cloudflare Tunnel, sign-in gating for the whole domain, resumable chunked uploads, durable job queue, backup v2, the cached Hub-offline state |
| [32-SS2](../delivery/ROADMAP.md#phase-32-ss2) Notes Core | Item model, notebooks, collections, tags, links and backlinks, rich-text editor on Yjs, attachments, tiered history and trash, full-text search, the vault, desktop and Android replicas, web read cache, export, the `/savesphere` destination and Home panels |
| [32-SS3](../delivery/ROADMAP.md#phase-32-ss3) Capture and Inbox (built, complete at Milestone 924; [plan and as-built summary](../delivery/PHASE32SS3_PLAN.md#ss3-as-built-summary), [acceptance](../delivery/PHASE32SS3_ACCEPTANCE.md)) | Every capture channel, the `bookmark` type and the inbox, the import framework and ten importers, dedupe, the SSRF-safe link and metadata fetcher, the video archive toggle, watched folders, the Markdown mirror, the external-editor round-trip on Windows desktops |
| [32-SS4](../delivery/ROADMAP.md#phase-32-ss4) Ink and PDF (**built, closure gated on physical passes**; decisions PD-217 to PD-239, Milestones 962 to 997; [plan and as-built summary](../delivery/PHASE32SS4_PLAN.md#as-built-summary), [acceptance](../delivery/PHASE32SS4_ACCEPTANCE.md)) | Pen ink on every pen-capable surface (Android, Windows and Hub web), hybrid ink and text with inline images, a pdf.js viewer and a separate PDF annotation layer with "Export annotated copy", the Android document scanner, an infinite canvas with live item cards, handwriting recognition and OCR for search (local engines, the cloud slot empty), replica search over derived text, the Samsung Notes PDF fidelity pass |
| [32-SS5](../delivery/ROADMAP.md#phase-32-ss5) Structure and Copilot (**built, first-release declaration gated on the owed passes**; decisions PD-242 to PD-267, Milestones 1000 to 1047; [plan and as-built summary](../delivery/PHASE32SS5_PLAN.md#as-built-summary), [acceptance](../delivery/PHASE32SS5_ACCEPTANCE.md)) | Types (owner-defined types as rows on base kind `note`), eight property kinds with formulas and rollups, five database views, saved searches and smart collections, tasks with recurrence and reminders, the journal, flashcards with `ts-fsrs` and Anki `.apkg` interchange, the graph, the AI provider interface and broker (a local OpenAI-compatible endpoint and Anthropic cloud, spend cap default zero), the processing pipeline, local embeddings and Hub-only hybrid search, whisper.cpp transcription, suggest-first confidence-gated organization, the Copilot Ask panel with saved threads, deterministic resurfacing, content-free notification channels (local alarms and toasts, an email digest, no push service), the carried SS4 items (`FLAG_SECURE`, desktop vault IPC and purge, the desktop and Android inbox); its release checklist (PD-265) feeds the single declaration at the end of 32-SS6 |
| [32-SS6](../delivery/ROADMAP.md#phase-32-ss6) Sharing and wrap-up (**sharing built, gate not passed; wrap-up not built**; [plan](../delivery/PHASE32SS6_PLAN.md), [acceptance](../delivery/PHASE32SS6_ACCEPTANCE.md)) | Invited Google guests with capability presets, guest editing and presence, anchored comments, public read-only links, share management on Hub web, desktop and Android; then every open SaveSphere code gap, the owner's passes (run or waived) and the release declaration |

## Glossary

- **Item.** Any SaveSphere entry: a note, document, file, bookmark, task, journal entry, flashcard, person, event or an entry of an owner-defined type. Every item has a stable ID that survives renames and moves.
- **Type.** What kind of item something is. Built-in types and owner-defined types are both data, not hard-coded schema, and each carries a set of properties.
- **Property.** A typed field on an item (text, number, date, select, link to another item and similar kinds), defined by the item's type.
- **Notebook.** A named container the owner files items into. It holds items by reference, so an item can sit in several.
- **Collection.** A named grouping of items, also by reference. A smart collection is defined by a saved query rather than by hand.
- **Tag.** A free-form label on an item, independent of notebooks and collections.
- **Link / backlink.** A connection from one item (or block) to another: a typed link, a `[[wikilink]]` or a mention. A backlink is the same link seen from its target.
- **Capture.** Saving something into SaveSphere from any channel (quick capture, share sheet, email, ingest API, watched folder, upload) without first deciding where it belongs.
- **Inbox.** The triage view for captures that are not yet filed and for AI suggestions (from 32-SS5 every proposal lands here by default, and is applied automatically only where the owner has opted in behind a confidence threshold).
- **Original.** The file, message or archive exactly as captured or imported. Originals are never thinned, replaced or modified.
- **Derived artifact.** Content produced from an original and stored alongside it: extracted text, OCR, recognized handwriting, transcripts, thumbnails, previews and summaries.
- **Version.** A saved state of an item in its history. Versions are kept in tiers; restoring one applies it as a new forward edit.
- **Vault.** The step-up protected area for sensitive notes, files and structured records, encrypted at rest on the Hub with its own key and excluded from AI, indexing, the mirror, ingest, sharing and (by default) export.
- **Mirror.** A desktop folder holding SaveSphere as Markdown files with front matter and original attachments, kept in sync both ways.
- **Ingest token.** A scoped credential for the capture API at `/api/v1/ingest/…`, which accepts these tokens only and never cookies. Ingest tokens never reach the vault; their scopes are defined in [Capture and Import](CAPTURE_AND_IMPORT.md).
- **Guest.** A named Google account the owner invites, from 32-SS6, to selected items, notebooks, smart collections, views or task lists, with the capabilities of a preset (Viewer, Commenter, Editor, Full collaborator or the owner's own).
- **Public link.** A read-only, revocable link to shareable content, from 32-SS6, expiring after 30 days unless the owner sets otherwise.
- **Comment.** From 32-SS6, a thread on an item or anchored in note text, PDF, ink or canvas; public links never show comments.
- **Copilot.** The Personal Knowledge Copilot: search, questions answered with verified citations, summaries, related items and resurfacing, all over the owner's own content.
- **Resurfacing.** Bringing back forgotten but relevant items to the owner's attention.
- **Provisioning.** The Hub setup wizard step that creates, and the Hub then supervises, SaveSphere's storage tiers and services; it is re-runnable and reports each component's status.

## Reading order

1. [The master PRD](../DUDE_PRD.md), for DUDE's boundaries and invariants.
2. [SaveSphere program decisions](../delivery/PHASE32SS_PLAN.md), for what is decided and what is still open.
3. [SaveSphere Product Specification](SAVESPHERE_PRODUCT_SPEC.md), for what the owner gets.
4. [Capture and Import](CAPTURE_AND_IMPORT.md), for how content arrives.
5. [SaveSphere Architecture](SAVESPHERE_ARCHITECTURE.md), for how the Hub and clients deliver it.
6. The [Roadmap entries](../delivery/ROADMAP.md#savesphere-program) for the phase being planned, then the shared DUDE architecture specifications that phase touches.
