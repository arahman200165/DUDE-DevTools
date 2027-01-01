import type { HubClient } from '@dude-devtools/api-client';
import { withWorkDeviceSource } from '@dude-devtools/persistence';
import { createFetchHubTransport } from '../hub/fetch-hub-transport';
import { hubCsrf } from '../hub/hub-csrf';
import { mapPurgeError, mapSaveSphereError } from './savesphere-errors';
import { SaveSphereError, type SaveSpherePort } from './savesphere.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebSaveSphereOptions {
  /** Loads `@dude-devtools/api-client`; lazy so builds that never reach a Hub do not carry it (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
  /** Asks the owner for the password when a purge call needs step-up; resolves null when cancelled. Without it a step-up refusal is reported as is. */
  readonly requestStepUp?: (message?: string) => Promise<string | null>;
  /** The Work device mode of this browser (`__device__:workDevice`, PD-193), read at send time: when true every capture it sends carries the source account `work`. */
  readonly workDevice?: () => boolean;
}

const MAX_STEP_UP_ATTEMPTS = 3;
const isHubCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'HubApiError' && (error as { code?: unknown }).code === code;

/**
 * Hub-web adapter: the shared Hub client over the same-origin fetch transport the Hub admin adapter uses. The owner's cookie session authenticates
 * (`auth` is always undefined) and every write carries the in-memory `X-DUDE-CSRF` token (`hubCsrf`, learned at boot and rotated by step-up), so there is no
 * credential handling here at all. Every failure leaves as a `SaveSphereError`. A failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebSaveSphere(options: HubWebSaveSphereOptions): SaveSpherePort {
  const transport = createFetchHubTransport({ fetch: options.fetch, csrfToken: () => hubCsrf.get() });
  let clientPromise: Promise<HubClient> | undefined;

  const load = (): Promise<HubClient> =>
    (clientPromise ??= options.loadApiClient().then(
      (module) => module.createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 }),
      (error: unknown) => {
        clientPromise = undefined;
        throw error;
      },
    ));

  async function run<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      return await call(await load());
    } catch (error) {
      throw mapSaveSphereError(error);
    }
  }

  /**
   * A purge call that needs step-up (the Hub answers 403 `step-up-required`): asks the owner for the password through the same prompt the Hub settings use,
   * confirms it (re-asking after a wrong one, adopting the rotated CSRF token) and retries the call once. A cancelled prompt leaves with reason `step-up-required`.
   */
  async function purgeCall<T>(step: 'preview' | 'apply', call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      const client = await load();
      try {
        return await call(client);
      } catch (error) {
        if (options.requestStepUp === undefined || !isHubCode(error, 'step-up-required')) throw error;
        let message: string | undefined;
        let confirmed = false;
        for (let attempt = 0; attempt < MAX_STEP_UP_ATTEMPTS && !confirmed; attempt++) {
          const password = await options.requestStepUp(message);
          if (password === null) throw mapPurgeError(error, step);
          try {
            const response = await client.stepUp(undefined, password);
            hubCsrf.set(response.csrfToken ?? undefined);
            confirmed = true;
          } catch (stepUpError) {
            if (!isHubCode(stepUpError, 'forbidden')) throw stepUpError;
            message = (stepUpError as Error).message;
          }
        }
        if (!confirmed) throw new SaveSphereError('rejected', message ?? 'The password is incorrect.', 'step-up-required');
        return await call(client);
      }
    } catch (error) {
      throw mapPurgeError(error, step);
    }
  }

  return {
    kind: 'hub-web',
    available: true,
    capabilities: { history: true, purge: true, markReviewed: true, vault: true, inbox: true, structure: true },
    listItems: (listOptions) => run((c) => c.saveSphereListItems(undefined, listOptions)),
    getItem: (id) => run((c) => c.saveSphereGetItem(undefined, id)),
    readNoteState: (id) =>
      run(async (c) => {
        const response = await c.saveSphereGetDoc(undefined, id);
        const binary = atob(response.state);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
      }),
    createItem: (body) => run((c) => c.saveSphereCreateItem(undefined, body)),
    createCanvas: (body) => run((c) => c.saveSphereCreateCanvas(undefined, body)),
    updateItem: (id, body) => run((c) => c.saveSphereUpdateItem(undefined, id, body)),
    trashItem: (id) => run((c) => c.saveSphereTrashItem(undefined, id)),
    restoreItem: (id) => run((c) => c.saveSphereRestoreItem(undefined, id)),
    resolveReview: (id) => run((c) => c.saveSphereResolveItemReview(undefined, id)),
    listNeedsReview: (page) => run((c) => c.saveSphereListNeedsReview(undefined, page)),
    collectionTree: () => run((c) => c.saveSphereCollectionTree(undefined)),
    listCollections: (listOptions) => run((c) => c.saveSphereListCollections(undefined, listOptions)),
    createCollection: (body) => run((c) => c.saveSphereCreateCollection(undefined, body)),
    updateCollection: (id, body) => run((c) => c.saveSphereUpdateCollection(undefined, id, body)),
    reorderCollections: (body) => run((c) => c.saveSphereReorderCollections(undefined, body)),
    trashCollection: (id) => run((c) => c.saveSphereTrashCollection(undefined, id)),
    restoreCollection: (id) => run((c) => c.saveSphereRestoreCollection(undefined, id)),
    listTags: () => run((c) => c.saveSphereListTags(undefined)),
    renameTag: (id, name) => run((c) => c.saveSphereRenameTag(undefined, id, name)),
    mergeTags: (sourceId, targetId) => run((c) => c.saveSphereMergeTags(undefined, sourceId, targetId)),
    search: (q, searchOptions) => run((c) => c.saveSphereSearch(undefined, q, searchOptions)),
    createLink: (body) => run((c) => c.saveSphereCreateLink(undefined, body)),
    updateLinkLabel: (id, label) => run((c) => c.saveSphereUpdateLink(undefined, id, label)),
    deleteLink: (id) => run(async (c) => void (await c.saveSphereDeleteLink(undefined, id))),
    listLinks: (id) => run((c) => c.saveSphereListItemLinks(undefined, id)),
    listBacklinks: (id, query) => run((c) => c.saveSphereListBacklinks(undefined, id, query)),
    reportLinkedImagesShown: async (count) => void (await run((c) => c.saveSphereNotifyClientEvent(undefined, { event: 'image-links-upgraded', count }))),
    listAttachments: (id, listOptions) => run((c) => c.saveSphereListAttachments(undefined, id, listOptions)),
    uploadFile: (file, uploadOptions) =>
      run(async (c) => {
        const subtle = globalThis.crypto?.subtle;
        if (subtle === undefined) throw new SaveSphereError('rejected', 'Uploading needs a secure (https) connection to your Hub, so this file was not sent.');
        const api = await options.loadApiClient();
        const uploaded = await api.uploadFileResumable(c, api.blobSource(file), {
          name: file.name === '' ? undefined : file.name,
          mime: file.type === '' ? undefined : file.type,
          sha256Hex: api.webCryptoSha256(subtle),
          ...(uploadOptions?.uploadId === undefined ? {} : { uploadId: uploadOptions.uploadId }),
          ...(uploadOptions?.signal === undefined ? {} : { signal: uploadOptions.signal }),
          onSession: (session) => uploadOptions?.onSession?.(session.uploadId),
          onProgress: (progress) => uploadOptions?.onProgress?.({ receivedBytes: progress.receivedBytes, totalBytes: progress.totalBytes }),
        });
        return { uploadId: uploaded.uploadId, sha256: uploaded.sha256, size: uploaded.size };
      }),
    listOpenUploads: () => run(async (c) => (await c.listOpenUploads(undefined)).uploads),
    matchesOpenUpload: (file, session) =>
      run(async () => {
        const subtle = globalThis.crypto?.subtle;
        if (subtle === undefined) throw new SaveSphereError('rejected', 'Uploading needs a secure (https) connection to your Hub, so this file was not sent.');
        const api = await options.loadApiClient();
        return api.matchesOpenUpload(api.blobSource(file), session, api.webCryptoSha256(subtle));
      }),
    abortUpload: (uploadId) => run(async (c) => void (await c.abortUpload(undefined, uploadId))),
    addAttachment: (itemId, body) => run((c) => c.saveSphereAddAttachment(undefined, itemId, body)),
    trashAttachment: (itemId, attachmentId) => run((c) => c.saveSphereTrashAttachment(undefined, itemId, attachmentId)),
    restoreAttachment: (itemId, attachmentId) => run((c) => c.saveSphereRestoreAttachment(undefined, itemId, attachmentId)),
    ensureAnnotationLayer: (itemId, attachmentId) => run((c) => c.saveSphereEnsureAnnotationLayer(undefined, itemId, attachmentId)),
    exportAnnotatedPdf: (itemId, attachmentId, exportOptions) => run((c) => c.saveSphereExportAnnotatedPdf(undefined, itemId, attachmentId, exportOptions)),
    getPdfExport: (itemId, attachmentId, jobId) => run((c) => c.saveSphereGetPdfExport(undefined, itemId, attachmentId, jobId)),
    history: (itemId, page) => run((c) => c.saveSphereListHistory(undefined, itemId, page)),
    compareVersions: (itemId, from, to) => run((c) => c.saveSphereCompareVersions(undefined, itemId, from, to)),
    nameVersion: (itemId, label) => run((c) => c.saveSphereNameVersion(undefined, itemId, { label })),
    restoreVersion: (itemId, versionId) => run((c) => c.saveSphereRestoreVersion(undefined, itemId, versionId)),
    getHistorySettings: () => run((c) => c.saveSphereGetHistorySettings(undefined)),
    setHistorySettings: (body) => run((c) => c.saveSphereUpdateHistorySettings(undefined, body)),
    trashSummary: () => run((c) => c.saveSphereTrashSummary(undefined)),
    previewPurge: (itemIds) => purgeCall('preview', (c) => c.saveSpherePurgePreview(undefined, itemIds === undefined ? undefined : { itemIds: [...itemIds] })),
    inboxList: (listOptions) => run((c) => c.saveSphereInboxList(undefined, listOptions)),
    inboxCount: () => run((c) => c.saveSphereInboxCount(undefined)),
    inboxTriage: (body) => run((c) => c.saveSphereInboxTriage(undefined, body)),
    inboxSnooze: (body) => run((c) => c.saveSphereInboxSnooze(undefined, body)),
    getBookmark: (itemId) => run((c) => c.saveSphereGetBookmark(undefined, itemId)),
    refetchBookmark: (itemId) => run((c) => c.saveSphereRefetchBookmark(undefined, itemId)),
    archiveBookmark: (itemId) => run((c) => c.saveSphereArchiveBookmark(undefined, itemId)),
    capture: (envelope) => run((c) => {
      const source = withWorkDeviceSource(options.workDevice?.() === true, envelope.source);
      return c.saveSphereCapture(undefined, source === undefined || source === envelope.source ? envelope : { ...envelope, source });
    }),
    purge: ({ itemIds, confirmToken }) =>
      purgeCall('apply', (c) => c.saveSpherePurge(undefined, { ...(itemIds === undefined ? {} : { itemIds: [...itemIds] }), confirmToken })),
  };
}
