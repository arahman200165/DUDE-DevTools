import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { journalItemId } from '@dude-devtools/savesphere';
import { SaveSphereJournalEntriesResponse, SaveSphereJournalOnThisDayResponse, SaveSphereJournalOpenResponse } from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere journal routes (32-SS5, Milestone 1017, PD-249) against the real Hub over a real savesphere.db: credentials (owner only; device 403; anonymous 401; CSRF), the contract shapes, the deterministic and
 * idempotent open (the owner id is the key, so the cookie session and the bearer session open the same entry), restore from the trash, the entry and On this day lists, the typed refusals and the audit trail (ids and
 * flags only). The service rules are specced in `savesphere/structure/journal-service.spec.ts`.
 */
let t: StructureHub;
let ownerId: string;
beforeAll(async () => {
  t = await startStructureHub();
  ownerId = t.owner.body.owner.ownerId as string;
});
afterAll(async () => { await t.close(); });

const open = (period: string, localDate: string): Promise<any> => t.ok('POST', `${B}/journal/open`, { period, localDate });
const count = (table: string): number => t.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on all three routes, writing nothing; accepts the owner bearer', async () => {
    const probes: Array<[string, string, unknown?]> = [
      ['POST', `${B}/journal/open`, { period: 'day', localDate: '2026-06-01' }],
      ['GET', `${B}/journal/entries?from=2026-12-01&to=2026-12-31`],
      ['GET', `${B}/journal/on-this-day?today=2026-12-14`],
    ];
    const before = [count('items'), count('change_feed'), count('audit_outbox')];
    for (const [method, path, body] of probes) {
      const anonymous = await t.h.call(method, path, { noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(anonymous.status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') {
        const noCsrf = await t.h.call(method, path, { cookie: t.owner.cookie, ...(body === undefined ? {} : { body }) });
        expect(noCsrf.status, `no csrf ${method} ${path}`).toBe(403);
      }
      const asDevice = await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(asDevice.status, `device ${method} ${path}`).toBe(403);
    }
    expect([count('items'), count('change_feed'), count('audit_outbox')]).toEqual(before);
    for (const [method, path, body] of probes) {
      const viaBearer = await t.h.call(method, path, { bearer: t.bearer, noOrigin: true, ...(body === undefined ? {} : { body }) });
      expect(viaBearer.status, `${method} ${path}: ${viaBearer.raw.body}`).toBe(200);
    }
  });
});

describe('open', () => {
  it('creates the entry with the contract shape under the deterministic id of the owner, then opens the same one again', async () => {
    const created = await open('day', '2026-12-14');
    expect(Value.Check(SaveSphereJournalOpenResponse, created)).toBe(true);
    expect(created).toMatchObject({ period: 'day', localDate: '2026-12-14', created: true, restored: false, item: { type: 'journal', title: 'Monday, 14 December 2026' } });
    expect(created.item.id).toBe(journalItemId({ ownerKey: ownerId, period: 'day', localDate: '2026-12-14' }));
    expect(created.template).toContain('## Today');
    const props = await t.ok('GET', `${B}/items/${created.item.id}/properties`);
    expect(props.values.map((v: any) => [v.propertyId, v.value]).sort()).toEqual([['builtin:journal:date', '2026-12-14'], ['builtin:journal:period', 'day']]);

    const itemsBefore = count('items');
    const again = await open('day', '2026-12-14');
    expect(again).toMatchObject({ created: false, restored: false, item: { id: created.item.id } });
    expect(count('items')).toBe(itemsBefore);
    // A bearer session of the same owner opens the same entry.
    const viaBearer = await t.h.call('POST', `/savesphere/journal/open`, { bearer: t.bearer, noOrigin: true, body: { period: 'day', localDate: '2026-12-14' } });
    expect(viaBearer.json.item.id).toBe(created.item.id);
  });

  it('keys a week by its Monday and restores a trashed entry', async () => {
    const week = await open('week', '2026-12-17');
    expect(week).toMatchObject({ period: 'week', localDate: '2026-12-14', created: true, item: { title: 'Week 51, 2026' } });
    await t.ok('POST', `${B}/items/${week.item.id}/trash`, {});
    const restored = await open('week', '2026-12-18');
    expect(restored).toMatchObject({ created: false, restored: true, item: { id: week.item.id, trashedAt: null } });
  });

  it('writes one audit row per open with ids and flags only, and the creation\'s own item-created row', async () => {
    const entry = await open('day', '2026-11-03');
    await open('day', '2026-11-03');
    const events = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => JSON.stringify(row).includes(entry.item.id));
    expect(events.filter((row) => row.event === 'savesphere.journal-opened')).toHaveLength(2);
    expect(events.filter((row) => row.event === 'savesphere.item-created')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('November');
    expect(events.filter((row) => row.event === 'savesphere.journal-opened').map((row) => (row.detail as { created: boolean }).created).sort()).toEqual([false, true]);
  });

  it('refuses a malformed or out-of-range date, an unknown period and extra fields with 400, writing nothing', async () => {
    const before = [count('items'), count('change_feed'), count('audit_outbox')];
    for (const body of [
      { period: 'day', localDate: '2026-02-30' }, { period: 'day', localDate: '1969-12-31' }, { period: 'day', localDate: '14/12/2026' }, { period: 'month', localDate: '2026-12-14' },
      { period: 'day', localDate: '2026-12-14', title: 'x' }, { period: 'day' }, {},
    ]) {
      const res = await t.call('POST', `${B}/journal/open`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const bad = await t.call('POST', `${B}/journal/open`, { period: 'day', localDate: '2026-02-30' });
    expect(reasonOf(bad)).toBe('invalid');
    expect([count('items'), count('change_feed'), count('audit_outbox')]).toEqual(before);
  });
});

describe('entries and on this day', () => {
  it('lists the entry dates of a range with ids and dates only, and the prior-year entries on a day', async () => {
    const a = await open('day', '2025-10-05');
    const b = await open('day', '2024-10-05');
    const c = await open('day', '2026-10-05');
    const entries = await t.ok('GET', `${B}/journal/entries?from=2025-10-01&to=2025-10-31`);
    expect(Value.Check(SaveSphereJournalEntriesResponse, entries)).toBe(true);
    expect(entries).toEqual({ entries: [{ id: a.item.id, date: '2025-10-05', period: 'day' }] });
    const today = await t.ok('GET', `${B}/journal/on-this-day?today=2026-10-05`);
    expect(Value.Check(SaveSphereJournalOnThisDayResponse, today)).toBe(true);
    expect(today.entries).toEqual([{ id: a.item.id, date: '2025-10-05', yearsAgo: 1 }, { id: b.item.id, date: '2024-10-05', yearsAgo: 2 }]);
    expect(JSON.stringify(today)).not.toContain(c.item.id);
    const limited = await t.ok('GET', `${B}/journal/on-this-day?today=2026-10-05&maxYears=1`);
    expect(limited.entries).toHaveLength(1);
    // Trashed entries drop out of both.
    await t.ok('POST', `${B}/items/${a.item.id}/trash`, {});
    expect((await t.ok('GET', `${B}/journal/entries?from=2025-10-01&to=2025-10-31`)).entries).toEqual([]);
  });

  it('refuses a malformed query, a missing bound, a reversed or over-long range and an over-large look-back with 400', async () => {
    for (const path of [
      '/journal/entries', '/journal/entries?from=2026-12-01', '/journal/entries?from=2026-12-31&to=2026-12-01', '/journal/entries?from=2025-01-01&to=2026-12-31',
      '/journal/entries?from=x&to=y', '/journal/entries?from=2026-12-01&to=2026-12-31&extra=1', '/journal/on-this-day', '/journal/on-this-day?today=2026-13-01',
      '/journal/on-this-day?today=2026-12-14&maxYears=51', '/journal/on-this-day?today=2026-12-14&maxYears=abc',
    ]) {
      const res = await t.call('GET', `${B}${path}`);
      expect(res.status, path).toBe(400);
    }
  });
});
