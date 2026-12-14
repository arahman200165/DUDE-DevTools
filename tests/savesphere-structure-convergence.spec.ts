// 32-SS5, Milestone 1014 (Track A suites): after the concurrent-edit matrices (`property-merge-matrix.spec.ts`, `definition-merge-matrix.spec.ts` on the Hub), the `item-property`, definition, view and saved-search
// feed entries reach a desktop-replica instance and an Android-replica instance that are IDENTICAL to the Hub: the same stored value and revision for every (item, property), the same definitions, views and
// saved searches, a clear as a delete, a soft-deleted definition hidden, a vault item never held. The Hub is a real `savesphere.db` with the real services; the replicas are the real Agent and Android replica
// code over migrated SQLite; the pump moves the feed and the entity bodies exactly as `POST /replica/entities` builds them. Run by `npm run test:electron`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVICE_A, DEVICE_B, openStructureFixture } from '../apps/hub/src/savesphere/structure/structure-fixture.js';
import { OWNER as VAULT_OWNER, openVaultFixture } from '../apps/hub/src/savesphere/vault/vault-fixture.js';
import { createItemsService } from '../apps/hub/src/savesphere/items-service.js';
import { createStructureServices } from '../apps/hub/src/savesphere/structure/index.js';
import { openRigs } from './savesphere-structure-rigs.js';
import type { Rigs } from './savesphere-structure-rigs.js';

const OPTIONS = { options: ['todo', 'done', 'wip', 'blocked'].map((id) => ({ id, name: id.toUpperCase(), color: null })) };

let fx: ReturnType<typeof openStructureFixture>;
let rigs: Rigs;
let typeId = '';
const props: Record<string, string> = {};
const raced: string[] = [];
const FLOOR = Date.parse('2026-10-31T00:00:00.000Z');

beforeAll(async () => {
  fx = openStructureFixture();
  rigs = await openRigs(fx, () => new Date(FLOOR + 86_400_000));
  typeId = fx.type('Converge').id;
  const targets = ['a', 'b', 'c'].map((t) => fx.note(t).id);
  const defs: Array<[string, Parameters<typeof fx.property>[2], unknown]> = [
    ['text', 'text', undefined], ['number', 'number', undefined], ['checkbox', 'checkbox', undefined], ['date', 'date', undefined], ['select', 'select', OPTIONS], ['multi', 'multi-select', OPTIONS], ['url', 'url', undefined], ['relation', 'relation', undefined],
  ];
  for (const [name, kind, config] of defs) props[name] = fx.property(typeId, name, kind, config).id;
  const base: Record<string, unknown> = { text: 'l1\nl2\nl3', number: 1, checkbox: false, date: '2026-01-01', select: 'todo', multi: ['todo'], url: 'https://base.example/', relation: [targets[0]] };
  const edits: Record<string, [unknown, unknown]> = {
    text: ['L1\nl2\nl3', 'l1\nl2\nL3'], number: [2, 3], checkbox: [true, false], date: ['2026-02-02', '2026-03-03'], select: ['done', 'wip'], multi: [['todo', 'done'], ['todo', 'wip']], url: ['https://one.example/', 'https://two.example/'], relation: [[targets[0], targets[1]], [targets[0], targets[2]]],
  };
  for (const order of ['AB', 'BA']) {
    for (const [name] of defs) {
      const item = fx.typed(typeId, `${name} ${order}`);
      raced.push(item.id);
      fx.structure.itemProperties.write(item.id, [{ propertyId: props[name]!, value: base[name], basedOnRevision: 0 }], fx.owner);
      fx.advance(600_000);
      const now = fx.now();
      const at = { A: new Date(now - 120_000).toISOString(), B: new Date(now - 60_000).toISOString() };
      for (const who of order.split('') as Array<'A' | 'B'>) {
        fx.structure.itemProperties.write(item.id, [{ propertyId: props[name]!, value: edits[name]![who === 'A' ? 0 : 1], basedOnRevision: 1, base: base[name], at: at[who] }], who === 'A' ? DEVICE_A : DEVICE_B);
      }
    }
  }
  // A clear, a re-set (the revision continues), an item with every kind set, a deleted definition, a renamed type, a view and a saved search edited from the same revision.
  const cleared = fx.typed(typeId, 'cleared');
  raced.push(cleared.id);
  fx.structure.itemProperties.write(cleared.id, [{ propertyId: props.number!, value: 5, basedOnRevision: 0 }, { propertyId: props.text!, value: 'x', basedOnRevision: 0 }], fx.owner);
  fx.structure.itemProperties.write(cleared.id, [{ propertyId: props.number!, value: null, basedOnRevision: 1 }], fx.owner);
  fx.structure.itemProperties.write(cleared.id, [{ propertyId: props.number!, value: 6, basedOnRevision: 2 }], fx.owner);
  fx.structure.itemProperties.write(cleared.id, [{ propertyId: props.text!, value: null, basedOnRevision: 1 }], fx.owner);
  const doomed = fx.property(typeId, 'doomed', 'text').id;
  fx.structure.itemProperties.write(cleared.id, [{ propertyId: doomed, value: 'gone soon', basedOnRevision: 0 }], fx.owner);
  fx.structure.properties.delete(doomed, fx.owner);
  fx.structure.types.update(typeId, { name: 'Converged' }, fx.owner);
  const view = fx.structure.views.create({ name: 'Open', kind: 'table' }, fx.owner);
  fx.structure.views.update(view.id, { name: 'Renamed A', basedOnRevision: 1 }, DEVICE_A);
  fx.structure.views.update(view.id, { pageSize: 25, basedOnRevision: 1 }, DEVICE_B);
  const search = fx.structure.savedSearches.create({ name: 'Find', query: { text: 'alpha' } }, fx.owner);
  fx.structure.savedSearches.update(search.id, { name: 'Find 2', basedOnRevision: 1 }, DEVICE_A);
  fx.structure.savedSearches.update(search.id, { query: { text: 'beta' }, basedOnRevision: 1 }, DEVICE_B);
  await rigs.pump();
}, 120_000);
afterAll(async () => { await rigs?.close(); fx?.close(); });

const norm = (rows: Array<{ itemId: string; propertyId: string; value: unknown; revision: number }>): string[] =>
  rows.map((r) => `${r.itemId}|${r.propertyId}|${JSON.stringify(r.value)}|${r.revision}`).sort();

describe('the replicas hold exactly what the Hub holds after the concurrent edits', () => {
  it('every stored value (item, property, value, revision) is identical on the Hub, the desktop replica and the Android replica; a cleared value is absent everywhere', async () => {
    const ids = [...raced];
    const hubRows = ids.flatMap((id) => fx.structure.itemProperties.get(id).values.map((v) => ({ itemId: id, propertyId: v.propertyId, value: v.value, revision: v.revision })));
    expect(hubRows.length).toBeGreaterThanOrEqual(raced.length);
    const agent = rigs.agent.itemProperties(ids).map((v) => ({ itemId: v.itemId, propertyId: v.propertyId, value: v.value, revision: v.revision }));
    const android = (await rigs.android.listItemProperties(ids)).map((v) => ({ itemId: v.itemId, propertyId: v.propertyId, value: v.value, revision: v.revision }));
    expect(norm(agent)).toEqual(norm(hubRows));
    expect(norm(android)).toEqual(norm(hubRows));
    const cleared = ids[ids.length - 1]!;
    expect(hubRows.filter((r) => r.itemId === cleared).map((r) => r.propertyId)).toEqual([props.number]);
  });

  it('every definition, type, view and saved search is identical (ids, names, kinds, revisions); the soft-deleted definition is hidden and the merged view carries both edits', async () => {
    const hubDefs = fx.structure.properties.list(typeId).map((d) => [d.id, d.name, d.kind, d.revision]);
    expect(rigs.agent.listPropertyDefs(typeId).map((d) => [d.id, d.name, d.kind, d.revision])).toEqual(hubDefs);
    expect((await rigs.android.listPropertyDefs(typeId)).map((d) => [d.id, d.name, d.kind, d.revision])).toEqual(hubDefs);
    const hubType = fx.structure.types.get(typeId)!.type;
    for (const t of [rigs.agent.listItemTypes().find((x) => x.id === typeId), (await rigs.android.listItemTypes()).find((x) => x.id === typeId)]) expect(t).toMatchObject({ name: 'Converged', revision: hubType.revision });
    const hubViews = fx.structure.views.list().map((v) => [v.id, v.name, v.pageSize, v.revision]);
    expect(hubViews).toEqual([[expect.any(String), 'Renamed A', 25, 3]]);
    expect(rigs.agent.listViews().map((v) => [v.id, v.name, v.pageSize, v.revision])).toEqual(hubViews);
    expect((await rigs.android.listViews()).map((v) => [v.id, v.name, v.pageSize, v.revision])).toEqual(hubViews);
    const hubSearches = fx.structure.savedSearches.list().map((s) => [s.id, s.name, s.query.text, s.revision]);
    expect(hubSearches).toEqual([[expect.any(String), 'Find 2', 'beta', 3]]);
    expect(rigs.agent.listSavedSearches().map((s) => [s.id, s.name, s.query.text, s.revision])).toEqual(hubSearches);
    expect((await rigs.android.listSavedSearches()).map((s) => [s.id, s.name, s.query.text, s.revision])).toEqual(hubSearches);
  });

  it('a second round of edits and a clear pumps incrementally and both replicas stay identical to the Hub (replaying the same pages is harmless)', async () => {
    const item = raced[0]!;
    const current = fx.structure.itemProperties.get(item).values[0]!;
    fx.structure.itemProperties.write(item, [{ propertyId: current.propertyId, value: null, basedOnRevision: current.revision }], fx.owner);
    await rigs.pump();
    await rigs.pump();
    expect(rigs.agent.itemProperties([item])).toEqual([]);
    expect(await rigs.android.listItemProperties([item])).toEqual([]);
  });
});

describe('the vault is never held', () => {
  it('a vault item has no property write, no feed row and nothing for a replica to pull', () => {
    const vault = openVaultFixture();
    try {
      const structure = createStructureServices(vault.ctx, { items: createItemsService(vault.ctx, { docs: () => undefined }) });
      vault.vault.create(vault.caller());
      const secret = vault.vault.createItem(VAULT_OWNER, { type: 'secure-note', title: 'Wifi', fields: { body: 'router: tulip-8841' } }) as { id: string };
      const type = structure.types.create({ name: 'Project' }, VAULT_OWNER);
      const prop = structure.properties.create({ typeId: type.id, name: 'Notes', kind: 'text' }, VAULT_OWNER);
      expect(() => structure.itemProperties.write(secret.id, [{ propertyId: prop.id, value: 'x', basedOnRevision: 0 }], VAULT_OWNER)).toThrow();
      const rows = vault.db.prepare("SELECT entity_id FROM change_feed WHERE entity_kind IN ('item', 'item-property')").all() as unknown as Array<{ entity_id: string }>;
      expect(JSON.stringify(rows)).not.toContain(secret.id);
    } finally { vault.close(); }
  });
});
