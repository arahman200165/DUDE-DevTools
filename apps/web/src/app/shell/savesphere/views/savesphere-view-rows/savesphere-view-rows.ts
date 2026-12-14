import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { itemTypeRowId } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { relationTitle } from '../../properties/property-values';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereStructureStore } from '../../types/structure.store';
import { cellPlainText, computedCell, storedCell } from '../cell-format';
import { countText, pageSummary, type Row } from '../paging-model';
import { SaveSphereViewsStore } from '../views.store';

/** The properties a list row shows after its title and type. */
export const LIST_PROPERTY_MAX = 3;

export interface ListCell { readonly id: string; readonly label: string; readonly text: string; readonly error: boolean }

/**
 * The list view (32-SS5, Milestone 1011; PD-246): compact rows with the title (a link), the type, the first three chosen properties, the tags and when the item was last updated; the same paging (200 rows and
 * a keyset "Load more") and grouping as the table. A computed property is read-only and shows its typed error in words; nothing here edits. Reads the open view from `SaveSphereViewsStore`.
 */
@Component({
  selector: 'app-savesphere-view-rows',
  imports: [RouterLink, SaveSphereNotice, StatusGlyph],
  templateUrl: './savesphere-view-rows.html',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class SaveSphereViewRows {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly structure = inject(SaveSphereStructureStore);

  protected readonly sections = this.store.sections;
  protected readonly summary = computed(() => pageSummary(this.store.page()));
  protected readonly countText = countText;
  private readonly shown = computed(() =>
    this.store.draft().visibleProperties.slice(0, LIST_PROPERTY_MAX).map((id) => this.store.choices().find((choice) => choice.id === id)).filter((choice) => choice !== undefined),
  );

  protected typeName(row: Row): string {
    const id = itemTypeRowId(row.item);
    return this.structure.types().find((type) => type.id === id)?.name ?? row.item.type;
  }

  protected cells(row: Row): ListCell[] {
    const out: ListCell[] = [];
    for (const choice of this.shown()) {
      const cell = choice.computed ? computedCell(row.computed[choice.id], choice.family) : storedCell(choice.def, this.store.valueOf(row, choice.id));
      if (cell.kind === 'empty' || (cell.kind === 'check' && !cell.checked)) continue;
      out.push({ id: choice.id, label: choice.label, text: cellPlainText(cell, (id) => relationTitle(this.store.titleOf, id)), error: cell.kind === 'error' });
    }
    return out;
  }

  protected updated(row: Row): string {
    return row.item.updatedAt.slice(0, 10);
  }

  protected title(row: Row): string {
    return row.item.title.trim() === '' ? 'Untitled' : row.item.title;
  }
}
