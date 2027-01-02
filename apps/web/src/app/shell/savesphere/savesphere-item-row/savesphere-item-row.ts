import { Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { MARK_REVIEWED_NEEDS_HUB, reviewReason } from '../../../core/savesphere/savesphere-conflicts';
import { trashNote } from '../../../core/savesphere/savesphere-purge';
import { startItemDrag } from '../../../core/savesphere/canvas/card-drag';
import { canDragAsCard, toItemRow } from '../../../core/savesphere/savesphere-view-model';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereShareMarks } from '../sharing/savesphere-share-marks';

/**
 * One item in a list: title link, type, relative update time, text flags (pinned, archived, in trash, needs review, conflict copy), tags, and the row's actions.
 * `review` swaps the actions for "Mark reviewed" (the Needs review list, PD-160). Stateless: the page owns the store calls.
 */
@Component({
  selector: 'app-savesphere-item-row',
  imports: [SaveSphereShareMarks, RouterLink, StatusGlyph],
  templateUrl: './savesphere-item-row.html',
})
export class SaveSphereItemRow {
  readonly item = input.required<SaveSphereItem>();
  readonly busy = input(false);
  readonly review = input(false);
  /** Whether Mark reviewed can run on this host (the desktop copy cannot: it is a Hub route). */
  readonly canResolve = input(true);
  /** Days the Hub keeps an item in the trash before it is purge-eligible (the trash summary's number). */
  readonly retentionDays = input<number | undefined>(undefined);
  /** Whether a trashed row offers Delete permanently (a host that can purge). */
  readonly canPurge = input(false);
  /** Whether a trashed row has a tick box for deleting several at once. */
  readonly selectable = input(false);
  readonly selected = input(false);

  readonly pin = output<void>();
  readonly archive = output<void>();
  readonly trash = output<void>();
  readonly restore = output<void>();
  readonly resolve = output<void>();
  /** The tick box changed; choosing a row deletes nothing. */
  readonly selectedChange = output<boolean>();
  /** Opens the purge preview for this one item; never deletes by itself. */
  readonly purge = output<void>();

  /** Why the item is in Needs review, in a fixed plain sentence, with a link to the other version for a conflict copy. */
  protected readonly reason = computed(() => reviewReason(this.item()));
  protected readonly needsHub = MARK_REVIEWED_NEEDS_HUB;
  protected readonly row = computed(() => toItemRow(this.item(), Date.now()));
  protected readonly note = computed(() => trashNote(this.item(), Date.now(), this.retentionDays()));
  /** Draggable onto a canvas as an item card (Milestone 993); a trashed row is not. */
  protected readonly draggable = computed(() => canDragAsCard(this.row()));
  protected onSelect(event: Event): void {
    this.selectedChange.emit((event.target as HTMLInputElement).checked);
  }
  protected onDragStart(event: DragEvent): void {
    if (this.draggable()) startItemDrag(event, this.row().id, this.row().title);
  }
  /** The generic `In trash...` flag is replaced by the badge below when the row has one, so the state is not said twice. */
  protected readonly flags = computed(() => (this.note() === null ? this.row().flags : this.row().flags.filter((flag) => !flag.startsWith('In trash'))));
}
