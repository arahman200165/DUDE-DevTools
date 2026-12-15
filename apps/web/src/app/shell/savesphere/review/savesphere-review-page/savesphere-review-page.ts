import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import {
  DECK_EXPORT_FORMATS, DECK_EXPORT_NOTE, answerAnnouncement, cardView, deckCountsText, doneText, limitsText, questionAnnouncement, reviewKeyAction, totalRated, type CardRun, type ReviewAction,
} from '../review-model';
import { SaveSphereReviewStore } from '../review.store';
import { REVIEW_MANAGE_NEEDS_HUB, REVIEW_NEEDS_HUB } from '../review.port';
import { SaveSphereResetCardsPanel } from '../savesphere-reset-cards-panel/savesphere-reset-cards-panel';

/**
 * `/savesphere/review[/:deckId]` (32-SS5, Milestone 1018; PD-250): the review session. Without a deck it lists the decks (their new, learning and due counts, the daily limits and their settings, and "Reset
 * scheduling" per deck); with one it shows today's queue one card at a time: the question, "Show answer" (Space or Enter), the four ratings with the interval each gives (keys 1 to 4), `U` or Ctrl+Z to undo the
 * last rating, Esc to leave, a progress counter, and a done screen with the counts. The card text is read as text runs (never HTML). An `aria-live` region announces each card and its answer; focus moves to the
 * card when it changes. Nothing animates, so reduced motion needs no special case. Lazy, and Hub web only: where the Hub is unreachable a sentence says so (offline review on the desktop and Android is Milestone 1021).
 */
@Component({
  selector: 'app-savesphere-review-page',
  imports: [RouterLink, NgTemplateOutlet, StatusGlyph, SaveSphereNotice, SaveSphereResetCardsPanel],
  templateUrl: './savesphere-review-page.html',
  host: { '(document:keydown)': 'onKey($event)' },
})
export class SaveSphereReviewPage {
  protected readonly store = inject(SaveSphereReviewStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly card = viewChild<ElementRef<HTMLElement>>('cardRegion');

  protected readonly deckId = toSignal(this.route.paramMap.pipe(map((params) => params.get('deckId'))), { initialValue: this.route.snapshot?.paramMap.get('deckId') ?? null });
  protected readonly needsHub = REVIEW_NEEDS_HUB;
  protected readonly manageNeedsHub = REVIEW_MANAGE_NEEDS_HUB;
  protected readonly clozeExample = '{{c1::cloze}}';
  protected readonly view = computed(() => {
    const current = this.store.current();
    return current === null ? null : cardView(current);
  });
  protected readonly deckName = computed(() => this.store.decks().find((deck) => deck.id === this.deckId())?.name ?? null);
  protected readonly limits = computed(() => {
    const limits = this.store.limits();
    return limits === null ? null : limitsText(limits);
  });
  protected readonly summary = computed(() => doneText(this.store.counts()));
  protected readonly reviewed = computed(() => totalRated(this.store.counts()));
  /** What the live region says: the card and its question, then its answer, then the end. */
  protected readonly announcement = computed(() => {
    const view = this.view();
    if (this.store.status() !== 'ready') return '';
    if (view === null) return `Review finished. ${this.summary()}`;
    return this.store.answerShown() ? answerAnnouncement(view) : questionAnnouncement(this.store.position(), this.store.total(), view);
  });
  protected readonly deckRows = computed(() => this.store.decks().map((deck) => ({ deck, counts: deckCountsText(deck) })));
  protected readonly resetFor = signal<string | null>(null);
  protected readonly exportFor = signal<string | null>(null);
  protected readonly exportFormats = DECK_EXPORT_FORMATS;
  protected readonly exportNote = DECK_EXPORT_NOTE;
  protected readonly newDraft = signal('');
  protected readonly reviewsDraft = signal('');
  protected readonly settingsMessage = signal<{ readonly ok: boolean; readonly text: string } | null>(null);

  constructor() {
    effect(() => {
      const id = this.deckId();
      untracked(() => {
        if (!this.store.available) return;
        if (id === null) {
          this.store.end();
          void this.store.loadDecks();
          void this.store.loadSettings();
        } else {
          void this.store.start(id);
          if (this.store.decks().length === 0) void this.store.loadDecks();
        }
      });
    });
    effect(() => {
      const settings = this.store.settings();
      if (settings !== null) untracked(() => {
        this.newDraft.set(String(settings.newPerDay));
        this.reviewsDraft.set(String(settings.reviewsPerDay));
      });
    });
    // Focus follows the card: a new card, or its answer, moves focus to the card region so the keys and a screen reader stay with it.
    effect(() => {
      this.store.current();
      this.store.answerShown();
      untracked(() => afterNextRender(() => this.card()?.nativeElement.focus(), { injector: this.injector }));
    });
    inject(DestroyRef).onDestroy(() => this.store.end());
  }

  protected runClass(run: CardRun): string {
    return [run.bold ? 'font-semibold' : '', run.italic ? 'italic' : '', run.code ? 'font-mono rounded-sm bg-panel-elevated px-0.5 whitespace-pre-wrap' : ''].filter(Boolean).join(' ');
  }

  protected onKey(event: KeyboardEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const input = { key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, repeat: event.repeat, targetTag: target?.tagName, targetEditable: target?.isContentEditable === true };
    if (this.deckId() === null) {
      if (reviewKeyAction(input, { hasCard: false, answerShown: false, canUndo: false })?.kind === 'leave') {
        event.preventDefault();
        void this.router.navigate(['/savesphere']);
      }
      return;
    }
    const action = reviewKeyAction(input, { hasCard: this.store.current() !== null, answerShown: this.store.answerShown(), canUndo: this.store.canUndo() });
    if (action === null) return;
    event.preventDefault();
    this.run(action);
  }

  protected run(action: ReviewAction): void {
    switch (action.kind) {
      case 'show': this.store.showAnswer(); break;
      case 'rate': this.store.rate(action.rating); break;
      case 'undo': void this.store.undo(); break;
      case 'leave': void this.router.navigate(['/savesphere/review']); break;
    }
  }

  protected toggleExport(deckId: string): void {
    this.exportFor.set(this.exportFor() === deckId ? null : deckId);
  }

  protected toggleReset(deckId: string): void {
    this.resetFor.set(this.resetFor() === deckId ? null : deckId);
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected async saveSettings(): Promise<void> {
    const newPerDay = Number(this.newDraft());
    const reviewsPerDay = Number(this.reviewsDraft());
    if (!Number.isInteger(newPerDay) || newPerDay < 0 || newPerDay > 1000 || !Number.isInteger(reviewsPerDay) || reviewsPerDay < 0 || reviewsPerDay > 9999) {
      this.settingsMessage.set({ ok: false, text: 'New cards per day is 0 to 1,000 and reviews per day is 0 to 9,999, both whole numbers.' });
      return;
    }
    const problem = await this.store.saveSettings({ newPerDay, reviewsPerDay });
    this.settingsMessage.set(problem === null ? { ok: true, text: 'Saved. The new limits apply the next time a queue is read.' } : { ok: false, text: problem });
  }
}
