import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PublicVisit, PublicVisits } from '../../savesphere/sharing/link-visits.js';
import { parseCookies, publicVisitCookieName } from '../../security/cookies.js';
import { envelope } from '../../server/errors.js';
import { SHARING_OFF_MESSAGE } from '../guest/guest-auth.js';

/**
 * `requirePublicVisit` (32-SS6, Milestone 1061, PD-270, PD-277): the ONLY resolver of a public visitor, for routes under `/api/v1/public/links/:linkId/`. It reads that link's visit cookie and nothing else:
 * an owner or guest cookie in the same browser is ignored, and any `Authorization` header is refused. Asked on every request, so revocation, expiry and the view limit take effect on the next one; an answer
 * that keeps sending must also ask `visits.isLive` as it goes.
 */
declare module 'fastify' {
  interface FastifyRequest { publicVisit?: PublicVisit }
}

export function createRequirePublicVisit(options: { visits: PublicVisits; sharingActive: () => boolean }) {
  return async function requirePublicVisit(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    const refuse = (status: 400 | 401 | 403, message: string): FastifyReply =>
      reply.code(status).type('application/json').header('Cache-Control', 'no-store').send(envelope(status === 400 ? 'bad-request' : status === 403 ? 'forbidden' : 'unauthorized', message));
    const { linkId } = request.params as { linkId: string };
    const cookies = parseCookies(request.headers.cookie);
    const name = publicVisitCookieName(linkId);
    if (cookies.duplicates.has(name)) return refuse(400, 'The request is not valid.');
    const token = cookies.values.get(name);
    if (request.headers.authorization !== undefined || token === undefined) return refuse(401, 'Open the link again.');
    if (!options.sharingActive()) return refuse(403, SHARING_OFF_MESSAGE);
    const visit = options.visits.resolve(linkId, token);
    if (visit === null) return refuse(401, 'Open the link again.');
    request.publicVisit = visit;
    return undefined;
  };
}
