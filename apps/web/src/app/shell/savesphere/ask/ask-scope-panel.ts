import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereStructureStore } from '../types/structure.store';
import { AskStore } from './ask.store';
import { hasScope, isItemId } from './ask-view';

/**
 * The scope filters of the Ask panel (32-SS5, Milestone 1036, PD-258): a notebook, a collection, an item type, a date range (on the last-updated time) and "only this item and its links". The pickers read what the list and
 * the type picker already load (`SaveSphereStore.collections()`, `SaveSphereStructureStore.choices()`); nothing is loaded here that the SaveSphere screens do not load. In `item` mode (the side panel of an item) the scope
 * is fixed to that item and only the general-knowledge choice is offered. The vault is never in any scope: the Hub never retrieves it.
 */
@Component({
  selector: 'app-ask-scope-panel',
  imports: [RouterLink],
  template: `
    <fieldset class="flex flex-col gap-2 rounded-sm border border-border px-2 py-1.5" data-testid="ask-scope">
      <legend class="px-1 text-ui-xs font-semibold uppercase tracking-wider text-text-muted">{{ mode() === 'item' ? 'Scope' : 'Search only' }}</legend>
      @if (mode() === 'full') {
        <div class="flex flex-wrap items-end gap-2">
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ask-notebook">Notebook
            <select id="ask-notebook" class="dude-input max-w-48" [value]="store.filters().notebookId" (change)="store.setFilters({ notebookId: value($event) })" data-testid="ask-notebook">
              <option value="">Any notebook</option>
              @for (option of notebooks(); track option.id) { <option [value]="option.id" [selected]="store.filters().notebookId === option.id">{{ option.path }}</option> }
            </select>
          </label>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ask-collection">Collection
            <select id="ask-collection" class="dude-input max-w-56" [value]="store.filters().collectionId" (change)="store.setFilters({ collectionId: value($event) })" data-testid="ask-collection">
              <option value="">Any collection</option>
              @for (option of nested(); track option.id) { <option [value]="option.id" [selected]="store.filters().collectionId === option.id">{{ option.path }}</option> }
            </select>
          </label>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ask-type">Type
            <select id="ask-type" class="dude-input max-w-40" [value]="store.filters().typeId" (change)="store.setFilters({ typeId: value($event) })" data-testid="ask-type">
              <option value="">Any type</option>
              @for (choice of types.choices(); track choice.typeId) { <option [value]="choice.typeId" [selected]="store.filters().typeId === choice.typeId">{{ choice.label }}</option> }
            </select>
          </label>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ask-from">Updated from
            <input id="ask-from" type="date" class="dude-input" [value]="store.filters().dateFrom" (change)="store.setFilters({ dateFrom: value($event) })" data-testid="ask-from" />
          </label>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ask-to">to
            <input id="ask-to" type="date" class="dude-input" [value]="store.filters().dateTo" (change)="store.setFilters({ dateTo: value($event) })" data-testid="ask-to" />
          </label>
        </div>
        @if (hasItem()) {
          <p class="flex flex-wrap items-center gap-2 text-ui text-text" data-testid="ask-only-item">
            <span>Only <a [routerLink]="['/savesphere', store.filters().onlyItemId]" class="text-accent underline">this item</a> and its links.</span>
            <button type="button" class="dude-chip dude-chip-off" (click)="store.setFilters({ onlyItemId: '' })" data-testid="ask-only-item-clear">Search everything instead</button>
          </p>
        }
        @if (store.scopeProblem(); as problem) { <p class="text-ui text-error" role="alert" data-testid="ask-scope-problem">{{ problem }}</p> }
      } @else {
        <p class="text-ui text-text" data-testid="ask-only-item">Only this item and its links.</p>
      }
      <label class="flex items-center gap-1 text-ui text-text">
        <input type="checkbox" [checked]="store.allowGeneralKnowledge()" (change)="store.setAllowGeneralKnowledge(checked($event))" data-testid="ask-allow-general" />
        If nothing matches, answer from general knowledge (it will be labelled as not from your notes)
      </label>
      @if (mode() === 'full' && narrowed()) {
        <div><button type="button" class="dude-chip dude-chip-off" (click)="store.clearFilters(false)" data-testid="ask-clear-filters">Clear filters</button></div>
      }
    </fieldset>
  `,
})
export class AskScopePanel {
  protected readonly store = inject(AskStore);
  private readonly library = inject(SaveSphereStore);
  protected readonly types = inject(SaveSphereStructureStore);
  readonly mode = input<'full' | 'item'>('full');

  protected readonly notebooks = computed(() => this.library.collections().filter((c) => c.kind === 'notebook'));
  protected readonly nested = computed(() => this.library.collections().filter((c) => c.kind === 'collection'));
  protected readonly hasItem = computed(() => isItemId(this.store.filters().onlyItemId));
  protected readonly narrowed = computed(() => hasScope(this.store.filters()));

  constructor() {
    // The same loads the list and the type picker do; a no-op when they already ran.
    if (this.library.collections().length === 0) void this.library.loadFacets({ silent: true });
    this.types.ensureLoaded();
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }
}
