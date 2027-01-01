import { isAbsolute } from 'node:path';
import { ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';
import type { DesktopHubResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import { getDeviceStoreHost } from './store-client';

/**
 * Adding a file to a note from the desktop (32-SS6, Milestone 1100): `dude:savesphere:attach:piece` takes `{ path, mime, uploadId? }` and has the Device Agent upload about 16 MiB of that file with this
 * device's token. The path is the one the preload resolved from a real `File` (`webUtils.getPathForFile`, as desktop capture does); the renderer never names one. Main accepts only this window's own
 * `webContents` and a closed, bounded shape. Nothing about the file is logged, and failures are the Agent's closed codes.
 */
export const ATTACH_PIECE_CHANNEL = 'dude:savesphere:attach:piece';
/** One piece of about 16 MiB, with the whole file hashed first. */
const ATTACH_PIECE_TIMEOUT_MS = 10 * 60_000;
const MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,100}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,100}$/i;

const fail = (code: string, message: string): DesktopHubResult<never> => ({ ok: false, error: { code, message } });

/** Anything but `{ path, mime, uploadId? }` is refused. A browser reports no type for an unknown file. */
function parseAttachPiece(value: unknown): { path: string; mime: string; uploadId: string | null } | null {
  if (typeof value !== 'object' || value === null || Object.keys(value).some((key) => key !== 'path' && key !== 'mime' && key !== 'uploadId')) return null;
  const { path: filePath, mime, uploadId } = value as Record<string, unknown>;
  if (typeof filePath !== 'string' || filePath.length > 4096 || !isAbsolute(filePath) || typeof mime !== 'string') return null;
  if (uploadId !== undefined && (typeof uploadId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(uploadId))) return null;
  return { path: filePath, mime: MEDIA_TYPE_RE.test(mime) ? mime : 'application/octet-stream', uploadId: uploadId ?? null };
}

export function registerSaveSphereAttachHandlers(window: BrowserWindow, host: () => DeviceStoreHost | null = getDeviceStoreHost): void {
  ipcMain.handle(ATTACH_PIECE_CHANNEL, async (event, ...args: unknown[]): Promise<DesktopHubResult<unknown>> => {
    if (event.sender !== window.webContents) return fail('forbidden', 'forbidden');
    const params = args.length === 1 ? parseAttachPiece(args[0]) : null;
    if (params === null) return fail('bad-request', 'Invalid request.');
    const h = host();
    if (!h) return fail('unavailable', 'The device agent is not running.');
    try {
      return { ok: true, result: await h.call('savesphere.attach.piece', params, { timeoutMs: ATTACH_PIECE_TIMEOUT_MS }) };
    } catch (error) {
      if (error instanceof DeviceStoreError) return fail(error.code, error.message);
      return fail('internal', 'The SaveSphere request failed.');
    }
  });
}
