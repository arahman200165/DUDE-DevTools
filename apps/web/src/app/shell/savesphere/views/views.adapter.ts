import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapViewsError } from './views-errors';
import { VIEWS_NEED_HUB, type SaveSphereViewsPort } from './views.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebViewsOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web views adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError` (a `QueryRefusedError` for a refused query); a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebViews(options: HubWebViewsOptions): SaveSphereViewsPort {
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
  async function run<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      return await call(await load());
    } catch (error) {
      throw mapViewsError(error);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    listViews: () => run((c) => c.saveSphereListViews(undefined)),
    createView: (body) => run((c) => c.saveSphereCreateView(undefined, body)),
    updateView: (id, body) => run((c) => c.saveSphereUpdateView(undefined, id, body)),
    deleteView: (id) => run((c) => c.saveSphereDeleteView(undefined, id)),
    reorderViews: (body) => run((c) => c.saveSphereReorderViews(undefined, body)),
    evaluateView: (id, body) => run((c) => c.saveSphereEvaluateView(undefined, id, body)),
    evaluateQuery: (body) => run((c) => c.saveSphereEvaluateQuery(undefined, body)),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says views need the Hub. Never reaches a network. */
export function createUnavailableViews(): SaveSphereViewsPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', VIEWS_NEED_HUB));
  return { kind: 'unavailable', available: false, listViews: reject, createView: reject, updateView: reject, deleteView: reject, reorderViews: reject, evaluateView: reject, evaluateQuery: reject };
}
