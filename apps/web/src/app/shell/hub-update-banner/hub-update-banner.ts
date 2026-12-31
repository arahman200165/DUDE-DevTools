import { Component, computed, inject, signal } from '@angular/core';
import { LocalHubUpdateService } from '../../core/hub/local-hub-update.service';
import { HUB_UPDATE_WARNING, updateErrorText, updateSummaryText } from '../settings/sections/hub/local-hub-copy';

/**
 * Desktop only: auto-updates are silent and skip the installer's "Update the Hub too" page, so the app says when the Hub on
 * this computer is older than it is. Nothing updates on its own; the one button runs the bundled Hub installer behind the
 * Windows administrator prompt. Renders nothing on the web or when there is no older local Hub.
 */
@Component({
  selector: 'app-hub-update-banner',
  template: `
    @if (visible()) {
      <section class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning bg-panel-elevated px-3 py-1.5 text-ui text-text" aria-label="Hub update" data-testid="hub-update-banner">
        @if (summary(); as done) {
          <p class="min-w-0 flex-1 text-success" role="status" data-testid="hub-update-done">{{ done }}</p>
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text-muted hover:text-text" (click)="dismissed.set(true)">Dismiss</button>
        } @else if (error() && !working() && hub.info()?.updateAvailable !== true) {
          <p class="min-w-0 flex-1 text-error" role="alert" data-testid="hub-update-error">{{ error() }}</p>
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text-muted hover:text-text" (click)="dismissed.set(true)">Dismiss</button>
        } @else {
          <div class="min-w-0 flex-1">
            <p><strong class="font-semibold">Your Hub is older than the app.</strong> The Hub runs {{ hub.info()?.hubVersion }}; this app includes {{ hub.info()?.bundledHubVersion }}.</p>
            <p class="text-text-muted">{{ warning }} Windows will ask for administrator permission.</p>
            <div aria-live="polite">
              @if (working()) { <p data-testid="hub-update-working">Updating the Hub. Approve the Windows administrator prompt when it appears…</p> }
              @if (error(); as message) { <p class="text-error" role="alert" data-testid="hub-update-error">{{ message }}</p> }
            </div>
          </div>
          <button type="button" class="rounded-sm border border-accent px-2 py-0.5 text-accent hover:bg-accent/10 disabled:opacity-50" [disabled]="working()" (click)="update()">Update Hub</button>
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text-muted hover:text-text disabled:opacity-50" [disabled]="working()" (click)="dismissed.set(true)">Later</button>
        }
      </section>
    }
  `,
})
export class HubUpdateBanner {
  protected readonly hub = inject(LocalHubUpdateService);
  protected readonly warning = HUB_UPDATE_WARNING;
  protected readonly dismissed = signal(false);
  protected readonly working = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly summary = signal<string | null>(null);
  protected readonly visible = computed(() => !this.dismissed() && (this.summary() !== null || this.error() !== null || this.working() || this.hub.info()?.updateAvailable === true));

  constructor() {
    void this.hub.refresh();
  }

  protected async update(): Promise<void> {
    if (this.working()) return;
    this.error.set(null);
    this.working.set(true);
    try {
      this.summary.set(updateSummaryText(await this.hub.update()));
    } catch (error) {
      this.error.set(updateErrorText(error));
    } finally {
      this.working.set(false);
    }
  }
}
