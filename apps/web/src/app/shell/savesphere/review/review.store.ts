import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereDeckExportFormat, SaveSphereCardsMakeResponse, SaveSphereDeck, SaveSphereQueueCard, SaveSphereQueueResponse, SaveSphereSrsSettings } from '@dude-devtools/contracts/hub';
import type { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { applyDone, applyFailed, beginApply, beginPreview, closeFlow, idleFlow, previewArrived, previewFailed } from '../types/confirm-flow';
import { NO_RATINGS, deckExportDoneText, isNewCard, ratingDurationMs, type MakeFlow, type Rating, type RatingCounts, type ResetFlow } from './review-model';
import { mapReviewError } from './review-errors';
import { REVIEW_ENVIRONMENT, SAVESPHERE_REVIEW_PORT } from './review.token';

export type ReviewStatus = 'idle' | 'loading' | 'ready' | 'error';

/** The rating that can still be undone: the card, what it was rated, and the promise of its write (so an undo waits for it). */
interface LastRating {
  readonly card: SaveSphereQueueCard;
  readonly rating: Rating;
  readonly wasNew: boolean;
  readonly reviewId: string;
  readonly settled: Promise<boolean>;
}

/** What a reset left behind, so the screen can say so and offer Undo. */
export interface ResetOutcome { readonly deckId: string; readonly revisionId: string; readonly cards: number; readonly reviews: number; readonly undone: { readonly cards: number } | null }

export const SAVE_FAILED_NOTICE = 'A rating could not be saved, so that card was put back at the end of the queue. Nothing was lost.';

/** How many cards one queue read asks for (the Hub caps it at 500). */
export const QUEUE_LIMIT = 200;

/**
 * Flashcard review (32-SS5, Milestone 1018; PD-250): the deck list with its counts, the queue of a deck under the daily limits, rating with an OPTIMISTIC advance (the next card shows at once; the rating is written
 * behind it, and a rating the Hub refuses puts its card back at the end of the queue with a sentence), the duration of each rating measured from when its question appeared, one level of undo of the last rating, the
 * daily limits and their settings, and the two two-step flows of "Make flashcards from this note" and "Reset scheduling". Reads and writes only through the flashcard port (Hub web); every refusal is a fixed
 * sentence. Provided in root but only ever injected by lazy components, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereReviewStore {
  private readonly port = inject(SAVESPHERE_REVIEW_PORT);
  private readonly env = inject(REVIEW_ENVIRONMENT);

  readonly available = this.port.available;
  /** Make cards, reset scheduling, deck export and the daily limits (a desktop replica reviews offline but has none of them, Milestone 1021). */
  readonly canManage = this.port.canManage !== false;

  /** The clock the flows count their 60 seconds on (the same one that stamped the preview). */
  clock(): number {
    return this.env.now();
  }

  // ---- Decks and settings ----
  private readonly decksState = signal<readonly SaveSphereDeck[]>([]);
  private readonly decksStatusState = signal<ReviewStatus>('idle');
  private readonly decksErrorState = signal<SaveSphereError | null>(null);
  private readonly settingsState = signal<SaveSphereSrsSettings | null>(null);
  readonly decks = this.decksState.asReadonly();
  readonly decksStatus = this.decksStatusState.asReadonly();
  readonly decksError = this.decksErrorState.asReadonly();
  readonly settings = this.settingsState.asReadonly();

  // ---- The session ----
  private readonly statusState = signal<ReviewStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly deckIdState = signal<string | null>(null);
  private readonly queueState = signal<readonly SaveSphereQueueCard[]>([]);
  private readonly indexState = signal(0);
  private readonly answerShownState = signal(false);
  private readonly baseLimitsState = signal<SaveSphereQueueResponse['limits'] | null>(null);
  private readonly newDelta = signal(0);
  private readonly reviewDelta = signal(0);
  private readonly countsState = signal<RatingCounts>(NO_RATINGS);
  private readonly lastState = signal<LastRating | null>(null);
  private readonly noticeState = signal<string | null>(null);
  private readonly undoingState = signal(false);
  private shownAt = 0;
  private session = 0;
  private readonly pending = new Set<Promise<unknown>>();

  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly deckId = this.deckIdState.asReadonly();
  readonly queue = this.queueState.asReadonly();
  readonly index = this.indexState.asReadonly();
  readonly answerShown = this.answerShownState.asReadonly();
  /** Ratings given in this session, by rating (an undone one is taken back out). */
  readonly counts = this.countsState.asReadonly();
  /** A fixed sentence (a rating that failed to save), or null. */
  readonly notice = this.noticeState.asReadonly();
  readonly canUndo = computed(() => this.lastState() !== null && !this.undoingState());
  readonly undoing = this.undoingState.asReadonly();
  readonly current = computed<SaveSphereQueueCard | null>(() => this.queueState()[this.indexState()] ?? null);
  /** True once the queue is read and every card of it has been rated. */
  readonly done = computed(() => this.statusState() === 'ready' && this.current() === null);
  /** The card's place ("3 of 12"): the cards rated plus the one showing, over the queue. */
  readonly position = computed(() => Math.min(this.indexState() + 1, this.queueState().length));
  readonly total = computed(() => this.queueState().length);
  /** What is left in the queue, by kind. */
  readonly remaining = computed(() => {
    const left = this.queueState().slice(this.indexState());
    return { new: left.filter((card) => card.state.state === 'new').length, learning: left.filter((card) => card.state.state === 'learning' || card.state.state === 'relearning').length, review: left.filter((card) => card.state.state === 'review').length };
  });
  /** The daily limits with what this session has done on top of what the Hub counted when it read the queue. */
  readonly limits = computed<SaveSphereQueueResponse['limits'] | null>(() => {
    const base = this.baseLimitsState();
    return base === null ? null : { ...base, doneNew: Math.max(0, base.doneNew + this.newDelta()), doneReview: Math.max(0, base.doneReview + this.reviewDelta()) };
  });

  async loadDecks(): Promise<void> {
    this.decksStatusState.set('loading');
    this.decksErrorState.set(null);
    try {
      this.decksState.set((await this.port.decks()).decks);
      this.decksStatusState.set('ready');
    } catch (error) {
      this.decksErrorState.set(mapReviewError(error));
      this.decksStatusState.set('error');
    }
  }

  async loadSettings(): Promise<void> {
    try {
      this.settingsState.set(await this.port.settings());
    } catch {
      /* the limits are shown from the queue; the settings form simply stays empty */
    }
  }

  /** Saves the daily limits; null on success, otherwise a fixed sentence. */
  async saveSettings(update: { readonly newPerDay: number; readonly reviewsPerDay: number }): Promise<string | null> {
    try {
      this.settingsState.set(await this.port.updateSettings(update));
      return null;
    } catch (error) {
      return mapReviewError(error).message;
    }
  }

  // ---- A session ----

  /** Reads the queue of a deck and starts the session. `keepCounts` continues the counts of the session on screen ("Check for more"). */
  async start(deckId: string, keepCounts = false): Promise<void> {
    const session = ++this.session;
    this.statusState.set('loading');
    this.errorState.set(null);
    this.deckIdState.set(deckId);
    this.noticeState.set(null);
    if (!keepCounts) this.countsState.set(NO_RATINGS);
    this.lastState.set(null);
    this.answerShownState.set(false);
    // Ratings still being written settle first, so the queue read already counts them.
    await Promise.allSettled([...this.pending]);
    if (session !== this.session) return;
    try {
      const queue = await this.port.queue(deckId, QUEUE_LIMIT);
      if (session !== this.session) return;
      this.queueState.set(queue.queue);
      this.indexState.set(0);
      this.baseLimitsState.set(queue.limits);
      this.newDelta.set(0);
      this.reviewDelta.set(0);
      this.shownAt = this.env.now();
      this.statusState.set('ready');
    } catch (error) {
      if (session !== this.session) return;
      this.errorState.set(mapReviewError(error));
      this.statusState.set('error');
    }
  }

  /** Reads the queue again after the last card (a card in learning comes due again within the session). */
  studyMore(): Promise<void> {
    const deckId = this.deckIdState();
    return deckId === null ? Promise.resolve() : this.start(deckId, true);
  }

  retry(): Promise<void> {
    const deckId = this.deckIdState();
    return deckId === null ? this.loadDecks() : this.start(deckId, true);
  }

  /** Leaves the session (the page left). Writes already sent are not cancelled. */
  end(): void {
    this.session++;
    this.statusState.set('idle');
    this.queueState.set([]);
    this.indexState.set(0);
    this.deckIdState.set(null);
    this.answerShownState.set(false);
    this.lastState.set(null);
    this.noticeState.set(null);
    this.errorState.set(null);
    this.baseLimitsState.set(null);
    this.countsState.set(NO_RATINGS);
  }

  showAnswer(): void {
    if (this.current() !== null) this.answerShownState.set(true);
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  /** Rates the card showing (only with its answer showing) and moves on at once; the write follows. */
  rate(rating: Rating): void {
    const card = this.current();
    if (card === null || !this.answerShownState() || this.statusState() !== 'ready') return;
    const reviewId = this.env.newId();
    const now = this.env.now();
    const wasNew = isNewCard(card);
    const durationMs = ratingDurationMs(this.shownAt, now);
    this.indexState.update((index) => index + 1);
    this.answerShownState.set(false);
    this.shownAt = now;
    this.bump(rating, wasNew, 1);
    const settled = this.port.rate(card.itemId, card.ordinal, { id: reviewId, rating, at: new Date(now).toISOString(), durationMs }).then(
      () => true,
      () => {
        this.rateFailed(card, rating, wasNew, reviewId);
        return false;
      },
    );
    this.lastState.set({ card, rating, wasNew, reviewId, settled });
    this.pending.add(settled);
    void settled.finally(() => this.pending.delete(settled));
  }

  /** A rating the Hub refused or never answered: the card goes back to the end of the queue and the counts take it back out. */
  private rateFailed(card: SaveSphereQueueCard, rating: Rating, wasNew: boolean, reviewId: string): void {
    this.bump(rating, wasNew, -1);
    this.queueState.update((queue) => [...queue, card]);
    this.noticeState.set(SAVE_FAILED_NOTICE);
    if (this.lastState()?.reviewId === reviewId) this.lastState.set(null);
  }

  private bump(rating: Rating, wasNew: boolean, by: 1 | -1): void {
    this.countsState.update((counts) => ({ ...counts, [rating]: Math.max(0, counts[rating] + by) }));
    (wasNew ? this.newDelta : this.reviewDelta).update((delta) => delta + by);
  }

  /** Undoes the last rating: the Hub appends a compensating entry, and the card comes back as the next one, answer hidden. */
  async undo(): Promise<void> {
    const last = this.lastState();
    if (last === null || this.undoingState()) return;
    this.undoingState.set(true);
    const session = this.session;
    try {
      if (!(await last.settled)) return;
      await this.port.undoRate(last.card.itemId, last.card.ordinal, { id: this.env.newId(), at: new Date(this.env.now()).toISOString() });
      if (session !== this.session) return;
      this.bump(last.rating, last.wasNew, -1);
      // The rated card is the one just before the cursor: the cursor steps back onto it (no copy is inserted).
      const rated = this.queueState().slice(0, this.indexState()).lastIndexOf(last.card);
      if (rated >= 0) this.indexState.set(rated);
      else this.queueState.update((queue) => [...queue.slice(0, this.indexState()), last.card, ...queue.slice(this.indexState())]);
      this.answerShownState.set(false);
      this.shownAt = this.env.now();
      this.lastState.set(null);
    } catch (error) {
      this.noticeState.set(mapReviewError(error).message);
    } finally {
      this.undoingState.set(false);
    }
  }

  // ---- Make flashcards from a note, in two steps ----

  private readonly makeFlowState = signal<MakeFlow>(idleFlow());
  private readonly makeOutcomeState = signal<SaveSphereCardsMakeResponse | null>(null);
  readonly makeFlow = this.makeFlowState.asReadonly();
  readonly makeOutcome = this.makeOutcomeState.asReadonly();

  /** Step one: plans the cards and answers the plan. Changes and audits nothing. */
  async previewMake(noteId: string, deckId: string): Promise<void> {
    const started = beginPreview(this.makeFlowState(), { noteId, deckId });
    if (started === this.makeFlowState()) return;
    this.makeFlowState.set(started);
    this.makeOutcomeState.set(null);
    try {
      const preview = await this.port.previewMake({ noteId, deckId });
      this.makeFlowState.update((state) => previewArrived(state, preview, preview.confirmToken, this.env.now()));
    } catch (error) {
      this.makeFlowState.update((state) => previewFailed(state, mapReviewError(error).message));
    }
  }

  /** Step two: sends the SAME note and deck with the preview's single-use token. */
  async confirmMake(): Promise<void> {
    const begun = beginApply(this.makeFlowState(), this.env.now(), false);
    if (begun === null) return;
    this.makeFlowState.set(begun.state);
    try {
      const result = await this.port.confirmMake({ ...begun.plan.request, confirmToken: begun.plan.token });
      this.makeFlowState.update((state) => applyDone(state, result));
      this.makeOutcomeState.set(result);
    } catch (error) {
      this.makeFlowState.update((state) => applyFailed(state, mapReviewError(error).message));
    }
  }

  closeMake(): void {
    this.makeFlowState.update((flow) => closeFlow(flow));
    if (this.makeFlowState().phase === 'idle') this.makeOutcomeState.set(null);
  }

  // ---- Reset scheduling, in two steps ----

  private readonly resetFlowState = signal<ResetFlow>(idleFlow());
  private readonly resetOutcomeState = signal<ResetOutcome | null>(null);
  readonly resetFlow = this.resetFlowState.asReadonly();
  readonly resetOutcome = this.resetOutcomeState.asReadonly();

  async previewReset(deckId: string): Promise<void> {
    const started = beginPreview(this.resetFlowState(), { deckId });
    if (started === this.resetFlowState()) return;
    this.resetFlowState.set(started);
    this.resetOutcomeState.set(null);
    try {
      const preview = await this.port.previewReset({ deckId });
      this.resetFlowState.update((state) => previewArrived(state, preview, preview.confirmToken, this.env.now()));
    } catch (error) {
      this.resetFlowState.update((state) => previewFailed(state, mapReviewError(error).message));
    }
  }

  async confirmReset(): Promise<void> {
    const begun = beginApply(this.resetFlowState(), this.env.now(), false);
    if (begun === null) return;
    this.resetFlowState.set(begun.state);
    try {
      const result = await this.port.confirmReset({ deckId: begun.plan.request.deckId, confirmToken: begun.plan.token });
      this.resetFlowState.update((state) => applyDone(state, result));
      this.resetOutcomeState.set({ deckId: begun.plan.request.deckId, revisionId: result.revisionId, cards: result.cards, reviews: result.reviews, undone: null });
      void this.loadDecks();
    } catch (error) {
      this.resetFlowState.update((state) => applyFailed(state, mapReviewError(error).message));
    }
  }

  /** Undoes the last reset: the cancelled reviews come back. Null on success, otherwise a fixed sentence. */
  async undoReset(): Promise<string | null> {
    const outcome = this.resetOutcomeState();
    if (outcome === null || outcome.undone !== null) return null;
    try {
      const result = await this.port.undoReset({ revisionId: outcome.revisionId });
      this.resetOutcomeState.set({ ...outcome, undone: { cards: result.cards } });
      this.resetFlowState.set(idleFlow());
      void this.loadDecks();
      return null;
    } catch (error) {
      return mapReviewError(error).message;
    }
  }

  // ---- Export a deck (Milestone 1019) ----

  private readonly exportingState = signal<string | null>(null);
  private readonly exportMessageState = signal<{ readonly deckId: string; readonly ok: boolean; readonly text: string } | null>(null);
  /** The deck whose file is being made (one at a time). */
  readonly exporting = this.exportingState.asReadonly();
  readonly exportMessage = this.exportMessageState.asReadonly();

  /** Reads the deck as a file from the Hub and hands it to the browser. Null on success, otherwise a fixed sentence (also kept in `exportMessage`). */
  async exportDeck(deckId: string, format: SaveSphereDeckExportFormat): Promise<string | null> {
    if (this.exportingState() !== null) return null;
    this.exportingState.set(deckId);
    this.exportMessageState.set(null);
    try {
      if (this.port.saveDeck !== undefined) {
        const name = this.decks().find((deck) => deck.id === deckId)?.name ?? 'deck';
        if (!(await this.port.saveDeck({ format, deckId, name }))) return null;
      } else {
        const file = await this.port.exportDeck({ format, deckId });
        this.env.download(file.bytes, file.fileName, file.mediaType);
      }
      this.exportMessageState.set({ deckId, ok: true, text: deckExportDoneText(format, this.port.saveDeck === undefined ? undefined : 'It is saved where you chose.') });
      return null;
    } catch (error) {
      const text = mapReviewError(error).message;
      this.exportMessageState.set({ deckId, ok: false, text });
      return text;
    } finally {
      this.exportingState.set(null);
    }
  }

  closeReset(): void {
    this.resetFlowState.update((flow) => closeFlow(flow));
    if (this.resetFlowState().phase === 'idle') this.resetOutcomeState.set(null);
  }
}
