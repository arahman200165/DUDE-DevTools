import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BELL_LIST_MAX, bellBadge } from '../../home-panels/home-structure-model';
import { watchWhileVisible } from '../../home-panels/home-refresh';
import { NOTIFY_PAUSED_HINT, NOTIFY_PAUSED_TEXT, SETTINGS_PATH, bellModel } from '../../notify/notify-view';
import { SaveSphereNotifyCountsStore } from '../../notify/notify-counts.store';
import { SaveSphereNotifyStore } from '../../notify/notify.store';
import { SaveSphereRemindersStore } from '../reminders.store';
import { SaveSphereReminderRow } from '../savesphere-reminder-row/savesphere-reminder-row';

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The reminders bell (32-SS5, Milestone 1023; PD-260): the top bar's in-app channel for LOCAL reminders, beside the Hub notifications bell. From Milestone 1039 it is the in-app notification channel: it also counts tasks due,
 * flashcards due and items to review as CONTENT-FREE summary rows ("3 tasks are due today") that link to their lists, honours the owner's notification preferences (the pause and the in-app per-kind switches; quiet hours
 * never apply in-app) and shows "Notifications are paused" with a link to the settings when the pause is on. The snooze default comes from the preferences. It is a lazy chunk (the top bar mounts it inside `@defer` and only where SaveSphere
 * exists), reads through `SaveSphereRemindersStore` and so through the reminders port (the Hub list route on Hub web, the replica on a desktop), and renders nothing where that port is unavailable. The badge is the count of
 * reminders due now (the portable `dueReminders`: quiet hours and unexpired snoozes are applied), read when the bell mounts, when the window regains focus and on a 60-second tick while the page is visible. The dropdown lists
 * the due reminders with Snooze (10 minutes, 1 hour, tomorrow, or a picked time), Dismiss and a link to the item; it is a focus-managed dialog (it takes focus when opened, Tab stays inside, Escape or a click outside closes it
 * and Escape returns focus to the bell). Nothing here is sent to the operating system: an in-app list only (desktop toasts and Android alarms are later, content-free by PD-260). The count, never a title, is announced.
 */
@Component({
  selector: 'app-savesphere-reminders-bell',
  imports: [RouterLink, SaveSphereReminderRow],
  host: { '(document:click)': 'onDocumentClick($event)' },
  template: `
    @if (store.available) {
      <div class="relative" (keydown)="onKeydown($event)">
        <button
          #trigger
          type="button"
          class="relative inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-text-muted hover:bg-panel-elevated"
          data-testid="reminders-bell"
          aria-haspopup="dialog"
          [attr.aria-expanded]="open()"
          [attr.aria-controls]="open() ? panelId : null"
          [attr.aria-label]="label()"
          (click)="toggle()"
        >
          <svg class="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <circle cx="8" cy="9" r="5" />
            <path d="M8 6.5V9l1.75 1" />
            <path d="M3 3 5 1.5M13 3 11 1.5" />
          </svg>
          @if (total() > 0) {
            <span class="rounded bg-accent px-1 font-mono text-ui-xs text-on-accent" data-testid="reminders-badge" aria-hidden="true">{{ badge() }}</span>
          }
        </button>
        <div class="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="reminders-live">{{ announcement() }}</div>
        @if (open()) {
          <div
            #panel
            [id]="panelId"
            role="dialog"
            aria-label="Reminders due now"
            tabindex="-1"
            class="absolute right-0 top-full z-50 mt-1 w-96 max-w-screen rounded border border-border bg-panel text-ui text-text"
            data-testid="reminders-panel"
            (keydown)="onPanelKeydown($event)"
            (click)="onPanelClick($event)"
          >
            <div class="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
              <h2 class="text-ui font-semibold">Reminders</h2>
              <a routerLink="/savesphere/reminders" class="rounded px-1.5 py-0.5 text-ui-xs text-accent hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="reminders-all">All reminders</a>
            </div>
            <div class="max-h-96 overflow-auto">
              @if (model().paused) {
                <div class="px-3 py-3" data-testid="notify-paused">
                  <p class="font-semibold text-text">{{ pausedText }}</p>
                  <p class="text-ui-xs text-text-muted">{{ pausedHint }}</p>
                  <a [routerLink]="settingsPath" class="mt-1 inline-block rounded px-1.5 py-0.5 text-ui-xs text-accent hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="notify-paused-settings">Notification settings</a>
                </div>
              } @else {
                @if (model().summary.length > 0) {
                  <ul class="border-b border-border" data-testid="notify-summary" aria-label="Also due">
                    @for (row of model().summary; track row.kind) {
                      <li>
                        <a [routerLink]="row.path" class="flex items-center justify-between gap-2 px-3 py-2 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" [attr.data-summary]="row.kind">
                          <span>{{ row.text }}</span>
                          <span class="font-mono text-ui-xs text-text-muted" aria-hidden="true">{{ row.count }}</span>
                        </a>
                      </li>
                    }
                  </ul>
                }
                @if (!model().showReminders) {
                  @if (model().summary.length === 0) { <p class="px-3 py-3 text-text-muted" data-testid="reminders-empty">Nothing is due. Reminders that come due show here.</p> }
                } @else if (store.overviewState() === 'error' && count() === 0) {
                  <div class="px-3 py-3" role="alert" data-testid="reminders-error">
                    <p class="text-error">{{ store.overviewFailure()?.message }}</p>
                    <button type="button" class="mt-1 rounded px-1.5 py-0.5 text-ui-xs text-accent hover:bg-panel-elevated" (click)="store.loadOverview()">Try again</button>
                  </div>
                } @else if (store.overviewState() !== 'loaded' && count() === 0) {
                  <p class="px-3 py-3 text-text-muted" data-testid="reminders-loading">Loading reminders...</p>
                } @else if (count() === 0) {
                  @if (model().summary.length === 0) { <p class="px-3 py-3 text-text-muted" data-testid="reminders-empty">Nothing is due. Reminders that come due show here.</p> }
                } @else {
                  <ul data-testid="reminders-list" aria-label="Reminders due now">
                    @for (reminder of rows(); track reminder.id) {
                      <li>
                        <app-savesphere-reminder-row
                          [reminder]="reminder"
                          [itemTitle]="reminder.title"
                          [now]="store.now()"
                          [timeZone]="store.browserZone"
                          [busy]="store.isBusy(reminder.id)"
                          [deletable]="false"
                          [defaultSnoozeMinutes]="notify.prefs().snoozeDefaultMinutes"
                          (snoozed)="store.snooze(reminder, $event)"
                          (dismissed)="store.dismiss(reminder)"
                        />
                      </li>
                    }
                  </ul>
                  @if (hidden() > 0) {
                    <p class="px-3 py-2 text-ui-xs text-text-muted">{{ hidden() }} more on the Reminders page.</p>
                  }
                }
              }
              @if (store.notice(); as notice) {
                <p class="px-3 py-2 text-ui-xs" [class]="notice.kind === 'error' ? 'text-error' : 'text-text-muted'" role="status" data-testid="reminders-notice">{{ notice.text }}</p>
              }
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class SaveSphereRemindersBell {
  protected readonly store = inject(SaveSphereRemindersStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly open = signal(false);
  protected readonly panelId = 'reminders-panel';
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  protected readonly notify = inject(SaveSphereNotifyStore);
  private readonly extra = inject(SaveSphereNotifyCountsStore);
  protected readonly settingsPath = SETTINGS_PATH;
  protected readonly pausedText = NOTIFY_PAUSED_TEXT;
  protected readonly pausedHint = NOTIFY_PAUSED_HINT;

  /** The reminders due now, quiet hours applied (the store's `dueNow`), and how many of them the list shows. */
  private readonly dueReminders = computed(() => this.store.dueNow().length);
  /** What the bell holds: the counts the stores read, passed through the owner's preferences (the pause and the in-app kind switches; quiet hours never apply in-app). */
  protected readonly model = computed(() => bellModel(this.notify.prefs(), { reminder: this.dueReminders(), ...this.extra.counts() }, this.store.now(), this.notify.timeZone));
  protected readonly total = computed(() => this.model().total);
  protected readonly count = computed(() => this.model().reminderCount);
  protected readonly rows = computed(() => (this.model().showReminders ? this.store.dueNow().slice(0, BELL_LIST_MAX) : []));
  protected readonly hidden = computed(() => this.count() - this.rows().length);
  protected readonly badge = computed(() => bellBadge(this.total()));
  protected readonly label = computed(() => this.model().label);
  /** Said when the total goes up (something came due), never when it goes down, and always a count sentence. */
  protected readonly announcement = signal('');

  constructor() {
    if (!this.store.available) return;
    void this.store.loadOverview();
    void this.notify.load();
    void this.extra.load();
    inject(DestroyRef).onDestroy(watchWhileVisible(() => { void this.store.loadOverview(); void this.extra.load(); }));
    let previous = 0;
    effect(() => {
      const total = this.total();
      const text = this.model().announcement;
      untracked(() => {
        if (total > previous) this.announcement.set(text);
        else if (total === 0) this.announcement.set('');
        previous = total;
      });
    });
  }

  protected toggle(): void {
    if (this.open()) this.close(false);
    else {
      this.open.set(true);
      void this.store.loadOverview();
      afterNextRender(() => this.panel()?.nativeElement.focus(), { injector: this.injector });
    }
  }

  /** Closes the panel; `restoreFocus` returns focus to the bell (Escape), a click elsewhere keeps the focus where the user put it. */
  protected close(restoreFocus: boolean): void {
    if (!this.open()) return;
    this.open.set(false);
    if (restoreFocus) this.trigger()?.nativeElement.focus();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.open()) {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
    }
  }

  /** Following a link (an item, or all reminders) leaves the list: close it. */
  protected onPanelClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('a[href]') !== null) this.close(false);
  }

  /** Keeps Tab inside the open panel. */
  protected onPanelKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const panel = this.panel()?.nativeElement;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  protected onDocumentClick(event: MouseEvent): void {
    if (this.open() && !this.host.nativeElement.contains(event.target as Node)) this.close(false);
  }
}
