import { createHash } from 'node:crypto';

/** Name of the owner cookie session (the `__Host-` prefix requires Secure, Path=/ and no Domain). */
export const SESSION_COOKIE = '__Host-dude_session';

/** Name of the guest session cookie (32-SS6, PD-269): a different name, so owner credential classification never sees it. */
export const GUEST_COOKIE = '__Host-dude_guest';

/**
 * A guest sign-in's browser binding (32-SS6, PD-269): one short-lived cookie per flow, named from the flow's state, so two tabs do not overwrite each other. `SameSite=Lax` so that it arrives with the
 * provider's cross-site redirect. It carries no authority: only the callback reads it, to check that the browser finishing a flow is the one that started it.
 */
export const GUEST_FLOW_COOKIE_PREFIX = '__Host-dude_gflow_';
export const guestFlowCookieName = (state: string): string => `${GUEST_FLOW_COOKIE_PREFIX}${createHash('sha256').update(state).digest('hex').slice(0, 16)}`;

export interface ParsedCookies {
  values: Map<string, string>;
  /** Names that appeared more than once. */
  duplicates: Set<string>;
}

/** Tiny RFC 6265 request-header parser: `name=value; name2=value2`, optional double quotes, no decoding. */
export function parseCookies(header: string | undefined): ParsedCookies {
  const values = new Map<string, string>();
  const duplicates = new Set<string>();
  if (!header) return { values, duplicates };
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (name.length === 0) continue;
    if (values.has(name)) duplicates.add(name);
    else values.set(name, value);
  }
  return { values, duplicates };
}

const FLOW_COOKIE_ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Lax';

export const guestFlowCookie = (name: string, value: string, maxAgeSeconds: number): string =>
  `${name}=${value}; ${FLOW_COOKIE_ATTRIBUTES}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
export const clearedGuestFlowCookie = (name: string): string => `${name}=; ${FLOW_COOKIE_ATTRIBUTES}; Max-Age=0`;

const COOKIE_ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';

/** A public-link visit (32-SS6, PD-277): one cookie per link, so two links open in one browser do not overwrite each other. The link id is not a secret; the value is. */
export const publicVisitCookieName = (linkId: string): string => `__Host-dude_visit_${linkId}`;
export const publicVisitCookie = (linkId: string, value: string, maxAgeSeconds: number): string =>
  `${publicVisitCookieName(linkId)}=${value}; ${COOKIE_ATTRIBUTES}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;

/** `Set-Cookie` value for a new session; Max-Age is the absolute lifetime. */
export const sessionCookie = (token: string, maxAgeSeconds: number): string =>
  `${SESSION_COOKIE}=${token}; ${COOKIE_ATTRIBUTES}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;

/** `Set-Cookie` value that clears the session cookie (sign-out). */
export const clearedSessionCookie = (): string => `${SESSION_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`;

/** `Set-Cookie` value for a guest session (same attributes as the owner's: the callback's redirect lands on a static page whose own same-site requests carry it). */
export const guestCookie = (token: string, maxAgeSeconds: number): string =>
  `${GUEST_COOKIE}=${token}; ${COOKIE_ATTRIBUTES}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;

export const clearedGuestCookie = (): string => `${GUEST_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`;
