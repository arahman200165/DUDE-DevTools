import { GRAPH_BASE_SCOPES, GRAPH_CHAT_SCOPE, GRAPH_CONSUMER_TENANT_ID, GRAPH_MAIL_SEND_SCOPE } from '@dude-devtools/contracts/hub';
import type { GraphAccountKind, GraphAuthority } from '@dude-devtools/contracts/hub';
import { codeChallengeS256 } from '../../../auth/oidc/pkce.js';
import { postForm } from '../../../hub/oauth-http.js';
import type { OAuthFetch } from '../../../hub/oauth-http.js';

/**
 * Microsoft OAuth for the Graph mail and Teams connector (32-SS3, Milestone 908, PD-192): the Microsoft identity platform v2 authorization-code flow with PKCE (S256) against the OWNER'S OWN app registration
 * (a PUBLIC client: no client secret; each connection carries its own `client_id` and authority, `common`, `consumers` or `organizations`). The scopes are delegated and read-only: `User.Read`, `offline_access`,
 * `Notes.Read`, `Mail.Read`, plus `openid` for the id token that names the tenant, and `Chat.Read` ONLY when a work or school consent turns Teams on (a personal account never requests it: Microsoft
 * documents delegated personal-account chat APIs as unsupported). The account kind is read from the id token's `tid` after the link (the consumer tenant `9188040d-...` is a personal account).
 *
 * Same rules as the OneDrive and Gmail consents: every result is a value with a closed code, Microsoft's text, the code, the verifier and the tokens never leave these functions in a message, redirects are
 * never followed and the hosts are fixed constants (the object is a spec seam no configuration can reach). Microsoft ROTATES a refresh token on use, so a refresh returns the new one for the caller to persist.
 */
export interface GraphEndpoints {
  /** `https://login.microsoftonline.com`; the authority is a path segment under it. */
  loginBase: string;
  /** `https://graph.microsoft.com/v1.0`: the one place the connector reads from. */
  apiBase: string;
}

export const MICROSOFT_GRAPH_ENDPOINTS: GraphEndpoints = {
  loginBase: 'https://login.microsoftonline.com',
  apiBase: 'https://graph.microsoft.com/v1.0',
};

export type GraphFetch = OAuthFetch;

export const graphAuthorizeUrl = (endpoints: Pick<GraphEndpoints, 'loginBase'>, authority: GraphAuthority): string => `${endpoints.loginBase}/${authority}/oauth2/v2.0/authorize`;
export const graphTokenUrl = (endpoints: Pick<GraphEndpoints, 'loginBase'>, authority: GraphAuthority): string => `${endpoints.loginBase}/${authority}/oauth2/v2.0/token`;

/** The scopes a consent asks for. `chat` is honoured only for the `organizations` authority (the caller refuses the rest earlier; this is the second lock). */
export function graphScopes(input: { authority: GraphAuthority; chat: boolean }): string[] {
  return [...GRAPH_BASE_SCOPES, ...(input.chat && input.authority === 'organizations' ? [GRAPH_CHAT_SCOPE] : [])];
}

/** The consent URL the owner opens. `prompt=select_account` lets the owner pick which account to link; Microsoft shows its consent screen for anything not yet consented. */
export function buildGraphAuthorizationUrl(input: {
  endpoints: Pick<GraphEndpoints, 'loginBase'>; authority: GraphAuthority; clientId: string; redirectUri: string; state: string; codeVerifier: string; scopes: readonly string[];
}): string {
  const url = new URL(graphAuthorizeUrl(input.endpoints, input.authority));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', input.scopes.join(' '));
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', codeChallengeS256(input.codeVerifier));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

const OAUTH_ERRORS = [
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied', 'interaction_required', 'consent_required', 'login_required',
] as const;
export type GraphOAuthError = (typeof OAUTH_ERRORS)[number] | 'unknown';

/**
 * AADSTS codes that mean "an administrator decides": 65001 (the user or an admin has not consented), 90094 (admin consent required), 90095 (admin consent required, the user cannot request it), 53003 (blocked by
 * Conditional Access), 500011 (the resource is not in the tenant), 650051 (a service principal is missing) and 65002 (the app is not pre-authorized). The code numbers come from `error_codes`
 * or from the `AADSTS<n>` text of `error_description`; the text itself is never kept.
 */
const ADMIN_CODES: ReadonlySet<number> = new Set([65001, 90094, 90095, 53003, 500011, 650051, 65002]);
/** AADSTS7000218: the app registration is a confidential ("Web") client, which a Hub link without a secret cannot use. */
const PUBLIC_CLIENT_CODE = 7000218;
/** AADSTS700016: no application with that client id in the directory. */
const UNKNOWN_CLIENT_CODE = 700016;

/** The AADSTS numbers in a Microsoft error body or description. */
export function aadstsCodes(input: { codes?: unknown; description?: unknown }): number[] {
  const out = new Set<number>();
  if (Array.isArray(input.codes)) for (const c of input.codes) if (typeof c === 'number' && Number.isInteger(c)) out.add(c);
  if (typeof input.description === 'string') for (const m of input.description.matchAll(/AADSTS(\d{4,7})/g)) out.add(Number(m[1]));
  return [...out];
}

const errorName = (json: Record<string, unknown> | undefined): GraphOAuthError => {
  const name = json?.['error'];
  return (OAUTH_ERRORS as readonly unknown[]).includes(name) ? (name as GraphOAuthError) : 'unknown';
};

/** Closed classification of a Microsoft refusal (`error`, `error_description` and `error_codes` are read, never kept). */
export function classifyGraphRefusal(json: Record<string, unknown> | undefined): 'admin-consent-required' | 'client-not-public' | 'client-unknown' | GraphOAuthError {
  const codes = aadstsCodes({ codes: json?.['error_codes'], description: json?.['error_description'] });
  if (codes.some((c) => ADMIN_CODES.has(c))) return 'admin-consent-required';
  if (codes.includes(PUBLIC_CLIENT_CODE)) return 'client-not-public';
  if (codes.includes(UNKNOWN_CLIENT_CODE)) return 'client-unknown';
  return errorName(json);
}

/** The callback's own `error` and `error_description` (the consent screen was refused or blocked) as a closed reason for `OAuthProvider.classifyCallbackError`. */
export function classifyGraphCallbackError(input: { error: string; description: string | undefined }): string {
  const codes = aadstsCodes({ description: input.description });
  if (codes.some((c) => ADMIN_CODES.has(c))) return 'admin-consent-required';
  if (codes.includes(PUBLIC_CLIENT_CODE)) return 'client-not-public';
  if (codes.includes(UNKNOWN_CLIENT_CODE)) return 'invalid_client';
  if (input.error === 'access_denied') return 'declined';
  return (OAUTH_ERRORS as readonly string[]).includes(input.error) ? input.error : 'provider-error';
}

const TOKEN_PATTERN = /^[\x21-\x7e]+$/;
const REFRESH_TOKEN_MAX = 4096;
const ACCESS_TOKEN_MAX = 16_384;
const ID_TOKEN_MAX = 16_384;

/** Microsoft names granted scopes bare (`Mail.Read`) or under the Graph resource (`https://graph.microsoft.com/Mail.Read`). */
const normalizeScope = (scope: string): string => scope.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase();
const KNOWN_SCOPES: ReadonlySet<string> = new Set(['openid', 'profile', 'email', 'offline_access', 'user.read', 'notes.read', 'mail.read', 'chat.read']);

/** What a `scope` response grants: `ok` only when it includes `Mail.Read` and nothing beyond the read-only set this connector asks for; `chat` says `Chat.Read` is among them. */
export function readGrantedScopes(scope: unknown): { ok: boolean; chat: boolean } {
  if (typeof scope !== 'string') return { ok: true, chat: false };
  const granted = scope.split(/\s+/).filter((s) => s.length > 0).map(normalizeScope);
  return { ok: granted.includes('mail.read') && granted.every((s) => KNOWN_SCOPES.has(s)), chat: granted.includes('chat.read') };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The tenant and object ids of an id token. The token came straight from Microsoft's token endpoint over TLS, so (as OIDC allows) its signature is not checked; only well-formed GUIDs are accepted. */
export function idTokenClaims(idToken: unknown): { tenantId: string; objectId: string } | null {
  if (typeof idToken !== 'string' || idToken.length === 0 || idToken.length > ID_TOKEN_MAX) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    if (typeof claims !== 'object' || claims === null) return null;
    const { tid, oid } = claims as { tid?: unknown; oid?: unknown };
    if (typeof tid !== 'string' || typeof oid !== 'string') return null;
    const tenantId = tid.toLowerCase();
    const objectId = oid.toLowerCase();
    return GUID.test(tenantId) && GUID.test(objectId) ? { tenantId, objectId } : null;
  } catch {
    return null;
  }
}

/** A personal Microsoft account is the one whose tenant is the consumer tenant. */
export const accountKindOf = (tenantId: string): GraphAccountKind => (tenantId.toLowerCase() === GRAPH_CONSUMER_TENANT_ID ? 'personal' : 'work');

export type GraphCodeExchange =
  | { status: 'ok'; refreshToken: string; accessToken: string; claims: { tenantId: string; objectId: string }; chat: boolean }
  | { status: 'rejected'; error: string }
  | { status: 'no-refresh-token' | 'scope-refused' | 'invalid-response' | 'unreachable' };

/** The authorization-code exchange (a public client: no secret). The access token is returned only so the caller can read the profile once; it is never stored. */
export async function exchangeGraphCode(input: {
  fetch: GraphFetch; endpoints: Pick<GraphEndpoints, 'loginBase'>; authority: GraphAuthority; clientId: string; redirectUri: string; code: string; codeVerifier: string; scopes: readonly string[];
}): Promise<GraphCodeExchange> {
  const result = await postForm(input.fetch, graphTokenUrl(input.endpoints, input.authority), new URLSearchParams({
    grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier, client_id: input.clientId, scope: input.scopes.join(' '),
  }));
  if (result === 'unreachable' || result.status >= 500 || result.status === 429) return { status: 'unreachable' };
  if (result.status !== 200) {
    const refusal = classifyGraphRefusal(result.json);
    return { status: 'rejected', error: refusal === 'client-unknown' ? 'invalid_client' : refusal };
  }
  const json = result.json;
  const tokenType = json?.['token_type'];
  if (json === undefined || (typeof tokenType === 'string' && tokenType.toLowerCase() !== 'bearer')) return { status: 'invalid-response' };
  const granted = readGrantedScopes(json['scope']);
  if (!granted.ok) return { status: 'scope-refused' };
  const refreshToken = json['refresh_token'];
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) return { status: 'no-refresh-token' };
  if (refreshToken.length > REFRESH_TOKEN_MAX || !TOKEN_PATTERN.test(refreshToken)) return { status: 'invalid-response' };
  const accessToken = json['access_token'];
  if (typeof accessToken !== 'string' || accessToken.length === 0 || accessToken.length > ACCESS_TOKEN_MAX || !TOKEN_PATTERN.test(accessToken)) return { status: 'invalid-response' };
  const claims = idTokenClaims(json['id_token']);
  if (claims === null) return { status: 'invalid-response' };
  return { status: 'ok', refreshToken, accessToken, claims, chat: granted.chat };
}

export type GraphTokenRefresh =
  /** `refreshToken` is the ROTATED token when Microsoft issued a new one: the caller persists it before using the access token. */
  | { status: 'ok'; accessToken: string; refreshToken: string | undefined }
  /** The consent no longer works and no retry can fix it: the owner links the account again. */
  | { status: 'revoked' }
  | { status: 'admin-consent-required' }
  | { status: 'client-rejected' }
  | { status: 'rejected' }
  | { status: 'invalid-response' }
  | { status: 'unreachable' };

const REAUTH_ERRORS: readonly GraphOAuthError[] = ['invalid_grant', 'interaction_required', 'consent_required', 'login_required'];

export async function refreshGraphAccessToken(input: {
  fetch: GraphFetch; endpoints: Pick<GraphEndpoints, 'loginBase'>; authority: GraphAuthority; clientId: string; refreshToken: string;
}): Promise<GraphTokenRefresh> {
  const result = await postForm(input.fetch, graphTokenUrl(input.endpoints, input.authority), new URLSearchParams({
    grant_type: 'refresh_token', refresh_token: input.refreshToken, client_id: input.clientId,
  }));
  if (result === 'unreachable' || result.status >= 500 || result.status === 429) return { status: 'unreachable' };
  if (result.status !== 200) {
    const refusal = classifyGraphRefusal(result.json);
    if (refusal === 'admin-consent-required') return { status: 'admin-consent-required' };
    if (refusal === 'client-unknown' || refusal === 'client-not-public' || refusal === 'invalid_client' || refusal === 'unauthorized_client') return { status: 'client-rejected' };
    return REAUTH_ERRORS.includes(refusal as GraphOAuthError) ? { status: 'revoked' } : { status: 'rejected' };
  }
  const accessToken = result.json?.['access_token'];
  if (typeof accessToken !== 'string' || accessToken.length === 0 || accessToken.length > ACCESS_TOKEN_MAX || !TOKEN_PATTERN.test(accessToken)) return { status: 'invalid-response' };
  const rotated = result.json?.['refresh_token'];
  let refreshToken: string | undefined;
  if (rotated !== undefined) {
    if (typeof rotated !== 'string' || rotated.length === 0 || rotated.length > REFRESH_TOKEN_MAX || !TOKEN_PATTERN.test(rotated)) return { status: 'invalid-response' };
    refreshToken = rotated;
  }
  return { status: 'ok', accessToken, refreshToken };
}

// ---- The SEND consent (32-SS5, Milestone 1041, PD-260) ----------------------------------------------------------------------------------------------------

/** The scopes of the explicit send consent: `Mail.Send` and nothing that reads mail, plus `offline_access` (a refresh token) and `openid` (the id token whose tenant and object id prove the account is the connection's own). */
export const GRAPH_SEND_CONSENT_SCOPES: readonly string[] = ['openid', 'offline_access', GRAPH_MAIL_SEND_SCOPE];
const SEND_GRANT_ALLOWED: ReadonlySet<string> = new Set(['openid', 'profile', 'email', 'offline_access', 'mail.send']);

/** True only when a `scope` response includes `Mail.Send` and nothing beyond it and the identity scopes (a missing `scope` is accepted, as for the read consent). */
export function sendGrantOk(scope: unknown): boolean {
  if (typeof scope !== 'string') return true;
  const granted = scope.split(/\s+/).filter((s) => s.length > 0).map(normalizeScope);
  return granted.includes('mail.send') && granted.every((s) => SEND_GRANT_ALLOWED.has(s));
}

export type GraphSendExchange =
  | { status: 'ok'; refreshToken: string; claims: { tenantId: string; objectId: string } }
  | { status: 'rejected'; error: string }
  | { status: 'no-refresh-token' | 'scope-refused' | 'invalid-response' | 'unreachable' };

/** The authorization-code exchange of the send consent (a public client: no secret). Only the refresh token and the id token's claims are returned: the access token is dropped unused. */
export async function exchangeGraphSendCode(input: {
  fetch: GraphFetch; endpoints: Pick<GraphEndpoints, 'loginBase'>; authority: GraphAuthority; clientId: string; redirectUri: string; code: string; codeVerifier: string;
}): Promise<GraphSendExchange> {
  const result = await postForm(input.fetch, graphTokenUrl(input.endpoints, input.authority), new URLSearchParams({
    grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier, client_id: input.clientId, scope: GRAPH_SEND_CONSENT_SCOPES.join(' '),
  }));
  if (result === 'unreachable' || result.status >= 500 || result.status === 429) return { status: 'unreachable' };
  if (result.status !== 200) {
    const refusal = classifyGraphRefusal(result.json);
    return { status: 'rejected', error: refusal === 'client-unknown' ? 'invalid_client' : refusal };
  }
  const json = result.json;
  const tokenType = json?.['token_type'];
  if (json === undefined || (typeof tokenType === 'string' && tokenType.toLowerCase() !== 'bearer')) return { status: 'invalid-response' };
  if (!sendGrantOk(json['scope'])) return { status: 'scope-refused' };
  const refreshToken = json['refresh_token'];
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) return { status: 'no-refresh-token' };
  if (refreshToken.length > REFRESH_TOKEN_MAX || !TOKEN_PATTERN.test(refreshToken)) return { status: 'invalid-response' };
  const claims = idTokenClaims(json['id_token']);
  if (claims === null) return { status: 'invalid-response' };
  return { status: 'ok', refreshToken, claims };
}
