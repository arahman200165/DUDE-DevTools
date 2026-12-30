import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { HUB_ERROR_CODES } from './error.schema.js';
import {
  HUB_SAVESPHERE_PATH, HUB_SAVESPHERE_PATHS, SAVESPHERE_ERROR_REASONS, SAVESPHERE_FEED_ENTITY_KINDS, SAVESPHERE_ITEM_TYPES, SAVESPHERE_PAYLOAD_TOO_LARGE_REASONS, SaveSphereBacklinksResponse,
  SaveSphereCanvasCreateRequest, SaveSphereCollectionCreateRequest, SaveSphereCollectionTreeResponse, SaveSphereCollectionUpdateRequest, SaveSphereErrorEnvelope, SaveSphereFeedResponse, SaveSphereItem,
  SaveSphereItemCreateRequest, SaveSphereItemListQuery, SaveSphereItemUpdateRequest, SaveSphereItemUpdateResult, SaveSphereLinkCreateRequest, saveSphereCollectionItemPath,
  saveSphereAttachmentPath, saveSphereAttachmentRestorePath, saveSphereAttachmentTrashPath, saveSphereBlobPath, saveSphereItemAttachmentsPath,
  saveSphereItemBacklinksPath, saveSphereItemPath, saveSphereItemTagPath, saveSphereLinkPath, saveSphereTagMergePath,
} from './savesphere-notes.schema.js';

const ID = '0199abcd-ef01-7123-8abc-0123456789ab';
const T = '2026-10-31T00:00:00.000Z';
const item = {
  id: ID, type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T, updatedAt: T,
  collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null,
};
const collection = { id: ID, kind: 'notebook', name: 'N', parentId: null, sort: 0, revision: 1, createdAt: T, updatedAt: T, trashedAt: null };

describe('SaveSphere notes contracts', () => {
  it('names one namespace with unambiguous, encoded paths', () => {
    expect(HUB_SAVESPHERE_PATH).toBe('/api/v1/savesphere');
    expect(Object.values(HUB_SAVESPHERE_PATHS).every((p) => p.startsWith(`${HUB_SAVESPHERE_PATH}/`))).toBe(true);
    expect(new Set(Object.values(HUB_SAVESPHERE_PATHS)).size).toBe(Object.keys(HUB_SAVESPHERE_PATHS).length);
    expect(HUB_SAVESPHERE_PATHS.canvases).toBe('/api/v1/savesphere/canvases');
    expect(saveSphereItemPath('a/b c')).toBe('/api/v1/savesphere/items/a%2Fb%20c');
    expect(saveSphereItemTagPath(ID, '#a b')).toBe(`/api/v1/savesphere/items/${ID}/tags/%23a%20b`);
    expect(saveSphereItemBacklinksPath(ID)).toBe(`/api/v1/savesphere/items/${ID}/backlinks`);
    expect(saveSphereCollectionItemPath('c', 'i')).toBe('/api/v1/savesphere/collections/c/items/i');
    expect(saveSphereLinkPath('l')).toBe('/api/v1/savesphere/links/l');
    expect(saveSphereTagMergePath('t')).toBe('/api/v1/savesphere/tags/t/merge');
    expect(saveSphereItemAttachmentsPath(ID)).toBe(`/api/v1/savesphere/items/${ID}/attachments`);
    expect(saveSphereAttachmentPath('i', 'a/b')).toBe('/api/v1/savesphere/items/i/attachments/a%2Fb');
    expect(saveSphereAttachmentTrashPath('i', 'a')).toBe('/api/v1/savesphere/items/i/attachments/a/trash');
    expect(saveSphereAttachmentRestorePath('i', 'a')).toBe('/api/v1/savesphere/items/i/attachments/a/restore');
    expect(saveSphereBlobPath('ab'.repeat(32))).toBe(`/api/v1/savesphere/blobs/${'ab'.repeat(32)}`);
  });

  it('describes an item and refuses an incomplete or malformed one', () => {
    expect(Value.Check(SaveSphereItem, item)).toBe(true);
    expect(Value.Check(SaveSphereItem, { ...item, revision: 0 })).toBe(false);
    expect(Value.Check(SaveSphereItem, { ...item, type: 'folder' })).toBe(false);
    expect(Value.Check(SaveSphereItem, { ...item, title: 'x'.repeat(301) })).toBe(false);
    const { deletedEdit: _unused, ...incomplete } = item;
    expect(Value.Check(SaveSphereItem, incomplete)).toBe(false);
    expect([...SAVESPHERE_ITEM_TYPES]).toEqual(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event', 'secure-note', 'credential', 'id-record']);
  });

  it('carries the inbox fields (Milestone 895) as optional, closed-reason fields', () => {
    expect(Value.Check(SaveSphereItem, { ...item, inboxAt: T, inboxReason: 'capture', snoozedUntil: null })).toBe(true);
    expect(Value.Check(SaveSphereItem, { ...item, inboxAt: null, inboxReason: null, snoozedUntil: T })).toBe(true);
    expect(Value.Check(SaveSphereItem, { ...item, inboxAt: T, inboxReason: 'snoozed', snoozedUntil: null })).toBe(false);
    expect(Value.Check(SaveSphereItem, { ...item, type: 'bookmark' })).toBe(true);
  });

  it('takes a file source on create, strictly', () => {
    expect(Value.Check(SaveSphereItemCreateRequest, { type: 'file', file: { uploadId: 'u1' } })).toBe(true);
    expect(Value.Check(SaveSphereItemCreateRequest, { type: 'file', file: { uploadId: 'u1', name: 'a.bin', mediaType: 'application/zip' } })).toBe(true);
    for (const bad of [{ type: 'file', file: {} }, { type: 'file', file: { uploadId: '' } }, { type: 'file', file: { uploadId: 'u1', extra: 1 } }]) {
      expect(Value.Check(SaveSphereItemCreateRequest, bad)).toBe(false);
    }
  });

  it('validates create and update requests strictly', () => {
    expect(Value.Check(SaveSphereItemCreateRequest, { type: 'note' })).toBe(true);
    expect(Value.Check(SaveSphereItemCreateRequest, { id: ID, type: 'note', title: 'T', pinned: true, tags: ['a'], collectionIds: [ID] })).toBe(true);
    expect(Value.Check(SaveSphereItemCreateRequest, { type: 'task', typeId: 'builtin:task' })).toBe(true);
    expect(Value.Check(SaveSphereItemCreateRequest, { type: 'task', typeId: ID })).toBe(true);
    for (const bad of [{ type: 'note', typeId: '' }, { type: 'note', typeId: 'a b' }, { type: 'note', typeId: null }]) expect(Value.Check(SaveSphereItemCreateRequest, bad)).toBe(false);
    for (const bad of [{}, { type: '' }, { type: 'note', extra: 1 }, { type: 'note', tags: Array(51).fill('a') }, { type: 'note', id: 'a b' }]) expect(Value.Check(SaveSphereItemCreateRequest, bad)).toBe(false);
    expect(Value.Check(SaveSphereItemUpdateRequest, { basedOnRevision: 1, patch: { title: 'x' } })).toBe(true);
    for (const bad of [{ patch: {} }, { basedOnRevision: 0, patch: {} }, { basedOnRevision: 1 }, { basedOnRevision: 1, patch: { type: 'file' } }, { basedOnRevision: 1, patch: {}, extra: 1 }]) {
      expect(Value.Check(SaveSphereItemUpdateRequest, bad)).toBe(false);
    }
  });

  it('describes the merge outcome, and an error that carries it', () => {
    expect(Value.Check(SaveSphereItemUpdateResult, { status: 'applied', item })).toBe(true);
    expect(Value.Check(SaveSphereItemUpdateResult, { status: 'conflict-copied', item, conflictCopyId: ID })).toBe(true);
    expect(Value.Check(SaveSphereItemUpdateResult, { status: 'rejected', item })).toBe(false);
    const conflict = { error: { code: 'conflict', message: 'm', reason: 'revision-conflict' }, outcome: { status: 'conflict-copied', item, conflictCopyId: ID } };
    expect(Value.Check(SaveSphereErrorEnvelope, conflict)).toBe(true);
    expect(Value.Check(SaveSphereErrorEnvelope, { error: { code: 'not-found', message: 'm' } })).toBe(true);
    expect(Value.Check(SaveSphereErrorEnvelope, { error: { code: 'x', message: 'm', reason: 'made-up' } })).toBe(false);
  });

  it('keeps the closed error reasons in step with the envelope codes and the document ceilings', () => {
    for (const reason of SAVESPHERE_PAYLOAD_TOO_LARGE_REASONS) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    expect(HUB_ERROR_CODES).toContain('payload-too-large');
    expect(HUB_ERROR_CODES).toContain('conflict');
    for (const reason of ['vault-type', 'revision-conflict', 'unavailable', 'tag-exists', 'cycle', 'upload-not-complete', 'blob-unavailable']) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
  });

  it('takes the list query as strings, with closed sorts and types, and refuses a vault type', () => {
    expect(Value.Check(SaveSphereItemListQuery, {})).toBe(true);
    expect(Value.Check(SaveSphereItemListQuery, { tag: 'x', type: 'note', archived: 'any', trashed: 'true', sort: 'title', direction: 'asc', limit: '50', cursor: 'abc' })).toBe(true);
    expect(Value.Check(SaveSphereItemListQuery, { type: 'bookmark' })).toBe(true);
    for (const bad of [{ type: 'credential' }, { limit: '0' }, { limit: 5 }, { sort: 'size' }, { archived: 'yes' }, { surprise: '1' }]) expect(Value.Check(SaveSphereItemListQuery, bad)).toBe(false);
  });

  it('accepts a recursive collection tree, and a move or rename but not an unknown field', () => {
    const tree = { collections: [{ ...collection, children: [{ ...collection, id: 'child', kind: 'collection', parentId: ID, children: [] }] }] };
    expect(Value.Check(SaveSphereCollectionTreeResponse, tree)).toBe(true);
    expect(Value.Check(SaveSphereCollectionTreeResponse, { collections: [{ ...collection }] })).toBe(false);
    expect(Value.Check(SaveSphereCollectionCreateRequest, { name: 'N', parentId: null })).toBe(true);
    expect(Value.Check(SaveSphereCollectionCreateRequest, { name: '' })).toBe(false);
    expect(Value.Check(SaveSphereCollectionUpdateRequest, { parentId: null })).toBe(true);
    expect(Value.Check(SaveSphereCollectionUpdateRequest, { sort: 1 })).toBe(false);
  });

  it('limits manual links to the owner kinds and describes a backlink with its anchor block', () => {
    expect(Value.Check(SaveSphereLinkCreateRequest, { fromItemId: ID, toItemId: ID, kind: 'source', toBlockId: 'b1', label: null })).toBe(true);
    for (const kind of ['wikilink', 'conflict-of', 'derived-from']) expect(Value.Check(SaveSphereLinkCreateRequest, { fromItemId: ID, toItemId: ID, kind })).toBe(false);
    const backlink = { linkId: ID, kind: 'wikilink', source: 'wikilink', label: null, fromItemId: ID, fromTitle: 'T', fromTrashed: false, fromBlockId: 'b1', toBlockId: null, createdAt: T };
    expect(Value.Check(SaveSphereBacklinksResponse, { links: [backlink], nextCursor: null })).toBe(true);
    expect(Value.Check(SaveSphereBacklinksResponse, { links: [{ ...backlink, fromTitle: undefined }], nextCursor: null })).toBe(false);
  });

  it('describes the change feed, with a doc kind and a cursor', () => {
    expect(SAVESPHERE_FEED_ENTITY_KINDS).toContain('doc');
    expect(SAVESPHERE_FEED_ENTITY_KINDS).toContain('attachment');
    expect(SAVESPHERE_FEED_ENTITY_KINDS.slice(-10)).toEqual(['item-type', 'property-def', 'view', 'saved-search', 'item-property', 'task-completion', 'reminder', 'card-review', 'card-state', 'mark']);
    const entry = { seq: 1, entityKind: 'doc', entityId: ID, op: 'upsert', revision: 4, at: T, deviceId: null };
    expect(Value.Check(SaveSphereFeedResponse, { entries: [entry], nextSeq: 1, hasMore: false })).toBe(true);
    expect(Value.Check(SaveSphereFeedResponse, { entries: [{ ...entry, entityKind: 'vault' }], nextSeq: 1, hasMore: false })).toBe(false);
    expect(Value.Check(SaveSphereFeedResponse, { entries: [{ ...entry, seq: 0 }], nextSeq: 1, hasMore: false })).toBe(false);
  });

  it('uses only audit events the closed Hub list already holds', () => {
    for (const event of ['attachment-added', 'attachment-trashed', 'attachment-restored', 'item-created', 'item-updated', 'item-trashed', 'item-restored', 'item-conflict-copied', 'collection-created', 'collection-updated', 'collection-trashed', 'collection-restored']) {
      expect(HUB_AUDIT_EVENTS).toContain(`savesphere.${event}`);
    }
  });

  it('describes the canvas creation body: metadata only, no type and no file (32-SS4, Milestone 990)', () => {
    expect(Value.Check(SaveSphereCanvasCreateRequest, {})).toBe(true);
    expect(Value.Check(SaveSphereCanvasCreateRequest, { id: ID, title: 'Board', pinned: true, archived: false, tags: ['a'], collectionIds: [ID] })).toBe(true);
    for (const bad of [{ type: 'canvas' }, { file: { uploadId: 'u' } }, { title: 'x'.repeat(301) }, { id: 'a b' }, { tags: Array.from({ length: 51 }, () => 't') }, { extra: true }]) {
      expect(Value.Check(SaveSphereCanvasCreateRequest, bad), JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.canvas-created');
  });
});
