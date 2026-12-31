import { downloadVaultFile, uploadVaultFile, type HubClient } from '@dude-devtools/api-client';
import type {
  SaveSphereVaultCopyResponse, SaveSphereVaultFile, SaveSphereVaultFileDeletePreview, SaveSphereVaultFileDeleteResponse, SaveSphereVaultFileListResponse, SaveSphereVaultItem, SaveSphereVaultItemCreateRequest, SaveSphereVaultItemSummary, SaveSphereVaultItemUpdateRequest, SaveSphereVaultListResponse,
  SaveSphereVaultLockResponse, SaveSphereVaultRevisionsResponse, SaveSphereVaultStatus, SaveSphereVaultTokenResponse, SaveSphereVaultUpdateResponse,
} from '@dude-devtools/contracts/hub';
import { MobileHubError } from '../../hub/types';
import type { MobileDeviceCaller } from '../hub-port';

/**
 * The vault's Hub calls (Milestone 884, PD-177): the typed `saveSphereVault*` methods of `@dude-devtools/api-client` the Android token may use, behind one port so the controller has no
 * network code. `mintToken` is the one call that uses the DEVICE token (with the owner password in the body, and with `authRetryOn403: false`: a 403 there is a WRONG PASSWORD,
 * and retrying it with a fresh device token would count a second failure). Every other call is made with the VAULT TOKEN the controller passes in, through a client that has
 * no device credential at all. The token reaches this module as an argument and goes to the client as the bearer; nothing here keeps, logs or stores it.
 *
 * Errors are NOT translated here (`classifyFailure` does that). Create-vault, unlock-with-recovery, rotate and destroy are deliberately not on this port: the Hub refuses the
 * token there and Android never offers them (PD-177).
 */
export interface VaultHubPort {
  /** `GET /hello`: is the Hub reachable at all (no credential). */
  probe(): Promise<void>;
  mintToken(password: string): Promise<SaveSphereVaultTokenResponse>;
  status(token: string): Promise<SaveSphereVaultStatus>;
  unlock(token: string): Promise<SaveSphereVaultStatus>;
  lock(token: string): Promise<SaveSphereVaultLockResponse>;
  listItems(token: string, options?: { trashed?: boolean }): Promise<SaveSphereVaultListResponse>;
  getItem(token: string, id: string): Promise<SaveSphereVaultItem>;
  createItem(token: string, body: SaveSphereVaultItemCreateRequest): Promise<SaveSphereVaultItem>;
  updateItem(token: string, id: string, body: SaveSphereVaultItemUpdateRequest): Promise<SaveSphereVaultUpdateResponse>;
  trashItem(token: string, id: string): Promise<SaveSphereVaultItemSummary>;
  restoreItem(token: string, id: string): Promise<SaveSphereVaultItemSummary>;
  listRevisions(token: string, id: string): Promise<SaveSphereVaultRevisionsResponse>;
  getRevision(token: string, id: string, revision: number): Promise<SaveSphereVaultItem>;
  search(token: string, query: string, options?: { trashed?: boolean; limit?: number }): Promise<SaveSphereVaultListResponse>;
  copyField(token: string, id: string, field: string): Promise<SaveSphereVaultCopyResponse>;
  listFiles(token: string, id: string): Promise<SaveSphereVaultFileListResponse>;
  /** Sends the file chunk by chunk; one chunk is held at a time and nothing is written on the phone. */
  uploadFile(token: string, id: string, file: VaultUploadSource, onProgress: (sent: number, total: number) => void): Promise<SaveSphereVaultFile>;
  downloadFile(token: string, id: string, file: Pick<SaveSphereVaultFile, 'id' | 'size' | 'chunkCount'>, write: (chunk: Uint8Array) => void | Promise<void>): Promise<void>;
  previewFileDelete(token: string, id: string, fileId: string): Promise<SaveSphereVaultFileDeletePreview>;
  deleteFile(token: string, id: string, fileId: string, confirmToken: string): Promise<SaveSphereVaultFileDeleteResponse>;
}
export interface VaultUploadSource {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  slice(start: number, end: number): Promise<Uint8Array>;
}

/** `session` returns whichever device session is attached now (null when the phone is not connected), so the port outlives a session change. */
export function createVaultHubPort(session: () => MobileDeviceCaller | null): VaultHubPort {
  const notConnected = (): never => { throw new MobileHubError('not-enrolled', 'This device is not connected to a Hub.'); };
  const client = (): HubClient => {
    const current = session();
    if (current === null || current.client === undefined) return notConnected();
    return current.client();
  };
  const call = async <T>(run: (api: HubClient) => Promise<T>): Promise<T> => run(client());
  return {
    probe: async () => { await call((api) => api.hello()); },
    mintToken: async (password) => {
      const current = session();
      if (current === null) return notConnected();
      return current.withToken((api, deviceToken) => api.saveSphereVaultMintToken(deviceToken, password), { authRetryOn403: false });
    },
    status: (token) => call((api) => api.saveSphereVaultStatus(token)),
    unlock: (token) => call((api) => api.saveSphereVaultUnlock(token)),
    lock: (token) => call((api) => api.saveSphereVaultLock(token)),
    listItems: (token, options) => call((api) => api.saveSphereVaultListItems(token, options)),
    getItem: (token, id) => call((api) => api.saveSphereVaultGetItem(token, id)),
    createItem: (token, body) => call((api) => api.saveSphereVaultCreateItem(token, body)),
    updateItem: (token, id, body) => call((api) => api.saveSphereVaultUpdateItem(token, id, body)),
    trashItem: (token, id) => call((api) => api.saveSphereVaultTrashItem(token, id)),
    restoreItem: (token, id) => call((api) => api.saveSphereVaultRestoreItem(token, id)),
    listRevisions: (token, id) => call((api) => api.saveSphereVaultListRevisions(token, id)),
    getRevision: (token, id, revision) => call((api) => api.saveSphereVaultGetRevision(token, id, revision)),
    search: (token, query, options) => call((api) => api.saveSphereVaultSearch(token, query, options)),
    copyField: (token, id, field) => call((api) => api.saveSphereVaultCopyField(token, id, field)),
    listFiles: (token, id) => call((api) => api.saveSphereVaultListFiles(token, id)),
    uploadFile: (token, id, file, onProgress) => call((api) => uploadVaultFile(api, token, id, file, onProgress)),
    downloadFile: (token, id, file, write) => call((api) => downloadVaultFile(api, token, id, file, write)),
    previewFileDelete: (token, id, fileId) => call((api) => api.saveSphereVaultDeleteFilePreview(token, id, fileId)),
    deleteFile: (token, id, fileId, confirmToken) => call((api) => api.saveSphereVaultDeleteFile(token, id, fileId, confirmToken)),
  };
}
