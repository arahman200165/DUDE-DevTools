import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import type { SaveSphereShareMarksResponse, SaveSphereShareOverviewResponse } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_SHARE_MARKS } from './share-marks.source';

export type ItemShareMark = SaveSphereShareMarksResponse['items'][number];

/** The Hub's bound on one marks request. */
const BATCH = 200;
/** A cached answer is read again when a mark is drawn after this long. */
export const MARKS_FRESH_MS = 30_000;

/**
 * What the owner's screens mark as shared or guest-written (32-SS6, Milestone 1078; PD-271, PD-279, PD-280). Held in memory only. The marks drawn in one turn are asked for in one request. A failed read
 * draws no mark; nothing that must be right before a change (the filing warning) reads from here.
 */
@Injectable({ providedIn: 'root' })
export class SharingMarksStore {
  private readonly source = inject(SAVESPHERE_SHARE_MARKS);
  readonly available = this.source !== null;

  private readonly overviewState = signal<SaveSphereShareOverviewResponse | null>(null);
  readonly overview = this.overviewState.asReadonly();
  private readonly itemState = signal<ReadonlyMap<string, ItemShareMark>>(new Map());
  readonly items = this.itemState.asReadonly();

  private overviewAt = 0;
  /** Every item asked about, with when. */
  private readonly asked = new Map<string, number>();
  private queued = new Set<string>();
  private generation = 0;
  private wantsOverview = false;

  constructor() {
    const stop = this.source?.subscribe?.(() => this.refresh());
    if (stop !== undefined) inject(DestroyRef).onDestroy(stop);
  }

  requestOverview(force = false): void {
    if (this.source === null) return;
    this.wantsOverview = true;
    if (!force && Date.now() - this.overviewAt < MARKS_FRESH_MS) return;
    this.overviewAt = Date.now();
    const at = this.generation;
    this.source.overview().then(
      (overview) => {
        if (at === this.generation) this.overviewState.set(overview);
      },
      () => (this.overviewAt = 0),
    );
  }

  request(itemId: string, force = false): void {
    if (this.source === null || (!force && Date.now() - (this.asked.get(itemId) ?? 0) < MARKS_FRESH_MS)) return;
    this.asked.set(itemId, Date.now());
    if (this.queued.size === 0) queueMicrotask(() => void this.flush());
    this.queued.add(itemId);
  }

  /** After a share, a link, a filing or "Treat as mine" changed: read again what is on screen. */
  refresh(): void {
    this.generation++;
    if (this.wantsOverview) this.requestOverview(true);
    for (const id of this.asked.keys()) this.request(id, true);
  }

  private async flush(): Promise<void> {
    const ids = [...this.queued];
    this.queued = new Set();
    for (let from = 0; from < ids.length; from += BATCH) {
      const batch = ids.slice(from, from + BATCH);
      try {
        const { items } = await this.source!.marks(batch);
        const next = new Map(this.itemState());
        for (const id of batch) next.delete(id);
        for (const mark of items) next.set(mark.itemId, mark);
        this.itemState.set(next);
      } catch {
        for (const id of batch) this.asked.delete(id);
      }
    }
  }
}
