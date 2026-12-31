import { Injectable, inject, signal } from '@angular/core';
import { HUB_ADMIN } from './hub-admin.token';
import { HUB_ADMIN_UNAVAILABLE, HubAdminError, type LocalHubInfo, type LocalHubUpdateResult } from './hub-admin.port';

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
    try {
      return await this.hub.updateLocalHub();
    } finally {
      await this.refresh();
    }
  }
}
