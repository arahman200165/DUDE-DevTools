# Spike 1053: desktop parity sizing (PD-268, PD-289)

Date: 2026-12-29. Read-only code analysis: nothing was run, built or tested.

**Result: go, with plan changes.** No PD-289 view needs a new way of reaching the Hub, but most do not run unchanged.
The replica port already covers reading and value editing. Authoring needs either new replica methods or an owner-session call.

Sizes: S = one adapter or a few closed methods; M = contracts, Agent or main, adapter and UI; L = a method family across all layers.

## Paths used below

- `DA` = `apps/web/src/app/core/savesphere/desktop-savesphere.adapter.ts`
- `SS` = `apps/web/src/app/shell/savesphere`
- `AG` = `apps/device-agent/src/savesphere`
- `HC` = `packages/contracts/src/hub`
- `DC` = `packages/contracts/src/device-store`
- `HR` = `apps/hub/src/server/routes`

## Runs over the replica unchanged today

Note body, wikilinks and ink; editing an existing canvas; title, pin, archive; an item's tags and notebook membership (`DA:275-285`); trash, restore, purge;
task agenda, complete, skip, quick add; reminder create, snooze, dismiss; journal; card review and undo; property values; view and query evaluation;
inbox triage; search, backlinks; PDF reading; vault list, edit and copy.

## Per PD-289 item

| Item | Path | Work and evidence | Size |
|---|---|---|---|
| Notebook create, rename, move, trash, restore | Replica | Hub ops already exist (`HC/savesphere-notes.schema.ts:618-622`). `queueOp` writes no optimistic row (`AG/replica-outbox.ts:230`), the adapter answers needs-Hub (`DA:306-310`). Needs Agent writers, bridge methods, a feed guard | M |
| Notebook reorder | Owner bridge | No op. `HR/savesphere.ts:375` | S |
| Manual link add, remove, relabel | Replica | `link.create` has no client id and there is no relabel op (`HC/savesphere-notes.schema.ts:627-628`, `DA:320-322`). Add optional `id` and `link.update`, plus optimistic rows | M |
| Attachment add | Replica credential, Hub online | **The device route already exists** (`HR/savesphere-replica.ts:367`), Android uses it, uploads accept a device token (`HR/uploads.ts:38`). Needs Agent upload (reuse capture) and an **Electron main file grant** (quick-capture pattern). Covers editor and canvas images | M |
| Attachment trash, restore | Owner bridge | `HR/savesphere.ts:312-320`, `DA:337-339` | S |
| Tag rename, merge | Owner bridge | `HR/savesphere.ts:445-451`, `DA:314-315`. Global Hub operation | S |
| Mark reviewed | Replica (new op `item.resolve-review`) | Owner route only (`HR/savesphere.ts:270`, `DA:293`). Column `needs_review` exists. Android gains it too | S |
| Type and property definitions | Owner bridge | Flip `editable` when the owner is signed in (`SS/types/desktop-structure.adapter.ts:29`). Includes previewed kind change and move. Reads stay replica | L |
| Saved views | Owner bridge | `SS/views/desktop-views.adapter.ts:26`. Evaluation stays replica | S |
| Task conversion | Replica | `linkToSource` is needs-Hub (`SS/tasks/desktop-tasks.adapter.ts:71`). Ops exist (`item.create`, `link.create` source, `property.set`). Needs the link method and an optimistic link, or `sourceLinks` misses it and a second conversion duplicates the task | S |
| Reminder settings, zone reschedule | Owner bridge | `SS/reminders/desktop-reminders.adapter.ts:43`. The replica derives due reminders with defaults, so it must also pull the settings (existing `meta` table is enough) | M |
| Flashcards: make, reset, daily limits | Owner bridge | `canManage: false` (`SS/review/desktop-review.adapter.ts:42`) | M |
| Deck export | Owner bridge + **Electron main** | `HR/savesphere-srs.ts:161`. File bytes need chunked IPC or a save-path grant | M |
| Graph (global and local) | Owner bridge | Hub web only (`SS/graph/graph.token.ts:14`, `graph.adapter.ts:46-48`). Computing it on the replica would be L | S-M |
| PDF annotation | Replica credential | Device route exists (`HR/savesphere-replica.ts:382`); replica already stores `pdf-annotations` docs. Lift the refusals (`core/savesphere/desktop-doc.transport.ts:64,106`, the `savesphere.doc.*` parser) and add `ensureAnnotationLayer` through the Agent. Offline with no layer row: read-only, as Android | M |
| Annotated export | Owner bridge | Hub job (`core/savesphere/savesphere.port.ts:267`) | S |
| New canvas | Replica | Hub `items.create` refuses `canvas` (`apps/hub/src/savesphere/items-service.ts:614`), so `metadata-ops.ts` needs a canvas branch; replica refuses it too (`AG/replica-outbox.ts:99`, `DC/savesphere-agent.ts:371`, `DA:268`). An offline canvas also needs a local empty document | M |
| Vault search, revisions | **Electron main** | Add ops to `VAULT_AGENT_OPS` (`DC/savesphere-vault-agent.ts:23`), `VAULT_REQUESTS` (`apps/desktop/savesphere-vault-ipc.ts:49`), the Agent proxy, preload and the desktop page. Hub already allows the vault token on both (`HR/savesphere-vault.ts:86`). Debounce: 40 calls per 10 s | S-M |
| Ask and saved threads | Owner bridge + **Electron main** | Give the desktop `HUB_ADMIN` adapter the Copilot members and `AskStore` runs unchanged (`SS/ask/ask.store.ts:22-28`). Long calls need their own timeout and cancel; AI settings read is needed for the readiness banner | M |
| Suggestion review and pins | Owner bridge + **Electron main** | Proposal and pin members (`core/hub/hub-admin.port.ts:298-301`); replace the desktop slot text in the inbox | M |

"Electron main" above means new logic. Every new replica or owner method also needs a table row, preload line, bridge type, fake and bridge spec.

## The owner bridge does not exist yet

Desktop main has owner calls only for Hub administration and purge (`DC/agent-protocol.ts:447-449`). No milestone builds the plumbing that
1081 (sharing, PD-279) and 1099 to 1104 need. Build it once, before 1081:

- one closed table in contracts (as `VAULT_AGENT_OPS` and `SAVESPHERE_METHODS`), with strict parsers and no passthrough;
- one Agent method using the owner bearer, main handlers generated from the table;
- fixed error codes (`owner-not-signed-in`), per-op timeout, response cap, chunked download.

## Desktop replica 6 to 7 (Milestone 1080), the only bump

As built: version 6 (`AG/replica-migrations.ts:587-591`). Set `minReaderVersion: 7`.

**Columns**
- `items.pins` (JSON): already on the item entity (`HC/savesphere-notes.schema.ts:189`), dropped by the replica.
- `items.resurface` (JSON): same (`:194`).
- `items.suggestion_count`: not on the item entity.
- `items` shared mark and guest provenance (created by guest, last guest edit, guest name); the same mark on `collections`, `views`, `saved_searches`; actor on `attachments` and `task_completions`.
- `collections.sync_state`, `base_json` (optimistic notebook edits).
- `links.sync_state` (optimistic manual and task-source links).

**Tables**
- `comment_threads`: id, item id, anchor kind, anchor JSON, quote, orphaned, resolved at and by, timestamps, local, withdrawn, prior JSON.
- `comments`: id, thread id, author kind and name, body (10,000), created, edited, deleted, local, withdrawn, prior JSON.
- Optional `share_marks` in place of the mark columns (target kind, target id, guest count, paused). Pick one.

**Ops to add** (Hub contract, Hub apply, Agent planner, reconcile)
- `comment.create`, `comment.edit`, `comment.delete`, `comment.thread-resolve`, `comment.thread-reopen`
- `resurface.set` (dismiss, snooze, never, undo). Today desktop choices live in memory (`SS/resurface/desktop-resurface.adapter.ts`)
- `pins.unset`: the Hub merge is a union, so removal needs its own op (PD-287). Or leave it owner-only
- `link.update`, optional `id` on `link.create`, `item.resolve-review`; `item.create` accepts `canvas`

**Feed and entities the Hub must add**
- Comment thread and comment kinds.
- A feed row when a proposal is created or decided. `apps/hub/src/savesphere/ai/organize/` writes none today (pins do, `item-pins.ts:59`), so counts would go stale.
- Feed rows when a share changes, or when a query share's live membership changes. Otherwise marks go stale.

**Migration rule:** reset `replica_state.feed_seq` (re-bootstrap). Pins and resurface rows were already consumed and would never backfill.

**Check before 1080 is frozen:** per-field edit times (1089), a last-opened signal (1097), column widths and journal templates (1095), and any
persisted toast de-duplication (1102) come after 1080. Any that needs a replica column must be put into this bump or kept Hub-side.

## Android 7 to 8

As built: `apps/mobile/src/storage/migrations.ts:3` (`MOBILE_SCHEMA_VERSION = 7`).

- Same columns, tables, ops and cursor reset as desktop. The feed also drops `pins` and `resurface` there.
- No schema needed: relation editing (`property.set` exists), pending-sync state (`items.sync_state` exists), notification preferences and quiet window
  (the synced `savesphere.notify:preferences` value), work-device switch, "Convert to text", new canvas (the `item.create` change above).
- Global graph (1111) must be computed from the replica: the PD-283 phone allowlist has no graph or suggestion routes. Either keep it local or amend PD-283.

## Ordering

1. Owner bridge, before 1081, 1099, 1101, 1103, 1104 and parts of 1100 and 1102.
2. Hub contracts, ops and feed additions, then 1080.
3. 1073 to 1076 and 1078 (comments, share marks, provenance) before 1080.
4. 1080 before 1100 (notebooks, links), 1102 (conversion, needs the link method), 1108.
5. 1089 (attach idempotency) before attachment add in 1100.
6. The canvas op before both 1104 and 1110.

## Milestones to split

| Milestone | Split |
|---|---|
| 1080 | (a) Hub contracts, ops, feed rows; (b) desktop 6 to 7; (c) Android 7 to 8 |
| new, before 1081 | Owner bridge |
| 1100 | (a) notebooks, links, mark reviewed (replica); (b) attachments (file grant) and tag rename, merge |
| 1101 | (a) types and properties (L); (b) views |
| 1102 | (a) task conversion and reminder settings; (b) flashcards and deck export |
| 1104 | (a) PDF annotation and annotated export; (b) new canvas |
| 1099 | (a) Ask and threads; (b) suggestion review and pins |

1103 and 1105 are fine as they are.

## Not in PD-289, still Hub web only

Saved-search and smart-collection authoring (no desktop adapter, `SS/searches/searches.token.ts`), item version history, summaries and related items,
capture page and bookmark panel, AI settings and processing. PD-294 wants every code gap closed, so each needs a milestone or a dated exclusion.

## Not verified

No code ran. Unchecked: whether the Hub applies `pdf-annotations` pushes computed offline before a layer is registered; transport limits for long
Copilot calls and export downloads; the duplicate-toast defect named in 1102 (not located); Android screens beyond the schema.
