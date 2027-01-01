import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { uploadFileResumable } from '@dude-devtools/api-client';
import type { HubClient, UploadSource } from '@dude-devtools/api-client';
import { OWNER_UPLOAD_PIECE_BYTES } from '@dude-devtools/contracts';
import { SAVESPHERE_IMPORT_KIND_PATTERN } from '@dude-devtools/contracts/hub';
import type { SaveSphereImportRun } from '@dude-devtools/contracts/hub';

/**
 * Folder import, the Agent half (32-SS3, Milestone 913; PD-197): the main process zipped a folder it was allowed to read into a temporary `.zip`; this uploads that ONE file through the resumable upload
 * with the owner bearer and stages an import run for it. The file is only READ. The caller (`hub.owner.stageImportFile`) is main-only: the renderer has no channel to it and never names the path. Nothing
 * about the archive is logged, and a failure keeps a closed code (`invalid-params`, `file-unreadable`) so no path or name travels in an error.
 */
export const STAGE_IMPORT_MAX_BYTES = 8 * 1024 ** 3;

export class StageImportError extends Error {
  constructor(readonly code: 'invalid-params' | 'file-unreadable', message: string) { super(message); this.name = 'StageImportError'; }
}

export interface StageImportParams { readonly path: string; readonly fileName: string; readonly sourceKind: string }

export function checkStageParams(params: StageImportParams): void {
  if (!isAbsolute(params.path) || !params.path.toLowerCase().endsWith('.zip')) throw new StageImportError('invalid-params', 'The archive must be an absolute path to a .zip file.');
  if (!new RegExp(SAVESPHERE_IMPORT_KIND_PATTERN).test(params.sourceKind)) throw new StageImportError('invalid-params', 'The source kind is not valid.');
  if (params.fileName.length < 1 || params.fileName.length > 255) throw new StageImportError('invalid-params', 'The file name must be 1 to 255 characters.');
}

const sha256Hex = async (bytes: Uint8Array): Promise<string> => createHash('sha256').update(bytes).digest('hex');

/** Uploads the file and stages the run. `api` and `token` come from the owner session (`withOwner`). */
export async function stageImportFile(api: HubClient, token: string, params: StageImportParams): Promise<SaveSphereImportRun> {
  checkStageParams(params);
  const file = await openArchive(params.path);
  try {
    const uploaded = await uploadFileResumable(api, file.source, { auth: token, name: basename(params.path), mime: 'application/zip', sha256Hex });
    return await api.saveSphereImportStage(token, { uploadId: uploaded.uploadId, sourceKind: params.sourceKind, fileName: params.fileName });
  } finally {
    await file.close();
  }
}

/** A read-only upload source over one file. */
async function openArchive(path: string): Promise<{ source: UploadSource; close: () => Promise<void> }> {
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size <= 0 || info.size > STAGE_IMPORT_MAX_BYTES) throw new StageImportError('file-unreadable', 'The archive is missing, empty or too large.');
    size = info.size;
  } catch (error) {
    throw error instanceof StageImportError ? error : new StageImportError('file-unreadable', 'The archive could not be read.');
  }
  const handle = await open(path, 'r').catch(() => { throw new StageImportError('file-unreadable', 'The archive could not be read.'); });
  const source: UploadSource = {
    size,
    async read(offset, length) {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new StageImportError('file-unreadable', 'The archive is shorter than expected.');
      return buffer;
    },
  };
  return { source, close: () => handle.close().catch(() => undefined) };
}

export interface PackagePieceResult { uploadId: string; receivedBytes: number; totalBytes: number; done: boolean }

/**
 * One step of uploading a DUDE-DevTools package (32-SS6, Milestone 1087): the ordinary resumable upload, stopped after about `budget` bytes so no single call is long. The caller repeats it with the
 * returned `uploadId` until `done`; the last step completes the upload. Desktop main names the file; the renderer never does.
 */
export async function uploadPackagePiece(api: HubClient, token: string, path: string, uploadId: string | null, budget = OWNER_UPLOAD_PIECE_BYTES): Promise<PackagePieceResult> {
  if (!isAbsolute(path) || !/\.(tgz|gz)$/i.test(path)) throw new StageImportError('invalid-params', 'The package must be an absolute path to a .gz or .tgz file.');
  const { sha256: _sha256, ...piece } = await uploadFilePiece(api, token, path, 'application/gzip', uploadId, budget);
  return piece;
}

/** The same step for any one file (a note's attachment, Milestone 1100): the last piece also answers the file's SHA-256. */
export async function uploadFilePiece(api: HubClient, token: string, path: string, mime: string, uploadId: string | null, budget = OWNER_UPLOAD_PIECE_BYTES): Promise<PackagePieceResult & { sha256: string | null }> {
  if (!isAbsolute(path)) throw new StageImportError('invalid-params', 'The file must be named by an absolute path.');
  const file = await openArchive(path);
  const stop = new AbortController();
  let session = uploadId ?? '';
  let first: number | null = null;
  let received = 0;
  try {
    const uploaded = await uploadFileResumable(api, file.source, {
      auth: token, name: basename(path), mime, sha256Hex, signal: stop.signal,
      ...(uploadId === null ? {} : { uploadId }),
      onSession: (s) => { session = s.uploadId; },
      onProgress: (p) => {
        first ??= p.receivedBytes;
        received = p.receivedBytes;
        if (p.receivedBytes - first >= budget && p.receivedBytes < p.totalBytes) stop.abort();
      },
    });
    return { uploadId: uploaded.uploadId, receivedBytes: file.source.size, totalBytes: file.source.size, done: true, sha256: uploaded.sha256 };
  } catch (error) {
    if (!stop.signal.aborted) throw error;
    return { uploadId: session, receivedBytes: received, totalBytes: file.source.size, done: false, sha256: null };
  } finally {
    await file.close();
  }
}
