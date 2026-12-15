import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BELL_LIST_MAX, bellAnnouncement, bellBadge, bellLabel } from '../../home-panels/home-structure-model';
import { watchWhileVisible } from '../../home-panels/home-refresh';
import { SaveSphereRemindersStore } from '../reminders.store';
import { SaveSphereReminderRow } from '../savesphere-reminder-row/savesphere-reminder-row';

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The reminders bell (32-SS5, Milestone 1023; PD-260): the top bar's in-app channel for LOCAL reminders, beside the Hub notifications bell. It is a lazy chunk (the top bar mounts it inside `@defer` and only where SaveSphere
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
          @if (count() > 0) {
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
              @if (store.overviewState() === 'error' && count() === 0) {
                <div class="px-3 py-3" role="alert" data-testid="reminders-error">
                  <p class="text-error">{{ store.overviewFailure()?.message }}</p>
                  <button type="button" class="mt-1 rounded px-1.5 py-0.5 text-ui-xs text-accent hover:bg-panel-elevated" (click)="store.loadOverview()">Try again</button>
                </div>
              } @else if (store.overviewState() !== 'loaded' && count() === 0) {
                <p class="px-3 py-3 text-text-muted" data-testid="reminders-loading">Loading reminders...</p>
              } @else if (count() === 0) {
                <p class="px-3 py-3 text-text-muted" data-testid="reminders-empty">Nothing is due. Reminders that come due show here.</p>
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

  /** The reminders due now, quiet hours applied (the store's `dueNow`), and how many of them the list shows. */
  protected readonly count = computed(() => this.store.dueNow().length);
  protected readonly rows = computed(() => this.store.dueNow().slice(0, BELL_LIST_MAX));
  protected readonly hidden = computed(() => this.count() - this.rows().length);
  protected readonly badge = computed(() => bellBadge(this.count()));
  protected readonly label = computed(() => bellLabel(this.count()));
  /** Said when the count goes up (a reminder came due), never when it goes down, and always a count. */
  protected readonly announcement = signal('');

  constructor() {
    if (!this.store.available) return;
    void this.store.loadOverview();
    inject(DestroyRef).onDestroy(watchWhileVisible(() => void this.store.loadOverview()));
    let previous = 0;
    effect(() => {
      const count = this.count();
      untracked(() => {
        if (count > previous) this.announcement.set(bellAnnouncement(count));
        else if (count === 0) this.announcement.set('');
        previous = count;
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
