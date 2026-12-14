import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SAVESPHERE_CARDS_MAKE_ACTION, SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS, SAVESPHERE_CARDS_RESET_ACTION, SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS,
} from '@dude-devtools/contracts/hub';
import { buildCaptureBody } from '../savesphere/capture/capture-body.js';
import { CONFIRMATION_TTL_MS } from '../security/confirmation-store.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * Destructive-Action Contract for the two flashcard actions (32-SS5, Milestone 1018, PD-250): Make flashcards (creates items, cards and a deck flag) and Reset scheduling (cancels reviews). Both are two-step, consequence
 * class database-write: the preview changes and audits NOTHING and issues a single-use, 60-second token bound to the session, the action and the digest of the exact plan; the confirmation re-plans, spends the
 * token on every attempt and applies only when the digest still matches. Every refusal below leaves the items, the cards, the review log, the feed, the undo log and the audit trail exactly as they were.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
const TEXT = 'Q: What is 2+2?\nA: 4\n\nThe {{c1::heart}} pumps {{c2::blood}}.';
async function world(text = TEXT) {
  const note = await t.ok('POST', `${B}/items`, { type: 'note', title: 'Source' }, 201);
  const built = buildCaptureBody({ text });
  t.ss.docs.importUpdates(note.id, built!.updates, Date.now());
  t.ss.docs.materializer.run(note.id);
  const deck = await t.ok('POST', `${B}/collections`, { name: `Deck ${Math.random().toString(36).slice(2, 7)}` }, 201);
  return { note, deck };
}
/** Everything either action could change. */
const snapshot = (): string => JSON.stringify([
  t.rows('SELECT id, revision FROM items ORDER BY id'), t.rows('SELECT item_id, collection_id FROM collection_members ORDER BY item_id, collection_id'),
  t.rows('SELECT id, revision, is_deck FROM collections ORDER BY id'), t.rows('SELECT item_id, ordinal, revision, state, due FROM card_state ORDER BY item_id, ordinal'),
  t.rows('SELECT id FROM card_reviews ORDER BY id'), count('change_feed'), count('structure_revisions'), count('audit_outbox'),
  (t.h.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get() as { n: number }).n,
]);

const previewMake = (noteId: string, deckId: string, who = t.owner) => t.call('POST', `${B}/cards/make/preview`, { noteId, deckId }, who);
const confirmMake = (noteId: string, deckId: string, token: string, who = t.owner) => t.call('POST', `${B}/cards/make/confirm`, { noteId, deckId, confirmToken: token }, who);
const previewReset = (deckId: string, who = t.owner) => t.call('POST', `${B}/cards/reset/preview`, { deckId }, who);
const confirmReset = (deckId: string, token: string, who = t.owner) => t.call('POST', `${B}/cards/reset/confirm`, { deckId, confirmToken: token }, who);

describe('make flashcards: confirmation boundary', () => {
  it('is tagged database-write, and the preview changes and audits nothing', async () => {
    const w = await world();
    expect(SAVESPHERE_CARDS_MAKE_ACTION).toBe('savesphere.cards-make');
    expect([...SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    const before = snapshot();
    const res = await previewMake(w.note.id, w.deck.id);
    expect(res.status).toBe(200);
    expect(res.json.consequenceClass).toEqual(['database-write']);
    expect(res.json.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(res.json.expiresAt)).toBe(t.h.clock.t + CONFIRMATION_TTL_MS);
    expect(res.json.summary).toMatchObject({ action: SAVESPHERE_CARDS_MAKE_ACTION, noteId: w.note.id, deckId: w.deck.id, cards: 3 });
    expect(snapshot()).toBe(before);
    expect((await previewMake(w.note.id, w.deck.id)).status).toBe(200);
    expect(snapshot()).toBe(before);
  });

  it('nothing is made without a valid token: none, made-up, another action\'s, another session\'s, another note\'s, spent, expired', async () => {
    const w = await world();
    const other = await t.h.signIn();
    const sibling = await world('Q: Other?\nA: Yes');
    const before = snapshot();
    expect((await t.call('POST', `${B}/cards/make/confirm`, { noteId: w.note.id, deckId: w.deck.id })).status).toBe(400);
    const madeUp = await confirmMake(w.note.id, w.deck.id, 'q'.repeat(43));
    expect([madeUp.status, reasonOf(madeUp)]).toEqual([403, 'confirmation-required']);

    const forSession = (await previewMake(w.note.id, w.deck.id)).json.confirmToken as string;
    expect((await confirmMake(w.note.id, w.deck.id, forSession, other)).status).toBe(403);
    expect((await confirmMake(w.note.id, w.deck.id, forSession)).status).toBe(403); // spent by the wrong-session attempt

    const forReset = (await previewReset(w.deck.id)).json.confirmToken as string;
    expect((await confirmMake(w.note.id, w.deck.id, forReset)).status).toBe(403);

    const forSibling = (await previewMake(sibling.note.id, sibling.deck.id)).json.confirmToken as string;
    const wrongNote = await confirmMake(w.note.id, w.deck.id, forSibling);
    expect([wrongNote.status, reasonOf(wrongNote)]).toEqual([409, 'stale-plan']);
    expect((await confirmMake(sibling.note.id, sibling.deck.id, forSibling)).status).toBe(403);

    const slow = (await previewMake(w.note.id, w.deck.id)).json.confirmToken as string;
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await confirmMake(w.note.id, w.deck.id, slow)).status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it('a note that changed since the preview is 409 stale-plan and changes nothing; a fresh preview makes the cards, once', async () => {
    const w = await world();
    const token = (await previewMake(w.note.id, w.deck.id)).json.confirmToken as string;
    // The cards of the note appear through another route first: the plan the token was issued for is gone.
    const quick = (await previewMake(w.note.id, w.deck.id)).json.confirmToken as string;
    expect((await confirmMake(w.note.id, w.deck.id, quick)).status).toBe(200);
    const before = snapshot();
    const stale = await confirmMake(w.note.id, w.deck.id, token);
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);
    expect((await confirmMake(w.note.id, w.deck.id, token)).status).toBe(403); // spent
    const nothing = await previewMake(w.note.id, w.deck.id);
    expect(nothing.json.summary).toMatchObject({ cards: 0, items: 0 });
    expect(t.rows(`SELECT COUNT(*) AS n FROM card_state WHERE item_id IN (SELECT from_item_id FROM links WHERE to_item_id = '${w.note.id}')`)).toEqual([{ n: 3 }]);
  });

  it('issues no token for an unknown note or deck', async () => {
    const w = await world();
    const gone = '0198f8a0-0000-7000-8000-000000000000';
    for (const res of [await previewMake(gone, w.deck.id), await previewMake(w.note.id, gone)]) {
      expect(res.status).toBe(404);
      expect(res.json.confirmToken).toBeUndefined();
    }
  });
});

describe('reset scheduling: confirmation boundary', () => {
  async function reviewedDeck() {
    const w = await world();
    const token = (await previewMake(w.note.id, w.deck.id)).json.confirmToken as string;
    expect((await confirmMake(w.note.id, w.deck.id, token)).status).toBe(200);
    const queue = (await t.call('GET', `${B}/decks/${w.deck.id}/queue`)).json.queue as Array<{ itemId: string; ordinal: number }>;
    const card = queue[0] as { itemId: string; ordinal: number };
    expect((await t.call('POST', `${B}/cards/${card.itemId}/${card.ordinal}/review`, { id: `bd-${Math.random().toString(36).slice(2, 8)}`, rating: 3 })).status).toBe(200);
    return { ...w, card };
  }

  it('is tagged database-write, and the preview changes and audits nothing', async () => {
    const w = await reviewedDeck();
    expect(SAVESPHERE_CARDS_RESET_ACTION).toBe('savesphere.cards-reset');
    expect([...SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    const before = snapshot();
    const res = await previewReset(w.deck.id);
    expect(res.status).toBe(200);
    expect(res.json.consequenceClass).toEqual(['database-write']);
    expect(res.json.summary).toMatchObject({ action: SAVESPHERE_CARDS_RESET_ACTION, deckId: w.deck.id, cards: 1, reviews: 1 });
    expect(snapshot()).toBe(before);
  });

  it('nothing is reset without a valid token: none, made-up, another action\'s, another session\'s, another deck\'s, spent, expired', async () => {
    const w = await reviewedDeck();
    const other = await t.h.signIn();
    const sibling = await reviewedDeck();
    const before = snapshot();
    expect((await t.call('POST', `${B}/cards/reset/confirm`, { deckId: w.deck.id })).status).toBe(400);
    const madeUp = await confirmReset(w.deck.id, 'q'.repeat(43));
    expect([madeUp.status, reasonOf(madeUp)]).toEqual([403, 'confirmation-required']);
    const forSession = (await previewReset(w.deck.id)).json.confirmToken as string;
    expect((await confirmReset(w.deck.id, forSession, other)).status).toBe(403);
    expect((await confirmReset(w.deck.id, forSession)).status).toBe(403);
    const forMake = (await previewMake(w.note.id, w.deck.id)).json.confirmToken as string;
    expect((await confirmReset(w.deck.id, forMake)).status).toBe(403);
    const forSibling = (await previewReset(sibling.deck.id)).json.confirmToken as string;
    const wrongDeck = await confirmReset(w.deck.id, forSibling);
    expect([wrongDeck.status, reasonOf(wrongDeck)]).toEqual([409, 'stale-plan']);
    const slow = (await previewReset(w.deck.id)).json.confirmToken as string;
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await confirmReset(w.deck.id, slow)).status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it('a review made since the preview is 409 stale-plan and changes nothing; a fresh preview resets, once, and the log keeps every review', async () => {
    const w = await reviewedDeck();
    const token = (await previewReset(w.deck.id)).json.confirmToken as string;
    const another = (await t.call('GET', `${B}/decks/${w.deck.id}/queue`)).json.queue.find((c: any) => c.state.state === 'new');
    expect((await t.call('POST', `${B}/cards/${another.itemId}/${another.ordinal}/review`, { id: `late-${Math.random().toString(36).slice(2, 8)}`, rating: 2 })).status).toBe(200);
    const before = snapshot();
    const stale = await confirmReset(w.deck.id, token);
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);
    expect((await confirmReset(w.deck.id, token)).status).toBe(403);
    const reviewsBefore = count('card_reviews');
    const fresh = await previewReset(w.deck.id);
    expect(fresh.json.summary).toMatchObject({ cards: 2, reviews: 2 });
    const done = await confirmReset(w.deck.id, fresh.json.confirmToken);
    expect(done.status).toBe(200);
    expect(count('card_reviews')).toBe(reviewsBefore + 2); // nothing deleted: two compensating entries
    expect(t.rows(`SELECT kind, entity_id, affected FROM structure_revisions WHERE id = '${done.json.revisionId}'`)).toEqual([{ kind: 'cards-reset', entity_id: w.deck.id, affected: 2 }]);
    expect((await confirmReset(w.deck.id, fresh.json.confirmToken)).status).toBe(403);
  });
});
