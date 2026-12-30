import type { FastifyInstance, FastifyReply } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { ErrorEnvelope, HUB_PUBLIC_PATHS, PublicLinkOpenRequest, PublicLinkOpenResponse, PublicLinkVisit, PublicLinkVisitParams } from '@dude-devtools/contracts/hub';
import { SHARING_LIMITS } from '@dude-devtools/savesphere';
import { SHARING_OFF_MESSAGE } from '../../auth/guest/guest-auth.js';
import { createRequirePublicVisit } from '../../auth/public/require-visit.js';
import type { PublicVisit, PublicVisits } from '../../savesphere/sharing/link-visits.js';
import { parseCookies, publicVisitCookie, publicVisitCookieName } from '../../security/cookies.js';
import { tooMany } from '../../security/rate-limit.js';
import { lockedReply } from '../../security/throttle.js';
import { envelope } from '../errors.js';

/**
 * The anonymous public-link routes (32-SS6, Milestone 1061, PD-270, PD-277). Contracts: `public-link.schema.ts`.
 *
 * Credential types: `open` none (allowlisted); `visit` the link's visit cookie (`requirePublicVisit`). Unknown, expired, revoked, used-up and unreachable links answer one 404. Nothing here logs or audits a
 * token, a password or a cookie; `link-visits.ts` owns the counting and the bounded audit rows. The token arrives in the body only.
 */
export const PUBLIC_LINK_UNAVAILABLE_MESSAGE = 'This link is not available.';

export function registerPublicLinkRoutes(app: FastifyInstance, options: { visits: PublicVisits; sharingActive: () => boolean }): void {
  const { visits, sharingActive } = options;
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const requireVisit = createRequirePublicVisit(options);
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const missing = (reply: FastifyReply): FastifyReply => reply.code(404).send(envelope('not-found', PUBLIC_LINK_UNAVAILABLE_MESSAGE));
  const view = (visit: PublicVisit) => ({ linkId: visit.linkId, expiresAt: visit.expiresAt, hideDownloads: visit.hideDownloads });
  const errors = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 423: ErrorEnvelope, 429: ErrorEnvelope };

  typed.post(
    HUB_PUBLIC_PATHS.open,
    { config: { credentialless: true, publicOpen: true }, schema: { body: PublicLinkOpenRequest, response: { 200: PublicLinkOpenResponse, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      if (request.headers.authorization !== undefined) return reply.code(401).send(envelope('unauthorized', 'No credential is used here.'));
      const cookies = parseCookies(request.headers.cookie);
      const { token, password } = request.body;
      const result = await visits.open({
        token, password, ip: request.ip || 'unknown',
        heldVisit: (linkId) => (cookies.duplicates.has(publicVisitCookieName(linkId)) ? undefined : cookies.values.get(publicVisitCookieName(linkId))),
      });
      switch (result.status) {
        case 'off': return reply.code(403).send(envelope('forbidden', SHARING_OFF_MESSAGE));
        case 'locked': return lockedReply(reply, result.retryAfterMs);
        case 'busy': return tooMany(reply, 2);
        case 'unavailable': return missing(reply);
        case 'wrong-password': return reply.code(403).send(envelope('forbidden', 'The password is not correct.'));
        case 'password-required': return reply.code(200).send({ status: 'password-required' });
        default: {
          if (result.token !== undefined) void reply.header('Set-Cookie', publicVisitCookie(result.visit.linkId, result.token, SHARING_LIMITS.publicVisitTtlMs / 1000));
          return reply.code(200).send({ status: 'open', visit: view(result.visit) });
        }
      }
    },
  );

  typed.get(
    HUB_PUBLIC_PATHS.visit,
    { preHandler: requireVisit, schema: { params: PublicLinkVisitParams, response: { 200: PublicLinkVisit, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const visit = request.publicVisit!;
      return visits.reaches(visit.linkId) ? reply.code(200).send(view(visit)) : missing(reply);
    },
  );
}
