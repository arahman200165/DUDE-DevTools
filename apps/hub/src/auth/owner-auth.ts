import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '@dude-devtools/sqlite-store';
import type { SessionKind } from '@dude-devtools/contracts/hub';
import { classifyCredential } from '../security/request-guard.js';
import { envelope } from '../server/errors.js';
import { DEVICE_TOKEN_PREFIX } from '../devices/device-tokens.js';
import { VAULT_TOKEN_PREFIX } from './vault-tokens.js';
import { PHONE_OWNER_TOKEN_PREFIX, resolvePhoneToken } from './phone-owner.js';
import { isPhoneOwnerRoute } from '../security/phone-route-allowlist.js';
import { OWNER_BEARER_PREFIX, resolveSession } from './sessions.js';
import type { SessionRecord } from './sessions.js';

export interface OwnerContext {
  ownerId: string;
  sessionHash: string;
  kind: SessionKind;
  deviceId: string | null;
  session: SessionRecord;
  /** Set when the caller is a signed-in Android phone (`dpt_`, PD-283). */
  phone?: { credentialId: string };
}

declare module 'fastify' {
  interface FastifyRequest { owner?: OwnerContext }
}

/**
 * A bearer credential family keyed by its token prefix. The owner session (`dob_`) is registered here. Device tokens
 * (`ddt_`) are dispatched to `requireDevice` (auth/device-auth.ts) and are refused here with 403: a device credential
 * alone never grants owner rights. An unknown prefix always fails closed with 401.
 */
export type BearerResolver = (db: Db, rawToken: string, now: number) => OwnerContext | null;

const ownerBearer: BearerResolver = (db, raw, now) => {
  const session = resolveSession(db, raw, 'bearer', now);
  return session ? { ownerId: session.ownerId, sessionHash: session.sessionHash, kind: 'bearer', deviceId: session.deviceId, session } : null;
};

export const OWNER_BEARER_RESOLVERS: Readonly<Record<string, BearerResolver>> = { [OWNER_BEARER_PREFIX]: ownerBearer };

/** A phone's owner token as an owner context: a `bearer` whose step-up comes only from a password entry. `sessionHash` is the token's hash. */
function phoneOwner(db: Db, raw: string, now: number): OwnerContext | null {
  const token = resolvePhoneToken(db, raw, now);
  if (token === null) return null;
  const session: SessionRecord = {
    sessionHash: token.tokenHash, ownerId: token.ownerId, kind: 'bearer', deviceId: token.deviceId, createdAt: token.issuedAt, lastActiveAt: token.issuedAt,
    idleExpiresAt: token.expiresAt, absoluteExpiresAt: token.expiresAt, userAgent: null, ip: null, steppedUpAt: token.steppedUpAt, passwordEntryOnly: true,
  };
  return { ownerId: token.ownerId, sessionHash: token.tokenHash, kind: 'bearer', deviceId: token.deviceId, session, phone: { credentialId: token.credentialId } };
}

export type OwnerResolution =
  | { ok: true; owner: OwnerContext }
  | { ok: false; status: 400 | 401 | 403; message: string };

export interface OwnerAuthOptions {
  db: Db;
  now: () => number;
  /** Restrict to some credential kinds (default both). */
  kinds?: readonly SessionKind[];
}

/** Resolves the owner from the session cookie or an `Authorization: Bearer dob_...` header. Never reads the query string. */
export function resolveOwner(request: Pick<FastifyRequest, 'headers'> & Partial<Pick<FastifyRequest, 'method' | 'routeOptions'>>, options: OwnerAuthOptions): OwnerResolution {
  const credential = classifyCredential(request);
  if (credential.conflict || credential.duplicateSession) return { ok: false, status: 400, message: 'Send one credential type per request.' };
  const unauthorized: OwnerResolution = { ok: false, status: 401, message: 'Authentication is required.' };
  const allowed = options.kinds ?? ['cookie', 'bearer'];
  const now = options.now();
  if (credential.kind === 'cookie' && credential.sessionCookie !== undefined) {
    if (!allowed.includes('cookie')) return unauthorized;
    const session = resolveSession(options.db, credential.sessionCookie, 'cookie', now);
    return session ? { ok: true, owner: { ownerId: session.ownerId, sessionHash: session.sessionHash, kind: 'cookie', deviceId: null, session } } : unauthorized;
  }
  if (credential.kind === 'bearer' && credential.bearerToken !== undefined) {
    if (!allowed.includes('bearer')) return unauthorized;
    const token = credential.bearerToken;
    // A device credential never grants owner rights: say so (403) rather than pretending it is unknown (401).
    if (token.startsWith(DEVICE_TOKEN_PREFIX)) return { ok: false, status: 403, message: 'A device credential cannot perform owner actions.' };
    // The Android vault token (PD-177) authorizes the vault routes only: on any owner route it is refused like a device credential.
    if (token.startsWith(VAULT_TOKEN_PREFIX)) return { ok: false, status: 403, message: 'A vault credential cannot perform owner actions.' };
    // The phone's owner token (PD-283) reaches only the listed route families, whatever else it asks for.
    if (token.startsWith(PHONE_OWNER_TOKEN_PREFIX)) {
      if (!isPhoneOwnerRoute(request.method, request.routeOptions?.url)) return { ok: false, status: 403, message: 'A phone sign-in cannot do this. Use the Hub in a browser.' };
      const phone = phoneOwner(options.db, token, now);
      return phone ? { ok: true, owner: phone } : unauthorized;
    }
    const prefix = Object.keys(OWNER_BEARER_RESOLVERS).find((p) => token.startsWith(p));
    const owner = prefix === undefined ? null : OWNER_BEARER_RESOLVERS[prefix]!(options.db, token, now);
    return owner ? { ok: true, owner } : unauthorized;
  }
  return unauthorized;
}

/** Fastify preHandler: 401 envelope unless an owner credential resolves; attaches `request.owner`. */
export function createRequireOwner(options: OwnerAuthOptions) {
  return async function requireOwner(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    const result = resolveOwner(request, options);
    if (result.ok) {
      request.owner = result.owner;
      return undefined;
    }
    return reply
      .code(result.status)
      .type('application/json')
      .header('Cache-Control', 'no-store')
      .send(envelope(result.status === 400 ? 'bad-request' : result.status === 403 ? 'forbidden' : 'unauthorized', result.message));
  };
}
