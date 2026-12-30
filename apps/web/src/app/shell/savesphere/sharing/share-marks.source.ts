import { InjectionToken, inject } from '@angular/core';
import type { SaveSphereReplicaMark, SaveSphereReplicaMarkKind, SaveSphereShareOverviewResponse } from '@dude-devtools/contracts/hub';
import type { DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { PlatformService } from '../../../core/platform/platform.service';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { mapReplicaError } from '../../../core/savesphere/savesphere-replica-map';
import type { SharingGateway } from './sharing.port';
import { SAVESPHERE_SHARING } from './sharing.token';

/** Where the share marks and the filing warning read what is shared: the Hub on Hub web, this device's copy on a desktop (32-SS6, Milestone 1081), so both work offline and signed out. */
export interface ShareMarksSource {
  overview(): ReturnType<SharingGateway['overview']>;
  marks(itemIds: readonly string[]): ReturnType<SharingGateway['marks']>;
  /** Told when the marks may have changed. Returns the unsubscribe. */
  subscribe?(changed: () => void): () => void;
}

/** The Agent's bound on one marks request. */
const IDS_MAX = 500;

export function createReplicaShareMarks(bridge: () => DesktopSaveSphereBridge | undefined): ShareMarksSource {
  async function list(kind: SaveSphereReplicaMarkKind, ids?: string[]): Promise<SaveSphereReplicaMark[]> {
    const result = await bridge()?.listShareMarks?.(ids === undefined ? { kind } : { kind, ids });
    if (result === undefined || !result.ok) throw mapReplicaError(result?.error);
    return result.result.marks;
  }
  return {
    async overview(): Promise<SaveSphereShareOverviewResponse> {
      const [collections, views, searches] = await Promise.all([list('collection'), list('view'), list('saved-search')]);
      const shared = (mark: SaveSphereReplicaMark): boolean => mark.people || mark.link;
      return {
        // Names, guest tags and activity are the Sharing screen's, which asks the Hub.
        targets: [
          ...views.filter(shared).map((m) => ({ target: { kind: 'view' as const, id: m.id }, name: '' })),
          ...searches.filter(shared).map((m) => ({ target: { kind: 'saved-search' as const, id: m.id }, name: '' })),
        ],
        notebooks: collections.filter(shared).map((m) => ({ notebookId: m.id, people: m.people, link: m.link, tasksOnly: m.tasksOnly })),
        guestNotebooks: collections.filter((m) => m.guestCreated).map((m) => ({ notebookId: m.id, name: '' })),
        guestTags: [],
        activity: [],
      };
    },
    async marks(itemIds) {
      const found: SaveSphereReplicaMark[] = [];
      for (let from = 0; from < itemIds.length; from += IDS_MAX) found.push(...(await list('item', itemIds.slice(from, from + IDS_MAX))));
      return {
        items: found
          .filter((m) => m.people || m.link || m.guestCreated || m.guestWritten)
          .map((m) => ({ itemId: m.id, people: m.people, link: m.link, via: [...m.via], guestCreated: m.guestCreated, guestWritten: m.guestWritten })),
      };
    },
  };
}

export const SAVESPHERE_SHARE_MARKS = new InjectionToken<ShareMarksSource | null>('DUDE-DevTools SaveSphere share marks', {
  providedIn: 'root',
  factory: () => {
    const gateway = inject(SAVESPHERE_SHARING);
    if (inject(PlatformService).hostKind !== 'desktop') return gateway;
    const bridge = inject(PLATFORM_BRIDGE);
    if (bridge.get()?.savesphere?.listShareMarks === undefined) return gateway;
    const replica = inject(SAVESPHERE).replica;
    return {
      ...createReplicaShareMarks(() => bridge.get()?.savesphere),
      subscribe: (changed) => replica?.subscribe((event) => {
        if (event.kind === 'changed' && event.change.source === 'sync') changed();
      }) ?? (() => undefined),
    };
  },
});
