import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapStructureError } from './structure-errors';
import { STRUCTURE_NEEDS_HUB, type SaveSphereStructurePort } from './structure.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebStructureOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web structure adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token).
 * Holds nothing: no cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebSaveSphereStructure(options: HubWebStructureOptions): SaveSphereStructurePort {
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
      throw mapStructureError(error, step);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    listTypes: () => run((c) => c.saveSphereListTypes(undefined)),
    getType: (id) => run((c) => c.saveSphereGetType(undefined, id)),
    createType: (body) => run((c) => c.saveSphereCreateType(undefined, body)),
    updateType: (id, body) => run((c) => c.saveSphereUpdateType(undefined, id, body)),
    deleteType: (id) => run((c) => c.saveSphereDeleteType(undefined, id)),
    reorderTypes: (body) => run((c) => c.saveSphereReorderTypes(undefined, body)),
    typeMovePreview: (fromTypeId, body) => run((c) => c.saveSphereTypeMovePreview(undefined, fromTypeId, body)),
    typeMove: (fromTypeId, body) => run((c) => c.saveSphereTypeMove(undefined, fromTypeId, body), 'apply'),
    listProperties: (typeId) => run((c) => c.saveSphereListProperties(undefined, typeId)),
    createProperty: (body) => run((c) => c.saveSphereCreateProperty(undefined, body)),
    updateProperty: (id, body) => run((c) => c.saveSphereUpdateProperty(undefined, id, body)),
    deleteProperty: (id) => run((c) => c.saveSphereDeleteProperty(undefined, id)),
    reorderProperties: (body) => run((c) => c.saveSphereReorderProperties(undefined, body)),
    kindChangePreview: (id, body) => run((c) => c.saveSpherePropertyKindChangePreview(undefined, id, body)),
    kindChange: (id, body) => run((c) => c.saveSpherePropertyKindChange(undefined, id, body), 'apply'),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says the structure needs the Hub. Never reaches a network. */
export function createUnavailableSaveSphereStructure(): SaveSphereStructurePort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', STRUCTURE_NEEDS_HUB));
  return {
    kind: 'unavailable', available: false,
    listTypes: reject, getType: reject, createType: reject, updateType: reject, deleteType: reject, reorderTypes: reject, typeMovePreview: reject, typeMove: reject,
    listProperties: reject, createProperty: reject, updateProperty: reject, deleteProperty: reject, reorderProperties: reject, kindChangePreview: reject, kindChange: reject,
  };
}
