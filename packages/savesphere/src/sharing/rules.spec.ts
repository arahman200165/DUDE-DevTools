import { describe, expect, it } from 'vitest';
import { strictestAiPolicy } from './ai-policy.js';
import { SHARE_CAPABILITIES, parseStoredCapabilities, unionCapabilities, validateShareCapabilities } from './capabilities.js';
import { guestSessionExpiresAt, guestSessionState, inviteExpiresAt, inviteState, publicLinkExpiresAt, publicLinkState, publicVisitAllowed, shareState } from './lifetime.js';
import { SHARING_LIMITS } from './limits.js';
import { BUILTIN_SHARE_PRESETS, builtinSharePreset, isValidSharePresetName } from './presets.js';
import { DEFAULT_SHARING_SETTINGS, isSharingActive, parseSharingSettings } from './settings.js';
import { SHARE_TARGET_KINDS, isShareableItemType, parseShareTarget, taskListAcceptsAdds } from './targets.js';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const at = (ms: number): string => new Date(ms).toISOString();
const DAY = 86_400_000;

describe('capabilities', () => {
  it('is the closed set of PD-272, without read', () => {
    expect([...SHARE_CAPABILITIES]).toEqual(['comment', 'edit', 'add', 'tasks', 'move', 'trash', 'organize', 'history', 'download', 'search', 'aiText']);
  });

  it('validates a write strictly and canonically', () => {
    expect(validateShareCapabilities(['search', 'comment'])).toEqual(['comment', 'search']);
    expect(validateShareCapabilities([])).toEqual([]);
    for (const bad of [['read'], ['comment', 'comment'], ['comment', 'purge'], 'comment', null, undefined]) expect(validateShareCapabilities(bad), String(bad)).toBeNull();
  });

  it('reads stored text without throwing, dropping what it does not know', () => {
    expect(parseStoredCapabilities('["search","purge","search"]')).toEqual(['search']);
    for (const bad of ['', 'nope', '{"edit":true}', 'null', 7]) expect(parseStoredCapabilities(bad), String(bad)).toEqual([]);
  });

  it('unions sets', () => {
    expect(unionCapabilities([['search'], ['edit', 'search']])).toEqual(['edit', 'search']);
    expect(unionCapabilities([])).toEqual([]);
  });
});

describe('built-in presets', () => {
  it('are exactly the four of PD-272', () => {
    expect(BUILTIN_SHARE_PRESETS.map((p) => [p.id, p.name, [...p.capabilities].sort()])).toEqual([
      ['builtin:viewer', 'Viewer', ['aiText', 'download', 'search']],
      ['builtin:commenter', 'Commenter', ['aiText', 'comment', 'download', 'search']],
      ['builtin:editor', 'Editor', ['add', 'aiText', 'comment', 'download', 'edit', 'history', 'search', 'tasks']],
      ['builtin:full', 'Full collaborator', [...SHARE_CAPABILITIES].sort()],
    ]);
    for (const preset of BUILTIN_SHARE_PRESETS) expect(validateShareCapabilities(preset.capabilities)).toEqual(preset.capabilities);
    expect(builtinSharePreset('builtin:viewer')?.capabilities).not.toContain('history');
    expect(builtinSharePreset('builtin:owner')).toBeUndefined();
  });

  it('keeps owner preset names bounded and distinct from the built-ins', () => {
    expect(isValidSharePresetName('Family')).toBe(true);
    for (const bad of ['', '  ', ' viewer ', 'EDITOR', 'a\u0000b', 'x'.repeat(SHARING_LIMITS.presetNameMaxLength + 1), 3]) expect(isValidSharePresetName(bad), String(bad)).toBe(false);
  });
});

describe('targets', () => {
  it('parses each kind and only the keys of its kind', () => {
    expect([...SHARE_TARGET_KINDS]).toEqual(['item', 'notebook', 'saved-search', 'view', 'task-list']);
    for (const kind of ['item', 'notebook', 'saved-search', 'view']) expect(parseShareTarget({ kind, id: 'x1' })).toEqual({ kind, id: 'x1' });
    expect(parseShareTarget({ kind: 'task-list', source: 'view', id: 'v' })).toEqual({ kind: 'task-list', source: 'view', id: 'v' });
    for (const bad of [null, 'item', { kind: 'vault', id: 'x' }, { kind: 'item' }, { kind: 'item', id: '' }, { kind: 'item', id: 'x', source: 'view' }, { kind: 'item', id: 'x', extra: 1 }, { kind: 'task-list', id: 'x' }, { kind: 'task-list', source: 'item', id: 'x' }]) {
      expect(parseShareTarget(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('lets guests add tasks only to a notebook-backed list', () => {
    expect(taskListAcceptsAdds({ kind: 'task-list', source: 'notebook', id: 'n' })).toBe(true);
    expect(taskListAcceptsAdds({ kind: 'task-list', source: 'view', id: 'v' })).toBe(false);
    expect(taskListAcceptsAdds({ kind: 'notebook', id: 'n' })).toBe(false);
  });

  it('knows the never-shareable types and denies unknown ones', () => {
    for (const type of ['note', 'file', 'bookmark', 'canvas', 'task', 'person', 'event']) expect(isShareableItemType(type), type).toBe(true);
    for (const type of ['journal', 'flashcard', 'secure-note', 'credential', 'id-record', 'other', undefined]) expect(isShareableItemType(type), String(type)).toBe(false);
  });
});

describe('expiry against an injected clock', () => {
  it('expires a share at its instant, never when it has none, and lets revocation win', () => {
    expect(shareState({ expiresAt: null, revokedAt: null }, NOW)).toBe('live');
    expect(shareState({ expiresAt: at(NOW + 1), revokedAt: null }, NOW)).toBe('live');
    expect(shareState({ expiresAt: at(NOW), revokedAt: null }, NOW)).toBe('expired');
    expect(shareState({ expiresAt: 'soon', revokedAt: null }, NOW)).toBe('expired');
    expect(shareState({ expiresAt: null, revokedAt: at(NOW) }, NOW)).toBe('revoked');
  });

  it('keeps an invite for 7 days and one use', () => {
    const invite = { expiresAt: inviteExpiresAt(NOW), consumedAt: null, revokedAt: null };
    expect(invite.expiresAt).toBe(at(NOW + 7 * DAY));
    expect(inviteState(invite, NOW + 7 * DAY - 1)).toBe('live');
    expect(inviteState(invite, NOW + 7 * DAY)).toBe('expired');
    expect(inviteState({ ...invite, consumedAt: at(NOW) }, NOW)).toBe('consumed');
    expect(inviteState({ ...invite, consumedAt: at(NOW), revokedAt: at(NOW) }, NOW)).toBe('revoked');
  });

  it('rolls a guest session 30 days forward', () => {
    const session = { expiresAt: guestSessionExpiresAt(NOW), revokedAt: null };
    expect(session.expiresAt).toBe(at(NOW + 30 * DAY));
    expect(guestSessionState(session, NOW + 30 * DAY - 1)).toBe('live');
    expect(guestSessionState(session, NOW + 30 * DAY)).toBe('expired');
    expect(guestSessionState({ ...session, revokedAt: at(NOW) }, NOW)).toBe('revoked');
  });
});

describe('AI policy', () => {
  it('takes the strictest and excludes when it cannot tell', () => {
    expect(strictestAiPolicy(['full'])).toBe('full');
    expect(strictestAiPolicy(['full', 'read'])).toBe('read');
    expect(strictestAiPolicy(['read', 'excluded', 'full'])).toBe('excluded');
    expect(strictestAiPolicy([])).toBe('excluded');
    expect(strictestAiPolicy(['full', 'maybe'])).toBe('excluded');
  });
});

describe('sharing settings', () => {
  it('are off, not paused and "read" by default', () => {
    expect(DEFAULT_SHARING_SETTINGS).toEqual({ enabled: false, paused: false, aiGuestDefault: 'read' });
    for (const none of [undefined, null, 'x', {}]) expect(parseSharingSettings(none), String(none)).toEqual(DEFAULT_SHARING_SETTINGS);
    expect(isSharingActive(DEFAULT_SHARING_SETTINGS)).toBe(false);
  });

  it('never reads a corrupt value as more permissive', () => {
    expect(parseSharingSettings({ enabled: 'true', paused: 0, aiGuestDefault: 'all' })).toEqual({ enabled: false, paused: true, aiGuestDefault: 'excluded' });
    expect(parseSharingSettings({ enabled: true, paused: false, aiGuestDefault: 'full' })).toEqual({ enabled: true, paused: false, aiGuestDefault: 'full' });
    expect(isSharingActive({ enabled: true, paused: false })).toBe(true);
    expect(isSharingActive({ enabled: true, paused: true })).toBe(false);
  });
});

describe('public links (PD-277)', () => {
  const link = { expiresAt: at(NOW + DAY), revokedAt: null, viewLimit: 2, viewCount: 1 };
  const visit = { viewNo: 2, expiresAt: at(NOW + 1000) };

  it('expires after 30 days by default, or never only when asked', () => {
    expect(publicLinkExpiresAt(undefined, NOW)).toBe(at(NOW + 30 * DAY));
    expect(publicLinkExpiresAt(1, NOW)).toBe(at(NOW + DAY));
    expect(publicLinkExpiresAt(null, NOW)).toBeNull();
  });

  it('is exhausted at its view limit, after revocation and expiry', () => {
    expect(publicLinkState(link, NOW)).toBe('live');
    expect(publicLinkState({ ...link, viewCount: 2 }, NOW)).toBe('exhausted');
    expect(publicLinkState({ ...link, viewCount: 2, expiresAt: at(NOW) }, NOW)).toBe('expired');
    expect(publicLinkState({ ...link, revokedAt: at(NOW) }, NOW)).toBe('revoked');
    expect(publicLinkState({ ...link, viewLimit: null, viewCount: 9, expiresAt: null }, NOW)).toBe('live');
  });

  it('keeps an admitted visit while its place is within the limit', () => {
    expect(publicVisitAllowed({ ...link, viewCount: 2 }, visit, NOW)).toBe(true);
    expect(publicVisitAllowed({ ...link, viewLimit: 1 }, visit, NOW)).toBe(false);
    expect(publicVisitAllowed({ ...link, revokedAt: at(NOW) }, visit, NOW)).toBe(false);
    expect(publicVisitAllowed({ ...link, expiresAt: at(NOW) }, visit, NOW)).toBe(false);
    expect(publicVisitAllowed(link, { ...visit, expiresAt: at(NOW) }, NOW)).toBe(false);
  });
});
