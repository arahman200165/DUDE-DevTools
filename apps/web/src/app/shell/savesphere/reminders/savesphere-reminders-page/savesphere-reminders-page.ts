import { Component, DestroyRef, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { FIRED_TWICE_NOTE } from '../reminders-model';
import { SaveSphereRemindersStore } from '../reminders.store';
import { SaveSphereReminderRow } from '../savesphere-reminder-row/savesphere-reminder-row';
import { SaveSphereReminderZonePrompt } from '../savesphere-reminder-zone-prompt/savesphere-reminder-zone-prompt';

/**
 * `/savesphere/reminders` (32-SS5, Milestone 1016; PD-248): the reminders of every item in two lists, "Due now" (pending reminders whose time has come and snoozed ones whose snooze ended, outside quiet hours)
 * and "Coming up" (the next seven days), each with its item's title as a link, Snooze and Dismiss, and Delete for your own. The page is read again when it regains focus. The route is lazy and exists only on Hub
 * web. The bell that reads the same lists is `savesphere-reminders-bell` (Milestone 1023).
 */
@Component({
  selector: 'app-savesphere-reminders-page',
  imports: [RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereReminderRow, SaveSphereReminderZonePrompt],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="savesphere-reminders-title" data-testid="savesphere-reminders-page">
      <header class="border-b-2 border-border px-3 py-2">
        <a routerLink="/savesphere" class="text-ui-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">&larr; All items</a>
        <h1 id="savesphere-reminders-title" class="text-sm font-semibold tracking-wide text-text">Reminders</h1>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="flex flex-col gap-1.5 px-3 pt-1.5">
          <app-savesphere-reminder-zone-prompt />
          <div role="status" aria-live="polite" class="min-h-4 text-ui" data-testid="savesphere-reminders-page-notice">
            @if (store.notice(); as notice) {
              <p class="flex items-start gap-1.5" [class]="notice.kind === 'error' ? 'text-error' : 'text-text'">
                <app-status-glyph class="mt-0.5" [kind]="notice.kind === 'error' ? 'error' : 'info'" /><span>{{ notice.text }}</span>
                <button type="button" class="dude-chip dude-chip-off ml-auto" (click)="store.dismissNotice()">Dismiss</button>
              </p>
            }
          </div>
        </div>

        @switch (store.overviewState()) {
          @case ('error') {
            <div class="p-3"><app-savesphere-notice [error]="store.overviewFailure()!" (retry)="store.loadOverview()" /></div>
          }
          @case ('loaded') {
            <h2 class="px-3 pt-1.5 text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Due now</h2>
            <ul aria-label="Reminders due now" data-testid="savesphere-reminders-due">
              @for (reminder of store.dueNow(); track reminder.id) {
                <li>
                  <app-savesphere-reminder-row
                    [reminder]="reminder"
                    [itemTitle]="reminder.title"
                    [now]="store.now()"
                    [timeZone]="store.browserZone"
                    [busy]="store.isBusy(reminder.id)"
                    (snoozed)="store.snooze(reminder, $event)"
                    (dismissed)="store.dismiss(reminder)"
                    (deleted)="store.remove(reminder)"
                  />
                </li>
              } @empty {
                <li class="px-3 py-2 text-ui text-text-muted" data-testid="savesphere-reminders-due-empty">Nothing is due right now.</li>
              }
            </ul>
            <h2 class="px-3 pt-3 text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Coming up</h2>
            <ul aria-label="Reminders coming up in the next seven days" data-testid="savesphere-reminders-upcoming">
              @for (reminder of store.comingUp(); track reminder.id) {
                <li>
                  <app-savesphere-reminder-row
                    [reminder]="reminder"
                    [itemTitle]="reminder.title"
                    [now]="store.now()"
                    [timeZone]="store.browserZone"
                    [busy]="store.isBusy(reminder.id)"
                    (snoozed)="store.snooze(reminder, $event)"
                    (dismissed)="store.dismiss(reminder)"
                    (deleted)="store.remove(reminder)"
                  />
                </li>
              } @empty {
                <li class="px-3 py-2 text-ui text-text-muted">Nothing in the next seven days.</li>
              }
            </ul>
          }
          @default {
            <p class="p-3 text-ui text-text-muted" role="status">Loading from your Hub…</p>
          }
        }
        <p class="px-3 py-2 text-ui-xs text-text-muted">{{ note }}</p>
      </div>
    </section>
  `,
})
export class SaveSphereRemindersPage {
  protected readonly store = inject(SaveSphereRemindersStore);
  protected readonly note = FIRED_TWICE_NOTE;

  constructor() {
    void this.store.loadOverview();
    const refresh = (): void => {
      if (document.visibilityState === 'visible') void this.store.loadOverview();
    };
    window.addEventListener('focus', refresh);
    const stopZone = this.store.watchZone();
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('focus', refresh);
      stopZone();
    });
  }
}
