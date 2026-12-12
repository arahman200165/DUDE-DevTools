import { describe, expect, it } from 'vitest';
import type { SaveSphereLocalSearchHit } from '@dude-devtools/contracts';
import { localToHit, mapReplicaError } from './savesphere-replica-map';

describe('mapReplicaError', () => {
  // The Hub answers 409 `unavailable` on every replica route until its SaveSphere storage exists; the Agent reports it as `hub-unavailable`.
  it('says the Hub storage is not set up, with where to fix it, instead of the generic refusal', () => {
    const error = mapReplicaError({ code: 'hub-unavailable', message: 'ignored' });
    expect(error.kind).toBe('unavailable');
    expect(error.reason).toBe('hub-unavailable');
    expect(error.message).toContain("SaveSphere storage isn't set up");
    expect(error.message).toContain('Set up this Hub');
    expect(error.message).not.toContain('refused');
  });

  it('still reports an unmapped code as a refusal', () => {
    expect(mapReplicaError({ code: 'something-new' })).toMatchObject({ kind: 'rejected', message: 'The SaveSphere copy on this device refused the request.' });
  });
});

describe('localToHit (Milestone 988)', () => {
  const base = { item: { id: 'f1', type: 'file', title: 'Folder', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: 't', updatedAt: 't', collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', inboxAt: null, inboxReason: null, snoozedUntil: null }, score: -1, titleRanges: [] };

  it('carries the attachment of a fed scan passage to the result so it can open the PDF, and none when the Agent named none', () => {
    const withAttachment = localToHit({ ...base, snippet: { blockId: 'p4.art1', kind: 'ocr', text: 'pelican', ranges: [{ start: 0, end: 7 }], attachmentId: 'att1' } } as unknown as SaveSphereLocalSearchHit);
    expect(withAttachment.snippet).toEqual({ blockId: 'p4.art1', kind: 'ocr', text: 'pelican', ranges: [{ start: 0, end: 7 }], attachmentId: 'att1' });
    const without = localToHit({ ...base, snippet: { blockId: 'p1.c9', kind: 'annotation', text: 'x', ranges: [] } } as unknown as SaveSphereLocalSearchHit);
    expect(without.snippet).not.toHaveProperty('attachmentId');
  });
});
