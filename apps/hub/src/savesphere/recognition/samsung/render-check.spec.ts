import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFixturePdf } from '../../processing/pdf-fixtures.js';
import { locatePdfCanvasRoot } from '../pdf-page-renderer.js';
import { renderCheckPdf } from './render-check.js';
import { contentStreamPdf, samsungVectorPdf } from './samsung-vector-fixtures.js';

/** Milestone 987 (PD-231): the render-check harness on the synthetic fixtures. COUNTS ONLY: nothing in a result is text, a coordinate or a name. The real-export run is the owner's (OWED-LIVE-PASS). */
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..', '..');
const canvasRoot = locatePdfCanvasRoot({ scriptPath: path.join(ROOT, 'dist', 'hub', 'main.js') });

describe('the render-check harness', () => {
  it('records page count, sizes, render outcome and recovery counts for a three-page vector note', async () => {
    const note = samsungVectorPdf({ variant: 'filled-ruled', pages: 3, words: ['let', 'bag'] });
    const check = await renderCheckPdf(note.pdf, { canvasRoot });
    expect(check).toMatchObject({ opened: true, pageCount: 3, totals: { vectorInkPages: 3, strokePages: 3, blankPages: 0, renderFailures: 0, recoveryRefused: 0 } });
    expect(check.totals.strokes).toBe(note.strokesPerPage * 3);
    for (const page of check.pages) {
      expect(page).toMatchObject({ widthPt: 612, heightPt: 792, penPaths: note.strokesPerPage, strokes: note.strokesPerPage, textChars: 0, blank: false, skipped: { background: 1, templateRule: note.rulesPerPage, pale: 0 } });
      expect(['ok', 'needs-canvas']).toContain(page.render);
    }
  }, 60_000);

  it('flags blank pages and tells a raster note page (an image, no strokes) from a text page', async () => {
    const blank = await renderCheckPdf(buildFixturePdf({ pages: [{ text: ['Weekly planning notes'] }, {}, { image: true }] }), { canvasRoot });
    expect(blank.pages.map((p) => ({ blank: p.blank, text: p.textChars >= 3, images: p.imageOps }))).toEqual([{ blank: false, text: true, images: 0 }, { blank: true, text: false, images: 0 }, { blank: false, text: false, images: 1 }]);
    // The fixture's "blank" page draws one pale grey rectangle (skipped as pale), so it is blank; so is a page that is only the white paper.
    const empty = await renderCheckPdf(contentStreamPdf(['', '1 1 1 rg 0 0 612 792 re f\n']), { canvasRoot });
    expect(empty.totals).toMatchObject({ blankPages: 2, strokePages: 0 });
    expect(blank.totals).toMatchObject({ textLayerPages: 1, imageOnlyPages: 1 });
  }, 60_000);

  it('a damaged or encrypted file is a closed answer and no throw; output holds no content', async () => {
    expect(await renderCheckPdf(Buffer.from('not a pdf'))).toMatchObject({ opened: false, reason: 'malformed', pageCount: 0, pages: [] });
    const json = JSON.stringify(await renderCheckPdf(samsungVectorPdf({ variant: 'stroked', words: ['tap'] }).pdf, { render: false }));
    expect(json).not.toMatch(/tap|%PDF|\.pdf/i);
    expect(JSON.parse(json).pages[0].render).toBe('not-run');
  });

  it('the script prints counts only and exits 0 for an openable file, 1 for one that is not', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ss-check-'));
    const good = path.join(dir, 'secret-name-note.pdf');
    writeFileSync(good, samsungVectorPdf({ variant: 'stroked', pages: 2, words: ['tap'] }).pdf);
    const bad = path.join(dir, 'other.pdf');
    writeFileSync(bad, 'nope');
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'samsung-render-check.mjs'), good, bad, '--no-render', '--pages'], { encoding: 'utf8', cwd: ROOT, timeout: 90_000 });
    expect(run.status).toBe(1);
    const out = JSON.parse(run.stdout) as { files: Array<{ file: number; opened: boolean; pageCount: number; pages: unknown[] }> };
    expect(out.files.map((f) => [f.file, f.opened, f.pageCount])).toEqual([[1, true, 2], [2, false, 0]]);
    expect(run.stdout).not.toMatch(/secret-name|other\.pdf|\.pdf/);
  }, 120_000);
});
