import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereActor } from '../context.js';
import { createItemsService } from '../items-service.js';
import { createStructureServices } from './index.js';
import { OWNER as VAULT_OWNER, openVaultFixture } from '../vault/vault-fixture.js';
import { DEVICE_A, DEVICE_B, fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: 'green' }, { id: 'wip', name: 'In progress', color: null }] };

function project() {
  const type = fx.type('Project');
  return {
    type,
    status: fx.property(type.id, 'Status', 'select', OPTIONS),
    labels: fx.property(type.id, 'Labels', 'multi-select', OPTIONS),
    notes: fx.property(type.id, 'Notes', 'text'),
    estimate: fx.property(type.id, 'Estimate', 'number'),
    done: fx.property(type.id, 'Done', 'checkbox'),
    due: fx.property(type.id, 'Due', 'date'),
    site: fx.property(type.id, 'Site', 'url'),
    related: fx.property(type.id, 'Related', 'relation'),
  };
}

const values = (itemId: string): Array<[string, unknown]> => fx.structure.itemProperties.get(itemId).values.map((v) => [v.propertyId, v.value]);

describe('item property writes', () => {
  it('stores each kind by property id, validates on this write path, and moves the item revision like a metadata edit', () => {
    fx = openStructureFixture();
    const p = project();
    const item = fx.typed(p.type.id);
    const other = fx.note('Other');
    const before = fx.items.get(item.id)!;
    fx.advance();
    const response = fx.structure.itemProperties.write(item.id, [
      { propertyId: p.status.id, value: 'done', basedOnRevision: 0 },
      { propertyId: p.labels.id, value: ['wip', 'todo', 'wip'], basedOnRevision: 0 },
      { propertyId: p.notes.id, value: 'hello', basedOnRevision: 0 },
      { propertyId: p.estimate.id, value: -0, basedOnRevision: 0 },
      { propertyId: p.done.id, value: true, basedOnRevision: 0 },
      { propertyId: p.due.id, value: '2026-12-24', basedOnRevision: 0 },
      { propertyId: p.site.id, value: ' https://example.com/a ', basedOnRevision: 0 },
      { propertyId: p.related.id, value: [other.id], basedOnRevision: 0 },
    ], fx.owner);
    expect(response.results.map((r) => [r.status, r.revision, r.conflict])).toEqual(Array(8).fill(['applied', 1, null]));
    expect(response.results[1]!.value).toEqual(['wip', 'todo']);
    expect(response.results[3]!.value).toBe(0);
    expect(response.results[6]!.value).toBe('https://example.com/a');
    expect(response.linksChanged).toBe(1);
    expect(values(item.id)).toHaveLength(8);

    const after = fx.items.get(item.id)!;
    expect(after.revision).toBe(before.revision + 1);
    expect(after.updatedAt > before.updatedAt).toBe(true);
    const feed = fx.feed();
    expect(feed.filter((f) => f.entity_kind === 'item-property').map((f) => f.entity_id).sort()).toEqual([p.status, p.labels, p.notes, p.estimate, p.done, p.due, p.site, p.related].map((d) => `${item.id}:${d.id}`).sort());
    expect(feed.filter((f) => f.entity_kind === 'item' && f.entity_id === item.id && f.revision === after.revision)).toHaveLength(1);

    const audit = fx.outbox().filter((row) => row.event === 'savesphere.item-updated').pop()!;
    expect(JSON.parse(audit.payload_json)).toEqual({ itemId: item.id, revision: after.revision, changed: 8, properties: 8, linksChanged: 1 });
    expect(JSON.stringify(fx.outbox())).not.toContain('hello');
    expect(JSON.stringify(fx.outbox())).not.toContain('example.com');
  });

  it('refuses a bad value with invalid-value and writes NOTHING of the request; a property is named once; unknown and computed properties are refused', () => {
    fx = openStructureFixture();
    const p = project();
    const item = fx.typed(p.type.id);
    const feedBefore = fx.feed().length;
    const bad = fail(() => fx.structure.itemProperties.write(item.id, [
      { propertyId: p.notes.id, value: 'fine', basedOnRevision: 0 },
      { propertyId: p.estimate.id, value: 'not a number', basedOnRevision: 0 },
    ], fx.owner));
    expect(bad.code).toBe('invalid-value');
    expect(bad.message).toContain('"Estimate"');
    expect(values(item.id)).toEqual([]);
    expect(fx.feed()).toHaveLength(feedBefore);
    for (const [property, value] of [[p.status, 'nope'], [p.labels, ['todo', 'nope']], [p.due, '2026-13-40'], [p.site, 'javascript:alert(1)'], [p.done, 'yes'], [p.notes, 'x'.repeat(10_001)], [p.estimate, Number.POSITIVE_INFINITY]] as const) {
      expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: property.id, value, basedOnRevision: 0 }], fx.owner)).code).toBe('invalid-value');
    }
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: p.notes.id, value: 'a', basedOnRevision: 0 }, { propertyId: p.notes.id, value: 'b', basedOnRevision: 0 }], fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: p.notes.id, value: 'a', basedOnRevision: 5 }], fx.owner)).code).toBe('invalid');
    const otherType = fx.type('Other');
    const foreign = fx.property(otherType.id, 'Foreign', 'text');
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: foreign.id, value: 'a', basedOnRevision: 0 }], fx.owner)).code).toBe('unknown-property');
    const formula = fx.property(p.type.id, 'Twice', 'formula', { source: `prop("${p.estimate.id}") * 2` });
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: formula.id, value: 1, basedOnRevision: 0 }], fx.owner)).code).toBe('computed-property');
    expect(fail(() => fx.structure.itemProperties.write(item.id, [], fx.owner)).code).toBe('invalid');
  });

  it('clears with null (a delete feed row and tombstone), continues the revision when set again, and writes nothing for a no-op', () => {
    fx = openStructureFixture();
    const p = project();
    const item = fx.typed(p.type.id);
    const write = (value: unknown, basedOnRevision: number) => fx.structure.itemProperties.write(item.id, [{ propertyId: p.notes.id, value, basedOnRevision }], fx.owner).results[0]!;
    expect(write('one', 0)).toMatchObject({ status: 'applied', revision: 1 });
    const revision = fx.items.get(item.id)!.revision;
    expect(write('one', 1)).toMatchObject({ status: 'unchanged', revision: 1 });
    expect(fx.items.get(item.id)!.revision).toBe(revision);
    expect(write(null, 1)).toMatchObject({ status: 'cleared', value: null, revision: 0, updatedAt: null });
    expect(values(item.id)).toEqual([]);
    expect(fx.db.prepare("SELECT revision FROM tombstones WHERE entity_kind = 'item-property'").all()).toEqual([{ revision: 2 }]);
    expect(write(null, 2)).toMatchObject({ status: 'unchanged' });
    expect(write('two', 2)).toMatchObject({ status: 'applied', revision: 3 });
    expect(fx.db.prepare("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'item-property'").get()).toEqual({ n: 0 });
    expect(fx.feed().filter((f) => f.entity_kind === 'item-property').map((f) => [f.op, f.revision])).toEqual([['upsert', 1], ['delete', 2], ['upsert', 3]]);
  });

  it('merges a stale write: multi-select as an add-wins set, text on the Hub, a scalar last-writer-wins with the lost value named', () => {
    fx = openStructureFixture();
    const p = project();
    const item = fx.typed(p.type.id);
    const w = (propertyId: string, value: unknown, basedOnRevision: number, extra: { base?: unknown; at?: string } = {}, actor: SaveSphereActor = fx.owner) =>
      fx.structure.itemProperties.write(item.id, [{ propertyId, value, basedOnRevision, ...extra }], actor).results[0]!;

    w(p.labels.id, ['todo'], 0);
    expect(w(p.labels.id, ['todo', 'done'], 1)).toMatchObject({ status: 'applied', revision: 2 });
    // A device that saw revision 1 (['todo']) added 'wip' meanwhile: the union survives.
    expect(w(p.labels.id, ['todo', 'wip'], 1, { base: ['todo'] }, DEVICE_A)).toMatchObject({ status: 'merged', value: ['todo', 'done', 'wip'], conflict: null, revision: 3 });
    // A removal the other side did not make survives against its unrelated addition.
    expect(w(p.labels.id, ['wip'], 2, { base: ['todo', 'done'] }, DEVICE_B)).toMatchObject({ status: 'merged' });
    expect(values(item.id).find(([id]) => id === p.labels.id)![1]).toEqual(['wip']);

    w(p.notes.id, 'alpha\nbeta\ngamma', 0);
    w(p.notes.id, 'ALPHA\nbeta\ngamma', 1);
    const merged = w(p.notes.id, 'alpha\nbeta\nGAMMA', 1, { base: 'alpha\nbeta\ngamma' }, DEVICE_A);
    expect(merged).toMatchObject({ status: 'merged', conflict: null });
    expect(merged.value).toBe('ALPHA\nbeta\nGAMMA');

    fx.advance(10_000);
    w(p.estimate.id, 1, 0);
    w(p.estimate.id, 2, 1, { at: '2026-10-31T00:00:05.000Z' });
    const lww = w(p.estimate.id, 3, 1, { base: 1, at: '2026-10-31T00:00:01.000Z' }, DEVICE_A);
    expect(lww).toMatchObject({ status: 'unchanged', value: 2, conflict: { reason: 'concurrent-edit', lost: 3 } });
    fx.advance(10_000);
    const later = w(p.estimate.id, 9, 1, { base: 1, at: new Date(fx.now() - 1).toISOString() }, DEVICE_B);
    expect(later).toMatchObject({ status: 'merged', value: 9, conflict: { reason: 'concurrent-edit', lost: 2 } });
  });

  it('keeps `property` links for a relation value (added and removed with it), validates the target, and a purged target keeps the value as a tombstone chip', () => {
    fx = openStructureFixture();
    const p = project();
    const item = fx.typed(p.type.id);
    const a = fx.note('A');
    const b = fx.note('B');
    const links = () => fx.db.prepare("SELECT to_item_id, target_text, source FROM links WHERE from_item_id = ? AND kind = 'property' ORDER BY to_item_id").all(item.id) as unknown as Array<{ to_item_id: string; target_text: string; source: string }>;
    expect(fx.structure.itemProperties.write(item.id, [{ propertyId: p.related.id, value: [a.id, b.id], basedOnRevision: 0 }], fx.owner).linksChanged).toBe(2);
    expect(links().map((l) => [l.to_item_id, l.target_text, l.source]).sort()).toEqual([[a.id, p.related.id, 'manual'], [b.id, p.related.id, 'manual']].sort());
    expect(fx.links.backlinks(a.id).links[0]).toMatchObject({ kind: 'property', fromItemId: item.id });
    expect(fx.structure.itemProperties.write(item.id, [{ propertyId: p.related.id, value: [b.id], basedOnRevision: 1 }], fx.owner).linksChanged).toBe(1);
    expect(links().map((l) => l.to_item_id)).toEqual([b.id]);
    // A property link cannot be edited as an owner link.
    const link = fx.links.listFrom(item.id).find((l) => l.kind === 'property')!;
    expect(fail(() => fx.links.remove(link.id)).code).toBe('invalid');
    // The target is checked: unknown, self.
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: p.related.id, value: ['0198f8a0-0000-7000-8000-000000000000'], basedOnRevision: 2 }], fx.owner)).code).toBe('invalid-value');
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: p.related.id, value: [item.id], basedOnRevision: 2 }], fx.owner)).code).toBe('invalid-value');
    // A purged target (the cascade the purge relies on): its link goes, the value keeps the id.
    fx.db.prepare('DELETE FROM items WHERE id = ?').run(b.id);
    expect(links()).toEqual([]);
    expect(values(item.id).find(([id]) => id === p.related.id)![1]).toEqual([b.id]);
    // Clearing the relation removes the links; they never count toward the per-item link limit.
    fx.structure.itemProperties.write(item.id, [{ propertyId: p.related.id, value: [a.id], basedOnRevision: 2 }], fx.owner);
    expect(fx.structure.itemProperties.write(item.id, [{ propertyId: p.related.id, value: null, basedOnRevision: 3 }], fx.owner).linksChanged).toBe(1);
    expect(links()).toEqual([]);
  });

  it('enforces a relation target type', () => {
    fx = openStructureFixture();
    const task = fx.type('Work');
    const owner = fx.type('Owner');
    const tasks = fx.property(owner.id, 'Tasks', 'relation', { targetTypeId: task.id });
    const holder = fx.typed(owner.id);
    const t = fx.typed(task.id);
    const stray = fx.note('stray');
    expect(fx.structure.itemProperties.write(holder.id, [{ propertyId: tasks.id, value: [t.id], basedOnRevision: 0 }], fx.owner).results[0]!.status).toBe('applied');
    expect(fail(() => fx.structure.itemProperties.write(holder.id, [{ propertyId: tasks.id, value: [stray.id], basedOnRevision: 1 }], fx.owner)).code).toBe('invalid-value');
  });

  it('answers a vault item (and any unknown item) with not-found, and a vault item is never indexed', () => {
    const vault = openVaultFixture();
    try {
      const structure = createStructureServices(vault.ctx, { items: createItemsService(vault.ctx, { docs: () => undefined }) });
      const created = vault.vault.create(vault.caller());
      expect(created.status.state).toBe('unlocked');
      const secret = vault.vault.createItem(VAULT_OWNER, { type: 'secure-note', title: 'Wifi', fields: { body: 'router: tulip-8841' } });
      const type = structure.types.create({ name: 'Project' }, VAULT_OWNER);
      const prop = structure.properties.create({ typeId: type.id, name: 'Notes', kind: 'text' }, VAULT_OWNER);
      const id = (secret as { id: string }).id;
      expect(fail(() => structure.itemProperties.write(id, [{ propertyId: prop.id, value: 'x', basedOnRevision: 0 }], VAULT_OWNER)).code).toBe('not-found');
      expect(fail(() => structure.itemProperties.get(id)).code).toBe('not-found');
      expect(fail(() => structure.itemProperties.write('0198f8a0-0000-7000-8000-000000000000', [{ propertyId: prop.id, value: 'x', basedOnRevision: 0 }], VAULT_OWNER)).code).toBe('not-found');
      expect(vault.db.prepare("SELECT COUNT(*) AS n FROM doc_blocks WHERE kind = 'property'").get()).toEqual({ n: 0 });
    } finally {
      vault.close();
    }
    fx = openStructureFixture();
  });
});

describe('property values in search', () => {
  it('indexes "Name: value" passages of kind property: "status: done" finds the item, a change rewrites them, a clear removes them, a trashed item stays out of the default results', () => {
    fx = openStructureFixture();
    const p = project();
    const a = fx.typed(p.type.id, 'Alpha');
    const b = fx.typed(p.type.id, 'Beta');
    fx.structure.itemProperties.write(a.id, [{ propertyId: p.status.id, value: 'done', basedOnRevision: 0 }, { propertyId: p.notes.id, value: 'the zebra crossing', basedOnRevision: 0 }, { propertyId: p.done.id, value: false, basedOnRevision: 0 }], fx.owner);
    fx.structure.itemProperties.write(b.id, [{ propertyId: p.status.id, value: 'todo', basedOnRevision: 0 }], fx.owner);
    const hits = (q: string) => fx.search.search({ q }).results.map((r) => r.item.id);
    expect(hits('status: done')).toEqual([a.id]);
    expect(hits('Done')).toEqual([a.id]);
    expect(hits('zebra')).toEqual([a.id]);
    expect(hits('status')).toHaveLength(2);
    const result = fx.search.search({ q: 'zebra' }).results[0]!;
    expect(result.snippet).toMatchObject({ kind: 'property', blockId: p.notes.id });
    expect(result.snippet!.text).toContain('Notes: the');
    // An unchecked box says nothing; a checked one says yes.
    expect(hits('yes')).toEqual([]);
    fx.structure.itemProperties.write(a.id, [{ propertyId: p.done.id, value: true, basedOnRevision: 1 }], fx.owner);
    expect(hits('Done: yes')).toEqual([a.id]);
    // A change rewrites, a clear removes.
    fx.structure.itemProperties.write(a.id, [{ propertyId: p.status.id, value: 'wip', basedOnRevision: 1 }], fx.owner);
    expect(hits('status: done')).toEqual([]);
    expect(hits('in progress')).toEqual([a.id]);
    fx.structure.itemProperties.write(a.id, [{ propertyId: p.notes.id, value: null, basedOnRevision: 1 }], fx.owner);
    expect(hits('zebra')).toEqual([]);
    // Renaming the definition rewrites the lines.
    fx.structure.properties.update(p.status.id, { name: 'Phase' }, fx.owner);
    expect(hits('phase: in progress')).toEqual([a.id]);
    // The property passages live in their own range and survive a document pass of the same item.
    expect(fx.db.prepare("SELECT MIN(ordinal) AS o FROM doc_blocks WHERE item_id = ? AND kind = 'property'").get(a.id)).toEqual({ o: 3_000_000_000 });
    fx.items.trash(a.id, fx.owner);
    expect(hits('phase')).toEqual([b.id]);
  });
});

describe('source_meta promotion', () => {
  it('copies the keys that match a property on demand, shows the rest read-only, never deletes source_meta, and is idempotent', () => {
    fx = openStructureFixture();
    const type = fx.type('Project');
    const item = fx.typed(type.id, 'From front matter');
    fx.db.prepare('UPDATE items SET source_meta = ? WHERE id = ?').run(JSON.stringify({ Status: 'Done', estimate: '4.5', source: 'import', tags: ['a'] }), item.id);
    // Before the properties exist nothing matches: the whole block is read-only.
    expect(fx.structure.itemProperties.get(item.id)).toMatchObject({ values: [], sourceMeta: { entries: { Status: 'Done', estimate: '4.5', source: 'import', tags: ['a'] }, promotedKeys: [] } });
    const status = fx.property(type.id, 'status', 'select', OPTIONS);
    const estimate = fx.property(type.id, 'Estimate', 'number');
    const view = fx.structure.itemProperties.get(item.id);
    expect(view.values.map((v) => [v.propertyId, v.value])).toEqual([[status.id, 'done'], [estimate.id, 4.5]]);
    expect(view.sourceMeta).toEqual({ entries: { source: 'import', tags: ['a'] }, promotedKeys: ['Status', 'estimate'] });
    expect(JSON.parse((fx.db.prepare('SELECT source_meta FROM items WHERE id = ?').get(item.id) as { source_meta: string }).source_meta)).toEqual({ Status: 'Done', estimate: '4.5', source: 'import', tags: ['a'] });
    const revision = fx.items.get(item.id)!.revision;
    expect(fx.structure.itemProperties.get(item.id).values).toHaveLength(2);
    expect(fx.items.get(item.id)!.revision).toBe(revision);
    // The owner's edit and clear are respected: no overwrite, no re-promotion.
    fx.structure.itemProperties.write(item.id, [{ propertyId: status.id, value: 'wip', basedOnRevision: 1 }, { propertyId: estimate.id, value: null, basedOnRevision: 1 }], fx.owner);
    const after = fx.structure.itemProperties.get(item.id);
    expect(after.values.map((v) => [v.propertyId, v.value])).toEqual([[status.id, 'wip']]);
    expect(after.sourceMeta!.entries).toMatchObject({ Status: 'Done', estimate: '4.5' });
  });

  it('promotes a whole type in steps (the queue job), skips trashed items and a value that does not fit, and the job kind is registered', async () => {
    fx = openStructureFixture();
    const type = fx.type('Project');
    const ids = [fx.typed(type.id, 'A'), fx.typed(type.id, 'B'), fx.typed(type.id, 'C')].map((item, n) => {
      fx.db.prepare('UPDATE items SET source_meta = ? WHERE id = ?').run(JSON.stringify({ Estimate: n === 2 ? 'lots' : String(n + 1) }), item.id);
      return item.id;
    });
    fx.items.trash(ids[1]!, fx.owner);
    const estimate = fx.property(type.id, 'Estimate', 'number');
    const { runPromoteSourceMeta, PROMOTE_SOURCE_META_KIND } = await import('./promotion-job.js');
    const result = runPromoteSourceMeta(fx.structure.itemProperties, type.id);
    expect(result).toEqual({ scanned: 2, promoted: 1 });
    expect(fx.db.prepare('SELECT item_id, value_number FROM item_properties WHERE property_id = ?').all(estimate.id)).toEqual([{ item_id: ids[0], value_number: 1 }]);
    expect(runPromoteSourceMeta(fx.structure.itemProperties, type.id)).toEqual({ scanned: 2, promoted: 0 });
    const step = fx.structure.itemProperties.promoteType(type.id, { limit: 1 });
    expect(step).toMatchObject({ scanned: 1 });
    expect(step.next).toBe(ids[0]);
    const { JOB_KINDS } = await import('../../queue/job-kinds.js');
    expect(JOB_KINDS).toContain(PROMOTE_SOURCE_META_KIND);
  });

  it('queues the promotion for a type when a property is created or renamed, through the bound queue', () => {
    fx = openStructureFixture();
    const queued: string[] = [];
    fx.structure.bindPromotion((typeId) => { queued.push(typeId); });
    const type = fx.type('Project');
    const prop = fx.property(type.id, 'Status', 'text');
    fx.structure.properties.update(prop.id, { name: 'Phase' }, fx.owner);
    fx.structure.properties.update(prop.id, { config: {} }, fx.owner);
    expect(queued).toEqual([type.id, type.id]);
  });
});
