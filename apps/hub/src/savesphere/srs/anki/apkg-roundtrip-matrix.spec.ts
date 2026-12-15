import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import { createScheduler, replayCardState } from '@dude-devtools/savesphere-srs';
import type { LogEntry } from '@dude-devtools/savesphere-srs';
import { APKG_REFUSED_REASONS } from '@dude-devtools/savesphere-srs/anki';
import { ensureLayout } from '../../../config/data-dir.js';
import { addBlobRef, recordBlob } from '../../../blobs/registry.js';
import { createLocalBlobStore } from '../../../blobs/local-blob-store.js';
import { buildCaptureBody } from '../../capture/capture-body.js';
import { createDocServices } from '../../docs/wire.js';
import { openStructureFixture } from '../../structure/structure-fixture.js';
import { createCardsService } from '../cards-service.js';
import type { CardsService } from '../cards-service.js';
import { OWNER_PRINCIPAL, ankiWorld } from './anki-world.js';
import type { AnkiWorld } from './anki-world.js';
import { ankiApkgImporter } from './anki-importer.js';
import { buildCorpus } from './apkg-corpus.js';
import type { CorpusCase } from './apkg-corpus.js';
import { createDeckExporter } from './deck-export.js';
import type { DeckExporter } from './deck-export.js';

/**
 * The Anki round trip matrix and the hostile packages through the whole importer (32-SS5, Milestone 1024, the Structure gate; extends `anki-roundtrip.spec.ts`, PD-250).
 *
 * Part A: fourteen SEEDED decks (mulberry32, fixed seeds, no `Math.random`), each a random mix of basic, reversed (two cards) and cloze notes with hints, media files (unicode names, emoji, audio and images), unicode (CJK, RTL,
 * combining marks), emoji (surrogate pairs, ZWJ sequences, flags), HTML-looking text, a large field (tens of KB) and review histories of every shape (none, one review per rating 1 to 4, 30 to 45 reviews, lapses, an undone review,
 * reviews at the same instant on several cards, reviews on consecutive days). Each deck is built on a source Hub through the cards service, exported to `.apkg` (and to Markdown and CSV), imported into a FRESH Hub through the
 * whole import framework (stage, parse, preview, commit), and compared with the ORACLE: the source rows and the spec's own model (never the exporter's code). The decks and their structure, the note texts, the card kinds and
 * ordinals, the media bytes, the live review log and every card's replayed FSRS state must be equal; a second import of the same file into the same Hub changes nothing. The same-instant case has a documented tolerance:
 * Anki's review id is its millisecond, so the exporter moves a colliding review by one millisecond per collision, and nothing else may differ.
 *
 * Part B: twelve of the 68 hostile corpus packages (every category: zip bombs and lying headers, path traversal, truncation, bad SQLite, too many notes, too many media, a bad media map, duplicate entries, a newer schema, a
 * symlink, a hostile schema) through the SAME framework entry the Hub uses, with preview AND commit: the run fails with the closed reason the corpus expects, the preview and the commit are refused, and not one row reaches
 * the Hub's items, cards, reviews, collections, tags, attachments, blobs, staged items or change feed.
 */
const OWNER = { kind: 'owner', id: 'owner-1' } as const;

// ---------------------------------------------------------------------------------------------------------------------------------- the seeded model

/** mulberry32: a tiny deterministic PRNG. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
type Rng = () => number;
const int = (rng: Rng, min: number, max: number): number => min + Math.floor(rng() * (max - min + 1));
const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;

const PLAIN = ['hello world', 'The quick brown fox', 'photosynthesis converts light', 'bonjour le monde', 'to be or not to be'];
const CJK = ['日本語のテスト', '漢字とひらがなとカタカナ', '한국어 문장입니다', '你好，世界'];
const RTL = ['مرحبا بالعالم', 'שלום עולם', 'اللغة العربية جميلة'];
const COMBINING = ['élève', 'ñạ̈', 'á̂̃ o̸', 'Z͡àl͘go'];
const EMOJI = ['😀', '👨‍👩‍👧‍👦', '🏳️‍🌈', '🇯🇵', '👍🏽', '𝒳𝒴𝒵 😎', '🧑🏾‍💻'];
const HTMLISH = ['tom &amp; jerry &gt; 3', 'R&D "quoted" & \'single\'', 'a > b && c', '&copy; 2026 &euro;5 &#9731;', 'x y &amp; z'];
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'écho', 'foxtrot', '猫', 'مرحبا', 'naïve', 'résumé'];
const TAGS = ['greetings', 'fr', 'café', '日本語', 'bio', 'geo', 'emoji-😀', 'عربي'];
const MEDIA_STEMS = ['cat pic', 'purr', '猫の写真', 'écran ünï', 'صورة', '🐱', 'lecture 01', 'שיר'];
const MEDIA_KINDS = [{ ext: 'png', type: 'image/png', link: 'image' }, { ext: 'jpg', type: 'image/jpeg', link: 'image' }, { ext: 'mp3', type: 'audio/mpeg', link: 'audio' }, { ext: 'wav', type: 'audio/wav', link: 'audio' }, { ext: 'gif', type: 'image/gif', link: 'image' }] as const;

type Shape = 'none' | 'r1' | 'r2' | 'r3' | 'r4' | 'long' | 'lapses' | 'undo' | 'same' | 'consecutive';
const SHAPES: readonly Shape[] = ['none', 'r1', 'r2', 'r3', 'r4', 'long', 'lapses', 'undo', 'same', 'consecutive', 'same', 'none'];
type Kind = 'basic' | 'reversed' | 'cloze';
interface MediaSpec { name: string; bytes: Buffer; type: string; link: 'image' | 'audio' }
interface NoteSpec { index: number; kind: Kind; front: string; back: string; deck: string; tags: string[]; media: MediaSpec[]; ordinals: number[]; shapes: Shape[] }
interface DeckSpec { seed: number; layout: 'parent-child' | 'single' | 'two-roots'; decks: Array<{ name: string; parent: number | null }>; exportRoot: number | null; notes: NoteSpec[]; hasLargeField: boolean }

/** `n` words of the pool, the unit of a "large field" (about 8 to 9 bytes a word). */
const largeText = (rng: Rng, bytes: number): string => {
  const out: string[] = [];
  let size = 0;
  while (size < bytes) { const word = pick(rng, WORDS); out.push(word); size += Buffer.byteLength(word) + 1; }
  return out.join(' ');
};

function buildSpec(seed: number): DeckSpec {
  const rng = mulberry32(seed);
  const layout = (['parent-child', 'single', 'two-roots'] as const)[seed % 3] as DeckSpec['layout'];
  const stem = `${pick(rng, ['語学', 'Café ☕', 'Biology', 'עברית', 'Études'])} ${seed}`;
  const decks: DeckSpec['decks'] = layout === 'parent-child' ? [{ name: stem, parent: null }, { name: `${pick(rng, ['Verbes', '日本語', 'Cells', 'ملف'])} ${seed}`, parent: 0 }]
    : layout === 'single' ? [{ name: stem, parent: null }] : [{ name: stem, parent: null }, { name: `${stem} bis`, parent: null }];
  const exportRoot = layout === 'two-roots' ? null : 0;
  const noteCount = int(rng, 8, 14);
  const hasLargeField = seed % 4 === 1;
  const notes: NoteSpec[] = [];
  let cardNumber = seed; // the round robin of review shapes starts somewhere else in every deck
  const line = (): string => {
    const parts = [pick(rng, PLAIN)];
    if (rng() < 0.55) parts.push(pick(rng, CJK));
    if (rng() < 0.45) parts.push(pick(rng, RTL));
    if (rng() < 0.45) parts.push(pick(rng, COMBINING));
    if (rng() < 0.6) parts.push(pick(rng, EMOJI));
    if (rng() < 0.4) parts.push(pick(rng, HTMLISH));
    return parts.join(' ');
  };
  for (let index = 0; index < noteCount; index++) {
    const kind = pick(rng, ['basic', 'reversed', 'cloze', 'basic', 'reversed'] as const);
    const label = `n${String(index).padStart(2, '0')}s${seed}`; // unique within the deck: the identity of a note in every comparison
    let front: string;
    let ordinals: number[];
    if (kind === 'cloze') {
      const clozes = int(rng, 1, 3);
      ordinals = Array.from({ length: clozes }, (_, i) => i);
      front = `${label} ${ordinals.map((i) => `${pick(rng, PLAIN)} {{c${i + 1}::${pick(rng, WORDS)}${rng() < 0.5 ? `::hint ${pick(rng, EMOJI)} ${pick(rng, CJK)}` : ''}}}`).join(' then ')} end.`;
    } else {
      ordinals = kind === 'reversed' ? [0, 1] : [0];
      front = `${label} ${line()}`;
    }
    let back = kind === 'cloze' ? (rng() < 0.6 ? `Extra: ${line()}` : '') : line();
    if (hasLargeField && index === 2) { if (kind === 'cloze') front = `${front} ${largeText(rng, 40_000)}`; else back = `${back} ${largeText(rng, 40_000)}`; }
    const media: MediaSpec[] = [];
    if (index % 3 === 0 || rng() < 0.2) {
      for (let m = 0; m < int(rng, 1, 2); m++) {
        const k = pick(rng, MEDIA_KINDS);
        const size = int(rng, 1, 4000);
        const bytes = Buffer.alloc(size + 8);
        bytes.write(`${seed}-${index}-${m}`, 0, 'utf8');
        for (let b = 8; b < bytes.length; b++) bytes[b] = Math.floor(rng() * 256);
        media.push({ name: `${pick(rng, MEDIA_STEMS)} ${seed}-${index}-${m}.${k.ext}`, bytes, type: k.type, link: k.link });
      }
    }
    const tagCount = int(rng, 0, 3);
    const tags = [...new Set(Array.from({ length: tagCount }, () => pick(rng, TAGS)))].sort();
    const shapes = ordinals.map(() => SHAPES[(cardNumber++) % SHAPES.length] as Shape);
    notes.push({ index, kind, front, back, deck: String(decks.length === 1 ? 0 : int(rng, 0, decks.length - 1)), tags, media, ordinals, shapes });
  }
  return { seed, layout, decks, exportRoot, notes, hasLargeField };
}

// ---------------------------------------------------------------------------------------------------------------------------------- the source Hub

interface Source { fx: ReturnType<typeof openStructureFixture>; cards: CardsService; docs: ReturnType<typeof createDocServices>; exporter: DeckExporter; blobs: ReturnType<typeof createLocalBlobStore>; root: string }
const sources: Source[] = [];
const worlds: AnkiWorld[] = [];
let scratchRoot = '';
beforeAll(() => { scratchRoot = mkdtempSync(path.join(os.tmpdir(), 'apkg-matrix-')); });
afterEach(() => {
  for (const w of worlds.splice(0)) w.close();
  for (const s of sources.splice(0)) { s.docs.dispose(); s.fx.close(); rmSync(s.root, { recursive: true, force: true }); }
});
afterAll(() => { rmSync(scratchRoot, { recursive: true, force: true }); });

function openSource(): Source {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const root = mkdtempSync(path.join(scratchRoot, 'src-'));
  const blobs = createLocalBlobStore(ensureLayout(path.join(root, 'blobs')));
  const exporter = createDeckExporter({ ctx: fx.ctx, docs, blobs, dir: path.join(root, 'exports', 'decks') });
  const source = { fx, cards, docs, exporter, blobs, root };
  sources.push(source);
  return source;
}
const openWorld = (): AnkiWorld => { const w = ankiWorld(); worlds.push(w); return w; };

const setBody = (s: Source, itemId: string, text: string): void => {
  const built = buildCaptureBody({ text });
  if (built === null) throw new Error('no body');
  s.docs.importUpdates(itemId, built.updates, s.fx.now());
  s.docs.materializer.run(itemId);
};
const sectioned = (front: string, back: string): string => `## Front\n\n${front}\n\n${back === '' ? '' : `## Back\n\n${back}\n`}`;

function insertCardState(s: Source, itemId: string, ordinal: number, kind: Kind): void {
  const state = createScheduler().newCardState(new Date(s.fx.now()).toISOString());
  s.fx.db.prepare(
    `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
     VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  ).run(itemId, ordinal, kind, state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, null, new Date(s.fx.now()).toISOString());
}

async function attach(s: Source, itemId: string, media: MediaSpec): Promise<string> {
  const put = await s.blobs.put(media.bytes);
  recordBlob(s.fx.db, { sha256: put.sha256, size: put.size, now: s.fx.now(), created: put.created });
  addBlobRef(s.fx.db, { sha256: put.sha256, ownerKind: 'attachment', ownerId: `att-${put.sha256.slice(0, 12)}`, now: s.fx.now() });
  s.fx.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, 'attachment', 1, ?)")
    .run(`att-${put.sha256.slice(0, 12)}`, itemId, put.sha256, media.name, media.type, put.size, new Date(s.fx.now()).toISOString());
  return put.sha256;
}

/** The one instant at which every card of the "same" shape is reviewed (a half-second offset keeps it off every other review's whole second). */
const SAME_INSTANT_DAYS = 4;
interface ReviewPlan { steps: Array<{ rating: number; day: number; same?: boolean }>; undoLast: boolean }
function planOf(shape: Shape, rng: Rng): ReviewPlan {
  switch (shape) {
    case 'none': return { steps: [], undoLast: false };
    case 'r1': case 'r2': case 'r3': case 'r4': return { steps: [{ rating: Number(shape[1]), day: int(rng, 2, 9) }], undoLast: false };
    case 'same': return { steps: [{ rating: pick(rng, [1, 2, 3, 4]), day: SAME_INSTANT_DAYS, same: true }], undoLast: false };
    case 'undo': return { steps: [{ rating: 3, day: 6 }, { rating: 1, day: 3 }], undoLast: true };
    case 'lapses': return { steps: [3, 3, 1, 3, 3, 1, 2, 3].map((rating, i) => ({ rating, day: 40 - i * 4 })), undoLast: false };
    case 'consecutive': return { steps: [3, 3, 4, 2, 3].map((rating, i) => ({ rating, day: 8 - i })), undoLast: false };
    case 'long': {
      const count = int(rng, 30, 45);
      const gaps = Array.from({ length: count }, () => int(rng, 1, 3));
      let day = gaps.reduce((a, b) => a + b, 0) + 2;
      return { steps: gaps.map((gap) => { day -= gap; return { rating: rng() < 0.12 ? 1 : pick(rng, [2, 3, 3, 3, 4]), day }; }), undoLast: false };
    }
  }
}

interface BuiltSource {
  s: Source;
  spec: DeckSpec;
  /** The collection id of every spec deck. */
  deckIds: string[];
  /** The item id of every spec note. */
  itemIds: string[];
  /** The expectations the spec's own model gives (never read back from the exporter): live reviews per card key, and the card count. */
  liveReviews: Map<string, number>;
  cardCount: number;
  sameInstant: Set<string>;
  media: Map<string, { sha: string; media: MediaSpec }>;
}
const keyOf = (note: NoteSpec, ordinal: number): string => `${note.index}#${ordinal}`;

async function buildSource(spec: DeckSpec): Promise<BuiltSource> {
  const s = openSource();
  const rng = mulberry32(spec.seed ^ 0x9e3779b9);
  const deckIds: string[] = [];
  for (const d of spec.decks) deckIds.push(s.fx.collections.create({ name: d.name, ...(d.parent === null ? {} : { parentId: deckIds[d.parent]! }) }, s.fx.owner).id);
  for (const id of deckIds) s.fx.db.prepare('UPDATE collections SET is_deck = 1 WHERE id = ?').run(id);

  const itemIds: string[] = [];
  const media = new Map<string, { sha: string; media: MediaSpec }>();
  let cardCount = 0;
  for (const note of spec.notes) {
    const item = s.fx.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title: `note ${note.index}`, collectionIds: [deckIds[Number(note.deck)]!], tags: note.tags }, s.fx.owner);
    itemIds.push(item.id);
    let front = note.front;
    const links: string[] = [];
    for (const m of note.media) {
      const sha = await attach(s, item.id, m);
      media.set(`${note.index}:${m.name}`, { sha, media: m });
      links.push(`[${m.link}: ${m.name}](/api/v1/savesphere/blobs/${sha})`);
    }
    if (links.length > 0) front = `${front} ${links.join(' ')}`;
    setBody(s, item.id, sectioned(front, note.back));
    for (const ordinal of note.ordinals) insertCardState(s, item.id, ordinal, note.kind);
    cardCount += note.ordinals.length;
  }

  const sameInstant = new Set<string>();
  const liveReviews = new Map<string, number>();
  let tick = 0;
  let review = 0;
  const sameAt = new Date(s.fx.now() - SAME_INSTANT_DAYS * 86_400_000 + 500).toISOString();
  spec.notes.forEach((note, n) => {
    note.ordinals.forEach((ordinal, k) => {
      const plan = planOf(note.shapes[k]!, rng);
      const key = keyOf(note, ordinal);
      for (const step of plan.steps) {
        // An Anki review id is its millisecond, unique per collection: every ordinary review sits at its own whole second.
        const at = step.same === true ? sameAt : new Date(s.fx.now() - step.day * 86_400_000 + (++tick) * 1000).toISOString();
        const durationMs = rng() < 0.5 ? 0 : int(rng, 500, 60_000);
        s.cards.rate(itemIds[n]!, ordinal, step.rating, { id: `r${spec.seed}-${++review}`, at, durationMs }, OWNER);
        if (step.same === true) sameInstant.add(key);
      }
      if (plan.undoLast) s.cards.undoLast(itemIds[n]!, ordinal, { id: `u${spec.seed}-${++review}`, at: new Date(s.fx.now() - 86_400_000 + (++tick) * 1000).toISOString() }, OWNER);
      liveReviews.set(key, plan.steps.length - (plan.undoLast ? 1 : 0));
    });
  });
  return { s, spec, deckIds, itemIds, liveReviews, cardCount, sameInstant, media };
}

// ---------------------------------------------------------------------------------------------------------------------------------- reading a Hub back

/** The text of a note without the block-id marks (they are random per Hub). */
const markdownOf = (docs: { getState(itemId: string): { state: Uint8Array } }, itemId: string): string => noteStateToMarkdown(docs.getState(itemId).state).replace(/ \^[A-Za-z0-9_-]+$/gm, '');
const labelOf = (markdown: string): string => /\bn(\d\d)s(\d+)\b/.exec(markdown)?.[0] ?? '';

interface CardView {
  key: string; kind: string; state: string; reps: number; lapses: number; due: string; stability: number; difficulty: number; elapsedDays: number; scheduledDays: number; learningStep: number; lastReview: string | null;
  /** The live reviews, oldest first: rating, instant and duration. */
  reviews: Array<{ rating: number; at: string; durationMs: number }>;
}
interface NoteView { label: string; kind: string; markdown: string; tags: string[]; deck: string; media: string[] }
interface HubView { notes: Map<string, NoteView>; cards: Map<string, CardView>; reviewRows: number; mediaRows: number }
type Reader = { rows(sql: string, ...p: Array<string | number>): Array<Record<string, unknown>>; docs: { getState(itemId: string): { state: Uint8Array } } };

function readHub(r: Reader): HubView {
  const collections = r.rows('SELECT id, name, parent_id, is_deck FROM collections') as unknown as Array<{ id: string; name: string; parent_id: string | null; is_deck: number }>;
  const byId = new Map(collections.map((c) => [c.id, c]));
  const deckPath = (id: string): string => {
    const parts: string[] = [];
    for (let at = byId.get(id); at !== undefined && !at.name.startsWith('Import: '); at = at.parent_id === null ? undefined : byId.get(at.parent_id)) parts.unshift(at.name);
    return parts.join('::');
  };
  const notes = new Map<string, NoteView>();
  const idToLabel = new Map<string, string>();
  const items = r.rows("SELECT id FROM items WHERE type = 'flashcard' AND trashed_at IS NULL") as unknown as Array<{ id: string }>;
  for (const { id } of items) {
    const markdown = markdownOf(r.docs, id);
    const label = labelOf(markdown);
    expect(label, `a note without its label: ${markdown.slice(0, 80)}`).not.toBe('');
    expect(notes.has(label), `duplicate note ${label}`).toBe(false);
    idToLabel.set(id, label);
    const member = (r.rows('SELECT m.collection_id AS cid FROM collection_members m JOIN collections c ON c.id = m.collection_id WHERE m.item_id = ? AND c.is_deck = 1', id) as unknown as Array<{ cid: string }>).map((m) => deckPath(m.cid));
    expect(member, `${label} is in exactly one deck`).toHaveLength(1);
    const tags = (r.rows("SELECT g.name AS name FROM item_tags t JOIN tags g ON g.id = t.tag_id WHERE t.item_id = ? AND g.name NOT LIKE 'imported:%' ORDER BY g.name", id) as unknown as Array<{ name: string }>).map((t) => t.name);
    const media = (r.rows('SELECT name, blob_sha256 AS sha, media_type AS type, size FROM attachments WHERE item_id = ? ORDER BY blob_sha256', id) as unknown as Array<{ name: string; sha: string; type: string; size: number }>).map((a) => `${a.name}|${a.sha}|${a.type}|${a.size}`);
    const kind = (r.rows('SELECT kind FROM card_state WHERE item_id = ? LIMIT 1', id)[0] as { kind: string }).kind;
    notes.set(label, { label, kind, markdown, tags, deck: member[0]!, media });
  }
  const cards = new Map<string, CardView>();
  const states = r.rows('SELECT item_id, ordinal, kind, state, reps, lapses, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, last_review FROM card_state') as unknown as Array<{ item_id: string; ordinal: number; kind: string; state: string; reps: number; lapses: number; due: string; stability: number; difficulty: number; elapsed_days: number; scheduled_days: number; learning_step: number; last_review: string | null }>;
  for (const c of states) {
    const label = idToLabel.get(c.item_id);
    if (label === undefined) continue;
    const reviews = (r.rows("SELECT rating, reviewed_at, duration_ms FROM card_reviews WHERE item_id = ? AND ordinal = ? AND kind = 'review' AND id NOT IN (SELECT target_id FROM card_reviews WHERE kind = 'undo' AND target_id IS NOT NULL) ORDER BY reviewed_at, id", c.item_id, c.ordinal) as unknown as Array<{ rating: number; reviewed_at: string; duration_ms: number }>)
      .map((x) => ({ rating: x.rating, at: x.reviewed_at, durationMs: x.duration_ms }));
    const key = `${label}#${c.ordinal}`;
    cards.set(key, { key, kind: c.kind, state: c.state, reps: c.reps, lapses: c.lapses, due: c.due, stability: c.stability, difficulty: c.difficulty, elapsedDays: c.elapsed_days, scheduledDays: c.scheduled_days, learningStep: c.learning_step, lastReview: c.last_review, reviews });
  }
  const count = (table: string): number => Number((r.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0] as { n: number }).n);
  return { notes, cards, reviewRows: count('card_reviews'), mediaRows: count('attachments') };
}

const sourceReader = (s: Source): Reader => ({ rows: (sql, ...p) => s.fx.db.prepare(sql).all(...p) as unknown as Array<Record<string, unknown>>, docs: s.docs });
const worldReader = (w: AnkiWorld): Reader => ({ rows: (sql, ...p) => w.fx.rows(sql, ...p) as unknown as Array<Record<string, unknown>>, docs: w.fx.docs });

/** The independent oracle: the FSRS state of a card replayed from its imported log. */
function replayedState(w: AnkiWorld, itemId: string, ordinal: number): { state: string; reps: number; lapses: number; due: string; stability: number; difficulty: number } | null {
  const scheduler = createScheduler();
  const log = (w.fx.rows('SELECT id, kind, rating, reviewed_at, duration_ms, target_id FROM card_reviews WHERE item_id = ? AND ordinal = ? ORDER BY reviewed_at, id', itemId, ordinal) as unknown as Array<{ id: string; kind: string; rating: number | null; reviewed_at: string; duration_ms: number; target_id: string | null }>)
    .map((x): LogEntry => (x.kind === 'undo'
      ? { id: x.id, cardId: `${itemId}:${ordinal}`, kind: 'undo', targetId: x.target_id as string, at: x.reviewed_at }
      : { id: x.id, cardId: `${itemId}:${ordinal}`, kind: 'review', rating: x.rating as 1 | 2 | 3 | 4, at: x.reviewed_at, durationMs: x.duration_ms, stateBefore: scheduler.newCardState(x.reviewed_at) }));
  if (log.length === 0) return null;
  const want = replayCardState(`${itemId}:${ordinal}`, log, { now: '2026-10-31T00:00:00.000Z', scheduler });
  return { state: want.state, reps: want.reps, lapses: want.lapses, due: want.due, stability: want.stability, difficulty: want.difficulty };
}

/** A small RFC 4180 reader (CRLF rows, doubled quotes) for the CSV export. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------------------- Part A

const SEEDS = [11, 2026, 3, 404, 5150, 61, 7, 88, 9001, 1010, 4242, 12, 65535, 777];
const coverage = { shapes: new Set<Shape>(), kinds: new Set<Kind>(), layouts: new Set<string>(), largeField: 0, collidingDecks: 0, unicodeMedia: 0, ratings: new Set<number>(), longest: 0 };

describe('the seeded round trip matrix: build, export, import into a fresh Hub, compare with the oracle, import again', () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}: the deck survives export and import, and a second import changes nothing`, async () => {
      const spec = buildSpec(seed);
      const built = await buildSource(spec);
      const { s } = built;
      const sourceView = readHub(sourceReader(s));
      expect(sourceView.notes.size).toBe(spec.notes.length);
      expect(sourceView.cards.size).toBe(built.cardCount);

      // The export: counts equal the spec's own model.
      const liveTotal = [...built.liveReviews.values()].reduce((a, b) => a + b, 0);
      const made = await s.exporter.exportDeck({ deckId: spec.exportRoot === null ? null : built.deckIds[spec.exportRoot]!, format: 'apkg', actor: OWNER });
      expect(made.counts).toEqual({ decks: new Set(spec.notes.map((n) => n.deck)).size, notes: spec.notes.length, cards: built.cardCount, reviews: liveTotal, media: spec.notes.reduce((a, n) => a + n.media.length, 0) });
      const bytes = readFileSync(made.file);
      s.exporter.release(made.file);

      // Import into a FRESH Hub through the whole framework: preview first, with nothing written, then the commit.
      const w = openWorld();
      const id = await w.previewed(bytes, made.fileName);
      expect(w.run(id).state).toBe('previewed');
      for (const table of ['items', 'card_state', 'card_reviews', 'attachments']) expect(w.count(table)).toBe(0);
      const kinds = { basic: spec.notes.filter((n) => n.kind === 'basic').length, reversed: spec.notes.filter((n) => n.kind === 'reversed').length, cloze: spec.notes.filter((n) => n.kind === 'cloze').length };
      const preview = w.service.preview(id);
      expect(preview.anki).toMatchObject({ format: 'legacy-1', schema: 11, notes: { total: spec.notes.length, ...kinds, other: 0 }, cards: { total: built.cardCount }, media: { count: made.counts.media }, reviews: { total: liveTotal } });
      expect(preview.plan).toEqual({ create: spec.notes.length, newVersion: 0, unchanged: 0 });
      expect(preview.run.warnings.filter((x) => x.code !== 'media-unreferenced')).toEqual([]);
      await w.commit(id);
      expect(w.service.report(id).anki).toMatchObject({ cardsCreated: built.cardCount, cardsExisting: 0, mediaAttached: made.counts.media, reviewsAppended: liveTotal, reviewsDuplicate: 0, cardsReplayed: [...built.liveReviews.values()].filter((n) => n > 0).length });

      const imported = readHub(worldReader(w));
      // Deck structure and the notes: the deck path, kind, tags, the whole text (media links included) and the media files (name, hash, type, size).
      expect([...imported.notes.keys()].sort()).toEqual([...sourceView.notes.keys()].sort());
      for (const [label, note] of sourceView.notes) {
        const got = imported.notes.get(label)!;
        expect(got.deck, `${label} deck`).toBe(note.deck);
        expect(got.kind, `${label} kind`).toBe(note.kind);
        expect(got.tags, `${label} tags`).toEqual(note.tags);
        expect(got.media, `${label} media`).toEqual(note.media);
        expect(got.markdown, `${label} text`).toBe(note.markdown);
      }
      // The deck names are the spec's, parents included.
      const wantedPaths = new Set(spec.notes.map((n) => { const d = spec.decks[Number(n.deck)]!; return d.parent === null ? d.name : `${spec.decks[d.parent]!.name}::${d.name}`; }));
      expect(new Set([...imported.notes.values()].map((n) => n.deck))).toEqual(wantedPaths);
      const importedDecks = w.fx.rows('SELECT c.name AS name, p.name AS parent FROM collections c LEFT JOIN collections p ON p.id = c.parent_id WHERE c.is_deck = 1') as unknown as Array<{ name: string; parent: string | null }>;
      for (const d of spec.decks.filter((x) => spec.notes.some((n) => n.deck === String(spec.decks.indexOf(x))) || spec.decks.some((y) => y.parent === spec.decks.indexOf(x)))) {
        const row = importedDecks.find((x) => x.name === d.name);
        expect(row, `deck ${d.name}`).toBeDefined();
        if (d.parent !== null) expect(row?.parent).toBe(spec.decks[d.parent]!.name);
      }

      // The media bytes: every attachment's blob equals the bytes of the spec.
      for (const [, { sha, media }] of built.media) {
        const chunks: Buffer[] = [];
        for await (const chunk of await w.fx.blobs.open(sha)) chunks.push(chunk as Buffer);
        expect(Buffer.concat(chunks).equals(media.bytes), `media ${media.name}`).toBe(true);
      }

      // The cards: kinds, ordinals, and the replayed state equals the source's (the same log), with the live review log equal.
      expect([...imported.cards.keys()].sort()).toEqual([...sourceView.cards.keys()].sort());
      const tolerance = built.sameInstant.size; // ms: the exporter moves a colliding review by 1 ms per collision
      const itemOfLabel = new Map([...imported.notes.keys()].map((label) => [label, (w.fx.rows("SELECT id FROM items WHERE type = 'flashcard'") as unknown as Array<{ id: string }>).find((r) => markdownOf(w.fx.docs, r.id).includes(label))!.id] as const));
      const importedInstants = new Set<string>();
      for (const [key, want] of sourceView.cards) {
        const got = imported.cards.get(key)!;
        const note = spec.notes.find((n) => `n${String(n.index).padStart(2, '0')}s${spec.seed}` === key.split('#')[0])!;
        const ordinal = Number(key.split('#')[1]);
        expect(got.kind, `${key} kind`).toBe(want.kind);
        const shifted = built.sameInstant.has(keyOf(note, ordinal));
        expect(got.reviews.map((r) => [r.rating, r.durationMs]), `${key} reviews`).toEqual(want.reviews.map((r) => [r.rating, r.durationMs]));
        if (!shifted) {
          expect(got, key).toEqual(want);
        } else {
          // The only difference allowed: instants moved by a few milliseconds.
          const ms = (iso: string | null): number => (iso === null ? 0 : Date.parse(iso));
          got.reviews.forEach((r, i) => { const delta = ms(r.at) - ms(want.reviews[i]!.at); expect(delta, `${key} instant`).toBeGreaterThanOrEqual(0); expect(delta).toBeLessThanOrEqual(tolerance); importedInstants.add(r.at); });
          expect(Math.abs(ms(got.due) - ms(want.due)), `${key} due`).toBeLessThanOrEqual(tolerance);
          expect(Math.abs(ms(got.lastReview) - ms(want.lastReview)), `${key} last review`).toBeLessThanOrEqual(tolerance);
          expect({ ...got, due: '', lastReview: null, reviews: [] }).toEqual({ ...want, due: '', lastReview: null, reviews: [] });
        }
        // The independent oracle: the state is the replay of the imported log, nothing else.
        const replay = replayedState(w, itemOfLabel.get(key.split('#')[0]!)!, ordinal);
        if (replay === null) { expect(got.state).toBe('new'); expect(got.reps).toBe(0); } else expect({ state: got.state, reps: got.reps, lapses: got.lapses, due: got.due, stability: got.stability, difficulty: got.difficulty }).toEqual(replay);
        // The live count of the spec's own model.
        expect(got.reviews.length, `${key} live reviews`).toBe(built.liveReviews.get(keyOf(note, ordinal)));
      }
      if (built.sameInstant.size >= 2) { expect(importedInstants.size, 'colliding reviews end at distinct milliseconds').toBe(built.sameInstant.size); coverage.collidingDecks++; }
      expect(imported.reviewRows).toBe(liveTotal); // an undone review and its undo entry are not exported

      // A second import of the same file into the same Hub: nothing created, duplicated or rescheduled.
      const hubRows = (sql: string): unknown[] => w.fx.rows(sql);
      const snapshot = (): unknown => ({
        cards: hubRows('SELECT * FROM card_state ORDER BY item_id, ordinal'), reviews: hubRows('SELECT * FROM card_reviews ORDER BY id'), attachments: hubRows('SELECT * FROM attachments ORDER BY id'),
        flashcards: hubRows("SELECT id, title, revision, updated_at FROM items WHERE type = 'flashcard' ORDER BY id"), // (each run makes its own `Import:` collection for its report note; the decks themselves are found again, never made twice)
        collections: hubRows("SELECT id, name, parent_id, is_deck FROM collections WHERE name NOT LIKE 'Import: %' ORDER BY id"),
        members: hubRows("SELECT m.item_id, m.collection_id FROM collection_members m JOIN items i ON i.id = m.item_id WHERE i.type = 'flashcard' ORDER BY m.item_id, m.collection_id"), tags: hubRows('SELECT item_id, tag_id FROM item_tags ORDER BY item_id, tag_id'),
        view: [...readHub(worldReader(w)).notes.values()].sort((a, b) => (a.label < b.label ? -1 : 1)),
      });
      const before = snapshot();
      const again = await w.previewed(bytes, made.fileName);
      expect(w.service.preview(again).plan).toEqual({ create: 0, newVersion: 0, unchanged: spec.notes.length });
      await w.commit(again);
      expect(w.service.report(again).anki).toMatchObject({ cardsCreated: 0, cardsExisting: built.cardCount, reviewsAppended: 0, reviewsDuplicate: liveTotal });
      expect(w.service.report(again).counts).toMatchObject({ created: 0, versioned: 0, unchanged: spec.notes.length, skipped: 0, failed: 0 });
      expect(snapshot()).toEqual(before);
      expect(readHub(worldReader(w)).cards).toEqual(imported.cards);

      // The other two export formats of the same source: every note is there, in its deck, with its tags (media reduced to their names).
      const csv = await s.exporter.exportDeck({ deckId: spec.exportRoot === null ? null : built.deckIds[spec.exportRoot]!, format: 'csv', actor: OWNER });
      const csvRows = parseCsv(readFileSync(csv.file, 'utf8'));
      s.exporter.release(csv.file);
      expect(csvRows[0]).toEqual(['front', 'back', 'deck', 'tags']);
      expect(csvRows).toHaveLength(spec.notes.length + 1);
      expect(csv.counts).toMatchObject({ notes: spec.notes.length, cards: built.cardCount });
      for (const note of spec.notes) {
        const label = `n${String(note.index).padStart(2, '0')}s${spec.seed}`;
        const row = csvRows.find((r) => (r[0] ?? '').includes(label));
        expect(row, `${label} in the CSV`).toBeDefined();
        const sourceNote = sourceView.notes.get(label)!;
        expect(row![2], `${label} CSV deck`).toBe(sourceNote.deck);
        expect(row![3]!.split(' ').filter((t) => t !== ''), `${label} CSV tags`).toEqual(note.tags.map((t) => t.split(' ').join('_')));
        expect(row![0], `${label} CSV front`).toContain(note.front.split(' ').slice(0, 2).join(' '));
        for (const m of note.media) { expect(row![0]).toContain(`[${m.link}: ${m.name}]`); expect(row![0]).not.toContain('/api/v1/savesphere/blobs/'); }
      }
      const markdown = await s.exporter.exportDeck({ deckId: spec.exportRoot === null ? null : built.deckIds[spec.exportRoot]!, format: 'markdown', actor: OWNER });
      const md = readFileSync(markdown.file, 'utf8');
      s.exporter.release(markdown.file);
      expect(md.split('\n').filter((l) => l.startsWith('# ')).length).toBe(new Set(spec.notes.map((n) => n.deck)).size);
      for (const note of spec.notes) expect(md).toContain(`n${String(note.index).padStart(2, '0')}s${spec.seed}`);

      // What the matrix has covered so far.
      coverage.layouts.add(spec.layout);
      if (spec.hasLargeField) coverage.largeField++;
      for (const n of spec.notes) {
        coverage.kinds.add(n.kind);
        if (n.media.some((m) => /[^\u0000-\u007f]/.test(m.name))) coverage.unicodeMedia++;
        for (const shape of n.shapes) coverage.shapes.add(shape);
      }
      for (const c of imported.cards.values()) { coverage.longest = Math.max(coverage.longest, c.reviews.length); for (const r of c.reviews) coverage.ratings.add(r.rating); }
    }, 180_000);
  }

  it('the matrix as a whole covers every kind, review shape, layout, rating, a large field, unicode media, colliding instants and 30+ review histories', () => {
    expect(SEEDS.length).toBeGreaterThanOrEqual(12);
    expect(new Set(SEEDS).size).toBe(SEEDS.length);
    expect([...coverage.kinds].sort()).toEqual(['basic', 'cloze', 'reversed']);
    expect([...coverage.shapes].sort()).toEqual(['consecutive', 'lapses', 'long', 'none', 'r1', 'r2', 'r3', 'r4', 'same', 'undo']);
    expect([...coverage.layouts].sort()).toEqual(['parent-child', 'single', 'two-roots']);
    expect([...coverage.ratings].sort()).toEqual([1, 2, 3, 4]);
    expect(coverage.largeField).toBeGreaterThanOrEqual(2);
    expect(coverage.unicodeMedia).toBeGreaterThan(0);
    expect(coverage.collidingDecks).toBeGreaterThan(0);
    expect(coverage.longest).toBeGreaterThanOrEqual(30);
  });

  it('is deterministic: the same seed builds the same model', () => {
    const a = JSON.stringify(buildSpec(2026), (_k, v) => (v instanceof Buffer || (v && v.type === 'Buffer') ? Buffer.from(v.data ?? v).toString('hex') : v));
    const b = JSON.stringify(buildSpec(2026), (_k, v) => (v instanceof Buffer || (v && v.type === 'Buffer') ? Buffer.from(v.data ?? v).toString('hex') : v));
    expect(a).toBe(b);
    expect(a).not.toBe(JSON.stringify(buildSpec(2027), (_k, v) => (v instanceof Buffer || (v && v.type === 'Buffer') ? Buffer.from(v.data ?? v).toString('hex') : v)));
  });
});

describe('literal Markdown and HTML syntax survives an Anki round trip', () => {
  it('a note with `<` and `<b>` in its text is equal after export and import', async () => {
    const spec: DeckSpec = {
      seed: 9, layout: 'single', decks: [{ name: 'Angle', parent: null }], exportRoot: 0, hasLargeField: false,
      notes: [{ index: 0, kind: 'basic', front: 'n00s9 a < b and <b>tag</b> and [x]', back: '1 < 2', deck: '0', tags: [], media: [], ordinals: [0], shapes: ['none'] }],
    };
    const built = await buildSource(spec);
    const made = await built.s.exporter.exportDeck({ deckId: built.deckIds[0]!, format: 'apkg', actor: OWNER });
    const w = openWorld();
    await w.importAll(readFileSync(made.file), made.fileName);
    built.s.exporter.release(made.file);
    expect(readHub(worldReader(w)).notes.get('n00s9')?.markdown).toBe(readHub(sourceReader(built.s)).notes.get('n00s9')?.markdown);
  }, 60_000);

  it('a note whose text is the literal `&amp;` keeps it', async () => {
    const spec: DeckSpec = {
      seed: 9, layout: 'single', decks: [{ name: 'Entity', parent: null }], exportRoot: 0, hasLargeField: false,
      notes: [{ index: 0, kind: 'basic', front: 'n00s9 literal &amp;amp; entity', back: 'back', deck: '0', tags: [], media: [], ordinals: [0], shapes: ['none'] }],
    };
    const built = await buildSource(spec);
    const made = await built.s.exporter.exportDeck({ deckId: built.deckIds[0]!, format: 'apkg', actor: OWNER });
    const w = openWorld();
    await w.importAll(readFileSync(made.file), made.fileName);
    built.s.exporter.release(made.file);
    expect(readHub(worldReader(w)).notes.get('n00s9')?.markdown).toBe(readHub(sourceReader(built.s)).notes.get('n00s9')?.markdown);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------- Part B

const HOSTILE: Array<[id: string, group: string]> = [
  ['z02-lying-header', 'a zip bomb whose headers lie about its size'], ['z03-declared-3GiB', 'a declared 3 GiB entry'], ['z11-traversal-dotdot', 'path traversal'], ['z23-truncated', 'a truncated zip'],
  ['s04-truncated-db', 'a truncated SQLite collection'], ['s05-trigger', 'a hostile schema (a trigger)'], ['s12-schema-newer-19', 'an unsupported (newer) schema'], ['s16-50001-notes', 'too many notes'],
  ['z07-media-10001', 'too many media files'], ['m03-json-array', 'a bad media map'], ['z21-duplicate-names', 'duplicate entries'], ['z20-symlink', 'a symlink entry'],
];
const HUB_TABLES = ['items', 'card_state', 'card_reviews', 'collections', 'collection_members', 'tags', 'item_tags', 'attachments', 'blobs', 'blob_refs', 'import_staged_items', 'change_feed'];

describe('hostile packages through the whole importer write nothing', () => {
  for (const [caseId, what] of HOSTILE) {
    it(`${caseId} (${what}): preview and commit are refused with the corpus's closed reason and no row reaches the Hub`, async () => {
      const w = openWorld();
      const dir = path.join(scratchRoot, `hostile-${caseId}`);
      mkdirSync(dir, { recursive: true });
      const probe = buildCorpus({ outside: path.join(dir, 'outside'), dir }).find((c) => c.id === caseId) as CorpusCase;
      expect(probe, `the corpus has ${caseId}`).toBeDefined();
      expect(probe.expect, `${caseId} is a refusal case`).not.toBe('ok');
      const wanted = (Array.isArray(probe.expect) ? [...probe.expect] : [probe.expect]) as string[];
      for (const reason of wanted) expect(APKG_REFUSED_REASONS as readonly string[]).toContain(reason);
      const file = path.join(dir, 'case.apkg');
      await probe.make(file);
      const hub = (): Record<string, number> => Object.fromEntries(HUB_TABLES.map((t) => [t, w.count(t)]));
      // The upload is the harness's own (the package's bytes are the owner's file, held until the run is staged); everything after it is the importer.
      const uploadId = await w.fx.upload(readFileSync(file), { name: `${caseId}.apkg` });
      const before = hub();
      const itemsBefore = w.fx.rows('SELECT id FROM items');
      const id = w.service.stage({ uploadId, sourceKind: ankiApkgImporter.kind, fileName: `${caseId}.apkg` }, OWNER_PRINCIPAL).id;
      await w.service.runParse({ runId: id }, 1);
      // The run fails at the parse with a closed reason of the corpus; there is no preview to read.
      const run = w.run(id);
      expect(run).toMatchObject({ state: 'failed', error: 'anki-refused' });
      expect(wanted, `${caseId} got ${String(run.refusal)}`).toContain(run.refusal);
      expect(() => w.service.preview(id)).toThrow();
      // The commit is refused too: by the service, and when the worker is run for it anyway.
      expect(() => w.service.startCommit(id, 'a'.repeat(64), OWNER_PRINCIPAL)).toThrow();
      await w.service.runCommit({ runId: id }, 1).catch(() => undefined);
      expect(w.run(id)).toMatchObject({ state: 'failed', error: 'anki-refused', refusal: run.refusal });
      // Nothing reached the Hub.
      expect(hub()).toEqual(before);
      expect(w.fx.rows('SELECT id FROM items')).toEqual(itemsBefore);
      for (const table of ['items', 'card_state', 'card_reviews', 'collections', 'attachments', 'change_feed']) expect(w.count(table), table).toBe(0);
      // The refusal is audited with its reason and without any package content.
      const audit = w.fx.outbox().filter((row) => row.event === 'savesphere.import-refused');
      expect(JSON.stringify(audit)).toContain(String(run.refusal));
      rmSync(dir, { recursive: true, force: true });
    }, 180_000);
  }

  it('covers at least ten distinct corpus cases and at least six distinct closed reasons', () => {
    const cases = buildCorpus({ outside: path.join(scratchRoot, 'x'), dir: scratchRoot });
    const reasons = new Set(HOSTILE.flatMap(([id]) => { const e = cases.find((c) => c.id === id)!.expect; return Array.isArray(e) ? [e[0]] : [e]; }));
    expect(HOSTILE.length).toBeGreaterThanOrEqual(10);
    expect(reasons.size).toBeGreaterThanOrEqual(6);
  });
});
