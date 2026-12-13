import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_REPLICA_PATH, HUB_SAVESPHERE_REPLICA_PATHS, SAVESPHERE_REPLICA_BUDGET_LIMITS, SAVESPHERE_REPLICA_CATEGORY, SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES,
  SAVESPHERE_REPLICA_OPS_MAX, SAVESPHERE_REPLICA_REJECT_REASONS, SaveSphereReplicaBudget, SaveSphereReplicaBudgetRequest, SaveSphereReplicaConfirmRequest,
  SAVESPHERE_REPLICA_ENTITIES_MAX, SAVESPHERE_REPLICA_ENTITY_KINDS, SaveSphereReplicaEmptyRequest, SaveSphereReplicaEntitiesRequest, SaveSphereReplicaItemPassages, SaveSphereReplicaPassage, SaveSphereReplicaEntitiesResponse, SaveSphereReplicaFeedQuery, SaveSphereReplicaFeedResponse, SaveSphereReplicaOpResult, SaveSphereReplicaOpsRequest,
  SaveSphereReplicaOpsResponse, SaveSphereReplicaPreview, SaveSphereReplicaPreviewQuery, SaveSphereReplicaState, saveSphereReplicaBlobPath, saveSphereReplicaItemDocPath,
  saveSphereReplicaItemDocUpdatesPath,
} from './savesphere-replica.schema.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import { SYNC_WIRE_CATEGORY_IDS, SYNC_OPTIONAL_WIRE_CATEGORY_IDS } from './sync.schema.js';

const ID = '0199abcd-ef01-7123-8abc-0123456789ab';
const T = '2026-12-06T00:00:00.000Z';
const GIB = 1024 ** 3;
const state = { enabled: true, confirmed: false, confirmedAt: null, platform: 'desktop', budgetBytes: 10 * GIB, usedBytes: 0, lastSeq: 0, lastSyncedAt: null, headSeq: 12 };
const preview = {
  platform: 'android', budgetBytes: 2 * GIB, defaultBudgetBytes: 2 * GIB, minBudgetBytes: 256 * 1024 ** 2, maxBudgetBytes: 1024 * GIB, vaultExcluded: true,
  counts: { items: 3, notes: 2, files: 1, trashedItems: 0, collections: 1, tags: 2, links: 0, attachments: 1 },
  documentBytes: 10, attachmentBytes: 20, metadataBytesEstimate: 30, requiredBytes: 40, totalBytes: 60, fits: true, allFits: true, overByBytes: 0,
  attachmentsFitCount: 1, attachmentsFitBytes: 20, headSeq: 5,
};

describe('SaveSphere replica contracts (Milestone 876)', () => {
  it('lists the routes under /replica and builds the item and blob paths', () => {
    expect(HUB_SAVESPHERE_REPLICA_PATH).toBe('/api/v1/savesphere/replica');
    expect(Object.values(HUB_SAVESPHERE_REPLICA_PATHS).every((p) => p.startsWith(`${HUB_SAVESPHERE_REPLICA_PATH}/`))).toBe(true);
    expect(saveSphereReplicaItemDocPath('a b')).toBe('/api/v1/savesphere/replica/items/a%20b/doc');
    expect(saveSphereReplicaItemDocUpdatesPath(ID)).toBe(`/api/v1/savesphere/replica/items/${ID}/doc/updates`);
    expect(saveSphereReplicaBlobPath('f'.repeat(64))).toBe(`/api/v1/savesphere/replica/blobs/${'f'.repeat(64)}`);
  });

  it('names the sync category the wire accepts and keeps it optional (a pre-876 client never reports it)', () => {
    expect(SYNC_WIRE_CATEGORY_IDS).toContain(SAVESPHERE_REPLICA_CATEGORY);
    expect(SYNC_OPTIONAL_WIRE_CATEGORY_IDS).toContain(SAVESPHERE_REPLICA_CATEGORY);
  });

  it('adds the closed audit events and error reasons', () => {
    for (const event of ['savesphere.replica-enabled', 'savesphere.replica-confirmed', 'savesphere.replica-disabled', 'savesphere.replica-refused']) expect(HUB_AUDIT_EVENTS).toContain(event);
    for (const reason of ['category-disabled', 'replica-not-enabled', 'replica-not-confirmed']) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    for (const reason of SAVESPHERE_REPLICA_REJECT_REASONS) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
  });

  it('describes the state, the preview and the budget, and refuses extras', () => {
    expect(Value.Check(SaveSphereReplicaState, state)).toBe(true);
    expect(Value.Check(SaveSphereReplicaState, { ...state, confirmed: true, confirmedAt: T, lastSyncedAt: T })).toBe(true);
    for (const bad of [{ platform: 'ios' }, { budgetBytes: -1 }, { headSeq: 1.5 }, { extra: 1 }]) expect(Value.Check(SaveSphereReplicaState, { ...state, ...bad }), JSON.stringify(bad)).toBe(false);
    expect(Value.Check(SaveSphereReplicaPreview, preview)).toBe(true);
    // The vault flag is a literal: a preview can never claim the vault was counted.
    expect(Value.Check(SaveSphereReplicaPreview, { ...preview, vaultExcluded: false })).toBe(false);
    expect(Value.Check(SaveSphereReplicaPreview, { ...preview, counts: { ...preview.counts, vault: 1 } })).toBe(false);
    expect(Value.Check(SaveSphereReplicaBudget, { platform: 'desktop', budgetBytes: 1, defaultBudgetBytes: 2, minBudgetBytes: 1, maxBudgetBytes: 3, usedBytes: 0 })).toBe(true);
  });

  it('mirrors the budget defaults and bounds of the portable package (PD-174)', () => {
    expect(SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES).toEqual({ desktop: 10 * GIB, android: 2 * GIB });
    expect(SAVESPHERE_REPLICA_BUDGET_LIMITS).toEqual({ minBytes: 256 * 1024 ** 2, maxBytes: 1024 * GIB });
  });

  it('bounds a budget on confirm and on set, and needs one field to change it', () => {
    const { minBytes, maxBytes } = SAVESPHERE_REPLICA_BUDGET_LIMITS;
    for (const ok of [{}, { budgetBytes: minBytes }, { budgetBytes: maxBytes }]) expect(Value.Check(SaveSphereReplicaConfirmRequest, ok)).toBe(true);
    for (const bad of [{ budgetBytes: minBytes - 1 }, { budgetBytes: maxBytes + 1 }, { budgetBytes: 1.5 }, { budgetBytes: '1' }, { extra: 1 }]) {
      expect(Value.Check(SaveSphereReplicaConfirmRequest, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(Value.Check(SaveSphereReplicaBudgetRequest, { budgetBytes: minBytes })).toBe(true);
    expect(Value.Check(SaveSphereReplicaBudgetRequest, { usedBytes: 0 })).toBe(true);
    expect(Value.Check(SaveSphereReplicaBudgetRequest, {})).toBe(false);
    expect(Value.Check(SaveSphereReplicaBudgetRequest, { usedBytes: -1 })).toBe(false);
    expect(Value.Check(SaveSphereReplicaEmptyRequest, {})).toBe(true);
    expect(Value.Check(SaveSphereReplicaEmptyRequest, { anything: 1 })).toBe(false);
  });

  it('takes the preview and feed queries as digit strings only', () => {
    expect(Value.Check(SaveSphereReplicaPreviewQuery, {})).toBe(true);
    expect(Value.Check(SaveSphereReplicaPreviewQuery, { budgetBytes: '2147483648' })).toBe(true);
    for (const bad of [{ budgetBytes: '0' }, { budgetBytes: '-1' }, { budgetBytes: '1e9' }, { budgetBytes: '' }, { other: '1' }]) expect(Value.Check(SaveSphereReplicaPreviewQuery, bad), JSON.stringify(bad)).toBe(false);
    expect(Value.Check(SaveSphereReplicaFeedQuery, { afterSeq: '0', limit: '500' })).toBe(true);
    for (const bad of [{ afterSeq: '-1' }, { afterSeq: '01' }, { limit: '0' }, { limit: '10000' }]) expect(Value.Check(SaveSphereReplicaFeedQuery, bad), JSON.stringify(bad)).toBe(false);
    expect(Value.Check(SaveSphereReplicaFeedResponse, {
      entries: [{ seq: 4, entityKind: 'item', entityId: ID, op: 'delete', revision: 3, at: T, deviceId: null }], nextSeq: 4, hasMore: false, headSeq: 4,
    })).toBe(true);
  });

  it('limits an operation batch to 100 operations and takes the owner envelope shape', () => {
    const envelope = (n: number) => ({ opId: `op-${n}`, at: T, op: { type: 'item.trash', id: ID } });
    expect(SAVESPHERE_REPLICA_OPS_MAX).toBe(100);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [envelope(1)] })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: Array.from({ length: 100 }, (_, i) => envelope(i)) })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: Array.from({ length: 101 }, (_, i) => envelope(i)) })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [] })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [{ opId: 'x', at: T, op: { type: 'vault.open' } }] })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [envelope(1)], extra: 1 })).toBe(false);
  });

  it('describes each operation result: applied with its outcome, duplicate, rejected', () => {
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'applied', appliedSeq: 7, outcome: { type: 'item.update', status: 'merged' } })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'applied', appliedSeq: null, outcome: { type: 'item.update', status: 'unchanged' } })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'applied', appliedSeq: 9, outcome: { type: 'item.update', status: 'conflict-copied', conflictCopyId: ID } })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'applied', appliedSeq: 9, outcome: { type: 'item.update', status: 'applied', deletedEdit: true } })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'applied', appliedSeq: 9, outcome: { type: 'item.update', deletedEdit: false } })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'duplicate', appliedSeq: 3 })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'rejected', reason: 'vault-type', message: 'No.' })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'rejected', reason: 'category-disabled', message: 'No.' })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'a', status: 'pending' })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpsResponse, { results: [{ opId: 'a', status: 'duplicate', appliedSeq: null }], headSeq: 1 })).toBe(true);
  });

  it('takes 1 to 100 entity references of the five readable kinds and answers bodies plus the refs it cannot return', () => {
    const ref = (kind: string, id = ID) => ({ kind, id });
    expect(HUB_SAVESPHERE_REPLICA_PATHS.entities).toBe('/api/v1/savesphere/replica/entities');
    expect(SAVESPHERE_REPLICA_ENTITIES_MAX).toBe(100);
    for (const kind of SAVESPHERE_REPLICA_ENTITY_KINDS) expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: [ref(kind)] }), kind).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: Array.from({ length: 100 }, () => ref('item')) })).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: Array.from({ length: 101 }, () => ref('item')) })).toBe(false);
    for (const bad of [{ refs: [] }, {}, { refs: [ref('member')] }, { refs: [ref('item', 'a b')] }, { refs: [{ kind: 'item', id: ID, extra: 1 }] }, { refs: [ref('item')], x: 1 }]) {
      expect(Value.Check(SaveSphereReplicaEntitiesRequest, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { items: [], collections: [], tags: [], links: [], attachments: [], missing: [ref('item'), ref('link')] })).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { items: [], collections: [], tags: [], links: [], attachments: [] })).toBe(false);
  });
  it('answers derived passages (Milestone 988, PD-232): text only, the closed ocr and annotation kinds, a page and an attachment', () => {
    const passage = { kind: 'ocr', blockId: 'p4.art', text: 'scanned words', page: 4, attachmentId: ID };
    expect(Value.Check(SaveSphereReplicaPassage, passage)).toBe(true);
    expect(Value.Check(SaveSphereReplicaPassage, { ...passage, kind: 'annotation', attachmentId: null })).toBe(true);
    for (const bad of [{ ...passage, kind: 'ink' }, { ...passage, kind: 'snapshot' }, { ...passage, text: '' }, { ...passage, page: -1 }, { ...passage, region: [0, 0, 1, 1] }, { ...passage, blockId: 'x'.repeat(65) }]) {
      expect(Value.Check(SaveSphereReplicaPassage, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(Value.Check(SaveSphereReplicaItemPassages, { itemId: ID, passages: [passage], truncated: false })).toBe(true);
    expect(Value.Check(SaveSphereReplicaItemPassages, { itemId: ID, passages: Array.from({ length: 401 }, () => passage), truncated: true })).toBe(false);
    const base = { items: [], collections: [], tags: [], links: [], attachments: [], missing: [] };
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, base)).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { ...base, passages: [{ itemId: ID, passages: [passage], truncated: false }] })).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: [{ kind: 'passages', id: ID }] })).toBe(true);
  });
});

describe('SaveSphere replica structure entities (32-SS5, Milestone 1007)', () => {
  const VERSION = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
  const type = { id: 'builtin:task', name: 'Task', icon: 'task', baseKind: 'task', bodyTemplate: null, defaultNotebookId: null, builtin: true, position: 4, ...VERSION };
  const def = { id: 'builtin:task:status', typeId: 'builtin:task', name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }] }, builtin: true, position: 0, ...VERSION };
  const value = { itemId: ID, propertyId: 'builtin:task:status', value: 'todo', base: null, revision: 1, updatedAt: T };
  const base = { items: [], collections: [], tags: [], links: [], attachments: [], missing: [] };

  it('names the five structure kinds, and a reference id may hold the colons of a built-in id and of an item-property key', () => {
    for (const kind of ['item-type', 'property-def', 'item-property', 'view', 'saved-search']) expect(SAVESPHERE_REPLICA_ENTITY_KINDS).toContain(kind);
    for (const ref of [{ kind: 'item-type', id: 'builtin:task' }, { kind: 'property-def', id: 'builtin:task:status' }, { kind: 'item-property', id: `${ID}:builtin:task:status` }, { kind: 'item', id: ID }]) {
      expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: [ref] }), JSON.stringify(ref)).toBe(true);
    }
    for (const id of ['', 'a b', `${'x'.repeat(130)}`, 'a/b', 'a;b']) expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: [{ kind: 'item-type', id }] }), id).toBe(false);
    expect(Value.Check(SaveSphereReplicaEntitiesRequest, { refs: [{ kind: 'folder', id: ID }] })).toBe(false);
  });

  it('answers each structure list only when asked for (an older client still parses the plain answer)', () => {
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, base)).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { ...base, itemTypes: [type], propertyDefs: [def], itemProperties: [value], views: [], savedSearches: [] })).toBe(true);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { ...base, itemTypes: [{ ...type, baseKind: 'folder' }] })).toBe(false);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { ...base, itemProperties: [{ ...value, value: null }] })).toBe(false);
    expect(Value.Check(SaveSphereReplicaEntitiesResponse, { ...base, missing: [{ kind: 'item-property', id: `${ID}:builtin:task:status` }] })).toBe(true);
  });
});
