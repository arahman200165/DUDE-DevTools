import type { SaveSphereOrganizeProposal } from '@dude-devtools/contracts/hub';

/** A proposal with every field kind, for the organization UI specs. */
export function proposalFixture(overrides: Partial<SaveSphereOrganizeProposal> = {}): SaveSphereOrganizeProposal {
  return {
    id: 'prop-1', itemId: 'item-1', status: 'open', createdAt: '2026-12-17T10:00:00Z', decidedAt: null, processor: 'organize@1', provider: 'my-claude', model: 'claude-sonnet-5-5', stale: false, suggestionCount: 7,
    fields: {
      title: { value: 'Quarterly planning notes', confidence: 0.92, reason: 'The first heading names the quarter.' },
      typeId: { value: 'type-meeting', label: 'Meeting', confidence: 0.7, reason: 'It lists attendees.' },
      tags: { values: [{ name: 'planning', isNew: false, confidence: 0.9, reason: 'Matches your planning notes.' }, { name: 'q1-okrs', isNew: true, confidence: 0.55, reason: 'Mentions OKRs.' }] },
      notebook: { collectionId: 'col-work', label: 'Work', confidence: 0.8, reason: 'Similar items live there.' },
      links: [{ targetItemId: 'item-9', label: 'Roadmap', kind: 'related', confidence: 0.6, reason: 'Shares terms.' }],
      properties: [{ propertyId: 'p-due', label: 'Due', value: 'Friday', confidence: 0.62, reason: 'Says by Friday.' }],
    },
    nearDuplicates: [], mergeHint: null, pins: {}, decidedFields: [], revisionId: null,
    ...overrides,
  };
}
