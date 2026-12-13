import { Component, computed, inject, input, signal } from '@angular/core';
import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { PROPERTY_KIND_LABELS } from '../../types/property-model';
import { SaveSphereItemPropertiesStore } from '../item-properties.store';
import { EMPTY_TEXT, isEditable } from '../property-values';
import { SaveSpherePropertyInput } from '../savesphere-property-input/savesphere-property-input';

let nextId = 0;

/**
 * One row of the item property panel (32-SS5, Milestone 1010; PD-244, PD-245): the property's name and kind, its typed editor (or, for a formula or rollup, the COMPUTED value read-only, with the typed error
 * value shown plainly), and its save state. An edit is validated with the portable validator (a refusal is a fixed sentence beside the field and nothing is sent), shown at once (optimistic) and written at the
 * revision the Hub last confirmed. A failed write keeps the edit in the field with Retry and Discard; a merge or a lossy conflict says what the Hub did, names the value that did not make it and offers it back,
 * so an edit is never silently dropped. The status area is a polite live region.
 */
@Component({
  selector: 'app-savesphere-property-field',
  imports: [StatusGlyph, SaveSpherePropertyInput],
  templateUrl: './savesphere-property-field.html',
})
export class SaveSpherePropertyField {
  protected readonly store = inject(SaveSphereItemPropertiesStore);

  readonly def = input.required<SaveSpherePropertyDef>();
  readonly itemId = input.required<string>();
  readonly editable = input(true);

  private readonly uid = nextId++;
  protected readonly labelId = `savesphere-property-label-${this.uid}`;
  protected readonly errorId = `savesphere-property-error-${this.uid}`;
  protected readonly validation = signal<string | null>(null);

  protected readonly kindLabel = computed(() => PROPERTY_KIND_LABELS[this.def().kind]);
  protected readonly stored = computed(() => isEditable(this.def()));
  protected readonly state = computed(() => this.store.fieldState(this.def().id));
  protected readonly value = computed(() => this.store.effectiveValue(this.def().id));
  protected readonly computedView = computed(() => this.store.computedValues().get(this.def().id));
  protected readonly canClear = computed(() => this.editable() && this.value() !== null && this.def().kind !== 'checkbox');
  protected readonly emptyText = EMPTY_TEXT;

  protected async onCommit(raw: unknown): Promise<void> {
    this.validation.set(await this.store.commit(this.def().id, raw));
  }

  protected clear(): void {
    this.validation.set(null);
    void this.store.write(this.def().id, null);
  }
}
