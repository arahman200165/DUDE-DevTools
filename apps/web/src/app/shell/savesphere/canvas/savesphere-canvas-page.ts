import { Component, computed, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { canvasJumpFromQuery } from '../../../core/savesphere/canvas/canvas-jump';
import { itemTitle } from '../../../core/savesphere/savesphere-view-model';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereCanvasViewComponent } from './savesphere-canvas-view';
import { ItemCommentsPanel } from '../../../shared/components/item-comments/item-comments-panel';
import { injectOwnerItemComments } from '../comments/owner-item-comments';
import { recordOpenedItem } from '../record-opened';

/**
 * `/savesphere/:itemId/canvas` -- the canvas page (32-SS4, Milestone 991 part A, PD-233; inside shell exception #15, under the SaveSphere destination). A `canvas` item opens here: the page reads the item through `SaveSphereStore`
 * like the detail and the PDF page do, says so when it is not a canvas, and hands the item to the lazy canvas view, which opens the item's document over the Hub document socket and is editable while the Hub link is live
 * (view only for an item in the trash). Part B (Milestone 991) made it editable. Milestone 994: a canvas is created from the New menus and linked from the item, a search result opens it at `?element=<id>`,
 * and the view exports SVG and PNG.
 */
@Component({
  selector: 'app-savesphere-canvas-page',
  imports: [RouterLink, SaveSphereCanvasViewComponent, ItemCommentsPanel],
  templateUrl: './savesphere-canvas-page.html',
})
export class SaveSphereCanvasPage {
  protected readonly store = inject(SaveSphereStore);
  private readonly route = inject(ActivatedRoute);

  protected readonly itemId = toSignal(this.route.paramMap.pipe(map((params) => params.get('itemId'))), { initialValue: this.route.snapshot.paramMap.get('itemId') });

  /** A search result's element (`?element=<id>`), read strictly: a plain identifier of 1 to 40 characters or nothing (Milestone 994). */
  protected readonly jumpTo = toSignal(this.route.queryParamMap.pipe(map((params) => canvasJumpFromQuery((name) => params.get(name)))), { initialValue: canvasJumpFromQuery((name) => this.route.snapshot.queryParamMap.get(name)) });

  /** The item's comments (PD-276), and the thread a link from the item page asked for. */
  protected readonly comments = injectOwnerItemComments(() => this.itemId());
  protected readonly focusThread = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('comment'))), { initialValue: this.route.snapshot.queryParamMap.get('comment') });

  protected readonly title = computed(() => {
    const item = this.store.detailItem();
    return item === null ? 'Canvas' : itemTitle(item);
  });
  protected readonly trashed = computed(() => this.store.detailItem()?.trashedAt != null);
  protected readonly itemLoaded = computed(() => this.store.detailItem()?.id === this.itemId() && this.store.detailStatus() === 'loaded');
  /** What the page says instead of the canvas: still loading, an error, or an item that is not a canvas. */
  protected readonly blocked = computed(() => {
    if (this.store.detailStatus() === 'error') return { kind: 'error' as const, text: this.store.detailError()?.message ?? 'The item could not be loaded.' };
    if (!this.itemLoaded()) return { kind: 'loading' as const, text: 'Loading the canvas…' };
    if (this.store.detailItem()?.type !== 'canvas') return { kind: 'not-canvas' as const, text: 'This item is not a canvas.' };
    return null;
  });

  constructor() {
    recordOpenedItem(this.itemId);
    effect(() => {
      const id = this.itemId();
      if (id !== null) untracked(() => { if (this.store.detailItem()?.id !== id || this.store.detailStatus() === 'error') void this.store.openItem(id); });
    });
  }

  protected reloadItem(): void {
    const id = this.itemId();
    if (id !== null) void this.store.openItem(id);
  }
}
