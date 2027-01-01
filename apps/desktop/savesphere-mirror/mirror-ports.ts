import type { MirrorAttentionEntry, MirrorJournalCounts, MirrorJournalRecord, MirrorCursorRecord, MirrorRemovedRecord } from '@dude-devtools/contracts';
import type { MirrorNotebook } from '@dude-devtools/savesphere';

/**
 * The ports of the Markdown mirror engine (32-SS3, Milestone 919 part B, PD-195). The engine and the service import neither Electron nor `node:fs`: everything they touch is one of these, so the
 * specs drive them over in-memory fakes and the production wiring (`mirror-fs.ts`, `agent-mirror-port.ts`, `mirror-library-port.ts`, `mirror-bridge.ts`) is the only place a real file, the Agent or the
 * Recycle Bin is reached. Milestone 920 (the INCOMING side) plugs into the same ports: `MirrorJournalPort.lookupPath` maps a changed file back to its item, `MirrorFs.hashFile` is the echo check and
 * `MirrorEchoGuard` (one per grant, `engine.echo(grantId)`) already holds what the engine wrote.
 */

export type MirrorFsErrorCode = 'exists' | 'missing' | 'locked' | 'denied' | 'failed';
export class MirrorFsError extends Error {
  constructor(readonly code: MirrorFsErrorCode) { super(code); this.name = 'MirrorFsError'; }
}

export type MirrorEntryKind = 'file' | 'dir' | 'link' | 'other';
export interface MirrorStat { readonly kind: MirrorEntryKind; readonly size: number; readonly mtimeMs: number }
export interface MirrorDirEntry { readonly name: string; readonly kind: MirrorEntryKind }

/**
 * The only file-system access of the mirror: NO verb truncates, links or overwrites a file the mirror did not make. The two deleting verbs (`removeFile`, `removeEmptyDir`) serve ONE case: the copies of an item
 * that was permanently removed (a move to the vault is one way), which the Recycle Bin would keep in plain text. A temp file is the engine's OWN (`writeTemp`, inside `.savesphere/tmp`);
 * `rename` moves a file (the engine checks the destination first); `writeNew` and `copyNew` fail with `exists` instead of replacing. A leftover temp file is overwritten by the next write that
 * needs it; it is never deleted. `mirror-fs.spec.ts` asserts the verb list and that no module contains a deleting call.
 */
export interface MirrorFs {
  /** `lstat`: null when the path does not exist. A symbolic link or junction is reported as `link`, never followed. */
  lstat(path: string): Promise<MirrorStat | null>;
  /** SHA-256 hex and byte count of a regular file, streamed. Throws `MirrorFsError`. */
  hashFile(path: string): Promise<{ sha256: string; size: number }>;
  /** Creates the directory and any missing parents (an existing directory is fine). */
  mkdirp(dir: string): Promise<void>;
  /** Writes (or, with `append`, appends to) one of the engine's own temp files, creating it when it is missing. The engine only passes paths inside `.savesphere/tmp`. */
  writeTemp(path: string, data: Uint8Array, options?: { append?: boolean }): Promise<void>;
  /** Creates a NEW file; throws `exists` when something is already there. */
  writeNew(path: string, data: Uint8Array): Promise<void>;
  /** Moves a file or folder. The engine has checked that `to` is free (or is the file it is replacing under a verified hash). */
  rename(from: string, to: string): Promise<void>;
  /** READ ONLY (Milestone 920, the incoming side): the entries of a directory (a link is reported as `link`, never followed). Throws `MirrorFsError`. */
  readdir(dir: string): Promise<MirrorDirEntry[]>;
  /** READ ONLY (Milestone 920): the whole file, or null when it is larger than `maxBytes` (nothing is read past the bound). Throws `MirrorFsError`. */
  readFile(path: string, maxBytes: number): Promise<Uint8Array | null>;
  /** Permanently deletes one file (never a directory; a link is removed itself, never followed). A missing file is fine. Only `engine.remove` and its temp cleanup call it. */
  removeFile(path: string): Promise<void>;
  /** Removes a directory only when it is empty; anything else is left, silently. */
  removeEmptyDir(path: string): Promise<void>;
}
export const MIRROR_FS_VERBS = ['lstat', 'hashFile', 'mkdirp', 'writeTemp', 'writeNew', 'rename', 'readdir', 'readFile', 'removeFile', 'removeEmptyDir'] as const;

export class MirrorPortError extends Error {
  constructor(readonly code: 'agent-unavailable' | 'replica-unavailable' | 'internal') { super(code); this.name = 'MirrorPortError'; }
}

/** The durable journal (the Device Agent, device store migration 0009). */
export interface MirrorJournalPort {
  lookup(grantId: string, itemIds: readonly string[], options?: { withBase?: boolean }): Promise<MirrorJournalRecord[]>;
  lookupPath(grantId: string, path: string): Promise<MirrorJournalRecord | null>;
  /** Milestone 920: the rows (with their base bodies) for a batch of relative paths. */
  lookupPaths(grantId: string, paths: readonly string[]): Promise<MirrorJournalRecord[]>;
  /** Milestone 920: one page of a grant's journal in item-id order (no base bodies); `next` is null on the last page. */
  page(grantId: string, after: string | null, limit: number): Promise<{ entries: MirrorJournalRecord[]; next: string | null }>;
  /** Milestone 920: the needs-attention rows for the panel. */
  attention(grantId: string, limit: number): Promise<{ entries: MirrorAttentionEntry[]; total: number }>;
  record(grantId: string, entries: readonly MirrorJournalRecord[]): Promise<void>;
  /** Forgets one item's row or the whole grant's journal and cursor. Never touches a file. */
  forget(grantId: string, itemId?: string): Promise<number>;
  /** The grant's rows of items PROVEN permanently removed (see `mirror.journal.removed`). */
  removed(grantId: string, after: string | null, limit: number): Promise<{ entries: MirrorRemovedRecord[]; next: string | null }>;
  /** Which of these items are proven permanently removed. */
  removedAmong(itemIds: readonly string[]): Promise<string[]>;
  counts(grantId: string): Promise<MirrorJournalCounts>;
  getCursor(grantId: string): Promise<MirrorCursorRecord>;
  setCursor(grantId: string, cursor: string | null, done: boolean): Promise<void>;
}

/** The Recycle Bin: where a trashed item's file goes. Rejects when the platform cannot do it; the caller then refuses with a closed reason and never deletes. */
export interface MirrorTrashPort {
  moveToRecycleBin(absolutePath: string): Promise<void>;
}

/** The bytes of an attachment from the local replica (the Device Agent's blob store; it may fetch from the Hub). Null when it cannot be had. */
export interface MirrorAttachmentSource {
  read(attachmentId: string, start: number, length: number): Promise<{ bytes: Uint8Array; size: number } | null>;
}

export interface MirrorLibraryItem {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly trashed: boolean;
  readonly collectionIds: readonly string[];
}
export interface MirrorLibrarySnapshot {
  readonly items: readonly MirrorLibraryItem[];
  readonly notebooks: readonly MirrorNotebook[];
  /** True when the library was longer than the bound and only the first part is listed. */
  readonly truncated: boolean;
}
/** The local SaveSphere replica as the mirror's preview and initial sync see it (ids and structure only, never document text). */
export interface MirrorLibraryPort {
  snapshot(): Promise<MirrorLibrarySnapshot>;
}

/** Where grants live (the device doc `savesphere-mirror`, per device, never synced). */
export interface MirrorGrant {
  readonly id: string;
  /** Normalized absolute path of the granted folder. */
  readonly root: string;
  readonly folderName: string;
  readonly scope: { readonly all: true } | { readonly all?: false; readonly notebookIds: readonly string[] };
  readonly grantedAt: string;
}
export interface MirrorGrantStore {
  load(): Promise<readonly MirrorGrant[]>;
  save(grants: readonly MirrorGrant[]): Promise<void>;
}
