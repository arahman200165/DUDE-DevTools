import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { NOTIFY_NEEDS_HUB, type SaveSphereNotifyPort } from './notify.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebNotifyOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web notification adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebNotify(options: HubWebNotifyOptions): SaveSphereNotifyPort {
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
    preferences: () => run((c) => c.saveSphereNotifyPreferences(undefined)),
    updatePreferences: (prefs) => run((c) => c.saveSphereUpdateNotifyPreferences(undefined, prefs)),
    test: (request) => run((c) => c.saveSphereNotifyTest(undefined, request)),
    permissionDenied: (request) => run((c) => c.saveSphereNotifyPermissionDenied(undefined, request)),
  };
}

/** Everywhere but Hub web: every call says it needs the Hub. Never reaches a network. */
export function createUnavailableNotify(): SaveSphereNotifyPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', NOTIFY_NEEDS_HUB));
  return { kind: 'unavailable', available: false, preferences: reject, updatePreferences: reject, test: reject, permissionDenied: reject };
}
