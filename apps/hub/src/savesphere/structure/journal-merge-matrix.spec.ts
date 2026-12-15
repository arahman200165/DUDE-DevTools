import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_BODY_TEMPLATES, journalItemId, journalKeyDate } from '@dude-devtools/savesphere';
import type { JournalPeriod } from '@dude-devtools/savesphere';
import { applyStructureOp } from '../structure-ops.js';
import { DEVICE_A, DEVICE_B, openStructureFixture } from './structure-fixture.js';

/**
 * Journal merge matrix (32-SS5, Milestone 1024, the Structure gate; PD-249, PD-159): two replicas open the SAME day or week while offline and push in both arrival orders. For a spread of dates (a leap day, a year
 * boundary where the ISO week belongs to the previous year, the first and last supported day, a European DST day), both periods, a live entry and a TRASHED one, and the second replica naming another date of the
 * same week, the Hub ends with exactly ONE item, under the deterministic id `journalItemId`, with no `conflict-of` copy, its `date` and `period` properties written once, a trashed entry restored once and the template
 * handed back but never written into a body server-side. The feed an order produces has the same shape as the other order's.
 */
const OWNER_KEY = 'owner-1';
const HUB_NOW = Date.parse('2026-12-14T12:00:00.000Z');

type Fx = ReturnType<typeof openStructureFixture>;
const open: Fx[] = [];
afterEach(() => { for (const fx of open.splice(0)) fx.close(); });

const DATES = ['2026-12-14', '2024-02-29', '2026-01-01', '2027-01-03', '2026-03-29', '2026-10-25', '1970-01-01', '9999-12-31'];
const ownerOf = (label: string): string => `${OWNER_KEY}-${label}`;

interface Opened { type: string; status: string; itemId: string; created: boolean; restored: boolean }
const openOp = (fx: Fx, device: string, ownerKey: string, period: JournalPeriod, localDate: string): Opened =>
  applyStructureOp(fx.ctx, fx.structure, device, { type: 'journal.open', period, localDate }, new Date(HUB_NOW).toISOString(), { ownerKey }) as unknown as Opened;

const rows = <T>(fx: Fx, sql: string, ...args: string[]): T[] => fx.db.prepare(sql).all(...args) as unknown as T[];

describe('two replicas open the same journal entry offline', () => {
  it('yields one item under the deterministic id in both arrival orders, for every period, date and trash state', () => {
    const fx = openStructureFixture();
    open.push(fx);
    interface Case { label: string; period: JournalPeriod; first: string; second: string; trashed: boolean; id: string }
    const cases: Case[] = [];
    for (const period of ['day', 'week'] as const) {
      for (const date of DATES) {
        if (period === 'week' && date === '1970-01-01') continue; // its Monday is before 1970: refused (below)
        for (const trashed of [false, true]) {
          for (const order of ['ab', 'ba'] as const) {
            const label = `${period}-${date}-${trashed ? 't' : 'l'}-${order}`;
            // The second replica names another date of the same week (its local "today" differs by a few days): a week is still one entry.
            const second = period === 'week' && date < '9999-12-25' ? new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10) : date;
            const key = journalKeyDate(period, date);
            const secondKey = journalKeyDate(period, second);
            cases.push({ label, period, first: date, second: secondKey === key ? second : date, trashed, id: journalItemId({ ownerKey: ownerOf(label), period, localDate: key }) });
          }
        }
      }
    }
    // Baselines: a trashed entry exists (created by the owner, then trashed) before the replicas come back online.
    for (const c of cases) {
      if (!c.trashed) continue;
      fx.structure.journal.open({ period: c.period, localDate: c.first, ownerKey: ownerOf(c.label) }, fx.owner);
      fx.items.trash(c.id, fx.owner);
    }
    fx.advance(HUB_NOW - fx.now());
    const feedBefore = new Map<string, number>(cases.map((c) => [c.id, (rows<{ n: number }>(fx, "SELECT COUNT(*) AS n FROM change_feed WHERE entity_id = ? OR entity_id LIKE ? || ':%'", c.id, c.id)[0] as { n: number }).n]));

    const shapes = new Map<string, string[]>();
    for (const c of cases) {
      const ab = c.label.endsWith('-ab');
      const calls: Array<[string, string]> = ab ? [[DEVICE_A.id, c.first], [DEVICE_B.id, c.second]] : [[DEVICE_B.id, c.second], [DEVICE_A.id, c.first]];
      const results = calls.map(([device, date]) => openOp(fx, device, ownerOf(c.label), c.period, date));
      // Both name the one id the portable function derives; exactly one open changed anything (created it, or restored it).
      expect(results.map((r) => r.itemId), c.label).toEqual([c.id, c.id]);
      expect(results.filter((r) => r.created || r.restored)).toHaveLength(1);
      expect(results[0]).toMatchObject({ status: c.trashed ? 'unchanged' : 'applied', created: !c.trashed, restored: c.trashed });
      expect(results[1]).toMatchObject({ status: 'unchanged', created: false, restored: false });
      // One live item, never a duplicate or a conflict copy, and nothing else of the journal kind for this owner key.
      expect(rows(fx, 'SELECT id, type, trashed_at, conflict_of FROM items WHERE id = ?', c.id), c.label).toEqual([{ id: c.id, type: 'journal', trashed_at: null, conflict_of: null }]);
      expect(rows<{ n: number }>(fx, "SELECT COUNT(*) AS n FROM items WHERE conflict_of IS NOT NULL")[0]).toEqual({ n: 0 });
      // The date and the period were written once each, at revision 1, and not again by the second open.
      const values = fx.structure.itemProperties.get(c.id).values;
      expect(values.find((v) => v.propertyId === 'builtin:journal:date')).toMatchObject({ value: journalKeyDate(c.period, c.first), revision: 1 });
      expect(values.find((v) => v.propertyId === 'builtin:journal:period')).toMatchObject({ value: c.period, revision: 1 });
      // The template is the client's to apply: the template is never written into a body on the Hub.
      // The Hub wrote no document update for the entry and none of the template's lines is in its blocks (the only blocks are the property passages `Date: ...` and `Period: ...`).
      expect(rows<{ n: number }>(fx, 'SELECT COUNT(*) AS n FROM doc_updates WHERE item_id = ?', c.id)[0], `${c.label} updates`).toEqual({ n: 0 });
      const templateLines = new Set(String(BUILTIN_BODY_TEMPLATES['builtin:journal']).split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).filter((line) => line !== ''));
      for (const block of rows<{ text: string }>(fx, 'SELECT text FROM doc_blocks WHERE item_id = ?', c.id)) expect(templateLines.has(block.text.trim()), `${c.label}: ${block.text}`).toBe(false);
      // The Hub still hands the template back for an existing entry.
      expect(fx.structure.journal.open({ period: c.period, localDate: c.first, ownerKey: ownerOf(c.label) }, fx.owner)).toMatchObject({ created: false, restored: false, template: BUILTIN_BODY_TEMPLATES['builtin:journal'] });
      // The feed the two opens added, by kind and op (the order does not change its shape).
      const added = rows<{ entity_kind: string; op: string }>(fx, "SELECT entity_kind, op FROM change_feed WHERE entity_id = ? OR entity_id LIKE ? || ':%' ORDER BY seq", c.id, c.id).slice(feedBefore.get(c.id) as number).map((r) => `${r.entity_kind}:${r.op}`);
      shapes.set(c.label, added);
    }
    for (const c of cases) {
      if (!c.label.endsWith('-ab')) continue;
      expect(shapes.get(c.label.replace(/-ab$/, '-ba')), c.label).toEqual(shapes.get(c.label));
    }
    // A trashed entry that comes back is restored exactly once: one `item-restored` audit row each, and none for an entry that was live.
    const restored = fx.outbox().filter((row) => row.event === 'savesphere.item-restored').length;
    expect(restored).toBe(cases.filter((c) => c.trashed).length);
  }, 120_000);

  it('the week of the first days of 1970 starts before the supported range: a typed refusal, nothing created', () => {
    const fx = openStructureFixture();
    open.push(fx);
    fx.advance(HUB_NOW - fx.now());
    for (const date of ['1970-01-01', '1970-01-02', '1970-01-03']) {
      expect(() => openOp(fx, DEVICE_A.id, OWNER_KEY, 'week', date)).toThrowError(/before 1970/);
      expect(openOp(fx, DEVICE_A.id, OWNER_KEY, 'day', date)).toMatchObject({ created: true });
    }
    expect(openOp(fx, DEVICE_A.id, OWNER_KEY, 'week', '1970-01-05')).toMatchObject({ created: true });
    expect(rows<{ n: number }>(fx, "SELECT COUNT(*) AS n FROM items WHERE type = 'journal'")[0]).toEqual({ n: 4 });
  });

  it('another owner key is another entry for the same day, so two Hubs never collide', () => {
    const fx = openStructureFixture();
    open.push(fx);
    fx.advance(HUB_NOW - fx.now());
    const a = openOp(fx, DEVICE_A.id, 'owner-x', 'day', '2026-12-14');
    const b = openOp(fx, DEVICE_B.id, 'owner-y', 'day', '2026-12-14');
    expect(a.itemId).not.toBe(b.itemId);
    expect(rows<{ n: number }>(fx, "SELECT COUNT(*) AS n FROM items WHERE type = 'journal'")[0]).toEqual({ n: 2 });
  });
});
