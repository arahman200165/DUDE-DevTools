import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createWorkerPool } from '../../workers/worker-pool.js';
import type { WorkerPool, WorkerRunRequest, WorkerRunner } from '../../workers/worker-pool.js';
import { createHash } from 'node:crypto';
import { afterEach } from 'vitest';
import { OWNER_PRINCIPAL } from '../attachments-fixture.js';
import { OWNER } from '../notes-fixture.js';
import { DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';
import { createExtractTextService, extractTextJob } from '../processing/extract-text-service.js';
import type { ExtractRecognitionHooks, ExtractTextService } from '../processing/extract-text-service.js';
import { createJobQueue } from '../../queue/job-queue.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import { createInkRecoverer } from './samsung/ink-recoverer.js';
import type { InkPageRecoverer } from './samsung/ink-recoverer.js';
import { createPdfPageRenderer, locatePdfCanvasRoot } from './pdf-page-renderer.js';
import type { PdfPageRenderer } from './pdf-page-renderer.js';
import type { InkRecognitionEngine } from './engine.js';
import type { OcrEngine } from './ocr-engine.js';
import type { RecognitionFrameworkDeps } from './recognition-framework.js';
import { inProcessExtractor } from './track-c-inprocess.js';
import { createOcrRunner } from './ocr-runner.js';
import type { OcrRunner } from './ocr-runner.js';
import { createTesseractEngines } from './tesseract-engine.js';
import type { TesseractEngines } from './tesseract-engine.js';
import { encodeGrayPng } from './stroke-png.js';
import type { TextGray } from './text-image-fixture.js';
import { buildTestOcrBundle, testOcrCommand } from './test-ocr-bundle.js';

/**
 * Spec support for the Track C suites (32-SS4, Milestone 989): scoring (character error rate, word recall), a deterministic image degrader, a real Tesseract child (the 985 worker, through the real worker pool) and a
 * sampler of the child's resident memory. Never imported by production code.
 */

// ---- scoring -----------------------------------------------------------------------------------------------------------------------------------------------------

/** Case, runs of whitespace and line breaks do not count: the corpus is scored on its letters and digits. */
export const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Levenshtein distance over two strings (the corpus lines are short, so the quadratic table is fine). */
export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = prev[0] as number;
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = prev[j] as number;
      prev[j] = Math.min(above + 1, (prev[j - 1] as number) + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return prev[b.length] as number;
}

/** Character error rate: edit distance over the reference length (0 is perfect; can pass 1). */
export const cer = (reference: string, hypothesis: string): number => {
  const ref = normalize(reference);
  return editDistance(ref, normalize(hypothesis)) / Math.max(1, ref.length);
};

/** The share of the reference's words that appear in the hypothesis (as whole words, each reference word used once). */
export function wordRecall(reference: string, hypothesis: string): number {
  const ref = normalize(reference).split(' ').filter((w) => w.length > 0);
  const pool = normalize(hypothesis).split(' ').filter((w) => w.length > 0);
  let hit = 0;
  for (const word of ref) {
    const at = pool.indexOf(word);
    if (at >= 0) { hit += 1; pool.splice(at, 1); }
  }
  return ref.length === 0 ? 1 : hit / ref.length;
}

// ---- a deterministic degrader ------------------------------------------------------------------------------------------------------------------------------------

/** Rotates a gray picture by `degrees` about its centre (bilinear, white outside): the skew of a page photographed slightly off the square. */
export function rotateGray(image: TextGray, degrees: number): TextGray {
  const { width, height, pixels } = image;
  const out = new Uint8Array(pixels.length).fill(255);
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const cx = width / 2;
  const cy = height / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = cos * (x - cx) + sin * (y - cy) + cx;
      const sy = -sin * (x - cx) + cos * (y - cy) + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= width || y0 + 1 >= height) continue;
      const fx = sx - x0;
      const fy = sy - y0;
      const p = (px: number, py: number): number => pixels[py * width + px] as number;
      out[y * width + x] = Math.round(p(x0, y0) * (1 - fx) * (1 - fy) + p(x0 + 1, y0) * fx * (1 - fy) + p(x0, y0 + 1) * (1 - fx) * fy + p(x0 + 1, y0 + 1) * fx * fy);
    }
  }
  return { pixels: out, width, height };
}

export const pngOfGray = (image: TextGray): Buffer => encodeGrayPng(image.pixels, image.width, image.height);

// ---- a real Tesseract child --------------------------------------------------------------------------------------------------------------------------------------

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..');

export interface RealTesseract {
  pool: WorkerPool;
  runner: OcrRunner;
  engines: TesseractEngines;
  /** The Samsung page recoverer and the PDF page renderer over the same pool (real worker children). */
  recoverer: InkPageRecoverer;
  renderer: PdfPageRenderer;
  /** The requests the pool ran, in order. */
  calls: WorkerRunRequest[];
  close(): Promise<void>;
}

/** The Milestone 985 worker over a real child process (the bundle is built once per process), with the engines over its runner. */
export async function openRealTesseract(options: { size?: number } = {}): Promise<RealTesseract> {
  const bundle = await buildTestOcrBundle();
  const base = mkdtempSync(path.join(os.tmpdir(), 'ss-trackc-ocr-'));
  const pool = createWorkerPool({ scratchRoot: path.join(base, 'workers'), command: testOcrCommand(bundle), crashBackoff: { baseMs: 1, maxMs: 5 }, size: options.size ?? 1 });
  await pool.start();
  const calls: WorkerRunRequest[] = [];
  const workers: WorkerRunner = { run: async (request, runOptions) => { calls.push(request); return pool.run(request, runOptions); }, shutdown: () => pool.shutdown() };
  const runner = createOcrRunner({ workers, workDir: path.join(base, 'work') });
  const engines = createTesseractEngines({ runner });
  const recoverer = createInkRecoverer({ workers, workDir: path.join(base, 'recover') });
  const canvasRoot = locatePdfCanvasRoot({ sea: false, scriptPath: path.join(REPO_ROOT, 'dist', 'hub', 'main.js') });
  const renderer = createPdfPageRenderer({ workers, workDir: path.join(base, 'render'), canvasRoot });
  return { pool, runner, engines, recoverer, renderer, calls, close: async () => { await pool.shutdown(); rmSync(base, { recursive: true, force: true }); } };
}

// ---- resident memory of a child ---------------------------------------------------------------------------------------------------------------------------------

const execFileAsync = promisify(execFile);

/** The resident set (working set) of a process in MB right now, or undefined when it cannot be read or the process is gone. `VmHWM` (the kernel's own peak) on Linux, `tasklist` on Windows, `ps` elsewhere. */
export async function residentMb(pid: number): Promise<number | undefined> {
  try {
    if (process.platform === 'linux') {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const hwm = /VmHWM:\s+(\d+)\s+kB/.exec(status);
      return hwm === null ? undefined : Number(hwm[1]) / 1024;
    }
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true });
      const m = /"([\d.,\s]+)\s*K"\s*$/m.exec(stdout.trim());
      return m === null ? undefined : Number((m[1] as string).replace(/[^\d]/g, '')) / 1024;
    }
    const { stdout } = await execFileAsync('ps', ['-o', 'rss=', '-p', String(pid)]);
    return Number(stdout.trim()) / 1024;
  } catch { return undefined; }
}

/**
 * Runs `work` while sampling the resident memory of every worker the pool has alive; returns the work's value and the highest sample (MB, undefined when nothing could be sampled: the caller then does not assert).
 * On Windows this is the highest of the periodic working-set samples, a lower bound of the true peak; on Linux it is the kernel's high-water mark.
 */
export async function withPeakResident<T>(pool: Pick<WorkerPool, 'activePids'>, work: () => Promise<T>): Promise<{ value: T; peakMb: number | undefined; samples: number }> {
  let peak: number | undefined;
  let samples = 0;
  let running = true;
  const sampler = (async () => {
    while (running) {
      for (const pid of pool.activePids()) {
        const mb = await residentMb(pid);
        if (mb !== undefined) { samples += 1; peak = Math.max(peak ?? 0, mb); }
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  })();
  try { return { value: await work(), peakMb: peak, samples }; } finally { running = false; await sampler; }
}

// ---- the whole path over real workers --------------------------------------------------------------------------------------------------------------------------

export interface TrackCRigOptions {
  /** Extra engines beside the real Tesseract ones (a Windows ink engine over a fake helper, a scripted engine). */
  ink?: InkRecognitionEngine[];
  ocr?: OcrEngine[];
  /** Replaces the real engines entirely (the no-engine case). */
  noTesseract?: boolean;
  /** Replaces the real renderer or recoverer (`'none'` leaves it unwired). */
  renderer?: PdfPageRenderer | 'none';
  recoverer?: InkPageRecoverer | 'none';
  framework?: Partial<RecognitionFrameworkDeps>;
}

export interface TrackCRig {
  h: FrameworkFixture;
  extract: ExtractTextService;
  /** Runs the queue until it is empty (extraction, ocr.image, ocr.page, samsung.recover-ink, recognition.backfill); returns the kinds run, in order. A failed job is recorded in `failed`, not thrown. */
  drain(): Promise<string[]>;
  failed: Array<{ kind: string; error: string }>;
  /** A file item whose original is `bytes`; with `samsung`, recorded as imported by the Samsung Notes importer. */
  file(bytes: Uint8Array, name: string, options?: { samsung?: boolean }): Promise<{ itemId: string; attachmentId: string; sha: string }>;
  /** A note with one attachment. */
  noteWith(bytes: Uint8Array, name: string): Promise<{ itemId: string; attachmentId: string; sha: string }>;
  passages(itemId: string): Array<{ block_id: string; kind: string; text: string }>;
  found(q: string): string[];
  /** The SHA-256 of every attachment original of the item as stored, read back from the blob store. */
  originalHashes(itemId: string): Promise<string[]>;
  queued(kind?: string): Array<{ kind: string; payload: Record<string, unknown>; state: string }>;
  pageRows(itemId: string): Array<{ page: number; state: string; reason: string | null; engine: string }>;
  markers(itemId: string): Array<{ state: string; error: string | null }>;
  count(sql: string, ...params: Array<string | number>): number;
}

/**
 * The real path end to end for the Track C suites: a real `savesphere.db`, blob store, queue, extraction service, framework, search service, and (unless replaced) the REAL Tesseract engines, the real Samsung
 * recoverer and the real PDF page renderer, each a child process of one worker pool. Close the rig with `afterEach` registration done here.
 */
export function openTrackCRig(tess: RealTesseract, options: TrackCRigOptions = {}): TrackCRig {
  const h = openFrameworkFixture({
    ocr: [...(options.noTesseract === true ? [] : [tess.engines.ocr]), ...(options.ocr ?? [])],
    ink: [...(options.noTesseract === true ? [] : [tess.engines.ink]), ...(options.ink ?? [])],
    framework: {
      ...(options.renderer === 'none' ? {} : { renderer: options.renderer ?? tess.renderer }),
      ...(options.recoverer === 'none' ? {} : { inkRecoverer: options.recoverer ?? tess.recoverer }),
      coverage: { pauseMs: 0, dwellMs: 0, graceMs: 0 },
      ...options.framework,
    },
  });
  rigs.push(h);
  const hooks: ExtractRecognitionHooks = {
    ready: async () => (await h.framework.ocr.select()) !== undefined || (await h.framework.ink.select()) !== undefined,
    enqueueImage: (itemId, attachmentId) => { h.framework.enqueueOcrImage(itemId, attachmentId); },
    enqueuePage: (itemId, attachmentId, page) => { h.framework.enqueuePageRecognition(itemId, attachmentId, page); },
  };
  const extract = createExtractTextService(h.fx.ctx, { blobs: h.fx.blobs, extract: inProcessExtractor(), recognition: () => hooks });
  const store = (event: { attachmentId: string }): void => { h.queue.enqueue(extractTextJob(event.attachmentId)); };
  h.fx.attachments.onOriginalStored(store);
  h.fx.attachments.onNoteAttachmentStored(store);
  const queue = createJobQueue({ db: h.fx.db, now: h.fx.now });
  const failed: TrackCRig['failed'] = [];

  async function drain(): Promise<string[]> {
    const ran: string[] = [];
    for (let guard = 0; guard < 300; guard += 1) {
      const job = queue.claim('spec');
      if (job === undefined) break;
      ran.push(job.kind);
      try {
        const payload = job.payload as Record<string, unknown>;
        if (job.kind === 'capture.extract-text') await extract.run({ attachmentId: String(payload['attachmentId']) }, job.attempt);
        else await h.framework.runJob(job.kind as 'ocr.page', payload as never, job.attempt, new AbortController().signal);
        queue.complete(job.id, 'spec');
      } catch (error) {
        failed.push({ kind: job.kind, error: error instanceof Error ? error.message : String(error) });
        queue.fail(job.id, 'spec', error, { retryable: false });
      }
    }
    return ran;
  }

  const rows = h.fx.rows;
  return {
    h, extract, drain, failed,
    async file(bytes, name, fileOptions = {}) {
      const made = await h.file(bytes, name);
      if (fileOptions.samsung === true) h.fx.db.prepare("INSERT INTO import_sources(source_kind, source_id, item_id, content_hash, run_id, created_at, updated_at) VALUES('samsung-notes-pdf', ?, ?, ?, 'run', 't', 't')").run(`src-${made.itemId}`, made.itemId, made.sha);
      return made;
    },
    async noteWith(bytes, name) {
      const note = h.fx.items.create({ type: 'note', title: 'Field folder' }, OWNER);
      const uploadId = await h.fx.upload(bytes, { name });
      const attachment = h.fx.attachments.add(note.id, { uploadId }, OWNER, OWNER_PRINCIPAL);
      return { itemId: note.id, attachmentId: attachment.id, sha: createHash('sha256').update(bytes).digest('hex') };
    },
    passages: (itemId) => rows('SELECT block_id, kind, text FROM doc_blocks WHERE item_id = ? AND ordinal >= ? ORDER BY ordinal', itemId, DERIVED_ORDINAL_BASE),
    found: (q) => h.fx.search.search({ q }).results.map((r) => r.item.id),
    async originalHashes(itemId) {
      const out: string[] = [];
      for (const row of rows<{ blob_sha256: string }>('SELECT blob_sha256 FROM attachments WHERE item_id = ? ORDER BY id', itemId)) {
        const chunks: Buffer[] = [];
        for await (const c of await h.fx.blobs.open(row.blob_sha256)) chunks.push(Buffer.from(c));
        const actual = createHash('sha256').update(Buffer.concat(chunks)).digest('hex');
        out.push(actual === row.blob_sha256 ? actual : `CHANGED:${row.blob_sha256}:${actual}`);
      }
      return out;
    },
    queued: (kind) => rows<{ kind: string; payload_json: string; state: string }>(`SELECT kind, payload_json, state FROM jobs WHERE state = 'queued'${kind === undefined ? '' : ' AND kind = ?'} ORDER BY rowid`, ...(kind === undefined ? [] : [kind])).map((r) => ({ kind: r.kind, state: r.state, payload: JSON.parse(r.payload_json) as Record<string, unknown> })),
    pageRows: (itemId) => rows('SELECT p.page, p.state, p.reason, p.engine FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id WHERE a.item_id = ? ORDER BY p.page', itemId),
    markers: (itemId) => rows("SELECT state, error FROM derived_artifacts WHERE item_id = ? AND kind = 'awaiting-text-recognition'", itemId),
    count: (sql, ...params) => rows(sql, ...params).length,
  };
}

const rigs: FrameworkFixture[] = [];
afterEach(() => { while (rigs.length > 0) rigs.pop()!.close(); });
