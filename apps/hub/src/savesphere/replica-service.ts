import { NOTE_LIKE_ITEM_TYPES, defaultBudgetBytes, previewDownload, validateBudgetBytes } from '@dude-devtools/savesphere';
import type { ReplicaPlatform } from '@dude-devtools/savesphere';
import { auditEvent, commit, iso, SaveSphereError } from './context.js';
import type { SaveSphereContext } from './context.js';
import { latestFeedSeq } from './change-feed.js';

/**
 * Per-device replica state and the first-sync preview (32-SS2, Milestone 876, PD-171, PD-174), over the `replicas` table of migration 0007 (SCRUBBED from
 * backups: every desktop re-pairs after a restore and the owner confirms again). A row exists once a device called `enable`:
 *
 * - `enabled` 1 and `confirmed_at` NULL: the device recorded its intent and may only preview, confirm and read or set its budget.
 * - `confirmed_at` set: the first-sync preview and the budget prompt were confirmed, so feed, operations, documents and blobs are open.
 * - `disable` sets `enabled` 0 and forgets the confirmation, the cursor and the reported usage (the budget stays: it is the owner's device setting), so the next
 *   `enable` needs a fresh preview and confirmation, which is the full rebase of PD-171.
 *
 * Every state change is one transaction that writes the row and its closed audit row (`savesphere.replica-*`: ids, byte counts and counts only). The service
 * knows nothing about credentials or categories: the routes check consent first. The vault is not in any query: only `items` (note, file and, from Milestone 898, bookmark) are counted.
 */
export interface ReplicaView {
  enabled: boolean;
  confirmed: boolean;
  confirmedAt: string | null;
  budgetBytes: number;
  usedBytes: number;
  lastSeq: number;
  lastSyncedAt: string | null;
  headSeq: number;
}

export interface ReplicaPreview {
  budgetBytes: number;
  counts: { items: number; notes: number; files: number; bookmarks: number; trashedItems: number; collections: number; tags: number; links: number; attachments: number };
  documentBytes: number;
  attachmentBytes: number;
  metadataBytesEstimate: number;
  requiredBytes: number;
  totalBytes: number;
  fits: boolean;
  allFits: boolean;
  overByBytes: number;
  attachmentsFitCount: number;
  attachmentsFitBytes: number;
  headSeq: number;
}

export interface ReplicaService {
  /** The device's replica row, or undefined before its first `enable` (and after nothing: `disable` keeps the row). */
  get(deviceId: string): ReplicaView | undefined;
  /** Records the intent. Creates the row at the platform default budget; a no-op for an enabled replica; re-enables a disabled one (unconfirmed). */
  enable(deviceId: string, platform: ReplicaPlatform): ReplicaView;
  /** What a first sync would copy at `budgetBytes` (default: the device's budget). Reads only. */
  preview(deviceId: string, budgetBytes?: number): ReplicaPreview;
  /** Confirms the first-sync preview with a budget (default: the current one). Needs an enabled row. */
  confirm(deviceId: string, budgetBytes?: number): ReplicaView;
  /** Sets the budget and/or records the bytes the replica holds. Needs an enabled row. */
  setBudget(deviceId: string, change: { budgetBytes?: number; usedBytes?: number }): ReplicaView;
  /** Leaves the replica (idempotent; undefined when the device never enabled one). */
  disable(deviceId: string): ReplicaView | undefined;
  /** The device pulled the feed after `afterSeq`: that is its acknowledged cursor. `floor` is the compaction floor the page was served under. */
  noteFeedPull(deviceId: string, afterSeq: number, floor: number): void;
  /** Whether the cursor may have missed a compacted deletion: behind `floor`, and the device was not already reading under it (a read from 0 never is). */
  cursorExpired(deviceId: string, afterSeq: number, floor: number): boolean;
}

/** What metadata costs on a replica, per row: an estimate for the preview only (the replica reports the real `usedBytes`). */
export const METADATA_BYTES_PER_ROW = { item: 1024, collection: 256, tag: 128, link: 256, bookmark: 512 } as const;

interface ReplicaRow {
  device_id: string;
  enabled: number;
  confirmed_at: string | null;
  last_seq: number;
  budget_bytes: number;
  used_bytes: number;
  last_synced_at: string | null;
}

const one = (ctx: SaveSphereContext, sql: string, ...params: Array<string | number>): number => (ctx.db.prepare(sql).get(...params) as { n: number }).n;

export function createReplicaService(ctx: SaveSphereContext): ReplicaService {
  const read = (deviceId: string): ReplicaRow | undefined =>
    ctx.db.prepare('SELECT device_id, enabled, confirmed_at, last_seq, budget_bytes, used_bytes, last_synced_at FROM replicas WHERE device_id = ?').get(deviceId) as ReplicaRow | undefined;

  const view = (row: ReplicaRow): ReplicaView => ({
    enabled: row.enabled === 1,
    confirmed: row.enabled === 1 && row.confirmed_at !== null,
    confirmedAt: row.enabled === 1 ? row.confirmed_at : null,
    budgetBytes: row.budget_bytes,
    usedBytes: row.used_bytes,
    lastSeq: row.last_seq,
    lastSyncedAt: row.last_synced_at,
    headSeq: latestFeedSeq(ctx.db),
  });

  const requireEnabled = (deviceId: string): ReplicaRow => {
    const row = read(deviceId);
    if (row === undefined || row.enabled !== 1) throw new SaveSphereError('invalid', 'This device has not enabled its SaveSphere replica.');
    return row;
  };

  const checkBudget = (bytes: number): number => {
    const verdict = validateBudgetBytes(bytes);
    if (!verdict.ok) throw new SaveSphereError('invalid', `The budget is not valid: ${verdict.error}.`);
    return verdict.bytes;
  };

  function counts(): ReplicaPreview['counts'] {
    // `notes` counts every note-like item (a note and the five 32-SS5 kinds): a replica holds them all exactly like notes.
    const notes = one(ctx, `SELECT COUNT(*) AS n FROM items WHERE type IN (${NOTE_LIKE_ITEM_TYPES.map((t) => `'${t}'`).join(', ')})`);
    const files = one(ctx, "SELECT COUNT(*) AS n FROM items WHERE type = 'file'");
    const bookmarks = one(ctx, "SELECT COUNT(*) AS n FROM items WHERE type = 'bookmark'");
    const canvases = one(ctx, "SELECT COUNT(*) AS n FROM items WHERE type = 'canvas'");
    return {
      items: notes + files + bookmarks + canvases,
      notes,
      files,
      bookmarks,
      trashedItems: one(ctx, 'SELECT COUNT(*) AS n FROM items WHERE trashed_at IS NOT NULL'),
      collections: one(ctx, 'SELECT COUNT(*) AS n FROM collections'),
      tags: one(ctx, 'SELECT COUNT(*) AS n FROM tags'),
      links: one(ctx, 'SELECT COUNT(*) AS n FROM links'),
      attachments: one(ctx, 'SELECT COUNT(*) AS n FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.trashed_at IS NULL AND i.trashed_at IS NULL'),
    };
  }

  function compute(budgetBytes: number): ReplicaPreview {
    const c = counts();
    const documentBytes = one(ctx, 'SELECT COALESCE(SUM(state_bytes), 0) AS n FROM doc_state');
    const metadataBytesEstimate = c.items * METADATA_BYTES_PER_ROW.item + c.bookmarks * METADATA_BYTES_PER_ROW.bookmark + c.collections * METADATA_BYTES_PER_ROW.collection + c.tags * METADATA_BYTES_PER_ROW.tag + c.links * METADATA_BYTES_PER_ROW.link;
    const requiredBytes = metadataBytesEstimate + documentBytes;
    // Attachments fill what the required part leaves, pinned items first and then the most recently changed, skipping one that no longer fits.
    const sizes = ctx.db.prepare(
      `SELECT a.size AS size FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.trashed_at IS NULL AND i.trashed_at IS NULL
       ORDER BY i.pinned DESC, i.updated_at DESC, a.id`,
    ).all() as unknown as Array<{ size: number }>;
    let attachmentBytes = 0;
    let room = Math.max(0, budgetBytes - requiredBytes);
    let attachmentsFitCount = 0;
    let attachmentsFitBytes = 0;
    for (const { size } of sizes) {
      attachmentBytes += size;
      if (size <= room) { room -= size; attachmentsFitCount += 1; attachmentsFitBytes += size; }
    }
    const required = previewDownload(requiredBytes, budgetBytes);
    const totalBytes = requiredBytes + attachmentBytes;
    return {
      budgetBytes, counts: c, documentBytes, attachmentBytes, metadataBytesEstimate, requiredBytes, totalBytes,
      fits: required.fits, allFits: totalBytes <= budgetBytes, overByBytes: required.overByBytes, attachmentsFitCount, attachmentsFitBytes, headSeq: latestFeedSeq(ctx.db),
    };
  }

  return {
    get: (deviceId) => {
      const row = read(deviceId);
      return row === undefined ? undefined : view(row);
    },

    enable(deviceId, platform) {
      return commit(ctx, () => {
        const at = ctx.now();
        const existing = read(deviceId);
        if (existing !== undefined && existing.enabled === 1) return view(existing);
        if (existing === undefined) {
          ctx.db.prepare('INSERT INTO replicas(device_id, enabled, budget_bytes, created_at, updated_at) VALUES(?, 1, ?, ?, ?)').run(deviceId, defaultBudgetBytes(platform), iso(at), iso(at));
        } else {
          ctx.db.prepare('UPDATE replicas SET enabled = 1, confirmed_at = NULL, last_seq = 0, used_bytes = 0, last_synced_at = NULL, updated_at = ? WHERE device_id = ?').run(iso(at), deviceId);
        }
        auditEvent(ctx, { event: 'savesphere.replica-enabled', actor: { kind: 'device', id: deviceId }, at, dedupeKey: `replica.enabled:${deviceId}:${at}:${ctx.newId()}`, detail: { deviceId } });
        return view(read(deviceId)!);
      });
    },

    preview(deviceId, budgetBytes) {
      const row = requireEnabled(deviceId);
      return compute(budgetBytes === undefined ? row.budget_bytes : checkBudget(budgetBytes));
    },

    confirm(deviceId, budgetBytes) {
      return commit(ctx, () => {
        const row = requireEnabled(deviceId);
        const budget = budgetBytes === undefined ? row.budget_bytes : checkBudget(budgetBytes);
        const at = ctx.now();
        ctx.db.prepare('UPDATE replicas SET confirmed_at = ?, budget_bytes = ?, updated_at = ? WHERE device_id = ?').run(iso(at), budget, iso(at), deviceId);
        const c = counts();
        auditEvent(ctx, {
          event: 'savesphere.replica-confirmed', actor: { kind: 'device', id: deviceId }, at, dedupeKey: `replica.confirmed:${deviceId}:${ctx.newId()}`,
          detail: { deviceId, budgetBytes: budget, items: c.items, attachments: c.attachments },
        });
        return view(read(deviceId)!);
      });
    },

    setBudget(deviceId, change) {
      return commit(ctx, () => {
        const row = requireEnabled(deviceId);
        const budget = change.budgetBytes === undefined ? row.budget_bytes : checkBudget(change.budgetBytes);
        if (change.usedBytes !== undefined && (!Number.isSafeInteger(change.usedBytes) || change.usedBytes < 0)) throw new SaveSphereError('invalid', 'usedBytes must be a whole number of bytes.');
        ctx.db.prepare('UPDATE replicas SET budget_bytes = ?, used_bytes = ?, updated_at = ? WHERE device_id = ?')
          .run(budget, change.usedBytes ?? row.used_bytes, iso(ctx.now()), deviceId);
        return view(read(deviceId)!);
      });
    },

    disable(deviceId) {
      return commit(ctx, () => {
        const row = read(deviceId);
        if (row === undefined) return undefined;
        if (row.enabled === 1) {
          const at = ctx.now();
          ctx.db.prepare('UPDATE replicas SET enabled = 0, confirmed_at = NULL, last_seq = 0, used_bytes = 0, last_synced_at = NULL, updated_at = ? WHERE device_id = ?').run(iso(at), deviceId);
          auditEvent(ctx, { event: 'savesphere.replica-disabled', actor: { kind: 'device', id: deviceId }, at, dedupeKey: `replica.disabled:${deviceId}:${ctx.newId()}`, detail: { deviceId } });
        }
        return view(read(deviceId)!);
      });
    },

    noteFeedPull(deviceId, afterSeq, floor) {
      const at = iso(ctx.now());
      ctx.db.prepare('UPDATE replicas SET last_seq = ?, last_synced_at = ?, feed_floor = ? WHERE device_id = ? AND enabled = 1').run(afterSeq, at, floor, deviceId);
    },

    cursorExpired(deviceId, afterSeq, floor) {
      if (afterSeq === 0 || afterSeq >= floor) return false;
      const row = ctx.db.prepare('SELECT feed_floor FROM replicas WHERE device_id = ?').get(deviceId) as { feed_floor: number } | undefined;
      return (row?.feed_floor ?? 0) < floor;
    },
  };
}
