import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import type { WriteStream } from 'node:fs';
import { ATTACHMENTS_PER_ITEM_MAX, COLLECTION_DEPTH_MAX, COLLECTION_NAME_MAX_LENGTH, TAGS_PER_ITEM_MAX, TITLE_MAX_LENGTH, normalizeTagName, normalizeUrl, utf8ByteLength } from '@dude-devtools/savesphere';
import { SAVESPHERE_IMPORT_WARNING_CODE_PATTERN } from '@dude-devtools/contracts/hub';
import { PermanentJobError } from '../../queue/job-error.js';
import type { WorkerJobImplementation } from '../../workers/job-worker-host.js';
import { ArchiveRefusedError, openImportArchive } from './import-archive.js';
import type { ArchiveRefusal } from './import-archive.js';
import type { ImportLimits, ImportParseFailure, ImporterContext, StagedItemInput } from './importer-types.js';
import type { ImporterRegistry } from './importer-registry.js';
import { defaultImporterRegistry } from './importers.js';

/**
 * The worker side of an import parse (32-SS3, Milestone 912, PD-197, PD-200): the worker kind `import.parse-worker`, registered in `workers/worker-job-handlers.ts`. It is NOT a queue kind: the queue's
 * `import.parse` job runs in the Hub (it needs the database) and hands the archive to this implementation through the worker pool, so the code that reads untrusted archives runs in a child process with an
 * allowlisted environment, `--max-old-space-size` and a wall-clock kill, never in the Hub.
 *
 * The Hub copies the archive to an input file in a private work directory. This reads it as a stream (`import-archive.ts`: every cap and path rule), runs the importer plugin over it and writes the run's
 * staging output into the output directory: `items.jsonl` (one `StagedRecord` per line, in archive order), `att-<n>.bin` (one file per staged attachment) and `warnings.json` (the aggregated warnings). The
 * answer is a small closed outcome, because a result line is capped at 1 MiB and an archive is not. A deterministic failure (a refused archive, a cap, an importer that threw) is RETURNED as a value, never
 * thrown: a throw is an unexpected failure the pool treats as retryable, and a retried bomb is still a bomb. Nothing from the archive (a name, a path, an error message) is in the answer.
 */
export const IMPORT_PARSE_WORKER_KIND = 'import.parse-worker';
export const IMPORT_ITEMS_FILE = 'items.jsonl';
export const IMPORT_WARNINGS_FILE = 'warnings.json';
export const importAttachmentFile = (sequence: number): string => `att-${sequence}.bin`;

export interface ImportParsePayload {
  kind: string;
  inputPath: string;
  outputDir: string;
  fileName: string | null;
  limits: ImportLimits;
}

/** One line of `items.jsonl`: a validated, bounded item whose attachment bytes are in files of the output directory. */
export interface StagedRecord {
  sourceId: string;
  type: 'note' | 'bookmark' | 'file';
  title: string;
  body: { format: 'markdown' | 'plain'; text: string } | null;
  url: string | null;
  tags: string[];
  collectionPath: string[];
  sourceMeta: Record<string, unknown> | null;
  attachments: Array<{ name: string; mediaType: string; role: 'attachment' | 'original'; size: number; sha256: string; file: string }>;
}

export interface WarningSummary { count: number; sourceIds: string[] }

export type ImportParseOutcome =
  | { outcome: 'ok'; items: number; attachments: number; bytes: number }
  | { outcome: 'refused'; reason: ImportParseFailure; detail?: ArchiveRefusal };

/** An importer asked for something the run may not have (not an archive problem). */
class StagingLimitError extends Error {
  constructor(readonly reason: 'too-many-items' | 'staging-too-large') {
    super(reason);
    this.name = 'StagingLimitError';
  }
}

const WARNING_CODE = new RegExp(SAVESPHERE_IMPORT_WARNING_CODE_PATTERN);
const META_MAX_BYTES = 16 * 1024;
const CONTROL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g;

const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

const cleaned = (value: unknown): string => (typeof value === 'string' ? value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : '');
const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function clipChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join('').trimEnd();
}

function parsePayload(payload: unknown): ImportParsePayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The import payload must be an object.');
  const p = payload as Record<string, unknown>;
  if (typeof p['kind'] !== 'string' || typeof p['inputPath'] !== 'string' || typeof p['outputDir'] !== 'string' || !isPlainObject(p['limits'])) throw new PermanentJobError('The import payload is incomplete.');
  return { kind: p['kind'], inputPath: p['inputPath'], outputDir: p['outputDir'], fileName: typeof p['fileName'] === 'string' ? p['fileName'] : null, limits: p['limits'] as unknown as ImportLimits };
}

async function* chunksOf(stream: AsyncIterable<Buffer | string>): AsyncGenerator<Uint8Array> {
  for await (const chunk of stream) yield typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
}

/** The core of the worker, callable in-process (specs, and the Hub when no pool is configured). */
export async function runImportParse(request: ImportParsePayload, registry: ImporterRegistry = defaultImporterRegistry): Promise<ImportParseOutcome> {
  const plugin = registry.get(request.kind);
  if (plugin === undefined || plugin.engine !== undefined) return { outcome: 'refused', reason: 'source-unsupported' };
  const { limits } = request;
  await mkdir(request.outputDir, { recursive: true });
  const itemsStream: WriteStream = createWriteStream(path.join(request.outputDir, IMPORT_ITEMS_FILE), { flags: 'w' });
  const streamFailure = new Promise<never>((_, reject) => { itemsStream.once('error', reject); });
  streamFailure.catch(() => undefined);
  const writeLine = async (line: string): Promise<void> => {
    if (!itemsStream.write(line)) await Promise.race([once(itemsStream, 'drain'), streamFailure]);
  };

  const warnings = new Map<string, WarningSummary>();
  const warn = (code: string, sourceId?: string): void => {
    const safe = WARNING_CODE.test(code) ? code : 'source-warning';
    const entry = warnings.get(safe) ?? { count: 0, sourceIds: [] };
    entry.count += 1;
    if (sourceId !== undefined && entry.sourceIds.length < 5 && !entry.sourceIds.includes(sourceId)) entry.sourceIds.push(sourceId.slice(0, 512));
    warnings.set(safe, entry);
  };

  let items = 0;
  let attachmentCount = 0;
  let stagedBytes = 0;
  let sequence = 0;
  const addBytes = (n: number): void => {
    stagedBytes += n;
    if (stagedBytes > limits.maxStagedBytes) throw new StagingLimitError('staging-too-large');
  };

  /** Writes one attachment's bytes to its own file, hashing as it goes and refusing past the per-file cap. Returns null (and warns) when it was too large. */
  async function stageAttachment(sourceId: string, data: Uint8Array | AsyncIterable<Uint8Array>): Promise<{ file: string; size: number; sha256: string } | null> {
    sequence += 1;
    const file = importAttachmentFile(sequence);
    const target = path.join(request.outputDir, file);
    const hash = createHash('sha256');
    let size = 0;
    if (data instanceof Uint8Array) {
      if (data.byteLength > limits.maxAttachmentBytes) { warn('attachment-too-large', sourceId); return null; }
      size = data.byteLength;
      hash.update(data);
      await writeFile(target, data);
    } else {
      const out = createWriteStream(target, { flags: 'w' });
      const failed = new Promise<never>((_, reject) => { out.once('error', reject); });
      failed.catch(() => undefined);
      let tooLarge = false;
      try {
        for await (const chunk of data) {
          size += chunk.byteLength;
          if (size > limits.maxAttachmentBytes) { tooLarge = true; break; }
          hash.update(chunk);
          if (!out.write(chunk)) await Promise.race([once(out, 'drain'), failed]);
        }
        out.end();
        await Promise.race([once(out, 'finish'), failed]);
      } catch (error) {
        out.destroy();
        throw error;
      }
      if (tooLarge) { warn('attachment-too-large', sourceId); return null; }
    }
    addBytes(size);
    return { file, size, sha256: hash.digest('hex') };
  }

  async function emit(input: StagedItemInput): Promise<void> {
    if (items >= limits.maxItems) throw new StagingLimitError('too-many-items');
    const sourceId = typeof input?.sourceId === 'string' ? input.sourceId : '';
    if (sourceId.length === 0 || sourceId.length > 512 || HAS_CONTROL.test(sourceId)) { warn('item-invalid'); return; }
    const type = input.type ?? 'note';
    if (type !== 'note' && type !== 'bookmark' && type !== 'file') { warn('item-invalid', sourceId); return; }

    let title = cleaned(input.title);
    if (title.length === 0) title = 'Untitled';
    const clippedTitle = clipChars(title, TITLE_MAX_LENGTH);
    if (clippedTitle !== title) warn('title-clipped', sourceId);
    title = clippedTitle;

    let url: string | null = null;
    if (type === 'bookmark') {
      const raw = typeof input.url === 'string' ? input.url.trim() : '';
      if (raw.length === 0 || normalizeUrl(raw) === null) { warn('item-invalid', sourceId); return; }
      url = raw;
    }

    let body: StagedRecord['body'] = null;
    if (input.body !== undefined && type !== 'file') {
      if (typeof input.body.text !== 'string' || (input.body.format !== 'markdown' && input.body.format !== 'plain')) { warn('item-invalid', sourceId); return; }
      if (input.body.text.length > 0) {
        if (utf8ByteLength(input.body.text) > limits.maxItemBytes) { warn('item-too-large', sourceId); return; }
        body = { format: input.body.format, text: input.body.text };
      }
    } else if (input.body !== undefined) {
      warn('entry-skipped', sourceId);
    }

    const tags: string[] = [];
    let tagsClipped = false;
    for (const raw of input.tags ?? []) {
      const name = typeof raw === 'string' ? normalizeTagName(raw) : null;
      if (name === null) { tagsClipped = true; continue; }
      if (tags.includes(name)) continue;
      // One slot of the tag limit is the framework's own source tag.
      if (tags.length >= TAGS_PER_ITEM_MAX - 1) { tagsClipped = true; continue; }
      tags.push(name);
    }
    if (tagsClipped) warn('tags-clipped', sourceId);

    const collectionPath: string[] = [];
    // The run collection is depth 1.
    const maxSegments = COLLECTION_DEPTH_MAX - 1;
    for (const raw of input.collectionPath ?? []) {
      const segment = clipChars(cleaned(raw), COLLECTION_NAME_MAX_LENGTH);
      if (segment.length === 0) continue;
      if (collectionPath.length >= maxSegments) { warn('collection-depth', sourceId); break; }
      collectionPath.push(segment);
    }

    let sourceMeta: Record<string, unknown> | null = null;
    if (input.sourceMeta !== undefined) {
      let serialized = '';
      try { serialized = JSON.stringify(input.sourceMeta) ?? ''; } catch { serialized = ''; }
      if (!isPlainObject(input.sourceMeta) || serialized.length === 0 || utf8ByteLength(serialized) > META_MAX_BYTES) { warn('item-invalid', sourceId); return; }
      sourceMeta = JSON.parse(serialized) as Record<string, unknown>;
    }

    const attachments: StagedRecord['attachments'] = [];
    const given = input.attachments ?? [];
    if (type === 'file' && given.length === 0) { warn('item-invalid', sourceId); return; }
    for (const [index, attachment] of given.entries()) {
      if (type === 'file' && index > 0) { warn('attachment-skipped', sourceId); continue; }
      if (attachments.length >= ATTACHMENTS_PER_ITEM_MAX) { warn('too-many-attachments', sourceId); break; }
      const name = clipChars(cleaned(attachment.name).replace(/[\\/]+/g, ' ').trim(), 255) || `attachment-${index + 1}`;
      const mediaType = cleaned(attachment.mediaType).toLowerCase().split(';')[0]?.trim() || 'application/octet-stream';
      const staged = await stageAttachment(sourceId, attachment.data);
      if (staged === null) {
        if (type === 'file') { warn('item-invalid', sourceId); return; }
        continue;
      }
      attachments.push({ name, mediaType, role: type === 'file' ? 'original' : 'attachment', size: staged.size, sha256: staged.sha256, file: staged.file });
    }
    if (type === 'file' && attachments.length === 0) return;

    if (body !== null) addBytes(utf8ByteLength(body.text));
    const record: StagedRecord = { sourceId, type, title, body, url, tags, collectionPath, sourceMeta, attachments };
    items += 1;
    attachmentCount += attachments.length;
    await writeLine(`${JSON.stringify(record)}\n`);
  }

  const context: ImporterContext = {
    fileName: request.fileName,
    limits,
    emit,
    warn: (warning) => warn(typeof warning?.code === 'string' ? warning.code : 'source-warning', typeof warning?.sourceId === 'string' ? warning.sourceId : undefined),
  };

  let outcome: ImportParseOutcome;
  try {
    const stream = createReadStream(request.inputPath);
    try {
      const archive = await openImportArchive(chunksOf(stream), { limits: limits.archive, ...(request.fileName === null ? {} : { fileName: request.fileName }) });
      if (!plugin.accepts.includes(archive.kind)) {
        outcome = { outcome: 'refused', reason: 'source-unsupported' };
      } else {
        await plugin.parse(archive, context);
        outcome = { outcome: 'ok', items, attachments: attachmentCount, bytes: stagedBytes };
      }
    } finally {
      stream.destroy();
    }
  } catch (error) {
    if (error instanceof ArchiveRefusedError) outcome = { outcome: 'refused', reason: 'archive-refused', detail: error.reason };
    else if (error instanceof StagingLimitError) outcome = { outcome: 'refused', reason: error.reason };
    else outcome = { outcome: 'refused', reason: 'parse-failed' };
  }
  await new Promise<void>((resolve) => { itemsStream.end(() => resolve()); });
  await writeFile(path.join(request.outputDir, IMPORT_WARNINGS_FILE), JSON.stringify(Object.fromEntries(warnings)), 'utf8');
  return outcome;
}

/** The worker implementation over a registry (production binds the default one). */
export function createImportParseWorker(registry: ImporterRegistry): WorkerJobImplementation {
  return async ({ payload }) => {
    const outcome = await runImportParse(parsePayload(payload), registry);
    return { summary: outcome.outcome === 'ok' ? 'The archive was parsed.' : 'The archive was not parsed.', data: { ...outcome } };
  };
}

export const importParseWorker: WorkerJobImplementation = createImportParseWorker(defaultImporterRegistry);
