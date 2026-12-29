# Spike 1050: who wrote what

PD-268, PD-274, PD-280. Prototype only; nothing outside this folder changed.

**Verdict: go, per block, with plan changes.** Per-item fallback is not needed, and it would not close the copy gaps below either (a copy lands in another item).

**The criterion holds only with a stated bound.** Under "excluded", no planted guest secret reached the embedder or provider readers for guest text still where the guest put it (any length, through the editor operations tested) or copied verbatim with at least 16 characters. A shorter guest string that the owner copies into another document gets through. The owner should accept that bound.

Run: `node build.mjs [text|editor|surfaces]`. It bundles the current sources and uses the real Hub doc store, materializer and `savesphere.db`, plus the real Tiptap editor in jsdom. Exit code 0 means every observation matches this file, including the expected leaks. "Excluded" is simulated by deleting flagged `doc_blocks` rows inside a rolled-back transaction and calling the real readers (`embeddablePassagesOf`, `createAiSource.itemText`, `organizeText`, summary sources). No product filter exists and no provider was called.

## As built

- `applyUpdate` receives no actor (`deviceId` only). `doc_updates` has no guest column.
- `doc_blocks` holds only item, ordinal, block ID, kind, text and hash.
- The materializer rewrites rows only when block ID, kind or text hash change.

## Design tested: three layers

| Layer | What it is | Catches | Misses alone |
| --- | --- | --- | --- |
| Ranges | Yjs struct ID ranges, recorded **when the guest's update is received** | partial edits, concurrent and offline merges, full-state re-sends, pending structs, forged client IDs | any copy |
| Carry | guest text that one update deletes and re-inserts stays marked | Enter split, Backspace merge, heading change, two edits in one transaction | cut then paste, undo |
| Ledger | hashes of 16-character windows of guest runs (shorter runs: same document only) and of guest stroke bytes | cut/paste, undo, version restore, conflict copy, cross-note copy, canvas duplicate, copied strokes | short cross-document copies, edited or paraphrased copies |

Ranges beat per-block flags: the Yjs item knows which characters are whose, so a mark clears by itself when the owner rewrites.

## Attributable

- **Exact:** characters typed into note blocks, canvas text and PDF annotation text; wikilink `label`, `targetText` and image `alt` (walked, not separately planted); ink strokes; comments (rows with an author; not built yet).
- **By rule:** ink recognition text takes the taint of its **strokes**, not of the record's writer (the owner's device writes it). Text extracted from a file (OCR, transcript, bookmark page) must inherit from the attachment or URL actor: no document holds it, and it leaked without that rule.
- **Needs a column:** titles, tag, notebook, type and option names, property values, attachment rows, bookmark URL. The blob hash is no key: two people can upload the same bytes.
- **Not attributable:** text composed by **deleting** owner characters; paraphrase or retyping; a plain-text copy edited at least every 16 characters; a copy shorter than 16 characters in another document; guest text the owner types into a Copilot question.

## Where guest text can still slip under "excluded"

Probed:

1. Short copies across documents (above). Same for a conflict copy unless its ranges are copied with it.
2. The organization prompt sends **every tag and notebook name** and the item title. A guest-made tag goes out while organizing an unrelated owner note. Filtering `doc_blocks` does not touch this.

From reading code, not probed:

3. Copilot resends earlier answers as history (`historyOf`), so answers made under "read" still go out after a switch to "excluded". Stored summaries and proposals are derived text of the same kind.
4. Cloud recognition sends the page image of an attachment, including a guest's file.
5. Vectors made before a policy change stay: an item left with no eligible passage gets no embed job, so nothing deletes them.
6. Flashcards, convert to task, export/import and the Markdown mirror create new owner-authored copies. Only the ledger covers them.
7. Properties: `rebuildPropertyPassages` writes from relational values; a text merge of owner and guest values must taint the whole value.

## Storage shape (savesphere.db)

```
guest_ranges(doc_id, client, clock_from, clock_to, guest_id, share_id, source 'received'|'carried')   -- adjacent ranges merged
guest_prints(kind 'text16'|'run'|'stroke', hash, doc_id, guest_id, share_id)                          -- hashes only
doc_blocks.ai_class INTEGER NOT NULL DEFAULT 0                                                        -- 0 owner, 1 guest-read, 2 guest-excluded
doc_updates.guest_id; items.title_guest_id; tags, collections, attachments, item_properties, derived_artifacts: guest_id
copilot turns: used_guest
```

The prototype uses the first three in reduced form. All are **kept** backup content: scrubbing them would turn every guest word into owner text after a restore. A purge cascades; `copyDoc` and `importDoc` copy the ranges.

Size: the ledger is about one row per guest character. Winnowing would cut it and raise the guaranteed copy length above 16. Not measured.

## Taint rule

A passage is guest-written when any of these holds:

1. A live character or visible attribute in it lies in a guest range (ink: any stroke in the container or record line).
2. It matches a print (16-character window anywhere; a run of 4 to 15 characters in the same document).
3. Its source (attachment, artifact, bookmark URL) is a guest's.

The class is the strictest policy among the contributing shares. One guest character excludes the whole block (no redaction inside a sentence).

**Cleared only** when no guest character survives and no print matches, or by an explicit, audited owner "Treat as mine" that removes that block's ranges and prints. Never by revocation, share deletion, expiry, restore or time (a deleted share leaves its policy behind).

## Plan changes (amend PD-274 and PD-280)

1. Pass an actor into `applyUpdate`; record ranges, carry and prints in the same transaction.
2. **Guest update guard:** a guest may write only client IDs it introduced, with no clock gap, and nothing left pending. As built, a forged owner client ID makes the owner's next typing **silently disappear** (probed; an integrity bug regardless of AI).
3. Add the columns above, and include the class in the materializer's change test, the embed digest, content hash and summary hash.
4. One shared eligibility predicate for every reader: vectors, AI source, organize text **and its lists and title**, Copilot retrieval and history, summaries, flashcards, cloud recognition.
5. A policy change or new taint deletes vectors and drops derived summaries, proposals and history turns, not only future ones.
6. State in PD-280 what "guest-written" means: the bound above, deletions not counted, and the over-taint below.

## Over-taint (the price of the ledger)

A guest sentence containing an everyday 16-character phrase ("at the meeting on") flags an unrelated owner note that uses it (probed). The prototype only skips windows the owner already had **in that document**. Before build, decide: skip windows found in owner text anywhere when the guest writes, and/or raise the cross-document length (for example to 32), which widens the short-copy gap by the same amount. Also a guest split or paste of owner text marks the guest's copy (safe direction).

## Not verified

The document socket and guest sessions; a product SQL predicate; real providers or embedder; performance and ledger size; desktop or Android replicas and their real offline queue; a real browser; canvas editor UI paste; the listed code-reading items 3 to 7; multi-share policy resolution; backup classification.
