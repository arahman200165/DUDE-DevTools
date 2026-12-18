import { Component, inject } from '@angular/core';
import { AskStore } from './ask.store';
import { THREAD_LIMITS_NOTE, deleteAllLabel } from './ask-view';

/**
 * The thread list of the Ask panel (32-SS5, Milestone 1036, PD-258): the owner's Copilot threads (Hub-only, newest activity first), open one, start a new one, delete one (an inline two-step: the first press asks, the
 * second deletes) or delete all (the same two-step, the button names the count). Threads hold the questions, the answers and the cited item IDs, never copies of passages, and are never synced or exported.
 */
@Component({
  selector: 'app-ask-threads-panel',
  template: `
    <nav class="flex flex-col gap-2" aria-label="Threads" data-testid="ask-threads">
      <div class="flex items-center gap-2">
        <h2 class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Threads</h2>
        <button type="button" class="dude-chip dude-chip-on ml-auto" (click)="store.newThread()" data-testid="ask-new-thread">New thread</button>
      </div>
      @if (store.rows().length === 0) {
        <p class="text-ui text-text-muted" data-testid="ask-threads-empty">{{ store.threadsLoaded() ? 'No threads yet. Ask a question to start one.' : 'Loading threads…' }}</p>
      }
      <ul class="flex flex-col gap-1">
        @for (row of store.rows(); track row.id) {
          <li class="flex flex-col gap-0.5 rounded-sm border border-border px-2 py-1" [class.bg-panel-elevated]="store.threadId() === row.id" data-testid="ask-thread-row">
            <button type="button" class="text-left text-ui text-text hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="store.openThread(row.id)" [attr.aria-current]="store.threadId() === row.id ? 'true' : null" data-testid="ask-thread-open">{{ row.title }}</button>
            <span class="text-ui-xs text-text-muted">{{ row.meta }}@if (row.full) { · full }</span>
            @if (store.confirmingDelete() === row.id) {
              <span class="flex flex-wrap items-center gap-1" role="group" aria-label="Confirm deleting this thread">
                <span class="text-ui-xs text-text">Delete this thread for good?</span>
                <button type="button" class="dude-chip dude-chip-on" (click)="store.deleteThread(row.id)" data-testid="ask-thread-delete-confirm">Delete thread</button>
                <button type="button" class="dude-chip dude-chip-off" (click)="store.cancelDelete()" data-testid="ask-thread-delete-cancel">Keep</button>
              </span>
            } @else {
              <button type="button" class="self-start text-ui-xs text-text-muted underline hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="store.deleteThread(row.id)" [attr.aria-label]="'Delete thread ' + row.title" data-testid="ask-thread-delete">Delete</button>
            }
          </li>
        }
      </ul>
      @if (store.rows().length > 0) {
        @if (store.confirmingDeleteAll()) {
          <div class="flex flex-col gap-1 rounded-sm border border-border p-2" role="group" aria-label="Confirm deleting every thread" data-testid="ask-delete-all-confirm">
            <p class="text-ui text-text">This removes every thread from your Hub. Your notes are not touched.</p>
            <div class="flex gap-1">
              <button type="button" class="dude-chip dude-chip-on" (click)="store.deleteAllThreads()" data-testid="ask-delete-all-go">{{ deleteAll(store.rows().length) }}</button>
              <button type="button" class="dude-chip dude-chip-off" (click)="store.cancelDelete()" data-testid="ask-delete-all-cancel">Keep them</button>
            </div>
          </div>
        } @else {
          <button type="button" class="self-start text-ui-xs text-text-muted underline hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="store.deleteAllThreads()" data-testid="ask-delete-all">{{ deleteAll(store.rows().length) }}…</button>
        }
      }
      <p class="text-ui-xs text-text-muted" data-testid="ask-limits-note">{{ limits }}</p>
    </nav>
  `,
})
export class AskThreadsPanel {
  protected readonly store = inject(AskStore);
  protected readonly limits = THREAD_LIMITS_NOTE;
  protected readonly deleteAll = deleteAllLabel;
}
