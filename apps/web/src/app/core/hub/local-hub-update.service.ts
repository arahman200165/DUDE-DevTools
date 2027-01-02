import { Injectable, inject, signal } from '@angular/core';
import { HUB_ADMIN } from './hub-admin.token';
import { HUB_ADMIN_UNAVAILABLE, HubAdminError, type LocalHubInfo, type LocalHubUpdateResult } from './hub-admin.port';

export const HUB_RECONNECT_GRACE_MS = 20_000;

/**
 * The Hub installed on this computer, shared by the "Your Hub is older than the app" notice and Settings > Environment & Hub.
 * Only the desktop adapter can answer; elsewhere `info` stays null. `update()` runs only from an explicit button press and
 * takes no arguments: main chooses the installer (PD-025 amendment 2026-12-31).
 */
@Injectable({ providedIn: 'root' })
export class LocalHubUpdateService {
  private readonly hub = inject(HUB_ADMIN);

  private readonly infoSignal = signal<LocalHubInfo | null>(null);
  readonly info = this.infoSignal.asReadonly();

  private readonly restartingSignal = signal(false);
  /** True while an update is restarting the Hub (and briefly after it), so screens show a waiting state, not the expected connection errors. */
  readonly restarting = this.restartingSignal.asReadonly();
  private settleTimer: ReturnType<typeof setTimeout> | null = null;

  async refresh(): Promise<void> {
    if (!this.hub.localHubInfo) return;
    try {
      this.infoSignal.set(await this.hub.localHubInfo());
    } catch {
      this.infoSignal.set(null);
    }
  }

  async update(): Promise<LocalHubUpdateResult> {
    if (!this.hub.updateLocalHub) throw new HubAdminError(HUB_ADMIN_UNAVAILABLE, 'Updating the Hub is not available here.');
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.restartingSignal.set(true);
    try {
      const result = await this.hub.updateLocalHub();
      // The Device Agent reconnects on its own schedule, a little after the Hub answers.
      this.settleTimer = setTimeout(() => this.restartingSignal.set(false), HUB_RECONNECT_GRACE_MS);
      return result;
    } catch (error) {
      this.restartingSignal.set(false); // a real failure: let every error show
      throw error;
    } finally {
      await this.refresh();
    }
  }
}
