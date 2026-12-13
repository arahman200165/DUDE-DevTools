import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { mapSaveSphereError } from '../../../../core/savesphere/savesphere-errors';
import { SaveSphereItemPropertiesStore } from '../item-properties.store';
import { RELATION_LIMIT } from '../property-values';
import { noMatchText, relationRoom, relationStatusText, type RelationCandidate } from '../relation-picker-model';

let nextId = 0;
const DEBOUNCE_MS = 200;

type PickerStatus = 'loading' | 'ready' | 'error';

/**
 * The relation picker (32-SS5, Milestone 1010; PD-244, PD-264): a searchable combobox over items that returns item IDs. Recent items for an empty box, the Hub's search otherwise, through the properties store's
 * `findRelatable`: never the vault or the trash, never the item being edited or one already related, and, when the relation names a target type, only items of that type (`relation-picker-model.ts`). A relation
 * holds at most 100 items: the box says how many places are left and is disabled when there are none. Listbox and option roles with `aria-activedescendant`, Arrow keys, Enter adds the active item (the
 * list stays open for more), Escape closes it; a failed search says it could not search, never "no results", and a stale answer is dropped. Lazy: only ever rendered by the property editors.
 */
@Component({
  selector: 'app-savesphere-relation-picker',
  templateUrl: './savesphere-relation-picker.html',
})
export class SaveSphereRelationPicker {
  private readonly store = inject(SaveSphereItemPropertiesStore);
  private readonly injector = inject(Injector);

  /** The type row the relation points to, or null for any type. */
  readonly targetTypeId = input<string | null>(null);
  /** Items that must not be offered: the item being edited and the ones already related. */
  readonly excludeIds = input<readonly string[]>([]);
  /** How many items the relation holds now (against the limit of 100). */
  readonly count = input(0);
  readonly label = input('Find an item to relate');
  /** The IDs of the chosen items. */
  readonly picked = output<readonly string[]>();
  readonly closed = output<void>();

  private readonly uid = nextId++;
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  protected readonly inputId = `savesphere-relation-picker-${this.uid}`;
  protected readonly listId = `savesphere-relation-picker-list-${this.uid}`;
  protected readonly query = signal('');
  protected readonly results = signal<readonly RelationCandidate[]>([]);
  protected readonly status = signal<PickerStatus>('loading');
  protected readonly error = signal<string | null>(null);
  protected readonly active = signal(-1);
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly room = computed(() => relationRoom(this.count()));
  protected readonly full = computed(() => this.room() === 0);
  protected readonly limitText = computed(() => relationStatusText(this.count(), RELATION_LIMIT));
  protected readonly emptyText = computed(() => noMatchText(this.targetTypeId() !== null));
  protected readonly activeId = computed(() => (this.active() >= 0 && this.active() < this.results().length ? `${this.listId}-${this.active()}` : null));

  constructor() {
    this.search('', true);
    afterNextRender(() => this.field()?.nativeElement.focus(), { injector: this.injector });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.request++;
    });
  }

  protected optionId(index: number): string {
    return `${this.listId}-${index}`;
  }

  protected onInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.query.set(value);
    this.search(value, false);
  }

  private search(text: string, immediate: boolean): void {
    clearTimeout(this.timer);
    const mine = ++this.request;
    this.status.set('loading');
    const run = (): void => {
      this.store.findRelatable(text, { targetTypeId: this.targetTypeId(), excludeIds: new Set(this.excludeIds()) }).then(
        (found) => {
          if (mine !== this.request) return;
          this.results.set(found);
          this.status.set('ready');
          this.error.set(null);
          this.active.set(found.length > 0 ? 0 : -1);
        },
        (failure: unknown) => {
          if (mine !== this.request) return;
          this.results.set([]);
          this.status.set('error');
          this.error.set(mapSaveSphereError(failure).message);
          this.active.set(-1);
        },
      );
    };
    if (immediate) run();
    else this.timer = setTimeout(run, DEBOUNCE_MS);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const count = this.results().length;
    switch (event.key) {
      case 'ArrowDown':
        if (count === 0) return;
        event.preventDefault();
        this.active.update((i) => (i + 1) % count);
        break;
      case 'ArrowUp':
        if (count === 0) return;
        event.preventDefault();
        this.active.update((i) => (i <= 0 ? count - 1 : i - 1));
        break;
      case 'Enter': {
        const candidate = this.results()[this.active()];
        event.preventDefault();
        if (candidate !== undefined) this.choose(candidate);
        break;
      }
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.closed.emit();
        break;
    }
  }

  protected choose(candidate: RelationCandidate): void {
    if (this.full()) return;
    this.picked.emit([candidate.id]);
    // The chosen item leaves the list; the list stays open for the next one, and the box keeps focus.
    const left = this.results().filter((entry) => entry.id !== candidate.id);
    this.results.set(left);
    this.active.set(left.length === 0 ? -1 : Math.min(this.active(), left.length - 1));
    this.field()?.nativeElement.focus();
  }
}
