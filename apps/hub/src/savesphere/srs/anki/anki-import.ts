import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { transaction } from '@dude-devtools/sqlite-store';
import { ATTACHMENTS_PER_ITEM_MAX, COLLECTION_DEPTH_MAX, COLLECTION_NAME_MAX_LENGTH, TAGS_PER_ITEM_MAX, normalizeTagName } from '@dude-devtools/savesphere';
import { ANKI_LIMITS, isWarningCode } from '@dude-devtools/savesphere-srs/anki';
import type { ApkgLegacyBlock, ApkgReport, MappedNote } from '@dude-devtools/savesphere-srs/anki';
import type { CardState } from '@dude-devtools/savesphere-srs';
import { SAVESPHERE_IMPORT_ANKI_DECKS_MAX, SAVESPHERE_IMPORT_ANKI_KIND } from '@dude-devtools/contracts/hub';
import type { SaveSphereImportAnkiPreview, SaveSphereImportReport, SaveSphereImportWarning } from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { addBlobRef, recordBlob } from '../../../blobs/registry.js';
import type { WorkerRunner } from '../../../workers/worker-pool.js';
import { titleFromText } from '../../capture/capture-body.js';
import type { AttachmentsService } from '../../attachments-service.js';
import type { CollectionsService } from '../../collections-service.js';
import { SYSTEM_ACTOR, SaveSphereError, commit, iso } from '../../context.js';
import type { SaveSphereContext } from '../../context.js';
import type { DocStore } from '../../docs/doc-store.js';
import type { ItemsService } from '../../items-service.js';
import type { TagsService } from '../../tags-service.js';
import { runCollectionName, sourceTagOf } from '../../import/import-commit.js';
import { STAGED_COLUMNS, getRun } from '../../import/import-rows.js';
import type { RunRow, StagedRow } from '../../import/import-rows.js';
import { IMPORT_STAGED_BLOB_OWNER, STAGING_BATCH, warningList } from '../../import/import-staging.js';
import type { StagedAttachment, StagingResult } from '../../import/import-staging.js';
import { importBlobHref } from '../../import/importers/import-text.js';
import type { CardsService, ImportedReviewInput } from '../cards-service.js';
import { APKG_MEDIA_FILE, APKG_NOTES_FILE, APKG_REVIEWS_FILE, APKG_WORKER_KIND, APKG_WORKER_MEMORY_MB, APKG_WORKER_TIMEOUT_MS } from './apkg-worker.js';
import type { ApkgMediaRecord, ApkgParseOutcome } from './apkg-worker.js';

/**
 * The Anki package importer's engine (32-SS5, Milestone 1019, PD-250): the stage, preview, commit and report of an `.apkg` or `.colpkg` run inside the SS3 import framework (`import-run-service.ts` delegates a run of the kind
 * `anki-apkg` here, the way a Microsoft Graph run is delegated to its engine). It owns three things.
 *
 * STAGE. The parse worker (`srs.apkg-import`, `apkg-worker.ts`: a child process with a heap ceiling and a wall-clock kill) writes `notes.jsonl`, `reviews.jsonl`, `media.json` and `media/<n>.bin`; this reads them into the run's staging, which
 * is the framework's own: ONE `import_staged_items` row per note (the mapped note as JSON in `body_text`, the media it uses as `attachments_json`, `media:N` references already rewritten to the blob links the other importers use), a META row
 * at ordinal 0 (counts, decks, the staged review log's blob and the commit's running totals) and the media and the review log as blobs held by the run's `import-staged` reference. Nothing here touches the library.
 *
 * PREVIEW is read from the staged rows (counts, decks, closed-code warnings; never a field). COMMIT, in three bounded phases, all idempotent so a crash resumes by repeating: (1) notes in batches of at most 500, each in its own
 * savepoint, one flashcard item per note with its cards (new FSRS state), media as attachments, decks as collections (flag `is_deck`) under the run collection, `import_sources` as the idempotency memory (a known note with the same content
 * is `unchanged`; a changed one only gains missing tags, cards and media); (2) the staged review log streamed in batches of 1,000 into `card_reviews` (deterministic `anki-<hash>` ids, plus a card-instant-rating check so a package exported
 * again never duplicates a review); (3) every card with history is recomputed by the deterministic replay (`replayCardState`), so a card with no log stays new and Anki's own schedule (the `legacy` block) is never used.
 * The limits of the reader are checked again before anything is written. Audit: the framework's existing `savesphere.import-*` events (ids and counts only).
 */
export const ANKI_IMPORT_KIND = SAVESPHERE_IMPORT_ANKI_KIND;
export const ANKI_META_SOURCE_ID = 'anki:meta';
const META_ORDINAL = 0;
const REVIEW_BATCH = 1_000;
const RECOMPUTE_BATCH = 200;
const CONTROL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g;
const MEDIA_REF = /\]\(media:(\d{1,6})\)/g;
const DECKS_LISTED = SAVESPHERE_IMPORT_ANKI_DECKS_MAX;

export interface AnkiImportStats { decks: number; cardsCreated: number; cardsExisting: number; mediaAttached: number; reviewsAppended: number; reviewsDuplicate: number; cardsReplayed: number }

export interface AnkiMeta {
  v: 1;
  format: ApkgReport['format'];
  schema: number;
  reviewsSha256: string | null;
  decks: Array<{ name: string; cards: number }>;
  notes: { total: number; basic: number; reversed: number; cloze: number; other: number };
  cards: { total: number; basic: number; reversed: number; cloze: number };
  media: { count: number; bytes: number };
  reviews: { total: number; cardsWithHistory: number };
  legacy: { cardsSeen: number; newCards: number; learning: number; review: number; relearning: number; suspended: number; buried: number };
  stats: AnkiImportStats;
}

/** The note as staged (`body_text` of its row). */
interface StagedAnkiNote {
  v: 1;
  kind: 'basic' | 'reversed' | 'cloze';
  front: string;
  back: string;
  cards: Array<{ c: string; o: number; d: string[] }>;
}

const emptyStats = (): AnkiImportStats => ({ decks: 0, cardsCreated: 0, cardsExisting: 0, mediaAttached: 0, reviewsAppended: 0, reviewsDuplicate: 0, cardsReplayed: 0 });

export interface AnkiImportDeps {
  ctx: SaveSphereContext;
  cards: Pick<CardsService, 'importCardItem' | 'addImportedCards' | 'markDeck' | 'importReviews' | 'recomputeCard'>;
  collections: Pick<CollectionsService, 'create'>;
  tags: Pick<TagsService, 'addToItem'>;
  items: Pick<ItemsService, 'get'>;
  attachments: Pick<AttachmentsService, 'addStoredBlob'>;
  docs: Pick<DocStore, 'flushEvents' | 'evict'>;
  blobs: Pick<BlobStore, 'put' | 'open'>;
  workers: WorkerRunner;
  batchMax?: number;
  /** Spec seams, called around each notes batch like the framework's own commit hooks. */
  hooks?: { beforeBatch?: (runId: string, batch: number) => void | Promise<void>; afterBatch?: (runId: string, batch: number) => void | Promise<void> };
  /** The limits the commit re-checks (specs lower them). */
  limits?: Partial<Record<'notes' | 'cards' | 'reviews' | 'mediaFiles' | 'noteBytes', number>>;
}

export interface AnkiStaged extends StagingResult { meta: AnkiMeta }

export interface AnkiImportEngine {
  /** Runs the worker kind `srs.apkg-import` over the copied package. Throws what the pool throws (the run service maps timeout and out-of-memory). */
  runWorker(args: { jobId: string; attempt: number; inputPath: string; outputDir: string; signal?: AbortSignal }): Promise<ApkgParseOutcome>;
  /** Reads the worker's output into the run's staging. */
  stage(args: { runId: string; outputDir: string; outcome: Extract<ApkgParseOutcome, { outcome: 'ok' }>; checkpoint?: () => void }): Promise<AnkiStaged>;
  preview(row: RunRow): { anki: SaveSphereImportAnkiPreview; plan: { create: number; newVersion: number; unchanged: number } };
  /** The notes, reviews and recompute phases. 'stopped' when the run was cancelled. */
  commit(runId: string, label: string, signal: AbortSignal | undefined): Promise<'done' | 'stopped'>;
  /** The `anki` block of the report (counts), read before the staging is dropped. */
  reportBlock(row: RunRow): SaveSphereImportReport['anki'] | undefined;
}

const cleaned = (value: unknown): string => (typeof value === 'string' ? value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : '');
const clipChars = (text: string, max: number): string => { const chars = Array.from(text); return chars.length <= max ? text : chars.slice(0, max).join('').trimEnd(); };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const guardHeadings = (text: string): string => text.split('\n').map((line) => (/^ {0,3}#{1,6}[ \t]/.test(line) ? `\\${line}` : line)).join('\n');

/** A deck path made safe for collections: cleaned segments, no more than the depth under the run collection allows (the rest joins the last one). */
export function cleanDeckPath(path_: readonly string[]): string[] {
  const maxSegments = COLLECTION_DEPTH_MAX - 1;
  const segments = path_.map((s) => clipChars(cleaned(s), COLLECTION_NAME_MAX_LENGTH)).filter((s) => s.length > 0);
  if (segments.length === 0) return ['Default'];
  if (segments.length <= maxSegments) return segments;
  const head = segments.slice(0, maxSegments - 1);
  return [...head, clipChars(segments.slice(maxSegments - 1).join(' / '), COLLECTION_NAME_MAX_LENGTH)];
}

function isMappedNote(value: unknown): value is MappedNote {
  if (!isRecord(value)) return false;
  return typeof value['guid'] === 'string' && typeof value['ankiNoteId'] === 'number' && (value['kind'] === 'basic' || value['kind'] === 'reversed' || value['kind'] === 'cloze')
    && typeof value['front'] === 'string' && typeof value['back'] === 'string' && Array.isArray(value['tags']) && Array.isArray(value['cards']) && Array.isArray(value['media']) && Array.isArray(value['warnings'])
    && value['cards'].every((c) => isRecord(c) && typeof c['ankiCardId'] === 'number' && typeof c['ordinal'] === 'number' && Array.isArray(c['deck']) && isRecord(c['legacy']));
}

const sourceIdOf = (note: MappedNote): string => {
  const guid = cleaned(note.guid);
  return guid.length > 0 && guid === note.guid ? `note:${guid.slice(0, 480)}` : `id:${note.ankiNoteId}`;
};

export function createAnkiImportEngine(deps: AnkiImportDeps): AnkiImportEngine {
  const { ctx } = deps;
  const { db } = ctx;
  const limits = { notes: ANKI_LIMITS.notes, cards: ANKI_LIMITS.cards, reviews: ANKI_LIMITS.reviews, mediaFiles: ANKI_LIMITS.mediaFiles, noteBytes: ANKI_LIMITS.noteBytes, ...deps.limits };
  const batchMax = Math.min(deps.batchMax ?? 500, 500);

  const metaRow = (runId: string): { meta: AnkiMeta; row: StagedRow } | undefined => {
    const row = db.prepare(`SELECT ${STAGED_COLUMNS} FROM import_staged_items WHERE run_id = ? AND ordinal = ?`).get(runId, META_ORDINAL) as StagedRow | undefined;
    if (row === undefined || row.body_text === null || row.source_id !== ANKI_META_SOURCE_ID) return undefined;
    try { return { meta: JSON.parse(row.body_text) as AnkiMeta, row }; } catch { return undefined; }
  };

  const bumpStats = (runId: string, delta: Partial<AnkiImportStats>): void => {
    const found = metaRow(runId);
    if (found === undefined) return;
    const stats = { ...emptyStats(), ...found.meta.stats };
    for (const key of Object.keys(delta) as Array<keyof AnkiImportStats>) stats[key] += delta[key] ?? 0;
    db.prepare('UPDATE import_staged_items SET body_text = ? WHERE run_id = ? AND ordinal = ?').run(JSON.stringify({ ...found.meta, stats }), runId, META_ORDINAL);
  };

  // ---- stage ----------------------------------------------------------------------------------------------------------------------------------------
  async function runWorker(args: { jobId: string; attempt: number; inputPath: string; outputDir: string; signal?: AbortSignal }): Promise<ApkgParseOutcome> {
    const result = await deps.workers.run(
      { jobId: args.jobId, kind: APKG_WORKER_KIND, attempt: args.attempt, timeoutMs: APKG_WORKER_TIMEOUT_MS, memoryLimitMb: APKG_WORKER_MEMORY_MB, payload: { inputPath: args.inputPath, outputDir: args.outputDir } },
      args.signal === undefined ? {} : { signal: args.signal },
    );
    const data = result.data as unknown as ApkgParseOutcome | undefined;
    if (data === undefined || (data.outcome !== 'ok' && data.outcome !== 'refused' && data.outcome !== 'failed')) return { outcome: 'failed', reason: 'parse-failed' };
    return data;
  }

  async function stage(args: { runId: string; outputDir: string; outcome: Extract<ApkgParseOutcome, { outcome: 'ok' }>; checkpoint?: () => void }): Promise<AnkiStaged> {
    const { runId, outputDir, outcome } = args;
    const digest = createHash('sha256').update(`savesphere.import-run/v1|${runId}|`);
    const now = ctx.now();

    // Media: stored as blobs at once (held by this run) so the commit never needs the work directory.
    const mediaRecords = JSON.parse(await readFile(path.join(outputDir, APKG_MEDIA_FILE), 'utf8')) as ApkgMediaRecord[];
    const media = new Map<number, StagedAttachment>();
    let mediaBytes = 0;
    for (const record of mediaRecords) {
      if (!isRecord(record) || typeof record.index !== 'number' || typeof record.file !== 'string' || !/^media\/\d{1,6}\.bin$/.test(record.file) || media.size >= limits.mediaFiles) continue;
      const put = await deps.blobs.put(createReadStream(path.join(outputDir, 'media', path.basename(record.file))));
      transaction(db, () => { recordBlob(db, { sha256: put.sha256, size: put.size, now }); addBlobRef(db, { sha256: put.sha256, ownerKind: IMPORT_STAGED_BLOB_OWNER, ownerId: runId, now }); });
      media.set(record.index, { name: clipChars(cleaned(record.name).replace(/[\\/]+/g, ' ').trim(), 255) || `media-${record.index}`, mediaType: cleaned(record.mediaType).toLowerCase() || 'application/octet-stream', role: 'attachment', size: put.size, sha256: put.sha256 });
      mediaBytes += put.size;
      args.checkpoint?.();
    }

    // The review log: one blob, streamed once more to count (a card with history is a card with a replayed state).
    let reviewsSha: string | null = null;
    const withHistory = new Set<string>();
    let reviewTotal = 0;
    const reviewsFile = path.join(outputDir, APKG_REVIEWS_FILE);
    const put = await deps.blobs.put(createReadStream(reviewsFile));
    transaction(db, () => { recordBlob(db, { sha256: put.sha256, size: put.size, now }); addBlobRef(db, { sha256: put.sha256, ownerKind: IMPORT_STAGED_BLOB_OWNER, ownerId: runId, now }); });
    reviewsSha = put.sha256;
    const reviewLines = createInterface({ input: createReadStream(reviewsFile, { encoding: 'utf8' }), crlfDelay: Infinity });
    try {
      for await (const line of reviewLines) {
        if (line.length === 0) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(line); } catch { throw new Error('staging-unreadable'); }
        if (!isRecord(parsed) || typeof parsed['cardId'] !== 'string' || typeof parsed['id'] !== 'string') throw new Error('staging-unreadable');
        withHistory.add(parsed['cardId']);
        reviewTotal += 1;
      }
    } finally { reviewLines.close(); }
    args.checkpoint?.();

    // The notes.
    const decks = new Map<string, number>();
    const meta: AnkiMeta = {
      v: 1, format: outcome.report.format, schema: outcome.report.schema, reviewsSha256: reviewsSha, decks: [],
      notes: { total: 0, basic: 0, reversed: 0, cloze: 0, other: 0 }, cards: { total: 0, basic: 0, reversed: 0, cloze: 0 }, media: { count: media.size, bytes: mediaBytes },
      reviews: { total: reviewTotal, cardsWithHistory: 0 }, legacy: { cardsSeen: 0, newCards: 0, learning: 0, review: 0, relearning: 0, suspended: 0, buried: 0 }, stats: emptyStats(),
    };
    const duplicates: string[] = [];
    const seen = new Set<string>();
    const warnings = new Map<string, { count: number; sourceIds: string[] }>();
    const warn = (code: string, sourceId?: string): void => {
      const entry = warnings.get(code) ?? { count: 0, sourceIds: [] };
      entry.count += 1;
      if (sourceId !== undefined && entry.sourceIds.length < 5 && !entry.sourceIds.includes(sourceId)) entry.sourceIds.push(sourceId.slice(0, 512));
      warnings.set(code, entry);
    };
    for (const w of outcome.report.warnings) if (isWarningCode(w.code)) { warnings.set(w.code, { count: w.count, sourceIds: w.examples.slice(0, 5) }); }

    let ordinal = META_ORDINAL;
    let bytes = mediaBytes;
    let batch: Array<{ row: Omit<StagedRow, 'ordinal'> & { ordinal: number } }> = [];
    const insertBatch = (): void => {
      if (batch.length === 0) return;
      const rows = batch;
      batch = [];
      transaction(db, () => {
        const insert = db.prepare(
          `INSERT INTO import_staged_items(run_id, ordinal, source_id, item_type, title, body_format, body_text, body_bytes, url, tags_json, collection_path_json, source_meta_json, attachments_json, content_hash)
           VALUES(?, ?, ?, 'note', ?, 'plain', ?, ?, NULL, ?, ?, NULL, ?, ?)`,
        );
        for (const { row } of rows) insert.run(runId, row.ordinal, row.source_id, row.title, row.body_text, row.body_bytes, row.tags_json, row.collection_path_json, row.attachments_json, row.content_hash);
      });
      args.checkpoint?.();
    };

    const lines = createInterface({ input: createReadStream(path.join(outputDir, APKG_NOTES_FILE), { encoding: 'utf8' }), crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (line.length === 0) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(line); } catch { throw new Error('staging-unreadable'); }
        if (!isMappedNote(parsed)) throw new Error('staging-unreadable');
        const note = parsed;
        const sourceId = sourceIdOf(note);
        if (seen.has(sourceId)) { duplicates.push(sourceId); continue; }
        seen.add(sourceId);

        // Media references: `media:N` becomes the link the other importers use; a reference with no staged file is made inert.
        const used = new Map<number, StagedAttachment>();
        const rewrite = (text: string): string => text.replace(MEDIA_REF, (_whole, n: string) => {
          const found = media.get(Number(n));
          if (found === undefined) return '](about:blank)';
          used.set(Number(n), found);
          return `](${importBlobHref(found.sha256)})`;
        });
        const front = rewrite(note.front);
        const back = rewrite(note.back);
        let attached = [...used.values()];
        if (attached.length > ATTACHMENTS_PER_ITEM_MAX) { attached = attached.slice(0, ATTACHMENTS_PER_ITEM_MAX); warn('too-many-attachments', sourceId); }

        const tags: string[] = [];
        for (const raw of note.tags) {
          const name = typeof raw === 'string' ? normalizeTagName(raw) : null;
          if (name === null || tags.includes(name)) continue;
          if (tags.length >= TAGS_PER_ITEM_MAX - 1) { warn('tags-clipped', sourceId); break; }
          tags.push(name);
        }

        const ords = new Set<number>();
        const cardList: StagedAnkiNote['cards'] = [];
        for (const card of [...note.cards].sort((a, b) => a.ordinal - b.ordinal)) {
          if (!Number.isInteger(card.ordinal) || card.ordinal < 0 || card.ordinal > 98 || ords.has(card.ordinal)) continue;
          ords.add(card.ordinal);
          const deck = cleanDeckPath(card.deck.map((s) => String(s)));
          cardList.push({ c: String(card.ankiCardId), o: card.ordinal, d: deck });
          const name = deck.join('::');
          decks.set(name, (decks.get(name) ?? 0) + 1);
          meta.legacy.cardsSeen += 1;
          const legacy = card.legacy as ApkgLegacyBlock;
          if (legacy.state === 'new') meta.legacy.newCards += 1; else if (legacy.state === 'learning') meta.legacy.learning += 1; else if (legacy.state === 'review') meta.legacy.review += 1; else meta.legacy.relearning += 1;
          if (legacy.suspended) meta.legacy.suspended += 1;
          if (legacy.buried) meta.legacy.buried += 1;
          if (withHistory.has(String(card.ankiCardId))) meta.reviews.cardsWithHistory += 1;
        }
        if (cardList.length === 0) continue;
        const other = note.warnings.includes('note-type-other');
        meta.notes.total += 1;
        if (other) meta.notes.other += 1; else meta.notes[note.kind] += 1;
        meta.cards.total += cardList.length;
        meta.cards[note.kind] += cardList.length;

        const staged: StagedAnkiNote = { v: 1, kind: note.kind, front, back, cards: cardList };
        const text = JSON.stringify(staged);
        const title = clipChars(cleaned(titleFromText(front)), 200) || 'Flashcard';
        const hash = createHash('sha256').update(JSON.stringify([note.kind, front, back, [...tags].sort(), cardList.map((c) => [c.o, c.d]), attached.map((a) => [a.name, a.mediaType, a.sha256])])).digest('hex');
        digest.update(`${ordinal + 1}:${sourceId}:${hash}|`);
        ordinal += 1;
        bytes += Buffer.byteLength(text, 'utf8');
        batch.push({
          row: {
            ordinal, source_id: sourceId, item_type: 'note', title, body_format: 'plain', body_text: text, body_bytes: Buffer.byteLength(text, 'utf8'), url: null, tags_json: JSON.stringify(tags),
            collection_path_json: JSON.stringify(cardList[0]!.d), source_meta_json: null, attachments_json: JSON.stringify(attached), content_hash: hash,
          },
        });
        if (batch.length >= STAGING_BATCH) insertBatch();
      }
      insertBatch();
    } finally { lines.close(); }
    if (duplicates.length > 0) { warnings.set('duplicate-source-id', { count: duplicates.length, sourceIds: duplicates.slice(0, 5) }); }

    meta.decks = [...decks.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, cards]) => ({ name, cards }));
    digest.update(`meta:${reviewsSha ?? ''}:${meta.reviews.total}:${meta.cards.total}`);
    // The meta row last, at ordinal 0: `state` skipped so the framework's own commit loop would never pick it up.
    transaction(db, () => {
      db.prepare(
        `INSERT INTO import_staged_items(run_id, ordinal, source_id, item_type, title, body_format, body_text, body_bytes, tags_json, collection_path_json, attachments_json, content_hash, state, detail)
         VALUES(?, ?, ?, 'note', 'Anki package', 'plain', ?, 0, '[]', '[]', '[]', ?, 'skipped', 'anki-meta')`,
      ).run(runId, META_ORDINAL, ANKI_META_SOURCE_ID, JSON.stringify(meta), createHash('sha256').update(JSON.stringify(meta.decks)).digest('hex'));
    });
    return {
      items: ordinal, attachments: media.size, bytes, digest: digest.digest('hex'), meta,
      warnings: warningList(new Map([...warnings].map(([code, value]) => [code, value]))) as SaveSphereImportWarning[],
    };
  }

  // ---- preview --------------------------------------------------------------------------------------------------------------------------------------
  function preview(row: RunRow): { anki: SaveSphereImportAnkiPreview; plan: { create: number; newVersion: number; unchanged: number } } {
    const found = metaRow(row.id);
    if (found === undefined) throw new SaveSphereError('invalid', 'The staged package is gone.');
    const { meta } = found;
    const counts = db.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN src.item_id IS NULL THEN 1 ELSE 0 END), 0) AS fresh,
              COALESCE(SUM(CASE WHEN src.item_id IS NOT NULL AND src.content_hash = st.content_hash THEN 1 ELSE 0 END), 0) AS unchanged
       FROM import_staged_items st LEFT JOIN import_sources src ON src.source_kind = ? AND src.source_id = st.source_id WHERE st.run_id = ? AND st.ordinal > ?`,
    ).get(row.source_kind, row.id, META_ORDINAL) as { total: number; fresh: number; unchanged: number };
    const fromLog = meta.reviews.cardsWithHistory;
    return {
      anki: {
        format: meta.format, schema: meta.schema, deckCount: meta.decks.length, decks: meta.decks.slice(0, DECKS_LISTED), notes: meta.notes, cards: meta.cards, media: meta.media, reviews: meta.reviews,
        fsrs: { fromLog: fromLog > 0, cardsFromLog: fromLog, cardsNew: Math.max(0, meta.cards.total - fromLog) }, legacy: meta.legacy,
      },
      plan: { create: counts.fresh, newVersion: counts.total - counts.fresh - counts.unchanged, unchanged: counts.unchanged },
    };
  }

  // ---- commit ---------------------------------------------------------------------------------------------------------------------------------------
  const stateRow = (runId: string): RunRow | undefined => getRun(db, runId);

  function ensureRunCollection(run: RunRow, label: string): string {
    if (run.collection_id !== null) return run.collection_id;
    return commit(ctx, () => {
      const fresh = getRun(db, run.id)!;
      if (fresh.collection_id !== null) return fresh.collection_id;
      const created = deps.collections.create({ name: runCollectionName(label, ctx.now()) }, SYSTEM_ACTOR);
      db.prepare('UPDATE import_runs SET collection_id = ?, updated_at = ? WHERE id = ?').run(created.id, iso(ctx.now()), run.id);
      return created.id;
    });
  }

  /** The deck collection of a path under the run collection (created and flagged on first use). Cached for the run. */
  function createDeckResolver(rootId: string, runId: string): (deckPath: readonly string[]) => string {
    const cache = new Map<string, string>();
    return (deckPath) => {
      let parent = rootId;
      const walked: string[] = [];
      for (const name of deckPath) {
        walked.push(name);
        const key = walked.join('\u0000');
        let id = cache.get(key);
        if (id === undefined) {
          const found = db.prepare('SELECT id FROM collections WHERE parent_id = ? AND name = ? AND trashed_at IS NULL ORDER BY sort LIMIT 1').get(parent, name) as { id: string } | undefined;
          if (found === undefined) { id = deps.collections.create({ name, parentId: parent }, SYSTEM_ACTOR).id; bumpStats(runId, { decks: 1 }); } else id = found.id;
          deps.cards.markDeck(id, SYSTEM_ACTOR);
          cache.set(key, id);
        }
        parent = id;
      }
      return parent;
    };
  }

  const bodyOf = (note: StagedAnkiNote): string => {
    const front = guardHeadings(note.front);
    const back = guardHeadings(note.back);
    if (note.kind === 'cloze') return back === '' ? `## Front\n\n${front}\n` : `## Front\n\n${front}\n\n## Back\n\n${back}\n`;
    return `## Front\n\n${front}\n\n## Back\n\n${back}\n`;
  };

  interface NoteOutcome { state: 'created' | 'versioned' | 'unchanged' | 'skipped' | 'failed'; itemId: string | null; detail: string | null; cardsCreated: number; cardsExisting: number; mediaAttached: number; warnings: string[] }

  const attach = (itemId: string, a: StagedAttachment): boolean => {
    try {
      deps.attachments.addStoredBlob(itemId, { sha256: a.sha256, size: a.size, created: false, name: a.name, mediaType: a.mediaType, role: 'attachment' }, SYSTEM_ACTOR);
      return true;
    } catch (error) {
      if (error instanceof SaveSphereError && (error.code === 'limit-exceeded' || error.code === 'exists')) return false;
      throw error;
    }
  };

  function writeNote(row: StagedRow, run: RunRow, deckOf: (path: readonly string[]) => string): NoteOutcome {
    const note = JSON.parse(row.body_text ?? '{}') as StagedAnkiNote;
    const tags = JSON.parse(row.tags_json) as string[];
    const attachments = JSON.parse(row.attachments_json) as StagedAttachment[];
    const ordinals = note.cards.map((c) => c.o);
    const keyBase = `${ANKI_IMPORT_KIND}:${row.source_id}`;
    const known = db.prepare('SELECT item_id, content_hash FROM import_sources WHERE source_kind = ? AND source_id = ?').get(run.source_kind, row.source_id) as { item_id: string; content_hash: string } | undefined;
    const sourceTag = sourceTagOf(run.source_kind);
    const stamp = iso(ctx.now());
    if (known === undefined) {
      const deckId = deckOf(note.cards[0]!.d);
      const { itemId } = deps.cards.importCardItem({ deckId, title: row.title, kind: note.kind, body: bodyOf(note), tags: [...tags, sourceTag], ordinals, keyBase }, SYSTEM_ACTOR);
      let mediaAttached = 0;
      for (const a of attachments) if (attach(itemId, a)) mediaAttached += 1;
      db.prepare('INSERT INTO import_sources(source_kind, source_id, item_id, content_hash, run_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_kind, source_id) DO UPDATE SET item_id = excluded.item_id, content_hash = excluded.content_hash, run_id = excluded.run_id, updated_at = excluded.updated_at')
        .run(run.source_kind, row.source_id, itemId, row.content_hash, run.id, stamp, stamp);
      return { state: 'created', itemId, detail: null, cardsCreated: ordinals.length, cardsExisting: 0, mediaAttached, warnings: [] };
    }
    const item = deps.items.get(known.item_id);
    if (item === undefined || item.trashedAt !== null) return { state: 'skipped', itemId: known.item_id, detail: 'item-in-trash', cardsCreated: 0, cardsExisting: 0, mediaAttached: 0, warnings: ['item-in-trash'] };
    if (known.content_hash === row.content_hash) return { state: 'unchanged', itemId: known.item_id, detail: null, cardsCreated: 0, cardsExisting: ordinals.length, mediaAttached: 0, warnings: [] };
    // A changed note keeps its text and its history and only gains what is new: tags, cards and media.
    let changed = false;
    const have = new Set(item.tags);
    for (const tag of [...tags, sourceTag]) if (!have.has(tag) && deps.tags.addToItem(known.item_id, tag, SYSTEM_ACTOR).added) changed = true;
    const added = deps.cards.addImportedCards(known.item_id, note.kind, keyBase, ordinals, SYSTEM_ACTOR);
    if (added > 0) changed = true;
    let mediaAttached = 0;
    for (const a of attachments) {
      const held = db.prepare('SELECT 1 AS x FROM attachments WHERE item_id = ? AND blob_sha256 = ? AND trashed_at IS NULL').get(known.item_id, a.sha256);
      if (held === undefined && attach(known.item_id, a)) { mediaAttached += 1; changed = true; }
    }
    if (changed) db.prepare('UPDATE import_sources SET content_hash = ?, run_id = ?, updated_at = ? WHERE source_kind = ? AND source_id = ?').run(row.content_hash, run.id, stamp, run.source_kind, row.source_id);
    return { state: changed ? 'versioned' : 'unchanged', itemId: known.item_id, detail: null, cardsCreated: added, cardsExisting: ordinals.length - added, mediaAttached, warnings: [] };
  }

  /** The limits of the reader, checked again against what is staged before anything is written. */
  function overLimit(runId: string, meta: AnkiMeta): boolean {
    const count = (db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(body_bytes), 0) AS biggest FROM import_staged_items WHERE run_id = ? AND ordinal > ?').get(runId, META_ORDINAL) as { n: number; biggest: number });
    return count.n > limits.notes || meta.cards.total > limits.cards || meta.reviews.total > limits.reviews || meta.media.count > limits.mediaFiles || count.biggest > limits.noteBytes * 4;
  }

  async function notesPhase(runId: string, label: string, signal: AbortSignal | undefined): Promise<'done' | 'stopped'> {
    let current = stateRow(runId);
    if (current === undefined || current.state !== 'committing') return 'stopped';
    const rootId = ensureRunCollection(current, label);
    const deckOf = createDeckResolver(rootId, runId);
    let batchNo = 0;
    for (;;) {
      if (signal?.aborted === true) throw new Error('The commit was interrupted.');
      current = stateRow(runId);
      if (current === undefined || current.state !== 'committing') return 'stopped';
      await deps.hooks?.beforeBatch?.(runId, batchNo);
      current = stateRow(runId);
      if (current === undefined || current.state !== 'committing') return 'stopped';
      const rows = db.prepare(`SELECT ${STAGED_COLUMNS} FROM import_staged_items WHERE run_id = ? AND ordinal > ? AND state = 'pending' ORDER BY ordinal LIMIT ?`).all(runId, Math.max(current.commit_cursor, META_ORDINAL), batchMax) as unknown as StagedRow[];
      if (rows.length === 0) return 'done';
      const writing = stateRow(runId);
      if (writing === undefined || writing.state !== 'committing') return 'stopped';
      const touched: string[] = [];
      commit(ctx, () => {
        const totals = { created: 0, versioned: 0, unchanged: 0, skipped: 0, failed: 0 };
        const stats: Partial<AnkiImportStats> = { cardsCreated: 0, cardsExisting: 0, mediaAttached: 0 };
        const warnings = new Map<string, { count: number; sourceIds: string[] }>();
        for (const row of rows) {
          db.exec('SAVEPOINT anki_note');
          let outcome: NoteOutcome;
          try {
            outcome = writeNote(row, writing, deckOf);
            db.exec('RELEASE anki_note');
          } catch {
            db.exec('ROLLBACK TO anki_note');
            db.exec('RELEASE anki_note');
            outcome = { state: 'failed', itemId: null, detail: 'item-failed', cardsCreated: 0, cardsExisting: 0, mediaAttached: 0, warnings: ['item-failed'] };
          }
          if (outcome.itemId !== null) touched.push(outcome.itemId);
          db.prepare('UPDATE import_staged_items SET state = ?, item_id = ?, detail = ? WHERE run_id = ? AND ordinal = ?').run(outcome.state, outcome.itemId, outcome.detail, runId, row.ordinal);
          totals[outcome.state] += 1;
          stats.cardsCreated = (stats.cardsCreated ?? 0) + outcome.cardsCreated;
          stats.cardsExisting = (stats.cardsExisting ?? 0) + outcome.cardsExisting;
          stats.mediaAttached = (stats.mediaAttached ?? 0) + outcome.mediaAttached;
          for (const code of outcome.warnings) {
            const entry = warnings.get(code) ?? { count: 0, sourceIds: [] };
            entry.count += 1;
            if (entry.sourceIds.length < 5) entry.sourceIds.push(row.source_id);
            warnings.set(code, entry);
          }
        }
        const merged = new Map<string, { count: number; sourceIds: string[] }>();
        for (const w of JSON.parse(writing.warnings_json) as Array<{ code: string; count: number; sourceIds: string[] }>) merged.set(w.code, { count: w.count, sourceIds: w.sourceIds });
        for (const [code, entry] of warnings) {
          const had = merged.get(code);
          merged.set(code, { count: (had?.count ?? 0) + entry.count, sourceIds: [...(had?.sourceIds ?? []), ...entry.sourceIds].slice(0, 5) });
        }
        const list = [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, 50).map(([code, v]) => ({ code, count: v.count, sourceIds: v.sourceIds }));
        bumpStats(runId, stats);
        db.prepare(
          `UPDATE import_runs SET commit_cursor = ?, created_items = created_items + ?, versioned_items = versioned_items + ?, unchanged_items = unchanged_items + ?, skipped_items = skipped_items + ?,
             failed_items = failed_items + ?, warnings_json = ?, updated_at = ? WHERE id = ?`,
        ).run(rows[rows.length - 1]!.ordinal, totals.created, totals.versioned, totals.unchanged, totals.skipped, totals.failed, JSON.stringify(list), iso(ctx.now()), runId);
      });
      deps.docs.flushEvents();
      for (const id of new Set(touched)) deps.docs.evict(id);
      batchNo += 1;
      await deps.hooks?.afterBatch?.(runId, batchNo);
    }
  }

  /** Anki card id -> (item, ordinal) of every note the run wrote or already held. A trashed or failed note has no live history to import into. */
  function cardMap(runId: string): Map<string, { itemId: string; ordinal: number }> {
    const map = new Map<string, { itemId: string; ordinal: number }>();
    let after = META_ORDINAL;
    for (;;) {
      const rows = db.prepare("SELECT ordinal, item_id, body_text FROM import_staged_items WHERE run_id = ? AND ordinal > ? AND state IN ('created', 'versioned', 'unchanged') AND item_id IS NOT NULL ORDER BY ordinal LIMIT 500").all(runId, after) as unknown as Array<{ ordinal: number; item_id: string; body_text: string }>;
      if (rows.length === 0) return map;
      for (const row of rows) {
        after = row.ordinal;
        try { for (const card of (JSON.parse(row.body_text) as StagedAnkiNote).cards) map.set(card.c, { itemId: row.item_id, ordinal: card.o }); } catch { /* an unreadable row has no cards */ }
      }
    }
  }

  async function reviewsPhase(runId: string, meta: AnkiMeta, signal: AbortSignal | undefined): Promise<'done' | 'stopped'> {
    if (meta.reviewsSha256 === null || meta.reviews.total === 0) return 'done';
    const map = cardMap(runId);
    const touched = new Map<string, { itemId: string; ordinal: number }>();
    const stream = await deps.blobs.open(meta.reviewsSha256);
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let pending: ImportedReviewInput[] = [];
    const flush = (): void => {
      if (pending.length === 0) return;
      const entries = pending;
      pending = [];
      commit(ctx, () => {
        const result = deps.cards.importReviews(entries, SYSTEM_ACTOR);
        bumpStats(runId, { reviewsAppended: result.appended, reviewsDuplicate: result.duplicates + result.skipped });
      });
    };
    try {
      for await (const line of lines) {
        if (signal?.aborted === true) throw new Error('The commit was interrupted.');
        if (line.length === 0) continue;
        const entry = JSON.parse(line) as { id: string; cardId: string; rating: 1 | 2 | 3 | 4; at: string; durationMs: number; stateBefore: CardState };
        const card = map.get(entry.cardId);
        if (card === undefined) continue;
        pending.push({ id: entry.id, itemId: card.itemId, ordinal: card.ordinal, rating: entry.rating, at: entry.at, durationMs: entry.durationMs, stateBefore: entry.stateBefore });
        touched.set(`${card.itemId}:${card.ordinal}`, card);
        if (pending.length >= REVIEW_BATCH) {
          flush();
          if (stateRow(runId)?.state !== 'committing') return 'stopped';
        }
      }
      flush();
    } finally { lines.close(); stream.destroy(); }
    // Phase 3: the deterministic replay of every card that has history. A card with none is not touched, so it stays new.
    const cards = [...touched.values()];
    for (let start = 0; start < cards.length; start += RECOMPUTE_BATCH) {
      if (signal?.aborted === true) throw new Error('The commit was interrupted.');
      if (stateRow(runId)?.state !== 'committing') return 'stopped';
      commit(ctx, () => {
        let replayed = 0;
        for (const card of cards.slice(start, start + RECOMPUTE_BATCH)) if (deps.cards.recomputeCard(card.itemId, card.ordinal, SYSTEM_ACTOR)) replayed += 1;
        bumpStats(runId, { cardsReplayed: replayed });
      });
    }
    return 'done';
  }

  async function commitRun(runId: string, label: string, signal: AbortSignal | undefined): Promise<'done' | 'stopped'> {
    const found = metaRow(runId);
    if (found === undefined) throw new Error('The staged package is gone.');
    if (overLimit(runId, found.meta)) throw new Error('The staged package is over the import limits.');
    const notes = await notesPhase(runId, label, signal);
    if (notes === 'stopped') return 'stopped';
    return reviewsPhase(runId, found.meta, signal);
  }

  return {
    runWorker, stage, preview, commit: commitRun,
    reportBlock: (row) => {
      const found = metaRow(row.id);
      return found === undefined ? undefined : { ...emptyStats(), ...found.meta.stats };
    },
  };
}
