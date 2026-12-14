import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import {
  HUB_SAVESPHERE_SAVED_SEARCHES_PATH, HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH, SAVESPHERE_SAVED_SEARCHES_MAX, SAVESPHERE_SAVED_SEARCHES_REORDER_MAX, SAVESPHERE_SEARCHES_ERROR_REASONS,
  SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS, SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX, SaveSphereSavedSearchCreateRequest,
  SaveSphereSavedSearchEvaluateRequest, SaveSphereSavedSearchReorderRequest, SaveSphereSavedSearchUpdateRequest, SaveSphereSavedSearchesResponse, SaveSphereSmartCollection,
  SaveSphereSmartCollectionCreateRequest, SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeRequest, SaveSphereSmartCollectionFreezeResponse,
  SaveSphereSmartCollectionFreezeUndoRequest, SaveSphereSmartCollectionFreezeUndoResponse, SaveSphereSmartCollectionMembersQuery, saveSphereCollectionFreezeConfirmPath, saveSphereCollectionFreezePreviewPath,
  saveSphereCollectionFreezeUndoPath, saveSphereCollectionMembersPath, saveSphereSavedSearchEvaluatePath, saveSphereSavedSearchPath, saveSphereSavedSearchSmartCollectionPath,
} from './savesphere-searches-routes.schema.js';

const T = '2026-12-13T00:00:00.000Z';
const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
const search = { id: ID, name: 'Open tasks', query: { text: 'plan', filters: [{ mode: 'and' }] }, smartCollectionOf: null, position: 0, ...version };
const collection = { id: ID, kind: 'notebook', name: 'Open', parentId: null, sort: 0, revision: 1, createdAt: T, updatedAt: T, trashedAt: null };
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

describe('saved-search route paths and registries', () => {
  it('builds the encoded paths', () => {
    expect([HUB_SAVESPHERE_SAVED_SEARCHES_PATH, HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH]).toEqual(['/api/v1/savesphere/saved-searches', '/api/v1/savesphere/saved-searches/reorder']);
    expect(saveSphereSavedSearchPath('a b')).toBe('/api/v1/savesphere/saved-searches/a%20b');
    expect(saveSphereSavedSearchEvaluatePath('s1')).toBe('/api/v1/savesphere/saved-searches/s1/evaluate');
    expect(saveSphereSavedSearchSmartCollectionPath('s1')).toBe('/api/v1/savesphere/saved-searches/s1/smart-collection');
    expect(saveSphereCollectionMembersPath('c 1')).toBe('/api/v1/savesphere/collections/c%201/members');
    expect(saveSphereCollectionFreezePreviewPath('c1')).toBe('/api/v1/savesphere/collections/c1/freeze/preview');
    expect(saveSphereCollectionFreezeConfirmPath('c1')).toBe('/api/v1/savesphere/collections/c1/freeze/confirm');
    expect(saveSphereCollectionFreezeUndoPath('c1')).toBe('/api/v1/savesphere/collections/c1/freeze/undo');
  });

  it('registers its audit events, its error reasons, the limits and the confirmation tag', () => {
    for (const event of ['savesphere.saved-search-created', 'savesphere.saved-search-updated', 'savesphere.saved-search-deleted', 'savesphere.smart-collection-frozen']) expect(HUB_AUDIT_EVENTS).toContain(event);
    for (const reason of SAVESPHERE_SEARCHES_ERROR_REASONS) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    expect([...SAVESPHERE_SEARCHES_ERROR_REASONS]).toEqual(['smart-collection-readonly', 'not-smart-collection', 'saved-search-in-use']);
    expect(SAVESPHERE_SAVED_SEARCHES_MAX).toBe(100);
    expect(SAVESPHERE_SAVED_SEARCHES_REORDER_MAX).toBeGreaterThanOrEqual(SAVESPHERE_SAVED_SEARCHES_MAX);
    expect(SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX).toBe(5000);
    expect(SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION).toBe('savesphere.smart-collection-freeze');
    expect([...SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS]).toEqual(['database-write']);
  });
});

describe('saved-search requests', () => {
  it('creates with a name and an optional query and id, and refuses a source, a stray key or an empty or long name', () => {
    expect(ok(SaveSphereSavedSearchCreateRequest, { name: 'A' })).toBe(true);
    expect(ok(SaveSphereSavedSearchCreateRequest, { id: ID, name: 'A', query: { text: 'x', groupBy: 'builtin:task:status' } })).toBe(true);
    expect(ok(SaveSphereSavedSearchCreateRequest, { name: 'A', source: { kind: 'all' } })).toBe(false);
    expect(ok(SaveSphereSavedSearchCreateRequest, { name: '' })).toBe(false);
    expect(ok(SaveSphereSavedSearchCreateRequest, { name: 'x'.repeat(121) })).toBe(false);
    expect(ok(SaveSphereSavedSearchCreateRequest, { name: 'A', query: { extra: 1 } })).toBe(false);
    expect(ok(SaveSphereSavedSearchCreateRequest, { name: 'A', smartCollectionOf: ID })).toBe(false);
    expect(ok(SaveSphereSavedSearchCreateRequest, { id: "x'; DROP", name: 'A' })).toBe(false);
  });

  it('updates by field with an optional revision, and never takes smartCollectionOf', () => {
    expect(ok(SaveSphereSavedSearchUpdateRequest, { name: 'B', basedOnRevision: 2 })).toBe(true);
    expect(ok(SaveSphereSavedSearchUpdateRequest, { query: {} })).toBe(true);
    expect(ok(SaveSphereSavedSearchUpdateRequest, { smartCollectionOf: null })).toBe(false);
    expect(ok(SaveSphereSavedSearchUpdateRequest, { basedOnRevision: 0 })).toBe(false);
  });

  it('reorders at most 128 ids and evaluates with a bounded cursor, page size and visible properties', () => {
    expect(ok(SaveSphereSavedSearchReorderRequest, { orderedIds: [ID] })).toBe(true);
    expect(ok(SaveSphereSavedSearchReorderRequest, { orderedIds: Array.from({ length: SAVESPHERE_SAVED_SEARCHES_REORDER_MAX + 1 }, () => ID) })).toBe(false);
    expect(ok(SaveSphereSavedSearchEvaluateRequest, {})).toBe(true);
    expect(ok(SaveSphereSavedSearchEvaluateRequest, { cursor: 'abc', pageSize: 200, visibleProperties: ['builtin:task:status'] })).toBe(true);
    expect(ok(SaveSphereSavedSearchEvaluateRequest, { pageSize: 201 })).toBe(false);
    expect(ok(SaveSphereSavedSearchEvaluateRequest, { cursor: 'x'.repeat(2049) })).toBe(false);
  });

  it('lists searches with their smart-collection link', () => {
    expect(ok(SaveSphereSavedSearchesResponse, { savedSearches: [search, { ...search, smartCollectionOf: ID }] })).toBe(true);
    expect(ok(SaveSphereSavedSearchesResponse, { savedSearches: [{ ...search, smartCollectionOf: 7 }] })).toBe(false);
  });
});

describe('smart collections and the freeze', () => {
  it('makes a smart collection with an optional name, parent and id; answers the collection and its search', () => {
    expect(ok(SaveSphereSmartCollectionCreateRequest, {})).toBe(true);
    expect(ok(SaveSphereSmartCollectionCreateRequest, { id: ID, name: 'Hot', parentId: null })).toBe(true);
    expect(ok(SaveSphereSmartCollectionCreateRequest, { name: '' })).toBe(false);
    expect(ok(SaveSphereSmartCollectionCreateRequest, { query: {} })).toBe(false);
    expect(ok(SaveSphereSmartCollection, { collection, savedSearch: { ...search, smartCollectionOf: ID } })).toBe(true);
    expect(ok(SaveSphereSmartCollection, { collection })).toBe(false);
  });

  it('pages members by an opaque cursor and a numeric page size', () => {
    expect(ok(SaveSphereSmartCollectionMembersQuery, {})).toBe(true);
    expect(ok(SaveSphereSmartCollectionMembersQuery, { cursor: '50.abc', pageSize: '25' })).toBe(true);
    expect(ok(SaveSphereSmartCollectionMembersQuery, { pageSize: 'many' })).toBe(false);
    expect(ok(SaveSphereSmartCollectionMembersQuery, { pageSize: '1000' })).toBe(false);
  });

  const summary = { action: SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, collectionId: ID, savedSearchId: ID, members: 3, skippedTrashed: 1, truncated: false, limit: 5000 };
  it('answers the preview with a token, an expiry, the class and the counts', () => {
    const preview = { confirmToken: 'tok', expiresAt: T, consequenceClass: ['database-write'], summary };
    expect(ok(SaveSphereSmartCollectionFreezePreview, preview)).toBe(true);
    expect(ok(SaveSphereSmartCollectionFreezePreview, { ...preview, summary: { ...summary, members: -1 } })).toBe(false);
    expect(ok(SaveSphereSmartCollectionFreezePreview, { ...preview, summary: { ...summary, extra: 1 } })).toBe(false);
    expect(ok(SaveSphereSmartCollectionFreezePreview, { expiresAt: T, consequenceClass: [], summary })).toBe(false);
  });

  it('confirms with a token only, and answers the frozen collection with the revision to undo', () => {
    expect(ok(SaveSphereSmartCollectionFreezeRequest, { confirmToken: 'tok' })).toBe(true);
    expect(ok(SaveSphereSmartCollectionFreezeRequest, {})).toBe(false);
    expect(ok(SaveSphereSmartCollectionFreezeRequest, { confirmToken: '' })).toBe(false);
    expect(ok(SaveSphereSmartCollectionFreezeRequest, { confirmToken: 'tok', itemIds: [ID] })).toBe(false);
    expect(ok(SaveSphereSmartCollectionFreezeResponse, { collection, frozen: 3, skippedTrashed: 0, truncated: true, revisionId: 'r1' })).toBe(true);
    expect(ok(SaveSphereSmartCollectionFreezeResponse, { collection, frozen: 3, skippedTrashed: 0, truncated: true })).toBe(false);
  });

  it('undoes by revision and answers the restored pair', () => {
    expect(ok(SaveSphereSmartCollectionFreezeUndoRequest, { revisionId: 'r1' })).toBe(true);
    expect(ok(SaveSphereSmartCollectionFreezeUndoRequest, {})).toBe(false);
    expect(ok(SaveSphereSmartCollectionFreezeUndoResponse, { collection, savedSearch: search, removed: 3 })).toBe(true);
    expect(ok(SaveSphereSmartCollectionFreezeUndoResponse, { collection, savedSearch: search, removed: -1 })).toBe(false);
  });
});
