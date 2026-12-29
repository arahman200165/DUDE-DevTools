# Spike 1049: what a guest editor's Yjs state can reveal

**Question (PD-268, PD-273, PD-274).** A guest editor receives a SaveSphere document over the Yjs sync protocol. What can they learn about things not shared with them? Pass criterion: *a guest editor's Yjs state carries no unshared title, preview or deleted text*.

**Verdict: GO WITH PLAN CHANGES.** The code as built **fails** the criterion in four ways. Each has a fix that was prototyped here, so the "warn and list titles" fallback is not needed. Throwaway evidence; nothing outside this folder changed.

## Reproduce

`node build.mjs` (all four) or `node build.mjs wikilink|deleted|sync|derived`, from this folder. It bundles the current **sources** (not `dist`) with the root `esbuild`. The Hub store needs Node 24 (`node:sqlite` with FTS5); on an older `node` the script runs the bundles with the repository's Electron as Node. `dom.ts` stubs one zlib function so jsdom loads on Node 22. Every observation is asserted; the exit code is 0 when the results below still hold (the last full run: 0).

The harness uses the real `createDocStore` over a real `savesphere.db`. "Guest receives" means the two payloads `doc-socket.ts` sends: sync step 2 (`store.diffSince`) and the live relay (`event.update` of `store.onApplied`). The socket, its authentication and a network were not run. Notes are edited with the real Tiptap editor in jsdom; canvases, ink and PDF layers with the real package stores (the PDF layer on a plain gc-on `Y.Doc`, not through the Hub store).

## What leaks as built

| # | Leak | Evidence |
|---|---|---|
| L1 | A picker-made wikilink stores the title **twice**: `targetText` and `label` (`wikilink-suggest.ts:98`). Removing only `label` (the plan's wording) still leaks. | `wikilink` |
| L2 | A typed `[[Title]]` (input rule `wikilink.ts:103`, Markdown parse `markdown-to-doc.ts:90`) has `targetText` and never gets an ID in the document, even after the Hub resolves it. | `wikilink` |
| L3 | The live relay forwards the writer's bytes. An offline merged update, or a replayed outbox, carries text typed and deleted offline to a connected guest (`doc-socket.ts:195-197`). The update log (`doc-store.ts` `pullUpdates`) holds it too. | `sync` |
| L4 | Handwriting-recognition records keep the text of erased ink. Canvas (`inktext:canvas`): never collected, even though `canvasPassages` hides it from the owner's search. PDF page: stays. Note ink block: stays through partial and full erase; only deleting the block, then the materializer, clears it. | `derived` |
| L5 (edge) | While an update's dependency is missing, Yjs re-encodes the pending structs **with** content that a later update deleted. | `sync` |

## What does not leak

Deleted text, paragraphs, linked text and their URLs (including removed link marks), wikilinks, overwritten attributes, removed image hashes, canvas elements, frame titles, card IDs, canvas and ink-block strokes, PDF highlight quotes, comments and replaced text-box text are all absent from the guest state. `gc` is off nowhere in product code (only in two specs that prove the stores refuse it; `CanvasStore` and `InkStore` throw on `gc: false`). Restore is a forward edit on a gc-on document.

## What a guest learns by design (disclose, do not try to hide)

- Target item IDs of wikilinks and cards. They are UUIDv7, so they also reveal the item's **creation time**. PD-273 says "no title, preview or ID": the ID part cannot hold without forking the CRDT per guest.
- Lengths of deleted runs (not their text).
- The SHA-256 of images in the document (a known-file test; no bytes are served).
- Text the owner typed: link aliases, unresolved `[[Title]]`, image alt (often a file name).
- Version snapshots hold text deleted before sharing, and a restore brings it back. The guest state is clean; the `version history` capability is not. PD-272 puts it in the Editor preset.
- A canvas card written **with** `data.title` is stored and served as is. The product's `cardData` writes none and the clipboard drops it; a guest update or an import is not stopped from adding one.

## Proposed wikilink shape: target ID plus typed alias

No schema rename is needed: keep the attribute `label`, meaning "alias the owner typed", and write no `targetText` or `label` when there is an ID. `insertWikilink({ targetItemId })` already does that. The prototype node view renders "See SECRET-TITLE… and the thing" for the owner and "See Private item and the thing" for a guest from the same state.

### Readers of the label or title

| Reader | Where | Effect | Work |
|---|---|---|---|
| Picker | `savesphere-editor/src/wikilink-suggest.ts:98` | writes both copies | pass `targetItemId` only |
| Node render and parse | `wikilink.ts:45,57,74,86` | link shows **empty** | node view with a host title resolver; `parseHTML` must read the alias from a data attribute, not `textContent` (else paste re-caches a title); add `renderText` for plain-text copy |
| Android editor host | `savesphere-editor/src/editor-host.ts:132,155,165,467` | empty links in the WebView | a title resolver over the bridge |
| Web click-through | `apps/web/src/app/shell/savesphere/editor/savesphere-editor.ts:666` | unaffected (uses the ID) | wire the resolver |
| Passages and FTS | `savesphere-doc/src/extract.ts:79` | "See  and the thing": the note is no longer found by the linked title; a paragraph that is only a link yields no passage | accept, or an owner-only index column. Never put titles back into shared passages |
| Copilot, embeddings, summaries, history compare | read passages; `apps/hub/src/savesphere/history-service.ts:75` | same gap in context | accept, or resolve at prompt time for the owner |
| Materializer and links | `docs/materializer.ts:121-126`, `links-service.ts:285,290` | keeps working; `target_text` is filled server-side from `items.title` | none, but the guest read model must never return `target_text` or `label` |
| Backlinks and graph | `links-service.ts:340-354`; web `savesphere-view-model.ts:256` (`label ?? known ?? targetText`), `simulation-doc-model.ts:78` | keep working (join by ID) | none |
| Desktop replica | `apps/web/.../replica-doc-applier.ts:43,57`, `apps/device-agent/src/savesphere/replica-docs.ts:129`, `replica-query.ts:176,249` | label null for ID links; lists join titles | none; passages as above |
| Android replica | `apps/mobile/src/savesphere/docs.ts:91`, `query.ts:171,258` | same | none |
| Hub Markdown export | `savesphere-doc/src/markdown.ts:124`, `export-service.ts:246,325` | fine (`titleOf`); an item outside the export becomes `[[Untitled]]` | a guest export needs a granted-only `titleOf` that yields "Private item" and ignores `targetText` |
| Mirror write and read | `mirror-payload-builder.ts:175`, `mirror-incoming-docs.ts:25,30` (no `titleOf`) | `[[Untitled]]` in mirror files | pass the same replica title map to both sides |
| Template emptiness check | `types/template-apply.ts:39` | unaffected (non-empty either way) | none |
| Importers | `folder-importer.ts` (text `[[…]]`), `import-service.ts:165` (rewrites IDs) | unaffected | covered by L2 |

**Cost:** editor node, picker and two hosts (web, Android WebView) get a resolver; the mirror gets a title map; search loses linked-title matches unless an owner-only column is added. No migration (no users).

### Side finding, present as built (not caused by the proposal)

A mirror edit of **any** line of a note turns every ID wikilink into a text link. `applyMarkdownEdit` compares live blocks to parsed Markdown by `keyOf` (`markdown-to-doc.ts:377`, includes `targetItemId`), and the parser never produces one. Under the new shape the rewritten text link also puts the title back into the document. Shown at package level (`wikilink` probe), not in a running mirror.

## Required plan changes

1. **PD-273:** ID links store `targetItemId`, `blockId` and a typed alias only: drop `targetText` **and** `label`. Reword "no title, preview or ID": IDs (and creation time) are disclosed.
2. **Pin typed links:** when a typed link resolves, or at least before a document is shared, the Hub rewrites it to the ID form with `hubEdit` (prototyped: the title leaves the state). The share dialog lists links that stay unresolved. A guest's typed `[[Title]]` must **not** resolve by title (it would confirm that an unshared title exists).
3. **PD-274 relay:** never forward writer bytes to a guest. Send `diffSince(stateVectorBeforeApply)` (prototyped, including a pure delete). Guests never reach `pullUpdates` or the update log, and get state only from the loaded document, not the stored `doc_state.state` (imports store given bytes verbatim).
4. **Pending structs:** refuse or defer a guest open and relay while the document has `pendingStructs` or `pendingDs`.
5. **Recognition scrub:** before a guest is served, and on each apply while a share is live, the Hub drops note and PDF records whose stroke hash is stale and canvas records naming a missing stroke (prototyped; it also drops records after a move, which are re-read).
6. **PD-272 history:** guests see only versions from the share's creation onward (take a snapshot then), or `version history` is off in the Editor preset too.
7. **PD-274 validation:** reject guest updates that add `targetText`/`label` beside an ID, or any card `data` key other than `item` and `vault`.
8. **Canvas cards:** the guest preview source answers "Private item" for ungranted IDs; guest SVG export never uses `legacyCardTitle`.
9. Fix the mirror side finding with the wikilink work (the parser resolves a title back to the ID, or `keyOf` treats a matching link as unchanged).

## Not verified

The document socket itself, guest authentication and a real network; Android WebView and desktop behaviour under the new shape; the Markdown mirror in a running app; a PDF layer through the Hub store; a real recognition engine or the Hub recognition job (they may rewrite a stale record later, which does not change the window); imported states carrying deleted content; the replica routes; anything outside Yjs documents (REST DTOs, blobs, search, comments). The fixes are prototypes, not production code, and the pending-structs guard (change 4) and update validation (change 7) were not prototyped.
