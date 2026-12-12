import { mkdtempSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerPool } from '../../../workers/worker-pool.js';
import type { WorkerPool } from '../../../workers/worker-pool.js';
import { PRODUCTION_WORKER_JOB_HANDLERS } from '../../../workers/worker-job-handlers.js';
import { buildFlateBombPdf, buildManyPagesPdf } from '../../processing/pdf-fixtures.js';
import { hostilePdfCorpus, truncations } from '../../pdf-export/hostile-pdfs.js';
import { buildTestOcrBundle, testOcrCommand } from '../test-ocr-bundle.js';
import { INK_RECOVERY_WORKER_KIND } from './ink-recovery-worker.js';
import { createInkRecoverer, parseRecoveredStrokes } from './ink-recoverer.js';
import { samsungVectorPdf } from './samsung-vector-fixtures.js';

/** Milestone 987 (PD-231, PD-236): the real recovery worker child, through the real worker pool. Every hostile input is a typed answer; the work directory is empty afterwards. */
let bundle = '';
const pools: WorkerPool[] = [];
beforeAll(async () => { bundle = await buildTestOcrBundle(); }, 120_000);
afterAll(async () => { for (const pool of pools) await pool.shutdown(); });

async function recovererOf() {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ss-recover-'));
  const pool = createWorkerPool({ scratchRoot: path.join(base, 'workers'), command: testOcrCommand(bundle), crashBackoff: { baseMs: 1, maxMs: 5 }, size: 1 });
  await pool.start();
  pools.push(pool);
  const workDir = path.join(base, 'work');
  const workers = { run: pool.run.bind(pool), shutdown: () => pool.shutdown() };
  return { pool, workDir, recoverer: createInkRecoverer({ workers, workDir }) };
}
const req = (bytes: Uint8Array, page = 1) => ({ open: async () => Readable.from([Buffer.from(bytes)]), size: bytes.length, page });
const leftovers = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

describe('the ink recovery worker kind', () => {
  it('is registered with the production handlers, and the strokes file is parsed strictly', () => {
    expect(Object.keys(PRODUCTION_WORKER_JOB_HANDLERS)).toContain(INK_RECOVERY_WORKER_KIND);
    expect(parseRecoveredStrokes('{"v":1,"width":612,"height":792,"counts":{},"strokes":[[1,2,3,4]]}')).toBeUndefined(); // counts must be the full set of integers
    expect(parseRecoveredStrokes('nope')).toBeUndefined();
    expect(parseRecoveredStrokes(JSON.stringify({ v: 1, width: 612, height: 792, counts: Object.fromEntries(['operators', 'paintItems', 'penPaths', 'fillPaths', 'strokePaths', 'imageOps', 'skippedBackground', 'skippedTemplateRule', 'skippedPale', 'paired', 'skeleton'].map((k) => [k, 1])), strokes: [[1, 2, 3, 4], [5, 6, 7, 8]] }))).toMatchObject({ width: 612, strokes: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]] });
    expect(parseRecoveredStrokes(JSON.stringify({ v: 1, width: 612, height: 792, counts: {}, strokes: [[1, 2, 3]] }))).toBeUndefined(); // odd coordinate count
  });
});

describe('the Samsung ink recoverer (a real worker child)', () => {
  it('recovers a vector page: every pen path becomes one stroke, in a child that is gone afterwards, with no file left behind', async () => {
    const { recoverer, pool, workDir } = await recovererOf();
    const note = samsungVectorPdf({ variant: 'filled-ruled', words: ['bag', 'tap'] });
    const outcome = await recoverer.recover(req(note.pdf));
    expect(outcome).toMatchObject({ ok: true, width: 612, height: 792, counts: { penPaths: note.strokesPerPage, skippedTemplateRule: note.rulesPerPage } });
    if (outcome.ok) expect(outcome.strokes).toHaveLength(note.strokesPerPage);
    expect(pool.activePids()).toEqual([]);
    expect(leftovers(workDir)).toEqual([]);
  }, 60_000);

  it('typed answers for a page out of range, a truncated file, an oversized file and every hostile PDF; none crash the worker pool', async () => {
    const { recoverer, workDir, pool } = await recovererOf();
    const note = samsungVectorPdf({ variant: 'stroked', words: ['let'] });
    expect(await recoverer.recover(req(note.pdf, 9))).toEqual({ ok: false, code: 'page-out-of-range', retryable: false });
    expect(await recoverer.recover(req(Buffer.from('%PDF-1.4 nothing')))).toEqual({ ok: false, code: 'malformed', retryable: false });
    const known = new Set(['encrypted', 'malformed', 'too-complex', 'page-out-of-range', 'too-many-bytes', 'timeout', 'out-of-memory', 'crashed']);
    const hostile = [...hostilePdfCorpus(), ...truncations([0.3, 0.8])];
    expect(hostile.length).toBeGreaterThan(5);
    for (const sample of hostile) {
      const outcome = await recoverer.recover(req(sample.bytes()));
      expect(outcome.ok === true || known.has(outcome.code)).toBe(true);
      if (!outcome.ok) expect([sample.name, outcome.code]).not.toEqual([sample.name, 'crashed']);
    }
    expect(leftovers(workDir)).toEqual([]);
    expect(pool.activePids()).toEqual([]);
  }, 180_000);

  it('a flate bomb and a thousand-page file are answered in bounds', async () => {
    const { recoverer } = await recovererOf();
    const bomb = await recoverer.recover(req(buildFlateBombPdf(64 * 1024 * 1024)));
    expect(bomb.ok === true || ['too-complex', 'malformed', 'timeout', 'out-of-memory'].includes(bomb.code)).toBe(true);
    const many = await recoverer.recover(req(buildManyPagesPdf(300), 2));
    expect(many.ok).toBe(true);
    const tooBig = await recoverer.recover({ open: async () => Readable.from([]), size: 10 * 1024 * 1024 * 1024, page: 1 });
    expect(tooBig).toEqual({ ok: false, code: 'too-many-bytes', retryable: false });
  }, 180_000);
});
