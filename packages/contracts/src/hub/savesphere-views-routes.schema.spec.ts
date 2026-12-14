import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import {
  HUB_SAVESPHERE_QUERY_EVALUATE_PATH, HUB_SAVESPHERE_VIEWS_PATH, HUB_SAVESPHERE_VIEWS_REORDER_PATH, SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX, SAVESPHERE_VIEWS_ERROR_REASONS, SAVESPHERE_VIEWS_REORDER_MAX,
  SaveSphereInvalidQueryBody, SaveSphereQueryCondition, SaveSphereQueryRequest, SaveSphereQueryResult, SaveSphereViewCreateRequest, SaveSphereViewEvaluateRequest, SaveSphereViewReorderRequest,
  SaveSphereViewUpdateRequest, SaveSphereViewsResponse, saveSphereViewEvaluatePath, saveSphereViewPath,
} from './savesphere-views-routes.schema.js';

const T = '2026-12-13T00:00:00.000Z';
const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const ID2 = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b12';
const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
const view = { id: ID, name: 'Open tasks', kind: 'table', source: { kind: 'type', id: 'builtin:task' }, query: { filters: [{ field: 'x' }], groupBy: 'builtin:task:status' }, visibleProperties: ['builtin:task:status'], pageSize: 50, position: 0, ...version };
const item = {
  id: ID2, type: 'task', title: 'Write', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T, updatedAt: T, collectionIds: [], tags: [],
  deletedEdit: false, conflictOf: null, createdByDevice: null,
};
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

describe('views route paths and registries', () => {
  it('builds the encoded paths', () => {
    expect([HUB_SAVESPHERE_VIEWS_PATH, HUB_SAVESPHERE_VIEWS_REORDER_PATH, HUB_SAVESPHERE_QUERY_EVALUATE_PATH]).toEqual(['/api/v1/savesphere/views', '/api/v1/savesphere/views/reorder', '/api/v1/savesphere/query/evaluate']);
    expect(saveSphereViewPath('a b')).toBe('/api/v1/savesphere/views/a%20b');
    expect(saveSphereViewEvaluatePath('v1')).toBe('/api/v1/savesphere/views/v1/evaluate');
  });

  it('registers its audit events, its error reason and the scan cap', () => {
    for (const event of ['savesphere.view-created', 'savesphere.view-updated', 'savesphere.view-deleted']) expect(HUB_AUDIT_EVENTS).toContain(event);
    for (const reason of SAVESPHERE_VIEWS_ERROR_REASONS) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    expect(SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX).toBe(5000);
    expect(SAVESPHERE_VIEWS_REORDER_MAX).toBeGreaterThanOrEqual(200);
  });
});

describe('the query request', () => {
  it('accepts a condition of every field and refuses a stray key or an unknown operator', () => {
    const conditions = [
      { field: 'property', propertyId: 'builtin:task:status', op: 'any-of', values: ['todo', 'doing'] }, { field: 'property', propertyId: ID, op: 'between', from: 1, to: 2 },
      { field: 'property', propertyId: ID, op: 'relative', relative: 'next-days', days: 7 }, { field: 'property', propertyId: ID, op: 'is', value: true }, { field: 'tags', op: 'has', value: 'work' },
      { field: 'collections', op: 'in-descendants', values: [ID] }, { field: 'date', dateField: 'created', op: 'before', value: '2026-12-01' }, { field: 'type', op: 'kind-is', values: ['task'] },
      { field: 'links', op: 'links-to', value: ID }, { field: 'links', op: 'has-backlink' }, { field: 'inbox', state: 'snoozed' }, { field: 'flag', flag: 'pinned', value: true },
    ];
    for (const c of conditions) expect(ok(SaveSphereQueryCondition, c), JSON.stringify(c)).toBe(true);
    expect(ok(SaveSphereQueryCondition, { field: 'property', propertyId: ID, op: 'matches' })).toBe(false);
    expect(ok(SaveSphereQueryCondition, { field: 'flag', flag: 'pinned', value: true, extra: 1 })).toBe(false);
    expect(ok(SaveSphereQueryCondition, { field: 'inbox', state: 'later' })).toBe(false);
    expect(ok(SaveSphereQueryCondition, { field: 'property', propertyId: "x'; DROP TABLE items; --", op: 'empty' })).toBe(false);
    expect(ok(SaveSphereQueryCondition, { field: 'property', propertyId: ID, op: 'contains', value: 'x'.repeat(201) })).toBe(false);
    expect(ok(SaveSphereQueryCondition, { field: 'tags', op: 'has-any', values: Array.from({ length: 51 }, () => 'a') })).toBe(false);
    expect(ok(SaveSphereQueryCondition, { field: 'property', propertyId: ID, op: 'relative', relative: 'next-days', days: 4000 })).toBe(false);
  });

  it('bounds groups, sorts, page size, text and cursor', () => {
    const group = { conditions: [{ field: 'flag', flag: 'pinned', value: true }] };
    expect(ok(SaveSphereQueryRequest, {})).toBe(true);
    expect(ok(SaveSphereQueryRequest, { source: { kind: 'saved-search', id: ID }, text: 'alpha', filters: Array.from({ length: 10 }, () => group), sorts: [{ by: 'relevance' }, { by: 'property', propertyId: ID, dir: 'desc' }], group: { propertyId: ID, bucket: 'week' }, visibleProperties: [ID], pageSize: 200, cursor: null })).toBe(true);
    expect(ok(SaveSphereQueryRequest, { filters: Array.from({ length: 11 }, () => group) })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { filters: [{ conditions: Array.from({ length: 21 }, () => group.conditions[0]) }] })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { sorts: Array.from({ length: 6 }, () => ({ by: 'title' })) })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { pageSize: 201 })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { pageSize: 0 })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { text: 'x'.repeat(257) })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { cursor: '' })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { source: { kind: 'vault' } })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { group: { propertyId: ID, bucket: 'decade' } })).toBe(false);
    expect(ok(SaveSphereQueryRequest, { extra: 1 })).toBe(false);
  });
});

describe('views', () => {
  it('lists and creates views, with the stored query form', () => {
    expect(ok(SaveSphereViewsResponse, { views: [view] })).toBe(true);
    expect(ok(SaveSphereViewCreateRequest, { name: 'Open', kind: 'board' })).toBe(true);
    expect(ok(SaveSphereViewCreateRequest, { id: ID, name: 'Open', kind: 'calendar', source: { kind: 'all' }, query: { text: 'x', groupBy: null }, visibleProperties: ['builtin:task:due'], pageSize: 25 })).toBe(true);
    expect(ok(SaveSphereViewCreateRequest, { name: '', kind: 'board' })).toBe(false);
    expect(ok(SaveSphereViewCreateRequest, { name: 'x', kind: 'chart' })).toBe(false);
    expect(ok(SaveSphereViewCreateRequest, { name: 'x', kind: 'list', pageSize: 500 })).toBe(false);
    expect(ok(SaveSphereViewUpdateRequest, { name: 'Renamed', basedOnRevision: 2 })).toBe(true);
    expect(ok(SaveSphereViewUpdateRequest, { basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSphereViewReorderRequest, { orderedIds: [ID, ID2] })).toBe(true);
    expect(ok(SaveSphereViewReorderRequest, { orderedIds: Array.from({ length: 257 }, () => ID) })).toBe(false);
  });
});

describe('evaluation', () => {
  const result = {
    rows: [{ item, values: { 'builtin:task:status': 'todo' }, computed: { [ID]: { ok: true, value: 4 }, [ID2]: { ok: false, code: 'type-mismatch', message: 'x' } } }],
    groups: [{ key: 'todo', itemIds: [ID2] }, { key: null, itemIds: [] }],
    nextCursor: 'abc', plan: 'candidate-scan', volatile: false, truncated: true, queryHash: '0123456789abcdef', evaluatedAt: T,
  };
  it('answers rows with stored and computed values (or their typed errors), the groups, the cursor, the plan and the flags', () => {
    expect(ok(SaveSphereQueryResult, result)).toBe(true);
    expect(ok(SaveSphereQueryResult, { ...result, plan: 'memory' })).toBe(false);
    expect(ok(SaveSphereQueryResult, { ...result, queryHash: 'xyz' })).toBe(false);
    expect(ok(SaveSphereQueryResult, { ...result, rows: [{ ...result.rows[0], computed: { [ID]: { ok: false } } }] })).toBe(false);
    expect(ok(SaveSphereQueryResult, { ...result, rows: [{ ...result.rows[0], computed: { [ID]: { ok: true, value: [1, 'a', null, true] } } }] })).toBe(true);
    const { truncated: _truncated, ...missing } = result;
    expect(ok(SaveSphereQueryResult, missing)).toBe(false);
  });
  it('takes only a cursor and a page size to evaluate a stored view', () => {
    expect(ok(SaveSphereViewEvaluateRequest, {})).toBe(true);
    expect(ok(SaveSphereViewEvaluateRequest, { cursor: 'abc', pageSize: 10 })).toBe(true);
    expect(ok(SaveSphereViewEvaluateRequest, { filters: [] })).toBe(false);
  });
  it('carries the closed issues of a refused query beside the envelope', () => {
    const body = { error: { code: 'invalid-request', message: 'unknown-key at filters[0]', reason: 'invalid-query' }, issues: [{ code: 'unknown-key', path: 'filters[0].x', message: 'Unknown key "x".' }] };
    expect(ok(SaveSphereInvalidQueryBody, body)).toBe(true);
    expect(ok(SaveSphereInvalidQueryBody, { ...body, issues: [] })).toBe(false);
    expect(ok(SaveSphereInvalidQueryBody, { ...body, issues: [{ code: 'made-up', path: '', message: '' }] })).toBe(false);
  });
});
