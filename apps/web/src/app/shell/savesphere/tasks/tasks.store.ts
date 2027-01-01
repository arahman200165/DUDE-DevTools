import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereItem, SaveSphereTasksSummary } from '@dude-devtools/contracts/hub';
import type { AgendaBucket } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from './tasks-errors';
import { appendPage, emptyPage, pageFromResult, type PageState } from '../views/paging-model';
import {
  AGENDA_TICK_MS, UNDO_WINDOW_MS, agendaQuery, completionMessage, formatDue, localToday, noteTasksQuery, skipMessage, softLimitBanner, taskOfRow, PROP_PRIORITY, PROP_DUE, PROP_RECURRENCE,
  type ConvertPlan, type TaskPreview, type TaskView, type TaskWrite,
} from './tasks-model';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from './tasks.token';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface BucketState {
  readonly status: LoadStatus;
  readonly page: PageState;
  readonly error: SaveSphereError | null;
  readonly loadingMore: boolean;
  readonly moreError: SaveSphereError | null;
}

const IDLE: BucketState = { status: 'idle', page: emptyPage(), error: null, loadingMore: false, moreError: null };

/** What the Undo offer holds: the completion (or, for `kind: 'skip'`, the skipped occurrence) that can still be taken back, and until when. */
export interface UndoOffer {
  readonly kind: 'complete' | 'skip';
  readonly taskId: string;
  readonly title: string;
  readonly revisionId: string | null;
  readonly completionId: string;
  readonly advanced: boolean;
  /** The due the task moved to ("Mon, Dec 21"), for the "Next:" line of a recurring task; null otherwise. */
  readonly nextLabel: string | null;
}

/** What a caller outside the Agenda (the task panel of the detail screen) asks of an action: no re-read of the open bucket. */
export interface TaskActionOptions { readonly refresh?: boolean }

/** A converted checklist line as the note shows it: the block it came from and the task's state. */
export interface NoteTaskChip { readonly blockId: string; readonly taskId: string; readonly title: string; readonly status: TaskView['status'] }

export interface Notice { readonly kind: 'info' | 'error'; readonly text: string }

/**
 * Tasks (32-SS5, Milestone 1015; PD-246, PD-247): the Agenda buckets (Today, Upcoming, Overdue, No date, Done), each an ordinary query over task items evaluated by the Hub (paged at 50), completing a task with a
 * 10-second Undo, setting the due date and the priority in place, quick add, convert-to-task, and the soft-limit banner. "Today" is the owner's local date; a result the Hub marks `volatile`, a new local day and
 * the page regaining focus all re-evaluate the open bucket, and a 60-second tick does so only while the page is visible. Reads and writes only through the tasks port (Hub web); every refusal is a fixed sentence.
 * Provided in root but only ever injected by lazy components, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereTasksStore {
  private readonly port = inject(SAVESPHERE_TASKS_PORT);
  private readonly env = inject(TASKS_ENVIRONMENT);

  readonly available = this.port.available;
  readonly timeZone = this.env.timeZone;

  private readonly bucketState = signal<AgendaBucket>('today');
  private readonly bucketsState = signal<Readonly<Record<AgendaBucket, BucketState>>>({ today: IDLE, upcoming: IDLE, overdue: IDLE, 'no-date': IDLE, done: IDLE });
  private readonly nowState = signal(this.env.now().toISOString());
  private readonly summaryState = signal<SaveSphereTasksSummary | null>(null);
  private readonly noticeState = signal<Notice | null>(null);
  private readonly undoState = signal<UndoOffer | null>(null);
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private undoTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly requests: Record<AgendaBucket, number> = { today: 0, upcoming: 0, overdue: 0, 'no-date': 0, done: 0 };

  readonly bucket = this.bucketState.asReadonly();
  readonly now = this.nowState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly undoOffer = this.undoState.asReadonly();
  readonly today = computed(() => localToday(this.nowState(), this.timeZone));
  readonly current = computed(() => this.bucketsState()[this.bucketState()]);
  readonly tasks = computed<readonly TaskView[]>(() => this.current().page.rows.map(taskOfRow));
  readonly banner = computed(() => softLimitBanner(this.summaryState()));
  readonly canLoadMore = computed(() => this.current().page.nextCursor !== null);

  isBusy(taskId: string): boolean {
    return this.busyState().has(taskId);
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  private info(text: string): void {
    this.noticeState.set({ kind: 'info', text });
  }

  private failure(error: unknown): string {
    const message = mapTasksError(error).message;
    this.noticeState.set({ kind: 'error', text: message });
    return message;
  }

  private setBusy(id: string, on: boolean): void {
    this.busyState.update((set) => {
      const next = new Set(set);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  private patchBucket(bucket: AgendaBucket, patch: Partial<BucketState>): void {
    this.bucketsState.update((all) => ({ ...all, [bucket]: { ...all[bucket], ...patch } }));
  }

  // ---- Reading ------------------------------------------------------------------------------------------------------------------------------------

  /** Opens a bucket: its rows are read again (the previous rows stay on screen until the new ones arrive). */
  async select(bucket: AgendaBucket): Promise<void> {
    this.bucketState.set(bucket);
    await this.load(bucket, { silent: this.bucketsState()[bucket].status === 'loaded' });
  }

  /** Reads the first page of a bucket. `silent` keeps the rows on screen (a refresh); otherwise the bucket shows its loading state. */
  async load(bucket: AgendaBucket = this.bucketState(), options: { readonly silent?: boolean } = {}): Promise<void> {
    if (!this.port.available) return;
    const request = ++this.requests[bucket];
    this.nowState.set(this.env.now().toISOString());
    if (options.silent !== true || this.bucketsState()[bucket].status !== 'loaded') this.patchBucket(bucket, { status: 'loading', error: null });
    try {
      const result = await this.port.evaluate(agendaQuery(bucket, this.today(), this.timeZone));
      if (request !== this.requests[bucket]) return;
      this.patchBucket(bucket, { status: 'loaded', page: pageFromResult(result), error: null, loadingMore: false, moreError: null });
    } catch (error) {
      if (request !== this.requests[bucket]) return;
      const mapped = mapTasksError(error);
      if (options.silent === true && this.bucketsState()[bucket].status === 'loaded') this.noticeState.set({ kind: 'error', text: mapped.message });
      else this.patchBucket(bucket, { status: 'error', error: mapped });
    }
  }

  async loadMore(): Promise<void> {
    const bucket = this.bucketState();
    const state = this.bucketsState()[bucket];
    const cursor = state.page.nextCursor;
    if (cursor === null || state.loadingMore) return;
    const request = this.requests[bucket];
    this.patchBucket(bucket, { loadingMore: true, moreError: null });
    try {
      const result = await this.port.evaluate(agendaQuery(bucket, this.today(), this.timeZone, cursor));
      if (request !== this.requests[bucket]) return;
      this.patchBucket(bucket, { page: appendPage(this.bucketsState()[bucket].page, result), loadingMore: false });
    } catch (error) {
      if (request === this.requests[bucket]) this.patchBucket(bucket, { loadingMore: false, moreError: mapTasksError(error) });
    }
  }

  async loadSummary(): Promise<void> {
    if (!this.port.available) return;
    try {
      this.summaryState.set(await this.port.summary());
    } catch {
      // The banner is an optional extra: a Hub that does not answer shows no banner.
    }
  }

  /**
   * Keeps the open bucket fresh while the Agenda is on screen: it is read again when the page regains focus or becomes visible, and on a 60-second tick only while the page is visible, and only when the clock
   * matters (the Hub marked the result volatile, or the local day changed). Returns the function that stops it.
   */
  watch(): () => void {
    const refresh = (): void => {
      if (document.visibilityState === 'visible') void this.load(this.bucketState(), { silent: true });
    };
    const tick = (): void => {
      if (document.visibilityState !== 'visible') return;
      const before = this.today();
      this.nowState.set(this.env.now().toISOString());
      if (this.current().page.volatile || this.today() !== before) void this.load(this.bucketState(), { silent: true });
    };
    const timer = setInterval(tick, AGENDA_TICK_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }

  // ---- Completing and undoing ---------------------------------------------------------------------------------------------------------------------

  /**
   * Completes a task now. The row leaves the open bucket, and Undo is offered for 10 seconds. A recurring task (Milestone 1016) stays, with its next due: the Hub advances it, the answer carries the new due
   * and the message says "Next: ...". The browser's time zone goes with the request, so a recurring task's wall time is read in the zone the owner is in.
   */
  async complete(task: Pick<TaskView, 'id' | 'title'>, options: TaskActionOptions = {}): Promise<boolean> {
    if (this.isBusy(task.id)) return false;
    this.setBusy(task.id, true);
    this.noticeState.set(null);
    try {
      const response = await this.port.complete(task.id, this.timeZone);
      const nextLabel = response.advanced ? formatDue(response.task.due, this.nowState(), this.timeZone) : null;
      this.offerUndo({ kind: 'complete', taskId: task.id, title: task.title, revisionId: response.revisionId, completionId: response.completion.id, advanced: response.advanced, nextLabel });
      this.info(completionMessage(task.title, response.advanced, nextLabel));
      if (options.refresh !== false) {
        const bucket = this.bucketState();
        const page = this.bucketsState()[bucket].page;
        if (!response.advanced) this.patchBucket(bucket, { page: { ...page, rows: page.rows.filter((row) => row.item.id !== task.id), groups: [] } });
        void this.load(bucket, { silent: true });
      }
      return true;
    } catch (error) {
      this.failure(error);
      return false;
    } finally {
      this.setBusy(task.id, false);
    }
  }

  /** Skips the current occurrence of a recurring task: it moves to the first occurrence after now, with no completion row, and Undo is offered for 10 seconds. A task that does not repeat is refused by the Hub. */
  async skip(task: Pick<TaskView, 'id' | 'title'>, options: TaskActionOptions = {}): Promise<boolean> {
    if (this.isBusy(task.id)) return false;
    this.setBusy(task.id, true);
    this.noticeState.set(null);
    try {
      const response = await this.port.skip(task.id, this.timeZone);
      const nextLabel = formatDue(response.task.due, this.nowState(), this.timeZone);
      this.offerUndo({ kind: 'skip', taskId: task.id, title: task.title, revisionId: response.revisionId, completionId: '', advanced: true, nextLabel });
      this.info(skipMessage(task.title, nextLabel));
      if (options.refresh !== false) void this.load(this.bucketState(), { silent: true });
      return true;
    } catch (error) {
      this.failure(error);
      return false;
    } finally {
      this.setBusy(task.id, false);
    }
  }

  private offerUndo(offer: UndoOffer): void {
    clearTimeout(this.undoTimer);
    this.undoState.set(offer);
    this.undoTimer = setTimeout(() => this.undoState.set(null), UNDO_WINDOW_MS);
  }

  /** Takes the offered completion back: the status, completion time and due the completion replaced are restored, and its log row is withdrawn. Refused when the task changed since. */
  async undo(options: TaskActionOptions = {}): Promise<boolean> {
    const offer = this.undoState();
    if (offer === null || this.isBusy(offer.taskId)) return false;
    this.setBusy(offer.taskId, true);
    try {
      if (offer.kind === 'skip') await this.port.undoSkip(offer.taskId, { revisionId: offer.revisionId ?? '' });
      else await this.port.undoComplete(offer.taskId, offer.revisionId !== null ? { revisionId: offer.revisionId } : { completionId: offer.completionId });
      clearTimeout(this.undoTimer);
      this.undoState.set(null);
      this.info(`Restored “${offer.title}”.`);
      if (options.refresh !== false) await this.load(this.bucketState(), { silent: true });
      return true;
    } catch (error) {
      clearTimeout(this.undoTimer);
      this.undoState.set(null);
      this.failure(error);
      return false;
    } finally {
      this.setBusy(offer.taskId, false);
    }
  }

  dismissUndo(): void {
    clearTimeout(this.undoTimer);
    this.undoState.set(null);
  }

  // ---- Editing in place ---------------------------------------------------------------------------------------------------------------------------

  /** Sets (or clears, with null) the recurrence rule of a task: an ordinary write of the `builtin:task:recurrence` text property. */
  async setRecurrence(task: Pick<TaskView, 'id'>, rule: string | null, options: TaskActionOptions = {}): Promise<boolean> {
    return this.write(task, [{ propertyId: PROP_RECURRENCE, value: rule }], options);
  }

  /** Sets (or clears, with null) the due of a task: an ordinary property write. */
  async setDue(task: TaskView, due: string | null): Promise<boolean> {
    return this.write(task, [{ propertyId: PROP_DUE, value: due }]);
  }

  /** Sets the priority of a task (`none` clears it). */
  async setPriority(task: TaskView, priority: TaskView['priority']): Promise<boolean> {
    return this.write(task, [{ propertyId: PROP_PRIORITY, value: priority === 'none' ? null : priority }]);
  }

  private async write(task: Pick<TaskView, 'id'>, writes: readonly TaskWrite[], options: TaskActionOptions = {}): Promise<boolean> {
    if (this.isBusy(task.id)) return false;
    this.setBusy(task.id, true);
    try {
      await this.port.writeProperties(task.id, writes);
      if (options.refresh !== false) await this.load(this.bucketState(), { silent: true });
      return true;
    } catch (error) {
      this.failure(error);
      return false;
    } finally {
      this.setBusy(task.id, false);
    }
  }

  // ---- Creating -----------------------------------------------------------------------------------------------------------------------------------

  /**
   * Creates a task from a quick-add preview: the item, then its status, due, priority and recurrence rule (Milestone 1016). A failure after the item exists leaves the task and says what did not happen.
   */
  async createFromPreview(preview: TaskPreview): Promise<SaveSphereItem | null> {
    if (!preview.canSave) return null;
    let item: SaveSphereItem;
    try {
      item = await this.port.createTask(preview.title);
    } catch (error) {
      this.failure(error);
      return null;
    }
    try {
      await this.port.writeProperties(item.id, preview.writes, { fresh: true });
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: `The task was created, but its date, priority or repeat were not saved. ${mapTasksError(error).message} Set them on the task.` });
      return item;
    }
    this.info(`Added “${item.title === '' ? preview.title : item.title}”.`);
    void this.load(this.bucketState(), { silent: true });
    void this.loadSummary();
    return item;
  }

  // ---- Convert to task ----------------------------------------------------------------------------------------------------------------------------

  /** The converted lines of a note: each source link that names a block, with its task's title and status. A Hub that does not answer gives none. */
  async noteTasks(noteId: string): Promise<readonly NoteTaskChip[]> {
    if (!this.port.available) return [];
    try {
      const links = await this.port.sourceLinks(noteId);
      if (links.length === 0) return [];
      const result = await this.port.evaluate(noteTasksQuery(noteId));
      const byId = new Map(result.rows.map((row) => [row.item.id, taskOfRow(row)]));
      return links.filter((link) => byId.has(link.taskId)).map((link) => ({ blockId: link.blockId, taskId: link.taskId, title: byId.get(link.taskId)!.title, status: byId.get(link.taskId)!.status }));
    } catch {
      return [];
    }
  }

  /**
   * Promotes a checklist line: creates the task item, writes its properties and links it back to the note block. The line itself is not edited. Returns the task, with what did not work (the task is kept
   * when a later step fails), or null when the task could not be created at all.
   */
  async convert(noteId: string, convert: ConvertPlan): Promise<{ readonly task: SaveSphereItem; readonly problems: readonly string[] } | null> {
    let task: SaveSphereItem;
    try {
      task = await this.port.createTask(convert.plan.title);
    } catch (error) {
      this.failure(error);
      return null;
    }
    const problems: string[] = [];
    try {
      await this.port.writeProperties(task.id, convert.writes, { fresh: true });
    } catch (error) {
      problems.push(`Its date and priority were not saved. ${mapTasksError(error).message}`);
    }
    try {
      await this.port.linkToSource(task.id, noteId, convert.plan.sourceBlockId);
    } catch (error) {
      problems.push(`It was not linked back to this line. ${mapTasksError(error).message}`);
    }
    return { task, problems };
  }
}
