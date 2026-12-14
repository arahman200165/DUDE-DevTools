import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SAVE_FAILED_NOTICE, SaveSphereReviewStore } from './review.store';
import { REVIEW_ENVIRONMENT, SAVESPHERE_REVIEW_PORT } from './review.token';
import { createFakeEnvironment, createFakeReviewPort, makeResponse, queueCard, queueResponse, resetPreview } from './testing/review-fixtures';

function setup(portOverrides: Parameters<typeof createFakeReviewPort>[0] = {}, cards = [queueCard('c1'), queueCard('c2'), queueCard('c3')]) {
  TestBed.resetTestingModule();
  const port = createFakeReviewPort(portOverrides, cards);
  const env = createFakeEnvironment();
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_REVIEW_PORT, useValue: port }, { provide: REVIEW_ENVIRONMENT, useValue: env }] });
  return { port, env, store: TestBed.inject(SaveSphereReviewStore) };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

afterEach(() => vi.restoreAllMocks());

describe('SaveSphereReviewStore: decks and the queue', () => {
  it('lists the decks with their counts and reads a deck queue with the daily limits', async () => {
    const { store, port } = setup();
    await store.loadDecks();
    expect(store.decks()[0]).toMatchObject({ id: 'deck-1', new: 4, due: 5 });
    await store.start('deck-1');
    expect(port.queue).toHaveBeenCalledExactlyOnceWith('deck-1', 200);
    expect(store.status()).toBe('ready');
    expect(store.current()!.itemId).toBe('c1');
    expect(store.total()).toBe(3);
    expect(store.limits()).toEqual({ newPerDay: 20, reviewsPerDay: 200, doneNew: 3, doneReview: 12 });
    expect(store.remaining()).toEqual({ new: 3, learning: 0, review: 0 });
  });

  it('an unreachable Hub is an error status with a sentence, and retry reads again', async () => {
    const queue = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(queueResponse([queueCard('c1')]));
    const { store } = setup({ queue });
    await store.start('deck-1');
    expect(store.status()).toBe('error');
    expect(store.error()).toBeInstanceOf(SaveSphereError);
    await store.retry();
    expect(store.status()).toBe('ready');
  });

  it('an empty queue is done at once', async () => {
    const { store } = setup({}, []);
    await store.start('deck-1');
    expect(store.done()).toBe(true);
  });
});

describe('SaveSphereReviewStore: rating', () => {
  it('rating needs the answer showing; then it advances at once (before the write returns) and measures the duration from the question', async () => {
    let release!: () => void;
    const rate = vi.fn(() => new Promise((resolve) => { release = () => resolve({}); }));
    const { store, env, port } = setup({ rate });
    await store.start('deck-1');
    store.rate(3);
    expect(port.rate).not.toHaveBeenCalled();
    expect(store.current()!.itemId).toBe('c1');
    env.advance(7_400);
    store.showAnswer();
    store.rate(3);
    expect(store.current()!.itemId).toBe('c2');
    expect(store.answerShown()).toBe(false);
    expect(store.position()).toBe(2);
    expect(rate).toHaveBeenCalledExactlyOnceWith('c1', 0, { id: 'id-1', rating: 3, at: '2026-12-14T17:00:07.400Z', durationMs: 7_400 });
    expect(store.counts()).toEqual({ 1: 0, 2: 0, 3: 1, 4: 0 });
    release();
  });

  it('a new card counts against the new limit and a review card against the review limit', async () => {
    const cards = [queueCard('c1'), queueCard('c2', { state: { ...queueCard('x').state, state: 'review' } })];
    const { store } = setup({}, cards);
    await store.start('deck-1');
    store.showAnswer();
    store.rate(3);
    expect(store.limits()).toMatchObject({ doneNew: 4, doneReview: 12 });
    store.showAnswer();
    store.rate(4);
    expect(store.limits()).toMatchObject({ doneNew: 4, doneReview: 13 });
    expect(store.done()).toBe(true);
  });

  it('a rating the Hub refuses puts the card back at the end with a sentence and takes the counts back out', async () => {
    const rate = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({});
    const { store } = setup({ rate }, [queueCard('c1'), queueCard('c2')]);
    await store.start('deck-1');
    store.showAnswer();
    store.rate(2);
    await settle();
    expect(store.notice()).toBe(SAVE_FAILED_NOTICE);
    expect(store.queue().map((card) => card.itemId)).toEqual(['c1', 'c2', 'c1']);
    expect(store.counts()[2]).toBe(0);
    expect(store.limits()!.doneNew).toBe(3);
    expect(store.canUndo()).toBe(false);
  });
});

describe('SaveSphereReviewStore: undo', () => {
  it('undo sends a compensating entry with a new id, brings the card back unanswered and takes the counts out', async () => {
    const { store, port } = setup();
    await store.start('deck-1');
    store.showAnswer();
    store.rate(1);
    expect(store.canUndo()).toBe(true);
    await store.undo();
    expect(port.undoRate).toHaveBeenCalledExactlyOnceWith('c1', 0, { id: 'id-2', at: expect.any(String) });
    expect(store.current()!.itemId).toBe('c1');
    expect(store.answerShown()).toBe(false);
    expect(store.counts()[1]).toBe(0);
    expect(store.limits()!.doneNew).toBe(3);
    expect(store.canUndo()).toBe(false);
    expect(store.queue().map((card) => card.itemId)).toEqual(['c1', 'c2', 'c3']);
  });

  it('only the last rating can be undone, and a second undo does nothing', async () => {
    const { store, port } = setup();
    await store.start('deck-1');
    expect(store.canUndo()).toBe(false);
    store.showAnswer();
    store.rate(3);
    store.showAnswer();
    store.rate(3);
    await store.undo();
    await store.undo();
    expect(port.undoRate).toHaveBeenCalledTimes(1);
    expect(port.undoRate.mock.calls[0]![0]).toBe('c2');
  });

  it('undo waits for the rating write, and a refused undo leaves things as they were with a sentence', async () => {
    const undoRate = vi.fn().mockRejectedValue(new Error('offline'));
    const { store } = setup({ undoRate });
    await store.start('deck-1');
    store.showAnswer();
    store.rate(3);
    await store.undo();
    expect(store.notice()).not.toBeNull();
    expect(store.current()!.itemId).toBe('c2');
    expect(store.counts()[3]).toBe(1);
  });

  it('"Check for more" reads the queue again and keeps the counts of the session', async () => {
    const { store, port } = setup({}, [queueCard('c1')]);
    await store.start('deck-1');
    store.showAnswer();
    store.rate(1);
    expect(store.done()).toBe(true);
    await store.studyMore();
    expect(port.queue).toHaveBeenCalledTimes(2);
    expect(store.counts()[1]).toBe(1);
    expect(store.current()!.itemId).toBe('c1');
  });
});

describe('SaveSphereReviewStore: settings', () => {
  it('saves the daily limits and answers a sentence when the Hub refuses', async () => {
    const { store, port } = setup();
    await store.loadSettings();
    expect(store.settings()).toEqual({ newPerDay: 20, reviewsPerDay: 200 });
    expect(await store.saveSettings({ newPerDay: 5, reviewsPerDay: 50 })).toBeNull();
    expect(port.updateSettings).toHaveBeenCalledWith({ newPerDay: 5, reviewsPerDay: 50 });
    expect(store.settings()).toEqual({ newPerDay: 5, reviewsPerDay: 50 });
    const refused = setup({ updateSettings: vi.fn().mockRejectedValue(new Error('x')) });
    expect(await refused.store.saveSettings({ newPerDay: 1, reviewsPerDay: 1 })).toEqual(expect.any(String));
  });
});

describe('SaveSphereReviewStore: the two-step flows', () => {
  it('make: preview writes nothing; confirm sends the frozen note and deck with the token', async () => {
    const { store, port } = setup();
    await store.previewMake('note-1', 'deck-1');
    expect(port.previewMake).toHaveBeenCalledExactlyOnceWith({ noteId: 'note-1', deckId: 'deck-1' });
    expect(port.confirmMake).not.toHaveBeenCalled();
    expect(store.makeFlow().phase).toBe('ready');
    await store.confirmMake();
    expect(port.confirmMake).toHaveBeenCalledExactlyOnceWith({ noteId: 'note-1', deckId: 'deck-1', confirmToken: 'make-token' });
    expect(store.makeOutcome()).toEqual(makeResponse());
  });

  it('make: a preview older than 60 seconds is never confirmed', async () => {
    const { store, port, env } = setup();
    await store.previewMake('note-1', 'deck-1');
    env.advance(61_000);
    await store.confirmMake();
    expect(port.confirmMake).not.toHaveBeenCalled();
    expect(store.makeFlow().phase).toBe('ready');
  });

  it('make: a refused confirm spends the token and asks to preview again', async () => {
    const { store } = setup({ confirmMake: vi.fn().mockRejectedValue(new Error('stale')) });
    await store.previewMake('note-1', 'deck-1');
    await store.confirmMake();
    expect(store.makeFlow().phase).toBe('failed');
    expect(store.makeFlow().token).toBeNull();
  });

  it('reset: preview, confirm, then undo with the revision', async () => {
    const { store, port } = setup();
    await store.previewReset('deck-1');
    expect(store.resetFlow().preview).toEqual(resetPreview());
    expect(port.confirmReset).not.toHaveBeenCalled();
    await store.confirmReset();
    expect(port.confirmReset).toHaveBeenCalledExactlyOnceWith({ deckId: 'deck-1', confirmToken: 'reset-token' });
    expect(store.resetOutcome()).toMatchObject({ revisionId: 'rev-1', cards: 7, undone: null });
    expect(await store.undoReset()).toBeNull();
    expect(port.undoReset).toHaveBeenCalledExactlyOnceWith({ revisionId: 'rev-1' });
    expect(store.resetOutcome()!.undone).toEqual({ cards: 7 });
  });
});

describe('SaveSphereReviewStore: export a deck (Milestone 1019)', () => {
  it('reads the deck as a file from the Hub and hands it to the browser, one export at a time', async () => {
    const { store, port, env } = setup();
    expect(await store.exportDeck('deck-1', 'apkg')).toBeNull();
    expect(port.exportDeck).toHaveBeenCalledExactlyOnceWith({ format: 'apkg', deckId: 'deck-1' });
    expect(env.download).toHaveBeenCalledExactlyOnceWith(new Uint8Array([80, 75, 3, 4]), 'deck.apkg', 'application/octet-stream');
    expect(store.exportMessage()).toEqual({ deckId: 'deck-1', ok: true, text: 'Exported the deck as Anki package. Your browser saved the file.' });
    expect(store.exporting()).toBeNull();
  });

  it('a second export while one runs does nothing', async () => {
    let release!: () => void;
    const exportDeck = vi.fn(() => new Promise((resolve) => { release = () => resolve({ bytes: new Uint8Array(1), fileName: 'd.csv', mediaType: 'text/csv' }); }));
    const { store } = setup({ exportDeck });
    const first = store.exportDeck('deck-1', 'csv');
    expect(store.exporting()).toBe('deck-1');
    await store.exportDeck('deck-1', 'markdown');
    expect(exportDeck).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(store.exporting()).toBeNull();
  });

  it('a refusal is a fixed sentence, nothing is downloaded, and no field of the deck is in it', async () => {
    const { store, env } = setup({ exportDeck: vi.fn().mockRejectedValue(Object.assign(new Error('Deck "Secret" holds 50001 cards'), { name: 'HubApiError', status: 409, code: 'limit-exceeded', reason: 'limit-exceeded' })) });
    const text = await store.exportDeck('deck-1', 'apkg');
    expect(text).toBe('That deck holds more cards than one export takes (50,000). Nothing was exported.');
    expect(env.download).not.toHaveBeenCalled();
    expect(store.exportMessage()).toEqual({ deckId: 'deck-1', ok: false, text });
    expect(text).not.toContain('Secret');
  });
});
