import type { HubClient } from '@dude-devtools/api-client';
import type { DesktopHubResult, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereGraphResponse } from '@dude-devtools/contracts/hub';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { NEEDS_HUB_MESSAGE, mapReplicaError } from '../../../core/savesphere/savesphere-replica-map';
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

/** The desktop adapter (Milestone 1103, PD-289): the replica answers both views, so the graph works offline. The bridge is looked up per call; one without the graph methods says the graph needs the Hub. */
export function createDesktopReplicaGraph(bridge: () => DesktopSaveSphereBridge | undefined): SaveSphereGraphPort {
  async function run(call: (b: DesktopSaveSphereBridge) => Promise<DesktopHubResult<SaveSphereGraphResponse>> | undefined): Promise<SaveSphereGraphResponse> {
    const target = bridge();
    let result: DesktopHubResult<SaveSphereGraphResponse> | undefined;
    try {
      result = target === undefined ? undefined : await call(target);
    } catch {
      throw mapReplicaError(undefined);
    }
    if (result === undefined) throw new SaveSphereError('unavailable', NEEDS_HUB_MESSAGE, 'needs-hub');
    if (result.ok) return result.result;
    throw mapReplicaError(result.error);
  }
  const list = (values: readonly string[] | undefined): string[] | undefined => (values === undefined || values.length === 0 ? undefined : [...values]);
  return {
    kind: 'desktop',
    available: true,
    local: (itemId, depth) => run((b) => b.graphLocal?.({ itemId, depth })),
    // Only the filters that are set cross the bridge: its parser refuses an `undefined` key's worth of nothing but not a missing one.
    global: (query) => run((b) => b.graphGlobal?.(Object.fromEntries(Object.entries({
      types: list(query.types), tags: list(query.tags), collectionIds: list(query.collectionIds), expand: list(query.expand),
      from: query.from, to: query.to, q: query.q, showOrphans: query.showOrphans,
    }).filter(([, value]) => value !== undefined)))),
  };
}

/** Pages, standalone web and a desktop without the graph bridge: every call says so. Never reaches a network. */
export function createUnavailableGraph(): SaveSphereGraphPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', GRAPH_NEEDS_HUB));
  return { kind: 'unavailable', available: false, local: reject, global: reject };
}
