import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import { SAVESPHERE_SUMMARY_REFUSAL_REASONS, SaveSphereRelatedResponse, SaveSphereSummarizeRequest, SaveSphereSummaryQuery } from './savesphere-summaries.schema.js';

const id = '01890000-0000-7000-8000-00000000000a';

describe('SaveSphere summaries and related-items contract (Milestone 1037)', () => {
  it('closes the target kinds and rejects unknown fields', () => {
    for (const kind of ['item', 'notebook', 'collection']) expect(Value.Check(SaveSphereSummarizeRequest, { target: { kind, id } }), kind).toBe(true);
    expect(Value.Check(SaveSphereSummarizeRequest, { target: { kind: 'vault', id } })).toBe(false);
    expect(Value.Check(SaveSphereSummarizeRequest, { target: { kind: 'item', id }, prompt: 'x' })).toBe(false);
    expect(Value.Check(SaveSphereSummarizeRequest, { target: { kind: 'item', id: 'not an id!' } })).toBe(false);
    expect(Value.Check(SaveSphereSummaryQuery, { targetKind: 'collection', targetId: id })).toBe(true);
    expect(Value.Check(SaveSphereSummaryQuery, { targetKind: 'collection' })).toBe(false);
  });

  it('every refusal reason is a known error reason, once; the two audit events are in the closed list', () => {
    for (const reason of SAVESPHERE_SUMMARY_REFUSAL_REASONS) expect(SAVESPHERE_ERROR_REASONS, reason).toContain(reason);
    expect(new Set(SAVESPHERE_SUMMARY_REFUSAL_REASONS).size).toBe(SAVESPHERE_SUMMARY_REFUSAL_REASONS.length);
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.summary-created', 'savesphere.summary-deleted']));
  });

  it('a related response carries a closed reason and a closed degraded flag', () => {
    expect(Value.Check(SaveSphereRelatedResponse, { items: [{ itemId: id, title: 'A', reason: 'similar', similarity: 0.8 }, { itemId: id, title: 'B', reason: 'linked', similarity: null }], degraded: null })).toBe(true);
    expect(Value.Check(SaveSphereRelatedResponse, { items: [], degraded: 'no-embeddings' })).toBe(true);
    expect(Value.Check(SaveSphereRelatedResponse, { items: [{ itemId: id, title: 'A', reason: 'guess', similarity: null }], degraded: null })).toBe(false);
    expect(Value.Check(SaveSphereRelatedResponse, { items: [], degraded: 'other' })).toBe(false);
  });
});
