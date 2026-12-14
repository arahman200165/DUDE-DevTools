import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import { createScheduler } from '@dude-devtools/savesphere-srs';
import { ensureLayout } from '../../../config/data-dir.js';
import { addBlobRef, recordBlob } from '../../../blobs/registry.js';
import { createLocalBlobStore } from '../../../blobs/local-blob-store.js';
import { buildCaptureBody } from '../../capture/capture-body.js';
import { createDocServices } from '../../docs/wire.js';
import { openStructureFixture } from '../../structure/structure-fixture.js';
import { createCardsService } from '../cards-service.js';
import type { CardsService } from '../cards-service.js';
import { ankiWorld } from './anki-world.js';
import type { AnkiWorld } from './anki-world.js';
import { createDeckExporter } from './deck-export.js';
import type { DeckExporter } from './deck-export.js';

/**
 * The Anki round trip (32-SS5, Milestone 1019, PD-250): decks built through the cards service on one Hub (basic, reversed, cloze, media, a review history with an undone review) are exported as a `.apkg` by the
 * exporter and imported into a FRESH Hub by the importer, through the whole import framework. The same notes, cards, media bytes and review counts arrive, and every card's FSRS state is equal to the source's because
 * both are the deterministic replay of the same log. A second import of the same file changes nothing.
 */
const OWNER = { kind: 'owner', id: 'owner-1' } as const;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const WAV = Buffer.from('RIFF$\0\0\0WAVEfmt ', 'binary');

interface Source { fx: ReturnType<typeof openStructureFixture>; cards: CardsService; docs: ReturnType<typeof createDocServices>; exporter: DeckExporter; blobs: ReturnType<typeof createLocalBlobStore>; root: string }
const sources: Source[] = [];
const worlds: AnkiWorld[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.close();
  for (const s of sources.splice(0)) { s.docs.dispose(); s.fx.close(); rmSync(s.root, { recursive: true, force: true }); }
});

function openSource(): Source {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const root = mkdtempSync(path.join(os.tmpdir(), 'anki-roundtrip-'));
  const blobs = createLocalBlobStore(ensureLayout(path.join(root, 'blobs')));
  const exporter = createDeckExporter({ ctx: fx.ctx, docs, blobs, dir: path.join(root, 'exports', 'decks') });
  const source = { fx, cards, docs, exporter, blobs, root };
  sources.push(source);
  return source;
}

const setBody = (s: Source, itemId: string, text: string): void => {
  const built = buildCaptureBody({ text });
  if (built === null) throw new Error('no body');
  s.docs.importUpdates(itemId, built.updates, s.fx.now());
  s.docs.materializer.run(itemId);
};
const body = (front: string, back: string): string => `## Front\n\n${front}\n\n## Back\n\n${back}\n`;
/** An Anki review id is its instant in milliseconds and unique per collection, so every review of the fixture sits at its own second (two at the same millisecond would be moved by one on export). */
let tick = 0;
const daysAgo = (s: Source, days: number): string => new Date(s.fx.now() - days * 86_400_000 + (++tick) * 1000).toISOString();

function flashcard(s: Source, deckId: string, kind: 'basic' | 'reversed' | 'cloze', text: string | null, ordinals: number[], title: string, tags: string[] = []): string {
  const item = s.fx.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title, collectionIds: [deckId], tags }, s.fx.owner);
  if (text !== null) setBody(s, item.id, text);
  const state = createScheduler().newCardState(new Date(s.fx.now()).toISOString());
  for (const ordinal of ordinals) {
    s.fx.db.prepare(
      `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
       VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).run(item.id, ordinal, kind, state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, null, new Date(s.fx.now()).toISOString());
  }
  return item.id;
}

async function attach(s: Source, itemId: string, bytes: Buffer, name: string, mediaType: string): Promise<string> {
  const put = await s.blobs.put(bytes);
  recordBlob(s.fx.db, { sha256: put.sha256, size: put.size, now: s.fx.now(), created: put.created });
  addBlobRef(s.fx.db, { sha256: put.sha256, ownerKind: 'attachment', ownerId: `att-${put.sha256.slice(0, 8)}`, now: s.fx.now() });
  s.fx.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, 'attachment', 1, ?)")
    .run(`att-${put.sha256.slice(0, 8)}`, itemId, put.sha256, name, mediaType, put.size, new Date(s.fx.now()).toISOString());
  return put.sha256;
}

/** What identifies a card on either Hub (the reviews counted are the live ones: an undone review and its undo entry are not exported): the Front text, its kind and its ordinal; and what must be equal: the whole scheduling state. */
interface Summary { key: string; kind: string; state: string; reps: number; lapses: number; due: string; stability: number; difficulty: number; reviews: number }
const frontOf = (markdown: string): string => /## Front[^\n]*\n+([\s\S]*?)\n+## Back/.exec(markdown)?.[1]?.replace(/\s*\^b[a-z0-9]+/g, '').replace(/\]\([^)]*\)/g, ']').trim() ?? '';

function summarize(rows: (sql: string, ...p: string[]) => unknown[], textOf: (itemId: string) => string): Summary[] {
  const cards = rows('SELECT item_id, ordinal, kind, state, reps, lapses, due, stability, difficulty FROM card_state') as Array<{ item_id: string; ordinal: number; kind: string; state: string; reps: number; lapses: number; due: string; stability: number; difficulty: number }>;
  return cards.map((c) => ({
    key: `${frontOf(textOf(c.item_id))}#${c.ordinal}`, kind: c.kind, state: c.state, reps: c.reps, lapses: c.lapses, due: c.due, stability: c.stability, difficulty: c.difficulty,
    reviews: (rows('SELECT COUNT(*) AS n FROM card_reviews WHERE item_id = ? AND ordinal = ? AND kind = \'review\' AND id NOT IN (SELECT target_id FROM card_reviews WHERE kind = \'undo\' AND target_id IS NOT NULL)', c.item_id, String(c.ordinal))[0] as { n: number }).n,
  })).sort((a, b) => (a.key < b.key ? -1 : 1));
}

describe('export then import into a fresh Hub', () => {
  it('keeps the notes, cards, media bytes, review counts and every card state, and a second import changes nothing', async () => {
    const s = openSource();
    const parent = s.fx.collections.create({ name: 'Languages' }, s.fx.owner).id;
    const child = s.fx.collections.create({ name: 'French', parentId: parent }, s.fx.owner).id;
    s.fx.db.prepare('UPDATE collections SET is_deck = 1 WHERE id IN (?, ?)').run(parent, child);
    const basic = flashcard(s, child, 'basic', body('bonjour', 'hello'), [0], 'bonjour', ['greetings', 'fr']);
    const reversed = flashcard(s, parent, 'reversed', body('pomme', 'apple'), [0, 1], 'pomme');
    const cloze = flashcard(s, child, 'cloze', '## Front\n\nThe {{c1::heart}} pumps {{c2::blood}}.\n\n## Back\n\nExtra: organ\n', [0, 1], 'cloze');
    const media = flashcard(s, child, 'basic', null, [0], 'cat');
    const png = await attach(s, media, PNG, 'cat pic.png', 'image/png');
    const wav = await attach(s, media, WAV, 'purr.wav', 'audio/wav');
    setBody(s, media, body(`a cat [image: cat pic.png](/api/v1/savesphere/blobs/${png}) [audio: purr.wav](/api/v1/savesphere/blobs/${wav})`, 'un chat'));
    flashcard(s, child, 'basic', body('never reviewed', 'new card'), [0], 'never reviewed');

    s.cards.rate(basic, 0, 3, { id: 'r1', at: daysAgo(s, 9) }, OWNER);
    s.cards.rate(basic, 0, 3, { id: 'r2', at: daysAgo(s, 6) }, OWNER);
    s.cards.rate(basic, 0, 1, { id: 'r3', at: daysAgo(s, 2) }, OWNER);
    s.cards.rate(reversed, 1, 4, { id: 'r4', at: daysAgo(s, 2) }, OWNER);
    s.cards.rate(reversed, 0, 2, { id: 'r5', at: daysAgo(s, 1) }, OWNER);
    s.cards.rate(cloze, 0, 3, { id: 'r6', at: daysAgo(s, 3) }, OWNER);
    s.cards.rate(cloze, 0, 1, { id: 'r7', at: daysAgo(s, 2) }, OWNER);
    s.cards.undoLast(cloze, 0, { id: 'u7', at: daysAgo(s, 1) }, OWNER);

    const made = await s.exporter.exportDeck({ deckId: parent, format: 'apkg', actor: OWNER });
    expect(made.counts).toEqual({ decks: 2, notes: 5, cards: 7, reviews: 6, media: 2 });
    const bytes = readFileSync(made.file);
    s.exporter.release(made.file);

    const w = ankiWorld();
    worlds.push(w);
    const id = await w.previewed(bytes, made.fileName);
    const preview = w.service.preview(id);
    expect(preview.anki).toMatchObject({ format: 'legacy-1', schema: 11, notes: { total: 5, basic: 3, reversed: 1, cloze: 1, other: 0 }, cards: { total: 7 }, media: { count: 2 }, reviews: { total: 6, cardsWithHistory: 4 }, fsrs: { fromLog: true } });
    expect(preview.run.warnings).toEqual([]);
    await w.commit(id);
    expect(w.service.report(id).anki).toMatchObject({ cardsCreated: 7, mediaAttached: 2, reviewsAppended: 6, cardsReplayed: 4 });

    // The same notes and cards, with the same review counts and the same state (the replay of the same log).
    const sourceSummary = summarize((sql, ...p) => s.fx.db.prepare(sql).all(...p), (itemId) => noteStateToMarkdown(s.docs.getState(itemId).state));
    const importedSummary = summarize((sql, ...p) => w.fx.rows(sql, ...p), (itemId) => noteStateToMarkdown(w.fx.docs.getState(itemId).state));
    expect(importedSummary).toHaveLength(7);
    expect(importedSummary).toEqual(sourceSummary);
    expect(importedSummary.filter((c) => c.reviews > 0).map((c) => [c.key, c.reviews])).toEqual([['The {{c1::heart}} pumps {{c2::blood}}.#0', 1], ['bonjour#0', 3], ['pomme#0', 1], ['pomme#1', 1]]);

    // Decks, tags and media bytes (by their SHA-256) arrive.
    const decks = w.fx.rows('SELECT c.name AS name, p.name AS parent FROM collections c LEFT JOIN collections p ON p.id = c.parent_id WHERE c.is_deck = 1 ORDER BY c.name') as Array<{ name: string; parent: string | null }>;
    expect(decks.map((d) => d.name)).toEqual(['French', 'Languages']);
    expect(decks.find((d) => d.name === 'French')?.parent).toBe('Languages');
    expect((w.fx.rows("SELECT g.name AS name FROM item_tags t JOIN tags g ON g.id = t.tag_id WHERE g.name IN ('greetings', 'fr') ORDER BY g.name") as Array<{ name: string }>).map((t) => t.name)).toEqual(['fr', 'greetings']);
    expect((w.fx.rows('SELECT blob_sha256 AS sha FROM attachments ORDER BY blob_sha256') as Array<{ sha: string }>).map((r) => r.sha)).toEqual([png, wav].sort());
    const importedMedia = w.fx.rows("SELECT i.id AS id FROM items i JOIN attachments a ON a.item_id = i.id GROUP BY i.id") as Array<{ id: string }>;
    expect(importedMedia).toHaveLength(1);
    expect(noteStateToMarkdown(w.fx.docs.getState(importedMedia[0]!.id).state)).toContain(`/api/v1/savesphere/blobs/${png}`);

    // A second import of the same file: idempotent.
    const before = { cards: w.count('card_state'), reviews: w.count('card_reviews'), items: w.count('items', "type = 'flashcard'"), attachments: w.count('attachments') };
    const again = await w.previewed(bytes, made.fileName);
    expect(w.service.preview(again).plan).toMatchObject({ create: 0, newVersion: 0, unchanged: 5 });
    await w.commit(again);
    expect(w.service.report(again).anki).toMatchObject({ cardsCreated: 0, cardsExisting: 7, reviewsAppended: 0, reviewsDuplicate: 6 });
    expect({ cards: w.count('card_state'), reviews: w.count('card_reviews'), items: w.count('items', "type = 'flashcard'"), attachments: w.count('attachments') }).toEqual(before);
    expect(summarize((sql, ...p) => w.fx.rows(sql, ...p), (itemId) => noteStateToMarkdown(w.fx.docs.getState(itemId).state))).toEqual(sourceSummary);
  }, 90_000);
});
