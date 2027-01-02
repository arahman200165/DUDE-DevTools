import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { Component, ElementRef, HostListener, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { SAVESPHERE_PURGE_MAX_ITEMS, type SaveSphereItem, type SaveSphereSummaryTarget } from '@dude-devtools/contracts/hub';
import { nodeDepth } from '../../../core/savesphere/savesphere-collections';
import { failedOpView } from '../../../core/savesphere/savesphere-conflicts';
import {
  SAVESPHERE_VIEWS, activeFilterCount, type SaveSphereFilters, type SaveSphereTypeFilter, type SaveSphereView,
} from '../../../core/savesphere/savesphere-filters';
import { searchIgnoredFilters, SEARCH_QUERY_MAX, type SearchDateField } from '../../../core/savesphere/savesphere-search';
import { SaveSphereCaptureStore } from '../../../core/savesphere/savesphere-capture.store';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereTrashStore } from '../../../core/savesphere/savesphere-trash.store';
import { Disclosure } from '../../../shared/components/disclosure/disclosure';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereCaptureBox } from '../savesphere-capture-box/savesphere-capture-box';
import { SaveSphereDropZone } from '../savesphere-drop-zone/savesphere-drop-zone';
import { SaveSphereCollectionsPanel } from '../savesphere-collections-panel/savesphere-collections-panel';
import { SaveSphereItemRow } from '../savesphere-item-row/savesphere-item-row';
import { SaveSpherePurgePanel } from '../savesphere-purge-panel/savesphere-purge-panel';
import { SaveSphereSearchResults } from '../savesphere-search-results/savesphere-search-results';
import { SaveSphereUploadList } from '../savesphere-upload-list/savesphere-upload-list';
import { SaveSphereUnfinishedUploads } from '../savesphere-unfinished-uploads/savesphere-unfinished-uploads';
import { SaveSphereNotice } from '../savesphere-notice/savesphere-notice';
import { SaveSphereTagsPanel } from '../savesphere-tags-panel/savesphere-tags-panel';
import { SaveSphereStructureStore } from '../types/structure.store';
import { SaveSphereTypePicker } from '../types/savesphere-type-picker/savesphere-type-picker';
import { SaveSphereTypesPage } from '../types/savesphere-types-page/savesphere-types-page';
import { SaveSphereSaveSearch } from '../searches/savesphere-save-search/savesphere-save-search';
import { SaveSphereSearchRun } from '../searches/savesphere-search-run/savesphere-search-run';
import { SaveSphereSearchesPanel } from '../searches/savesphere-searches-panel/savesphere-searches-panel';
import { SaveSphereSearchesStore } from '../searches/searches.store';
import { SaveSphereViewsPage } from '../views/savesphere-views-page/savesphere-views-page';
import { SaveSphereQuickAdd } from '../tasks/savesphere-quick-add/savesphere-quick-add';
import { SaveSphereSummaryPanel } from '../summaries/savesphere-summary-panel';
import { SAVESPHERE_SHARING } from '../sharing/sharing.token';

/**
 * `/savesphere` -- the SaveSphere list (shell exception #15, `shell/AGENTS.md`): the library, archived and trash views, the filter bar (type, tag, collection,
 * pinned, needs review), a Notebooks and tags rail (Milestone 872: browse, filter and organize by collection and tag), a Needs review list (PD-160) and keyset "Load more".
 * Chunk B adds the search box (debounced; `/` focuses it when no field is focused, like Browse Tools; results replace the list while there is a query and share the
 * filter bar, plus a date range) and "New file item" (a picked file is uploaded and becomes a File item, PD-156). Reads and writes only through `SaveSphereStore`; the route exists only where
 * the `SAVESPHERE` port is available.
 */
@Component({
  selector: 'app-savesphere-list',
  imports: [Disclosure, RouterLink, SaveSphereCaptureBox, SaveSphereDropZone, StatusGlyph, SaveSphereItemRow, SaveSphereNotice, SaveSphereCollectionsPanel, SaveSphereTagsPanel, SaveSphereSearchResults, SaveSphereUploadList, SaveSphereUnfinishedUploads, SaveSpherePurgePanel, SaveSphereTypePicker, SaveSphereTypesPage, SaveSphereViewsPage, SaveSphereSearchesPanel, SaveSphereSearchRun, SaveSphereSaveSearch, SaveSphereQuickAdd, SaveSphereSummaryPanel],
  templateUrl: './savesphere-list.html',
})
export class SaveSphereList {
  protected readonly store = inject(SaveSphereStore);
  protected readonly trashStore = inject(SaveSphereTrashStore);
  /** Saved searches and smart collections (32-SS5, Milestone 1013): the open one replaces the list in the main column; its UI is a deferred, lazy chunk. */
  protected readonly searches = inject(SaveSphereSearchesStore);
  /** Capture (the box and the drop zone) exists on Hub web only (`capabilities.inbox`). */
  protected readonly canCapture = inject(SaveSphereCaptureStore).available;
  protected readonly canGraph = this.canCapture || inject(SAVESPHERE).capabilities.graphLocal === true;
  /** Types are defined on the Hub: a desktop replica holds them read only, so the Types page is not offered there (Milestone 1021). */
  protected readonly structure = inject(SaveSphereStructureStore);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  /** The Sharing screen (32-SS6): Hub web only. */
  protected readonly canManageSharing = inject(SAVESPHERE_SHARING) !== null;

  protected readonly views = SAVESPHERE_VIEWS;
  protected readonly filterCount = computed(() => activeFilterCount(this.store.filters()));
  protected readonly creating = signal(false);
  /** Quick add of a task (32-SS5, Milestone 1015) opens under the capture box; it is a deferred, lazy chunk. */
  protected readonly quickAddOpen = signal(false);
  /** The Types page (32-SS5, Milestone 1009) replaces the list while open; it is a deferred, lazy chunk. */
  protected readonly typesOpen = signal(false);
  /** The Views workspace (32-SS5, Milestone 1011) replaces the list while open; it is a deferred, lazy chunk. */
  protected readonly viewsOpen = signal(false);
  /** The Notebooks and tags rail; open by default, collapsible so the list can use the whole width. */
  protected readonly railOpen = signal(true);
  private readonly region = viewChild<ElementRef<HTMLElement>>('region');
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('searchBox');
  private readonly results = viewChild(SaveSphereSearchResults);

  /**
   * The notebook or collection the list is filtered to, as a summary target (32-SS5, Milestone 1037): a ROOT collection is a notebook, a nested one a collection. Hub web, and a desktop with the owner bridge; a smart collection (a saved
   * search) has no stored members to summarize, so it gets none. The panel is a deferred, lazy chunk that reads nothing until it is opened.
   */
  private readonly canSummarize = inject(HUB_ADMIN).summarize !== undefined;
  protected readonly summaryTarget = computed<SaveSphereSummaryTarget | null>(() => {
    const id = this.store.filters().collectionId;
    if (!(this.canCapture || this.canSummarize) || id === null || this.searches.smartIds().has(id)) return null;
    const depth = nodeDepth(this.store.collectionTree(), id);
    return depth === null ? null : { kind: depth === 1 ? 'notebook' : 'collection', id };
  });
  protected readonly failedOpViews = computed(() => this.store.failedOps().data.map(failedOpView));
  protected readonly queryMax = SEARCH_QUERY_MAX;
  protected readonly purgeMax = SAVESPHERE_PURGE_MAX_ITEMS;
  /** Trash multi-select: only rows on screen count. */
  protected readonly selectedCount = computed(() => this.trashStore.selectedOf(this.store.items()).length);
  protected readonly allSelected = computed(() => this.selectedCount() > 0 && this.selectedCount() === this.store.items().length);
  protected readonly ignoredFilters = computed(() => searchIgnoredFilters(this.store.filters()));
  /** Uploads that create File items (attachment uploads belong to a detail page). */
  protected readonly fileJobs = computed(() => this.store.uploads().filter((job) => job.purpose.kind === 'file-item'));

  constructor() {
    this.store.ensureListLoaded();
    // The palette's "Search notes..." asks for the search box (also when this page is already open); the request is consumed once focus has moved.
    effect(() => {
      if (!this.store.searchFocusRequested()) return;
      afterNextRender(() => {
        this.searchBox()?.nativeElement.focus();
        this.store.clearSearchFocusRequest();
      }, { injector: this.injector });
    });
    // Choosing another slice (a filter, a notebook, a tag) leaves the open saved search; opening one does not change the filters, so it is never closed by its own opening.
    let seenFilters = this.store.filters();
    effect(() => {
      const filters = this.store.filters();
      if (filters === seenFilters) return;
      seenFilters = filters;
      untracked(() => this.searches.close());
    });
    // The trash header (counts, retention) is read when the Trash view is shown, never otherwise.
    effect(() => {
      const inTrash = this.store.filters().view === 'trash';
      // Leaving the Trash view drops an open preview: its single-use confirmation must not wait behind another screen.
      untracked(() => (inTrash ? void this.trashStore.loadSummary() : this.trashStore.closePurge()));
      untracked(() => this.trashStore.clearSelection());
    });
  }

  protected setView(view: SaveSphereView): void {
    this.store.setFilters({ view });
  }

  private titleTimer: ReturnType<typeof setTimeout> | undefined;

  /** The title filter asks the Hub after a pause, not on every key. */
  protected onTitle(event: Event): void {
    const title = (event.target as HTMLInputElement).value;
    clearTimeout(this.titleTimer);
    this.titleTimer = setTimeout(() => this.store.setFilters({ title }), 250);
  }

  protected onType(event: Event): void {
    this.store.setFilters({ type: (event.target as HTMLSelectElement).value as SaveSphereTypeFilter });
  }

  protected onTag(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.store.setFilters({ tag: value === '' ? null : value });
  }

  protected onCollection(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = select.value;
    // A smart collection has no stored members to filter by: it opens its own members view instead (and the box goes back to the filter in force).
    if (value !== '' && this.searches.smartIds().has(value)) {
      select.value = this.store.filters().collectionId ?? '';
      this.searches.open({ kind: 'smart', collectionId: value });
      return;
    }
    this.store.setFilters({ collectionId: value === '' ? null : value });
  }

  protected toggle(key: 'pinnedOnly' | 'needsReviewOnly'): void {
    this.store.setFilters({ [key]: !this.store.filters()[key] } as Partial<SaveSphereFilters>);
  }

  // ---- Search ------------------------------------------------------------------------------------------------------------------------------------------

  /** `/` focuses the search box unless the owner is already typing somewhere (the same convention as Browse Tools). */
  @HostListener('document:keydown', ['$event'])
  protected onGlobalKeydown(event: KeyboardEvent): void {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    const active = document.activeElement;
    const typing = active instanceof HTMLElement && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable);
    if (typing) return;
    event.preventDefault();
    this.searchBox()?.nativeElement.focus();
  }

  protected onSearchInput(event: Event): void {
    this.store.setSearchText((event.target as HTMLInputElement).value);
  }

  protected onSearchKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.store.searchNow();
    } else if (event.key === 'ArrowDown') {
      if (this.results()?.focusFirst()) event.preventDefault();
    } else if (event.key === 'Escape' && this.store.searchText() !== '') {
      event.preventDefault();
      this.store.clearSearch();
    }
  }

  protected clearSearch(): void {
    this.store.clearSearch();
    this.searchBox()?.nativeElement.focus();
  }

  protected focusSearch(): void {
    this.searchBox()?.nativeElement.focus();
  }

  protected onDate(key: 'from' | 'to', event: Event): void {
    this.store.setSearchRange({ [key]: (event.target as HTMLInputElement).value });
  }

  protected onDateField(event: Event): void {
    this.store.setSearchRange({ field: (event.target as HTMLSelectElement).value as SearchDateField });
  }

  protected clearDates(): void {
    this.store.setSearchRange({ from: '', to: '' });
  }

  protected pickFiles(event: Event): void {
    const input = event.target as HTMLInputElement;
    for (const file of Array.from(input.files ?? [])) this.store.createFileItem(file);
    input.value = '';
  }

  protected async newNote(): Promise<void> {
    if (this.creating()) return;
    this.creating.set(true);
    try {
      const item = await this.store.createNote();
      if (item !== null) await this.router.navigate(['/savesphere', item.id]);
    } finally {
      this.creating.set(false);
    }
  }

  protected async newCanvas(): Promise<void> {
    if (this.creating()) return;
    this.creating.set(true);
    try {
      const item = await this.store.createCanvas();
      if (item !== null) await this.router.navigate(['/savesphere', item.id, 'canvas']);
    } finally {
      this.creating.set(false);
    }
  }

  /** A row that leaves the list takes the focused button with it; focus then moves to the list region instead of falling to the page. */
  protected async act(action: Promise<void>): Promise<void> {
    const before = document.activeElement;
    await action;
    afterNextRender(() => {
      if (before === null || !before.isConnected) this.region()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected pin(item: SaveSphereItem): Promise<void> {
    return this.act(this.store.setPinned(item, !item.pinned));
  }

  protected archive(item: SaveSphereItem): Promise<void> {
    return this.act(this.store.setArchived(item, !item.archived));
  }

  protected trash(item: SaveSphereItem): Promise<void> {
    return this.act(this.store.trash(item));
  }

  protected async restore(item: SaveSphereItem): Promise<void> {
    await this.act(this.store.restore(item));
    void this.trashStore.loadSummary();
  }

  /** Delete permanently is never a one-click delete: it opens the same previewed, acknowledged, step-up purge flow as the bulk button. */
  protected purge(item: SaveSphereItem): void {
    void this.trashStore.startPurgeOf(item);
  }

  protected toggleAll(event: Event): void {
    if ((event.target as HTMLInputElement).checked) this.trashStore.selectAll(this.store.items());
    else this.trashStore.clearSelection();
  }

  /** Opens the same purge preview for the ticked rows; nothing is deleted here. */
  protected purgeSelected(): void {
    void this.trashStore.purgeSelected(this.store.items());
  }

  protected resolve(item: SaveSphereItem): Promise<void> {
    return this.act(this.store.resolveReview(item));
  }

  protected isBusy(id: string): boolean {
    // A cached copy is read-only: every row action stays disabled while it is shown.
    return this.store.offline() || this.store.busyIds().has(id);
  }

  protected readonly trackId = (_: number, item: SaveSphereItem): string => item.id;
}
