import { dialog, ipcMain, BrowserWindow } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { OWNER_FAILURE_MESSAGES, ownerFailureOfRpcCode } from '@dude-devtools/contracts';
import type { DesktopHubResult, DesktopSaveSpherePackageBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from '../device-store/agent-host';
import type { DeviceStoreHost } from '../device-store/agent-host';
import { getDeviceStoreHost } from '../device-store/store-client';
import { isTrustedSender } from '../ipc-sender';

/**
 * `window.dude.saveSpherePackage` (32-SS6, Milestone 1087, PD-286): the files of the desktop export and import screen. The renderer asks main to show a file dialog and gets back an opaque handle and a
 * file name, never a path; it then moves the file one piece at a time (the Device Agent holds the owner bearer). A download is written to a uniquely named `.partial` beside the chosen name, checked against the
 * package's SHA-256 and only then renamed; any failure removes it. The preview and confirmation of the export and import themselves go through the owner bridge (`export.*`, `import.*`).
 */
export const PACKAGE_CHANNELS = {
  pickImport: 'dude:saveSpherePackage:pickImport',
  uploadImportPiece: 'dude:saveSpherePackage:uploadImportPiece',
  pickExportDestination: 'dude:saveSpherePackage:pickExportDestination',
  saveExportPiece: 'dude:saveSpherePackage:saveExportPiece',
  release: 'dude:saveSpherePackage:release',
} as const;

type Picked =
  | { readonly kind: 'import'; readonly path: string; uploadId: string | null; busy: boolean }
  | { readonly kind: 'export'; readonly path: string; readonly jobId: string; readonly sha256: string | null; readonly partial: string; offset: number; busy: boolean };

/** At most this many picked files are remembered; the oldest is forgotten. */
const MAX_PICKED = 8;
const PIECE_TIMEOUT_MS = 90_000;
const FILE_ERROR = 'The file could not be read or written.';

class PackageError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface PackageDialogs {
  open(): Promise<string | null>;
  save(defaultName: string): Promise<string | null>;
}

const windowDialogs: PackageDialogs = {
  async open() {
    const options: Electron.OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'DUDE-DevTools package', extensions: ['gz', 'tgz'] }] };
    const window = BrowserWindow.getFocusedWindow();
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  },
  async save(defaultName) {
    const options: Electron.SaveDialogOptions = { defaultPath: defaultName, filters: [{ name: 'DUDE-DevTools package', extensions: ['gz'] }], properties: ['showOverwriteConfirmation'] };
    const window = BrowserWindow.getFocusedWindow();
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  },
};

const sha256Of = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

export function createPackageFiles(host: () => DeviceStoreHost | null = getDeviceStoreHost, dialogs: PackageDialogs = windowDialogs): DesktopSaveSpherePackageBridge {
  const picked = new Map<string, Picked>();
  const agent = (): DeviceStoreHost => {
    const h = host();
    if (h === null) throw new PackageError('unavailable', OWNER_FAILURE_MESSAGES.unavailable);
    return h;
  };
  const discard = (partial: string): Promise<void> => rm(partial, { force: true }).catch(() => undefined);
  const remember = (entry: Picked): string => {
    const handle = randomBytes(16).toString('hex');
    picked.set(handle, entry);
    while (picked.size > MAX_PICKED) {
      const [oldest, forgotten] = picked.entries().next().value as [string, Picked];
      picked.delete(oldest);
      if (forgotten.kind === 'export') void discard(forgotten.partial);
    }
    return handle;
  };
  const failure = (error: unknown): DesktopHubResult<never> => {
    if (error instanceof PackageError) return { ok: false, error: { code: error.code, message: error.message } };
    if (error instanceof DeviceStoreError) {
      const code = ownerFailureOfRpcCode(error.code) ?? 'unavailable';
      return { ok: false, error: { code, message: OWNER_FAILURE_MESSAGES[code] } };
    }
    return { ok: false, error: { code: 'file-error', message: FILE_ERROR } };
  };
  const wrap = async <T>(work: () => Promise<T>): Promise<DesktopHubResult<T>> => {
    try {
      return { ok: true, result: await work() };
    } catch (error) {
      return failure(error);
    }
  };
  /** One piece at a time per file. */
  const withPicked = <K extends Picked['kind'], T>(handle: unknown, kind: K, work: (entry: Extract<Picked, { kind: K }>, handle: string) => Promise<T>): Promise<DesktopHubResult<T>> =>
    wrap(async () => {
      const entry = typeof handle === 'string' ? picked.get(handle) : undefined;
      if (entry === undefined || entry.kind !== kind) throw new PackageError('not-found', 'Choose the file again.');
      if (entry.busy) throw new PackageError('conflict', OWNER_FAILURE_MESSAGES.conflict);
      entry.busy = true;
      try {
        return await work(entry as Extract<Picked, { kind: K }>, handle as string);
      } finally {
        entry.busy = false;
      }
    });

  return {
    pickImport: () => wrap(async () => {
      const path = await dialogs.open();
      if (path === null) return null;
      if (!isAbsolute(path) || !/\.(tgz|gz)$/i.test(path)) throw new PackageError('file-error', 'Choose a .gz or .tgz package.');
      const info = await stat(path);
      if (!info.isFile() || info.size <= 0) throw new PackageError('file-error', 'That file is empty.');
      return { handle: remember({ kind: 'import', path, uploadId: null, busy: false }), name: basename(path), size: info.size };
    }),
    uploadImportPiece: (handle) => withPicked(handle, 'import', async (entry) => {
      const piece = await agent().call('hub.owner.importUploadPiece', { path: entry.path, uploadId: entry.uploadId }, { timeoutMs: PIECE_TIMEOUT_MS });
      entry.uploadId = piece.uploadId;
      return { receivedBytes: piece.receivedBytes, totalBytes: piece.totalBytes, uploadId: piece.done ? piece.uploadId : null };
    }),
    pickExportDestination: (jobId) => wrap(async () => {
      if (typeof jobId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) throw new PackageError('bad-request', 'Invalid request.');
      const job = (await agent().call('hub.owner.call', { op: 'export.job', params: { id: jobId } })) as { status: string; sha256: string | null; fileName: string | null; createdAt: string };
      if (job.status !== 'complete') throw new PackageError('not-found', 'That package is not ready.');
      const path = await dialogs.save(basename(job.fileName ?? `dude-savesphere-export-${job.createdAt.slice(0, 10)}.tar.gz`));
      if (path === null) return null;
      if (!isAbsolute(path)) throw new PackageError('file-error', FILE_ERROR);
      const partial = join(dirname(path), `.dude-package-${randomBytes(8).toString('hex')}.partial`);
      return { handle: remember({ kind: 'export', path, jobId, sha256: job.sha256, partial, offset: 0, busy: false }), name: basename(path) };
    }),
    saveExportPiece: (handle) => withPicked(handle, 'export', async (entry, id) => {
      try {
        const piece = await agent().call('hub.owner.exportPiece', { id: entry.jobId, offset: entry.offset }, { timeoutMs: PIECE_TIMEOUT_MS });
        if (piece.bytes.length === 0 && entry.offset < piece.size) throw new PackageError('file-error', 'The download stopped early.');
        // 'wx' first: never onto a file that is already there.
        const file = await open(entry.partial, entry.offset === 0 ? 'wx' : 'r+');
        try {
          await file.write(piece.bytes, 0, piece.bytes.length, entry.offset);
        } finally {
          await file.close();
        }
        entry.offset += piece.bytes.length;
        const done = entry.offset >= piece.size;
        if (done) {
          if (entry.sha256 !== null && (await sha256Of(entry.partial)) !== entry.sha256) {
            throw new PackageError('file-error', 'The downloaded file did not match the package. It was deleted; save it again.');
          }
          await rename(entry.partial, entry.path);
          picked.delete(id);
        }
        return { receivedBytes: entry.offset, totalBytes: piece.size, done };
      } catch (error) {
        picked.delete(id);
        await discard(entry.partial);
        throw error;
      }
    }),
    release: (handle) => wrap(async () => {
      const entry = typeof handle === 'string' ? picked.get(handle) : undefined;
      if (entry === undefined) return null;
      picked.delete(handle);
      if (entry.kind === 'export') await discard(entry.partial);
      return null;
    }),
  };
}

const FORBIDDEN: DesktopHubResult<never> = { ok: false, error: { code: 'forbidden', message: 'forbidden' } };

export function registerPackageHandlers(files: DesktopSaveSpherePackageBridge = createPackageFiles()): void {
  const handle = (channel: string, arity: 0 | 1, run: (arg: string) => Promise<DesktopHubResult<unknown>>): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]): Promise<DesktopHubResult<unknown>> => {
      if (!isTrustedSender(event)) return Promise.resolve(FORBIDDEN);
      if (args.length !== arity || (arity === 1 && typeof args[0] !== 'string')) return Promise.resolve({ ok: false, error: { code: 'bad-request', message: 'Invalid request.' } });
      return run(args[0] as string);
    });
  };
  handle(PACKAGE_CHANNELS.pickImport, 0, () => files.pickImport());
  handle(PACKAGE_CHANNELS.uploadImportPiece, 1, (h) => files.uploadImportPiece(h));
  handle(PACKAGE_CHANNELS.pickExportDestination, 1, (id) => files.pickExportDestination(id));
  handle(PACKAGE_CHANNELS.saveExportPiece, 1, (h) => files.saveExportPiece(h));
  handle(PACKAGE_CHANNELS.release, 1, (h) => files.release(h));
}
