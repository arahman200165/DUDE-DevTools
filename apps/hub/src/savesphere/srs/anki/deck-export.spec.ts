import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createScheduler } from '@dude-devtools/savesphere-srs';
import { ensureLayout } from '../../../config/data-dir.js';
import { addBlobRef, recordBlob } from '../../../blobs/registry.js';
import { createLocalBlobStore } from '../../../blobs/local-blob-store.js';
import { buildCaptureBody } from '../../capture/capture-body.js';
import { createDocServices } from '../../docs/wire.js';
import { openStructureFixture } from '../../structure/structure-fixture.js';
import { createCardsService } from '../cards-service.js';
import type { CardsService } from '../cards-service.js';
import { readApkg } from './apkg-reader.js';
import { createZipOut, ZipOutError } from './apkg-zip-out.js';
import { cleanDeckName, createDeckExporter, csvCell, safeMediaName } from './deck-export.js';
import type { DeckExporter } from './deck-export.js';

/**
 * The deck exporter (32-SS5, Milestone 1019, PD-250): the `.apkg` round trip through the importer's reader (notes, cards, media bytes, revlog with an undone review cancelled), the Markdown and CSV lists (RFC 4180, the
 * formula-injection prefix), the scope (sub-collections in, trashed items and collections out), the refusals and the audit row (ids and counts only), and the production zip writer.
 */
interface Rig {
  fx: ReturnType<typeof openStructureFixture>;
  cards: CardsService;
  docs: ReturnType<typeof createDocServices>;
  exporter: DeckExporter;
  root: string;
  dir: string;
  blobs: ReturnType<typeof createLocalBlobStore>;
}
const rigs: Rig[] = [];
afterEach(() => { for (const rig of rigs.splice(0)) { rig.docs.dispose(); rig.fx.close(); rmSync(rig.root, { recursive: true, force: true }); } });

function open(cardsMax?: number): Rig {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const root = mkdtempSync(path.join(os.tmpdir(), 'deck-export-'));
  const blobs = createLocalBlobStore(ensureLayout(path.join(root, 'blobs')));
  const dir = path.join(root, 'exports', 'decks');
  const exporter = createDeckExporter({ ctx: fx.ctx, docs, blobs, dir, ...(cardsMax === undefined ? {} : { cardsMax }) });
  const rig: Rig = { fx, cards, docs, exporter, root, dir, blobs };
  rigs.push(rig);
  return rig;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const deckOf = (rig: Rig, name: string, parentId?: string): string => rig.fx.collections.create({ name, ...(parentId === undefined ? {} : { parentId }) }, rig.fx.owner).id;

/** Writes a body into an item that has none yet. */
function setBody(rig: Rig, itemId: string, text: string): void {
  const built = buildCaptureBody({ text });
  if (built === null) throw new Error('no body');
  rig.docs.importUpdates(itemId, built.updates, rig.fx.now());
  rig.docs.materializer.run(itemId);
}

/** A flashcard item with a Front and Back body and one card per ordinal, in `deckId`. */
function flashcard(rig: Rig, deckId: string, kind: 'basic' | 'reversed' | 'cloze', body: string | null, ordinals: number[], title: string, tags: string[] = []): string {
  const item = rig.fx.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title, collectionIds: [deckId], tags }, rig.fx.owner);
  if (body !== null) setBody(rig, item.id, body);
  const state = createScheduler().newCardState(new Date(rig.fx.now()).toISOString());
  for (const ordinal of ordinals) {
    rig.fx.db.prepare(
      `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
       VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).run(item.id, ordinal, kind, state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, null, new Date(rig.fx.now()).toISOString());
  }
  return item.id;
}

const body = (front: string, back: string): string => `## Front\n\n${front}\n\n## Back\n\n${back}\n`;
const daysAgo = (rig: Rig, days: number): string => new Date(rig.fx.now() - days * 86_400_000).toISOString();

async function storeBlob(rig: Rig, itemId: string, bytes: Buffer, name: string, mediaType: string): Promise<string> {
  const put = await rig.blobs.put(bytes);
  recordBlob(rig.fx.db, { sha256: put.sha256, size: put.size, now: rig.fx.now(), created: put.created });
  addBlobRef(rig.fx.db, { sha256: put.sha256, ownerKind: 'attachment', ownerId: `att-${put.sha256.slice(0, 8)}`, now: rig.fx.now() });
  rig.fx.db.prepare(
    "INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, 'attachment', 1, ?)",
  ).run(`att-${put.sha256.slice(0, 8)}`, itemId, put.sha256, name, mediaType, put.size, new Date(rig.fx.now()).toISOString());
  return put.sha256;
}

const read = (rig: Rig, file: string): string => readFileSync(file, 'utf8');
const OWNER = { kind: 'owner', id: 'owner-1' } as const;

describe('apkg', () => {
  it('round-trips through the importer reader: basic, reversed (one note, two cards), cloze, media bytes, tags, decks and the live review log', async () => {
    const rig = open();
    const parent = deckOf(rig, 'Languages');
    const child = deckOf(rig, 'French', parent);
    rig.fx.db.prepare('UPDATE collections SET is_deck = 1 WHERE id = ?').run(parent);
    const basic = flashcard(rig, child, 'basic', body('bonjour', 'hello'), [0], 'bonjour', ['greetings', 'fr']);
    const reversed = flashcard(rig, parent, 'reversed', body('pomme', 'apple'), [0, 1], 'pomme');
    const cloze = flashcard(rig, child, 'cloze', '## Front\n\nThe {{c1::heart}} pumps {{c2::blood}}.\n\n## Back\n\nExtra: organ\n', [0, 1], 'cloze');
    const withMedia = flashcard(rig, child, 'basic', null, [0], 'cat');
    const sha = await storeBlob(rig, withMedia, PNG, 'cat pic.png', 'image/png');
    setBody(rig, withMedia, body(`a cat [image: cat pic.png](/api/v1/savesphere/blobs/${sha})`, 'un chat'));

    rig.cards.rate(basic, 0, 3, { id: 'r1', at: daysAgo(rig, 5) }, OWNER);
    rig.cards.rate(basic, 0, 3, { id: 'r2', at: daysAgo(rig, 3) }, OWNER);
    rig.cards.rate(reversed, 1, 4, { id: 'r3', at: daysAgo(rig, 2) }, OWNER);
    rig.cards.rate(cloze, 0, 1, { id: 'r4', at: daysAgo(rig, 2) }, OWNER);
    rig.cards.undoLast(cloze, 0, { id: 'u4', at: daysAgo(rig, 1) }, OWNER);

    const made = await rig.exporter.exportDeck({ deckId: parent, format: 'apkg', actor: OWNER });
    try {
      expect(made.counts).toEqual({ decks: 2, notes: 4, cards: 6, reviews: 3, media: 1 });
      expect(made.mediaType).toBe('application/octet-stream');
      expect(made.fileName).toMatch(/^dude-languages-\d{8}\.apkg$/);
      expect(statSync(made.file).size).toBe(made.bytes);
      expect(path.dirname(made.file)).toBe(rig.dir);

      const staging = path.join(rig.root, 'staging');
      mkdirSync(staging);
      const apkg = await readApkg(made.file, staging);
      expect(apkg.format).toBe('legacy-1');
      expect(apkg.schema).toBe(11);
      expect(apkg.notes).toHaveLength(4);
      expect(apkg.cards).toHaveLength(6);
      expect(apkg.revlog).toHaveLength(3);
      expect([...apkg.decks.values()].sort()).toEqual(['Default', 'Languages', 'Languages::French']);
      expect(apkg.models.map((m) => m.name).sort()).toEqual(['Basic', 'Basic (and reversed card)', 'Cloze']);
      const fields = apkg.notes.map((n) => n.flds.split('\x1f').join(' | '));
      expect(fields.some((f) => f.startsWith('bonjour | hello'))).toBe(true);
      expect(fields.some((f) => f.includes('{{c1::heart}} pumps {{c2::blood}}.'))).toBe(true);
      expect(fields.some((f) => f.includes('<img src="cat pic.png">'))).toBe(true);
      expect(apkg.notes.find((n) => n.flds.startsWith('bonjour'))?.tags).toContain('greetings');
      // The reversed note holds both cards; the cloze note one card per cloze number.
      const reversedNote = apkg.notes.find((n) => n.flds.split('\x1f')[0] === 'pomme')!;
      expect(apkg.cards.filter((c) => c.nid === reversedNote.id).map((c) => c.ord).sort()).toEqual([0, 1]);
      // The media file travelled with its bytes under the attachment's display name.
      const media = [...apkg.media.values()];
      expect(media.map((m) => m.name)).toEqual(['cat pic.png']);
      expect(readFileSync(media[0]!.file)).toEqual(PNG);
      // The cancelled review is not in the revlog; the live reviews of two cards are.
      expect(apkg.revlog.map((r) => r.ease).sort()).toEqual([3, 3, 4]);
    } finally {
      rig.exporter.release(made.file);
    }
    expect(existsSync(made.file)).toBe(false);
    expect(readdirSync(rig.dir).filter((n) => n.startsWith('scratch-'))).toEqual([]);
    const audit = rig.fx.outbox().filter((row) => row.event === 'savesphere.deck-exported');
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.payload_json)).toMatchObject({ format: 'apkg', notes: 4, cards: 6, reviews: 3, media: 1 });
    expect(audit[0]!.payload_json).not.toMatch(/Languages|French|bonjour|heart/);
  });

  it('exports every deck when no deck is named and covers nothing outside a deck', async () => {
    const rig = open();
    const a = deckOf(rig, 'A');
    const b = deckOf(rig, 'B');
    const plain = deckOf(rig, 'Not a deck');
    rig.fx.db.prepare('UPDATE collections SET is_deck = 1 WHERE id IN (?, ?)').run(a, b);
    flashcard(rig, a, 'basic', body('q1', 'a1'), [0], 'q1');
    flashcard(rig, b, 'basic', body('q2', 'a2'), [0], 'q2');
    flashcard(rig, plain, 'basic', body('hidden', 'x'), [0], 'hidden');
    const made = await rig.exporter.exportDeck({ deckId: null, format: 'csv', actor: OWNER });
    expect(made.counts).toMatchObject({ decks: 2, notes: 2, cards: 2 });
    expect(read(rig, made.file)).not.toContain('hidden');
    rig.exporter.release(made.file);
  });

  it('exports an empty deck as a valid empty package', async () => {
    const rig = open();
    const deck = deckOf(rig, 'Empty');
    const made = await rig.exporter.exportDeck({ deckId: deck, format: 'apkg', actor: OWNER });
    expect(made.counts).toEqual({ decks: 0, notes: 0, cards: 0, reviews: 0, media: 0 });
    const staging = path.join(rig.root, 'staging-empty');
    mkdirSync(staging);
    const apkg = await readApkg(made.file, staging);
    expect(apkg.notes).toHaveLength(0);
    rig.exporter.release(made.file);
  });
});

describe('scope and refusals', () => {
  it('leaves out trashed items, trashed sub-collections and unknown ids', async () => {
    const rig = open();
    const deck = deckOf(rig, 'D');
    const sub = deckOf(rig, 'Sub', deck);
    const trashedSub = deckOf(rig, 'Gone', deck);
    flashcard(rig, deck, 'basic', body('kept', 'k'), [0], 'kept');
    const trashed = flashcard(rig, deck, 'basic', body('trashed card', 't'), [0], 'trashed card');
    flashcard(rig, sub, 'basic', body('in sub', 's'), [0], 'in sub');
    flashcard(rig, trashedSub, 'basic', body('in trashed sub', 'x'), [0], 'in trashed sub');
    rig.fx.items.trash(trashed, rig.fx.owner);
    rig.fx.collections.trash(trashedSub, rig.fx.owner);
    const made = await rig.exporter.exportDeck({ deckId: deck, format: 'markdown', actor: OWNER });
    const text = read(rig, made.file);
    expect(text).toContain('kept');
    expect(text).toContain('in sub');
    expect(text).not.toContain('trashed card');
    expect(text).not.toContain('in trashed sub');
    expect(made.counts).toMatchObject({ notes: 2, cards: 2 });
    rig.exporter.release(made.file);

    await expect(rig.exporter.exportDeck({ deckId: trashedSub, format: 'csv', actor: OWNER })).rejects.toMatchObject({ code: 'not-found' });
    await expect(rig.exporter.exportDeck({ deckId: '0198f8a0-0000-7000-8000-000000000000', format: 'csv', actor: OWNER })).rejects.toMatchObject({ code: 'not-found' });
    expect(rig.fx.outbox().filter((row) => row.event === 'savesphere.deck-exported')).toHaveLength(1);
  });

  it('refuses more cards than the ceiling as limit-exceeded and writes nothing', async () => {
    const rig = open(2);
    const deck = deckOf(rig, 'Big');
    for (const n of [1, 2, 3]) flashcard(rig, deck, 'basic', body(`q${n}`, `a${n}`), [0], `q${n}`);
    await expect(rig.exporter.exportDeck({ deckId: deck, format: 'csv', actor: OWNER })).rejects.toMatchObject({ code: 'limit-exceeded' });
    expect(readdirSync(rig.dir)).toEqual([]);
    expect(rig.fx.outbox().filter((row) => row.event === 'savesphere.deck-exported')).toEqual([]);
  });

  it('sweeps day-old leftovers when the exporter is made and releases only files inside its directory', () => {
    const rig = open();
    const old = path.join(rig.dir, 'deck-old.csv');
    const fresh = path.join(rig.dir, 'deck-fresh.csv');
    const other = path.join(rig.dir, 'keep.txt');
    for (const file of [old, fresh, other]) writeFileSync(file, 'x');
    const past = new Date(Date.now() - 3 * 86_400_000);
    utimesSync(old, past, past);
    utimesSync(other, past, past);
    createDeckExporter({ ctx: rig.fx.ctx, docs: rig.docs, blobs: rig.blobs, dir: rig.dir });
    expect([existsSync(old), existsSync(fresh), existsSync(other)]).toEqual([false, true, true]);
    const outside = path.join(rig.root, 'outside.txt');
    writeFileSync(outside, 'x');
    rig.exporter.release(outside);
    expect(existsSync(outside)).toBe(true);
  });
});

describe('markdown', () => {
  it('lists each deck as a heading and each card as an inert line, with tags', async () => {
    const rig = open();
    const deck = deckOf(rig, 'Bio');
    flashcard(rig, deck, 'basic', body('mitochondria', 'powerhouse'), [0], 'm', ['cell', 'high school']);
    flashcard(rig, deck, 'reversed', body('pomme', 'apple'), [0, 1], 'p');
    flashcard(rig, deck, 'cloze', '## Front\n\nThe {{c1::heart}} pumps.\n\n## Back\n\nExtra\n', [0], 'c');
    flashcard(rig, deck, 'basic', body('# not a heading', '<script>alert(1)</script>'), [0], 'h');
    flashcard(rig, deck, 'basic', body('line one\n\nline two', 'back'), [0], 'multi');
    const made = await rig.exporter.exportDeck({ deckId: deck, format: 'markdown', actor: OWNER });
    expect(made.mediaType).toBe('text/markdown; charset=utf-8');
    expect(made.fileName).toMatch(/\.md$/);
    const text = read(rig, made.file);
    expect(text.startsWith('# Bio\n\n')).toBe(true);
    expect(text).toContain('- mitochondria :: powerhouse #cell #high_school');
    expect(text).toContain('- pomme ::: apple');
    expect(text).toContain('- The {{c1::heart}} pumps. :: Extra');
    expect(text.split('\n').filter((line) => /^#{1,6} /.test(line))).toEqual(['# Bio']);
    expect(text).toContain('- **Front**\n  line one');
    expect(text).not.toMatch(/<(?:b|i|br|img)\b/);
    rig.exporter.release(made.file);
  });

  it('cleans deck names: no control characters and no :: inside one name', () => {
    expect(cleanDeckName('a::b\n\u0007c')).toBe('a:b c');
    expect(cleanDeckName('  ::  ')).toBe('Untitled');
    expect(cleanDeckName('x'.repeat(500))).toHaveLength(120);
  });
});

describe('csv', () => {
  it('writes front,back,deck,tags with RFC 4180 quoting and the formula-injection prefix', async () => {
    const rig = open();
    const deck = deckOf(rig, 'Sheet, "one"');
    flashcard(rig, deck, 'basic', body("=cmd|' /C calc'!A0", 'plain'), [0], 'a');
    flashcard(rig, deck, 'basic', body('@SUM(1)', '+1'), [0], 'b');
    flashcard(rig, deck, 'basic', body('-2+3', 'ok'), [0], 'c');
    flashcard(rig, deck, 'basic', body('has, comma and "quote"', 'two\n\nlines'), [0], 'd', ['t1', 'two words']);
    flashcard(rig, deck, 'cloze', '## Front\n\nThe {{c1::heart}} pumps.\n\n## Back\n\nExtra text\n', [0], 'e');
    const made = await rig.exporter.exportDeck({ deckId: deck, format: 'csv', actor: OWNER });
    expect(made.mediaType).toBe('text/csv; charset=utf-8');
    const text = read(rig, made.file);
    expect(text.startsWith('front,back,deck,tags\r\n')).toBe(true);
    expect(text).toContain("'=cmd|' /C calc'!A0,plain,\"Sheet, \"\"one\"\"\",\r\n");
    expect(text).toContain("'@SUM(1),'+1,");
    expect(text).toContain("'-2+3,ok,");
    expect(text).toContain('"has, comma and ""quote""","two\n\nlines","Sheet, ""one""",t1 two_words\r\n');
    expect(text).toContain('The {{c1::heart}} pumps.,Extra text,');
    expect(text.split('\r\n').filter((row) => row !== '')).toHaveLength(6);
    // No cell of any row starts with a formula character.
    for (const cell of ["=a", "+a", "-a", "@a", "\ta", "\ra"]) expect(csvCell(cell).replace(/^"/, '').startsWith("'")).toBe(true);
    expect(csvCell('safe')).toBe('safe');
    rig.exporter.release(made.file);
  });
});

describe('the media name rules', () => {
  it('makes a safe, unhidden name with an extension from the media type', () => {
    expect(safeMediaName('../../etc/pa"ss[1].png', undefined)).toBe('.._.._etc_pa_ss_1_.png'.replace(/^\.+/, ''));
    expect(safeMediaName('.hidden', 'image/png')).toBe('hidden.png');
    expect(safeMediaName('', 'audio/mpeg')).toBe('media.mp3');
    expect(safeMediaName('x'.repeat(300), undefined).length).toBeLessThanOrEqual(100);
  });

  it('gives two media with the same name two unique file names', async () => {
    const rig = open();
    const deck = deckOf(rig, 'M');
    const item = flashcard(rig, deck, 'basic', null, [0], 'm');
    const one = await storeBlob(rig, item, Buffer.from('one'), 'pic.png', 'image/png');
    const two = await storeBlob(rig, item, Buffer.from('two'), 'pic.png', 'image/png');
    setBody(rig, item, body(`[image: pic.png](/api/v1/savesphere/blobs/${one}) [image: pic.png](/api/v1/savesphere/blobs/${two})`, 'back'));
    const made = await rig.exporter.exportDeck({ deckId: deck, format: 'apkg', actor: OWNER });
    const staging = path.join(rig.root, 'staging-names');
    mkdirSync(staging);
    const apkg = await readApkg(made.file, staging);
    expect([...apkg.media.values()].map((m) => m.name).sort()).toEqual(['pic-2.png', 'pic.png']);
    rig.exporter.release(made.file);
    expect(createHash('sha256').update('one').digest('hex')).toBe(one);
  });
});

describe('the production zip writer', () => {
  it('streams stored and deflated entries with data descriptors that a reader opens, and refuses a bad or repeated name', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zip-out-'));
    try {
      const file = path.join(dir, 'a.zip');
      const zip = createZipOut(file);
      await zip.addBuffer('media', Buffer.from('{"0":"a.txt"}'), 8);
      await zip.addStream('0', Readable.from([Buffer.from('hello '), Buffer.from('world')]), 0);
      await expect(zip.addBuffer('0', Buffer.from('again'), 0)).rejects.toBeInstanceOf(ZipOutError);
      for (const name of ['', '../x', 'a/b', 'a\\b', '..']) await expect(zip.addBuffer(name, Buffer.from('x'), 0)).rejects.toMatchObject({ code: 'bad-name' });
      const bytes = await zip.finish();
      expect(statSync(file).size).toBe(bytes);
      await expect(zip.addBuffer('late', Buffer.from('x'), 0)).rejects.toMatchObject({ code: 'finished' });
      // Read it back with the system zip reader of the importer stack: an apkg needs a collection, so use fflate-free parsing of the end of central directory.
      const raw = readFileSync(file);
      expect(raw.readUInt32LE(raw.length - 22)).toBe(0x06054b50);
      expect(raw.readUInt16LE(raw.length - 22 + 10)).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
