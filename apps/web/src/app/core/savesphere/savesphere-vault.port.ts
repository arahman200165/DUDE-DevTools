import type {
  SaveSphereVaultCopyResponse, SaveSphereVaultCreateResponse, SaveSphereVaultDestroyPreview, SaveSphereVaultDestroyResponse, SaveSphereVaultMovePreview, SaveSphereVaultMoveRequest, SaveSphereVaultMoveResponse, SaveSphereVaultItem, SaveSphereVaultItemCreateRequest,
  SaveSphereVaultItemSummary, SaveSphereVaultItemUpdateRequest, SaveSphereVaultListResponse, SaveSphereVaultLockResponse, SaveSphereVaultRevisionsResponse,
  SaveSphereVaultRotateResponse, SaveSphereVaultStatus, SaveSphereVaultUpdateResponse,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereHostKind } from './savesphere.port';
import type { VaultFilesPort } from './savesphere-vault-files';

/**
 * The vault, seen by the web app (32-SS2, Milestone 883, chunk B2; PD-156, PD-175, PD-176). A sibling of `SaveSpherePort`, chosen the same way by host: only
 * Hub web answers (the vault is online-only, never in the desktop replica, never in the IndexedDB read cache), every other host rejects each method with the one
 * `VAULT_NEEDS_HUB` sentence. The credential is the owner cookie plus CSRF, taken out by the adapter. A step-up is asked through the shared prompt by the
 * adapter itself (`create`, `unlock`, `unlockWithRecovery`, `rotate`, `previewDestroy`, `destroy`). Every method rejects with a `SaveSphereError`.
 * Plaintext (titles, fields, keys) lives only in the answers of these methods and, afterwards, only in `SaveSphereVaultStore`'s memory.
 */
export interface SaveSphereVaultPort extends VaultFilesPort {
  readonly kind: SaveSphereHostKind;
  readonly available: boolean;
  status(): Promise<SaveSphereVaultStatus>;
  /** Makes the vault and leaves it unlocked; the recovery key is in the answer ONCE. */
  create(): Promise<SaveSphereVaultCreateResponse>;
  unlock(): Promise<SaveSphereVaultStatus>;
  unlockWithRecovery(recoveryKey: string): Promise<SaveSphereVaultStatus>;
  lock(): Promise<SaveSphereVaultLockResponse>;
  listItems(options?: { readonly trashed?: boolean }): Promise<SaveSphereVaultListResponse>;
  getItem(id: string): Promise<SaveSphereVaultItem>;
  createItem(body: SaveSphereVaultItemCreateRequest): Promise<SaveSphereVaultItem>;
  updateItem(id: string, body: SaveSphereVaultItemUpdateRequest): Promise<SaveSphereVaultUpdateResponse>;
  trashItem(id: string): Promise<SaveSphereVaultItemSummary>;
  restoreItem(id: string): Promise<SaveSphereVaultItemSummary>;
  listRevisions(id: string): Promise<SaveSphereVaultRevisionsResponse>;
  getRevision(id: string, revision: number): Promise<SaveSphereVaultItem>;
  search(q: string, options?: { readonly trashed?: boolean; readonly limit?: number }): Promise<SaveSphereVaultListResponse>;
  copyField(id: string, field: string): Promise<SaveSphereVaultCopyResponse>;
  /** New data key, new recovery key (in the answer ONCE). */
  rotate(): Promise<SaveSphereVaultRotateResponse>;
  /** Changes nothing; the answer holds the single-use 60-second confirm token. */
  previewDestroy(): Promise<SaveSphereVaultDestroyPreview>;
  destroy(confirmToken: string): Promise<SaveSphereVaultDestroyResponse>;
  /** Changes nothing; what moving a library item into the vault keeps and deletes, with a single-use 60-second confirm token (PD-287). */
  previewMove(itemId: string): Promise<SaveSphereVaultMovePreview>;
  move(request: SaveSphereVaultMoveRequest): Promise<SaveSphereVaultMoveResponse>;
}

/** The one sentence every host without the Hub gives for the vault. */
export const VAULT_NEEDS_HUB = 'The vault needs the Hub. Open DUDE-DevTools from your Hub in a browser to use it.';
