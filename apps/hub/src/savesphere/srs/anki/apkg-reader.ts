import { createHash } from 'node:crypto';
import { createReadStream, renameSync, rmSync, statSync } from 'node:fs';
import {
  ANKI_LIMITS, ApkgRefused, PACKAGE_VERSION, ReportBuilder, decideSchema, decidePackageVersion, decodeMediaEntries, decodeNotetypeKind, decodePackageMetadata, decodeTemplateConfig,
} from '@dude-devtools/savesphere-srs/anki';
import type { AnkiCardRow, AnkiLimits, AnkiModelRow, AnkiNoteRow, AnkiRevlogRow } from '@dude-devtools/savesphere-srs/anki';
import { ArchiveRefusedError, openImportArchive } from '../../import/import-archive.js';
import type { ArchiveRefusal } from '../../import/import-archive.js';
import { safeMediaName } from './apkg-media-name.js';
import { openCollection, patchUnicase, sqliteHeaderOk } from './apkg-sqlite.js';
import type { OpenedCollection } from './apkg-sqlite.js';
import { Stage, zstdDecodeBounded } from './apkg-stage.js';
import { precheckApkgZip } from './apkg-zip.js';

/**
 * The `.apkg` / `.colpkg` reader (32-SS5, Milestone 1019, PD-250 and its Milestone 1005 amendment; ported from the spike `docs/delivery/spikes/ss5/graph-anki/anki/parser.mjs`, which refused all 68 hostile cases). It
 * runs in the parse worker (`apkg-worker.ts`: memory cap and wall-clock kill), never in the Hub process, and reads a hostile package into PLAIN ROW OBJECTS for the portable mapping layer
 * (`@dude-devtools/savesphere-srs/anki`). It never executes an Anki template, script or style and never renders HTML.
 *
 * Order of defence: the file size (200 MB compressed); the central-directory pre-check (`apkg-zip.ts`) before any read; a stream extraction of the KNOWN entries only (`collection.anki21b`, `.anki21`, `.anki2`, `meta`, `media`
 * and the numeric media entries) into the staging directory with running byte counters (a lying header is stopped by what it produces); zstd (Node's built-in `zlib`) with a window ceiling, an output cap and a ratio guard;
 * the media list and media file checks; the read-only authorized SQLite open (`apkg-sqlite.ts`); row caps. Every refusal is a closed `ApkgRefused` reason. Nothing is written outside the staging directory, and nothing is
 * written to `savesphere.db` here.
 *
 * Warnings the portable layer cannot see are emitted here into the returned `ReportBuilder`: `unknown-entry`, `media-renamed`, `media-bad-hash`, `media-missing`, `media-unreferenced` (a media file with no usable list entry),
 * `media-map-key-ignored` (a list key that is not a file number, or a value that is not a usable name) and `field-too-large` (a note whose fields, tags or guid are over the limit, never read into memory).
 */
const MiB = 1024 * 1024;
const RATIO_FLOOR_BYTES = 8 * MiB;
const CENTRAL_DIRECTORY_BYTES = 16 * MiB;
const NOTETYPES_MAX = 2_000;
const DECKS_MAX = 20_000;
const FIELD_ROWS_MAX = 200_000;
const TEMPLATE_CONFIG_BYTES = 1 * MiB;
const TAGS_BYTES = 64 * 1024;
const GUID_BYTES = 512;
const ROW_CHECK_EVERY = 1_000;
const FIELD_SEPARATOR = '\x1f';
const DB_NAMES: ReadonlySet<string> = new Set(['collection.anki2', 'collection.anki21', 'collection.anki21b']);
const MEDIA_ENTRY = /^\d{1,6}$/;
const MODEL_ID = /^\d{1,20}$/;

export interface ApkgReadOptions {
  /** Aborts the read; a `TimeoutError` reason is `timeout`, anything else `aborted`. */
  signal?: AbortSignal;
  /** The clock of the wall-clock limit (default `Date.now`). */
  now?: () => number;
  /** Limits may only be LOWERED: a value above the shipped limit is ignored. */
  limits?: Partial<AnkiLimits>;
}

export interface ApkgMediaFile {
  /** The staged attachment number (`media:N`) and the zip entry number. */
  index: number;
  /** The cleaned display name. */
  name: string;
  /** The name as the package's list gave it (what a field's `src` or `[sound:]` says). */
  listedName: string;
  /** The staged file, inside the staging directory. */
  file: string;
  size: number;
}

export interface ApkgRead {
  format: 'legacy-1' | 'legacy-2' | 'latest';
  /** `col.ver`. */
  schema: number;
  /** `col.crt` in seconds. */
  collectionCreated: number;
  notes: AnkiNoteRow[];
  /** Notes that were too large to read (their cards are not orphans). */
  skippedNoteIds: number[];
  models: AnkiModelRow[];
  decks: Map<number, string>;
  cards: AnkiCardRow[];
  revlog: AnkiRevlogRow[];
  media: Map<number, ApkgMediaFile>;
  report: ReportBuilder;
  stagedBytes: number;
  peakStagedBytes: number;
}

const ZIP_REASON: Readonly<Record<ArchiveRefusal, ConstructorParameters<typeof ApkgRefused>[0]>> = {
  'too-large': 'too-large', 'entry-too-large': 'entry-too-large', 'too-many-entries': 'too-many-entries', 'too-deep': 'too-deep', 'unsafe-path': 'unsafe-path', 'duplicate-path': 'duplicate-path', ratio: 'ratio', malformed: 'malformed-zip', unsupported: 'zip-unsupported',
};

/** The caller's limits, never above the shipped ones. */
function effectiveLimits(given: Partial<AnkiLimits> | undefined): AnkiLimits {
  const out: AnkiLimits = { ...ANKI_LIMITS };
  for (const key of Object.keys(ANKI_LIMITS) as (keyof AnkiLimits)[]) {
    const value = given?.[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= ANKI_LIMITS[key]) out[key] = value;
  }
  return out;
}

const asRefusal = (error: unknown): unknown => (error instanceof ArchiveRefusedError ? new ApkgRefused(ZIP_REASON[error.reason] ?? 'malformed-zip') : error);

function sqliteFailure(error: unknown): ApkgRefused {
  if (error instanceof ApkgRefused) return error;
  return new ApkgRefused(/no such (table|column)/i.test(String((error as { message?: unknown } | null)?.message ?? '')) ? 'sqlite-not-anki' : 'sqlite-malformed');
}

export async function readApkg(filePath: string, stagingDir: string, options: ApkgReadOptions = {}): Promise<ApkgRead> {
  const limits = effectiveLimits(options.limits);
  const clock = options.now ?? Date.now;
  const deadline = clock() + limits.wallMs;
  const { signal } = options;
  const stop = (): void => {
    if (signal?.aborted === true) throw new ApkgRefused((signal.reason as { name?: string } | undefined)?.name === 'TimeoutError' ? 'timeout' : 'aborted');
    if (clock() > deadline) throw new ApkgRefused('timeout');
  };

  let size: number;
  try { size = statSync(filePath).size; } catch { throw new ApkgRefused('malformed-zip'); }
  if (size > limits.compressedBytes) throw new ApkgRefused('too-large-compressed');
  stop();

  const stage = new Stage(stagingDir, { expandedBytes: limits.expandedBytes, compressionRatio: limits.compressionRatio, ratioFloorBytes: RATIO_FLOOR_BYTES }, stop);
  const report = new ReportBuilder();
  try {
    precheckApkgZip(filePath, {
      zipEntries: limits.zipEntries, expandedBytes: limits.expandedBytes, compressionRatio: limits.compressionRatio, ratioFloorBytes: RATIO_FLOOR_BYTES, centralDirectoryBytes: CENTRAL_DIRECTORY_BYTES, maxPathDepth: 4, maxPathLength: 256, mediaFiles: limits.mediaFiles,
    });
    let archive;
    try {
      archive = await openImportArchive(createReadStream(filePath), {
        limits: { maxTotalBytes: limits.expandedBytes, maxEntryBytes: limits.expandedBytes, maxEntries: limits.zipEntries, maxRatio: limits.compressionRatio, ratioFloorBytes: RATIO_FLOOR_BYTES, maxPathDepth: 4, maxPathLength: 256 },
      });
    } catch (error) { throw asRefusal(error); }
    if (archive.kind !== 'zip') throw new ApkgRefused('malformed-zip');

    let metaVersion: number | null = null;
    let mediaMapRaw: Buffer | null = null;
    const dbs = new Set<string>();
    const mediaFiles = new Set<number>();
    try {
      for await (const entry of archive.entries()) {
        stop();
        const name = entry.path;
        if (name === 'meta') {
          let bytes: Buffer;
          try { bytes = await entry.bytes(4096); } catch (error) { if (error instanceof ArchiveRefusedError && error.reason === 'entry-too-large') throw new ApkgRefused('meta-invalid'); throw error; }
          metaVersion = decodePackageMetadata(bytes);
        } else if (name === 'media') {
          try { mediaMapRaw = await entry.bytes(limits.jsonBytes); } catch (error) { if (error instanceof ArchiveRefusedError && error.reason === 'entry-too-large') throw new ApkgRefused('media-map-invalid'); throw error; }
          stage.take(mediaMapRaw.length);
        } else if (DB_NAMES.has(name)) {
          if (name === 'collection.anki21b') {
            await stage.writeZstd('db/collection.anki21b', entry.body(), limits.expandedBytes);
            if (sqliteHeaderOk(stage.at('db/collection.anki21b'), limits.expandedBytes)) patchUnicase(stage.at('db/collection.anki21b'));
          } else await stage.write(`db/${name}`, entry.body(), limits.expandedBytes);
          dbs.add(name);
        } else if (MEDIA_ENTRY.test(name)) {
          const index = Number(name);
          if (mediaFiles.has(index)) throw new ApkgRefused('duplicate-path');
          if (mediaFiles.size >= limits.mediaFiles) throw new ApkgRefused('too-many-media');
          // A media file is at most `mediaFileBytes` after any decompression; its zstd form may add a few bytes of framing.
          await stage.write(`media/${index}.raw`, entry.body(), limits.mediaFileBytes + MiB);
          mediaFiles.add(index);
        } else report.add('unknown-entry');
      }
    } catch (error) { throw asRefusal(error); }

    // Which collection, which media format.
    let version = metaVersion;
    if (version === null || version === PACKAGE_VERSION.UNKNOWN) {
      version = dbs.has('collection.anki21') ? PACKAGE_VERSION.LEGACY_2 : dbs.has('collection.anki2') ? PACKAGE_VERSION.LEGACY_1 : dbs.has('collection.anki21b') ? PACKAGE_VERSION.LATEST : 0;
    }
    const decision = decidePackageVersion(version);
    if (!decision.ok) throw new ApkgRefused(decision.reason);
    const dbName = ({ 1: 'collection.anki2', 2: 'collection.anki21', 3: 'collection.anki21b' } as Record<number, string>)[version];
    if (dbName === undefined || !dbs.has(dbName)) throw new ApkgRefused('no-collection');
    const latest = version === PACKAGE_VERSION.LATEST;
    const format: ApkgRead['format'] = latest ? 'latest' : version === PACKAGE_VERSION.LEGACY_2 ? 'legacy-2' : 'legacy-1';

    // The media list: file number to a safe display name (never a path).
    const listed = new Map<number, { name: string; listedName: string; size: number | null; sha1: string | null }>();
    if (mediaMapRaw !== null) {
      if (latest) {
        const bytes = zstdDecodeBounded(mediaMapRaw, limits.jsonBytes, new ApkgRefused('media-map-invalid'));
        const entries = decodeMediaEntries(bytes, limits.mediaFiles);
        entries.forEach((m, position) => {
          const index = m.legacyIndex ?? position;
          const display = safeMediaName(m.name);
          if (display === null) { report.add('media-map-key-ignored', position); return; }
          if (display !== m.name) report.add('media-renamed', index);
          listed.set(index, { name: display, listedName: m.name, size: m.size > 0 ? m.size : null, sha1: m.sha1 });
        });
      } else {
        const object = parseJsonObject(mediaMapRaw.toString('utf8'), limits);
        const keys = Object.keys(object);
        if (keys.length > limits.mediaFiles) throw new ApkgRefused('too-many-media');
        for (const key of keys) {
          // Own enumerable keys only, read into a Map: a `__proto__` or `constructor` key is inert.
          if (!MEDIA_ENTRY.test(key)) { report.add('media-map-key-ignored'); continue; }
          const value = object[key];
          const display = safeMediaName(value);
          if (display === null) { report.add('media-map-key-ignored', Number(key)); continue; }
          if (display !== value) report.add('media-renamed', Number(key));
          listed.set(Number(key), { name: display, listedName: String(value), size: null, sha1: null });
        }
      }
    }

    // Finalize the media files: the legacy raw file is the file; a latest one is zstd (decoded with the same bounds) and checked against its list entry.
    const media = new Map<number, ApkgMediaFile>();
    for (const index of [...mediaFiles].sort((a, b) => a - b)) {
      stop();
      const raw = `media/${index}.raw`;
      const bin = `media/${index}.bin`;
      const rawSize = statSync(stage.at(raw)).size;
      const info = listed.get(index);
      if (info === undefined) { rmSync(stage.at(raw)); stage.release(rawSize); report.add('media-unreferenced', index); continue; }
      let finalSize = rawSize;
      let hash: string | null = null;
      if (latest) {
        try { finalSize = await stage.writeZstd(bin, stage.read(raw), limits.mediaFileBytes); } catch (error) {
          if (error instanceof ApkgRefused && (error.reason === 'entry-too-large' || error.reason === 'ratio' || error.reason === 'too-large' || error.reason === 'timeout' || error.reason === 'aborted')) throw error;
          rmSync(stage.at(bin), { force: true }); rmSync(stage.at(raw)); stage.release(rawSize);
          report.add('media-bad-hash', index); continue;
        }
        rmSync(stage.at(raw)); stage.release(rawSize);
        if (info.sha1 !== null) hash = await sha1OfFile(stage.at(bin));
        if ((info.size !== null && info.size !== finalSize) || (info.sha1 !== null && info.sha1 !== hash)) {
          rmSync(stage.at(bin)); stage.release(finalSize);
          report.add('media-bad-hash', index); continue;
        }
      } else {
        if (rawSize > limits.mediaFileBytes) throw new ApkgRefused('entry-too-large');
        renameSync(stage.at(raw), stage.at(bin));
      }
      media.set(index, { index, name: info.name, listedName: info.listedName, file: stage.at(bin), size: finalSize });
    }
    for (const index of listed.keys()) if (!mediaFiles.has(index)) report.add('media-missing', index);

    // The collection.
    const opened = openCollection(stage.at(`db/${dbName}`), limits.expandedBytes);
    let rows: CollectionRows;
    try { rows = readCollection(opened, { latest, limits, report, stop }); } finally { try { opened.db.close(); } catch { /* ignore */ } }
    rmSync(stage.at('db'), { recursive: true, force: true });
    return { format, ...rows, media, report, stagedBytes: stage.used, peakStagedBytes: stage.peak };
  } catch (error) {
    // Only what this reader created: the directory itself belongs to the caller.
    rmSync(stage.at('db'), { recursive: true, force: true });
    rmSync(stage.at('media'), { recursive: true, force: true });
    if (error !== null && typeof error === 'object') (error as { peakStagedBytes?: number }).peakStagedBytes = stage.peak;
    throw error;
  }
}

function parseJsonObject(text: string, limits: AnkiLimits): Record<string, unknown> {
  if (text.length > limits.jsonBytes) throw new ApkgRefused('media-map-invalid');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new ApkgRefused('media-map-invalid'); }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ApkgRefused('media-map-invalid');
  return value as Record<string, unknown>;
}

async function sha1OfFile(file: string): Promise<string> {
  const hash = createHash('sha1');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------------------------- the collection

interface MutableModel { id: number; name: string; cloze: boolean; fields: string[]; templates: { name: string; qfmt: string; afmt: string }[] }

type CollectionRows = Pick<ApkgRead, 'schema' | 'collectionCreated' | 'notes' | 'skippedNoteIds' | 'models' | 'decks' | 'cards' | 'revlog'>;

const int = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0);
function idOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ApkgRefused('sqlite-malformed');
  return value;
}

function readCollection(opened: OpenedCollection, ctx: { latest: boolean; limits: AnkiLimits; report: ReportBuilder; stop: () => void }): CollectionRows {
  const { db } = opened;
  const { latest, limits, report, stop } = ctx;
  try {
    const col = db.prepare('SELECT ver, crt FROM col LIMIT 1').get();
    if (col === undefined || !Number.isInteger(col['ver']) || !Number.isInteger(col['crt'])) throw new ApkgRefused('sqlite-not-anki');
    const ver = col['ver'] as number;
    const schema = decideSchema(ver, latest);
    if (!schema.ok) throw new ApkgRefused(schema.reason);
    const count = (sql: string): number => Number(db.prepare(sql).get()?.['c']);
    if (count('SELECT count(*) AS c FROM notes') > limits.notes) throw new ApkgRefused('too-many-notes');
    if (count('SELECT count(*) AS c FROM cards') > limits.cards) throw new ApkgRefused('too-many-cards');
    if (count('SELECT count(*) AS c FROM revlog') > limits.reviews) throw new ApkgRefused('too-many-reviews');

    const models: AnkiModelRow[] = [];
    const decks = new Map<number, string>();
    if (latest) {
      const byId = new Map<number, MutableModel>();
      for (const t of db.prepare(`SELECT id, name, CASE WHEN length(config) <= ${TEMPLATE_CONFIG_BYTES} THEN config ELSE NULL END AS config FROM notetypes ORDER BY id LIMIT ?`).iterate(NOTETYPES_MAX + 1)) {
        if (byId.size >= NOTETYPES_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        const id = idOf(t['id']);
        byId.set(id, { id, name: String(t['name']), cloze: t['config'] instanceof Uint8Array && decodeNotetypeKind(t['config']) === 1, fields: [], templates: [] });
      }
      let fieldRows = 0;
      for (const f of db.prepare('SELECT ntid, ord, name FROM fields ORDER BY ntid, ord').iterate()) {
        if (++fieldRows > FIELD_ROWS_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        byId.get(int(f['ntid']))?.fields.push(String(f['name']));
      }
      let templateRows = 0;
      for (const x of db.prepare(`SELECT ntid, ord, name, CASE WHEN length(config) <= ${TEMPLATE_CONFIG_BYTES} THEN config ELSE NULL END AS config FROM templates ORDER BY ntid, ord`).iterate()) {
        if (++templateRows > FIELD_ROWS_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        const type = byId.get(int(x['ntid']));
        if (type === undefined) continue;
        const formats = x['config'] instanceof Uint8Array ? decodeTemplateConfig(x['config']) : { qfmt: '', afmt: '' };
        type.templates.push({ name: String(x['name']), ...formats });
      }
      models.push(...byId.values());
      for (const d of db.prepare('SELECT id, name FROM decks ORDER BY id LIMIT ?').iterate(DECKS_MAX + 1)) {
        if (decks.size >= DECKS_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        decks.set(idOf(d['id']), String(d['name']).split(FIELD_SEPARATOR).join('::'));
      }
    } else {
      const lengths = db.prepare('SELECT length(models) AS lm, length(decks) AS ld FROM col LIMIT 1').get();
      if (int(lengths?.['lm']) > limits.jsonBytes || int(lengths?.['ld']) > limits.jsonBytes) throw new ApkgRefused('sqlite-hostile-schema');
      const json = db.prepare('SELECT models, decks FROM col LIMIT 1').get();
      let modelObject: Record<string, unknown>;
      let deckObject: Record<string, unknown>;
      try { modelObject = parseJsonObject(String(json?.['models']), limits); deckObject = parseJsonObject(String(json?.['decks']), limits); } catch { throw new ApkgRefused('sqlite-not-anki'); }
      for (const key of Object.keys(modelObject)) {
        const model = modelObject[key] as Record<string, unknown> | null;
        const id = Number(key);
        if (typeof model !== 'object' || model === null || !MODEL_ID.test(key) || !Number.isSafeInteger(id)) continue;
        if (models.length >= NOTETYPES_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        const flds = Array.isArray(model['flds']) ? model['flds'] as unknown[] : [];
        const tmpls = Array.isArray(model['tmpls']) ? model['tmpls'] as unknown[] : [];
        models.push({
          id, name: String(model['name'] ?? ''), cloze: model['type'] === 1,
          fields: flds.map((f) => String((f as { name?: unknown } | null)?.name ?? '')),
          templates: tmpls.map((x) => ({ name: String((x as { name?: unknown } | null)?.name ?? ''), qfmt: String((x as { qfmt?: unknown } | null)?.qfmt ?? ''), afmt: String((x as { afmt?: unknown } | null)?.afmt ?? '') })),
        });
      }
      for (const key of Object.keys(deckObject)) {
        if (decks.size >= DECKS_MAX) throw new ApkgRefused('sqlite-hostile-schema');
        const id = Number(key);
        if (!MODEL_ID.test(key) || !Number.isSafeInteger(id)) continue;
        decks.set(id, String((deckObject[key] as { name?: unknown } | null)?.name ?? ''));
      }
    }

    const cards: AnkiCardRow[] = [];
    let seen = 0;
    for (const c of db.prepare('SELECT id, nid, did, odid, ord, type, queue, due, ivl, factor, reps, lapses FROM cards ORDER BY id').iterate()) {
      if (++seen % ROW_CHECK_EVERY === 0) stop();
      cards.push({ id: idOf(c['id']), nid: idOf(c['nid']), did: int(c['did']), odid: int(c['odid']), ord: int(c['ord']), type: int(c['type']), queue: int(c['queue']), due: int(c['due']), ivl: int(c['ivl']), factor: int(c['factor']), reps: int(c['reps']), lapses: int(c['lapses']) });
    }

    // A cell over a limit is never read: the length gate yields NULL and the note is skipped with `field-too-large`.
    const notes: AnkiNoteRow[] = [];
    const skippedNoteIds: number[] = [];
    seen = 0;
    const noteSql = `SELECT id, mid,
      CASE WHEN length(CAST(guid AS BLOB)) <= ${GUID_BYTES} THEN guid ELSE NULL END AS guid,
      CASE WHEN length(CAST(tags AS BLOB)) <= ${TAGS_BYTES} THEN tags ELSE NULL END AS tags,
      CASE WHEN length(CAST(flds AS BLOB)) <= ${limits.noteBytes} THEN flds ELSE NULL END AS flds
      FROM notes ORDER BY id`;
    for (const n of db.prepare(noteSql).iterate()) {
      if (++seen % ROW_CHECK_EVERY === 0) stop();
      const id = idOf(n['id']);
      if (typeof n['flds'] !== 'string' || typeof n['guid'] !== 'string' || typeof n['tags'] !== 'string') { report.add('field-too-large', id); skippedNoteIds.push(id); continue; }
      notes.push({ id, guid: n['guid'], mid: int(n['mid']), tags: n['tags'], flds: n['flds'] });
    }

    const revlog: AnkiRevlogRow[] = [];
    seen = 0;
    for (const r of db.prepare('SELECT id, cid, ease, ivl, lastIvl, factor, time, type FROM revlog ORDER BY id').iterate()) {
      if (++seen % ROW_CHECK_EVERY === 0) stop();
      revlog.push({ id: idOf(r['id']), cid: idOf(r['cid']), ease: int(r['ease']), ivl: int(r['ivl']), lastIvl: int(r['lastIvl']), factor: int(r['factor']), time: int(r['time']), type: int(r['type']) });
    }
    return { schema: ver, collectionCreated: col['crt'] as number, notes, skippedNoteIds, models, decks, cards, revlog };
  } catch (error) {
    throw sqliteFailure(error);
  }
}
