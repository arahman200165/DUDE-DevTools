import { Readable } from 'node:stream';
import { extractDocumentText } from '../processing/document-extract.js';
import type { DocumentExtractor, DocumentRequest } from '../processing/document-extractor.js';
import { renderPdfPage } from './pdf-page-render.js';
import type { PdfPageRenderer, RenderFailureCode, RenderOutcome } from './pdf-page-renderer.js';
import { recoverPdfPageInk } from './samsung/ink-recovery-page.js';
import { parseRecoveredStrokes } from './samsung/ink-recoverer.js';
import type { InkPageRecoverer, RecoverRequest } from './samsung/ink-recoverer.js';

/**
 * Spec support (32-SS4, Milestone 989): the worker-side logic of the text extractor, the page renderer (no canvas: a scan is read from its page image, any other page "needs the rendering component") and the Samsung
 * recoverer, run IN-PROCESS so a Hub-level spec needs no child process. The child-process versions have their own specs (`pdf-page-renderer.spec.ts`, `ink-recoverer.spec.ts`). Never imported by production code.
 */
const readAll = async (open: () => Promise<Readable>): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of await open()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

export const inProcessExtractor = (): DocumentExtractor => async (request: DocumentRequest) => {
  const result = await extractDocumentText({ kind: request.type.kind, bytes: await readAll(() => request.open()), ...(request.type.kind === 'pdf' ? {} : { encoding: request.type.encoding }), ...(request.type.kind === 'code' && request.type.language !== undefined ? { language: request.type.language } : {}) } as Parameters<typeof extractDocumentText>[0]);
  if (!result.ok) return { ok: false, reason: result.reason, retryable: false };
  const { ok: _ok, ...document } = result;
  return { ok: true, document };
};

export const inProcessRenderer = (): PdfPageRenderer => ({
  async render(request): Promise<RenderOutcome> {
    const result = await renderPdfPage({ bytes: await readAll(() => request.open()), page: request.page, canvas: null });
    return result.ok ? { ok: true, png: result.png, mode: result.mode, width: result.width, height: result.height, reducedResolution: result.reducedResolution } : { ok: false, code: result.reason as RenderFailureCode, retryable: false };
  },
});

export const inProcessRecoverer = (): InkPageRecoverer => ({
  async recover(request: RecoverRequest) {
    const r = await recoverPdfPageInk({ bytes: await readAll(() => request.open()), page: request.page });
    if (!r.ok) return { ok: false, code: r.reason, retryable: false };
    const wire = parseRecoveredStrokes(JSON.stringify({ v: 1, width: r.width, height: r.height, counts: r.counts, strokes: r.strokes.map((s) => s.flatMap(([x, y]) => [x, y])) }));
    return wire === undefined ? { ok: false, code: 'too-complex', retryable: false } : { ok: true, ...wire };
  },
});
