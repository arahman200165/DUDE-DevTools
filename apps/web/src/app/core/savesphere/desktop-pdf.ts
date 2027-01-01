import type { OwnerOp, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import type { DesktopOwnerBridge, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { SaveSphereError, type SaveSpherePort } from './savesphere.port';
import { NEEDS_HUB_MESSAGE } from './savesphere-replica-map';

/**
 * PDF annotation and "Export annotated copy" on a desktop (32-SS6, Milestone 1104, PD-289), loaded when a PDF is opened. The layer is a replica document, so annotations are made offline and sync like a note;
 * the Agent registers a layer this device does not hold with the device token. The annotated copy is built by the Hub, for the signed-in owner (the owner bridge), and reaches this device by sync.
 */
export interface DesktopPdfDeps {
  readonly bridge: () => DesktopSaveSphereBridge | undefined;
  readonly owner: () => DesktopOwnerBridge | undefined;
}

export type DesktopPdf = Required<Pick<SaveSpherePort, 'ensureAnnotationLayer' | 'exportAnnotatedPdf' | 'getPdfExport'>>;

export const UNSENT_ANNOTATIONS_MESSAGE = 'Your latest changes to this item have not reached the Hub yet. Sync, then export again.';

const needsHub = (): SaveSphereError => new SaveSphereError('unavailable', NEEDS_HUB_MESSAGE, 'needs-hub');

export function createDesktopPdf(deps: DesktopPdfDeps): DesktopPdf {
  async function owner<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<OwnerOpResult<O>> {
    const bridge = deps.owner();
    if (bridge === undefined) throw needsHub();
    const result = await bridge.call(op, params);
    if (result.ok) return result.result;
    const { code, message } = result.error;
    const kind = code === 'offline' ? 'unreachable' : code === 'signed-out' || code === 'session-expired' ? 'unauthorized' : code === 'not-found' ? 'not-found' : 'rejected';
    throw new SaveSphereError(kind, message, code);
  }

  /** The Hub builds the copy from its own layer, so what was drawn here must be there first. */
  async function sendChanges(itemId: string): Promise<void> {
    const bridge = deps.bridge();
    if (bridge === undefined) throw needsHub();
    await bridge.syncNow().catch(() => undefined);
    const states = await bridge.getSaveStates({ itemIds: [itemId] }).catch(() => null);
    if (states === null || !states.ok || states.result.some((s) => s.outstanding > 0)) throw new SaveSphereError('unavailable', UNSENT_ANNOTATIONS_MESSAGE, 'unsynced');
  }

  /** A finished copy is a new item: fetch it so its link opens. */
  async function received<T extends { state: string }>(status: T): Promise<T> {
    if (status.state === 'done') await deps.bridge()?.syncNow().catch(() => undefined);
    return status;
  }

  return {
    async ensureAnnotationLayer(itemId, attachmentId) {
      const bridge = deps.bridge();
      if (bridge?.ensureAnnotationLayer === undefined) throw needsHub();
      const result = await bridge.ensureAnnotationLayer({ itemId, attachmentId });
      // 'unreachable' keeps the sentence: the annotation bar shows it instead of the tools.
      if (!result.ok) throw new SaveSphereError('unreachable', result.error.message, result.error.code);
      return result.result;
    },
    async exportAnnotatedPdf(itemId, attachmentId, options) {
      await sendChanges(itemId);
      return received(await owner('pdfExport.start', { itemId, attachmentId, flatten: options?.flatten === true }));
    },
    async getPdfExport(itemId, attachmentId, jobId) {
      return received(await owner('pdfExport.get', { id: itemId, attachmentId, jobId }));
    },
  };
}
