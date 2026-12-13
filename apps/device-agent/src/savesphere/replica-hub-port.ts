import type { SaveSphereReplicaEntityRef } from '@dude-devtools/contracts/hub';
import type { HubConnectionManager } from '../hub/hub-client.js';
import type { SaveSphereHubPort } from './replica-sync.js';

/**
 * The plug point between the replica driver and the Agent's Hub connection (31D's sync runtime calls the Hub the same way): every call goes through
 * `HubConnectionManager.deviceCall` with the DEVICE token and `authRetryOn403: false`, because on these routes a 403 is the Hub's SaveSphere consent
 * refusal (`category-disabled`, `replica-not-enabled`, `replica-not-confirmed`), not an expired token (the same rule as the collaboration document
 * routes). `readEntities` is `POST /replica/entities` (the follow-up of Milestone 876): the feed names entities only, and this is how the bodies arrive. Milestone 878 starts the driver from the Agent's lifecycle and gates it on the `savesphere` sync category.
 */
export function createManagerHubPort(manager: Pick<HubConnectionManager, 'deviceCall'>): SaveSphereHubPort {
  const call = <T>(fn: Parameters<HubConnectionManager['deviceCall']>[0]): Promise<T> => manager.deviceCall(fn, { authRetryOn403: false }) as Promise<T>;
  return {
    readFeed: (query) => call((api, token) => api.saveSphereReplicaReadFeed(token, query)),
    // The structure kinds (Milestone 1006) are not in the entities contract until Milestone 1007 widens it; the Hub writes none of them to the feed before then, and a Hub that did would answer 400 and stop the
    // driver with an honest status rather than let a page's cursor move past rows the replica never read.
    readEntities: (refs) => call((api, token) => api.saveSphereReplicaReadEntities(token, refs as readonly SaveSphereReplicaEntityRef[])),
    pushOps: (ops) => call((api, token) => api.saveSphereReplicaPushOps(token, ops)),
    getDoc: (itemId, docId) => call((api, token) => api.saveSphereReplicaGetDoc(token, itemId, docId)),
    pushDocUpdates: (itemId, updates, docId) => call((api, token) => api.saveSphereReplicaPushDocUpdates(token, itemId, updates, docId)),
    pullDocUpdates: (itemId, query) => call((api, token) => api.saveSphereReplicaPullDocUpdates(token, itemId, query)),
    getBlob: (sha256, range) => call((api, token) => api.saveSphereReplicaGetBlob(token, sha256, { range })),
    reportUsage: (usedBytes) => call((api, token) => api.saveSphereReplicaSetBudget(token, { usedBytes })),
    enable: () => call((api, token) => api.saveSphereReplicaEnable(token)),
    preview: (budgetBytes) => call((api, token) => api.saveSphereReplicaPreview(token, budgetBytes === undefined ? undefined : { budgetBytes })),
    confirm: (budgetBytes) => call((api, token) => api.saveSphereReplicaConfirm(token, budgetBytes === undefined ? undefined : { budgetBytes })),
    getBudget: () => call((api, token) => api.saveSphereReplicaGetBudget(token)),
    setBudget: (budgetBytes) => call((api, token) => api.saveSphereReplicaSetBudget(token, { budgetBytes })),
    disable: () => call((api, token) => api.saveSphereReplicaDisable(token)),
  };
}
