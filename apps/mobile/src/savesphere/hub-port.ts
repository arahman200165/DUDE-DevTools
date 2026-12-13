import type { HubClient } from '@dude-devtools/api-client';
import type {
  SaveSphereDocPullResponse, SaveSphereDocPushResponse, SaveSphereDocStateResponse, SaveSphereMetadataOpEnvelope, SaveSphereReplicaBudget, SaveSphereReplicaFeedResponse,
  SaveSphereReplicaOpsResponse, SaveSphereReplicaPreview, SaveSphereReplicaState,
} from '@dude-devtools/contracts/hub';
import type { ReplicaEntities, ReplicaEntityRef, StructureEntityKind } from './types';
import { isStructureEntityKind } from './types';

/**
 * The Hub calls of the Android replica (32-SS2, Milestone 880, PD-171, PD-174): a port that matches the typed `saveSphereReplica*` methods of `@dude-devtools/api-client`, so the sync
 * engine has no network code and no credential. It is the mobile twin of the Agent's `SaveSphereHubPort`; the semantics are the same (every route needs the DEVICE token
 * and the device's own `savesphere` category report; a 403 here is the Hub's consent refusal, never an expired token).
 */
export interface MobileReplicaHubPort {
  readFeed(query: { afterSeq: number; limit: number }): Promise<SaveSphereReplicaFeedResponse>;
  /** `POST /replica/entities`: the feed names entities only, this is how their rows arrive (at most 100 references per call). */
  readEntities(refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities>;
  pushOps(ops: readonly SaveSphereMetadataOpEnvelope[]): Promise<SaveSphereReplicaOpsResponse>;
  /** The three document calls take the owning item's id and, for a `canvas` or a `pdf-annotations` layer, its `docId` (PD-218); no `docId` is the item's note body (the alias). */
  getDoc(itemId: string, docId?: string): Promise<SaveSphereDocStateResponse>;
  /** `updates` are base64 Yjs updates; the Hub numbers them. */
  pushDocUpdates(itemId: string, updates: readonly string[], docId?: string): Promise<SaveSphereDocPushResponse>;
  pullDocUpdates(itemId: string, query: { afterSeq: number; limit: number; docId?: string }): Promise<SaveSphereDocPullResponse>;
  /** One `Range` piece (`end` inclusive) of an attachment blob. */
  getBlob(sha256: string, range: { start: number; end: number }): Promise<{ status: 200 | 206; bytes: Uint8Array; start: number; end: number; size: number }>;
  /** The replica's own report of how many bytes it holds (a courtesy: the Hub's value is advisory). */
  reportUsage(usedBytes: number): Promise<unknown>;
  enable(): Promise<SaveSphereReplicaState>;
  preview(budgetBytes?: number): Promise<SaveSphereReplicaPreview>;
  confirm(budgetBytes?: number): Promise<SaveSphereReplicaState>;
  getBudget(): Promise<SaveSphereReplicaBudget>;
  setBudget(budgetBytes: number): Promise<SaveSphereReplicaBudget>;
  disable(): Promise<SaveSphereReplicaState>;
}

/** What the port needs of `MobileDeviceSession`: a device-token call. `authRetryOn403: false` keeps a 403 consent refusal from being mistaken for an expired token. */
export interface MobileDeviceCaller {
  withToken<T>(fn: (api: HubClient, token: string) => Promise<T>, options?: { authRetryOn403?: boolean }): Promise<T>;
  /** A client for the enrolled Hub with no credential attached: the vault (Milestone 884) calls it with its own short-lived token, never the device token. */
  client?(): HubClient;
}

/**
 * Builds the port over a device session. Errors are NOT translated here: a `MobileHubError` (authority, pin, revocation: raised while the session proves the device)
 * and a `HubApiError` (the Hub's refusal, with its SaveSphere `reason`) both reach the engine, which classifies them. The device registers as platform `android`, so
 * the Hub applies the 2 GiB default budget without a parameter.
 */
export function createMobileReplicaHubPort(session: MobileDeviceCaller): MobileReplicaHubPort {
  const call = <T>(fn: (api: HubClient, token: string) => Promise<T>): Promise<T> => session.withToken(fn, { authRetryOn403: false });
  return {
    readFeed: (query) => call((api, token) => api.saveSphereReplicaReadFeed(token, query)),
    readEntities: async (refs) => {
      // The Hub answers the structure kinds from Milestone 1007 (its entity contract does not list them yet): until then they are not sent, so a feed that names one never fails the whole page.
      const sendable = refs.filter((ref): ref is { kind: Exclude<ReplicaEntityRef['kind'], StructureEntityKind>; id: string } => !isStructureEntityKind(ref.kind));
      return sendable.length === 0 ? {} : call((api, token) => api.saveSphereReplicaReadEntities(token, sendable));
    },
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
