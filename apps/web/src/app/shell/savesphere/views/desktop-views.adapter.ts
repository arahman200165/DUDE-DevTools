import { mapViewsError } from './views-errors';
import type { SaveSphereViewsPort } from './views.port';
import { mapQueryReplicaError, needsHub, runOnDesktop, toHubQueryResult, type DesktopStructureHost } from '../desktop-structure';

export const VIEWS_DESKTOP_READ_ONLY = 'Saving, renaming, ordering and deleting views needs the Hub: open DUDE-DevTools from your Hub in a browser. You can still open a view here and change the query without saving it.';

/**
 * Desktop views adapter (32-SS5, Milestone 1021): the views the replica holds and the evaluation of a stored or an ad hoc query over this device's rows (the same query engine the Hub runs, so a table, list or
 * board shows the same rows offline). Defining a view is a Hub edit (`editable` is false: the screen hides Save, Save as and the rename, order and delete controls). A query the replica refuses (`invalid-query`)
 * is the same `QueryRefusedError` the Hub's 400 is, without the closed issue list (the Agent keeps them in its message only). Holds nothing: no cache, no storage, no logging.
 */
export function createDesktopViews(host: DesktopStructureHost): SaveSphereViewsPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapViewsError(mapQueryReplicaError(error));
    }
  };
  const readOnly = needsHub(VIEWS_DESKTOP_READ_ONLY);
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    editable: false,
    listViews: () => run(runOnDesktop(host, (b) => b.listViews?.({})).then((views) => ({ views }))),
    evaluateView: (id, body) =>
      run(runOnDesktop(host, (b) => b.evaluateView?.({ viewId: id, ...(body.cursor === undefined ? {} : { cursor: body.cursor }), ...(body.pageSize === undefined ? {} : { pageSize: body.pageSize }) })).then(toHubQueryResult)),
    evaluateQuery: (body) => run(runOnDesktop(host, (b) => b.evaluateQuery?.({ query: body as unknown as Record<string, unknown> })).then(toHubQueryResult)),
    createView: readOnly, updateView: readOnly, deleteView: readOnly, reorderViews: readOnly,
  };
}
