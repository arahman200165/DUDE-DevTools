import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereMoveItemsPanel } from '../../types/savesphere-move-items-panel/savesphere-move-items-panel';
import { SaveSphereStructureStore } from '../../types/structure.store';
import { SaveSphereItemPropertiesStore } from '../item-properties.store';
import { ITEM_PROPERTIES_NEED_HUB } from '../item-properties.port';
import { sourceMetaRows } from '../property-values';
import { SaveSpherePropertyField } from '../savesphere-property-field/savesphere-property-field';

/**
 * The item property panel of the detail screen (32-SS5, Milestone 1010; PD-244, PD-245, PD-262): the item's type (Change type opens the existing two-step "Move items to type" flow for this one item), its
 * properties as typed editors by kind (`SaveSpherePropertyField`), the formula and rollup values computed here and read-only, and the read-only "Imported metadata" block for what `source_meta` holds that no property
 * holds yet. Rendered inside an `@defer` block, so none of it (nor the formula engine) is in the initial bundle. Hub web only: on other hosts it says properties need the Hub. Reads and writes only through
 * `SaveSphereItemPropertiesStore`.
 */
@Component({
  selector: 'app-savesphere-property-panel',
  imports: [SaveSphereNotice, SaveSphereMoveItemsPanel, SaveSpherePropertyField],
  templateUrl: './savesphere-property-panel.html',
})
export class SaveSpherePropertyPanel {
  protected readonly store = inject(SaveSphereItemPropertiesStore);
  private readonly structure = inject(SaveSphereStructureStore);

  readonly itemId = input.required<string>();
  /** False for a trashed item or while the Hub is unreachable (the editors are then read-only). */
  readonly editable = input(true);

  protected readonly needsHub = ITEM_PROPERTIES_NEED_HUB;
  protected readonly changeOpen = signal(false);
  protected readonly selected = computed(() => [this.itemId()]);
  protected readonly meta = computed(() => {
    const block = this.store.sourceMeta();
    return block === null ? null : { ...sourceMetaRows(block.entries), promoted: block.promotedKeys.length };
  });
  protected readonly typeLabel = computed(() => this.store.typeName());

  constructor() {
    effect(() => {
      const id = this.itemId();
      if (!this.store.available) return;
      untracked(() => {
        this.changeOpen.set(false);
        void this.store.open(id);
      });
    });
    // After the move finishes the item is in another type: read its values and definitions again.
    effect(() => {
      if (this.structure.moveFlow().phase === 'done') untracked(() => void this.store.refresh());
    });
  }

  protected retry(): void {
    void this.store.open(this.itemId());
  }
}
