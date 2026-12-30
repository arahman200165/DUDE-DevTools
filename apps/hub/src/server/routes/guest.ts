import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Db } from '@dude-devtools/sqlite-store';
import {
  ErrorEnvelope, GuestInviteStartRequest, GuestSessionResponse, GuestSignInStartRequest, GuestStartResponse, HUB_GUEST_APP_PAGE, HUB_GUEST_PATHS, HUB_GUEST_SIGN_IN_QUERY, OkResponse,
} from '@dude-devtools/contracts/hub';
import type { HubGuestSignInResult } from '@dude-devtools/contracts/hub';
import { SHARING_LIMITS } from '@dude-devtools/savesphere';
import { SHARING_OFF_MESSAGE, createRequireGuest } from '../../auth/guest/guest-auth.js';
import { deriveGuestCsrfToken } from '../../auth/guest/guest-store.js';
import type { GuestStore } from '../../auth/guest/guest-store.js';
import type { OidcClient, BeginInput } from '../../auth/oidc/client.js';
import { OIDC_FLOW_TTL_MS } from '../../auth/oidc/constants.js';
import type { GuestFlowPurpose } from '../../auth/oidc/flows.js';
import type { VerifiedIdentity } from '../../auth/oidc/verify-id-token.js';
import { audit } from '../../security/audit.js';
import { clearedGuestCookie, clearedGuestFlowCookie, guestCookie, guestFlowCookie, guestFlowCookieName } from '../../security/cookies.js';
import type { RateLimiter } from '../../security/rate-limit.js';
import { checkThrottleKeys, lockedReply, recordFailureKeys, recordSuccessKeys, throttleKeys } from '../../security/throttle.js';
import { envelope } from '../errors.js';
import { OIDC_UNAVAILABLE_MESSAGE } from './oidc.js';

/**
 * Guest sign-in and sessions (32-SS6, Milestone 1055, PD-269, PD-270). Contracts: `@dude-devtools/contracts/hub` `guest-auth.schema.ts`.
 *
 * Credential types: the two `start` routes none (allowlisted); `session` and `sign-out` the guest cookie (`requireGuest`). The Google callback is the owner flow's one route (`routes/oidc.ts`), which hands
 * the `invite` and `guest` purposes to `createGuestCallback` here: nothing on this side can create an owner session. Both starts and the callback refuse unless sharing is active. Failures are counted per
 * address in the `guest` throttle kind (never a global key, never the owner's kinds) and toward the automatic IP block; no token or address is ever logged or audited.
 *
 * A guest flow is bound to the browser that started it: each start sets a `__Host-` cookie holding a fresh random value, named from the flow's state, and the flow row keeps its hash. The callback refuses a
 * guest flow without the matching cookie before it spends anything, so a callback address handed to another browser signs nobody in. Two tabs each have their own cookie.
 */

const INVITE_REFUSED_MESSAGE = 'This invitation is not valid or has expired. Ask for a new one.';

const ipOf = (request: FastifyRequest): string => request.ip || 'unknown';
const userAgentOf = (request: FastifyRequest): string | undefined => {
  const value = request.headers['user-agent'];
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 256) : undefined;
};
const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
const subjectTag = (sub: string): string => createHash('sha256').update(`google:${sub}`).digest('hex').slice(0, 12);
const redirectTo = (reply: FastifyReply, location: string): FastifyReply => reply.code(302).header('Location', location).header('Cache-Control', 'no-store').send();
const failedRedirect = (result: HubGuestSignInResult): string => `${HUB_GUEST_APP_PAGE}?${HUB_GUEST_SIGN_IN_QUERY}=${result}`;

export interface GuestCallbackOptions {
  db: Db;
  now: () => number;
  store: GuestStore;
  sharingActive: () => boolean;
  /** Adds a guest who has just redeemed to the shares their invites named (`savesphere.db`; a share that is gone or revoked is skipped). */
  joinShares: (guestId: string, shareIds: readonly string[]) => void;
}

/** What the callback does with a guest flow. Every answer is a redirect to the guest app's page. */
export interface GuestCallback {
  /**
   * Before a guest flow's code or error is looked at: the address is not locked out and this browser started the flow. Returns the refusal it sent, or undefined to carry on. Clears the flow's cookie
   * either way, spends neither the flow nor the invite.
   */
  admit(request: FastifyRequest, reply: FastifyReply, flow: { state: string; purpose: GuestFlowPurpose; browserHash: string | null }): FastifyReply | undefined;
  /** For a `state` no flow is known by any more: the refusal sent if this browser holds a guest binding for it, else undefined (not a guest callback). */
  orphaned(request: FastifyRequest, reply: FastifyReply, state: string): FastifyReply | undefined;
  /** A refusal that happened before an identity was verified; `count` is false when the person just cancelled. */
  failed(request: FastifyRequest, reply: FastifyReply, purpose: GuestFlowPurpose, reason: string, count?: boolean): FastifyReply;
  unavailable(reply: FastifyReply): FastifyReply;
  verified(request: FastifyRequest, reply: FastifyReply, flow: { purpose: GuestFlowPurpose; inviteId: string | null }, identity: VerifiedIdentity): FastifyReply;
}

export function createGuestCallback(options: GuestCallbackOptions): GuestCallback {
  const { db, now, store } = options;

  const failed: GuestCallback['failed'] = (request, reply, purpose, reason, count = true) => {
    const ip = ipOf(request);
    if (count) recordFailureKeys(db, throttleKeys.guest(ip), now());
    audit(db, { event: 'guest.refused', outcome: 'denied', actorKind: 'anonymous', ip, detail: { purpose, reason }, now: now() });
    return redirectTo(reply, failedRedirect('failed'));
  };

  const takeBinding = (request: FastifyRequest, reply: FastifyReply, state: string): string | undefined => {
    const name = guestFlowCookieName(state);
    const value = request.guestFlowCookies?.get(name);
    if (value !== undefined) void reply.header('Set-Cookie', clearedGuestFlowCookie(name));
    return value;
  };
  const refuseBrowser = (request: FastifyRequest, reply: FastifyReply, purpose: GuestFlowPurpose | 'unknown', reason: string): FastifyReply => {
    const ip = ipOf(request);
    recordFailureKeys(db, throttleKeys.guest(ip), now());
    audit(db, { event: 'guest.refused', outcome: 'denied', actorKind: 'anonymous', ip, detail: { purpose, reason }, now: now() });
    return redirectTo(reply, failedRedirect('retry'));
  };

  return {
    admit(request, reply, flow) {
      const binding = takeBinding(request, reply, flow.state);
      if (!checkThrottleKeys(db, throttleKeys.guest(ipOf(request)), now()).allowed) return redirectTo(reply, failedRedirect('locked'));
      const matches = binding !== undefined && flow.browserHash !== null && timingSafeEqual(Buffer.from(sha256Hex(binding), 'hex'), Buffer.from(flow.browserHash, 'hex'));
      return matches ? undefined : refuseBrowser(request, reply, flow.purpose, 'browser-mismatch');
    },
    orphaned(request, reply, state) {
      return takeBinding(request, reply, state) === undefined ? undefined : refuseBrowser(request, reply, 'unknown', 'flow-gone');
    },
    failed,
    unavailable: (reply) => redirectTo(reply, failedRedirect('unavailable')),
    verified(request, reply, flow, identity) {
      const ip = ipOf(request);
      const keys = throttleKeys.guest(ip);
      const refuse = (reason: string, count: boolean): void => {
        if (count) recordFailureKeys(db, keys, now());
        audit(db, { event: 'guest.refused', outcome: 'denied', actorKind: 'anonymous', ip, detail: { purpose: flow.purpose, reason, subjectTag: subjectTag(identity.sub) }, now: now() });
      };
      if (!options.sharingActive()) { refuse('sharing-off', false); return redirectTo(reply, failedRedirect('unavailable')); }

      let guestId: string;
      let inviteId: string | undefined;
      switch (flow.purpose) {
        case 'invite': {
          const redeemed = flow.inviteId === null ? { status: 'refused' as const, reason: 'invite-unknown' as const } : store.redeemInvite(flow.inviteId, identity);
          if (redeemed.status !== 'ok') { refuse(redeemed.reason, true); return redirectTo(reply, failedRedirect('failed')); }
          guestId = redeemed.guestId;
          inviteId = redeemed.inviteId;
          // After the invite is spent: a failure here leaves the guest with less, never more (the owner can add them to the share).
          options.joinShares(guestId, redeemed.shareIds);
          break;
        }
        case 'guest': {
          const guest = store.findBySubject(identity.sub);
          if (guest === null) { refuse('unknown-account', true); return redirectTo(reply, failedRedirect('failed')); }
          guestId = guest.guestId;
          break;
        }
        default: {
          const unknown: never = flow.purpose;
          throw new Error(`Not a guest flow: "${String(unknown)}".`);
        }
      }

      recordSuccessKeys(db, keys);
      const session = store.createSession(guestId, { userAgent: userAgentOf(request), ip });
      audit(db, {
        event: flow.purpose === 'invite' ? 'guest.redeemed' : 'guest.signed-in', outcome: 'success', actorKind: 'guest', actorId: guestId, ip,
        detail: { sessionId: session.sessionId, ...(inviteId === undefined ? {} : { inviteId }) }, now: now(),
      });
      void reply.header('Set-Cookie', guestCookie(session.token, SHARING_LIMITS.guestSessionTtlMs / 1000));
      return redirectTo(reply, HUB_GUEST_APP_PAGE);
    },
  };
}

export interface GuestRouteOptions extends Omit<GuestCallbackOptions, 'joinShares'> {
  oidc: OidcClient;
  limiter: RateLimiter;
}

export function registerGuestRoutes(app: FastifyInstance, options: GuestRouteOptions): void {
  const { db, now, oidc, store, sharingActive, limiter } = options;
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const requireGuest = createRequireGuest({ store, sharingActive, limiter });
  const requireGuestForSignOut = createRequireGuest({ store, sharingActive, limiter, allowInactive: true });
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const off = (reply: FastifyReply): FastifyReply => reply.code(403).send(envelope('forbidden', SHARING_OFF_MESSAGE));

  const begin = async (reply: FastifyReply, input: BeginInput): Promise<FastifyReply> => {
    const binding = randomBytes(32).toString('base64url');
    const started = await oidc.begin({ ...input, browserHash: sha256Hex(binding), returnTo: HUB_GUEST_APP_PAGE });
    if (started.status !== 'ok') return reply.code(503).send(envelope('oidc-unavailable', OIDC_UNAVAILABLE_MESSAGE));
    const state = new URL(started.authorizationUrl).searchParams.get('state') ?? '';
    void reply.header('Set-Cookie', guestFlowCookie(guestFlowCookieName(state), binding, OIDC_FLOW_TTL_MS / 1000));
    return reply.code(200).send({ authorizationUrl: started.authorizationUrl, expiresAt: started.expiresAt });
  };
  const startResponses = { 200: GuestStartResponse, 400: ErrorEnvelope, 403: ErrorEnvelope, 423: ErrorEnvelope, 503: ErrorEnvelope };

  typed.post(
    HUB_GUEST_PATHS.inviteStart,
    { config: { credentialless: true, guestSignIn: true }, schema: { body: GuestInviteStartRequest, response: startResponses } },
    async (request, reply) => {
      nostore(reply);
      // Before the token is looked at, so a Hub that is not sharing answers every token alike.
      if (!sharingActive()) return off(reply);
      const ip = ipOf(request);
      const keys = throttleKeys.guest(ip);
      const decision = checkThrottleKeys(db, keys, now());
      if (!decision.allowed) return lockedReply(reply, decision.retryAfterMs);
      const invite = store.findLiveInvite(request.body.inviteToken);
      if (invite === null) {
        recordFailureKeys(db, keys, now());
        audit(db, { event: 'guest.refused', outcome: 'denied', actorKind: 'anonymous', ip, detail: { purpose: 'invite', reason: 'invite-invalid' }, now: now() });
        return reply.code(403).send(envelope('forbidden', INVITE_REFUSED_MESSAGE));
      }
      return begin(reply, { purpose: 'invite', inviteId: invite.inviteId, address: ip });
    },
  );

  typed.post(
    HUB_GUEST_PATHS.signInStart,
    { config: { credentialless: true, guestSignIn: true }, schema: { body: GuestSignInStartRequest, response: startResponses } },
    async (request, reply) => {
      nostore(reply);
      if (!sharingActive()) return off(reply);
      const decision = checkThrottleKeys(db, throttleKeys.guest(ipOf(request)), now());
      if (!decision.allowed) return lockedReply(reply, decision.retryAfterMs);
      return begin(reply, { purpose: 'guest', address: ipOf(request) });
    },
  );

  typed.get(
    HUB_GUEST_PATHS.session,
    { preHandler: requireGuest, schema: { response: { 200: GuestSessionResponse, 401: ErrorEnvelope, 403: ErrorEnvelope } } },
    async (request, reply) => {
      nostore(reply);
      const guest = request.guest!;
      return reply.code(200).send({ guest: { displayName: guest.displayName, email: guest.email }, csrfToken: deriveGuestCsrfToken(db, guest.sessionHash), expiresAt: guest.expiresAt });
    },
  );

  typed.post(
    HUB_GUEST_PATHS.signOut,
    { preHandler: requireGuestForSignOut, schema: { response: { 200: OkResponse, 401: ErrorEnvelope, 403: ErrorEnvelope } } },
    async (request, reply) => {
      nostore(reply);
      const guest = request.guest!;
      store.revokeSession(guest.guestId, guest.sessionId, { kind: 'guest', id: guest.guestId, ip: ipOf(request) });
      // Replaces the refreshed cookie `requireGuest` may have set.
      reply.removeHeader('Set-Cookie');
      void reply.header('Set-Cookie', clearedGuestCookie());
      return reply.code(200).send({ ok: true });
    },
  );
}
