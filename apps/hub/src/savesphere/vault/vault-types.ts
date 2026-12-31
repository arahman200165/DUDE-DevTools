import { SAVESPHERE_VAULT_FIELD_MAX_BYTES, SAVESPHERE_VAULT_ITEM_MAX_BYTES, SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES } from '@dude-devtools/contracts/hub';
import type { SaveSphereActor } from '../context.js';

/**
 * Shared vocabulary of the vault service (32-SS2, Milestone 882, PD-156, PD-175, PD-176). The route milestone (883) moves the wire shapes to `@dude-devtools/contracts/hub`.
 */
export const VAULT_ITEM_TYPES = ['secure-note', 'credential', 'id-record'] as const;
export type VaultItemType = (typeof VAULT_ITEM_TYPES)[number];

/** The closed set of plaintext fields of each type (every value is a string). `body` is the Markdown or plain text of a secure note. */
export const VAULT_FIELDS: Readonly<Record<VaultItemType, readonly string[]>> = {
  'secure-note': ['body'],
  credential: ['username', 'password', 'url', 'notes'],
  'id-record': ['kind', 'number', 'holder', 'issuer', 'expires', 'notes'],
};

/** The fields the in-memory search index covers (title always). A password and an ID number are never indexed, so a search can never reveal one by matching it. */
export const VAULT_SEARCHABLE_FIELDS: Readonly<Record<VaultItemType, readonly string[]>> = {
  'secure-note': ['body'],
  credential: ['username', 'url', 'notes'],
  'id-record': ['kind', 'holder', 'issuer', 'notes'],
};

export const VAULT_TITLE_MAX_CHARS = 200;
export const VAULT_FIELD_MAX_BYTES = SAVESPHERE_VAULT_FIELD_MAX_BYTES;
/** The one long field: a secure note's text. */
export const VAULT_NOTE_BODY_MAX_BYTES = SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES;
export const VAULT_ITEM_MAX_BYTES = SAVESPHERE_VAULT_ITEM_MAX_BYTES;
export const VAULT_MAX_ITEMS = 10_000;
/** Previous states kept per item (PD-176: about ten). */
export const VAULT_REVISION_LIMIT = 10;
export const VAULT_DEFAULT_IDLE_MS = 5 * 60_000;
export const VAULT_SEARCH_LIMIT = 50;

/** The confirmation action of destroying the vault and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const VAULT_DESTROY_ACTION = 'savesphere.vault-destroy';
export const VAULT_DESTROY_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write'] as const;

export type VaultErrorCode =
  | 'no-vault'
  | 'exists'
  | 'locked'
  | 'recovery-required'
  | 'step-up-required'
  | 'invalid-recovery-key'
  | 'invalid'
  | 'not-found'
  | 'limit-exceeded'
  | 'confirmation-required'
  | 'stale-plan';

/** A refused vault request. The routes map `code` to a status; the message never carries a title, a field value or a key. */
export class VaultError extends Error {
  constructor(readonly code: VaultErrorCode, message: string) {
    super(message);
    this.name = 'VaultError';
  }
}

/**
 * Proof that the owner re-confirmed the password just now. The route builds it from its session (`bindingId` is the session hash, `verifiedAt` the session's
 * `steppedUpAt` in epoch milliseconds); the service checks it against its own clock and the step-up window, and binds the destroy token to `bindingId`. A caller
 * that cannot show one (a device credential, a lapsed session) is refused with `step-up-required` before anything is read or changed.
 */
export interface VaultStepUpProof {
  kind: 'step-up';
  bindingId: string;
  verifiedAt: number;
}

/** Who is asking: the audited actor and, for the operations that need it, the step-up proof. */
export interface VaultCaller {
  actor: SaveSphereActor;
  stepUp?: VaultStepUpProof;
}

export type VaultState = 'none' | 'locked' | 'unlocked' | 'recovery-required';

export interface VaultStatus {
  state: VaultState;
  version: number | null;
  createdAt: string | null;
  rotatedAt: string | null;
  /** Live items, trashed items and stored previous revisions: counts only, readable while locked. */
  items: number;
  trashed: number;
  revisions: number;
  idleTimeoutMs: number;
  /** When an unlocked vault locks itself if nothing happens (ISO); null while locked. */
  autoLockAt: string | null;
}

export interface VaultItemSummary {
  id: string;
  type: VaultItemType;
  title: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

export interface VaultItem extends VaultItemSummary {
  fields: Record<string, string>;
}

export interface VaultItemInput {
  type: VaultItemType;
  title: string;
  fields: Record<string, string>;
}

/** One item of an export package as the import hands it to the vault (the shape `ExportVaultItem` has): current state only, with its own timestamps and trash flag. */
export interface VaultImportItem {
  id: string;
  type: VaultItemType;
  title: string;
  fields: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
  /** The item's files, read lazily: consume each file's chunks before moving to the next item. */
  files?: VaultFileSource[];
}

export interface VaultFileMeta {
  name: string;
  type: string;
  size: number;
}

/** A file's content as plaintext chunks of `SAVESPHERE_VAULT_FILE_CHUNK_BYTES` (the last one shorter), in memory one at a time. */
export interface VaultFileSource extends VaultFileMeta {
  chunks: Iterable<Uint8Array>;
}

export interface VaultFileSummary extends VaultFileMeta {
  id: string;
  chunkCount: number;
  createdAt: string;
}

export interface VaultExportedItem extends VaultItem {
  files?: VaultFileSource[];
}

export interface VaultItemUpdate {
  title?: string;
  fields?: Record<string, string>;
  /** The revision the editor opened. Last writer wins either way; a different one only sets `superseded` on the result. */
  basedOnRevision?: number;
}

export interface VaultUpdateResult {
  item: VaultItem;
  /** True when the item had moved past `basedOnRevision` and this write replaced that newer state (still in the revision history). */
  superseded: boolean;
}

export interface VaultRevisionSummary {
  revision: number;
  createdAt: string;
}

export interface VaultCreated {
  /** Shown to the owner ONCE; the Hub never stores it and cannot show it again. */
  recoveryKey: string;
  status: VaultStatus;
}

export interface VaultRotated {
  recoveryKey: string;
  items: number;
  revisions: number;
}

export interface VaultDestroyPreview {
  action: typeof VAULT_DESTROY_ACTION;
  consequenceClass: typeof VAULT_DESTROY_CONSEQUENCE_CLASS;
  items: number;
  trashed: number;
  revisions: number;
  files: number;
  state: VaultState;
  /** Single use, 60 seconds, bound to the session and to the exact vault contents (every item id and revision). */
  confirmToken: string;
  expiresAt: string;
}

export interface VaultDestroyed {
  items: number;
  revisions: number;
}
