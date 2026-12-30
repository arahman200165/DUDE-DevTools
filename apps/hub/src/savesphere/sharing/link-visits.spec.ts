import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SHARING_LIMITS } from '@dude-devtools/savesphere';
import { openHubDb } from '../../db/open-hub-db.js';
import { OWNER, openNotesFixture } from '../notes-fixture.js';
import { createPublicLinkService, hashLinkPassword } from './link-service.js';
import type { CreatePublicLinkInput } from './link-service.js';
import { PUBLIC_REFUSAL_ROWS_PER_HOUR, createPublicVisits } from './link-visits.js';
import type { PublicOpenResult, PublicVisits } from './link-visits.js';

/** Public-link visits (32-SS6, Milestone 1061, PD-277, PD-281): what one loopback client over the routes cannot show, since it has one address: limits per address, the caps and the bounded records. */
const CHEAP = { v: 1, m: 64, t: 1, p: 1, len: 32 } as const;
const PASSWORD = 'open sesame 42';
const open: Array<() => void> = [];
afterEach(() => { while (open.length > 0) open.pop()!(); });

function fixture() {
  const f = openNotesFixture('2026-12-30T10:00:00.000Z');
  const root = mkdtempSync(path.join(os.tmpdir(), 'hub-public-'));
  const opened = openHubDb({ dbFile: path.join(root, 'data', 'dude-devtools.db'), preMigrationDir: path.join(root, 'data', 'pre-migration') });
  if (opened.status !== 'ready') throw new Error('expected ready');
  const hubDb = opened.hub.db;
  open.push(f.close, () => opened.hub.close());
  const sharing = { active: true };
  const links = createPublicLinkService(f.ctx);
  const visits: PublicVisits = createPublicVisits({ hubDb, db: () => f.db, engine: () => f.structure, sharingActive: () => sharing.active, now: f.now });
  const item = f.items.create({ type: 'note', title: 'published' }, OWNER).id;
  const make = async (input: Partial<CreatePublicLinkInput> = {}, password?: string) =>
    links.create({ target: { kind: 'item', id: item }, ...input, ...(password === undefined ? {} : { password: await hashLinkPassword(password, CHEAP) }) }, OWNER);
  const visit = (token: string, ip = '203.0.113.1', password?: string, held: Record<string, string> = {}): Promise<PublicOpenResult> =>
    visits.open({ token, password, ip, heldVisit: (linkId) => held[linkId] });
  const rows = <T>(sql: string): T[] => f.db.prepare(sql).all() as T[];
  const hubRows = <T>(sql: string): T[] => hubDb.prepare(sql).all() as T[];
  return { ...f, hubDb, sharing, links, visits, item, make, visit, rows, hubRows };
}

const cookieOf = (result: PublicOpenResult): { id: string; token: string } => {
  if (result.status !== 'open' || result.token === undefined) throw new Error(result.status);
  return { id: result.visit.linkId, token: result.token };
};

describe('public-link visits', () => {
  it('counts one view per visit, and a kept visit counts none', async () => {
    const f = fixture();
    const { link, token } = await f.make({ viewLimit: 2 });
    const first = cookieOf(await f.visit(token));
    expect((await f.visit(token, '203.0.113.1', undefined, { [link.id]: first.token })).status).toBe('open');
    expect(f.links.get(link.id)).toMatchObject({ viewCount: 1, state: 'live' });
    const second = cookieOf(await f.visit(token, '203.0.113.2'));
    expect(f.links.get(link.id)).toMatchObject({ viewCount: 2, state: 'exhausted' });
    // Nobody new gets in; both admitted visits, the one that took the last view included, carry on.
    expect((await f.visit(token, '203.0.113.3')).status).toBe('unavailable');
    expect(f.visits.resolve(link.id, second.token)).not.toBeNull();
    expect((await f.visit(token, '203.0.113.2', undefined, { [link.id]: second.token })).status).toBe('open');
    // Lowering the limit ends the visits above it, on the next request and for a running answer.
    const handle = f.visits.resolve(link.id, second.token)!;
    f.links.update(link.id, { basedOnRevision: link.revision, viewLimit: 1 }, OWNER);
    expect([f.visits.resolve(link.id, first.token) !== null, f.visits.resolve(link.id, second.token), f.visits.isLive(handle)]).toEqual([true, null, false]);
  });

  it('ends a visit at its own time, at the link\'s, on revocation, on pause and when the target is trashed', async () => {
    const f = fixture();
    const { link, token } = await f.make({ expiresInDays: 1 });
    const one = cookieOf(await f.visit(token));
    const handle = f.visits.resolve(link.id, one.token)!;
    f.sharing.active = false;
    expect([f.visits.isLive(handle), (await f.visit(token)).status]).toEqual([false, 'off']);
    f.sharing.active = true;
    f.advance(SHARING_LIMITS.publicVisitTtlMs);
    expect(f.visits.resolve(link.id, one.token)).toBeNull();
    f.advance(24 * 60 * 60_000);
    expect((await f.visit(token)).status).toBe('unavailable');
    expect(f.links.get(link.id)!.state).toBe('expired');

    const second = await f.make();
    const two = cookieOf(await f.visit(second.token));
    f.links.revoke(second.link.id, OWNER);
    expect([f.visits.resolve(second.link.id, two.token), (await f.visit(second.token)).status]).toEqual([null, 'unavailable']);
    expect(f.rows('SELECT * FROM public_visits WHERE link_id = \'' + second.link.id + '\'')).toEqual([]);

    const third = await f.make();
    f.items.trash(f.item, OWNER);
    expect([(await f.visit(third.token)).status, f.visits.reaches(third.link.id)]).toEqual(['unavailable', false]);
    // A dead link is not a guess: nothing is counted against the address.
    expect(f.hubRows('SELECT * FROM throttle')).toEqual([]);
  });

  it('limits password attempts per link and address, so one address cannot lock the others out', async () => {
    const f = fixture();
    const { link, token } = await f.make({}, PASSWORD);
    expect((await f.visit(token)).status).toBe('password-required');
    for (let i = 0; i < SHARING_LIMITS.publicPasswordAttempts; i += 1) expect((await f.visit(token, '203.0.113.9', 'wrong password')).status).toBe('wrong-password');
    expect(await f.visit(token, '203.0.113.9', PASSWORD)).toEqual({ status: 'locked', retryAfterMs: SHARING_LIMITS.publicPasswordWindowMs });
    expect((await f.visit(token, '203.0.113.10', PASSWORD)).status).toBe('open');
    f.advance(SHARING_LIMITS.publicPasswordWindowMs);
    expect((await f.visit(token, '203.0.113.9', PASSWORD)).status).toBe('open');
    expect(f.links.access(link.id)).toEqual([{ day: '2026-12-30', visits: 2, passwordFailures: 5 }]);
    // One audit row when the address ran out, none per attempt, and no `throttle.locked`.
    expect(f.hubRows<{ event: string }>('SELECT event FROM audit_events').map((r) => r.event)).toEqual(['public-link.refused']);
    expect(JSON.stringify([f.hubRows('SELECT * FROM audit_events'), f.hubRows('SELECT * FROM throttle'), f.rows('SELECT * FROM public_links'), f.outbox()])).not.toContain(PASSWORD);
  });

  it('counts an IPv6 /64 as one address and caps one link over all addresses; a new password starts again', async () => {
    const f = fixture();
    const { token } = await f.make({}, PASSWORD);
    for (let i = 0; i < SHARING_LIMITS.publicPasswordAttempts; i += 1) await f.visit(token, `2001:db8:1:2::${i + 1}`, 'wrong password');
    expect((await f.visit(token, '2001:db8:1:2::ffff', PASSWORD)).status).toBe('locked');
    for (let i = SHARING_LIMITS.publicPasswordAttempts; i < SHARING_LIMITS.publicPasswordAttemptsPerLink; i += 1) {
      expect((await f.visit(token, `198.51.100.${i}`, 'wrong password')).status).toBe('wrong-password');
    }
    expect((await f.visit(token, '192.0.2.200', PASSWORD)).status).toBe('locked');
    // Another link is not affected.
    const other = await f.make({}, PASSWORD);
    expect((await f.visit(other.token, '192.0.2.200', PASSWORD)).status).toBe('open');
  });

  it('keeps unknown tokens out of the tables and the audit log beyond their bounds', async () => {
    const f = fixture();
    const unknown = (i: number): string => `${i}`.padStart(43, 'u');
    for (let i = 0; i < PUBLIC_REFUSAL_ROWS_PER_HOUR + 20; i += 1) expect((await f.visit(unknown(i), `198.51.100.${i}`)).status).toBe('unavailable');
    const audited = (): string[] => f.hubRows<{ event: string }>('SELECT event FROM audit_events ORDER BY seq').map((r) => r.event);
    expect(audited()).toEqual([...Array.from({ length: PUBLIC_REFUSAL_ROWS_PER_HOUR }, () => 'public-link.refused'), 'public-link.audit-limited']);
    expect(f.hubRows('SELECT * FROM throttle')).toHaveLength(2 * (PUBLIC_REFUSAL_ROWS_PER_HOUR + 20));
    // Stale counters, the IP block's included, go when the next one is written.
    f.advance(16 * 60_000);
    await f.visit(unknown(999), '192.0.2.1');
    expect(f.hubRows<{ throttle_key: string }>('SELECT throttle_key FROM throttle ORDER BY throttle_key').map((r) => r.throttle_key)).toEqual(['any-fail:ip:192.0.2.1', 'public-link:ip:192.0.2.1']);
  });

  it('locks an address that keeps trying unknown tokens, without touching a visitor elsewhere', async () => {
    const f = fixture();
    const { token } = await f.make();
    for (let i = 0; i < 6; i += 1) await f.visit(`${i}`.padStart(43, 'u'), '203.0.113.50');
    expect((await f.visit(token, '203.0.113.50')).status).toBe('locked');
    expect((await f.visit(token, '203.0.113.51')).status).toBe('open');
  });

  it('keeps a bounded number of live visits per link and address, ending the oldest', async () => {
    const f = fixture();
    const { link, token } = await f.make();
    const kept = SHARING_LIMITS.publicVisitsPerLinkAndAddress;
    const tokens: string[] = [];
    for (let i = 0; i < kept + 3; i += 1) tokens.push(cookieOf(await f.visit(token)).token);
    expect(f.rows('SELECT * FROM public_visits')).toHaveLength(kept);
    expect([f.visits.resolve(link.id, tokens[0]!), f.visits.resolve(link.id, tokens[kept + 2]!) !== null]).toEqual([null, true]);
    expect(f.links.get(link.id)!.viewCount).toBe(kept + 3);
  });

  it('stores hashes only', async () => {
    const f = fixture();
    const { token } = await f.make({}, PASSWORD);
    const visit = cookieOf(await f.visit(token, '203.0.113.1', PASSWORD));
    const stored = JSON.stringify([f.rows('SELECT * FROM public_links'), f.rows('SELECT * FROM public_visits'), f.outbox()]);
    for (const secret of [token, visit.token, PASSWORD, '203.0.113.1']) expect(stored).not.toContain(secret);
  });
});
