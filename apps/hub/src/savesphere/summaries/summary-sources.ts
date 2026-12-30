import { createHash } from 'node:crypto';
import { SAVESPHERE_SUMMARY_LIMITS } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError } from '../context.js';
import { eligibleItem } from '../ai/pipeline/source.js';
import { aiAllows } from '../sharing/ai-eligibility.js';
import { neverCloud } from '../recognition/cloud-slot.js';
import { isVaultItem } from '../recognition/vault-guard.js';
import type { SummaryTargetKind } from './summary-store.js';

/**
 * What a summary reads (32-SS5, Milestone 1037, PD-258, PD-264). The passages of a target, BOUNDED, and the hash of what they cover.
 *
 * - **An item**: its text passages in document order (the owner's blocks and the extracted text of its scans and recordings, never an AI summary and never a property passage's synthetic ids), at most 20.
 * - **A notebook or a collection** (a root collection and a nested one; the collection and its descendants): the sample is the 20 most recently updated live items (`updated_at`, then id), and the passages are taken round
 *   robin, the first passage of each item, then the second of each, and so on, at most 20 in all. How many items were covered is reported.
 * - **Never**: the vault (an item with no `items` row, in `vault_items` or of a vault type: `eligibleItem` for every item), the trash, or an AI summary passage. For a cloud provider an item marked never send to cloud is left out and counted.
 * - **The source hash** is SHA-256 over the block ids and hashes of the item's passages (an item), or over the live member COUNT and the id and passage hash of each sampled item (a collection). It is recomputed on read by the same
 *   function: an edited item, an item added to or removed from the collection, an item moved to the vault or the trash all move it, so a stored summary is `stale` exactly when the hash differs. No job, no model call.
 */
export interface SummaryPassage { itemId: string; blockId: string; title: string; text: string }

export interface GatheredSources {
  passages: SummaryPassage[];
  /** The live items the target holds (a collection: its members; an item: one). */
  candidateItems: number;
  /** The sampled items (up to 20), before the never-cloud filter. */
  sampledItems: number;
  excludedNeverCloud: number;
  hash: string;
}

export interface SummarySources {
  /** Throws `not-found` for a target that does not exist, is in the trash or (an item) is not live; `vault` when the item is a vault item. */
  gather(kind: SummaryTargetKind, targetId: string, options: { excludeNeverCloud: boolean }): GatheredSources;
  /** Only the hash, or null when the target cannot be summarized now (gone, trashed or vault). */
  hashOf(kind: SummaryTargetKind, targetId: string): string | null;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const MEMBER_SCAN = 80;

interface BlockRow { block_id: string; text: string; hash: string }

export class SummaryVaultError extends Error {
  constructor() { super('A vault item is never summarized.'); this.name = 'SummaryVaultError'; }
}

export function createSummarySources(db: Db): SummarySources {
  const titleOf = (itemId: string): string => (db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title ?? '';

  /** Text passages of an item: the stored rows, never a summary row, a synthetic `s.` block id or guest writing under `read` or `excluded` (PD-280; the class therefore moves the source hash). */
  function passagesOf(itemId: string): BlockRow[] {
    return (db.prepare(`SELECT block_id, text, hash FROM doc_blocks WHERE item_id = ? AND kind <> 'summary' AND length(trim(text)) > 0 AND ${aiAllows('derive')} ORDER BY ordinal`).all(itemId) as unknown as BlockRow[]).filter((row) => !/^s\./u.test(row.block_id));
  }
  const hashOfPassages = (rows: readonly BlockRow[]): string => sha(rows.map((r) => `${r.block_id}\u0000${r.hash}`).join('\n'));

  function collectionRow(id: string): { id: string; trashed_at: string | null } | undefined {
    return db.prepare('SELECT id, trashed_at FROM collections WHERE id = ?').get(id) as { id: string; trashed_at: string | null } | undefined;
  }

  function members(collectionId: string): { total: number; sample: string[] } {
    const cte = 'WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id) ';
    const base = 'FROM items i WHERE i.trashed_at IS NULL AND i.id IN (SELECT m.item_id FROM collection_members m WHERE m.collection_id IN (SELECT id FROM sub))';
    const total = Number((db.prepare(`${cte}SELECT COUNT(*) AS n ${base}`).get(collectionId) as { n: number | bigint }).n);
    const rows = db.prepare(`${cte}SELECT i.id AS id ${base} ORDER BY i.updated_at DESC, i.id LIMIT ?`).all(collectionId, MEMBER_SCAN) as unknown as Array<{ id: string }>;
    const sample = rows.map((r) => r.id).filter((id) => eligibleItem(db, id)).slice(0, SAVESPHERE_SUMMARY_LIMITS.maxItems);
    return { total, sample };
  }

  function gather(kind: SummaryTargetKind, targetId: string, options: { excludeNeverCloud: boolean }): GatheredSources {
    const max = SAVESPHERE_SUMMARY_LIMITS.maxPassages;
    const passages: SummaryPassage[] = [];
    let excluded = 0;
    if (kind === 'item') {
      if (isVaultItem(db, targetId)) throw new SummaryVaultError();
      if (!eligibleItem(db, targetId)) throw new SaveSphereError('not-found', 'That item does not exist.');
      const rows = passagesOf(targetId);
      const hash = hashOfPassages(rows);
      if (options.excludeNeverCloud && neverCloud(db, targetId)) return { passages: [], candidateItems: 1, sampledItems: 1, excludedNeverCloud: 1, hash };
      const title = titleOf(targetId);
      for (const row of rows.slice(0, max)) passages.push({ itemId: targetId, blockId: row.block_id, title, text: row.text });
      return { passages, candidateItems: 1, sampledItems: 1, excludedNeverCloud: 0, hash };
    }
    const collection = collectionRow(targetId);
    if (collection === undefined || collection.trashed_at !== null) throw new SaveSphereError('not-found', 'That collection does not exist.');
    const { total, sample } = members(targetId);
    const perItem = new Map<string, BlockRow[]>();
    const lines: string[] = [`count:${total}`];
    for (const id of sample) {
      const rows = passagesOf(id);
      perItem.set(id, rows);
      lines.push(`${id}\u0000${hashOfPassages(rows)}`);
    }
    const hash = sha(lines.join('\n'));
    const allowed = sample.filter((id) => {
      if (options.excludeNeverCloud && neverCloud(db, id)) { excluded += 1; return false; }
      return true;
    });
    for (let round = 0; passages.length < max; round++) {
      let any = false;
      for (const id of allowed) {
        const row = perItem.get(id)?.[round];
        if (row === undefined) continue;
        any = true;
        if (passages.length < max) passages.push({ itemId: id, blockId: row.block_id, title: titleOf(id), text: row.text });
      }
      if (!any) break;
    }
    return { passages, candidateItems: total, sampledItems: sample.length, excludedNeverCloud: excluded, hash };
  }

  return {
    gather,
    hashOf(kind, targetId) {
      try { return gather(kind, targetId, { excludeNeverCloud: false }).hash; } catch { return null; }
    },
  };
}
