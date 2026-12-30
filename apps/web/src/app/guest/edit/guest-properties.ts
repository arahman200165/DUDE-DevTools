import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { SaveSphereGuestEditableProperty } from '@dude-devtools/contracts/hub/savesphere-guest-write.schema';
import { GuestWriteApi } from './guest-write-api';

type Value = SaveSphereGuestEditableProperty['value'];

/**
 * An item's stored properties as a guest with `organize` may change them (32-SS6, Milestone 1071). The Hub tells no option list: a select offers only the option names already used on items this guest can
 * read. A relation is shown by the page and not edited here.
 */
@Component({
  selector: 'guest-properties',
  template: `
    <section aria-label="Edit properties" class="rounded-sm border border-border bg-panel p-3 text-sm">
      <h2 class="text-sm font-semibold">Edit properties</h2>
      @if (properties(); as list) {
        @if (list.length === 0) {
          <p class="mt-2 text-xs text-text-muted">This item has no property you can change.</p>
        }
        @for (property of list; track property.propertyId) {
          <form class="mt-2 flex flex-wrap items-center gap-2 text-xs" (submit)="save($event, property)">
            @switch (property.kind) {
              @case ('checkbox') {
                <label class="flex items-center gap-2"><input type="checkbox" name="value" [checked]="property.value === true" />{{ property.name }}</label>
              }
              @case ('select') {
                <label class="flex items-center gap-2">
                  {{ property.name }}
                  <select name="value" class="dude-input">
                    <option value="" [selected]="property.value === null">None</option>
                    @for (option of property.options; track option) {
                      <option [value]="option" [selected]="property.value === option">{{ option }}</option>
                    }
                  </select>
                </label>
              }
              @case ('multi-select') {
                <fieldset class="flex flex-wrap items-center gap-2">
                  <legend>{{ property.name }}</legend>
                  @for (option of property.options; track option) {
                    <label class="flex items-center gap-1"><input type="checkbox" name="value" [value]="option" [checked]="has(property, option)" />{{ option }}</label>
                  } @empty {
                    <span class="text-text-muted">No option is in use yet.</span>
                  }
                </fieldset>
              }
              @case ('relation') {
                <span class="text-text-muted">{{ property.name }}: linked items cannot be changed here.</span>
              }
              @default {
                <label class="flex min-w-0 items-center gap-2">
                  {{ property.name }}
                  <input name="value" class="dude-input" [type]="property.kind === 'number' ? 'number' : property.kind === 'date' && !timed(property) ? 'date' : 'text'" step="any" [value]="property.value ?? ''" />
                </label>
              }
            }
            @if (property.kind !== 'relation') {
              <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Save<span class="sr-only"> {{ property.name }}</span></button>
            }
          </form>
        }
      } @else if (!error()) {
        <p class="mt-2 text-xs text-text-muted">Loading…</p>
      }
      <p role="status" class="mt-2 text-xs text-text-muted">{{ status() }}</p>
      @if (error(); as message) {
        <p role="alert" class="text-xs text-error">{{ message }}</p>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestProperties {
  private readonly api = inject(GuestWriteApi);

  readonly itemId = input.required<string>();
  readonly changed = output<void>();

  protected readonly properties = signal<readonly SaveSphereGuestEditableProperty[] | null>(null);
  protected readonly busy = signal(false);
  protected readonly status = signal('');
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const itemId = this.itemId();
      untracked(() => void this.load(itemId));
    });
  }

  protected has(property: SaveSphereGuestEditableProperty, option: string): boolean {
    return Array.isArray(property.value) && property.value.includes(option);
  }

  /** A stored instant keeps its time: a date field would drop it. */
  protected timed(property: SaveSphereGuestEditableProperty): boolean {
    return typeof property.value === 'string' && property.value.includes('T');
  }

  protected async save(event: Event, property: SaveSphereGuestEditableProperty): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    const value = this.read(event.target as HTMLFormElement, property);
    this.busy.set(true);
    this.error.set(null);
    this.status.set('');
    try {
      const { property: saved } = await this.api.setProperty(this.itemId(), { propertyId: property.propertyId, value, basedOnRevision: property.revision });
      this.properties.update((list) => (list ?? []).map((p) => (p.propertyId === saved.propertyId ? saved : p)));
      const same = JSON.stringify(saved.value ?? null) === JSON.stringify(value) || (Array.isArray(value) && Array.isArray(saved.value) && [...value].sort().join() === [...saved.value].sort().join());
      this.status.set(same ? `${property.name} saved.` : `${property.name} was changed elsewhere. The current value is shown.`);
      this.changed.emit();
    } catch (error) {
      this.error.set(this.api.failed(error));
    } finally {
      this.busy.set(false);
    }
  }

  private read(form: HTMLFormElement, property: SaveSphereGuestEditableProperty): Value {
    const fields = [...form.querySelectorAll<HTMLInputElement>('[name="value"]')];
    const first = fields[0]?.value ?? '';
    switch (property.kind) {
      case 'checkbox':
        return fields[0]?.checked === true;
      case 'multi-select': {
        const chosen = fields.filter((field) => field.checked).map((field) => field.value);
        return chosen.length === 0 ? null : chosen;
      }
      case 'number':
        return first === '' ? null : Number(first);
      default:
        return first === '' ? null : first;
    }
  }

  private async load(itemId: string): Promise<void> {
    this.properties.set(null);
    this.error.set(null);
    this.status.set('');
    try {
      const { properties } = await this.api.properties(itemId);
      if (itemId === this.itemId()) this.properties.set(properties);
    } catch (error) {
      if (itemId === this.itemId()) this.error.set(this.api.failed(error));
    }
  }
}
