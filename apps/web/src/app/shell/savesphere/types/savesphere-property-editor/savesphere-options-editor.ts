import { Component, input, output, signal } from '@angular/core';
import {
  OPTION_COLORS, OPTION_COLOR_LABELS, OPTION_DOT_CLASS, SELECT_OPTIONS_MAX, addOption, moveOption, optionColorOf, recolorOption, removeOption, renameOption,
  type OptionDraft,
} from '../property-model';

/**
 * The options of a select or multi-select property (32-SS5, Milestone 1009; PD-244): add, rename, recolor, reorder and remove. A color is a theme token name drawn as a dot (`bg-accent`, `bg-success`, ...), never a
 * hex value, and always has its name beside it so color is never the only signal. Removing an option clears that value on the items that use it (the Hub does that when the definition is saved); the page says so.
 * A controlled component: the parent owns the list.
 */
@Component({
  selector: 'app-savesphere-options-editor',
  template: `
    <fieldset class="space-y-1">
      <legend class="text-ui-xs text-text-muted">Options ({{ options().length }} of {{ max }}). Removing an option clears that value on every item that uses it when you save.</legend>
      <ul class="space-y-1" aria-label="Options">
        @for (option of options(); track option.id; let first = $first; let last = $last) {
          <li class="flex flex-wrap items-center gap-1" [attr.data-option-id]="option.id">
            <span class="inline-block size-2.5 shrink-0 rounded-full border border-border" [class]="dot(option.color)" aria-hidden="true"></span>
            <label class="sr-only" [for]="'option-name-' + option.id">Option name</label>
            <input [id]="'option-name-' + option.id" type="text" class="dude-input w-40" maxlength="80" autocomplete="off" [value]="option.name" [attr.aria-invalid]="errors()[option.id] ? 'true' : null" (input)="rename(option.id, $event)" />
            <label class="sr-only" [for]="'option-color-' + option.id">Color of {{ option.name || 'this option' }}</label>
            <select [id]="'option-color-' + option.id" class="dude-input" (change)="recolor(option.id, $event)">
              <option value="" [selected]="colorOf(option.color) === null">No color</option>
              @for (color of colors; track color) {
                <option [value]="color" [selected]="colorOf(option.color) === color">{{ colorLabels[color] }}</option>
              }
            </select>
            <button type="button" class="dude-chip dude-chip-off" [disabled]="first" [attr.aria-label]="'Move ' + (option.name || 'option') + ' up'" (click)="move(option.id, 'up')">Up</button>
            <button type="button" class="dude-chip dude-chip-off" [disabled]="last" [attr.aria-label]="'Move ' + (option.name || 'option') + ' down'" (click)="move(option.id, 'down')">Down</button>
            <button type="button" class="dude-chip dude-chip-off" [attr.aria-label]="'Remove ' + (option.name || 'option')" (click)="remove(option.id)">Remove</button>
            @if (errors()[option.id]; as message) {
              <span class="basis-full text-ui-xs text-error" role="alert">{{ message }}</span>
            }
          </li>
        }
      </ul>
      <div class="flex items-center gap-1">
        <label class="sr-only" for="option-new">New option name</label>
        <input id="option-new" type="text" class="dude-input w-40" maxlength="80" autocomplete="off" placeholder="New option" [value]="draft()" (input)="draft.set($any($event.target).value)" (keydown.enter)="add($event)" />
        <button type="button" class="dude-chip dude-chip-on" [disabled]="draft().trim() === '' || options().length >= max" (click)="add($event)">Add option</button>
      </div>
    </fieldset>
  `,
})
export class SaveSphereOptionsEditor {
  readonly options = input.required<readonly OptionDraft[]>();
  /** Per option ID, the problem with its name. */
  readonly errors = input<Readonly<Record<string, string>>>({});
  readonly optionsChange = output<readonly OptionDraft[]>();

  protected readonly draft = signal('');
  protected readonly colors = OPTION_COLORS;
  protected readonly colorLabels = OPTION_COLOR_LABELS;
  protected readonly max = SELECT_OPTIONS_MAX;
  protected readonly colorOf = optionColorOf;

  protected dot(color: string | null): string {
    const known = optionColorOf(color);
    return known === null ? '' : OPTION_DOT_CLASS[known];
  }

  protected add(event: Event): void {
    event.preventDefault();
    const name = this.draft().trim();
    if (name === '') return;
    this.optionsChange.emit(addOption(this.options(), name));
    this.draft.set('');
  }

  protected rename(id: string, event: Event): void {
    this.optionsChange.emit(renameOption(this.options(), id, (event.target as HTMLInputElement).value));
  }

  protected recolor(id: string, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.optionsChange.emit(recolorOption(this.options(), id, value === '' ? null : value));
  }

  protected move(id: string, direction: 'up' | 'down'): void {
    this.optionsChange.emit(moveOption(this.options(), id, direction));
  }

  protected remove(id: string): void {
    this.optionsChange.emit(removeOption(this.options(), id));
  }
}
