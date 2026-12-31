import { SaveSphereError, type SaveSphereHostKind } from './savesphere.port';
import { VAULT_NEEDS_HUB, type SaveSphereVaultPort } from './savesphere-vault.port';

/** Pages, standalone web and a desktop (its renderer holds no Hub credential and the vault is never in the replica): every call says the vault needs the Hub. Never reaches a network. */
export function createUnavailableSaveSphereVault(kind: Exclude<SaveSphereHostKind, 'hub-web'> = 'unavailable'): SaveSphereVaultPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', VAULT_NEEDS_HUB));
  return {
    kind, available: false,
    status: reject, create: reject, unlock: reject, unlockWithRecovery: reject, lock: reject, listItems: reject, getItem: reject, createItem: reject, updateItem: reject,
    trashItem: reject, restoreItem: reject, listRevisions: reject, getRevision: reject, search: reject, copyField: reject, rotate: reject, previewDestroy: reject, destroy: reject, previewMove: reject, move: reject,
    listFiles: reject, uploadFile: reject, downloadFile: reject, previewFileDelete: reject, deleteFile: reject,
  };
}
