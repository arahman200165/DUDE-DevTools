import { signal, type Signal } from '@angular/core';
import type { DesktopHubBridge, DesktopHubResult, DesktopOwnerBridge, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereLocalStatus } from '@dude-devtools/contracts';
import { ATTACHMENT_OPEN_MAX_BYTES } from './savesphere-attachments';
import type { DesktopAuthoring } from './desktop-authoring';
import type { DesktopPdf } from './desktop-pdf';
import type { DesktopInbox } from './desktop-inbox';
import { hasPurgeBridge } from './desktop-purge-bridge';
import type { DesktopPurge } from './desktop-purge';
import {
  SaveSphereError, type SaveSphereAttachmentFile, type SaveSphereCapabilities, type SaveSphereFailedOp, type SaveSphereReplicaEvent, type SaveSphereReplicaFacet, type SaveSpherePort,
} from './savesphere.port';
import {
  ATTACHMENT_TOO_LARGE_MESSAGE, NEEDS_HUB_MESSAGE, buildCollectionTree, saveStatusFromReplica, filterTrashed, localToAttachment, localToBacklink, localToCollection, localToHit, localToItem, localToLink, localToTag, mapReplicaError, pageOf,
  toLocalFilter, toLocalSearchOptions,
} from './savesphere-replica-map';

/** The desktop port plus what the replica screens (Milestone 878 chunk B2) read: the live replica status. Never part of the shared port. */
export interface DesktopSaveSpherePort extends SaveSpherePort {
  /** The replica's last known status (null until the first answer); updated by the Agent's pushed `statusChanged` events. */
  readonly replicaStatus: Signal<SaveSphereLocalStatus | null>;
  /** Reads the status again now. */
  refreshStatus(): Promise<void>;
  readonly replica: SaveSphereReplicaFacet;
}

export interface DesktopSaveSphereOptions {
  /** Looked up per call: the bridge may appear after preload, and an absent one makes the destination unavailable. */
  readonly bridge: () => DesktopSaveSphereBridge | undefined;
  /**
   * The preload's Hub bridge (32-SS5, Milestone 1044, PD-261): the desktop purge goes through the Device Agent's OWNER session (`window.dude.hub.saveSphere*`), never a
   * credential in the renderer. Absent or without the three purge methods, the purge stays "needs the Hub".
   */
  readonly hubBridge?: () => DesktopHubBridge | undefined;
  /** The owner bridge (Milestone 1100): tag rename and merge, notebook order and removing a file need the signed-in owner. */
  readonly owner?: () => DesktopOwnerBridge | undefined;
  /** Loads the Yjs applier lazily (never a static import: Yjs stays out of the eager chunk). Tests pass a stub. */
  readonly loadApplier?: () => Promise<{ refreshStaleDerived(io: DesktopSaveSphereBridge): Promise<number> }>;
}

const ATTACHMENT_SLICE_BYTES = 4 * 1024 * 1024;

function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const NO_CAPABILITIES: SaveSphereCapabilities = { history: false, purge: false, markReviewed: false, vault: false, inbox: false };
const STRUCTURE_CAPABILITIES: SaveSphereCapabilities = { ...NO_CAPABILITIES, structure: true };
const STRUCTURE_AND_INBOX_CAPABILITIES: SaveSphereCapabilities = { ...STRUCTURE_CAPABILITIES, inboxLocal: true };

/**
 * Whether the destination exists on this desktop: the device is enrolled and the SaveSphere sync category is on (`categoryEnabled`, which the Agent only reports
 * for an enrolled device), the owner confirmed the replica and its budget, and the local copy opened. A replica that is only `blocked` (for example a revoked
 * device) or `offline` is still readable, so it stays available.
 */
export function replicaIsAvailable(status: SaveSphereLocalStatus | null): boolean {
  return status !== null && status.categoryEnabled && status.enabled && status.confirmed && status.phase !== 'unavailable';
}

/**
 * The desktop adapter (Milestone 878, PD-169): the port answered from the Agent-owned replica over `window.dude.savesphere`, so reading, searching, editing a
 * note's metadata, creating a note and trash and restore all work with no Hub. Notebooks, links and "mark reviewed" are written to the replica too, and adding a file,
 * tag rename and merge, notebook order and removing a file go to the Hub (`desktop-authoring`, Milestone 1100). History and creating a File item reject `unavailable`
 * with a "needs the Hub" sentence (PD-170), and `capabilities` says what the screens may offer. `available` reads a signal fed by the replica status, so a template or computed that
 * reads it follows enabling and disabling; `ready` resolves once the first status answer is in (the route guard awaits it).
 */
export function createDesktopSaveSphere(options: DesktopSaveSphereOptions): DesktopSaveSpherePort {
  const status = signal<SaveSphereLocalStatus | null>(null);
  let subscribed = false;

  const bridge = (): DesktopSaveSphereBridge | undefined => options.bridge();
  const loadApplier = options.loadApplier ?? (() => import('./replica-doc-applier'));
  let refreshing = false;
  let refreshAgain = false;
  const listeners = new Set<(event: SaveSphereReplicaEvent) => void>();
  const emit = (event: SaveSphereReplicaEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // A listener's failure must not stop the others or the Agent's push.
      }
    }
  };

  /**
   * After the Hub changed documents the Agent holds bytes but no passages (it has no Yjs): re-derive the stale notes in the background so search and backlinks
   * catch up even when no editor is open. One run at a time; a change that arrives meanwhile asks for one more.
   */
  async function refreshDerived(): Promise<void> {
    if (!replicaIsAvailable(status())) return;
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    refreshing = true;
    try {
      do {
        refreshAgain = false;
        const b = bridge();
        if (b === undefined) return;
        try {
          await (await loadApplier()).refreshStaleDerived(b);
        } catch {
          // The chunk would not load or the replica is busy: the notes stay listed as stale and the next change tries again.
        }
      } while (refreshAgain);
    } finally {
      refreshing = false;
    }
  }

  async function run<T>(call: (b: DesktopSaveSphereBridge) => Promise<DesktopHubResult<T>>): Promise<T> {
    const b = bridge();
    if (b === undefined) throw new SaveSphereError('unavailable', 'The desktop SaveSphere copy is not available in this build.');
    let result: DesktopHubResult<T>;
    try {
      result = await call(b);
    } catch {
      throw mapReplicaError(undefined);
    }
    if (!result.ok) throw mapReplicaError(result.error);
    return result.result;
  }

  async function refreshStatus(): Promise<void> {
    const b = bridge();
    if (b === undefined) return;
    if (!subscribed) {
      subscribed = true;
      b.onStatusChanged((next) => {
        status.set(next);
        emit({ kind: 'status', status: next });
      });
      b.onChanged((change) => {
        emit({ kind: 'changed', change });
        if (change.source === 'sync' && (change.docs.length > 0 || change.itemsTruncated || change.state)) void refreshDerived();
      });
    }
    try {
      const result = await b.status();
      if (result.ok) {
        status.set(result.result);
        void refreshDerived();
      }
    } catch {
      // No answer: the destination stays as it was (hidden until a status arrives).
    }
  }

  const readAttachment = async (attachmentId: string): Promise<SaveSphereAttachmentFile> => {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let start = 0;
    let first: { name: string; mediaType: string; size: number } | null = null;
    let fetchedFromHub = false;
    for (;;) {
      const slice = await run((b) => b.readAttachment({ attachmentId, start, length: ATTACHMENT_SLICE_BYTES }));
      if (first === null) {
        first = { name: slice.name, mediaType: slice.mediaType, size: slice.size };
        if (slice.size > ATTACHMENT_OPEN_MAX_BYTES) throw new SaveSphereError('too-large', ATTACHMENT_TOO_LARGE_MESSAGE, 'too-large');
      }
      fetchedFromHub ||= slice.fetchedFromHub;
      const bytes = slice.base64 === '' ? new Uint8Array(0) : base64ToBytes(slice.base64);
      parts.push(bytes);
      start = slice.end + 1;
      if (bytes.length === 0 || start >= slice.size) break;
    }
    return { blob: new Blob(parts, { type: first.mediaType }), name: first.name, mediaType: first.mediaType, fetchedFromHub };
  };

  const replica: SaveSphereReplicaFacet = {
    status: status.asReadonly(),
    refreshStatus,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async enable(budgetBytes) {
      return run((b) => b.enable(budgetBytes === undefined ? {} : { budgetBytes }));
    },
    async confirm(budgetBytes) {
      return run((b) => b.confirm(budgetBytes === undefined ? {} : { budgetBytes }));
    },
    disable: () => run((b) => b.disable()),
    async wipe(wipeOptions) {
      const b = bridge();
      if (b === undefined) throw new SaveSphereError('unavailable', 'The desktop SaveSphere copy is not available in this build.');
      let result: DesktopHubResult<SaveSphereLocalStatus>;
      try {
        result = await b.wipe(wipeOptions?.discardPending === true ? { discardPending: true } : {});
      } catch {
        throw mapReplicaError(undefined);
      }
      if (result.ok) return 'wiped';
      if (result.error.code === 'pending-changes') return 'kept';
      throw mapReplicaError(result.error);
    },
    setBudget: (budgetBytes) => run((b) => b.setBudget({ budgetBytes })),
    syncNow: () => run((b) => b.syncNow()),
    async listFailedOps(): Promise<readonly SaveSphereFailedOp[]> {
      const ops = await run((b) => b.listOps({ states: ['rejected'] }));
      return ops.map((op) => ({ opId: op.opId, itemId: op.itemId, type: op.type, reason: op.reason, createdAt: op.createdAt }));
    },
    async dismissOp(opId) {
      await run((b) => b.dismissOp({ opId }));
    },
    async saveStatus(itemId) {
      const rows = await run((b) => b.getSaveStates({ itemIds: [itemId] }));
      const row = rows.find((entry) => entry.itemId === itemId);
      return row === undefined ? { state: 'saved-to-hub', outstanding: 0 } : saveStatusFromReplica(row);
    },
    readAttachment,
  };

  const ready = refreshStatus();
  let inboxModule: Promise<DesktopInbox> | undefined;
  const inbox = (): Promise<DesktopInbox> => (inboxModule ??= import('./desktop-inbox').then(
      (m) => m.createDesktopInbox(bridge),
      (error: unknown) => {
        inboxModule = undefined; // a failed chunk load is not cached
        throw error;
      },
    ));
  // The desktop purge (Milestone 1044) is a lazy module too; a purge asks the replica to sync afterwards so the Hub's tombstones reach it at once.
  let purgeModule: Promise<DesktopPurge> | undefined;
  const purgeOps = (): Promise<DesktopPurge> => (purgeModule ??= import('./desktop-purge').then(
      (m) => m.createDesktopPurge(() => options.hubBridge?.(), () => void bridge()?.syncNow().catch(() => undefined)),
      (error: unknown) => {
        purgeModule = undefined; // a failed chunk load is not cached
        throw error;
      },
    ));
  // Authoring (Milestone 1100) is a lazy module: nothing of it is needed to read.
  let authoringModule: Promise<DesktopAuthoring> | undefined;
  const authoring = (): Promise<DesktopAuthoring> => (authoringModule ??= import('./desktop-authoring').then(
      (m) => m.createDesktopAuthoring({ bridge, owner: () => options.owner?.() }),
      (error: unknown) => {
        authoringModule = undefined; // a failed chunk load is not cached
        throw error;
      },
    ));
  // PDF annotation and "Export annotated copy" (Milestone 1104), also lazy.
  let pdfModule: Promise<DesktopPdf> | undefined;
  const pdf = (): Promise<DesktopPdf> => (pdfModule ??= import('./desktop-pdf').then(
      (m) => m.createDesktopPdf({ bridge, owner: () => options.owner?.() }),
      (error: unknown) => {
        pdfModule = undefined; // a failed chunk load is not cached
        throw error;
      },
    ));
  const needsHub = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', NEEDS_HUB_MESSAGE, 'needs-hub'));
  const itemOrThrow = async (id: string) => {
    const item = await run((b) => b.getItem({ itemId: id }));
    if (item === null) throw new SaveSphereError('not-found', 'That item no longer exists.', 'not-found');
    return item;
  };

  return {
    kind: 'desktop',
    get available(): boolean {
      return replicaIsAvailable(status());
    },
    // The structure screens are offline-first on a desktop: they exist when the preload carries the Milestone 1021 methods (a build before it does not).
    // The inbox screen exists when the preload carries the Milestone 1022 inbox methods; `inbox` itself stays false (capture and the bookmark panel are Hub web only).
    get capabilities(): SaveSphereCapabilities {
      const b = bridge();
      const inbox = typeof b?.listInbox === 'function' && typeof b.inboxCount === 'function' && typeof b.triageInbox === 'function';
      const structure = typeof b?.taskAgenda !== 'function' ? (inbox ? { ...NO_CAPABILITIES, inboxLocal: true } : NO_CAPABILITIES) : (inbox ? STRUCTURE_AND_INBOX_CAPABILITIES : STRUCTURE_CAPABILITIES);
      // Mark reviewed and adding files (Milestone 1100) exist when the preload carries their methods.
      const attach = typeof b?.uploadAttachmentPiece === 'function' && typeof b.addAttachment === 'function';
      const base = { ...structure, markReviewed: typeof b?.resolveReview === 'function', ...(typeof b?.graphGlobal === 'function' ? { graphLocal: true } : {}), ...(attach ? { attachments: true } : {}) };
      // The purge (Milestone 1044) is offered when the preload carries the owner-session purge methods, with the typed confirmation; signing in is checked at preview time.
      return hasPurgeBridge(options.hubBridge?.()) ? { ...base, purge: true, purgeConfirmation: 'typed' } : base;
    },
    ready,
    replicaStatus: status.asReadonly(),
    refreshStatus,
    replica,
    // Needs the signed-in owner; a signed-out or offline desktop records nothing.
    reportLinkedImagesShown: async (count) => void (await options.owner?.()?.call('audit.imageLinksUpgraded', { count })),

    async listItems(listOptions) {
      const { filter, offset, limit } = toLocalFilter(listOptions);
      return pageOf(await run((b) => b.listItems({ filter })), offset, limit);
    },
    async getItem(id) {
      return localToItem(await itemOrThrow(id));
    },
    async createItem(body) {
      // Spelled out, not imported from the contracts barrel: this adapter is in the initial bundle.
      if (['journal', 'flashcard', 'person', 'event'].includes(body.type) && body.file === undefined) return (await authoring()).createHubItem(body);
      if ((body.type !== 'note' && body.type !== 'task') || body.file !== undefined) throw new SaveSphereError('unavailable', NEEDS_HUB_MESSAGE, 'needs-hub');
      return localToItem(await run((b) => b.createItem({
        ...(body.type === 'task' ? { type: body.type } : {}),
        ...(body.id === undefined ? {} : { id: body.id }), ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.pinned === undefined ? {} : { pinned: body.pinned }), ...(body.archived === undefined ? {} : { archived: body.archived }),
        ...(body.tags === undefined ? {} : { tags: body.tags }), ...(body.collectionIds === undefined ? {} : { collectionIds: body.collectionIds }),
      })));
    },
    async updateItem(id, body) {
      const before = await itemOrThrow(id);
      const patch = body.patch;
      const changes = (patch.title !== undefined && patch.title !== before.title) || (patch.pinned !== undefined && patch.pinned !== before.pinned)
        || (patch.archived !== undefined && patch.archived !== before.archived) || (patch.tags !== undefined && !sameSet(patch.tags, before.tags))
        || (patch.collectionIds !== undefined && !sameSet(patch.collectionIds, before.collectionIds));
      // A local edit is written onto the replica's current row and is merged by the Hub when it syncs (a merge or conflict copy then shows in Needs review),
      // so there is no 409 to map here: the outcome is `applied`, or `unchanged` when nothing differs. `replicaState` says whether the Hub has it yet.
      if (!changes) return { status: 'unchanged', item: localToItem(before), replicaState: before.syncState };
      const after = await run((b) => b.editItem({ itemId: id, patch }));
      return { status: 'applied', item: localToItem(after), replicaState: after.syncState };
    },
    async trashItem(id) {
      return localToItem(await run((b) => b.trashItem({ itemId: id })));
    },
    async restoreItem(id) {
      return localToItem(await run((b) => b.restoreItem({ itemId: id })));
    },
    // A canvas made here opens offline with an empty document; the Hub gets it at the next sync (Milestone 1104).
    async createCanvas(body) {
      return localToItem(await run((b) => b.createItem({ type: 'canvas', ...(body?.title === undefined ? {} : { title: body.title }), ...(body?.collectionIds === undefined ? {} : { collectionIds: body.collectionIds }) })));
    },
    ensureAnnotationLayer: async (itemId, attachmentId) => (await pdf()).ensureAnnotationLayer(itemId, attachmentId),
    exportAnnotatedPdf: async (itemId, attachmentId, exportOptions) => (await pdf()).exportAnnotatedPdf(itemId, attachmentId, exportOptions),
    getPdfExport: async (itemId, attachmentId, jobId) => (await pdf()).getPdfExport(itemId, attachmentId, jobId),
    resolveReview: async (id) => (await authoring()).resolveReview(id),
    async listNeedsReview(page) {
      const limit = Math.min(page?.limit ?? 50, 500);
      const items = await run((b) => b.listNeedsReview({ limit }));
      return { items: items.map(localToItem), nextCursor: null };
    },
    async collectionTree() {
      return { collections: buildCollectionTree(await run((b) => b.listCollections({}))) };
    },
    async listCollections(listOptions) {
      const rows = await run((b) => b.listCollections({ includeTrashed: listOptions?.includeTrashed === true }));
      return { collections: rows.map(localToCollection) };
    },
    createCollection: async (body) => (await authoring()).createCollection(body),
    updateCollection: async (id, body) => (await authoring()).updateCollection(id, body),
    reorderCollections: async (body) => (await authoring()).reorderCollections(body),
    trashCollection: async (id) => (await authoring()).trashCollection(id),
    restoreCollection: async (id) => (await authoring()).restoreCollection(id),
    async listTags() {
      return { tags: (await run((b) => b.listTags())).map(localToTag) };
    },
    renameTag: async (id, name) => (await authoring()).renameTag(id, name),
    mergeTags: async (sourceId, targetId) => (await authoring()).mergeTags(sourceId, targetId),
    async search(q, searchOptions) {
      const page = await run((b) => b.searchItems({ q, options: toLocalSearchOptions(searchOptions) }));
      return { results: page.results.map(localToHit), nextOffset: page.nextOffset };
    },
    createLink: async (body) => (await authoring()).createLink(body),
    updateLinkLabel: async (id, label) => (await authoring()).updateLinkLabel(id, label),
    deleteLink: async (id) => (await authoring()).deleteLink(id),
    async listLinks(id) {
      return { links: (await run((b) => b.listLinks({ itemId: id }))).map(localToLink) };
    },
    async listBacklinks(id, query) {
      const rows = await run((b) => b.listBacklinks({ itemId: id, ...(query?.includeTrashed === undefined ? {} : { includeTrashed: query.includeTrashed }) }));
      const filtered = query?.blockId === undefined ? rows : rows.filter((row) => row.toBlockId === query.blockId);
      return { links: filtered.map(localToBacklink), nextCursor: null };
    },
    async listAttachments(id, listOptions) {
      const rows = (await run((b) => b.listAttachments({ itemId: id }))).map(localToAttachment);
      return { attachments: filterTrashed(rows, listOptions?.trashed) };
    },
    uploadFile: async (file, uploadOptions) => (await authoring()).uploadFile(file, uploadOptions),
    abortUpload: needsHub,
    addAttachment: async (itemId, body) => (await authoring()).addAttachment(itemId, body),
    trashAttachment: async (itemId, attachmentId) => (await authoring()).trashAttachment(itemId, attachmentId),
    restoreAttachment: async (itemId, attachmentId) => (await authoring()).restoreAttachment(itemId, attachmentId),
    // Online only on every platform (PD-170) and a Hub step-up action (PD-177): a replica holds no history tier and never purges.
    history: needsHub,
    compareVersions: needsHub,
    restoreVersion: needsHub,
    nameVersion: needsHub,
    getHistorySettings: needsHub,
    setHistorySettings: needsHub,
    // The trash summary and the purge go to the Hub through the Agent's owner session (Milestone 1044); without the preload methods they stay "needs the Hub".
    trashSummary: async () => (hasPurgeBridge(options.hubBridge?.()) ? (await purgeOps()).trashSummary() : needsHub()),
    previewPurge: async (itemIds) => (hasPurgeBridge(options.hubBridge?.()) ? (await purgeOps()).previewPurge(itemIds) : needsHub()),
    purge: async (request) => (hasPurgeBridge(options.hubBridge?.()) ? (await purgeOps()).purge(request) : needsHub()),
    // The inbox is answered from the replica (Milestone 1022, `capabilities.inboxLocal`) through the lazy `desktop-inbox` module (PD-262); `capabilities.inbox` stays false, so the bookmark view, capture and the graph
    // are Hub web only.
    inboxList: async (query) => (await inbox()).list(query),
    inboxCount: async () => (await inbox()).count(),
    inboxTriage: async (body) => (await inbox()).triage(body),
    inboxSnooze: async (body) => (await inbox()).snooze(body),
    inboxConvertToTask: async (body) => (await inbox()).convertToTask(body),
    getBookmark: needsHub,
    refetchBookmark: needsHub,
    archiveBookmark: needsHub,
    // Captures from the desktop go through its own quick-capture window and Agent queue (Milestone 901); the renderer holds no Hub credential.
    capture: needsHub,
  };
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((value) => b.includes(value));
