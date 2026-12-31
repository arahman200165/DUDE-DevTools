import { createHash } from 'node:crypto';
import { itemPropertyKey } from '@dude-devtools/savesphere';
import { SAVESPHERE_PURGE_MAX_ITEMS, SAVESPHERE_PURGE_PREVIEW_BLOB_LIST_MAX, SAVESPHERE_TRASH_RETENTION_DAYS } from '@dude-devtools/contracts/hub';
import type { SaveSpherePurgeResponse, SaveSpherePurgeSummary, SaveSphereTrashSummary } from '@dude-devtools/contracts/hub';
import { BLOB_GC_ACTION, BlobGcError, applyBlobGc, planBlobGc } from '../blobs/blob-gc.js';
import { removeOwnerBlobRefs } from '../blobs/registry.js';
import type { BlobStore } from '../blobs/blob-store.js';
import { ConfirmationStore } from '../security/confirmation-store.js';
import { appendFeed, pairKey } from './change-feed.js';
import { SaveSphereError, auditEvent, commit } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import type { DocStore } from './docs/doc-store.js';
import { CANVAS_CARD_LINK_BLOCK } from './docs/canvas-cards.js';
import type { AttachmentsService } from './attachments-service.js';
import type { ItemsService } from './items-service.js';

/**
 * Trash expiry marking and permanent purge (32-SS2, Milestone 874, PD-130, PD-167).
 *
 * `markExpired` is the one thing the daily `savesphere-trash-mark` job does: it sets `purge_eligible` on trashed items older than 30 days (the items service
 * does the marking, one revision and one feed row each) and audits the count. NOTHING is deleted by a timer.
 *
 * Deletion is `plan` then `apply`, driven by the owner routes under the Destructive-Action Contract (the route holds the single-use token, step-up and the
 * ConsequenceClass tag; this service holds the rules):
 *
 * - `plan(selection)` is read-only. The selection is every purge-eligible item (the oldest `SAVESPHERE_PURGE_MAX_ITEMS`) or an explicit list of items that
 *   are IN THE TRASH (a live item is refused, an unknown one is not found). The plan counts what a purge would remove and carries a DIGEST over the exact item
 *   ids and their revisions, so a restore, an edit that reached the trashed item, or a different selection is a different digest.
 * - `apply(plan, actor, options?)` (`options.desktopDeviceId` also writes `savesphere.purge-desktop`, counts and bytes only) re-reads the selection inside one transaction and refuses (`stale-revision`, 409) when its digest moved. Then, in that one
 *   transaction and in this order: every attachment's blob reference is released (`releaseItemBlobRefs`), so are a bookmark's (owner kind `bookmark`: its icon and
 *   preview image) and each derived artifact's (owner kind `derived-artifact`: its output; Milestone 896), the wikilinks in SURVIVING items that point at a
 *   purged item are demoted to unresolved (`to_item_id` and `to_block_id` cleared, so the source keeps its dangling wikilink; PD-164 migration 0006 note), the
 *   feed gets its tombstones (the item, each attachment, each membership, tag pair and link that goes with it, so a replica learns every removal), the
 *   `items` rows are deleted (the cascade takes documents, updates, snapshots, passages, history, attachments, memberships, tags and the links they hold, and
 *   the search triggers clear the full-text index) and `savesphere.item-purged` is appended with counts only (no title, no name, no content).
 *   After the commit the decoded documents are evicted from the store's cache and the blob files nothing references any more are deleted WITHOUT the 7-day
 *   grace (`applyBlobGc` with `bypassGrace`, limited to exactly the hashes this purge released, so it can never reach another orphan; a blob any surviving
 *   attachment still references, an `original` included, is never a candidate). If the blob store is leased (a backup is running) or a file cannot be removed,
 *   the blob keeps its catalogue row and is collected by the ordinary garbage collector later (`blobsDeferred`).
 *
 * Backups keep purged data until their retention expires: a purge never rewrites a backup.
 */
export const PURGE_DIGEST_VERSION = 'savesphere.purge/v1';

export interface PurgeSelection {
  /** Absent: every purge-eligible item. Present: exactly these items, which must all be in the trash. */
  itemIds?: readonly string[];
}

export interface PurgePlan {
  mode: SaveSpherePurgeSummary['mode'];
  /** The items to remove, oldest trashed first for `eligible`, in the given order (de-duplicated) for `items`. */
  itemIds: string[];
  summary: Omit<SaveSpherePurgeSummary, 'action'>;
  /** SHA-256 over the mode and each item's id and revision; the route binds its confirmation token to it. */
  digest: string;
  /** Every blob the items' attachments reference, for the post-commit sweep. */
  releasedHashes: string[];
}

export interface MarkExpiredResult { marked: number }

/** What the desktop's apply adds (32-SS5, Milestone 1044): the device the owner bearer is bound to, for `savesphere.purge-desktop`. */
export interface PurgeApplyOptions { desktopDeviceId?: string }

export interface PurgeService {
  trashSummary(): SaveSphereTrashSummary;
  /** The daily job's run: marks the expired trash purge-eligible and audits the count (when it is not zero). */
  markExpired(options?: { retentionMs?: number }): MarkExpiredResult;
  plan(selection: PurgeSelection): PurgePlan;
  apply(plan: PurgePlan, actor: SaveSphereActor, options?: PurgeApplyOptions): Promise<SaveSpherePurgeResponse>;
  /**
   * The same removal for one item that need not be in the trash (32-SS6, Milestone 1088, the vault move). Runs inside the caller's transaction; returns the blob
   * hashes it released, for `sweepBlobs` after the commit.
   */
  removeForMove(itemId: string, actor: SaveSphereActor): string[];
  /** Deletes now the files among `hashes` that nothing references any more. */
  sweepBlobs(hashes: readonly string[], actor: SaveSphereActor): Promise<{ deleted: number; bytes: number; deferred: number }>;
}

export interface PurgeServiceDeps {
  items: Pick<ItemsService, 'markPurgeEligible'>;
  attachments: Pick<AttachmentsService, 'releaseItemBlobRefs'>;
  /** Only `evict` is used (the decoded copy of a purged note). */
  docs?: Pick<DocStore, 'evict'>;
  /** The blob store the files are deleted from. Without it the blobs are left for the ordinary collector. */
  blobs?: Pick<BlobStore, 'delete'>;
}

interface ItemRow { id: string; revision: number; trashed_at: string | null; purge_eligible: number }

const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

export function createPurgeService(ctx: SaveSphereContext, deps: PurgeServiceDeps): PurgeService {
  const { db } = ctx;
  /** Private: the sweep's own confirmation is spent in the same call, after the owner's token was. Nothing outside this closure can mint one. */
  const gcConfirmations = new ConfirmationStore();

  const eligibleTotal = (): number => Number((db.prepare('SELECT COUNT(*) AS n FROM items WHERE trashed_at IS NOT NULL AND purge_eligible = 1').get() as { n: number }).n);

  function selectRows(selection: PurgeSelection): { mode: 'eligible' | 'items'; rows: ItemRow[]; truncated: boolean } {
    if (selection.itemIds === undefined) {
      const rows = db.prepare(
        'SELECT id, revision, trashed_at, purge_eligible FROM items WHERE trashed_at IS NOT NULL AND purge_eligible = 1 ORDER BY trashed_at, id LIMIT ?',
      ).all(SAVESPHERE_PURGE_MAX_ITEMS + 1) as unknown as ItemRow[];
      return { mode: 'eligible', rows: rows.slice(0, SAVESPHERE_PURGE_MAX_ITEMS), truncated: rows.length > SAVESPHERE_PURGE_MAX_ITEMS };
    }
    const ids = [...new Set(selection.itemIds)];
    if (ids.length > SAVESPHERE_PURGE_MAX_ITEMS) throw new SaveSphereError('limit-exceeded', `At most ${SAVESPHERE_PURGE_MAX_ITEMS} items can be purged at once.`);
    const found = new Map((db.prepare(`SELECT id, revision, trashed_at, purge_eligible FROM items WHERE id IN (${placeholders(ids.length)})`).all(...ids) as unknown as ItemRow[]).map((row) => [row.id, row]));
    const rows: ItemRow[] = [];
    for (const id of ids) {
      const row = found.get(id);
      if (row === undefined) throw new SaveSphereError('not-found', 'An item in the selection does not exist.');
      if (row.trashed_at === null) throw new SaveSphereError('invalid', 'Only items in the trash can be purged. Move the item to the trash first.');
      rows.push(row);
    }
    return { mode: 'items', rows, truncated: false };
  }

  const digestOf = (mode: string, rows: readonly ItemRow[]): string => {
    const hash = createHash('sha256').update(`${PURGE_DIGEST_VERSION}\n${mode}\n`);
    for (const row of rows) hash.update(`${row.id}:${row.revision}\n`);
    return hash.digest('hex');
  };

  /** What the items' removal touches, computed from the current rows. `ids` is the exact set being removed. */
  function measure(ids: readonly string[]) {
    const marks = placeholders(ids.length);
    const inSelection = `(${marks})`;
    const idSet = new Set(ids);
    const attachments = db.prepare(`SELECT id, blob_sha256 FROM attachments WHERE item_id IN ${inSelection}`).all(...ids) as unknown as Array<{ id: string; blob_sha256: string }>;
    const attachmentIds = new Set(attachments.map((a) => a.id));
    // The other blob owners of an item (Milestone 896): a bookmark's icon and preview image (owner id = the item id) and a derived artifact's output (owner id = the artifact id).
    const bookmarkBlobs = db.prepare(`SELECT item_id, icon_sha256, image_sha256 FROM bookmarks WHERE item_id IN ${inSelection}`).all(...ids) as unknown as Array<{ item_id: string; icon_sha256: string | null; image_sha256: string | null }>;
    const derived = db.prepare(`SELECT id, output_sha256 FROM derived_artifacts WHERE item_id IN ${inSelection}`).all(...ids) as unknown as Array<{ id: string; output_sha256: string | null }>;
    const derivedIds = new Set(derived.map((d) => d.id));
    const hashes = [...new Set([
      ...attachments.map((a) => a.blob_sha256),
      ...bookmarkBlobs.flatMap((b) => [b.icon_sha256, b.image_sha256]).filter((h): h is string => h !== null),
      ...derived.map((d) => d.output_sha256).filter((h): h is string => h !== null),
    ])];
    // A blob is freed when every reference to it belongs to an owner that is going.
    const blobs: Array<{ sha256: string; size: number }> = [];
    const refs = db.prepare('SELECT owner_kind, owner_id FROM blob_refs WHERE blob_sha256 = ?');
    const sizeOf = db.prepare('SELECT size FROM blobs WHERE sha256 = ?');
    for (const sha256 of hashes) {
      const holders = refs.all(sha256) as unknown as Array<{ owner_kind: string; owner_id: string }>;
      const going = (holder: { owner_kind: string; owner_id: string }): boolean =>
        (holder.owner_kind === 'attachment' && attachmentIds.has(holder.owner_id))
        || (holder.owner_kind === 'bookmark' && idSet.has(holder.owner_id))
        || (holder.owner_kind === 'derived-artifact' && derivedIds.has(holder.owner_id));
      if (holders.some((holder) => !going(holder))) continue;
      const row = sizeOf.get(sha256) as { size: number } | undefined;
      if (row !== undefined) blobs.push({ sha256, size: Number(row.size) });
    }
    const bytes = (sql: string): number => Number((db.prepare(sql).get(...ids) as { n: number }).n);
    const docBytes = bytes(`SELECT COALESCE(SUM(state_bytes), 0) AS n FROM doc_state WHERE item_id IN ${inSelection}`)
      + bytes(`SELECT COALESCE(SUM(bytes), 0) AS n FROM doc_updates WHERE item_id IN ${inSelection}`)
      + bytes(`SELECT COALESCE(SUM(bytes), 0) AS n FROM doc_snapshots WHERE item_id IN ${inSelection}`);
    // A canvas's card link (Milestone 993, PD-234) is not a typed wikilink: demoted to text it could resolve to ANOTHER item with the same title, so it is removed with its target instead.
    const demoted = db.prepare(`SELECT id FROM links WHERE source = 'wikilink' AND from_block_id IS NOT ? AND to_item_id IN ${inSelection} AND from_item_id NOT IN ${inSelection}`).all(CANVAS_CARD_LINK_BLOCK, ...ids, ...ids) as unknown as Array<{ id: string }>;
    const removed = db.prepare(`SELECT id FROM links WHERE from_item_id IN ${inSelection} OR (source = 'manual' AND to_item_id IN ${inSelection}) OR (from_block_id = ? AND to_item_id IN ${inSelection})`).all(...ids, ...ids, CANVAS_CARD_LINK_BLOCK, ...ids) as unknown as Array<{ id: string }>;
    return { attachments, hashes, blobs, docBytes, demoted: demoted.map((r) => r.id), removed: removed.map((r) => r.id), derivedIds: [...derivedIds] };
  }

  function planFrom(selection: PurgeSelection): PurgePlan {
    const { mode, rows, truncated } = selectRows(selection);
    const ids = rows.map((row) => row.id);
    const measured = ids.length === 0
      ? { attachments: [], hashes: [], blobs: [], docBytes: 0, demoted: [] as string[], removed: [] as string[], derivedIds: [] as string[] }
      : measure(ids);
    return {
      mode,
      itemIds: ids,
      digest: digestOf(mode, rows),
      releasedHashes: measured.hashes,
      summary: {
        mode,
        items: ids.length,
        attachments: measured.attachments.length,
        docBytes: measured.docBytes,
        blobCount: measured.blobs.length,
        blobBytes: measured.blobs.reduce((sum, blob) => sum + blob.size, 0),
        blobs: measured.blobs.slice(0, SAVESPHERE_PURGE_PREVIEW_BLOB_LIST_MAX),
        linksDemoted: measured.demoted.length,
        linksRemoved: measured.removed.length,
        eligibleTotal: eligibleTotal(),
        truncated,
      },
    };
  }

  /** Releases, demotes, writes the tombstones and deletes, all inside `commit`. Returns what it did. */
  function removeItems(plan: PurgePlan, actor: SaveSphereActor, options: PurgeApplyOptions): { attachments: number; demoted: number; removed: number; released: string[] } {
    const at = ctx.now();
    const ids = plan.itemIds;
    const marks = placeholders(ids.length);
    const measured = measure(ids);
    const revisions = new Map((db.prepare(`SELECT id, revision FROM items WHERE id IN (${marks})`).all(...ids) as unknown as Array<{ id: string; revision: number }>).map((r) => [r.id, r.revision]));

    for (const id of ids) deps.attachments.releaseItemBlobRefs(id);
    // A bookmark's icon and image and a derived artifact's output are also blob references; the item's cascade removes the rows, not the references.
    for (const id of ids) removeOwnerBlobRefs(db, 'bookmark', id, at);
    for (const artifactId of measured.derivedIds) removeOwnerBlobRefs(db, 'derived-artifact', artifactId, at);

    // Wikilinks in surviving items that pointed at a purged item stay as unresolved wikilinks. (Those inside the selection go with their source.)
    db.prepare(`UPDATE links SET to_item_id = NULL, to_block_id = NULL WHERE source = 'wikilink' AND from_block_id IS NOT ? AND to_item_id IN (${marks}) AND from_item_id NOT IN (${marks})`).run(CANVAS_CARD_LINK_BLOCK, ...ids, ...ids);
    for (const id of measured.demoted) appendFeed(db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId: null });

    for (const id of measured.removed) appendFeed(db, { kind: 'link', id, op: 'delete', revision: 0, at, deviceId: null });
    for (const attachment of db.prepare(`SELECT id, revision FROM attachments WHERE item_id IN (${marks})`).all(...ids) as unknown as Array<{ id: string; revision: number }>) {
      appendFeed(db, { kind: 'attachment', id: attachment.id, op: 'delete', revision: attachment.revision + 1, at, deviceId: null });
    }
    for (const member of db.prepare(`SELECT item_id, collection_id FROM collection_members WHERE item_id IN (${marks})`).all(...ids) as unknown as Array<{ item_id: string; collection_id: string }>) {
      appendFeed(db, { kind: 'member', id: pairKey(member.item_id, member.collection_id), op: 'delete', revision: (revisions.get(member.item_id) ?? 0) + 1, at, deviceId: null });
    }
    for (const tag of db.prepare(`SELECT item_id, tag_id FROM item_tags WHERE item_id IN (${marks})`).all(...ids) as unknown as Array<{ item_id: string; tag_id: string }>) {
      appendFeed(db, { kind: 'item-tag', id: pairKey(tag.item_id, tag.tag_id), op: 'delete', revision: (revisions.get(tag.item_id) ?? 0) + 1, at, deviceId: null });
    }
    // Stored property values (32-SS5, Milestone 1007) go with the item (the cascade); a replica that holds them learns it from one field-level tombstone each.
    for (const value of db.prepare(`SELECT item_id, property_id, revision FROM item_properties WHERE item_id IN (${marks})`).all(...ids) as unknown as Array<{ item_id: string; property_id: string; revision: number }>) {
      appendFeed(db, { kind: 'item-property', id: itemPropertyKey(value.item_id, value.property_id), op: 'delete', revision: value.revision + 1, at, deviceId: null });
    }
    for (const id of ids) appendFeed(db, { kind: 'item', id, op: 'delete', revision: (revisions.get(id) ?? 0) + 1, at, deviceId: null });

    db.prepare(`DELETE FROM items WHERE id IN (${marks})`).run(...ids);

    auditEvent(ctx, {
      event: 'savesphere.item-purged', actor, at, dedupeKey: `item.purged:${ctx.newId()}`,
      detail: { items: ids.length, attachments: measured.attachments.length, linksDemoted: measured.demoted.length, linksRemoved: measured.removed.length, blobsReleased: measured.blobs.length, mode: plan.mode },
    });
    // The desktop's purge (Milestone 1044, PD-263): the same transaction, the numbers the owner confirmed (the plan's counts and bytes), never a title or a name.
    if (options.desktopDeviceId !== undefined) {
      auditEvent(ctx, {
        event: 'savesphere.purge-desktop', actor, at, dedupeKey: `item.purged-desktop:${ctx.newId()}`,
        detail: {
          deviceId: options.desktopDeviceId, items: ids.length, attachments: measured.attachments.length, blobCount: plan.summary.blobCount,
          blobBytes: plan.summary.blobBytes, docBytes: plan.summary.docBytes, mode: plan.mode,
        },
      });
    }
    return { attachments: measured.attachments.length, demoted: measured.demoted.length, removed: measured.removed.length, released: measured.hashes };
  }

  /**
   * Deletes, now, the blob files among `hashes` that nothing references any more (the purge just released them). The plan is limited to exactly those hashes
   * and carries no grace; `applyBlobGc` still re-checks every blob inside its claiming transaction, so one that gained a reference since is skipped.
   */
  async function sweep(hashes: readonly string[], actor: SaveSphereActor): Promise<{ deleted: number; bytes: number; deferred: number }> {
    const plan = planBlobGc(db, { graceMs: 0, now: ctx.now(), only: hashes });
    if (plan.blobs.length === 0) return { deleted: 0, bytes: 0, deferred: 0 };
    if (deps.blobs === undefined) return { deleted: 0, bytes: 0, deferred: plan.blobs.length };
    const confirmToken = gcConfirmations.issue({ action: BLOB_GC_ACTION, digest: plan.digest, bindingId: 'cli', now: ctx.now() });
    try {
      const result = await applyBlobGc({
        db, store: deps.blobs, confirmations: gcConfirmations, now: ctx.now, trigger: 'purge',
        actor: { kind: actor.kind === 'owner' ? 'owner' : 'system', ...(actor.id === undefined ? {} : { id: actor.id }) },
        afterCommit: () => { ctx.noteAudit(); ctx.drainAudit?.(); },
      }, { plan, confirmToken }, { bypassGrace: true });
      return { deleted: result.deleted, bytes: result.bytes, deferred: result.skipped.filter((skip) => skip.reason === 'delete-failed').length };
    } catch (error) {
      if (error instanceof BlobGcError && error.code === 'lease-held') return { deleted: 0, bytes: 0, deferred: plan.blobs.length };
      throw error;
    }
  }

  return {
    trashSummary() {
      const row = db.prepare('SELECT COUNT(*) AS n, MIN(trashed_at) AS oldest FROM items WHERE trashed_at IS NOT NULL').get() as { n: number; oldest: string | null };
      return { trashed: Number(row.n), purgeEligible: eligibleTotal(), oldestTrashedAt: row.oldest, retentionDays: SAVESPHERE_TRASH_RETENTION_DAYS };
    },

    markExpired(options = {}) {
      const { marked } = deps.items.markPurgeEligible(options);
      if (marked.length > 0) {
        commit(ctx, () => auditEvent(ctx, {
          event: 'savesphere.trash-expiry-marked', actor: { kind: 'system' }, at: ctx.now(), dedupeKey: `trash.expiry-marked:${ctx.newId()}`, detail: { count: marked.length },
        }));
      }
      return { marked: marked.length };
    },

    plan: planFrom,

    removeForMove(itemId, actor) {
      const measured = measure([itemId]);
      return removeItems({ mode: 'items', itemIds: [itemId], digest: '', releasedHashes: measured.hashes, summary: { mode: 'items', items: 1, attachments: measured.attachments.length, docBytes: measured.docBytes, blobCount: measured.blobs.length, blobBytes: 0, blobs: [], linksDemoted: measured.demoted.length, linksRemoved: measured.removed.length, eligibleTotal: 0, truncated: false } }, actor, {}).released;
    },

    sweepBlobs: sweep,

    async apply(plan, actor, options = {}) {
      const empty: SaveSpherePurgeResponse = { purged: 0, attachments: 0, linksDemoted: 0, linksRemoved: 0, blobsDeleted: 0, bytesFreed: 0, blobsDeferred: 0 };
      if (plan.itemIds.length === 0) return empty;
      const done = commit(ctx, () => {
        // Re-read inside the transaction: the plan must still describe exactly these items at exactly these revisions.
        const stale = new SaveSphereError('stale-revision', 'The trash changed since the preview. Preview the purge again.');
        let current: ItemRow[];
        try { current = selectRows({ itemIds: plan.itemIds }).rows; } catch (error) { throw error instanceof SaveSphereError && (error.code === 'not-found' || error.code === 'invalid') ? stale : error; }
        if (digestOf(plan.mode, current) !== plan.digest) throw stale;
        return removeItems(plan, actor, options);
      });
      for (const id of plan.itemIds) deps.docs?.evict(id);
      const swept = done.released.length === 0 ? { deleted: 0, bytes: 0, deferred: 0 } : await sweep(done.released, actor);
      return {
        purged: plan.itemIds.length, attachments: done.attachments, linksDemoted: done.demoted, linksRemoved: done.removed,
        blobsDeleted: swept.deleted, bytesFreed: swept.bytes, blobsDeferred: swept.deferred,
      };
    },
  };
}
