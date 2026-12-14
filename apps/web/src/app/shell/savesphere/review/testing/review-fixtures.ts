import { vi } from 'vitest';
import type {
  SaveSphereCardReviewResponse, SaveSphereCardsMakePreview, SaveSphereCardsMakeResponse, SaveSphereCardsResetPreview, SaveSphereDeck, SaveSphereQueueCard, SaveSphereQueueResponse,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereReviewPort } from '../review.port';
import type { ReviewEnvironment } from '../review.token';

export const AT = '2026-12-14T17:00:00.000Z';

export const scheduling = (state: 'new' | 'learning' | 'review' | 'relearning' = 'new') => ({
  due: AT, stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state, lastReview: null,
});

export const queueCard = (itemId: string, overrides: Partial<SaveSphereQueueCard> = {}): SaveSphereQueueCard => ({
  itemId, ordinal: 0, kind: 'basic', state: scheduling('new'), front: `Question ${itemId}`, back: `Answer ${itemId}`,
  intervals: [{ rating: 1, due: AT, label: '1m' }, { rating: 2, due: AT, label: '6m' }, { rating: 3, due: AT, label: '10m' }, { rating: 4, due: AT, label: '4d' }],
  ...overrides,
});

export const clozeCard = (itemId: string): SaveSphereQueueCard => queueCard(itemId, { kind: 'cloze', front: 'The capital of France is […]', back: 'The capital of France is **Paris**' });

export const queueResponse = (cards: SaveSphereQueueCard[], overrides: Partial<SaveSphereQueueResponse> = {}): SaveSphereQueueResponse => ({
  deckId: 'deck-1', now: AT, queue: cards, counts: { learning: 0, review: 0, new: cards.length, reviewDeferred: 0, newDeferred: 0 }, limits: { newPerDay: 20, reviewsPerDay: 200, doneNew: 3, doneReview: 12 }, ...overrides,
});

export const deck = (id: string, overrides: Partial<SaveSphereDeck> = {}): SaveSphereDeck => ({ id, name: `Deck ${id}`, parentId: null, total: 10, new: 4, learning: 1, due: 5, queue: 8, ...overrides });

export const reviewResponse = (itemId: string, ordinal = 0): SaveSphereCardReviewResponse => ({
  review: { id: 'r1', itemId, ordinal, kind: 'review', rating: 3, reviewedAt: AT, durationMs: 0, stateBefore: null, targetId: null },
  card: { itemId, ordinal, cardKey: null, kind: 'basic', ...scheduling('learning'), updatedAt: AT, revision: 2 },
  duplicate: false,
});

export const makePreview = (overrides: Partial<SaveSphereCardsMakePreview['summary']> = {}, cards: SaveSphereCardsMakePreview['cards'] | null = null): SaveSphereCardsMakePreview => ({
  confirmToken: 'make-token', expiresAt: AT, consequenceClass: ['database-write'],
  summary: { action: 'savesphere.cards-make', noteId: 'note-1', deckId: 'deck-1', deckIsNew: false, items: 2, cards: 2, skipped: [{ blockId: 'b9', reason: 'unclosed-cloze' }], limit: 200, ...overrides },
  cards: cards ?? [
    { cardKey: 'k1', kind: 'basic', ordinal: 0, front: 'What is **DNS**?', back: 'The Domain Name System', blockId: 'b1' },
    { cardKey: 'k2', kind: 'cloze', ordinal: 0, front: 'Paris is the capital of […]', back: 'Paris is the capital of **France**', blockId: 'b2' },
  ],
});

export const makeResponse = (overrides: Partial<SaveSphereCardsMakeResponse> = {}): SaveSphereCardsMakeResponse => ({ deckId: 'deck-1', noteId: 'note-1', items: 2, cards: 2, skipped: 1, itemIds: ['c1', 'c2'], ...overrides });

export const resetPreview = (summary: Partial<SaveSphereCardsResetPreview['summary']> = {}): SaveSphereCardsResetPreview => ({
  confirmToken: 'reset-token', expiresAt: AT, consequenceClass: ['database-write'], summary: { action: 'savesphere.cards-reset', deckId: 'deck-1', itemId: null, cards: 7, reviews: 31, limit: 50_000, ...summary },
});

/** A scriptable `SaveSphereReviewPort`: one deck, a queue of the cards it is given and a Hub that accepts every rating. */
export function createFakeReviewPort(overrides: Partial<Record<keyof SaveSphereReviewPort, unknown>> = {}, cards: SaveSphereQueueCard[] = [queueCard('c1'), queueCard('c2'), queueCard('c3')]) {
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    decks: vi.fn(async () => ({ decks: [deck('deck-1')] })),
    queue: vi.fn(async (_deckId: string, _limit?: number) => queueResponse(cards)),
    rate: vi.fn(async (itemId: string, ordinal: number, _body: unknown) => reviewResponse(itemId, ordinal)),
    undoRate: vi.fn(async (itemId: string, ordinal: number, _body: unknown) => reviewResponse(itemId, ordinal)),
    previewMake: vi.fn(async (_body: unknown) => makePreview()),
    confirmMake: vi.fn(async (_body: unknown) => makeResponse()),
    previewReset: vi.fn(async (_body: unknown) => resetPreview()),
    confirmReset: vi.fn(async (_body: unknown) => ({ cards: 7, reviews: 31, revisionId: 'rev-1' })),
    undoReset: vi.fn(async (_body: unknown) => ({ cards: 7, reviews: 31 })),
    exportDeck: vi.fn(async (options: { format: string; deckId?: string }) => ({ bytes: new Uint8Array([80, 75, 3, 4]), fileName: `deck.${options.format === 'markdown' ? 'md' : options.format}`, mediaType: 'application/octet-stream' })),
    settings: vi.fn(async () => ({ newPerDay: 20, reviewsPerDay: 200 })),
    updateSettings: vi.fn(async (body: { newPerDay?: number; reviewsPerDay?: number }) => ({ newPerDay: body.newPerDay ?? 20, reviewsPerDay: body.reviewsPerDay ?? 200 })),
  };
  return { ...defaults, ...overrides } as unknown as typeof defaults satisfies SaveSphereReviewPort;
}

/** A clock the spec moves by hand and ids that count up. */
export function createFakeEnvironment(start = Date.parse(AT)): ReviewEnvironment & { advance(ms: number): void; download: ReturnType<typeof vi.fn<ReviewEnvironment['download']>> } {
  let now = start;
  let n = 0;
  return { now: () => now, newId: () => `id-${++n}`, advance: (ms: number) => { now += ms; }, download: vi.fn<ReviewEnvironment['download']>() };
}
