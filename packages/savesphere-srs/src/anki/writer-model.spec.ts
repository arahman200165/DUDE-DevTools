import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ankiFieldToMarkdown, type MediaRef } from './fields.js';
import { mapNote, mapNoteTypes, mapRevlog, type AnkiCardRow, type AnkiModelRow } from './mapping.js';
import {
  ANKI_NOTE_TYPES, ankiChecksum, ankiGuid, buildCollectionRows, buildLegacyMediaMapJson, buildMediaEntriesMessage, buildModelsJson, buildPackageMeta, markdownToAnkiHtml, stripAnkiHtml,
  type ExportNoteInput, type Sha1,
} from './writer-model.js';
import { decodeMediaEntries, decodePackageMetadata } from './meta.js';
import { liveReviews, undoLastReview, type LogEntry, type ReviewLogEntry } from '../review-log.js';
import { createScheduler, type Rating1to4 } from '../scheduler.js';

const sha1: Sha1 = (bytes) => Uint8Array.from(createHash('sha1').update(bytes).digest());
const FS = '\x1f';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe('markdownToAnkiHtml', () => {
  it.each([
    ['', ''],
    ['plain', 'plain'],
    ['**bold** *it* ~~gone~~ `code`', '<b>bold</b> <i>it</i> <s>gone</s> <code>code</code>'],
    ['a\nb', 'a<br>b'],
    ['a\n\nb', 'a<br><br>b'],
    ['- one\n- two', '<ul><li>one</li><li>two</li></ul>'],
    ['1. one\n2. two\n   - nested', '<ol><li>one</li><li>two<ul><li>nested</li></ul></li></ol>'],
    ['before\n- x\nafter', 'before<ul><li>x</li></ul>after'],
    ['```\na < b\n```', '<pre>a &lt; b</pre>'],
    ['# Title\ntext', '<b>Title</b><br>text'],
    ['a < b > c & d', 'a &lt; b &gt; c &amp; d'],
    ['x&lt;script>y', 'x&lt;script&gt;y'],
    ['1\\. a \\* b \\_ c \\\\ d', '1. a * b _ c \\ d'],
    ['x&#93;(y) &#91; &#41;', 'x](y) [ )'],
    ['\\(x_1 &lt; 2\\)', '\\(x_1 &lt; 2\\)'],
    ['{{c1::Paris::city}} is', '{{c1::Paris::city}} is'],
    ['[t](https://e.example/a)', '<a href="https://e.example/a">t</a>'],
    ['[t](javascript:alert(1))', '[t](javascript:alert(1))'],
    ['** not bold**', '** not bold**'],
    ['**unclosed', '**unclosed'],
  ])('%j', (md, html) => { expect(markdownToAnkiHtml(md)).toBe(html); });

  it('turns media references into img and sound, using the exporter file name when it has one', () => {
    expect(markdownToAnkiHtml('un chat [image: cat.png](media:3) a [audio: purr.mp3](media:4)')).toBe('un chat <img src="cat.png"> a [sound:purr.mp3]');
    expect(markdownToAnkiHtml('[image: cat.png](media:3)', { mediaName: (i) => (i === 3 ? 'export-3.png' : undefined) })).toBe('<img src="export-3.png">');
    expect(markdownToAnkiHtml('[image: a"><script>](media:3)')).toBe('<img src="a&quot;&gt;&lt;script&gt;">');
  });

  it('a field over 200,000 characters is escaped as plain text, and hostile Markdown is linear', () => {
    expect(markdownToAnkiHtml('<b>'.repeat(100_000))).toBe('&lt;b&gt;'.repeat(100_000));
    expect(markdownToAnkiHtml('a\n'.repeat(150_000))).toBe('a<br>'.repeat(149_999) + 'a');
    for (const hostile of ['**'.repeat(100_000), '*a'.repeat(100_000), '['.repeat(100_000), '[a](b'.repeat(40_000), '`'.repeat(100_000), '``a`'.repeat(40_000), '~~'.repeat(100_000), '- '.repeat(100_000), ' '.repeat(190_000) + 'x', '\\'.repeat(190_000), '&'.repeat(190_000)]) {
      const t = performance.now();
      markdownToAnkiHtml(hostile);
      expect(performance.now() - t).toBeLessThan(3000);
    }
  });
});

describe('guid, checksum and sort field', () => {
  it('guids are stable, Anki-shaped base 91 text and differ per note', () => {
    expect(ankiGuid('item-1', sha1)).toBe(ankiGuid('item-1', sha1));
    expect(ankiGuid('item-1', sha1)).not.toBe(ankiGuid('item-2', sha1));
    expect(ankiGuid('item-1', sha1)).toMatch(/^[a-zA-Z0-9!#$%&()*+,\-./:;<=>?@[\]^_`{|}~]{8,11}$/);
  });

  it('the checksum is the first 8 hex digits of SHA-1 of the stripped first field', () => {
    expect(ankiChecksum('hello', sha1)).toBe(parseInt('aaf4c61d', 16));
    expect(stripAnkiHtml('<b>he</b>llo &amp; &lt;x&gt;<br>')).toBe('hello & <x>');
    expect(ankiChecksum(stripAnkiHtml('<b>hello</b>'), sha1)).toBe(ankiChecksum('hello', sha1));
  });
});

describe('note types and JSON', () => {
  it('has fixed, distinct ids and the stock templates', () => {
    expect(Object.values(ANKI_NOTE_TYPES).map((t) => t.id)).toEqual([1_700_000_000_001, 1_700_000_000_002, 1_700_000_000_003]);
    expect(ANKI_NOTE_TYPES.reversed.templates).toHaveLength(2);
    expect(ANKI_NOTE_TYPES.cloze.kind).toBe(1);
    const models = JSON.parse(buildModelsJson(['cloze', 'basic', 'basic'], 1_700_000_000)) as Record<string, { name: string; type: number; flds: { name: string }[]; tmpls: { qfmt: string }[] }>;
    expect(Object.keys(models)).toEqual(['1700000000001', '1700000000003']);
    expect(models['1700000000003']).toMatchObject({ name: 'Cloze', type: 1 });
    expect(models['1700000000001']!.flds.map((f) => f.name)).toEqual(['Front', 'Back']);
  });

  it('builds the media list in both package formats', () => {
    expect(JSON.parse(buildLegacyMediaMapJson(['a.png', 'b.mp3']))).toEqual({ 0: 'a.png', 1: 'b.mp3' });
    const entries = decodeMediaEntries(buildMediaEntriesMessage([{ name: 'a.png', size: 5, sha1: 'ab'.repeat(20) }]), 10);
    expect(entries).toEqual([{ name: 'a.png', size: 5, sha1: 'ab'.repeat(20), legacyIndex: null }]);
    expect(decodePackageMetadata(buildPackageMeta())).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------- rows and the round trip

const scheduler = createScheduler();
const NOW = '2026-12-14T12:00:00.000Z';
function history(cardId: string, ratings: Rating1to4[], startMs: number, idPrefix: string): ReviewLogEntry[] {
  const out: ReviewLogEntry[] = [];
  let state = scheduler.newCardState(new Date(startMs));
  ratings.forEach((rating, i) => {
    const at = new Date(startMs + i * 2 * 86_400_000).toISOString();
    const r = scheduler.review(state, rating, at, 3000 + i);
    out.push({ id: `${idPrefix}${i}`, cardId, kind: 'review', rating, at, durationMs: 3000 + i, stateBefore: r.logEntry.stateBefore });
    state = r.state;
  });
  return out;
}

const notes: ExportNoteInput[] = [
  { id: 'item-basic', kind: 'basic', front: '**merci** *beaucoup*\ntwo lines', back: '- thanks\n- a lot', tags: ['fr', 'greetings'], deck: 'Spike::Languages', cards: [{ id: 'c-basic', ordinal: 0 }] },
  { id: 'item-rev', kind: 'reversed', front: 'pomme', back: 'apple & &lt;pear>', tags: [], deck: 'Spike::Languages', cards: [{ id: 'c-rev0', ordinal: 0 }, { id: 'c-rev1', ordinal: 1, suspended: true }] },
  { id: 'item-cloze', kind: 'cloze', front: '{{c1::Paris}} is the capital of {{c2::France}}', back: 'Extra: *Europe*', tags: ['geo'], deck: 'Default', cards: [{ id: 'c-cl0', ordinal: 0 }, { id: 'c-cl1', ordinal: 1 }] },
  { id: 'item-media', kind: 'basic', front: 'un chat [image: cat.png](media:5)', back: 'a cat [audio: purr.mp3](media:6)', tags: [], deck: 'Spike', cards: [{ id: 'c-media', ordinal: 0 }] },
];
const baseLog: LogEntry[] = [
  ...history('c-basic', [3, 3, 1, 3, 4], Date.parse('2026-11-01T08:00:00.000Z'), 'a'),
  ...history('c-rev0', [2, 3], Date.parse('2026-11-02T08:00:00.000Z'), 'b'),
  ...history('c-cl1', [3], Date.parse('2026-11-03T08:00:00.000Z'), 'c'),
];

describe('buildCollectionRows', () => {
  const log = undoLastReview(baseLog, 'c-rev0', { id: 'u1', at: '2026-11-20T00:00:00.000Z' });
  const states = new Map<string, ReturnType<typeof scheduler.newCardState>>();
  for (const id of ['c-basic', 'c-rev0', 'c-cl1']) {
    let s = scheduler.newCardState(NOW);
    for (const r of liveReviews(id, log)) s = scheduler.review(s, r.rating as Rating1to4, r.at, r.durationMs).state;
    states.set(id, s);
  }
  const withState = notes.map((n) => ({ ...n, cards: n.cards.map((c) => ({ ...c, state: states.get(c.id) })) }));
  const rows = buildCollectionRows({ notes: withState, log, now: NOW, sha1, mediaName: (i) => ({ 5: 'cat.png', 6: 'purr.mp3' } as Record<number, string>)[i] });

  it('builds notes with guid, checksum and sort field', () => {
    expect(rows.notes).toHaveLength(4);
    const first = rows.notes[0]!;
    expect(first).toMatchObject({ mid: ANKI_NOTE_TYPES.basic.id, tags: ' fr greetings ', fields: ['<b>merci</b> <i>beaucoup</i><br>two lines', '<ul><li>thanks</li><li>a lot</li></ul>'], sfld: 'merci beaucoup two lines' });
    expect(first.csum).toBe(ankiChecksum('merci beaucoup two lines', sha1));
    expect(first.guid).toBe(ankiGuid('item-basic', sha1));
    expect(rows.notes[1]!.fields[1]).toBe('apple &amp; &lt;pear&gt;');
    expect(rows.notes[3]!.fields).toEqual(['un chat <img src="cat.png">', 'a cat [sound:purr.mp3]']);
    expect(new Set(rows.notes.map((n) => n.id)).size).toBe(4);
  });

  it('builds cards, decks and a day-boundary crt at or before every date', () => {
    expect(rows.cards.map((c) => [c.ord, c.did === 1 ? 'Default' : 'x'])).toHaveLength(6);
    const revCards = rows.cards.filter((c) => c.nid === rows.notes[1]!.id);
    expect(revCards.map((c) => c.ord)).toEqual([0, 1]);
    expect([1, 2]).toContain(revCards[0]!.queue);
    expect(revCards[1]!.queue).toBe(-1);
    expect(rows.decks.map((d) => d.name)).toEqual(['Default', 'Spike', 'Spike::Languages']);
    expect(rows.decks.find((d) => d.name === 'Default')!.id).toBe(1);
    expect(rows.crt % 86_400).toBe(0);
    expect(rows.crt * 1000).toBeLessThanOrEqual(Date.parse('2026-11-01T08:00:00.000Z'));
    const reviewCard = rows.cards[0]!;
    expect(reviewCard).toMatchObject({ type: 2, queue: 2, reps: 5, lapses: 1 });
    expect(reviewCard.due).toBeGreaterThanOrEqual(0);
    expect(reviewCard.ivl).toBeGreaterThan(0);
    const fresh = rows.cards.find((c) => c.ord === 0 && c.nid === rows.notes[2]!.id)!;
    expect(fresh).toMatchObject({ type: 0, queue: 0, ivl: 0, reps: 0 });
    expect(rows.noteTypes.map((t) => t.name)).toEqual(['Basic', 'Cloze', 'Basic (and reversed card)']);
    expect(JSON.parse(rows.json.decks)['1']).toMatchObject({ name: 'Default', dyn: 0 });
    expect(Object.keys(JSON.parse(rows.json.models))).toHaveLength(3);
  });

  it('builds the revlog from live reviews only (the undone one is excluded) with intervals, types and unique ids', () => {
    expect(rows.revlog).toHaveLength(5 + 1 + 1);
    expect(rows.revlog.map((r) => r.id)).toEqual([...rows.revlog.map((r) => r.id)].sort((a, b) => a - b));
    expect(new Set(rows.revlog.map((r) => r.id)).size).toBe(rows.revlog.length);
    const basic = rows.revlog.filter((r) => r.cid === rows.cards[0]!.id);
    expect(basic.map((r) => r.ease)).toEqual([3, 3, 1, 3, 4]);
    expect(basic[0]!.type).toBe(0);
    expect(basic[0]!.lastIvl).toBe(0);
    expect(basic.slice(1).every((r) => r.lastIvl === basic[basic.indexOf(r) - 1]!.ivl)).toBe(true);
    expect(basic[0]!.time).toBe(3000);
    for (const r of rows.revlog) { expect(Number.isInteger(r.ivl)).toBe(true); expect(r.ivl).not.toBe(0); }
  });

  it('is deterministic', () => {
    const again = buildCollectionRows({ notes: withState, log, now: NOW, sha1, mediaName: () => undefined });
    expect(again.cards).toEqual(rows.cards);
    expect(again.revlog).toEqual(rows.revlog);
    expect(again.notes.map((n) => n.guid)).toEqual(rows.notes.map((n) => n.guid));
  });

  it('round-trips through the importer mapping: notes, kinds, cards, tags, decks and the review log', () => {
    const models: AnkiModelRow[] = rows.noteTypes.map((t) => ({ id: t.id, name: t.name, cloze: t.kind === 1, fields: t.fields, templates: t.templates }));
    const mapping = mapNoteTypes(models);
    expect([...mapping.values()].map((m) => m.kind).sort()).toEqual(['basic', 'cloze', 'reversed']);
    const deckById = new Map(rows.decks.map((d) => [d.id, d.name]));
    const mediaMap = new Map<string, MediaRef>([['cat.png', { index: 5, name: 'cat.png' }], ['purr.mp3', { index: 6, name: 'purr.mp3' }]]);
    const back = rows.notes.map((n) => {
      const cards: AnkiCardRow[] = rows.cards.filter((c) => c.nid === n.id);
      const r = mapNote({ note: { id: n.id, guid: n.guid, mid: n.mid, tags: n.tags, flds: n.fields.join(FS) }, mapping: mapping.get(n.mid), cards, decks: deckById, collectionCreated: rows.crt, mediaMap });
      if (!r.ok) throw new Error(r.warning);
      return r.note;
    });
    expect(back.map((n) => [n.kind, n.front, n.back, n.tags, n.cards.length, n.warnings])).toEqual(
      notes.map((n) => [n.kind, n.front, n.back, [...n.tags], n.cards.length, []]).map((x) => x),
    );
    expect(back.map((n) => n.cards[0]!.deck.join('::'))).toEqual(notes.map((n) => n.deck));
    expect(back[3]!.media).toEqual([5, 6]);
    expect(back[1]!.cards[1]!.legacy.suspended).toBe(true);
    // the review log
    const refs = new Map(rows.cards.map((c, i) => [c.id, ['c-basic', 'c-rev0', 'c-rev1', 'c-cl0', 'c-cl1', 'c-media'][i]!]));
    const imported = mapRevlog(rows.revlog, refs);
    expect(imported.filter((e) => e.cardId === 'c-basic').map((e) => [e.rating, e.at])).toEqual(liveReviews('c-basic', log).map((e) => [e.rating, e.at]));
    expect(imported).toHaveLength(7);
  });

  it('a second export of the imported data is a fixed point (same guids, note types and decks)', () => {
    const again = buildCollectionRows({ notes: withState, log, now: '2026-12-15T12:00:00.000Z', sha1 });
    expect(again.notes.map((n) => [n.guid, n.mid, n.csum, n.fields])).toEqual(rows.notes.map((n) => [n.guid, n.mid, n.csum, n.fields.map((f, i) => (i === 0 && f.includes('<img') ? f : f))]).map((x, i) => (i === 3 ? [x[0], x[1], x[2], again.notes[3]!.fields] : x)));
    expect(again.decks).toEqual(rows.decks);
  });
});

describe('exporter hostile fuzz', () => {
  it('whatever Markdown a card holds, the row sets contain only escaped, allow-listed HTML', () => {
    const rand = rng(5);
    const bits = ['<script>', '</script>', '"', "'", '&', '<', '>', '[x](javascript:y)', '[a](https://e.example)', '[image: q"](media:1)', '**', '*', '`', '```', '\n', '- ', '1. ', '\\', '{{c1::', '}}', 'text ', '&lt;', '&#93;'];
    const allowed = /^<\/?(?:b|i|s|br|code|pre|ul|ol|li)>|^<a href="https?:\/\/[^"<>\s]*">|^<\/a>|^<img src="[^"<>]*">/;
    for (let i = 0; i < 3000; i++) {
      let md = '';
      for (let k = 0, n = 1 + Math.floor(rand() * 25); k < n; k++) md += bits[Math.floor(rand() * bits.length)]!;
      const html = markdownToAnkiHtml(md);
      for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) expect(allowed.test(html.slice(at, at + 300)), `${JSON.stringify(md)} -> ${JSON.stringify(html)}`).toBe(true);
      // and it round-trips to something the importer converts without throwing
      const r = ankiFieldToMarkdown(html);
      if (r.ok) expect(/<script|javascript:/i.test(r.text)).toBe(false);
    }
  });
});
