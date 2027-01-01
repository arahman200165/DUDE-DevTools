import { SAVESPHERE_REPLICA_FEED_VERSION } from '@dude-devtools/contracts/hub';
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
    // The feed version this build applies (32-SS6, Milestone 1080): an older Hub ignores it, a newer one refuses an older value with `replica-outdated`.
    readFeed: (query) => call((api, token) => api.saveSphereReplicaReadFeed(token, { ...query, feedVersion: SAVESPHERE_REPLICA_FEED_VERSION })),
    // The structure kinds (32-SS5, Milestone 1007) are in the entities contract: types, definitions, stored values, views and saved searches arrive beside the notes entities.
    readEntities: (refs) => call((api, token) => api.saveSphereReplicaReadEntities(token, refs)),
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
    ensureAnnotationLayer: (itemId, attachmentId) => call((api, token) => api.saveSphereReplicaEnsureAnnotationLayer(token, itemId, attachmentId)),
    attachUpload: (itemId, uploadId) => call((api, token) => api.saveSphereReplicaAddAttachment(token, itemId, { uploadId })),
  };
}
