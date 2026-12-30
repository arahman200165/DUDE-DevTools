import { Component, ElementRef, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereSearchHeader, SaveSphereSearchHit } from '@dude-devtools/contracts/hub';
import { startItemDrag } from '../../../core/savesphere/canvas/card-drag';
import { canDragAsCard, collectionLabel, type ItemRowModel } from '../../../core/savesphere/savesphere-view-model';
import { searchHeaderNotice, toSearchHitRow } from '../../../core/savesphere/savesphere-search';
import type { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereHighlight } from '../savesphere-highlight/savesphere-highlight';
import { SaveSphereNotice } from '../savesphere-notice/savesphere-notice';
import { SaveSphereShareMarks } from '../sharing/savesphere-share-marks';

/**
 * The search results of `/savesphere` (Milestone 872, chunk B; PD-168): ranked hits with the matched runs of the title and the best passage marked, the
 * type, flags, tags and collections of each item, honest states (searching, no results, error with Retry, an unreachable Hub) and the offset "Load more" of
 * the route. Keyboard: Down from the search box (the page calls `focusFirst`) lands on the first result, Up and Down move between results, Home and End jump,
 * Up from the first result and Escape return to the box, and Enter follows the focused link. Stateless apart from reading collection names: the page owns the
 * store calls. Nothing here writes the query anywhere.
 */
@Component({
  selector: 'app-savesphere-search-results',
  imports: [SaveSphereShareMarks, RouterLink, SaveSphereHighlight, SaveSphereNotice],
  templateUrl: './savesphere-search-results.html',
})
export class SaveSphereSearchResults {
  private readonly store = inject(SaveSphereStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly hits = input.required<readonly SaveSphereSearchHit[]>();
  readonly status = input.required<'idle' | 'loading' | 'loaded' | 'error'>();
  readonly error = input<SaveSphereError | null>(null);
  /** How the search ran (Milestone 1029): a plain line when it fell back to keyword results, a small badge when it ran hybrid. Null for a replica or an older Hub. */
  readonly header = input<SaveSphereSearchHeader | null>(null);
  readonly canLoadMore = input(false);
  readonly loadingMore = input(false);
  readonly moreError = input<SaveSphereError | null>(null);
  /** A date range the Hub is not asked about, said instead of results. */
  readonly rangeError = input<string | null>(null);

  readonly retry = output<void>();
  readonly loadMore = output<void>();
  /** Up from the first result, or Escape: the page puts focus back in the search box. */
  readonly leave = output<void>();

  protected readonly headerNotice = computed(() => searchHeaderNotice(this.header()));

  protected readonly rows = computed(() => {
    const now = Date.now();
    return this.hits().map((hit) => ({ ...toSearchHitRow(hit, now), collections: hit.item.collectionIds.slice(0, 3).map((id) => collectionLabel(this.store.collections(), id)), moreCollections: Math.max(0, hit.item.collectionIds.length - 3) }));
  });

  /** A hit can be dragged onto a canvas as an item card (Milestone 993): the id travels, never the snippet. */
  protected canDrag(item: ItemRowModel): boolean {
    return canDragAsCard(item);
  }
  protected onDragStart(event: DragEvent, item: ItemRowModel): void {
    if (canDragAsCard(item)) startItemDrag(event, item.id, item.title);
  }

  /** One short sentence for the polite live region: counts only, never the query or any item text. */
  protected readonly liveText = computed(() => {
    if (this.rangeError() !== null) return '';
    switch (this.status()) {
      case 'loading': return 'Searching.';
      case 'loaded': {
        const n = this.hits().length;
        return n === 0 ? 'No results.' : `${n} ${n === 1 ? 'result' : 'results'}${this.canLoadMore() ? ' so far' : ''}.`;
      }
      default: return '';
    }
  });

  focusFirst(): boolean {
    const first = this.links()[0];
    first?.focus();
    return first !== undefined;
  }

  private links(): HTMLElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('a[data-result-link]'));
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const links = this.links();
    const at = links.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      links[Math.min(links.length - 1, at + 1)].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (at === 0) this.leave.emit();
      else links[at - 1].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      links[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      links[links.length - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.leave.emit();
    }
  }
}
