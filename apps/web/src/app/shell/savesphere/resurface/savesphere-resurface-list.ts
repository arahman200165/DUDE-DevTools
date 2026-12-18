import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SaveSphereResurfaceStore } from './resurface.store';
import { type ResurfaceListView, type ResurfaceRow, type SnoozeChoice } from './resurface-view';

const BTN = 'dude-chip dude-chip-off';
const LINK = 'text-ui-xs text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent';

/**
 * The resurfaced items grouped by rule, each with the reason, Open, Dismiss, Snooze (a day, a week or a date) and Never, and an Undo for the last choice. Shared by the Home panel and the Review list; it renders what
 * `view` holds and calls the store. A title is data in its own element; the reason is a fixed sentence from the engine.
 */
@Component({
  selector: 'app-savesphere-resurface-list',
  imports: [RouterLink],
  template: `
    <div role="status" aria-live="polite" class="min-h-4 text-ui" data-testid="savesphere-resurface-notice">
      @if (store.notice(); as notice) {
        <p class="flex items-start gap-1.5" [class]="notice.kind === 'error' ? 'text-error' : 'text-text'">
          <span>{{ notice.text }}</span>
          @if (notice.undoItemId !== null) {
            <button type="button" [class]="'ml-auto ' + btn" data-testid="savesphere-resurface-undo" (click)="store.undo()">Undo</button>
          }
          <button type="button" [class]="(notice.undoItemId === null ? 'ml-auto ' : '') + btn" (click)="store.dismissNotice()">Close</button>
        </p>
      }
    </div>
    @for (group of view().groups; track group.rule) {
      <section [attr.aria-label]="group.title" [attr.data-testid]="'savesphere-resurface-group-' + group.rule">
        <h3 class="pt-1.5 text-ui-sm font-semibold uppercase tracking-wider text-text-muted">{{ group.title }}</h3>
        <ul class="divide-y divide-border">
          @for (row of group.rows; track row.itemId) {
            <li class="flex flex-col gap-1 py-1.5" [attr.data-testid]="'savesphere-resurface-row-' + row.itemId">
              <div class="flex min-w-0 items-baseline gap-2">
                <a [routerLink]="['/savesphere', row.itemId]" class="min-w-0 flex-1 truncate text-ui text-text hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">{{ row.title || 'Untitled' }}</a>
                <span class="shrink-0 text-ui-xs text-text-muted">{{ row.type }}</span>
              </div>
              <p class="text-ui-xs text-text-muted">{{ row.reason }}</p>
              <div class="flex flex-wrap items-center gap-1">
                <a [routerLink]="['/savesphere', row.itemId]" [class]="link">Open</a>
                <button type="button" [class]="btn" [disabled]="store.isBusy(row.itemId)" (click)="store.act(row.itemId, 'dismiss')">Dismiss</button>
                <button type="button" [class]="btn" [disabled]="store.isBusy(row.itemId)" [attr.aria-expanded]="snoozing() === row.itemId" (click)="toggleSnooze(row)">Snooze…</button>
                <button type="button" [class]="btn" [disabled]="store.isBusy(row.itemId)" (click)="store.act(row.itemId, 'never')">Never</button>
              </div>
              @if (snoozing() === row.itemId) {
                <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Snooze for">
                  <button type="button" [class]="btn" (click)="snooze(row, 'day')">1 day</button>
                  <button type="button" [class]="btn" (click)="snooze(row, 'week')">1 week</button>
                  <label class="flex items-center gap-1 text-ui-xs text-text-muted">Until
                    <input type="date" class="dude-input" [value]="customDate()" (input)="customDate.set($any($event.target).value)" />
                  </label>
                  <button type="button" [class]="btn" [disabled]="customDate() === ''" (click)="snooze(row, 'custom')">Snooze</button>
                </div>
              }
            </li>
          }
        </ul>
      </section>
    }
    @if (view().hiddenCount > 0) {
      <p class="pt-1 text-ui-xs text-text-muted" data-testid="savesphere-resurface-more">
        {{ view().hiddenCount }} more.
        @if (showAll()) { <button type="button" [class]="btn" (click)="store.showAllReview()">Show all</button> }
      </p>
    }
    @if (view().cutText !== '') {
      <p class="pt-1 text-ui-xs text-text-muted" data-testid="savesphere-resurface-cut">{{ view().cutText }}</p>
    }
    @if (view().rerankText; as rerank) {
      <p class="pt-1 text-ui-xs text-text-muted">{{ rerank }}</p>
    }
  `,
})
export class SaveSphereResurfaceList {
  protected readonly store = inject(SaveSphereResurfaceStore);
  readonly view = input.required<ResurfaceListView>();
  /** Whether a "Show all" button follows "N more" (the Review list; the Home panel links to it instead). */
  readonly showAll = input(false);
  protected readonly btn = BTN;
  protected readonly link = LINK;
  protected readonly snoozing = signal<string | null>(null);
  protected readonly customDate = signal('');
  protected readonly hasRows = computed(() => this.view().groups.length > 0);

  protected toggleSnooze(row: ResurfaceRow): void {
    this.snoozing.update((current) => (current === row.itemId ? null : row.itemId));
    this.customDate.set('');
  }

  protected async snooze(row: ResurfaceRow, choice: SnoozeChoice): Promise<void> {
    const done = await this.store.act(row.itemId, 'snooze', { snooze: choice, ...(choice === 'custom' ? { customDate: this.customDate() } : {}) });
    if (done) this.snoozing.set(null);
  }
}
