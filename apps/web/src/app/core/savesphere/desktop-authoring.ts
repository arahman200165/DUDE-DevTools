import type { OwnerOp, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import type { DesktopHubResult, DesktopOwnerBridge, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereItem, SaveSphereItemCreateRequest } from '@dude-devtools/contracts/hub';
import { SaveSphereError, type SaveSpherePort } from './savesphere.port';
import { NEEDS_HUB_MESSAGE, localToCollection, localToItem, localToLink, mapReplicaError } from './savesphere-replica-map';

/**
 * Notebook, link, attachment and tag authoring and "mark reviewed" on a desktop (32-SS6, Milestone 1100, PD-289), loaded on the first write. Notebooks, links and the review flag are replica operations that work
 * offline and queue for the Hub; adding a file goes to the Hub with this device's token; tag rename and merge, sibling order and removing a file need the signed-in owner (the owner bridge). The screens and
 * their confirmations are the Hub web ones.
 */
export interface DesktopAuthoringDeps {
  readonly bridge: () => DesktopSaveSphereBridge | undefined;
  readonly owner: () => DesktopOwnerBridge | undefined;
}

export type DesktopAuthoring = Pick<SaveSpherePort,
  'createCollection' | 'updateCollection' | 'trashCollection' | 'restoreCollection' | 'reorderCollections' | 'renameTag' | 'mergeTags' | 'createLink' | 'updateLinkLabel' | 'deleteLink' | 'resolveReview'
  | 'uploadFile' | 'addAttachment' | 'trashAttachment' | 'restoreAttachment'> & {
  /** An item of a kind the replica cannot create (journal, flashcard, person, event), made on the Hub by the signed-in owner (Milestone 1102). */
  createHubItem(body: SaveSphereItemCreateRequest): Promise<SaveSphereItem>;
};

const needsHub = (): SaveSphereError => new SaveSphereError('unavailable', NEEDS_HUB_MESSAGE, 'needs-hub');

export const UNSYNCED_TAG_MESSAGE = 'That tag has not reached your Hub yet. Sync, then try again.';

export function createDesktopAuthoring(deps: DesktopAuthoringDeps): DesktopAuthoring {
  /** One replica (or upload) call; an absent method means an older preload. A refusal of the owner's own input keeps its sentence. */
  async function run<P, T>(pick: (b: DesktopSaveSphereBridge) => ((params: P) => Promise<DesktopHubResult<T>>) | undefined, params: P): Promise<T> {
    const bridge = deps.bridge();
    const method = bridge === undefined ? undefined : pick(bridge);
    if (method === undefined) throw needsHub();
    let result: DesktopHubResult<T>;
    try {
      result = await method(params);
    } catch {
      throw mapReplicaError(undefined);
    }
    if (result.ok) return result.result;
    const { code, message } = result.error;
    if (code === 'invalid' || code === 'limit') throw new SaveSphereError('rejected', message, code);
    throw mapReplicaError(result.error);
  }

  /** One owner call, then a sync so this device's copy shows the change before the page reads it again. */
  async function owner<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<OwnerOpResult<O>> {
    const bridge = deps.owner();
    if (bridge === undefined) throw needsHub();
    const result = await bridge.call(op, params);
    if (!result.ok) {
      const { code, message } = result.error;
      const kind = code === 'offline' ? 'unreachable' : code === 'signed-out' || code === 'session-expired' ? 'unauthorized' : code === 'not-found' ? 'not-found' : code === 'conflict' ? 'conflict' : 'rejected';
      throw new SaveSphereError(kind, message, code);
    }
    await synced();
    return result.result;
  }

  async function synced(): Promise<void> {
    await deps.bridge()?.syncNow().catch(() => undefined);
  }

  const hubTag = (id: string): string => {
    if (id.startsWith('local:')) throw new SaveSphereError('rejected', UNSYNCED_TAG_MESSAGE, 'unsynced');
    return id;
  };

  const collection = async (call: Promise<Parameters<typeof localToCollection>[0]>) => localToCollection(await call);

  return {
    createCollection: (body) => collection(run((b) => b.createCollection, { name: body.name, parentId: body.parentId ?? null })),
    updateCollection: (id, body) => collection(run((b) => b.updateCollection, { id, ...(body.name === undefined ? {} : { name: body.name }), ...(body.parentId === undefined ? {} : { parentId: body.parentId }) })),
    trashCollection: (id) => collection(run((b) => b.setCollectionTrashed, { id, trashed: true })),
    restoreCollection: (id) => collection(run((b) => b.setCollectionTrashed, { id, trashed: false })),
    createHubItem: async (body) => owner('items.create', {
      body: { type: body.type as OwnerOpParams<'items.create'>['body']['type'], ...(body.collectionIds === undefined ? {} : { collectionIds: body.collectionIds }) },
    }),
    reorderCollections: (body) => owner('collections.reorder', { body }),
    renameTag: async (id, name) => owner('tags.rename', { id: hubTag(id), body: { name } }),
    mergeTags: async (sourceId, targetId) => owner('tags.merge', { id: hubTag(sourceId), body: { targetId: hubTag(targetId) }, confirm: true }),
    createLink: async (body) => localToLink(await run((b) => b.createLink, {
      fromItemId: body.fromItemId, toItemId: body.toItemId ?? '', kind: body.kind === 'source' ? 'source' : 'related', label: body.label ?? null,
    })),
    updateLinkLabel: async (linkId, label) => localToLink(await run((b) => b.updateLink, { linkId, label })),
    deleteLink: async (linkId) => { await run((b) => b.removeLink, { linkId }); },
    resolveReview: async (itemId) => localToItem(await run((b) => b.resolveReview, { itemId })),

    async uploadFile(file, options) {
      let uploadId = options?.uploadId;
      for (;;) {
        options?.signal?.throwIfAborted();
        const piece = await run((b) => (b.uploadAttachmentPiece === undefined ? undefined : (p: { uploadId: string | undefined }) => b.uploadAttachmentPiece!(file, p.uploadId)), { uploadId });
        uploadId = piece.uploadId;
        options?.onSession?.(piece.uploadId);
        options?.onProgress?.({ receivedBytes: piece.receivedBytes, totalBytes: piece.totalBytes });
        if (piece.done) return { uploadId: piece.uploadId, sha256: piece.sha256 ?? '', size: piece.totalBytes };
      }
    },
    addAttachment: (itemId, body) => run((b) => b.addAttachment, { itemId, uploadId: body.uploadId }),
    trashAttachment: (id, attachmentId) => owner('attachments.trash', { id, attachmentId }),
    restoreAttachment: (id, attachmentId) => owner('attachments.restore', { id, attachmentId }),
  };
}
