import { Component, computed, inject, input, signal } from '@angular/core';
import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { PROPERTIES_PER_TYPE_MAX, dependentNames, propertyDeleteText, propertyLimitReached, propertyRows, type PropertyRow } from '../property-model';
import { SaveSphereStructureStore } from '../structure.store';
import { canConvertFrom } from '../kind-change-model';
import { SaveSphereKindChangePanel } from './savesphere-kind-change-panel';
import { SaveSpherePropertyForm } from './savesphere-property-form';

type Mode = { readonly kind: 'add' } | { readonly kind: 'edit' | 'kind' | 'delete'; readonly id: string };

/**
 * The property definitions of one type (32-SS5, Milestone 1009; PD-244): the ordered list with Edit, Change kind, Up, Down and Delete per property, and "Add property" for the ten kinds. One inline panel
 * is open at a time (the form, the two-step kind change, or the delete confirmation). A built-in property cannot be deleted or have its kind changed. Reads and writes only through the structure store.
 */
@Component({
  selector: 'app-savesphere-property-editor',
  imports: [SaveSpherePropertyForm, SaveSphereKindChangePanel, StatusGlyph],
  templateUrl: './savesphere-property-editor.html',
})
export class SaveSpherePropertyEditor {
  protected readonly store = inject(SaveSphereStructureStore);

  readonly typeId = input.required<string>();

  protected readonly mode = signal<Mode | null>(null);
  protected readonly rowError = signal<string | null>(null);
  protected readonly max = PROPERTIES_PER_TYPE_MAX;

  protected readonly defs = computed(() => this.store.selectedDefs());
  protected readonly rows = computed<readonly PropertyRow[]>(() =>
    propertyRows(this.defs(), {
      typeName: (id) => this.store.types().find((type) => type.id === id)?.name ?? null,
      propertyName: (id) => this.store.allDefs().find((def) => def.id === id)?.name ?? null,
    }),
  );
  protected readonly atLimit = computed(() => propertyLimitReached(this.defs()));
  protected readonly editing = computed<SaveSpherePropertyDef | null>(() => {
    const mode = this.mode();
    return mode !== null && mode.kind !== 'add' ? this.defs().find((def) => def.id === mode.id) ?? null : null;
  });
  protected readonly deleteInfo = computed(() => {
    const def = this.editing();
    return def === null || this.mode()?.kind !== 'delete' ? null : propertyDeleteText(def, dependentNames(this.store.allDefs(), def.id));
  });

  protected isMode(kind: Mode['kind'], id: string): boolean {
    const mode = this.mode();
    return mode !== null && mode.kind === kind && 'id' in mode && mode.id === id;
  }

  protected canChangeKind(row: PropertyRow): boolean {
    return !row.builtin && canConvertFrom(row.kind);
  }

  protected open(mode: Mode | null): void {
    this.rowError.set(null);
    this.mode.set(mode);
  }

  protected async move(row: PropertyRow, direction: 'up' | 'down'): Promise<void> {
    this.rowError.set(await this.store.moveProperty(this.typeId(), row.id, direction));
  }

  protected async confirmDelete(): Promise<void> {
    const def = this.editing();
    if (def === null) return;
    const text = await this.store.deleteProperty(def);
    this.rowError.set(text);
    if (text === null) this.mode.set(null);
  }
}
