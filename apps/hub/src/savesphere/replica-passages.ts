import { REPLICA_PASSAGE_KINDS, aiArtifactIdOf, boundReplicaPassages, isReplicaPassageKind, ocrArtifactIdOf, passageAnchor, NOTE_LIKE_ITEM_TYPES } from '@dude-devtools/savesphere';
import type { ReplicaPassage } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { appendFeed } from './change-feed.js';

/**
 * Derived passages on the replicas (32-SS4, Milestone 988, PD-232). The Hub holds the OCR text of images, scans and rendered pages (kind `ocr`, `processing/derived-passages.ts`) and the text of PDF annotation
 * layers (kind `annotation`, `docs/annotation-passages.ts`) in `doc_blocks`; this module is how that text reaches a replica's own full-text index, so a desktop or a phone finds it offline:
 *
 * - `noteDerivedPassagesChanged` writes ONE `passages` feed row for the item (id = the item's, `revision` counts that item's passage changes) in the transaction that changed the rows: an `upsert` while the
 *   item still has some, a `delete` (a tombstone, cleared again by the next upsert) when none is left, so a superseded or removed artifact is removed on a replica too. It writes nothing for an id that
 *   has no `items` row, which is every vault item (PD-138: a vault item has no `items` row and no derived passages).
 * - `loadReplicaPassages` answers the replica's `POST /replica/entities` reference of kind `passages`: the item's CURRENT passages, text only, with the page each is anchored to and the attachment it was found in, bounded per
 *   item by `REPLICA_PASSAGE_LIMITS` (annotation passages first, then scan passages by page). An id that is not a replicable item, or that has none, is `missing`.
 * - `resolvePassageAttachment` names the attachment a passage belongs to: an `ocr` block ID carries its artifact, whose source hash is the attachment's bytes; an `annotation` one belongs to a layer, and the attachment is
 *   named only when the item has exactly one layered attachment (otherwise null and the viewer opens the item's PDF). The Hub search uses the same function, so a result and a replica agree.
 *
 * 32-SS5 (Milestone 1027, PD-254): `transcript` and `summary` passages (`ai/pipeline/ai-passages.ts`) travel the same way; `proposal`, `thread` and `embedding` artifacts have no passages at all, so nothing of theirs can reach a feed, a replica or an export.
 *
 * `ink` passages are not fed (a replica derives them from the document) and `snapshot` passages (a bookmark's readable text, a PDF's embedded text) are not fed either: they stay Hub-searchable.
 */
const KIND_LIST = REPLICA_PASSAGE_KINDS.map((k) => `'${k}'`).join(', ');

/** Writes the item's `passages` feed row. Call inside the transaction that changed the item's `ocr` or `annotation` rows. */
export function noteDerivedPassagesChanged(db: Db, itemId: string, at: number = Date.now()): void {
  if (db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(itemId) === undefined) return;
  const has = db.prepare(`SELECT 1 AS x FROM doc_blocks WHERE item_id = ? AND kind IN (${KIND_LIST}) LIMIT 1`).get(itemId) !== undefined;
  const last = db.prepare("SELECT MAX(revision) AS r FROM change_feed WHERE entity_kind = 'passages' AND entity_id = ?").get(itemId) as { r: number | null };
  appendFeed(db, { kind: 'passages', id: itemId, op: has ? 'upsert' : 'delete', revision: (last.r ?? 0) + 1, at, deviceId: null });
}

/** The attachment a derived passage belongs to, or null. `cache` keeps one item's lookups for the length of one call. */
export function resolvePassageAttachment(db: Db, itemId: string, kind: string, blockId: string, cache: Map<string, string | null> = new Map()): string | null {
  const artifactOf = (): string | null => (kind === 'ocr' ? ocrArtifactIdOf(blockId) : kind === 'transcript' ? aiArtifactIdOf(blockId) : null);
  const key = `${kind}\u0001${artifactOf() ?? ''}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  let found: string | null = null;
  if (kind === 'ocr' || kind === 'transcript') {
    // An `ocr` artifact's source is the image or PDF; a `transcript` artifact's is the audio or video attachment (32-SS5, Milestone 1027). A summary belongs to the item, not to a file.
    const artifact = artifactOf();
    const source = artifact === null ? undefined : db.prepare('SELECT source_sha256 AS sha FROM derived_artifacts WHERE id = ? AND item_id = ?').get(artifact, itemId) as { sha: string } | undefined;
    if (source !== undefined) {
      const row = db.prepare('SELECT id FROM attachments WHERE item_id = ? AND blob_sha256 = ? ORDER BY (trashed_at IS NOT NULL), created_at, id LIMIT 1').get(itemId, source.sha) as { id: string } | undefined;
      found = row?.id ?? null;
    }
  } else if (kind === 'annotation') {
    const layers = db.prepare('SELECT DISTINCT attachment_id AS id FROM pdf_annotation_layers WHERE item_id = ?').all(itemId) as Array<{ id: string }>;
    found = layers.length === 1 ? layers[0]!.id : null;
  }
  cache.set(key, found);
  return found;
}

export interface ReplicaItemPassages {
  itemId: string;
  passages: ReplicaPassage[];
  truncated: boolean;
}

/** The item types whose passages a replica may read: files, bookmarks and every note-like type (the five 32-SS5 kinds are note-like, PD-243). A canvas and the vault are not. */
const PASSAGE_ITEM_TYPE_LIST = [...NOTE_LIKE_ITEM_TYPES, 'file', 'bookmark'].map((type) => `'${type}'`).join(', ');

/** The current bounded derived passages of each item that is a replicable item and has any; every other id is in `missing`. */
export function loadReplicaPassages(db: Db, itemIds: readonly string[]): { found: ReplicaItemPassages[]; missing: string[] } {
  const found: ReplicaItemPassages[] = [];
  const missing: string[] = [];
  for (const itemId of itemIds) {
    if (db.prepare(`SELECT 1 AS x FROM items WHERE id = ? AND type IN (${PASSAGE_ITEM_TYPE_LIST})`).get(itemId) === undefined) { missing.push(itemId); continue; }
    const rows = db.prepare(`SELECT block_id, kind, text FROM doc_blocks WHERE item_id = ? AND kind IN (${KIND_LIST}) ORDER BY ordinal`).all(itemId) as Array<{ block_id: string; kind: string; text: string }>;
    const cache = new Map<string, string | null>();
    const all: Array<ReplicaPassage & { order: number }> = [];
    rows.forEach((row, order) => {
      if (!isReplicaPassageKind(row.kind)) return;
      const anchor = passageAnchor(row.kind, row.block_id);
      if (anchor === null) return;
      all.push({ kind: row.kind, blockId: row.block_id, text: row.text, page: anchor.page, attachmentId: resolvePassageAttachment(db, itemId, row.kind, row.block_id, cache), order });
    });
    all.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'annotation' ? -1 : 1) || a.page - b.page || a.order - b.order);
    const bounded = boundReplicaPassages(all.map((p) => ({ kind: p.kind, blockId: p.blockId, text: p.text, page: p.page, attachmentId: p.attachmentId })));
    if (bounded.passages.length === 0) missing.push(itemId);
    else found.push({ itemId, passages: bounded.passages, truncated: bounded.truncated });
  }
  return { found, missing };
}
