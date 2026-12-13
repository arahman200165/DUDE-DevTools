import { Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { selectOptionsOf } from '@dude-devtools/savesphere';
import { SaveSphereItemPropertiesStore } from '../item-properties.store';
import {
  DELETED_ITEM, RELATION_LIMIT, dateInputValue, editorKindOf, optionDotClass, optionName, relationTitle, safeHref, toggleEntry, type StoredValue,
} from '../property-values';
import { SaveSphereRelationPicker } from '../savesphere-relation-picker/savesphere-relation-picker';

/**
 * One typed editor for a stored property value (32-SS5, Milestone 1010; PD-244), shared by the item property panel and the bulk "Set property" step. It shows the value it is given and reports what the owner
 * enters as RAW input through `commit` (text from a box, a boolean, a list of IDs, `null` for a cleared box); the parent validates it with the portable validator and writes or collects it. Editors by kind: text
 * (a box that commits on blur or Ctrl+Enter, Escape puts the saved text back), number, checkbox, date and date-time, select, multi-select (chips and an "Add option" list), URL (validated, shown as a link that
 * opens with `rel="noopener noreferrer"` and only for http, https and mailto) and relation (chips, a tombstone chip for a deleted item, and the relation picker). Every control carries an accessible name from `labelId`.
 */
@Component({
  selector: 'app-savesphere-property-input',
  imports: [RouterLink, SaveSphereRelationPicker],
  templateUrl: './savesphere-property-input.html',
})
export class SaveSpherePropertyInput {
  protected readonly store = inject(SaveSphereItemPropertiesStore);

  readonly def = input.required<SaveSpherePropertyDef>();
  /** The value to show (the unsaved edit when there is one), or null. */
  readonly value = input<StoredValue | null>(null);
  readonly disabled = input(false);
  /** The id of the element that names this property (the label). */
  readonly labelId = input.required<string>();
  readonly describedBy = input<string | null>(null);
  readonly invalid = input(false);
  /** The item being edited, never offered in its own relation. */
  readonly selfItemId = input<string | null>(null);
  readonly commit = output<unknown>();

  protected readonly pickerOpen = signal(false);
  protected readonly kind = computed(() => editorKindOf(this.def()));
  protected readonly options = computed(() => selectOptionsOf(this.def().config as Record<string, unknown>));
  protected readonly text = computed(() => (typeof this.value() === 'string' ? (this.value() as string) : typeof this.value() === 'number' ? String(this.value()) : ''));
  protected readonly dateText = computed(() => dateInputValue(this.def(), this.value()));
  protected readonly includeTime = computed(() => (this.def().config as { includeTime?: unknown }).includeTime === true);
  protected readonly checked = computed(() => this.value() === true);
  protected readonly list = computed(() => (Array.isArray(this.value()) ? (this.value() as readonly string[]) : []));
  protected readonly href = computed(() => safeHref(this.value()));
  protected readonly unselected = computed(() => this.options().filter((option) => !this.list().includes(option.id)));
  protected readonly targetTypeId = computed(() => {
    const target = (this.def().config as { targetTypeId?: unknown }).targetTypeId;
    return typeof target === 'string' ? target : null;
  });
  protected readonly excluded = computed(() => [...this.list(), ...(this.selfItemId() === null ? [] : [this.selfItemId() as string])]);
  protected readonly relationFull = computed(() => this.list().length >= RELATION_LIMIT);
  protected readonly relationLimit = RELATION_LIMIT;
  protected readonly deletedText = DELETED_ITEM;

  protected optionLabel(id: string): string {
    return optionName(this.def(), id);
  }

  protected dotClass(id: string): string | null {
    return optionDotClass(this.def(), id);
  }

  protected relationName(id: string): string {
    return relationTitle(this.store.titleOf, id);
  }

  protected isDeleted(id: string): boolean {
    return this.store.titleOf(id) === null;
  }

  // ---- Events ----------------------------------------------------------------------------------------------------------------------------------------

  /** Text, number and URL: commit what the box holds when it differs from the shown value. */
  protected commitBox(event: Event): void {
    const el = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (el.value !== this.text()) this.commit.emit(el.value);
  }

  protected onTextKeydown(event: KeyboardEvent, multiline: boolean): void {
    const el = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (event.key === 'Escape') {
      el.value = this.text();
      return;
    }
    if (event.isComposing || event.key !== 'Enter') return;
    if (multiline && !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    this.commitBox(event);
  }

  protected onDate(event: Event): void {
    this.commit.emit((event.target as HTMLInputElement).value);
  }

  protected onCheckbox(event: Event): void {
    this.commit.emit((event.target as HTMLInputElement).checked);
  }

  protected onSelect(event: Event): void {
    this.commit.emit((event.target as HTMLSelectElement).value);
  }

  protected addOption(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const id = select.value;
    select.value = '';
    if (id !== '') this.commit.emit(toggleEntry(this.value(), id, true));
  }

  protected removeEntry(id: string): void {
    this.commit.emit(toggleEntry(this.value(), id, false));
  }

  protected onPicked(ids: readonly string[]): void {
    const have = this.list();
    const next = [...have, ...ids.filter((id) => !have.includes(id))].slice(0, RELATION_LIMIT);
    this.commit.emit(next);
  }
}
