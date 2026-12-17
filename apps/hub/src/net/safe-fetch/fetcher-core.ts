import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { isLocalHostName } from './address.js';

/**
 * The SSRF-safe fetcher's engine (32-SS3, Milestone 896, PD-190; the Milestone 891 spike's `safe-fetch.ts` is its prototype). `safe-fetch.ts` binds it to the production policy
 * and `safe-fetch.testing.ts` to a relaxed one; nothing else may construct a fetcher, and `index.ts` deliberately does not export `createFetcher`, so production code cannot ask for
 * private addresses or extra ports.
 *
 * The rules, in the order they run for every hop (the first URL and each redirect target, all in full):
 * 1. The scheme is `http` or `https`, there is no userinfo, the port is 80 or 443.
 * 2. A literal IP (the WHATWG URL parser has already turned decimal, octal and hex forms into dotted decimal) must be public. A name must not be a local name (`localhost`, `*.localhost`,
 *    `*.local`, `*.internal`) and is then resolved ONCE by this module; EVERY answer must be public, so a name mixing a public and a private address is refused.
 * 3. The socket is pinned to a checked address: the request's `lookup` returns only that address and the name is never resolved again (DNS rebinding cannot change where the connection
 *    goes). `Host`, SNI and certificate verification keep the original name. The addresses are tried in order, and the next one is tried only when a connection could not be made.
 * 4. The reply must not be compressed (`Accept-Encoding: identity` is sent, which removes the decompression-bomb surface), must not declare more than the cap, and is counted again while it streams.
 * 5. A redirect goes back to rule 1, at most `maxRedirects` times. The total time (DNS, every hop and the body) is one timer, which also defeats a slow-drip body.
 * No cookie, no credential and a generic user agent are ever sent, and nothing from a reply is kept.
 *
 * Every refusal is a `SafeFetchError` with a closed `reason` and a fixed message: the message never carries an address, a host or a URL (the neutral error type). The `onBlocked` callback gets
 * the reason, the host name and the hop for the audit row; it never gets a URL or a path.
 */
export type FetchKind = 'html' | 'image' | 'icon';
export const BODY_CAPS: Readonly<Record<FetchKind, number>> = { html: 5 * 1024 * 1024, image: 5 * 1024 * 1024, icon: 512 * 1024 };
export const DEFAULT_PORTS: readonly number[] = [80, 443];
export const MAX_REDIRECTS = 5;
export const TOTAL_TIMEOUT_MS = 10_000;
export const GENERIC_USER_AGENT = 'Mozilla/5.0 (compatible; DUDE-DevTools-Fetcher/1.0)';
const MAX_LOCATION_LENGTH = 8192;

export type BlockReason =
  | 'scheme' | 'port' | 'userinfo' | 'host-name' | 'address' | 'dns' | 'bad-url' | 'too-many-redirects' | 'bad-redirect'
  | 'too-large' | 'timeout' | 'content-encoding' | 'content-type' | 'network' | 'aborted';

const NEUTRAL_MESSAGES: Readonly<Record<BlockReason, string>> = {
  scheme: 'Only http and https addresses can be fetched.',
  port: 'Only the standard web ports can be fetched.',
  userinfo: 'Addresses with credentials are refused.',
  'host-name': 'That host name is not allowed.',
  address: 'That address is not allowed.',
  dns: 'The host did not resolve.',
  'bad-url': 'The address is not valid.',
  'too-many-redirects': 'The address redirected too many times.',
  'bad-redirect': 'The address redirected somewhere that cannot be followed.',
  'too-large': 'The reply is larger than the limit.',
  timeout: 'The fetch took too long.',
  'content-encoding': 'A compressed reply was refused.',
  'content-type': 'The reply is not the kind of content that was expected.',
  network: 'The host could not be reached.',
  aborted: 'The fetch was cancelled.',
};

/** The neutral refusal of the fetcher: a closed code and a fixed sentence, never an address, host or URL. `hop` is 0 for the first request. */
export class SafeFetchError extends Error {
  override readonly name = 'SafeFetchError';
  constructor(readonly reason: BlockReason, readonly hop = 0) {
    super(NEUTRAL_MESSAGES[reason]);
  }
}

export type ResolveAll = (hostname: string) => Promise<LookupAddress[]>;

/** The system resolver: every address of the name, in the order the system gives them. */
export const systemResolveAll: ResolveAll = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });

export interface BlockedEvent {
  reason: BlockReason;
  /** The host name of the hop (a literal IP for a literal URL); empty for the whole-fetch timeout. Never a URL or path. */
  host: string;
  hop: number;
}

export interface SafeFetchOptions {
  kind?: FetchKind;
  /** Overrides the cap of `kind`. */
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Replaces the system resolver (specs). */
  resolveAll?: ResolveAll;
  /** Checked on the headers of a final 2xx reply, before any body is read; a `false` answer refuses with `content-type`. */
  accept?: (contentType: string | null) => boolean;
  /**
   * A POST with a body (32-SS5, Milestone 1026: the local AI adapter's JSON requests). The default is a GET with no body, which is every other caller. A POST is made to ONE checked address only:
   * a failure after the connection started is never retried on the next address, so a request body is not sent twice. `headers` may not override Host, Connection, Accept-Encoding, Content-Length or User-Agent.
   */
  method?: 'GET' | 'POST';
  body?: Buffer;
  headers?: Readonly<Record<string, string>>;
  /** `refuse` turns any redirect into a `bad-redirect` refusal instead of following it (the AI adapters never follow one). Default `follow`. */
  redirects?: 'follow' | 'refuse';
  /** Aborts the whole fetch (`aborted`). */
  signal?: AbortSignal;
  onBlocked?: (event: BlockedEvent) => void;
}

/** One request of the chain: the name, EVERY address that was checked, and the one the socket was pinned to. */
export interface SafeFetchHop {
  host: string;
  addresses: string[];
  connectedTo: string;
}

export interface SafeFetchResult {
  /** The status of the final reply. A 4xx or 5xx is returned (with an empty body), not thrown; the caller decides. */
  status: number;
  /** The URL after every redirect. */
  finalUrl: string;
  contentType: string | null;
  /** The whole body, at most the cap. Empty for a status of 400 or more. */
  body: Buffer;
  redirects: number;
  /** Every request made, in order, with all the addresses checked for it. */
  hops: SafeFetchHop[];
}

export type SafeFetch = (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResult>;

export interface FetcherPolicy {
  allowedPorts: readonly number[];
  /** Whether a resolved or literal address may be connected to. Production: public only. */
  isAddressAllowed(address: string): boolean;
  /** Refuse `localhost` and friends by name. */
  denyLocalNames: boolean;
  /** Specs only: after the checks passed on `checked`, connect to this address and port instead. */
  connectOverride?: (checked: string, port: number) => { address: string; port: number };
}

interface Checked {
  url: URL;
  host: string;
  addresses: string[];
  port: number;
}

class Deadline {
  private timer: NodeJS.Timeout | undefined;
  private readonly cleanups = new Set<() => void>();
  readonly at: number;
  readonly expired: Promise<never>;
  fired = false;
  private trigger: (reason: BlockReason) => void = () => {};
  constructor(totalMs: number, onFire: () => void) {
    this.at = Date.now() + totalMs;
    this.expired = new Promise<never>((_, reject) => {
      this.trigger = (reason) => {
        if (this.fired) return;
        this.fired = true;
        if (this.timer !== undefined) clearTimeout(this.timer);
        for (const cleanup of this.cleanups) cleanup();
        onFire();
        reject(new SafeFetchError(reason, -1));
      };
      this.timer = setTimeout(() => this.trigger('timeout'), totalMs);
    });
    this.expired.catch(() => { /* observed by the race in `run` */ });
  }
  /** Ends the fetch now (a caller's abort). */
  abort(): void { this.trigger('aborted'); }
  remaining(): number { return Math.max(1, this.at - Date.now()); }
  /** Registers something to tear down when the deadline fires (the live request); returns its unregister. */
  onFire(cleanup: () => void): () => void {
    this.cleanups.add(cleanup);
    return () => { this.cleanups.delete(cleanup); };
  }
  stop(): void { if (this.timer !== undefined) clearTimeout(this.timer); }
}

export function createFetcher(policy: FetcherPolicy): SafeFetch {
  return async function safeFetch(rawUrl, options = {}) {
    const cap = options.maxBytes ?? BODY_CAPS[options.kind ?? 'html'];
    const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
    const hops: SafeFetchHop[] = [];
    const deadline = new Deadline(options.timeoutMs ?? TOTAL_TIMEOUT_MS, () => options.onBlocked?.({ reason: 'timeout', host: '', hop: -1 }));

    const refuse = (reason: BlockReason, host: string, hop: number): never => {
      options.onBlocked?.({ reason, host, hop });
      throw new SafeFetchError(reason, hop);
    };

    async function check(url: URL, hop: number): Promise<Checked> {
      if (deadline.fired) throw new SafeFetchError('timeout', hop);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse('scheme', host, hop);
      if (url.username !== '' || url.password !== '') refuse('userinfo', host, hop);
      const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
      if (!policy.allowedPorts.includes(port)) refuse('port', host, hop);
      if (host === '') refuse('bad-url', host, hop);
      if (isIP(host) !== 0) {
        // The WHATWG URL parser has already turned decimal, octal and hex IPv4 literals into dotted decimal.
        if (!policy.isAddressAllowed(host)) refuse('address', host, hop);
        return { url, host, addresses: [host], port };
      }
      if (policy.denyLocalNames && isLocalHostName(host)) refuse('host-name', host, hop);
      const resolveAll = options.resolveAll ?? systemResolveAll;
      let answers: LookupAddress[];
      let timer: NodeJS.Timeout | undefined;
      try {
        answers = await Promise.race([
          resolveAll(host),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('dns-timeout')), deadline.remaining()); }),
        ]);
      } catch {
        return refuse('dns', host, hop);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (answers.length === 0) refuse('dns', host, hop);
      // EVERY answer must be allowed: a name that mixes a public and a metadata address is hostile.
      for (const answer of answers) if (!policy.isAddressAllowed(answer.address)) refuse('address', host, hop);
      return { url, host, addresses: [...new Set(answers.map((a) => a.address))], port };
    }

    interface Outgoing { method: 'GET' | 'POST'; body: Buffer | undefined; headers: Record<string, string> }
    const RESERVED_HEADERS = new Set(['host', 'connection', 'accept-encoding', 'content-length', 'user-agent']);
    const callerHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(options.headers ?? {})) if (!RESERVED_HEADERS.has(name.toLowerCase())) callerHeaders[name] = value;
    const outgoing: Outgoing = { method: options.method ?? 'GET', body: options.body, headers: callerHeaders };

    interface Reply { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

    /** One request to one pinned address. `connected` is false when it failed before any reply (so the next address may be tried). */
    function requestOnce(checked: Checked, address: string, hop: number, send: Outgoing): Promise<{ reply: Reply } | { error: SafeFetchError; connected: boolean; reported: boolean }> {
      const { url, port } = checked;
      const override = policy.connectOverride?.(address, port);
      const lib = url.protocol === 'https:' ? https : http;
      return new Promise((resolve) => {
        let replied = false;
        let settled = false;
        let release = (): void => {};
        const settle = (value: { reply: Reply } | { error: SafeFetchError; connected: boolean; reported: boolean }): void => {
          if (settled) return;
          settled = true;
          release();
          resolve(value);
        };
        const fail = (reason: BlockReason, blocked: boolean): void => {
          if (blocked) options.onBlocked?.({ reason, host: checked.host, hop });
          settle({ error: new SafeFetchError(reason, hop), connected: replied, reported: blocked });
        };
        const req = lib.request(
          {
            protocol: url.protocol,
            hostname: checked.host,
            port: override?.port ?? port,
            path: `${url.pathname}${url.search}`,
            method: send.method,
            agent: false, // no keep-alive pooling, no state shared between fetches
            // SNI and certificate verification keep the name; a literal IP sends no SNI.
            ...(isIP(checked.host) === 0 ? { servername: checked.host } : {}),
            // The connection goes to the address that was CHECKED; the name is never resolved again.
            lookup: (_host: string, lookupOptions: { all?: boolean }, callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void) => {
              const target = override?.address ?? address;
              const family = isIP(target);
              if (lookupOptions.all === true) callback(null, [{ address: target, family }]);
              else callback(null, target, family);
            },
            headers: { Accept: '*/*', ...send.headers, Host: url.host, 'User-Agent': GENERIC_USER_AGENT, 'Accept-Encoding': 'identity', Connection: 'close', ...(send.body === undefined ? {} : { 'Content-Length': String(send.body.length) }) }, // no Cookie, and no Authorization unless the caller (the AI adapter) sets one
          } as http.RequestOptions,
          (res) => {
            replied = true;
            const status = res.statusCode ?? 0;
            const headers = res.headers;
            const refuseReply = (reason: BlockReason): void => { res.destroy(); req.destroy(); fail(reason, true); };
            if (status >= 300) {
              // A redirect or an error carries no body we keep.
              res.destroy();
              req.destroy();
              settle({ reply: { status, headers, body: Buffer.alloc(0) } });
              return;
            }
            const encoding = String(headers['content-encoding'] ?? 'identity').toLowerCase();
            if (encoding !== 'identity') { refuseReply('content-encoding'); return; }
            const contentType = typeof headers['content-type'] === 'string' ? headers['content-type'] : null;
            if (options.accept !== undefined && !options.accept(contentType)) { refuseReply('content-type'); return; }
            const declared = Number(headers['content-length']);
            if (Number.isFinite(declared) && declared > cap) { refuseReply('too-large'); return; }
            const chunks: Buffer[] = [];
            let total = 0;
            res.on('data', (chunk: Buffer) => {
              total += chunk.length;
              if (total > cap) { refuseReply('too-large'); return; }
              chunks.push(chunk);
            });
            res.on('end', () => settle({ reply: { status, headers, body: Buffer.concat(chunks) } }));
            res.on('error', () => fail('network', false));
            res.on('close', () => { if (!res.complete) fail('network', false); });
          },
        );
        release = deadline.onFire(() => { req.destroy(); settle({ error: new SafeFetchError('timeout', hop), connected: true, reported: true }); });
        req.on('error', () => fail('network', false));
        if (send.body === undefined) req.end(); else req.end(send.body);
      });
    }

    async function request(checked: Checked, hop: number): Promise<Reply> {
      if (deadline.fired) throw new SafeFetchError('timeout', hop);
      let last: SafeFetchError = new SafeFetchError('network', hop);
      for (const address of checked.addresses) {
        const outcome = await requestOnce(checked, address, hop, outgoing);
        if ('reply' in outcome) {
          hops.push({ host: checked.host, addresses: checked.addresses, connectedTo: address });
          return outcome.reply;
        }
        // Only a failure to connect moves on to the next checked address; a reply that went wrong is the answer.
        if (outcome.connected) {
          if (!outcome.reported) options.onBlocked?.({ reason: outcome.error.reason, host: checked.host, hop });
          throw outcome.error;
        }
        last = outcome.error;
        if (outgoing.method !== 'GET') break; // a body is sent to one pinned address only
      }
      options.onBlocked?.({ reason: last.reason, host: checked.host, hop });
      throw last;
    }

    async function run(): Promise<SafeFetchResult> {
      let current: URL;
      try { current = new URL(rawUrl); } catch { return refuse('bad-url', '', 0); }
      for (let hop = 0; ; hop++) {
        const checked = await check(current, hop);
        const reply = await request(checked, hop);
        if ([301, 302, 303, 307, 308].includes(reply.status)) {
          if (options.redirects === 'refuse') return refuse('bad-redirect', checked.host, hop);
          const location = reply.headers.location;
          if (typeof location !== 'string' || location === '' || location.length > MAX_LOCATION_LENGTH) return refuse('bad-redirect', checked.host, hop);
          if (hop >= maxRedirects) return refuse('too-many-redirects', checked.host, hop);
          try { current = new URL(location, current); } catch { return refuse('bad-redirect', checked.host, hop); }
          continue;
        }
        const contentType = typeof reply.headers['content-type'] === 'string' ? reply.headers['content-type'] : null;
        return { status: reply.status, finalUrl: current.href, contentType, body: reply.body, redirects: hop, hops };
      }
    }

    const onAbort = (): void => deadline.abort();
    if (options.signal?.aborted === true) deadline.abort(); else options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await Promise.race([run(), deadline.expired]);
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      deadline.stop();
    }
  };
}
