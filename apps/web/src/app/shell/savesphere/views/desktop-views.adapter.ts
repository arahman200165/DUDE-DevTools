import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { createDesktopOwnerStructure } from '../desktop-owner-structure';
import { mapViewsError } from './views-errors';
import type { SaveSphereViewsPort } from './views.port';
import { mapQueryReplicaError, needsHub, runOnDesktop, toHubQueryResult, type DesktopStructureHost } from '../desktop-structure';

export const VIEWS_DESKTOP_READ_ONLY = 'Saving, renaming, ordering and deleting views needs the Hub: open DUDE-DevTools from your Hub in a browser. You can still open a view here and change the query without saving it.';

/**
 * Desktop views adapter (32-SS5, Milestone 1021; authoring 32-SS6, Milestone 1101, PD-289): stored and ad hoc queries are evaluated over this device's rows (the same query engine the Hub runs, so all five
 * kinds show the same rows offline). With the owner bridge, views are saved, renamed, ordered and deleted on the Hub and listed from it (the replica when signed out or offline); a view this device has not
 * synced yet is evaluated on the Hub. A query the replica refuses (`invalid-query`) is the same `QueryRefusedError` the Hub's 400 is, without the closed issue list. Holds no data and logs nothing.
 */
export function createDesktopViews(host: DesktopStructureHost): SaveSphereViewsPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapViewsError(mapQueryReplicaError(error));
    }
  };
  const hub = createDesktopOwnerStructure(host, mapViewsError);
  const authoring = host.owner?.() !== undefined;
  const readOnly = needsHub(VIEWS_DESKTOP_READ_ONLY);
  const writes: Pick<SaveSphereViewsPort, 'createView' | 'updateView' | 'deleteView' | 'reorderViews'> = authoring
    ? {
        createView: (body) => hub.write('views.create', { body }),
        updateView: (id, body) => hub.write('views.update', { id, body }),
        deleteView: (id) => hub.write('views.delete', { id }),
        reorderViews: (body) => hub.write('views.reorder', { body }),
      }
    : { createView: readOnly, updateView: readOnly, deleteView: readOnly, reorderViews: readOnly };
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    editable: authoring,
    listViews: () => run(hub.read(() => hub.call('views.list', {}), () => runOnDesktop(host, (b) => b.listViews?.({})).then((views) => ({ views })))),
    evaluateView: async (id, body) => {
      const page = { ...(body.cursor === undefined ? {} : { cursor: body.cursor }), ...(body.pageSize === undefined ? {} : { pageSize: body.pageSize }) };
      try {
        return await run(runOnDesktop(host, (b) => b.evaluateView?.({ viewId: id, ...page })).then(toHubQueryResult));
      } catch (error) {
        if (!authoring || !(error instanceof SaveSphereError) || error.kind !== 'not-found') throw error;
        return hub.call('views.evaluate', { viewId: id, body });
      }
    },
    evaluateQuery: (body) => run(runOnDesktop(host, (b) => b.evaluateQuery?.({ query: body as unknown as Record<string, unknown> })).then(toHubQueryResult)),
    ...writes,
  };
}
