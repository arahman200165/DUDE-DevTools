import { Component, ElementRef, Injector, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { itemTypeRowId } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { relationTitle } from '../../properties/property-values';
import { SaveSpherePropertyInput } from '../../properties/savesphere-property-input/savesphere-property-input';
import { cellPlainText, computedCell, storedCell, type CellDisplay } from '../cell-format';
import type { ColumnSpec } from '../column-state';
import type { Row } from '../paging-model';
import { SaveSphereViewsStore } from '../views.store';

let nextId = 0;

/** The kinds that stay open until Done: a multi-value editor is several clicks, not one commit. */
const STAYS_OPEN: ReadonlySet<string> = new Set(['multi-select', 'relation']);

/**
 * One cell of the table view (32-SS5, Milestone 1011; PD-244, PD-245, PD-246): the title (a link to the item), a stored property edited IN PLACE by its kind, or a computed property read-only with the typed error
 * shown plainly. Enter or F2 opens the editor, Escape cancels it and Enter (or leaving the box) commits it; a checkbox toggles directly. The editor is the shared `app-savesphere-property-input` (text, number,
 * date, select, multi-select, URL and relation with the relation picker), and the write is the item property port's, validated by the portable validator and sent at the revision the Hub holds, optimistic with a
 * Retry and a Discard on failure and a plain-words note when the Hub merged or kept one side. The cell is a `gridcell`: the grid owns arrow-key movement, the cell owns Enter, F2 and Escape.
 */
@Component({
  selector: 'app-savesphere-table-cell',
  imports: [RouterLink, StatusGlyph, SaveSpherePropertyInput],
  templateUrl: './savesphere-table-cell.html',
  host: {
    role: 'gridcell',
    class: 'block min-w-0 overflow-hidden border-b border-border px-2 py-1 text-ui text-text focus:outline-none focus:ring-1 focus:ring-inset focus:ring-accent',
    '[attr.tabindex]': 'tabbable() ? 0 : -1',
    '[attr.data-row]': 'rowIndex()',
    '[attr.data-col]': 'colIndex()',
    '[attr.aria-colindex]': 'colIndex() + 1',
    '[attr.aria-readonly]': 'editable() ? null : "true"',
    '[attr.data-computed]': 'computedColumn() ? "true" : null',
    '(keydown)': 'onKeydown($event)',
    '(focusout)': 'onFocusOut($event)',
  },
})
export class SaveSphereTableCell {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly row = input.required<Row>();
  readonly column = input.required<ColumnSpec>();
  readonly rowIndex = input.required<number>();
  readonly colIndex = input.required<number>();
  readonly tabbable = input(false);

  private readonly uid = nextId++;
  protected readonly labelId = `savesphere-cell-label-${this.uid}`;
  protected readonly message = signal<string | null>(null);

  protected readonly isTitle = computed(() => this.column().choice === null);
  protected readonly choice = computed(() => this.column().choice);
  protected readonly computedColumn = computed(() => this.choice()?.computed === true);
  /** A property of another type than this item's: the cell says so and cannot be edited. */
  protected readonly notApplicable = computed(() => {
    const choice = this.choice();
    return choice !== null && !choice.computed && itemTypeRowId(this.row().item) !== choice.typeId;
  });
  protected readonly editable = computed(() => this.store.available && this.choice() !== null && !this.computedColumn() && !this.notApplicable() && !this.column().stale);
  protected readonly value = computed(() => (this.choice() === null ? null : this.store.valueOf(this.row(), this.column().id)));
  protected readonly display = computed<CellDisplay>(() => {
    const choice = this.choice();
    if (choice === null) return { kind: 'text', text: this.row().item.title };
    if (choice.computed) return computedCell(this.row().computed[choice.id], choice.family);
    return storedCell(choice.def, this.value());
  });
  protected readonly state = computed(() => this.store.cellState(this.row().item.id, this.column().id));
  protected readonly editing = computed(() => {
    const editing = this.store.editing();
    return editing !== null && editing.itemId === this.row().item.id && editing.propertyId === this.column().id;
  });
  protected readonly stays = computed(() => STAYS_OPEN.has(this.choice()?.kind ?? ''));
  protected readonly checked = computed(() => this.value() === true);
  protected readonly title = computed(() => (this.row().item.title.trim() === '' ? 'Untitled' : this.row().item.title));
  protected readonly plain = computed(() => cellPlainText(this.display(), (id) => relationTitle(this.store.titleOf, id)));
  protected readonly label = computed(() => `${this.column().label} of ${this.title()}`);

  protected relationName(id: string): string {
    return relationTitle(this.store.titleOf, id);
  }

  protected isDeleted(id: string): boolean {
    return this.store.titleOf(id) === null;
  }

  // ---- Editing -----------------------------------------------------------------------------------------------------------------------------------

  focus(): void {
    this.host.nativeElement.focus();
  }

  protected async startEdit(): Promise<void> {
    if (!this.editable() || this.editing()) return;
    this.message.set(await this.store.beginEdit(this.row(), this.column().id));
    if (this.editing()) afterNextRender(() => this.focusEditor(), { injector: this.injector });
  }

  private focusEditor(): void {
    this.host.nativeElement.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
  }

  protected stop(): void {
    this.store.endEdit();
    this.message.set(null);
    afterNextRender(() => this.focus(), { injector: this.injector });
  }

  protected async onCommit(raw: unknown): Promise<void> {
    if (!this.editing()) return;
    const refusal = await this.store.commitCell(this.row().item.id, this.column().id, raw);
    this.message.set(refusal);
    if (refusal === null && !this.stays()) this.stop();
  }

  protected async onCheck(event: Event): Promise<void> {
    this.message.set(await this.store.commitCell(this.row().item.id, this.column().id, (event.target as HTMLInputElement).checked));
  }

  protected onKeydown(event: KeyboardEvent): void {
    const onHost = event.target === this.host.nativeElement;
    if (this.editing()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.stop();
      }
      return;
    }
    if (onHost && (event.key === 'Enter' || event.key === 'F2') && this.editable() && this.choice()?.kind !== 'checkbox') {
      event.preventDefault();
      void this.startEdit();
    } else if (onHost && event.key === ' ' && this.editable() && this.choice()?.kind === 'checkbox') {
      event.preventDefault();
      void this.store.commitCell(this.row().item.id, this.column().id, !this.checked());
    }
  }

  /** Leaving a multi-value editor closes it (a single-value editor commits on blur, which closes it). */
  protected onFocusOut(event: FocusEvent): void {
    if (!this.editing() || !this.stays()) return;
    const next = event.relatedTarget as Node | null;
    if (next !== null && this.host.nativeElement.contains(next)) return;
    if (next === null) return;
    this.store.endEdit();
  }

  protected retry(): void {
    void this.store.retryCell(this.row().item.id, this.column().id);
  }

  protected discard(): void {
    this.store.discardCell(this.row().item.id, this.column().id);
    this.message.set(null);
  }

  protected restore(): void {
    void this.store.restoreLost(this.row().item.id, this.column().id);
  }

  protected dismiss(): void {
    this.store.dismissOutcome(this.row().item.id, this.column().id);
  }
}
