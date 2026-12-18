import { Component, DestroyRef, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DashboardPanel } from '../../../shared/components/dashboard-panel/dashboard-panel';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereRemindersStore } from '../reminders/reminders.store';
import { SaveSphereReminderRow } from '../reminders/savesphere-reminder-row/savesphere-reminder-row';
import { SaveSphereReviewStore } from '../review/review.store';
import { SaveSphereHomeAgendaStore } from './home-agenda.store';
import { watchWhileVisible } from './home-refresh';
import {
  AGENDA_PANEL_UNAVAILABLE, CARDS_PANEL_UNAVAILABLE, REMINDERS_PANEL_UNAVAILABLE, REMINDERS_PANEL_ROWS, agendaPanelView, cardsPanelView, remindersPanelView,
} from './home-structure-model';

const LINK = 'text-ui-xs text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent';

/**
 * The Agenda Home panel (32-SS5, Milestone 1023; PD-246): how many tasks are overdue and due today, the first five with a checkbox that completes them and the due as text, and a link to the Agenda. Lazy (`deferUntilVisible`),
 * so nothing is read before it mounts; it reads again when the window regains focus and every 60 seconds while visible. Reads through `SaveSphereHomeAgendaStore`, never the port.
 */
@Component({
  selector: 'app-savesphere-agenda-panel',
  imports: [DashboardPanel, RouterLink, StatusGlyph],
  template: `
    <app-dashboard-panel
      title="Agenda"
      [loading]="store.available && view().state === 'loading'"
      [empty]="!store.available || (view().state !== 'rows' && view().state !== 'loading')"
      [itemCount]="view().state === 'rows' ? view().overdueCount + view().todayCount : undefined"
    >
      @if (view().state === 'rows') {
        <p class="text-ui-xs text-text-muted" data-testid="savesphere-agenda-panel-count">{{ view().countLabel }}</p>
        <ul class="divide-y divide-border" aria-label="Overdue and due today">
          @for (row of view().rows; track row.id) {
            <li class="flex items-center gap-1.5 py-1" [attr.data-task-id]="row.id" [attr.aria-busy]="store.isBusy(row.id)">
              <input
                type="checkbox"
                class="size-4 shrink-0 accent-accent"
                [checked]="false"
                [disabled]="store.isBusy(row.id)"
                [attr.aria-label]="'Complete ' + row.title"
                (change)="store.complete(row)"
              />
              <a [routerLink]="['/savesphere', row.id]" class="min-w-0 flex-1 truncate text-ui text-text hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">{{ row.title }}</a>
              @if (row.overdue) {
                <span class="inline-flex shrink-0 items-center gap-1 rounded-sm border border-error px-1 text-ui-xs text-error" data-testid="savesphere-agenda-panel-overdue"><app-status-glyph kind="warning" />Overdue</span>
              }
              @if (row.dueText; as text) {
                <span class="shrink-0 text-ui-xs" [class]="row.overdue ? 'text-error' : 'text-text-muted'" data-testid="savesphere-agenda-panel-due">{{ text }}</span>
              }
            </li>
          }
        </ul>
        @if (view().hiddenCount > 0) {
          <p class="text-ui-xs text-text-muted">{{ view().hiddenCount }} more in the Agenda.</p>
        }
      }
      <div role="status" aria-live="polite" class="min-h-4 text-ui-xs text-text-muted" data-testid="savesphere-agenda-panel-notice">{{ store.notice() }}</div>
      <a routerLink="/savesphere/agenda" [class]="'mt-1 inline-block ' + link" data-testid="savesphere-agenda-panel-link">Open the Agenda</a>
      <ng-container panelEmpty>
        <p class="text-ui text-text-muted" [attr.role]="view().state === 'error' ? 'alert' : null" data-testid="savesphere-agenda-panel-message">{{ store.available ? view().message : unavailable }}</p>
        @if (store.available && view().state === 'error') {
          <button type="button" class="dude-chip dude-chip-off" (click)="store.load()">Retry</button>
        }
        @if (store.available && view().state === 'empty') {
          <a routerLink="/savesphere/agenda" [class]="link">Open the Agenda</a>
        }
      </ng-container>
    </app-dashboard-panel>
  `,
})
export class SaveSphereAgendaPanel {
  protected readonly store = inject(SaveSphereHomeAgendaStore);
  protected readonly view = this.store.view;
  protected readonly unavailable = AGENDA_PANEL_UNAVAILABLE;
  protected readonly link = LINK;

  constructor() {
    if (!this.store.available) return;
    void this.store.load();
    inject(DestroyRef).onDestroy(watchWhileVisible(() => void this.store.load()));
  }
}

/**
 * The Cards Home panel (32-SS5, Milestone 1023; PD-250): the decks with something to study today (the three biggest queues) with their new, learning and due counts and a Review button, and a link to all decks. A streak is
 * not shown: it needs the review log, and the panel reads only the deck counts. Reads through `SaveSphereReviewStore`; lazy, and read again on focus and every 60 seconds while visible.
 */
@Component({
  selector: 'app-savesphere-cards-panel',
  imports: [DashboardPanel, RouterLink],
  template: `
    <app-dashboard-panel
      title="Cards"
      [loading]="store.available && view().state === 'loading'"
      [empty]="!store.available || (view().state !== 'rows' && view().state !== 'loading')"
      [itemCount]="view().state === 'rows' ? view().queueTotal : undefined"
    >
      @if (view().state === 'rows') {
        <p class="text-ui-xs text-text-muted" data-testid="savesphere-cards-panel-count">{{ view().queueTotal }} {{ view().queueTotal === 1 ? 'card' : 'cards' }} to study today</p>
        <ul class="divide-y divide-border" aria-label="Decks to study today">
          @for (row of view().rows; track row.id) {
            <li class="flex items-center gap-2 py-1" [attr.data-deck-id]="row.id">
              <div class="min-w-0 flex-1">
                <p class="truncate text-ui text-text" data-testid="savesphere-cards-panel-name">{{ row.name }}</p>
                <p class="truncate text-ui-xs text-text-muted">{{ row.counts }}</p>
              </div>
              <a [routerLink]="['/savesphere/review', row.id]" class="dude-chip dude-chip-on shrink-0" data-testid="savesphere-cards-panel-review" [attr.aria-label]="'Review ' + row.name + ', ' + row.queue + ' cards today'">Review ({{ row.queue }})</a>
            </li>
          }
        </ul>
        @if (view().hiddenCount > 0) {
          <p class="text-ui-xs text-text-muted">{{ view().hiddenCount }} more {{ view().hiddenCount === 1 ? 'deck' : 'decks' }} to study.</p>
        }
        <a routerLink="/savesphere/review" [class]="'mt-1 inline-block ' + link">All decks</a>
      }
      <ng-container panelEmpty>
        <p class="text-ui text-text-muted" [attr.role]="view().state === 'error' ? 'alert' : null" data-testid="savesphere-cards-panel-message">{{ store.available ? view().message : unavailable }}</p>
        @if (store.available && view().state === 'error') {
          <button type="button" class="dude-chip dude-chip-off" (click)="store.loadDecks()">Retry</button>
        }
        @if (store.available && (view().state === 'caught-up' || view().state === 'empty')) {
          <a routerLink="/savesphere/review" [class]="link">All decks</a>
        }
      </ng-container>
    </app-dashboard-panel>
  `,
})
export class SaveSphereCardsPanel {
  protected readonly store = inject(SaveSphereReviewStore);
  protected readonly view = computed(() => cardsPanelView({ status: this.store.decksStatus(), decks: this.store.decks(), errorMessage: this.store.decksError()?.message ?? null }));
  protected readonly unavailable = CARDS_PANEL_UNAVAILABLE;
  protected readonly link = LINK;

  constructor() {
    if (!this.store.available) return;
    void this.store.loadDecks();
    inject(DestroyRef).onDestroy(watchWhileVisible(() => void this.store.loadDecks()));
  }
}

/**
 * The Reminders Home panel (32-SS5, Milestone 1023; PD-248, PD-259): the reminders that are due now (the portable `dueReminders`, so quiet hours and unexpired snoozes are applied) with Snooze and Dismiss, and how many
 * come up in the next seven days. The same lists the bell reads, through the same `SaveSphereRemindersStore`. The Resurfaced panel next to it (Milestone 1038) is `resurface/savesphere-resurfaced-panel.ts`. Lazy; read again on focus and every
 * 60 seconds while visible.
 */
@Component({
  selector: 'app-savesphere-home-reminders-panel',
  imports: [DashboardPanel, RouterLink, SaveSphereReminderRow],
  template: `
    <app-dashboard-panel
      title="Reminders"
      [loading]="store.available && view().state === 'loading'"
      [empty]="!store.available || (view().state !== 'rows' && view().state !== 'loading')"
      [itemCount]="view().state === 'rows' ? view().dueCount : undefined"
    >
      @if (view().state === 'rows') {
        <p class="text-ui-xs text-text-muted" data-testid="savesphere-reminders-panel-count">{{ view().countLabel }}</p>
        <ul aria-label="Reminders due now">
          @for (reminder of view().rows; track reminder.id) {
            <li>
              <app-savesphere-reminder-row
                [reminder]="reminder"
                [itemTitle]="reminder.title"
                [now]="store.now()"
                [timeZone]="store.browserZone"
                [busy]="store.isBusy(reminder.id)"
                [deletable]="false"
                (snoozed)="store.snooze(reminder, $event)"
                (dismissed)="store.dismiss(reminder)"
              />
            </li>
          } @empty {
            <li class="py-1 text-ui text-text-muted">Nothing is due right now.</li>
          }
        </ul>
        @if (view().hiddenCount > 0) {
          <p class="text-ui-xs text-text-muted">{{ view().hiddenCount }} more due now.</p>
        }
        <a routerLink="/savesphere/reminders" [class]="'mt-1 inline-block ' + link">All reminders</a>
      }
      <ng-container panelEmpty>
        <p class="text-ui text-text-muted" [attr.role]="view().state === 'error' ? 'alert' : null" data-testid="savesphere-reminders-panel-message">{{ store.available ? view().message : unavailable }}</p>
        @if (store.available && view().state === 'error') {
          <button type="button" class="dude-chip dude-chip-off" (click)="store.loadOverview()">Retry</button>
        }
      </ng-container>
    </app-dashboard-panel>
  `,
})
export class SaveSphereHomeRemindersPanel {
  protected readonly store = inject(SaveSphereRemindersStore);
  protected readonly view = computed(() =>
    remindersPanelView({ status: this.store.overviewState(), dueNow: this.store.dueNow(), comingUp: this.store.comingUp(), errorMessage: this.store.overviewFailure()?.message ?? null }, REMINDERS_PANEL_ROWS),
  );
  protected readonly unavailable = REMINDERS_PANEL_UNAVAILABLE;
  protected readonly link = LINK;

  constructor() {
    if (!this.store.available) return;
    void this.store.loadOverview();
    inject(DestroyRef).onDestroy(watchWhileVisible(() => void this.store.loadOverview()));
  }
}
