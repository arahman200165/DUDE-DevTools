import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerPool } from '../../workers/worker-pool.js';
import type { WorkerPool, WorkerRunRequest } from '../../workers/worker-pool.js';
import { assemble, buildFixturePdf } from '../processing/pdf-fixtures.js';
import { OCR_MAX_PIXELS } from './ocr-limits.js';
import { PDF_RENDER_WORKER_KIND } from './pdf-render-worker.js';
import { createPdfPageRenderer, locatePdfCanvasRoot } from './pdf-page-renderer.js';
import { buildScannedPdf, renderTextGray } from './text-image-fixture.js';
import { buildTestOcrBundle, testOcrCommand } from './test-ocr-bundle.js';

/** The real render worker: a child process running the real pdf.js and the real `@napi-rs/canvas`, through the real worker pool (Milestone 986). */
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
let bundle = '';
const pools: WorkerPool[] = [];
beforeAll(async () => { bundle = await buildTestOcrBundle(); }, 120_000);
afterAll(async () => { for (const pool of pools) await pool.shutdown(); });

async function rendererOf(canvasRoot: string | undefined) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ss-render-'));
  const pool = createWorkerPool({ scratchRoot: path.join(base, 'workers'), command: testOcrCommand(bundle), crashBackoff: { baseMs: 1, maxMs: 5 }, size: 1 });
  await pool.start();
  pools.push(pool);
  const calls: WorkerRunRequest[] = [];
  const workers = { run: async (request: WorkerRunRequest, options?: Parameters<WorkerPool['run']>[1]) => { calls.push(request); return pool.run(request, options); }, shutdown: () => pool.shutdown() };
  return { calls, pool, renderer: createPdfPageRenderer({ workers, workDir: path.join(base, 'work'), canvasRoot }) };
}
const request = (bytes: Uint8Array, page: number) => ({ open: async () => Readable.from([Buffer.from(bytes)]), size: bytes.length, page });
const sizeOf = (png: Buffer): { width: number; height: number } => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
const withCanvas = locatePdfCanvasRoot({ scriptPath: path.join(ROOT, 'dist', 'hub', 'main.js') }) === undefined ? it.skip : it;

describe('the PDF page renderer (a real worker child)', () => {
  it('runs in the 512 MB class under a wall-clock kill, and registers its worker kind', async () => {
    expect(PDF_RENDER_WORKER_KIND).toBe('ocr.render-pdf-page');
    const { renderer, calls } = await rendererOf(undefined);
    await renderer.render(request(buildScannedPdf([renderTextGray('A', 3)]), 1));
    expect(calls[0]).toMatchObject({ kind: PDF_RENDER_WORKER_KIND, memoryLimitMb: 512, timeoutMs: 90_000 });
  }, 60_000);

  it('a scanned page is lifted out of the PDF without any canvas (a Hub without the rendering component still reads scans)', async () => {
    const { renderer, pool } = await rendererOf(undefined);
    const gray = renderTextGray('SCANNED PAGE', 5);
    const outcome = await renderer.render(request(buildScannedPdf([gray]), 1));
    expect(outcome).toMatchObject({ ok: true, mode: 'scanned', width: gray.width, height: gray.height, reducedResolution: false });
    expect(pool.activePids()).toEqual([]);
  }, 60_000);

  it('any other page needs the rendering component when there is none: a typed, non-retryable answer, not a crash', async () => {
    const { renderer } = await rendererOf(undefined);
    expect(await renderer.render(request(buildFixturePdf({ pages: [{}] }), 1))).toEqual({ ok: false, code: 'needs-canvas', retryable: false });
  }, 60_000);

  withCanvas('draws a vector page on the real canvas at 300 DPI, and a page past 25 MP is scaled down before drawing and flagged reduced', async () => {
    const { renderer } = await rendererOf(ROOT);
    const letter = await renderer.render(request(buildFixturePdf({ pages: [{}] }), 1));
    expect(letter).toMatchObject({ ok: true, mode: 'rendered', reducedResolution: false });
    if (letter.ok) expect(sizeOf(letter.png)).toEqual({ width: Math.ceil(612 * (300 / 72)), height: Math.ceil(792 * (300 / 72)) });
    const big = Buffer.from(buildFixturePdf({ pages: [{}] }).toString('latin1').replace('/MediaBox [0 0 612 792]', '/MediaBox [0 0 1500 1500]'), 'latin1');
    const capped = await renderer.render(request(big, 1));
    expect(capped).toMatchObject({ ok: true, mode: 'rendered', reducedResolution: true });
    if (capped.ok) expect(capped.width * capped.height).toBeLessThanOrEqual(OCR_MAX_PIXELS);
  }, 60_000);

  it('encrypted and damaged files are typed refusals through the real child', async () => {
    const { renderer } = await rendererOf(undefined);
    const objects = [
      Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'), Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'), Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'),
      Buffer.from(`<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`),
    ];
    const encrypted = Buffer.from(assemble(objects, 1).toString('latin1').replace('/Root 1 0 R', `/Root 1 0 R /Encrypt 4 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`), 'latin1');
    expect(await renderer.render(request(encrypted, 1))).toEqual({ ok: false, code: 'encrypted', retryable: false });
    expect(await renderer.render(request(Buffer.from('not a pdf'), 1))).toEqual({ ok: false, code: 'malformed', retryable: false });
  }, 60_000);

  it('locates the side folder beside the executable in the installed Hub and the repository root from a build, and nothing when it is not there', () => {
    const present = (file: string): boolean => file.includes(`pdf-canvas${path.sep}node_modules`);
    expect(locatePdfCanvasRoot({ sea: true, execPath: path.join('C:', 'Hub', 'dude-devtools-hub.exe'), exists: present })).toBe(path.join('C:', 'Hub', 'pdf-canvas'));
    expect(locatePdfCanvasRoot({ sea: true, execPath: path.join('C:', 'Hub', 'dude-devtools-hub.exe'), exists: () => false })).toBeUndefined();
    expect(locatePdfCanvasRoot({ sea: false, scriptPath: path.join(ROOT, 'dist', 'hub', 'main.js'), exists: () => true })).toBe(ROOT);
  });
});
