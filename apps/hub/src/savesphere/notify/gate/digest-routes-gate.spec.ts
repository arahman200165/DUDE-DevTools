import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STEP_UP_WINDOW_MS } from '../../../auth/sessions.js';
import { listAudit } from '../../../security/audit.js';
import { reasonOf, startStructureHub } from '../../../server/savesphere-structure-test-helpers.js';
import type { StructureHub } from '../../../server/savesphere-structure-test-helpers.js';
import { createDigestService } from '../digest/digest-service.js';
import { ADDRESS, S, createSendWorld } from './notify-gate-fixture.js';

/**
 * What the step-up routes of the digest must NOT do when the step-up is missing (32-SS5, Milestone 1045, PD-260): `savesphere-notify-digest.spec.ts` proves the 403 and that no mail was sent and nothing revoked; this gate
 * adds what it leaves open: the refusal reaches no connector at all (no consent started, no provider contact), writes no SaveSphere audit row,; a hostile
 * body is refused by the schema before anything runs; a fresh step-up restores the routes; and no answer ever carries the account address. (An owner BEARER session is stepped up by design, `isSteppedUp`: it is minted from a
 * password check, so it is deliberately not part of the refusal cases.)
 */
const D = '/savesphere/notifications/digest';
const world = createSendWorld(() => Date.now());
const counters = { consent: 0, revoke: 0, open: 0 };
let t: StructureHub;

beforeAll(async () => {
  const deps = world.deps();
  const count = (access: typeof deps.gmail): typeof deps.gmail => ({
    ...access,
    send: {
      ...access.send,
      startConsent: (...a) => { counters.consent += 1; return access.send.startConsent(...a); },
      revoke: (...a) => { counters.revoke += 1; return access.send.revoke(...a); },
      open: (...a) => { counters.open += 1; return access.send.open(...a); },
    },
  });
  t = await startStructureHub({ digest: ({ ctx, resurface, notify }) => createDigestService({ ctx, resurface, notify, ...deps, gmail: count(deps.gmail), graph: count(deps.graph) }) });
  world.grants.add('g1');
});
afterAll(async () => { await t.close(); });

const ROUTES: Array<[string, unknown]> = [[`${D}/test`, {}], [`${D}/consent`, { connectionId: 'g1' }], [`${D}/revoke`, { connectionId: 'g1' }]];
const saveSphereAudit = (): number => listAudit(t.h.hub.hub.db, { limit: 200 }).filter((r) => r.event.startsWith('savesphere.')).length + (t.rows('SELECT COUNT(*) AS n FROM audit_outbox')[0] as { n: number }).n;

describe('without a recent step-up', () => {
  it('a cookie session is refused on the three routes, and nothing downstream runs: no connector call, no provider request, no audit row, no stored change', async () => {
    const enabled = await t.call('PUT', D, { enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1' });
    expect(enabled.status).toBe(200);
    const stateBefore = JSON.stringify((await t.call('GET', D)).json);
    const auditBefore = saveSphereAudit();
    const prefsBefore = JSON.stringify((await t.call('GET', '/savesphere/notifications/preferences')).json);
    t.h.clock.t += STEP_UP_WINDOW_MS + 1;
    for (const [path, body] of ROUTES) {
      const cookie = await t.call('POST', path, body);
      expect([cookie.status, cookie.json.error.code], `cookie ${path}`).toEqual([403, 'step-up-required']);
      expect(cookie.raw.body).not.toContain(ADDRESS);
      expect(cookie.raw.body).not.toMatch(/ya29|Bearer|pending-/);
    }
    expect(counters).toEqual({ consent: 0, revoke: 0, open: 0 });
    expect(world.wire).toEqual([]);
    expect(saveSphereAudit()).toBe(auditBefore);
    // The unprotected reads and the settings route still work (they change nothing of the grant) and show the same stored state.
    expect(JSON.stringify((await t.call('GET', D)).json)).toBe(stateBefore);
    expect(JSON.stringify((await t.call('GET', '/savesphere/notifications/preferences')).json)).toBe(prefsBefore);
    expect(world.grants.has('g1')).toBe(true);
  });

  it('a fresh sign-in (a new step-up) restores them, and each then does its one job', async () => {
    Object.assign(t.owner, await t.h.signIn());
    const test = await t.call('POST', `${D}/test`, {});
    expect(test.json).toEqual({ sent: true, code: null, provider: 'gmail' });
    expect(world.google.sent).toHaveLength(1);
    expect((await t.call('POST', `${D}/consent`, { connectionId: 'g1' })).status).toBe(200);
    expect(counters.consent).toBe(1);
    const revoke = await t.call('POST', `${D}/revoke`, { connectionId: 'g1' });
    expect(revoke.json).toMatchObject({ revoked: true, provider: 'gmail' });
    expect(counters.revoke).toBe(1);
    expect(world.grants.has('g1')).toBe(false);
  });
});

describe('hostile bodies on the step-up routes are refused by the schema before any connector runs', () => {
  it('extra fields, wrong types, a huge or sentinel-bearing id and a non-object body', async () => {
    const before = { ...counters };
    const bodies: unknown[] = [
      { connectionId: 5 }, { connectionId: null }, { connectionId: 'g1', extra: S.title }, { connectionId: 'x'.repeat(10_000) }, { connectionId: '' }, [], 'g1', { connectionId: ['g1'] }, { connectionId: { toString: S.note } }, { connectionId: `g1\r\nBcc: ${S.tag}` },
    ];
    for (const path of [`${D}/consent`, `${D}/revoke`]) {
      for (const body of bodies) {
        const res = await t.call('POST', path, body);
        expect([400, 404], `${path} ${JSON.stringify(body).slice(0, 50)}`).toContain(res.status);
        expect(res.raw.body).not.toContain(S.title);
        expect(res.raw.body).not.toContain(S.note);
        expect(res.raw.body).not.toContain(S.tag);
      }
    }
    expect(counters).toEqual(before);
    expect(reasonOf(await t.call('POST', `${D}/consent`, { connectionId: 'zzz' }))).not.toBe('imap-cannot-send');
  });
});
