import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { GRAPH_NEEDS_HUB, type SaveSphereGraphPort } from './graph.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebGraphOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web graph adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; both routes are reads, so no CSRF token is needed). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebGraph(options: HubWebGraphOptions): SaveSphereGraphPort {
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
      throw mapTasksError(error);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    local: (itemId, depth) => run((c) => c.saveSphereGraphLocal(undefined, itemId, { depth })),
    global: (query) => run((c) => c.saveSphereGraphGlobal(undefined, query)),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says the graph needs the Hub. Never reaches a network. */
export function createUnavailableGraph(): SaveSphereGraphPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', GRAPH_NEEDS_HUB));
  return { kind: 'unavailable', available: false, local: reject, global: reject };
}
