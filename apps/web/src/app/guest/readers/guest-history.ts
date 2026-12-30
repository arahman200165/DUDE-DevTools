import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import type { SaveSphereGuestVersion } from '@dude-devtools/contracts/hub/savesphere-guest-content.schema';
import { GuestApi } from '../guest-api';
import { fromBase64 } from '../guest-labels';
import { GuestSession } from '../guest-session.service';
import { GuestNoteView } from './guest-note-view';

/** The saved versions of a note, read only (32-SS6, Milestone 1064): loaded when the guest asks, only where the share allows version history. */
@Component({
  selector: 'guest-history',
  imports: [GuestNoteView],
  template: `
    <h2 class="text-sm font-semibold">Version history</h2>
    @if (error(); as message) {
      <p role="alert" class="mt-2 text-sm text-error">{{ message }}</p>
    }
    @if (versions(); as list) {
      @if (list.length === 0) {
        <p class="mt-2 text-sm text-text-muted">There are no saved versions yet.</p>
      } @else {
        <ul class="mt-2 flex flex-wrap gap-2" aria-label="Saved versions">
          @for (version of list; track version.versionId) {
            <li>
              <button type="button" class="dude-chip" [class.dude-chip-off]="shown()?.versionId !== version.versionId" [attr.aria-pressed]="shown()?.versionId === version.versionId" (click)="open(version)">{{ when(version.createdAt) }}</button>
            </li>
          }
        </ul>
        @if (nextCursor()) {
          <button type="button" class="mt-2 dude-chip dude-chip-off" (click)="more()">Show older</button>
        }
      }
    } @else if (!error()) {
      <p class="mt-2 text-sm text-text-muted">Loading…</p>
    }
    @if (shown(); as version) {
      <h3 class="mt-3 text-xs text-text-muted">Version from {{ when(version.createdAt) }}</h3>
      <guest-note-view class="mt-1 block" [itemId]="itemId()" [state]="version.state" [images]="images()" [resolveTitle]="resolveTitle()" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestHistory {
  private readonly api = inject(GuestApi);
  private readonly session = inject(GuestSession);
  private generation = 0;

  readonly itemId = input.required<string>();
  readonly images = input<ReadonlyMap<string, string>>(new Map());
  readonly resolveTitle = input<(targetItemId: string) => string | null | Promise<string | null>>(() => null);

  protected readonly versions = signal<readonly SaveSphereGuestVersion[] | null>(null);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly shown = signal<{ versionId: string; createdAt: string; state: Uint8Array } | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      this.itemId();
      untracked(() => {
        this.generation++;
        this.versions.set(null);
        this.nextCursor.set(null);
        this.shown.set(null);
        void this.more();
      });
    });
  }

  protected when(instant: string): string {
    const date = new Date(instant);
    return Number.isNaN(date.getTime()) ? instant : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  protected async more(): Promise<void> {
    const generation = this.generation;
    this.error.set(null);
    try {
      const page = await this.api.history(this.itemId(), this.nextCursor() ?? undefined);
      if (generation !== this.generation) return;
      this.versions.update((list) => [...(list ?? []), ...page.versions.filter((v) => !list?.some((known) => known.versionId === v.versionId))]);
      this.nextCursor.set(page.nextCursor);
    } catch (error) {
      if (generation === this.generation) this.error.set(this.session.failed(error));
    }
  }

  protected async open(version: SaveSphereGuestVersion): Promise<void> {
    const generation = this.generation;
    this.error.set(null);
    try {
      const found = await this.api.version(this.itemId(), version.versionId);
      if (generation === this.generation) this.shown.set({ versionId: found.versionId, createdAt: found.createdAt, state: fromBase64(found.stateBase64) });
    } catch (error) {
      if (generation === this.generation) this.error.set(this.session.failed(error));
    }
  }
}
