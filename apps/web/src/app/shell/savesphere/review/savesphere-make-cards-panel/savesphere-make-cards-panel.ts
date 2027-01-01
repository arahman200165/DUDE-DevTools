import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { KIND_LABELS, deckNameProblem, flowView, makeResultText, makeRows, plainText, skipGroups } from '../review-model';
import { SaveSphereReviewStore } from '../review.store';

const NEW_DECK = '__new__';
let nextId = 0;

/**
 * "Make flashcards from this note" on the note's detail screen (32-SS5, Milestone 1018; PD-250): two steps, and nothing is written until the second. Pick a deck (an existing collection, or a new one that is
 * created, explicitly, by its own button), then Preview: the Hub plans the cards from the note's `Q:`/`A:` pairs and `{{c1::cloze}}` deletions and answers the plan (the cards with their two sides, the lines it skipped
 * with the reason), changing and auditing nothing. Only then can Make cards be pressed; it sends the SAME note and deck with the preview's single-use token, and is disabled once the preview is 60 seconds old (the
 * countdown is shown). Nothing is focused when the panel opens and no shortcut makes cards. The result says how many were made and skipped and offers "Review now". The AI is not involved. Rendered inside an
 * `@defer` of the detail screen: none of it is in the initial bundle. Hub web and (Milestone 1102) a desktop with the owner bridge.
 */
@Component({
  selector: 'app-savesphere-make-cards-panel',
  imports: [RouterLink, StatusGlyph],
  templateUrl: './savesphere-make-cards-panel.html',
})
export class SaveSphereMakeCardsPanel {
  protected readonly store = inject(SaveSphereReviewStore);
  private readonly library = inject(SaveSphereStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  readonly itemId = input.required<string>();
  /** False for a trashed item or while the Hub is unreachable. */
  readonly editable = input(true);
  /** A token that opens the panel when it is set or changes (Ctrl+K "Make flashcards from this note" puts one in the address). */
  readonly openToken = input<string | null>(null);

  protected readonly id = `savesphere-make-cards-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly choice = signal('');
  protected readonly newName = signal('');
  protected readonly createError = signal<string | null>(null);
  protected readonly creating = signal(false);
  protected readonly now = signal(this.store.clock());
  protected readonly newDeckValue = NEW_DECK;
  protected readonly clozeExample = '{{c1::cloze}}';

  protected readonly flow = this.store.makeFlow;
  protected readonly view = computed(() => flowView(this.flow(), this.now()));
  protected readonly preview = computed(() => this.flow().preview);
  protected readonly working = computed(() => this.flow().phase === 'previewing' || this.flow().phase === 'applying');
  protected readonly rows = computed(() => (this.preview() === null ? [] : makeRows(this.preview()!)));
  protected readonly skipped = computed(() => (this.preview() === null ? [] : skipGroups(this.preview()!.summary.skipped)));
  protected readonly cards = computed(() => (this.preview()?.cards ?? []).map((card) => ({ key: card.cardKey, kind: KIND_LABELS[card.kind], front: plainText(card.front, 160), back: plainText(card.back, 160) })));
  protected readonly empty = computed(() => this.preview() !== null && this.preview()!.summary.cards === 0);
  protected readonly outcome = computed(() => this.store.makeOutcome());
  protected readonly resultText = computed(() => (this.outcome() === null ? '' : makeResultText(this.outcome()!)));
  protected readonly deckId = computed(() => (this.choice() === NEW_DECK ? '' : this.choice()));
  protected readonly options = computed(() => {
    const decks = new Set(this.store.decks().map((deck) => deck.id));
    return this.library.collections().map((collection) => ({ id: collection.id, label: decks.has(collection.id) ? `${collection.path} (deck)` : collection.path }));
  });
  protected readonly confirmLabel = computed(() => (this.flow().phase === 'applying' ? 'Making…' : `Make ${this.preview()?.summary.cards ?? 0} card${this.preview()?.summary.cards === 1 ? '' : 's'}`));

  constructor() {
    effect(() => {
      if (this.openToken() !== null) untracked(() => this.show());
    });
    // A different note never inherits this note's preview.
    effect(() => {
      const id = this.itemId();
      untracked(() => {
        if (this.flow().request !== null && this.flow().request!.noteId !== id) this.store.closeMake();
      });
    });
    effect((onCleanup) => {
      if (this.flow().phase !== 'ready') return;
      const timer = setInterval(() => this.now.set(this.store.clock()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    // A preview that arrives moves focus to the heading (never to the Make button).
    effect(() => {
      if (this.flow().phase === 'ready') untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  protected show(): void {
    this.open.set(true);
    if (this.store.decksStatus() === 'idle') void this.store.loadDecks();
  }

  protected toggle(): void {
    if (this.open()) {
      this.store.closeMake();
      this.open.set(false);
    } else this.show();
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  /** Creates the new deck's collection now (an ordinary collection; no card is made) and selects it. */
  protected async createDeck(): Promise<void> {
    const problem = deckNameProblem(this.newName());
    if (problem !== null) {
      this.createError.set(problem);
      return;
    }
    const name = this.newName().trim();
    this.creating.set(true);
    this.createError.set(null);
    const failure = await this.library.createCollection(name, null);
    this.creating.set(false);
    if (failure !== null) {
      this.createError.set(failure);
      return;
    }
    const created = this.library.collections().find((collection) => collection.depth === 0 && collection.name === name);
    if (created === undefined) this.createError.set('The collection was created. Choose it from the list.');
    else {
      this.choice.set(created.id);
      this.newName.set('');
    }
  }

  protected previewNow(): void {
    if (this.deckId() === '') return;
    this.now.set(this.store.clock());
    void this.store.previewMake(this.itemId(), this.deckId());
  }

  protected async confirm(): Promise<void> {
    this.now.set(this.store.clock());
    await this.store.confirmMake();
    if (this.store.makeFlow().phase === 'done') void this.store.loadDecks();
  }

  protected close(): void {
    this.store.closeMake();
    this.open.set(false);
  }
}
