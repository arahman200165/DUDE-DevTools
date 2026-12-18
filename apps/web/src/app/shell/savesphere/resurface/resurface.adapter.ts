import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { RESURFACE_NEEDS_HUB, type SaveSphereResurfacePort } from './resurface.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebResurfaceOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web resurfacing adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebResurface(options: HubWebResurfaceOptions): SaveSphereResurfacePort {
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
    list: (mode) => run((c) => c.saveSphereResurface(undefined, { mode })),
    settings: () => run((c) => c.saveSphereResurfaceSettings(undefined)),
    updateSettings: (patch) => run((c) => c.saveSphereUpdateResurfaceSettings(undefined, patch)),
    act: (itemId, action, until) => run((c) => c.saveSphereItemResurface(undefined, itemId, { action, ...(until === undefined ? {} : { until }) })),
    undo: (itemId) => run((c) => c.saveSphereClearItemResurface(undefined, itemId)),
  };
}

/** Pages and anywhere without SaveSphere: every call says it needs the Hub. Never reaches a network. */
export function createUnavailableResurface(): SaveSphereResurfacePort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', RESURFACE_NEEDS_HUB));
  return { kind: 'unavailable', available: false, list: reject, settings: reject, updateSettings: reject, act: reject, undo: reject };
}
