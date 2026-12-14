import { afterEach, describe, expect, it } from 'vitest';
import { createStructureServices } from '../structure/index.js';
import { OWNER as VAULT_OWNER, openVaultFixture } from '../vault/vault-fixture.js';
import { createItemsService } from '../items-service.js';
import { buildCaptureBody } from '../capture/capture-body.js';
import { createDocServices } from '../docs/wire.js';
import { DEVICE_A, DEVICE_B, fail, openStructureFixture } from '../structure/structure-fixture.js';
import { createCardsService } from './cards-service.js';
import type { CardsService } from './cards-service.js';
import { readSrsSettings } from './srs-settings.js';

/**
 * Flashcards on the Hub (32-SS5, Milestone 1018, PD-250): the two-step make (plan, digest, idempotent re-run, deck flag, vault and trash refusal), rating (idempotent on the id, `exists` on a different review under it),
 * the compensating undo, the daily queue and its limits, Reset scheduling and its undo, the append-only log, and replica convergence: two Hubs that hold the same log in any order and batching hold the same card state.
 * The scheduling maths is specced in `packages/savesphere-srs`.
 */
interface Rig {
  fx: ReturnType<typeof openStructureFixture>;
  cards: CardsService;
  docs: ReturnType<typeof createDocServices>;
}
const rigs: Rig[] = [];
afterEach(() => { for (const rig of rigs.splice(0)) { rig.docs.dispose(); rig.fx.close(); } });

function open(): Rig {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const rig = { fx, cards, docs };
  rigs.push(rig);
  return rig;
}

const NOTE_TEXT = 'Q: What is 2+2?\nA: 4\n\nThe {{c1::heart}} pumps {{c2::blood}}.\n\nplain prose';

function noteWith(rig: Rig, text = NOTE_TEXT): string {
  const note = rig.fx.items.create({ type: 'note', title: 'Biology' }, rig.fx.owner);
  const built = buildCaptureBody({ text });
  if (built === null) throw new Error('no body');
  rig.docs.importUpdates(note.id, built.updates, rig.fx.now());
  rig.docs.materializer.run(note.id);
  return note.id;
}
const deckOf = (rig: Rig, name = 'Deck'): string => rig.fx.collections.create({ name }, rig.fx.owner).id;
const rows = (rig: Rig, sql: string): any[] => rig.fx.db.prepare(sql).all() as any[];

function made(rig: Rig, text = NOTE_TEXT) {
  const noteId = noteWith(rig, text);
  const deckId = deckOf(rig);
  const plan = rig.cards.planMake(noteId, deckId);
  const result = rig.cards.applyMake(noteId, deckId, plan.digest, rig.fx.owner);
  return { noteId, deckId, plan, result };
}

describe('make flashcards', () => {
  it('plans without writing; confirming creates one item per basic card and one per cloze block, with kind, deck, source link and new states', () => {
    const rig = open();
    const noteId = noteWith(rig);
    const deckId = deckOf(rig);
    const plan = rig.cards.planMake(noteId, deckId);
    expect(plan.plan.cards.map((c) => [c.kind, c.ordinal])).toEqual([['basic', 0], ['cloze', 0], ['cloze', 1]]);
    expect(plan.items).toBe(2);
    expect(plan.deckIsNew).toBe(true);
    expect(rows(rig, 'SELECT * FROM card_state')).toEqual([]);
    expect(rig.fx.outbox().filter((row) => row.event === 'savesphere.cards-created')).toEqual([]);

    const result = rig.cards.applyMake(noteId, deckId, plan.digest, rig.fx.owner);
    expect(result).toMatchObject({ items: 2, cards: 3, skipped: 0 });
    expect(rows(rig, 'SELECT item_id, ordinal, kind, state FROM card_state ORDER BY kind, ordinal').map((r) => `${r.kind}:${r.ordinal}:${r.state}`)).toEqual(['basic:0:new', 'cloze:0:new', 'cloze:1:new']);
    for (const itemId of result.itemIds) {
      const item = rig.fx.items.get(itemId);
      expect(item).toMatchObject({ type: 'flashcard' });
      expect(rows(rig, `SELECT collection_id FROM collection_members WHERE item_id = '${itemId}'`)).toEqual([{ collection_id: deckId }]);
      expect(rows(rig, `SELECT kind, to_item_id FROM links WHERE from_item_id = '${itemId}'`)).toEqual([{ kind: 'source', to_item_id: noteId }]);
    }
    expect(rig.fx.collections.get(deckId)).toMatchObject({ deck: true });
    expect(rows(rig, "SELECT entity_kind FROM change_feed WHERE entity_kind = 'card-state'")).toHaveLength(3);
    const audit = rig.fx.outbox().filter((row) => row.event === 'savesphere.cards-created');
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('heart');
    expect(JSON.stringify(audit)).not.toContain('Biology');
  });

  it('is idempotent: a second plan over the unchanged note finds nothing new', () => {
    const rig = open();
    const { noteId, deckId } = made(rig);
    const again = rig.cards.planMake(noteId, deckId);
    expect(again.plan.cards).toEqual([]);
    expect(again.items).toBe(0);
    expect(rig.cards.applyMake(noteId, deckId, again.digest, rig.fx.owner)).toMatchObject({ items: 0, cards: 0 });
    expect(rows(rig, 'SELECT * FROM card_state')).toHaveLength(3);
  });

  it('refuses a digest that moved (stale-plan) and changes nothing', () => {
    const rig = open();
    const noteId = noteWith(rig);
    const deckId = deckOf(rig);
    const plan = rig.cards.planMake(noteId, deckId);
    expect(fail(() => rig.cards.applyMake(noteId, deckId, `${plan.digest}0`, rig.fx.owner)).code).toBe('stale-plan');
    expect(rows(rig, 'SELECT * FROM card_state')).toEqual([]);
    expect(rig.fx.collections.get(deckId)?.deck).toBeUndefined();
  });

  it('refuses a trashed or unknown note, a trashed deck, a file and a flashcard as the source', () => {
    const rig = open();
    const deckId = deckOf(rig);
    const note = noteWith(rig);
    rig.fx.items.trash(note, rig.fx.owner);
    expect(fail(() => rig.cards.planMake(note, deckId)).code).toBe('not-found');
    expect(fail(() => rig.cards.planMake('0198f8a0-0000-7000-8000-000000000000', deckId)).code).toBe('not-found');
    const live = noteWith(rig);
    expect(fail(() => rig.cards.planMake(live, '0198f8a0-0000-7000-8000-000000000000')).code).toBe('not-found');
    const flash = rig.fx.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title: 'F' }, rig.fx.owner);
    expect(fail(() => rig.cards.planMake(flash.id, deckId)).code).toBe('invalid');
  });

  it('never gives a vault item a card', () => {
    const rig = open();
    const deckId = deckOf(rig);
    const vault = openVaultFixture();
    try {
      const structure = createStructureServices(vault.ctx, { items: createItemsService(vault.ctx, { docs: () => undefined }) });
      void structure;
      vault.vault.create(vault.caller());
      const secret = vault.vault.createItem(VAULT_OWNER, { type: 'secure-note', title: 'Wifi', fields: { body: 'Q: pw?\nA: tulip-8841' } });
      expect(fail(() => rig.cards.planMake(secret.id, deckId)).code).toBe('not-found');
      expect(vault.db.prepare('SELECT COUNT(*) AS n FROM card_state').get()).toEqual({ n: 0 });
    } finally { vault.close(); }
  });
});

describe('rating and undo', () => {
  it('a rating appends a review with the state before and moves the card on; the same id again is a duplicate; a different rating under it is exists', () => {
    const rig = open();
    const { result } = made(rig);
    const itemId = result.itemIds[0] as string;
    rig.fx.advance(60_000);
    const first = rig.cards.rate(itemId, 0, 3, { id: 'rev-1' }, rig.fx.owner);
    expect(first.duplicate).toBe(false);
    expect(first.card.state).not.toBe('new');
    expect(first.card.reps).toBe(1);
    expect(first.review).toMatchObject({ id: 'rev-1', kind: 'review', rating: 3, stateBefore: { state: 'new' } });
    const again = rig.cards.rate(itemId, 0, 3, { id: 'rev-1' }, rig.fx.owner);
    expect(again.duplicate).toBe(true);
    expect(rows(rig, 'SELECT * FROM card_reviews')).toHaveLength(1);
    expect(fail(() => rig.cards.rate(itemId, 0, 1, { id: 'rev-1' }, rig.fx.owner)).code).toBe('exists');
    expect(fail(() => rig.cards.rate(itemId, 0, 5, { id: 'rev-2' }, rig.fx.owner)).code).toBe('invalid');
    expect(fail(() => rig.cards.rate(itemId, 0, 3, { id: 'bad id!' }, rig.fx.owner)).code).toBe('invalid');
    expect(fail(() => rig.cards.rate(itemId, 7, 3, { id: 'rev-3' }, rig.fx.owner)).code).toBe('not-found');
    expect(rows(rig, "SELECT entity_kind FROM change_feed WHERE entity_kind = 'card-review'")).toHaveLength(1);
    const audit = rig.fx.outbox().filter((row) => row.event === 'savesphere.card-reviewed');
    expect(audit).toHaveLength(1);
  });

  it('the undo is a compensating entry: the card is new again, the log keeps both rows, and a second undo finds nothing', () => {
    const rig = open();
    const { result } = made(rig);
    const itemId = result.itemIds[0] as string;
    rig.fx.advance(60_000);
    const rated = rig.cards.rate(itemId, 0, 3, { id: 'rev-1' }, rig.fx.owner);
    rig.fx.advance(1000);
    const undone = rig.cards.undoLast(itemId, 0, { id: 'und-1' }, rig.fx.owner);
    expect(undone.review).toMatchObject({ kind: 'undo', targetId: 'rev-1', rating: null });
    expect(undone.card).toMatchObject({ state: 'new', reps: 0 });
    expect(undone.card.revision).toBeGreaterThan(rated.card.revision);
    expect(rows(rig, 'SELECT id, kind FROM card_reviews ORDER BY created_at, id')).toEqual([{ id: 'rev-1', kind: 'review' }, { id: 'und-1', kind: 'undo' }]);
    expect(rig.cards.undoLast(itemId, 0, { id: 'und-1' }, rig.fx.owner).duplicate).toBe(true);
    expect(fail(() => rig.cards.undoLast(itemId, 0, { id: 'und-2' }, rig.fx.owner)).code).toBe('not-found');
  });

  it('the log is append-only: an UPDATE is refused by the database', () => {
    const rig = open();
    const { result } = made(rig);
    rig.cards.rate(result.itemIds[0] as string, 0, 3, { id: 'rev-1' }, rig.fx.owner);
    expect(() => rig.fx.db.prepare("UPDATE card_reviews SET rating = 1 WHERE id = 'rev-1'").run()).toThrow();
  });

  it('a trashed card cannot be rated', () => {
    const rig = open();
    const { result } = made(rig);
    const itemId = result.itemIds[0] as string;
    rig.fx.items.trash(itemId, rig.fx.owner);
    expect(fail(() => rig.cards.rate(itemId, 0, 3, { id: 'rev-1' }, rig.fx.owner)).code).toBe('not-found');
  });
});

describe('decks and the queue', () => {
  it('lists decks with counts and builds the queue under the daily new limit and what was already done today', () => {
    const rig = open();
    const { deckId } = made(rig);
    expect(rig.cards.listDecks()).toEqual([expect.objectContaining({ id: deckId, total: 3, new: 3, learning: 0, due: 0, queue: 3 })]);
    rig.cards.updateSettings({ newPerDay: 2 }, rig.fx.owner);
    expect(readSrsSettings(rig.fx.db)).toEqual({ newPerDay: 2, reviewsPerDay: 200 });
    let queue = rig.cards.queue(deckId);
    expect(queue.queue).toHaveLength(2);
    expect(queue.counts).toMatchObject({ new: 2, newDeferred: 1 });
    expect(queue.queue[0]).toMatchObject({ front: expect.any(String), back: expect.any(String), intervals: expect.any(Array) });
    expect(queue.queue[0]?.intervals).toHaveLength(4);
    const first = queue.queue[0] as { itemId: string; ordinal: number };
    rig.fx.advance(1000);
    rig.cards.rate(first.itemId, first.ordinal, 1, { id: 'rev-1' }, rig.fx.owner);
    queue = rig.cards.queue(deckId);
    expect(queue.limits).toMatchObject({ newPerDay: 2, doneNew: 1 });
    expect(queue.queue.filter((card) => card.state.state === 'new')).toHaveLength(1);
  });

  it('the sides of the cards come from the body: a basic card has its Q and A, a cloze card hides the deletion', () => {
    const rig = open();
    const { deckId } = made(rig);
    const sides = rig.cards.queue(deckId).queue.map((card) => `${card.kind}|${card.front}|${card.back}`).sort();
    expect(sides).toContain('basic|What is 2+2?|4');
    expect(sides.some((s) => s.startsWith('cloze|The […] pumps blood.'))).toBe(true);
  });

  it('a trashed or unknown deck is not-found; a deck with trashed cards counts only the live ones', () => {
    const rig = open();
    const { deckId, result } = made(rig);
    rig.fx.items.trash(result.itemIds[0] as string, rig.fx.owner);
    expect(rig.cards.listDecks()[0]).toMatchObject({ total: 2 });
    expect(fail(() => rig.cards.queue('0198f8a0-0000-7000-8000-000000000000')).code).toBe('not-found');
  });

  it('rejects an invalid settings update whole', () => {
    const rig = open();
    expect(fail(() => rig.cards.updateSettings({ newPerDay: -1 }, rig.fx.owner)).code).toBe('invalid');
    expect(fail(() => rig.cards.updateSettings({ reviewsPerDay: 20_000 }, rig.fx.owner)).code).toBe('invalid');
    expect(fail(() => rig.cards.updateSettings({}, rig.fx.owner)).code).toBe('invalid');
    expect(fail(() => rig.cards.updateSettings({ other: 1 }, rig.fx.owner)).code).toBe('invalid');
    expect(rig.cards.settings()).toEqual({ newPerDay: 20, reviewsPerDay: 200 });
  });
});

describe('reset scheduling', () => {
  function reviewed(rig: Rig) {
    const base = made(rig);
    const [a, b] = base.result.itemIds as [string, string];
    rig.fx.advance(60_000);
    rig.cards.rate(a, 0, 3, { id: 'rev-a1' }, rig.fx.owner);
    rig.fx.advance(1000);
    rig.cards.rate(b, 0, 4, { id: 'rev-b1' }, rig.fx.owner);
    return { ...base, a, b };
  }

  it('plans the count, cancels every live review with undo entries (the log keeps them), and undoing restores the state', () => {
    const rig = open();
    const { deckId, a, b } = reviewed(rig);
    const before = rows(rig, 'SELECT item_id, ordinal, due, stability, reps, state FROM card_state ORDER BY item_id, ordinal');
    const plan = rig.cards.planReset({ deckId });
    expect(plan).toMatchObject({ cards: 2, reviews: 2 });
    rig.fx.advance(1000);
    const done = rig.cards.applyReset({ deckId }, plan.digest, rig.fx.owner);
    expect(done).toMatchObject({ cards: 2, reviews: 2 });
    expect(rows(rig, 'SELECT state, reps FROM card_state').every((r) => r.state === 'new' && r.reps === 0)).toBe(true);
    expect(rows(rig, "SELECT COUNT(*) AS n FROM card_reviews WHERE kind = 'review'")[0].n).toBe(2);
    expect(rows(rig, "SELECT COUNT(*) AS n FROM card_reviews WHERE kind = 'undo'")[0].n).toBe(2);
    expect(rows(rig, "SELECT kind FROM structure_revisions WHERE id = '" + done.revisionId + "'")).toEqual([{ kind: 'cards-reset' }]);
    expect(rig.cards.planReset({ deckId })).toMatchObject({ cards: 0, reviews: 0 });
    const audit = rig.fx.outbox().filter((row) => row.event === 'savesphere.cards-reset');
    expect(audit).toHaveLength(1);

    rig.fx.advance(1000);
    expect(rig.cards.undoReset(done.revisionId, rig.fx.owner)).toEqual({ cards: 2, reviews: 2 });
    expect(rows(rig, 'SELECT item_id, ordinal, due, stability, reps, state FROM card_state ORDER BY item_id, ordinal')).toEqual(before);
    expect(fail(() => rig.cards.undoReset(done.revisionId, rig.fx.owner)).code).toBe('invalid');
    void a; void b;
  });

  it('a single card can be reset; a moved digest is stale-plan; undo is refused after a newer review', () => {
    const rig = open();
    const { a, b, deckId } = reviewed(rig);
    const plan = rig.cards.planReset({ itemId: a });
    expect(plan).toMatchObject({ cards: 1, reviews: 1 });
    rig.fx.advance(1000);
    rig.cards.rate(a, 0, 3, { id: 'rev-a2' }, rig.fx.owner);
    expect(fail(() => rig.cards.applyReset({ itemId: a }, plan.digest, rig.fx.owner)).code).toBe('stale-plan');
    const fresh = rig.cards.planReset({ itemId: a });
    expect(fresh.reviews).toBe(2);
    rig.fx.advance(1000);
    const done = rig.cards.applyReset({ itemId: a }, fresh.digest, rig.fx.owner);
    expect(rig.cards.card(a, 0)).toMatchObject({ state: 'new' });
    expect(rig.cards.card(b, 0)).not.toMatchObject({ state: 'new' });
    rig.fx.advance(1000);
    rig.cards.rate(a, 0, 3, { id: 'rev-a3' }, rig.fx.owner);
    expect(fail(() => rig.cards.undoReset(done.revisionId, rig.fx.owner)).code).toBe('stale-plan');
    expect(fail(() => rig.cards.planReset({ deckId: '0198f8a0-0000-7000-8000-000000000000' })).code).toBe('not-found');
    void deckId;
  });
});

describe('replica convergence', () => {
  /** A second Hub holding the same flashcard items as `source` (same ids, same states): what a replica or a restored Hub would have. */
  function twin(source: Rig): Rig {
    const rig = open();
    for (const row of rows(source, "SELECT id FROM items WHERE type = 'flashcard' ORDER BY id")) {
      rig.fx.items.create({ id: row.id, type: 'flashcard', typeId: 'builtin:flashcard', title: 'F' }, rig.fx.owner);
    }
    for (const row of rows(source, 'SELECT * FROM card_state')) {
      const created = (rig.fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(row.item_id) as { created_at: string }).created_at;
      rig.fx.db.prepare(
        `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
         VALUES(?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 'new', NULL, ?, 1)`,
      ).run(row.item_id, row.ordinal, row.card_key, row.kind, created, row.updated_at);
    }
    return rig;
  }
  const stateOf = (rig: Rig) => rows(rig, 'SELECT item_id, ordinal, due, stability, difficulty, reps, lapses, state, last_review FROM card_state ORDER BY item_id, ordinal');
  const entriesOf = (rig: Rig): unknown[] => rows(rig, 'SELECT id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id FROM card_reviews ORDER BY reviewed_at, id').map((r) => ({
    id: r.id, itemId: r.item_id, ordinal: r.ordinal, kind: r.kind, rating: r.rating, reviewedAt: r.reviewed_at, durationMs: r.duration_ms, stateBefore: r.state_before === null ? null : JSON.parse(r.state_before), targetId: r.target_id,
  }));

  it('two actors rating and undoing on different Hubs converge on the same state under any arrival order and batching', () => {
    const a = open();
    const { result } = made(a);
    const [x, y] = result.itemIds as [string, string];
    const b = twin(a);
    // Actor A rates on Hub A; actor B rates the same card on Hub B (from the same starting state, at other times).
    a.fx.advance(60_000);
    a.cards.rate(x, 0, 3, { id: 'a-1' }, DEVICE_A);
    a.fx.advance(86_400_000);
    a.cards.rate(x, 0, 4, { id: 'a-2' }, DEVICE_A);
    a.cards.rate(y, 0, 2, { id: 'a-3' }, DEVICE_A);
    b.fx.advance(120_000);
    b.cards.rate(x, 0, 1, { id: 'b-1' }, DEVICE_B);
    b.fx.advance(1000);
    b.cards.undoLast(x, 0, { id: 'b-2' }, DEVICE_B);

    const fromA = entriesOf(a);
    const fromB = entriesOf(b);
    expect(a.cards.appendReviews(fromB, DEVICE_B)).toMatchObject({ appended: 2, rejected: [] });
    expect(b.cards.appendReviews([...fromA].reverse(), DEVICE_A)).toMatchObject({ appended: 3, rejected: [] });
    expect(stateOf(a)).toEqual(stateOf(b));
    expect(entriesOf(a)).toEqual(entriesOf(b));

    // A third Hub receiving everything in single-entry batches in a shuffled order lands on the same state.
    const c = twin(a);
    c.fx.advance(3 * 86_400_000); // the Hub's clock is past the entries it receives (an entry from the far future is refused)
    const all = entriesOf(a);
    const shuffled = [all[3], all[0], all[4], all[1], all[2]] as unknown[];
    for (const entry of shuffled) expect(c.cards.appendReviews([entry], DEVICE_A)).toMatchObject({ appended: 1 });
    expect(stateOf(c)).toEqual(stateOf(a));
    // Replaying a whole batch again changes nothing.
    expect(c.cards.appendReviews(all, DEVICE_A)).toMatchObject({ appended: 0, duplicates: 5 });
    expect(stateOf(c)).toEqual(stateOf(a));
  });

  it('rejects what it cannot take and keeps going: an invalid entry, an unknown card, a conflicting id, the far future, and a trashed card', () => {
    const a = open();
    const { result } = made(a);
    const [x, y] = result.itemIds as [string, string];
    a.fx.advance(1000);
    a.cards.rate(x, 0, 3, { id: 'a-1' }, a.fx.owner);
    const known = entriesOf(a)[0] as Record<string, unknown>;
    const at = new Date(a.fx.now()).toISOString();
    const review = (over: Record<string, unknown>) => ({ ...known, id: 'n-1', itemId: x, reviewedAt: at, ...over });
    a.fx.items.trash(y, a.fx.owner);
    const outcome = a.cards.appendReviews([
      { nonsense: true },
      review({ id: 'n-2', itemId: '0198f8a0-0000-7000-8000-000000000000' }),
      review({ id: 'a-1', rating: 1 }),
      review({ id: 'n-3', reviewedAt: '2030-01-01T00:00:00.000Z' }),
      review({ id: 'n-4', itemId: y }),
      review({ id: 'n-5' }),
    ], DEVICE_A);
    expect(outcome.appended).toBe(1);
    expect(outcome.rejected.map((r) => r.reason)).toEqual(['invalid', 'unknown-card', 'conflict', 'future', 'unknown-card']);
    expect(fail(() => a.cards.appendReviews([], DEVICE_A)).code).toBe('invalid');
  });
});
