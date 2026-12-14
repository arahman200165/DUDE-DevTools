import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereReminder, SaveSphereReminderSettings, SaveSphereReminderSettingsUpdate } from '@dude-devtools/contracts/hub';
import { dueReminders } from '@dude-devtools/savesphere';
import { PersistenceService } from '../../../core/persistence/persistence.service';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { mapRemindersError } from './reminders-errors';
import { detectZoneChange, toPortableReminder, toReminderView, zoneDiffers, type ReminderView } from './reminders-model';
import { SAVESPHERE_REMINDERS_PORT } from './reminders.token';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';
export interface Notice { readonly kind: 'info' | 'error'; readonly text: string }
/** A reminder of the overview, with the title of its item (data, shown in its own element). */
export interface OverviewReminder extends ReminderView { readonly title: string }

/** How far ahead the overview looks: due now, then what comes in the next seven days. */
export const OVERVIEW_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * Reminders (32-SS5, Milestone 1016; PD-248): the reminders of the open item, the overview ("due now" and "coming up", with item titles), custom reminders, snooze, dismiss and delete, the owner's reminder
 * settings, and the time-zone check. Reads and writes only through the reminders port (Hub web); every refusal is a fixed sentence. A reminder's instant is absolute UTC; the owner's browser zone decides how
 * one is shown and how a typed local time becomes an instant. When the browser zone differs from the zone stored on the Hub, the store offers rescheduling (`reschedule`), and while a lazy screen is open
 * `watchZone()` notices a change of the browser's zone on window focus and reschedules ONCE per change, remembering the last zone seen in a per-browser setting. Provided in root but only ever injected by lazy
 * components, so it is not in the initial bundle: nothing is read at start-up.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereRemindersStore {
  private readonly port = inject(SAVESPHERE_REMINDERS_PORT);
  private readonly env = inject(TASKS_ENVIRONMENT);
  private readonly lastZone = inject(PersistenceService).signal<string>('__device__', 'saveSphereReminderZone', 'local', '', { writeDefault: false });

  readonly available = this.port.available;
  /** The zone this browser reports: where the owner's clock is. */
  readonly browserZone = this.env.timeZone;

  private readonly itemIdState = signal<string | null>(null);
  private readonly itemStatus = signal<LoadStatus>('idle');
  private readonly itemError = signal<SaveSphereError | null>(null);
  private readonly itemRows = signal<readonly SaveSphereReminder[]>([]);
  private readonly overviewStatus = signal<LoadStatus>('idle');
  private readonly overviewError = signal<SaveSphereError | null>(null);
  private readonly overviewRows = signal<readonly SaveSphereReminder[]>([]);
  private readonly titlesState = signal<ReadonlyMap<string, string>>(new Map());
  private readonly settingsState = signal<SaveSphereReminderSettings | null>(null);
  private readonly settingsStatusState = signal<LoadStatus>('idle');
  private readonly noticeState = signal<Notice | null>(null);
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly nowState = signal(this.env.now().toISOString());
  private rescheduling = false;
  private itemRequest = 0;
  private overviewRequest = 0;

  readonly now = this.nowState.asReadonly();
  readonly itemId = this.itemIdState.asReadonly();
  readonly status = this.itemStatus.asReadonly();
  readonly error = this.itemError.asReadonly();
  readonly overviewState = this.overviewStatus.asReadonly();
  readonly overviewFailure = this.overviewError.asReadonly();
  readonly settings = this.settingsState.asReadonly();
  readonly settingsStatus = this.settingsStatusState.asReadonly();
  readonly notice = this.noticeState.asReadonly();

  /** The reminders of the open item, soonest first. */
  readonly forItem = computed<readonly ReminderView[]>(() => this.itemRows().map((row) => toReminderView(row, this.nowState(), this.browserZone)));
  readonly ownerZone = computed(() => this.settingsState()?.ownerTimeZone ?? null);
  /** Offer rescheduling: the browser's zone is not the zone the Hub reads local-time reminders in. */
  readonly zoneMismatch = computed(() => zoneDiffers(this.browserZone, this.ownerZone()));

  private readonly overviewRowsView = computed<readonly OverviewReminder[]>(() =>
    this.overviewRows().map((row) => ({ ...toReminderView(row, this.nowState(), this.browserZone), title: this.titlesState().get(row.itemId) ?? '' })));
  /** Pending reminders whose time has come and snoozed ones whose snooze ended, outside quiet hours (the portable `dueReminders`). */
  readonly dueNow = computed<readonly OverviewReminder[]>(() => {
    const quiet = this.settingsState()?.quietHours ?? undefined;
    const ids = new Set(dueReminders(this.overviewRows().map(toPortableReminder), this.nowState(), quiet).map((r) => r.id));
    return this.overviewRowsView().filter((row) => ids.has(row.id));
  });
  readonly comingUp = computed<readonly OverviewReminder[]>(() => {
    const due = new Set(this.dueNow().map((row) => row.id));
    return this.overviewRowsView().filter((row) => row.active && !due.has(row.id));
  });

  isBusy(id: string): boolean {
    return this.busyState().has(id);
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  private fail(error: unknown): string {
    const message = mapRemindersError(error).message;
    this.noticeState.set({ kind: 'error', text: message });
    return message;
  }

  private tick(): string {
    const now = this.env.now().toISOString();
    this.nowState.set(now);
    return now;
  }

  private setBusy(id: string, on: boolean): void {
    this.busyState.update((set) => {
      const next = new Set(set);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // ---- Reading --------------------------------------------------------------------------------------------------------------------------------------

  /** Reads the reminders of an item (the previous rows stay on screen until the new ones arrive). */
  async open(itemId: string): Promise<void> {
    if (!this.port.available) return;
    if (this.itemIdState() !== itemId) this.itemRows.set([]);
    this.itemIdState.set(itemId);
    const request = ++this.itemRequest;
    this.tick();
    if (this.itemRows().length === 0) this.itemStatus.set('loading');
    try {
      const rows = await this.port.forItem(itemId);
      if (request !== this.itemRequest) return;
      this.itemRows.set(rows);
      this.itemError.set(null);
      this.itemStatus.set('loaded');
    } catch (error) {
      if (request !== this.itemRequest) return;
      this.itemError.set(mapRemindersError(error));
      this.itemStatus.set('error');
    }
  }

  /** Reads the overview: every reminder up to a week ahead with the titles of its items, and the settings (for quiet hours and the owner's zone). */
  async loadOverview(): Promise<void> {
    if (!this.port.available) return;
    const request = ++this.overviewRequest;
    const now = this.tick();
    if (this.overviewStatus() !== 'loaded') this.overviewStatus.set('loading');
    try {
      const [rows] = await Promise.all([this.port.upTo(new Date(Date.parse(now) + OVERVIEW_DAYS * DAY_MS).toISOString()), this.loadSettings()]);
      const active = rows.filter((row) => row.state === 'pending' || row.state === 'snoozed');
      const titles = await this.port.titles(active.map((row) => row.itemId)).catch(() => new Map<string, string>());
      if (request !== this.overviewRequest) return;
      this.overviewRows.set(active);
      this.titlesState.set(titles);
      this.overviewError.set(null);
      this.overviewStatus.set('loaded');
    } catch (error) {
      if (request !== this.overviewRequest) return;
      this.overviewError.set(mapRemindersError(error));
      this.overviewStatus.set('error');
    }
  }

  async loadSettings(): Promise<void> {
    if (!this.port.available) return;
    if (this.settingsStatusState() !== 'loaded') this.settingsStatusState.set('loading');
    try {
      this.settingsState.set(await this.port.settings());
      this.settingsStatusState.set('loaded');
    } catch (error) {
      this.settingsStatusState.set('error');
      throw mapRemindersError(error);
    }
  }

  private async refresh(): Promise<void> {
    const id = this.itemIdState();
    await Promise.all([id === null ? Promise.resolve() : this.open(id), this.overviewStatus() === 'loaded' ? this.loadOverview() : Promise.resolve()]);
  }

  // ---- Changing -------------------------------------------------------------------------------------------------------------------------------------

  private async act(key: string, work: () => Promise<string | null>): Promise<boolean> {
    if (this.isBusy(key)) return false;
    this.setBusy(key, true);
    this.noticeState.set(null);
    try {
      const message = await work();
      if (message !== null) this.noticeState.set({ kind: 'info', text: message });
      await this.refresh();
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    } finally {
      this.setBusy(key, false);
    }
  }

  /** "Remind me...": a custom reminder on any item at an absolute instant. */
  createCustom(itemId: string, at: string): Promise<boolean> {
    return this.act(`new:${itemId}`, async () => {
      await this.port.create(itemId, at);
      return 'Reminder added.';
    });
  }

  /** Snoozes a reminder until an instant. */
  snooze(reminder: Pick<ReminderView, 'id'>, until: string): Promise<boolean> {
    return this.act(reminder.id, async () => {
      await this.port.update(reminder.id, { state: 'snoozed', snoozedUntil: until });
      return 'Snoozed.';
    });
  }

  dismiss(reminder: Pick<ReminderView, 'id'>): Promise<boolean> {
    return this.act(reminder.id, async () => {
      await this.port.update(reminder.id, { state: 'dismissed' });
      return 'Dismissed.';
    });
  }

  /** Deletes a custom reminder (a derived one is dismissed instead: the Hub refuses to delete it). */
  remove(reminder: Pick<ReminderView, 'id'>): Promise<boolean> {
    return this.act(reminder.id, async () => {
      await this.port.remove(reminder.id);
      return 'Reminder deleted.';
    });
  }

  /** Saves the reminder settings (offsets, quiet hours, owner zone): the Hub recomputes every task's derived reminders. */
  async saveSettings(update: SaveSphereReminderSettingsUpdate): Promise<boolean> {
    this.noticeState.set(null);
    try {
      this.settingsState.set(await this.port.updateSettings(update));
      this.settingsStatusState.set('loaded');
      this.noticeState.set({ kind: 'info', text: 'Reminder settings saved. Reminders of your tasks were recalculated.' });
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  // ---- The time zone --------------------------------------------------------------------------------------------------------------------------------

  /** Recomputes the local-time reminders for the browser's zone (which also becomes the owner's stored zone). */
  async reschedule(): Promise<boolean> {
    if (this.rescheduling || !this.port.available) return false;
    this.rescheduling = true;
    this.noticeState.set(null);
    try {
      const result = await this.port.reschedule({ kind: 'zone-changed', newTz: this.browserZone });
      this.noticeState.set({ kind: 'info', text: `Reminders were rescheduled for your time zone: ${result.upserted} updated, ${result.removed} removed.` });
      await this.loadSettings().catch(() => undefined);
      await this.refresh();
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    } finally {
      this.rescheduling = false;
    }
  }

  /**
   * Checks the browser's zone against the last zone this browser saw: the first sight only remembers it, a change reschedules once and is remembered (so it never repeats for the same change). Returns whether
   * a reschedule ran.
   */
  async checkZone(): Promise<boolean> {
    const current = this.env.timeZone;
    const change = detectZoneChange(current, this.lastZone());
    if (change === 'same') return false;
    this.lastZone.set(current);
    return change === 'changed' ? this.reschedule() : false;
  }

  /** While a lazy reminders screen is open: checks the zone now and on every window focus. Returns the function that stops it. */
  watchZone(): () => void {
    if (!this.port.available) return () => undefined;
    void this.checkZone();
    const onFocus = (): void => void this.checkZone();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }
}
