import { describe, expect, it } from 'vitest';
import {
  APKG_REEXPORT_HINT_REASONS, APKG_REFUSED_MESSAGES, APKG_REFUSED_REASONS, APKG_WARNING_CODES, APKG_WARNING_MESSAGES, ApkgRefused, MAX_WARNING_EXAMPLES, ReportBuilder, isRefusedReason, isWarningCode,
} from './codes.js';
import { ANKI_LIMITS } from './limits.js';

describe('the closed sets', () => {
  it('pins the Milestone 1019 refusal list (the 29 reasons the 1005 hostile corpus exercises)', () => {
    expect([...APKG_REFUSED_REASONS].sort()).toEqual([
      'aborted', 'declared-too-large', 'duplicate-path', 'entry-too-large', 'malformed-zip', 'media-map-invalid', 'meta-invalid', 'no-collection', 'package-too-new', 'ratio',
      'schema-too-new', 'schema-unsupported', 'sqlite-hostile-schema', 'sqlite-malformed', 'sqlite-not-anki', 'sqlite-too-large', 'timeout', 'too-deep', 'too-large',
      'too-large-compressed', 'too-many-cards', 'too-many-entries', 'too-many-media', 'too-many-notes', 'too-many-reviews', 'unsafe-path', 'zip-encrypted', 'zip-symlink', 'zip-unsupported',
    ]);
    expect(new Set(APKG_REFUSED_REASONS).size).toBe(APKG_REFUSED_REASONS.length);
  });

  it('pins the 13 warning codes of the PD-250 amendment', () => {
    expect([...APKG_WARNING_CODES]).toEqual([
      'note-type-other', 'note-without-cards', 'orphan-card', 'revlog-manual-skipped', 'revlog-orphan', 'media-unreferenced', 'media-missing', 'media-renamed', 'media-bad-hash',
      'field-too-large', 'field-too-complex', 'unknown-entry', 'media-map-key-ignored',
    ]);
  });

  it('documents every code with a message and nothing else', () => {
    expect(Object.keys(APKG_REFUSED_MESSAGES).sort()).toEqual([...APKG_REFUSED_REASONS].sort());
    expect(Object.keys(APKG_WARNING_MESSAGES).sort()).toEqual([...APKG_WARNING_CODES].sort());
    for (const m of [...Object.values(APKG_REFUSED_MESSAGES), ...Object.values(APKG_WARNING_MESSAGES)]) expect(m.length).toBeGreaterThan(10);
  });

  it('cannot produce a code outside the sets', () => {
    expect(isRefusedReason('nope')).toBe(false);
    expect(isWarningCode('nope')).toBe(false);
    expect(new ApkgRefused('nope' as never).reason).toBe('malformed-zip');
    const report = new ReportBuilder();
    expect(() => report.add('card-dropped-other-template' as never)).toThrow(TypeError);
    expect(() => report.add('__proto__' as never)).toThrow(TypeError);
  });

  it('offers "re-export with Support older Anki versions" only for the three version refusals', () => {
    expect([...APKG_REEXPORT_HINT_REASONS].sort()).toEqual(['package-too-new', 'schema-too-new', 'schema-unsupported']);
    for (const reason of APKG_REFUSED_REASONS) expect(new ApkgRefused(reason).offerLegacyExport).toBe(APKG_REEXPORT_HINT_REASONS.includes(reason));
    const e = new ApkgRefused('ratio');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ApkgRefused');
  });
});

describe('ReportBuilder', () => {
  it('counts every occurrence, keeps at most 20 examples and sanitises them (ids only)', () => {
    const r = new ReportBuilder();
    for (let i = 0; i < 50; i++) r.add('orphan-card', i);
    r.add('media-missing', '<script>alert(1)</script> my secret field content');
    r.add('media-missing', 'x'.repeat(500));
    const w = r.warnings();
    const orphan = w.find((x) => x.code === 'orphan-card')!;
    expect(orphan.count).toBe(50);
    expect(orphan.examples).toHaveLength(MAX_WARNING_EXAMPLES);
    const missing = w.find((x) => x.code === 'media-missing')!;
    expect(missing.count).toBe(2);
    for (const e of missing.examples) { expect(e).not.toMatch(/[<> ]/); expect(e.length).toBeLessThanOrEqual(64); }
    expect(w.map((x) => x.code)).toEqual(['orphan-card', 'media-missing'].sort((a, b) => APKG_WARNING_CODES.indexOf(a as never) - APKG_WARNING_CODES.indexOf(b as never)));
  });
});

describe('limits', () => {
  it('are the PD-250 numbers', () => {
    const MiB = 1024 * 1024;
    expect(ANKI_LIMITS).toEqual({
      compressedBytes: 200 * MiB, expandedBytes: 500 * MiB, notes: 50_000, mediaFiles: 10_000, cards: 250_000, reviews: 2_000_000, mediaFileBytes: 100 * MiB, noteBytes: MiB, jsonBytes: 16 * MiB,
      zipEntries: 10_100, wallMs: 120_000, compressionRatio: 100,
    });
  });
});
