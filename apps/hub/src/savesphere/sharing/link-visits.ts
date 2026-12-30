import { randomBytes } from 'node:crypto';
import { SHARING_LIMITS, publicLinkState, publicVisitAllowed, shareState } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { verifyPassword } from '../../auth/password.js';
import { addressGroup } from '../../security/address-group.js';
import { audit } from '../../security/audit.js';
import { BLOCK_WINDOW_MS, noteCredentialFailure } from '../../security/ip-block.js';
import { THROTTLE_WINDOW_MS, checkThrottleKeys, recordFailureKeys, throttleKeys } from '../../security/throttle.js';
import { iso } from '../context.js';
import { PUBLIC_LINK_COLUMNS, hashLinkSecret, publicLinkLifetime } from './link-service.js';
import type { PublicLinkRow } from './link-service.js';
import { createTargetReach } from './target-reach.js';
import type { ReachEngine } from './target-reach.js';

/**
 * What an anonymous visitor does with a public link (32-SS6, Milestone 1061, PD-270, PD-277, PD-281): open it (token, then password) and keep a visit. The caller has already refused when sharing is off or
 * paused and passes `sharingActive` so it is asked again after the slow password check.
 *
 * ONE VIEW PER VISIT. Admitting a visitor raises `view_count` in one conditional update and gives the visit that number; opening again with a live visit counts nothing. A visit stands while
 * `publicVisitAllowed` says so: revocation, expiry and a lowered view limit end it on the next request, and an answer still being sent asks `isLive` before each chunk (`guest-stream.ts`).
 *
 * WHAT ANONYMOUS TRAFFIC CAN FILL. Unknown tokens count in the per-address-group `public-link` throttle and the IP block, never a global key and never the owner's kinds. Refusals write at most
 * `PUBLIC_REFUSAL_ROWS_PER_HOUR` audit rows an hour and then one `public-link.audit-limited` row. Visits and wrong passwords are counted per link per day (bounded). Visit rows are capped per link and per
 * link and address group, the oldest ending first. A token that names a dead link is not a guess and is not counted.
 *
 * PASSWORD ATTEMPTS are counted before the check, per link and address group (5 in 15 minutes), so strangers cannot lock the link's audience out; a much higher per-link ceiling bounds guessing from many
 * addresses, and only someone holding the token can reach either.
 */
export const PUBLIC_REFUSAL_ROWS_PER_HOUR = 30;
/** Argon2id takes 64 MiB: no more than this many link passwords are checked at once. */
export const PUBLIC_PASSWORD_CHECKS_AT_ONCE = 2;

const ATTEMPT_PREFIX = 'public-password:';
const TOKEN_PREFIX = 'public-link:';
const HOUR_MS = 60 * 60_000;

export interface PublicVisit {
  linkId: string;
  visitHash: string;
  expiresAt: string;
  hideDownloads: boolean;
  stripMetadata: boolean;
}

export type PublicOpenResult =
  | { status: 'open'; visit: PublicVisit; /** The new cookie value; absent when the presented visit was kept. */ token?: string }
  | { status: 'password-required' | 'unavailable' | 'wrong-password' | 'busy' | 'off' }
  | { status: 'locked'; retryAfterMs: number };

export interface PublicOpenInput {
  token: string;
  password?: string | undefined;
  /** The client address (`request.ip`). */
  ip: string;
  /** The visit cookie the browser presents for a link, if any. */
  heldVisit(linkId: string): string | undefined;
}

export interface PublicVisitsOptions {
  /** `dude-devtools.db`: throttle, IP block and audit. */
  hubDb: Db;
  /** The open `savesphere.db`, absent until SaveSphere storage exists. */
  db: () => Db | undefined;
  engine: () => ReachEngine | undefined;
  sharingActive: () => boolean;
  now: () => number;
}

export interface PublicVisits {
  open(input: PublicOpenInput): Promise<PublicOpenResult>;
  /** The live visit of this link behind a cookie value, or null. */
  resolve(linkId: string, token: string): PublicVisit | null;
  /** Whether an answer being sent under this visit may continue. */
  isLive(visit: Pick<PublicVisit, 'linkId' | 'visitHash'>): boolean;
  /** Whether the link's target still reaches anything (not trashed, gone or unrunnable). */
  reaches(linkId: string): boolean;
}

/** Ends every visit: "Pause all sharing" and a reactivated Hub. */
export const closeAllPublicVisits = (db: Db): number => Number(db.prepare('DELETE FROM public_visits').run().changes);

/** A new password starts its attempt counters again. */
export function clearPublicPasswordAttempts(hubDb: Db, linkId: string): void {
  const key = `${ATTEMPT_PREFIX}${linkId}`;
  // `;` is the character after `:`, so the range is exactly this link's per-address keys.
  hubDb.prepare('DELETE FROM throttle WHERE throttle_key = ? OR (throttle_key >= ? AND throttle_key < ?)').run(key, `${key}:`, `${key};`);
}

export function createPublicVisits(options: PublicVisitsOptions): PublicVisits {
  const { hubDb, now } = options;
  let budget = { since: 0, rows: 0, marked: false };
  let checking = 0;

  const linkRow = (db: Db, where: 'id' | 'token_hash', value: string): PublicLinkRow | undefined =>
    db.prepare(`SELECT ${PUBLIC_LINK_COLUMNS} FROM public_links WHERE ${where} = ?`).get(value) as PublicLinkRow | undefined;
  const ended = (row: PublicLinkRow): boolean => shareState({ expiresAt: row.expires_at, revokedAt: row.revoked_at }, now()) !== 'live';
  const reachesRow = (db: Db, row: PublicLinkRow): boolean => createTargetReach({ db, engine: options.engine })(row) !== null;

  function refusal(ip: string, detail: Record<string, string>): void {
    const at = now();
    if (at - budget.since >= HOUR_MS) budget = { since: at, rows: 0, marked: false };
    if (budget.rows < PUBLIC_REFUSAL_ROWS_PER_HOUR) {
      budget.rows += 1;
      audit(hubDb, { event: 'public-link.refused', outcome: 'denied', actorKind: 'anonymous', ip, detail, now: at });
    } else if (!budget.marked) {
      budget.marked = true;
      audit(hubDb, { event: 'public-link.audit-limited', outcome: 'success', actorKind: 'anonymous', ip, detail: { limit: PUBLIC_REFUSAL_ROWS_PER_HOUR }, now: at });
    }
  }

  /**
   * Counters that no longer mean anything are removed, at most once a minute, when anonymous traffic writes one: this surface's own, and the IP block's per-address failure counters (which a visitor moving
   * through addresses would otherwise pile up; one older than its window already counts as absent).
   */
  let prunedAt = 0;
  function pruneCounters(): void {
    const at = now();
    if (at - prunedAt < 60_000) return;
    prunedAt = at;
    const drop = (prefix: string, windowMs: number): void => {
      // `;` is the character after `:`, so the range is exactly this prefix.
      hubDb.prepare('DELETE FROM throttle WHERE throttle_key >= ? AND throttle_key < ? AND window_started_at <= ? AND (next_allowed_at IS NULL OR next_allowed_at <= ?)')
        .run(`${prefix}:`, `${prefix};`, iso(at - windowMs), iso(at));
    };
    drop(ATTEMPT_PREFIX.slice(0, -1), SHARING_LIMITS.publicPasswordWindowMs);
    drop(TOKEN_PREFIX.slice(0, -1), THROTTLE_WINDOW_MS);
    drop('any-fail', BLOCK_WINDOW_MS);
  }

  interface Counter { failures: number; window_started_at: string }
  /** The counter in its current window; an older one counts as absent. */
  const counter = (key: string): Counter | undefined => {
    const row = hubDb.prepare('SELECT failures, window_started_at FROM throttle WHERE throttle_key = ?').get(key) as Counter | undefined;
    return row !== undefined && now() - Date.parse(row.window_started_at) < SHARING_LIMITS.publicPasswordWindowMs ? row : undefined;
  };

  /** Takes one attempt from both counters, or says how long to wait. `last` is true when it was the last one a counter had. */
  function reserveAttempt(linkId: string, group: string): { retryAfterMs: number } | { last: boolean } {
    pruneCounters();
    const limits = [
      { key: `${ATTEMPT_PREFIX}${linkId}:${group}`, max: SHARING_LIMITS.publicPasswordAttempts },
      { key: `${ATTEMPT_PREFIX}${linkId}`, max: SHARING_LIMITS.publicPasswordAttemptsPerLink },
    ].map((limit) => ({ ...limit, row: counter(limit.key) }));
    const full = limits.filter((l) => (l.row?.failures ?? 0) >= l.max);
    if (full.length > 0) return { retryAfterMs: Math.max(1, ...full.map((l) => Date.parse(l.row!.window_started_at) + SHARING_LIMITS.publicPasswordWindowMs - now())) };
    for (const l of limits) {
      hubDb.prepare(
        `INSERT INTO throttle(throttle_key, failures, window_started_at, next_allowed_at) VALUES(?, ?, ?, NULL)
         ON CONFLICT(throttle_key) DO UPDATE SET failures = excluded.failures, window_started_at = excluded.window_started_at`,
      ).run(l.key, (l.row?.failures ?? 0) + 1, l.row?.window_started_at ?? iso(now()));
    }
    return { last: limits.some((l) => (l.row?.failures ?? 0) + 1 >= l.max) };
  }

  /** A right password was not a guess. */
  function returnAttempt(linkId: string, group: string): void {
    hubDb.prepare('DELETE FROM throttle WHERE throttle_key = ?').run(`${ATTEMPT_PREFIX}${linkId}:${group}`);
    hubDb.prepare('UPDATE throttle SET failures = failures - 1 WHERE throttle_key = ? AND failures > 0').run(`${ATTEMPT_PREFIX}${linkId}`);
  }

  function countDay(db: Db, linkId: string, column: 'visits' | 'password_failures'): void {
    const day = iso(now()).slice(0, 10);
    const fresh = db.prepare('SELECT 1 AS x FROM public_link_days WHERE link_id = ? AND day = ?').get(linkId, day) === undefined;
    db.prepare(`INSERT INTO public_link_days(link_id, day, ${column}) VALUES(?, ?, 1) ON CONFLICT(link_id, day) DO UPDATE SET ${column} = ${column} + 1`).run(linkId, day);
    if (!fresh) return;
    db.prepare('DELETE FROM public_link_days WHERE day < ?').run(iso(now() - SHARING_LIMITS.publicAccessDays * 24 * HOUR_MS).slice(0, 10));
    db.prepare('DELETE FROM public_link_days WHERE rowid IN (SELECT rowid FROM public_link_days ORDER BY day DESC, rowid DESC LIMIT -1 OFFSET ?)').run(SHARING_LIMITS.publicAccessRows);
  }

  /** One view and one visit, or null when the last view was just taken or the link has changed. */
  function admit(db: Db, linkId: string, group: string): PublicOpenResult | null {
    const token = randomBytes(32).toString('base64url');
    const visitHash = hashLinkSecret(token);
    const addressHash = hashLinkSecret(group);
    const at = now();
    const expiresAt = iso(at + SHARING_LIMITS.publicVisitTtlMs);
    return transaction(db, () => {
      const row = linkRow(db, 'id', linkId);
      if (row === undefined || publicLinkState(publicLinkLifetime(row), at) !== 'live') return null;
      db.prepare('UPDATE public_links SET view_count = view_count + 1, last_viewed_at = ? WHERE id = ?').run(iso(at), linkId);
      db.prepare('DELETE FROM public_visits WHERE expires_at <= ?').run(iso(at));
      db.prepare('INSERT INTO public_visits(visit_hash, link_id, view_no, address_hash, created_at, expires_at) VALUES(?, ?, ?, ?, ?, ?)').run(visitHash, linkId, row.view_count + 1, addressHash, iso(at), expiresAt);
      db.prepare('DELETE FROM public_visits WHERE rowid IN (SELECT rowid FROM public_visits WHERE link_id = ? AND address_hash = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)')
        .run(linkId, addressHash, SHARING_LIMITS.publicVisitsPerLinkAndAddress);
      db.prepare('DELETE FROM public_visits WHERE rowid IN (SELECT rowid FROM public_visits WHERE link_id = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)').run(linkId, SHARING_LIMITS.publicVisitsPerLink);
      countDay(db, linkId, 'visits');
      return { status: 'open' as const, token, visit: { linkId, visitHash, expiresAt, hideDownloads: row.hide_downloads === 1, stripMetadata: row.strip_metadata === 1 } };
    });
  }

  function visitByHash(db: Db, linkId: string, visitHash: string): PublicVisit | null {
    const visit = db.prepare('SELECT view_no, expires_at FROM public_visits WHERE visit_hash = ? AND link_id = ?').get(visitHash, linkId) as { view_no: number; expires_at: string } | undefined;
    const row = visit === undefined ? undefined : linkRow(db, 'id', linkId);
    if (visit === undefined || row === undefined || !publicVisitAllowed(publicLinkLifetime(row), { viewNo: visit.view_no, expiresAt: visit.expires_at }, now())) return null;
    return { linkId, visitHash, expiresAt: visit.expires_at, hideDownloads: row.hide_downloads === 1, stripMetadata: row.strip_metadata === 1 };
  }

  const resolve: PublicVisits['resolve'] = (linkId, token) => {
    const db = options.db();
    return db === undefined ? null : visitByHash(db, linkId, hashLinkSecret(token));
  };

  return {
    resolve,

    isLive(visit) {
      const db = options.db();
      return db !== undefined && options.sharingActive() && visitByHash(db, visit.linkId, visit.visitHash) !== null;
    },

    reaches(linkId) {
      const db = options.db();
      const row = db === undefined ? undefined : linkRow(db, 'id', linkId);
      return db !== undefined && row !== undefined && reachesRow(db, row);
    },

    async open(input) {
      const db = options.db();
      if (db === undefined || !options.sharingActive()) return { status: 'off' };
      const group = addressGroup(input.ip);
      // Locked out per address group; the IP block counts the address itself.
      const keys = { ...throttleKeys['public-link'](group), address: input.ip };
      const decision = checkThrottleKeys(hubDb, keys, now());
      if (!decision.allowed) return { status: 'locked', retryAfterMs: decision.retryAfterMs };

      const row = linkRow(db, 'token_hash', hashLinkSecret(input.token));
      if (row === undefined) {
        pruneCounters();
        recordFailureKeys(hubDb, keys, now());
        refusal(input.ip, { reason: 'unknown-link' });
        return { status: 'unavailable' };
      }
      if (ended(row) || !reachesRow(db, row)) return { status: 'unavailable' };

      const held = input.heldVisit(row.id);
      const kept = held === undefined ? null : resolve(row.id, held);
      if (kept !== null) return { status: 'open', visit: kept };
      if (publicLinkState(publicLinkLifetime(row), now()) !== 'live') return { status: 'unavailable' };

      if (row.password_hash !== null) {
        if (input.password === undefined) return { status: 'password-required' };
        if (checking >= PUBLIC_PASSWORD_CHECKS_AT_ONCE) return { status: 'busy' };
        const attempt = reserveAttempt(row.id, group);
        if ('retryAfterMs' in attempt) return { status: 'locked', retryAfterMs: attempt.retryAfterMs };
        checking += 1;
        let right: boolean;
        try {
          right = await verifyPassword(input.password, { paramsJson: row.password_params!, salt: Buffer.from(row.password_salt!), hash: Buffer.from(row.password_hash) });
        } finally {
          checking -= 1;
        }
        // The check takes a while: sharing may have been paused, or the link revoked or changed, under it.
        const again = options.db() === db && options.sharingActive() ? linkRow(db, 'id', row.id) : undefined;
        if (again === undefined || ended(again) || again.revision !== row.revision) return { status: 'unavailable' };
        if (!right) {
          noteCredentialFailure(hubDb, input.ip, now());
          countDay(db, row.id, 'password_failures');
          if (attempt.last) refusal(input.ip, { reason: 'password-attempts', linkId: row.id });
          return { status: 'wrong-password' };
        }
        returnAttempt(row.id, group);
      }
      return admit(db, row.id, group) ?? { status: 'unavailable' };
    },
  };
}
