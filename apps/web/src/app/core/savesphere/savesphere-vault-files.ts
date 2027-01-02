import { computed, signal } from '@angular/core';
import type { SaveSphereVaultFile, SaveSphereVaultFileDeletePreview } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_VAULT_FILES_PER_ITEM, SAVESPHERE_VAULT_FILE_MAX_BYTES, SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS } from '@dude-devtools/contracts/hub';
import { downloadFile } from '../../shared/utils/download-file';
import { mapVaultError } from './savesphere-vault-errors';
import type { SaveSphereError } from './savesphere.port';

/**
 * The files of one vault item (32-SS6, Milestone 1088), host-neutral: a host gives a `VaultFilesPort`. Decrypted bytes are never written to browser storage or a
 * cache: an upload holds one chunk at a time, a desktop download streams into the file the owner picks (main writes it beside the destination and renames it at the end),
 * and a browser download is collected in memory and handed to the browser's own download only once the whole file arrived. Nothing exists on disk before that, so a
 * cancel, a lock or a failure leaves no empty or partial file and overwrites nothing. `cancelDownload` stops one download; `dispose` (the item closed, the vault
 * locked, the page left) stops everything and drops every name.
 */

export interface VaultUploadSource {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  slice(start: number, end: number): Promise<Uint8Array>;
}

export interface VaultFilesPort {
  listFiles(itemId: string): Promise<readonly SaveSphereVaultFile[]>;
  uploadFile(itemId: string, file: VaultUploadSource, onProgress: (sent: number, total: number) => void): Promise<SaveSphereVaultFile>;
  downloadFile(itemId: string, file: Pick<SaveSphereVaultFile, 'id' | 'size' | 'chunkCount'>, write: (chunk: Uint8Array) => void | Promise<void>): Promise<void>;
  /** Changes nothing; the answer holds the single-use 60-second confirm token. May ask for step-up. */
  previewFileDelete(itemId: string, fileId: string): Promise<SaveSphereVaultFileDeletePreview>;
  deleteFile(itemId: string, fileId: string, confirmToken: string): Promise<unknown>;
}

export interface VaultDownloadSink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
/** Answers null when the owner cancelled a save dialog. */
export type VaultSinkOpener = (name: string, type: string) => Promise<VaultDownloadSink | null>;

/**
 * The browser's sink. It does not use `showSaveFilePicker`: that creates (or empties) the chosen file at once, before a byte has arrived, so a stopped download would
 * leave a 0 byte file and destroy a file the owner meant to replace.
 */
export const openVaultDownloadSink: VaultSinkOpener = async (name) => {
  // A Blob per chunk, joined by reference, so the file is not held a second time as typed arrays.
  let parts: Blob[] = [];
  return {
    write: async (chunk) => void parts.push(new Blob([new Uint8Array(chunk)])),
    close: async () => {
      // Never the stored media type: the browser must save the bytes, not open them.
      downloadFile(new Blob(parts, { type: 'application/octet-stream' }), name);
      parts = [];
    },
    abort: async () => void (parts = []),
  };
};

export const VAULT_FILE_DELETE_TOKEN_TTL_MS = 60_000;

export const VAULT_FILE_SENTENCES = {
  explain: 'Files are encrypted in the vault. Downloading saves a plain, unencrypted copy on this device.',
  deletePermanent: 'Deleting removes this file from the item permanently. It cannot be undone. Older Hub backups keep their encrypted copy until they expire.',
  deleteExpired: 'The preview is older than 60 seconds, so nothing was deleted. Preview again.',
  downloadCancelled: 'The download was cancelled. Nothing was saved.',
} as const;

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** The sentence for a file the Hub would refuse, or null. */
export function validateVaultFile(file: { readonly name: string; readonly size: number }, existing: number): string | null {
  if (existing >= SAVESPHERE_VAULT_FILES_PER_ITEM) return `An item holds at most ${SAVESPHERE_VAULT_FILES_PER_ITEM} files.`;
  if (file.size > SAVESPHERE_VAULT_FILE_MAX_BYTES) return `"${file.name}" is too large: a vault file is at most 512 MiB.`;
  if (file.name.length === 0 || file.name.length > SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS) return `A file name is 1 to ${SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS} characters.`;
  return null;
}

export interface VaultFileProgress {
  readonly kind: 'upload' | 'download';
  readonly name: string;
  readonly done: number;
  readonly total: number;
}

export interface VaultFilesDeps {
  readonly port: VaultFilesPort;
  readonly openSink?: VaultSinkOpener;
  /** A chunk or call went through: the Hub's idle clock restarted. */
  readonly activity?: () => void;
  /** Every refusal, so the host can react to a locked vault or a gone session. */
  readonly failed?: (error: SaveSphereError) => void;
}

class Disposed extends Error {}
class Cancelled extends Error {}

export function createVaultFiles(deps: VaultFilesDeps) {
  const openSink = deps.openSink ?? openVaultDownloadSink;
  const files = signal<readonly SaveSphereVaultFile[]>([]);
  const load = signal<'loading' | 'loaded' | 'error'>('loading');
  const progress = signal<VaultFileProgress | null>(null);
  const working = signal(false);
  const error = signal('');
  const notice = signal('');
  const pendingDelete = signal<{ readonly preview: SaveSphereVaultFileDeletePreview; readonly at: number } | null>(null);
  let itemId: string | null = null;
  // Set only while a download's bytes are still arriving.
  let stopDownload: (() => void) | null = null;
  // Bumped by `open` and `dispose`: anything started before answers into nothing.
  let generation = 0;

  const check = (mine: number): void => {
    if (mine !== generation) throw new Disposed();
  };

  async function run(body: (id: string, mine: number) => Promise<void>): Promise<void> {
    const id = itemId;
    if (id === null || working()) return;
    const mine = generation;
    working.set(true);
    error.set('');
    notice.set('');
    try {
      await body(id, mine);
    } catch (failure) {
      if (mine !== generation || failure instanceof Disposed) return;
      const mapped = mapVaultError(failure);
      error.set(mapped.message);
      deps.failed?.(mapped);
    } finally {
      if (mine === generation) {
        working.set(false);
        progress.set(null);
      }
    }
  }

  async function reload(id: string, mine: number): Promise<void> {
    const listed = await deps.port.listFiles(id);
    check(mine);
    files.set(listed);
    load.set('loaded');
    deps.activity?.();
  }

  function dispose(): void {
    generation++;
    stopDownload = null;
    itemId = null;
    files.set([]);
    load.set('loading');
    progress.set(null);
    working.set(false);
    error.set('');
    notice.set('');
    pendingDelete.set(null);
  }

  return {
    files: files.asReadonly(),
    load: load.asReadonly(),
    progress: progress.asReadonly(),
    busy: computed(() => working()),
    error: error.asReadonly(),
    notice: notice.asReadonly(),
    pendingDelete: pendingDelete.asReadonly(),
    dispose,

    async open(id: string): Promise<void> {
      dispose();
      itemId = id;
      await run(async (current, mine) => {
        try {
          await reload(current, mine);
        } catch (failure) {
          if (mine === generation) load.set('error');
          throw failure;
        }
      });
    },

    /** Adds the chosen files one after another; the first refusal stops the rest. */
    async add(chosen: readonly File[]): Promise<void> {
      await run(async (id, mine) => {
        pendingDelete.set(null);
        for (const file of chosen) {
          const invalid = validateVaultFile(file, files().length);
          if (invalid !== null) {
            error.set(invalid);
            return;
          }
          progress.set({ kind: 'upload', name: file.name, done: 0, total: file.size });
          const added = await deps.port.uploadFile(
            id,
            {
              name: file.name,
              type: file.type.slice(0, 127),
              size: file.size,
              slice: async (start, end) => {
                check(mine);
                const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
                check(mine);
                return bytes;
              },
            },
            (done, total) => {
              if (mine !== generation) return;
              progress.set({ kind: 'upload', name: file.name, done, total });
              deps.activity?.();
            },
          );
          check(mine);
          files.update((list) => [...list, added]);
          notice.set('The file was added.');
          deps.activity?.();
        }
      });
    },

    async download(file: SaveSphereVaultFile): Promise<void> {
      await run(async (id, mine) => {
        const sink = await openSink(file.name, file.type);
        if (sink === null) return;
        let cancelled = false;
        // A cancel answers at once; a chunk still on its way is dropped when it arrives.
        const stopped = new Promise<never>((_, reject) => {
          stopDownload = () => {
            cancelled = true;
            reject(new Cancelled());
          };
        });
        const live = (): void => {
          check(mine);
          if (cancelled) throw new Cancelled();
        };
        try {
          check(mine);
          let done = 0;
          progress.set({ kind: 'download', name: file.name, done, total: file.size });
          const transfer = deps.port.downloadFile(id, file, async (chunk) => {
            live();
            await sink.write(chunk);
            live();
            done += chunk.length;
            progress.set({ kind: 'download', name: file.name, done, total: file.size });
            deps.activity?.();
          });
          await Promise.race([transfer, stopped]);
          stopDownload = null;
          live();
          await sink.close();
          notice.set('The file was saved.');
        } catch (failure) {
          await sink.abort().catch(() => undefined);
          if (cancelled && mine === generation) {
            notice.set(VAULT_FILE_SENTENCES.downloadCancelled);
            return;
          }
          throw failure;
        } finally {
          if (mine === generation) stopDownload = null;
        }
      });
    },

    /** Stops the running download: nothing is saved. Does nothing once the whole file has arrived. */
    cancelDownload(): void {
      stopDownload?.();
      stopDownload = null;
    },

    /** Step one of a delete: asks the Hub what would go. Nothing is deleted. */
    async previewDelete(fileId: string): Promise<void> {
      await run(async (id, mine) => {
        pendingDelete.set(null);
        const preview = await deps.port.previewFileDelete(id, fileId);
        check(mine);
        pendingDelete.set({ preview, at: Date.now() });
      });
    },

    cancelDelete(): void {
      pendingDelete.set(null);
    },

    /** Step two, the confirmation boundary: sends a fresh preview's token once, and nothing without one. */
    async confirmDelete(): Promise<void> {
      await run(async (id, mine) => {
        const pending = pendingDelete();
        if (pending === null) return;
        pendingDelete.set(null);
        if (Date.now() - pending.at >= VAULT_FILE_DELETE_TOKEN_TTL_MS) {
          error.set(VAULT_FILE_SENTENCES.deleteExpired);
          return;
        }
        await deps.port.deleteFile(id, pending.preview.fileId, pending.preview.confirmToken);
        check(mine);
        notice.set('The file was deleted.');
        await reload(id, mine);
      });
    },
  };
}

export type VaultFiles = ReturnType<typeof createVaultFiles>;
