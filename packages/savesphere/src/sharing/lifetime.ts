import { SHARING_LIMITS } from './limits.js';

/**
 * Expiry of shares, invites and guest sessions (PD-269, PD-271). Timestamps are ISO-8601 text as the Hub stores them and `now` (epoch milliseconds) is always passed in. A timestamp that cannot be read
 * counts as expired.
 */
export type ShareState = 'live' | 'expired' | 'revoked';
export type InviteState = 'live' | 'consumed' | 'expired' | 'revoked';

/** Expired from the instant itself. */
const passed = (expiresAt: string, now: number): boolean => !(Date.parse(expiresAt) > now);

/** A share with a null expiry never expires. */
export function shareState(share: { readonly expiresAt: string | null; readonly revokedAt: string | null }, now: number): ShareState {
  if (share.revokedAt !== null) return 'revoked';
  if (share.expiresAt === null) return 'live';
  return passed(share.expiresAt, now) ? 'expired' : 'live';
}

/** An invite is one-time and always expires. */
export function inviteState(invite: { readonly expiresAt: string; readonly consumedAt: string | null; readonly revokedAt: string | null }, now: number): InviteState {
  if (invite.revokedAt !== null) return 'revoked';
  if (invite.consumedAt !== null) return 'consumed';
  return passed(invite.expiresAt, now) ? 'expired' : 'live';
}

export function guestSessionState(session: { readonly expiresAt: string; readonly revokedAt: string | null }, now: number): ShareState {
  if (session.revokedAt !== null) return 'revoked';
  return passed(session.expiresAt, now) ? 'expired' : 'live';
}

export const inviteExpiresAt = (now: number): string => new Date(now + SHARING_LIMITS.inviteTtlMs).toISOString();

/** The rolling expiry: call it again on each use. */
export const guestSessionExpiresAt = (now: number): string => new Date(now + SHARING_LIMITS.guestSessionTtlMs).toISOString();
