import { isIP } from 'node:net';
import { classifyAddress, ipv4Parts, ipv6Groups } from '../../net/safe-fetch/address.js';
import { systemResolveAll } from '../../net/safe-fetch/fetcher-core.js';
import type { ResolveAll } from '../../net/safe-fetch/fetcher-core.js';

/**
 * The private-address rules of the local AI endpoint (32-SS5, Milestone 1026, PD-253, PD-264; built on the link-fetch guard of PD-131/PD-190, `net/safe-fetch/address.ts`).
 *
 * A local OpenAI-compatible endpoint (Ollama, LM Studio) lives on the owner's machine or LAN, so the link-fetch rule is INVERTED: the loopback and private-LAN addresses the fetcher refuses
 * are exactly the ones allowed here, and everything else needs the owner to confirm a NAMED HOST (a two-step confirmation, `providers` route). Three classes of address:
 *
 * - `lan`: loopback (127/8, ::1), RFC 1918, link-local (169.254/16 and fe80::/10, except the cloud metadata addresses) and unique-local fc00::/7, including these as IPv4-mapped IPv6.
 *   Always allowed.
 * - `outside`: public addresses and the other special-use ranges (CGNAT 100.64/10, benchmarking, documentation, NAT64). Allowed ONLY for the host the owner confirmed by name.
 * - `forbidden`: the unspecified, multicast and broadcast addresses, the cloud metadata addresses (169.254.169.254, 169.254.170.2, fd00:ec2::/32, 168.63.129.16, 100.100.100.200) and the IPv6
 *   transition forms that alias an IPv4 address. NEVER allowed, confirmed or not.
 *
 * A name is resolved at connect time, EVERY answer is classified (a name that mixes a LAN address and a forbidden one is refused, and one that mixes LAN and public needs the confirmation) and
 * the connection is pinned to a checked address (`pinned-fetch.ts`), so DNS rebinding between check and connect cannot move it. Hosts compare in the WHATWG-normalized form (the URL parser
 * has already turned `2130706433`, `0x7f.1` and `017700000001` into `127.0.0.1`), so a numeric spelling cannot dodge a rule.
 */
export type LocalAddressClass = 'lan' | 'outside' | 'forbidden';

const METADATA_V4 = new Set(['169.254.169.254', '169.254.170.2']);

function classifyV4Local(p: number[]): LocalAddressClass {
  const [a, b] = p as [number, number, number, number];
  if (METADATA_V4.has(p.join('.'))) return 'forbidden';
  if (a === 169 && b === 254) return 'lan'; // link-local, the metadata addresses aside
  const base = classifyAddress(p.join('.'));
  if (base === 'forbidden') return 'forbidden';
  if (base === 'public') return 'outside';
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ? 'lan' : 'outside'; // CGNAT, benchmarking, documentation: not LAN
}

/** Classifies one IP literal (a resolver answer or a literal host). Unparseable input is `forbidden`. */
export function classifyLocalAddress(address: string): LocalAddressClass {
  const bare = address.replace(/^\[|\]$/gu, '');
  const withoutZone = bare.includes('%') ? bare.slice(0, bare.indexOf('%')) : bare;
  const family = isIP(withoutZone);
  if (family === 4) {
    const parts = ipv4Parts(withoutZone);
    return parts === null ? 'forbidden' : classifyV4Local(parts);
  }
  if (family === 6) {
    const g = ipv6Groups(withoutZone);
    if (g === null) return 'forbidden';
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return classifyV4Local([g6 >> 8, g6 & 255, g7 >> 8, g7 & 255]); // ::ffff:a.b.c.d
    if ((g0 & 0xffc0) === 0xfe80) return 'lan'; // link-local fe80::/10 (zone id already dropped)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return 'lan'; // ::1
    const base = classifyAddress(withoutZone);
    if (base === 'forbidden') return 'forbidden'; // ::, multicast, fd00:ec2::/32, 6to4, Teredo, site-local, SIIT, discard, local-use NAT64
    if (base === 'public') return 'outside';
    return (g0 & 0xfe00) === 0xfc00 ? 'lan' : 'outside'; // fc00::/7 unique-local is LAN; ::a.b.c.d compat, NAT64 of a private v4 and 2001:db8:: are not
  }
  return 'forbidden';
}

/** What `assessEndpoint` found out about a base URL. */
export type EndpointAssessment =
  | { status: 'lan'; host: string; port: number }
  /** Some address is outside the private range: the owner must confirm `host` by name. `plaintext` is true for an `http` URL. */
  | { status: 'needs-confirmation'; host: string; port: number; plaintext: boolean }
  | { status: 'refused'; reason: 'forbidden-address' | 'unresolvable' | 'bad-url'; host: string };

/** The comparison form of a host: lower-case, no brackets, no trailing dot. */
export function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.$/u, '');
}

/** The host and port of a base URL in the normalized form the guard and the confirmation use, or null. */
export function endpointOf(baseUrl: string): { host: string; port: number; plaintext: boolean } | null {
  let url: URL;
  try { url = new URL(baseUrl); } catch { return null; }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  return { host: normalizeHost(url.hostname), port, plaintext: url.protocol === 'http:' };
}

/** Resolves `host` (a name; a literal is classified directly) and classifies EVERY answer. A resolution failure is `unresolvable`. */
export async function classifyHost(host: string, resolveAll: ResolveAll = systemResolveAll): Promise<{ classes: LocalAddressClass[]; addresses: string[] } | null> {
  if (isIP(host.includes('%') ? host.slice(0, host.indexOf('%')) : host) !== 0) return { classes: [classifyLocalAddress(host)], addresses: [host] };
  let answers: Array<{ address: string }>;
  try { answers = await resolveAll(host); } catch { return null; }
  if (answers.length === 0) return null;
  return { classes: answers.map((a) => classifyLocalAddress(a.address)), addresses: answers.map((a) => a.address) };
}

/** The decision for a base URL at add time: refuse, allow as LAN, or ask for the owner's confirmation of the named host. */
export async function assessEndpoint(baseUrl: string, resolveAll: ResolveAll = systemResolveAll): Promise<EndpointAssessment> {
  const endpoint = endpointOf(baseUrl);
  if (endpoint === null) return { status: 'refused', reason: 'bad-url', host: '' };
  const found = await classifyHost(endpoint.host, resolveAll);
  if (found === null) return { status: 'refused', reason: 'unresolvable', host: endpoint.host };
  if (found.classes.includes('forbidden')) return { status: 'refused', reason: 'forbidden-address', host: endpoint.host };
  if (found.classes.every((c) => c === 'lan')) return { status: 'lan', host: endpoint.host, port: endpoint.port };
  return { status: 'needs-confirmation', host: endpoint.host, port: endpoint.port, plaintext: endpoint.plaintext };
}

/**
 * The per-call address policy of the pinned fetch: forbidden never; LAN always; anything else only when the base URL's host is the host the owner confirmed. Changing the host of a provider
 * therefore changes `host` while `confirmedHost` stays what was confirmed, and the call is refused until the owner confirms the new name.
 */
export function addressPolicy(host: string, confirmedHost: string | undefined): (address: string) => boolean {
  const confirmed = confirmedHost !== undefined && normalizeHost(confirmedHost) === normalizeHost(host);
  return (address) => {
    const klass = classifyLocalAddress(address);
    return klass === 'lan' || (klass === 'outside' && confirmed);
  };
}

/** The action and the digest a confirmation is bound to: the provider id, the host and the port, so a token for one host cannot confirm another. */
export const AI_ENDPOINT_CONFIRM_ACTION = 'savesphere.ai-local-endpoint';
export const endpointDigest = (providerId: string, host: string, port: number): string => `${providerId}\n${normalizeHost(host)}\n${String(port)}`;
