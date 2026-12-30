import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@dude-devtools/sqlite-store';
import { openHubDb } from '../../db/open-hub-db.js';
import type { HubDb } from '../../db/open-hub-db.js';
import { createGuestStore, sameGuestEmail, verifyGuestCsrf } from './guest-store.js';
import type { GuestIdentity, GuestStore } from './guest-store.js';

const DAY = 24 * 60 * 60_000;
const OWNER = { ownerId: 'owner-1' };
const identity = (over: Partial<GuestIdentity> = {}): GuestIdentity => ({ sub: 'sub-1', email: 'friend@example.com', emailVerifiedExactly: true, hd: undefined, ...over });

describe('guest store', () => {
  let hub: HubDb;
  let db: Db;
  let store: GuestStore;
  const clock = { t: Date.parse('2026-03-01T00:00:00.000Z') };

  beforeEach(() => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hub-guest-'));
    const opened = openHubDb({ dbFile: path.join(root, 'data', 'dude-devtools.db'), preMigrationDir: path.join(root, 'data', 'pre-migration') });
    if (opened.status !== 'ready') throw new Error('expected ready');
    hub = opened.hub;
    db = hub.db;
    clock.t = Date.parse('2026-03-01T00:00:00.000Z');
    store = createGuestStore({ db, now: () => clock.t });
  });
  afterEach(() => hub.close());

  const invite = (email = 'friend@example.com', shareId = 'share-1') => {
    const created = store.createInvite({ email, shareId, ...OWNER });
    if (created.status !== 'ok') throw new Error(created.status);
    return created;
  };
  const events = (): string[] => (db.prepare('SELECT event FROM audit_events ORDER BY rowid').all() as Array<{ event: string }>).map((r) => r.event);
  const everything = (): string => JSON.stringify(['guests', 'guest_invites', 'guest_sessions', 'audit_events'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));

  it('folds ASCII case only: no dot, plus or Unicode folding', () => {
    expect(sameGuestEmail('Friend@Example.com', 'friend@example.com')).toBe(true);
    expect(sameGuestEmail('fr.iend@example.com', 'friend@example.com')).toBe(false);
    expect(sameGuestEmail('friend+x@example.com', 'friend@example.com')).toBe(false);
    expect(sameGuestEmail('\u212Aim@example.com', 'kim@example.com')).toBe(false); // Kelvin sign
  });

  it('stores only the hash of a 7-day token and audits without it or the address', () => {
    const created = invite();
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(created.invite.expiresAt) - clock.t).toBe(7 * DAY);
    expect(created.guest.state).toBe('invited');
    expect(everything()).not.toContain(created.token);
    expect(JSON.stringify(db.prepare('SELECT * FROM audit_events').all())).not.toContain('friend@example.com');
    expect(events()).toEqual(['guest.invited']);
    expect(store.findLiveInvite(created.token)?.inviteId).toBe(created.invite.inviteId);
  });

  it('refuses a malformed address', () => {
    for (const email of ['', 'a', 'no-at-sign', 'a b@example.com', `${'x'.repeat(250)}@example.com`]) {
      expect(store.createInvite({ email, shareId: 's', ...OWNER }).status, email).toBe('invalid-email');
    }
  });

  it('re-invites the same person on the same seat, replacing only that share\'s unused invite', () => {
    const first = invite('friend@example.com', 'share-1');
    const other = invite('friend@example.com', 'share-2');
    const again = invite('FRIEND@example.com', 'share-1');
    expect(again.guest.guestId).toBe(first.guest.guestId);
    expect(store.listGuests()).toHaveLength(1);
    expect(store.findLiveInvite(first.token)).toBeNull();
    expect(store.findLiveInvite(other.token)).not.toBeNull();
    expect(store.findLiveInvite(again.token)).not.toBeNull();
    expect(events()).toContain('guest.invite-revoked');
  });

  it('holds at most 25 live guests; an existing guest can still be invited, and revoking frees a seat', () => {
    const ids = Array.from({ length: 25 }, (_, i) => invite(`g${i}@example.com`).guest.guestId);
    expect(store.createInvite({ email: 'one-more@example.com', shareId: 's', ...OWNER }).status).toBe('guest-limit');
    expect(store.createInvite({ email: 'g3@example.com', shareId: 's2', ...OWNER }).status).toBe('ok');
    expect(store.revokeGuest(ids[0]!, OWNER)).not.toBeNull();
    expect(store.createInvite({ email: 'one-more@example.com', shareId: 's', ...OWNER }).status).toBe('ok');
  });

  it('redeems once, binds the subject and hd, and then matches that subject only', () => {
    const created = invite();
    expect(store.redeemInvite(created.invite.inviteId, identity({ email: 'Friend@Example.com', hd: 'example.com' }))).toMatchObject({ status: 'ok', guestId: created.guest.guestId, shareId: 'share-1' });
    expect(db.prepare('SELECT provider, sub, hd FROM guests').get()).toEqual({ provider: 'google', sub: 'sub-1', hd: 'example.com' });
    expect(store.redeemInvite(created.invite.inviteId, identity())).toEqual({ status: 'refused', reason: 'invite-consumed' });
    expect(store.findLiveInvite(created.token)).toBeNull();
    expect(store.findBySubject('sub-1')?.guestId).toBe(created.guest.guestId);
    expect(store.findBySubject('friend@example.com')).toBeNull();
    // A later invite to the same person must be redeemed by the bound account.
    const second = invite('friend@example.com', 'share-2');
    expect(store.redeemInvite(second.invite.inviteId, identity({ sub: 'sub-2' }))).toEqual({ status: 'refused', reason: 'subject-mismatch' });
    expect(store.redeemInvite(second.invite.inviteId, identity())).toMatchObject({ status: 'ok' });
  });

  it('a refusal spends nothing: unverified, other address, expired, revoked, subject already a guest', () => {
    const created = invite();
    const id = created.invite.inviteId;
    expect(store.redeemInvite(id, identity({ emailVerifiedExactly: false }))).toEqual({ status: 'refused', reason: 'email-unverified' });
    expect(store.redeemInvite(id, identity({ email: 'else@example.com' }))).toEqual({ status: 'refused', reason: 'email-mismatch' });
    expect(store.redeemInvite(id, identity({ email: undefined }))).toEqual({ status: 'refused', reason: 'email-mismatch' });
    expect(store.redeemInvite('nope', identity())).toEqual({ status: 'refused', reason: 'invite-unknown' });
    expect(store.findLiveInvite(created.token)).not.toBeNull();
    const other = invite('other@example.com');
    expect(store.redeemInvite(other.invite.inviteId, identity({ email: 'other@example.com' }))).toMatchObject({ status: 'ok' });
    expect(store.redeemInvite(id, identity())).toEqual({ status: 'refused', reason: 'subject-in-use' });
    clock.t += 7 * DAY;
    expect(store.findLiveInvite(created.token)).toBeNull();
    expect(store.redeemInvite(id, identity({ sub: 'sub-9' }))).toEqual({ status: 'refused', reason: 'invite-expired' });
  });

  it('a revoked guest loses the invite, every session and the binding', () => {
    const created = invite();
    store.redeemInvite(created.invite.inviteId, identity());
    const pending = invite('friend@example.com', 'share-2');
    const session = store.createSession(created.guest.guestId);
    expect(store.revokeGuest(created.guest.guestId, OWNER)).toEqual({ sessions: 1, invites: 1 });
    expect(store.revokeGuest(created.guest.guestId, OWNER)).toBeNull();
    expect(store.resolveSession(session.token)).toBeNull();
    expect(store.findLiveInvite(pending.token)).toBeNull();
    expect(store.redeemInvite(pending.invite.inviteId, identity())).toEqual({ status: 'refused', reason: 'invite-revoked' });
    expect(store.findBySubject('sub-1')).toBeNull();
    expect(events()).toContain('guest.revoked');
  });

  it('keeps sessions for 30 rolling days, lists them without hashes and revokes one at a time', () => {
    const created = invite();
    store.redeemInvite(created.invite.inviteId, identity());
    const guestId = created.guest.guestId;
    const first = store.createSession(guestId, { userAgent: 'UA', ip: '203.0.113.7' });
    const second = store.createSession(guestId);
    expect(everything()).not.toContain(first.token);
    expect(everything()).not.toContain(first.csrfToken);
    expect(verifyGuestCsrf(db, first.token, first.csrfToken, clock.t)).toBe(true);
    expect(verifyGuestCsrf(db, first.token, second.csrfToken, clock.t)).toBe(false);
    expect(store.listSessions(guestId).map((s) => s.sessionId).sort()).toEqual([first.sessionId, second.sessionId].sort());

    clock.t += 29 * DAY;
    expect(store.resolveSession(first.token)).toMatchObject({ guestId, slid: true, expiresAt: new Date(clock.t + 30 * DAY).toISOString() });
    expect(store.resolveSession(first.token)).toMatchObject({ slid: false });
    clock.t += 2 * DAY;
    expect(store.resolveSession(second.token)).toBeNull(); // unused for 31 days
    expect(store.resolveSession(first.token)).not.toBeNull();

    expect(store.revokeSession('someone-else', first.sessionId, { kind: 'owner', id: 'owner-1' })).toBe(false);
    expect(store.revokeSession(guestId, first.sessionId, { kind: 'owner', id: 'owner-1' })).toBe(true);
    expect(store.resolveSession(first.token)).toBeNull();
    expect(verifyGuestCsrf(db, first.token, first.csrfToken, clock.t)).toBe(false);
    expect(events()).toContain('guest.session-revoked');
  });

  it('never creates an owner session', () => {
    const created = invite();
    store.redeemInvite(created.invite.inviteId, identity());
    store.createSession(created.guest.guestId);
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  });
});
