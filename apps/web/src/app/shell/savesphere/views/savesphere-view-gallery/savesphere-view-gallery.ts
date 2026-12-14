import { Component, DestroyRef, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { cardCells, titleOfRow, type CardCell } from '../card-cells';
import { SaveSphereGalleryCovers } from '../gallery-covers.service';
import { cardProperties, coverPropertyOf } from '../kind-settings';
import { countText, pageSummary, type Row } from '../paging-model';
import { SaveSphereGalleryCover } from '../savesphere-gallery-cover/savesphere-gallery-cover';
import { SaveSphereViewsStore } from '../views.store';

/**
 * The gallery view (32-SS5, Milestone 1012; PD-246): a responsive grid of cards, each with a cover (the cover property's image address, else the item's first image attachment, else the type's icon), the title
 * (a link) and up to three chosen properties; the same paging (a keyset "Load more") and grouping headers as the list. Covers load only as cards scroll into view, through the authenticated attachment path
 * (`SaveSphereGalleryCovers`, provided here so its object URLs are revoked with the view). Nothing here edits. Reads the open view from `SaveSphereViewsStore`.
 */
@Component({
  selector: 'app-savesphere-view-gallery',
  imports: [RouterLink, SaveSphereNotice, StatusGlyph, SaveSphereGalleryCover],
  providers: [SaveSphereGalleryCovers],
  templateUrl: './savesphere-view-gallery.html',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class SaveSphereViewGallery {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly covers = inject(SaveSphereGalleryCovers);

  protected readonly sections = this.store.sections;
  protected readonly summary = computed(() => pageSummary(this.store.page()));
  protected readonly countText = countText;
  protected readonly cover = computed(() => coverPropertyOf(this.store.draft().visibleProperties, this.store.choices()));
  private readonly cardChoices = computed(() => cardProperties(this.store.draft().visibleProperties, this.store.choices(), [this.cover()?.id]));
  protected title = titleOfRow;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.covers.destroy());
  }

  protected cells(row: Row): CardCell[] {
    return cardCells(this.cardChoices(), row, (r, id) => this.store.valueOf(r, id), this.store.titleOf);
  }

  protected coverValue(row: Row): unknown {
    const cover = this.cover();
    return cover === null ? null : this.store.valueOf(row, cover.id);
  }
}
