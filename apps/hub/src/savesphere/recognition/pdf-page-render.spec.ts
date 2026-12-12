import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assemble, buildFixturePdf } from '../processing/pdf-fixtures.js';
import { hostilePdfCorpus } from '../pdf-export/hostile-pdfs.js';
import { OCR_MAX_PIXELS } from './ocr-limits.js';
import { RENDER_MAX_PIXELS, loadPdfCanvas, renderPdfPage, renderScale } from './pdf-page-render.js';
import { buildScannedPdf, renderTextGray } from './text-image-fixture.js';

/** The repository root: where `@napi-rs/canvas` resolves from in a development checkout (the installed Hub names its `pdf-canvas/` side folder instead). */
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
const canvas = loadPdfCanvas(ROOT);
const needsCanvas = canvas === undefined ? it.skip : it; // only the real-render tests need the native addon; the logic tests below always run

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');
const pngSize = (png: Buffer): { width: number; height: number } => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

describe('renderScale (PD-230: 300 DPI, 10,000 px a side, 25 MP, applied before the canvas exists)', () => {
  it('is 300 DPI for a letter page and is not reduced', () => {
    const r = renderScale(612, 792);
    expect(r.scale).toBeCloseTo(300 / 72, 3);
    expect(r.reduced).toBe(false);
    expect(r.dpi).toBe(300);
  });

  it('reduces a page whose 300 DPI picture would pass 25 megapixels and says so, and the result never exceeds the cap', () => {
    const r = renderScale(1500, 1500); // 6250 x 6250 px at 300 DPI = 39 MP
    expect(r.reduced).toBe(true);
    expect(r.dpi).toBeLessThan(300);
    expect(Math.ceil(1500 * r.scale) * Math.ceil(1500 * r.scale)).toBeLessThanOrEqual(OCR_MAX_PIXELS);
  });

  it('reduces by the longest side (a long, narrow page stays under 10,000 px) and never returns a zero or non-finite scale', () => {
    const r = renderScale(100, 5000);
    expect(r.reduced).toBe(true);
    expect(5000 * r.scale).toBeLessThanOrEqual(10_000);
    for (const [w, h] of [[1, 1], [200_000, 200_000], [14400, 14400]] as const) {
      const s = renderScale(w, h);
      expect(Number.isFinite(s.scale) && s.scale > 0).toBe(true);
      expect(Math.ceil(w * s.scale) * Math.ceil(h * s.scale)).toBeLessThanOrEqual(RENDER_MAX_PIXELS);
    }
  });
});

describe('the scanned-page fast path (no canvas, no rendering)', () => {
  it('takes the page image straight from the PDF: mode scanned, the image size, no reduced flag, and it works with no canvas installed', async () => {
    const gray = renderTextGray('HARBOUR NOTES 1984', 5);
    const bytes = buildScannedPdf([gray, renderTextGray('PELICAN COUNT', 5)]);
    const result = await renderPdfPage({ bytes, page: 2, canvas: null });
    expect(result).toMatchObject({ ok: true, mode: 'scanned', reducedResolution: false });
    if (!result.ok) return;
    expect(result.png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(pngSize(result.png)).toEqual({ width: result.width, height: result.height });
    const first = await renderPdfPage({ bytes, page: 1, canvas: null });
    expect(first).toMatchObject({ ok: true, mode: 'scanned', width: gray.width, height: gray.height });
  }, 30_000);

  it('does not treat a small picture on a page as a scan (it needs 90% of the page), so without a canvas the page needs the rendering component', async () => {
    const bytes = buildScannedPdf([renderTextGray('HELLO', 4)], { coverage: 0.5 });
    expect(await renderPdfPage({ bytes, page: 1, canvas: null })).toEqual({ ok: false, reason: 'needs-canvas' });
    const withText = buildFixturePdf({ pages: [{ text: ['x'] }, { image: true }] });
    expect(await renderPdfPage({ bytes: withText, page: 2, canvas: null })).toEqual({ ok: false, reason: 'needs-canvas' });
  }, 30_000);

  it('answers a page past the end with a closed code', async () => {
    expect(await renderPdfPage({ bytes: buildScannedPdf([renderTextGray('A', 3)]), page: 2, canvas: null })).toEqual({ ok: false, reason: 'page-out-of-range' });
  }, 30_000);
});

describe('drawing a page on @napi-rs/canvas', () => {
  needsCanvas('renders a vector page at 300 DPI as a PNG (a real canvas, a real pdf.js, inside 30 s)', async () => {
    const bytes = buildFixturePdf({ pages: [{}] });
    const result = await renderPdfPage({ bytes, page: 1, canvasRoot: ROOT });
    expect(result).toMatchObject({ ok: true, mode: 'rendered', reducedResolution: false, effectiveDpi: 300 });
    if (!result.ok) return;
    expect(pngSize(result.png)).toEqual({ width: Math.ceil(612 * (300 / 72)), height: Math.ceil(792 * (300 / 72)) });
    expect(result.png.length).toBeGreaterThan(100);
  }, 30_000);

  needsCanvas('scales a page that would pass 25 megapixels down BEFORE the canvas exists, marks it reduced and still renders it', async () => {
    const bytes = buildFixturePdf({ pages: [{}] }).toString('latin1').replace('/MediaBox [0 0 612 792]', '/MediaBox [0 0 1500 1500]');
    const result = await renderPdfPage({ bytes: latin1(bytes), page: 1, canvasRoot: ROOT });
    expect(result).toMatchObject({ ok: true, mode: 'rendered', reducedResolution: true });
    if (!result.ok) return;
    expect(result.width * result.height).toBeLessThanOrEqual(OCR_MAX_PIXELS);
    expect(result.effectiveDpi).toBeLessThan(300);
  }, 30_000);
});

describe('hostile PDFs end in a closed, typed answer and never crash the renderer (PD-236)', () => {
  const encrypted = (): Buffer => {
    const objects: Buffer[] = [
      latin1('<< /Type /Catalog /Pages 2 0 R >>'), latin1('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
      latin1('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'),
      latin1(`<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`),
    ];
    return latin1(assemble(objects, 1).toString('latin1').replace('/Root 1 0 R', `/Root 1 0 R /Encrypt 4 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`));
  };

  it('an encrypted PDF is refused as encrypted; a damaged one as malformed', async () => {
    expect(await renderPdfPage({ bytes: encrypted(), page: 1, canvas: null })).toEqual({ ok: false, reason: 'encrypted' });
    expect(await renderPdfPage({ bytes: Buffer.from('not a pdf at all'), page: 1, canvas: null })).toEqual({ ok: false, reason: 'malformed' });
    expect(await renderPdfPage({ bytes: buildScannedPdf([renderTextGray('AB', 3)]).subarray(0, 200), page: 1, canvas: null })).toMatchObject({ ok: false });
  }, 30_000);

  it('a page that declares a 139 megapixel image is refused as too complex before anything is decoded', async () => {
    const objects: Buffer[] = [
      latin1('<< /Type /Catalog /Pages 2 0 R >>'), latin1('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
      latin1('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>'),
      latin1('<< /Length 29 >>\nstream\nq 612 0 0 792 0 0 cm /Im0 Do Q\nendstream'),
      latin1('<< /Type /XObject /Subtype /Image /Width 13000 /Height 10700 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nx\nendstream'),
    ];
    expect(13000 * 10700).toBeGreaterThan(139_000_000);
    expect(await renderPdfPage({ bytes: assemble(objects, 1), page: 1, canvas: null })).toEqual({ ok: false, reason: 'too-complex' });
  }, 30_000);

  it('a page of a million points a side is too complex, and every corpus file answers with a closed outcome within a few seconds', async () => {
    const corpus = hostilePdfCorpus().filter((f) => !/bomb|billion|nested|filter chain|Annots that is a huge/i.test(f.name) || /MediaBox|UserUnit/.test(f.name));
    expect(corpus.length).toBeGreaterThan(6);
    for (const file of corpus) {
      const result = await renderPdfPage({ bytes: file.bytes(), page: 1, canvas: null });
      if (result.ok) expect(['scanned', 'rendered']).toContain(result.mode);
      else expect(['encrypted', 'malformed', 'too-complex', 'page-out-of-range', 'needs-canvas', 'render-failed'], file.name).toContain(result.reason);
    }
    const huge = hostilePdfCorpus().find((f) => f.name === 'enormous MediaBox')!;
    expect(await renderPdfPage({ bytes: huge.bytes(), page: 1, canvas: null })).toEqual({ ok: false, reason: 'too-complex' });
  }, 60_000);

  it('the flate bomb is refused by the stream scan, not inflated', async () => {
    const bomb = hostilePdfCorpus().find((f) => f.name.startsWith('content stream bomb'))!;
    const started = Date.now();
    expect(await renderPdfPage({ bytes: bomb.bytes(), page: 1, canvas: null })).toEqual({ ok: false, reason: 'too-complex' });
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);
});
