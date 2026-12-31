import { vi } from 'vitest';
import type { SaveSphereBookmark, SaveSphereBookmarkView, SaveSphereCaptureResponse, SaveSphereInboxBulkResponse, SaveSphereInboxEntry, SaveSphereAttachment, SaveSphereCollection, SaveSphereCollectionNode, SaveSphereHistoryCompareResponse, SaveSphereHistoryRestoreResponse, SaveSphereHistorySettings, SaveSphereHistoryVersion, SaveSphereItem, SaveSphereItemUpdateResult, SaveSphereLink, SaveSphereSearchHit, SaveSphereTag, SaveSphereTrashSummary, SaveSpherePurgePreview, SaveSpherePurgeResponse } from '@dude-devtools/contracts/hub';
import type { SaveSpherePort } from '../savesphere.port';

export const item = (id: string, overrides: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Title ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null,
  ...overrides,
});

export const collection = (id: string, overrides: Partial<SaveSphereCollection> = {}): SaveSphereCollection => ({
  id, kind: overrides.parentId ? 'collection' : 'notebook', name: id.toUpperCase(), parentId: null, sort: 0, revision: 1,
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', trashedAt: null, ...overrides,
});

export const treeNode = (id: string, children: SaveSphereCollectionNode[] = [], overrides: Partial<SaveSphereCollection> = {}): SaveSphereCollectionNode => ({
  ...collection(id, overrides), children,
});

export const attachment = (id: string, overrides: Partial<SaveSphereAttachment> = {}): SaveSphereAttachment => ({
  id, itemId: 'a', sha256: 'a'.repeat(64), name: `${id}.png`, mediaType: 'image/png', size: 2048, role: 'attachment', trashedAt: null, revision: 1,
  createdAt: '2026-12-01T10:00:00.000Z', ...overrides,
});

export const version = (id: string, overrides: Partial<SaveSphereHistoryVersion> = {}): SaveSphereHistoryVersion => ({
  id, source: id.startsWith('meta.') ? 'metadata' : 'document', kind: id.startsWith('meta.') ? 'metadata' : 'idle', createdAt: '2026-12-01T10:00:00.000Z', label: null,
  seq: id.startsWith('meta.') ? null : 1, revision: id.startsWith('meta.') ? 1 : null, bytes: id.startsWith('meta.') ? null : 2048, ...overrides,
});

export const historySettings = (overrides: Partial<SaveSphereHistorySettings> = {}): SaveSphereHistorySettings => ({
  tiers: { keepAllDays: 90, dailyUntilDays: 365 }, defaults: { keepAllDays: 90, dailyUntilDays: 365 },
  limits: { keepAllDays: { min: 14, max: 3650 }, dailyUntilDays: { min: 90, max: 3650 }, minDailySpanDays: 30 }, updatedAt: null, ...overrides,
});

export const trashSummary = (overrides: Partial<SaveSphereTrashSummary> = {}): SaveSphereTrashSummary => ({
  trashed: 3, purgeEligible: 2, oldestTrashedAt: '2026-10-20T10:00:00.000Z', retentionDays: 30, ...overrides,
});

export const purgePreview = (overrides: Partial<SaveSpherePurgePreview['summary']> = {}, token = 'token-1'): SaveSpherePurgePreview => ({
  confirmToken: token, expiresAt: '2026-12-06T10:01:00.000Z', consequenceClass: ['database-write', 'filesystem-write'],
  summary: {
    action: 'savesphere.purge', mode: 'eligible', items: 2, attachments: 3, docBytes: 4096, blobCount: 2, blobBytes: 1048576, blobs: [],
    linksDemoted: 1, linksRemoved: 4, eligibleTotal: 2, truncated: false, ...overrides,
  },
});

export const purgeResponse = (overrides: Partial<SaveSpherePurgeResponse> = {}): SaveSpherePurgeResponse => ({
  purged: 2, attachments: 3, linksDemoted: 1, linksRemoved: 4, blobsDeleted: 2, bytesFreed: 1048576, blobsDeferred: 0, ...overrides,
});

export const tag = (id: string, name: string, itemCount = 0): SaveSphereTag => ({ id, name, itemCount, createdAt: '2026-12-01T10:00:00.000Z' });

export const link = (id: string, overrides: Partial<SaveSphereLink> = {}): SaveSphereLink => ({
  id, kind: 'related', source: 'manual', fromItemId: 'a', fromBlockId: null, toItemId: 'b', toBlockId: null, targetText: null, label: null,
  createdAt: '2026-12-01T10:00:00.000Z', ...overrides,
});

export const bookmark = (itemId: string, overrides: Partial<SaveSphereBookmark> = {}): SaveSphereBookmark => ({
  itemId, url: `https://example.com/${itemId}`, normalizedUrl: `https://example.com/${itemId}`, finalUrl: null, siteName: null, description: null, iconSha256: null, imageSha256: null,
  fetchState: 'done', fetchError: null, fetchedAt: '2026-12-01T10:00:00.000Z', archiveState: 'none', archiveError: null, ...overrides,
});

export const inboxEntry = (it: SaveSphereItem, overrides: Partial<SaveSphereInboxEntry> = {}): SaveSphereInboxEntry => ({
  item: { ...it, inboxAt: '2026-12-01T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: null }, channel: 'quick', seenAgainCount: 0, lastSeenAt: null, bookmark: null, ...overrides,
});

/** The Hub's bulk answer when every id is applied. */
export const bulk = (action: string, ids: readonly string[]): SaveSphereInboxBulkResponse => ({
  action: action as SaveSphereInboxBulkResponse['action'], results: ids.map((itemId) => ({ itemId, status: 'applied' as const })), applied: ids.length, unchanged: 0, failed: 0,
});

export const hit = (it: SaveSphereItem, overrides: Partial<SaveSphereSearchHit> = {}): SaveSphereSearchHit => ({ item: it, score: -1, titleRanges: [], snippet: null, ...overrides });

/** The Hub's answer to an applied edit: the patch laid over the item with the revision bumped. */
export const applied = (base: SaveSphereItem, patch: Partial<SaveSphereItem>): SaveSphereItemUpdateResult => ({
  status: 'applied', item: { ...base, ...patch, revision: base.revision + 1 },
});

/** A scriptable `SaveSpherePort`: every method is a vi.fn with an empty-library default, so a test overrides only what it exercises. */
export function createFakeSaveSpherePort(overrides: Partial<Record<keyof SaveSpherePort, unknown>> = {}) {
  const port = {
    kind: 'hub-web' as const,
    available: true,
    capabilities: { history: true, purge: true, markReviewed: true, vault: true, inbox: true, structure: true },
    listItems: vi.fn(async (_options?: unknown) => ({ items: [] as SaveSphereItem[], nextCursor: null as string | null })),
    getItem: vi.fn(async (id: string) => item(id)),
    createItem: vi.fn(async (_body: unknown) => item('new')),
    updateItem: vi.fn(async (id: string, body: { basedOnRevision: number; patch: Partial<SaveSphereItem> }) => applied(item(id, { revision: body.basedOnRevision }), body.patch)),
    trashItem: vi.fn(async (id: string) => item(id, { trashedAt: '2026-12-02T10:00:00.000Z', revision: 2 })),
    restoreItem: vi.fn(async (id: string) => item(id, { revision: 3 })),
    resolveReview: vi.fn(async (id: string) => item(id, { needsReview: false, revision: 2 })),
    listNeedsReview: vi.fn(async (_page?: unknown) => ({ items: [] as SaveSphereItem[], nextCursor: null as string | null })),
    collectionTree: vi.fn(async () => ({ collections: [] as SaveSphereCollectionNode[] })),
    listCollections: vi.fn(async (_options?: unknown) => ({ collections: [] as SaveSphereCollection[] })),
    createCollection: vi.fn(async (body: { name: string; parentId?: string | null }) => collection('new', { name: body.name, parentId: body.parentId ?? null })),
    updateCollection: vi.fn(async (id: string, body: { name?: string; parentId?: string | null }) => collection(id, { ...(body.name ? { name: body.name } : {}), ...(body.parentId !== undefined ? { parentId: body.parentId } : {}) })),
    reorderCollections: vi.fn(async (_body: unknown) => ({ collections: [] as SaveSphereCollection[] })),
    trashCollection: vi.fn(async (id: string) => collection(id, { trashedAt: '2026-12-02T10:00:00.000Z' })),
    restoreCollection: vi.fn(async (id: string) => collection(id)),
    listTags: vi.fn(async () => ({ tags: [] as SaveSphereTag[] })),
    renameTag: vi.fn(async (id: string, name: string) => tag(id, name)),
    mergeTags: vi.fn(async (_source: string, target: string) => ({ moved: 0, tag: tag(target, target) })),
    search: vi.fn(async (_q: string, _options?: unknown) => ({ results: [] as SaveSphereSearchHit[], nextOffset: null as number | null })),
    createLink: vi.fn(async (body: { fromItemId: string; toItemId: string; kind: 'related' | 'source'; label?: string | null }) =>
      link('new-link', { fromItemId: body.fromItemId, toItemId: body.toItemId, kind: body.kind, label: body.label ?? null })),
    updateLinkLabel: vi.fn(async (id: string, label: string | null) => link(id, { label })),
    deleteLink: vi.fn(async (_id: string) => undefined),
    listLinks: vi.fn(async (_id: string) => ({ links: [] })),
    listBacklinks: vi.fn(async (_id: string, _query?: unknown) => ({ links: [], nextCursor: null as string | null })),
    listAttachments: vi.fn(async (_id: string, _options?: unknown) => ({ attachments: [] })),
    uploadFile: vi.fn(async (file: File, options?: { onSession?: (id: string) => void; onProgress?: (p: { receivedBytes: number; totalBytes: number }) => void }) => {
      options?.onSession?.('up-1');
      options?.onProgress?.({ receivedBytes: file.size, totalBytes: file.size });
      return { uploadId: 'up-1', sha256: 'a'.repeat(64), size: file.size };
    }),
    abortUpload: vi.fn(async (_uploadId: string) => undefined),
    addAttachment: vi.fn(async (itemId: string, body: { uploadId: string; name?: string }) => attachment('att-new', { itemId, name: body.name ?? 'upload.png' })),
    trashAttachment: vi.fn(async (itemId: string, id: string) => attachment(id, { itemId, trashedAt: '2026-12-02T10:00:00.000Z', revision: 2 })),
    restoreAttachment: vi.fn(async (itemId: string, id: string) => attachment(id, { itemId, revision: 3 })),
    history: vi.fn(async (itemId: string, _page?: unknown) => ({ itemId, versions: [] as SaveSphereHistoryVersion[], nextCursor: null as string | null })),
    compareVersions: vi.fn(async (itemId: string, from: string, to: string): Promise<SaveSphereHistoryCompareResponse> => ({
      itemId,
      from: { id: from, source: 'document', kind: 'idle', createdAt: '2026-12-01T10:00:00.000Z', label: null, text: 'a', truncated: false },
      to: { id: to, source: 'document', kind: to === 'current' ? 'current' : 'idle', createdAt: null, label: null, text: 'b', truncated: false },
      lines: [{ op: 'remove', text: 'a' }, { op: 'add', text: 'b' }], added: 1, removed: 1, approximate: false,
    })),
    restoreVersion: vi.fn(async (itemId: string, versionId: string): Promise<SaveSphereHistoryRestoreResponse> => ({
      itemId, restoredVersionId: versionId, preRestoreVersionId: 'doc.pre', changed: true, seq: 5,
    })),
    nameVersion: vi.fn(async (_itemId: string, label: string): Promise<SaveSphereHistoryVersion> => ({
      id: 'doc.named', source: 'document', kind: 'named', createdAt: '2026-12-01T10:00:00.000Z', label, seq: 5, revision: null, bytes: 1,
    })),
    getHistorySettings: vi.fn(async () => historySettings()),
    setHistorySettings: vi.fn(async (body: { keepAllDays: number; dailyUntilDays: number }) => historySettings({ tiers: body, updatedAt: '2026-12-06T10:00:00.000Z' })),
    trashSummary: vi.fn(async () => trashSummary()),
    previewPurge: vi.fn(async (_itemIds?: readonly string[]) => purgePreview()),
    purge: vi.fn(async (_request: { itemIds?: readonly string[]; confirmToken: string }) => purgeResponse()),
    inboxList: vi.fn(async (_options?: unknown) => ({ entries: [] as SaveSphereInboxEntry[], nextCursor: null as string | null })),
    inboxCount: vi.fn(async () => ({ total: 0, needsReview: 0, duplicates: 0, snoozed: 0, nextWakeAt: null as string | null })),
    inboxTriage: vi.fn(async (body: { action: string; itemIds: readonly string[] }) => bulk(body.action, body.itemIds)),
    inboxSnooze: vi.fn(async (body: { itemIds: readonly string[]; until: string | null }) => bulk(body.until === null ? 'unsnooze' : 'snooze', body.itemIds)),
    getBookmark: vi.fn(async (id: string): Promise<SaveSphereBookmarkView> => ({ bookmark: bookmark(id), snapshot: null, snapshotError: null })),
    refetchBookmark: vi.fn(async (id: string) => bookmark(id, { fetchState: 'pending' })),
    archiveBookmark: vi.fn(async (id: string) => bookmark(id, { archiveState: 'pending' })),
    capture: vi.fn(async (envelope: { idempotencyKey: string; channel: string }) => ({
      itemId: 'captured', key: envelope.idempotencyKey, channel: envelope.channel as SaveSphereCaptureResponse['channel'], outcome: 'created' as const, duplicate: false,
    })),
    ...overrides,
  };
  return port as unknown as SaveSpherePort & typeof port;
}
