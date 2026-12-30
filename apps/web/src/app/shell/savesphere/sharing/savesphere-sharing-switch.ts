import { Component, inject, signal, type OnInit } from '@angular/core';
import type { SaveSphereSharingState } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_SHARING } from './sharing.token';
import { mapSharingError } from './sharing-errors';

/** The sharing switch (PD-268): off by default; and resume after "Pause all sharing". Shown in Settings > SaveSphere on Hub web, behind the owner gate. */
@Component({
  selector: 'app-savesphere-sharing-switch',
  template: `
    <section class="flex flex-col gap-1" aria-labelledby="savesphere-sharing-switch-h" data-testid="savesphere-sharing-switch">
      <h3 id="savesphere-sharing-switch-h" class="text-ui-sm font-semibold text-text">Sharing</h3>
      <p class="text-ui text-text-muted">Lets invited people and public links open what you share. Off by default. Turning it off keeps your shares and links, which stop working until it is on again.</p>
      @if (state(); as current) {
        <label class="flex items-center gap-2 text-ui text-text">
          <input type="checkbox" data-testid="savesphere-sharing-enabled" [checked]="current.enabled" [disabled]="busy()" (change)="setEnabled($any($event.target))" />
          <span>Sharing is on</span>
        </label>
        @if (current.paused) {
          <div class="flex flex-wrap items-center gap-2">
            <p class="text-ui text-text">All sharing is paused.</p>
            <button type="button" class="dude-chip dude-chip-on" data-testid="savesphere-sharing-resume" [disabled]="busy()" (click)="resume()">Resume sharing</button>
          </div>
        }
      }
      <div role="status" aria-live="polite">
        @if (error(); as message) {
          <p class="text-ui text-error">{{ message }}</p>
        }
      </div>
    </section>
  `,
})
export class SaveSphereSharingSwitch implements OnInit {
  private readonly gateway = inject(SAVESPHERE_SHARING);
  protected readonly state = signal<SaveSphereSharingState | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    void this.run(() => this.gateway!.state());
  }

  protected async setEnabled(box: HTMLInputElement): Promise<void> {
    await this.run(() => this.gateway!.setEnabled(box.checked));
    // A refused change leaves the box as the Hub holds it.
    box.checked = this.state()?.enabled ?? false;
  }

  protected resume(): void {
    void this.run(() => this.gateway!.setPaused(false));
  }

  private async run(work: () => Promise<SaveSphereSharingState>): Promise<void> {
    if (this.gateway === null) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.set(await work());
    } catch (error) {
      this.error.set(mapSharingError(error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
