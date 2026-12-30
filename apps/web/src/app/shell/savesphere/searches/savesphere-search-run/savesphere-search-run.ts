import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { TYPE_LABELS, formatRelativeTime, itemTitle } from '../../../../core/savesphere/savesphere-view-model';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereShareButton } from '../../sharing/savesphere-share-button';
import type { ShareSubject } from '../../sharing/share-model';
import { SaveSphereFreezePanel } from '../savesphere-freeze-panel/savesphere-freeze-panel';
import { SaveSphereSearchEditor } from '../savesphere-search-editor/savesphere-search-editor';
import { SaveSphereSearchIcon } from '../savesphere-search-icon/savesphere-search-icon';
import { SEARCH_TRUNCATED_NOTE, SMART_READONLY_NOTE, TRUNCATED_NOTE } from '../searches-model';
import { SaveSphereSearchesStore } from '../searches.store';
import { SaveSphereNotebookMarks } from '../../sharing/savesphere-notebook-marks';

/**
 * The open saved search or smart collection in the main column (32-SS5, Milestone 1013; PD-246): a saved search re-runs each time it is opened; a smart collection lists its members, evaluated now, read-only
 * (the page offers no drag-in and no add-to; it names that plainly), capped at 5,000 with a "Showing the first 5,000" notice when the Hub says it was cut. Rows are 50 per page with "Load more". The header has
 * Edit query, and for a smart collection Freeze…, which opens the previewed, confirmed, undoable freeze (`SaveSphereFreezePanel`); a collection that has been frozen shows the freeze result with Undo. An unreachable
 * Hub is a visible state with Retry. Reads and writes only through `SaveSphereSearchesStore`.
 */
@Component({
  selector: 'app-savesphere-search-run',
  imports: [SaveSphereNotebookMarks, SaveSphereShareButton, RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereSearchIcon, SaveSphereSearchEditor, SaveSphereFreezePanel],
  templateUrl: './savesphere-search-run.html',
  host: { class: 'flex min-h-0 min-w-0 flex-1 flex-col' },
})
export class SaveSphereSearchRun {
  protected readonly store = inject(SaveSphereSearchesStore);
  private readonly library = inject(SaveSphereStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly run = this.store.run;
  protected readonly target = this.store.target;
  protected readonly isSmartTarget = computed(() => this.target()?.kind === 'smart');
  protected readonly collectionId = computed(() => {
    const target = this.target();
    return target?.kind === 'smart' ? target.collectionId : null;
  });
  /** A smart collection that is not smart any more because it was frozen: the freeze result (and Undo) stands in for the members. */
  protected readonly frozen = computed(() => this.isSmartTarget() && !this.store.activeIsSmart() && this.store.freezeOutcome()?.collectionId === this.collectionId() && this.store.freezeOutcome()?.undone === null);
  protected readonly rows = computed(() => this.run().page.rows);
  protected readonly truncatedNote = computed(() => (!this.run().page.truncated ? null : this.isSmartTarget() ? TRUNCATED_NOTE : SEARCH_TRUNCATED_NOTE));
  protected readonly summary = computed(() => {
    const shown = this.rows().length;
    const text = `${shown.toLocaleString('en-US')} ${shown === 1 ? 'item' : 'items'} shown`;
    return this.run().page.nextCursor === null && !this.run().page.truncated ? `${text}. That is everything.` : text;
  });
  protected readonly readonlyNote = SMART_READONLY_NOTE;
  protected readonly offline = this.library.offline;

  constructor() {
    // Opening something moves focus to its heading, so a keyboard user lands on the result.
    effect(() => {
      const target = this.target();
      if (target !== null) untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  /** A smart collection is shared through its saved search (PD-271). */
  protected shareTargets(searchId: string) {
    return this.shareSubject(searchId).options.map((option) => option.target);
  }

  protected shareSubject(searchId: string): ShareSubject {
    return { name: this.store.activeTitle(), options: [{ label: this.isSmartTarget() ? 'This smart collection' : 'This saved search', target: { kind: 'saved-search', id: searchId } }] };
  }

  protected title(item: SaveSphereItem): string {
    return itemTitle(item);
  }

  protected typeLabel(item: SaveSphereItem): string {
    return TYPE_LABELS[item.type];
  }

  protected updated(item: SaveSphereItem): string {
    return formatRelativeTime(item.updatedAt, Date.now());
  }

  protected togglePanel(panel: 'edit' | 'freeze'): void {
    this.store.setPanel(this.store.panel() === panel ? 'none' : panel);
  }

  protected back(): void {
    this.store.close();
  }

  /** A frozen collection is a normal one: open it in the library like any other (this closes the smart view). */
  protected openAsCollection(): void {
    const id = this.collectionId();
    this.store.close();
    if (id !== null) this.library.selectCollection(id);
  }
}
