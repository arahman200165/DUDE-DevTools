// 32-SS6, Milestone 1097: the Hub, the Agent replica and the Android replica give the same reverse rollup ("the items that link here") over the same feed. Run by `npm run test:electron`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAVESPHERE_METHODS } from '@dude-devtools/contracts';
import { openStructureFixture } from '../apps/hub/src/savesphere/structure/structure-fixture.js';
import { openRigs } from './savesphere-structure-rigs.js';
import type { HubFixture, Rigs } from './savesphere-structure-rigs.js';

let fx: HubFixture;
let rigs: Rigs;
const ids = { total: '', project: '', relation: '' };

beforeAll(async () => {
  fx = openStructureFixture();
  const project = fx.type('Project');
  const task = fx.type('Task item');
  const rel = fx.property(task.id, 'Project', 'relation', { targetTypeId: project.id });
  const est = fx.property(task.id, 'Est', 'number');
  ids.relation = rel.id;
  ids.total = fx.property(project.id, 'Total', 'rollup', { relationPropertyId: rel.id, targetPropertyId: est.id, aggregate: 'sum', reverse: true }).id;
  ids.project = fx.typed(project.id, 'P').id;
  const linked = [3, 4, 100].map((points) => {
    const item = fx.typed(task.id);
    fx.structure.itemProperties.write(item.id, [{ propertyId: rel.id, value: [ids.project], basedOnRevision: 0 }, { propertyId: est.id, value: points, basedOnRevision: 0 }], fx.owner);
    return item;
  });
  fx.items.trash(linked[2]!.id, fx.owner);
  rigs = await openRigs(fx, () => new Date());
  await rigs.pump();
});
afterAll(async () => { await rigs.close(); fx.close(); });

describe('reverse rollup parity', () => {
  it('gives one total on the Hub and both replicas, leaving out the trashed item', async () => {
    const query = { source: { kind: 'all' }, visibleProperties: [ids.total], pageSize: 200 };
    const cell = (page: unknown): unknown => (page as { rows: Array<{ item: { id: string }; computed: Record<string, unknown> }> }).rows.find((row) => row.item.id === ids.project)!.computed[ids.total];
    const expected = { ok: true, value: 7 };
    expect(cell(fx.structure.queries.evaluate(query))).toEqual(expected);
    expect(cell(rigs.agent.evaluateQuery(query))).toEqual(expected);
    expect(cell(await rigs.android.evaluateQuery(query))).toEqual(expected);
  });

  it('lists the linking items for the desktop item panel', () => {
    const request = SAVESPHERE_METHODS['savesphere.properties.list'].parse({ itemIds: [], referrersOf: { itemId: ids.project, propertyId: ids.relation } });
    expect(request.ok).toBe(true);
    expect(rigs.agent.itemProperties([], { itemId: ids.project, propertyId: ids.relation }).map((entry) => entry.value)).toEqual([[ids.project], [ids.project]]);
  });
});
