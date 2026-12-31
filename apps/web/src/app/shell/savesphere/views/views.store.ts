import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereItem, SaveSphereView } from '@dude-devtools/contracts/hub';
import { itemTypeRowId, validateQuery, type QueryIssue, type SavesphereQuery } from '@dude-devtools/savesphere';
import { PersistenceService } from '../../../core/persistence/persistence.service';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapSaveSphereError } from '../../../core/savesphere/savesphere-errors';
import { SaveSphereItemPropertiesStore } from '../properties/item-properties.store';
import { SAVESPHERE_ITEM_PROPERTIES } from '../properties/item-properties.token';
import { describeFailure, describeWrite, type WriteOutcome } from '../properties/property-conflict';
import { commitValue, isEditable, sameValue, type StoredValue } from '../properties/property-values';
import { SaveSphereStructureStore } from '../types/structure.store';
import { applyDone, applyFailed, beginApply, beginPreview, closeFlow, idleFlow, previewArrived, type TwoStepState } from '../types/confirm-flow';
import { type ColumnWidths, decodeViewWidths, resizeColumn } from './column-state';
import { appendPage, emptyPage, pageFromResult, sectionsOf, type PageState, type Row } from './paging-model';
import {
  draftFromView, draftSignature, draftToRaw, draftsEqual, emptyDraft, isStaleIssue, pruneStale, storedFromDraft, type QueryDraft,
} from './query-builder-model';
import { DEFAULT_VIEW_KIND, effectiveKind, readsWithOverlay, type ViewKind } from './view-kinds';
import { buildQueryDefs, propertyChoices } from './view-defs';
import { QueryRefusedError } from './views-errors';
import { SAVESPHERE_VIEWS_PORT } from './views.token';
import { pageHints } from './cell-format';
import { applyOverlay, overlaysEqual, type EvalOverlay } from './view-overlay';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';
export type CellStatus = 'idle' | 'saving' | 'failed';

/** One cell's editing state (the confirmed value is in `confirmed` or the row). `pending` is what the cell shows while a write is in flight or failed: an edit is kept until saved or discarded, never dropped. */
export interface CellField {
  readonly status: CellStatus;
  readonly pending: { readonly value: StoredValue | null } | null;
  readonly error: string | null;
  readonly outcome: WriteOutcome | null;
}

/** The second page a view kind may read beside the main one (the calendar's "Unscheduled" list): its own query, rows and cursor. */
export interface AuxState {
  readonly page: PageState;
  readonly status: LoadStatus;
  readonly error: SaveSphereError | null;
  readonly loadingMore: boolean;
}

export const IDLE_AUX: AuxState = { page: emptyPage(), status: 'idle', error: null, loadingMore: false };

interface Overlaid { readonly owner: string; readonly overlay: EvalOverlay }

export const IDLE_CELL: CellField = { status: 'idle', pending: null, error: null, outcome: null };

export type DeleteFlow = TwoStepState<{ readonly viewId: string }, { readonly name: string }, SaveSphereView>;

export const AUTO_RUN_DELAY_MS = 350;
const NAME_MAX = 120;

export const cellKey = (itemId: string, propertyId: string): string => `${itemId}:${propertyId}`;

interface Held { readonly value: StoredValue; readonly revision: number }

const SCRATCH = 'scratch';

/**
 * The views workspace's state (32-SS5, Milestone 1011; PD-244, PD-245, PD-246): the saved views, the one open (or the unsaved scratch query), the draft the builder edits with its live `validateQuery` diagnostics,
 * the evaluated pages (a stored view through `POST /views/:id/evaluate`, a changed or scratch query through `POST /query/evaluate`, 200 rows per page with a keyset cursor), the view operations (save, save as,
 * rename, duplicate, delete in two steps, make default, reorder, revert, remove stale references) and the in-place cell edits. A cell edit is an ordinary property write exactly like the property panel's: the same
 * validator (`commitValue`), the same port and `basedOnRevision`, the same outcome sentences (`describeWrite`, `describeFailure`), shown at once (optimistic) with Retry and Discard. Reads and writes only through the
 * views port, the item property port and the structure store. Provided in root but only ever injected by lazy components, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereViewsStore {
  private readonly port = inject(SAVESPHERE_VIEWS_PORT);
  private readonly properties = inject(SAVESPHERE_ITEM_PROPERTIES);
  private readonly structure = inject(SaveSphereStructureStore);
  private readonly itemProps = inject(SaveSphereItemPropertiesStore);

  readonly available = this.port.available;
  /** Saving, renaming, ordering and deleting views (a desktop replica opens them read only, Milestone 1021). */
  readonly canEdit = this.port.editable !== false;

  private readonly viewsState = signal<readonly SaveSphereView[]>([]);
  private readonly viewsStatusState = signal<LoadStatus>('idle');
  private readonly viewsErrorState = signal<SaveSphereError | null>(null);
  private readonly activeState = signal<string | null>(null);
  private readonly draftState = signal<QueryDraft>(emptyDraft());
  private readonly kindState = signal<ViewKind>(DEFAULT_VIEW_KIND);
  private readonly baselineState = signal<QueryDraft>(emptyDraft());
  private readonly pageState = signal<PageState>(emptyPage());
  private readonly evalStatusState = signal<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  private readonly evalErrorState = signal<SaveSphereError | null>(null);
  private readonly loadingMoreState = signal(false);
  private readonly moreErrorState = signal<SaveSphereError | null>(null);
  private readonly widthsState = inject(PersistenceService).signal<Readonly<Record<string, ColumnWidths>>>('__device__', 'saveSphereViewColumnWidths', 'local', {}, { writeDefault: false, decode: decodeViewWidths });
  private readonly noticeState = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly deleteFlowState = signal<DeleteFlow>(idleFlow());
  private readonly structureReadyState = signal(false);
  private readonly rowsStaleState = signal(false);
  private readonly editingState = signal<{ readonly itemId: string; readonly propertyId: string } | null>(null);
  private readonly cellsState = signal<Readonly<Record<string, CellField>>>({});
  private readonly confirmedState = signal<Readonly<Record<string, StoredValue | null>>>({});
  private readonly overlayState = signal<Overlaid | null>(null);
  private readonly auxOverlayState = signal<Overlaid | null>(null);
  private readonly auxState = signal<AuxState>(IDLE_AUX);
  private readonly held = new Map<string, Held>();
  private request = 0;
  private auxRequest = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly views = this.viewsState.asReadonly();
  readonly viewsStatus = this.viewsStatusState.asReadonly();
  readonly viewsError = this.viewsErrorState.asReadonly();
  readonly activeId = this.activeState.asReadonly();
  readonly draft = this.draftState.asReadonly();
  readonly kind = this.kindState.asReadonly();
  readonly page = this.pageState.asReadonly();
  readonly evalStatus = this.evalStatusState.asReadonly();
  readonly evalError = this.evalErrorState.asReadonly();
  readonly loadingMore = this.loadingMoreState.asReadonly();
  readonly moreError = this.moreErrorState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly deleteFlow = this.deleteFlowState.asReadonly();
  readonly structureReady = this.structureReadyState.asReadonly();
  readonly rowsStale = this.rowsStaleState.asReadonly();
  readonly editing = this.editingState.asReadonly();
  readonly cells = this.cellsState.asReadonly();
  readonly aux = this.auxState.asReadonly();

  readonly activeView = computed(() => this.viewsState().find((view) => view.id === this.activeState()) ?? null);
  readonly choices = computed(() => propertyChoices(this.structure.allDefs(), this.structure.types()));
  readonly queryDefs = computed(() => buildQueryDefs(this.structure.allDefs()));
  /** The live `validateQuery` result for the draft (nothing is reported until the definitions have loaded, so a property is never "unknown" just because it has not arrived). */
  readonly validation = computed(() => (this.structureReadyState() ? validateQuery(draftToRaw(this.draftState()), this.queryDefs()) : null));
  readonly issues = computed<readonly QueryIssue[]>(() => {
    const v = this.validation();
    return v === null || v.ok ? [] : v.issues;
  });
  readonly valid = computed(() => this.validation()?.ok === true);
  readonly staleIssues = computed(() => this.issues().filter(isStaleIssue));
  /** The problems a refused evaluation reported (the Hub refused the query: a stale reference it pruned, a hostile or over-limit part). */
  readonly refusedIssues = computed<readonly QueryIssue[]>(() => {
    const error = this.evalErrorState();
    return error instanceof QueryRefusedError ? (error.issues as readonly QueryIssue[]) : [];
  });
  readonly queryDirty = computed(() => !draftsEqual(this.draftState(), this.baselineState()));
  readonly kindDirty = computed(() => this.activeView() !== null && this.kindState() !== this.activeView()!.kind);
  readonly dirty = computed(() => this.queryDirty() || this.kindDirty());
  readonly hubUnavailable = computed(() => {
    const failure = this.evalErrorState() ?? this.viewsErrorState();
    return failure !== null && (failure.kind === 'unreachable' || failure.kind === 'unavailable');
  });
  readonly hints = computed(() => pageHints(this.pageState()));
  readonly widthKey = computed(() => this.activeState() ?? SCRATCH);
  readonly columnWidths = computed<ColumnWidths>(() => this.widthsState()[this.widthKey()] ?? {});
  readonly sections = computed(() => {
    const group = this.draftState().group;
    const choice = group === null ? undefined : this.choices().find((candidate) => candidate.id === group.propertyId);
    return sectionsOf(this.pageState(), { group, choice, titleOf: this.itemProps.titleOf });
  });
  /** The kind the view is drawn as (a kind this version does not draw falls back to the default). */
  readonly drawnKind = computed(() => effectiveKind(this.kindState()));
  readonly titleOf = this.itemProps.titleOf;

  isBusy(key: string): boolean {
    return this.busyState().has(key);
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  private info(text: string): void {
    this.noticeState.set({ kind: 'info', text });
  }

  private failure(error: unknown): string {
    const message = mapSaveSphereError(error).message;
    this.noticeState.set({ kind: 'error', text: message });
    return message;
  }

  // ---- Opening the workspace ---------------------------------------------------------------------------------------------------------------------

  /** Loads the types and every type's property definitions (the builder and the columns need all of them), then the saved views, and opens the first (the default) one. */
  async open(): Promise<void> {
    this.closed = false;
    if (!this.port.available) return;
    await this.loadStructure();
    await this.loadViews();
    if (this.activeState() === null && this.activeView() === null) {
      this.select(this.viewsState()[0]?.id ?? null);
    }
  }

  private async loadStructure(): Promise<void> {
    if (this.structure.status() === 'idle' || this.structure.status() === 'error') await this.structure.load();
    await Promise.all(this.structure.types().filter((type) => type.deletedAt === null).map((type) => this.structure.loadProperties(type.id)));
    this.structureReadyState.set(true);
  }

  async loadViews(): Promise<void> {
    this.viewsStatusState.set('loading');
    try {
      const response = await this.port.listViews();
      this.viewsState.set(response.views);
      this.viewsStatusState.set('loaded');
      this.viewsErrorState.set(null);
    } catch (error) {
      this.viewsErrorState.set(error instanceof SaveSphereError ? error : mapSaveSphereError(error));
      this.viewsStatusState.set('error');
    }
  }

  /** Retry after "Hub unavailable": reads the structure, the views and the open view again. */
  async retry(): Promise<void> {
    await this.loadStructure();
    await this.loadViews();
    this.runNow();
  }

  /** Closing the workspace: nothing may fire after it. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.request++;
    this.auxRequest++;
  }

  // ---- The open view and the draft ---------------------------------------------------------------------------------------------------------------

  /** Opens a saved view (`null` is the unsaved scratch query) and runs it. */
  select(id: string | null): void {
    const view = id === null ? null : (this.viewsState().find((candidate) => candidate.id === id) ?? null);
    this.activeState.set(view?.id ?? null);
    const draft = view === null ? emptyDraft() : draftFromView(view);
    this.draftState.set(draft);
    this.baselineState.set(structuredClone(draft));
    this.kindState.set(view?.kind ?? DEFAULT_VIEW_KIND);
    this.resetPage();
    this.deleteFlowState.set(idleFlow());
    this.runNow();
  }

  private resetPage(): void {
    this.pageState.set(emptyPage());
    this.evalStatusState.set('idle');
    this.evalErrorState.set(null);
    this.moreErrorState.set(null);
    this.rowsStaleState.set(false);
    this.editingState.set(null);
    this.cellsState.set({});
    this.confirmedState.set({});
    this.auxState.set(IDLE_AUX);
    this.held.clear();
  }

  /** The builder or a header changed the query: keep it as the draft and run it shortly (only while it validates). */
  setDraft(draft: QueryDraft): void {
    this.draftState.set(draft);
    this.scheduleRun();
  }

  patchDraft(patch: Partial<QueryDraft>): void {
    this.setDraft({ ...this.draftState(), ...patch });
  }

  setKind(kind: ViewKind): void {
    this.kindState.set(kind);
  }

  setColumnWidth(id: string, width: number): void {
    const key = this.widthKey();
    this.widthsState.update((all) => ({ ...all, [key]: resizeColumn(all[key] ?? {}, id, width) }));
  }

  revert(): void {
    const view = this.activeView();
    const draft = view === null ? emptyDraft() : draftFromView(view);
    this.draftState.set(draft);
    this.baselineState.set(structuredClone(draft));
    this.kindState.set(view?.kind ?? DEFAULT_VIEW_KIND);
    this.runNow();
  }

  /** Removes the conditions, sorts, grouping and columns that point at a property that no longer exists. They stay unsaved until Save. */
  removeStaleReferences(): void {
    const issues = this.issues().length > 0 ? this.issues() : this.refusedIssues();
    const pruned = pruneStale(this.draftState(), issues);
    if (pruned.removed === 0) return;
    this.setDraft(pruned.draft);
    this.info(`Removed ${pruned.removed} stale ${pruned.removed === 1 ? 'reference' : 'references'}. Save the view to keep that.`);
  }

  // ---- Evaluating --------------------------------------------------------------------------------------------------------------------------------

  private scheduleRun(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.runNow(), AUTO_RUN_DELAY_MS);
  }

  /** The canonical query to evaluate: the draft with the open kind's overlay on top (a calendar's date range), when it validates, else null. */
  private canonical(): SavesphereQuery | null {
    const overlay = this.overlayState();
    if (overlay === null) {
      const v = this.validation();
      return v !== null && v.ok ? v.query : null;
    }
    if (!this.structureReadyState()) return null;
    const v = validateQuery(draftToRaw(applyOverlay(this.draftState(), overlay.overlay)), this.queryDefs());
    return v.ok ? v.query : null;
  }

  /** Runs the first page now. A draft that does not validate is not sent: the diagnostics say why. */
  runNow(): void {
    clearTimeout(this.timer);
    if (!this.port.available) return;
    this.runAux();
    if (readsWithOverlay(this.drawnKind().kind) && this.overlayState() === null) {
      // A board or a calendar reads with its own overlay (its range, its property): reading the plain view first would fetch rows it never shows. Its renderer sets the overlay, which reads.
      this.request++;
      this.evalStatusState.set('idle');
      return;
    }
    const mine = ++this.request;
    const query = this.canonical();
    if (query === null) {
      // Before the definitions arrive nothing is known; after, an invalid draft shows its diagnostics and no rows.
      if (this.structureReadyState()) this.evalStatusState.set('idle');
      return;
    }
    this.evalStatusState.set('loading');
    this.evalErrorState.set(null);
    this.moreErrorState.set(null);
    void this.evaluate(query, null).then(
      (result) => {
        if (mine !== this.request) return;
        this.pageState.set(pageFromResult(result));
        this.evalStatusState.set('loaded');
        this.rowsStaleState.set(false);
        this.confirmedState.set({});
        this.cellsState.set({});
        this.held.clear();
        this.resolveRelationTitles(result.rows);
      },
      (error: unknown) => {
        if (mine !== this.request) return;
        this.evalErrorState.set(error instanceof SaveSphereError ? error : mapSaveSphereError(error));
        this.evalStatusState.set('error');
      },
    );
  }

  /** A stored, unchanged view is evaluated by its id; a changed or scratch query is evaluated ad hoc (nothing is stored). */
  private evaluate(query: SavesphereQuery, cursor: string | null) {
    const view = this.activeView();
    if (view !== null && !this.queryDirty() && this.overlayState() === null) return this.port.evaluateView(view.id, cursor === null ? {} : { cursor });
    return this.port.evaluateQuery({ ...query, cursor });
  }

  get canLoadMore(): boolean {
    return this.pageState().nextCursor !== null && !this.loadingMoreState() && this.evalStatusState() === 'loaded';
  }

  /** "Load more": the next 200-row page by its keyset cursor. A page that fails keeps the rows already shown. */
  async loadMore(): Promise<void> {
    const cursor = this.pageState().nextCursor;
    const query = this.canonical();
    if (cursor === null || query === null || this.loadingMoreState()) return;
    const mine = this.request;
    this.loadingMoreState.set(true);
    this.moreErrorState.set(null);
    try {
      const result = await this.evaluate(query, cursor);
      if (mine !== this.request) return;
      this.pageState.update((state) => appendPage(state, result));
      this.resolveRelationTitles(result.rows);
    } catch (error) {
      if (mine === this.request) this.moreErrorState.set(error instanceof SaveSphereError ? error : mapSaveSphereError(error));
    } finally {
      if (mine === this.request) this.loadingMoreState.set(false);
    }
  }

  // ---- What a view kind adds to its own read ----------------------------------------------------------------------------------------------------

  /**
   * A view kind's overlay on the evaluated query (a calendar's visible date range, the property a board draws): the open view and the draft are untouched, so nothing here is ever saved. Reads again when the
   * overlay changes. `owner` names the kind, so a renderer going away releases only its own overlay.
   */
  setOverlay(owner: string, overlay: EvalOverlay | null): void {
    const current = this.overlayState();
    if (overlay === null) {
      if (current?.owner !== owner) return;
      this.overlayState.set(null);
      // The kind went away (the owner chose another one): the rows it read with its overlay are read again without it, unless another kind took over or the workspace closed meanwhile.
      queueMicrotask(() => {
        if (!this.closed && this.overlayState() === null) this.runNow();
      });
      return;
    }
    if (current?.owner === owner && overlaysEqual(current.overlay, overlay)) return;
    this.overlayState.set({ owner, overlay });
    this.runNow();
  }

  /** The second query a kind reads beside the main one (the calendar's unscheduled items), with its own rows and cursor. */
  setAuxOverlay(owner: string, overlay: EvalOverlay | null): void {
    const current = this.auxOverlayState();
    if (overlay === null) {
      if (current?.owner === owner) {
        this.auxOverlayState.set(null);
        this.auxRequest++;
        this.auxState.set(IDLE_AUX);
      }
      return;
    }
    if (current?.owner === owner && overlaysEqual(current.overlay, overlay)) return;
    this.auxOverlayState.set({ owner, overlay });
    this.runAux();
  }

  private auxQuery(cursor: string | null): SavesphereQuery | null {
    const overlay = this.auxOverlayState();
    if (overlay === null || !this.structureReadyState()) return null;
    const v = validateQuery(draftToRaw(applyOverlay(this.draftState(), overlay.overlay), cursor), this.queryDefs());
    return v.ok ? v.query : null;
  }

  private runAux(): void {
    if (this.auxOverlayState() === null || !this.port.available) return;
    const mine = ++this.auxRequest;
    const query = this.auxQuery(null);
    if (query === null) {
      this.auxState.set(IDLE_AUX);
      return;
    }
    this.auxState.set({ ...IDLE_AUX, status: 'loading' });
    this.port.evaluateQuery({ ...query, cursor: null }).then(
      (result) => {
        if (mine === this.auxRequest) this.auxState.set({ page: pageFromResult(result), status: 'loaded', error: null, loadingMore: false });
      },
      (error: unknown) => {
        if (mine === this.auxRequest) this.auxState.set({ ...IDLE_AUX, status: 'error', error: error instanceof SaveSphereError ? error : mapSaveSphereError(error) });
      },
    );
  }

  async loadMoreAux(): Promise<void> {
    const state = this.auxState();
    const query = state.page.nextCursor === null ? null : this.auxQuery(state.page.nextCursor);
    if (query === null || state.loadingMore) return;
    const mine = this.auxRequest;
    this.auxState.update((current) => ({ ...current, loadingMore: true }));
    try {
      const result = await this.port.evaluateQuery({ ...query, cursor: state.page.nextCursor });
      if (mine === this.auxRequest) this.auxState.update((current) => ({ ...current, page: appendPage(current.page, result), loadingMore: false }));
    } catch (error) {
      if (mine === this.auxRequest) this.auxState.update((current) => ({ ...current, loadingMore: false, error: error instanceof SaveSphereError ? error : mapSaveSphereError(error) }));
    }
  }

  private resolveRelationTitles(rows: readonly Row[]): void {
    const ids = new Set<string>();
    for (const choice of this.choices()) {
      if (choice.family !== 'relation' || choice.computed || !this.draftState().visibleProperties.includes(choice.id)) continue;
      for (const row of rows) {
        const value = row.values[choice.id];
        if (Array.isArray(value)) for (const id of value as readonly string[]) ids.add(id);
      }
    }
    if (ids.size > 0) this.itemProps.resolveTitles([...ids]);
  }

  // ---- Saved views -------------------------------------------------------------------------------------------------------------------------------

  private async run<T>(key: string, action: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; text: string }> {
    this.busyState.update((set) => new Set(set).add(key));
    this.noticeState.set(null);
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return { ok: false, text: this.failure(error) };
    } finally {
      this.busyState.update((set) => {
        const next = new Set(set);
        next.delete(key);
        return next;
      });
    }
  }

  /** "Save as": a new view from the current draft and kind. Returns null on success, else the sentence to show. */
  async saveAs(name: string, kind: ViewKind = this.kindState()): Promise<string | null> {
    const trimmed = name.trim();
    if (trimmed === '') return 'Give the view a name.';
    if (trimmed.length > NAME_MAX) return `A view name is at most ${NAME_MAX} characters.`;
    if (!this.valid()) return 'Fix the problems in the query first.';
    const draft = this.draftState();
    const result = await this.run('view:new', () => this.port.createView({ name: trimmed, kind, ...storedFromDraft(draft) }));
    if (!result.ok) return result.text;
    this.viewsState.update((all) => [...all, result.value]);
    this.activeState.set(result.value.id);
    this.baselineState.set(draftFromView(result.value));
    this.kindState.set(result.value.kind);
    this.info('View saved.');
    return null;
  }

  /** "Save": writes the draft and kind to the open view at the revision this page saw (a stale write merges field by field on the Hub). */
  async save(): Promise<string | null> {
    const view = this.activeView();
    if (view === null) return 'Use Save as to create a view.';
    if (!this.valid()) return 'Fix the problems in the query first.';
    const draft = this.draftState();
    const kind = this.kindState();
    const result = await this.run(`view:${view.id}`, () => this.port.updateView(view.id, { kind, ...storedFromDraft(draft), basedOnRevision: view.revision }));
    if (!result.ok) return result.text;
    const saved = result.value;
    this.viewsState.update((all) => all.map((candidate) => (candidate.id === saved.id ? saved : candidate)));
    const next = draftFromView(saved);
    const merged = draftSignature(next) !== draftSignature(draft) || saved.kind !== kind;
    this.baselineState.set(structuredClone(next));
    if (merged) {
      this.draftState.set(next);
      this.kindState.set(saved.kind);
      this.runNow();
      this.info('Saved. The view was also changed somewhere else, so the Hub combined both changes; the result is shown.');
    } else {
      this.info('View saved.');
    }
    return null;
  }

  async rename(id: string, name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (trimmed === '') return 'Give the view a name.';
    if (trimmed.length > NAME_MAX) return `A view name is at most ${NAME_MAX} characters.`;
    const view = this.viewsState().find((candidate) => candidate.id === id);
    if (view === undefined) return 'That view no longer exists.';
    if (trimmed === view.name) return null;
    const result = await this.run(`view:${id}`, () => this.port.updateView(id, { name: trimmed, basedOnRevision: view.revision }));
    if (!result.ok) return result.text;
    const renamed = result.value;
    // Only the name is taken from the answer: an open draft with unsaved changes keeps them.
    this.viewsState.update((all) => all.map((candidate) => (candidate.id === id ? renamed : candidate)));
    this.info('View renamed.');
    return null;
  }

  async duplicate(id: string): Promise<string | null> {
    const view = this.viewsState().find((candidate) => candidate.id === id);
    if (view === undefined) return 'That view no longer exists.';
    const name = `${view.name} (copy)`.slice(0, NAME_MAX);
    const result = await this.run('view:new', () => this.port.createView({ name, kind: view.kind, source: view.source, query: view.query, visibleProperties: view.visibleProperties, pageSize: view.pageSize }));
    if (!result.ok) return result.text;
    this.viewsState.update((all) => [...all, result.value]);
    this.info('View duplicated.');
    return null;
  }

  // ---- Delete: two steps -------------------------------------------------------------------------------------------------------------------------

  /** Step one: asks which view would be deleted and what it holds. Nothing is deleted. */
  askDelete(id: string): void {
    const view = this.viewsState().find((candidate) => candidate.id === id);
    if (view === undefined) return;
    this.deleteFlowState.set(previewArrived(beginPreview(idleFlow(), { viewId: id }), { name: view.name }, 'local', Date.now()));
  }

  cancelDelete(): void {
    this.deleteFlowState.update((flow) => closeFlow(flow));
  }

  /** Step two: deletes exactly the view asked about, only while the question is fresh (60 seconds). */
  async confirmDelete(): Promise<void> {
    const started = beginApply(this.deleteFlowState(), Date.now(), false);
    if (started === null) {
      this.deleteFlowState.set(idleFlow());
      this.noticeState.set({ kind: 'error', text: 'The confirmation expired, so nothing was deleted. Ask again.' });
      return;
    }
    this.deleteFlowState.set(started.state);
    const id = started.plan.request.viewId;
    const result = await this.run(`view:${id}`, () => this.port.deleteView(id));
    if (!result.ok) {
      this.deleteFlowState.update((flow) => applyFailed(flow, result.text));
      return;
    }
    this.deleteFlowState.update((flow) => applyDone(flow, result.value));
    this.viewsState.update((all) => all.filter((candidate) => candidate.id !== id));
    if (this.activeState() === id) {
      const first = this.viewsState()[0];
      this.select(first?.id ?? null);
    }
    this.deleteFlowState.set(idleFlow());
    this.info('View deleted.');
  }

  // ---- Order and default -------------------------------------------------------------------------------------------------------------------------

  private async reorder(orderedIds: readonly string[]): Promise<string | null> {
    const result = await this.run('views:reorder', () => this.port.reorderViews({ orderedIds: [...orderedIds] }));
    if (!result.ok) return result.text;
    this.viewsState.set(result.value.views);
    return null;
  }

  /** The default view is the first one: it opens when the workspace does. */
  async makeDefault(id: string): Promise<string | null> {
    const ids = this.viewsState().map((view) => view.id);
    if (ids[0] === id) return null;
    const failed = await this.reorder([id, ...ids.filter((candidate) => candidate !== id)]);
    if (failed === null) this.info('That view now opens first.');
    return failed;
  }

  async move(id: string, direction: 'up' | 'down'): Promise<string | null> {
    const ids = this.viewsState().map((view) => view.id);
    const index = ids.indexOf(id);
    const target = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= ids.length) return null;
    const next = [...ids];
    [next[index], next[target]] = [next[target] as string, next[index] as string];
    return this.reorder(next);
  }

  // ---- Cell editing ------------------------------------------------------------------------------------------------------------------------------

  /** The value a cell shows: the unsaved or in-flight edit, else a value this page confirmed, else the row's own. */
  valueOf(row: Row, propertyId: string): StoredValue | null {
    const key = cellKey(row.item.id, propertyId);
    const pending = this.cellsState()[key]?.pending;
    if (pending !== null && pending !== undefined) return pending.value;
    const confirmed = this.confirmedState();
    if (key in confirmed) return confirmed[key] ?? null;
    return (row.values[propertyId] as StoredValue | undefined) ?? null;
  }

  /** The value this page holds for a cell outside the row itself (an edit in flight or one the Hub confirmed), or null when it holds none. */
  localValue(itemId: string, propertyId: string): { readonly value: StoredValue | null } | null {
    const key = cellKey(itemId, propertyId);
    const pending = this.cellsState()[key]?.pending;
    if (pending !== null && pending !== undefined) return pending;
    const confirmed = this.confirmedState();
    return key in confirmed ? { value: confirmed[key] ?? null } : null;
  }

  cellState(itemId: string, propertyId: string): CellField {
    return this.cellsState()[cellKey(itemId, propertyId)] ?? IDLE_CELL;
  }

  private patchCell(key: string, patch: Partial<CellField>): void {
    this.cellsState.update((all) => ({ ...all, [key]: { ...(all[key] ?? IDLE_CELL), ...patch } }));
  }

  /** Whether a cell can be edited at all, and if not, why (a computed property, or a property of another type). */
  editRefusal(item: SaveSphereItem, propertyId: string): string | null {
    const choice = this.choices().find((candidate) => candidate.id === propertyId);
    if (choice === undefined) return 'That property no longer exists.';
    if (!isEditable(choice.def)) return 'A formula or rollup is computed, so it cannot be edited.';
    if (itemTypeRowId(item) !== choice.typeId) return 'This item is not of the type this property belongs to.';
    return null;
  }

  /** Starts editing a cell: reads the item's values once, so the write carries the revision the Hub holds (`basedOnRevision`), exactly like the property panel. Returns a sentence when it cannot start. */
  async beginEdit(row: Row, propertyId: string): Promise<string | null> {
    const refusal = this.editRefusal(row.item, propertyId);
    if (refusal !== null) return refusal;
    const failed = await this.ensureHeld(row.item.id);
    if (failed !== null) return failed;
    this.editingState.set({ itemId: row.item.id, propertyId });
    return null;
  }

  endEdit(): void {
    this.editingState.set(null);
  }

  private async ensureHeld(itemId: string): Promise<string | null> {
    if ([...this.held.keys()].some((key) => key.startsWith(`${itemId}:`)) || this.held.has(`${itemId}:read`)) return null;
    try {
      const response = await this.properties.getItemProperties(itemId);
      this.held.set(`${itemId}:read`, { value: '', revision: 0 });
      for (const entry of response.values) this.held.set(cellKey(itemId, entry.propertyId), { value: entry.value as StoredValue, revision: entry.revision });
      return null;
    } catch (error) {
      return this.failure(error);
    }
  }

  /** An editor committed raw input: validated with the portable validator (a refusal is a sentence and nothing is sent), then written. */
  async commitCell(itemId: string, propertyId: string, raw: unknown): Promise<string | null> {
    const choice = this.choices().find((candidate) => candidate.id === propertyId);
    if (choice === undefined) return 'That property no longer exists.';
    const checked = commitValue(choice.def, raw);
    if (!checked.ok) return checked.message;
    await this.writeCell(itemId, propertyId, checked.value);
    return null;
  }

  /** Writes `value` (`null` clears) at the revision the Hub last confirmed, optimistically. One write per cell is in flight. */
  async writeCell(itemId: string, propertyId: string, value: StoredValue | null): Promise<void> {
    const key = cellKey(itemId, propertyId);
    const choice = this.choices().find((candidate) => candidate.id === propertyId);
    if (choice === undefined || this.cellState(itemId, propertyId).status === 'saving') return;
    await this.ensureHeld(itemId);
    const held = this.held.get(key);
    const current = this.confirmedState()[key] ?? held?.value ?? null;
    if (sameValue(current, value) && this.cellState(itemId, propertyId).pending === null) return;
    this.patchCell(key, { status: 'saving', pending: { value }, error: null, outcome: null });
    const base = held?.value ?? null;
    try {
      const response = await this.properties.updateItemProperties(itemId, { changes: [{ propertyId, value, basedOnRevision: held?.revision ?? 0, base }] });
      const result = response.results.find((candidate) => candidate.propertyId === propertyId);
      if (result === undefined) {
        this.patchCell(key, { status: 'failed', error: 'Not saved. The Hub did not answer for this property. Your edit is kept in the cell.' });
        return;
      }
      const stored = (result.value ?? null) as StoredValue | null;
      this.confirmedState.update((all) => ({ ...all, [key]: stored }));
      if (stored === null) this.held.delete(key);
      else this.held.set(key, { value: stored, revision: result.revision });
      if (choice.family === 'relation') this.itemProps.resolveTitles(Array.isArray(stored) ? (stored as readonly string[]) : []);
      const outcome = describeWrite(choice.def, { attempted: value, base }, result, this.titleOf);
      this.patchCell(key, { status: 'idle', pending: null, error: null, outcome: outcome.tone === 'merged' || outcome.tone === 'conflict' ? outcome : null });
      this.rowsStaleState.set(true);
    } catch (error) {
      this.patchCell(key, { status: 'failed', error: describeFailure(error) });
    }
  }

  async retryCell(itemId: string, propertyId: string): Promise<void> {
    const key = cellKey(itemId, propertyId);
    const pending = this.cellsState()[key]?.pending;
    if (pending === null || pending === undefined) return;
    this.patchCell(key, { status: 'idle', error: null });
    await this.writeCell(itemId, propertyId, pending.value);
  }

  /** Gives up an edit that was not saved: the cell shows the confirmed value again. */
  discardCell(itemId: string, propertyId: string): void {
    this.patchCell(cellKey(itemId, propertyId), { status: 'idle', pending: null, error: null, outcome: null });
  }

  dismissOutcome(itemId: string, propertyId: string): void {
    this.patchCell(cellKey(itemId, propertyId), { outcome: null });
  }

  /** After a lossy merge: writes the value that did not make it, as a new edit at the current revision. */
  async restoreLost(itemId: string, propertyId: string): Promise<void> {
    const lost = this.cellState(itemId, propertyId).outcome?.restoreValue;
    if (lost === undefined || lost === null) return;
    await this.writeCell(itemId, propertyId, lost);
  }

  /** The count of cells with a failed or unsent edit (a quiet summary above the grid). */
  readonly failedCells = computed(() => Object.values(this.cellsState()).filter((cell) => cell.status === 'failed').length);
}
