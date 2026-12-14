import { Component, computed, inject, input, output, signal } from '@angular/core';
import type { QueryCondition, QueryIssue, RelativeDate } from '@dude-devtools/savesphere';
import { ITEM_FLAGS, INBOX_STATES, RELATIVE_DATES, selectOptionsOf } from '@dude-devtools/savesphere';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { SaveSphereItemPropertiesStore } from '../../properties/item-properties.store';
import { relationTitle } from '../../properties/property-values';
import { SaveSphereRelationPicker } from '../../properties/savesphere-relation-picker/savesphere-relation-picker';
import { SaveSphereStructureStore } from '../../types/structure.store';
import {
  BASE_KIND_LABELS, FLAG_LABELS, INBOX_LABELS, ITEM_FIELD_OPTIONS, RELATIVE_LABELS, fieldKeyOf, issueText, newCondition, operandKindOf, operatorsFor, parseList, parseNumberInput, withOperand, withOperator, withRelative,
} from '../query-builder-model';
import type { PropertyChoice } from '../view-defs';

let nextId = 0;

/**
 * One condition of a filter group (32-SS5, Milestone 1011; PD-246): the field (an item field or any property), the operator the field's kind accepts and the value editor the operator needs (text, number or range,
 * checkbox, date or range, relative date, an option or several, tags, notebooks and collections, types and kinds, items through the relation picker). Changing the field or the operator resets the operand, so a
 * condition is never left with a value that belongs to another operator. The row reports a new condition through `changed`; the problems `validateQuery` found for it are listed under the row in plain words.
 */
@Component({
  selector: 'app-savesphere-condition-row',
  imports: [SaveSphereRelationPicker],
  templateUrl: './savesphere-condition-row.html',
})
export class SaveSphereConditionRow {
  private readonly library = inject(SaveSphereStore);
  private readonly structure = inject(SaveSphereStructureStore);
  private readonly properties = inject(SaveSphereItemPropertiesStore);

  readonly condition = input.required<QueryCondition>();
  readonly choices = input.required<readonly PropertyChoice[]>();
  readonly issues = input<readonly QueryIssue[]>([]);
  /** "Filter group 1, condition 2": the accessible prefix of every control in the row. */
  readonly label = input.required<string>();
  readonly changed = output<QueryCondition>();
  readonly removed = output<void>();

  private readonly uid = nextId++;
  protected readonly errorId = `savesphere-condition-error-${this.uid}`;
  protected readonly tagsListId = `savesphere-condition-tags-${this.uid}`;
  protected readonly pickerOpen = signal(false);
  protected readonly itemFields = ITEM_FIELD_OPTIONS;
  protected readonly flags = ITEM_FLAGS.map((flag) => ({ value: flag, label: FLAG_LABELS[flag] }));
  protected readonly inboxStates = INBOX_STATES.map((state) => ({ value: state, label: INBOX_LABELS[state] }));
  protected readonly relatives = RELATIVE_DATES.map((relative) => ({ value: relative, label: RELATIVE_LABELS[relative] }));
  protected readonly baseKinds = Object.entries(BASE_KIND_LABELS).map(([value, label]) => ({ value, label }));

  protected readonly fieldKey = computed(() => fieldKeyOf(this.condition()));
  protected readonly isFlag = computed(() => this.condition().field === 'flag');
  protected readonly isInbox = computed(() => this.condition().field === 'inbox');
  protected readonly choice = computed(() => {
    const c = this.condition();
    return c.field === 'property' ? this.choices().find((candidate) => candidate.id === c.propertyId) : undefined;
  });
  protected readonly stale = computed(() => this.condition().field === 'property' && this.choice() === undefined);
  protected readonly operators = computed(() => operatorsFor(this.condition(), this.choices()));
  protected readonly operand = computed(() => operandKindOf(this.condition(), this.choices()));
  protected readonly op = computed(() => ('op' in this.condition() ? (this.condition() as { op: string }).op : ''));
  protected readonly problems = computed(() => this.issues().map(issueText));

  private readonly raw = computed(() => this.condition() as unknown as Record<string, unknown>);
  protected readonly value = computed(() => (this.raw()['value'] === undefined ? '' : String(this.raw()['value'])));
  protected readonly boolValue = computed(() => this.raw()['value'] !== false);
  protected readonly from = computed(() => (this.raw()['from'] === undefined ? '' : String(this.raw()['from'])));
  protected readonly to = computed(() => (this.raw()['to'] === undefined ? '' : String(this.raw()['to'])));
  protected readonly values = computed(() => (Array.isArray(this.raw()['values']) ? (this.raw()['values'] as string[]) : []));
  protected readonly valuesText = computed(() => this.values().join(', '));
  protected readonly relative = computed(() => (this.raw()['relative'] as RelativeDate | undefined) ?? 'today');
  protected readonly days = computed(() => (this.raw()['days'] === undefined ? '' : String(this.raw()['days'])));
  protected readonly takesDays = computed(() => this.relative() === 'next-days' || this.relative() === 'past-days');
  protected readonly options = computed(() => {
    const choice = this.choice();
    return choice === undefined ? [] : selectOptionsOf(choice.def.config as Record<string, unknown>);
  });
  protected readonly collections = this.library.collections;
  protected readonly tags = this.library.tags;
  protected readonly types = computed(() => this.structure.types().filter((type) => type.deletedAt === null));
  protected readonly targetTypeId = computed(() => {
    const target = (this.choice()?.def.config as { targetTypeId?: unknown } | undefined)?.targetTypeId;
    return typeof target === 'string' ? target : null;
  });
  protected readonly itemIds = computed(() => {
    const single = this.raw()['value'];
    return this.operand() === 'item' ? (typeof single === 'string' && single !== '' ? [single] : []) : this.values();
  });

  protected itemName(id: string): string {
    return relationTitle(this.properties.titleOf, id);
  }

  // ---- Changes -----------------------------------------------------------------------------------------------------------------------------------

  private emit(condition: QueryCondition): void {
    this.changed.emit(condition);
  }

  protected onField(event: Event): void {
    this.pickerOpen.set(false);
    this.emit(newCondition((event.target as HTMLSelectElement).value, this.choices()));
  }

  protected onOperator(event: Event): void {
    this.pickerOpen.set(false);
    this.emit(withOperator(this.condition(), (event.target as HTMLSelectElement).value, this.choices()));
  }

  protected onText(event: Event): void {
    this.emit(withOperand(this.condition(), { value: (event.target as HTMLInputElement).value }));
  }

  protected onNumber(key: 'value' | 'from' | 'to', event: Event): void {
    const parsed = parseNumberInput((event.target as HTMLInputElement).value);
    // A box that is not a number leaves the key out, so the diagnostics say a number is needed (never NaN in the query).
    this.emit(withOperand(this.condition(), { [key]: parsed ?? undefined }));
  }

  protected onDate(key: 'value' | 'from' | 'to', event: Event): void {
    this.emit(withOperand(this.condition(), { [key]: (event.target as HTMLInputElement).value }));
  }

  protected onBool(event: Event): void {
    this.emit(withOperand(this.condition(), { value: (event.target as HTMLSelectElement).value === 'true' }));
  }

  protected onRelative(event: Event): void {
    this.emit(withRelative(this.condition(), (event.target as HTMLSelectElement).value as RelativeDate));
  }

  protected onDays(event: Event): void {
    const parsed = parseNumberInput((event.target as HTMLInputElement).value);
    this.emit(withOperand(this.condition(), { days: parsed === null ? undefined : Math.trunc(parsed) }));
  }

  protected onOption(event: Event): void {
    this.emit(withOperand(this.condition(), { value: (event.target as HTMLSelectElement).value }));
  }

  protected toggleValue(id: string, checked: boolean): void {
    const next = checked ? [...new Set([...this.values(), id])] : this.values().filter((value) => value !== id);
    this.emit(withOperand(this.condition(), { values: next }));
  }

  protected onTag(event: Event): void {
    this.emit(withOperand(this.condition(), { value: (event.target as HTMLInputElement).value }));
  }

  protected onTags(event: Event): void {
    this.emit(withOperand(this.condition(), { values: parseList((event.target as HTMLInputElement).value) }));
  }

  protected onInbox(event: Event): void {
    this.emit(withOperand(this.condition(), { state: (event.target as HTMLSelectElement).value }));
  }

  protected onFlag(event: Event): void {
    this.emit(withOperand(this.condition(), { flag: (event.target as HTMLSelectElement).value }));
  }

  protected onFlagValue(event: Event): void {
    this.emit(withOperand(this.condition(), { value: (event.target as HTMLSelectElement).value === 'true' }));
  }

  protected onPicked(ids: readonly string[]): void {
    if (this.operand() === 'item') {
      this.pickerOpen.set(false);
      this.emit(withOperand(this.condition(), { value: ids[0] ?? '' }));
      return;
    }
    this.emit(withOperand(this.condition(), { values: [...new Set([...this.values(), ...ids])].slice(0, 50) }));
  }

  protected removeItem(id: string): void {
    if (this.operand() === 'item') this.emit(withOperand(this.condition(), { value: '' }));
    else this.emit(withOperand(this.condition(), { values: this.values().filter((value) => value !== id) }));
  }
}
