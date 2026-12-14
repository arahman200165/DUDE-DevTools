import { Component, DestroyRef, Injector, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { optionName, type StoredValue } from '../../properties/property-values';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereTypeIcon } from '../../types/savesphere-type-icon/savesphere-type-icon';
import { SaveSphereKindSettings } from '../savesphere-kind-settings/savesphere-kind-settings';
import {
  MOVE_REFUSAL_TEXT, UNDO_REFUSAL_TEXT, adjacentColumn, buildBoardColumns, isBoardKind, planMove, planUndo, valueFromBucket, type BoardColumn, type MoveRecord,
} from '../board-model';
import { cardCells, titleOfRow, type CardCell } from '../card-cells';
import { cardProperties, boardGroupOf } from '../kind-settings';
import { pageSummary, type Row } from '../paging-model';
import { PointerDragController, type DragState } from '../pointer-drag';
import { SaveSphereViewsStore } from '../views.store';

/** The cards of a column that a plain arrow key walks through. */
const CARD = '[data-board-card]';

/** The card being dragged: the row and the column it came from. */
interface DragPayload { readonly row: Row; readonly fromId: string }

interface Undo { readonly record: MoveRecord; readonly title: string; readonly toLabel: string }

/**
 * The board view (32-SS5, Milestone 1012; PD-246): one column per choice of a select or checkbox property (plus "No value" for a select), each card showing the title and up to three chosen properties. The
 * columns are drawn from the page's group buckets (the Hub reads the query grouped), each column says how many cards are loaded and "Load more" reads the next 200-row page by its keyset cursor.
 *
 * A card moves between columns by dragging it (pointer-based: a mouse anywhere on the card, a finger or pen on its handle), or from the keyboard (Alt and Left or Right, or the card's "Move to" buttons, which
 * also serve a screen reader). The move is an ORDINARY PROPERTY WRITE of the grouped property through the item property port at the revision the page last saw (`SaveSphereViewsStore.writeCell`, the same write
 * as a table cell), shown at once and put back with a sentence when it fails. A finished move offers Undo: another ordinary write of the previous value at the revision the move produced, skipped (with a
 * sentence) when the card was changed again since. A card that cannot take the property (another type, a computed property) cannot be moved. Reads the open view from `SaveSphereViewsStore`.
 */
@Component({
  selector: 'app-savesphere-view-board',
  imports: [RouterLink, SaveSphereNotice, StatusGlyph, SaveSphereTypeIcon, SaveSphereKindSettings],
  templateUrl: './savesphere-view-board.html',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class SaveSphereViewBoard {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly injector = inject(Injector);

  protected readonly groupChoice = computed(() => boardGroupOf(this.store.draft().group, this.store.choices()));
  private readonly bucketByItem = computed(() => {
    const map = new Map<string, string | null>();
    for (const bucket of this.store.page().groups) for (const id of bucket.itemIds) map.set(id, bucket.key);
    return map;
  });
  protected readonly columns = computed<BoardColumn[]>(() => {
    const choice = this.groupChoice();
    if (choice === null || !isBoardKind(choice.kind)) return [];
    return buildBoardColumns({
      def: choice.def,
      rows: this.store.page().rows,
      valueOf: (row) => this.valueOf(row),
      bucketKeys: this.store.page().groups.map((bucket) => bucket.key),
      hasMore: this.store.page().nextCursor !== null,
    });
  });
  private readonly cardChoices = computed(() => cardProperties(this.store.draft().visibleProperties, this.store.choices(), [this.groupChoice()?.id]));
  protected readonly summary = computed(() => pageSummary(this.store.page()));

  protected readonly drag = signal<DragState<DragPayload> | null>(null);
  protected readonly menuFor = signal<string | null>(null);
  protected readonly undo = signal<Undo | null>(null);
  protected readonly message = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  protected readonly announcement = signal('');
  /** The card that is in the tab order (the one last focused, else the first): one stop for the whole board, then arrow keys. */
  protected readonly tabCard = signal<string | null>(null);

  private readonly pointer = new PointerDragController<DragPayload>({
    targetAt: (x, y) => document.elementFromPoint(x, y)?.closest('[data-board-column]')?.getAttribute('data-board-column') ?? null,
    onChange: (state) => this.drag.set(state),
    onDrop: (payload, target) => {
      const column = this.columns().find((candidate) => candidate.id === target);
      if (column !== undefined && column.id !== payload.fromId) void this.moveCard(payload.row, column.key);
    },
  });

  constructor() {
    // The board needs the grouped property among the values its rows carry; nothing is saved into the view.
    effect(() => {
      const choice = this.groupChoice();
      untracked(() => this.store.setOverlay('board', choice === null ? null : { filters: [], alsoVisible: [choice.id], ungrouped: false }));
    });
    inject(DestroyRef).onDestroy(() => {
      this.pointer.abort();
      this.store.setOverlay('board', null);
    });
  }

  // ---- Reading ---------------------------------------------------------------------------------------------------------------------------------

  /** What the card's grouped property holds now: an edit in flight or confirmed, else the row's own value, else what the page's group bucket says. */
  private valueOf(row: Row): StoredValue | null {
    const choice = this.groupChoice();
    if (choice === null || !isBoardKind(choice.kind)) return null;
    const local = this.store.localValue(row.item.id, choice.id);
    if (local !== null) return local.value;
    if (choice.id in row.values) return (row.values[choice.id] as StoredValue | undefined) ?? null;
    return valueFromBucket(choice.kind, this.bucketByItem().get(row.item.id) ?? null);
  }

  protected title = titleOfRow;

  protected cells(row: Row): CardCell[] {
    return cardCells(this.cardChoices(), row, (r, id) => this.store.valueOf(r, id), this.store.titleOf);
  }

  protected countText(column: BoardColumn): string {
    return `${column.cards.length}${column.more === 'partial' ? ' so far' : ''}`;
  }

  protected countLabel(column: BoardColumn): string {
    const n = column.cards.length;
    return `${column.label}, ${n} ${n === 1 ? 'card' : 'cards'}${column.more === 'none' ? '' : ' loaded'}`;
  }

  /** Why this card cannot be moved, or null (it is another type, or the property is computed). */
  protected refusal(row: Row): string | null {
    const choice = this.groupChoice();
    return choice === null ? null : this.store.editRefusal(row.item, choice.id);
  }

  protected tabbable(row: Row): boolean {
    const chosen = this.tabCard();
    if (chosen !== null && this.store.page().rows.some((candidate) => candidate.item.id === chosen)) return chosen === row.item.id;
    return this.columns().find((column) => column.cards.length > 0)?.cards[0]?.item.id === row.item.id;
  }

  protected iconOf(row: Row): string {
    return row.item.type;
  }

  protected movable(row: Row): boolean {
    return this.refusal(row) === null;
  }

  /** The columns a card can be moved to: every one but its own (a removed option cannot be chosen). */
  protected targets(row: Row, from: BoardColumn): BoardColumn[] {
    return this.movable(row) ? this.columns().filter((column) => column.id !== from.id && !column.removed) : [];
  }

  // ---- Moving ----------------------------------------------------------------------------------------------------------------------------------

  /** Moves a card to a column: an optimistic ordinary property write, put back on a failure. */
  async moveCard(row: Row, toKey: string | null, focusAfter = false): Promise<void> {
    const choice = this.groupChoice();
    if (choice === null) return;
    this.message.set(null);
    this.menuFor.set(null);
    const refusal = this.store.editRefusal(row.item, choice.id);
    if (refusal !== null) return this.say('error', refusal);
    if (this.store.cellState(row.item.id, choice.id).status === 'saving') return;
    const plan = planMove({ def: choice.def, previous: this.valueOf(row), toKey });
    if (!plan.ok) return this.say(plan.reason === 'same-column' ? 'info' : 'error', MOVE_REFUSAL_TEXT[plan.reason]);
    const failed = await this.store.beginEdit(row, choice.id);
    this.store.endEdit();
    if (failed !== null) return this.say('error', failed);
    await this.store.writeCell(row.item.id, choice.id, plan.value);
    const state = this.store.cellState(row.item.id, choice.id);
    if (state.status === 'failed') {
      // The Hub did not take it: the card goes back to where it was, and the sentence says why.
      this.store.discardCell(row.item.id, choice.id);
      return this.say('error', `The card was not moved. ${state.error ?? ''}`.trim());
    }
    if (state.outcome !== null) this.say('info', state.outcome.message);
    const now = this.valueOf(row);
    const toLabel = this.labelOf(choice, now);
    this.undo.set({ record: { itemId: row.item.id, propertyId: choice.id, value: now, previous: plan.previous }, title: titleOfRow(row), toLabel });
    this.announcement.set(`Moved ${titleOfRow(row)} to ${toLabel}.`);
    if (focusAfter) this.focusCard(row.item.id);
  }

  private labelOf(choice: NonNullable<ReturnType<typeof boardGroupOf>>, value: StoredValue | null): string {
    if (choice.kind === 'checkbox') return value === true ? 'Checked' : 'Not checked';
    return typeof value === 'string' && value !== '' ? optionName(choice.def, value) : 'No value';
  }

  /** Undo: the previous value is written again as another ordinary property write, unless the card changed since. */
  async undoMove(): Promise<void> {
    const undo = this.undo();
    const choice = this.groupChoice();
    if (undo === null || choice === null) return;
    const row = this.store.page().rows.find((candidate) => candidate.item.id === undo.record.itemId);
    if (row === undefined) {
      this.undo.set(null);
      return this.say('error', 'That card is no longer on this page, so the undo was skipped. Nothing was written.');
    }
    const plan = planUndo(undo.record, this.valueOf(row));
    if (!plan.ok) {
      this.undo.set(null);
      return this.say('info', UNDO_REFUSAL_TEXT[plan.reason]);
    }
    await this.store.writeCell(undo.record.itemId, choice.id, plan.value);
    const state = this.store.cellState(undo.record.itemId, choice.id);
    if (state.status === 'failed') {
      this.store.discardCell(undo.record.itemId, choice.id);
      return this.say('error', `The undo did not go through, so the card stays where it is. ${state.error ?? ''}`.trim());
    }
    this.undo.set(null);
    this.say('info', 'The move was undone.');
    this.announcement.set(`Moved ${undo.title} back.`);
  }

  private say(kind: 'info' | 'error', text: string): void {
    this.message.set({ kind, text });
  }

  // ---- Pointer and keyboard --------------------------------------------------------------------------------------------------------------------

  protected onPointerDown(event: PointerEvent, row: Row, from: BoardColumn): void {
    const target = event.target as HTMLElement;
    const onHandle = target.closest('[data-drag-handle]') !== null;
    if (!this.movable(row)) return;
    // A link, a button or a field on the card keeps its own press; a finger drags from the handle only (the card scrolls the page); a mouse or pen from anywhere else on the card.
    if (!onHandle && (target.closest('a, button, select, input') !== null || event.pointerType === 'touch')) return;
    this.pointer.begin(event, { row, fromId: from.id });
  }

  protected isDragging(row: Row): boolean {
    return this.drag()?.payload.row.item.id === row.item.id;
  }

  protected dragStyle(row: Row): string | null {
    const state = this.drag();
    return state !== null && state.payload.row.item.id === row.item.id ? `translate(${state.dx}px, ${state.dy}px)` : null;
  }

  protected onCardKeydown(event: KeyboardEvent, row: Row, from: BoardColumn): void {
    if ((event.target as HTMLElement).closest('a, button, select, input') !== null && event.target !== event.currentTarget) return;
    const card = event.currentTarget as HTMLElement;
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const next = adjacentColumn(this.columns(), from.key, event.key === 'ArrowLeft' ? -1 : 1);
      if (next === null) this.say('info', 'There is no column that way.');
      else void this.moveCard(row, next.key, true);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const cards = Array.from(card.closest('[data-board-column]')?.querySelectorAll<HTMLElement>(CARD) ?? []);
    const index = cards.indexOf(card);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      cards[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const columns = Array.from(card.closest('[data-board]')?.querySelectorAll<HTMLElement>('[data-board-column]') ?? []);
      const here = columns.indexOf(card.closest('[data-board-column]') as HTMLElement);
      for (let i = here + (event.key === 'ArrowRight' ? 1 : -1); i >= 0 && i < columns.length; i += event.key === 'ArrowRight' ? 1 : -1) {
        const target = columns[i]?.querySelectorAll<HTMLElement>(CARD)[Math.min(index, (columns[i]?.querySelectorAll(CARD).length ?? 1) - 1)];
        if (target !== undefined) {
          target.focus();
          break;
        }
      }
    } else if (event.key === 'm' || event.key === 'M') {
      event.preventDefault();
      this.menuFor.set(this.menuFor() === row.item.id ? null : row.item.id);
    } else if (event.key === 'Escape') {
      this.menuFor.set(null);
    }
  }

  protected toggleMenu(row: Row): void {
    this.menuFor.set(this.menuFor() === row.item.id ? null : row.item.id);
  }

  private focusCard(itemId: string): void {
    afterNextRender(() => Array.from(document.querySelectorAll<HTMLElement>(CARD)).find((card) => card.dataset['boardCard'] === itemId)?.focus(), { injector: this.injector });
  }
}
