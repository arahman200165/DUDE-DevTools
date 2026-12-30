import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereGuestShare } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { GuestApi } from './guest-api';
import { SHARE_KIND_LABELS, dayLabel } from './guest-labels';
import { GuestSearch } from './guest-search';
import { GuestSession } from './guest-session.service';

/** "Shared with me" (32-SS6, Milestone 1063). Held in memory only; it goes when the page does. */
@Component({
  selector: 'guest-shares-page',
  imports: [RouterLink, GuestSearch],
  templateUrl: './guest-shares-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestSharesPage {
  private readonly api = inject(GuestApi);
  private readonly session = inject(GuestSession);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly shares = signal<readonly SaveSphereGuestShare[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly canSearch = computed(() => this.shares()?.some((share) => share.capabilities.includes('search')) === true);
  protected readonly kindLabels = SHARE_KIND_LABELS;
  protected readonly dayLabel = dayLabel;

  constructor() {
    void this.load();
    afterNextRender(() => this.heading()?.nativeElement.focus());
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      this.shares.set((await this.api.shares()).shares);
    } catch (error) {
      this.error.set(this.session.failed(error));
    }
  }
}
