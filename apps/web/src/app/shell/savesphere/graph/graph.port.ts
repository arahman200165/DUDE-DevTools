import type { SaveSphereGraphResponse } from '@dude-devtools/contracts/hub';

/** The filters and expansions a global graph request carries (the api-client's `saveSphereGraphGlobal` query). */
export interface GlobalGraphQuery {
  types?: readonly string[];
  tags?: readonly string[];
  collectionIds?: readonly string[];
  from?: string;
  to?: string;
  q?: string;
  showOrphans?: boolean;
  expand?: readonly string[];
}

/**
 * The graph port (32-SS5, Milestone 1020; PD-251): the local graph of an item and the filtered global graph, over the typed `saveSphereGraphLocal` and `saveSphereGraphGlobal` api-client methods with the credential
 * taken out (the owner cookie on Hub web). Read only: nothing in the graph writes. A sibling of `SAVESPHERE_REVIEW_PORT`, kept under `/savesphere`'s lazy `graph/` folder so nothing here reaches the eager bundle
 * (PD-262). Only Hub web answers; every other host rejects with a `SaveSphereError` of kind `unavailable` (the Android local graph over its replica comes with the offline work, the global graph is a Hub view).
 */
export interface SaveSphereGraphPort {
  readonly kind: 'hub-web' | 'unavailable';
  readonly available: boolean;
  local(itemId: string, depth: number): Promise<SaveSphereGraphResponse>;
  global(query: GlobalGraphQuery): Promise<SaveSphereGraphResponse>;
}

export const GRAPH_NEEDS_HUB = 'The graph needs the Hub for now: open DUDE-DevTools from your Hub in a browser.';
