import type { FastifyReply, FastifyRequest } from 'fastify';
import { guestCookie, GUEST_COOKIE, parseCookies } from '../../security/cookies.js';
import { tooMany } from '../../security/rate-limit.js';
import type { RateLimiter } from '../../security/rate-limit.js';
import { envelope } from '../../server/errors.js';
import { SHARING_LIMITS } from '@dude-devtools/savesphere';
import type { GuestStore, ResolvedGuestSession } from './guest-store.js';

/**
 * `requireGuest` (32-SS6, Milestone 1055, PD-270): the ONLY resolver of a guest principal, for routes under `/api/v1/guest/`. It reads the `__Host-dude_guest` cookie and nothing else: an owner cookie in the
 * same browser is ignored, and any `Authorization` header is refused. It never sets `request.owner`, and no owner resolver reads this cookie. CSRF and Origin are the request guard's.
 */
export const SHARING_OFF_MESSAGE = 'Sharing is not turned on.';

declare module 'fastify' {
  interface FastifyRequest { guest?: ResolvedGuestSession }
}

export interface RequireGuestOptions {
  store: GuestStore;
  sharingActive: () => boolean;
  limiter: RateLimiter;
  /** Sign-out only: ending a session stays possible while sharing is off or paused. */
  allowInactive?: boolean;
}

export function createRequireGuest(options: RequireGuestOptions) {
  return async function requireGuest(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    const refuse = (status: 400 | 401 | 403, message: string): FastifyReply =>
      reply.code(status).type('application/json').header('Cache-Control', 'no-store').send(envelope(status === 400 ? 'bad-request' : status === 403 ? 'forbidden' : 'unauthorized', message));
    const cookies = parseCookies(request.headers.cookie);
    if (cookies.duplicates.has(GUEST_COOKIE)) return refuse(400, 'The request is not valid.');
    const token = cookies.values.get(GUEST_COOKIE);
    if (request.headers.authorization !== undefined || token === undefined) return refuse(401, 'Authentication is required.');
    const session = options.store.resolveSession(token);
    if (session === null) return refuse(401, 'Authentication is required.');
    if (options.allowInactive !== true && !options.sharingActive()) return refuse(403, SHARING_OFF_MESSAGE);
    const wait = options.limiter.checkGuest(session.guestId);
    if (wait > 0) return tooMany(reply, wait);
    request.guest = session;
    if (session.slid) void reply.header('Set-Cookie', guestCookie(token, SHARING_LIMITS.guestSessionTtlMs / 1000));
    return undefined;
  };
}
