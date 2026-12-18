import type { Db } from '@dude-devtools/sqlite-store';

/**
 * Stored summaries (32-SS5, Milestone 1037, PD-258, PD-254): one `summaries` row per target (migration 0037), Hub-only and scrubbed. Plain statements; the service wraps them in ONE `commit` with the audit row.
 * Reads are TOTAL: a row whose points JSON is unreadable is a summary with no points, never an exception. Nothing here touches `doc_blocks`: a summary is never the owner's text.
 */
export type SummaryTargetKind = 'item' | 'notebook' | 'collection';
export interface StoredSummaryCitation { itemId: string; blockId: string }
export interface StoredSummaryPoint { text: string; citations: StoredSummaryCitation[]; unsupported: boolean }

export interface StoredSummary {
  id: string;
  targetKind: SummaryTargetKind;
  /** The item id for an item summary, else the collection id. */
  targetId: string;
  summary: string;
  points: StoredSummaryPoint[];
  source: 'notes' | 'general-knowledge';
  hasUnsupported: boolean;
  processor: string;
  version: string;
  providerId: string;
  model: string;
  sourceHash: string;
  coveredItems: number;
  coveredPassages: number;
  candidateItems: number;
  droppedPassages: number;
  createdAt: string;
}

interface Raw {
  id: string; target_kind: SummaryTargetKind; item_id: string | null; collection_id: string | null; summary: string; points: string; source: 'notes' | 'general-knowledge'; has_unsupported: number | bigint;
  processor: string; processor_version: string; provider_id: string; model: string; source_hash: string; covered_items: number | bigint; covered_passages: number | bigint; candidate_items: number | bigint;
  dropped_passages: number | bigint; created_at: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function decodePoints(text: string): StoredSummaryPoint[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const out: StoredSummaryPoint[] = [];
  for (const raw of parsed.slice(0, 12)) {
    if (!isRecord(raw) || typeof raw['text'] !== 'string') continue;
    const citations: StoredSummaryCitation[] = [];
    if (Array.isArray(raw['citations'])) for (const c of raw['citations'].slice(0, 8)) if (isRecord(c) && typeof c['itemId'] === 'string' && typeof c['blockId'] === 'string') citations.push({ itemId: c['itemId'], blockId: c['blockId'] });
    out.push({ text: raw['text'].slice(0, 400), citations, unsupported: raw['unsupported'] === true });
  }
  return out;
}

const COLUMNS = 'id, target_kind, item_id, collection_id, summary, points, source, has_unsupported, processor, processor_version, provider_id, model, source_hash, covered_items, covered_passages, candidate_items, dropped_passages, created_at';

const decode = (row: Raw): StoredSummary => ({
  id: row.id, targetKind: row.target_kind, targetId: (row.item_id ?? row.collection_id) as string, summary: row.summary, points: decodePoints(row.points), source: row.source, hasUnsupported: Number(row.has_unsupported) === 1,
  processor: row.processor, version: row.processor_version, providerId: row.provider_id, model: row.model, sourceHash: row.source_hash, coveredItems: Number(row.covered_items), coveredPassages: Number(row.covered_passages),
  candidateItems: Number(row.candidate_items), droppedPassages: Number(row.dropped_passages), createdAt: row.created_at,
});

export interface SummaryStore {
  forTarget(kind: SummaryTargetKind, targetId: string): StoredSummary | undefined;
  byId(id: string): StoredSummary | undefined;
  /** Replaces the target's summary with `summary` (the old row goes in the same transaction). Returns the replaced id, if any. */
  replaceTarget(summary: StoredSummary): { replaced: string | null };
  remove(id: string): boolean;
  count(): number;
}

export function createSummaryStore(db: Db): SummaryStore {
  const whereTarget = (kind: SummaryTargetKind): string => (kind === 'item' ? 'item_id = ?' : 'collection_id = ?');
  return {
    forTarget(kind, targetId) {
      const row = db.prepare(`SELECT ${COLUMNS} FROM summaries WHERE ${whereTarget(kind)}`).get(targetId) as Raw | undefined;
      return row === undefined ? undefined : decode(row);
    },
    byId(id) {
      const row = db.prepare(`SELECT ${COLUMNS} FROM summaries WHERE id = ?`).get(id) as Raw | undefined;
      return row === undefined ? undefined : decode(row);
    },
    replaceTarget(s) {
      const old = db.prepare(`SELECT id FROM summaries WHERE ${whereTarget(s.targetKind)}`).get(s.targetId) as { id: string } | undefined;
      if (old !== undefined) db.prepare('DELETE FROM summaries WHERE id = ?').run(old.id);
      db.prepare(`INSERT INTO summaries(${COLUMNS}) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        s.id, s.targetKind, s.targetKind === 'item' ? s.targetId : null, s.targetKind === 'item' ? null : s.targetId, s.summary, JSON.stringify(s.points), s.source, s.hasUnsupported ? 1 : 0, s.processor, s.version,
        s.providerId, s.model, s.sourceHash, s.coveredItems, s.coveredPassages, s.candidateItems, s.droppedPassages, s.createdAt,
      );
      return { replaced: old?.id ?? null };
    },
    remove: (id) => Number(db.prepare('DELETE FROM summaries WHERE id = ?').run(id).changes) > 0,
    count: () => Number((db.prepare('SELECT COUNT(*) AS n FROM summaries').get() as { n: number | bigint }).n),
  };
}
