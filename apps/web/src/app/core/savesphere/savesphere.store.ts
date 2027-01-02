import { DestroyRef, Injectable, computed, inject, signal, type Signal } from '@angular/core';
import type { SaveSphereLocalStatus } from '@dude-devtools/contracts';
import type {
  SaveSphereHistoryCompareResponse, SaveSphereHistorySettings, SaveSphereHistoryVersion,
  SaveSphereAttachment, SaveSphereBacklink, SaveSphereCollection, SaveSphereCollectionNode, SaveSphereItem, SaveSphereItemPatch, SaveSphereLink, SaveSphereSearchHeader, SaveSphereSearchHit,
  SaveSphereTag, UploadOpenSession,
} from '@dude-devtools/contracts/hub';
import { INITIAL_SAVE_STATUS, reduceSaveState, type SaveStatus } from '@dude-devtools/savesphere/save-state';
import { canNestUnder, findNode, reorderedIds, trashedRoots, validateCollectionName } from './savesphere-collections';
import { mapSaveSphereError } from './savesphere-errors';
import {
  DEFAULT_SAVESPHERE_FILTERS, clearedFilters, filtersEqual, toListOptions, type SaveSphereFilters,
} from './savesphere-filters';
import { ORIGINAL_CANNOT_BE_REMOVED, type ReplicaAttachmentContext } from './savesphere-attachments';
import { checkHistoryDays, compareEnds, describeRestore, toggleSelection, toVersionRow, type HistoryDaysDraft } from './savesphere-history';
import { saveStateView } from './savesphere-save-view';
import {
  DEFAULT_SEARCH_MODE, EMPTY_DATE_RANGE, SEARCH_DEBOUNCE_MS, appendHits, hasDateRange, normalizeSearchQuery, toSearchOptions, validateDateRange, type SearchDateRange, type SearchModeChoice,
} from './savesphere-search';
import {
  canCancelUpload, canDismissUpload, canRetryUpload, createUploadJob, describeUpload, reduceUpload, validateUploadFile, type UploadEvent, type UploadJob, type UploadPurpose,
} from './savesphere-upload';
import { checkTagRename, mergeOutcome } from './savesphere-tags';
import {
  appendPage, applyPatch, describeUpdateStatus, flattenCollections, isEditableLink, itemMatchesView, mergePatches, metaOf, normalizeLinkLabel, patchIsEmpty, removeItem, replaceItem,
  toPickerCandidates, unknownLinkTargets, type CollectionOption, type PickerCandidate,
} from './savesphere-view-model';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { SaveSphereCacheService } from './savesphere-cache.service';
import { SaveSphereError, type SaveSphereFailedOp, type SaveSphereReplicaEvent } from './savesphere.port';
import { LIVE_REFRESH_DELAY_MS, LIVE_REFRESH_MAX_WAIT_MS, planRefresh } from './savesphere-live-refresh';
import { replicaBanner } from './savesphere-replica-settings';
import { SAVESPHERE } from './savesphere.token';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

/** One async section of the detail (links, backlinks, attachments): a failure in one never blanks the others. */
export interface Section<T> {
  readonly status: LoadStatus;
  readonly data: readonly T[];
  readonly error: SaveSphereError | null;
}

/** What a refused write says while the page shows the cached copy (a fixed sentence, like every notice here). */
export const OFFLINE_READ_ONLY = 'Offline: this is a cached copy, so nothing can be changed. Refresh once the Hub is back.';

const emptySection = <T>(): Section<T> => ({ status: 'idle', data: [], error: null });

export interface Notice {
  readonly kind: 'info' | 'error';
  readonly text: string;
}

/**
 * SaveSphere client state (32-SS2, Milestone 870): the list with its filters and keyset paging, the Needs review list (PD-160), the selected item with its
 * links, backlinks and attachments, and the PD-164 save state of metadata edits (web mode: there is no local durable write, so an edit goes straight to
 * `pending upload`). Every call goes through the `SAVESPHERE` port; nothing here knows a host. Nothing loads until a screen asks (`ensureListLoaded`,
 * `openItem`), so an absent destination costs nothing. Stale responses (a filter changed, another item opened) are dropped by a request counter.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereStore {
  private readonly port = inject(SAVESPHERE);
  private readonly readCache = inject(SaveSphereCacheService);

  readonly available = this.port.available;
  /** Which adapter answers (`desktop` reads the local replica). */
  readonly hostKind = this.port.kind;
  /** Whether files can be added here (an upload is a Hub operation: the desktop copy views and saves attachments but cannot add them). */
  readonly canUploadFiles = this.port.replica === undefined;
  /** Whether files can be added to a note and its files removed or restored: also a desktop that can reach the Hub for them (Milestone 1100). */
  readonly canAttach = this.canUploadFiles || this.port.capabilities.attachments === true;
  /** Whether a canvas can be created here (a Hub operation, Milestone 994: the desktop copy opens and edits existing canvases but creates none). */
  readonly canCreateCanvas = typeof this.port.createCanvas === 'function';
  /** Whether Mark reviewed can run here (a Hub route: the desktop copy shows a "needs the Hub" sentence instead). */
  readonly canMarkReviewed = this.port.capabilities.markReviewed;
  /** Whether the personal vault is offered: Hub web, and a desktop whose preload carries the vault bridge (its own small page; `capabilities.vault` means the Hub web page only). The vault never shares state with this store. */
  readonly canOpenVault = this.port.capabilities.vault || inject(PLATFORM_BRIDGE).get()?.savesphereVault !== undefined;
  /** The Agenda, Journal, Review and Reminders entries (Milestone 1021): Hub web, and a desktop whose replica answers the structure methods. */
  readonly canUseStructure = this.port.capabilities.structure === true;

  /**
   * True while what the lists show is the opt-in cached copy (Milestone 875, chunk B; PD-172): the Hub did not answer, so the page says so, is read-only
   * (every write below is refused without a request) and searches titles and tags only. It turns false the next time the Hub answers a read.
   */
  readonly offline = this.readCache.offline.asReadonly();

  // ---- The local replica (desktop; Milestone 878, chunk B2) -----------------------------------------------------------------------------------------
  /** The replica's last known status, null on hosts without one. */
  readonly replicaStatus: Signal<SaveSphereLocalStatus | null> = this.port.replica?.status ?? signal<SaveSphereLocalStatus | null>(null).asReadonly();
  /** The desktop notice (offline, paused, failed run), or null. Offline here is not an error: edits are saved on the device and queue. */
  readonly replicaNotice = computed(() => replicaBanner(this.replicaStatus()));
  /** What the attachment rows need to word the desktop copy (offline, budget left); undefined on hosts without a replica, whose rows keep their Hub links. */
  readonly attachmentContext = computed<ReplicaAttachmentContext | undefined>(() => {
    const blobUrl = this.port.blobUrl;
    if (blobUrl !== undefined) return { offline: false, freeBytes: null, blobUrl };
    if (this.port.replica === undefined) return undefined;
    const status = this.replicaStatus();
    const usage = status?.usage ?? null;
    return { offline: status?.phase === 'offline', freeBytes: usage === null ? null : usage.budgetBytes - usage.usedBytes };
  });
  private readonly failedOpsState = signal<Section<SaveSphereFailedOp>>({ status: 'idle', data: [], error: null });
  /** Changes the Hub refused (state `failed`), kept until dismissed. Empty on hosts without a replica. */
  readonly failedOps = this.failedOpsState.asReadonly();
  private liveEvents: SaveSphereReplicaEvent[] = [];
  private liveTimer: ReturnType<typeof setTimeout> | undefined;
  private liveFirstAt = 0;
  private liveDeferred = false;

  // ---- List ----------------------------------------------------------------------------------------------------------------------------------------
  private readonly filtersState = signal<SaveSphereFilters>(DEFAULT_SAVESPHERE_FILTERS);
  private readonly itemsState = signal<readonly SaveSphereItem[]>([]);
  private readonly nextCursorState = signal<string | null>(null);
  private readonly listStatusState = signal<LoadStatus>('idle');
  private readonly listErrorState = signal<SaveSphereError | null>(null);
  private readonly loadingMoreState = signal(false);
  private readonly loadMoreErrorState = signal<SaveSphereError | null>(null);
  private listRequest = 0;
  private reviewRequest = 0;
  private failedOpsRequest = 0;

  readonly filters = this.filtersState.asReadonly();
  readonly items = this.itemsState.asReadonly();
  readonly listStatus = this.listStatusState.asReadonly();
  readonly listError = this.listErrorState.asReadonly();
  readonly loadingMore = this.loadingMoreState.asReadonly();
  readonly loadMoreError = this.loadMoreErrorState.asReadonly();
  readonly canLoadMore = computed(() => this.nextCursorState() !== null && !this.loadingMoreState() && this.listStatusState() === 'loaded');
  readonly isDefaultFilters = computed(() => filtersEqual(this.filtersState(), DEFAULT_SAVESPHERE_FILTERS));

  // ---- Search (Milestone 872, chunk B; PD-168) ---------------------------------------------------------------------------------------------------------
  // The query lives only in this signal and in the request to the Hub: it is never logged, stored, recorded as usage or put in the address.
  private readonly searchTextState = signal('');
  private readonly searchRangeState = signal<SearchDateRange>(EMPTY_DATE_RANGE);
  private readonly searchHitsState = signal<readonly SaveSphereSearchHit[]>([]);
  private readonly searchNextOffsetState = signal<number | null>(null);
  private readonly searchModeState = signal<SearchModeChoice>(DEFAULT_SEARCH_MODE);
  private readonly searchHeaderState = signal<SaveSphereSearchHeader | null>(null);
  private readonly searchStatusState = signal<LoadStatus>('idle');
  private readonly searchErrorState = signal<SaveSphereError | null>(null);
  private readonly searchLoadingMoreState = signal(false);
  private readonly searchMoreErrorState = signal<SaveSphereError | null>(null);
  private searchRequest = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  /** What is in the search box (raw). */
  readonly searchText = this.searchTextState.asReadonly();
  /** The text the Hub is asked about, or null (then the plain list shows). */
  readonly searchQuery = computed(() => normalizeSearchQuery(this.searchTextState()));
  readonly searching = computed(() => this.searchQuery() !== null);
  readonly searchDateRange = this.searchRangeState.asReadonly();
  readonly searchDateError = computed(() => validateDateRange(this.searchRangeState()));
  readonly searchHits = this.searchHitsState.asReadonly();
  /** Hybrid (keyword and meaning) or Keyword only (Milestone 1029). */
  readonly searchMode = this.searchModeState.asReadonly();
  /** How the last search ran (the Hub's result header), or null for a replica, an older Hub or no search. */
  readonly searchHeader = this.searchHeaderState.asReadonly();
  readonly searchStatus = this.searchStatusState.asReadonly();
  readonly searchError = this.searchErrorState.asReadonly();
  readonly searchLoadingMore = this.searchLoadingMoreState.asReadonly();
  readonly searchMoreError = this.searchMoreErrorState.asReadonly();
  readonly canLoadMoreSearch = computed(() => this.searchNextOffsetState() !== null && !this.searchLoadingMoreState() && this.searchStatusState() === 'loaded');
  readonly hasSearchRange = computed(() => hasDateRange(this.searchRangeState()));

  // ---- Needs review (PD-160) -----------------------------------------------------------------------------------------------------------------------
  private readonly reviewState = signal<Section<SaveSphereItem>>(emptySection());
  private readonly reviewCursor = signal<string | null>(null);
  readonly needsReview = this.reviewState.asReadonly();
  readonly canLoadMoreReview = computed(() => this.reviewCursor() !== null);

  // ---- Facets (collections and tags, for the filter bar and the detail pickers) --------------------------------------------------------------------------
  private readonly collectionsState = signal<readonly CollectionOption[]>([]);
  private readonly collectionTreeState = signal<readonly SaveSphereCollectionNode[]>([]);
  private readonly trashedCollectionsState = signal<Section<SaveSphereCollection>>(emptySection());
  private readonly tagsState = signal<readonly SaveSphereTag[]>([]);
  private readonly facetsStatusState = signal<LoadStatus>('idle');
  private readonly collectionsStatusState = signal<LoadStatus>('idle');
  private readonly tagsStatusState = signal<LoadStatus>('idle');
  /** Whether an empty `collections` or `tags` means "there are none": only when `loaded`. */
  readonly collectionsStatus = this.collectionsStatusState.asReadonly();
  readonly tagsStatus = this.tagsStatusState.asReadonly();
  readonly collections = this.collectionsState.asReadonly();
  /** The live notebook and collection tree (children in the Hub's order). */
  readonly collectionTree = this.collectionTreeState.asReadonly();
  /** The roots of trashed subtrees, loaded on demand (`loadTrashedCollections`). */
  readonly trashedCollections = this.trashedCollectionsState.asReadonly();
  readonly tags = this.tagsState.asReadonly();
  readonly facetsStatus = this.facetsStatusState.asReadonly();

  // ---- Row actions and notices -----------------------------------------------------------------------------------------------------------------------
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly noticeState = signal<Notice | null>(null);
  readonly busyIds = this.busyState.asReadonly();
  /** The latest outcome in words, for a polite live region. Cleared by `dismissNotice` or the next action. */
  readonly notice = this.noticeState.asReadonly();

  // ---- Detail ----------------------------------------------------------------------------------------------------------------------------------------
  /** The last item the Hub confirmed (its `revision` is what an edit is based on); `detailItem` adds edits still on their way. */
  private confirmed: SaveSphereItem | null = null;
  private readonly detailItemState = signal<SaveSphereItem | null>(null);
  private readonly detailStatusState = signal<LoadStatus>('idle');
  private readonly detailErrorState = signal<SaveSphereError | null>(null);
  private readonly linksState = signal<Section<SaveSphereLink>>(emptySection());
  private readonly backlinksState = signal<Section<SaveSphereBacklink>>(emptySection());
  private readonly attachmentsState = signal<Section<SaveSphereAttachment>>(emptySection());
  private readonly linkTitlesState = signal<ReadonlyMap<string, string>>(new Map());
  /** A replica client (the desktop) writes locally first, so its chip has `locally saved`; the web client omits it (PD-164). */
  private readonly saveMode: 'web' | 'replica' = this.port.kind === 'desktop' ? 'replica' : 'web';
  private readonly saveStatusState = signal<SaveStatus>(INITIAL_SAVE_STATUS);
  private readonly saveErrorState = signal<SaveSphereError | null>(null);
  private detailRequest = 0;
  private pendingPatch: SaveSphereItemPatch | null = null;
  private pendingCovers = 0;
  private flushing = false;

  // History of the open item (Milestone 873, chunk B). Loaded when the History section is opened, never with the item; every answer is dropped when another
  // item was opened or a newer request started (`historyRequest`, `compareRequest`).
  private readonly historyVersionsState = signal<readonly SaveSphereHistoryVersion[]>([]);
  private readonly historyCursorState = signal<string | null>(null);
  private readonly historyStatusState = signal<LoadStatus>('idle');
  private readonly historyErrorState = signal<SaveSphereError | null>(null);
  private readonly historyLoadingMoreState = signal(false);
  private readonly historySelectionState = signal<readonly string[]>([]);
  private readonly comparisonState = signal<SaveSphereHistoryCompareResponse | null>(null);
  private readonly compareStatusState = signal<LoadStatus>('idle');
  private readonly compareErrorState = signal<SaveSphereError | null>(null);
  private readonly restoringState = signal<string | null>(null);
  private readonly historyNoticeState = signal<Notice | null>(null);
  private readonly historySettingsState = signal<{ readonly status: LoadStatus; readonly data: SaveSphereHistorySettings | null; readonly error: SaveSphereError | null; readonly saving: boolean }>(
    { status: 'idle', data: null, error: null, saving: false },
  );
  private historyRequest = 0;
  private compareRequest = 0;

  private readonly uploadsState = signal<readonly UploadJob[]>([]);
  private readonly uploadFiles = new Map<string, File>();
  private readonly uploadControllers = new Map<string, AbortController>();
  private uploadSeq = 0;

  /** Uploads of attachments and File items, newest last: they outlive the detail that started them, so leaving the page does not lose a transfer. */
  readonly uploads = this.uploadsState.asReadonly();

  readonly detailItem = this.detailItemState.asReadonly();
  readonly detailStatus = this.detailStatusState.asReadonly();
  readonly detailError = this.detailErrorState.asReadonly();
  readonly links = this.linksState.asReadonly();
  readonly backlinks = this.backlinksState.asReadonly();
  readonly attachments = this.attachmentsState.asReadonly();
  readonly linkTitles = this.linkTitlesState.asReadonly();
  readonly saveSettled = computed(() => this.saveStatusState().state === 'saved-to-hub');
  readonly saveStatus = computed<SaveStatus>(() => {
    const status = this.saveStatusState();
    return this.port.localWrites && status.state === 'saved-to-hub' ? { ...status, state: 'locally-saved' } : status;
  });
  readonly saveError = this.saveErrorState.asReadonly();
  readonly saveView = computed(() => saveStateView(this.saveStatus()));

  /** History is online-only on every platform (PD-170): only the Hub-served web build offers it. */
  readonly historyAvailable = this.port.capabilities.history;
  readonly historyVersions = this.historyVersionsState.asReadonly();
  readonly historyStatus = this.historyStatusState.asReadonly();
  readonly historyError = this.historyErrorState.asReadonly();
  readonly historyLoadingMore = this.historyLoadingMoreState.asReadonly();
  readonly canLoadMoreHistory = computed(() => this.historyCursorState() !== null && !this.historyLoadingMoreState() && this.historyStatusState() === 'loaded');
  /** The ids picked for a comparison (at most two, the same source). */
  readonly historySelection = this.historySelectionState.asReadonly();
  readonly comparison = this.comparisonState.asReadonly();
  readonly compareStatus = this.compareStatusState.asReadonly();
  readonly compareError = this.compareErrorState.asReadonly();
  /** The version id being restored, or null. */
  readonly restoring = this.restoringState.asReadonly();
  /** The latest history outcome (a restore, a refused restore, a failed settings save) in words, for the History section's own polite live region. */
  readonly historyNotice = this.historyNoticeState.asReadonly();
  readonly historySettings = this.historySettingsState.asReadonly();
  /** A trashed item is read-only until it is restored (an edit to it would only raise the edited-after-deletion flag). */
  readonly detailEditable = computed(() => {
    const item = this.detailItemState();
    return item !== null && item.trashedAt === null && !this.offline();
  });

  // ---- List operations -------------------------------------------------------------------------------------------------------------------------------

  /** First visit: load the list, Needs review and the facets. Later visits keep what is shown (the Refresh button reloads). */
  ensureListLoaded(): void {
    if (this.listStatusState() !== 'idle') return;
    this.refresh();
  }

  refresh(): void {
    void this.loadList();
    void this.loadNeedsReview();
    void this.loadFacets();
    if (this.port.replica !== undefined) void this.loadFailedOps();
    if (this.searching()) void this.runSearch();
  }

  setFilters(patch: Partial<SaveSphereFilters>): void {
    const next = { ...this.filtersState(), ...patch };
    if (filtersEqual(next, this.filtersState())) return;
    this.filtersState.set(next);
    void this.loadList();
    if (this.searching()) void this.runSearch();
  }

  clearFilters(): void {
    this.setFilters(clearedFilters(this.filtersState()));
  }

  /**
   * An outside entry point (a Home panel, the palette) opens the library on a chosen slice: the default filters with `patch` laid over them, and a search
   * only when `search` is given (a leftover query would hide the slice behind results). The first visit loads everything once (list, Needs review, facets),
   * so the list page's own `ensureListLoaded` finds a loaded store.
   */
  showLibrary(patch: Partial<SaveSphereFilters> = {}, search?: string): void {
    const next = { ...DEFAULT_SAVESPHERE_FILTERS, ...patch };
    if (this.listStatusState() === 'idle') {
      this.filtersState.set(next);
      this.refresh();
    } else {
      this.setFilters(next);
    }
    if (search !== undefined && normalizeSearchQuery(search) !== null) {
      this.setSearchText(search);
      this.searchNow();
    } else if (this.searchTextState() !== '') {
      this.clearSearch();
    }
  }

  // ---- Search focus hand-off (the palette's "Search notes...") -----------------------------------------------------------------------------------------
  private readonly searchFocusState = signal(false);
  /** True when something outside asked for the list page's search box to take focus; the list clears it once it has. */
  readonly searchFocusRequested = this.searchFocusState.asReadonly();
  requestSearchFocus(): void {
    this.searchFocusState.set(true);
  }
  clearSearchFocusRequest(): void {
    this.searchFocusState.set(false);
  }

  /**
   * Loads the first page. `silent` is the live refresh after a replica change: no loading state (the rows stay on screen), as many rows as were already shown
   * so a page the owner loaded does not vanish, and a failure keeps what is shown instead of replacing it with an error.
   */
  async loadList(options: { readonly silent?: boolean } = {}): Promise<void> {
    const request = ++this.listRequest;
    const silent = options.silent === true;
    if (!silent) {
      this.listStatusState.set('loading');
      this.listErrorState.set(null);
      this.loadMoreErrorState.set(null);
    }
    try {
      const base = toListOptions(this.filtersState());
      const shown = this.itemsState().length;
      const page = await this.port.listItems(silent && shown > (base.limit ?? 0) ? { ...base, limit: Math.min(shown, 499) } : base);
      if (request !== this.listRequest) return;
      this.itemsState.set(page.items);
      this.nextCursorState.set(page.nextCursor);
      this.listStatusState.set('loaded');
    } catch (error) {
      if (request !== this.listRequest) return;
      if (silent) return;
      this.itemsState.set([]);
      this.nextCursorState.set(null);
      this.listErrorState.set(mapSaveSphereError(error));
      this.listStatusState.set('error');
    }
  }

  async loadMore(): Promise<void> {
    const cursor = this.nextCursorState();
    if (cursor === null || this.loadingMoreState()) return;
    const request = this.listRequest;
    this.loadingMoreState.set(true);
    this.loadMoreErrorState.set(null);
    try {
      const page = await this.port.listItems(toListOptions(this.filtersState(), cursor));
      if (request !== this.listRequest) return;
      this.itemsState.update((items) => appendPage(items, page.items));
      this.nextCursorState.set(page.nextCursor);
    } catch (error) {
      if (request === this.listRequest) this.loadMoreErrorState.set(mapSaveSphereError(error));
    } finally {
      this.loadingMoreState.set(false);
    }
  }

  // ---- Search operations (Milestone 872, chunk B) -----------------------------------------------------------------------------------------------------

  /** The search box changed: the box shows it at once, the Hub is asked after a pause. Nothing to search for (empty or blanks) goes back to the plain list. */
  setSearchText(text: string): void {
    this.searchTextState.set(text);
    clearTimeout(this.searchTimer);
    if (this.searchQuery() === null) {
      this.resetSearchResults();
      return;
    }
    this.searchTimer = setTimeout(() => void this.runSearch(), SEARCH_DEBOUNCE_MS);
  }

  /** Enter in the box: ask now instead of waiting out the pause. */
  searchNow(): void {
    clearTimeout(this.searchTimer);
    if (this.searchQuery() !== null) void this.runSearch();
  }

  clearSearch(): void {
    clearTimeout(this.searchTimer);
    this.searchTextState.set('');
    this.resetSearchResults();
  }

  setSearchMode(mode: SearchModeChoice): void {
    if (mode === this.searchModeState()) return;
    this.searchModeState.set(mode);
    if (this.searching()) {
      clearTimeout(this.searchTimer);
      void this.runSearch();
    }
  }

  setSearchRange(patch: Partial<SearchDateRange>): void {
    this.searchRangeState.update((range) => ({ ...range, ...patch }));
    if (this.searching()) {
      clearTimeout(this.searchTimer);
      void this.runSearch();
    }
  }

  async runSearch(options: { readonly silent?: boolean } = {}): Promise<void> {
    clearTimeout(this.searchTimer);
    const silent = options.silent === true;
    const query = this.searchQuery();
    if (query === null) {
      this.resetSearchResults();
      return;
    }
    const request = ++this.searchRequest;
    this.searchMoreErrorState.set(null);
    if (this.searchDateError() !== null) {
      // A range the Hub should not be asked about: the screen shows the sentence; no stale results stay under it.
      this.searchHitsState.set([]);
      this.searchNextOffsetState.set(null);
      this.searchErrorState.set(null);
      this.searchStatusState.set('idle');
      return;
    }
    if (!silent) {
      this.searchStatusState.set('loading');
      this.searchErrorState.set(null);
    }
    try {
      const page = await this.port.search(query, toSearchOptions(this.filtersState(), this.searchRangeState(), 0, this.searchModeState()));
      if (request !== this.searchRequest) return;
      this.searchHeaderState.set(page.header ?? null);
      this.searchHitsState.set(appendHits([], page.results));
      this.searchNextOffsetState.set(page.nextOffset);
      this.searchStatusState.set('loaded');
    } catch (error) {
      if (request !== this.searchRequest) return;
      if (silent) return;
      this.searchHitsState.set([]);
      this.searchHeaderState.set(null);
      this.searchNextOffsetState.set(null);
      this.searchErrorState.set(mapSaveSphereError(error));
      this.searchStatusState.set('error');
    }
  }

  async loadMoreSearch(): Promise<void> {
    const offset = this.searchNextOffsetState();
    const query = this.searchQuery();
    if (offset === null || query === null || this.searchLoadingMoreState()) return;
    const request = this.searchRequest;
    this.searchLoadingMoreState.set(true);
    this.searchMoreErrorState.set(null);
    try {
      const page = await this.port.search(query, toSearchOptions(this.filtersState(), this.searchRangeState(), offset, this.searchModeState()));
      if (request !== this.searchRequest) return;
      this.searchHitsState.update((hits) => appendHits(hits, page.results));
      this.searchNextOffsetState.set(page.nextOffset);
    } catch (error) {
      if (request === this.searchRequest) this.searchMoreErrorState.set(mapSaveSphereError(error));
    } finally {
      this.searchLoadingMoreState.set(false);
    }
  }

  private resetSearchResults(): void {
    this.searchRequest++;
    this.searchHeaderState.set(null);
    this.searchHitsState.set([]);
    this.searchNextOffsetState.set(null);
    this.searchStatusState.set('idle');
    this.searchErrorState.set(null);
    this.searchMoreErrorState.set(null);
    this.searchLoadingMoreState.set(false);
  }

  async loadNeedsReview(options: { readonly silent?: boolean } = {}): Promise<void> {
    const silent = options.silent === true;
    const request = ++this.reviewRequest;
    if (!silent) this.reviewState.update((s) => ({ ...s, status: 'loading', error: null }));
    try {
      const page = await this.port.listNeedsReview({ limit: 50 });
      if (request !== this.reviewRequest) return;
      this.reviewState.set({ status: 'loaded', data: page.items, error: null });
      this.reviewCursor.set(page.nextCursor);
    } catch (error) {
      if (request !== this.reviewRequest || silent) return;
      this.reviewState.set({ status: 'error', data: [], error: mapSaveSphereError(error) });
      this.reviewCursor.set(null);
    }
  }

  async loadMoreNeedsReview(): Promise<void> {
    const cursor = this.reviewCursor();
    if (cursor === null) return;
    try {
      const page = await this.port.listNeedsReview({ limit: 50, cursor });
      this.reviewState.update((s) => ({ ...s, data: appendPage(s.data, page.items) }));
      this.reviewCursor.set(page.nextCursor);
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
    }
  }

  /** For a screen that can be opened by its address, without the list: loads the collections and tags unless they are already here. */
  ensureFacetsLoaded(): void {
    const missing = (status: LoadStatus): boolean => status === 'idle' || status === 'error';
    if (missing(this.collectionsStatusState()) || missing(this.tagsStatusState())) void this.loadFacets();
  }

  async loadFacets(options: { readonly silent?: boolean } = {}): Promise<void> {
    const silent = options.silent === true;
    if (!silent) {
      this.facetsStatusState.set('loading');
      for (const state of [this.collectionsStatusState, this.tagsStatusState]) if (state() !== 'loaded') state.set('loading');
    }
    const [tree, tags] = await Promise.allSettled([this.port.collectionTree(), this.port.listTags()]);
    if (tree.status === 'fulfilled') this.applyTree(tree.value.collections);
    else if (!silent || this.collectionsStatusState() !== 'loaded') this.collectionsStatusState.set('error');
    if (tags.status === 'fulfilled') this.applyTags(tags.value.tags);
    else if (!silent || this.tagsStatusState() !== 'loaded') this.tagsStatusState.set('error');
    // Filters and pickers degrade to "none yet" when this fails; the list itself reports its own error.
    this.facetsStatusState.set(tree.status === 'rejected' && tags.status === 'rejected' ? 'error' : 'loaded');
  }

  /** Creates a note (empty unless a title is given) and returns it (the caller navigates to it or links it), or null with a notice when the Hub refused. */
  async createNote(title = ''): Promise<SaveSphereItem | null> {
    if (this.offline()) {
      this.noticeState.set({ kind: 'error', text: OFFLINE_READ_ONLY });
      return null;
    }
    this.noticeState.set(null);
    try {
      const item = await this.port.createItem({ type: 'note', title: title.slice(0, 300) });
      this.addToList();
      return item;
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
      return null;
    }
  }

  /** Creates an empty canvas (Milestone 994) and returns it, or null with a notice when the Hub refused or this host cannot. */
  async createCanvas(title = ''): Promise<SaveSphereItem | null> {
    const create = this.port.createCanvas;
    if (create === undefined) {
      this.noticeState.set({ kind: 'error', text: 'Creating a canvas needs the Hub: open DUDE-DevTools from your Hub in a browser.' });
      return null;
    }
    if (this.offline()) {
      this.noticeState.set({ kind: 'error', text: OFFLINE_READ_ONLY });
      return null;
    }
    this.noticeState.set(null);
    try {
      const item = await create.call(this.port, { title: title.slice(0, 300) });
      this.addToList();
      return item;
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
      return null;
    }
  }

  setPinned(item: SaveSphereItem, pinned: boolean): Promise<void> {
    return this.rowAction(item.id, async () => {
      const result = await this.port.updateItem(item.id, { basedOnRevision: item.revision, patch: { pinned }, base: metaOf(item) });
      this.afterRowEdit(result.item, result.status, pinned ? 'Pinned' : 'Unpinned');
    });
  }

  setArchived(item: SaveSphereItem, archived: boolean): Promise<void> {
    return this.rowAction(item.id, async () => {
      const result = await this.port.updateItem(item.id, { basedOnRevision: item.revision, patch: { archived }, base: metaOf(item) });
      this.afterRowEdit(result.item, result.status, archived ? 'Archived' : 'Unarchived');
    });
  }

  trash(item: SaveSphereItem): Promise<void> {
    return this.rowAction(item.id, async () => {
      const trashed = await this.port.trashItem(item.id);
      this.syncIntoList(trashed);
      this.noticeState.set({ kind: 'info', text: 'Moved to the trash. It can be restored for 30 days.' });
    });
  }

  restore(item: SaveSphereItem): Promise<void> {
    return this.rowAction(item.id, async () => {
      const restored = await this.port.restoreItem(item.id);
      this.syncIntoList(restored);
      this.noticeState.set({ kind: 'info', text: 'Restored.' });
    });
  }

  /** Marks an item reviewed (clears `needs_review`): it leaves the Needs review list and keeps living in the library. */
  resolveReview(item: SaveSphereItem): Promise<void> {
    return this.rowAction(item.id, async () => {
      const resolved = await this.port.resolveReview(item.id);
      this.reviewState.update((s) => ({ ...s, data: removeItem(s.data, item.id) }));
      this.syncIntoList(resolved);
      this.adoptConfirmed(resolved);
      this.noticeState.set({ kind: 'info', text: 'Marked as reviewed.' });
    });
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  // ---- Collections (Milestone 872) -------------------------------------------------------------------------------------------------------------------
  // Every collection, tag and link action below answers `null` on success or a fixed sentence for the screen to show beside the control that asked
  // (a refused move, a name that is taken); a success is also said once in the polite live region.

  /** Creates a notebook (`parentId` null) or a collection under `parentId`. */
  createCollection(rawName: string, parentId: string | null): Promise<string | null> {
    const check = validateCollectionName(rawName);
    if (!check.ok) return Promise.resolve(check.message);
    if (parentId !== null && !canNestUnder(this.collectionTreeState(), parentId)) return Promise.resolve('Collections can be nested at most 8 levels deep.');
    return this.panelAction('collection:new', async () => {
      const created = await this.port.createCollection({ name: check.name, parentId });
      await this.reloadCollections();
      this.noticeState.set({ kind: 'info', text: `Created the ${created.kind} "${created.name}".` });
    });
  }

  renameCollection(id: string, rawName: string): Promise<string | null> {
    const check = validateCollectionName(rawName);
    if (!check.ok) return Promise.resolve(check.message);
    return this.panelAction(`collection:${id}`, async () => {
      await this.port.updateCollection(id, { name: check.name });
      await this.reloadCollections();
      this.noticeState.set({ kind: 'info', text: `Renamed to "${check.name}".` });
    });
  }

  /** Moves a collection under `parentId` (null: to the top level, where it becomes a notebook). A cycle or a move past the depth limit comes back as a sentence. */
  moveCollection(id: string, parentId: string | null): Promise<string | null> {
    return this.panelAction(`collection:${id}`, async () => {
      await this.port.updateCollection(id, { parentId });
      await this.reloadCollections();
      this.noticeState.set({ kind: 'info', text: parentId === null ? 'Moved to the top level.' : 'Moved.' });
    });
  }

  /** Moves a collection one place among its siblings (the tree's order is the Hub's `sort`). */
  reorderCollection(id: string, direction: 'up' | 'down'): Promise<string | null> {
    const tree = this.collectionTreeState();
    const parentId = parentIdOf(tree, id);
    const siblings = (parentId === null ? tree : findNode(tree, parentId)?.children ?? []).filter((node) => node.trashedAt === null);
    const order = reorderedIds(siblings, id, direction);
    if (order === null) return Promise.resolve(null);
    return this.panelAction(`collection:${id}`, async () => {
      await this.port.reorderCollections({ parentId, orderedIds: [...order] });
      await this.reloadCollections();
      this.noticeState.set({ kind: 'info', text: direction === 'up' ? 'Moved up.' : 'Moved down.' });
    });
  }

  /** Trashes the collection with everything inside it (the screen has shown the preview). A filter on it or on anything inside it is dropped. */
  trashCollection(id: string): Promise<string | null> {
    return this.panelAction(`collection:${id}`, async () => {
      const trashed = await this.port.trashCollection(id);
      await this.reloadCollections();
      if (this.trashedCollectionsState().status !== 'idle') void this.loadTrashedCollections();
      const selected = this.filtersState().collectionId;
      if (selected !== null && !this.collectionsState().some((option) => option.id === selected)) this.setFilters({ collectionId: null });
      this.noticeState.set({ kind: 'info', text: `Moved "${trashed.name}" to the trash. Restore it from Trashed collections.` });
    });
  }

  restoreCollection(id: string): Promise<string | null> {
    return this.panelAction(`collection:${id}`, async () => {
      const restored = await this.port.restoreCollection(id);
      await Promise.all([this.reloadCollections(), this.loadTrashedCollections()]);
      this.noticeState.set({ kind: 'info', text: `Restored "${restored.name}".` });
    });
  }

  /** The Hub has no trashed-only route: `includeTrashed` lists both, and the roots of the trashed subtrees are picked out here. */
  async loadTrashedCollections(): Promise<void> {
    this.trashedCollectionsState.update((section) => ({ ...section, status: 'loading', error: null }));
    try {
      const all = await this.port.listCollections({ includeTrashed: true });
      this.trashedCollectionsState.set({ status: 'loaded', data: trashedRoots(all.collections), error: null });
    } catch (error) {
      this.trashedCollectionsState.set({ status: 'error', data: [], error: mapSaveSphereError(error) });
    }
  }

  /** Selects a collection to filter the list by (null clears it); a selected one keeps showing in the tree. */
  selectCollection(id: string | null): void {
    this.setFilters({ collectionId: id });
  }

  setIncludeDescendants(include: boolean): void {
    this.setFilters({ includeDescendants: include });
  }

  private async reloadCollections(): Promise<void> {
    const tree = await this.port.collectionTree();
    this.applyTree(tree.collections);
    // Items' own collection lists and the filtered list may have changed with a move or a trash.
    if (this.filtersState().collectionId !== null) void this.loadList();
  }

  private applyTree(tree: readonly SaveSphereCollectionNode[]): void {
    this.collectionTreeState.set(tree);
    this.collectionsState.set(flattenCollections(tree));
    this.collectionsStatusState.set('loaded');
  }

  // ---- Tags (Milestone 872) --------------------------------------------------------------------------------------------------------------------------

  renameTag(tag: SaveSphereTag, rawName: string): Promise<string | null> {
    const check = checkTagRename(this.tagsState(), tag, rawName);
    if (!check.ok) return Promise.resolve(check.message);
    return this.panelAction(`tag:${tag.id}`, async () => {
      const renamed = await this.port.renameTag(tag.id, check.name);
      await this.reloadTags();
      if (this.filtersState().tag === tag.name) this.setFilters({ tag: renamed.name });
      else void this.loadList();
      this.noticeState.set({ kind: 'info', text: `Renamed #${tag.name} to #${renamed.name}.` });
    });
  }

  /** Moves every item of `source` to `target` and removes `source` (the screen has shown "moves N items" and the owner confirmed). */
  mergeTags(source: SaveSphereTag, target: SaveSphereTag): Promise<string | null> {
    if (source.id === target.id) return Promise.resolve('Pick a different tag to merge into.');
    return this.panelAction(`tag:${source.id}`, async () => {
      const merged = await this.port.mergeTags(source.id, target.id);
      await this.reloadTags();
      if (this.filtersState().tag === source.name) this.setFilters({ tag: target.name });
      else void this.loadList();
      this.noticeState.set({ kind: 'info', text: mergeOutcome(source, target, merged.moved) });
    });
  }

  selectTag(name: string | null): void {
    this.setFilters({ tag: name });
  }

  private async reloadTags(): Promise<void> {
    this.applyTags((await this.port.listTags()).tags);
  }

  private applyTags(tags: readonly SaveSphereTag[]): void {
    this.tagsState.set(tags);
    this.tagsStatusState.set('loaded');
  }

  // ---- Item picker (links, wikilinks) ----------------------------------------------------------------------------------------------------------------

  /**
   * Items for a title typeahead: the most recently updated ones for an empty query, else the Hub's search (a title hit counts double, so titles rank first).
   * The open item is left out. Rejects with a `SaveSphereError` (the picker shows it as "could not search", never as "no results").
   */
  async findItems(query: string, excludeId?: string): Promise<readonly PickerCandidate[]> {
    const text = query.trim().slice(0, 256);
    const items = text === ''
      ? (await this.port.listItems({ limit: 9, sort: 'updated', direction: 'desc' })).items
      : (await this.port.search(text, { limit: 9 })).results.map((hit) => hit.item);
    return toPickerCandidates(items, excludeId).slice(0, 8);
  }

  /**
   * The title of a linked item for the editor to draw: a link stores only the ID (PD-273). Null when it cannot be read (gone, or the replica does not hold it). Links to the same item drawn together ask once.
   */
  itemTitle(id: string): Promise<string | null> {
    let asked = this.titleRequests.get(id);
    if (asked === undefined) {
      asked = this.port.getItem(id).then((item) => item.title, () => null).finally(() => this.titleRequests.delete(id));
      this.titleRequests.set(id, asked);
    }
    return asked;
  }

  private readonly titleRequests = new Map<string, Promise<string | null>>();

  // ---- Detail operations -----------------------------------------------------------------------------------------------------------------------------

  /** Opens an item: the record first (a not-found or unreachable Hub is reported for the whole page), then links, backlinks and attachments independently. */
  async openItem(id: string): Promise<void> {
    const request = ++this.detailRequest;
    this.resetDetail();
    this.detailStatusState.set('loading');
    try {
      const item = await this.port.getItem(id);
      if (request !== this.detailRequest) return;
      this.confirmed = item;
      this.detailItemState.set(item);
      this.detailStatusState.set('loaded');
    } catch (error) {
      if (request !== this.detailRequest) return;
      this.detailErrorState.set(mapSaveSphereError(error));
      this.detailStatusState.set('error');
      return;
    }
    void this.loadRelations(id, request);
  }

  closeItem(): void {
    this.detailRequest++;
    this.resetDetail();
  }

  /**
   * A metadata edit (title, pin, archive, tags, collections). It shows at once, the save state goes to `pending upload` (web mode, PD-164), and edits queue:
   * one request is in flight at a time, each at the revision the Hub last confirmed, and edits made meanwhile are coalesced into the next request. A failure
   * keeps the queued edit and the state `failed` until `retrySave` or `discardUnsaved`.
   */
  editMetadata(patch: SaveSphereItemPatch): void {
    if (patchIsEmpty(patch) || this.confirmed === null || !this.detailEditable()) return;
    this.pendingPatch = mergePatches(this.pendingPatch, patch);
    this.pendingCovers++;
    this.detailItemState.update((item) => (item === null ? item : applyPatch(item, patch)));
    this.saveStatusState.update((s) => reduceSaveState(s, { type: 'edit-committed' }, this.saveMode));
    void this.flush();
  }

  retrySave(): void {
    if (this.saveStatusState().state !== 'failed') return;
    this.saveErrorState.set(null);
    this.saveStatusState.update((s) => reduceSaveState(s, { type: 'retry' }, this.saveMode));
    void this.flush();
  }

  /** Drops the edits the Hub did not take and reloads the item from it. */
  async discardUnsaved(): Promise<void> {
    const id = this.confirmed?.id;
    this.pendingPatch = null;
    this.pendingCovers = 0;
    this.saveErrorState.set(null);
    this.saveStatusState.set(INITIAL_SAVE_STATUS);
    if (id !== undefined) await this.openItem(id);
  }

  /** Trash or restore the open item. Edits still unsaved are not carried across (the Hub applies trash to the stored item). */
  async trashOpen(): Promise<void> {
    const item = this.confirmed;
    if (item === null) return;
    if (this.pendingPatch !== null || this.flushing) {
      this.noticeState.set({ kind: 'error', text: 'Wait for the save to finish before moving this to the trash.' });
      return;
    }
    await this.rowAction(item.id, async () => {
      const trashed = await this.port.trashItem(item.id);
      this.adoptConfirmed(trashed);
      this.syncIntoList(trashed);
      this.noticeState.set({ kind: 'info', text: 'Moved to the trash. It can be restored for 30 days.' });
    });
  }

  async restoreOpen(): Promise<void> {
    const item = this.confirmed;
    if (item === null) return;
    await this.rowAction(item.id, async () => {
      const restored = await this.port.restoreItem(item.id);
      this.adoptConfirmed(restored);
      this.syncIntoList(restored);
      this.noticeState.set({ kind: 'info', text: 'Restored.' });
    });
  }

  // ---- Links (Milestone 872) -------------------------------------------------------------------------------------------------------------------------

  /** Authors a `related` or `source` link from the open item to `target` (idempotent on the Hub: the same pair and kind answers the existing link). */
  addLink(target: PickerCandidate, kind: 'related' | 'source', rawLabel: string): Promise<string | null> {
    const from = this.confirmed;
    if (from === null || !this.detailEditable()) return Promise.resolve('Restore this item to change its links.');
    if (target.id === from.id) return Promise.resolve('An item cannot link to itself.');
    const label = normalizeLinkLabel(rawLabel);
    if (label === undefined) return Promise.resolve('A link label is at most 200 characters.');
    return this.panelAction(`link:new`, async () => {
      const link = await this.port.createLink({ fromItemId: from.id, toItemId: target.id, kind, ...(label === null ? {} : { label }) });
      if (this.confirmed?.id !== from.id) return;
      this.linksState.update((section) => ({ ...section, status: 'loaded', data: [...section.data.filter((existing) => existing.id !== link.id), link] }));
      this.linkTitlesState.update((titles) => new Map(titles).set(target.id, target.title));
      this.noticeState.set({ kind: 'info', text: `Linked to "${target.title}".` });
    });
  }

  relabelLink(link: SaveSphereLink, rawLabel: string): Promise<string | null> {
    if (!isEditableLink(link)) return Promise.resolve('Only links you made by hand can be changed here.');
    const label = normalizeLinkLabel(rawLabel);
    if (label === undefined) return Promise.resolve('A link label is at most 200 characters.');
    return this.panelAction(`link:${link.id}`, async () => {
      const updated = await this.port.updateLinkLabel(link.id, label);
      this.linksState.update((section) => ({ ...section, data: section.data.map((existing) => (existing.id === updated.id ? updated : existing)) }));
      this.noticeState.set({ kind: 'info', text: label === null ? 'Link label removed.' : 'Link label saved.' });
    });
  }

  removeLink(link: SaveSphereLink): Promise<string | null> {
    if (!isEditableLink(link)) return Promise.resolve('Only links you made by hand can be removed here.');
    return this.panelAction(`link:${link.id}`, async () => {
      await this.port.deleteLink(link.id);
      this.linksState.update((section) => ({ ...section, data: section.data.filter((existing) => existing.id !== link.id) }));
      this.noticeState.set({ kind: 'info', text: 'Link removed.' });
    });
  }

  // ---- Attachments and uploads (Milestone 872, chunk B) ------------------------------------------------------------------------------------------------

  /** Adds a file to the open note: the SS1 resumable upload, then the Hub adopts it as an attachment. A job per file; several may run at once. */
  uploadAttachment(file: File): void {
    const item = this.confirmed;
    if (item === null || !this.detailEditable()) {
      this.noticeState.set({ kind: 'error', text: 'Restore this item before adding files to it.' });
      return;
    }
    if (item.type !== 'note') {
      this.noticeState.set({ kind: 'error', text: 'A file item holds only its own file.' });
      return;
    }
    this.startUpload(file, { kind: 'attachment', itemId: item.id });
  }

  /** Creates a File item from a file: upload, then `POST /items` with the finished upload (PD-156). The job's `resultItemId` is the new item. */
  createFileItem(file: File): void {
    this.startUpload(file, { kind: 'file-item' });
  }

  /** The Hub filters by title; a desktop replica does not. */
  readonly canFilterByTitle = this.port.replica === undefined;

  /** Unfinished uploads can be listed and resumed only on Hub web. */
  readonly canListOpenUploads = this.port.listOpenUploads !== undefined;

  /** The Hub's unfinished sessions that no job on this page is already carrying. */
  async openUploads(): Promise<readonly UploadOpenSession[]> {
    const sessions = (await this.port.listOpenUploads?.()) ?? [];
    const carried = new Set(this.uploadsState().filter((job) => job.phase !== 'cancelled').map((job) => job.uploadId));
    return sessions.filter((session) => !carried.has(session.uploadId));
  }

  /** Resumes an unfinished session with the same file picked again, ending as a File item. Returns a sentence when it was refused, else null. */
  async resumeOpenUpload(session: UploadOpenSession, file: File): Promise<string | null> {
    try {
      if ((await this.port.matchesOpenUpload?.(file, session)) !== true) return `${file.name} is not the file that upload was started from. Pick the same file, or discard the upload.`;
    } catch (error) {
      return mapSaveSphereError(error).message;
    }
    this.startUpload(file, { kind: 'file-item' }, session.uploadId);
    return null;
  }

  /** Removes an unfinished session and its staged bytes (the screen has asked for confirmation). Returns a sentence when it failed, else null. */
  async discardOpenUpload(uploadId: string): Promise<string | null> {
    try {
      await this.port.abortUpload(uploadId);
      return null;
    } catch (error) {
      return mapSaveSphereError(error).message;
    }
  }

  retryUpload(key: string): void {
    const job = this.jobOf(key);
    if (job === undefined || !canRetryUpload(job) || !this.uploadFiles.has(key)) return;
    this.dispatchUpload(key, { type: 'retry' });
    void this.runUpload(key);
  }

  cancelUpload(key: string): void {
    const job = this.jobOf(key);
    if (job === undefined || !canCancelUpload(job)) return;
    this.uploadControllers.get(key)?.abort();
    this.dispatchUpload(key, { type: 'cancel' });
    // Best effort: the Hub removes the staged bytes of a session nobody will finish (it also expires one on its own).
    if (job.uploadId !== null) void this.port.abortUpload(job.uploadId).catch(() => undefined);
    this.noticeState.set({ kind: 'info', text: describeUpload({ ...job, phase: 'cancelled' }) + '.' });
  }

  dismissUpload(key: string): void {
    const job = this.jobOf(key);
    if (job === undefined || !canDismissUpload(job)) return;
    this.uploadFiles.delete(key);
    this.uploadControllers.delete(key);
    this.uploadsState.update((jobs) => jobs.filter((existing) => existing.key !== key));
  }

  /** Soft-removes an attachment (the file stays on the Hub and can be restored). An original cannot be removed alone: said here, no request made. */
  trashAttachment(attachment: SaveSphereAttachment): Promise<void> {
    if (attachment.role === 'original') {
      this.noticeState.set({ kind: 'error', text: ORIGINAL_CANNOT_BE_REMOVED });
      return Promise.resolve();
    }
    return this.rowAction(`attachment:${attachment.id}`, async () => {
      const updated = await this.port.trashAttachment(attachment.itemId, attachment.id);
      this.replaceAttachment(updated);
      this.noticeState.set({ kind: 'info', text: `Removed ${updated.name}. Turn on Show removed to restore it.` });
    });
  }

  restoreAttachment(attachment: SaveSphereAttachment): Promise<void> {
    return this.rowAction(`attachment:${attachment.id}`, async () => {
      const updated = await this.port.restoreAttachment(attachment.itemId, attachment.id);
      this.replaceAttachment(updated);
      this.noticeState.set({ kind: 'info', text: `Restored ${updated.name}.` });
    });
  }

  /** An attachment added outside the files panel (an image pasted into the note body, Milestone 972): shown with the note's files when that note is the open one. */
  adoptAttachment(attachment: SaveSphereAttachment): void {
    this.replaceAttachment(attachment);
  }

  private replaceAttachment(attachment: SaveSphereAttachment): void {
    if (this.confirmed?.id !== attachment.itemId) return;
    this.attachmentsState.update((section) => ({
      ...section,
      status: 'loaded',
      data: section.data.some((existing) => existing.id === attachment.id)
        ? section.data.map((existing) => (existing.id === attachment.id ? attachment : existing))
        : [...section.data, attachment],
    }));
  }

  private jobOf(key: string): UploadJob | undefined {
    return this.uploadsState().find((job) => job.key === key);
  }

  private dispatchUpload(key: string, event: UploadEvent): void {
    this.uploadsState.update((jobs) => jobs.map((job) => (job.key === key ? reduceUpload(job, event) : job)));
  }

  private startUpload(file: File, purpose: UploadPurpose, uploadId: string | null = null): void {
    const problem = validateUploadFile(file);
    if (problem !== null) {
      this.noticeState.set({ kind: 'error', text: problem });
      return;
    }
    this.noticeState.set(null);
    const key = `upload-${++this.uploadSeq}`;
    this.uploadFiles.set(key, file);
    this.uploadsState.update((jobs) => [...jobs, { ...createUploadJob(key, purpose, file), uploadId }]);
    void this.runUpload(key);
  }

  /** One pass of a job: transfer (a resume when a session is known), then adopt the upload. Cancel and a failure end it through the reducer. */
  private async runUpload(key: string): Promise<void> {
    const file = this.uploadFiles.get(key);
    const start = this.jobOf(key);
    if (file === undefined || start === undefined) return;
    const controller = new AbortController();
    this.uploadControllers.set(key, controller);
    try {
      const uploaded = await this.port.uploadFile(file, {
        ...(start.uploadId === null ? {} : { uploadId: start.uploadId }),
        signal: controller.signal,
        onSession: (uploadId) => this.dispatchUpload(key, { type: 'session', uploadId }),
        onProgress: (progress) => this.dispatchUpload(key, { type: 'progress', receivedBytes: progress.receivedBytes }),
      });
      if (controller.signal.aborted) return;
      this.dispatchUpload(key, { type: 'uploaded' });
      const purpose = start.purpose;
      if (purpose.kind === 'attachment') {
        const attachment = await this.port.addAttachment(purpose.itemId, { uploadId: uploaded.uploadId });
        this.replaceAttachment(attachment);
        this.dispatchUpload(key, { type: 'done' });
        this.noticeState.set({ kind: 'info', text: `Added ${attachment.name}.` });
      } else {
        const created = await this.port.createItem({ type: 'file', file: { uploadId: uploaded.uploadId } });
        // The new item belongs wherever the current filters would put it: ask the Hub again rather than guess.
        void this.loadList();
        this.dispatchUpload(key, { type: 'done', itemId: created.id });
        this.noticeState.set({ kind: 'info', text: `Created the file item ${created.title}.` });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const mapped = mapSaveSphereError(error);
      const job = this.jobOf(key);
      // A dropped network keeps the Hub's session, so Retry continues it; any other refusal means starting over.
      this.dispatchUpload(key, { type: 'failed', message: mapped.message, resumable: mapped.kind === 'unreachable' && job?.uploadId !== null });
      this.noticeState.set({ kind: 'error', text: job === undefined ? mapped.message : `Could not add ${job.fileName}. ${mapped.message}` });
    } finally {
      if (this.uploadControllers.get(key) === controller) this.uploadControllers.delete(key);
    }
  }

  // ---- History (Milestone 873, chunk B; PD-165, PD-166, PD-170) -----------------------------------------------------------------------------------------

  /** Loads the first page of the open item's versions (also the Refresh). A trashed item still lists its history; it just cannot be restored from. */
  async loadHistory(): Promise<void> {
    const id = this.confirmed?.id;
    if (id === undefined || !this.historyAvailable) return;
    const request = ++this.historyRequest;
    this.historyStatusState.set('loading');
    this.historyErrorState.set(null);
    try {
      const page = await this.port.history(id, { limit: 50 });
      if (request !== this.historyRequest) return;
      this.historyVersionsState.set(page.versions);
      this.historyCursorState.set(page.nextCursor);
      this.historyStatusState.set('loaded');
      // A pick that is no longer in the list (thinned away meanwhile) cannot be compared.
      const known = new Set(page.versions.map((version) => version.id));
      const kept = this.historySelectionState().filter((picked) => known.has(picked));
      if (kept.length !== this.historySelectionState().length) this.applySelection(kept);
    } catch (error) {
      if (request !== this.historyRequest) return;
      this.historyVersionsState.set([]);
      this.historyCursorState.set(null);
      this.historyErrorState.set(mapSaveSphereError(error));
      this.historyStatusState.set('error');
    }
  }

  async loadMoreHistory(): Promise<void> {
    const id = this.confirmed?.id;
    const cursor = this.historyCursorState();
    if (id === undefined || cursor === null || this.historyLoadingMoreState()) return;
    const request = this.historyRequest;
    this.historyLoadingMoreState.set(true);
    try {
      const page = await this.port.history(id, { limit: 50, cursor });
      if (request !== this.historyRequest) return;
      this.historyVersionsState.update((versions) => [...versions, ...page.versions.filter((next) => !versions.some((known) => known.id === next.id))]);
      this.historyCursorState.set(page.nextCursor);
    } catch (error) {
      if (request === this.historyRequest) this.historyNoticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
    } finally {
      this.historyLoadingMoreState.set(false);
    }
  }

  /** Picks or unpicks a version for comparing. One pick compares it with the current state, two compare each other (older to newer). */
  toggleHistoryVersion(id: string): void {
    this.applySelection(toggleSelection(this.historySelectionState(), id, this.historyVersionsState()));
  }

  clearHistorySelection(): void {
    this.applySelection([]);
  }

  private applySelection(selection: readonly string[]): void {
    this.historySelectionState.set(selection);
    void this.compareSelection();
  }

  private async compareSelection(): Promise<void> {
    const request = ++this.compareRequest;
    const id = this.confirmed?.id;
    const ends = compareEnds(this.historySelectionState(), this.historyVersionsState());
    this.compareErrorState.set(null);
    if (id === undefined || ends === null) {
      this.comparisonState.set(null);
      this.compareStatusState.set('idle');
      return;
    }
    this.compareStatusState.set('loading');
    try {
      const result = await this.port.compareVersions(id, ends.from, ends.to);
      if (request !== this.compareRequest || this.confirmed?.id !== id) return;
      this.comparisonState.set(result);
      this.compareStatusState.set('loaded');
    } catch (error) {
      if (request !== this.compareRequest || this.confirmed?.id !== id) return;
      this.comparisonState.set(null);
      this.compareErrorState.set(mapSaveSphereError(error));
      this.compareStatusState.set('error');
    }
  }

  /**
   * Restores a version as a forward edit (PD-166: the Hub writes a `pre-restore` snapshot first, so this is itself undoable and nothing is removed). Refused
   * for a trashed item and, for a metadata revision, while title edits are still on their way (the restore would race them). A document restore reaches the
   * open editor through its live socket (the Hub broadcasts the forward transaction like any other update), so the editor needs no reload; the item record is
   * re-read here because the restore bumps its revision, and the list of versions is re-read because the restore added some.
   */
  async restoreHistoryVersion(versionId: string): Promise<void> {
    const item = this.confirmed;
    const version = this.historyVersionsState().find((known) => known.id === versionId);
    if (item === null || version === undefined || this.restoringState() !== null) return;
    if (!this.detailEditable()) {
      this.historyNoticeState.set({ kind: 'error', text: 'Restore this item from the trash before restoring one of its versions.' });
      return;
    }
    if (version.source === 'metadata' && (this.pendingPatch !== null || this.flushing)) {
      this.historyNoticeState.set({ kind: 'error', text: 'Wait for the save to finish before restoring a metadata revision.' });
      return;
    }
    this.historyNoticeState.set(null);
    this.restoringState.set(versionId);
    try {
      const response = await this.port.restoreVersion(item.id, versionId);
      if (this.confirmed?.id !== item.id) return;
      this.historyNoticeState.set({ kind: 'info', text: describeRestore(toVersionRow(version), response) });
      this.applySelection([]);
      if (response.changed) {
        await this.refreshConfirmedItem(item.id);
        await this.loadHistory();
      }
    } catch (error) {
      if (this.confirmed?.id === item.id) this.historyNoticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
    } finally {
      if (this.confirmed?.id === item.id || this.confirmed === null) this.restoringState.set(null);
    }
  }

  /** Saves the open note as it is now under a name (Milestone 1090). Answers whether it was saved; the notice says why not. */
  async nameCurrentVersion(label: string): Promise<boolean> {
    const item = this.confirmed;
    const name = label.trim();
    if (item === null || name === '' || !this.detailEditable()) return false;
    this.historyNoticeState.set(null);
    try {
      await this.port.nameVersion(item.id, name);
      if (this.confirmed?.id !== item.id) return true;
      this.historyNoticeState.set({ kind: 'info', text: 'Saved this version with its name.' });
      await this.loadHistory();
      return true;
    } catch (error) {
      if (this.confirmed?.id === item.id) this.historyNoticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
      return false;
    }
  }

  dismissHistoryNotice(): void {
    this.historyNoticeState.set(null);
  }

  /** Re-reads the item after something changed it behind the store's back (a restore). A failure leaves what is shown; the next open reads it again. */
  private async refreshConfirmedItem(id: string): Promise<void> {
    try {
      const fresh = await this.port.getItem(id);
      if (this.confirmed?.id !== id) return;
      this.adoptConfirmed(fresh);
      this.syncIntoList(fresh);
    } catch {
      // The restore itself succeeded and was announced; a failed re-read must not turn that into an error.
    }
  }

  /**
   * Re-reads the open item, its links and its history after an accepted AI organization suggestion or its undo (Milestone 1032): the title and tags show at once, an AI link appears and the new "AI" revision is in the
   * history. It reuses the live-refresh path (edits in flight are kept and applied on top), and nothing on the page resets: the detail is not put back to loading.
   */
  async refreshAfterOrganization(): Promise<void> {
    const id = this.confirmed?.id;
    if (id === undefined) return;
    await this.refreshOpenItem();
    if (this.detailStatusState() === 'loaded') void this.loadRelations(id, this.detailRequest, { silent: true });
    if (this.historyAvailable && this.confirmed?.id === id) await this.loadHistory();
  }

  async loadHistorySettings(): Promise<void> {
    if (!this.historyAvailable) return;
    this.historySettingsState.update((state) => ({ ...state, status: 'loading', error: null }));
    try {
      const data = await this.port.getHistorySettings();
      this.historySettingsState.update((state) => ({ ...state, status: 'loaded', data }));
    } catch (error) {
      this.historySettingsState.update((state) => ({ ...state, status: 'error', error: mapSaveSphereError(error) }));
    }
  }

  /** Saves the tier days. Answers `null` on success or the sentence to show beside the control (the floors first, then whatever the Hub itself refused with). */
  async saveHistorySettings(draft: HistoryDaysDraft): Promise<string | null> {
    const current = this.historySettingsState();
    if (current.data === null || current.saving) return null;
    const check = checkHistoryDays(draft, current.data.limits);
    if (!check.ok) return check.errors.join(' ');
    this.historySettingsState.update((state) => ({ ...state, saving: true }));
    try {
      const data = await this.port.setHistorySettings({ keepAllDays: check.keepAllDays, dailyUntilDays: check.dailyUntilDays });
      this.historySettingsState.update((state) => ({ ...state, data, saving: false }));
      this.historyNoticeState.set({ kind: 'info', text: 'History settings saved. Anything older than the new tiers is thinned at the next daily run.' });
      return null;
    } catch (error) {
      this.historySettingsState.update((state) => ({ ...state, saving: false }));
      return mapSaveSphereError(error).message;
    }
  }

  private resetHistory(): void {
    this.historyRequest++;
    this.compareRequest++;
    this.historyVersionsState.set([]);
    this.historyCursorState.set(null);
    this.historyStatusState.set('idle');
    this.historyErrorState.set(null);
    this.historyLoadingMoreState.set(false);
    this.historySelectionState.set([]);
    this.comparisonState.set(null);
    this.compareStatusState.set('idle');
    this.compareErrorState.set(null);
    this.restoringState.set(null);
    this.historyNoticeState.set(null);
  }

  // ---- The local replica: live refresh and refused changes (Milestone 878, chunk B2) ------------------------------------------------------------------

  constructor() {
    const unsubscribe = this.port.replica?.subscribe((event) => this.onReplicaEvent(event));
    if (unsubscribe !== undefined) {
      inject(DestroyRef).onDestroy(() => {
        unsubscribe();
        clearTimeout(this.liveTimer);
        this.liveEvents = [];
      });
    }
  }

  /**
   * A replica event (a local write, a sync step, a status change) arrives: it is collected for a short pause so a burst (a sync pulling 200 items, an editor writing
   * every keystroke) reloads once. The wait restarts with each event but never passes `LIVE_REFRESH_MAX_WAIT_MS`.
   */
  private onReplicaEvent(event: SaveSphereReplicaEvent): void {
    const now = Date.now();
    if (this.liveEvents.length === 0) this.liveFirstAt = now;
    this.liveEvents.push(event);
    clearTimeout(this.liveTimer);
    const wait = Math.max(0, Math.min(LIVE_REFRESH_DELAY_MS, this.liveFirstAt + LIVE_REFRESH_MAX_WAIT_MS - now));
    this.liveTimer = setTimeout(() => this.flushLiveRefresh(), wait);
  }

  /** Runs the plan for the events collected so far. Every reload is silent and carries its own stale-answer counter, so a slower answer never overwrites a newer one. */
  flushLiveRefresh(): void {
    clearTimeout(this.liveTimer);
    const events = this.liveEvents;
    this.liveEvents = [];
    if (events.length === 0) return;
    const plan = planRefresh(events, this.confirmed?.id ?? null);
    if (plan.lists) {
      if (this.listStatusState() === 'loaded') void this.loadList({ silent: true });
      if (this.reviewState().status === 'loaded') void this.loadNeedsReview({ silent: true });
      if (this.facetsStatusState() === 'loaded') void this.loadFacets({ silent: true });
    }
    if (plan.search && this.searching() && this.searchStatusState() === 'loaded') void this.runSearch({ silent: true });
    if (plan.openItem) void this.refreshOpenItem();
    const open = this.confirmed?.id;
    if (open !== undefined && this.detailStatusState() === 'loaded') {
      if (plan.relations) void this.loadRelations(open, this.detailRequest, { silent: true });
      else if (plan.attachments) void this.loadRelations(open, this.detailRequest, { scope: 'attachments', silent: true });
    }
    if (plan.failedOps) void this.loadFailedOps();
    if (plan.saveState) void this.refreshSaveState();
  }

  /** Takes the replica's row for the open item (a sync changed it) unless this window has edits in flight, which are applied on top once they settle. */
  private async refreshOpenItem(): Promise<void> {
    const current = this.confirmed;
    if (current === null) return;
    if (this.flushing || this.pendingPatch !== null) {
      this.liveDeferred = true;
      return;
    }
    const request = this.detailRequest;
    try {
      const fresh = await this.port.getItem(current.id);
      if (request !== this.detailRequest || this.confirmed?.id !== current.id || this.flushing || this.pendingPatch !== null) {
        if (request === this.detailRequest && this.confirmed?.id === current.id) this.liveDeferred = true;
        return;
      }
      this.confirmed = fresh;
      this.detailItemState.set(fresh);
    } catch {
      // The item may have gone (purged elsewhere) or the replica is busy: what is shown stays, the next change asks again.
    }
  }

  /** The metadata chip follows the replica: `locally saved`, then `pending upload`, then `saved to Hub` as the Agent syncs, without reopening the item. */
  private async refreshSaveState(): Promise<void> {
    const facet = this.port.replica;
    const id = this.confirmed?.id;
    if (facet === undefined || id === undefined) return;
    const busy = (): boolean => this.flushing || this.pendingPatch !== null || this.saveErrorState() !== null;
    if (busy()) return;
    const request = this.detailRequest;
    try {
      const status = await facet.saveStatus(id);
      if (request !== this.detailRequest || this.confirmed?.id !== id || busy()) return;
      this.saveStatusState.set(status);
    } catch {
      // No answer: the chip keeps its last honest state.
    }
  }

  /** Reads the changes the Hub refused. Hosts without a replica have none. */
  async loadFailedOps(): Promise<void> {
    const facet = this.port.replica;
    if (facet === undefined) return;
    const request = ++this.failedOpsRequest;
    try {
      const data = await facet.listFailedOps();
      if (request === this.failedOpsRequest) this.failedOpsState.set({ status: 'loaded', data, error: null });
    } catch (error) {
      if (request === this.failedOpsRequest) this.failedOpsState.set({ status: 'error', data: [], error: mapSaveSphereError(error) });
    }
  }

  /** Dismisses one refused change (the replica already showed the Hub's version again; a refused new note leaves the device). */
  async dismissFailedOp(opId: string): Promise<void> {
    const facet = this.port.replica;
    if (facet === undefined || this.busyState().has(`op:${opId}`)) return;
    this.busyState.update((s) => new Set(s).add(`op:${opId}`));
    try {
      await facet.dismissOp(opId);
      this.failedOpsState.update((s) => ({ ...s, data: s.data.filter((op) => op.opId !== opId) }));
      this.noticeState.set({ kind: 'info', text: 'Dismissed.' });
      void this.loadFailedOps();
      if (this.listStatusState() === 'loaded') void this.loadList({ silent: true });
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
    } finally {
      this.busyState.update((s) => {
        const next = new Set(s);
        next.delete(`op:${opId}`);
        return next;
      });
    }
  }

  /** Asks the replica to sync now (the retry for a failed run or for edits that are still waiting). */
  async retrySync(): Promise<void> {
    const facet = this.port.replica;
    if (facet === undefined) return;
    try {
      await facet.syncNow();
      this.noticeState.set({ kind: 'info', text: 'Sync requested. Edits upload when the Hub is reachable.' });
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
    }
  }

  // ---- Internals -----------------------------------------------------------------------------------------------------------------------------------------

  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.pendingPatch !== null && this.saveStatusState().state !== 'failed') {
        const base = this.confirmed;
        if (base === null) break;
        const patch = this.pendingPatch;
        const covers = this.pendingCovers;
        this.pendingPatch = null;
        this.pendingCovers = 0;
        this.saveStatusState.update((s) => reduceSaveState(s, { type: 'upload-started' }, this.saveMode));
        try {
          const result = await this.port.updateItem(base.id, { basedOnRevision: base.revision, patch, base: metaOf(base) });
          this.syncIntoList(result.item);
          if (this.confirmed?.id !== base.id) return; // another item was opened meanwhile; its state is not ours to touch
          this.confirmed = result.item;
          this.detailItemState.set(applyPatch(result.item, this.pendingPatch));
          this.saveStatusState.update((s) => reduceSaveState(s, { type: 'upload-acked', covered: covers }, this.saveMode));
          // A desktop write only reached the local replica: say `locally saved` (or `failed`) until the Hub has it, never `saved to Hub` (PD-164).
          if (result.replicaState !== undefined && result.replicaState !== 'synced' && this.saveStatusState().state === 'saved-to-hub') {
            this.saveStatusState.set({ state: result.replicaState === 'failed' ? 'failed' : 'locally-saved', outstanding: 1 });
          }
          const words = describeUpdateStatus(result);
          if (words !== null) this.noticeState.set({ kind: 'info', text: words });
          if (result.status === 'conflict-copied') void this.loadNeedsReview();
        } catch (error) {
          if (this.confirmed?.id !== base.id) return;
          this.pendingPatch = mergePatches(patch, this.pendingPatch ?? {});
          this.pendingCovers += covers;
          this.saveErrorState.set(mapSaveSphereError(error));
          this.saveStatusState.update((s) => reduceSaveState(s, { type: 'upload-failed' }, this.saveMode));
        }
      }
    } finally {
      this.flushing = false;
      if (this.liveDeferred) {
        // A sync changed the open item while this window's edits were in flight: take the replica's row now that they have settled.
        this.liveDeferred = false;
        void this.refreshOpenItem();
        void this.refreshSaveState();
      }
    }
  }

  private resetDetail(): void {
    this.confirmed = null;
    this.pendingPatch = null;
    this.pendingCovers = 0;
    this.detailItemState.set(null);
    this.detailStatusState.set('idle');
    this.detailErrorState.set(null);
    this.linksState.set(emptySection());
    this.backlinksState.set(emptySection());
    this.attachmentsState.set(emptySection());
    this.saveStatusState.set(INITIAL_SAVE_STATUS);
    this.saveErrorState.set(null);
    this.resetHistory();
  }

  /** `scope: 'attachments'` reloads only the files; `silent` (a live refresh) leaves what is shown in place and keeps it on a failure. */
  private async loadRelations(id: string, request: number, options: { readonly scope?: 'all' | 'attachments'; readonly silent?: boolean } = {}): Promise<void> {
    const silent = options.silent === true;
    const load = async <T>(call: () => Promise<readonly T[]>, set: (section: Section<T>) => void): Promise<void> => {
      if (!silent) set({ status: 'loading', data: [], error: null });
      try {
        const data = await call();
        if (request === this.detailRequest) set({ status: 'loaded', data, error: null });
      } catch (error) {
        if (request === this.detailRequest && !silent) set({ status: 'error', data: [], error: mapSaveSphereError(error) });
      }
    };
    const loadAttachments = load(async () => (await this.port.listAttachments(id, { trashed: 'any' })).attachments, (s) => this.attachmentsState.set(s));
    if (options.scope === 'attachments') {
      await loadAttachments;
      return;
    }
    await Promise.all([
      load(async () => (await this.port.listLinks(id)).links, (s) => this.linksState.set(s)),
      load(async () => (await this.port.listBacklinks(id, { limit: 50 })).links, (s) => this.backlinksState.set(s)),
      loadAttachments,
    ]);
    if (request === this.detailRequest) await this.resolveLinkTitles(this.linksState().data, request);
  }

  /** Best effort: the titles of the items an outgoing link points at (a link row has only ids). A failure leaves the generic label. */
  private async resolveLinkTitles(links: readonly SaveSphereLink[], request: number): Promise<void> {
    const ids = unknownLinkTargets(links, this.linkTitlesState());
    if (ids.length === 0) return;
    const results = await Promise.allSettled(ids.map((id) => this.port.getItem(id)));
    if (request !== this.detailRequest) return;
    const next = new Map(this.linkTitlesState());
    for (const result of results) if (result.status === 'fulfilled') next.set(result.value.id, result.value.title);
    this.linkTitlesState.set(next);
  }

  private adoptConfirmed(item: SaveSphereItem): void {
    if (this.confirmed?.id !== item.id) return;
    this.confirmed = item;
    this.detailItemState.set(applyPatch(item, this.pendingPatch));
  }

  /**
   * A new item has no row yet, and `syncIntoList` only replaces or drops rows: the Hub (or replica) is asked again, so the item lands where the current view,
   * filters and order put it. A list not loaded yet reads it on first visit; one still loading is asked again, because its answer may predate the item.
   */
  private addToList(): void {
    const status = this.listStatusState();
    if (status !== 'idle') void this.loadList({ silent: status === 'loaded' });
  }

  /** Keeps the shown list right after an edit: updated in place while it still belongs to the view, dropped when it no longer does. */
  private syncIntoList(item: SaveSphereItem): void {
    const view = this.filtersState().view;
    this.itemsState.update((items) => (itemMatchesView(item, view) ? replaceItem(items, item) : removeItem(items, item.id)));
    this.reviewState.update((s) => (item.needsReview ? { ...s, data: replaceItem(s.data, item) } : { ...s, data: removeItem(s.data, item.id) }));
  }

  /** An item that left the library by another route (Move to vault): every list that still shows it drops it, and the open detail closes. */
  forgetItem(id: string): void {
    this.itemsState.update((items) => removeItem(items, id));
    this.reviewState.update((s) => ({ ...s, data: removeItem(s.data, id) }));
    this.searchHitsState.update((hits) => hits.filter((hit) => hit.item.id !== id));
    if (this.confirmed?.id === id) this.closeItem();
  }

  private afterRowEdit(item: SaveSphereItem, status: string, words: string): void {
    this.syncIntoList(item);
    this.adoptConfirmed(item);
    this.noticeState.set({ kind: 'info', text: status === 'unchanged' ? 'Nothing changed.' : words });
  }

  /** Runs a panel action under a busy key and answers `null` or the fixed sentence of the failure (the caller shows it next to the control). */
  private async panelAction(key: string, action: () => Promise<void>): Promise<string | null> {
    if (this.offline()) return OFFLINE_READ_ONLY;
    if (this.busyState().has(key)) return null;
    this.noticeState.set(null);
    this.busyState.update((s) => new Set(s).add(key));
    try {
      await action();
      return null;
    } catch (error) {
      return mapSaveSphereError(error).message;
    } finally {
      this.busyState.update((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
    }
  }

  private async rowAction(id: string, action: () => Promise<void>): Promise<void> {
    if (this.offline()) {
      this.noticeState.set({ kind: 'error', text: OFFLINE_READ_ONLY });
      return;
    }
    if (this.busyState().has(id)) return;
    this.noticeState.set(null);
    this.busyState.update((s) => new Set(s).add(id));
    try {
      await action();
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
    } finally {
      this.busyState.update((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
  }
}

/** The parent of a collection in the tree: its parent's id, null for a root (or when it is not in the tree). */
function parentIdOf(tree: readonly SaveSphereCollectionNode[], id: string): string | null {
  return findNode(tree, id)?.parentId ?? null;
}
