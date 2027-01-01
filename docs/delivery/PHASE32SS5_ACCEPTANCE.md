# Phase 32-SS5 implementation and acceptance evidence

**Status: the build is complete and gated (Milestones 1000-1047, 2026-12-13 to 2026-12-18); the first-release declaration is gated on the owed passes below, none of which has been run.** SaveSphere Structure and Copilot is built: owner-defined types, properties, formulas and rollups, the five database views, saved searches and smart collections; tasks with recurrence and reminders, the journal, flashcards with Anki interchange, the graph; the AI provider interface and broker with a local and a cloud adapter, the processing pipeline, the on-host embedding model and hybrid search, local transcription, cloud recognition and confidence-gated organization; the Copilot, summaries and related items, resurfacing and the notification channels (desktop toasts, Android local alarms, the email digest); and the four items carried from 32-SS4 (`FLAG_SECURE` on the Android vault screens, the desktop vault IPC, desktop purge and the inbox on desktop and Android). The track gates and the exit suites are green for everything that ran on this machine, and every figure below is from the plan's gate records. **Nothing has run on a physical Android device, a real toast, a real alarm, a real Gmail or Microsoft 365 account, a real Anthropic key, a real Ollama or LM Studio, the Anki desktop application or AnkiDroid, a packaged Hub under its service account, the whole Docker runtime stage or the PD-255 reference Hub host.**

**Per [PD-265](PHASE32SS5_PLAN.md#pd-265--closure-and-the-first-release-gate), unlike 32-SS4, the physical and live passes do not gate this phase's BUILT status: 32-SS5 is BUILT because its automated exit gate is green. They gate the first-release declaration.** The [release gate checklist](#release-gate-checklist) below lists every owed physical pass from 32-SS1 to 32-SS5, and the owner **runs each or waives it under a dated PD-140 entry**; the release label is decided there. A pass that fails is a defect against the phase it tests and is fixed and rerun; a skipped pass stays **OWED**. 32-SS4's closure and this phase's build do not wait on each other.

The decisions are [PD-242 to PD-267](PHASE32SS5_PLAN.md), the as-built record is the [As built (summary)](PHASE32SS5_PLAN.md#as-built-summary), the single authoritative list of what is owed is the "Open items after Track D" list at the end of [the plan](PHASE32SS5_PLAN.md#deviations-and-implementation-notes), and the per-milestone detail is in [Deviations and implementation notes](PHASE32SS5_PLAN.md#deviations-and-implementation-notes). The Hub still has one owner and one environment (PD-027).

## Implemented scope

| Milestones | Implementation |
|---|---|
| 1000 | Decisions PD-242 to PD-267; program documents amended |
| 1001-1005 | The five spikes (properties and formulas, vectors and the local embedding model, transcription, Android alarms, graph and Anki) and the go/no-go record: go for all four tracks |
| 1006-1014 | Track A: storage 0028 to 0030 and contracts, types and properties, `@dude-devtools/savesphere-formula`, the built-in types, property editing, the query model and the five views, saved searches and smart collections, the Track A suites |
| 1015-1024 | Track B: tasks, recurrence and reminders, the journal, flashcards, Anki import and export, the graph, desktop and Android parity, the inbox on desktop and Android, Home panels and the bell, the Structure gate |
| 1025-1034 | Track C: the AI foundation (`@dude-devtools/savesphere-ai`, the broker, settings, keys, the ledger), the adapters and egress rules, the pipeline, embeddings, hybrid search, transcription, cloud recognition, confidence-gated organization, the AI settings and disclosure UI, the Track C gate |
| 1035-1045 | Track D: the Copilot backend and the Ask panel, summaries and related items, resurfacing, the notification model, desktop toasts and Android alarms, the email digest, the Android Copilot handoff, inbox suggestions and `FLAG_SECURE`, the desktop vault IPC, desktop purge, the Track D gate |
| 1046 | Exit suites: the 50,000-item search budgets, the AI limits, the offline matrix, the vault-leak sweep, the bundle budgets, the as-built constraint audit |
| 1047 | The as-built summary, this document and the final gate record |

## Automated exit gate evidence

The gate is [PD-265](PHASE32SS5_PLAN.md#pd-265--closure-and-the-first-release-gate)'s automated list: search over 50,000 items within budget, the AI limits, citation integrity, prompt-injection fixtures, disclosure and spend-cap enforcement, content-free reminder payloads, the offline merge matrices, formula limits and no-code-execution fuzzing, recurrence across DST, hostile `.apkg` fixtures and a round trip, the apply-layer allowlist fuzz, the vault-leak suite on every new path, the bundle budgets and the as-built audit, and the carried items' suites. The counts below are the plan's gate records, not figures re-measured by Milestone 1047.

### Track gate records

| Gate | Milestones | Date | Result and counts | Record |
|---|---|---|---|---|
| Spikes | 1001-1005 | 2026-12-13 | Go for all four tracks; throwaway evidence under `docs/delivery/spikes/ss5/`, not part of any gate | [Milestone 1005 entry](PHASE32SS5_PLAN.md#milestone-1005--graph-and-anki-spike-and-the-gono-go) |
| Track A, types, properties and views | 1006-1014 | 2026-12-14 | Property and definition merge matrices, rollup cycles, hostile formulas on the Hub and replicas, convergence of the Hub and both replicas, 320 seeded queries across four evaluators with identical results, the lazy-chunk ceilings; findings fixed at the gate (the old SS4 audit budget pin, `typeIconOf`, 23 Hub-web modules registered). Initial total 1.43 MB, prefetch group 1,491.8 kB of 1,600 | [Milestone 1014 entry](PHASE32SS5_PLAN.md#milestone-1014--track-a-suites-and-gate) |
| Structure gate, Track B | 1015-1024 | 2026-12-15 | Green for what ran: focused Hub run 158 tests, confirmation boundary 15, desktop and cross-replica 76; full suites 8,156 package tests, 11,191 Angular tests and 1,328 Android Vitest tests; lint, inventories, generated freshness and Dockerfile manifests passed; Chromium smoke of SaveSphere, Inbox, Agenda, Reminders, Journal, Review, Graph, Types, Views and the bell; initial 1.45 MB, prefetch 1,511.0 kB, Hub-web prefetch 1,546.5 kB. Not green: the elevated proxy-pin case, and the stale merged-manifest check was skipped | [Milestone 1024 entry](PHASE32SS5_PLAN.md#milestone-1024--structure-gate) |
| Track C, the AI foundation | 1025-1034 | 2026-12-17 | Green: 8,382 package tests (980 files), 6,571 Hub tests (509 files, 3 skipped), 11,342 Angular tests (1,064 files); the Track C gate specs (eight files, 202 tests plus a perf fuzz); lint, `check:hosts`, `check:generated` (23 outputs), `check:dockerfiles` (31 manifests) and `test:high-consequence` (91, 235 and 6 tests). One product defect and the backup scrub gap fixed. Initial 1,462.2 kB (+34.6 kB over the Milestone 1000 baseline, inside the +40 kB ceiling), prefetch 1,523.1 kB, Hub-web 1.47 MB and 1,558.6 kB | [Milestone 1034 entry](PHASE32SS5_PLAN.md#milestone-1034--track-c-suites-and-gate) |
| Track D, Copilot, delivery and carried items | 1035-1045 | 2026-12-18 | Green for what ran: 8,567 package tests (999 files), 6,851 Hub tests (541 files; the first run had 13 failures in 10 files, all fixed), Electron, device-agent and root specs 3,103 tests in 234 files (one failure, the elevated `hub-integration` spec), mobile `node --test` 57 of 57 and Vitest 1,414 tests in 112 files, Angular 11,557 tests in 1,079 files, Gradle JVM tests 25 (`dude-devtools-alarms`) and 10 (`dude-devtools-secure-screen`); lint, `check:hosts`, `check:generated` (23 outputs), `check:dockerfiles` (31 manifests) and `test:high-consequence` (187, 179, 96, 241 and 6 tests, including the three purge boundary specs). Six product defects and a dozen stale assertions fixed, and an eager-bundle regression of +128 kB found and fixed. Initial total 1,379.7 kB (47.9 kB below the Milestone 1000 baseline), prefetch 1,443.4 kB, Hub-web 1,386.2 kB and 1,473.6 kB | [Milestone 1045 entry](PHASE32SS5_PLAN.md#milestone-1045--track-d-suites-and-gate) |
| Exit suites | 1046 | 2026-12-18 | Green: the two perf specs (3 tests, 944 s), the Hub exit specs and the SS3, SS4, Track C and SS5 audit specs (105 passed, 4 skipped: this document's block), the offline matrix and bundle specs (179 passed, 3 skipped as manual), the resurfacing and task specs (93), the budget script on the real build; one product fix (the resurfacing engine, 3,657 ms to 103-158 ms p95). Initial total 1,379,820 bytes (47.7 kB below the baseline) | [Milestone 1046 entry](PHASE32SS5_PLAN.md#milestone-1046--exit-suites) |
| Documentation gate | 1047 | 2026-12-18 | Recorded in the [final gate record](PHASE32SS5_PLAN.md#phase-32-ss5-final-gate-record): the as-built audit spec with this file present, the neighbouring audit specs, `check:generated` and the stale-name check | [Milestone 1047 entry](PHASE32SS5_PLAN.md#milestone-1047--as-built-docs-acceptance-document-and-final-gate-record) |

### What each requirement is proven by

| Requirement | Suite | What it proves |
|---|---|---|
| Search over 50,000 items within budget | `apps/hub/src/savesphere/exit/search-budgets.perf.spec.ts` (`npm run test:perf`, about 900 s), `ai/hybrid/hybrid-search.perf.spec.ts` | Full-text p95 98 to 139 ms (budget 200) and hybrid p95 377 to 402 ms (budget 1,000) over 169,741 passage rows and over the vector store padded to 400,000 rows, on a loaded workstation; scoped searches stay within 2.5x plus 25 ms |
| The AI limits | `exit/ai-limits-exit.spec.ts` (15), `ai/gate/broker-gate.spec.ts` (15) | Per-job input caps, the spend cap refusing a call, the circuit breaker, the month rollover and the queue yielding, each at the value that passes and the value just past it, with a refused call leaving the provider call log untouched |
| Citation integrity | `copilot/gate/citation-integrity-gate.spec.ts` (11), `citation-integrity-route-gate.spec.ts` (1) | A seeded 300-answer property test: no handle the Hub did not send survives, no citation to an unsent item, every kept citation backed by a sent passage. The check is lexical; see the limits |
| Prompt injection | `copilot/gate/prompt-injection-gate.spec.ts` (7), `ai/gate/organize-gate.spec.ts` (6) and `organize-gate.perf.spec.ts` | An instruction planted in a note, title, passage, property, transcript, tag or notebook, with a provider scripted to obey it, causes no write, fetch or send, and the whole database is byte-identical outside the write set |
| Disclosure and spend cap enforced | `ai/gate/broker-gate.spec.ts`, `adapters-gate.spec.ts` (89) | Every sent call has one disclosure and one ledger row, a cloud call with no cap is refused, "never send to cloud" and the vault are honoured on every path, no content reaches a record |
| Content-free reminder payloads | `notify/gate/content-free-payload-gate.spec.ts` (10), `header-injection-gate.spec.ts` (9), `apps/device-agent/src/savesphere/notify/notify-content-free-gate.spec.ts` (5), `alarm-golden.spec.ts` and the Kotlin golden tables | A payload carries a count and a deep link only, on the toast, the Android notification and the email digest; a sentinel in every item field never reaches a payload |
| The email digest | `notify/gate/digest-gate.spec.ts` (14), `digest-failures-gate.spec.ts` (24), `digest-routes-gate.spec.ts` (3), `digest-schedule-gate.spec.ts` (5) | The fixed template, recipient equals sender, header injection refused, the schedule across DST, failures and the breaker, the vault never counted; against fake senders only |
| Offline merge matrices | The Track A and Track B matrices, `tests/savesphere-structure-convergence.spec.ts`, `tests/savesphere-track-b-convergence.spec.ts`, `tests/savesphere-offline-matrix.spec.ts` (117: 114 pass, 3 skipped as manual) | Properties, views, tasks and completions, journal entries, reminders and card reviews converge across the Agent replica, Android and the Hub in both arrival orders; 14 surfaces by 8 environments |
| Formula limits and fuzzing | `packages/savesphere-formula` specs (a fuzz of 28,193 cases, no thrown error), `rollup-cycles.spec.ts`, `savesphere-structure-hostile.spec.ts`, `tests/savesphere-formula-hostile.spec.ts` | Cycles refused at save, a hostile formula yields a typed error, never a throw or a 5xx; no code execution |
| Recurrence across DST | The calendar oracle of the Structure gate | Six IANA zones across DST gaps and overlaps, leap days and month ends |
| Hostile `.apkg` and the round trip | The 68-case hostile corpus through the real worker pool, fourteen seeded decks round-tripped through fresh Hubs | 68 of 68 refused or imported with closed codes and no write outside staging; notes, cards, media, review counts and FSRS state survive |
| The apply-layer allowlist fuzz | `packages/savesphere/src/organize/` specs (20,000 seeded proposals through `applyProposal`, 4,000 through the parser), `organize-gate.perf.spec.ts` (5,400 proposals) | The patch keys are fixed (`ITEM_PATCH_KEYS`); a meta-test proves the oracle flags a breach |
| The vault-leak suite on every new path | `ai/gate/vault-leak-track-c.spec.ts` (6), `copilot/gate/vault-leak-track-d.spec.ts` (5), `exit/vault-leak-exit.spec.ts` (14: the route-table oracle over about 265 routes), the Track B route and replica checks | A vault item and a note moved into the vault never reach a prompt, an embedding, a search result, a ledger, a disclosure, an audit row, a queue row, a log, a feed or a notification. Recorded exception: `POST /summaries` answers a vault id 409 and an unknown id 404 (an owner decision below) |
| The carried items' suites | `secure-screen.spec.ts` (12), `SecureScreenController` JVM tests (10), `savesphere-vault-ipc.hostile.spec.ts` (22), `savesphere-vault-session` and `-ipc` specs (44), `vault-proxy.hostile.spec.ts`, `tests/savesphere-purge-boundary-gate.spec.ts` (11), the three desktop purge boundary specs, `savesphere-inbox.desktop.spec.ts` and `inbox-model.spec.ts` | `FLAG_SECURE` fails closed; the vault IPC validators reject hostile frames; the purge needs a preview token, a typed confirmation and an owner bearer; the inbox triages on both clients |
| The bundle budgets | `tests/savesphere-bundle-exit.spec.ts` (32), `tests/savesphere-bundle-budgets.spec.ts`, `scripts/check-savesphere-bundle-budgets.mjs` on the real build, `scripts/savesphere-bundle-baseline.json` | Initial total 1,379,820 bytes against the 1,467,570-byte ceiling (+40 kB over the 1,427.57 kB baseline); the entry closure holds no ink, PDF, canvas, formula, query, Yjs or Tiptap module; every lazy area is under its ceiling |
| The as-built constraint audit | `apps/hub/src/savesphere/savesphere-ss5-asbuilt-audit.spec.ts` | All 10 PD-266 rows each claimed by exactly one entry; the PD-267 "closes" claims and the five "stays open" bullets each claimed once and asserted still open in code; every `OWED-` id of the plan is declared in the final list and is a heading of this document |

### Exit gate status

| Requirement | Automated evidence | Owed pass |
|---|---|---|
| Search within the PD-255 budgets at 50,000 items | The two perf specs on a loaded workstation | OWED-REF-HOST-RETIME (H3), and a real corpus (M4) |
| Reminders reach each configured channel | The payload, sweeper, JVM and digest suites against fakes | OWED-ANDROID-ALARMS-DEVICE (A1), the desktop toast (D3), the digest on real accounts (M1) |
| The AI works with a real provider and never exceeds the cap | The broker, adapters and cloud-recognition suites against recorded fixtures and the fake provider | The real provider run (M2) |
| Citations are trustworthy | The lexical check and the fixtures | The Copilot on the owner's own notes (M3) |
| The vault never leaks, on every new surface | The vault-leak suites | OWED-ANDROID-FLAG-SECURE-DEVICE (A2), OWED-DESKTOP-VAULT-LIVE (D1) |
| Desktop purge is destructive-safe | The three boundary specs | OWED-DESKTOP-PURGE-LIVE (D2) |
| Structure survives offline use on every client | The merge matrices and convergence suites | OWED-ANDROID-FORMULA-DEVICE (A4), the Android structure screens (A5) |
| The local embedding model sends nothing | The runtime and model specs | OWED-MODEL-LICENCE (H6); H2 (OWED-ORT-TELEMETRY) passed 2027-01-01 |
| The Hub packages run on the owner's host | `check:dockerfiles` and the file layout | OWED-HUB-SERVICE-ACCOUNT-SIDECARS (H1), OWED-DOCKER-GLIBC-RECHECK (H5), OWED-RECORDINGS-REAL (H4) |
| Flashcards interoperate with Anki | The hostile corpus and the round trip | OWED-ANKI-REAL-DECKS (K1), OWED-ANKI-DESKTOP-OPEN (K2) |
| The graph is usable at 5,000 nodes | The layout budget and the Hub read budget | OWED-GRAPH-DEVICE-FPS (G1) |
| The audit of every PD-266 and PD-267 row passes | `savesphere-ss5-asbuilt-audit.spec.ts` | The 15 OWED ids below |

## Release gate checklist

This is the first-release gate of [PD-265](PHASE32SS5_PLAN.md#pd-265--closure-and-the-first-release-gate) and [PD-267](PHASE32SS5_PLAN.md#pd-267--inherited-gaps). It follows the SaveSphere First Release Definition of Done in [Quality and Release](QUALITY_AND_RELEASE.md#savesphere-first-release-definition-of-done--all-planned). **SaveSphere may be called released only when 32-SS1 to 32-SS5 all pass it.** Nothing is waived by this document. For every row the owner chooses one of two, in the Results table:

- **Run**: do the pass, record its counts and words, and set the status to Pass or Fail (a Fail is a defect to fix and rerun).
- **Waive**: write a dated PD-140 decision that names the pass and why it is waived, and set the status to Waived with the decision's date. A waiver is the owner's, never the agent's.

The release label (what the first release is called and how it is versioned) is decided at this gate, not before.

### Passes carried from 32-SS1 to 32-SS4

The ids and scripts live in each phase's acceptance document; they are listed so none is lost. "Blocking" is the phase's own marking.

| Phase | Pass | Blocking | Owner choice | Status |
|---|---|---|---|---|
| 32-SS1 | [S1 to S18](PHASE32SS1_ACCEPTANCE.md#guided-manual-acceptance-script): the installed Hub, the desktop wizard, a real Cloudflare Tunnel, public-CA trust, Google sign-in, Google unreachable, direct Public mode, route gating, a resumable upload, backups, a second-machine restore, warm standby, the power policy, CI runs, vector availability. S5, S15 and S16 may slip | Yes, except S5, S15, S16 | Run or waive each | OWED |
| 32-SS1 | S19 (Google Drive destination) and S20 (OneDrive destination) | May slip, to a named follow-up | Run or waive | OWED |
| 32-SS2 | [V1 to V11](PHASE32SS2_ACCEPTANCE.md#guided-owner-script): the web slice, the editor, history and trash, Home panels and the cache, two real desktops, an Android device, the vault on a real Windows machine, export and import on a large library, every theme and contrast mode, the production build and hard navigation, the bundle-size decision | Yes (the panels and palette part of V4, and TalkBack and font scale in V6, may slip) | Run or waive each | OWED |
| 32-SS3 | [L1 to L8](PHASE32SS3_ACCEPTANCE.md#guided-owner-script): Android capture, the Email Worker and a real `save@`, Gmail, Graph and IMAP, watched folders, the mirror and external editor, the panels, the compiled Hub with a 25 MiB message, Linux and Docker | Yes for each channel the owner uses; L8 may slip | Run or waive each | OWED |
| 32-SS3 | [R1 to R10](PHASE32SS3_ACCEPTANCE.md#guided-real-export-runs): the owner's real exports (Samsung Notes PDF, Evernote, OneNote, WhatsApp, Teams, Instagram, TikTok, mail, folders, bookmarks) | Yes, for the importer each names | Run or waive each | OWED |
| 32-SS4 | [A0 to A7, T1, W1 to W4, F1, I1, V1, S1, H1 to H3, B1](PHASE32SS4_ACCEPTANCE.md#guided-owner-script), carrying OWED-S25-TAB-INK, OWED-WINDOWS-PEN, OWED-CANVAS-FPS, OWED-PDF-VIEWERS, OWED-SCANNER-DEVICE, OWED-MERGED-MANIFEST, OWED-WEBVIEW-CSP-DEVICE, OWED-SERVICE-ACCOUNT, OWED-DOCKER-SEA-OCR, OWED-SAMSUNG-EXPORT, OWED-MLKIT-INK, OWED-HUB-INTEGRATION and OWED-BROWSER-NAV | Yes (they gate 32-SS4's closure) | Run or waive each | OWED |

### Passes of 32-SS5

Every pass is a guided script below. The first column is the script, the second the id it carries (none for a pass the plan names without one).

| Script | Id | Pass | Source | Owner choice | Status |
|---|---|---|---|---|---|
| A1 | OWED-ANDROID-ALARMS-DEVICE | Android reminder notifications and alarms on the owner's phone: foreground, Doze, reboot, the permission dialog | PD-265, Milestones 1004 and 1040 | Run or waive | OWED |
| A2 | OWED-ANDROID-FLAG-SECURE-DEVICE | `FLAG_SECURE` on the Android vault screens on a device | PD-261, Milestone 1042 | Run or waive | OWED |
| A3 | OWED-ANDROID-COPILOT-NATIVE | The Android Ask handoff, and the decision on a native Copilot | Milestone 1042 | Run or waive; decide | OWED |
| A4 | OWED-ANDROID-FORMULA-DEVICE | Views and formula figures on the S25 Ultra and the Galaxy Tab | PD-245, Milestones 1001 and 1021 | Run or waive | OWED |
| A5 | none | The Android structure screens, the inbox and the due-reminders list | Milestones 1021 to 1023 | Run or waive | OWED |
| G1 | OWED-GRAPH-DEVICE-FPS | The graph frame rate on a physical display | PD-251, Milestones 1005 and 1020 | Run or waive | OWED |
| K1 | OWED-ANKI-REAL-DECKS | Real Anki exports through the importer | PD-250, Milestone 1019 | Run or waive | OWED |
| K2 | OWED-ANKI-DESKTOP-OPEN | Anki desktop and AnkiDroid open the exported `.apkg` | PD-250, Milestone 1019 | Run or waive | OWED |
| D1 | OWED-DESKTOP-VAULT-LIVE | The desktop vault against a real Hub | PD-261, Milestone 1043 | Run or waive | OWED |
| D2 | OWED-DESKTOP-PURGE-LIVE | Desktop purge against a real Hub | PD-261, Milestone 1044 | Run or waive | OWED |
| D3 | none | The desktop toast on a real Windows desktop | PD-260, Milestone 1040 | Run or waive | OWED |
| H1 | OWED-HUB-SERVICE-ACCOUNT-SIDECARS | Transcription and the embedding runtime under the Hub's service account | PD-256, Milestones 1003, 1028 and 1030 | Run or waive | OWED |
| H2 | OWED-ORT-TELEMETRY | The Linux `onnxruntime-node` build sends nothing | PD-264, Milestones 1002 and 1028 | Run or waive | PASSED (CI, 2027-01-01) |
| H3 | OWED-REF-HOST-RETIME | The benchmarks on the PD-255 reference Hub host | PD-255, Milestones 1029 and 1046 | Run or waive | OWED |
| H4 | OWED-RECORDINGS-REAL | Real recordings through transcription | PD-256, Milestone 1030 | Run or waive | OWED |
| H5 | OWED-DOCKER-GLIBC-RECHECK | The whole Docker runtime stage on the glibc base (a build-time check) | Milestone 1030 | Run or waive | OWED |
| H6 | OWED-MODEL-LICENCE | The licence record of the int8 embedding model (a record, not a run) | Milestone 1028 | Record or waive | OWED |
| H7 | none | The elevated `hub-integration` spec | Milestone 1045 | Run or waive | OWED |
| M1 | none | The email digest through a real Gmail and a real Microsoft 365 account, including the send re-consent | PD-260, Milestone 1041 | Run or waive | OWED |
| M2 | none | A real local-model endpoint and a real Anthropic key through the broker, including a spend-cap refusal | PD-252, PD-253, Milestones 1026, 1031 and 1035 | Run or waive | OWED |
| M3 | none | The Copilot on the owner's own notes, judged for citation quality | PD-258, Milestone 1045 | Run or waive | OWED |
| M4 | none | The 50,000-item search on a real corpus | PD-255, Milestone 1046 | Run or waive | OWED |
| B1 | none | Browser passes with data of every new panel | Milestones 1010 to 1045 | Run or waive | OWED |

### Definition of Done items for 32-SS5

The seven SS5 items of the [Definition of Done](QUALITY_AND_RELEASE.md#savesphere-first-release-definition-of-done--all-planned) are ticked there only when their evidence is recorded: search within the budgets (the automated evidence above; H3 and M4 on the reference host), organization (the allowlist fuzz; M2), citation integrity and prompt injection (the gate specs; M3), the AI limits and disclosure (the broker and exit specs; M2), content-free payloads on every channel (the payload specs; A1, D3, M1), structure survival offline (the matrices; A4, A5) and the bundle budgets, the audit and the carried suites (the exit suites; A2, D1, D2).

## OWED items

Each OWED id of the as-built audit is a guided script below. The audit spec (`apps/hub/src/savesphere/savesphere-ss5-asbuilt-audit.spec.ts`) requires every id to be a heading of this file and refuses an id that the plan's final list does not carry.

| OWED id | Kind | Carried by |
|---|---|---|
| OWED-ANDROID-ALARMS-DEVICE | pass | A1 |
| OWED-ANDROID-FORMULA-DEVICE | pass | A4 |
| OWED-HUB-SERVICE-ACCOUNT-SIDECARS | pass | H1 |
| OWED-ORT-TELEMETRY | pass | H2 |
| OWED-REF-HOST-RETIME | pass | H3 |
| OWED-RECORDINGS-REAL | pass | H4 |
| OWED-DOCKER-GLIBC-RECHECK | check | H5 |
| OWED-MODEL-LICENCE | record | H6 |
| OWED-ANKI-REAL-DECKS | pass | K1 |
| OWED-ANKI-DESKTOP-OPEN | pass | K2 |
| OWED-GRAPH-DEVICE-FPS | pass | G1 |
| OWED-ANDROID-FLAG-SECURE-DEVICE | pass | A2 |
| OWED-ANDROID-COPILOT-NATIVE | pass | A3 |
| OWED-DESKTOP-VAULT-LIVE | pass | D1 |
| OWED-DESKTOP-PURGE-LIVE | pass | D2 |

Passes that carry no id, as the plan names them: A5, D3, H7, M1, M2, M3, M4 and B1.

## Guided owner script

For the owner. Run the groups in any order except where one names another. Each step is an action to take followed by what you should see, written as a checkbox. Tick it when it passes, and record the evidence in the **Result** line under each group and mark Pass, Fail or Waived. A Fail is a defect to fix and rerun, not a note; a skipped group stays **OWED**.

**Privacy of the results.** Record **counts and words only**: counts of items, passages, reminders, cards, notes and failures, versions, devices, durations in milliseconds and dollar amounts. Never paste a title, a note's text, a question or an answer, a recognized or transcribed text, a file name, a path from your data, an address, an API key or a screenshot of content. A real key, a mail account's address and the owner password never go in a result. Where a step says "send back", send only what it names.

**Common setup.**

- A Hub built from the current `master` as a Windows 11 service (`dude-devtools-hub provision status` shows the content store, FTS and blob store `ready`), the owner created, SaveSphere provisioned. A throwaway library is better than real data until the passes pass.
- The desktop app enrolled to that Hub (Settings > Sync > SaveSphere on for the desktop and every phone), and the repository checked out on the machine that runs the commands (`npm install` and `npm run build:packages` done).
- The owner password for step-up prompts.
- The devices PD-265 names: the owner's **Android phone** (the Galaxy S25 Ultra is the reference), the **Galaxy Tab**, a **Windows desktop with a physical display**, and a **Hub host** with a local model endpoint where a step needs one.
- For the AI passes: an Anthropic API key with a small budget, and Ollama or LM Studio reachable from the Hub host. Set a nonzero monthly cap before any cloud step.

### A1. Android reminders, alarms and notifications on a real phone (OWED-ANDROID-ALARMS-DEVICE)

Sources: PD-260, the 1004 spike ([alarms RESULTS, section 7](spikes/ss5/alarms/RESULTS.md)) and Milestone 1040. About 90 minutes spread over two days. A release or preview build with the `dude-devtools-alarms` module installed on the phone and paired to the Hub, SaveSphere on and the first sync confirmed.

- [ ] **Gradle suite and merged manifest.** From `apps/mobile/android` run `./gradlew :dude-devtools-alarms:testDebugUnitTest` (use `gradlew.bat` on Windows) and from the root `DUDE_REQUIRE_MERGED_RELEASE_MANIFEST=1 node --test tests/mobile-native-privacy.test.mjs` (set the variable with `$env:` on PowerShell) after `npm run mobile:prebuild` and a release build. Pass: the JVM suite is green (25 tests at Milestone 1040) and the privacy test runs rather than skips with the exact permission set, `POST_NOTIFICATIONS` and `SCHEDULE_EXACT_ALARM` among them, six exported components and the three alarm components `android:exported="false"`. Send back: the totals and pass or fail.
- [ ] **The permission dialog.** Settings > SaveSphere > "Turn on reminder notifications" on an Android 13 or later phone. Pass: the system dialog appears in context and only there; "Allow" turns the section on; on a second run choose "Don't allow": the section reads "Notifications are off; reminders appear in the bell, N overdue", the local refusal counter rises, and nothing else changes.
- [ ] **Closed app, locked phone.** Create a task with a reminder 10 minutes out, close the app from Recents, lock the phone. Pass: a notification arrives, within the stated lateness of the inexact tier, and its text is the generic content-free one ("1 reminder is due"); tapping it opens the item whether the app was cold or warm.
- [ ] **Lock screen privacy.** With the phone locked, read the notification. Pass: it shows only the public text, never a title; unlocking shows the same count text.
- [ ] **Battery optimization.** Repeat the reminder under Samsung "Sleeping apps" and "Deep sleeping apps" and after a day unopened. Record which of a Recents swipe, force-stop and the sleeping-apps removal cancel the alarms. Pass: each behaves as the PD-260 note states (force-stop delivers nothing until the app is opened, and the bell shows the overdue reminder at the next open).
- [ ] **Real Doze.** Leave one inexact and one exact reminder overnight. Send back: each real delivery time against its due time.
- [ ] **Exact alarms.** Turn on the exact-timing opt-in (it opens the system "Alarms & reminders" screen), grant it, and confirm the reminders re-plan; revoke it and confirm the exact reminders are gone and the inexact tier resumes.
- [ ] **Reboot.** Reboot with the real PIN or biometric lock. Pass: nothing fires before the first unlock, and the overdue notification appears after it.
- [ ] **Quiet hours.** Set quiet hours in the notification preferences (they sync to the phone). Pass: a reminder due inside the window is held to the window's end, never dropped.
- [ ] **Play policy.** Before any Play submission, confirm the current Google Play policy text on `USE_EXACT_ALARM` (it is never declared). Send back: confirmed or not.

**Result: OWED.**

### A2. `FLAG_SECURE` on the Android vault screens (OWED-ANDROID-FLAG-SECURE-DEVICE)

Sources: PD-264, PD-261 and Milestone 1042. About 20 minutes. A debug or preview build paired to a Hub that has a vault, with `adb` connected.

- [ ] **JVM suite.** From `apps/mobile/android` run `./gradlew :dude-devtools-secure-screen:testDebugUnitTest --offline`. Pass: green (10 tests at Milestone 1042).
- [ ] **The Maestro flow and the assertion.** From the repository root: `maestro --device "$ANDROID_SERIAL" test apps/mobile/.maestro/live/vault-secure-screen.yaml` (use `maestro.bat` on Windows), then `node apps/mobile/.maestro/live/screenshot-blank.mjs --blank vault-secure-locked.png vault-secure-unlock.png --visible secure-control-home.png`. Pass: the script exits 0 (both vault screenshots are blank, the control is not). Send back: exit code.
- [ ] **The recents thumbnail.** Open the Vault screen, press Recents. Pass: the thumbnail is blank.
- [ ] **Screen recording.** Record the screen while the vault is open. Pass: the recording shows black for the vault screens and the normal app elsewhere.
- [ ] **Fail closed.** Pass: while the flag cannot be applied the screen reads "This screen cannot be protected" and no vault content is shown (it cannot be forced on a healthy device; record "not reproducible" if so).
- [ ] **The Ask and inbox handoffs** (the part of Milestone 1042's list that is not about the vault): on a public-CA Hub, "Review suggestions in your Hub" on the inbox opens the Hub's web inbox in the system browser; on a pinned (LAN) Hub the button is absent and a note says to open the Hub from a computer.

**Result: OWED.**

### A3. The Android Ask handoff, and the decision on a native Copilot (OWED-ANDROID-COPILOT-NATIVE)

Sources: Milestone 1042. A native Ask, summary or related items on the phone needs an owner-scope credential on the phone, which does not exist (the Copilot routes are owner-only and the phone holds a device token), so as built the phone only hands off to the browser. This script verifies the handoff and records the decision.

- [ ] **Public-CA Hub.** SaveSphere > Ask. Pass: the screen opens `https://<your domain>/savesphere/ask` in the system browser; from an item, "Ask about this item" opens `?item=<id>` and never offers a vault or trashed item.
- [ ] **Pinned Hub.** Pass: the screen says a browser cannot verify the certificate and offers no link.
- [ ] **Not connected.** Pass: "The Copilot needs your Hub", and no call is made.
- [ ] **Decision.** Record one of: (a) accept the browser handoff as the first release's behaviour (record a dated PD-140 entry); or (b) build the native Copilot, which first needs a recorded security decision between a short-lived scoped token minted with the owner password (like the vault's `dvt_`) and a device-token credential for the Copilot routes. Pass: a decision is recorded; the pass is "run" for the handoff and "decided" for the native path.

**Result: OWED.**

### A4. Views and formula figures on the S25 Ultra and the Galaxy Tab (OWED-ANDROID-FORMULA-DEVICE)

Sources: PD-245, Milestones 1001, 1013 and 1021. About 45 minutes on each device. As built the Android views and properties run natively over the replica (React Native, no WebView bundle), and **no on-device timing harness was built**, so the figures are taken with a stopwatch and a screen recording, which resolve about 100 ms.

- [ ] **A large library.** On the Hub, make a library near 50,000 items with a task type holding a formula and a rollup (the Sample Data Generator of PD-240 is the place to start; record what you built). Wait for the replica sync on each device.
- [ ] **A 200-row page.** On the Views screen open a view of 200 rows with a computed column, ten times, and a second view with a computed filter and sort, ten times. Record p50 and p95 by recording the screen and counting frames. Pass: the budgets of PD-245: a page p95 of at most 100 ms and a computed filter and sort p95 of at most 1 s. If missed, the 5,000-member candidate-set fallback of PD-246 applies and is recorded as a decision.
- [ ] **Offline edit.** In airplane mode edit a property value on the phone, restore the network and wait for the sync. Pass: the Hub holds the value (a losing concurrent edit reads as `unchanged` with the conflict recorded).
- [ ] **Hostile values.** Open an item whose formula the Hub reports `cycle` or `steps`. Pass: a typed placeholder, never a crash.

**Result: OWED.**

### A5. The Android structure screens, the inbox and the due-reminders list

Sources: Milestones 1021, 1022 and 1023. These have run in Node specs only. About 60 minutes on the phone and the Tab.

- [ ] **Screens.** Open Agenda, Journal, Review and Views, the item properties and reminders panel, the inbox and the due-reminders list on the SaveSphere home. Pass: each opens, reads the replica and edits offline.
- [ ] **Inbox triage.** Convert an item to a task, file it, snooze it, archive it, trash it and tag it, with the More menu and long-press selection. Pass: each lands as one outbox operation and reaches the Hub and the desktop; a rejected operation restores the inbox row.
- [ ] **Accessibility.** TalkBack on the five screens; the largest font scale. Pass: every control is announced and reachable; nothing truncates a control.
- [ ] **Maestro.** No flow exists for reminders, the inbox or the review session; record "none" or add the flows as a follow-up.

**Result: OWED.**

### G1. The graph frame rate on a physical display (OWED-GRAPH-DEVICE-FPS)

Sources: PD-251, Milestones 1005 and 1020. **As built the graph is Hub web only** (the local panel on the item page and the global page at `/savesphere/graph`); the desktop hides it and Android has no graph screen, so the Electron and Android frame rates the spike named are **not applicable as built**: record that, and run the browser case below. About 30 minutes.

- [ ] **Harness.** On the owner's Windows desktop (local, not Remote Desktop), from `docs/delivery/spikes/ss5/graph-anki/` after `npm install` and `node build.mjs`: `node graph/run-chromium.mjs --headed --uncapped`. Send back: the frame p95 for pan, zoom and drag at 5,000 nodes and 20,000 edges.
- [ ] **The shipped page.** In a browser on the same display open the Hub's `/savesphere/graph` with a library at the cap (5,000 nodes, 20,000 edges, or the `truncated` message at more) and pan, zoom and drag. Pass: p95 under 33 ms (at least 30 fps) with the level-of-detail levers on; if missed, lower `edgePxBudget`, the label cap and drop labels during gestures.
- [ ] **The accessible alternative.** Pass: the table alternative lists the same nodes and is keyboard operable.
- [ ] **Decision.** Record whether a graph on Electron or Android is wanted (the audit keeps "a global graph on Android" open).

**Result: OWED.**

### K1. Real Anki exports through the importer (OWED-ANKI-REAL-DECKS)

Sources: PD-250, Milestone 1019. Real exports: a 2.1.x legacy `.apkg`, a 2.1.50 or later default `.apkg`, a `.colpkg`, an AnkiDroid export and one with a very large review history.

- [ ] **Staging parser.** From `docs/delivery/spikes/ss5/graph-anki/` after `npm install` and `node build.mjs`, for each deck: `node --max-old-space-size=256 anki/case-child.mjs "<deck.apkg>" .tmp/real-staging .tmp/real-sandbox`. Pass: one result line per deck (outcome, counts), either an import or a refusal with a closed code, no crash, 0 write calls outside staging, and the `unicase` schema patch opens a real schema 18 file.
- [ ] **The importer in the app.** Import each deck through the SaveSphere importer for Anki `.apkg` (the `anki-apkg` importer). Pass: the preview matches the counts of notes, cards and media you expect, the run is idempotent on a second import, and FSRS state follows the replayed review history. Send back: counts per deck and any warning codes with their counts.
- [ ] **A changed note.** Re-import a deck in which one note's text changed. Pass: only tags, cards and media are added (the recorded limit).

**Result: OWED.**

### K2. Anki desktop and AnkiDroid open the exported `.apkg` (OWED-ANKI-DESKTOP-OPEN)

Sources: PD-250, Milestone 1019.

- [ ] **Export.** Export a deck holding basic, reversed and cloze notes, media and review history through the deck export (apkg) offered on Hub web (the export is not offered on the desktop).
- [ ] **Anki desktop.** Open the file in the Anki desktop application. Pass: the deck opens with the expected note and card counts and the review history shows.
- [ ] **AnkiDroid.** Open the same file in AnkiDroid. Pass: the same.
- [ ] **Round trip.** Re-import the exported file. Pass: it is recognized as the same notes (no duplicates).

**Result: OWED.**

### D1. The desktop vault against a real Hub (OWED-DESKTOP-VAULT-LIVE)

Sources: PD-261, Milestone 1043. A packaged desktop app paired to the Hub, the vault set up on the Hub, the owner password.

- [ ] **Unlock.** Open `/savesphere/vault` on the desktop and unlock. Pass: the list shows, the idle countdown runs, and the Hub log has `savesphere.vault-desktop-unlock` next to `vault-unlocked`.
- [ ] **Read and write.** Open an entry, copy a credential (the clipboard clears on the timer), create and edit a plain secure note. Pass: each works; the Hub audits each as for Hub web with the device as actor.
- [ ] **Locks.** Lock by hand, then by idle timeout, then by suspending the machine, by the Windows lock screen, by closing the app and by reloading the page. Pass: each locks, the plaintext leaves the page, and the Hub log shows `savesphere.vault-desktop-lock` with the reason (`manual`, `idle`, `suspend`, `lock-screen`, `quit`, `token-expired`).
- [ ] **Wrong passwords.** Enter five wrong passwords. Pass: calls stop for a minute.
- [ ] **Offline.** Cut the network. Pass: the page says it is offline and nothing is called.
- [ ] **Accessibility.** Keyboard only and a screen reader across the page. Pass: every control is reachable and announced.

**Result: OWED.**

### D2. Desktop purge against a real Hub (OWED-DESKTOP-PURGE-LIVE)

Sources: PD-261, Milestone 1044. Throwaway items only.

- [ ] **Sign in on the Agent** with the owner password, and trash three items and one more. In the trash view choose "Purge N eligible...". Pass: the heading takes focus, nothing else is focused, the preview shows counts and bytes, and the typed box wants exactly `PURGE 3`.
- [ ] **A typed mismatch.** Type `purge 3`, `PURGE 03` and `PURGE 4`. Pass: the confirm button stays disabled for each.
- [ ] **Apply.** Type `PURGE 3` and confirm. Pass: the three items go; the Hub log has `savesphere.purge-desktop` and `item-purged` (counts and bytes, no title); their blob files are gone from the Hub disk; the desktop replica removes the rows after its sync, and an offline desktop catches up on reconnect.
- [ ] **One item.** "Delete permanently..." on one item. Pass: no typed phrase is asked; the confirm is the single-use token.
- [ ] **Expiry and sign-out.** Wait 60 seconds after a preview, then confirm. Pass: refused (`stale-preview`) and nothing deleted. With no owner signed in the header reads "Sign in to the Hub to purge".
- [ ] **Accessibility.** A keyboard and screen-reader pass of the typed box and the panel.

**Result: OWED.**

### D3. The desktop toast on a real Windows desktop

Sources: PD-260, Milestone 1040. A packaged desktop app with the Agent running and reminders synced.

- [ ] **A due reminder.** Set one due in two minutes and leave the app in the background. Pass: a Windows toast titled "DUDE-DevTools" arrives with the generic count text and no item text; clicking it opens the item (one reminder) or `/app` (a mix).
- [ ] **Focus Assist.** Turn Focus Assist on. Record whether the toast is shown or held (it is not detectable by the app).
- [ ] **Resume.** Sleep the machine past the due time and resume. Pass: the batch is announced after resume or unlock, within the 15-minute wake cap.
- [ ] **Blocked.** Block the app's notifications in Windows. Pass: Settings reads "Desktop notifications are blocked by the system; reminders still appear in the bell."
- [ ] **Restart.** Restart the Agent with a due batch pending. Pass: the batch is not announced again (fixed in 32-SS6 Milestone 1102).

**Result: OWED.**

### H1. Transcription and the embedding runtime under the Hub service account (OWED-HUB-SERVICE-ACCOUNT-SIDECARS)

Sources: Milestones 1002, 1003, 1028 and 1030. **Elevated** (Run as administrator), from the repository root. This is the transcription run the spike left BLOCKED-NEEDS-OWNER and the embedding run no script covers yet.

- [ ] **Transcription.** `node scripts\wavtool.mjs slice corpus\speech-10min.wav build\s20.wav 0 20` (inside `docs\delivery\spikes\ss5\transcription`, after the spike's setup) then `powershell -NoProfile -ExecutionPolicy Bypass -File "docs\delivery\spikes\ss5\transcription\owner\run-as-service.ps1"`. It creates and removes a temporary service under its own virtual account and a temporary scheduled task as `NT AUTHORITY\LOCAL SERVICE`, and does not touch the installed Hub. Pass: in both contexts `whisper-cli` exits 0 and the 20 s sample transcribes correctly. Send back: `owner\results\svc-service\`, `svc-localservice\` and `svc-overall.json`.
- [ ] **The packaged Hub.** With the installed Hub running as its service, install the transcription model (Processing > Transcription) and transcribe a short recording. Pass: the item gets `transcript` passages and a search finds a phrase from it; the Transcript panel shows the segments.
- [ ] **Embeddings.** Install the embedding model (AI settings > Models), run the backfill. Pass: the status reads ready, `ai.embed` jobs succeed under the service account (the `onnxruntime-node` DLL load and `TEMP` handling) and a hybrid search finds a synonym a keyword search misses. Repeat on arm64 Windows if the Hub runs on one.
- [ ] **Media Foundation extraction** only if its PD-140 entry has been made (it has not): record "not applicable".

**Result: OWED.**

### H2. The Linux `onnxruntime-node` build sends nothing (OWED-ORT-TELEMETRY)

Sources: PD-255, PD-264, Milestones 1002 and 1028. Until this passes, the Linux and Docker build is not described as "nothing leaves the host".

- [x] **No network.** Build the image (`docker build -f apps/hub/Dockerfile -t dude-devtools-hub .`) and run the embedding with `--network none` (the spike's `docker-scripts/run.sh` under `docs/delivery/spikes/ss5/vectors/`). Pass: the model runs.
- [x] **Packet capture.** Run it with a capture on the container's interface. Pass: no outbound attempt, or the model still runs with the Microsoft 1DS endpoints blocked.
- [x] **Record.** Send back: attempted connections by count and host class only.

**Result: PASSED** (2027-01-01). Run by CI, not by hand: job `ort-telemetry` of run [53118895010](https://github.com/arahman200165/DUDE-DevTools/actions/runs/53118895010) (commit `552f3b9a`), on the Linux Docker image: it runs `--network none`, then a packet capture with a positive control and a 180 s lingering run, and fails on any packet. Before that commit the runtime did send traffic; the Hub now sets `ORT_DISABLE_TELEMETRY=1`.

### H3. The benchmarks on the PD-255 reference Hub host (OWED-REF-HOST-RETIME)

Sources: PD-255, Milestones 1001, 1011, 1029, 1035, 1038 and 1046. The figures in the plan are from a loaded Ryzen 9 5900X workstation.

- [ ] **Search.** On the reference host: `npx vitest run --config vitest.perf.config.mts apps/hub/src/savesphere/ai/hybrid/hybrid-search.perf.spec.ts apps/hub/src/savesphere/exit/search-budgets.perf.spec.ts` (about 15 minutes; `npm run test:perf` filtered the same way). Pass: keyword p95 under 200 ms and hybrid p95 under 1,000 ms at 169,741 and at 400,000 vector rows; the Copilot retrieval, `computeResurfacing` (under 500 ms), the Hub resurface routes (under 1,500 ms) hold. Send back: the table of p95 values.
- [ ] **End to end with the real model.** Time an uncached hybrid query with the real embedding model and the embed child process. Pass: under 1 s.
- [ ] **Formula pages.** The Hub formula page cases and the materialized column, cold and warm, with a concurrent writer (page p95 at most 1 s).
- [ ] **Related items.** Record the related-items p95 at 400,000 rows (about 3 s as built; an owner decision below).
- [ ] **Relevance floor.** With a real corpus, decide a hybrid relevance floor (today a word nobody wrote still lists the nearest passages' items).

**Result: OWED.**

### H4. Real recordings through transcription (OWED-RECORDINGS-REAL)

Sources: PD-256, Milestones 1003 and 1030.

- [ ] **Recordings.** Transcribe phone voice notes, a meeting and a noisy room, with accents. Send back: the word error rate if you have a reference, and the real-time factor per recording.
- [ ] **A long file.** Transcribe a 2 to 4 hour file end to end through the chunked path. Pass: memory inside the 512 MB class and the real-time factor near the extrapolated 12 to 20 minutes at 8 threads.
- [ ] **No AVX.** On a CPU without AVX, if you have one. Record the result.
- [ ] **The guard.** Watch for a repetition loop on real audio; record whether the guard fired.
- [ ] **Other models and formats.** `base.en-q8_0`, `small.en-q5_1` and `q5_1` under noise; M4A and Opus decode (as built they are refused as `needs-audio-extraction`).

**Result: OWED.**

### H5. The whole Docker runtime stage on the glibc base (OWED-DOCKER-GLIBC-RECHECK)

Sources: Milestones 1002, 1003, 1028 and 1030. A build-time check, not a run on your hardware. The `whisper` stage was built and run as uid 10001; the whole runtime stage and the SEA were not.

- [ ] **Build.** `docker build -f apps/hub/Dockerfile -t dude-devtools-hub .` Pass: the build succeeds.
- [ ] **Run.** `docker run -d --name dude-devtools-hub --memory 512m -p 127.0.0.1:47600:47600 -v dude-devtools-hub:/data dude-devtools-hub`. Pass: the container starts as the non-root user, `vec0` loads and a kNN works, the ONNX model embeds, and `base.en` and `base.en-q5_1` transcribe the 20 s sample with exit 0 and no out-of-memory at 512 MB beside the runtime.
- [ ] **The SEA.** `npm run hub:stage` then `npm run hub:sea` and start the executable. Pass: the staged `ort-native/` and `dude-transcriber/` load.
- [ ] **Checks.** `npm run check:dockerfiles` and `npm run check:hub-capabilities` stay green.

**Result: OWED.**

### H6. The licence record of the int8 embedding model (OWED-MODEL-LICENCE)

Sources: PD-263, Milestone 1028. A record, not a run. The Xenova int8 repository declares no licence field; the original BAAI/bge-small-en-v1.5 is MIT. The model file is downloaded by the owner's own action and never bundled.

- [ ] **Record one of:** (a) a statement from the repository owner of the Xenova int8 export (link and date); or (b) an in-house re-quantization from the MIT base model, with the new file's size and SHA-256 recorded and the pinned constants updated; or (c) a dated PD-140 decision that the model is acceptable to download without one, stating why. Pass: one is recorded before any public release.

**Result: OWED.**

### H7. The elevated `hub-integration` spec

Sources: Milestones 1024 and 1045. It needs `tls proxy-pin add`, which needs an Administrator terminal, and failed in the gates for that reason only. In an **Administrator** terminal from the repository root:

```
npx vitest run --config vitest.electron.config.mts apps/device-agent/src/hub/hub-integration.spec.ts
```

- [ ] Pass: the spec passes. Send back: the test count and pass or fail, and on a fail the failing test's title.

**Result: OWED.**

### M1. The email digest through real Gmail and Microsoft 365 accounts

Sources: PD-260, Milestone 1041. The Hub's Google and Azure clients, a Gmail account and a Microsoft 365 account (personal and work or school if you use both), the Hub address set (the digest cannot be turned on without one). The digest goes only to the account's own address.

- [ ] **Consent.** Settings > SaveSphere > Email digest, pick the Gmail account, "Allow sending" (a step-up). Pass: the consent screen asks only the send scope and the identity scopes (Google: `gmail.send openid email`; Graph: `openid offline_access Mail.Send`); with Google's Testing mode record what the consent screen says. A different account than the connection's is refused (`account-mismatch`) and its grant revoked.
- [ ] **Test send.** "Send test". Pass: an email arrives in that account's inbox from itself, with four counts and one link to the Hub and no title or text; the Sent folder holds it; the Hub log has `savesphere.email-digest-sent` with counts only.
- [ ] **The schedule.** Set a schedule two minutes out and a day with something due. Pass: one digest arrives; an empty day sends nothing; quiet hours defer it; a Hub that was down sends at most one catch-up.
- [ ] **Microsoft 365.** Repeat for the Graph account, and record that Graph's `/me` id equals the id token's object id for a personal and for a work account.
- [ ] **Revoke.** "Revoke". Pass: the send token is forgotten; for Google record whether the read connection also stops (`reauthorize-needed`); for Microsoft remove the grant on the account's app-access page.
- [ ] **IMAP.** Pass: an IMAP connection cannot be picked (it cannot send).

**Result: OWED.**

### M2. A real local model and a real Anthropic key through the broker

Sources: PD-252, PD-253, Milestones 1026, 1031, 1032 and 1035. Throwaway notes. **Set the monthly cap to a few dollars before the cloud steps.**

- [ ] **Local endpoint.** AI settings > Add local provider with an Ollama or LM Studio base URL (a LAN or loopback address needs no confirmation; a Tailscale or other non-LAN address shows the two-step confirmation naming the host and port). Enable the Copilot for the local provider and ask a question. Pass: the answer carries citations, the ledger row says local and zero cost, nothing left the host. Send back: the model id, slot assumptions that were wrong (the slots of a local model are inferred from its id) and any `invalid-response`.
- [ ] **Anthropic.** Add Anthropic with your key (write-only), set a nonzero cap, acknowledge the disclosure and enable the Copilot, then cloud recognition on one image. Pass: each call has a disclosure record and a ledger row; the cost is within the estimate; `claude-sonnet-5-5` works. **Record the real model ids, the real prices and whether the `anthropic-version` header value is accepted** (they are shipped from a 2026-11-03 list and unverified); edit the prices in AI settings if they differ.
- [ ] **The spend cap.** Lower the cap below the month's spend. Pass: the next call is refused as `spend-cap` with an empty provider call log, a disclosure row `refused:spend-cap` and the audit event; a cloud task with a zero cap is refused.
- [ ] **Never send to cloud and the vault.** Mark an item never-cloud and ask a question that would retrieve it. Pass: it is left out and counted; a vault item is never sent.
- [ ] **Organization.** Capture a note with the organization task on. Pass: a proposal lands in the inbox with confidence words, Accept applies an undoable "AI" revision, Reject records the choice. Record whether the prompts and the strict parser suit the real model.
- [ ] **Cloud handwriting and scans.** Run "Recognize with cloud" on a real handwriting page and a real scan. Record quality in words; the prompts are unvalidated against real input.
- [ ] **Summaries and related items.** Summarize a notebook; open Related items. Record whether the similarity floor (0.5) suits the real embedding model.

**Result: OWED.**

### M3. The Copilot on the owner's own notes, judged for citation quality

Sources: PD-258, Milestone 1045. The citation check is lexical (0.6 of the content words and the figures, plus embedding similarity when the local embedder is ready); negation and a padded false claim pass.

- [ ] **A corpus of true and false claims.** Write 20 questions over your own notes with the answer you know. Ask each. Record per question: correct, correct with a wrong citation, unsupported claim shown as supported, or refused.
- [ ] **Adversarial.** Ask 5 questions whose honest answer is "your notes do not say"; ask 5 that invite a negation ("is X NOT Y?"). Pass: no claim is shown as supported by a passage that says the opposite; record each failure.
- [ ] **Scope and threads.** Use the notebook, date and "only this item" scopes and open a thread over ten turns. Record anything that looks wrong.
- [ ] **Verdict.** Record whether the Copilot may be called trustworthy for the first release (the plan says a review against a real model and an owner-written corpus is needed first). Send back: the counts above and the verdict.

**Result: OWED.**

### M4. The 50,000-item search on a real corpus

Sources: PD-255, PD-265, Milestone 1046. The benchmarks used synthetic items and a hash embedder.

- [ ] On the reference host with your real library at or near 50,000 items and the real embedding model installed and backfilled, run 50 representative queries (keyword, a synonym, a filtered one). Pass: full-text p95 under 200 ms and hybrid p95 under 1 s, with the kinds of hits you expect (typed text, property values, OCR, handwriting, transcripts, PDF annotations). Send back: p50 and p95 and the vector coverage the header reports.
- [ ] A vault item is never a result even for a query that matches it.

**Result: OWED.**

### B1. Browser passes with data of every new panel

Sources: Milestones 1010 to 1045 (the gates only rendered empty routes on an empty store with no provider). A production build served by the Hub (`npm run build:hub-web`) and, separately, `npm run build` for the Pages build. Use real data.

- [ ] **Direct routes.** Type each into the address bar and reload: `/savesphere`, `/savesphere/ask`, `/savesphere/ai`, `/savesphere/processing`, `/savesphere/inbox`, `/savesphere/agenda`, `/savesphere/reminders`, `/savesphere/journal`, `/savesphere/review`, `/savesphere/resurfaced` and `/savesphere/graph`, then the Types page and the views workspace from the SaveSphere sidebar and Ctrl+K (they have no route of their own). Pass: each renders (a fresh load needs no router state) and its lazy chunk loads on demand.
- [ ] **With data.** Walk the Ask panel (preview, local and cloud send, threads, delete one and all), a summary and Related items, the Resurfaced panel and Review list (dismiss, snooze, never, undo), the notification settings and the bell, the transcript panel (the seek with `preload="none"`, the `?t=` link), the inbox suggestions and the organize panel, the cloud recognition panel, the AI settings page (providers, keys, cap, ledger, CSV), the board and calendar (a real pointer drag), the saved searches and the freeze. Pass: nothing renders a string as HTML, nothing throws, and each says what it did.
- [ ] **No eager heavy code.** Open `/app` and `/savesphere` and read the network panel. Pass: no formula, query, graph, ask or settings chunk loads before it is needed.
- [ ] **Budgets.** `npm run build` and `npm run build:hub-web` run their `postbuild` (the cache budget, the SaveSphere bundle budgets and the prerender check). Pass: both exit 0; the Pages initial total is at or under 1,467.57 kB (1,379.8 kB at Milestone 1046) with no budget warning. Send back: the initial totals of both builds and the prefetch totals against 1,600 kB.
- [ ] **Themes and accessibility.** Look at every new screen in a light theme, a high-contrast mode and forced colors, with the keyboard only, and a screen reader on the Ask panel, the bell and the typed purge box. Record words.
- [ ] **Offline.** After a visit go offline and open a note and the Agenda. Pass: they load from the cache.

**Result: OWED.**

## Owner decisions

These are not passes and carry no OWED id. Each is the owner's, each is recorded as a dated PD-140 entry when decided, and none gates 32-SS5's BUILT status. The release gate does not wait on a decision that the owner records as "accept as built".

| Decision | State as built | Options |
|---|---|---|
| **Summaries and the vault id** (Milestone 1046) | `POST /summaries` and `/summaries/preview` answer a vault id 409 `vault` and an unknown id 404 (owner-only, by design: PD-252 tells the owner why). `ORACLE_EXCEPTIONS` in `vault-leak-exit.spec.ts` asserts both | Accept as is; or answer 404 for both (change the route and the exception) |
| **Related items cost** (Milestone 1046) | Up to six brute-force kNN scans, about 3 s p95 over 50,000 items with the vector store at 400,000 rows (about 1.1 s at 169,741); PD-255 sets no budget; the exit spec bounds it at 4,500 ms | Accept; fewer query vectors per request; or an approximate index; and, if accepted, set a budget |
| **Lexical citation limits** (Milestone 1045) | The check passes a claim at 0.6 of the content words with matching figures; negation and a padded false claim pass; untuned against a real model | Run M3 and decide whether the Copilot ships as "assistive, verify the citation"; tighten the check; or add an embedding or model-based check |
| **No unpin** (Milestone 1032) | A pin is permanent because a set union cannot express an unpin across replicas; a pinned toggle is locked | Accept; or design an unpin (a pin with a revision) before replicas carry pins |
| **No thread export** (Milestones 1035 and 1036) | Threads are always scrubbed; there is no "Include Copilot threads" toggle because the export has no derived-data hook | Accept; or add an export hook for derived data |
| **Desktop Ask and suggestions** (Milestones 1036 and 1042) | Electron shows "needs your Hub"; the inbox suggestions slot says suggestions are made on the Hub | Accept; or build the IPC bridge (preload, main process, `agent-protocol` methods over the owner session) |
| **Replica schema bumps** (Milestones 1032, 1038 and 1042) | The desktop replica is at 6 and Android at 7; pins, proposal counts and the `resurface` attribute are not in them | Accept; or bump (desktop 6 to 7, Android 7 to 8) so replicas honour stored dismissals and carry pins |
| **A real vault move operation** (Milestone 1045) | No repository operation moves a note into the vault; the pre-move text of such a note stays in `doc_blocks`, the backup copy and `loadReplicaPassages` | Build the operation with its own scrub and test |
| **An owner-or-device audit route** (Milestone 1040) | A real toast writes no `notification-sent` row and a phone cannot report `notification-permission-denied` | Accept; or build the route |
| **Inherited gaps** (PD-267) | The Android "Convert to text" entry, the `handwriting-model-consent` and `image-links-upgraded` events and the Hub-side idempotency key for replica attachment attach stay deferred and non-gating | Accept for the first release, or schedule |
| **Waivers** | Any pass above that the owner will not run | A dated PD-140 entry per pass |
| **The release label** | Not chosen | Decide at the gate (what the first release is called and how it is versioned) |

## Owed items collected from the milestone entries

Nothing is dropped: each owed item of each [plan entry](PHASE32SS5_PLAN.md#deviations-and-implementation-notes) is listed with its source and the step that carries it.

| Source | Owed item | Carried by |
|---|---|---|
| 1001, 1011, 1013, 1021 | The Android views and formula figures; the Hub on its real host with a concurrent writer | A4, H3 |
| 1002, 1028 | `onnxruntime-node` under the service account and on arm64; the telemetry of the Linux build; the model licence; the reference-host re-time | H1, H2, H6, H3 |
| 1003, 1030 | The service-account transcription run; real recordings and a 2 to 4 hour file; the glibc runtime stage and the SEA | H1, H4, H5 |
| 1004, 1040 | Real Doze, OEM battery optimization, the exact-alarm toggle, a reboot with a real lock, the lock-screen look, the permission dialog, the tap opening an item cold and warm; the Play policy on `USE_EXACT_ALARM` | A1 |
| 1005, 1019 | Real Anki exports; the Anki desktop and AnkiDroid opening the export | K1, K2 |
| 1005, 1020 | The graph frame rate on a physical display (and the Electron and Android cases, not applicable as built) | G1 |
| 1010 to 1018, 1024 | Browser passes of the Track A and B screens; a real pointer drag of the board and the calendar | B1 |
| 1021, 1022, 1023 | The Android structure screens, the inbox and the due-reminders list on devices; TalkBack, font scale; the Maestro flows | A5 |
| 1026, 1031, 1032, 1035, 1037, 1038 | A real Anthropic key and a real local server; the model ids, the prices and the `anthropic-version` value; the prompts and parsers against real models; the related-items floor | M2 |
| 1027 to 1033, 1036 to 1041 | A browser pass with data of the AI, Ask, summary, related, resurfaced, digest and notification panels | B1 |
| 1029, 1046 | The end-to-end uncached hybrid query; a real corpus for the relevance floor and the 50,000-item budgets | H3, M4 |
| 1040 | The desktop toast, click, Focus Assist and resume; the settings-sync round trip of the preferences into the Agent | D3 |
| 1041 | A real Gmail and Microsoft 365 send; the re-consent; whether revoking the Google send token kills the read token; Graph's `/me` id | M1 |
| 1042 | The `FLAG_SECURE` flag, the recents thumbnail, a screen recording, the Maestro flow; the Ask and inbox handoffs on a phone | A2, A3 |
| 1043 | The live desktop vault: unlock, suspend, lock screen, idle, clipboard, offline, accessibility | D1 |
| 1044 | A live desktop purge and the tombstones reaching a replica | D2 |
| 1045 | The Copilot's citation quality on real notes; the elevated `hub-integration` spec | M3, H7 |
| 1034, 1035, 1037, 1046 | The summaries 409, the related-items cost, the citation limits, no unpin, no thread export, the replica bumps, a vault move operation, the audit route | The owner decisions above |

## Results

Fill one row per pass in the commit that runs it. The result cells are blank: no pass has been run.

| Pass | Gates | Status | Date | Machine and versions | Evidence (counts and words only) | Notes |
|---|---|---|---|---|---|---|
| A1 Android alarms and notifications (OWED-ANDROID-ALARMS-DEVICE) | Release | OWED | | | | |
| A2 `FLAG_SECURE` on a device (OWED-ANDROID-FLAG-SECURE-DEVICE) | Release | OWED | | | | |
| A3 Android Ask handoff and the native decision (OWED-ANDROID-COPILOT-NATIVE) | Release | OWED | | | | |
| A4 Views and formulas on the S25 Ultra and Tab (OWED-ANDROID-FORMULA-DEVICE) | Release | OWED | | | | |
| A5 Android structure screens and inbox | Release | OWED | | | | |
| G1 Graph frame rate (OWED-GRAPH-DEVICE-FPS) | Release | OWED | | | | |
| K1 Real Anki decks (OWED-ANKI-REAL-DECKS) | Release | OWED | | | | |
| K2 Anki desktop and AnkiDroid (OWED-ANKI-DESKTOP-OPEN) | Release | OWED | | | | |
| D1 Desktop vault (OWED-DESKTOP-VAULT-LIVE) | Release | OWED | | | | |
| D2 Desktop purge (OWED-DESKTOP-PURGE-LIVE) | Release | OWED | | | | |
| D3 Desktop toast | Release | OWED | | | | |
| H1 Service-account sidecars (OWED-HUB-SERVICE-ACCOUNT-SIDECARS) | Release | OWED | | | | |
| H2 ORT telemetry (OWED-ORT-TELEMETRY) | Release | PASSED | 2027-01-01 | CI, Linux Docker image, `552f3b9a` | Run 53118895010, job `ort-telemetry` success | |
| H3 Reference-host re-time (OWED-REF-HOST-RETIME) | Release | OWED | | | | |
| H4 Real recordings (OWED-RECORDINGS-REAL) | Release | OWED | | | | |
| H5 Docker glibc recheck (OWED-DOCKER-GLIBC-RECHECK) | Release | OWED | | | | |
| H6 Model licence record (OWED-MODEL-LICENCE) | Release | OWED | | | | |
| H7 Elevated hub-integration spec | Release | OWED | | | | |
| M1 Email digest on real accounts | Release | OWED | | | | |
| M2 Real providers through the broker | Release | OWED | | | | |
| M3 Copilot citation quality on own notes | Release | OWED | | | | |
| M4 50,000-item real-corpus search | Release | OWED | | | | |
| B1 Browser passes with data | Release | OWED | | | | |
| Passes of 32-SS1 to 32-SS4 (see the checklist) | Release | OWED | | | | |
| Final consolidated automated gate | BUILT | Recorded in the [plan's final gate record](PHASE32SS5_PLAN.md#phase-32-ss5-final-gate-record) | | | | |

### Sign-off

| Device or run | Owner | Date | Status |
|---|---|---|---|
| Android phone and tablet (A1 to A5) | | | OWED |
| Windows desktop (D1 to D3, G1) | | | OWED |
| Anki applications (K1, K2) | | | OWED |
| Hub host, Docker and elevated runs (H1 to H7) | | | OWED |
| Real accounts and providers (M1 to M4) | | | OWED |
| Browser passes (B1) | | | OWED |
| 32-SS1 to 32-SS4 passes run or waived | | | OWED |
| Owner decisions recorded | | | OWED |
| Release label decided | | | OWED |
| **SaveSphere first release declared** | | | OWED |

**Closing rule.** Per [PD-265](PHASE32SS5_PLAN.md#pd-265--closure-and-the-first-release-gate), Phase 32-SS5 is BUILT at Milestone 1047 because its automated exit gate is green; the build is complete and gated today and does not wait on any row above. **The first SaveSphere release may be declared only when every row above, and every pass of 32-SS1 to 32-SS4 in the checklist, is Pass or Waived under a dated PD-140 entry, the owner decisions are recorded and the release label is decided.** A Fail is a defect against the phase it tests and is fixed and rerun. Results are recorded in the commit that runs them, with the same counts-and-words discipline.

## Commands

Use Node 24 and npm 11.19; run from the repository root.

| Purpose | Command |
|---|---|
| Full regressions | `npm test`, `npm run lint`, `npm run test:electron`, `npm run test:high-consequence`, `npm run check:generated`, `npm run check:dockerfiles`, `npm run check:portable`, `npm run check:mobile`, `npm run check:inventory`, `npm run check:hosts`, `npm run check:names` |
| Hub (includes the Track C, Track D and exit gate specs and the as-built audit) | `npm run test:hub` |
| The as-built audit alone | `npx vitest run --config vitest.hub.config.mts apps/hub/src/savesphere/savesphere-ss5-asbuilt-audit.spec.ts` |
| The 50,000-item benchmarks | `npm run test:perf` or `npx vitest run --config vitest.perf.config.mts apps/hub/src/savesphere/ai/hybrid/hybrid-search.perf.spec.ts apps/hub/src/savesphere/exit/search-budgets.perf.spec.ts` |
| Packages (the formula, AI, SRS, savesphere and contracts suites) | `npm run test:packages` |
| Electron host, the offline matrix and the bundle specs | `npm run test:electron` |
| Android | `npm run test:mobile`, `npm run check:mobile`, `node --test tests/mobile-native-privacy.test.mjs tests/mobile-secure-screen.test.mjs`, `./gradlew :dude-devtools-alarms:testDebugUnitTest :dude-devtools-secure-screen:testDebugUnitTest` from `apps/mobile/android` (use `gradlew.bat` on Windows), `maestro test apps/mobile/.maestro/live/vault-secure-screen.yaml` |
| Production build and budgets | `npm run build`, `npm run build:hub-web` (the `postbuild` runs the cache budget, `scripts/check-savesphere-bundle-budgets.mjs` and the prerender check) |
| Compiled Hub | `npm run hub:compile`, `npm run check:hub-capabilities`, `npm run hub:stage`, `npm run hub:sea` |
| Data-scope inventory | `node scripts/data-scope-inventory.mjs --check` |
