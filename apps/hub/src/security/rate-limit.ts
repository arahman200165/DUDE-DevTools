import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { envelope } from '../server/errors.js';
import { isApiPath } from './headers.js';
import { addressGroup } from './address-group.js';
import { classifyCredential, isGuestRequest, isPublicLinkRequest } from './request-guard.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Opt a route into the stricter credential-endpoint bucket. */
    authLimited?: boolean;
    /** A guest sign-in start (32-SS6): the stricter guest bucket, beside the guest per-address one. */
    guestSignIn?: boolean;
    /** Opening a public link (32-SS6): the stricter public bucket, beside the public per-address one. */
    publicOpen?: boolean;
  }
}

export interface BucketPolicy { perMinute: number; burst: number }

/** Per principal (session or device) for authenticated routes, and per client address for credential-less requests. */
export const GLOBAL_POLICY: BucketPolicy = { perMinute: 300, burst: 60 };
/** Credential endpoints (sign-in, recovery, enrolment): per client address. */
export const AUTH_POLICY: BucketPolicy = { perMinute: 20, burst: 10 };
/** Per principal for web read routes (`GET /api/v1/web/*`, `GET /api/v1/sync/changes`). */
export const READ_POLICY: BucketPolicy = { perMinute: 600, burst: 120 };
/** Per client address for ALL API traffic: a generous flood guard that runs before any credential is checked. */
export const FLOOD_POLICY: BucketPolicy = { perMinute: 1200, burst: 240 };

/**
 * `/api/v1/ingest/*` (32-SS1, Milestone 843, PD-119): its own buckets, separate from every owner and device limit. A VALID token is metered
 * per token id (a capture client is a script, so the allowance is modest); a refused attempt (unknown, expired, revoked, wrong credential
 * family) takes from a per-address failure bucket that is checked BEFORE any token is evaluated, so guessing is capped per address whatever
 * the owner routes allow. Failures also count toward the automatic IP block like failed logins (`ip-block.ts`).
 */
export const INGEST_TOKEN_POLICY: BucketPolicy = { perMinute: 60, burst: 20 };
/**
 * Ingest uploads (32-SS3, Milestone 895, PD-189): a file is many chunk requests, so a token holding `ingest:upload` is metered in its own bucket at 600 per minute (burst 120),
 * counted per request of the upload family (a chunk is the bulk of them). Captures and ping keep the 60 per minute bucket above; the two never draw on each other.
 */
export const INGEST_UPLOAD_POLICY: BucketPolicy = { perMinute: 600, burst: 120 };
/**
 * Ingest mail (32-SS3, Milestone 905 part B, PD-192): the Email Worker posts one request per message, and a message costs a worker-pool parse (about 120 to 145 MB of memory for a large one), so a
 * token holding `ingest:mail` is metered in its own, modest bucket: 30 per minute (burst 30). A refusal carries `Retry-After`, and the Worker throws on a 429 so Cloudflare gives the sender a
 * temporary failure and the sender retries by its own policy. The capture and upload buckets never draw on it.
 */
export const INGEST_MAIL_POLICY: BucketPolicy = { perMinute: 30, burst: 30 };
export const INGEST_FAILURE_POLICY: BucketPolicy = { perMinute: 10, burst: 10 };

/**
 * The guest surface `/api/v1/guest/*` (32-SS6, Milestone 1055, PD-281): its own buckets, so guest traffic never draws on the owner's. Per address for every request, a stricter one per address for the two
 * anonymous sign-in starts, and per guest (PD-274: 120 a minute) once the guest session resolved.
 */
export const GUEST_ADDRESS_POLICY: BucketPolicy = { perMinute: 300, burst: 60 };
export const GUEST_SIGNIN_POLICY: BucketPolicy = { perMinute: 10, burst: 10 };
export const GUEST_PRINCIPAL_POLICY: BucketPolicy = { perMinute: 120, burst: 40 };

/**
 * The public surface `/api/v1/public/*` (32-SS6, Milestone 1061, PD-277, PD-281): anonymous, with its own buckets, keyed by address group (an IPv6 /64). One for every request and a stricter one for opening a
 * link (30 visits a minute per address).
 */
export const PUBLIC_ADDRESS_POLICY: BucketPolicy = { perMinute: 300, burst: 60 };
export const PUBLIC_OPEN_POLICY: BucketPolicy = { perMinute: 30, burst: 30 };

interface Bucket { tokens: number; at: number }

class TokenBuckets {
  private readonly buckets = new Map<string, Bucket>();
  constructor(private readonly policy: BucketPolicy) {}

  /** Returns 0 when allowed, otherwise the whole seconds to wait. */
  take(key: string, now: number): number {
    const ratePerMs = this.policy.perMinute / 60_000;
    const bucket = this.buckets.get(key) ?? { tokens: this.policy.burst, at: now };
    bucket.tokens = Math.min(this.policy.burst, bucket.tokens + Math.max(0, now - bucket.at) * ratePerMs);
    bucket.at = now;
    this.buckets.set(key, bucket);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - bucket.tokens) / ratePerMs / 1000));
  }

  /** Seconds to wait when the bucket is empty, else 0, WITHOUT taking a token. */
  peek(key: string, now: number): number {
    const bucket = this.buckets.get(key);
    if (bucket === undefined) return 0;
    const ratePerMs = this.policy.perMinute / 60_000;
    const tokens = Math.min(this.policy.burst, bucket.tokens + Math.max(0, now - bucket.at) * ratePerMs);
    return tokens >= 1 ? 0 : Math.max(1, Math.ceil((1 - tokens) / ratePerMs / 1000));
  }

  /** Drops keys that have refilled completely (they carry no state). */
  sweep(now: number): void {
    const fullMs = (this.policy.burst / this.policy.perMinute) * 60_000;
    for (const [key, bucket] of this.buckets) if (now - bucket.at >= fullMs) this.buckets.delete(key);
  }

  get size(): number { return this.buckets.size; }
}

export interface RateLimiter {
  /** Early, per client address. `anonymous` = the request presents no credential. Seconds to wait, or 0. */
  checkAddress(ip: string, kind: { authLimited: boolean; anonymous: boolean; guest?: boolean; guestSignIn?: boolean; public?: boolean; publicOpen?: boolean }): number;
  /** After a guest session resolved: that guest's own bucket. Seconds to wait, or 0. */
  checkGuest(guestId: string): number;
  /** After authentication, per principal key (`owner:<session>` or `device:<id>`). Seconds to wait, or 0. */
  checkPrincipal(key: string, read: boolean): number;
  /** Ingest, before any token is evaluated: seconds to wait while this address has used up its failure allowance (takes nothing). */
  checkIngestAddress(ip: string): number;
  /** Ingest: a refused attempt from this address (takes one token from its failure bucket). */
  noteIngestFailure(ip: string): void;
  /** Ingest, after a token resolved: its own bucket, keyed by the token id (the upload bucket for `ingest:upload`, the mail bucket for `ingest:mail`, the capture bucket for every other scope). Seconds to wait, or 0. */
  checkIngestToken(tokenId: string, scope?: string): number;
  /** True when the most recent `checkAddress` rejection came from the per-address flood bucket. */
  readonly lastRejectionWasFlood: boolean;
  sweep(): void;
  readonly size: number;
}

export interface RateLimiterOptions {
  now?: () => number;
  /** Credential-less requests (per address) and authenticated requests (per principal). */
  global?: BucketPolicy;
  auth?: BucketPolicy;
  read?: BucketPolicy;
  flood?: BucketPolicy;
  ingestToken?: BucketPolicy;
  ingestUpload?: BucketPolicy;
  ingestMail?: BucketPolicy;
  ingestFailure?: BucketPolicy;
  guestAddress?: BucketPolicy;
  guestSignIn?: BucketPolicy;
  guest?: BucketPolicy;
  publicAddress?: BucketPolicy;
  publicOpen?: BucketPolicy;
}

export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const now = options.now ?? Date.now;
  const flood = new TokenBuckets(options.flood ?? FLOOD_POLICY);
  const anonymous = new TokenBuckets(options.global ?? GLOBAL_POLICY);
  const auth = new TokenBuckets(options.auth ?? AUTH_POLICY);
  const principal = new TokenBuckets(options.global ?? GLOBAL_POLICY);
  const read = new TokenBuckets(options.read ?? READ_POLICY);
  const ingestToken = new TokenBuckets(options.ingestToken ?? INGEST_TOKEN_POLICY);
  const ingestUpload = new TokenBuckets(options.ingestUpload ?? INGEST_UPLOAD_POLICY);
  const ingestMail = new TokenBuckets(options.ingestMail ?? INGEST_MAIL_POLICY);
  const ingestFailure = new TokenBuckets(options.ingestFailure ?? INGEST_FAILURE_POLICY);
  const guestAddress = new TokenBuckets(options.guestAddress ?? GUEST_ADDRESS_POLICY);
  const guestSignIn = new TokenBuckets(options.guestSignIn ?? GUEST_SIGNIN_POLICY);
  const guest = new TokenBuckets(options.guest ?? GUEST_PRINCIPAL_POLICY);
  const publicAddress = new TokenBuckets(options.publicAddress ?? PUBLIC_ADDRESS_POLICY);
  const publicOpen = new TokenBuckets(options.publicOpen ?? PUBLIC_OPEN_POLICY);
  let lastFlood = false;
  return {
    checkGuest: (guestId) => guest.take(guestId, now()),
    get lastRejectionWasFlood() { return lastFlood; },
    checkAddress(ip, kind) {
      const t = now();
      const wait = flood.take(ip, t);
      lastFlood = wait > 0;
      if (wait > 0) return wait;
      if (kind.guest === true) {
        const own = guestAddress.take(ip, t);
        if (own > 0) return own;
        return kind.guestSignIn === true ? guestSignIn.take(ip, t) : 0;
      }
      if (kind.public === true) {
        const group = addressGroup(ip);
        const own = publicAddress.take(group, t);
        if (own > 0) return own;
        return kind.publicOpen === true ? publicOpen.take(group, t) : 0;
      }
      if (!kind.anonymous && !kind.authLimited) return 0; // an authenticated request is metered per principal later
      const global = anonymous.take(ip, t);
      if (global > 0) return global;
      return kind.authLimited ? auth.take(ip, t) : 0;
    },
    checkIngestAddress: (ip) => ingestFailure.peek(ip, now()),
    noteIngestFailure(ip) { ingestFailure.take(ip, now()); },
    checkIngestToken: (tokenId, scope) => (scope === 'ingest:upload' ? ingestUpload : scope === 'ingest:mail' ? ingestMail : ingestToken).take(tokenId, now()),
    checkPrincipal(key, isRead) {
      return (isRead ? read : principal).take(key, now());
    },
    sweep() {
      const t = now();
      for (const buckets of [flood, anonymous, auth, principal, read, ingestToken, ingestUpload, ingestMail, ingestFailure, guestAddress, guestSignIn, guest, publicAddress, publicOpen]) buckets.sweep(t);
    },
    get size() { return flood.size + anonymous.size + auth.size + principal.size + read.size + ingestToken.size + ingestUpload.size + ingestMail.size + ingestFailure.size + guestAddress.size + guestSignIn.size + guest.size + publicAddress.size + publicOpen.size; },
  };
}

export function tooMany(reply: FastifyReply, wait: number): FastifyReply {
  return reply
    .code(429)
    .type('application/json')
    .header('Retry-After', String(wait))
    .header('Cache-Control', 'no-store')
    .send(envelope('rate-limited', 'Too many requests. Try again later.'));
}

/**
 * Per-address flood guard plus the credential-less/auth buckets. The address is `request.ip`: the socket peer, or, in
 * reverse-proxy mode and only for a configured trusted proxy, the client address from `X-Forwarded-For`. Authenticated
 * requests are metered per principal by `withPrincipalLimit` after auth. Idle keys are swept periodically.
 */
export function registerRateLimit(app: FastifyInstance, limiter: RateLimiter, sweepIntervalMs = 60_000, options: { onFlood?: (ip: string) => void } = {}): void {
  app.addHook('onRequest', async (request, reply) => {
    // The public web bundle is dozens of module requests per page load; only API calls consume tokens.
    if (!isApiPath(request.url)) return;
    const ip = request.ip || 'unknown';
    const wait = limiter.checkAddress(ip, {
      authLimited: request.routeOptions.config?.authLimited === true,
      anonymous: classifyCredential(request).kind === 'none',
      guest: isGuestRequest(request),
      guestSignIn: request.routeOptions.config?.guestSignIn === true,
      public: isPublicLinkRequest(request),
      publicOpen: request.routeOptions.config?.publicOpen === true,
    });
    if (wait === 0) return;
    if (limiter.lastRejectionWasFlood) options.onFlood?.(ip);
    return tooMany(reply, wait);
  });
  const timer = setInterval(() => limiter.sweep(), sweepIntervalMs);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); });
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `withPrincipalLimit` once auth resolved the principal (`owner:<session hash>` or `device:<id>`). */
    principalKey?: string;
  }
}

const READ_PATHS = ['/api/v1/web/', '/api/v1/sync/changes'];

/** GET routes under `/api/v1/web/` and `/api/v1/sync/changes` use the higher read policy. */
export function isReadRoute(request: Pick<FastifyRequest, 'method' | 'url'>): boolean {
  if (request.method !== 'GET') return false;
  const pathname = request.url.split('?')[0] ?? '/';
  return READ_PATHS.some((prefix) => (prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix));
}

type Resolver = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

/**
 * Wraps an auth preHandler (`requireOwner`, `requireDevice`): after it attaches the principal, the request is metered
 * against that principal's bucket (once per request). A failed authentication is not metered here: the per-address flood
 * guard already ran for it.
 */
export function withPrincipalLimit(limiter: RateLimiter, resolve: Resolver, keyOf: (request: FastifyRequest) => string | undefined): Resolver {
  return async (request, reply) => {
    const failed = await resolve(request, reply);
    if (failed !== undefined) return failed;
    const key = keyOf(request);
    if (key === undefined || request.principalKey !== undefined) return undefined;
    request.principalKey = key;
    const wait = limiter.checkPrincipal(key, isReadRoute(request));
    return wait > 0 ? tooMany(reply, wait) : undefined;
  };
}
