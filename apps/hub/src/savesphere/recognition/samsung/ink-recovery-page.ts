import { scanPdfStreams } from '../../processing/pdf-extract.js';
import { RENDER_MAX_PAGE_POINTS } from '../pdf-page-render.js';
import { RecoveryLimitError, recoverPageInk } from './ink-recovery.js';
import type { RecoverPageInput, RecoveredPageInk, RecoveryLimits } from './ink-recovery.js';

/**
 * One PDF page through pdf.js to recovered strokes (32-SS4, Milestone 987; PD-231, PD-236). It runs inside the recovery worker child (`ink-recovery-worker.ts`) and in specs and the render-check harness. pdf.js needs no canvas
 * for this: only the operator list is read. Hostile files are closed answers, never a throw: the Flate pre-scan refuses a decompression bomb, `encrypted`, `malformed` and `page-out-of-range` come from the open, a page whose size is
 * not a finite number inside the PDF limits is `too-complex`, and a page that crosses a recovery ceiling (`RecoveryLimitError`) is `too-complex` as well (the caller then reads the rendered image instead).
 */
export type RecoverRefusal = 'encrypted' | 'malformed' | 'too-complex' | 'page-out-of-range';

export type PdfPageInk =
  | ({ ok: true } & RecoveredPageInk & { textChars: number; pageCount: number })
  | { ok: false; reason: RecoverRefusal; pageCount?: number };

export interface RecoverPdfPageInput {
  bytes: Uint8Array;
  /** 1-based. */
  page: number;
  limits?: RecoveryLimits;
  now?: () => number;
  method?: RecoverPageInput['method'];
  /** Whether to count the text-layer characters of the page (the render-check harness wants it; the worker does not). */
  countText?: boolean;
}

export async function recoverPdfPageInk(input: RecoverPdfPageInput): Promise<PdfPageInk> {
  const { bytes } = input;
  if (!scanPdfStreams(bytes)) return { ok: false, reason: 'too-complex' };
  // pdf.js reports through `console.log` (stdout is a worker's protocol channel): silenced while it loads and runs.
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const quiet = (): void => undefined;
  console.log = quiet; console.warn = quiet; console.error = quiet; console.info = quiet;
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    (globalThis as Record<string, unknown>)['pdfjsWorker'] ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, enableXfa: false,
      disableAutoFetch: true, disableStream: true, disableRange: true, verbosity: 0,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'PasswordException') return { ok: false, reason: 'encrypted' };
      return { ok: false, reason: 'malformed' };
    }
    try {
      const pageCount = doc.numPages;
      if (!Number.isInteger(pageCount) || pageCount < 1) return { ok: false, reason: 'malformed' };
      if (!Number.isInteger(input.page) || input.page < 1 || input.page > pageCount) return { ok: false, reason: 'page-out-of-range', pageCount };
      let page;
      try { page = await doc.getPage(input.page); } catch { return { ok: false, reason: 'malformed', pageCount }; }
      try {
        const view = page.view as number[];
        const widthPt = Math.abs((view[2] ?? 0) - (view[0] ?? 0));
        const heightPt = Math.abs((view[3] ?? 0) - (view[1] ?? 0));
        if (![widthPt, heightPt].every((v) => Number.isFinite(v) && v >= 1 && v <= RENDER_MAX_PAGE_POINTS)) return { ok: false, reason: 'too-complex', pageCount };
        const viewport = page.getViewport({ scale: 1 });
        let ops;
        try { ops = await page.getOperatorList(); } catch { return { ok: false, reason: 'malformed', pageCount }; }
        let textChars = 0;
        if (input.countText === true) {
          try { textChars = (await page.getTextContent()).items.reduce((c, item) => c + String((item as { str?: unknown }).str ?? '').replace(/\s/g, '').length, 0); } catch { textChars = 0; }
        }
        try {
          const recovered = recoverPageInk({
            ops: ops as unknown as RecoverPageInput['ops'], OPS: pdfjs.OPS as unknown as Record<string, number>,
            viewport: { width: viewport.width, height: viewport.height, transform: viewport.transform as number[] },
            ...(input.limits === undefined ? {} : { limits: input.limits }), ...(input.now === undefined ? {} : { now: input.now }), ...(input.method === undefined ? {} : { method: input.method }),
          });
          return { ok: true, ...recovered, textChars, pageCount };
        } catch (error) {
          if (error instanceof RecoveryLimitError) return { ok: false, reason: 'too-complex', pageCount };
          throw error;
        }
      } finally {
        page.cleanup();
      }
    } finally {
      await task.destroy().catch(() => undefined);
    }
  } finally {
    console.log = saved.log; console.warn = saved.warn; console.error = saved.error; console.info = saved.info;
  }
}
