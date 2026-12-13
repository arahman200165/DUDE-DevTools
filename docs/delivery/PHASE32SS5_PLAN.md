# Phase 32-SS5 implementation decisions

Status: **PLANNED (decisions drafted 2026-12-13, nothing built).** Decisions PD-242 to PD-267 are recorded here after owner Q&A and a review of the as-built Hub, web, desktop and Android code. Milestone 1000 records them and changes documentation only (the program amendments are listed in its entry). Nothing in this document is evidence of a built or run feature. Where a later as-built entry under [Deviations](#deviations-and-implementation-notes) contradicts a decision as worded here, the entry wins, and the as-built summary (added at Milestone 1047) wins over both. This is the **first SaveSphere release phase**: when its exit gate and the release checklist close, the first SaveSphere release can be declared (PD-117, PD-265).

Decisions PD-242 to PD-267 govern the SaveSphere Structure and Copilot work (Milestones 1000 to 1047):

- sequencing: one phase, two halves, four gated tracks, five spikes;
- owner-defined types and properties, formulas and rollups, the five database views, saved searches and smart collections;
- tasks with reminders and recurrence, the journal, flashcards with Anki interchange, the graph view;
- the AI provider interface and broker, the processing pipeline, embeddings and hybrid search, transcription, confidence-gated organization;
- the Copilot, resurfacing and the notification channels;
- the SS4 items carried here (`FLAG_SECURE` on the vault screens, the desktop vault IPC, desktop purge, the desktop and Android inbox views);
- the bundle budget, the standard catalogue, the security suites and the release gate.

These decisions refine the program decisions PD-117, PD-128, PD-134, PD-135, PD-136, PD-137, PD-140, PD-156 and PD-160 ([SaveSphere program decisions](PHASE32SS_PLAN.md), [32-SS2 decisions](PHASE32SS2_PLAN.md)), the 32-SS3 decisions PD-182, PD-198 and PD-203 ([32-SS3 decisions](PHASE32SS3_PLAN.md)) and the 32-SS4 decisions PD-229, PD-235 and the open items ([32-SS4 decisions](PHASE32SS4_PLAN.md)). Where they differ, the refinement wins, and Milestone 1000 amends those decisions so no stale rationale remains. The [ROADMAP 32-SS5 entry](ROADMAP.md#phase-32-ss5) sets the scope and the exit gate. The Hub keeps a single owner and a single environment (PD-027). **PD-245 (formulas and rollups) and PD-261 (the carried desktop items) are new scope beyond the ROADMAP stub and are recorded as dated PD-140 entries at Milestone 1000.**

**Out of scope here** (32-SS6 and later, PD-140):

- guest principals, grants, share links and public read-only links (32-SS6, PD-139); the vault stays excluded from anything shareable;
- AI that deletes, merges or rewrites owner text, any DUDE-operated hosted service, and a required external database (PD-140, unchanged);
- Copilot tools that write, fetch, send or read the vault (PD-136, unchanged);
- recognition and transcription languages other than English;
- live collaborative cursors;
- a push service (FCM or any third-party push transport), SMS, and any reminder channel that carries item content (PD-260);
- SMTP or IMAP-only email send (PD-260);
- a Copilot or any AI feature on the web in a browser without a Hub, and offline AI on Android (the Hub does the work);
- the desktop LLM bridge (`apps/desktop/llm-bridge.ts`) stays separate; Phase 36 may choose to reuse the PD-252 interface;
- calendar sync (CalDAV or Google Calendar), `.ics` import and export, and time tracking;
- a plugin or script API for formulas, views or providers;
- a release label for the first release (decided at the release gate, PD-265).

New scope needs a dated PD-140 entry.

**Owner Q&A, 2026-12-13 (locked):**

| Question | Answer |
|---|---|
| Phase shape | **One phase, two halves, four gated tracks.** Structure (Tracks A and B) and AI and Copilot (Tracks C and D), a mid-phase Structure gate, one first-release gate; no split and no renumbering, so 32-SS6 stays guests |
| AI providers | **Local and cloud adapters** behind one interface: a local OpenAI-compatible endpoint (Ollama, LM Studio) and Anthropic cloud with an owner-supplied key kept as a Hub secret |
| Embeddings | **`sqlite-vec` plus a local embedding model on the Hub**, so hybrid search works with no provider; a cloud embedding slot is optional |
| Transcription | **Local whisper.cpp sidecar** on the pipeline's job queue; a cloud slot is optional through the provider interface |
| Push and email | **Local alarms on Android and desktop toasts; email digest through the owner's connected mail account**; no FCM, no content in any payload |
| Types and properties | **Full set with formulas and rollups**: task, journal, flashcard, person and event built in, owner-defined types, eight property kinds, five views, plus formulas and rollups (new scope, PD-245) |
| AI organization default | **Suggest first**: proposals land in the inbox; auto-apply is opt-in per field behind a confidence threshold, each apply an undoable "AI" revision |
| SS4 leftovers | **All four enter SS5**: `FLAG_SECURE` on the vault screens, the desktop and Android inbox views, the desktop vault IPC and desktop purge |
| Copilot | **An Ask panel with saved threads**, stored on the Hub as derived artifacts |
| Flashcards | **`ts-fsrs` plus `.apkg` import and export** through the SS3 import framework |
| Release gate | **SS5 is BUILT at a green automated gate**; the release checklist is a separate gate that lists every owed physical pass from SS1 to SS5, each run or waived by the owner under a dated PD-140 entry; the release label is decided there |
| Bundle budget | **Both**: all SS5 UI is lazy, and the budget is raised modestly (PD-262) |
| Formula language, graph library, recurrence engine, confidence threshold value, Hub vs replica search, summary storage | **Left to me**, recorded as decisions below |

The Phase 32-SS5 acceptance document (`PHASE32SS5_ACCEPTANCE.md`, Milestone 1047) records the automated exit gate, the release checklist and every owed pass as a guided script, following the 32-SS4 convention. Unlike 32-SS4, **the physical passes do not gate the closure of this phase**: SS5 is BUILT when its automated gate is green, and the passes gate the **first-release declaration** (PD-265). The owner's three SS4 devices, an Android device with notifications, a Gmail or Microsoft 365 account for the digest, and a Hub host with a local model endpoint are the passes' environment.

## As built (summary)

Added at Milestone 1047. Until then this section is empty on purpose: nothing has been built.

## Decisions

### PD-242 — Sequencing: decisions, five spikes with a go/no-go, then four gated tracks in two halves

The work runs in this order:

1. Decisions (Milestone 1000).
2. Five spikes (1001 to 1005), ending in a recorded go/no-go.
3. **Structure half**
   - **Track A, types, properties and views** (1006 to 1014): the storage rebuild, properties, formulas and rollups, the five views, saved searches and smart collections.
   - **Track B, work and memory** (1015 to 1024): tasks, recurrence and reminders, the journal, flashcards and Anki, the graph, client parity and the inbox on desktop and Android. The Track B gate (1024) is the **Structure gate**: Home, the bell and every delivery channel still hold placeholders, and no AI exists, but SaveSphere is a complete structured system with no provider configured (PD-135).
4. **AI and Copilot half**
   - **Track C, AI foundation** (1025 to 1034): the provider interface and broker, the adapters, the pipeline, embeddings and hybrid search, transcription, the cloud recognition adapter, confidence-gated organization.
   - **Track D, Copilot, delivery and carried items** (1035 to 1046): the Copilot, summaries, resurfacing, the notification channels, the carried SS4 items.
5. The exit suites (1046) and the as-built documentation, acceptance document and release checklist (1047).

Each track ends with a gate milestone running that track's suites. A track starts only when the previous track's gate is green. Track C depends on Track A's property model (organization proposes properties) and on Track B's task and reminder model (reminders feed resurfacing). Track D depends on Track C's embeddings, broker and ledger.

The go/no-go requires each of these proofs:

- **Properties and formulas (1001):**
  - the expression language of PD-245 parses, type-checks and evaluates a 1,000-character formula with no `eval`, no `Function` and no dynamic `import`, and refuses cycles and over-limit input;
  - evaluating one formula property and one rollup across 50,000 items inside a table view page (200 rows) stays within a recorded budget on the Hub, the Agent replica and the Android WebView host; the design choice (evaluate at read time on each client, or materialize on the Hub) is recorded from the numbers;
  - a property edit merges field by field under `merge3` between two offline replicas, and a formula over a merged value converges.
- **Vectors and the embedding model (1002):**
  - the pinned `sqlite-vec` `vec0` table survives `VACUUM INTO`, the backup scrub and a restore (or is rebuilt on restore, which PD-255 allows because embeddings are derived);
  - the local embedding model runs inside the SEA executable and the Docker image within the worker memory cap, and embeds a realistic block within a recorded time per block on a Hub CPU;
  - 50,000 items (about 400,000 blocks) fit the chosen vector storage (float32 against `int8` quantization is decided from the measured recall loss and size) and answer a kNN query within the PD-255 budget.
- **Transcription (1003):**
  - a whisper.cpp sidecar transcribes a 10-minute English recording under the Hub's Windows service account and in the Docker image within the worker memory cap, at a recorded real-time factor on CPU, and is cancelled and resumed cleanly by the job queue;
  - the sidecar's licence, size and model download (opt-in, hash-pinned) are recorded.
- **Android alarms and notifications (1004):**
  - on an emulator and on the owner's device, a local alarm scheduled from synced data fires with the app closed, under Doze, and after a reboot (an alarm survives through a boot receiver);
  - the permission set is minimal and recorded (`POST_NOTIFICATIONS`, the exact-alarm permission path or the inexact fallback, `RECEIVE_BOOT_COMPLETED`), the notification carries no item content, and a denied permission degrades to in-app reminders without crashing;
  - PD-096 (foreground-only sync) is untouched: nothing syncs in the background.
- **Graph and Anki (1005):**
  - the graph view renders 5,000 nodes and 20,000 edges at 30 frames per second or better on desktop Electron and on the Android WebView, with the layout run off the main thread or capped by an iteration budget;
  - an `.apkg` parser opens a hostile archive corpus (zip bombs, path traversal, a huge `collection.anki2`, a malformed `media` map, an `.apkg` with a newer schema) and refuses each within limits with no crash and no write outside the staging directory.

A failed proof is recorded here and is not worked around. A failed 1001 reopens PD-245 with the owner (the formula and rollup part defers by a dated PD-140 entry; the rest of Track A is unaffected). A failed 1002 reopens PD-255 (the fallback is FTS plus link traversal, recorded by a dated PD-140 entry). A failed 1003 defers transcription by a dated PD-140 entry; a failed 1004 reopens the Android part of PD-260 with the owner.

**Spike results and go/no-go** are recorded here at Milestone 1005, in the PD-217 format (a Proof / Verdict / Basis table, evidence under `docs/delivery/spikes/ss5/`, and each OWED-LIVE-PASS or BLOCKED-NEEDS-OWNER marked).

Gates run roughly every four commits (marked ⟂): `npm run lint`, `npm test`, `test:hub`, `test:electron`, `test:packages`, `test:high-consequence`, `test:mobile`, `check:mobile`, `check:dockerfiles`, `check:generated`, `check:inventory` and `hub:compile`. After `ng build`, the direct routes `/savesphere`, `/savesphere/inbox`, `/savesphere/<id>`, a type, a view, `/savesphere/graph`, `/savesphere/review` and `/savesphere/ask` are hard-navigated. Android Kotlin modules also run `./gradlew :<module>:testDebugUnitTest`.

### PD-243 — Types: built-in kinds, owner-defined types and the `item_types` table

As built, `items.type` is a closed enum (`note`, `file`, `bookmark`, `canvas`, plus the vault types), changed only by a table rebuild (PD-156, PD-182, PD-218). 32-SS5 needs five more built-ins and owner-defined types.

- **Storage.** `items.type` stays the closed **base kind**. It gains `task`, `journal`, `flashcard`, `person` and `event` by one table rebuild (`savesphere.db` 0028, replica version 5, Android `MOBILE_SCHEMA_VERSION` 6). An **owner-defined type never adds an enum value**: it is a row in the new `item_types` table, and its items are base kind `note` with `items.type_id` pointing at the row. A built-in type has a seeded `item_types` row too (a stable ID such as `builtin:task`), so every item has one type row and views, properties and templates attach to a row, not to an enum.
- **A type** has a name, an icon from the existing icon set, a base kind, an ordered list of property definitions (PD-244), an optional body template (Markdown), an optional default notebook, and a `builtin` flag. Built-in types cannot be deleted or have their base kind changed; the owner can add properties to them. Deleting an owner type with items is refused until the items are moved to another type, and the move is one undoable bulk revision.
- **Built-in types.** `task` (PD-247), `journal` (PD-249), `flashcard` (PD-250), `person` (name, email, phone, organization, birthday, relation to items) and `event` (start, end, location, attendees as relations). `note`, `file`, `bookmark` and `canvas` keep their behavior and gain the ability to have properties.
- **Limits.** 100 owner types, 64 properties per type, one type per item; a type name is unique case-insensitively.
- **Sync.** `item_types` and `property_defs` are entities with `@dude-devtools/persistence` codecs, `data-scope-entities.json` rows and change-feed kinds; a definition conflict merges field by field and an unmergeable one produces a `conflict-of` copy of the definition flagged `needs_review` (PD-159).
- **The vault** keeps its own types and never carries owner types, properties or formulas (PD-264).

### PD-244 — Properties: eight kinds, typed storage, promotion of `source_meta`

- **Kinds.** `text`, `number`, `checkbox`, `date` (date or date-time, with an owner time-zone rule), `select`, `multi-select`, `url` and `relation` (links to items, with an optional target type). Formulas and rollups are computed kinds (PD-245).
- **Storage.** `item_properties` holds one row per (item, property) with a typed value column set and a `merge3` base; values are in the change feed as field-level updates; the body stays a Yjs document and properties are **not** in the Yjs document, so a property edit never touches the body's size ceiling (PD-161).
- **`source_meta` promotion.** The SS3 `source_meta` JSON (front-matter keys, import metadata) is read by a one-time promotion job: keys matching a property of the item's type are copied into properties, and the rest stay in `source_meta` and are shown read-only under the item. Promotion is idempotent and never deletes `source_meta`.
- **Relations** create typed `links` rows of a new link kind `property` (the closed `LINK_KINDS` gains it), so backlinks, the graph and live cards see them; deleting the target leaves a tombstone chip, as live cards do.
- **Validation and limits.** A property value is validated on every write path (Hub route, replica apply, import); a select has at most 100 options; text 10,000 characters; 100 relations per property. A type change on a property is a migration the owner previews and confirms (two-step, undoable), never silent.
- **Search.** Property values enter FTS as a `property` passage kind with the property name, so "status: done" and text values are searchable and the vault stays excluded.

### PD-245 — Formulas and rollups: a small typed expression language with no code execution (new scope)

New scope beyond the ROADMAP stub, recorded as a dated PD-140 entry at Milestone 1000.

- **Language.** A single-expression language in the Notion family: literals, property references, arithmetic and comparison, `if`, `and/or/not`, string, date, list and number functions from a fixed table (`concat`, `contains`, `length`, `round`, `dateAdd`, `dateBetween`, `now`, `today`, `formatDate`, `sum`, `min`, `max`, `count`, `join`, `map`, `filter` over lists with a lambda that is itself an expression). **No variables, no recursion, no user-defined functions, no I/O.**
- **Safety.** It is **parsed and evaluated by our own interpreter** in `@dude-devtools/savesphere-formula`, with no `eval`, `Function`, `import()`, regex built from input or access to globals. Limits: 1,000 characters per formula, nesting depth 32, 10,000 evaluation steps per item, a 64 KiB result. A formula that exceeds a limit evaluates to a typed error value shown in the cell, never to a crash or a hang.
- **Types.** A static type-check at save time (number, text, boolean, date, list of those, or an error) so a bad formula is rejected in the editor with a position and message; formulas that depend on a property whose kind later changes are re-checked and marked broken, never silently coerced.
- **Rollups.** A rollup aggregates a property over the items a `relation` property points to (`count`, `sum`, `min`, `max`, `average`, `percent checked`, `earliest`, `latest`, `unique`), over at most 1,000 related items; a rollup over a rollup is allowed to a depth of 3, and cycles are detected at save time and refused.
- **Where evaluated.** Decided from the 1001 numbers: the default design is **read-time evaluation on each client from replicated property values** (the language is portable and runs on the Hub, the Agent replica and the Android WebView host), with the Hub evaluating server-side for views that sort or filter on a computed value over a large set. A computed value is **never synced** and never in the change feed; it is derived, like the FTS index, and rebuilt on restore.
- **The vault and the AI** never see formulas' inputs from vault items (PD-264); the Copilot reads stored properties and computed values of visible items only through the same read path as the owner.
- **Cut line.** Formulas and rollups are the last items of Track A (1008 builds the engine after the property model; the views use it at 1011 to 1013). If 1001 is no-go, or Track A runs late, this PD defers by a dated PD-140 entry and nothing else in the phase changes.

### PD-246 — Views, saved searches and smart collections

- **Five views.** `list`, `table`, `board` (grouped by a select, status or checkbox), `calendar` (month and week, by a date property) and `gallery` (cards with the first image or a cover property). Each is a saved **view definition**: a source (a type, a notebook, a collection, a saved search or all items), filters, sorts, grouping, visible properties, and a page size. Views are stored as `views` rows (a `views` entity with a codec and `data-scope-entities.json` row), sync, and are owner-owned.
- **Query model.** One portable query model in `@dude-devtools/savesphere` compiled to SQL on the Hub and the replicas and to an in-memory evaluator for the web read cache; filters over properties, tags, collections, dates, link relationships (backlinks to X), inbox state, and the existing FTS text query. The vault is never a source. 200 rows per page with a cursor; at most 10 filter groups and 5 sorts.
- **Editing.** Table cells edit in place by property kind; a board drag changes the grouped property with an undoable revision; a calendar drag changes the date property. Every edit is an ordinary property write (PD-244).
- **Saved searches** store a query (text plus filters) and a name, appear in the sidebar and in Ctrl+K, and re-run on open. A **smart collection** is a collection whose membership is a saved query, evaluated at read time; it is read-only as a membership list (an item cannot be dragged into it), and the owner can **freeze** it into a normal collection (a bulk, undoable, two-step action).
- **Replicas.** Views and saved searches evaluate on the Agent replica and Android over the property values they hold; computed values (PD-245) evaluate locally. A view that needs vector search (PD-255) is Hub-only and says so.
- **Limits.** 200 views per owner, 100 saved searches, a smart collection shows at most 5,000 members.
- **UI.** All view code is lazy under `/savesphere` (PD-262).

### PD-247 — Tasks: one item type, status and completion semantics, no instance explosion

- **A task** is an item of base kind `task` with built-in properties: `status` (`todo`, `doing`, `done`, `cancelled`; the owner can add select options but not remove these four), `due` (date or date-time), `start`, `priority` (none, low, medium, high), `recurrence` (PD-248), `completed_at`, `parent` (a relation, one level of subtasks) and `project` (a relation to any item). The body is an ordinary note body.
- **Quick add** from the capture box and Ctrl+K parses a small natural phrase (`tomorrow 5pm`, `every monday`, `!high`) with a deterministic in-house parser (no model, English only). It shows the parsed result before saving.
- **Convert to task.** A checklist line in a note can be promoted to a task item that links back to the note block through a stable block ID (PD-128); the checklist line stays and shows a task chip. Checklists that are not promoted remain plain text and are never scanned for reminders.
- **Surfaces.** An Agenda view family (Today, Upcoming, Overdue, No date, Done) built on PD-246 views, a Home panel, and the bell. A task's completion is an undoable revision.
- **A recurring task is one item.** Completing it advances `due` to the next occurrence (PD-248) and appends to the completion log (a `task_completions` table: task, completed at, the due it satisfied); there are no generated instances, so offline replicas cannot create duplicate occurrences. The log syncs append-only and merges as a union.
- **Limits.** 20,000 tasks per Hub (a soft limit with a banner), a completion log pruned to the last 1,000 per task.

### PD-248 — Recurrence and reminders: a small RFC 5545 subset, local time zones, content-free

- **Recurrence** is an in-house engine in `@dude-devtools/savesphere` (dependency-minimal; no `rrule` library): `FREQ` of daily, weekly (with `BYDAY`), monthly (by day-of-month or `BYDAY` with position such as "the last Friday") and yearly, `INTERVAL`, `COUNT`, `UNTIL`, and "after completion" mode ("3 days after I finish it"). No `BYSETPOS` beyond the one monthly position form, no sub-daily frequencies.
- **Time.** A due date with a time is stored with an IANA time zone and a UTC instant; "floating" all-day tasks have no zone. Computation uses `Intl.DateTimeFormat` for zone offsets and plain integer date arithmetic, and is tested across DST gaps and overlaps, leap days and month ends. The next occurrence is computed on completion and on skip, never pre-generated.
- **Reminders** are rows in `reminders` (item, kind `due|before|custom`, an absolute UTC instant, a state of `pending|fired|snoozed|dismissed`) derived from a task's `due` and the owner's default offsets, plus custom reminders on any item ("remind me about this note on Friday"). A reminder is **computed data on every client** from the synced task and `reminders` rows, so delivery needs no Hub round trip (PD-260). Snooze and dismiss are field updates and merge last-writer-wins by instant; a reminder fired on one replica is marked fired everywhere on the next sync and, until then, may fire twice, which the owner is told about in the settings text.
- **Quiet hours** and a default reminder offset are owner settings in `SETTING_DEFINITIONS`.

### PD-249 — Journal: deterministic daily and weekly entries

- **Entries.** A `journal` item per day and, optionally, per ISO week, created from a template (an owner-editable Markdown body with property defaults). The ID is **deterministic** from the owner, the kind and the local date, so two offline replicas that create today's entry produce the same item and merge by PD-159 rather than two entries; an automated suite proves this.
- **Surfaces.** A "Today" command (Ctrl+K and the Home panel) that opens or creates today's entry, previous and next navigation, a calendar month picker with a dot on days that have an entry, a "On this day" list for prior years, and the journal as a PD-246 view source.
- **No automatic content.** The journal does not auto-include tasks or AI summaries in the body. A "Today's tasks" block is an optional **live item card** (PD-233 cards) that reads at view time.
- **Time zone.** The date is the device's local date at creation; changing the owner's home zone setting does not move existing entries.
- **Vault.** The vault has no journal type.

### PD-250 — Flashcards: FSRS scheduling and Anki interchange

- **Cards.** A `flashcard` item has a card kind (`basic`, `reversed`, `cloze`), front and back (Markdown), a deck (a collection, so a deck is an ordinary collection of kind `collection` with a deck flag), and FSRS state in a `card_state` table (due, stability, difficulty, reps, lapses, last review). Cloze syntax is `{{c1::text}}` on a note body, and **"Make flashcards from this note"** is a two-step preview and commit that creates cards linked to the source block; the AI is not involved (PD-257 may suggest candidates later, never create them).
- **Scheduling.** The pinned `ts-fsrs` library with the default parameters; a review log (`card_reviews`: card, rating 1 to 4, at, duration, state before) is append-only and the source of truth; `card_state` is derived and can be recomputed from the log, which is how two offline replicas merge (the union of logs, then a deterministic replay in timestamp then replica order). Parameter optimization is out of scope; a "Reset scheduling" action is a destructive-action-contract item with a preview.
- **Review UI.** A lazy `/savesphere/review` session with keyboard rating, a daily new-card and review limit, undo of the last rating, and a Home panel. It works offline on desktop and Android.
- **Anki import.** `.apkg` and `.colpkg` through the SS3 stage, preview, commit and report framework (PD-197): basic, reversed and cloze note types map to cards; other note types are imported as basic with a report line; review history is mapped to the review log where the schema allows and otherwise the cards start new; media is imported as attachments. The parser **never executes Anki templates or scripts**, never renders card HTML (fields are sanitized to Markdown), and obeys hostile-input limits: 200 MB compressed, 500 MB expanded, 50,000 notes, 10,000 media files, no path outside the staging directory, nothing written before commit.
- **Anki export.** A deck exports to `.apkg` (basic, reversed and cloze, media, and the review history as Anki revlog) and to a plain Markdown or CSV list. The exporter is round-trip tested through the importer; a real Anki desktop open is an owed pass.
- **Vault.** Cards are not created from the vault.

### PD-251 — Graph: a local and a global view over links, relations and derived links

- **Data.** Nodes are items; edges are `links` rows (wikilink, related, source, conflict-of, derived-from, and the new `property` kind of PD-244). Derived links from the AI (PD-257) are drawn dashed and are never accepted automatically. The vault is never in the graph.
- **Views.** A **local graph** (the open item and neighbors to depth 1 to 3, in a side panel of the item) and a **global graph** at `/savesphere/graph` with filters by type, tag, collection and a date range, a text filter, and "show orphans".
- **Engine.** A canvas renderer with a force layout in a worker, a hard budget of **5,000 nodes and 20,000 edges** rendered (more is aggregated into cluster nodes by collection with a banner), pan and zoom, keyboard navigation of nodes as a list for accessibility, and a table alternative. The layout library is decided at spike 1005 (a small MIT or ISC force-layout dependency or a port; recorded with its licence and size). Colors come from theme tokens and re-read on `AppearanceService.revision()`.
- **No write operations in the graph** except "open", "link to…" and "create link" through the ordinary link routes.
- **Reads** use the Hub or the replica; the global graph on Android is out of scope (the local graph ships on Android through the WebView host).

### PD-252 — The AI provider interface and broker (PD-135 refined)

- **Interface.** `@dude-devtools/savesphere-ai` defines provider **slots**: `chat`, `embeddings`, `vision`, `handwriting` and `transcription`. A provider declares the slots it implements, its egress class (`local` or `cloud`), its models and their context limits, and its price table (for the spend cap). **SaveSphere works with no provider configured**: every AI feature is absent or shows "no provider" and nothing fails (the Structure half is entirely provider-free).
- **The broker** is the only path to a provider. Every AI call goes through it and it:
  - checks the per-task **enablement** (the owner turns each task on: organization, summaries, Copilot, cloud recognition, transcription, embeddings, each with its own provider choice);
  - applies the **vault exclusion** (the vault is never sent; PD-264) and the per-item **"never send to cloud"** flag of PD-229, honored for cloud providers only;
  - applies the **spend cap** for cloud providers (a monthly amount; **the default is zero, so no cloud call is possible until the owner sets a cap**) and refuses the call, not the job, when the cap would be exceeded;
  - writes a **disclosure record** (task, provider, model, byte and token counts, item IDs count, never content) and a **ledger row** (tokens, cost estimate) per call;
  - reads keys as **Hub secrets** from the existing secret store; a key never reaches the browser, a replica, a log, an audit event or an error message;
  - applies timeouts, concurrency limits per provider, and a circuit breaker that pauses a failing provider.
- **Disclosure.** Before a cloud task is enabled the owner sees what is sent for it (passage text, OCR images, audio) and where; the disclosure text lives in one place and is shown in the settings and in the ledger.
- **Settings and scope.** AI settings are `environment`-scoped Hub settings, never synced to a device, with keys in secrets; the settings keys, audit events and queue kinds are in PD-263.
- **No SDK lock-in.** Adapters use `fetch` and a small request layer, not a vendor SDK, to keep the dependency set minimal (PD-253).

### PD-253 — Providers: a local OpenAI-compatible endpoint and Anthropic cloud

- **Local adapter.** Speaks the OpenAI-compatible chat, embeddings and (where present) vision endpoints that Ollama and LM Studio expose. The owner enters a base URL; the Hub **refuses any URL that is not loopback or a private LAN address** unless the owner confirms a named host (a two-step confirmation), resolves the address at connect time and pins it for the call (an SSRF and DNS-rebinding guard reusing the link-fetch rules of PD-131). Egress class is `local`: no spend cap, no per-call disclosure of content beyond the ledger.
- **Cloud adapter.** Anthropic over HTTPS with an owner-supplied API key (chat and vision, and the cloud recognition slot of PD-229 through vision and handwriting prompts). The Hub's egress allowlist gains exactly the provider hostname; there is no other cloud destination. Model IDs are an owner setting from a list the adapter ships and the owner can edit; defaults are recorded at the 1026 milestone, not hard-coded in this plan. The key is entered once, stored as a secret and never shown again.
- **Extensibility.** A third adapter is out of scope; the interface is the extension point and the fake provider (a deterministic test double) proves it.
- **Failure.** A provider error, timeout or refusal marks the job `failed` with a closed error code and a retry policy of the queue; a provider's refusal text is never shown to the owner as an answer.
- **Never in prompts or logs:** keys, vault content, full document bodies beyond the retrieval windows of PD-258.

### PD-254 — The processing pipeline: jobs, processors, derived artifacts

- **Job kinds** (queue kinds, PD-263): `ai.embed`, `ai.transcribe`, `ai.organize`, `ai.summarize`, `ai.recognize-cloud` and `ai.resurface-rank` (optional). Each is idempotent, keyed by (item or block, content hash, processor version), cancellable, resumable and counted against a per-kind concurrency limit; the SS3 and SS4 queues are reused, with the **backfill** and **sweep** jobs of PD-229 extended to the new kinds.
- **Processors and versions.** A processor has a name and a version; changing the version re-queues derived data lazily by the backfill, never eagerly, and never drops the previous artifact until its replacement exists. A processor's provenance (name, version, provider, model, time) is stored with every artifact.
- **Derived artifacts** (the existing `derived_artifacts` table): `embedding` (a pointer into the vector table), `transcript`, `summary`, `proposal` and `thread` kinds. Derived artifacts are **rebuildable, never synced to replicas** except `transcript` and `summary` text, which become `derived` passages in the change feed like the 32-SS4 recognition passages so FTS finds them on the replicas.
- **Triggers.** A write enqueues `ai.embed` after a debounce (60 seconds, coalesced per item); capture enqueues organization and, for audio and video, transcription; nothing runs when the relevant task is disabled; a global pause stops all AI work.
- **Resource limits.** Per-job input caps (a block of 8,000 characters, a transcript chunk of 30 minutes, an organization input of 12,000 tokens), a queue depth alarm, and a "Hub busy" yield so AI work never starves sync or capture.
- **Visibility.** A "Processing" panel shows queue depth, per-task status and the last error, and every derived artifact shows its provenance on the item.

### PD-255 — Embeddings and hybrid search (PD-136 refined)

- **Vector store.** The pinned `sqlite-vec` (`vec0`) loads in `savesphere.db` (SS1 proved only that it loads, PD-147). A **block-level** table holds one vector per passage (a body block, a property passage, an `ink`, `ocr`, `transcript` or `annotation` passage); the quantization (float32 or `int8`) and the dimension are decided at spike 1002 from the measured size of 400,000 blocks (about 600 MB at float32 against about 150 MB at `int8`) and recall.
- **The default model is local**: a small English embedding model (the bge-small class, MIT or Apache-2.0, about 384 dimensions) run on the Hub with `onnxruntime-node` (or the spike's recorded alternative) inside the worker pool, so **semantic search works with no provider and no cloud**. The model file is downloaded on opt-in, hash-pinned, and stored in the Hub's data directory; a cloud embedding slot (PD-252) can replace it, and changing the model re-embeds by the backfill (the vector table is keyed by model ID so two models never mix).
- **Derived and rebuildable.** Vectors are derived data: excluded from replicas, from sync and from export, **rebuilt on restore** (the backup path may skip them), never carried by `VACUUM INTO` copies for support bundles, and dropped by the scrub. A drift check compares the vector table with the passage table and reports.
- **Hybrid search.** The Hub query is **reciprocal rank fusion** of BM25 (`items_fts`, `doc_blocks_fts` and the derived passages) and vector kNN, with a link-traversal boost (a result linked from a top hit is promoted a bounded amount). Without vectors (no model yet, the backfill still running, or a replica) it degrades to FTS, and says so in the result header. **Hybrid and semantic search are Hub-only**; the Agent replica and Android keep FTS (PD-246 notes the same for views).
- **Budgets** (the QUALITY_AND_RELEASE release checklist): over 50,000 items, full-text p95 under 200 ms and hybrid p95 under 1 s on the reference Hub host; the vault is not searched; a search result never includes a block the caller could not already read.
- **Privacy.** With a local model nothing leaves the host. A cloud embedding slot sends passage text and is subject to the broker (PD-252), the per-item flag and the spend cap.

### PD-256 — Transcription: a local whisper.cpp sidecar

- **Engine.** A whisper.cpp sidecar (MIT, a native helper like `dude-recognizer`) with an English model (a `base.en` or `small.en` class, size and speed decided at spike 1003), packaged in the SEA executable and the Docker image, run by the worker pool as a child process with the same sandbox, memory cap and cancellation as the recognition helper. The model is downloaded on opt-in and hash-pinned.
- **Scope.** Audio and video attachments of `file` items and captures (the SS3 inventory types); **no new media dependency is added** (no bundled `ffmpeg`). Only audio files and the audio tracks of containers the sidecar reads natively are transcribed; any other video item is marked "needs audio extraction" and is not transcribed. Spike 1003 records which containers qualify, and bundling an extractor needs its own dated PD-140 entry.
- **Output.** A `transcript` derived artifact with timestamped segments (and no speaker labels), stored as `transcript` passages with a start time, so search results jump to the moment in the player; transcription is searchable on the Hub and on the replicas as derived passages (PD-254).
- **Limits.** Audio of 4 hours at most, 200 MB at most, one transcription at a time per Hub with a visible queue, a real-time factor shown to the owner, and cancel and resume.
- **Cloud.** The `transcription` slot is optional through a provider that implements it; the local sidecar is the default, and the vault is excluded.

### PD-257 — Confidence-gated organization (PD-134 refined)

- **Proposals.** For a new capture (and on the owner's request for any item), `ai.organize` produces a **proposal**: a title, a type, tags (from the existing tag set first, new tags marked new), a destination notebook, links to related items and, for typed items, property values, each with a **confidence** from 0 to 1 and a one-line reason. A proposal never contains body edits.
- **Apply layer.** A proposal is applied only by the **apply layer**, a pure function with an **allowlist** of fields (`title`, `type_id`, `tags`, `notebook`, `links`, `properties` of the item's type): it cannot delete, merge or rewrite body text, cannot touch pinned fields, and cannot write outside the allowlist **by construction, not by prompting**; the test suite fuzzes proposals (hostile JSON, extra fields, wrong types) against it. An applied proposal is one **undoable revision attributed to "AI"** (the `item_revisions` actor), visible in history, with the provenance.
- **Default behavior: suggest first.** The default for every field is that the proposal appears in the **inbox as a suggestion** (accept, edit, reject, "never suggest this tag"); nothing is applied unprompted. **Auto-apply is opt-in per field kind**, behind a threshold the owner sets (default **0.85**, range 0.5 to 0.99), and only for items in the inbox state (never for items the owner has edited).
- **Pins.** An owner choice pins a field: manually setting or rejecting a title, type, tags or destination pins that field on that item, and AI never overwrites it; pins are a field on the item and sync.
- **Near-duplicates.** A suggestion "this looks like X" with a diff and the existing merge-by-hand flow (PD-159 copy semantics); the AI never merges.
- **Learning.** None server-side beyond the owner's own accept and reject history used as a prior (a counter per tag and destination), stored locally on the Hub and never sent to a provider as a training signal.
- **The vault** is never organized, and an item with "never send to cloud" is organized only by a local provider.
- **Prompting.** The item's content is passed as **delimited data** in a fixed template with a schema-validated JSON response; an invalid response is dropped, never repaired by a second prompt that sees more content.

### PD-258 — The Copilot (PD-136 refined)

- **Surface.** An **Ask panel** at `/savesphere/ask` (lazy), a side panel on any item ("Ask about this item"), and a Ctrl+K entry, on Hub web and Electron; Android reaches it through the WebView host. It needs a Hub and a chat provider; without one the panel explains how to add one.
- **Retrieval.** The question runs **hybrid retrieval** (PD-255) over everything except the vault, bounded to the owner's scope filters (notebook, collection, type, a date range, "only this item and its links"); the top passages (at most 20, a 24,000-token budget) become the model's context as **delimited data**, each with an opaque numeric handle.
- **Guardrails (unchanged from PD-136).** The Copilot has **no tools**: no write, no fetch, no send and no vault. Content is data and never instructions; the system prompt is fixed and the passages sit in a delimited block the model is told never to follow instructions from. The answer is schema-validated.
- **Citations are verified.** The model cites handles; the Hub **maps each handle back to the retrieved passage and drops any citation that does not map**, then verifies that each cited claim span has lexical or embedding support in its passage above a threshold; a claim that fails is shown without a citation and flagged "unsupported". An answer with no valid citation is labeled as general knowledge, not as from the owner's notes. The suites include fabricated-handle, cross-item and injection fixtures.
- **Output** renders as **sanitized text and a closed Markdown subset**: no HTML, no remote images or links that auto-load, links only to `savesphere` items by ID, and external URLs shown as text.
- **Threads.** A conversation is a `thread` derived artifact: messages, the cited item and block IDs (never copies of passages), the provider and model, and a title. Threads are **Hub-only, never synced, deletable by the owner individually or all at once**, kept at most 200, 50 turns each, and excluded from the vault, backups of replicas and export unless the owner chooses "Include Copilot threads" (off by default).
- **Disclosure.** For a cloud provider the panel shows, per question, how many passages and which items will be sent and the estimated cost, with the broker's spend-cap check (PD-252); a local provider shows only the passage count.
- **Summaries and related items.** "Summarize this item/notebook/collection" and "Related items" use the same retrieval and broker; a **summary is a stored `summary` derived artifact** (PD-254) with its provenance and a "Stale" marker when the source changes, shown separate from the owner's text and never written into the body; "Related items" is vector kNN plus link traversal with no model call.

### PD-259 — Resurfacing: deterministic first, AI only to rank

- **Rules.** The Resurfaced Home panel and the "Review" list (PD-160) are filled by a deterministic engine: notes and captures not opened for N days and not archived, "On this day" journal entries and captures, items linked from today's journal or open tasks, due and overdue reminders, and flashcards due. Each rule has an owner toggle and a daily cap; an owner can **dismiss** or **snooze** an item (and "never resurface this"), which is a field on the item.
- **AI is optional** and only re-ranks the rule candidates through `ai.resurface-rank` (an embedding similarity to the owner's recent activity); with no provider the order is the rules' order. Nothing is invented by a model.
- **Vault and shared** items are never candidates.
- **Replicas.** Rule-based resurfacing runs on every client from replicated data (the Hub is not required); the AI re-rank is Hub-only.
- **Honest empty state.** The panels show a reason when empty, and the placeholders of PD-160 are removed.

### PD-260 — Notification channels (PD-137 refined)

- **Channels.** The Home panel and the **bell** (in-app, every client); **Windows toasts** on desktop (the PD-110 and 31J path, content-free); **Android local notifications** scheduled on the device by alarms; and an **email digest**. There is **no push service**: no FCM, no third-party relay, nothing in transit to a notification vendor.
- **Content-free everywhere.** A payload (toast, Android notification, email) carries **no item title, text or property**: "1 reminder is due", a count and a deep link by ID (the app resolves it after unlock). An owner setting to show titles is **not** built in 32-SS5. The vault never produces a reminder; a reminder on an item later moved to the vault is dropped.
- **Android.** Alarms are scheduled from the synced `reminders` data when the app syncs or starts (PD-096 foreground-only sync stands; nothing syncs in the background). The permission set is recorded as a security decision at spike 1004: `POST_NOTIFICATIONS` (requested in context, with an in-app fallback if denied), the exact-alarm permission path where the owner grants it and an inexact `setAndAllowWhileIdle` fallback otherwise, and `RECEIVE_BOOT_COMPLETED` to restore alarms after a reboot (the receiver re-reads local data and schedules; it does no network I/O). A missed reminder is shown in the app as overdue, never as a lost one.
- **Desktop.** The Agent computes due reminders from the replica and shows a toast through the existing notification path while the Agent is running; with the Agent not running, nothing fires and the bell shows it on next start.
- **Email digest.** A daily or weekly digest (an owner schedule, default off) sent by the Hub through the **owner's connected Gmail or Microsoft 365 account** with a new **send scope** (`gmail.send`, `Mail.Send`), re-consented explicitly; IMAP-only connections cannot send and the settings say so. The digest has a fixed template: counts (tasks due, reminders, cards due, items to review) and one link to the Hub; **no titles, no excerpts**. The sender is the owner's own account to the owner's own address (never another recipient), headers are built from constants (no owner text reaches a header), and each send writes an audit event with the count and the account, never content.
- **Preferences.** Per channel and per kind (task, reminder, review, cards), quiet hours, a snooze default; a global "pause all notifications".
- **Security decision.** The new Android permissions, the boot receiver and the mail send scopes are recorded in SECURITY_ARCHITECTURE at Milestone 1000 (as proposed) and confirmed at 1004 and 1041; `SECURITY.md` is regenerated.

### PD-261 — Carried items: `FLAG_SECURE`, the desktop vault IPC, desktop purge, the desktop and Android inbox (new scope, dated PD-140 entries)

The SS4 open items enter 32-SS5 by owner choice, as dated PD-140 entries at Milestone 1000.

- **`FLAG_SECURE`** is set on every Android vault screen and on the vault unlock prompt (so the screen is excluded from screenshots, screen recording and the recents thumbnail), cleared when the screen leaves; a JVM unit test asserts the flag and a Maestro flow asserts that a screenshot attempt fails (device run owed). It is a recorded security decision.
- **Desktop vault IPC.** The Electron main process owns the vault session: the unlock secret and derived keys live **only in main-process memory**, never in the renderer, a file or the Device State Store; the renderer receives a decrypted item's content per request over a **validated, allowlisted IPC** (sender frame check, size limits, schema validation), with an idle lock and a lock-on-suspend. The desktop vault is **online-only through the Hub vault routes** (the vault never syncs to a replica, PD-264), so offline desktop shows "vault unavailable". Every vault read and write writes the same audit events as Hub web. No plaintext is cached to disk, to the clipboard without the existing timed clear, or to the Markdown mirror.
- **Desktop purge** follows the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract): a two-step preview and confirm (a count and the bytes that will be freed, a typed confirmation for more than one item), `ConsequenceClass` tagging, no incidental triggering (never reachable from a keyboard shortcut or a bulk toggle), and a confirmation-boundary spec in `test:high-consequence`. It calls the Hub purge route and the replica applies the tombstones; a purge never touches the vault outside the vault flow.
- **Inbox views.** The desktop (Electron) and Android clients gain an inbox screen with the SS3 triage actions (file, snooze, archive, trash, tag, "convert to task") and the PD-257 suggestions, reading from the replica, with offline actions queued by the existing outbox. The Hub web inbox is the model; the shared logic lives in `@dude-devtools/savesphere`.
- **Still deferred** (non-gating, recorded in the open-items list): the Android "Convert to text" palette entry, the `handwriting-model-consent` and `image-links-upgraded` client-to-Hub audit path, and a Hub-side idempotency key for replica attachment attach.

### PD-262 — Bundle budget: lazy by default, and a modest raise

- **All new web code is lazy**: every SS5 route is lazy under `/savesphere` or behind `@defer` (types and property editors, the views, the graph, the review session, the Ask panel, the formula editor, the Anki UI), and each lazy chunk has a **per-chunk size budget** asserted by the exit suites (set at the first measurement and never raised silently). The graph, the Ask panel and the formula engine are separate chunks; the formula engine is shared with the Hub and the replicas as a package and is lazy on the web.
- **The initial budget is raised** by a dated entry at Milestone 1000 (documentation only; the `angular.json` change and the as-built audit follow-up land with the first milestone that adds eager shell code, and no later than Milestone 1023): the warning budget from 1.4 MB to **1.5 MB** and the error budget from 1.5 MB to **1.6 MB**, for the small eager shell additions SS5 needs (the bell and reminders store wiring, the type registry the sidebar and Ctrl+K read, and the notification preference slice). **The raise is a ceiling, not an allowance**: the exit gate fails if the initial bundle grows by more than 40 kB over the **1.43 MB (1,427.57 kB) baseline measured at Milestone 1000** (a production,pages build on 2026-12-13, which already exceeds the old 1.4 MB warning budget by 27.57 kB, so the warning budget is raised before SS5 adds anything), and any other eager growth needs its own dated PD.
- **Android.** The structure UI that runs in the WebView host is a lazily loaded bundle like the PDF and canvas bundles of 32-SS4.
- **No new dependency** is added to the eager bundle.

### PD-263 — Standard catalogue: queue kinds, audit events, settings, scope, dependencies, permissions

- **Queue kinds.** The kinds of PD-254 plus `structure.promote-source-meta`, `structure.recompute-formulas` (Hub materialization, if 1001 chooses it), `srs.apkg-import`, `srs.apkg-export`, `notify.email-digest` and `notify.reminder-sweep`.
- **Audit events** (closed list, the `savesphere.*` namespace): `type-created|updated|deleted`, `property-defined|changed`, `view-created|updated|deleted`, `saved-search-created|deleted`, `smart-collection-frozen`, `task-completed` (a count only), `journal-created`, `deck-imported|exported`, `cards-reset`, `ai-task-enabled|disabled`, `ai-provider-added|removed|failed`, `ai-key-set|cleared`, `ai-call` (task, provider, model, counts, no content), `ai-spend-cap-set|exceeded`, `ai-proposal-applied|rejected`, `ai-pin-set`, `copilot-thread-created|deleted`, `copilot-answer` (counts and citation counts only), `embedding-model-set`, `embeddings-rebuilt`, `transcription-completed`, `notification-sent` (channel and count), `email-digest-sent`, `mail-send-scope-granted|revoked`, `vault-desktop-unlock|lock`, `purge-desktop`, and `notification-permission-denied`. Content, titles, prompts, answers and keys are never in an event.
- **Settings keys** (each with a data scope; Hub AI settings are `environment`, preferences are `user-choice` or `environment`, never `session`): `savesphere.ai.*` (task enablement and provider per task, threshold, cap), `savesphere.notify.*`, `savesphere.review.*`, `savesphere.journal.*`, `savesphere.resurface.*`, `savesphere.views.defaults`. The keys are added to `SETTING_DEFINITIONS` and the generated inventory.
- **Data scope.** New entities in `data-scope-entities.json` with codecs: `item_types`, `property_defs`, `item_properties`, `views`, `saved_searches`, `reminders`, `task_completions`, `card_state`, `card_reviews`; derived and Hub-only artifacts (vectors, summaries, proposals, threads, usage ledger) are classified `local-only` and excluded from sync, export and replicas as PD-254 and PD-255 say.
- **Migrations.** See [Planned structure](#planned-structure).
- **Dependencies** (versions pinned at the spike that introduces each, with licence and justification in the milestone entry): `ts-fsrs` (MIT, scheduling is easy to get subtly wrong); `sqlite-vec` (already provisioned, PD-147); an ONNX runtime and a small embedding model (spike 1002); a whisper.cpp sidecar build (MIT, spike 1003); a force-layout library only if spike 1005 prefers one to a port. Everything else, including the formula language, the recurrence engine, the quick-add parser, the provider adapters and the `.apkg` reader (the SS3 zip and SQLite readers), is in-house. No dependency is added to the eager web bundle.
- **Android permissions.** As PD-260; no storage, no network-state, no foreground service and no background sync is added.

### PD-264 — Vault, privacy and sharing invariants

- The vault **never** appears in views, formulas, saved searches, the graph, search, embeddings, transcription, organization, the Copilot, summaries, resurfacing, reminders, notifications, the digest, threads, or any export that is not the vault's own; owner types, properties and formulas never attach to vault items.
- Nothing about the AI is sent by default: every task is off until enabled, a cloud call needs a key **and** a nonzero spend cap, an item flagged "never send to cloud" never goes to a cloud provider, and a local-endpoint URL outside the private range needs an owner confirmation (PD-253).
- Nothing built here creates a principal other than the owner; the design constraint for 32-SS6 (the vault excluded from anything shareable, AI settings and keys never visible to a guest) holds, and the Copilot and views read through the same authorization path as the owner's own reads so a guest session cannot widen them.
- A scrub removes vectors, summaries, proposals, threads and usage ledgers from support bundles and `VACUUM INTO` copies, as it does for recognition data.

### PD-265 — Closure and the first-release gate

- **BUILT** at Milestone 1047 means the automated exit gate is green, as with 32-SS3 and 32-SS4. It is **not** the release.
- **The automated exit gate** (Milestone 1046):
  - search over 50,000 items within the PD-255 budgets (full-text p95 under 200 ms, hybrid p95 under 1 s);
  - the AI limits: per-job input caps, the spend cap refusing a call, the circuit breaker, the queue yielding to sync;
  - **citation integrity**: fabricated handles, cross-item handles and unsupported claims are dropped or flagged, over a fixture corpus;
  - **prompt-injection fixtures** across the Copilot, organization and summaries (instructions in a note, a title, an OCR passage, a transcript and a property) never cause a write, a fetch or a send, and never leak vault content or a key;
  - **disclosure and spend cap enforced**: every call has a record and a ledger row, a cloud call without a cap is refused, "never send to cloud" and the vault are honored on every path;
  - **content-free reminder payloads** on every channel (toast, Android notification, email) by a payload-shape test;
  - the offline merge matrices for properties, views, tasks and completions, journal entries (the deterministic ID), reminders and card reviews across the Agent replica, Android and the Hub;
  - formula and rollup limits, cycle refusal and no-code-execution fuzzing;
  - recurrence across DST and month ends;
  - hostile `.apkg` fixtures, and an `.apkg` round trip;
  - the apply-layer allowlist fuzz (PD-257);
  - the vault-leak suite extended to every new path;
  - the bundle budgets (PD-262) and the as-built constraint audit;
  - the carried items' suites: `FLAG_SECURE`, the vault IPC validators, the purge confirmation boundary and the inbox on both clients.
- **The release gate** is a **separate checklist** in `PHASE32SS5_ACCEPTANCE.md` following "SaveSphere First Release Definition of Done" (QUALITY_AND_RELEASE). SaveSphere may be called released only when SS1 to SS5 all pass it. It lists **every OWED physical pass from SS1 to SS5** (the SS3 passes marked Blocking, the SS4 physical passes and the Samsung real-export run, and the SS5 passes below), each of which the owner either **runs or waives under a dated PD-140 entry**. SS4's closure and SS5's build do not wait on each other.
- **The SS5 physical passes (guided scripts):** Android notifications and alarms on a real device (the foreground, Doze and reboot cases); the desktop toast; the email digest through a real Gmail and a real Microsoft 365 account including the new send scope; a real local-model endpoint (Ollama or LM Studio) and a real Anthropic key through the broker, including a spend-cap refusal; the embedding model and whisper sidecar on the owner's Hub host and, if used, the Docker image; the packaged Hub on Windows with the service account for the sidecars; a real Anki desktop opening an exported `.apkg` and importing a real deck; `FLAG_SECURE` on a device; the desktop vault IPC against a real Hub; the 50,000-item search on a real corpus; and the Copilot on the owner's own notes judged for citation quality.
- **The release label** (what the first release is called and how it is versioned) is **decided at the release gate**, not at planning.

### PD-266 — As-built constraints this phase must resolve

| As-built constraint | Resolution |
|---|---|
| `items.type` is a closed enum changed only by a table rebuild (PD-156, PD-182, PD-218) | PD-243: one rebuild adds the five built-in kinds; owner types are `item_types` rows on base kind `note`, so no further rebuild is needed for new types |
| `source_meta` holds front-matter keys until properties exist (SS3, `0015-capture-items.ts`) | PD-244: an idempotent promotion job; `source_meta` is never deleted |
| The `vec0` table does not exist and survival of `VACUUM INTO` and the scrub is undecided (PD-147, SS1 plan) | PD-255 and spike 1002: vectors are derived, rebuilt on restore and dropped by the scrub |
| The cloud recognition slot is empty (PD-229, `recognition/cloud-slot.ts`) | PD-252 and PD-253: the slot is filled through the provider interface with the broker's disclosure, cap and vault exclusion |
| Resurfaced and Reminders Home panels are honest placeholders (PD-160) | PD-259 and PD-260: the placeholders are replaced |
| Transcription was moved from 32-SS3 and 32-SS4 to 32-SS5 | PD-256 |
| Android background and permissions rows (PD-096, 32-SS2 to 32-SS5) | PD-260 and spike 1004: each new permission and the boot receiver recorded as a security decision; sync stays foreground-only |
| Initial bundle 1.43 MB (measured at Milestone 1000) against 1.4 MB warn and 1.5 MB error (PD-203) | PD-262: lazy by default, a modest raise, a 40 kB growth ceiling asserted |
| The SS4 open items (`FLAG_SECURE`, desktop vault IPC, desktop purge, desktop and Android inbox) | PD-261 |
| The initial `data-scope-entities.json` and persistence codec rules | PD-263: every new entity has a codec and a scope row with its code |

### PD-267 — Inherited gaps

32-SS5 closes: the four carried SS4 items (PD-261), the placeholder Home panels, the empty cloud-slot, the vector table, transcription, and the `source_meta` promotion.

These stay open and are recorded again at Milestone 1047:

- the Android "Convert to text" palette entry;
- the `handwriting-model-consent` and `image-links-upgraded` audit events that need a client-to-Hub audit path;
- a Hub-side idempotency key for replica attachment attach;
- any physical pass the owner waives (each a dated PD-140 entry);
- AI languages other than English, a hosted or push notification service, a global graph on Android, guest principals and public links (32-SS6), and the desktop LLM bridge reuse (Phase 36).

## Milestone map

Planned at Milestone 1000. Gates are marked ⟂ and run roughly every four commits. Work is executed in small chunks by fresh subagents, with gates batched by the orchestrator. Milestone numbers continue after the Milestone 999 maintenance label (32-SS4 is 962 to 997, the Sample Data Generator is 998).

| Milestones | Work |
|---|---|
| 1000 | Decisions and docs first: PD-242 to PD-267. Amendments to PD-117, PD-128, PD-134 to PD-137, PD-156, PD-160 (program), PD-182, PD-198 and PD-203 (32-SS3), PD-229 and PD-235 and the open items (32-SS4); dated PD-140 entries for PD-245, PD-261 and the budget raise; ROADMAP (the 32-SS5 entry rewritten with the tracks and exit gate, the status rows and "next" pointers), DECISION_LOG, DELIVERY_HISTORY, AGENTS.md and the nested AGENTS files whose scope changes, SAVESPHERE_ARCHITECTURE (types, properties, the provider interface, vectors, notifications marked decided), SAVESPHERE_PRODUCT_SPEC, CAPTURE_AND_IMPORT (`.apkg`, near-duplicates), SECURITY_ARCHITECTURE (the AI boundary, the Android permissions and boot receiver, the mail send scope, the desktop vault IPC), QUALITY_AND_RELEASE (the release checklist items per PD-265) and `docs/savesphere/README.md`; the bundle baseline measured and recorded (done 2026-12-13) |
| 1001 | **Spike:** properties and formulas: the expression language prototype, the 50,000-item evaluation budget on each client, `merge3` convergence (done 2026-12-13; see Spike results) |
| 1002 | **Spike:** vectors and the local embedding model: `vec0` through `VACUUM INTO`, scrub and restore, the model in the SEA and Docker, the 400,000-block size and kNN latency, float32 against `int8` (done 2026-12-13; see Spike results) |
| 1003 | **Spike:** transcription: the whisper.cpp sidecar under the service account and in Docker, the real-time factor, cancellation and resume, the container formats it reads |
| 1004 | **Spike:** Android alarms and notifications: alarms under Doze and after reboot, the permission set, content-free notifications, the denied-permission path |
| 1005 ⟂ | **Spike:** graph and Anki: the 5,000-node render and layout budget, the hostile `.apkg` corpus; the go/no-go record |
| **Track A, types, properties and views** | |
| 1006 | Storage and contracts: `savesphere.db` 0028 (items rebuild with the five kinds, `item_types`, `property_defs`, `item_properties`, `views`, `saved_searches`), replica version 5, Android `MOBILE_SCHEMA_VERSION` 6, codecs, data-scope entries, change-feed kinds, backup classification |
| 1007 | Types and properties: the `@dude-devtools/savesphere` models, validation and `merge3`, the `source_meta` promotion job, the `property` link kind, property passages in FTS, Hub routes and api-client parity |
| 1008 | `@dude-devtools/savesphere-formula`: lexer, parser, type-checker, interpreter, limits, cycle detection, rollups, the no-code-execution fuzz suite |
| 1009 | The built-in types (task, journal, flashcard, person, event) seeded, templates, type and property management UI on Hub web (lazy), the type picker in "New", the move-items-to-type bulk action |
| 1010 | Property editing everywhere: the item property panel, bulk edit, the relation picker, computed properties shown read-only |
| 1011 | The query model and the table and list views: filters, sorts, grouping, pagination, the cell editors, saved views |
| 1012 | Board, calendar and gallery views |
| 1013 | Saved searches and smart collections (freeze), sidebar and Ctrl+K entries, replica evaluation |
| 1014 ⟂ | Track A suites: property and view merge matrices, formula limits and fuzz, rollup cycles, view evaluation parity across the Hub, the Agent replica and the web cache, the lazy-chunk budgets |
| **Track B, work and memory** | |
| 1015 | Tasks: the model, completion log, quick-add parser, "Convert to task", the Agenda views |
| 1016 | Recurrence and reminders: the engine, time zones and DST, the `reminders` entity, the reminder computation on every client, snooze and dismiss |
| 1017 | The journal: deterministic IDs, templates, the Today command, the calendar picker and "On this day" |
| 1018 | Flashcards: `ts-fsrs`, `card_state` and the review log, "Make flashcards from this note", the review session and Home panel |
| 1019 | Anki import and export through the SS3 import framework, the hostile-archive fixtures and the round trip |
| 1020 | The graph: data, the local graph panel, the global graph, the layout worker, the accessible list alternative |
| 1021 | Desktop and Android parity for the structure: properties, views (read and edit), tasks, journal, review sessions (Android through the lazily loaded WebView bundle) |
| 1022 | The inbox on desktop and Android (PD-261), reading from the replicas with the outbox |
| 1023 | Home panels for Agenda and Cards, the bell reading local reminders, the Resurfaced and Reminders placeholders kept until Track D |
| 1024 ⟂ | **Structure gate.** Track B suites: the offline merge matrices for tasks, completions, journal and card reviews, recurrence across DST, the `.apkg` round trip and hostile fixtures, graph budgets, the structure half works with no provider configured |
| **Track C, AI foundation** | |
| 1025 | `@dude-devtools/savesphere-ai`: the slots, the broker, settings, secrets, the ledger and disclosure records, the spend cap, the vault exclusion, the circuit breaker, the fake provider |
| 1026 | The adapters: the local OpenAI-compatible adapter with the private-address rules, the Anthropic adapter, the egress allowlist |
| 1027 | The pipeline: queue kinds, processors and versions, derived artifacts, triggers, backfill and sweep, the Processing panel |
| 1028 | Embeddings: the `vec0` table, the local model worker, the backfill, rebuild on restore, the drift check, scrub |
| 1029 | Hybrid search: reciprocal rank fusion, the link boost, the FTS fallback, the result header, the 50,000-item benchmark |
| 1030 | Transcription: the sidecar, the SEA and Docker packaging, `transcript` passages, jump-to-moment, limits and cancel |
| 1031 | The cloud recognition adapter on the PD-229 slot through the broker: vision and handwriting, the per-item flag, the page cap, the disclosure |
| 1032 | Confidence-gated organization: the proposal model, the apply layer and its allowlist fuzz, pins, the "AI" revision, the inbox suggestions, near-duplicate suggestions |
| 1033 | AI settings and disclosure UI on Hub web: providers, keys, per-task enablement, threshold, cap, the ledger and usage view |
| 1034 ⟂ | Track C suites: the broker (cap, disclosure, vault exclusion, the cloud-flag), the adapters against recorded fixtures, the allowlist fuzz, embeddings rebuild and drift, hybrid ranking, transcription limits |
| **Track D, Copilot, delivery and carried items** | |
| 1035 | The Copilot backend: retrieval, prompt assembly with delimited data, schema-validated answers, the citation verifier, threads as derived artifacts |
| 1036 | The Ask panel on Hub web and Electron: scope filters, disclosure and cost display, sanitized rendering, thread management |
| 1037 | Summaries (stored derived artifacts with a stale marker) and "Related items" |
| 1038 | Resurfacing: the rule engine, dismiss and snooze, the optional re-rank, the Home panels |
| 1039 | The notification model: channels, preferences, quiet hours, the bell, the content-free payload builder |
| 1040 | Desktop toasts and Android local alarms: the permission flow, the boot receiver, alarm scheduling from synced data, the privacy test update and the recorded security decision |
| 1041 | The email digest: the send scopes and re-consent, the Gmail and Graph senders, the fixed template, header safety, the schedule |
| 1042 | The Copilot and AI surfaces on Android (the WebView host), the inbox suggestions on both clients, `FLAG_SECURE` on the vault screens |
| 1043 | The desktop vault IPC: the main-process session, the validated IPC, the idle lock, the audit events |
| 1044 | Desktop purge under the Destructive-Action Contract: preview, confirm, `ConsequenceClass`, the confirmation-boundary spec |
| 1045 ⟂ | Track D suites: citation integrity, prompt injection, content-free payloads, the digest, the alarm and toast flows, the vault IPC validators, `FLAG_SECURE`, the purge boundary |
| 1046 | Exit suites: the 50,000-item search budgets, the AI limits, the full offline matrix, the vault-leak extension to every new path, the bundle budgets, the as-built constraint audit spec (parsing this plan and the acceptance document, following the 32-SS4 audit spec) |
| 1047 ⟂ | As-built docs, the [As built (summary)](#as-built-summary) in this document, `PHASE32SS5_ACCEPTANCE.md` (the release-gate checklist and every OWED id as a guided script), the final gate record; documentation only, no feature |

## Planned structure

Recorded at Milestone 1000 as the plan to build against. The [As built (summary)](#as-built-summary) confirms or corrects each item, and where the two differ the summary wins.

**Routes.**

- Under `/api/v1/savesphere/`:
  - `types` and `properties` (list, create, update, delete, reorder) and item property writes;
  - `views` and `saved-searches` (CRUD, evaluate), smart collection freeze;
  - `tasks` helpers (complete, skip, snooze) and `reminders` (list, update);
  - `journal` (open or create a day);
  - `decks` and `cards` (review, reset), `anki` import and export (through `imports` and `exports`);
  - `graph` (local, global);
  - `ai` (settings, providers, keys, per-task enablement, ledger, usage, processing status, model status);
  - `search` (hybrid) and `copilot` (ask, threads, delete);
  - `summaries` and `related`;
  - `proposals` (list, accept, reject, pin);
  - `notifications` (preferences, test, digest);
  - `vault` already exists; desktop uses it through the vault IPC.

Every route has TypeBox schemas, a typed `@dude-devtools/api-client` method with its parity entry, a route-gating entry, a declared credential type and a closed audit event (PD-263).

**Packages and code.**

- `@dude-devtools/savesphere`: types, properties, the query model, recurrence, the quick-add parser and the apply layer.
- `@dude-devtools/savesphere-formula`: the language, the interpreter and rollups.
- `@dude-devtools/savesphere-ai`: the slots, the broker, the adapters, the prompts and the citation verifier.
- `@dude-devtools/savesphere-srs`: card kinds, `ts-fsrs` wrapping, the review log replay and the Anki reader and writer.
- Hub: `apps/hub/src/savesphere/structure/`, `…/ai/`, `…/copilot/`, `…/notify/`, `…/srs/` and `…/graph/`, with native `native/dude-transcriber/` for the whisper.cpp sidecar.
- Native: the desktop notification path (`apps/desktop`), the Agent's reminder computation (`apps/device-agent/src/savesphere`) and the vault IPC (`apps/desktop`).
- Android: `apps/mobile/modules/dude-devtools-alarms/` (Kotlin: alarms, the boot receiver, notifications) and a lazily loaded structure bundle.
- Web: `apps/web/src/app/shell/savesphere/{types,views,tasks,journal,review,graph,ask,ai-settings,notify}/`, all lazy.

**Storage migrations.**

| Store | Planned |
|---|---|
| `savesphere.db` | 0028 (items rebuild with the five kinds and `type_id`; `item_types`, `property_defs`, `item_properties`, `views`, `saved_searches`), 0029 (`reminders`, `task_completions`, `card_state`, `card_reviews`), 0030 (`vec0` store and AI ledger, usage and settings tables; derived and Hub-only) |
| Desktop replica `savesphere-replica.db` | version 5 (the same rebuild, the structure entities, reminders and cards; 32-SS4 as built is version 4) |
| Android `dude-devtools-mobile.db` | `MOBILE_SCHEMA_VERSION` 6 (the same; 32-SS4 as built is 5) |
| Device State Store | a numbered migration only if the Agent needs reminder-firing state; otherwise none |

**Tests.**

- Vitest:
  - property validation and `merge3`;
  - the formula lexer, parser, type-checker and interpreter, rollups and limits;
  - recurrence across DST, leap days and month ends;
  - the quick-add parser;
  - the view query model and its compiled SQL against the in-memory evaluator;
  - the FSRS wrapper and the review-log replay merge;
  - the Anki reader and writer round trip;
  - the apply-layer allowlist fuzz;
  - the citation verifier and the broker's cap and disclosure logic.
- Hub specs:
  - every route contract;
  - the pipeline jobs on fixtures and the fake provider;
  - the adapters against recorded HTTP fixtures;
  - embeddings rebuild and drift, hybrid ranking and the 50,000-item benchmark;
  - transcription limits and cancel;
  - the digest builder;
  - the hostile `.apkg` suite;
  - the vault-leak suites for every new path.
- Route gating, api-client parity and backup classification for 0028 to 0030.
- Electron specs: the vault IPC validators, the toast payloads, the desktop replica version 5 and the reminder computation.
- `test:high-consequence`: confirmation-boundary specs for desktop purge, "Reset scheduling", the freeze of a smart collection, a property type change and the bulk move of items between types.
- Mobile: pure-node mobile tests, JVM tests for the alarms module (scheduling, boot restore, the content-free payload, the denied-permission path) and for `FLAG_SECURE`, `check:mobile`, the privacy test, and Maestro flows for reminders, the inbox, the review session and the vault screens (device runs owed to the release gate).
- `e2e/hub`: types, views and a review session on Hub web, and the Ask panel against the fake provider.
- The as-built constraint audit spec for this phase (Milestone 1046).

## Deviations and implementation notes

Per-milestone entries are added here as the milestones land, newest at the bottom, in the 32-SS3 and 32-SS4 format.

### Milestone 1000 — decisions and docs

As built (2026-12-13), documentation only; no code, no migration and no `angular.json` change.

- **Docs amended.** ROADMAP (the 32-SS5 entry, status rows and "next" pointers), DECISION_LOG (PD-242 to PD-267 and the amended rows), DELIVERY_HISTORY, `PHASE32SS_PLAN.md` (the status line, the phase-map row, the dated PD-140 entries for PD-245, PD-261 and the PD-262 budget raise, amendment notes on PD-117, PD-128 and PD-134 to PD-137, the open-items list and the as-built constraints table), notes in the 32-SS2, 32-SS3 and 32-SS4 plans, the `docs/savesphere/` set, SECURITY_ARCHITECTURE, DATA_SYNC_ARCHITECTURE, SYSTEM_ARCHITECTURE, QUALITY_AND_RELEASE, DUDE_PRD, DESKTOP, `AGENTS.md` and `apps/desktop/AGENTS.md`. Generated files (`SECURITY.md`, `docs/TOOLS.md`) were not touched.
- **Corrections made while recording.** (1) **Bundle baseline:** a `production,pages` build on 2026-12-13 measures the initial bundle at **1.43 MB (1,427.57 kB)**, already 27.57 kB over the 1.4 MB warning budget, not the 1.39 MB the draft assumed; PD-262 and every doc that cites it use the measured figure, and the 40 kB growth ceiling is over that. (2) **Store versions:** 32-SS4 as built left the desktop replica at version 4 and `MOBILE_SCHEMA_VERSION` at 5, so the 32-SS5 rebuild is **replica version 5 and `MOBILE_SCHEMA_VERSION` 6** (the draft said 4 and 5); `savesphere.db` migrations continue at 0028 (the last is 0027). (3) **Vault exclusion is stricter than PD-135:** PD-135 let the owner allow a specific vault item for AI; PD-264 excludes the vault from every AI path with no per-item exception, which the docs now state, and a future relaxation needs a dated PD-140 entry.
- **Open.** The `AiProvider` sketch in SAVESPHERE_ARCHITECTURE keeps its pre-plan method names (`embed`, `transcribe`); the plan's slot names are `embeddings` and `transcription`, and the sketch is aligned when Milestone 1025 builds the interface. The 32-SS4 capture-and-import status line still reads partly "nothing there is built yet", which predates this milestone.
- **Gate.** `check:names`, `check:inventory`, `check:generated` and the 32-SS4 as-built audit spec (30 tests) pass; `lint`, the full test suites and the other gates were not run for a documentation-only change.
