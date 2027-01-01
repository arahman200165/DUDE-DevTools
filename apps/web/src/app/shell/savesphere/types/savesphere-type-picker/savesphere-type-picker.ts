import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { SaveSphereStructureStore } from '../structure.store';
import { SaveSphereTypeIcon } from '../savesphere-type-icon/savesphere-type-icon';

/**
 * The type picker of "New" (32-SS5, Milestone 1009; PD-243): choose a base kind or a type (note, task, journal, flashcard, person, event or an owner type) and create. Creating goes through the existing
 * create-item path: the type's body template is written into the new note, its default notebook is the item's notebook, and the new item opens. Lazy (`@defer` in the list), on Hub web and a desktop (without the owner bridge: notes, tasks and owner types), and absent while the
 * list shows a cached copy (a create needs the Hub). A native select and button, so it is keyboard and screen-reader complete.
 */
@Component({
  selector: 'app-savesphere-type-picker',
  imports: [SaveSphereTypeIcon],
  template: `
    @if (store.available && store.canEdit && store.choices().length > 0) {
      <form class="flex items-center gap-1" data-testid="savesphere-type-picker" (submit)="create($event)">
        <span class="text-text-muted" aria-hidden="true"><app-savesphere-type-icon [icon]="selected()?.icon ?? 'note'" /></span>
        <label for="savesphere-new-type" class="sr-only">Type of the new item</label>
        <select id="savesphere-new-type" class="dude-input max-w-40" [disabled]="creating() || store.offline()" (change)="choose($event)">
          @for (choice of store.choices(); track choice.typeId) {
            <option [value]="choice.typeId" [selected]="selected()?.typeId === choice.typeId">{{ choice.label }}</option>
          }
        </select>
        <button type="submit" class="dude-chip dude-chip-off" data-testid="savesphere-new-of-type" [disabled]="creating() || store.offline()" [attr.title]="store.offline() ? 'Creating an item needs the Hub.' : null">
          {{ creating() ? 'Creating…' : 'New of type' }}
        </button>
      </form>
      <div role="status" aria-live="polite" class="sr-only">{{ creating() ? 'Creating the item' : '' }}</div>
      @if (store.notice(); as notice) {
        @if (notice.kind === 'error') {
          <p class="basis-full text-ui-xs text-error" role="alert" data-testid="savesphere-type-picker-error">{{ notice.text }}</p>
        }
      }
    }
  `,
})
export class SaveSphereTypePicker {
  protected readonly store = inject(SaveSphereStructureStore);
  private readonly router = inject(Router);

  protected readonly creating = signal(false);
  private readonly chosen = signal<string | null>(null);
  protected readonly selected = computed(() => {
    const choices = this.store.choices();
    return choices.find((choice) => choice.typeId === this.chosen()) ?? choices.find((choice) => choice.typeId === 'builtin:note') ?? choices[0] ?? null;
  });

  constructor() {
    this.store.ensureLoaded();
  }

  protected choose(event: Event): void {
    this.chosen.set((event.target as HTMLSelectElement).value);
  }

  protected async create(event: Event): Promise<void> {
    event.preventDefault();
    const choice = this.selected();
    if (choice === null || this.creating()) return;
    this.creating.set(true);
    try {
      const item = await this.store.createOfType(choice.typeId);
      if (item !== null) await this.router.navigate(['/savesphere', item.id]);
    } finally {
      this.creating.set(false);
    }
  }
}
