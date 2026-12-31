import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../hub/fetch-hub-transport';
import { hubCsrf } from '../hub/hub-csrf';
import { mapVaultError } from './savesphere-vault-errors';
import type { SaveSphereVaultPort } from './savesphere-vault.port';
import { SaveSphereError } from './savesphere.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebSaveSphereVaultOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
  /** Asks the owner for the password when a vault call needs step-up; resolves null when cancelled. Without it a step-up refusal is reported as is. */
  readonly requestStepUp?: (message?: string) => Promise<string | null>;
}

const MAX_STEP_UP_ATTEMPTS = 3;
const isHubCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'HubApiError' && (error as { code?: unknown }).code === code;

/**
 * Hub-web vault adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write
 * carries the in-memory CSRF token). It holds nothing: no cache, no storage, no logging, and a vault answer is never kept past the call. A call that needs
 * step-up and is refused with 403 `step-up-required` asks the owner for the password through the shared prompt, confirms it (re-asking after a wrong one,
 * adopting the rotated CSRF token) and retries ONCE; a cancelled prompt leaves with reason `step-up-required`. Every failure leaves as a `SaveSphereError`.
 */
export function createHubWebSaveSphereVault(options: HubWebSaveSphereVaultOptions): SaveSphereVaultPort {
  const transport = createFetchHubTransport({ fetch: options.fetch, csrfToken: () => hubCsrf.get() });
  let clientPromise: Promise<HubClient> | undefined;
  // The chunk loops of files are functions of the module, not methods of the client.
  let api: ApiClientModule | undefined;

  const load = (): Promise<HubClient> =>
    (clientPromise ??= options.loadApiClient().then(
      (module) => (api = module).createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 }),
      (error: unknown) => {
        clientPromise = undefined;
        throw error;
      },
    ));

  async function run<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      return await call(await load());
    } catch (error) {
      throw mapVaultError(error);
    }
  }

  async function stepped<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      const client = await load();
      try {
        return await call(client);
      } catch (error) {
        if (options.requestStepUp === undefined || !isHubCode(error, 'step-up-required')) throw error;
        let message: string | undefined;
        let confirmed = false;
        for (let attempt = 0; attempt < MAX_STEP_UP_ATTEMPTS && !confirmed; attempt++) {
          const password = await options.requestStepUp(message);
          if (password === null) throw error;
          try {
            const response = await client.stepUp(undefined, password);
            hubCsrf.set(response.csrfToken ?? undefined);
            confirmed = true;
          } catch (stepUpError) {
            if (!isHubCode(stepUpError, 'forbidden')) throw stepUpError;
            message = (stepUpError as Error).message;
          }
        }
        if (!confirmed) throw new SaveSphereError('rejected', message ?? 'The password is incorrect.', 'step-up-required');
        return await call(client);
      }
    } catch (error) {
      throw mapVaultError(error);
    }
  }

  return {
    kind: 'hub-web',
    available: true,
    status: () => run((c) => c.saveSphereVaultStatus(undefined)),
    create: () => stepped((c) => c.saveSphereVaultCreate(undefined)),
    unlock: () => stepped((c) => c.saveSphereVaultUnlock(undefined)),
    unlockWithRecovery: (recoveryKey) => stepped((c) => c.saveSphereVaultUnlockWithRecovery(undefined, recoveryKey)),
    lock: () => run((c) => c.saveSphereVaultLock(undefined)),
    listItems: (listOptions) => run((c) => c.saveSphereVaultListItems(undefined, listOptions)),
    getItem: (id) => run((c) => c.saveSphereVaultGetItem(undefined, id)),
    createItem: (body) => run((c) => c.saveSphereVaultCreateItem(undefined, body)),
    updateItem: (id, body) => run((c) => c.saveSphereVaultUpdateItem(undefined, id, body)),
    trashItem: (id) => run((c) => c.saveSphereVaultTrashItem(undefined, id)),
    restoreItem: (id) => run((c) => c.saveSphereVaultRestoreItem(undefined, id)),
    listRevisions: (id) => run((c) => c.saveSphereVaultListRevisions(undefined, id)),
    getRevision: (id, revision) => run((c) => c.saveSphereVaultGetRevision(undefined, id, revision)),
    search: (q, searchOptions) => run((c) => c.saveSphereVaultSearch(undefined, q, searchOptions)),
    copyField: (id, field) => run((c) => c.saveSphereVaultCopyField(undefined, id, field)),
    rotate: () => stepped((c) => c.saveSphereVaultRotate(undefined)),
    previewDestroy: () => stepped((c) => c.saveSphereVaultDestroyPreview(undefined)),
    destroy: (confirmToken) => stepped((c) => c.saveSphereVaultDestroy(undefined, confirmToken)),
    previewMove: (itemId) => stepped((c) => c.saveSphereVaultMovePreview(undefined, itemId)),
    move: (request) => stepped((c) => c.saveSphereVaultMove(undefined, request)),
    listFiles: (itemId) => run(async (c) => (await c.saveSphereVaultListFiles(undefined, itemId)).files),
    uploadFile: (itemId, file, onProgress) => run((c) => api!.uploadVaultFile(c, undefined, itemId, file, onProgress)),
    downloadFile: (itemId, file, write) => run((c) => api!.downloadVaultFile(c, undefined, itemId, file, write)),
    previewFileDelete: (itemId, fileId) => stepped((c) => c.saveSphereVaultDeleteFilePreview(undefined, itemId, fileId)),
    deleteFile: (itemId, fileId, confirmToken) => stepped((c) => c.saveSphereVaultDeleteFile(undefined, itemId, fileId, confirmToken)),
  };
}
