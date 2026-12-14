import { Component, computed, inject, input, output, signal } from '@angular/core';
import type { SaveSphereSavedSearch } from '@dude-devtools/contracts/hub';
import { QUERY_TEXT_MAX_LENGTH, validateQuery, type QueryCondition, type QueryIssue } from '@dude-devtools/savesphere';
import { SaveSphereStructureStore } from '../../types/structure.store';
import { SaveSphereConditionRow } from '../../views/savesphere-condition-row/savesphere-condition-row';
import {
  ITEM_FIELD_OPTIONS, LIMITS, LIMIT_TEXT, addCondition, addGroup, canAddCondition, canAddGroup, describeIssue, draftToRaw, issuesByArea, newCondition, removeCondition, removeGroup, replaceCondition, setGroupMode,
  type QueryDraft,
} from '../../views/query-builder-model';
import { buildQueryDefs, propertyChoices } from '../../views/view-defs';
import { draftFromSearch } from '../searches-model';
import { SaveSphereSearchesStore } from '../searches.store';

/**
 * The saved search's query editor (32-SS5, Milestone 1013; PD-246): the text search and up to 10 filter groups of up to 20 conditions, each group joined by AND or OR, built from the same pure model and condition
 * rows as the Views query builder (read-only reuse: this editor owns its own draft and never touches the views workspace). A saved search has no source (it always searches everything). Sorting and grouping
 * stored with the search are kept as they are. The live `validateQuery` diagnostics list every problem by position in plain words, and Save is refused until there are none. Reads and writes only through
 * `SaveSphereSearchesStore` and the structure store (the property definitions the conditions are written over).
 */
@Component({
  selector: 'app-savesphere-search-editor',
  imports: [SaveSphereConditionRow],
  templateUrl: './savesphere-search-editor.html',
})
export class SaveSphereSearchEditor {
  protected readonly store = inject(SaveSphereSearchesStore);
  private readonly structure = inject(SaveSphereStructureStore);

  readonly search = input.required<SaveSphereSavedSearch>();
  readonly closed = output<void>();

  protected readonly draft = signal<QueryDraft>(draftFromSearch({ query: {} }));
  protected readonly ready = signal(false);
  protected readonly refusal = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly limits = LIMITS;
  protected readonly textMax = QUERY_TEXT_MAX_LENGTH;
  protected readonly itemFields = ITEM_FIELD_OPTIONS;
  protected readonly choices = computed(() => propertyChoices(this.structure.allDefs(), this.structure.types()));
  protected readonly validation = computed(() => (this.ready() ? validateQuery(draftToRaw(this.draft()), buildQueryDefs(this.structure.allDefs())) : null));
  protected readonly issues = computed<readonly QueryIssue[]>(() => {
    const v = this.validation();
    return v === null || v.ok ? [] : v.issues;
  });
  protected readonly described = computed(() => this.issues().map(describeIssue));
  protected readonly byArea = computed(() => issuesByArea(this.issues()));
  protected readonly canAddGroup = computed(() => canAddGroup(this.draft()));
  protected readonly keepsSorting = computed(() => this.draft().sorts.length > 0 || this.draft().group !== null);
  protected readonly saving = computed(() => this.store.isBusy(`search:${this.search().id}`));

  constructor() {
    void this.begin();
  }

  private async begin(): Promise<void> {
    this.draft.set(draftFromSearch(this.search()));
    if (this.structure.status() === 'idle' || this.structure.status() === 'error') await this.structure.load();
    await Promise.all(this.structure.types().filter((type) => type.deletedAt === null).map((type) => this.structure.loadProperties(type.id)));
    this.ready.set(true);
  }

  protected canAddCondition(groupIndex: number): boolean {
    const group = this.draft().filters[groupIndex];
    return group !== undefined && canAddCondition(group);
  }

  protected conditionIssues(groupIndex: number, conditionIndex: number) {
    return this.byArea().conditions.get(`${groupIndex}:${conditionIndex}`) ?? [];
  }

  protected onText(event: Event): void {
    this.draft.update((draft) => ({ ...draft, text: (event.target as HTMLInputElement).value }));
  }

  protected addGroup(): void {
    if (!this.canAddGroup()) return void this.refusal.set(LIMIT_TEXT.groups);
    this.refusal.set(null);
    this.draft.update((draft) => addGroup(draft));
  }

  protected removeGroup(index: number): void {
    this.refusal.set(null);
    this.draft.update((draft) => removeGroup(draft, index));
  }

  protected onMode(index: number, event: Event): void {
    this.draft.update((draft) => setGroupMode(draft, index, (event.target as HTMLSelectElement).value === 'or' ? 'or' : 'and'));
  }

  protected onAddCondition(groupIndex: number, event: Event): void {
    const select = event.target as HTMLSelectElement;
    const key = select.value;
    select.value = '';
    if (key === '') return;
    if (!this.canAddCondition(groupIndex)) return void this.refusal.set(LIMIT_TEXT.conditions);
    this.refusal.set(null);
    this.draft.update((draft) => addCondition(draft, groupIndex, newCondition(key, this.choices())));
  }

  protected onCondition(groupIndex: number, conditionIndex: number, condition: QueryCondition): void {
    this.draft.update((draft) => replaceCondition(draft, groupIndex, conditionIndex, condition));
  }

  protected onRemoveCondition(groupIndex: number, conditionIndex: number): void {
    this.refusal.set(null);
    this.draft.update((draft) => removeCondition(draft, groupIndex, conditionIndex));
  }

  protected async save(): Promise<void> {
    if (this.validation()?.ok !== true) return void this.message.set('Fix the problems listed below first.');
    const refusal = await this.store.updateQuery(this.search().id, this.draft());
    this.message.set(refusal);
    if (refusal === null) this.closed.emit();
  }
}
