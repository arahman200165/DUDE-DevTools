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

/** A public link (PD-277). `exhausted`: every view its limit allows has been taken, so nobody new gets in. */
export type PublicLinkState = 'live' | 'expired' | 'exhausted' | 'revoked';

export interface PublicLinkLifetime {
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly viewLimit: number | null;
  readonly viewCount: number;
}

export function publicLinkState(link: PublicLinkLifetime, now: number): PublicLinkState {
  const state = shareState(link, now);
  if (state !== 'live') return state;
  return link.viewLimit !== null && !(link.viewCount < link.viewLimit) ? 'exhausted' : 'live';
}

/**
 * Whether an already admitted visit still stands: the visit is unexpired, the link is neither revoked nor expired, and the visit's place in the view count (`viewNo`, from 1) is within the limit as it is now,
 * so lowering the limit ends the visits above it while the visit that took the last view carries on.
 */
export function publicVisitAllowed(link: PublicLinkLifetime, visit: { readonly viewNo: number; readonly expiresAt: string }, now: number): boolean {
  return shareState(link, now) === 'live' && !passed(visit.expiresAt, now) && (link.viewLimit === null || visit.viewNo <= link.viewLimit);
}

/** Days from `now`: omitted is the 30-day default, null is never. Null is also never the answer to an omission. */
export function publicLinkExpiresAt(days: number | null | undefined, now: number): string | null {
  if (days === null) return null;
  return new Date(now + (days === undefined ? SHARING_LIMITS.publicLinkDefaultTtlMs : days * 24 * 60 * 60_000)).toISOString();
}
