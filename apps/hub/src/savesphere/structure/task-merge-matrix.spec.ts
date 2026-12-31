import { afterEach, describe, expect, it } from 'vitest';
import { RECURRENCE_PROPERTY_ID, TASK_COMPLETION_LOG_LIMIT } from '@dude-devtools/savesphere';
import { applyStructureOp } from '../structure-ops.js';
import type { StructureOp } from '../structure-ops.js';
import { SaveSphereError } from '../context.js';
import { DEVICE_A, DEVICE_B, openStructureFixture } from './structure-fixture.js';
import { clearedRevision, readStoredValue } from './store.js';

/**
 * Task merge matrix (32-SS5, Milestone 1024, the Structure gate; PD-247, PD-248). Two clients push the replica operations of one task (`complete`, `skip`, `undo complete`, `undo skip`, `edit due`, `set status doing`,
 * `set status cancelled`) to ONE Hub through its own applier (`applyStructureOp`: the real tasks, item-property, reminder and revision services over a real `savesphere.db`), every ordered pairing in BOTH arrival
 * orders, for a task that does not recur and one that recurs daily, from a fresh baseline and from baselines that already hold a completion or a skip.
 *
 * The ORACLE is an independent, deliberately naive in-memory model written from the documented rules only (the module comments of `structure-ops.ts`, `tasks-service.ts`, `item-properties-service.ts` and the last-writer-wins
 * order of `property-merge.ts`): a three-field cell per stored property, the completion log as a set, and the two undo revisions. For each arrival order the Hub's final stored status, due and `completed_at` (value AND
 * revision), its completion log and the refusal code of every operation must equal the model run in that order. Orders may legitimately differ for some pairings (an undo that goes stale, a last-writer-wins edit); the
 * model says which, and the matrix asserts that the commuting pairings the contract promises (a union log, two completions, two skips) really commute.
 */
const HUB_NOW = Date.parse('2026-12-14T12:10:00.000Z');
const BASELINE_AT = Date.parse('2026-12-13T12:00:00.000Z');
const AT = { a: Date.parse('2026-12-14T12:01:00.000Z'), b: Date.parse('2026-12-14T12:02:00.000Z') };
const DEVICE = { a: DEVICE_A.id, b: DEVICE_B.id };
const OWNER_KEY = 'owner-1';
const STATUS = 'builtin:task:status';
const DUE = 'builtin:task:due';
const COMPLETED = 'builtin:task:completed_at';
const iso = (ms: number): string => new Date(ms).toISOString();

type Prop = 'status' | 'due' | 'completedAt';
const PROP_ID: Record<Prop, string> = { status: STATUS, due: DUE, completedAt: COMPLETED };
const PROP_KIND: Record<Prop, 'select' | 'date'> = { status: 'select', due: 'date', completedAt: 'date' };

// ---- The oracle -----------------------------------------------------------------------------------------------------------------------------------------

interface Cell { value: string | null; rev: number; updatedAt: string; device: string | null }
interface CompletionNote { before: { status: string | null; due: string | null; completedAt: string | null }; afterRevs: Partial<Record<Prop, number>>; undone: boolean }
interface SkipNote { beforeDue: string | null; afterDueRev: number; undone: boolean }
interface Model {
  recurring: boolean;
  cells: Record<Prop, Cell>;
  log: Set<string>;
  completions: Map<string, CompletionNote>;
  skips: SkipNote[];
}
class Refused extends Error { constructor(readonly code: string) { super(code); } }

const cloneModel = (m: Model): Model => ({
  recurring: m.recurring, cells: { status: { ...m.cells.status }, due: { ...m.cells.due }, completedAt: { ...m.cells.completedAt } }, log: new Set(m.log),
  completions: new Map([...m.completions].map(([k, v]) => [k, { ...v, before: { ...v.before }, afterRevs: { ...v.afterRevs } }])), skips: m.skips.map((s) => ({ ...s })),
});

const nextDay = (date: string): string => iso(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).slice(0, 10);
const statusOf = (m: Model): string => (m.cells.status.value === 'doing' || m.cells.status.value === 'done' || m.cells.status.value === 'cancelled' ? m.cells.status.value : 'todo');

/** Last-writer-wins by (instant, revision, device, serialized value): the documented total order of `property-merge.ts`, written out again. */
function theirsWins(ours: { at: number; rev: number; device: string; value: string }, theirs: { at: number; rev: number; device: string; value: string }): boolean {
  if (ours.at !== theirs.at) return theirs.at > ours.at;
  if (ours.rev !== theirs.rev) return theirs.rev > ours.rev;
  if (ours.device !== theirs.device) return theirs.device > ours.device;
  return JSON.stringify(theirs.value) > JSON.stringify(ours.value);
}

/** The Hub's OWN write of a property (a completion, a skip, an undo): based on the current revision, stamped with the Hub clock. A value already stored is not written. */
function serviceWrite(m: Model, prop: Prop, value: string | null, device: string): void {
  const cell = m.cells[prop];
  if (cell.value === value) return;
  cell.rev += 1;
  cell.value = value;
  cell.updatedAt = value === null ? iso(HUB_NOW) : iso(cell.updatedAt === '' ? HUB_NOW : Math.max(Date.parse(cell.updatedAt), HUB_NOW));
  cell.device = value === null ? null : device;
}

/** A client's `property.set`: three-way merged when its base revision is not the current one. */
function clientSet(m: Model, prop: Prop, value: string, baseRev: number, baseValue: string | null, atMs: number, device: string): void {
  const cell = m.cells[prop];
  if (baseRev > cell.rev) throw new Refused('invalid');
  const editedAt = Math.min(atMs, HUB_NOW);
  let target: string | null;
  if (baseRev === cell.rev) target = value;
  else if (cell.value === value) target = cell.value;
  else if (cell.value === baseValue) target = value;
  else if (value === baseValue) target = cell.value;
  else {
    const ours = { at: cell.updatedAt === '' ? 0 : Date.parse(cell.updatedAt), rev: cell.rev, device: cell.device ?? '', value: cell.value ?? '' };
    target = theirsWins(ours, { at: editedAt, rev: baseRev, device, value }) ? value : cell.value;
  }
  if (target === cell.value) return;
  const stamp = cell.value === null ? editedAt : Math.max(Date.parse(cell.updatedAt), editedAt);
  cell.rev += 1;
  cell.value = target;
  cell.updatedAt = iso(stamp);
  cell.device = device;
}

function modelComplete(m: Model, id: string, atMs: number, satisfiedDue: string | null, device: string): void {
  const status = statusOf(m);
  const due = m.cells.due.value;
  const completedMs = Math.min(atMs, HUB_NOW);
  const movedOn = status === 'done' || satisfiedDue !== due;
  if (movedOn) {
    if (m.log.has(id)) return;
    m.log.add(id);
    const latest = m.cells.completedAt.value;
    if (latest === null || completedMs > Date.parse(latest)) serviceWrite(m, 'completedAt', iso(completedMs), device);
    return;
  }
  if (m.log.has(id)) return;
  if (status === 'cancelled') throw new Refused('invalid');
  const before = { status: m.cells.status.value, due, completedAt: m.cells.completedAt.value };
  const next = m.recurring && due !== null ? nextDay(due) : null;
  serviceWrite(m, 'status', next === null ? 'done' : 'todo', device);
  serviceWrite(m, 'completedAt', iso(completedMs), device);
  const afterRevs: Partial<Record<Prop, number>> = { status: m.cells.status.rev, completedAt: m.cells.completedAt.rev };
  if (next !== null) { serviceWrite(m, 'due', next, device); afterRevs.due = m.cells.due.rev; }
  m.log.add(id);
  m.completions.set(id, { before, afterRevs, undone: false });
}

function modelUndoComplete(m: Model, id: string, device: string): void {
  if (!m.log.has(id)) return;
  const note = m.completions.get(id);
  if (note === undefined || note.undone) { m.log.delete(id); return; } // only entered the log: withdrawn, no property change
  for (const [prop, rev] of Object.entries(note.afterRevs) as Array<[Prop, number]>) if (m.cells[prop].rev !== rev) throw new Refused('stale-plan');
  serviceWrite(m, 'status', note.before.status, device);
  serviceWrite(m, 'completedAt', note.before.completedAt, device);
  if ('due' in note.afterRevs) serviceWrite(m, 'due', note.before.due, device);
  m.log.delete(id);
  note.undone = true;
}

function modelSkip(m: Model, skippedDue: string | null, atMs: number, device: string): void {
  if (skippedDue !== undefined && m.cells.due.value !== skippedDue) return;
  const status = statusOf(m);
  if (status === 'done' || status === 'cancelled') throw new Refused('invalid');
  if (!m.recurring) throw new Refused('invalid');
  // Daily rule, an all-day due: the first occurrence after now is the next local date (every instant used here is after the 09:00 all-day time).
  const next = nextDay(iso(Math.min(atMs, HUB_NOW)).slice(0, 10));
  const beforeDue = m.cells.due.value;
  serviceWrite(m, 'due', next, device);
  m.skips.push({ beforeDue, afterDueRev: m.cells.due.rev, undone: false });
}

function modelUndoSkip(m: Model, device: string): void {
  const live = [...m.skips].reverse().find((s) => !s.undone);
  if (live === undefined) return;
  if (m.cells.due.rev !== live.afterDueRev) throw new Refused('stale-plan');
  serviceWrite(m, 'due', live.beforeDue, device);
  live.undone = true;
}

// ---- The Hub rig ----------------------------------------------------------------------------------------------------------------------------------------

type Fx = ReturnType<typeof openStructureFixture>;
const open: Fx[] = [];
afterEach(() => { for (const fx of open.splice(0)) fx.close(); });

type Kind = 'complete' | 'skip' | 'undo-complete' | 'undo-skip' | 'edit-due' | 'doing' | 'cancel';
const KINDS: readonly Kind[] = ['complete', 'skip', 'undo-complete', 'undo-skip', 'edit-due', 'doing', 'cancel'];
type Baseline = 'fresh' | 'completed' | 'skipped';

interface Rig { fx: Fx; taskId: string; model: Model; seen: Record<Prop, { value: string | null; rev: number }> }

const rowsOf = <T>(fx: Fx, sql: string): T[] => fx.db.prepare(sql).all() as unknown as T[];

function cellsOf(fx: Fx, taskId: string): Record<Prop, Cell> {
  const out = {} as Record<Prop, Cell>;
  for (const prop of Object.keys(PROP_ID) as Prop[]) {
    const row = readStoredValue(fx.db, taskId, PROP_ID[prop], PROP_KIND[prop]);
    out[prop] = row === undefined
      ? { value: null, rev: clearedRevision(fx.db, taskId, PROP_ID[prop]), updatedAt: '', device: null }
      : { value: row.value as string, rev: row.revision, updatedAt: row.updatedAt, device: row.deviceId };
  }
  return out;
}

function applyOp(rig: Rig, device: string, op: StructureOp, at: string): { error: string | null } {
  try { applyStructureOp(rig.fx.ctx, rig.fx.structure, device, op, at, { ownerKey: OWNER_KEY }); return { error: null }; } catch (error) {
    if (error instanceof SaveSphereError) return { error: error.code };
    throw error;
  }
}

interface Prepared { taskId: string; recurring: boolean; completionNote: [string, CompletionNote] | null; skipNote: SkipNote | null }

/** Creates one task (and its baseline completion or skip) in `fx`. Every pairing gets its OWN task, so one Hub (one migrated database) serves a whole matrix. The clock must be at BASELINE_AT. */
function prepare(fx: Fx, recurring: boolean, baseline: Baseline): Prepared {
  const task = fx.items.create({ type: 'task', title: 'Water the plants' }, fx.owner);
  fx.structure.itemProperties.write(task.id, [{ propertyId: DUE, value: '2026-12-10', basedOnRevision: 0 }], fx.owner);
  if (recurring) fx.structure.itemProperties.write(task.id, [{ propertyId: RECURRENCE_PROPERTY_ID, value: 'FREQ=DAILY', basedOnRevision: 0 }], fx.owner);
  const rig = { fx, taskId: task.id } as Rig;
  const before = { status: null as string | null, due: '2026-12-10', completedAt: null as string | null };
  const out: Prepared = { taskId: task.id, recurring, completionNote: null, skipNote: null };
  if (baseline === 'completed') {
    expect(applyOp(rig, DEVICE.a, { type: 'task.complete', taskId: task.id, id: `c0-${task.id}`, at: iso(BASELINE_AT), satisfiedDue: '2026-12-10' }, iso(BASELINE_AT)).error).toBeNull();
    out.completionNote = [`c0-${task.id}`, { before, afterRevs: {}, undone: false }];
  } else if (baseline === 'skipped') {
    expect(applyOp(rig, DEVICE.a, { type: 'task.skip', taskId: task.id, at: iso(BASELINE_AT), skippedDue: '2026-12-10' }, iso(BASELINE_AT)).error).toBeNull();
    out.skipNote = { beforeDue: '2026-12-10', afterDueRev: 0, undone: false };
  }
  return out;
}

/** The model starts from what the Hub holds after the baseline (the baseline is the services' own; every pairing on top of it is judged by the model). */
function finish(fx: Fx, p: Prepared): Rig {
  const cells = cellsOf(fx, p.taskId);
  const completionNote = p.completionNote;
  if (completionNote !== null) completionNote[1].afterRevs = p.recurring ? { status: cells.status.rev, completedAt: cells.completedAt.rev, due: cells.due.rev } : { status: cells.status.rev, completedAt: cells.completedAt.rev };
  if (p.skipNote !== null) p.skipNote.afterDueRev = cells.due.rev;
  return {
    fx, taskId: p.taskId,
    model: {
      recurring: p.recurring, cells, log: new Set(rowsOf<{ id: string }>(fx, `SELECT id FROM task_completions WHERE task_id = '${p.taskId}'`).map((r) => r.id)),
      completions: new Map(completionNote === null ? [] : [completionNote]), skips: p.skipNote === null ? [] : [p.skipNote],
    },
    seen: { status: { value: cells.status.value, rev: cells.status.rev }, due: { value: cells.due.value, rev: cells.due.rev }, completedAt: { value: cells.completedAt.value, rev: cells.completedAt.rev } },
  };
}

/** A Hub at the baseline instant with `count` tasks prepared; the clock then moves to the instant every operation arrives at. */
function openHub(recurring: boolean, baseline: Baseline, count: number): { fx: Fx; rigs: Rig[] } {
  const fx = openStructureFixture();
  open.push(fx);
  fx.advance(BASELINE_AT - fx.now());
  const prepared = Array.from({ length: count }, () => prepare(fx, recurring, baseline));
  fx.advance(HUB_NOW - fx.now());
  return { fx, rigs: prepared.map((p) => finish(fx, p)) };
}
const openRig = (recurring: boolean, baseline: Baseline): Rig => openHub(recurring, baseline, 1).rigs[0] as Rig;

interface Action { run(rig: Rig): { error: string | null }; model(m: Model): void }

function action(kind: Kind, who: 'a' | 'b', seen: Rig['seen'], taskId: string): Action {
  const device = DEVICE[who];
  const at = iso(AT[who]);
  const id = `cmp-${who}-${taskId}`;
  const baseDue = seen.due.value;
  const set = (prop: Prop, value: string): { op: StructureOp; model: (m: Model) => void } => ({
    op: { type: 'property.set', itemId: taskId, propertyId: PROP_ID[prop], value, baseRevision: seen[prop].rev, base: seen[prop].value },
    model: (m) => clientSet(m, prop, value, seen[prop].rev, seen[prop].value, AT[who], device),
  });
  let op: StructureOp;
  let model: (m: Model) => void;
  switch (kind) {
    case 'complete': op = { type: 'task.complete', taskId, id, at, satisfiedDue: baseDue }; model = (m) => modelComplete(m, id, AT[who], baseDue, device); break;
    case 'skip': op = { type: 'task.skip', taskId, at, skippedDue: baseDue }; model = (m) => modelSkip(m, baseDue, AT[who], device); break;
    case 'undo-complete': op = { type: 'task.complete-undo', taskId, completionId: `c0-${taskId}` }; model = (m) => modelUndoComplete(m, `c0-${taskId}`, device); break;
    case 'undo-skip': op = { type: 'task.skip-undo', taskId }; model = (m) => modelUndoSkip(m, device); break;
    case 'edit-due': ({ op, model } = set('due', '2026-12-09')); break;
    case 'doing': ({ op, model } = set('status', 'doing')); break;
    case 'cancel': ({ op, model } = set('status', 'cancelled')); break;
  }
  return { run: (rig) => applyOp(rig, device, op, at), model };
}

interface Observed { status: Cell['value']; statusRev: number; due: Cell['value']; dueRev: number; completedAt: Cell['value']; completedRev: number; log: string[] }
const observeHub = (rig: Rig): Observed => {
  const c = cellsOf(rig.fx, rig.taskId);
  return { status: c.status.value, statusRev: c.status.rev, due: c.due.value, dueRev: c.due.rev, completedAt: c.completedAt.value, completedRev: c.completedAt.rev, log: rowsOf<{ id: string }>(rig.fx, `SELECT id FROM task_completions WHERE task_id = '${rig.taskId}' ORDER BY id`).map((r) => r.id) };
};
const observeModel = (m: Model): Observed => ({
  status: m.cells.status.value, statusRev: m.cells.status.rev, due: m.cells.due.value, dueRev: m.cells.due.rev, completedAt: m.cells.completedAt.value, completedRev: m.cells.completedAt.rev, log: [...m.log].sort(),
});

/** Every `(entity kind, id)` of the feed sees strictly increasing revisions: a revision never repeats or goes back, whichever order the clients arrived in. */
function expectRevisionsNeverRepeat(fx: Fx): void {
  const last = new Map<string, number>();
  const deleted = new Set<string>(); // a derived reminder that is deleted and re-derived is a NEW row (revision 1 again): only the reminder kind restarts
  for (const row of rowsOf<{ entity_kind: string; entity_id: string; revision: number; op: string }>(fx, "SELECT entity_kind, entity_id, revision, op FROM change_feed WHERE entity_kind IN ('item', 'item-property', 'reminder') ORDER BY seq")) {
    const key = `${row.entity_kind}:${row.entity_id}`;
    const seen = last.get(key);
    if (seen !== undefined && !(row.entity_kind === 'reminder' && deleted.has(key))) expect(row.revision, `${key} revision ${row.revision} after ${seen}`).toBeGreaterThan(seen);
    if (row.op === 'delete') deleted.add(key);
    last.set(key, row.revision);
  }
}

function runOrder(rig: Rig, label: string, first: [Kind, 'a' | 'b'], second: [Kind, 'a' | 'b']): { hub: Observed; model: Observed; errors: Array<string | null>; rig: Rig } {
  const model = cloneModel(rig.model);
  const errors: Array<string | null> = [];
  const expected: Array<string | null> = [];
  for (const [kind, who] of [first, second]) {
    const act = action(kind, who, rig.seen, rig.taskId);
    errors.push(act.run(rig).error);
    try { act.model(model); expected.push(null); } catch (error) { if (!(error instanceof Refused)) throw error; expected.push(error.code); }
  }
  expect(errors, `${label} ${first.join('/')} then ${second.join('/')}: refusals`).toEqual(expected);
  const hub = observeHub(rig);
  expect(hub, `${label} ${first.join('/')} then ${second.join('/')}`).toEqual(observeModel(model));
  return { hub, model: observeModel(model), errors, rig };
}

/** Pairings whose two arrival orders MUST give the same task, by the contract: the completion log is a union and a completion of an occurrence that moved on joins it. */
const MUST_COMMUTE: ReadonlyArray<[Kind, Kind]> = [['complete', 'complete'], ['skip', 'skip'], ['doing', 'doing'], ['undo-complete', 'undo-skip'], ['undo-skip', 'undo-skip'], ['undo-complete', 'undo-complete']];

const CASES: ReadonlyArray<{ name: string; recurring: boolean; baseline: Baseline }> = [
  { name: 'a task that does not recur, fresh', recurring: false, baseline: 'fresh' },
  { name: 'a task that does not recur, already completed once', recurring: false, baseline: 'completed' },
  { name: 'a recurring task, fresh', recurring: true, baseline: 'fresh' },
  { name: 'a recurring task, already completed once', recurring: true, baseline: 'completed' },
  { name: 'a recurring task, already skipped once', recurring: true, baseline: 'skipped' },
];

describe('two clients and every pairing of task operations, in both arrival orders', () => {
  for (const c of CASES) {
    it(`${c.name}: the Hub equals the independent model in either order, no completion is lost and no revision repeats`, () => {
      const orderDependent: string[] = [];
      const { fx, rigs } = openHub(c.recurring, c.baseline, KINDS.length * KINDS.length * 2);
      let next = 0;
      for (const x of KINDS) {
        for (const y of KINDS) {
          const ab = runOrder(rigs[next++] as Rig, c.name, [x, 'a'], [y, 'b']);
          const ba = runOrder(rigs[next++] as Rig, c.name, [y, 'b'], [x, 'a']);
          // A completion that was accepted is in the log in both orders, unless the other client withdrew it (only the baseline completion can be withdrawn).
          for (const [rig, order] of [[ab, 'AB'], [ba, 'BA']] as const) {
            for (const [kind, who] of [[x, 'a'], [y, 'b']] as const) {
              if (kind !== 'complete') continue;
              const refusal = rig.errors[order === 'AB' ? (who === 'a' ? 0 : 1) : (who === 'b' ? 0 : 1)];
              if (refusal === null) expect(rig.hub.log, `${order} ${x}/${y}: cmp-${who} lost`).toContain(`cmp-${who}-${rig.rig.taskId}`);
            }
          }
          // What the task holds, without its revision counters (a counter counts the writes, and two orders may write a different number of times).
          const norm = (o: Observed, r: Rig): string => JSON.stringify({ status: o.status, due: o.due, completedAt: o.completedAt, log: o.log }).split(r.taskId).join('<task>');
          const equal = norm(ab.hub, ab.rig) === norm(ba.hub, ba.rig);
          if (!equal) orderDependent.push(`${x}+${y}`);
          if (MUST_COMMUTE.some(([p, q]) => (p === x && q === y) || (p === y && q === x))) {
            // The task (status, due, completed_at and the whole log) is the same in either order.
            expect(norm(ba.hub, ba.rig), `${x}+${y} must commute`).toBe(norm(ab.hub, ab.rig));
          }
        }
      }
      expectRevisionsNeverRepeat(fx);
      // The matrix is not vacuous: some pairings are order dependent (last writer wins, a stale undo) and many are not.
      expect(orderDependent.length).toBeGreaterThan(0);
      expect(orderDependent.length).toBeLessThan(KINDS.length * KINDS.length);
    }, 240_000);
  }

  it('two completions of the same recurring task from the same occurrence both enter the log and the series advances once or twice, never regresses', () => {
    for (const order of ['ab', 'ba'] as const) {
      const rig = openRig(true, 'fresh');
      const who = order.split('') as Array<'a' | 'b'>;
      for (const w of who) action('complete', w, rig.seen, rig.taskId).run(rig);
      const state = rig.fx.structure.tasks.state(rig.taskId)!;
      expect(rowsOf<{ id: string }>(rig.fx, `SELECT id FROM task_completions WHERE task_id = '${rig.taskId}' ORDER BY id`).map((r) => r.id)).toEqual([`cmp-a-${rig.taskId}`, `cmp-b-${rig.taskId}`]);
      // The first completion advanced the due; the second names the occurrence it satisfied (12-10), which has moved on, so it joined the log and moved nothing.
      expect(state.due).toBe('2026-12-11');
      expect(state.status).toBe('todo');
      // The latest of the two completions is `completed_at` in either order.
      expect(state.completedAt).toBe(iso(AT.b));
    }
  });
});

describe('re-delivery of a completion changes nothing', () => {
  it('the same operation twice, in either order with another client between, is unchanged and writes no feed row', () => {
    for (const recurring of [false, true]) {
      const rig = openRig(recurring, 'fresh');
      const a = action('complete', 'a', rig.seen, rig.taskId);
      const b = action('complete', 'b', rig.seen, rig.taskId);
      expect(a.run(rig).error).toBeNull();
      expect(b.run(rig).error).toBeNull();
      const feed = (rowsOf<{ n: number }>(rig.fx, 'SELECT COUNT(*) AS n FROM change_feed')[0] as { n: number }).n;
      const before = observeHub(rig);
      expect(a.run(rig).error).toBeNull();
      expect(b.run(rig).error).toBeNull();
      expect(a.run(rig).error).toBeNull();
      expect((rowsOf<{ n: number }>(rig.fx, 'SELECT COUNT(*) AS n FROM change_feed')[0] as { n: number }).n).toBe(feed);
      expect(observeHub(rig)).toEqual(before);
    }
  });
});

describe('the completion log is pruned to the newest 1,000 however the completions arrive', () => {
  it('keeps the same 1,000 rows in either arrival order, the latest completed_at, and never repeats a revision', () => {
    const total = TASK_COMPLETION_LOG_LIMIT + 12;
    const stamp = (i: number): number => HUB_NOW - (total - i) * 1000; // strictly increasing, all before the Hub clock
    const all = Array.from({ length: total }, (_, i) => ({ i, id: `bulk-${String(i).padStart(5, '0')}`, who: i % 2 === 0 ? 'a' as const : 'b' as const }));
    const outcomes: string[][] = [];
    for (const order of ['reverse', 'interleaved'] as const) {
      const rig = openRig(false, 'fresh');
      const sequence = order === 'reverse' ? [...all].reverse() : [...all.filter((x) => x.who === 'a'), ...all.filter((x) => x.who === 'b')];
      for (const entry of sequence) {
        const op: StructureOp = { type: 'task.complete', taskId: rig.taskId, id: entry.id, at: iso(stamp(entry.i)), satisfiedDue: '2026-12-10' };
        expect(applyOp(rig, DEVICE[entry.who], op, op.type === 'task.complete' ? op.at : '').error).toBeNull();
      }
      const log = rowsOf<{ id: string; completed_at: string }>(rig.fx, 'SELECT id, completed_at FROM task_completions ORDER BY completed_at, id');
      expect(log).toHaveLength(TASK_COMPLETION_LOG_LIMIT);
      // The oracle: the newest 1,000 by (completedAt, id).
      expect(log.map((r) => r.id)).toEqual(all.slice(total - TASK_COMPLETION_LOG_LIMIT).map((x) => x.id));
      expect(rig.fx.structure.tasks.state(rig.taskId)).toMatchObject({ status: 'done', completedAt: iso(stamp(total - 1)) });
      expectRevisionsNeverRepeat(rig.fx);
      outcomes.push(log.map((r) => r.id));
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
  }, 240_000);
});
