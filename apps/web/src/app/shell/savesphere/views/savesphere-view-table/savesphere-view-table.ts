import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereTableCell } from '../savesphere-table-cell/savesphere-table-cell';
import { gridWidth, columnsOf, nudgeColumn, type ColumnSpec } from '../column-state';
import { HEADER_ROW, clampCell, nextCell, type CellPos } from '../grid-nav';
import { countText, pageSummary } from '../paging-model';
import { LIMIT_TEXT, cycleSort, moveColumn, sortDirOf, sortRankOf, toggleColumn } from '../query-builder-model';
import { SaveSphereViewsStore } from '../views.store';

/**
 * The table view (32-SS5, Milestone 1011; PD-246): one column per visible property with the title first, sortable headers (a click cycles ascending, descending, off; Shift adds up to five sorts), columns that
 * show, hide, reorder (saved with the view) and resize (drag the edge or Ctrl and the arrow keys), group headers with counts, 200-row pages with a keyset "Load more", and in-place cell editing. It is a `grid`:
 * arrow keys move between cells (Home, End, Page Up, Page Down, Ctrl and Home or End too), Enter or F2 edits the cell, Escape cancels. The header row is part of the arrow-key order, so a keyboard user can sort,
 * move and resize every column. Reads the open view from `SaveSphereViewsStore`; it holds no query state of its own.
 */
@Component({
  selector: 'app-savesphere-view-table',
  imports: [SaveSphereTableCell, SaveSphereNotice, StatusGlyph],
  templateUrl: './savesphere-view-table.html',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class SaveSphereViewTable {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly grid = viewChild<ElementRef<HTMLElement>>('grid');

  protected readonly active = signal<CellPos>({ row: 0, col: 0 });
  protected readonly columnsOpen = signal(false);
  protected readonly refusal = signal<string | null>(null);

  protected readonly columns = computed(() => columnsOf(this.store.draft().visibleProperties, this.store.choices(), this.store.columnWidths()));
  protected readonly template = computed(() => this.columns().map((column) => `${column.width}px`).join(' '));
  protected readonly totalWidth = computed(() => gridWidth(this.columns()));
  protected readonly sorts = computed(() => this.store.draft().sorts);
  protected readonly sections = this.store.sections;
  protected readonly flatCount = computed(() => this.store.page().rows.length);
  /** Sections with the index of their first row in the flat order the arrow keys walk. */
  protected readonly body = computed(() => {
    let start = 0;
    return this.sections().map((section) => {
      const out = { section, start };
      start += section.rows.length;
      return out;
    });
  });
  protected readonly position = computed(() => clampCell(this.active(), { rows: this.flatCount(), cols: this.columns().length }));
  protected readonly summary = computed(() => pageSummary(this.store.page()));
  protected readonly hiddenChoices = computed(() => this.store.choices().filter((choice) => !this.store.draft().visibleProperties.includes(choice.id)));
  protected readonly shownColumns = computed(() => this.columns().filter((column) => column.choice !== null || column.stale));
  protected readonly countText = countText;

  protected tabbable(row: number, col: number): boolean {
    const p = this.position();
    return p.row === row && p.col === col;
  }

  protected ariaSort(column: ColumnSpec): 'ascending' | 'descending' | 'none' | null {
    if (column.sortKey === null) return null;
    const dir = sortDirOf(this.sorts(), column.sortKey);
    return dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none';
  }

  protected sortGlyph(column: ColumnSpec): string {
    const dir = column.sortKey === null ? null : sortDirOf(this.sorts(), column.sortKey);
    return dir === 'asc' ? '↑' : dir === 'desc' ? '↓' : '';
  }

  protected rank(column: ColumnSpec): number | null {
    return column.sortKey === null ? null : sortRankOf(this.sorts(), column.sortKey);
  }

  protected sortTitle(column: ColumnSpec): string {
    return column.sortKey === null ? column.label : `Sort by ${column.label}. Click cycles ascending, descending, off. Shift adds it to the sorts.`;
  }

  // ---- Sorting, moving and resizing columns ------------------------------------------------------------------------------------------------------

  protected sort(column: ColumnSpec, additive: boolean): void {
    if (column.sortKey === null) return;
    const change = cycleSort(this.sorts(), column.sortKey, additive);
    this.refusal.set(change.refused);
    if (change.refused === null) this.store.patchDraft({ sorts: change.sorts });
  }

  protected onHeaderClick(column: ColumnSpec, event: MouseEvent): void {
    this.sort(column, event.shiftKey);
  }

  protected onHeaderKeydown(column: ColumnSpec, index: number, event: KeyboardEvent): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.sort(column, event.shiftKey);
    } else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && column.choice !== null) {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      this.store.patchDraft({ visibleProperties: moveColumn(this.store.draft().visibleProperties, column.id, delta) });
      this.active.set({ row: HEADER_ROW, col: Math.max(1, index + delta) });
      queueMicrotask(() => this.focusCell(HEADER_ROW, Math.max(1, index + delta)));
    } else if (event.ctrlKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      event.stopPropagation();
      this.store.setColumnWidth(column.id, nudgeColumn(this.store.columnWidths(), column.id, column.width, event.key === 'ArrowLeft' ? -1 : 1)[column.id] as number);
    }
  }

  private dragStart: { readonly id: string; readonly x: number; readonly width: number } | null = null;

  protected startResize(column: ColumnSpec, event: PointerEvent): void {
    event.preventDefault();
    event.stopPropagation();
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    this.dragStart = { id: column.id, x: event.clientX, width: column.width };
  }

  protected moveResize(event: PointerEvent): void {
    if (this.dragStart === null) return;
    this.store.setColumnWidth(this.dragStart.id, this.dragStart.width + event.clientX - this.dragStart.x);
  }

  protected endResize(): void {
    this.dragStart = null;
  }

  // ---- Column menu -------------------------------------------------------------------------------------------------------------------------------

  protected hide(id: string): void {
    this.refusal.set(null);
    this.store.patchDraft({ visibleProperties: toggleColumn(this.store.draft().visibleProperties, id).visible });
  }

  protected show(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const id = select.value;
    select.value = '';
    if (id === '') return;
    const change = toggleColumn(this.store.draft().visibleProperties, id);
    this.refusal.set(change.refused);
    if (change.refused === null) this.store.patchDraft({ visibleProperties: change.visible });
  }

  protected move(id: string, delta: -1 | 1): void {
    this.store.patchDraft({ visibleProperties: moveColumn(this.store.draft().visibleProperties, id, delta) });
  }

  protected readonly limitText = LIMIT_TEXT.columns;

  // ---- Keyboard ----------------------------------------------------------------------------------------------------------------------------------

  protected onFocusIn(event: FocusEvent): void {
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
    if (cell === null) return;
    this.active.set({ row: Number(cell.dataset['row']), col: Number(cell.dataset['col']) });
  }

  protected onKeydown(event: KeyboardEvent): void {
    // Only a cell or header itself moves the focus: an editor inside a cell keeps its own arrow keys.
    const target = event.target as HTMLElement;
    if (!target.hasAttribute('data-row') || event.altKey || (event.ctrlKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && target.dataset['row'] === String(HEADER_ROW))) return;
    const to = nextCell(this.position(), { key: event.key, ctrl: event.ctrlKey }, { rows: this.flatCount(), cols: this.columns().length });
    if (to === null) return;
    event.preventDefault();
    this.active.set(to);
    this.focusCell(to.row, to.col);
  }

  private focusCell(row: number, col: number): void {
    this.grid()?.nativeElement.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`)?.focus();
  }
}
