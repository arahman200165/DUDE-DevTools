import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import { createScheduler, replayCardState } from '@dude-devtools/savesphere-srs';
import type { LogEntry } from '@dude-devtools/savesphere-srs';
import { APKG_REFUSED_MESSAGES, APKG_REEXPORT_HINT_REASONS, APKG_REFUSED_REASONS } from '@dude-devtools/savesphere-srs/anki';
import { SAVESPHERE_IMPORT_ANKI_REFUSALS } from '@dude-devtools/contracts/hub';
import { ankiWorld } from './anki-world.js';
import type { AnkiWorld } from './anki-world.js';
import { buildCorpus } from './apkg-corpus.js';
import { buildPackage, sampleData } from './apkg-fixtures.js';
import type { PackageFormat } from './apkg-fixtures.js';

/**
 * The Anki importer through the whole SS3 framework (32-SS5, Milestone 1019, PD-250): stage, parse (the real worker implementation in process), preview, commit and report over a real Hub library. The good fixtures in all three package
 * formats, the preview's contents, what a commit writes (decks, cards, media, review log, FSRS state by replay), idempotence on a second import, a changed package, the limits checked again at commit, and that a refused package
 * writes nothing at all. The 68-case reader corpus is specced in `apkg-hostile.spec.ts`; here a handful of representative refusals prove the framework side.
 */
let root = '';
beforeAll(() => { root = mkdtempSync(path.join(os.tmpdir(), 'anki-import-')); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });
const worlds: AnkiWorld[] = [];
afterEach(() => { for (const w of worlds.splice(0)) w.close(); });
const open = (options: Parameters<typeof ankiWorld>[0] = {}): AnkiWorld => { const w = ankiWorld(options); worlds.push(w); return w; };

const textOf = (w: AnkiWorld, itemId: string): string => noteStateToMarkdown(w.fx.docs.getState(itemId).state);
interface CardRow { title: string; item_id: string; ordinal: number; kind: string; state: string; reps: number; lapses: number; due: string; stability: number; difficulty: number }
const cardRows = (w: AnkiWorld): CardRow[] => w.fx.rows('SELECT i.title AS title, s.item_id, s.ordinal, s.kind, s.state, s.reps, s.lapses, s.due, s.stability, s.difficulty FROM card_state s JOIN items i ON i.id = s.item_id ORDER BY i.title, s.ordinal') as unknown as CardRow[];

/** The state of every card with a live review, replayed independently from the stored log (the rule: FSRS state is the replay of the log, nothing else). */
export function expectStateIsReplayOfLog(w: AnkiWorld): number {
  const scheduler = createScheduler();
  let replayed = 0;
  for (const card of cardRows(w)) {
    const log = (w.fx.rows('SELECT id, kind, rating, reviewed_at, duration_ms, target_id FROM card_reviews WHERE item_id = ? AND ordinal = ? ORDER BY reviewed_at, id', card.item_id, card.ordinal) as unknown as Array<{ id: string; kind: string; rating: number | null; reviewed_at: string; duration_ms: number; target_id: string | null }>)
      .map((r): LogEntry => (r.kind === 'undo'
        ? { id: r.id, cardId: `${card.item_id}:${card.ordinal}`, kind: 'undo', targetId: r.target_id as string, at: r.reviewed_at }
        : { id: r.id, cardId: `${card.item_id}:${card.ordinal}`, kind: 'review', rating: r.rating as 1 | 2 | 3 | 4, at: r.reviewed_at, durationMs: r.duration_ms, stateBefore: scheduler.newCardState(r.reviewed_at) }));
    if (log.length === 0) { expect(card.state).toBe('new'); expect(card.reps).toBe(0); continue; }
    const want = replayCardState(`${card.item_id}:${card.ordinal}`, log, { now: '2026-10-31T00:00:00.000Z', scheduler });
    expect({ state: card.state, reps: card.reps, lapses: card.lapses, due: card.due, stability: card.stability, difficulty: card.difficulty })
      .toEqual({ state: want.state, reps: want.reps, lapses: want.lapses, due: want.due, stability: want.stability, difficulty: want.difficulty });
    replayed += 1;
  }
  return replayed;
}

describe('the good fixtures through the whole pipeline', () => {
  for (const format of ['legacy1', 'legacy2', 'latest'] as PackageFormat[]) {
    it(`${format}: previews, commits and reports decks, cards, media and the review log`, async () => {
      const w = open();
      const id = await w.previewed(buildPackage(format, sampleData(), root));
      expect(w.run(id).state).toBe('previewed');
      // Nothing is written before the commit: no item, no deck, no card, no review, no attachment.
      for (const table of ['items', 'card_state', 'card_reviews', 'attachments']) expect(w.count(table)).toBe(0);
      expect(w.fx.rows('SELECT id FROM collections')).toHaveLength(0);

      const preview = w.service.preview(id);
      expect(preview.sample).toEqual([]);
      expect(preview.anki).toMatchObject({
        format: format === 'legacy1' ? 'legacy-1' : format === 'legacy2' ? 'legacy-2' : 'latest', schema: format === 'latest' ? 18 : 11, deckCount: 2,
        notes: { total: 12, basic: 6, reversed: 2, cloze: 2, other: 2 }, cards: { total: 15, basic: 8, reversed: 4, cloze: 3 }, media: { count: 2 },
        reviews: { total: 7, cardsWithHistory: 4 }, fsrs: { fromLog: true, cardsFromLog: 4, cardsNew: 11 },
        legacy: { cardsSeen: 15, learning: 1, review: 4, suspended: 1 },
      });
      expect(preview.anki?.decks).toEqual([{ name: 'Spike::Hostile', cards: 3 }, { name: 'Spike::Languages', cards: 12 }]);
      expect(preview.plan).toEqual({ create: 12, newVersion: 0, unchanged: 0 });
      // Warnings are closed codes with counts and example ids, never field content.
      expect(Object.fromEntries(preview.run.warnings.map((x) => [x.code, x.count]))).toMatchObject({ 'note-type-other': 2, 'orphan-card': 1, 'revlog-manual-skipped': 1, 'revlog-orphan': 1, 'media-unreferenced': 1 });
      expect(JSON.stringify(preview)).not.toMatch(/bonjour|merci|script/i);

      await w.commit(id);
      const report = w.service.report(id);
      expect(report.state).toBe('committed');
      expect(report.counts).toMatchObject({ staged: 12, created: 12, versioned: 0, unchanged: 0, skipped: 0, failed: 0 });
      expect(report.anki).toEqual({ decks: 3, cardsCreated: 15, cardsExisting: 0, mediaAttached: 2, reviewsAppended: 7, reviewsDuplicate: 0, cardsReplayed: 4 });

      // Decks: one collection per Anki deck (parents too), flagged, under the run collection.
      const decks = w.fx.rows('SELECT c.name AS name, c.is_deck AS is_deck, p.name AS parent FROM collections c LEFT JOIN collections p ON p.id = c.parent_id ORDER BY c.name') as unknown as Array<{ name: string; is_deck: number; parent: string | null }>;
      expect(decks.filter((d) => d.is_deck === 1).map((d) => `${d.parent}>${d.name}`)).toEqual(['Spike>Hostile', 'Spike>Languages', expect.stringMatching(/^Import: Anki package .*>Spike$/)]);
      expect(decks.find((d) => d.parent === null)?.name).toMatch(/^Import: Anki package /);
      // Cards: a flashcard item per note with the kind, new FSRS state unless it has history, and the source tag.
      expect(w.count('items', "type = 'flashcard'")).toBe(12);
      const cards = cardRows(w);
      expect(cards).toHaveLength(15);
      expect(cards.filter((c) => c.kind === 'reversed').map((c) => c.ordinal).sort()).toEqual([0, 0, 1, 1]);
      expect(cards.filter((c) => c.kind === 'cloze').map((c) => c.ordinal).sort()).toEqual([0, 0, 1]);
      expect(w.count('card_reviews')).toBe(7);
      expect(expectStateIsReplayOfLog(w)).toBe(4);
      expect(cards.filter((c) => c.state !== 'new')).toHaveLength(4);
      expect(w.count('item_tags t JOIN tags g ON g.id = t.tag_id', "g.name = 'imported:anki-apkg'")).toBe(12);
      // Bodies: the Front and Back sections, media as attachment links, nothing executable (a script tag in a field is kept as escaped text).
      const chat = cards.find((c) => c.title.startsWith('un chat'))!;
      const chatText = textOf(w, chat.item_id);
      expect(chatText).toMatch(/## Front/);
      expect(chatText).toMatch(/\[image: cat\.png\]\(\/api\/v1\/savesphere\/blobs\/[0-9a-f]{64}\)/);
      expect(chatText).toMatch(/\[audio: purr\.mp3\]\(\/api\/v1\/savesphere\/blobs\/[0-9a-f]{64}\)/);
      expect(w.count('attachments')).toBe(2);
      expect(w.count('attachments', 'item_id = ?', chat.item_id)).toBe(2);
      for (const c of cards) { const text = textOf(w, c.item_id); expect(text).not.toMatch(/(^|[^\\])<(script|img|a)\b/i); }
      // The audit rows of the framework carry ids and counts, never a deck or a card text.
      const audit = JSON.stringify(w.fx.outbox().filter((row) => row.event.startsWith('savesphere.import-')));
      expect(audit).toContain('savesphere.import-committed');
      expect(audit).not.toMatch(/bonjour|Languages|merci/);
    }, 60_000);
  }

  it('a second import of the same package is idempotent: nothing is created, duplicated or rescheduled', async () => {
    const w = open();
    const bytes = buildPackage('latest', sampleData(), root);
    await w.importAll(bytes);
    const items = w.count('items');
    const before = cardRows(w);
    const reviews = w.fx.rows('SELECT id FROM card_reviews ORDER BY id');
    const second = await w.previewed(bytes);
    expect(w.service.preview(second).plan).toEqual({ create: 0, newVersion: 0, unchanged: 12 });
    await w.commit(second);
    const report = w.service.report(second);
    expect(report.counts).toMatchObject({ created: 0, versioned: 0, unchanged: 12, skipped: 0, failed: 0 });
    expect(report.anki).toMatchObject({ cardsCreated: 0, cardsExisting: 15, reviewsAppended: 0, reviewsDuplicate: 7 });
    expect(w.count('items', "type = 'flashcard'")).toBe(12);
    expect(w.count('items')).toBe(items + 1); // the second run's report note
    expect(cardRows(w)).toEqual(before);
    expect(w.fx.rows('SELECT id FROM card_reviews ORDER BY id')).toEqual(reviews);
    expect(w.count('attachments')).toBe(2);
  }, 60_000);

  it('a changed package only adds what is new: tags and cards, never a second item or a lost review', async () => {
    const w = open();
    await w.importAll(buildPackage('latest', sampleData(), root));
    const data = sampleData();
    data.notes[0]!.tags = ' greetings fr extra ';
    data.cards.push({ id: 4100, nid: 3001, did: 2001, ord: 0, type: 0, queue: 0, due: 7, ivl: 0, factor: 0, reps: 0, lapses: 0 }, { id: 4101, nid: 3004, did: 2001, ord: 1, type: 0, queue: 0, due: 8, ivl: 0, factor: 0, reps: 0, lapses: 0 });
    const id = await w.previewed(buildPackage('latest', data, root));
    expect(w.service.preview(id).plan).toMatchObject({ create: 0 });
    await w.commit(id);
    expect(w.service.report(id).counts.versioned).toBe(1);
    expect(w.count('items', "type = 'flashcard'")).toBe(12);
    expect(w.count('card_state')).toBe(15);
    expect(w.count('item_tags t JOIN tags g ON g.id = t.tag_id', "g.name = 'extra'")).toBe(1);
    expectStateIsReplayOfLog(w);
  }, 60_000);

  it('limits are enforced again at commit: a staged package over a lowered limit writes nothing and fails the run', async () => {
    const w = open({ limits: { notes: 3 } });
    const id = await w.previewed(buildPackage('latest', sampleData(), root));
    w.service.startCommit(id, w.service.preview(id).digest, { kind: 'owner', id: 'owner-1' });
    const result = await w.service.runCommit({ runId: id }, 3);
    expect(result.summary).toMatch(/failed/i);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'commit-failed' });
    for (const table of ['items', 'card_state', 'card_reviews', 'attachments']) expect(w.count(table)).toBe(0);
  }, 60_000);

  it('a commit cancelled between batches stops, keeps the batches done and resumes without duplicating', async () => {
    let cancelled = false;
    const w = open({ batchMax: 4, hooks: { beforeBatch: (runId, batch) => { if (batch === 1 && !cancelled) { cancelled = true; throw new Error('crash'); } } } });
    const id = await w.previewed(buildPackage('latest', sampleData(), root));
    w.service.startCommit(id, w.service.preview(id).digest, { kind: 'owner', id: 'owner-1' });
    await expect(w.service.runCommit({ runId: id }, 1)).rejects.toThrow('crash');
    expect(w.count('items', "type = 'flashcard'")).toBe(4);
    await w.service.runCommit({ runId: id }, 2);
    expect(w.run(id).state).toBe('committed');
    expect(w.count('items', "type = 'flashcard'")).toBe(12);
    expect(w.count('card_state')).toBe(15);
    expect(w.count('card_reviews')).toBe(7);
    expectStateIsReplayOfLog(w);
  }, 60_000);
});

describe('a refused package writes nothing', () => {
  const cases: Array<[string, string]> = [
    ['s15-meta-version-4', 'package-too-new'], ['s12-schema-newer-19', 'schema-too-new'], ['z22-encrypted-flag', 'zip-encrypted'], ['s05-trigger', 'sqlite-hostile-schema'],
    ['m03-json-array', 'media-map-invalid'], ['z11-traversal-dotdot', 'unsafe-path'],
  ];
  for (const [caseId, reason] of cases) {
    it(`${caseId} ends the run failed with the closed reason ${reason}, no preview and no commit`, async () => {
      const w = open();
      const dir = path.join(root, `refused-${caseId}`);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'case.apkg');
      await buildCorpus({ outside: path.join(dir, 'outside'), dir }).find((c) => c.id === caseId)!.make(file);
      const id = await w.previewed(readFileSync(file));
      expect(w.run(id)).toMatchObject({ state: 'failed', error: 'anki-refused', refusal: reason });
      expect(() => w.service.preview(id)).toThrow();
      expect(() => w.service.startCommit(id, 'a'.repeat(64), { kind: 'owner', id: 'owner-1' })).toThrow();
      for (const table of ['items', 'collections', 'card_state', 'card_reviews', 'attachments', 'import_staged_items']) expect(w.count(table)).toBe(0);
      const audit = JSON.stringify(w.fx.outbox().filter((row) => row.event === 'savesphere.import-refused'));
      expect(audit).toContain(reason);
    }, 60_000);
  }
});

describe('the closed codes', () => {
  it('every refusal reason of the reader has a contract code and an owner-facing sentence; the re-export hint is only for the three newer-version reasons', () => {
    expect([...SAVESPHERE_IMPORT_ANKI_REFUSALS]).toEqual([...APKG_REFUSED_REASONS]);
    for (const reason of APKG_REFUSED_REASONS) expect(APKG_REFUSED_MESSAGES[reason]).toMatch(/^[A-Z].*\.$/);
    expect([...APKG_REEXPORT_HINT_REASONS]).toEqual(['package-too-new', 'schema-too-new', 'schema-unsupported']);
  });
});
