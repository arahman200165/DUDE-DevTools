import { describe, expect, it } from 'vitest';
import { mergeReviewLogs, replayCardState } from '../review-log.js';
import { createScheduler } from '../scheduler.js';
import { APKG_WARNING_CODES, ApkgRefused, ReportBuilder } from './codes.js';
import {
  buildImportedCardState, importedReviewId, legacyBlockOf, mapNote, mapNoteType, mapNoteTypes, mapRevlog, templateShowsField, unknownNoteType,
  type AnkiCardRow, type AnkiModelRow, type AnkiNoteRow, type AnkiRevlogRow,
} from './mapping.js';

const FS = '\x1f';
const BASIC: AnkiModelRow = { id: 1001, name: 'Basic', cloze: false, fields: ['Front', 'Back'], templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }] };
const REVERSED: AnkiModelRow = {
  id: 1002, name: 'Basic (and reversed card)', cloze: false, fields: ['Front', 'Back'],
  templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }, { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr id=answer>{{Front}}' }],
};
const CLOZE: AnkiModelRow = { id: 1003, name: 'Cloze', cloze: true, fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back Extra}}' }] };
const OPTIONAL: AnkiModelRow = {
  id: 1004, name: 'Basic (optional reversed card)', cloze: false, fields: ['Front', 'Back', 'Add Reverse'],
  templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' }, { name: 'Card 2', qfmt: '{{#Add Reverse}}{{Back}}{{/Add Reverse}}', afmt: '{{Front}}' }],
};
const CRT = 1_700_006_400;
const decks = new Map([[1, 'Default'], [2001, `Spike${FS}Languages`], [2002, 'Spike::Hostile']]);
const note = (id: number, mid: number, fields: string[], tags = ''): AnkiNoteRow => ({ id, guid: `guid-${id}`, mid, tags, flds: fields.join(FS) });
const card = (id: number, nid: number, did: number, ord: number, o: Partial<AnkiCardRow> = {}): AnkiCardRow => ({ id, nid, did, odid: 0, ord, type: 0, queue: 0, due: 0, ivl: 0, factor: 0, reps: 0, lapses: 0, ...o });
const types = mapNoteTypes([BASIC, REVERSED, CLOZE, OPTIONAL]);
const run = (n: AnkiNoteRow, cards: AnkiCardRow[], mediaMap?: Map<string, { index: number; name: string }>) => mapNote({ note: n, mapping: types.get(n.mid), cards, decks, collectionCreated: CRT, mediaMap });

describe('note type rules', () => {
  it('maps basic, reversed, cloze and other', () => {
    expect(types.get(1001)).toMatchObject({ kind: 'basic', rule: 'two-fields-one-template', cardKind: 'basic' });
    expect(types.get(1002)).toMatchObject({ kind: 'reversed', rule: 'reversed-templates', cardKind: 'reversed' });
    expect(types.get(1003)).toMatchObject({ kind: 'cloze', rule: 'cloze-flag', cardKind: 'cloze' });
    expect(types.get(1004)).toMatchObject({ kind: 'other', rule: 'other-shape', cardKind: 'basic' });
    expect(unknownNoteType(9)).toMatchObject({ kind: 'other', rule: 'unknown-model', cardKind: 'basic' });
  });

  it('is exact about reversed: the second template must show field 2 and not field 1', () => {
    const t = (q0: string, q1: string): AnkiModelRow => ({ ...REVERSED, templates: [{ name: 'a', qfmt: q0, afmt: '' }, { name: 'b', qfmt: q1, afmt: '' }] });
    expect(mapNoteType(t('{{Front}}', '{{Back}}')).kind).toBe('reversed');
    expect(mapNoteType(t('{{type:Front}}', '{{text:Back}}')).kind).toBe('reversed');
    expect(mapNoteType(t('{{Front}}', '{{Back}} {{Front}}')).kind).toBe('other');
    expect(mapNoteType(t('{{Front}}', '{{#Back}}x{{/Back}}')).kind).toBe('other');
    expect(mapNoteType(t('{{Back}}', '{{Front}}')).kind).toBe('other');
    expect(mapNoteType({ ...REVERSED, templates: [] }).kind).toBe('other');
    expect(mapNoteType({ ...BASIC, fields: ['Front'] }).kind).toBe('other');
    expect(mapNoteType({ ...BASIC, fields: ['a', 'b', 'c'] }).kind).toBe('other');
    expect(mapNoteType({ ...CLOZE, fields: ['x'] }).kind).toBe('cloze');
  });

  it('reads template tags in one pass without executing them', () => {
    expect(templateShowsField('{{Front}}', 'Front')).toBe(true);
    expect(templateShowsField('{{hint:Front}}', 'Front')).toBe(true);
    expect(templateShowsField('{{#Front}}x{{/Front}}{{^Front}}y{{/Front}}', 'Front')).toBe(false);
    expect(templateShowsField('{{!Front}}', 'Front')).toBe(false);
    expect(templateShowsField('{{Front', 'Front')).toBe(false);
    expect(templateShowsField('{{'.repeat(200_000), 'Front')).toBe(false);
  });
});

describe('mapNote', () => {
  it('basic: Markdown front and back, tags, a nested deck from a schema 18 or a schema 11 name, and the legacy block', () => {
    const r = run(note(3001, 1001, ['bonjour', 'hello'], ' greetings fr '), [card(4001, 3001, 2001, 0, { type: 2, queue: 2, due: 5, ivl: 12, factor: 2500, reps: 5, lapses: 1 })]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.note).toMatchObject({ guid: 'guid-3001', kind: 'basic', front: 'bonjour', back: 'hello', tags: ['greetings', 'fr'], noteTypeName: 'Basic', warnings: [], cardsDropped: 0 });
    expect(r.note.cards[0]).toMatchObject({ ankiCardId: 4001, ordinal: 0, deck: ['Spike', 'Languages'] });
    expect(r.note.cards[0]!.legacy).toEqual({ state: 'review', ivl: 12, ease: 2500, due: new Date(CRT * 1000 + 5 * 86_400_000).toISOString(), suspended: false, buried: false, reps: 5, lapses: 1 });
    const h = run(note(3010, 1001, ['a', 'b']), [card(1, 3010, 2002, 0)]);
    expect(h.ok && h.note.cards[0]!.deck).toEqual(['Spike', 'Hostile']);
  });

  it('reversed: two cards with ordinals 0 and 1, sorted, one suspended', () => {
    const r = run(note(3004, 1002, ['pomme', 'apple']), [card(4005, 3004, 2001, 1, { queue: -1 }), card(4004, 3004, 2001, 0)]);
    expect(r.ok && r.note.kind).toBe('reversed');
    expect(r.ok && r.note.cards.map((c) => [c.ankiCardId, c.ordinal, c.legacy.suspended])).toEqual([[4004, 0, false], [4005, 1, true]]);
  });

  it('cloze: the ordinal is the cloze number minus 1, the text keeps its cloze markup and Back Extra is the back', () => {
    const r = run(note(3006, 1003, ['{{c1::Paris}} is the capital of {{c2::France}}', 'Extra: <i>Europe</i>']), [card(4008, 3006, 2001, 0), card(4009, 3006, 2001, 1)]);
    expect(r.ok && r.note).toMatchObject({ kind: 'cloze', front: '{{c1::Paris}} is the capital of {{c2::France}}', back: 'Extra: *Europe*' });
    expect(r.ok && r.note.cards.map((c) => c.ordinal)).toEqual([0, 1]);
    const far = run(note(1, 1003, ['{{c99::x}}', '']), [card(1, 1, 1, 98), card(2, 1, 1, 99), card(3, 1, 1, -1)]);
    expect(far.ok && far.note.cards.map((c) => c.ordinal)).toEqual([98]);
    expect(far.ok && far.note.cardsDropped).toBe(2);
  });

  it('other note types import as basic with a note-type-other warning; extra cards are dropped and counted', () => {
    const r = run(note(3009, 1004, ['Both ways', 'Both back', 'y']), [card(4012, 3009, 2001, 0), card(4013, 3009, 2001, 1)]);
    expect(r.ok && r.note).toMatchObject({ kind: 'basic', front: 'Both ways', back: 'Both back\n\ny', warnings: ['note-type-other'], cardsDropped: 1 });
    expect(r.ok && r.note.cards).toHaveLength(1);
    const unknown = run(note(5, 777, ['a', 'b']), [card(1, 5, 1, 0)]);
    expect(unknown.ok && unknown.note).toMatchObject({ kind: 'basic', warnings: ['note-type-other'] });
  });

  it('skips a note without cards and a note over its limits; a complex field imports empty with a warning', () => {
    expect(run(note(1, 1001, ['a', 'b']), [])).toEqual({ ok: false, warning: 'note-without-cards' });
    expect(run(note(1, 1001, ['a', 'b']), [card(1, 1, 1, 5)])).toEqual({ ok: false, warning: 'note-without-cards' });
    expect(run(note(1, 1001, ['x'.repeat(1024 * 1024 + 1), 'b']), [card(1, 1, 1, 0)])).toEqual({ ok: false, warning: 'field-too-large' });
    expect(run(note(1, 1001, [Array.from({ length: 65 }, () => 'a').join(FS)]), [card(1, 1, 1, 0)])).toEqual({ ok: false, warning: 'field-too-large' });
    const complex = run(note(1, 1001, ['<div>'.repeat(5000), 'kept']), [card(1, 1, 1, 0)]);
    expect(complex.ok && complex.note).toMatchObject({ front: '', back: 'kept', warnings: ['field-too-complex'] });
  });

  it('records the media a note uses, uses the original deck of a filtered card and cleans tags', () => {
    const mediaMap = new Map([['cat.png', { index: 7, name: 'cat.png' }]]);
    const r = run(note(3003, 1001, ['un chat <img src="cat.png">', 'b'], ` a ${'t'.repeat(121)} ${Array.from({ length: 60 }, (_x, i) => `k${i}`).join(' ')} `), [card(4003, 3003, 2002, 0, { odid: 2001 })], mediaMap);
    expect(r.ok && r.note.media).toEqual([7]);
    expect(r.ok && r.note.front).toBe('un chat [image: cat.png](media:7)');
    expect(r.ok && r.note.cards[0]!.deck).toEqual(['Spike', 'Languages']);
    expect(r.ok && r.note.tags).toHaveLength(50);
    expect(r.ok && r.note.tags[0]).toBe('a');
  });

  it('legacy blocks: new, learning, relearning, buried and an out-of-range due', () => {
    expect(legacyBlockOf(card(1, 1, 1, 0), CRT)).toEqual({ state: 'new', ivl: 0, ease: 0, due: null, suspended: false, buried: false, reps: 0, lapses: 0 });
    expect(legacyBlockOf(card(1, 1, 1, 0, { type: 1, queue: 1, due: 1_700_200_000 }), CRT).due).toBe(new Date(1_700_200_000_000).toISOString());
    expect(legacyBlockOf(card(1, 1, 1, 0, { type: 3, queue: 1, ivl: -600 }), CRT)).toMatchObject({ state: 'relearning', ivl: 0 });
    expect(legacyBlockOf(card(1, 1, 1, 0, { queue: -3 }), CRT).buried).toBe(true);
    expect(legacyBlockOf(card(1, 1, 1, 0, { type: 2, queue: 2, due: 1e18 }), CRT).due).toBeNull();
  });
});

const t0 = 1_700_100_000_000;
const day = 86_400_000;
const rl = (id: number, cid: number, ease: number, type: number, o: Partial<AnkiRevlogRow> = {}): AnkiRevlogRow => ({ id, cid, ease, ivl: 1, lastIvl: 0, factor: 2500, time: 4200, type, ...o });
const revlog: AnkiRevlogRow[] = [
  rl(t0 + 1, 4001, 3, 0), rl(t0 + day, 4001, 3, 1, { ivl: 3, lastIvl: 1 }), rl(t0 + 4 * day, 4001, 1, 1, { ivl: -600, lastIvl: 3 }), rl(t0 + 5 * day, 4001, 3, 2, { ivl: 4, lastIvl: -600 }),
  rl(t0 + 2, 4004, 4, 1, { ivl: 30, lastIvl: 14, factor: 2300, time: 1800 }), rl(t0 + 3, 4005, 2, 1), rl(t0 + 6 * day, 4008, 3, 1),
  rl(t0 + 7 * day, 4004, 0, 4, { ivl: 10 }), // manual reschedule
  rl(t0 + 8 * day, 4777, 3, 1), // unknown card
];
const refs = new Map([[4001, 'c1'], [4004, 'c4'], [4005, 'c5'], [4008, 'c8']]);

describe('mapRevlog', () => {
  it('maps ease to rating, skips manual and orphan rows and counts them', () => {
    const report = new ReportBuilder();
    const entries = mapRevlog(revlog, refs, { report });
    expect(entries).toHaveLength(7);
    expect(entries.filter((e) => e.cardId === 'c1').map((e) => e.rating)).toEqual([3, 3, 1, 3]);
    expect(entries.every((e) => e.kind === 'review' && e.durationMs <= 3_600_000)).toBe(true);
    expect(entries[0]).toMatchObject({ at: new Date(t0 + 1).toISOString(), durationMs: 4200 });
    expect(report.warnings()).toEqual([
      { code: 'revlog-manual-skipped', count: 1, examples: [String(t0 + 7 * day)] },
      { code: 'revlog-orphan', count: 1, examples: [String(t0 + 8 * day)] },
    ]);
  });

  it('skips type 5 (reschedule) and ease outside 1 to 4, and caps the duration at an hour', () => {
    const report = new ReportBuilder();
    const out = mapRevlog([rl(1000, 4001, 3, 5), rl(1001, 4001, 5, 1), rl(1002, 4001, -1, 1), rl(1003, 4001, 2, 1, { time: 99_999_999 }), rl(1004, 4001, 2, 1, { time: -5 })], refs, { report });
    expect(out.map((e) => [e.rating, e.durationMs])).toEqual([[2, 3_600_000], [2, 0]]);
    expect(report.count('revlog-manual-skipped')).toBe(3);
  });

  it('ids are deterministic anki- hashes, so a second import of the same package merges to the same log', () => {
    const a = mapRevlog(revlog, refs);
    const b = mapRevlog([...revlog].reverse(), refs);
    expect(a.map((e) => e.id)).toEqual(b.map((e) => e.id));
    for (const e of a) expect(e.id).toMatch(/^anki-[0-9a-f]{32}$/);
    expect(new Set(a.map((e) => e.id)).size).toBe(a.length);
    expect(importedReviewId(1, 'x')).not.toBe(importedReviewId(1, 'y'));
    expect(mergeReviewLogs(a, b)).toEqual(a);
    expect(mergeReviewLogs(a, mapRevlog(revlog, refs))).toHaveLength(a.length);
  });

  it('stateBefore is the real FSRS state before each review', () => {
    const entries = mapRevlog(revlog, refs).filter((e) => e.cardId === 'c1');
    expect(entries[0]!.stateBefore.state).toBe('new');
    expect(entries[1]!.stateBefore.reps).toBe(1);
    expect(entries[3]!.stateBefore.reps).toBe(3);
  });

  it('strict refuses a malformed row; the default counts it', () => {
    const bad = [rl(1.5, 4001, 3, 1), rl(Number.NaN, 4001, 3, 1), rl(Number.MAX_SAFE_INTEGER, 4001, 3, 1)];
    expect(() => mapRevlog(bad, refs, { strict: true })).toThrow(ApkgRefused);
    const report = new ReportBuilder();
    expect(mapRevlog(bad, refs, { report })).toEqual([]);
    expect(report.count('revlog-manual-skipped')).toBe(3);
  });

  it('maps 100,000 rows quickly enough for the 2,000,000 cap', () => {
    const rows: AnkiRevlogRow[] = [];
    for (let i = 0; i < 100_000; i++) rows.push(rl(t0 + i * 60_000, 4001 + (i % 4), 1 + (i % 4), 1));
    const t = performance.now();
    const out = mapRevlog(rows, new Map([[4001, 'a'], [4002, 'b'], [4003, 'c'], [4004, 'd']]));
    expect(out).toHaveLength(100_000);
    expect(performance.now() - t).toBeLessThan(20_000);
  });
});

describe('buildImportedCardState', () => {
  const now = '2026-12-14T00:00:00.000Z';
  const legacy = legacyBlockOf(card(4001, 3001, 2001, 0, { type: 2, queue: 2, due: 5, ivl: 12, factor: 2500, reps: 5, lapses: 1 }), CRT);

  it('replays the imported log; the legacy block is carried for the report and never used', () => {
    const entries = mapRevlog(revlog, refs).filter((e) => e.cardId === 'c1');
    const s = buildImportedCardState({ cardId: 'c1', entries, legacy }, { now });
    expect(s.fromLog).toBe(true);
    expect(s.state).toEqual(replayCardState('c1', entries, { now }));
    expect(s.state.reps).toBe(4);
    expect(s.legacy).toBe(legacy);
    expect(buildImportedCardState({ cardId: 'c1', entries, legacy: { ...legacy, ivl: 9999, ease: 1300 } }, { now }).state).toEqual(s.state);
  });

  it('a card with no log starts new at now', () => {
    const s = buildImportedCardState({ cardId: 'c9', entries: mapRevlog(revlog, refs), legacy }, { now, scheduler: createScheduler() });
    expect(s.fromLog).toBe(false);
    expect(s.state).toMatchObject({ state: 'new', reps: 0, due: now });
  });
});

describe('the warning set is closed', () => {
  it('everything the mapping reports is in APKG_WARNING_CODES', () => {
    const seen = new Set<string>();
    const rs = [
      run(note(1, 1001, ['a', 'b']), []), run(note(2, 1004, ['a', 'b', 'c']), [card(1, 2, 1, 0)]), run(note(3, 1001, ['<div>'.repeat(5000), '']), [card(2, 3, 1, 0)]), run(note(4, 1001, ['x'.repeat(2_000_000)]), [card(3, 4, 1, 0)]),
    ];
    for (const r of rs) { if (r.ok) r.note.warnings.forEach((w) => seen.add(w)); else seen.add(r.warning); }
    const report = new ReportBuilder();
    mapRevlog(revlog, refs, { report });
    report.warnings().forEach((w) => seen.add(w.code));
    expect(seen.size).toBeGreaterThan(3);
    for (const code of seen) expect(APKG_WARNING_CODES as readonly string[]).toContain(code);
  });
});
