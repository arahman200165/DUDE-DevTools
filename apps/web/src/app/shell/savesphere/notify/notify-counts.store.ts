import { Injectable, computed, inject, signal } from '@angular/core';
import type { NotifyAllCounts } from '@dude-devtools/savesphere';
import { SaveSphereHomeAgendaStore } from '../home-panels/home-agenda.store';
import { SaveSphereResurfaceStore } from '../resurface/resurface.store';
import { SAVESPHERE_REVIEW_PORT } from '../review/review.token';

/**
 * The counts the bell shows besides the due reminders (32-SS5, Milestone 1039; PD-260): tasks due today or overdue (the Agenda store's buckets), flashcards due now (the deck counts: learning plus due reviews, new cards
 * are not "due") and items to review (the Resurfaced list's linked, on-this-day and stale rules). Each is read through the stores and ports the Home panels use, a failed read keeps the last count, and nothing here holds
 * a title: only numbers leave this class. Provided in root but only ever injected by the lazy bell, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereNotifyCountsStore {
  private readonly agenda = inject(SaveSphereHomeAgendaStore);
  private readonly resurface = inject(SaveSphereResurfaceStore);
  private readonly review = inject(SAVESPHERE_REVIEW_PORT);

  private readonly cardsState = signal(0);

  readonly tasks = computed(() => this.agenda.view().overdueCount + this.agenda.view().todayCount);
  readonly cards = this.cardsState.asReadonly();
  readonly reviewItems = this.resurface.reviewCount;
  readonly counts = computed<Pick<NotifyAllCounts, 'task' | 'cards' | 'review'>>(() => ({ task: this.tasks(), cards: this.cards(), review: this.reviewItems() }));

  async load(): Promise<void> {
    const reads: Array<Promise<unknown>> = [this.agenda.load(), this.resurface.load('home')];
    if (this.review.available) reads.push(this.review.decks().then((response) => this.cardsState.set(response.decks.reduce((sum, deck) => sum + deck.learning + deck.due, 0)), () => undefined));
    await Promise.allSettled(reads);
  }
}
