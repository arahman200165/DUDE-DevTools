import type { SaveSphereShare } from '@dude-devtools/contracts/hub';
import { BUILTIN_SHARE_PRESETS } from '@dude-devtools/savesphere/sharing/presets';
import { addableGuests, draftOf, isDirty, matchingPreset, previewText, sameTarget, shareExpiry } from './share-model';

const share: SaveSphereShare = {
  id: 's1', target: { kind: 'item', id: 'i1' }, capabilities: ['download', 'search', 'aiText'], aiPolicy: 'read', expiresAt: '2030-01-01T00:00:00.000Z',
  includedItemIds: [], memberGuestIds: ['g1'], revision: 2, createdAt: '2029-01-01T00:00:00.000Z', updatedAt: '2029-01-01T00:00:00.000Z', revokedAt: null,
};
const presets = BUILTIN_SHARE_PRESETS.map((p) => ({ id: p.id, name: p.name, capabilities: [...p.capabilities], builtin: true }));
const NOW = Date.parse('2029-06-01T00:00:00.000Z');

describe('share model', () => {
  it('tells a task list from the notebook it lists', () => {
    expect(sameTarget({ kind: 'notebook', id: 'c' }, { kind: 'task-list', source: 'notebook', id: 'c' })).toBe(false);
    expect(sameTarget({ kind: 'task-list', source: 'view', id: 'c' }, { kind: 'task-list', source: 'notebook', id: 'c' })).toBe(false);
    expect(sameTarget({ kind: 'view', id: 'c' }, { kind: 'view', id: 'c' })).toBe(true);
  });

  it('names a preset only on an exact capability match', () => {
    expect(matchingPreset(presets, ['aiText', 'search', 'download'])).toBe('builtin:viewer');
    expect(matchingPreset(presets, ['download'])).toBe('');
  });

  it('sends nothing for a kept expiry and refuses a past or missing date', () => {
    expect(shareExpiry('keep', '', NOW)).toBeUndefined();
    expect(shareExpiry('never', '', NOW)).toBeNull();
    expect(shareExpiry('1', '', NOW)).toBe('2029-06-02T00:00:00.000Z');
    expect(shareExpiry('date', '', NOW)).toBe(false);
    expect(shareExpiry('date', '2029-01-01', NOW)).toBe(false);
    expect(shareExpiry('date', '2029-07-01', NOW)).toContain('2029-0');
  });

  it('is dirty only when something sent would change', () => {
    const draft = draftOf(share);
    expect(isDirty(share, draft)).toBe(false);
    expect(isDirty(share, { ...draft, capabilities: ['search'] })).toBe(true);
    expect(isDirty(share, { ...draft, expiry: 'never' })).toBe(true);
    expect(isDirty(share, { ...draft, included: ['i2'] })).toBe(true);
  });

  it('offers only signed-in guests who are not members', () => {
    const guest = (guestId: string, state: 'bound' | 'invited') => ({ guestId, email: `${guestId}@example.com`, displayName: '', state, createdAt: share.createdAt, boundAt: null, lastSeenAt: null, revokedAt: null, liveSessions: 0, shareIds: [] });
    expect(addableGuests(share, [guest('g1', 'bound'), guest('g2', 'bound'), guest('g3', 'invited')]).map((g) => g.guestId)).toEqual(['g2']);
  });

  it('words the count', () => {
    expect(previewText(1, false)).toBe('1 item matches now');
    expect(previewText(1000, true)).toBe('1,000 or more items match now');
  });
});
