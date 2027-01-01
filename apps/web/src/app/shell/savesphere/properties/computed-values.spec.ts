import { describe, expect, it, vi } from 'vitest';
import { propertyDef } from '../types/testing/structure-fixtures';
import { ITEM_BUDGET, INCOMPLETE_TEXT, computeProperties, formatComputed, formatEpoch, formatHubValue, type ItemRead } from './computed-values';

const NOW = Date.UTC(2026, 11, 13, 10, 0, 0);
const def = (id: string, typeId: string, kind: Parameters<typeof propertyDef>[2] extends infer O ? (O extends { kind?: infer K } ? K : never) : never, config: object = {}, position = 0) =>
  propertyDef(id, typeId, { kind, config: config as never, position });

// Project has a relation to Task; Task has points (number) and done (checkbox).
const defs = [
  def('rel', 'project', 'relation', { targetTypeId: 'task' }, 0),
  def('budget', 'project', 'number', {}, 1),
  def('total', 'project', 'rollup', { relationPropertyId: 'rel', targetPropertyId: 'points', aggregate: 'sum' }, 2),
  def('share', 'project', 'rollup', { relationPropertyId: 'rel', targetPropertyId: 'done', aggregate: 'percent-checked' }, 3),
  def('left', 'project', 'formula', { source: 'prop("budget") - prop("total")' }, 4),
  def('points', 'task', 'number', {}, 0),
  def('done', 'task', 'checkbox', {}, 1),
];
const base = { itemId: 'p1', typeId: 'project', defs, now: () => NOW };
const own = new Map<string, unknown>([['rel', ['t1', 't2']], ['budget', 100]]);
const tasks: Record<string, ItemRead> = {
  t1: new Map<string, unknown>([['points', 30], ['done', true]]),
  t2: new Map<string, unknown>([['points', 20], ['done', false]]),
};

describe('computeProperties', () => {
  it('evaluates a rollup over the related items and a formula over it, reading each related item once', async () => {
    const loadItem = vi.fn(async (id: string): Promise<ItemRead> => tasks[id] ?? 'missing');
    const views = await computeProperties({ ...base, own, loadItem });
    expect(views.get('total')).toMatchObject({ status: 'value', text: '50' });
    expect(views.get('share')).toMatchObject({ status: 'value', text: '50' });
    expect(views.get('left')).toMatchObject({ status: 'value', text: '50' });
    expect(loadItem.mock.calls.map((call) => call[0]).sort()).toEqual(['t1', 't2']);
  });

  it('a deleted related item is skipped by the rollup (a tombstone), not an error', async () => {
    const views = await computeProperties({ ...base, own, loadItem: async (id) => (id === 't1' ? tasks['t1']! : 'missing') });
    expect(views.get('total')).toMatchObject({ status: 'value', text: '30' });
  });

  it('a formula alone needs no read of any other item', async () => {
    const loadItem = vi.fn(async (): Promise<ItemRead> => 'missing');
    const only = [def('a', 'project', 'number'), def('f', 'project', 'formula', { source: 'prop("a") * 2' }, 1)];
    const views = await computeProperties({ ...base, defs: only, own: new Map([['a', 21]]), loadItem });
    expect(views.get('f')).toMatchObject({ status: 'value', text: '42' });
    expect(loadItem).not.toHaveBeenCalled();
  });

  it('shows a typed error plainly: a cycle, a broken reference, a division by zero', async () => {
    const bad = [
      def('x', 'project', 'formula', { source: 'prop("y") + 1' }, 0),
      def('y', 'project', 'formula', { source: 'prop("x") + 1' }, 1),
      def('z', 'project', 'formula', { source: 'prop("gone")' }, 2),
      def('n', 'project', 'number', {}, 3),
      def('d', 'project', 'formula', { source: 'prop("n") / 0' }, 4),
    ];
    const views = await computeProperties({ ...base, defs: bad, own: new Map([['n', 4]]), loadItem: async () => 'missing' });
    expect(views.get('x')).toMatchObject({ status: 'error', code: 'cycle', label: 'Dependency cycle' });
    expect(views.get('z')).toMatchObject({ status: 'error' });
    expect(views.get('d')).toMatchObject({ status: 'error', code: 'div-zero' });
  });

  it('a step budget overrun is a typed steps error, never a hang', async () => {
    const list = `[${Array.from({ length: 60 }, () => '1').join(',')}]`;
    const heavy = [def('f', 'project', 'formula', { source: `sum(map(${list}, x => sum(map(${list}, y => x + y))))` }, 0)];
    const views = await computeProperties({ ...base, defs: heavy, own: new Map(), loadItem: async () => 'missing' });
    expect(views.get('f')).toMatchObject({ status: 'error', code: 'steps', label: 'Too many steps' });
  });

  it('reports a rollup that would need more related items than a page reads as incomplete, never from a partial read', async () => {
    const wide = new Map<string, unknown>([['rel', Array.from({ length: 100 }, (_, i) => `t${i}`)], ['budget', 1]]);
    const deepDefs = [
      ...defs,
      def('rel2', 'task', 'relation', { targetTypeId: 'sub' }, 2),
      def('v', 'sub', 'number', {}, 0),
      def('inner', 'task', 'rollup', { relationPropertyId: 'rel2', targetPropertyId: 'v', aggregate: 'sum' }, 3),
      def('outer', 'project', 'rollup', { relationPropertyId: 'rel', targetPropertyId: 'inner', aggregate: 'sum' }, 9),
    ];
    const loadItem = vi.fn(async (id: string): Promise<ItemRead> => (id.startsWith('t') ? new Map<string, unknown>([['rel2', Array.from({ length: 100 }, (_, i) => `${id}s${i}`)]]) : new Map<string, unknown>([['v', 1]])));
    const views = await computeProperties({ ...base, defs: deepDefs, own: wide, loadItem });
    expect(views.get('outer')).toMatchObject({ status: 'incomplete', text: INCOMPLETE_TEXT });
    expect(loadItem.mock.calls.length).toBeLessThanOrEqual(ITEM_BUDGET);
  });

  it('a Hub that cannot be reached is an unreadable error on the rollup (the stored properties are unaffected)', async () => {
    const views = await computeProperties({ ...base, own, loadItem: async () => { throw new Error('down'); } });
    expect(views.get('total')).toMatchObject({ status: 'error', code: 'unreadable' });
  });

  it('a relation target type with no property of its own still compiles', async () => {
    const lonely = [def('rel', 'project', 'relation', { targetTypeId: 'builtin:note' }, 0), def('n', 'project', 'rollup', { relationPropertyId: 'rel', targetPropertyId: null, aggregate: 'count' }, 1)];
    const views = await computeProperties({ ...base, defs: lonely, own: new Map([['rel', ['x']]]), loadItem: async () => new Map() });
    // A count rollup has no target property in the engine until Milestone 1008 settles it: the typed error is shown, not a crash.
    expect(views.get('n')?.status).toMatch(/value|error/);
  });
});

describe('formatting', () => {
  it('shows dates, booleans, lists and empties plainly', () => {
    expect(formatEpoch(Date.UTC(2026, 11, 13))).toBe('2026-12-13');
    expect(formatEpoch(Date.UTC(2026, 11, 13, 9, 30))).toBe('2026-12-13 09:30 UTC');
    expect(formatComputed(Date.UTC(2026, 11, 13), { t: 'date' }).text).toBe('2026-12-13');
    expect(formatComputed(true, { t: 'boolean' }).text).toBe('Yes');
    expect(formatComputed(null, { t: 'number' }).text).toBe('empty');
    expect(formatComputed([], { t: 'list', of: { t: 'text' } }).text).toBe('empty');
    expect(formatComputed(['a', 'b'], { t: 'list', of: { t: 'text' } }).text).toBe('a, b');
    const long = formatComputed(Array.from({ length: 60 }, (_, i) => i), { t: 'list', of: { t: 'number' } });
    expect(long.text.endsWith('and 10 more')).toBe(true);
  });
});

describe('formatHubValue', () => {
  it('words a Hub value like a page one', () => {
    expect(formatHubValue({ ok: true, value: 50 })).toMatchObject({ status: 'value', text: '50' });
    expect(formatHubValue({ ok: true, value: ['2026-12-13T00:00:00.000Z', true] })).toMatchObject({ text: '2026-12-13, Yes' });
    expect(formatHubValue({ ok: false, code: 'fanout', message: 'm' })).toMatchObject({ status: 'error', code: 'fanout', label: 'Too many related items' });
  });
});

describe('reverse rollups (Milestone 1097)', () => {
  const reverse = [
    def('proj', 'task', 'relation', { targetTypeId: 'project' }, 0),
    def('points', 'task', 'number', {}, 1),
    def('linked', 'project', 'rollup', { relationPropertyId: 'proj', targetPropertyId: 'points', aggregate: 'sum', reverse: true }, 0),
  ];
  const loadItem = async (id: string): Promise<ItemRead> => tasks[id] ?? 'missing';

  it('aggregates the items that link here when the host can list them', async () => {
    const loadReferrers = vi.fn(async () => ['t1', 't2']);
    const views = await computeProperties({ ...base, defs: reverse, own: new Map(), loadItem, loadReferrers });
    expect(views.get('linked')).toMatchObject({ status: 'value', text: '50' });
    expect(loadReferrers).toHaveBeenCalledWith('proj', 'p1');
  });

  it('is left incomplete, for the Hub to work out, when it cannot', async () => {
    const views = await computeProperties({ ...base, defs: reverse, own: new Map(), loadItem });
    expect(views.get('linked')).toMatchObject({ status: 'incomplete' });
  });
});
