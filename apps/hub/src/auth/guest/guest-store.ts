import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { SHARING_LIMITS, guestSessionExpiresAt, guestSessionState, inviteExpiresAt, inviteState } from '@dude-devtools/savesphere';
import type { InviteState } from '@dude-devtools/savesphere';
import { maskAddress } from '../../security/address-privacy.js';
import { audit } from '../../security/audit.js';
import { SLIDE_MIN_INTERVAL_MS, USER_AGENT_MAX, csrfKey } from '../sessions.js';

/**
 * Guests, invites and guest sessions (32-SS6, Milestone 1055, PD-269, PD-270) over the three tables of `dude-devtools.db` migration 0015. Nothing here reads or writes `owner` or `sessions`: a guest is never
 * the owner. Only SHA-256 hashes of invite tokens, session tokens and CSRF values are stored. A share id names a row of `savesphere.db`; whether it exists, and share membership, are the caller's (1059).
 * The owner-side actions (invite, revoke) are audited here; redemption, sign-in and refusals are audited by the routes, which know the request.
 */

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
const iso = (ms: number): string => new Date(ms).toISOString();
const newToken = (): string => randomBytes(32).toString('base64url');
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The public, non-secret handle of a guest session: a prefix of its hash. */
const publicId = (sessionHash: string): string => sessionHash.slice(0, 16);

/** ASCII case folding only: no dot or plus folding, and no Unicode case mapping that could turn another character into a letter. */
const foldAscii = (value: string): string => value.replace(/[A-Z]/g, (c) => c.toLowerCase());
export const sameGuestEmail = (a: string, b: string): boolean => foldAscii(a) === foldAscii(b);

function cleanEmail(value: string): string | null {
  const email = value.trim();
  if (email.length < 3 || email.length > SHARING_LIMITS.guestEmailMaxLength) return null;
  return /^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+$/.test(email) ? email : null;
}

export interface GuestRecord {
  guestId: string;
  email: string;
  displayName: string;
  state: 'invited' | 'bound' | 'revoked';
  createdAt: string;
  boundAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface GuestInviteRecord {
  inviteId: string;
  guestId: string;
  email: string;
  shareId: string;
  state: InviteState;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface GuestSessionView {
  sessionId: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  userAgent: string | null;
  ip: string | null;
}

/** What a verified Google ID token says; only `sub` identifies anyone after redemption. */
export interface GuestIdentity {
  sub: string;
  email: string | undefined;
  emailVerifiedExactly: boolean;
  hd: string | undefined;
}

export type RedeemRefusal = 'invite-unknown' | 'invite-consumed' | 'invite-expired' | 'invite-revoked' | 'guest-revoked' | 'email-unverified' | 'email-mismatch' | 'subject-mismatch' | 'subject-in-use';
/** `shareIds`: every share this redemption gives the guest, from the redeemed invite and the guest's other invites that were still live. */
export type RedeemResult = { status: 'ok'; guestId: string; inviteId: string; shareId: string; shareIds: string[] } | { status: 'refused'; reason: RedeemRefusal };

export type CreateInviteResult =
  | { status: 'ok'; token: string; guest: GuestRecord; invite: GuestInviteRecord }
  | { status: 'invalid-email' | 'guest-limit' };

export interface ResolvedGuestSession {
  sessionHash: string;
  sessionId: string;
  guestId: string;
  email: string;
  displayName: string;
  expiresAt: string;
  /** The rolling expiry moved on this use: the cookie's lifetime should move with it. */
  slid: boolean;
}

interface GuestRow {
  guest_id: string; email: string; display_name: string; sub: string | null; created_at: string; bound_at: string | null; last_seen_at: string | null; revoked_at: string | null;
}
interface InviteRow {
  invite_id: string; guest_id: string; email: string; share_id: string; created_at: string; expires_at: string; consumed_at: string | null; revoked_at: string | null;
}
interface SessionRow {
  session_hash: string; guest_id: string; csrf_hash: string; created_at: string; last_active_at: string; expires_at: string; revoked_at: string | null; user_agent: string | null; ip: string | null;
}

const GUEST_COLUMNS = 'guest_id, email, display_name, sub, created_at, bound_at, last_seen_at, revoked_at';
const INVITE_COLUMNS = 'invite_id, guest_id, email, share_id, created_at, expires_at, consumed_at, revoked_at';

const toGuest = (row: GuestRow): GuestRecord => ({
  guestId: row.guest_id, email: row.email, displayName: row.display_name, state: row.revoked_at !== null ? 'revoked' : row.sub !== null ? 'bound' : 'invited',
  createdAt: row.created_at, boundAt: row.bound_at, lastSeenAt: row.last_seen_at, revokedAt: row.revoked_at,
});

/** CSRF values are derived, not stored (like the owner's), with their own domain so the two can never be confused. */
export const deriveGuestCsrfToken = (db: Db, sessionHash: string): string => createHmac('sha256', csrfKey(db)).update(`guest:${sessionHash}`).digest('base64url');

function liveSessionRow(db: Db, sessionHash: string, now: number): (SessionRow & { email: string; display_name: string }) | undefined {
  const row = db.prepare(
    `SELECT s.session_hash, s.guest_id, s.csrf_hash, s.created_at, s.last_active_at, s.expires_at, s.revoked_at, s.user_agent, s.ip, g.email, g.display_name
     FROM guest_sessions s JOIN guests g ON g.guest_id = s.guest_id WHERE s.session_hash = ? AND g.revoked_at IS NULL AND g.sub IS NOT NULL`,
  ).get(sessionHash) as (SessionRow & { email: string; display_name: string }) | undefined;
  return row !== undefined && guestSessionState({ expiresAt: row.expires_at, revokedAt: row.revoked_at }, now) === 'live' ? row : undefined;
}

/** Verifies `X-DUDE-CSRF` against a guest session cookie, in constant time. */
export function verifyGuestCsrf(db: Db, cookieValue: string, header: string, now: number): boolean {
  if (!TOKEN.test(cookieValue) || header.length === 0 || header.length > 512) return false;
  const row = liveSessionRow(db, sha256Hex(cookieValue), now);
  if (row === undefined) return false;
  return timingSafeEqual(Buffer.from(sha256Hex(header), 'hex'), Buffer.from(row.csrf_hash, 'hex'));
}

export function createGuestStore(options: { db: Db; now?: () => number }) {
  const { db } = options;
  const now = options.now ?? Date.now;

  const guestById = (guestId: string): GuestRow | undefined => db.prepare(`SELECT ${GUEST_COLUMNS} FROM guests WHERE guest_id = ?`).get(guestId) as GuestRow | undefined;
  const inviteView = (row: InviteRow): GuestInviteRecord => ({
    inviteId: row.invite_id, guestId: row.guest_id, email: row.email, shareId: row.share_id,
    state: inviteState({ expiresAt: row.expires_at, consumedAt: row.consumed_at, revokedAt: row.revoked_at }, now()),
    createdAt: row.created_at, expiresAt: row.expires_at, consumedAt: row.consumed_at,
  });

  return {
    /**
     * A one-time, 7-day invite for an address and a share. An address that already has a live guest is that guest again (no new seat), and its earlier unused invites for the same share stop working.
     * The raw token is returned here only.
     */
    createInvite(input: { email: string; shareId: string; displayName?: string | undefined; ownerId: string; ip?: string | undefined }): CreateInviteResult {
      const email = cleanEmail(input.email);
      if (email === null) return { status: 'invalid-email' };
      const displayName = input.displayName?.trim().slice(0, SHARING_LIMITS.guestDisplayNameMaxLength);
      const at = now();
      const token = newToken();
      const inviteId = randomUUID();
      const result = transaction(db, () => {
        let guest = db.prepare(`SELECT ${GUEST_COLUMNS} FROM guests WHERE email = ? COLLATE NOCASE AND revoked_at IS NULL`).get(email) as GuestRow | undefined;
        if (guest === undefined) {
          const live = db.prepare('SELECT COUNT(*) AS n FROM guests WHERE revoked_at IS NULL').get() as { n: number | bigint };
          if (Number(live.n) >= SHARING_LIMITS.guests) return null;
          const guestId = randomUUID();
          db.prepare('INSERT INTO guests(guest_id, email, display_name, created_at) VALUES(?, ?, ?, ?)').run(guestId, email, displayName ?? '', iso(at));
          guest = guestById(guestId)!;
        } else if (displayName !== undefined) {
          db.prepare('UPDATE guests SET display_name = ? WHERE guest_id = ?').run(displayName, guest.guest_id);
          guest = guestById(guest.guest_id)!;
        }
        const replaced = db.prepare('UPDATE guest_invites SET revoked_at = ? WHERE guest_id = ? AND share_id = ? AND consumed_at IS NULL AND revoked_at IS NULL').run(iso(at), guest.guest_id, input.shareId);
        db.prepare('INSERT INTO guest_invites(invite_id, token_hash, guest_id, email, share_id, created_at, expires_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
          .run(inviteId, sha256Hex(token), guest.guest_id, email, input.shareId, iso(at), inviteExpiresAt(at));
        const invite = db.prepare(`SELECT ${INVITE_COLUMNS} FROM guest_invites WHERE invite_id = ?`).get(inviteId) as unknown as InviteRow;
        return { guest: toGuest(guest), invite: inviteView(invite), replaced: Number(replaced.changes) };
      });
      if (result === null) return { status: 'guest-limit' };
      const base = { actorKind: 'owner' as const, actorId: input.ownerId, ...(input.ip === undefined ? {} : { ip: input.ip }), now: at };
      if (result.replaced > 0) audit(db, { event: 'guest.invite-revoked', outcome: 'success', ...base, detail: { guestId: result.guest.guestId, shareId: input.shareId, invites: result.replaced } });
      audit(db, { event: 'guest.invited', outcome: 'success', ...base, detail: { guestId: result.guest.guestId, shareId: input.shareId, inviteId } });
      return { status: 'ok', token, guest: result.guest, invite: result.invite };
    },

    /** The invite a presented token names, only while it can still be redeemed. */
    findLiveInvite(token: string): GuestInviteRecord | null {
      if (!TOKEN.test(token)) return null;
      const row = db.prepare(`SELECT ${INVITE_COLUMNS} FROM guest_invites WHERE token_hash = ?`).get(sha256Hex(token)) as InviteRow | undefined;
      if (row === undefined || guestById(row.guest_id)?.revoked_at !== null) return null;
      const view = inviteView(row);
      return view.state === 'live' ? view : null;
    },

    /**
     * Spends the invite and binds the Google subject. A refusal spends nothing. The guest's other live invites are honoured, and so spent, with it; an expired or revoked one gives nothing. The caller adds the
     * guest to `shareIds`: a guest who has not signed in is a member of no share by invitation.
     */
    redeemInvite(inviteId: string, identity: GuestIdentity): RedeemResult {
      const at = now();
      return transaction(db, (): RedeemResult => {
        const refused = (reason: RedeemRefusal): RedeemResult => ({ status: 'refused', reason });
        const row = db.prepare(`SELECT ${INVITE_COLUMNS} FROM guest_invites WHERE invite_id = ?`).get(inviteId) as InviteRow | undefined;
        if (row === undefined) return refused('invite-unknown');
        const state = inviteView(row).state;
        if (state !== 'live') return refused(`invite-${state}`);
        const guest = guestById(row.guest_id);
        if (guest === undefined || guest.revoked_at !== null) return refused('guest-revoked');
        if (identity.emailVerifiedExactly !== true) return refused('email-unverified');
        if (identity.email === undefined || !sameGuestEmail(identity.email, row.email)) return refused('email-mismatch');
        if (guest.sub !== null && guest.sub !== identity.sub) return refused('subject-mismatch');
        const other = db.prepare("SELECT 1 AS x FROM guests WHERE provider = 'google' AND sub = ? AND revoked_at IS NULL AND guest_id <> ?").get(identity.sub, guest.guest_id);
        if (other !== undefined) return refused('subject-in-use');
        const spent = db.prepare('UPDATE guest_invites SET consumed_at = ? WHERE invite_id = ? AND consumed_at IS NULL AND revoked_at IS NULL').run(iso(at), inviteId);
        if (Number(spent.changes) !== 1) return refused('invite-consumed');
        db.prepare("UPDATE guests SET provider = 'google', sub = ?, bound_at = COALESCE(bound_at, ?), hd = ?, last_seen_at = ? WHERE guest_id = ?")
          .run(identity.sub, iso(at), identity.hd ?? null, iso(at), guest.guest_id);
        const others = db.prepare('SELECT share_id FROM guest_invites WHERE guest_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?').all(guest.guest_id, iso(at)) as unknown as Array<{ share_id: string }>;
        db.prepare('UPDATE guest_invites SET consumed_at = ? WHERE guest_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?').run(iso(at), guest.guest_id, iso(at));
        return { status: 'ok', guestId: guest.guest_id, inviteId, shareId: row.share_id, shareIds: [...new Set([row.share_id, ...others.map((other) => other.share_id)])] };
      });
    },

    /** Whether a session resolved earlier is still live (not revoked or expired, its guest not removed). Moves no expiry: for an answer that is still being sent. */
    isSessionLive(sessionHash: string): boolean {
      return liveSessionRow(db, sessionHash, now()) !== undefined;
    },

    /** A returning guest is matched on `sub` only; the address is not consulted. */
    findBySubject(sub: string): GuestRecord | null {
      const row = db.prepare(`SELECT ${GUEST_COLUMNS} FROM guests WHERE provider = 'google' AND sub = ? AND revoked_at IS NULL`).get(sub) as GuestRow | undefined;
      return row === undefined ? null : toGuest(row);
    },

    listGuests(): Array<GuestRecord & { liveSessions: number }> {
      const rows = db.prepare(`SELECT ${GUEST_COLUMNS} FROM guests ORDER BY created_at, guest_id`).all() as unknown as GuestRow[];
      const count = db.prepare('SELECT COUNT(*) AS n FROM guest_sessions WHERE guest_id = ? AND revoked_at IS NULL AND expires_at > ?');
      return rows.map((row) => ({ ...toGuest(row), liveSessions: row.revoked_at !== null ? 0 : Number((count.get(row.guest_id, iso(now())) as { n: number | bigint }).n) }));
    },

    listInvites(): GuestInviteRecord[] {
      return (db.prepare(`SELECT ${INVITE_COLUMNS} FROM guest_invites ORDER BY created_at, invite_id`).all() as unknown as InviteRow[]).map(inviteView);
    },

    /** Ends the guest: unused invites and every session stop at once. Null when unknown or already revoked. */
    revokeGuest(guestId: string, actor: { ownerId: string; ip?: string | undefined }): { sessions: number; invites: number } | null {
      const at = now();
      const result = transaction(db, () => {
        const changed = db.prepare('UPDATE guests SET revoked_at = ? WHERE guest_id = ? AND revoked_at IS NULL').run(iso(at), guestId);
        if (Number(changed.changes) !== 1) return null;
        const invites = db.prepare('UPDATE guest_invites SET revoked_at = ? WHERE guest_id = ? AND consumed_at IS NULL AND revoked_at IS NULL').run(iso(at), guestId);
        const sessions = db.prepare('UPDATE guest_sessions SET revoked_at = ? WHERE guest_id = ? AND revoked_at IS NULL').run(iso(at), guestId);
        return { sessions: Number(sessions.changes), invites: Number(invites.changes) };
      });
      if (result !== null) audit(db, { event: 'guest.revoked', outcome: 'success', actorKind: 'owner', actorId: actor.ownerId, ...(actor.ip === undefined ? {} : { ip: actor.ip }), detail: { guestId, ...result }, now: at });
      return result;
    },

    getGuest(guestId: string): (GuestRecord & { liveSessions: number }) | null {
      const row = guestById(guestId);
      if (row === undefined) return null;
      const count = db.prepare('SELECT COUNT(*) AS n FROM guest_sessions WHERE guest_id = ? AND revoked_at IS NULL AND expires_at > ?').get(guestId, iso(now())) as { n: number | bigint };
      return { ...toGuest(row), liveSessions: row.revoked_at !== null ? 0 : Number(count.n) };
    },

    /**
     * Stops one unused invite. `changed` is false when it was already stopped; a redeemed invite is `consumed` and left alone. `bound` says whether the guest has ever signed in: an unbound one gets nothing
     * from the share this invite was for, so the caller removes that membership.
     */
    revokeInvite(inviteId: string, actor: { ownerId: string; ip?: string | undefined }): { status: 'not-found' | 'consumed' } | { status: 'ok'; invite: GuestInviteRecord; changed: boolean; bound: boolean } {
      const at = now();
      const row = (): InviteRow | undefined => db.prepare(`SELECT ${INVITE_COLUMNS} FROM guest_invites WHERE invite_id = ?`).get(inviteId) as InviteRow | undefined;
      const found = row();
      if (found === undefined) return { status: 'not-found' };
      if (found.consumed_at !== null) return { status: 'consumed' };
      const changed = Number(db.prepare('UPDATE guest_invites SET revoked_at = ? WHERE invite_id = ? AND consumed_at IS NULL AND revoked_at IS NULL').run(iso(at), inviteId).changes) === 1;
      if (changed) audit(db, { event: 'guest.invite-revoked', outcome: 'success', actorKind: 'owner', actorId: actor.ownerId, ...(actor.ip === undefined ? {} : { ip: actor.ip }), detail: { guestId: found.guest_id, shareId: found.share_id, invites: 1 }, now: at });
      return { status: 'ok', invite: inviteView(row()!), changed, bound: guestById(found.guest_id)?.sub != null };
    },

    /** Signs a guest out everywhere (the guest stays and can sign in again). */
    revokeAllSessions(guestId: string, actor: { ownerId: string; ip?: string | undefined }): number {
      const at = now();
      const sessions = Number(db.prepare('UPDATE guest_sessions SET revoked_at = ? WHERE guest_id = ? AND revoked_at IS NULL').run(iso(at), guestId).changes);
      if (sessions > 0) audit(db, { event: 'guest.session-revoked', outcome: 'success', actorKind: 'owner', actorId: actor.ownerId, ...(actor.ip === undefined ? {} : { ip: actor.ip }), detail: { guestId, sessions }, now: at });
      return sessions;
    },

    /** Every guest session, for "Pause all sharing" and a reactivated Hub; the caller audits. */
    closeAllSessions(): number {
      return Number(db.prepare('UPDATE guest_sessions SET revoked_at = ? WHERE revoked_at IS NULL').run(iso(now())).changes);
    },

    /** A new rolling session; the raw token and CSRF value are returned here only. Dead sessions of the same guest are dropped. */
    createSession(guestId: string, request: { userAgent?: string | undefined; ip?: string | undefined } = {}): { token: string; csrfToken: string; sessionId: string; expiresAt: string } {
      const at = now();
      const token = newToken();
      const sessionHash = sha256Hex(token);
      const csrfToken = deriveGuestCsrfToken(db, sessionHash);
      const expiresAt = guestSessionExpiresAt(at);
      db.prepare('DELETE FROM guest_sessions WHERE guest_id = ? AND (revoked_at IS NOT NULL OR expires_at <= ?)').run(guestId, iso(at));
      db.prepare('INSERT INTO guest_sessions(session_hash, guest_id, csrf_hash, created_at, last_active_at, expires_at, user_agent, ip) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
        .run(sessionHash, guestId, sha256Hex(csrfToken), iso(at), iso(at), expiresAt, request.userAgent ? request.userAgent.slice(0, USER_AGENT_MAX) : null, maskAddress(db, request.ip) ?? null);
      db.prepare('UPDATE guests SET last_seen_at = ? WHERE guest_id = ?').run(iso(at), guestId);
      return { token, csrfToken, sessionId: publicId(sessionHash), expiresAt };
    },

    /** The live session behind a raw cookie value; a use moves the 30-day expiry (written at most once a minute). */
    resolveSession(token: string): ResolvedGuestSession | null {
      if (!TOKEN.test(token)) return null;
      const at = now();
      const row = liveSessionRow(db, sha256Hex(token), at);
      if (row === undefined) return null;
      const slid = at - Date.parse(row.last_active_at) >= SLIDE_MIN_INTERVAL_MS;
      const expiresAt = slid ? guestSessionExpiresAt(at) : row.expires_at;
      if (slid) {
        db.prepare('UPDATE guest_sessions SET last_active_at = ?, expires_at = ? WHERE session_hash = ? AND revoked_at IS NULL').run(iso(at), expiresAt, row.session_hash);
        db.prepare('UPDATE guests SET last_seen_at = ? WHERE guest_id = ?').run(iso(at), row.guest_id);
      }
      return { sessionHash: row.session_hash, sessionId: publicId(row.session_hash), guestId: row.guest_id, email: row.email, displayName: row.display_name, expiresAt, slid };
    },

    /** A guest's live sessions as the owner sees them (never a hash). */
    listSessions(guestId: string): GuestSessionView[] {
      const rows = db.prepare('SELECT * FROM guest_sessions WHERE guest_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at, session_hash').all(guestId, iso(now())) as unknown as SessionRow[];
      return rows.map((r) => ({ sessionId: publicId(r.session_hash), createdAt: r.created_at, lastActiveAt: r.last_active_at, expiresAt: r.expires_at, userAgent: r.user_agent, ip: r.ip }));
    },

    /** Revokes one live session by its public id: by the owner, or by the guest signing out. */
    revokeSession(guestId: string, sessionId: string, actor: { kind: 'owner' | 'guest'; id: string; ip?: string | undefined }): boolean {
      const at = now();
      const found = (db.prepare('SELECT session_hash FROM guest_sessions WHERE guest_id = ? AND revoked_at IS NULL').all(guestId) as Array<{ session_hash: string }>).find((r) => publicId(r.session_hash) === sessionId);
      if (found === undefined) return false;
      db.prepare('UPDATE guest_sessions SET revoked_at = ? WHERE session_hash = ?').run(iso(at), found.session_hash);
      audit(db, { event: 'guest.session-revoked', outcome: 'success', actorKind: actor.kind, actorId: actor.id, ...(actor.ip === undefined ? {} : { ip: actor.ip }), detail: { guestId, sessionId }, now: at });
      return true;
    },
  };
}

export type GuestStore = ReturnType<typeof createGuestStore>;
