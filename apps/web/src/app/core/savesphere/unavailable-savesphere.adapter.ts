import { SaveSphereError, type SaveSphereHostKind, type SaveSpherePort } from './savesphere.port';

/**
 * Pages, standalone web and (until its adapter lands) a desktop: the destination is absent, and anything that still calls the port is told so with kind
 * `unavailable`. Never reaches a network.
 */
export function createUnavailableSaveSphere(kind: Exclude<SaveSphereHostKind, 'hub-web'> = 'unavailable', reason = 'SaveSphere is not available in this app. Open DUDE-DevTools from your Hub to use it.'): SaveSpherePort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', reason));
  return {
    kind,
    available: false,
    capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false },
    listItems: reject, getItem: reject, createItem: reject, updateItem: reject, trashItem: reject, restoreItem: reject, resolveReview: reject,
    listNeedsReview: reject, collectionTree: reject, listTags: reject, listLinks: reject, listBacklinks: reject, listAttachments: reject,
    listCollections: reject, createCollection: reject, updateCollection: reject, reorderCollections: reject, trashCollection: reject, restoreCollection: reject,
    renameTag: reject, mergeTags: reject, search: reject, createLink: reject, updateLinkLabel: reject, deleteLink: reject,
    uploadFile: reject, abortUpload: reject, addAttachment: reject, trashAttachment: reject, restoreAttachment: reject,
    history: reject, compareVersions: reject, restoreVersion: reject, nameVersion: reject, getHistorySettings: reject, setHistorySettings: reject,
    trashSummary: reject, previewPurge: reject, purge: reject,
    inboxList: reject, inboxCount: reject, inboxTriage: reject, inboxSnooze: reject, getBookmark: reject, refetchBookmark: reject, archiveBookmark: reject, capture: reject,
  };
}
