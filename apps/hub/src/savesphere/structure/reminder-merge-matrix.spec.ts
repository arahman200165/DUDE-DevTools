import { afterEach, describe, expect, it } from 'vitest';
import { dismiss, markFired, mergeReminder, snooze } from '@dude-devtools/savesphere';
import type { Reminder } from '@dude-devtools/savesphere';
import { applyStructureOp } from '../structure-ops.js';
import type { StructureOp } from '../structure-ops.js';
import { SaveSphereError } from '../context.js';
import { DEVICE_A, DEVICE_B, openStructureFixture } from './structure-fixture.js';

/**
 * Reminder merge matrix (32-SS5, Milestone 1024, the Structure gate; PD-248): two clients snooze, dismiss, fire, reset or delete one reminder, offline, and push to ONE Hub through its own applier
 * (`applyStructureOp`, the real reminders service over a real `savesphere.db`). Every ordered pairing, in BOTH arrival orders, on a custom reminder and on a derived one, with the two edit instants in
 * each relation (A first, B first, equal). The independent model treats each offline update as a row version and chooses the last writer by `updatedAt`.
 * At an equal instant the higher state wins (dismissed, fired, snoozed, pending), followed by the later snooze end for two snoozes.
 */
const HUB_NOW = Date.parse('2026-12-14T12:10:00.000Z');
const BASELINE_AT = Date.parse('2026-12-13T12:00:00.000Z');
const BASE_TIME = Date.parse('2026-12-14T12:01:00.000Z');
const OWNER_KEY = 'owner-1';
const iso = (ms: number): string => new Date(ms).toISOString();
const UNTIL = { one: '2026-12-25T10:00:00.000Z', two: '2026-12-25T11:00:00.000Z' };

type Kind = 'snooze-1' | 'snooze-2' | 'dismiss' | 'fire' | 'pending' | 'delete';
const KINDS: readonly Kind[] = ['snooze-1', 'snooze-2', 'dismiss', 'fire', 'pending', 'delete'];
type Times = 'a-first' | 'b-first' | 'equal';
const TIMES: readonly Times[] = ['a-first', 'b-first', 'equal'];
const timeOf = (who: 'a' | 'b', times: Times): number => BASE_TIME + (times === 'equal' ? 0 : (times === 'a-first') === (who === 'a') ? 0 : 60_000);

// ---- The oracle -----------------------------------------------------------------------------------------------------------------------------------------

type State = 'pending' | 'snoozed' | 'fired' | 'dismissed';
interface Row { state: State; snoozedUntil: string | null; updatedAt: string }
interface Model { row: Row | null; custom: boolean }
class Refused extends Error { constructor(readonly code: string) { super(code); } }
const RANK: Record<State, number> = { pending: 0, snoozed: 1, fired: 2, dismissed: 3 };

function version(kind: Exclude<Kind, 'delete'>, updatedAt: string): Row {
  switch (kind) {
    case 'snooze-1': return { state: 'snoozed', snoozedUntil: UNTIL.one, updatedAt };
    case 'snooze-2': return { state: 'snoozed', snoozedUntil: UNTIL.two, updatedAt };
    case 'dismiss': return { state: 'dismissed', snoozedUntil: null, updatedAt };
    case 'fire': return { state: 'fired', snoozedUntil: null, updatedAt };
    case 'pending': return { state: 'pending', snoozedUntil: null, updatedAt };
  }
}
/** Positive when `a` is the later writer. */
function later(a: Row, b: Row): number {
  return Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || RANK[a.state] - RANK[b.state] || (a.snoozedUntil ?? '').localeCompare(b.snoozedUntil ?? '');
}

function modelApply(m: Model, kind: Kind, atMs: number): void {
  if (kind === 'delete') {
    if (m.row === null) return; // the Hub answers `unchanged`
    if (!m.custom) throw new Refused('invalid');
    m.row = null;
    return;
  }
  if (m.row === null) throw new Refused('not-found');
  const t = iso(Math.min(atMs, HUB_NOW));
  const candidate = version(kind, t);
  m.row = later(m.row, candidate) >= 0 ? m.row : candidate;
}

// ---- The Hub rig ----------------------------------------------------------------------------------------------------------------------------------------

type Fx = ReturnType<typeof openStructureFixture>;
const open: Fx[] = [];
afterEach(() => { for (const fx of open.splice(0)) fx.close(); });

interface Case { id: string; custom: boolean; label: string }

function applyOp(fx: Fx, device: string, op: StructureOp, at: string): string | null {
  try { applyStructureOp(fx.ctx, fx.structure, device, op, at, { ownerKey: OWNER_KEY }); return null; } catch (error) {
    if (error instanceof SaveSphereError) return error.code;
    throw error;
  }
}

function opOf(kind: Kind, id: string, atMs: number): StructureOp {
  if (kind === 'delete') return { type: 'reminder.delete', id };
  const state: State = kind === 'dismiss' ? 'dismissed' : kind === 'fire' ? 'fired' : kind === 'pending' ? 'pending' : 'snoozed';
  return { type: 'reminder.update', id, state, snoozedUntil: state === 'snoozed' ? (kind === 'snooze-1' ? UNTIL.one : UNTIL.two) : null, updatedAt: iso(atMs) };
}

const hubRow = (fx: Fx, id: string): Row | null => {
  const r = fx.structure.reminders.get(id);
  return r === undefined ? null : { state: r.state, snoozedUntil: r.snoozedUntil, updatedAt: r.updatedAt };
};

describe('two clients and every pairing of reminder operations, in both arrival orders', () => {
  it('the Hub agrees with the independent model and the resulting row is identical in both orders', () => {
    const fx = openStructureFixture();
    open.push(fx);
    fx.advance(BASELINE_AT - fx.now());
    // One baseline reminder per (pairing, order, time relation, kind of reminder).
    const cases = new Map<string, Case>();
    const make = (key: string, custom: boolean): Case => {
      let id: string;
      if (custom) {
        const note = fx.items.create({ type: 'note', title: 'N' }, fx.owner);
        id = `rem-${key}`;
        fx.structure.reminders.createCustom(note.id, { id, at: '2026-12-25T09:00:00.000Z' }, fx.owner);
      } else {
        const task = fx.items.create({ type: 'task', title: 'T' }, fx.owner);
        fx.structure.itemProperties.write(task.id, [{ propertyId: 'builtin:task:due', value: '2026-12-20', basedOnRevision: 0 }], fx.owner);
        id = `rem:${task.id}:due:0`;
      }
      const made = { id, custom, label: key };
      cases.set(key, made);
      return made;
    };
    const order = ['ab', 'ba'] as const;
    for (const custom of [true, false]) for (const times of TIMES) for (const x of KINDS) for (const y of KINDS) for (const o of order) make(`${custom ? 'c' : 'd'}-${times}-${x}-${y}-${o}`.replace(/[^A-Za-z0-9_-]/g, '_'), custom);
    fx.advance(HUB_NOW - fx.now());

    const results = new Map<string, Row | null>();
    for (const custom of [true, false]) {
      for (const times of TIMES) {
        for (const x of KINDS) {
          for (const y of KINDS) {
            for (const o of order) {
              const key = `${custom ? 'c' : 'd'}-${times}-${x}-${y}-${o}`.replace(/[^A-Za-z0-9_-]/g, '_');
              const c = cases.get(key) as Case;
              const baseline = hubRow(fx, c.id);
              expect(baseline, key).toMatchObject({ state: 'pending' });
              const model: Model = { row: baseline, custom };
              const steps: Array<['a' | 'b', Kind]> = o === 'ab' ? [['a', x], ['b', y]] : [['b', y], ['a', x]];
              for (const [who, kind] of steps) {
                const at = timeOf(who, times);
                const error = applyOp(fx, who === 'a' ? DEVICE_A.id : DEVICE_B.id, opOf(kind, c.id, at), iso(at));
                let expected: string | null = null;
                try { modelApply(model, kind, at); } catch (e) { if (!(e instanceof Refused)) throw e; expected = e.code; }
                expect(error, `${key} ${who}:${kind} refusal`).toBe(expected);
              }
              expect(hubRow(fx, c.id), key).toEqual(model.row);
              results.set(key, model.row);
            }
          }
        }
      }
    }

    for (const custom of [true, false]) {
      for (const times of TIMES) {
        for (const x of KINDS) {
          for (const y of KINDS) {
            const k = (o: string): string => `${custom ? 'c' : 'd'}-${times}-${x}-${y}-${o}`.replace(/[^A-Za-z0-9_-]/g, '_');
            const ab = results.get(k('ab')) ?? null;
            const ba = results.get(k('ba')) ?? null;
            const label = `${custom ? 'custom' : 'derived'} ${times} A:${x} B:${y}`;
            expect(ab, label).toEqual(ba);
          }
        }
      }
    }
    // A row's revision only ever grows (a deleted custom reminder is gone; a derived one is never deleted by an op).
    const last = new Map<string, number>();
    for (const row of fx.db.prepare("SELECT entity_id, revision, op FROM change_feed WHERE entity_kind = 'reminder' ORDER BY seq").all() as unknown as Array<{ entity_id: string; revision: number; op: string }>) {
      const seen = last.get(row.entity_id);
      if (seen !== undefined && row.op === 'upsert') expect(row.revision, `${row.entity_id} revision ${row.revision} after ${seen}`).toBeGreaterThan(seen);
      last.set(row.entity_id, row.revision);
    }
  }, 240_000);

  it('a reminder deleted on one client and updated on another is gone in either order; the late update is refused not-found, never resurrecting it', () => {
    for (const first of ['delete', 'update'] as const) {
      const fx = openStructureFixture();
      open.push(fx);
      const note = fx.items.create({ type: 'note', title: 'N' }, fx.owner);
      fx.structure.reminders.createCustom(note.id, { id: 'rem-x', at: '2026-12-25T09:00:00.000Z' }, fx.owner);
      fx.advance(HUB_NOW - fx.now());
      const steps: Array<[string, StructureOp]> = [[DEVICE_A.id, opOf('snooze-1', 'rem-x', BASE_TIME)], [DEVICE_B.id, opOf('delete', 'rem-x', BASE_TIME)]];
      if (first === 'delete') steps.reverse();
      const errors = steps.map(([device, op]) => applyOp(fx, device, op, iso(BASE_TIME)));
      expect(errors).toEqual(first === 'delete' ? [null, 'not-found'] : [null, null]);
      expect(fx.structure.reminders.get('rem-x')).toBeUndefined();
      // A second delete (a re-delivery) changes nothing.
      expect(applyOp(fx, DEVICE_B.id, opOf('delete', 'rem-x', BASE_TIME), iso(BASE_TIME))).toBeNull();
    }
  });
});

describe('the portable merge replicas run', () => {
  const base: Reminder = { id: 'rem:x:due:0', itemId: 'x', kind: 'due', at: '2026-12-25T09:00:00.000Z', state: 'pending', updatedAt: '2026-12-13T12:00:00.000Z' };
  const versions: Reminder[] = [base];
  for (const t of [BASE_TIME, BASE_TIME + 60_000]) {
    const now = iso(t);
    versions.push(snooze(base, UNTIL.one, now), snooze(base, UNTIL.two, now), dismiss(base, now), markFired(base, now), { ...base, updatedAt: now });
  }

  it('mergeReminder is commutative, associative and idempotent over every version a client can produce, so replicas converge in any exchange order', () => {
    for (const a of versions) {
      expect(mergeReminder(a, a)).toEqual(a);
      for (const b of versions) {
        expect(mergeReminder(a, b)).toEqual(mergeReminder(b, a));
        for (const c of versions) expect(mergeReminder(mergeReminder(a, b), c)).toEqual(mergeReminder(a, mergeReminder(b, c)));
      }
    }
  });

  it('merging a set of versions in any permutation gives the version the independent order picks (latest instant, then the higher state)', () => {
    const pick = (list: Reminder[]): Reminder => list.reduce((best, r) => (later({ state: r.state, snoozedUntil: r.snoozedUntil ?? null, updatedAt: r.updatedAt }, { state: best.state, snoozedUntil: best.snoozedUntil ?? null, updatedAt: best.updatedAt }) > 0 ? r : best));
    const forward = versions.reduce((acc, r) => mergeReminder(acc, r));
    const backward = [...versions].reverse().reduce((acc, r) => mergeReminder(acc, r));
    expect(forward).toEqual(backward);
    expect(forward).toEqual(pick(versions));
  });
});
