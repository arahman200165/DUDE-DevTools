import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereQueryResult, SaveSphereSavedSearch } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapSaveSphereError } from '../../../core/savesphere/savesphere-errors';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { applyDone, applyFailed, beginApply, beginPreview, closeFlow, idleFlow, previewArrived, previewFailed, type TwoStepState } from '../types/confirm-flow';
import { appendPage, emptyPage, pageFromResult, type PageState } from '../views/paging-model';
import type { QueryDraft } from '../views/query-builder-model';
import { SAVED_SEARCHES_MAX, SEARCH_PAGE_SIZE, checkName, collectionLabelOf, movedIds, orderSearches, searchEntries, searchOfCollection, smartCollectionIds, storedQueryOf, type FreezeFlow } from './searches-model';
import { SAVESPHERE_SEARCHES_PORT } from './searches.token';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

/** What is open in the main column: a saved search (re-run on open) or the members of a smart collection. */
export type SearchTarget = { readonly kind: 'saved'; readonly id: string } | { readonly kind: 'smart'; readonly collectionId: string };
/** A panel above the results: the query editor or the freeze. */
export type SearchPanel = 'none' | 'edit' | 'freeze';

export interface RunState {
  readonly status: LoadStatus;
  readonly page: PageState;
  readonly error: SaveSphereError | null;
  readonly loadingMore: boolean;
  readonly moreError: SaveSphereError | null;
}

const IDLE_RUN: RunState = { status: 'idle', page: emptyPage(), error: null, loadingMore: false, moreError: null };

/** What a freeze left behind, so the screen can say so and offer Undo: the revision to hand to the undo route, and whether it has been undone. */
export interface FreezeOutcome {
  readonly collectionId: string;
  readonly revisionId: string;
  readonly frozen: number;
  readonly skippedTrashed: number;
  readonly truncated: boolean;
  readonly undone: { readonly removed: number } | null;
}

export type DeleteFlow = TwoStepState<{ readonly id: string }, { readonly name: string }, SaveSphereSavedSearch>;

const sameTarget = (a: SearchTarget | null, b: SearchTarget): boolean => a !== null && a.kind === b.kind && (a.kind === 'saved' ? a.id === (b as typeof a).id : a.collectionId === (b as typeof a).collectionId);

/**
 * Saved searches and smart collections (32-SS5, Milestone 1013; PD-246): the owner's saved searches (name plus a query, re-run on open), the smart collections (a collection whose membership IS a saved search,
 * evaluated at read time, read-only as a membership list), the one open in the main column with its pages ("Load more"), rename, query edit, order, the two-step delete and the two-step freeze with its Undo.
 * Reads and writes only through the saved-search port (Hub web); a collection is smart exactly when a live saved search points at it, which is how a replica reads it too. Every refusal is a fixed sentence.
 * Provided in root but only ever injected by lazy components and the lazy palette provider, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereSearchesStore {
  private readonly port = inject(SAVESPHERE_SEARCHES_PORT);
  private readonly library = inject(SaveSphereStore);

  readonly available = this.port.available;

  private readonly searchesState = signal<readonly SaveSphereSavedSearch[]>([]);
  private readonly statusState = signal<LoadStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly targetState = signal<SearchTarget | null>(null);
  private readonly panelState = signal<SearchPanel>('none');
  private readonly runState = signal<RunState>(IDLE_RUN);
  private readonly noticeState = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly deleteFlowState = signal<DeleteFlow>(idleFlow());
  private readonly freezeFlowState = signal<FreezeFlow>(idleFlow());
  private readonly freezeOutcomeState = signal<FreezeOutcome | null>(null);
  private request = 0;

  readonly searches = this.searchesState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly target = this.targetState.asReadonly();
  readonly panel = this.panelState.asReadonly();
  readonly run = this.runState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly deleteFlow = this.deleteFlowState.asReadonly();
  readonly freezeFlow = this.freezeFlowState.asReadonly();
  readonly freezeOutcome = this.freezeOutcomeState.asReadonly();

  private readonly collectionName = (id: string): string | null => collectionLabelOf(this.library.collections(), id);
  readonly entries = computed(() => searchEntries(this.searchesState(), this.collectionName));
  /** The collection IDs that are smart collections: the item panel's picker and the Notebooks tree read this. */
  readonly smartIds = computed(() => smartCollectionIds(this.searchesState()));
  readonly atLimit = computed(() => orderSearches(this.searchesState()).length >= SAVED_SEARCHES_MAX);
  /** The saved search the main column is showing (for a smart collection, the one behind it), or null. */
  readonly activeSearch = computed(() => {
    const target = this.targetState();
    if (target === null) return null;
    return target.kind === 'saved' ? orderSearches(this.searchesState()).find((search) => search.id === target.id) ?? null : searchOfCollection(this.searchesState(), target.collectionId) ?? null;
  });
  /** The name the main column heads with: a smart collection's own name, else the saved search's. */
  readonly activeTitle = computed(() => {
    const target = this.targetState();
    if (target === null) return '';
    if (target.kind === 'smart') return this.collectionName(target.collectionId) ?? this.activeSearch()?.name ?? 'Smart collection';
    return this.activeSearch()?.name ?? 'Saved search';
  });
  /** The open target is a smart collection that is a smart collection right now (a frozen one is not). */
  readonly activeIsSmart = computed(() => {
    const target = this.targetState();
    return target !== null && target.kind === 'smart' && this.smartIds().has(target.collectionId);
  });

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

  private async act<T>(key: string, action: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; text: string; error: unknown }> {
    this.busyState.update((set) => new Set(set).add(key));
    this.noticeState.set(null);
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return { ok: false, text: this.failure(error), error };
    } finally {
      this.busyState.update((set) => {
        const next = new Set(set);
        next.delete(key);
        return next;
      });
    }
  }

  // ---- The list ----------------------------------------------------------------------------------------------------------------------------------

  /** Loads the list once (the rail, the Notebooks tree and the item panel all ask; nothing here is asked on startup). Nothing is read where the host has no Hub. */
  ensureLoaded(): void {
    if (this.port.available && (this.statusState() === 'idle' || this.statusState() === 'error')) void this.load();
  }

  async load(options: { readonly silent?: boolean } = {}): Promise<void> {
    if (!this.port.available) return;
    if (options.silent !== true || this.statusState() === 'idle') this.statusState.set('loading');
    try {
      const response = await this.port.listSearches();
      this.searchesState.set(response.savedSearches);
      this.errorState.set(null);
      this.statusState.set('loaded');
    } catch (error) {
      this.errorState.set(mapSaveSphereError(error));
      this.statusState.set('error');
    }
  }

  private replace(search: SaveSphereSavedSearch): void {
    this.searchesState.update((all) => (all.some((candidate) => candidate.id === search.id) ? all.map((candidate) => (candidate.id === search.id ? search : candidate)) : [...all, search]));
  }

  // ---- Open, run, page ----------------------------------------------------------------------------------------------------------------------------

  /** Opens a saved search (it re-runs) or a smart collection's members in the main column. */
  open(target: SearchTarget, panel: SearchPanel = 'none'): void {
    if (!this.port.available) return;
    this.ensureLoaded();
    const same = sameTarget(this.targetState(), target);
    this.targetState.set(target);
    this.panelState.set(panel);
    this.deleteFlowState.set(idleFlow());
    if (!same || panel !== 'freeze') this.freezeFlowState.set(idleFlow());
    if (!same) this.freezeOutcomeState.set(null);
    void this.rerun();
  }

  close(): void {
    this.request += 1;
    this.targetState.set(null);
    this.panelState.set('none');
    this.runState.set(IDLE_RUN);
    this.freezeFlowState.set(idleFlow());
  }

  setPanel(panel: SearchPanel): void {
    this.panelState.set(panel);
    if (panel !== 'freeze') this.freezeFlowState.update((flow) => closeFlow(flow));
  }

  /** (Re-)runs the open target from its first page: a saved search always re-runs when opened. */
  async rerun(): Promise<void> {
    const target = this.targetState();
    if (target === null) return;
    const request = ++this.request;
    this.runState.set({ ...IDLE_RUN, status: 'loading' });
    try {
      const result = await this.read(target, null);
      if (request !== this.request) return;
      this.runState.set({ ...IDLE_RUN, status: 'loaded', page: pageFromResult(result) });
    } catch (error) {
      if (request !== this.request) return;
      this.runState.set({ ...IDLE_RUN, status: 'error', error: mapSaveSphereError(error) });
    }
  }

  readonly canLoadMore = computed(() => this.runState().status === 'loaded' && this.runState().page.nextCursor !== null);

  async loadMore(): Promise<void> {
    const target = this.targetState();
    const state = this.runState();
    if (target === null || state.loadingMore || state.page.nextCursor === null) return;
    const request = this.request;
    this.runState.set({ ...state, loadingMore: true, moreError: null });
    try {
      const result = await this.read(target, state.page.nextCursor);
      if (request !== this.request) return;
      this.runState.update((current) => ({ ...current, loadingMore: false, page: appendPage(current.page, result) }));
    } catch (error) {
      if (request !== this.request) return;
      this.runState.update((current) => ({ ...current, loadingMore: false, moreError: mapSaveSphereError(error) }));
    }
  }

  private read(target: SearchTarget, cursor: string | null): Promise<SaveSphereQueryResult> {
    const page = cursor === null ? { pageSize: SEARCH_PAGE_SIZE } : { pageSize: SEARCH_PAGE_SIZE, cursor };
    return target.kind === 'saved' ? this.port.evaluateSearch(target.id, page) : this.port.smartMembers(target.collectionId, page);
  }

  // ---- Create, rename, edit, order ------------------------------------------------------------------------------------------------------------------

  /** Saves a query under a name. Resolves the created search, or the sentence that refuses it. */
  async create(rawName: string, draft: QueryDraft): Promise<{ readonly ok: true; readonly search: SaveSphereSavedSearch } | { readonly ok: false; readonly text: string }> {
    const check = checkName(rawName);
    if (!check.ok) return { ok: false, text: check.message };
    if (this.atLimit()) return { ok: false, text: 'You can have at most 100 saved searches. Delete one first.' };
    const result = await this.act('search:new', () => this.port.createSearch({ name: check.name, query: storedQueryOf(draft) }));
    if (!result.ok) return { ok: false, text: result.text };
    this.replace(result.value);
    this.info('Saved. It is under Saved searches in the Notebooks and tags rail.');
    return { ok: true, search: result.value };
  }

  async rename(id: string, rawName: string): Promise<string | null> {
    const check = checkName(rawName);
    if (!check.ok) return check.message;
    const search = this.searchesState().find((candidate) => candidate.id === id);
    const result = await this.act(`search:${id}`, () => this.port.updateSearch(id, { name: check.name, ...(search === undefined ? {} : { basedOnRevision: search.revision }) }));
    if (!result.ok) return result.text;
    this.replace(result.value);
    return null;
  }

  /** Stores an edited query and re-runs the open search when it is the one edited. */
  async updateQuery(id: string, draft: QueryDraft): Promise<string | null> {
    const search = this.searchesState().find((candidate) => candidate.id === id);
    const result = await this.act(`search:${id}`, () => this.port.updateSearch(id, { query: storedQueryOf(draft), ...(search === undefined ? {} : { basedOnRevision: search.revision }) }));
    if (!result.ok) return result.text;
    this.replace(result.value);
    this.info('The search was saved.');
    if (this.activeSearch()?.id === id) void this.rerun();
    return null;
  }

  /** A smart collection is named by its collection (the Notebooks tree shows the same name), so renaming one renames the collection; its search keeps its own name. */
  renameSmart(collectionId: string, rawName: string): Promise<string | null> {
    const check = checkName(rawName);
    return check.ok ? this.library.renameCollection(collectionId, check.name) : Promise.resolve(check.message);
  }

  async move(id: string, direction: 'up' | 'down'): Promise<string | null> {
    const ids = orderSearches(this.searchesState()).map((search) => search.id);
    const next = movedIds(ids, id, direction);
    if (next === null) return null;
    const result = await this.act('searches:reorder', () => this.port.reorderSearches({ orderedIds: next }));
    if (!result.ok) return result.text;
    this.searchesState.set(result.value.savedSearches);
    return null;
  }

  // ---- Delete, in two steps -----------------------------------------------------------------------------------------------------------------------

  /** Step one: asks. Nothing is deleted. */
  askDelete(id: string): void {
    const search = this.searchesState().find((candidate) => candidate.id === id);
    if (search === undefined || search.smartCollectionOf !== null) return;
    this.deleteFlowState.set(previewArrived(beginPreview(idleFlow(), { id }), { name: search.name }, 'local', Date.now()));
  }

  cancelDelete(): void {
    this.deleteFlowState.update((flow) => closeFlow(flow));
  }

  /** Step two: deletes exactly the search asked about, only while the question is fresh (60 seconds). */
  async confirmDelete(): Promise<void> {
    const started = beginApply(this.deleteFlowState(), Date.now(), false);
    if (started === null) {
      this.deleteFlowState.set(idleFlow());
      this.noticeState.set({ kind: 'error', text: 'The confirmation expired, so nothing was deleted. Ask again.' });
      return;
    }
    this.deleteFlowState.set(started.state);
    const id = started.plan.request.id;
    const result = await this.act(`search:${id}`, () => this.port.deleteSearch(id));
    if (!result.ok) {
      this.deleteFlowState.update((flow) => applyFailed(flow, result.text));
      return;
    }
    this.deleteFlowState.update((flow) => applyDone(flow, result.value));
    this.searchesState.update((all) => all.filter((candidate) => candidate.id !== id));
    if (this.targetState()?.kind === 'saved' && (this.targetState() as { id: string }).id === id) this.close();
    this.deleteFlowState.set(idleFlow());
    this.info('Saved search deleted. Your items were not touched.');
  }

  // ---- Smart collections --------------------------------------------------------------------------------------------------------------------------

  /** Makes a smart collection of a saved search: a new, empty collection whose membership is the search. Opens it. */
  async makeSmart(id: string, rawName: string): Promise<string | null> {
    const trimmed = rawName.trim();
    if (trimmed !== '') {
      const check = checkName(rawName);
      if (!check.ok) return check.message;
    }
    const result = await this.act(`search:${id}`, () => this.port.makeSmartCollection(id, trimmed === '' ? {} : { name: trimmed }));
    if (!result.ok) return result.text;
    this.replace(result.value.savedSearch);
    this.library.refresh();
    this.info('Smart collection created. It lists what the search finds and is read-only.');
    this.open({ kind: 'smart', collectionId: result.value.collection.id });
    return null;
  }

  // ---- The freeze, in two steps ---------------------------------------------------------------------------------------------------------------------

  /** Step one: asks the Hub what the freeze would do. Changes and audits nothing. */
  async previewFreeze(collectionId: string): Promise<void> {
    const started = beginPreview(this.freezeFlowState(), { collectionId });
    if (started === this.freezeFlowState()) return;
    this.freezeFlowState.set(started);
    try {
      const preview = await this.port.previewFreeze(collectionId);
      this.freezeFlowState.update((state) => previewArrived(state, preview, preview.confirmToken, Date.now()));
    } catch (error) {
      this.freezeFlowState.update((state) => previewFailed(state, mapSaveSphereError(error).message));
    }
  }

  /** Step two: the frozen request plus the preview's single-use token; refused locally unless the preview is fresh (under 60 seconds). */
  async confirmFreeze(): Promise<void> {
    const begun = beginApply(this.freezeFlowState(), Date.now(), false);
    if (begun === null) return;
    this.freezeFlowState.set(begun.state);
    const { request, token } = begun.plan;
    try {
      const result = await this.port.freeze(request.collectionId, { confirmToken: token });
      this.freezeFlowState.update((state) => applyDone(state, result));
      this.freezeOutcomeState.set({ collectionId: request.collectionId, revisionId: result.revisionId, frozen: result.frozen, skippedTrashed: result.skippedTrashed, truncated: result.truncated, undone: null });
      await this.load({ silent: true });
      this.library.refresh();
    } catch (error) {
      this.freezeFlowState.update((state) => applyFailed(state, mapSaveSphereError(error).message));
    }
  }

  closeFreeze(): void {
    this.freezeFlowState.update((flow) => closeFlow(flow));
    if (this.panelState() === 'freeze') this.panelState.set('none');
  }

  /** Undo of the last freeze: the smart collection comes back and the frozen members leave. */
  async undoFreeze(): Promise<string | null> {
    const outcome = this.freezeOutcomeState();
    if (outcome === null || outcome.undone !== null) return null;
    const result = await this.act(`collection:${outcome.collectionId}`, () => this.port.undoFreeze(outcome.collectionId, { revisionId: outcome.revisionId }));
    if (!result.ok) return result.text;
    this.freezeOutcomeState.set({ ...outcome, undone: { removed: result.value.removed } });
    this.freezeFlowState.set(idleFlow());
    await this.load({ silent: true });
    this.library.refresh();
    if (sameTarget(this.targetState(), { kind: 'smart', collectionId: outcome.collectionId })) void this.rerun();
    return null;
  }

  dismissFreezeOutcome(): void {
    this.freezeOutcomeState.set(null);
    this.freezeFlowState.set(idleFlow());
  }
}
