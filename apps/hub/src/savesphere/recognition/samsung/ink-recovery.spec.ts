import { describe, expect, it } from 'vitest';
import { assemble, buildFixturePdf } from '../../processing/pdf-fixtures.js';
import { RECOVERY_LIMITS, RecoveryLimitError, createBudget, outlineToStrokes, pairCentreline, walkPaintItems } from './ink-recovery.js';
import { recoverPdfPageInk } from './ink-recovery-page.js';
import { contentStreamPdf, samsungVectorPdf } from './samsung-vector-fixtures.js';

/** Milestone 987 (PD-231, PD-236): recovery on each fixture class, with CER-free structural assertions (counts, never text). */
const recover = async (bytes: Uint8Array, over: Partial<Parameters<typeof recoverPdfPageInk>[0]> = {}) => {
  const r = await recoverPdfPageInk({ bytes, page: 1, ...over });
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r;
};
const pointsOf = (strokes: ReadonlyArray<ReadonlyArray<unknown>>): number => strokes.reduce((sum, s) => sum + s.length, 0);

describe('vector ink recovery on the synthetic Samsung-like pages', () => {
  it('filled outlines: one stroke per pen path (paired, no skeleton), the white page skipped, every stroke on the page in order', async () => {
    const note = samsungVectorPdf({ variant: 'filled' });
    const r = await recover(note.pdf);
    expect(r.counts.penPaths).toBe(note.strokesPerPage);
    expect(r.counts.fillPaths).toBe(note.strokesPerPage);
    expect(r.strokes).toHaveLength(note.strokesPerPage);
    expect(r.counts.paired).toBe(note.strokesPerPage);
    expect(r.counts.skeleton).toBe(0);
    expect(r.counts.skippedBackground).toBe(1);
    expect(r.counts.skippedTemplateRule).toBe(0);
    expect(r.counts.imageOps).toBe(0);
    expect(r.width).toBe(612);
    expect(r.height).toBe(792);
    for (const s of r.strokes) for (const [x, y] of s) { expect(x).toBeGreaterThan(0); expect(x).toBeLessThan(612); expect(y).toBeGreaterThan(0); expect(y).toBeLessThan(792); }
    // File order: the first word's strokes come before the last word's (a top-left origin: smaller y is higher on the page).
    expect(r.strokes[0]![0]![1]).toBeLessThan(r.strokes[r.strokes.length - 1]![0]![1]);
  });

  it('filled outlines on ruled paper: every rule and the page rectangle are skipped and no ink is lost', async () => {
    const plain = await recover(samsungVectorPdf({ variant: 'filled' }).pdf);
    const note = samsungVectorPdf({ variant: 'filled-ruled' });
    const r = await recover(note.pdf);
    expect(note.rulesPerPage).toBeGreaterThan(20);
    expect(r.counts.skippedTemplateRule).toBe(note.rulesPerPage);
    expect(r.counts.skippedBackground).toBe(1);
    expect(r.counts.penPaths).toBe(note.strokesPerPage);
    expect(r.strokes).toHaveLength(plain.strokes.length);
    expect(pointsOf(r.strokes)).toBe(pointsOf(plain.strokes));
  });

  it('stroked polylines: the path IS the stroke, one stroke per pen path', async () => {
    const note = samsungVectorPdf({ variant: 'stroked' });
    const r = await recover(note.pdf);
    expect(r.counts.penPaths).toBe(note.strokesPerPage);
    expect(r.counts.strokePaths).toBe(note.strokesPerPage);
    expect(r.counts.fillPaths).toBe(0);
    expect(r.strokes).toHaveLength(note.strokesPerPage);
    expect(r.counts.paired + r.counts.skeleton).toBe(0);
    expect(Math.min(...r.strokes.map((s) => s.length))).toBeGreaterThan(5);
  });

  it('the skeleton fallback recovers a filled outline when forced (the generic method), at about one stroke per outline', async () => {
    const note = samsungVectorPdf({ variant: 'filled', words: ['tap'] });
    const r = await recover(note.pdf, { method: 'skeleton' });
    expect(r.counts.skeleton).toBe(note.strokesPerPage);
    expect(r.counts.paired).toBe(0);
    expect(r.strokes.length).toBeGreaterThanOrEqual(note.strokesPerPage);
    expect(r.strokes.length).toBeLessThanOrEqual(note.strokesPerPage * 2);
    expect(r.strokes.every((s) => s.length >= 2)).toBe(true);
  }, 60_000);

  it('a raster-only note page (the importer fixture) has no paths and no strokes', async () => {
    const r = await recover(buildFixturePdf({ pages: [{ image: true }] }));
    expect(r.counts).toMatchObject({ paintItems: 0, penPaths: 0, imageOps: 1 });
    expect(r.strokes).toEqual([]);
  });

  it('light hairlines are pale and a dark short stroke is ink: classes are counted, never lost silently', async () => {
    const r = await recover(contentStreamPdf(['0.9 0.9 0.9 RG 0.4 w 10 10 m 100 12 l S\n0 0 0 RG 2 w 100 100 m 120 130 l 140 100 l S\n']));
    expect(r.counts).toMatchObject({ skippedPale: 1, penPaths: 1, strokePaths: 1 });
    expect(r.strokes).toHaveLength(1);
  });

  it('every page of a multi-page note recovers (the page number picks the page)', async () => {
    const note = samsungVectorPdf({ variant: 'stroked', pages: 3, words: ['let'] });
    for (const page of [1, 2, 3]) expect((await recover(note.pdf, { page })).strokes).toHaveLength(note.strokesPerPage);
    expect(await recoverPdfPageInk({ bytes: note.pdf, page: 4 })).toMatchObject({ ok: false, reason: 'page-out-of-range' });
  });
});

describe('recovery bounds and hostile pages (PD-236): a closed typed answer, never a hang or a crash', () => {
  it('too many paint items, too many strokes, too many points and an expired clock each throw one typed error', async () => {
    const stroked = samsungVectorPdf({ variant: 'stroked' }).pdf;
    expect(await recoverPdfPageInk({ bytes: stroked, page: 1, limits: { ...RECOVERY_LIMITS, maxPaintItems: 5 } })).toEqual({ ok: false, reason: 'too-complex', pageCount: 1 });
    expect(await recoverPdfPageInk({ bytes: stroked, page: 1, limits: { ...RECOVERY_LIMITS, maxStrokes: 3 } })).toMatchObject({ ok: false, reason: 'too-complex' });
    expect(await recoverPdfPageInk({ bytes: stroked, page: 1, limits: { ...RECOVERY_LIMITS, maxStrokePoints: 50 } })).toMatchObject({ ok: false, reason: 'too-complex' });
    expect(await recoverPdfPageInk({ bytes: stroked, page: 1, limits: { ...RECOVERY_LIMITS, maxPathPoints: 20 } })).toMatchObject({ ok: false, reason: 'too-complex' });
    let t = 0;
    expect(await recoverPdfPageInk({ bytes: stroked, page: 1, now: () => (t += 10_000) })).toMatchObject({ ok: false, reason: 'too-complex' });
    expect(() => walkPaintItems({ fnArray: new Array(10).fill(0), argsArray: [] }, {}, [1, 0, 0, 1, 0, 0], createBudget({ ...RECOVERY_LIMITS, maxOperators: 5 }))).toThrow(RecoveryLimitError);
  });

  it('a huge raster for one outline is refused before it is allocated', () => {
    const item = { kind: 'fill' as const, color: [0, 0, 0] as const, width: 0, order: 0, subs: [{ closed: true, pts: [[0, 0], [10000, 0], [10000, 10000], [0, 10000]] as Array<readonly [number, number]> }] };
    expect(() => outlineToStrokes(item, createBudget(), { method: 'skeleton' })).toThrow(RecoveryLimitError);
    expect(pairCentreline(item, 1)).toBeNull();
  });

  it('encrypted, damaged, empty and non-PDF files are typed refusals', async () => {
    const objects = [
      Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'), Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'), Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'),
      Buffer.from(`<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`),
    ];
    const encrypted = Buffer.from(assemble(objects, 1).toString('latin1').replace('/Root 1 0 R', `/Root 1 0 R /Encrypt 4 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`), 'latin1');
    expect(await recoverPdfPageInk({ bytes: encrypted, page: 1 })).toMatchObject({ ok: false, reason: 'encrypted' });
    expect(await recoverPdfPageInk({ bytes: Buffer.from('not a pdf'), page: 1 })).toMatchObject({ ok: false, reason: 'malformed' });
    expect(await recoverPdfPageInk({ bytes: new Uint8Array(0), page: 1 })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('a page that claims an absurd size and a path with garbage opcodes are answered, not crashed on', async () => {
    const huge = Buffer.from(contentStreamPdf(['0 0 m 10 10 l S\n']).toString('latin1').replace('/MediaBox [0 0 612 792]', '/MediaBox [0 0 900000 900000]'), 'latin1');
    expect(await recoverPdfPageInk({ bytes: huge, page: 1 })).toMatchObject({ ok: false, reason: 'too-complex' });
    const garbage = await recoverPdfPageInk({ bytes: contentStreamPdf(['1e30 1e30 m 1e30 -1e30 l S\n0 0 m 1 1 2 2 3 3 c S\n NaN foo bar\n']), page: 1 });
    expect(garbage.ok === true || garbage.ok === false).toBe(true);
  });
});
