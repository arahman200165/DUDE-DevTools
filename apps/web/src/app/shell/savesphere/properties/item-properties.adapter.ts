import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapStructureError } from '../types/structure-errors';
import { ITEM_PROPERTIES_NEED_HUB, type SaveSphereItemPropertiesPort } from './item-properties.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebItemPropertiesOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web item property adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session, the pattern of `createHubWebSaveSphereStructure`. Holds nothing: no cache, no
 * storage, no logging. Every failure leaves as a `SaveSphereError` (the structure sentences for `invalid-value`, `unknown-property`, `computed-property`, `vault-type` and the rest).
 */
export function createHubWebItemProperties(options: HubWebItemPropertiesOptions): SaveSphereItemPropertiesPort {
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
      throw mapStructureError(error);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    getItemProperties: (itemId) => run((c) => c.saveSphereGetItemProperties(undefined, itemId)),
    updateItemProperties: (itemId, body) => run((c) => c.saveSphereUpdateItemProperties(undefined, itemId, body)),
    getItemComputed: (itemId) => run((c) => c.saveSphereItemComputed(undefined, itemId)),
    previewBulkSet: (propertyId, body) => run((c) => c.saveSpherePropertyBulkSetPreview(undefined, propertyId, body)),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says properties need the Hub. Never reaches a network. */
export function createUnavailableItemProperties(): SaveSphereItemPropertiesPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', ITEM_PROPERTIES_NEED_HUB));
  return { kind: 'unavailable', available: false, getItemProperties: reject, updateItemProperties: reject };
}
