import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereInboxBulkResponse, SaveSphereInboxCount, SaveSphereInboxEntry } from '@dude-devtools/contracts/hub';
import { mapSaveSphereError } from './savesphere-errors';
import { CAPTURE_QUEUE_VIEW } from './savesphere-capture-queue';
import {
  DEFAULT_INBOX_FILTERS, EMPTY_INBOX_COUNT, INBOX_BULK_MAX, describeBulkResult, inboxFiltersEqual, inboxListOptions, pruneSelection, settledIds, toggleSelected, triageBody, wakeDelay,
  type InboxAction, type InboxFilters,
} from './savesphere-inbox';
import type { SaveSphereError } from './savesphere.port';
import { SAVESPHERE } from './savesphere.token';
import type { LoadStatus, Notice } from './savesphere.store';

/**
 * The SaveSphere inbox (32-SS3, Milestone 899, PD-183). Hub-live on Hub web (`capabilities.inbox`) and the desktop's own copy on a desktop with a replica (`capabilities.inboxLocal`, Milestone 1022, PD-261): the list, the count and every triage go through the `SAVESPHERE` port; nothing is kept in this browser.
 * One list state with a request counter (a newer filter or refresh supersedes an older answer), keyset "Load more" that survives a failed page, a selection capped at the Hub's bulk limit, one
 * live-region notice for the result of a bulk action, and the numbers of the tabs and the navigation badge (`count`, refreshed after every triage and when the next snooze ends).
 * A triage applies per item, so a result is applied item by item: the settled ones leave the list, a failed one stays selected so the owner can see and retry it.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereInboxStore {
  private readonly port = inject(SAVESPHERE);
  /** The PWA's durable capture queue (Milestone 900); empty until then. */
  readonly captureQueue = inject(CAPTURE_QUEUE_VIEW);

  /**
   * Whether this host has an inbox at all: Hub web (`capabilities.inbox`) or, from Milestone 1022, a desktop answering it from its replica (`capabilities.inboxLocal`); elsewhere the route and the navigation link are
   * absent. A getter: a desktop learns its replica status asynchronously, so a template or effect that reads it follows.
   */
  get available(): boolean {
    return this.port.available && (this.port.capabilities.inbox || this.port.capabilities.inboxLocal === true);
  }

  /** The inbox is the desktop's own copy (offline-first, Milestone 1022): no capture box, no source filter, no move-to-type, and "Convert to task" exists. */
  get local(): boolean {
    return !this.port.capabilities.inbox && this.port.capabilities.inboxLocal === true;
  }

  /** "Convert to task" is offered (a desktop replica; the Hub's inbox has no such action). */
  get canConvert(): boolean {
    return this.local && typeof this.port.inboxConvertToTask === 'function';
  }

  private readonly filtersState = signal<InboxFilters>(DEFAULT_INBOX_FILTERS);
  private readonly entriesState = signal<readonly SaveSphereInboxEntry[]>([]);
  private readonly statusState = signal<LoadStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly cursorState = signal<string | null>(null);
  private readonly moreStatusState = signal<LoadStatus>('idle');
  private readonly moreErrorState = signal<SaveSphereError | null>(null);
  private readonly selectedState = signal<ReadonlySet<string>>(new Set());
  private readonly busyState = signal(false);
  private readonly noticeState = signal<Notice | null>(null);
  private readonly countState = signal<SaveSphereInboxCount>(EMPTY_INBOX_COUNT);
  private readonly countStatusState = signal<LoadStatus>('idle');
  private listRequest = 0;
  private countRequest = 0;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private changeTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;

  readonly filters = this.filtersState.asReadonly();
  readonly entries = this.entriesState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly hasMore = computed(() => this.cursorState() !== null);
  readonly moreStatus = this.moreStatusState.asReadonly();
  readonly moreError = this.moreErrorState.asReadonly();
  readonly selected = this.selectedState.asReadonly();
  readonly busy = this.busyState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly count = this.countState.asReadonly();
  readonly countStatus = this.countStatusState.asReadonly();
  /** The ids on screen, in order (for the roving focus and select-all). */
  readonly ids = computed(() => this.entriesState().map((entry) => entry.item.id));
  readonly allSelected = computed(() => this.ids().length > 0 && this.ids().every((id) => this.selectedState().has(id)));

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.wakeTimer);
      clearTimeout(this.changeTimer);
      this.unsubscribe?.();
    });
  }

  // ---- Loading ---------------------------------------------------------------------------------------------------------------------------------------

  /** Loads the first page for the current filters. `silent` keeps the rows on screen while it runs (a refresh after an action). */
  async load(silent = false): Promise<void> {
    if (!this.available) return;
    this.watchReplica();
    const request = ++this.listRequest;
    if (!silent) this.statusState.set('loading');
    this.errorState.set(null);
    try {
      const page = await this.port.inboxList(inboxListOptions(this.filtersState()));
      if (request !== this.listRequest) return;
      this.entriesState.set(page.entries);
      this.cursorState.set(page.nextCursor);
      this.moreErrorState.set(null);
      this.selectedState.update((selected) => pruneSelection(selected, page.entries.map((entry) => entry.item.id)));
      this.statusState.set('loaded');
    } catch (error) {
      if (request !== this.listRequest) return;
      this.errorState.set(mapSaveSphereError(error));
      // A failed refresh keeps what was shown; a failed first load shows the error with Retry.
      this.statusState.set(silent && this.entriesState().length > 0 ? 'loaded' : 'error');
    }
  }

  async loadMore(): Promise<void> {
    const cursor = this.cursorState();
    if (cursor === null || this.moreStatusState() === 'loading' || !this.available) return;
    const request = this.listRequest;
    this.moreStatusState.set('loading');
    this.moreErrorState.set(null);
    try {
      const page = await this.port.inboxList(inboxListOptions(this.filtersState(), cursor));
      if (request !== this.listRequest) return;
      const seen = new Set(this.entriesState().map((entry) => entry.item.id));
      this.entriesState.update((entries) => [...entries, ...page.entries.filter((entry) => !seen.has(entry.item.id))]);
      this.cursorState.set(page.nextCursor);
      this.moreStatusState.set('loaded');
    } catch (error) {
      if (request !== this.listRequest) return;
      this.moreErrorState.set(mapSaveSphereError(error));
      this.moreStatusState.set('error');
    }
  }

  /** The numbers of the tabs and the badge. A failure leaves the last numbers (a badge is never worth an error). */
  async refreshCount(): Promise<void> {
    if (!this.available) return;
    const request = ++this.countRequest;
    this.countStatusState.update((status) => (status === 'loaded' ? status : 'loading'));
    try {
      const count = await this.port.inboxCount();
      if (request !== this.countRequest) return;
      this.countState.set(count);
      this.countStatusState.set('loaded');
      this.scheduleWake(count.nextWakeAt);
    } catch {
      if (request !== this.countRequest) return;
      this.countStatusState.set(this.countStatusState() === 'loading' ? 'error' : this.countStatusState());
    }
  }

  /**
   * On a desktop the list follows the replica: a sync that brought a capture from another device, or an item changed elsewhere, refreshes the rows and the count (debounced; never while an action runs, which refreshes
   * itself). Started by the first load, once.
   */
  private watchReplica(): void {
    if (this.unsubscribe !== undefined || !this.local || this.port.replica === undefined) return;
    this.unsubscribe = this.port.replica.subscribe((event) => {
      if (event.kind !== 'changed' || this.busyState()) return;
      clearTimeout(this.changeTimer);
      this.changeTimer = setTimeout(() => {
        if (this.busyState()) return;
        void this.refreshCount();
        if (this.statusState() === 'loaded') void this.load(true);
      }, 300);
    });
  }

  /** A snoozed item comes back by itself (the Hub applies the time lazily), so ask again when the next one is due. */
  private scheduleWake(nextWakeAt: string | null): void {
    clearTimeout(this.wakeTimer);
    const delay = wakeDelay(nextWakeAt, Date.now());
    if (delay === null) return;
    this.wakeTimer = setTimeout(() => {
      void this.refreshCount();
      if (this.statusState() === 'loaded') void this.load(true);
    }, delay);
  }

  // ---- Filters and selection ------------------------------------------------------------------------------------------------------------------------

  setFilters(patch: Partial<InboxFilters>): void {
    const next = { ...this.filtersState(), ...patch };
    if (inboxFiltersEqual(next, this.filtersState())) return;
    this.filtersState.set(next);
    this.selectedState.set(new Set());
    this.cursorState.set(null);
    void this.load();
  }

  toggle(id: string): void {
    this.selectedState.update((selected) => {
      if (!selected.has(id) && selected.size >= INBOX_BULK_MAX) {
        this.noticeState.set({ kind: 'error', text: `Select at most ${INBOX_BULK_MAX} items at a time.` });
        return selected;
      }
      return toggleSelected(selected, id);
    });
  }

  selectAll(): void {
    this.selectedState.set(new Set(this.ids().slice(0, INBOX_BULK_MAX)));
    if (this.ids().length > INBOX_BULK_MAX) this.noticeState.set({ kind: 'info', text: `Selected the first ${INBOX_BULK_MAX} items (the most one action can change).` });
  }

  clearSelection(): void {
    this.selectedState.set(new Set());
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  // ---- Actions ---------------------------------------------------------------------------------------------------------------------------------------

  /** Done, archive, trash, file or tag over the given ids (the selection, or one row). Never starts while another action runs. */
  async triage(ids: readonly string[], action: Exclude<InboxAction, 'snooze' | 'unsnooze' | 'convert-to-task'>, options: { collectionId?: string; tags?: readonly string[] } = {}): Promise<boolean> {
    return this.act(ids, action, (chunk) => this.port.inboxTriage({ itemIds: chunk, ...triageBody(action, options) }));
  }

  /** Turns each item into a task: a new task item linked back to it, and the item leaves the inbox (desktop replica only; refused where the port has no such method). */
  async convertToTask(ids: readonly string[]): Promise<boolean> {
    const convert = this.port.inboxConvertToTask;
    if (!this.canConvert || convert === undefined) return false;
    return this.act(ids, 'convert-to-task', (chunk) => convert.call(this.port, { itemIds: chunk }));
  }

  /** Hides the items until `until`; `null` brings snoozed items back. */
  async snooze(ids: readonly string[], until: string | null): Promise<boolean> {
    return this.act(ids, until === null ? 'unsnooze' : 'snooze', (chunk) => this.port.inboxSnooze({ itemIds: chunk, until }));
  }

  private async act(ids: readonly string[], action: InboxAction, call: (chunk: string[]) => Promise<SaveSphereInboxBulkResponse>): Promise<boolean> {
    if (ids.length === 0 || this.busyState() || !this.available) return false;
    this.busyState.set(true);
    this.noticeState.set(null);
    let results: SaveSphereInboxBulkResponse['results'] = [];
    let applied = 0;
    let unchanged = 0;
    let failed = 0;
    let stopped: SaveSphereError | null = null;
    try {
      for (let i = 0; i < ids.length; i += INBOX_BULK_MAX) {
        const response = await call(ids.slice(i, i + INBOX_BULK_MAX) as string[]);
        results = [...results, ...response.results];
        applied += response.applied;
        unchanged += response.unchanged;
        failed += response.failed;
      }
    } catch (error) {
      stopped = mapSaveSphereError(error);
    }
    const response = { results, applied, unchanged, failed };
    // What the Hub settled is applied to the screen even if a later chunk failed outright.
    const done = settledIds(response);
    // A snooze keeps the item in the inbox but out of the default view; un-snoozing leaves the snoozed-only view. Every other action leaves the inbox.
    const leaves = action === 'snooze' ? !this.filtersState().snoozedOnly : action === 'unsnooze' ? this.filtersState().snoozedOnly : true;
    if (leaves && done.size > 0) this.entriesState.update((entries) => entries.filter((entry) => !done.has(entry.item.id)));
    this.selectedState.update((selected) => new Set([...selected].filter((id) => !done.has(id) || !leaves)));
    const sentence = results.length === 0 ? '' : describeBulkResult(action, response);
    this.noticeState.set(stopped === null
      ? { kind: failed > 0 ? 'error' : 'info', text: sentence }
      : { kind: 'error', text: `${sentence === '' ? '' : `${sentence} `}${stopped.message}` });
    this.busyState.set(false);
    void this.refreshCount();
    // The list may now be short or empty: top it up from the Hub quietly.
    if (done.size > 0 && this.cursorState() !== null) void this.load(true);
    return stopped === null && failed === 0;
  }
}
