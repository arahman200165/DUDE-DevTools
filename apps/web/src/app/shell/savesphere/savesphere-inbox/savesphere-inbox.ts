import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { SaveSphereInboxEntry, SaveSphereInboxTab } from '@dude-devtools/contracts/hub';
import {
  CHANNEL_LABELS, DESKTOP_SUGGESTIONS_REVIEW_TEXT, DESKTOP_SUGGESTIONS_SLOT, INBOX_TABS, SNOOZE_CHOICES, badgeLabel, badgeText, moveActive, parseTagList, snoozeUntil,
  type InboxChannelFilter, type InboxTypeFilter, type SnoozeChoice,
} from '../../../core/savesphere/savesphere-inbox';
import { SaveSphereInboxStore } from '../../../core/savesphere/savesphere-inbox.store';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereCaptureBox } from '../savesphere-capture-box/savesphere-capture-box';
import { SaveSphereDropZone } from '../savesphere-drop-zone/savesphere-drop-zone';
import { SaveSphereCaptureQueue } from '../savesphere-capture-queue/savesphere-capture-queue';
import { SaveSphereInboxRow } from '../savesphere-inbox-row/savesphere-inbox-row';
import { SaveSphereInboxSuggestions } from '../inbox-suggestions/savesphere-inbox-suggestions';
import { SaveSphereNotice } from '../savesphere-notice/savesphere-notice';
import { SaveSphereMoveItemsPanel } from '../types/savesphere-move-items-panel/savesphere-move-items-panel';
import { sourceOfSelection } from '../types/move-model';
import { SaveSphereBulkPropertyPanel } from '../properties/savesphere-bulk-property-panel/savesphere-bulk-property-panel';
import { SaveSphereFilingGuard } from '../sharing/savesphere-filing-guard';
import { SharingMarksStore } from '../sharing/sharing-marks.store';

/**
 * `/savesphere/inbox` -- the SaveSphere inbox (32-SS3, Milestone 899; shell exception #15, `shell/AGENTS.md`; PD-183, PD-185): everything captured and not yet triaged, newest first, with the
 * tabs All, Needs review and Duplicates, a Snoozed filter, type and source filters, "Waiting to upload" (the browser's own capture queue, above the list), a bulk bar (file into a notebook, tag,
 * archive, trash, Done, snooze) and keyboard operation (j and k or the arrows move between rows, Enter opens, x selects, e marks done). Reads and writes only through `SaveSphereInboxStore` and
 * `SaveSphereStore` (collections for "File into"). The result of a bulk action is said once in a polite live region. Hub-live on Hub web: an unreachable Hub is an error state with Retry. On a desktop (Milestone 1022,
 * PD-261, `store.local`) it is the replica's own inbox, offline-first: no capture box, drop zone, waiting-to-upload list, source filter or move-to-type; it adds "To task", a per-row snooze, the keys s, t, f and l, and a
 * suggestions slot that says AI suggestions are made on the Hub and are not copied here (Milestone 1042: proposals are Hub-only and owner-only; nothing is read, counted or called here).
 */
@Component({
  selector: 'app-savesphere-inbox',
  imports: [RouterLink, StatusGlyph, SaveSphereCaptureBox, SaveSphereDropZone, SaveSphereCaptureQueue, SaveSphereInboxRow, SaveSphereInboxSuggestions, SaveSphereNotice, SaveSphereMoveItemsPanel, SaveSphereBulkPropertyPanel],
  templateUrl: './savesphere-inbox.html',
})
export class SaveSphereInbox {
  protected readonly store = inject(SaveSphereInboxStore);
  private readonly filing = inject(SaveSphereFilingGuard);
  private readonly marks = inject(SharingMarksStore);
  protected readonly library = inject(SaveSphereStore);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);

  protected readonly tabs = INBOX_TABS;
  protected readonly channels = Object.entries(CHANNEL_LABELS);
  protected readonly snoozeChoices = SNOOZE_CHOICES;
  protected readonly badgeText = badgeText;
  protected readonly badgeLabel = badgeLabel;
  protected readonly suggestionsSlot = DESKTOP_SUGGESTIONS_SLOT;
  private readonly bridge = inject(PLATFORM_BRIDGE);
  /** A desktop whose owner bridge can review suggestions (32-SS6, Milestone 1099). */
  protected readonly localReview = this.bridge.get()?.owner !== undefined;
  protected readonly reviewText = DESKTOP_SUGGESTIONS_REVIEW_TEXT;
  /** The open suggestion counts of the rows shown, from this computer's copy. */
  private readonly localCounts = signal<ReadonlyMap<string, number>>(new Map());
  protected readonly entries = computed(() => {
    const counts = this.localCounts();
    // A desktop's own rows carry no count: what is shown comes only from the marks.
    if (!this.store.local) return this.store.entries();
    return this.store.entries().map((entry) => ({ ...entry, suggestionCount: counts.get(entry.item.id) ?? 0 }));
  });

  /** The row that owns the roving tab stop (an index into the shown rows). */
  private readonly cursor = signal(0);
  protected readonly activeIndex = computed(() => Math.min(this.cursor(), Math.max(this.store.entries().length - 1, 0)));
  protected readonly tagText = signal('');
  /** The item whose AI suggestions are open under its row (Milestone 1032, Hub web only; one at a time). */
  protected readonly suggestionsFor = signal<string | null>(null);
  private readonly region = viewChild<ElementRef<HTMLElement>>('region');
  private readonly tablist = viewChild<ElementRef<HTMLElement>>('tablist');

  protected readonly selectedCount = computed(() => this.store.selected().size);
  /** "Move to type..." (32-SS5, Milestone 1009): a two-step preview and confirm over the selected items, in a deferred, lazy panel. */
  protected readonly moveOpen = signal(false);
  /** "Set property..." (Milestone 1010): a two-step read-preview and confirm over the selected items of one type, in a deferred, lazy panel. Only one of the two panels is open at a time. */
  protected readonly propertyOpen = signal(false);
  protected readonly selectedItems = computed(() => this.store.entries().filter((entry) => this.store.selected().has(entry.item.id)).map((entry) => entry.item));
  protected readonly moveSource = computed(() => sourceOfSelection(this.selectedItems()));
  protected readonly moveItemIds = computed(() => this.selectedItems().map((item) => item.id));

  constructor() {
    effect(() => {
      const ids = this.store.entries().map((entry) => entry.item.id);
      if (!this.store.local || !this.localReview || ids.length === 0) return;
      void this.bridge.get()?.savesphere?.listShareMarks?.({ kind: 'item', ids: ids.slice(0, 500) }).then((result) => {
        if (result.ok) this.localCounts.set(new Map(result.result.marks.map((mark) => [mark.id, mark.suggestionCount])));
      }, () => undefined);
    });
    // The move panel closes with the selection it was opened for.
    effect(() => {
      if (this.selectedCount() === 0) {
        untracked(() => {
          this.moveOpen.set(false);
          this.propertyOpen.set(false);
        });
      }
    });
    if (!this.store.available) return;
    void this.store.load();
    void this.store.refreshCount();
    void this.library.loadFacets({ silent: true });
  }

  protected toggleMove(): void {
    this.propertyOpen.set(false);
    this.moveOpen.update((open) => !open);
  }

  protected toggleProperty(): void {
    this.moveOpen.set(false);
    this.propertyOpen.update((open) => !open);
  }

  // ---- Filters -----------------------------------------------------------------------------------------------------------------------------------------

  protected setTab(tab: SaveSphereInboxTab): void {
    this.store.setFilters({ tab });
    this.cursor.set(0);
  }

  protected onTabKeydown(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const index = INBOX_TABS.findIndex((tab) => tab.id === this.store.filters().tab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? INBOX_TABS.length - 1 : (index + step + INBOX_TABS.length) % INBOX_TABS.length;
    this.setTab((INBOX_TABS[next] as (typeof INBOX_TABS)[number]).id);
    afterNextRender(() => this.tablist()?.nativeElement.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus(), { injector: this.injector });
  }

  protected onType(event: Event): void {
    this.store.setFilters({ type: (event.target as HTMLSelectElement).value as InboxTypeFilter });
  }

  protected onChannel(event: Event): void {
    this.store.setFilters({ channel: (event.target as HTMLSelectElement).value as InboxChannelFilter });
  }

  protected toggleSnoozed(): void {
    this.store.setFilters({ snoozedOnly: !this.store.filters().snoozedOnly });
  }

  protected refresh(): void {
    void this.store.load(true);
    void this.store.refreshCount();
  }

  // ---- Rows --------------------------------------------------------------------------------------------------------------------------------------------

  protected onRowKey(index: number, key: 'next' | 'previous' | 'open'): void {
    const entries = this.store.entries();
    if (key === 'open') {
      const entry = entries[index];
      if (entry !== undefined) void this.router.navigate(['/savesphere', entry.item.id]);
      return;
    }
    const next = moveActive(index, key === 'next' ? 1 : -1, entries.length);
    this.focusRow(next);
  }

  private focusRow(index: number): void {
    if (index < 0) return;
    this.cursor.set(index);
    afterNextRender(() => {
      const id = this.store.entries()[index]?.item.id;
      const row = id === undefined ? null : this.region()?.nativeElement.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`);
      row?.focus();
    }, { injector: this.injector });
  }

  /** After an action takes rows away, focus goes to the row now at the same place (or the list itself), never to the top of the page. */
  private async settle(index: number, work: Promise<boolean>): Promise<void> {
    const before = document.activeElement;
    await work;
    afterNextRender(() => {
      if (before !== null && before.isConnected) return;
      const length = this.store.entries().length;
      if (length === 0) this.region()?.nativeElement.focus();
      else this.focusRow(Math.min(index, length - 1));
    }, { injector: this.injector });
  }

  protected rowAction(index: number, entry: SaveSphereInboxEntry, action: 'done' | 'archive' | 'trash'): Promise<void> {
    return this.settle(index, this.store.triage([entry.item.id], action));
  }

  /** Desktop inbox: snooze one row, or turn it into a task. */
  protected rowSnooze(index: number, entry: SaveSphereInboxEntry, choice: SnoozeChoice['id']): Promise<void> {
    return this.settle(index, this.store.snooze([entry.item.id], snoozeUntil(choice, new Date())));
  }

  protected async rowConvert(index: number, entry: SaveSphereInboxEntry): Promise<void> {
    if (!(await this.confirmTasks([entry.item.id]))) return;
    return this.settle(index, this.store.convertToTask([entry.item.id]));
  }

  /** Turning an item into a task makes it visible in a task list shared from a notebook it is already in. */
  private confirmTasks(ids: readonly string[]): Promise<boolean> {
    const notebookIds = this.store.entries().filter((e) => ids.includes(e.item.id)).flatMap((e) => e.item.collectionIds);
    return this.filing.confirm({ notebookIds, itemTypes: ['task'], taskListsOnly: true, what: ids.length === 1 ? 'this task' : 'these tasks' });
  }

  /** The keys f and l on a row: that row becomes the selection and the bulk bar's File or Tag control takes focus, so the whole triage is possible from the keyboard. */
  protected rowFocusBar(entry: SaveSphereInboxEntry, control: 'file' | 'tag'): void {
    this.store.clearSelection();
    this.store.toggle(entry.item.id);
    afterNextRender(() => this.region()?.nativeElement.ownerDocument.getElementById(control === 'file' ? 'savesphere-inbox-file' : 'savesphere-inbox-tags')?.focus(), { injector: this.injector });
  }

  // ---- Bulk --------------------------------------------------------------------------------------------------------------------------------------------

  private selectedIds(): readonly string[] {
    return this.store.ids().filter((id) => this.store.selected().has(id));
  }

  protected bulk(action: 'done' | 'archive' | 'trash'): Promise<void> {
    return this.settle(this.activeIndex(), this.store.triage(this.selectedIds(), action));
  }

  protected async bulkConvert(): Promise<void> {
    const ids = this.selectedIds();
    if (!(await this.confirmTasks(ids))) return;
    return this.settle(this.activeIndex(), this.store.convertToTask(ids));
  }

  protected fileInto(event: Event, select: HTMLSelectElement): void {
    event.preventDefault();
    const collectionId = select.value;
    if (collectionId === '') return;
    void this.file(this.selectedIds(), collectionId).then(() => (select.value = ''));
  }

  private async file(ids: readonly string[], collectionId: string): Promise<void> {
    const itemTypes = this.store.entries().filter((e) => ids.includes(e.item.id)).map((e) => e.item.type);
    const what = ids.length === 1 ? 'this item' : 'these items';
    if (!(await this.filing.confirm({ notebookIds: [collectionId], itemTypes, what }))) return;
    await this.settle(this.activeIndex(), this.store.triage(ids, 'file', { collectionId }));
    this.marks.refresh();
  }

  protected addTags(event: Event): void {
    event.preventDefault();
    const tags = parseTagList(this.tagText());
    if (tags.length === 0) return;
    void this.settle(this.activeIndex(), this.store.triage(this.selectedIds(), 'tag', { tags })).then(() => this.tagText.set(''));
  }

  protected toggleSuggestions(id: string): void {
    this.suggestionsFor.update((open) => (open === id ? null : id));
  }

  /** An accept, a rejection or an undo changed an item: the list shows its new title and tags, without leaving the open suggestions. */
  protected onSuggestionsChanged(): void {
    void this.store.load(true);
    void this.library.loadFacets({ silent: true });
  }

  protected onTagInput(event: Event): void {
    this.tagText.set((event.target as HTMLInputElement).value);
  }

  protected snooze(choice: SnoozeChoice['id']): Promise<void> {
    return this.settle(this.activeIndex(), this.store.snooze(this.selectedIds(), snoozeUntil(choice, new Date())));
  }

  protected onSnooze(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const choice = select.value as SnoozeChoice['id'] | '';
    select.value = '';
    if (choice !== '') void this.snooze(choice);
  }

  protected unsnooze(): Promise<void> {
    return this.settle(this.activeIndex(), this.store.snooze(this.selectedIds(), null));
  }

  protected toggleAll(): void {
    if (this.store.allSelected()) this.store.clearSelection();
    else this.store.selectAll();
  }
}
