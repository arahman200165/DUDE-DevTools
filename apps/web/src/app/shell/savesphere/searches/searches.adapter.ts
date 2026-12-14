import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapSearchesError } from './searches-errors';
import { SEARCHES_NEED_HUB, type SaveSphereSearchesPort } from './searches.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebSearchesOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web saved-search adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds
 * nothing: no cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again. The two freeze steps map their refusals with the
 * `apply` flag so a spent or expired confirmation reads as "preview again".
 */
export function createHubWebSearches(options: HubWebSearchesOptions): SaveSphereSearchesPort {
  const transport = createFetchHubTransport({ fetch: options.fetch, csrfToken: () => hubCsrf.get() });
  let clientPromise: Promise<HubClient> | undefined;
  const load = (): Promise<HubClient> =>
    (clientPromise ??= options.loadApiClient().then(
      (module) => module.createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 }),
      (error: unknown) => {
        clientPromise = undefined;
        throw error;
      },
    ));
  async function run<T>(call: (client: HubClient) => Promise<T>, step: 'read' | 'apply' = 'read'): Promise<T> {
    try {
      return await call(await load());
    } catch (error) {
      throw mapSearchesError(error, step);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    listSearches: () => run((c) => c.saveSphereListSavedSearches(undefined)),
    createSearch: (body) => run((c) => c.saveSphereCreateSavedSearch(undefined, body)),
    updateSearch: (id, body) => run((c) => c.saveSphereUpdateSavedSearch(undefined, id, body)),
    deleteSearch: (id) => run((c) => c.saveSphereDeleteSavedSearch(undefined, id)),
    reorderSearches: (body) => run((c) => c.saveSphereReorderSavedSearches(undefined, body)),
    evaluateSearch: (id, body) => run((c) => c.saveSphereEvaluateSavedSearch(undefined, id, body)),
    makeSmartCollection: (id, body) => run((c) => c.saveSphereMakeSmartCollection(undefined, id, body)),
    smartMembers: (collectionId, query) => run((c) => c.saveSphereSmartCollectionMembers(undefined, collectionId, query)),
    previewFreeze: (collectionId) => run((c) => c.saveSphereFreezeCollectionPreview(undefined, collectionId)),
    freeze: (collectionId, body) => run((c) => c.saveSphereFreezeCollection(undefined, collectionId, body), 'apply'),
    undoFreeze: (collectionId, body) => run((c) => c.saveSphereUndoFreezeCollection(undefined, collectionId, body), 'apply'),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says saved searches need the Hub. Never reaches a network. */
export function createUnavailableSearches(): SaveSphereSearchesPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', SEARCHES_NEED_HUB));
  return {
    kind: 'unavailable', available: false, listSearches: reject, createSearch: reject, updateSearch: reject, deleteSearch: reject, reorderSearches: reject, evaluateSearch: reject, makeSmartCollection: reject,
    smartMembers: reject, previewFreeze: reject, freeze: reject, undoFreeze: reject,
  };
}
