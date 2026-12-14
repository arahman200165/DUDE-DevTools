import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ANKI_LIMITS, ApkgRefused, ReportBuilder, mapNote, mapNoteTypes, mapRevlog } from '@dude-devtools/savesphere-srs/anki';
import type { AnkiCardRow, AnkiLimits, AnkiRevlogRow, ApkgReport, ApkgRefusedReason, MappedNote, MediaRef } from '@dude-devtools/savesphere-srs/anki';
import { createScheduler } from '@dude-devtools/savesphere-srs';
import { PermanentJobError } from '../../../queue/job-error.js';
import type { WorkerJobImplementation } from '../../../workers/job-worker-host.js';
import { mediaTypeOfName } from './apkg-media-name.js';
import { readApkg } from './apkg-reader.js';
import type { ApkgRead } from './apkg-reader.js';

/**
 * The parse worker of the Anki import (32-SS5, Milestone 1019, PD-250): the worker kind `srs.apkg-import`, registered in `workers/worker-job-handlers.ts` next to `import.parse-worker`. Like it, it is NOT a queue kind: the
 * Hub (Milestone 1019, the import run) copies the uploaded package to an input file in a private work directory and hands it to this implementation through the worker pool, so the code that reads a hostile package runs in a
 * child process with an allowlisted environment, a heap ceiling (`--max-old-space-size`) and a wall-clock kill, never in the Hub. The default memory limit is `APKG_WORKER_MEMORY_MB`.
 *
 * It stages and parses (`readApkg`), maps the rows through the portable layer (`@dude-devtools/savesphere-srs/anki`: note types, notes, review log) and writes the result under `outputDir`, the staging directory:
 * `notes.jsonl` (one `MappedNote` per line, in note id order), `reviews.jsonl` (one review log entry per line, `cardId` is the Anki card id as a string; the entry ids are deterministic so a re-import never duplicates),
 * `media.json` (the referenced media: index, display name, media type, size and the staged file) and `media/<n>.bin` (those files only; an unreferenced file is deleted). Nothing is written anywhere else, nothing is written
 * to `savesphere.db`, and nothing is committed: the preview, the commit and the report are the Hub's. A refusal is RETURNED as a value with its closed reason (a throw is retryable and a retried bomb is still a bomb);
 * on any refusal the staging directory is emptied. The answer is small and holds nothing from the package but counts and ids (the report examples are ids, never field content).
 */
export const APKG_WORKER_KIND = 'srs.apkg-import';
/** The heap ceiling the Hub gives this worker (the corpus passes under 256 MB; the import of a 50,000-note collection needs the headroom above that). */
export const APKG_WORKER_MEMORY_MB = 768;
/** The wall clock the Hub gives this worker: the reader's own 120 s plus mapping and writing. */
export const APKG_WORKER_TIMEOUT_MS = 10 * 60_000;
export const APKG_NOTES_FILE = 'notes.jsonl';
export const APKG_REVIEWS_FILE = 'reviews.jsonl';
export const APKG_MEDIA_FILE = 'media.json';

export interface ApkgParsePayload {
  inputPath: string;
  /** The staging directory (it exists). Everything this writes is inside it. */
  outputDir: string;
  /** Limits may only be lowered (specs); the Hub passes none. */
  limits?: Partial<AnkiLimits>;
}

export interface ApkgMediaRecord { index: number; name: string; mediaType: string; size: number; file: string }

export type ApkgParseOutcome =
  | { outcome: 'ok'; report: ApkgReport; stagedBytes: number; peakStagedBytes: number }
  | { outcome: 'refused'; reason: ApkgRefusedReason; offerLegacyExport: boolean; peakStagedBytes: number | null }
  | { outcome: 'failed'; reason: 'parse-failed' };

const LEGACY_REPORT_CARDS = 100;
const REVIEW_BATCH_CARDS = 2_000;
const FLUSH_CHARS = 1 << 20;

function parsePayload(payload: unknown): ApkgParsePayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The Anki import payload must be an object.');
  const p = payload as Record<string, unknown>;
  if (typeof p['inputPath'] !== 'string' || typeof p['outputDir'] !== 'string') throw new PermanentJobError('The Anki import payload is incomplete.');
  const limits: Partial<AnkiLimits> = {};
  if (typeof p['limits'] === 'object' && p['limits'] !== null && !Array.isArray(p['limits'])) {
    for (const key of Object.keys(ANKI_LIMITS) as (keyof AnkiLimits)[]) {
      const value = (p['limits'] as Record<string, unknown>)[key];
      if (typeof value === 'number') limits[key] = value;
    }
  }
  return { inputPath: p['inputPath'], outputDir: p['outputDir'], limits };
}

/** Empties the staging directory (it stays). */
function emptyDirectory(dir: string): void {
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) rmSync(path.join(dir, name), { recursive: true, force: true });
}

/** The core of the worker, callable in-process (specs, and the Hub when no pool is configured). */
export async function runApkgParse(request: ApkgParsePayload, options: { now?: () => number } = {}): Promise<ApkgParseOutcome> {
  const { outputDir } = request;
  mkdirSync(outputDir, { recursive: true });
  const wallMs = request.limits?.wallMs ?? ANKI_LIMITS.wallMs;
  let read: ApkgRead;
  try {
    read = await readApkg(request.inputPath, outputDir, { signal: AbortSignal.timeout(wallMs), ...(options.now === undefined ? {} : { now: options.now }), ...(request.limits === undefined ? {} : { limits: request.limits }) });
  } catch (error) {
    emptyDirectory(outputDir);
    if (error instanceof ApkgRefused) return { outcome: 'refused', reason: error.reason, offerLegacyExport: error.offerLegacyExport, peakStagedBytes: Number.isFinite((error as { peakStagedBytes?: number }).peakStagedBytes) ? (error as { peakStagedBytes?: number }).peakStagedBytes ?? null : null };
    return { outcome: 'failed', reason: 'parse-failed' };
  }
  try {
    return { outcome: 'ok', ...mapAndWrite(read, outputDir) };
  } catch (error) {
    emptyDirectory(outputDir);
    if (error instanceof ApkgRefused) return { outcome: 'refused', reason: error.reason, offerLegacyExport: error.offerLegacyExport, peakStagedBytes: read.peakStagedBytes };
    return { outcome: 'failed', reason: 'parse-failed' };
  }
}

function mapAndWrite(read: ApkgRead, outputDir: string): { report: ApkgReport; stagedBytes: number; peakStagedBytes: number } {
  const report: ReportBuilder = read.report;
  const mappings = mapNoteTypes(read.models);

  // The media a field can name, by the name the package listed.
  const mediaMap = new Map<string, MediaRef>();
  for (const m of read.media.values()) mediaMap.set(m.listedName, { index: m.index, name: m.name });

  const cardsByNote = new Map<number, AnkiCardRow[]>();
  for (const card of read.cards) {
    let list = cardsByNote.get(card.nid);
    if (list === undefined) cardsByNote.set(card.nid, (list = []));
    list.push(card);
  }
  read.cards = [];
  const skipped = new Set(read.skippedNoteIds);

  // Notes: mapped one at a time and written as they are mapped.
  const notesFile = path.join(outputDir, APKG_NOTES_FILE);
  writeFileSync(notesFile, '');
  let batch = '';
  let noteCount = 0;
  let cardCount = 0;
  const cardRefs = new Map<number, string>();
  const usedMedia = new Set<number>();
  const decksUsed = new Set<string>();
  const typesUsed = new Set<string>();
  const legacy: ApkgReport['legacy'] = [];
  for (const note of read.notes) {
    const cards = cardsByNote.get(note.id) ?? [];
    cardsByNote.delete(note.id);
    const result = mapNote({ note, mapping: mappings.get(note.mid), cards, decks: read.decks, collectionCreated: read.collectionCreated, mediaMap });
    if (!result.ok) { report.add(result.warning, note.id); continue; }
    const mapped: MappedNote = result.note;
    for (const warning of mapped.warnings) report.add(warning, note.id);
    noteCount += 1;
    typesUsed.add(mapped.noteTypeName);
    for (const m of mapped.media) usedMedia.add(m);
    for (const card of mapped.cards) {
      cardCount += 1;
      cardRefs.set(card.ankiCardId, String(card.ankiCardId));
      decksUsed.add(card.deck.join('::'));
      if (legacy.length < LEGACY_REPORT_CARDS) legacy.push({ cardId: String(card.ankiCardId), legacy: card.legacy });
    }
    batch += `${JSON.stringify(mapped)}\n`;
    if (batch.length > FLUSH_CHARS) { appendFileSync(notesFile, batch); batch = ''; }
  }
  if (batch !== '') appendFileSync(notesFile, batch);
  read.notes = [];
  // A card whose note is not in the package is an orphan; a card of a note that was too large is not (the note was already reported).
  for (const [nid, cards] of cardsByNote) {
    if (skipped.has(nid)) continue;
    for (const card of cards) report.add('orphan-card', card.id);
  }

  // Media: only a file a note uses is kept.
  const mediaRecords: ApkgMediaRecord[] = [];
  for (const m of read.media.values()) {
    if (!usedMedia.has(m.index)) { rmSync(m.file, { force: true }); report.add('media-unreferenced', m.index); continue; }
    mediaRecords.push({ index: m.index, name: m.name, mediaType: mediaTypeOfName(m.name), size: statSync(m.file).size, file: path.posix.join('media', `${m.index}.bin`) });
  }
  writeFileSync(path.join(outputDir, APKG_MEDIA_FILE), JSON.stringify(mediaRecords));

  const reviewCount = writeReviews(read, cardRefs, report, path.join(outputDir, APKG_REVIEWS_FILE));

  const apkgReport: ApkgReport = {
    format: read.format,
    schema: read.schema,
    counts: { notes: noteCount, cards: cardCount, reviews: reviewCount, media: mediaRecords.length, decks: decksUsed.size, noteTypes: typesUsed.size },
    warnings: report.warnings(),
    legacy,
  };
  return { report: apkgReport, stagedBytes: read.stagedBytes, peakStagedBytes: read.peakStagedBytes };
}

/**
 * Maps the revlog card by card in batches (so the whole mapped log is never in memory at once) and appends the entries to `reviews.jsonl`. Rows for a card that is not imported are `revlog-orphan`; a manual or
 * reschedule row is `revlog-manual-skipped`. The file order is per batch; a consumer sorts by (`at`, `id`) or merges by id, as the review log does.
 */
function writeReviews(read: ApkgRead, cardRefs: ReadonlyMap<number, string>, report: ReportBuilder, file: string): number {
  writeFileSync(file, '');
  const scheduler = createScheduler();
  const byCard = new Map<number, AnkiRevlogRow[]>();
  const orphans: AnkiRevlogRow[] = [];
  for (const row of read.revlog) {
    if (!cardRefs.has(row.cid)) { orphans.push(row); continue; }
    let list = byCard.get(row.cid);
    if (list === undefined) byCard.set(row.cid, (list = []));
    list.push(row);
  }
  read.revlog = [];
  if (orphans.length > 0) mapRevlog(orphans, cardRefs, { report, scheduler });

  let total = 0;
  let batch = '';
  let rows: AnkiRevlogRow[] = [];
  let cards = 0;
  const flush = (): void => {
    if (rows.length === 0) return;
    for (const entry of mapRevlog(rows, cardRefs, { report, scheduler })) {
      batch += `${JSON.stringify(entry)}\n`;
      total += 1;
      if (batch.length > FLUSH_CHARS) { appendFileSync(file, batch); batch = ''; }
    }
    rows = [];
    cards = 0;
  };
  for (const list of byCard.values()) {
    for (const row of list) rows.push(row);
    if (++cards >= REVIEW_BATCH_CARDS) flush();
  }
  flush();
  if (batch !== '') appendFileSync(file, batch);
  return total;
}

/** The worker implementation: `{ inputPath, outputDir }` in, the closed outcome out. */
export const apkgImportWorker: WorkerJobImplementation = async ({ payload }) => {
  const outcome = await runApkgParse(parsePayload(payload));
  return { summary: outcome.outcome === 'ok' ? 'The Anki package was parsed.' : 'The Anki package was not parsed.', data: { ...outcome } as unknown as Record<string, unknown> };
};
