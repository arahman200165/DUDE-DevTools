import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereGuestSearchHit } from '@dude-devtools/contracts/hub/savesphere-guest-content.schema';
import { GuestApi } from './guest-api';
import { ITEM_TYPE_LABELS, segmentsOf } from './guest-labels';
import { GuestSession } from './guest-session.service';

/** Search over what the guest may search (32-SS6, Milestone 1064, PD-272): all shares, or one with `shareId`. */
@Component({
  selector: 'guest-search',
  imports: [RouterLink],
  template: `
    <form role="search" class="flex flex-wrap gap-2" (submit)="submit($event, box.value)">
      <input #box type="search" class="dude-input min-w-0 flex-1" maxlength="512" aria-label="Search shared items" placeholder="Search" />
      <button type="submit" class="dude-chip dude-chip-off">Search</button>
    </form>
    @if (error(); as message) {
      <p role="alert" class="mt-2 text-sm text-error">{{ message }}</p>
    }
    <p role="status" class="sr-only">{{ results()?.length === 0 ? 'No matches' : results() ? 'Results shown' : '' }}</p>
    @if (results(); as list) {
      @if (list.length === 0) {
        <p class="mt-2 text-sm text-text-muted">No matches.</p>
      } @else {
        <ul class="mt-2 divide-y divide-border rounded-sm border border-border bg-panel" aria-label="Search results">
          @for (hit of list; track hit.item.id) {
            <li>
              <a class="block px-3 py-2 hover:bg-panel-elevated" [routerLink]="['/shared/items', hit.item.id]" [queryParams]="{ share: shareId(), block: hit.snippet?.blockId }">
                <span class="text-sm">
                  @for (segment of segments(hit.item.title || 'Untitled', hit.item.title ? hit.titleRanges : []); track $index) {@if (segment.mark) {<mark class="rounded-sm bg-warning/30 font-semibold text-text">{{ segment.text }}</mark>} @else {<span>{{ segment.text }}</span>}}
                </span>
                <span class="ml-2 text-xs text-text-muted">{{ typeLabels[hit.item.type] }}</span>
                @if (hit.snippet; as snippet) {
                  <span class="block text-xs text-text-muted">
                    @for (segment of segments(snippet.text, snippet.ranges); track $index) {@if (segment.mark) {<mark class="rounded-sm bg-warning/30 font-semibold text-text">{{ segment.text }}</mark>} @else {<span>{{ segment.text }}</span>}}
                  </span>
                }
              </a>
            </li>
          }
        </ul>
        @if (nextCursor()) {
          <button type="button" class="mt-2 dude-chip dude-chip-off" [disabled]="busy()" (click)="run(true)">Show more results</button>
        }
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestSearch {
  private readonly api = inject(GuestApi);
  private readonly session = inject(GuestSession);
  private generation = 0;
  private query = '';

  readonly shareId = input<string | undefined>(undefined);

  protected readonly results = signal<readonly SaveSphereGuestSearchHit[] | null>(null);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly typeLabels = ITEM_TYPE_LABELS;
  protected readonly segments = segmentsOf;

  constructor() {
    // Results of one share must not stay when the page moves to another.
    effect(() => {
      this.shareId();
      untracked(() => {
        this.query = '';
        this.clear();
      });
    });
  }

  protected submit(event: Event, value: string): void {
    event.preventDefault();
    this.query = value.trim();
    this.clear();
    if (this.query !== '') void this.run(false);
  }

  protected async run(more: boolean): Promise<void> {
    const generation = this.generation;
    this.busy.set(true);
    this.error.set(null);
    try {
      const page = await this.api.search(this.query, { shareId: this.shareId(), cursor: more ? (this.nextCursor() ?? undefined) : undefined });
      if (generation !== this.generation) return;
      this.results.update((list) => [...(more ? (list ?? []) : []), ...page.results]);
      this.nextCursor.set(page.nextCursor);
    } catch (error) {
      if (generation === this.generation) this.error.set(this.session.failed(error));
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
  }

  private clear(): void {
    this.generation++;
    this.results.set(null);
    this.nextCursor.set(null);
    this.error.set(null);
    this.busy.set(false);
  }
}
