import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereGuestItem, SaveSphereGuestShareResponse } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { GuestShareActions } from './edit/guest-share-actions';
import { guestUrls } from './guest-api';
import { GUEST_CONTENT } from './guest-content';
import { GuestItemPage } from './guest-item-page';
import { ITEM_TYPE_LABELS, SHARE_KIND_LABELS, dayLabel, taskLabel } from './guest-labels';
import { GuestSearch } from './guest-search';

/** One share and the items it reaches (32-SS6, Milestone 1063): a notebook, item, saved search, view or task list, which differ only in their names (the query behind one is never told). */
@Component({
  selector: 'guest-share-page',
  imports: [RouterLink, GuestItemPage, GuestSearch, GuestShareActions],
  templateUrl: './guest-share-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestSharePage {
  protected readonly content = inject(GUEST_CONTENT);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  /** Raised by each load, so an answer that arrives late is dropped. */
  private generation = 0;

  readonly shareId = input.required<string>();

  protected readonly detail = signal<SaveSphereGuestShareResponse | null>(null);
  protected readonly items = signal<readonly SaveSphereGuestItem[] | null>(null);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly notebookId = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly loadingMore = signal(false);
  protected readonly kindLabels = SHARE_KIND_LABELS;
  protected readonly typeLabels = ITEM_TYPE_LABELS;
  protected readonly dayLabel = dayLabel;
  protected readonly taskLabel = taskLabel;
  protected readonly urls = guestUrls;
  /** A public link to one item shows the item itself, not a list of one. */
  protected readonly only = computed(() => {
    const items = this.items();
    return this.content.isPublic && this.detail()?.share.kind === 'item' && items?.length === 1 && this.nextCursor() === null ? items[0].id : null;
  });

  constructor() {
    effect(() => {
      this.shareId();
      untracked(() => {
        this.notebookId.set('');
        this.detail.set(null);
        void this.load();
      });
    });
    afterNextRender(() => this.heading()?.nativeElement.focus());
  }

  protected async load(): Promise<void> {
    const generation = ++this.generation;
    const shareId = this.shareId();
    this.error.set(null);
    this.items.set(null);
    this.nextCursor.set(null);
    this.loadingMore.set(false);
    try {
      const [detail, page] = await Promise.all([this.content.share(shareId), this.content.shareItems(shareId, { notebookId: this.notebookId() || undefined })]);
      if (generation !== this.generation) return;
      this.detail.set(detail);
      this.items.set(page.items);
      this.nextCursor.set(page.nextCursor);
    } catch (error) {
      if (generation === this.generation) this.error.set(this.content.failed(error));
    }
  }

  protected async loadMore(): Promise<void> {
    const cursor = this.nextCursor();
    if (cursor === null || this.loadingMore()) return;
    const generation = this.generation;
    this.loadingMore.set(true);
    try {
      const page = await this.content.shareItems(this.shareId(), { notebookId: this.notebookId() || undefined, cursor });
      if (generation !== this.generation) return;
      this.items.update((items) => [...(items ?? []), ...page.items]);
      this.nextCursor.set(page.nextCursor);
    } catch (error) {
      if (generation === this.generation) this.error.set(this.content.failed(error));
    } finally {
      if (generation === this.generation) this.loadingMore.set(false);
    }
  }

  protected changes(capabilities: readonly string[]): boolean {
    return capabilities.some((c) => c === 'add' || c === 'edit' || c === 'trash');
  }

  /** A notebook or item was changed here: the notebooks and the list are read again, without taking the controls away. */
  protected refresh(): void {
    void this.load();
  }

  protected chooseNotebook(event: Event): void {
    this.notebookId.set((event.target as HTMLSelectElement).value);
    void this.load();
  }
}
