import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import {
  SaveSphereCardReviewResponse, SaveSphereCardsMakePreview, SaveSphereCardsMakeResponse, SaveSphereCardsResetPreview, SaveSphereCardsResetResponse, SaveSphereCardsResetUndoResponse,
  SaveSphereDecksResponse, SaveSphereQueueResponse, SaveSphereSrsSettings,
} from '@dude-devtools/contracts/hub';
import { buildCaptureBody } from '../savesphere/capture/capture-body.js';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere flashcard routes (32-SS5, Milestone 1018, PD-250) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; CSRF), the contract shapes, the two-step make and
 * reset, decks and the queue, rating and its undo, the settings, the typed refusals and the audit trail (ids and counts only). The service rules are specced in `savesphere/srs/cards-service.spec.ts`; the
 * confirmation boundary in `savesphere-srs.confirmation-boundary.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const GONE = '0198f8a0-0000-7000-8000-000000000000';
const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;
const noteWith = async (text: string, title = 'Biology secret title'): Promise<any> => {
  const note = await t.ok('POST', `${B}/items`, { type: 'note', title }, 201);
  const built = buildCaptureBody({ text });
  t.ss.docs.importUpdates(note.id, built!.updates, Date.now());
  t.ss.docs.materializer.run(note.id);
  return note;
};
const TEXT = 'Q: What is 2+2?\nA: 4\n\nThe {{c1::heart}} pumps {{c2::blood}}.';
async function made(text = TEXT) {
  const note = await noteWith(text);
  const deck = await t.ok('POST', `${B}/collections`, { name: `Deck ${Math.random().toString(36).slice(2, 7)}` }, 201);
  const preview = await t.ok('POST', `${B}/cards/make/preview`, { noteId: note.id, deckId: deck.id });
  const done = await t.ok('POST', `${B}/cards/make/confirm`, { noteId: note.id, deckId: deck.id, confirmToken: preview.confirmToken });
  return { note, deck, preview, done };
}

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route; accepts the owner bearer', async () => {
    const probes: Array<[string, string, unknown?]> = [
      ['POST', `${B}/cards/make/preview`, { noteId: GONE, deckId: GONE }], ['POST', `${B}/cards/make/confirm`, { noteId: GONE, deckId: GONE, confirmToken: 'x' }],
      ['GET', `${B}/decks`], ['GET', `${B}/decks/${GONE}/queue`], ['POST', `${B}/cards/${GONE}/0/review`, { id: 'r1', rating: 3 }], ['POST', `${B}/cards/${GONE}/0/review/undo`, { id: 'u1' }],
      ['POST', `${B}/cards/reset/preview`, { deckId: GONE }], ['POST', `${B}/cards/reset/confirm`, { deckId: GONE, confirmToken: 'x' }], ['POST', `${B}/cards/reset/undo`, { revisionId: 'x' }],
      ['GET', `${B}/cards/settings`], ['PUT', `${B}/cards/settings`, { newPerDay: 5 }],
    ];
    const before = [count('change_feed'), count('card_reviews'), count('card_state'), count('audit_outbox')];
    for (const [method, path, body] of probes) {
      const extra = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...extra })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...extra })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...extra })).status, `device ${method} ${path}`).toBe(403);
    }
    expect([count('change_feed'), count('card_reviews'), count('card_state'), count('audit_outbox')]).toEqual(before);
    expect((await t.h.call('GET', `${B}/decks`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
  });
});

describe('make, decks, queue, rating and undo', () => {
  it('previews, confirms, lists the deck, builds the queue, rates and undoes, with contract shapes and ids-only audit rows', async () => {
    const { note, deck, preview, done } = await made();
    expect(Value.Check(SaveSphereCardsMakePreview, preview)).toBe(true);
    expect(preview.summary).toMatchObject({ noteId: note.id, deckId: deck.id, deckIsNew: true, items: 2, cards: 3 });
    expect(Value.Check(SaveSphereCardsMakeResponse, done)).toBe(true);
    expect(done).toMatchObject({ items: 2, cards: 3 });

    const decks = await t.ok('GET', `${B}/decks`);
    expect(Value.Check(SaveSphereDecksResponse, decks)).toBe(true);
    expect(decks.decks.find((d: any) => d.id === deck.id)).toMatchObject({ total: 3, new: 3, queue: 3 });
    expect((await t.ok('GET', `${B}/collections`)).collections.find((c: any) => c.id === deck.id)?.deck).toBe(true);

    const queue = await t.ok('GET', `${B}/decks/${deck.id}/queue?limit=10`);
    expect(Value.Check(SaveSphereQueueResponse, queue)).toBe(true);
    expect(queue.queue).toHaveLength(3);
    const first = queue.queue[0];
    const rated = await t.ok('POST', `${B}/cards/${first.itemId}/${first.ordinal}/review`, { id: 'route-r1', rating: 3, durationMs: 1200 });
    expect(Value.Check(SaveSphereCardReviewResponse, rated)).toBe(true);
    expect(rated).toMatchObject({ duplicate: false, review: { id: 'route-r1', rating: 3 } });
    const again = await t.ok('POST', `${B}/cards/${first.itemId}/${first.ordinal}/review`, { id: 'route-r1', rating: 3 });
    expect(again.duplicate).toBe(true);
    const clash = await t.call('POST', `${B}/cards/${first.itemId}/${first.ordinal}/review`, { id: 'route-r1', rating: 1 });
    expect([clash.status, reasonOf(clash)]).toEqual([409, 'exists']);
    const undone = await t.ok('POST', `${B}/cards/${first.itemId}/${first.ordinal}/review/undo`, { id: 'route-u1' });
    expect(undone).toMatchObject({ review: { kind: 'undo', targetId: 'route-r1' }, card: { state: 'new' } });
    const nothing = await t.call('POST', `${B}/cards/${first.itemId}/${first.ordinal}/review/undo`, { id: 'route-u2' });
    expect(nothing.status).toBe(404);

    const events = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event.startsWith('savesphere.card') && JSON.stringify(row).includes(deck.id));
    expect(events.map((row) => row.event)).toEqual(expect.arrayContaining(['savesphere.cards-created']));
    const all = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event.startsWith('savesphere.card'));
    expect(all.map((row) => row.event)).toEqual(expect.arrayContaining(['savesphere.card-reviewed']));
    expect(JSON.stringify(all)).not.toContain('Biology');
    expect(JSON.stringify(all)).not.toContain('heart');
  });

  it('answers the typed refusals: a bad body is 400, an unknown note, deck, card or rating target is 404, a bad rating is 400, a vault-like unknown id is 404', async () => {
    const deck = await t.ok('POST', `${B}/collections`, { name: 'Refusals' }, 201);
    const note = await noteWith(TEXT);
    expect((await t.call('POST', `${B}/cards/make/preview`, { noteId: note.id })).status).toBe(400);
    expect((await t.call('POST', `${B}/cards/make/preview`, { noteId: GONE, deckId: deck.id })).status).toBe(404);
    expect((await t.call('POST', `${B}/cards/make/preview`, { noteId: note.id, deckId: GONE })).status).toBe(404);
    expect((await t.call('GET', `${B}/decks/${GONE}/queue`)).status).toBe(404);
    expect((await t.call('POST', `${B}/cards/${GONE}/0/review`, { id: 'x1', rating: 3 })).status).toBe(404);
    expect((await t.call('POST', `${B}/cards/${GONE}/0/review`, { id: 'x1', rating: 9 })).status).toBe(400);
    expect((await t.call('POST', `${B}/cards/${GONE}/abc/review`, { id: 'x1', rating: 3 })).status).toBe(400);
    expect((await t.call('GET', `${B}/decks/${deck.id}/queue?limit=x`)).status).toBe(400);
  });
});

describe('reset scheduling', () => {
  it('previews the count, confirms, and undoes through the revision', async () => {
    const { deck } = await made();
    const queue = await t.ok('GET', `${B}/decks/${deck.id}/queue`);
    const card = queue.queue[0];
    await t.ok('POST', `${B}/cards/${card.itemId}/${card.ordinal}/review`, { id: 'rs-r1', rating: 3 });
    const preview = await t.ok('POST', `${B}/cards/reset/preview`, { deckId: deck.id });
    expect(Value.Check(SaveSphereCardsResetPreview, preview)).toBe(true);
    expect(preview.summary).toMatchObject({ deckId: deck.id, itemId: null, cards: 1, reviews: 1 });
    const done = await t.ok('POST', `${B}/cards/reset/confirm`, { deckId: deck.id, confirmToken: preview.confirmToken });
    expect(Value.Check(SaveSphereCardsResetResponse, done)).toBe(true);
    expect(done).toMatchObject({ cards: 1, reviews: 1 });
    expect(t.rows(`SELECT state FROM card_state WHERE item_id = '${card.itemId}'`)).toEqual([{ state: 'new' }]);
    const undone = await t.ok('POST', `${B}/cards/reset/undo`, { revisionId: done.revisionId });
    expect(Value.Check(SaveSphereCardsResetUndoResponse, undone)).toBe(true);
    expect(undone).toEqual({ cards: 1, reviews: 1 });
    expect(t.rows(`SELECT state FROM card_state WHERE item_id = '${card.itemId}'`)[0].state).not.toBe('new');
    const twice = await t.call('POST', `${B}/cards/reset/undo`, { revisionId: done.revisionId });
    expect(twice.status).toBe(400);
  });

  it('a reset of one card by its item id works and an unknown target is 404', async () => {
    const { deck } = await made();
    const card = (await t.ok('GET', `${B}/decks/${deck.id}/queue`)).queue[0];
    await t.ok('POST', `${B}/cards/${card.itemId}/${card.ordinal}/review`, { id: 'rs-one', rating: 4 });
    const preview = await t.ok('POST', `${B}/cards/reset/preview`, { itemId: card.itemId });
    expect(preview.summary).toMatchObject({ itemId: card.itemId, deckId: null, cards: 1, reviews: 1 });
    expect((await t.call('POST', `${B}/cards/reset/preview`, { itemId: GONE })).status).toBe(404);
    expect((await t.call('POST', `${B}/cards/reset/preview`, { deckId: deck.id, itemId: card.itemId })).status).toBe(400);
  });
});

describe('settings', () => {
  it('reads the defaults, changes a limit (audited without content), and refuses an invalid one', async () => {
    const before = await t.ok('GET', `${B}/cards/settings`);
    expect(Value.Check(SaveSphereSrsSettings, before)).toBe(true);
    expect(before).toEqual({ newPerDay: 20, reviewsPerDay: 200 });
    expect(await t.ok('PUT', `${B}/cards/settings`, { newPerDay: 7 })).toEqual({ newPerDay: 7, reviewsPerDay: 200 });
    expect(await t.ok('GET', `${B}/cards/settings`)).toEqual({ newPerDay: 7, reviewsPerDay: 200 });
    expect((await t.call('PUT', `${B}/cards/settings`, { newPerDay: -1 })).status).toBe(400);
    expect((await t.call('PUT', `${B}/cards/settings`, { reviewsPerDay: 100_000 })).status).toBe(400);
    expect((await t.call('PUT', `${B}/cards/settings`, {})).status).toBe(400);
    expect(await t.ok('GET', `${B}/cards/settings`)).toEqual({ newPerDay: 7, reviewsPerDay: 200 });
    await t.ok('PUT', `${B}/cards/settings`, { newPerDay: 20 });
  });
});
