import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * Public links, the ANONYMOUS side (32-SS6, Milestone 1061; PD-270, PD-277, PD-281). A visitor has no account. Public routes are under `/api/v1/public/` and nowhere else.
 *
 * Credential types, route by route:
 * - `POST /public/open`                none (rate limited): exchanges a link's token, and its password when it has one, for a visit. The token travels in the BODY only, never in a path or query. A visit is
 *   the cookie `__Host-dude_visit_<linkId>` (one per link, 1 hour, not extended by use) and counts one view; opening again while it lives counts nothing.
 * - `GET  /public/links/:linkId/visit` that visit cookie: whether the visit still stands. Every later public read is under `/public/links/:linkId/` with the same cookie.
 *
 * A link that is unknown, expired, revoked, out of views or whose target is gone answers one 404. While sharing is off or paused every route answers 403. Too many password attempts answer 423.
 */
export const HUB_PUBLIC_PATH_PREFIX = '/api/v1/public/';
export const HUB_PUBLIC_PATHS = {
  open: '/api/v1/public/open',
  visit: '/api/v1/public/links/:linkId/visit',
} as const;
export const publicLinkVisitPath = (linkId: string): string => HUB_PUBLIC_PATHS.visit.replace(':linkId', encodeURIComponent(linkId));

/** The public page (it arrives with Milestone 1065): a link is `<origin>/s/#<token>`. */
export const HUB_PUBLIC_LINK_PAGE = '/s/';

const closed = { additionalProperties: false } as const;
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });

export const PublicLinkOpenRequest = Type.Object({
  token: Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' }),
  password: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
}, closed);
export type PublicLinkOpenRequest = Static<typeof PublicLinkOpenRequest>;

export const PublicLinkVisit = Type.Object({
  linkId: Id,
  /** When this visit ends. */
  expiresAt: Type.String({ minLength: 1, maxLength: 40 }),
  hideDownloads: Type.Boolean(),
}, closed);
export type PublicLinkVisit = Static<typeof PublicLinkVisit>;

export const PublicLinkOpenResponse = Type.Union([
  Type.Object({ status: Type.Literal('password-required') }, closed),
  Type.Object({ status: Type.Literal('open'), visit: PublicLinkVisit }, closed),
]);
export type PublicLinkOpenResponse = Static<typeof PublicLinkOpenResponse>;

export const PublicLinkVisitParams = Type.Object({ linkId: Id }, closed);
