import { Component, computed, inject, output, signal } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereMoveItemsPanel } from '../savesphere-move-items-panel/savesphere-move-items-panel';
import { SaveSpherePropertyEditor } from '../savesphere-property-editor/savesphere-property-editor';
import { SaveSphereTypeForm } from '../savesphere-type-form/savesphere-type-form';
import { SaveSphereTypeIcon } from '../savesphere-type-icon/savesphere-type-icon';
import { STRUCTURE_NEEDS_HUB } from '../structure.port';
import { SaveSphereStructureStore } from '../structure.store';
import { deleteGuard, moveTargets, ownerTypeLimitReached } from '../type-model';

type Panel = 'edit' | 'new' | 'move' | 'delete';

/**
 * Types (32-SS5, Milestone 1009; PD-243), a lazy page of the SaveSphere destination opened from the list's "Types" button: the type list (built-in types flagged, owner types editable), create, rename, icon,
 * body template and default notebook, reorder, delete (an owner type with items is refused with the count and a pointer to the move action) and, per type, the property definition editor. Reads and
 * writes only through `SaveSphereStructureStore`; an unreachable Hub is an error state with Retry, never a spinner that does not end.
 */
@Component({
  selector: 'app-savesphere-types-page',
  imports: [SaveSphereTypeForm, SaveSphereTypeIcon, SaveSpherePropertyEditor, SaveSphereMoveItemsPanel, SaveSphereNotice, StatusGlyph],
  templateUrl: './savesphere-types-page.html',
})
export class SaveSphereTypesPage {
  protected readonly store = inject(SaveSphereStructureStore);
  readonly closed = output<void>();

  protected readonly panel = signal<Panel>('edit');
  protected readonly rowError = signal<string | null>(null);
  protected readonly needsHub = STRUCTURE_NEEDS_HUB;
  protected readonly limitReached = computed(() => ownerTypeLimitReached(this.store.types()));
  protected readonly selected = this.store.selectedType;
  protected readonly guard = computed(() => (this.selected() === null ? null : deleteGuard(this.selected()!)));
  protected readonly canMove = computed(() => {
    const type = this.selected();
    return type !== null && type.itemCount > 0 && moveTargets(this.store.types(), type.id).length > 0;
  });

  constructor() {
    this.store.ensureLoaded();
  }

  protected select(id: string): void {
    this.rowError.set(null);
    this.panel.set('edit');
    this.store.select(id);
  }

  protected startNew(): void {
    this.rowError.set(null);
    this.store.select(null);
    this.panel.set('new');
  }

  protected async move(id: string, direction: 'up' | 'down'): Promise<void> {
    this.rowError.set(await this.store.moveType(id, direction));
  }

  protected async confirmDelete(): Promise<void> {
    const type = this.selected();
    if (type === null) return;
    const text = await this.store.deleteType(type.id);
    this.rowError.set(text);
    if (text === null) this.panel.set('edit');
  }

  protected onCreated(): void {
    this.panel.set('edit');
  }
}
