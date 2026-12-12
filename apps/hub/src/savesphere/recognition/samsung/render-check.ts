import { PDF_MAX_PAGES } from '../../processing/pdf-extract.js';
import { loadPdfCanvas, renderPdfPage } from '../pdf-page-render.js';
import { recoverPdfPageInk } from './ink-recovery-page.js';

/**
 * The Samsung Notes render check (32-SS4, Milestone 987; PD-231): renders EVERY page of a PDF with pdf.js and records COUNTS ONLY: the page count, each page's size, the render outcome, blank-page anomalies and the vector recovery counts
 * (paint paths, pen paths, skipped classes, strokes and points, how outlines were recovered). It never returns, prints or logs any text, path coordinate or page content, and keeps no file name. It runs on the synthetic
 * fixtures in a spec; the run on the owner's REAL Samsung Notes exports is a guided acceptance step (OWED-LIVE-PASS, `scripts/samsung-render-check.mjs`), and nothing here claims a real export works.
 *
 * - **Render.** The page goes through the M986 renderer (`renderPdfPage`) at a low resolution (36 DPI by default, the same caps), on the canvas package when it is installed; without it the outcome is `needs-canvas` and a scanned page still lifts.
 * - **Blank page anomaly.** A page with no text layer (fewer than 3 non-space characters), no image and no pen path (everything painted is background, a template rule or a pale hairline, or nothing) is blank: either an empty page or a page whose ink the
 *   recovery cannot see (a dark template, a clipped page). The count is the signal; the owner compares it with the pages they know are empty.
 */
export const RENDER_CHECK_DPI = 36;

export interface PageCheck {
  page: number;
  widthPt: number;
  heightPt: number;
  textChars: number;
  /** `ok`, `needs-canvas`, or the closed refusal code; `not-run` when the render was skipped. */
  render: string;
  /** Recovery refusal (`too-complex`, ...) when the page could not be recovered; undefined when it was. */
  recoveryRefused?: string;
  imageOps: number;
  paintItems: number;
  penPaths: number;
  skipped: { background: number; templateRule: number; pale: number };
  strokes: number;
  points: number;
  paired: number;
  skeleton: number;
  blank: boolean;
}

export interface FileCheck {
  fileBytes: number;
  /** False when the file could not be opened (`reason` is a closed code). */
  opened: boolean;
  reason?: string;
  pageCount: number;
  pages: PageCheck[];
  totals: { textLayerPages: number; imageOnlyPages: number; vectorInkPages: number; strokePages: number; blankPages: number; renderFailures: number; recoveryRefused: number; strokes: number; points: number; penPaths: number };
}

export interface RenderCheckOptions {
  /** Where `@napi-rs/canvas` resolves from; undefined renders nothing but scanned pages. */
  canvasRoot?: string | undefined;
  render?: boolean;
  dpi?: number;
  /** Stop after this many pages (default the extractor's page cap). */
  maxPages?: number;
}

export async function renderCheckPdf(bytes: Uint8Array, options: RenderCheckOptions = {}): Promise<FileCheck> {
  const totals: FileCheck['totals'] = { textLayerPages: 0, imageOnlyPages: 0, vectorInkPages: 0, strokePages: 0, blankPages: 0, renderFailures: 0, recoveryRefused: 0, strokes: 0, points: 0, penPaths: 0 };
  const first = await recoverPdfPageInk({ bytes, page: 1, countText: true });
  if (!first.ok && first.pageCount === undefined) return { fileBytes: bytes.length, opened: false, reason: first.reason, pageCount: 0, pages: [], totals };
  const pageCount = Math.min(first.ok ? first.pageCount : (first.pageCount ?? 0), options.maxPages ?? PDF_MAX_PAGES);
  const canvas = options.render === false ? undefined : loadPdfCanvas(options.canvasRoot);
  const pages: PageCheck[] = [];
  for (let page = 1; page <= pageCount; page += 1) {
    const r = page === 1 ? first : await recoverPdfPageInk({ bytes, page, countText: true });
    let render = 'not-run';
    if (options.render !== false) {
      try {
        const drawn = await renderPdfPage({ bytes, page, canvas: canvas ?? null, dpi: options.dpi ?? RENDER_CHECK_DPI });
        render = drawn.ok ? 'ok' : drawn.reason;
      } catch { render = 'render-failed'; }
    }
    const check: PageCheck = r.ok
      ? {
        page, widthPt: Math.round(r.width), heightPt: Math.round(r.height), textChars: r.textChars, render, imageOps: r.counts.imageOps, paintItems: r.counts.paintItems, penPaths: r.counts.penPaths,
        skipped: { background: r.counts.skippedBackground, templateRule: r.counts.skippedTemplateRule, pale: r.counts.skippedPale }, strokes: r.strokes.length,
        points: r.strokes.reduce((n, s) => n + s.length, 0), paired: r.counts.paired, skeleton: r.counts.skeleton, blank: r.textChars < 3 && r.counts.imageOps === 0 && r.counts.penPaths === 0,
      }
      : {
        page, widthPt: 0, heightPt: 0, textChars: 0, render, recoveryRefused: r.reason, imageOps: 0, paintItems: 0, penPaths: 0, skipped: { background: 0, templateRule: 0, pale: 0 }, strokes: 0, points: 0, paired: 0, skeleton: 0, blank: false,
      };
    pages.push(check);
    if (check.textChars >= 3) totals.textLayerPages += 1;
    if (check.textChars < 3 && check.paintItems === 0 && check.imageOps > 0) totals.imageOnlyPages += 1;
    if (check.paintItems > 0) totals.vectorInkPages += 1;
    if (check.strokes > 0) totals.strokePages += 1;
    if (check.blank) totals.blankPages += 1;
    if (check.render !== 'ok' && check.render !== 'not-run' && check.render !== 'needs-canvas') totals.renderFailures += 1;
    if (check.recoveryRefused !== undefined) totals.recoveryRefused += 1;
    totals.strokes += check.strokes;
    totals.points += check.points;
    totals.penPaths += check.penPaths;
  }
  return { fileBytes: bytes.length, opened: true, pageCount, pages, totals };
}
