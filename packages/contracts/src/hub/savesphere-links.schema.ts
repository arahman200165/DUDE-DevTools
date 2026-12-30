import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SAVESPHERE_SHARING_LIMITS, SaveSphereShareTarget } from './savesphere-sharing.schema.js';

/**
 * Public links, the OWNER side (32-SS6, Milestone 1061; PD-277, PD-279, PD-281, PD-282). What an anonymous visitor calls and is answered is `public-link.schema.ts`; nothing here is ever answered to one.
 *
 * Credential type, every route: OWNER (owner cookie plus CSRF in the browser, owner bearer on the desktop). `POST /savesphere/public-links` also needs the password ENTERED within the last 5 minutes on every session
 * kind (`POST /auth/step-up`, 403 `step-up-required`); so does a change that widens a link (Milestone 1085); narrowing and revoking do not.
 *
 * - `POST /savesphere/public-links/candidates` (Milestone 1062): the items one step away from a proposed target, request and answer as for a share
 * - `GET|POST /savesphere/public-links`, `GET|PATCH /savesphere/public-links/:linkId`, `POST /savesphere/public-links/:linkId/revoke`, `GET /savesphere/public-links/:linkId/access`
 *
 * No shape carries the token, its hash or anything of the password. The token is answered once, inside `path` and `url`, when the link is made: it is in the URL FRAGMENT, so it never reaches a request line.
 * The bounds are a structural copy of `packages/savesphere/src/sharing/`; `apps/hub/src/savesphere/sharing/sharing-contract-parity.spec.ts` pins them.
 */
export const SAVESPHERE_PUBLIC_LINK_STATES = ['live', 'expired', 'exhausted', 'revoked'] as const;
export const SAVESPHERE_PUBLIC_LINK_LIMITS = {
  publicLinkMaxExpiryDays: 3650,
  publicViewLimitMax: 1_000_000,
  publicPasswordMinLength: 8,
  publicPasswordMaxLength: 256,
} as const;

const strEnum = <T extends readonly string[]>(values: T) => Type.Unsafe<T[number]>(Type.String({ enum: [...values] }));
const closed = { additionalProperties: false } as const;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
/** Only a size bound here; the Hub checks the length in characters (400). */
const Password = Type.String({ minLength: 1, maxLength: 1024 });
/** Days from now; null is never. */
const ExpiresInDays = Type.Union([Type.Integer({ minimum: 1, maximum: SAVESPHERE_PUBLIC_LINK_LIMITS.publicLinkMaxExpiryDays }), Type.Null()]);
/** Null is no limit. */
const ViewLimit = Type.Union([Type.Integer({ minimum: 1, maximum: SAVESPHERE_PUBLIC_LINK_LIMITS.publicViewLimitMax }), Type.Null()]);

/** The linked items the owner ticked (PD-273): published with the link, like a share's included items. */
const IncludedItemIds = Type.Array(Id, { maxItems: SAVESPHERE_SHARING_LIMITS.includedItemsPerShare, uniqueItems: true });

export const SaveSpherePublicLink = Type.Object({
  id: Id,
  target: SaveSphereShareTarget,
  includedItemIds: IncludedItemIds,
  hasPassword: Type.Boolean(),
  /** Null is never: the owner surfaces flag it. */
  expiresAt: NullableInstant,
  viewLimit: ViewLimit,
  /** One per visit, not per request. */
  viewCount: Type.Integer({ minimum: 0 }),
  lastViewedAt: NullableInstant,
  stripMetadata: Type.Boolean(),
  hideDownloads: Type.Boolean(),
  state: strEnum(SAVESPHERE_PUBLIC_LINK_STATES),
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  revokedAt: NullableInstant,
}, closed);
export type SaveSpherePublicLink = Static<typeof SaveSpherePublicLink>;

export const SaveSpherePublicLinksResponse = Type.Object({ links: Type.Array(SaveSpherePublicLink) }, closed);
export type SaveSpherePublicLinksResponse = Static<typeof SaveSpherePublicLinksResponse>;

/** Revoked links are left out unless `includeRevoked`. */
export const SaveSpherePublicLinkListQuery = Type.Object({ includeRevoked: Type.Optional(strEnum(['true', 'false'] as const)) }, closed);
export type SaveSpherePublicLinkListQuery = Static<typeof SaveSpherePublicLinkListQuery>;

/** Omitted: expires in 30 days, no view limit, no password, photo metadata stripped, downloads shown. */
export const SaveSpherePublicLinkCreateRequest = Type.Object({
  target: SaveSphereShareTarget,
  includedItemIds: Type.Optional(IncludedItemIds),
  password: Type.Optional(Password),
  expiresInDays: Type.Optional(ExpiresInDays),
  viewLimit: Type.Optional(ViewLimit),
  stripMetadata: Type.Optional(Type.Boolean()),
  hideDownloads: Type.Optional(Type.Boolean()),
}, closed);
export type SaveSpherePublicLinkCreateRequest = Static<typeof SaveSpherePublicLinkCreateRequest>;

export const SaveSpherePublicLinkCreateResponse = Type.Object({
  link: SaveSpherePublicLink,
  /** `/s/#<token>`: answered only here; the Hub keeps the token's hash. */
  path: Type.String({ minLength: 1, maxLength: 128 }),
  /** `path` on the Hub's configured public origin, or null when none is configured (the caller joins `path` to the Hub address it uses). */
  url: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
}, closed);
export type SaveSpherePublicLinkCreateResponse = Static<typeof SaveSpherePublicLinkCreateResponse>;

/** A link's target never changes, and an expired or revoked link cannot be changed back to life. `password: null` removes it; setting or removing one ends every open visit. */
export const SaveSpherePublicLinkUpdateRequest = Type.Object({
  basedOnRevision: Type.Integer({ minimum: 1 }),
  password: Type.Optional(Type.Union([Password, Type.Null()])),
  /** The whole list, replacing the last one. */
  includedItemIds: Type.Optional(IncludedItemIds),
  expiresInDays: Type.Optional(ExpiresInDays),
  viewLimit: Type.Optional(ViewLimit),
  stripMetadata: Type.Optional(Type.Boolean()),
  hideDownloads: Type.Optional(Type.Boolean()),
}, closed);
export type SaveSpherePublicLinkUpdateRequest = Static<typeof SaveSpherePublicLinkUpdateRequest>;

/** Aggregates only: nothing about who visited. */
export const SaveSpherePublicLinkAccessResponse = Type.Object({
  days: Type.Array(Type.Object({ day: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }), visits: Type.Integer({ minimum: 0 }), passwordFailures: Type.Integer({ minimum: 0 }) }, closed)),
}, closed);
export type SaveSpherePublicLinkAccessResponse = Static<typeof SaveSpherePublicLinkAccessResponse>;

export const SaveSpherePublicLinkParams = Type.Object({ linkId: Id }, closed);

export const HUB_SAVESPHERE_PUBLIC_LINKS_PATH = `${HUB_SAVESPHERE_PATH}/public-links`;
export const HUB_SAVESPHERE_PUBLIC_LINK_CANDIDATES_PATH = `${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}/candidates`;
export const saveSpherePublicLinkPath = (id: string): string => `${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}/${encodeURIComponent(id)}`;
export const saveSpherePublicLinkRevokePath = (id: string): string => `${saveSpherePublicLinkPath(id)}/revoke`;
export const saveSpherePublicLinkAccessPath = (id: string): string => `${saveSpherePublicLinkPath(id)}/access`;
