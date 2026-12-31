import type { OwnerOp, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import type { DesktopHubResult, DesktopOwnerBridge, DesktopSaveSpherePackageBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { HubAdminError, type HubAdminPort } from './hub-admin.port';

/**
 * The export and import part of the desktop `HubAdminPort` (32-SS6, Milestone 1087, PD-286): the same screens as Hub web, over the desktop owner bridge (`export.*`, `import.*`; the bearer stays on the Device Agent)
 * and the package file bridge (main shows the file dialogs and moves the bytes; the renderer holds a handle, never a path). Each preview and start is one bridge call with the choices the screen made, so the
 * preview and confirm contract is the Hub's own.
 */
export interface DesktopSaveSphereTransferDeps {
  readonly owner: () => DesktopOwnerBridge | undefined;
  readonly files: () => DesktopSaveSpherePackageBridge | undefined;
  /** The owner password prompt; null when cancelled. */
  readonly requestStepUp: (message?: string) => Promise<string | null>;
}

/** A failure whose fixed bridge sentence the screens show as it is. */
export const DESKTOP_OWNER_ERROR = 'desktop-owner';
const KEPT_CODES: readonly string[] = ['step-up-required', 'not-found', 'conflict', 'invalid', 'forbidden'];

export function createDesktopSaveSphereTransfer(deps: DesktopSaveSphereTransferDeps): Partial<HubAdminPort> {
  const toError = (error: { readonly code: string; readonly message: string }): HubAdminError =>
    new HubAdminError(error.code === 'offline' ? 'network' : KEPT_CODES.includes(error.code) ? error.code : DESKTOP_OWNER_ERROR, error.message);

  const unwrap = <T>(result: DesktopHubResult<T>): T => {
    if (!result.ok) throw toError(result.error);
    return result.result;
  };
  const owner = (): DesktopOwnerBridge => {
    const bridge = deps.owner();
    if (bridge === undefined) throw new HubAdminError('unavailable', 'The desktop bridge is not available.');
    return bridge;
  };
  const files = (): DesktopSaveSpherePackageBridge => {
    const bridge = deps.files();
    if (bridge === undefined) throw new HubAdminError('unavailable', 'The desktop bridge is not available.');
    return bridge;
  };

  /** One owner call; a step-up refusal asks for the password once and repeats the same call. */
  async function call<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<Exclude<OwnerOpResult<O>, { refused: string }>> {
    let result = await owner().call(op, params);
    if (!result.ok && result.error.code === 'step-up-required') {
      const password = await deps.requestStepUp();
      if (password !== null) {
        unwrap(await owner().stepUp(password));
        result = await owner().call(op, params);
      }
    }
    const value = unwrap(result) as object;
    if ('refused' in value) {
      const { refused } = value as { refused: string };
      throw new HubAdminError(refused, `The Hub refused that request (${refused})`);
    }
    return value as Exclude<OwnerOpResult<O>, { refused: string }>;
  }

  const stopIfAborted = (signal: AbortSignal | undefined): void => {
    if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
  };

  return {
    previewDudeExport: (body) => call('export.preview', { body: body ?? {} }),
    startDudeExport: (body) => call('export.start', { body }),
    listDudeExports: () => call('export.jobs', {}),
    getDudeExport: (id) => call('export.job', { id }),
    deleteDudeExport: (id) => call('export.delete', { id }),
    previewDudeImport: (uploadId) => call('import.preview', { body: { uploadId } }),
    startDudeImport: (body) => call('import.start', { body }),
    listDudeImports: () => call('import.jobs', {}),
    getDudeImport: (id) => call('import.job', { id }),

    pickImportPackage: async () => unwrap(await files().pickImport()),
    uploadPickedImportPackage: async (handle, options) => {
      for (;;) {
        stopIfAborted(options?.signal);
        const piece = unwrap(await files().uploadImportPiece(handle));
        options?.onProgress?.({ receivedBytes: piece.receivedBytes, totalBytes: piece.totalBytes });
        if (piece.uploadId !== null) return { uploadId: piece.uploadId };
      }
    },
    saveDudeExport: async (id, options) => {
      const picked = unwrap(await files().pickExportDestination(id));
      if (picked === null) return null;
      try {
        for (;;) {
          stopIfAborted(options?.signal);
          const piece = unwrap(await files().saveExportPiece(picked.handle));
          options?.onProgress?.({ receivedBytes: piece.receivedBytes, totalBytes: piece.totalBytes });
          if (piece.done) return { fileName: picked.name };
        }
      } catch (error) {
        await files().release(picked.handle);
        throw error;
      }
    },
  };
}
