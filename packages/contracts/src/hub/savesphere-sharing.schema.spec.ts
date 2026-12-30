import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereGuestShare } from './savesphere-guest-view.schema.js';
import {
  SaveSphereGuest, SaveSphereGuestInviteCreateRequest, SaveSphereShare, SaveSphereShareCreateRequest, SaveSphereSharePresetUpdateRequest, SaveSphereShareTarget, SaveSphereSharingPauseRequest, SaveSphereSharingSettingsUpdate,
} from './savesphere-sharing.schema.js';

const T = '2026-12-29T00:00:00.000Z';
const share = {
  id: 's1', target: { kind: 'item', id: 'n1' }, capabilities: ['comment'], aiPolicy: 'read', expiresAt: null, includedItemIds: [], memberGuestIds: ['g1'], revision: 1, createdAt: T, updatedAt: T, revokedAt: null,
};
const guest = { guestId: 'g1', email: 'a@example.test', displayName: '', state: 'invited', createdAt: T, boundAt: null, lastSeenAt: null, revokedAt: null, liveSessions: 0, shareIds: ['s1'] };

describe('sharing schemas', () => {
  it('accepts the owner shapes and refuses anything extra, such as a subject or a token hash', () => {
    expect(Value.Check(SaveSphereShare, share)).toBe(true);
    expect(Value.Check(SaveSphereGuest, guest)).toBe(true);
    for (const extra of [{ sub: 'x' }, { tokenHash: 'x' }]) expect(Value.Check(SaveSphereGuest, { ...guest, ...extra })).toBe(false);
  });

  it('takes a target of the closed kinds with a source only on a task list', () => {
    expect(Value.Check(SaveSphereShareTarget, { kind: 'task-list', source: 'view', id: 'v' })).toBe(true);
    for (const bad of [{ kind: 'vault', id: 'x' }, { kind: 'task-list', id: 'x' }, { kind: 'item', id: 'x', source: 'view' }]) expect(Value.Check(SaveSphereShareTarget, bad), JSON.stringify(bad)).toBe(false);
  });

  it('refuses unknown or repeated capabilities and a create without them', () => {
    const request = { target: { kind: 'notebook', id: 'c1' }, capabilities: ['edit', 'add'] };
    expect(Value.Check(SaveSphereShareCreateRequest, request)).toBe(true);
    for (const capabilities of [['read'], ['edit', 'edit'], ['purge']]) expect(Value.Check(SaveSphereShareCreateRequest, { ...request, capabilities }), capabilities.join()).toBe(false);
    expect(Value.Check(SaveSphereShareCreateRequest, { target: request.target })).toBe(false);
    expect(Value.Check(SaveSphereShareCreateRequest, { ...request, aiPolicy: 'none' })).toBe(false);
  });

  it('needs an address for an invite and something to change in an update', () => {
    expect(Value.Check(SaveSphereGuestInviteCreateRequest, { email: 'a@example.test', shareId: 's1' })).toBe(true);
    for (const email of ['', 'a', 'a b@example.test']) expect(Value.Check(SaveSphereGuestInviteCreateRequest, { email, shareId: 's1' }), email).toBe(false);
    expect(Value.Check(SaveSphereSharingSettingsUpdate, {})).toBe(false);
    expect(Value.Check(SaveSphereSharePresetUpdateRequest, {})).toBe(false);
    expect(Value.Check(SaveSphereSharingPauseRequest, { paused: true })).toBe(true);
  });

  it('closes the guest share to every owner field', () => {
    const view = { shareId: 's1', kind: 'item', title: 'N', capabilities: ['comment'], expiresAt: null };
    expect(Value.Check(SaveSphereGuestShare, view)).toBe(true);
    for (const extra of ['target', 'aiPolicy', 'memberGuestIds', 'includedItemIds', 'revision', 'createdAt']) {
      expect(Value.Check(SaveSphereGuestShare, { ...view, [extra]: (share as Record<string, unknown>)[extra] }), extra).toBe(false);
    }
  });
});
