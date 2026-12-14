import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH, HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH, HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH, HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH, HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH,
  HUB_SAVESPHERE_CARDS_SETTINGS_PATH, HUB_SAVESPHERE_DECKS_EXPORT_PATH, HUB_SAVESPHERE_DECKS_PATH, SAVESPHERE_DECK_EXPORT_FORMATS, SaveSphereDeckExportQuery, SAVESPHERE_CARDS_MAKE_ACTION, SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS, SAVESPHERE_CARDS_RESET_ACTION,
  SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS, SaveSphereCardParams, SaveSphereCardReview, SaveSphereCardReviewRequest, SaveSphereCardReviewUndoRequest, SaveSphereCardState,
  SaveSphereCardsMakeConfirmRequest, SaveSphereCardsMakeRequest, SaveSphereCardsResetConfirmRequest, SaveSphereCardsResetRequest, SaveSphereQueueQuery, SaveSphereSrsSettings,
  SaveSphereSrsSettingsUpdate, saveSphereCardPath, saveSphereDeckQueuePath,
} from './savesphere-srs-routes.schema.js';
import { SaveSphereReplicaEntitiesResponse, SaveSphereReplicaEntityRef } from './savesphere-replica.schema.js';

const T = '2026-12-14T00:00:00.000Z';
const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);
const scheduling = { due: T, stability: 1.5, difficulty: 5, elapsedDays: 0, scheduledDays: 1, learningStep: 0, reps: 1, lapses: 0, state: 'review', lastReview: T };

describe('SaveSphere flashcard routes contract (Milestone 1018)', () => {
  it('builds the paths, tags both actions database-write and holds the closed audit events', () => {
    expect(HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH).toBe('/api/v1/savesphere/cards/make/preview');
    expect(HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH).toBe('/api/v1/savesphere/cards/make/confirm');
    expect(HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH).toBe('/api/v1/savesphere/cards/reset/preview');
    expect(HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH).toBe('/api/v1/savesphere/cards/reset/confirm');
    expect(HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH).toBe('/api/v1/savesphere/cards/reset/undo');
    expect(HUB_SAVESPHERE_CARDS_SETTINGS_PATH).toBe('/api/v1/savesphere/cards/settings');
    expect(HUB_SAVESPHERE_DECKS_PATH).toBe('/api/v1/savesphere/decks');
    expect(saveSphereCardPath('a b', 3)).toBe('/api/v1/savesphere/cards/a%20b/3');
    expect(saveSphereDeckQueuePath('d1')).toBe('/api/v1/savesphere/decks/d1/queue');
    expect(SAVESPHERE_CARDS_MAKE_ACTION).toBe('savesphere.cards-make');
    expect(SAVESPHERE_CARDS_RESET_ACTION).toBe('savesphere.cards-reset');
    expect([...SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    expect([...SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS]).toEqual(['database-write']);
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.cards-created', 'savesphere.card-reviewed', 'savesphere.cards-reset', 'savesphere.deck-exported']));
  });

  it('validates the deck export query: a closed format, an optional id, nothing else (Milestone 1019)', () => {
    expect(HUB_SAVESPHERE_DECKS_EXPORT_PATH).toBe('/api/v1/savesphere/decks/export');
    expect([...SAVESPHERE_DECK_EXPORT_FORMATS]).toEqual(['apkg', 'markdown', 'csv']);
    expect(ok(SaveSphereDeckExportQuery, { format: 'csv' })).toBe(true);
    expect(ok(SaveSphereDeckExportQuery, { format: 'apkg', deckId: ID })).toBe(true);
    expect(ok(SaveSphereDeckExportQuery, { format: 'zip' })).toBe(false);
    expect(ok(SaveSphereDeckExportQuery, {})).toBe(false);
    expect(ok(SaveSphereDeckExportQuery, { format: 'csv', deckId: 'a b' })).toBe(false);
    expect(ok(SaveSphereDeckExportQuery, { format: 'csv', extra: 1 })).toBe(false);
  });

  it('validates the requests: closed objects, a bounded rating and review id, a deck or an item (never both) to reset', () => {
    expect(ok(SaveSphereCardsMakeRequest, { noteId: ID, deckId: ID })).toBe(true);
    expect(ok(SaveSphereCardsMakeRequest, { noteId: ID })).toBe(false);
    expect(ok(SaveSphereCardsMakeRequest, { noteId: ID, deckId: ID, extra: 1 })).toBe(false);
    expect(ok(SaveSphereCardsMakeConfirmRequest, { noteId: ID, deckId: ID, confirmToken: 'x' })).toBe(true);
    expect(ok(SaveSphereCardsMakeConfirmRequest, { noteId: ID, deckId: ID })).toBe(false);
    expect(ok(SaveSphereCardReviewRequest, { id: 'r-1_a', rating: 4, durationMs: 1500 })).toBe(true);
    for (const bad of [{ id: 'r1', rating: 0 }, { id: 'r1', rating: 5 }, { id: 'r1', rating: 2.5 }, { id: 'bad id', rating: 3 }, { id: 'x'.repeat(65), rating: 3 }, { rating: 3 }, { id: 'r1', rating: 3, durationMs: -1 }]) expect(ok(SaveSphereCardReviewRequest, bad)).toBe(false);
    expect(ok(SaveSphereCardReviewUndoRequest, { id: 'u1', at: T })).toBe(true);
    expect(ok(SaveSphereCardsResetRequest, { deckId: ID })).toBe(true);
    expect(ok(SaveSphereCardsResetRequest, { itemId: ID })).toBe(true);
    expect(ok(SaveSphereCardsResetRequest, { deckId: ID, itemId: ID })).toBe(false);
    expect(ok(SaveSphereCardsResetRequest, {})).toBe(false);
    expect(ok(SaveSphereCardsResetConfirmRequest, { deckId: ID, confirmToken: 'x' })).toBe(true);
    expect(ok(SaveSphereCardParams, { itemId: ID, ordinal: '98' })).toBe(true);
    expect(ok(SaveSphereCardParams, { itemId: ID, ordinal: 'a' })).toBe(false);
    expect(ok(SaveSphereQueueQuery, { limit: '100' })).toBe(true);
    expect(ok(SaveSphereQueueQuery, { limit: '1000' })).toBe(false);
  });

  it('validates the settings and their update: the bounds, and at least the closed keys', () => {
    expect(ok(SaveSphereSrsSettings, { newPerDay: 20, reviewsPerDay: 200 })).toBe(true);
    expect(ok(SaveSphereSrsSettingsUpdate, { newPerDay: 0 })).toBe(true);
    expect(ok(SaveSphereSrsSettingsUpdate, { reviewsPerDay: 9999 })).toBe(true);
    expect(ok(SaveSphereSrsSettingsUpdate, { reviewsPerDay: 10_000 })).toBe(false);
    expect(ok(SaveSphereSrsSettingsUpdate, { newPerDay: 1001 })).toBe(false);
    expect(ok(SaveSphereSrsSettingsUpdate, { newPerDay: -1 })).toBe(false);
    expect(ok(SaveSphereSrsSettingsUpdate, { other: 1 })).toBe(false);
  });

  it('validates a card state row and a review log row, and carries both in the replica entity answer', () => {
    const state = { itemId: ID, ordinal: 0, cardKey: 'k1', kind: 'basic', ...scheduling, updatedAt: T, revision: 2 };
    expect(ok(SaveSphereCardState, state)).toBe(true);
    expect(ok(SaveSphereCardState, { ...state, state: 'forgotten' })).toBe(false);
    expect(ok(SaveSphereCardState, { ...state, ordinal: 99 })).toBe(false);
    const review = { id: 'r1', itemId: ID, ordinal: 0, kind: 'review', rating: 3, reviewedAt: T, durationMs: 0, stateBefore: scheduling, targetId: null };
    expect(ok(SaveSphereCardReview, review)).toBe(true);
    expect(ok(SaveSphereCardReview, { ...review, kind: 'delete' })).toBe(false);
    expect(ok(SaveSphereReplicaEntityRef, { kind: 'card-review', id: 'r1' })).toBe(true);
    expect(ok(SaveSphereReplicaEntityRef, { kind: 'card-state', id: `${ID}:0` })).toBe(true);
    const answer = { items: [], collections: [], tags: [], links: [], attachments: [], missing: [], cardReviews: [review], cardStates: [state] };
    expect(ok(SaveSphereReplicaEntitiesResponse, answer)).toBe(true);
    expect(ok(SaveSphereReplicaEntitiesResponse, { ...answer, cardStates: [{ ...state, kind: 'x' }] })).toBe(false);
  });
});
