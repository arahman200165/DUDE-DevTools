import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_PURGE_PATH, HUB_SAVESPHERE_PURGE_PREVIEW_PATH, HUB_SAVESPHERE_TRASH_PATH, SAVESPHERE_PURGE_ACTION, SAVESPHERE_PURGE_CONSEQUENCE_CLASS, SAVESPHERE_PURGE_MAX_ITEMS,
  SaveSpherePurgePreview, SaveSpherePurgePreviewRequest, SaveSpherePurgeRequest, SaveSpherePurgeResponse, SaveSphereTrashSummary,
} from './savesphere-purge.schema.js';

const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const SUMMARY = { action: SAVESPHERE_PURGE_ACTION, mode: 'eligible', items: 1, attachments: 1, docBytes: 10, blobCount: 1, blobBytes: 5, blobs: [{ sha256: 'a'.repeat(64), size: 5 }], linksDemoted: 0, linksRemoved: 0, eligibleTotal: 1, truncated: false };

describe('SaveSphere purge contract', () => {
  it('names the paths, the action and the consequence class', () => {
    expect([HUB_SAVESPHERE_TRASH_PATH, HUB_SAVESPHERE_PURGE_PREVIEW_PATH, HUB_SAVESPHERE_PURGE_PATH]).toEqual(['/api/v1/savesphere/trash', '/api/v1/savesphere/purge/preview', '/api/v1/savesphere/purge']);
    expect(SAVESPHERE_PURGE_ACTION).toBe('savesphere.purge');
    expect([...SAVESPHERE_PURGE_CONSEQUENCE_CLASS]).toEqual(['database-write', 'filesystem-write']);
  });

  it('takes no selection (every purge-eligible item) or a bounded list, and the apply needs a token', () => {
    expect(Value.Check(SaveSpherePurgePreviewRequest, {})).toBe(true);
    expect(Value.Check(SaveSpherePurgePreviewRequest, { itemIds: [ID] })).toBe(true);
    expect(Value.Check(SaveSpherePurgePreviewRequest, { itemIds: [] })).toBe(false);
    expect(Value.Check(SaveSpherePurgePreviewRequest, { itemIds: Array.from({ length: SAVESPHERE_PURGE_MAX_ITEMS + 1 }, () => ID) })).toBe(false);
    expect(Value.Check(SaveSpherePurgePreviewRequest, { itemIds: [ID], all: true })).toBe(false);
    expect(Value.Check(SaveSpherePurgeRequest, { confirmToken: 'x'.repeat(43) })).toBe(true);
    expect(Value.Check(SaveSpherePurgeRequest, { itemIds: [ID] })).toBe(false);
    expect(Value.Check(SaveSpherePurgeRequest, { itemIds: ['../x'], confirmToken: 'x' })).toBe(false);
    // The desktop's claim (Milestone 1044): the closed word `desktop` and nothing else; the preview request has no claim.
    expect(Value.Check(SaveSpherePurgeRequest, { confirmToken: 'x'.repeat(43), client: 'desktop' })).toBe(true);
    expect(Value.Check(SaveSpherePurgeRequest, { confirmToken: 'x'.repeat(43), client: 'web' })).toBe(false);
    expect(Value.Check(SaveSpherePurgePreviewRequest, { client: 'desktop' })).toBe(false);
  });

  it('describes the preview, the result and the trash summary', () => {
    expect(Value.Check(SaveSpherePurgePreview, { confirmToken: 't', expiresAt: '2026-12-06T00:00:00.000Z', consequenceClass: ['database-write'], summary: SUMMARY })).toBe(true);
    expect(Value.Check(SaveSpherePurgePreview, { confirmToken: 't', expiresAt: 'x', consequenceClass: [], summary: { ...SUMMARY, mode: 'all' } })).toBe(false);
    expect(Value.Check(SaveSpherePurgeResponse, { purged: 1, attachments: 1, linksDemoted: 0, linksRemoved: 0, blobsDeleted: 1, bytesFreed: 5, blobsDeferred: 0 })).toBe(true);
    expect(Value.Check(SaveSpherePurgeResponse, { purged: -1, attachments: 1, linksDemoted: 0, linksRemoved: 0, blobsDeleted: 1, bytesFreed: 5, blobsDeferred: 0 })).toBe(false);
    expect(Value.Check(SaveSphereTrashSummary, { trashed: 3, purgeEligible: 1, oldestTrashedAt: null, retentionDays: 30 })).toBe(true);
  });

  it('adds the two closed audit events', () => {
    for (const event of ['item-purged', 'trash-expiry-marked']) expect(HUB_AUDIT_EVENTS).toContain(`savesphere.${event}`);
  });
});
