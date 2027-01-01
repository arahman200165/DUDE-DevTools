import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import { SAVESPHERE_VAULT_TOKEN_TTL_SECONDS } from '@dude-devtools/contracts/hub';
import type { SaveSphereVaultTokenResponse } from '@dude-devtools/contracts/hub';
import { VAULT_METHODS, VAULT_FAILURE_MESSAGES, VAULT_FILE_CHUNK_BASE64_MAX } from '@dude-devtools/contracts';
import type { VaultAgentOp, VaultFailureCode, VaultOpParams } from '@dude-devtools/contracts';
import { HubManagerError } from '../../hub/errors.js';

/**
 * The Agent's side of the desktop vault (32-SS5, Milestone 1043, PD-261, PD-264): a STATELESS transport for Electron main, which owns the session. `mint` is the one call that uses the device credential (with the
 * owner password); `call` is one closed op with the vault token as the bearer and NO device credential. Nothing is kept: the token, the password and every answer exist only in the arguments and the return value of one
 * call, never in a field, a cache, a store row, a journal or a log line, and a failure is one of the closed codes with a fixed sentence (the Hub's own message is never forwarded, and carries no value anyway).
 * `vault-proxy.spec.ts` pins each of these (a sentinel token, password and title through every path, and a scan of this file for storage, file and logging code).
 */
export interface VaultProxyHub {
  /** The DEVICE credential call: `authRetryOn403: false` (a 403 here is a wrong password, and a retry would count a second failure). */
  deviceCall<T>(fn: (api: HubClient, deviceToken: string) => Promise<T>, options: { authRetryOn403: false }): Promise<T>;
  /** The pinned call with no device credential. */
  call<T>(fn: (api: HubClient) => Promise<T>, options?: VaultCallOptions): Promise<T>;
}
export interface VaultCallOptions {
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}
/** A file chunk is 4 MiB sent as base64: it needs a longer call and, on the way back, a larger answer than the transport's usual cap. */
export const VAULT_CHUNK_CALL: VaultCallOptions = { timeoutMs: 120_000, maxResponseBytes: VAULT_FILE_CHUNK_BASE64_MAX + 1024 };

export class VaultProxyError extends Error {
  constructor(readonly code: VaultFailureCode) {
    super(VAULT_FAILURE_MESSAGES[code]);
    this.name = 'VaultProxyError';
  }
}

/** The closed failure of anything that went wrong. `minting` marks the one call whose 403 means a wrong password. */
export function vaultFailureOf(error: unknown, minting = false): VaultFailureCode {
  if (error instanceof HubManagerError) return 'unavailable';
  if (error instanceof HubProtocolError) return 'failed';
  if (!(error instanceof HubApiError)) return 'failed';
  const { status, reason } = error;
  if (status === 423) return 'locked-out';
  if (status === 401) return minting ? 'unavailable' : 'session-ended';
  if (status === 403) {
    if (reason === 'step-up-required') return 'step-up-required';
    return minting ? 'wrong-password' : 'failed';
  }
  if (status === 404) return reason === 'no-vault' ? 'no-vault' : 'not-found';
  if (status === 409) {
    if (reason === 'vault-locked') return 'vault-locked';
    if (reason === 'recovery-required') return 'recovery-required';
    if (reason === 'unavailable') return 'unavailable';
    return 'conflict';
  }
  if (status === 400) return reason === 'limit-exceeded' ? 'limit-exceeded' : 'invalid';
  if (status >= 500 || status === 503) return 'unavailable';
  return 'failed';
}

export interface VaultProxy {
  mint(params: unknown): Promise<SaveSphereVaultTokenResponse>;
  call(params: unknown): Promise<unknown>;
}

export function createVaultProxy(hub: VaultProxyHub): VaultProxy {
  return {
    async mint(raw) {
      const parsed = VAULT_METHODS['vault.mint'].parse(raw);
      if (!parsed.ok) throw new VaultProxyError('invalid');
      try {
        return await hub.deviceCall((api, deviceToken) => api.saveSphereVaultMintToken(deviceToken, parsed.params.password, { ttlSeconds: SAVESPHERE_VAULT_TOKEN_TTL_SECONDS.max }), { authRetryOn403: false });
      } catch (error) {
        throw new VaultProxyError(vaultFailureOf(error, true));
      }
    },
    async call(raw) {
      const parsed = VAULT_METHODS['vault.call'].parse(raw);
      if (!parsed.ok) throw new VaultProxyError('invalid');
      const { token, op, params } = parsed.params;
      try {
        return await hub.call((api) => run(api, token, op, params), op === 'putFileChunk' || op === 'getFileChunk' ? VAULT_CHUNK_CALL : undefined);
      } catch (error) {
        throw new VaultProxyError(vaultFailureOf(error));
      }
    },
  };
}

function run(api: HubClient, token: string, op: VaultAgentOp, p: VaultOpParams[VaultAgentOp]): Promise<unknown> {
  switch (op) {
    case 'status': return api.saveSphereVaultStatus(token);
    case 'unlock': return api.saveSphereVaultUnlock(token, { client: 'desktop' });
    case 'lock': return api.saveSphereVaultLock(token, { client: 'desktop', reason: (p as VaultOpParams['lock']).reason });
    case 'list': return api.saveSphereVaultListItems(token, (p as VaultOpParams['list']).trashed === undefined ? undefined : { trashed: (p as VaultOpParams['list']).trashed as boolean });
    case 'get': return api.saveSphereVaultGetItem(token, (p as VaultOpParams['get']).id);
    case 'create': {
      const c = p as VaultOpParams['create'];
      return api.saveSphereVaultCreateItem(token, { type: c.type, title: c.title, ...(c.fields === undefined ? {} : { fields: c.fields }) });
    }
    case 'update': {
      const u = p as VaultOpParams['update'];
      return api.saveSphereVaultUpdateItem(token, u.id, { ...(u.title === undefined ? {} : { title: u.title }), ...(u.fields === undefined ? {} : { fields: u.fields }), ...(u.basedOnRevision === undefined ? {} : { basedOnRevision: u.basedOnRevision }) });
    }
    case 'trash': return api.saveSphereVaultTrashItem(token, (p as VaultOpParams['trash']).id);
    case 'restore': return api.saveSphereVaultRestoreItem(token, (p as VaultOpParams['restore']).id);
    case 'copy': return api.saveSphereVaultCopyField(token, (p as VaultOpParams['copy']).id, (p as VaultOpParams['copy']).field);
    case 'listFiles': return api.saveSphereVaultListFiles(token, (p as VaultOpParams['listFiles']).id);
    case 'beginFile': {
      const f = p as VaultOpParams['beginFile'];
      return api.saveSphereVaultBeginFile(token, f.id, { name: f.name, type: f.type, size: f.size });
    }
    case 'putFileChunk': {
      const f = p as VaultOpParams['putFileChunk'];
      return api.saveSphereVaultPutFileChunk(token, f.id, f.fileId, f.index, Buffer.from(f.data, 'base64'));
    }
    case 'completeFile': return api.saveSphereVaultCompleteFile(token, (p as VaultOpParams['completeFile']).id, (p as VaultOpParams['completeFile']).fileId);
    case 'getFileChunk': {
      const f = p as VaultOpParams['getFileChunk'];
      return api.saveSphereVaultGetFileChunk(token, f.id, f.fileId, f.index).then((bytes) => ({ data: Buffer.from(bytes).toString('base64') }));
    }
    case 'previewFileDelete': return api.saveSphereVaultDeleteFilePreview(token, (p as VaultOpParams['previewFileDelete']).id, (p as VaultOpParams['previewFileDelete']).fileId);
    case 'deleteFile': {
      const f = p as VaultOpParams['deleteFile'];
      return api.saveSphereVaultDeleteFile(token, f.id, f.fileId, f.confirmToken);
    }
    case 'search': return api.saveSphereVaultSearch(token, (p as VaultOpParams['search']).q);
    case 'listRevisions': return api.saveSphereVaultListRevisions(token, (p as VaultOpParams['listRevisions']).id);
    case 'getRevision': return api.saveSphereVaultGetRevision(token, (p as VaultOpParams['getRevision']).id, (p as VaultOpParams['getRevision']).revision);
  }
}
