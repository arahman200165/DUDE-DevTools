import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { COLLECTION_DEPTH_MAX, isUuidV7, parseWikilinks, TITLE_MAX_LENGTH } from '@dude-devtools/savesphere';
import {
  createSampleRecipe, estimateSampleRecipe, generateSampleDataset, SAMPLE_GROUPS, SAMPLE_MAX_MEDIA_RECORDS,
  SAMPLE_MAX_RECORDS, SAMPLE_PRESETS, validateSampleRecipe,
} from './index.js';

describe('sample recipes', () => {
  it('validates each preset and rejects corrupt or unsupported recipes', () => {
    for (const preset of SAMPLE_PRESETS) {
      const recipe = createSampleRecipe(preset.id, 0, '2024-02-29');
      expect(validateSampleRecipe(recipe)).toEqual({ valid: true, errors: [] });
    }
    const recipe = createSampleRecipe();
    expect(validateSampleRecipe({ ...recipe, referenceDate: '2025-02-29' }).valid).toBe(false);
    expect(validateSampleRecipe({ ...recipe, version: 2 }).valid).toBe(false);
    expect(validateSampleRecipe({ ...recipe, seed: -1 }).valid).toBe(false);
    expect(validateSampleRecipe({ ...recipe, quantities: { ...recipe.quantities, workbench: 5000 } }).valid).toBe(false);
    expect(validateSampleRecipe({ ...recipe, quantities: { ...recipe.quantities, workbench: 0.5 } }).valid).toBe(false);
  });

  it('estimates primary records and explains disabled dependencies and media caps', () => {
    const recipe = createSampleRecipe('empty');
    const noSource = { ...recipe, quantities: { ...recipe.quantities, ink: 2, processing: 1 } };
    expect(estimateSampleRecipe(noSource)).toMatchObject({ totalRecords: 0, counts: { ink: 0, processing: 0 }, requested: { ink: 2, processing: 1 } });
    expect(estimateSampleRecipe(noSource).warnings).toHaveLength(2);
    const capped = estimateSampleRecipe({ ...recipe, quantities: { ...recipe.quantities, notes: 1, files: 300, ink: 1 } });
    expect(capped.counts.files + capped.counts.ink).toBe(SAMPLE_MAX_MEDIA_RECORDS);
    expect(capped.warnings).toHaveLength(1);
  });
});

describe('sample dataset generation', () => {
  it('replays a copied recipe exactly and varies with a different seed', () => {
    const recipe = createSampleRecipe('developer-showcase', 42, '2026-12-12');
    const original = generateSampleDataset(recipe);
    expect(generateSampleDataset(JSON.parse(JSON.stringify(recipe)))).toEqual(original);
    expect(generateSampleDataset({ ...recipe, seed: 43 }).records.notes[0].id).not.toBe(original.records.notes[0].id);
    expect(original.records.projects.map(({ title }) => title)).toContain('Atlas API');
    expect(original.records.notes[0].text).toContain('replayed release events');
    expect(original.records.workbench.some(({ kind }) => kind === 'scratchpad')).toBe(true);
    expect(original.records.captures[0].url).toMatch(/^https:\/\/atlas\.example\//);
  });

  it('keeps stable IDs, closed relationships and dates for 5,000 primary records', () => {
    const recipe = createSampleRecipe('stress-test', 0xffffffff, '2026-04-30');
    const estimate = estimateSampleRecipe(recipe);
    const dataset = generateSampleDataset(recipe);
    expect(estimate.totalRecords).toBe(SAMPLE_MAX_RECORDS);
    expect(dataset.report.created).toEqual(estimate.counts);
    expect(dataset.report.mediaBytes).toBeLessThan(estimate.mediaBytes);
    const records = SAMPLE_GROUPS.flatMap((group) => dataset.records[group]);
    const ids = new Set(records.map(({ id }) => id));
    expect(ids.size).toBe(SAMPLE_MAX_RECORDS);
    for (const { id, createdAt, updatedAt, linkIds } of records) {
      expect(isUuidV7(id)).toBe(true);
      expect(createdAt >= '2026-01-31' && createdAt <= updatedAt && updatedAt < '2026-05-01').toBe(true);
      expect(linkIds.every((target) => target !== id && ids.has(target))).toBe(true);
      expect(new Set(linkIds).size).toBe(linkIds.length);
    }
  });

  it('generates PDFs with valid object offsets and ordered sample ink points', () => {
    const { records } = generateSampleDataset(createSampleRecipe());
    const annotated = records.ink.find(({ kind }) => kind === 'annotated-pdf')!;
    const pdf = new TextDecoder().decode(annotated.media!.bytes);
    expect(pdf).toMatch(/^%PDF-1\.4/);
    expect(pdf).toContain(annotated.annotations![0].quote);
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref)).toMatch(/^xref\n0 6\n/);
    for (const [index, line] of pdf.slice(xref).split('\n').slice(3, 8).entries()) {
      expect(pdf.slice(Number(line.slice(0, 10)))).toMatch(new RegExp(`^${index + 1} 0 obj`));
    }
    expect(annotated.ink![0].points.map(({ time }) => time)).toEqual([0, 12, 24, 36, 48]);
    const image = records.files.find(({ kind }) => kind === 'image')!;
    expect([...image.media!.bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it('includes bounded large, empty, multilingual, duplicate and densely linked edge notes', () => {
    const { records } = generateSampleDataset(createSampleRecipe('edge-cases'));
    const [longTitle, rtl, emoji, duplicateA, duplicateB, large, empty, connected] = records.notes;
    expect(longTitle.title).toHaveLength(TITLE_MAX_LENGTH);
    expect(rtl.title).toContain('مراجعة');
    expect(emoji.title).toContain('🧪');
    expect(duplicateA.title).toBe(duplicateB.title);
    expect(large.text.length).toBeGreaterThan(15_000);
    expect(empty.text).toBe('');
    expect(connected.collectionPath).toHaveLength(COLLECTION_DEPTH_MAX);
    expect(connected.linkIds.length).toBeGreaterThan(40);
    expect(parseWikilinks(connected.text).length).toBeGreaterThan(35);
  });
});

describe('sample lifecycle, OCR and edge fixtures', () => {
  it('marks trashed-then-restored items with ordered lifecycle timestamps and leaves them visible', () => {
    const { records, report } = generateSampleDataset(createSampleRecipe('developer-showcase', 3));
    const restored = SAMPLE_GROUPS.flatMap((group) => records[group]).filter(({ lifecycle }) => lifecycle);
    expect(restored.length).toBeGreaterThan(3);
    for (const record of restored) {
      expect(record.trashed).toBe(false);
      expect(record.archived).toBe(false);
      expect(record.createdAt <= record.lifecycle!.trashedAt && record.lifecycle!.trashedAt <= record.lifecycle!.restoredAt).toBe(true);
      expect(record.lifecycle!.restoredAt).toBe(record.updatedAt);
    }
    expect(SAMPLE_GROUPS.flatMap((group) => records[group]).some(({ trashed }) => trashed)).toBe(true);
    expect(report.verification.some((line) => line.includes('restored'))).toBe(true);
  });

  it('pairs processing OCR scans with expected text, a state and a simulated marker', () => {
    const { records, report } = generateSampleDataset(createSampleRecipe('developer-showcase'));
    const scans = records.processing.filter(({ expectedText }) => expectedText !== undefined);
    expect(scans.length).toBe(3);
    for (const scan of scans) {
      expect(scan.simulated).toBe(true);
      expect(scan.state).toBe('ready');
      expect(scan.media?.mimeType).toBe('image/png');
      expect(scan.text).toContain(scan.expectedText!);
      expect(scan.media!.bytes.length).toBeLessThan(2_048);
      const bytes = scan.media!.bytes;
      expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const view = new DataView(bytes.buffer);
      const types: string[] = [];
      let idat = new Uint8Array(0);
      let offset = 8;
      while (offset < bytes.length) {
        const length = view.getUint32(offset);
        const body = bytes.subarray(offset + 4, offset + 8 + length);
        types.push(String.fromCharCode(...body.subarray(0, 4)));
        expect(view.getUint32(offset + 8 + length)).toBe(crc32(body));
        if (types[types.length - 1] === 'IDAT') idat = body.subarray(4);
        offset += 12 + length;
      }
      expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
      const width = view.getUint32(16);
      const height = view.getUint32(20);
      const raw = inflateSync(idat);
      expect(raw.length).toBe((Math.ceil(width / 8) + 1) * height);
      expect(raw.some((value) => value !== 0xff && value !== 0)).toBe(true);
    }
    expect(report.simulated?.[0]).toContain('3 OCR scan fixtures');
    expect(report.mediaBytes).toBeLessThanOrEqual(estimateSampleRecipe(createSampleRecipe('developer-showcase')).mediaBytes);
    expect(generateSampleDataset(createSampleRecipe('new-user')).report.simulated).toBeUndefined();
  });

  it('extends edge-case content to captures, bookmarks and workbench entities', () => {
    const { records } = generateSampleDataset(createSampleRecipe('edge-cases'));
    const captures = records.captures;
    expect(captures[0].kind).toBe('bookmark');
    expect(captures[0].title).toHaveLength(TITLE_MAX_LENGTH);
    expect(captures[1].title).toContain('مراجعة');
    expect(captures[2].title).toContain('🧪');
    expect(captures[3].title).toBe(captures[5].title);
    expect(captures[4].kind === 'bookmark' && captures[4].text === '' && captures[4].url).toBeTruthy();
    expect(captures[7].text).toBe('');
    const [longName, rtl, emoji, sharedA, sharedB] = records.workbench;
    expect(longName.title).toHaveLength(120);
    expect(rtl.kind).toBe('scratchpad');
    expect(rtl.text).toContain('تحقّق');
    expect(emoji.title).toContain('🧪');
    expect(sharedA.title).toBe(sharedB.title);
    expect(records.workbench[6].text).toBe('');
    expect(JSON.parse(longName.text)).toMatchObject({ status: 'staging' });
    expect(records.projects[0].title).toHaveLength(120);
    expect(records.projects[1].title).toContain('مشروع');
    expect(records.projects[3].title).toBe(records.projects[4].title);
    expect(records.projects[5].text).toBe('');
    const showcase = generateSampleDataset(createSampleRecipe('developer-showcase'));
    expect(showcase.records.captures[0].title.length).toBeLessThan(100);
  });
});
