import { Component, computed, inject, signal } from '@angular/core';
import type { DateBucket, QueryCondition, QuerySource } from '@dude-devtools/savesphere';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { SaveSphereStructureStore } from '../../types/structure.store';
import { SaveSphereConditionRow } from '../savesphere-condition-row/savesphere-condition-row';
import { SaveSphereKindSettings } from '../savesphere-kind-settings/savesphere-kind-settings';
import { hasKindSettings } from '../view-kinds';
import {
  BUCKET_LABELS, LIMITS, LIMIT_TEXT, SORT_FIELD_OPTIONS, SOURCE_KINDS, SOURCE_LABELS, addCondition, addGroup, addSort, canAddCondition, canAddGroup, clampPageSize, defaultColumns, describeIssue, issueText, issuesByArea,
  moveColumn, moveSort, newCondition, propertyIdOfField, removeCondition, removeGroup, removeSort, replaceCondition, setGroupMode, setSortDir, setSortKey, sortKeyOf, toggleColumn, withGroup, withSourceKind,
} from '../query-builder-model';
import { SaveSphereViewsStore } from '../views.store';

/**
 * The query builder (32-SS5, Milestone 1011; PD-246): the source (all items, a type, a notebook or a collection), the text search (the Hub's full-text query), up to 10 filter groups of up to 20 conditions each
 * joined by AND or OR, up to 5 sorts, one grouping, the properties to show (up to 64, in order) and the page size (1 to 200). Every edit goes through the pure model and the store; the live `validateQuery`
 * diagnostics list every problem by position in plain words, and the limits refuse with a sentence instead of silently dropping the change. The vault is never a source.
 */
@Component({
  selector: 'app-savesphere-query-builder',
  imports: [SaveSphereConditionRow, SaveSphereKindSettings],
  templateUrl: './savesphere-query-builder.html',
})
export class SaveSphereQueryBuilder {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly structure = inject(SaveSphereStructureStore);
  private readonly library = inject(SaveSphereStore);

  protected readonly draft = this.store.draft;
  protected readonly choices = this.store.choices;
  protected readonly refusal = signal<string | null>(null);
  /** A board, calendar or gallery keeps its own settings (its grouping, date property or cover) where "Group by" would be. */
  protected readonly kindSettings = computed(() => hasKindSettings(this.store.drawnKind().kind));
  protected readonly limits = LIMITS;
  protected readonly limitText = LIMIT_TEXT;
  protected readonly sourceKinds = SOURCE_KINDS.map((kind) => ({ value: kind, label: SOURCE_LABELS[kind] }));
  protected readonly sortFields = SORT_FIELD_OPTIONS;
  protected readonly buckets = (Object.keys(BUCKET_LABELS) as DateBucket[]).map((value) => ({ value, label: BUCKET_LABELS[value] }));

  protected readonly types = computed(() => this.structure.types().filter((type) => type.deletedAt === null));
  protected readonly notebooks = computed(() => this.library.collections().filter((collection) => collection.kind === 'notebook'));
  protected readonly collections = computed(() => this.library.collections().filter((collection) => collection.kind === 'collection'));
  protected readonly byArea = computed(() => issuesByArea(this.store.issues()));
  protected readonly describedIssues = computed(() => this.store.issues().map(describeIssue));
  protected readonly sortChoices = computed(() => this.choices().filter((choice) => choice.sortable));
  protected readonly groupChoices = computed(() => this.choices().filter((choice) => choice.groupable));
  protected readonly groupChoice = computed(() => {
    const group = this.draft().group;
    return group === null ? undefined : this.choices().find((choice) => choice.id === group.propertyId);
  });
  protected readonly columns = computed(() => this.draft().visibleProperties.map((id) => ({ id, choice: this.choices().find((choice) => choice.id === id) })));
  protected readonly addableColumns = computed(() => this.choices().filter((choice) => !this.draft().visibleProperties.includes(choice.id)));
  protected readonly canAddGroup = computed(() => canAddGroup(this.draft()));

  protected canAddCondition(groupIndex: number): boolean {
    const group = this.draft().filters[groupIndex];
    return group !== undefined && canAddCondition(group);
  }

  protected conditionIssues(groupIndex: number, conditionIndex: number) {
    return this.byArea().conditions.get(`${groupIndex}:${conditionIndex}`) ?? [];
  }

  protected sortIssues(index: number) {
    return this.byArea().sorts.get(index) ?? [];
  }

  protected describedIssueText(issues: readonly { code: string }[]): string {
    return issues.map((issue) => issueText(issue)).join(' ');
  }

  private refuse(text: string | null): void {
    this.refusal.set(text);
  }

  // ---- Source and text ---------------------------------------------------------------------------------------------------------------------------

  protected onSourceKind(event: Event): void {
    this.refuse(null);
    const kind = (event.target as HTMLSelectElement).value as QuerySource['kind'];
    this.store.setDraft(withSourceKind(this.draft(), kind));
  }

  protected onSourceId(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const source: QuerySource = { kind: this.draft().source.kind, id };
    let draft = { ...this.draft(), source };
    // A view over one type starts with that type's properties when it shows none yet.
    if (source.kind === 'type' && draft.visibleProperties.length === 0) draft = { ...draft, visibleProperties: defaultColumns(this.choices(), id) };
    this.store.setDraft(draft);
  }

  // ---- Filters -----------------------------------------------------------------------------------------------------------------------------------

  protected addGroup(): void {
    if (!this.canAddGroup()) return this.refuse(LIMIT_TEXT.groups);
    this.refuse(null);
    this.store.setDraft(addGroup(this.draft()));
  }

  protected removeGroup(index: number): void {
    this.refuse(null);
    this.store.setDraft(removeGroup(this.draft(), index));
  }

  protected onMode(index: number, event: Event): void {
    this.store.setDraft(setGroupMode(this.draft(), index, (event.target as HTMLSelectElement).value === 'or' ? 'or' : 'and'));
  }

  protected onAddCondition(groupIndex: number, event: Event): void {
    const select = event.target as HTMLSelectElement;
    const key = select.value;
    select.value = '';
    if (key === '') return;
    if (!this.canAddCondition(groupIndex)) return this.refuse(LIMIT_TEXT.conditions);
    this.refuse(null);
    this.store.setDraft(addCondition(this.draft(), groupIndex, newCondition(key, this.choices())));
  }

  protected onCondition(groupIndex: number, conditionIndex: number, condition: QueryCondition): void {
    this.store.setDraft(replaceCondition(this.draft(), groupIndex, conditionIndex, condition));
  }

  protected onRemoveCondition(groupIndex: number, conditionIndex: number): void {
    this.refuse(null);
    this.store.setDraft(removeCondition(this.draft(), groupIndex, conditionIndex));
  }

  // ---- Sorts -------------------------------------------------------------------------------------------------------------------------------------

  protected sortKey(index: number): string {
    const sort = this.draft().sorts[index];
    return sort === undefined ? '' : sortKeyOf(sort);
  }

  protected onAddSort(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const key = select.value;
    select.value = '';
    if (key === '') return;
    const change = addSort(this.draft().sorts, key);
    this.refuse(change.refused);
    if (change.refused === null) this.store.patchDraft({ sorts: change.sorts });
  }

  protected onSortKey(index: number, event: Event): void {
    this.store.patchDraft({ sorts: setSortKey(this.draft().sorts, index, (event.target as HTMLSelectElement).value) });
  }

  protected onSortDir(index: number, event: Event): void {
    this.store.patchDraft({ sorts: setSortDir(this.draft().sorts, index, (event.target as HTMLSelectElement).value === 'desc' ? 'desc' : 'asc') });
  }

  protected moveSort(index: number, delta: -1 | 1): void {
    this.store.patchDraft({ sorts: moveSort(this.draft().sorts, index, delta) });
  }

  protected removeSort(index: number): void {
    this.refuse(null);
    this.store.patchDraft({ sorts: removeSort(this.draft().sorts, index) });
  }

  // ---- Group and columns -------------------------------------------------------------------------------------------------------------------------

  protected onGroup(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.store.patchDraft({ group: withGroup(value === '' ? null : value, this.choices()) });
  }

  protected onBucket(event: Event): void {
    const group = this.draft().group;
    if (group === null) return;
    this.store.patchDraft({ group: { propertyId: group.propertyId, bucket: (event.target as HTMLSelectElement).value as DateBucket } });
  }

  protected onAddColumn(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const id = select.value;
    select.value = '';
    if (id === '') return;
    const change = toggleColumn(this.draft().visibleProperties, id);
    this.refuse(change.refused);
    if (change.refused === null) this.store.patchDraft({ visibleProperties: change.visible });
  }

  protected removeColumn(id: string): void {
    this.refuse(null);
    this.store.patchDraft({ visibleProperties: toggleColumn(this.draft().visibleProperties, id).visible });
  }

  protected moveColumn(id: string, delta: -1 | 1): void {
    this.store.patchDraft({ visibleProperties: moveColumn(this.draft().visibleProperties, id, delta) });
  }

  protected onPageSize(event: Event): void {
    const el = event.target as HTMLInputElement;
    const size = clampPageSize(Number(el.value));
    el.value = String(size);
    this.store.patchDraft({ pageSize: size });
  }

  protected isPropertyField(key: string): boolean {
    return propertyIdOfField(key) !== null;
  }
}
