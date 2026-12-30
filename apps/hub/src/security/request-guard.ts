import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HUB_API_PREFIX, HUB_GUEST_PATH_PREFIX, HUB_PUBLIC_PATH_PREFIX } from '@dude-devtools/contracts/hub';
import type { HubErrorCode } from '@dude-devtools/contracts/hub';
import { envelope } from '../server/errors.js';
import { GUEST_COOKIE, GUEST_FLOW_COOKIE_PREFIX, SESSION_COOKIE, parseCookies } from './cookies.js';
import { evaluateCrossSiteGet } from './cross-site-get.js';
import { OIDC_CALLBACK_PATH } from '../auth/oidc/constants.js';
import { effectiveHost } from './host-guard.js';
import type { HostGuard } from './host-guard.js';

export type CredentialKind = 'bearer' | 'cookie' | 'none';

export interface CredentialClassification {
  kind: CredentialKind;
  /** Both a bearer header and the session cookie were presented. */
  conflict: boolean;
  /** The session cookie appeared more than once. */
  duplicateSession: boolean;
  bearerToken?: string;
  sessionCookie?: string;
}

const BEARER = /^Bearer\s+(\S+)\s*$/i;

/** Classifies the credential a request carries. Later route auth reuses this. */
export function classifyCredential(request: Pick<FastifyRequest, 'headers'>): CredentialClassification {
  const authorization = request.headers.authorization;
  const bearer = typeof authorization === 'string' ? BEARER.exec(authorization) : null;
  const cookies = parseCookies(request.headers.cookie);
  const sessionCookie = cookies.values.get(SESSION_COOKIE);
  const hasBearer = bearer !== null;
  const hasCookie = sessionCookie !== undefined;
  const result: CredentialClassification = {
    kind: hasBearer ? 'bearer' : hasCookie ? 'cookie' : 'none',
    conflict: hasBearer && hasCookie,
    duplicateSession: cookies.duplicates.has(SESSION_COOKIE),
  };
  if (bearer?.[1] !== undefined) result.bearerToken = bearer[1];
  if (sessionCookie !== undefined) result.sessionCookie = sessionCookie;
  return result;
}

/**
 * Whether a request is on the guest surface (PD-270). Decided from the MATCHED route (so an encoded path cannot look like something else), with the raw path as the fallback for unmatched requests.
 */
export function isGuestRequest(request: Pick<FastifyRequest, 'url'> & { routeOptions?: { url?: string | undefined } }): boolean {
  return (request.routeOptions?.url ?? request.url.split('?')[0] ?? '').startsWith(HUB_GUEST_PATH_PREFIX);
}

/** Whether a request is on the public-link surface (PD-270): decided like `isGuestRequest`. */
export function isPublicLinkRequest(request: Pick<FastifyRequest, 'url'> & { routeOptions?: { url?: string | undefined } }): boolean {
  return (request.routeOptions?.url ?? request.url.split('?')[0] ?? '').startsWith(HUB_PUBLIC_PATH_PREFIX);
}

/** The guest surface's own classification: ONLY the guest cookie counts (an owner cookie in the same browser is ignored, never an authority here). */
function classifyGuestCredential(request: Pick<FastifyRequest, 'headers'>): CredentialClassification {
  const cookies = parseCookies(request.headers.cookie);
  const sessionCookie = cookies.values.get(GUEST_COOKIE);
  return {
    kind: sessionCookie === undefined ? 'none' : 'cookie', conflict: false, duplicateSession: cookies.duplicates.has(GUEST_COOKIE),
    ...(sessionCookie === undefined ? {} : { sessionCookie }),
  };
}

/** Only the guest flows' browser-binding cookies (no authority), which the credential-less OIDC callback may still see. */
function guestFlowCookiesOf(header: string | undefined): ReadonlyMap<string, string> {
  return new Map([...parseCookies(header).values].filter(([name]) => name.startsWith(GUEST_FLOW_COOKIE_PREFIX)));
}

export type CsrfVerifier = (sessionCookieValue: string, csrfHeader: string) => boolean | Promise<boolean>;

/** Default until sessions land (M634): no CSRF token can be valid. */
export const rejectingCsrfVerifier: CsrfVerifier = () => false;

export const CSRF_HEADER = 'x-dude-csrf';
const BROWSER_FETCH_HEADERS = ['sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user'] as const;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** The one route that takes a non-JSON body (32-SS1, Milestone 845): `PUT /api/v1/uploads/:id/chunks/:index` with `application/octet-stream`, its ingest twin under `/api/v1/ingest/uploads/` (32-SS3, Milestone 895) and its guest twin under `/api/v1/guest/uploads/` (Milestone 1069). Every other body must be JSON. */
const UPLOAD_CHUNK_PATH = /^\/api\/v1\/(?:(?:ingest|guest)\/)?uploads\/[^/]+\/chunks\/[0-9]+$/;
/** The token-only namespace (`INGEST_PATH_PREFIX`) and the bearer prefix of its credential, for the extension-origin lift below. */
const INGEST_PATH = /^\/api\/v1\/ingest\//;
const INGEST_BEARER_PREFIX = 'dit_';
/** The mail ingest route (32-SS3, Milestone 905): `POST /api/v1/ingest/mail` takes the raw `message/rfc822` body of the Email Worker, and no other route does. */
const MAIL_INGEST_PATH = /^\/api\/v1\/ingest\/mail$/;
const isMailIngest = (request: FastifyRequest, contentType: string | undefined): boolean =>
  request.method === 'POST' && contentType !== undefined && /^message\/rfc822\s*(;|$)/i.test(contentType) && MAIL_INGEST_PATH.test((request.url.split('?')[0] ?? ''));
const isUploadChunk = (request: FastifyRequest, contentType: string | undefined): boolean =>
  request.method === 'PUT' && contentType !== undefined && /^application\/octet-stream\s*(;|$)/i.test(contentType) && UPLOAD_CHUNK_PATH.test((request.url.split('?')[0] ?? ''));

export interface RequestGuardOptions {
  hostGuard: HostGuard;
  csrfVerifier?: CsrfVerifier;
  /** The same for the guest cookie on `/api/v1/guest/*` (PD-269). Default: no guest CSRF value is valid. */
  guestCsrfVerifier?: CsrfVerifier;
  /** Whether OIDC sign-in is configured; the one cross-site GET exemption (`security/cross-site-get.ts`) applies only while it is. Default: off. */
  oidcEnabled?: () => boolean;
  /** Whether a Google Drive backup connect is waiting for Google's redirect (Milestone 856); the second cross-site GET exemption applies only while it is. Default: off. */
  driveCallbackWaiting?: () => boolean;
  /** Whether a OneDrive backup connect is waiting for Microsoft's redirect (Milestone 857); the third cross-site GET exemption applies only while it is. Default: off. */
  onedriveCallbackWaiting?: () => boolean;
  /** Whether a Gmail link (Milestone 907) is waiting for Google's redirect; the fourth cross-site GET exemption applies only while it is. Default: off. */
  gmailCallbackWaiting?: () => boolean;
  /** Whether a Microsoft Graph link (Milestone 908) is waiting for Microsoft's redirect; the fifth cross-site GET exemption applies only while it is. Default: off. */
  graphCallbackWaiting?: () => boolean;
  /**
   * Whether `origin` is on the owner's extension-origin allowlist (32-SS3, Milestone 895, PD-189). It lifts the cross-site bearer refusal below for ONE case only: a mutating request
   * under `/api/v1/ingest/` that carries an ingest bearer (`dit_`) and whose `Origin` is on the list. Every other cross-site bearer request stays refused. Default: nothing is allowed.
   */
  ingestOriginAllowed?: (origin: string) => boolean;
}

interface Rejection { status: number; code: HubErrorCode; message: string }

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function hasBody(request: FastifyRequest): boolean {
  const length = request.headers['content-length'];
  return (length !== undefined && length !== '0') || request.headers['transfer-encoding'] !== undefined;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * The route authenticates with something other than a session (password, recovery code, setup/reset token), so a
     * stale session cookie must not demand a CSRF token. Origin and Fetch-Metadata checks still apply.
     */
    credentialless?: boolean;
  }
  interface FastifyRequest {
    /** Set on the OIDC callback only, before its headers are stripped: the guest flows' browser-binding cookies (PD-269). */
    guestFlowCookies?: ReadonlyMap<string, string>;
  }
}

function isAllowedExtensionCall(request: FastifyRequest, bearer: string | undefined, options: RequestGuardOptions): boolean {
  const origin = header(request, 'origin');
  if (origin === undefined || bearer === undefined || !bearer.startsWith(INGEST_BEARER_PREFIX) || !INGEST_PATH.test(request.url.split('?')[0] ?? '')) return false;
  try { return options.ingestOriginAllowed?.(origin) === true; } catch { return false; }
}

async function evaluate(request: FastifyRequest, options: RequestGuardOptions, credentialless: boolean): Promise<Rejection | null> {
  const guest = isGuestRequest(request);
  const credential = guest ? classifyGuestCredential(request) : classifyCredential(request);
  const verifier = (guest ? options.guestCsrfVerifier : options.csrfVerifier) ?? rejectingCsrfVerifier;
  if (credential.conflict) return { status: 400, code: 'bad-request', message: 'Send one credential type per request.' };
  if (credential.duplicateSession) return { status: 400, code: 'bad-request', message: 'The request is not valid.' };

  const contentType = header(request, 'content-type');
  if (hasBody(request) && !(contentType !== undefined && /^application\/json\s*(;|$)/i.test(contentType)) && !isUploadChunk(request, contentType) && !isMailIngest(request, contentType)) {
    return { status: 415, code: 'bad-request', message: 'Content-Type must be application/json.' };
  }

  const site = header(request, 'sec-fetch-site');
  if (credential.kind === 'bearer') {
    const mode = header(request, 'sec-fetch-mode');
    if ((mode === 'navigate' || mode === 'cors') && site === 'cross-site' && !(mode === 'cors' && isAllowedExtensionCall(request, credential.bearerToken, options))) {
      return { status: 403, code: 'forbidden', message: 'Cross-site requests are not allowed.' };
    }
    return null;
  }

  // Browser-ish ('cookie' or 'none'): same-origin only.
  const host = effectiveHost(request);
  const origin = header(request, 'origin');
  if (credential.kind === 'none' && origin === undefined) {
    // Credential-less POSTs (sign-in, device enrollment, challenge/token) also come from non-browser clients such as
    // the Desktop Agent, which never sends Origin. A browser always sends Origin on a cross-origin POST and every
    // modern one sends Fetch-Metadata (Sec-Fetch-*) on all requests, so "no Origin AND no Sec-Fetch-*" identifies a
    // non-browser client and keeps CSRF protection: any browser-initiated request either carries a checked Origin or
    // is refused here. Cookie-credential requests never take this path (they always need Origin plus the CSRF token).
    // The Host allowlist (DNS rebinding) has already run in the onRequest host guard; it is re-checked for clarity.
    if (BROWSER_FETCH_HEADERS.some((name) => header(request, name) !== undefined)) {
      return { status: 403, code: 'forbidden', message: 'Cross-origin requests are not allowed.' };
    }
    return host !== undefined && options.hostGuard.isRequestAllowed(request) ? null : { status: 403, code: 'forbidden', message: 'Cross-origin requests are not allowed.' };
  }
  if (origin === undefined || host === undefined || !options.hostGuard.isRequestAllowed(request) || !options.hostGuard.originMatches(request, origin)) {
    return { status: 403, code: 'forbidden', message: 'Cross-origin requests are not allowed.' };
  }
  if (site !== undefined && site !== 'same-origin') {
    return { status: 403, code: 'forbidden', message: 'Cross-site requests are not allowed.' };
  }
  if (credential.kind === 'cookie' && !credentialless) {
    const csrf = header(request, CSRF_HEADER);
    if (csrf === undefined || csrf.length === 0 || credential.sessionCookie === undefined) {
      return { status: 403, code: 'forbidden', message: 'Missing CSRF token.' };
    }
    let ok = false;
    try { ok = await verifier(credential.sessionCookie, csrf); } catch { ok = false; }
    if (!ok) return { status: 403, code: 'forbidden', message: 'Invalid CSRF token.' };
  }
  return null;
}

/** CSRF/Origin/Fetch-Metadata checks for mutating methods under `/api`, keyed on the credential type. */
export function registerRequestGuard(app: FastifyInstance, options: RequestGuardOptions): void {
  const prefix = HUB_API_PREFIX.slice(0, HUB_API_PREFIX.indexOf('/', 1));
  app.addHook('onRequest', async (request, reply) => {
    const pathname = request.url.split('?')[0] ?? '/';
    if (!MUTATING.has(request.method) || !(pathname === prefix || pathname.startsWith(`${prefix}/`))) return;
    const rejection = await evaluate(request, options, request.routeOptions.config?.credentialless === true);
    if (rejection === null) return;
    return reply.code(rejection.status).type('application/json').header('Cache-Control', 'no-store').send(envelope(rejection.code, rejection.message));
  });
  // Cross-site top-level navigations to the API (GET/HEAD): refused except the exact allowlist (the OIDC callback, session-less).
  app.addHook('onRequest', async (request, reply) => {
    const decision = evaluateCrossSiteGet({ method: request.method, url: request.url, headers: request.headers, features: { oidc: options.oidcEnabled?.() === true, drive: options.driveCallbackWaiting?.() === true, onedrive: options.onedriveCallbackWaiting?.() === true, gmail: options.gmailCallbackWaiting?.() === true, graph: options.graphCallbackWaiting?.() === true } });
    if (decision.action === 'pass') return;
    if (decision.action === 'allow-credentialless') {
      // The callback never takes a session as authority: whatever the browser sent, no handler can see it, except a guest flow's browser binding on the OIDC callback.
      if (request.url.split('?')[0] === OIDC_CALLBACK_PATH) request.guestFlowCookies = guestFlowCookiesOf(request.headers.cookie);
      delete request.headers.cookie;
      delete request.headers.authorization;
      return;
    }
    return reply.code(decision.status).type('application/json').header('Cache-Control', 'no-store').send(envelope(decision.status === 400 ? 'bad-request' : 'forbidden', decision.message));
  });
}
