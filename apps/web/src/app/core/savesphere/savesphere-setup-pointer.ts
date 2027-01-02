import { computed, inject, type Signal } from '@angular/core';
import { SyncStatusService } from '../sync/sync-status.service';
import { SAVESPHERE } from './savesphere.token';

/**
 * True on a desktop connected to a Hub whose SaveSphere local copy is not turned on: SaveSphere is hidden there, so the sidebar and Settings > SaveSphere
 * say where to turn it on. It only points; nothing here enables or downloads anything. Call in an injection context.
 */
export function injectSaveSphereSetupPointer(): Signal<boolean> {
  const port = inject(SAVESPHERE);
  const sync = inject(SyncStatusService);
  return computed(() => {
    if (port.available || !sync.enrolled()) return false;
    const phase = port.replica?.status()?.phase;
    return phase === 'category-off' || phase === 'not-enabled' || phase === 'needs-confirm';
  });
}
