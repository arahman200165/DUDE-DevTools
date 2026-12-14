import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { RESET_EXPLAIN, flowView, resetResultText, resetRows, resetUndoneText } from '../review-model';
import { SaveSphereReviewStore } from '../review.store';

/**
 * "Reset scheduling" for a deck (32-SS5, Milestone 1018; PD-250; the Destructive-Action Contract): two steps. Preview asks the Hub how many cards and reviews a reset would cancel and changes NOTHING; only then
 * can Reset be pressed, and it sends the SAME deck with the preview's single-use token. Reset is disabled unless the preview is fresh (under 60 seconds, counted on this page, with the countdown shown) and there is
 * something to reset. Neither button is focused when the panel opens and there is no shortcut. The reset is one undoable revision (the review log keeps every review): the result offers Undo.
 */
@Component({
  selector: 'app-savesphere-reset-cards-panel',
  imports: [StatusGlyph],
  templateUrl: './savesphere-reset-cards-panel.html',
})
export class SaveSphereResetCardsPanel {
  protected readonly store = inject(SaveSphereReviewStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  readonly deckId = input.required<string>();
  readonly deckName = input('this deck');
  readonly closed = output<void>();

  protected readonly now = signal(this.store.clock());
  protected readonly flow = this.store.resetFlow;
  protected readonly view = computed(() => flowView(this.flow(), this.now()));
  protected readonly preview = computed(() => this.flow().preview);
  protected readonly rows = computed(() => (this.preview() === null ? [] : resetRows(this.preview()!)));
  protected readonly empty = computed(() => this.preview() !== null && this.preview()!.summary.reviews === 0);
  protected readonly working = computed(() => this.flow().phase === 'previewing' || this.flow().phase === 'applying');
  protected readonly explain = RESET_EXPLAIN;
  protected readonly outcome = computed(() => {
    const outcome = this.store.resetOutcome();
    return outcome !== null && outcome.deckId === this.deckId() ? outcome : null;
  });
  protected readonly resultText = computed(() => (this.outcome() === null || this.outcome()!.undone !== null ? '' : resetResultText(this.outcome()!)));
  protected readonly undoneText = computed(() => (this.outcome()?.undone ? resetUndoneText(this.outcome()!.undone!.cards) : ''));
  protected readonly undoError = signal<string | null>(null);

  constructor() {
    // A fresh panel never inherits another deck's preview.
    effect(() => {
      const id = this.deckId();
      untracked(() => {
        if (this.flow().request !== null && this.flow().request!.deckId !== id) this.store.closeReset();
      });
    });
    effect((onCleanup) => {
      if (this.flow().phase !== 'ready') return;
      const timer = setInterval(() => this.now.set(this.store.clock()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    // A preview that arrives moves focus to the heading (never to the Reset button).
    effect(() => {
      if (this.flow().phase === 'ready') untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  protected previewNow(): void {
    this.now.set(this.store.clock());
    this.undoError.set(null);
    void this.store.previewReset(this.deckId());
  }

  protected confirm(): void {
    this.now.set(this.store.clock());
    void this.store.confirmReset();
  }

  protected async undo(): Promise<void> {
    this.undoError.set(await this.store.undoReset());
  }

  protected close(): void {
    this.store.closeReset();
    this.closed.emit();
  }
}
