import { Component, Injector, afterNextRender, computed, inject, signal } from '@angular/core';
import { validateQuery } from '@dude-devtools/savesphere';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { collectionLabelOf, describeQuery, draftFromLibrary, hasSearchToSave, storedQueryOf, SEARCH_NAME_MAX } from '../searches-model';
import { SaveSphereSearchesStore } from '../searches.store';
import { describeIssue, draftToRaw } from '../../views/query-builder-model';

/**
 * "Save this search" on the SaveSphere list (32-SS5, Milestone 1013; PD-246): captures what the search box and the filters mean right now (the text, the type, tag, collection, pinned, needs review, the view and the
 * date range) as a query of the portable query model, shows it in words, and stores it under a name. Nothing is saved until Save is pressed; the query is checked with `validateQuery` first. The saved search is
 * listed under Saved searches and re-runs whenever it is opened. A button that cannot do anything yet (nothing typed, no filter) is disabled with its reason beside it. Reads the list's own state from
 * `SaveSphereStore` and writes only through `SaveSphereSearchesStore`.
 */
@Component({
  selector: 'app-savesphere-save-search',
  templateUrl: './savesphere-save-search.html',
})
export class SaveSphereSaveSearch {
  protected readonly store = inject(SaveSphereSearchesStore);
  private readonly library = inject(SaveSphereStore);
  private readonly injector = inject(Injector);

  protected readonly open = signal(false);
  protected readonly name = signal('');
  protected readonly message = signal<string | null>(null);
  protected readonly nameMax = SEARCH_NAME_MAX;

  protected readonly state = computed(() => ({ text: this.library.searchText(), filters: this.library.filters(), range: this.library.searchDateRange() }));
  protected readonly savable = computed(() => hasSearchToSave(this.state()));
  protected readonly draft = computed(() => draftFromLibrary(this.state()));
  protected readonly lines = computed(() => describeQuery(storedQueryOf(this.draft()), { collection: (id) => collectionLabelOf(this.library.collections(), id) }));
  protected readonly busy = computed(() => this.store.isBusy('search:new'));

  constructor() {
    // The count against the limit of 100 needs the list; nothing is read where the host has no Hub.
    this.store.ensureLoaded();
  }

  protected begin(): void {
    this.message.set(null);
    this.name.set(this.suggestName());
    this.open.set(true);
    afterNextRender(() => document.getElementById('savesphere-save-search-name')?.focus(), { injector: this.injector });
  }

  private suggestName(): string {
    const text = this.state().text.trim();
    return text === '' ? '' : text.slice(0, SEARCH_NAME_MAX);
  }

  protected cancel(): void {
    this.open.set(false);
    this.message.set(null);
  }

  protected onName(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    const validation = validateQuery(draftToRaw(draft), []);
    if (!validation.ok) {
      this.message.set(validation.issues.map((issue) => describeIssue(issue).text).join(' '));
      return;
    }
    const result = await this.store.create(this.name(), draft);
    if (!result.ok) return void this.message.set(result.text);
    this.open.set(false);
    this.message.set(null);
  }
}
