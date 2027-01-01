import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import {
  SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesWriteResponse, SaveSphereItemTypeEntry, SaveSpherePropertyDef, SaveSphereTypeDetailResponse, SaveSphereTypesResponse,
} from '@dude-devtools/contracts/hub';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The SaveSphere structure routes (32-SS5, Milestone 1007, PD-243, PD-244) against the real Hub over a real savesphere.db: credentials, validation with the typed reasons and statuses, the limits, the property
 * values and the audit trail. The service rules are specced in `savesphere/structure/`; the two-step previews are in `savesphere-structure.confirmation-boundary.spec.ts`.
 */
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub(); });
afterAll(async () => { await t.close(); });

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };
const GHOST = '0198f8a0-0000-7000-8000-000000000000';
const newType = (name: string, extra: Record<string, unknown> = {}): Promise<any> => t.ok('POST', `${B}/types`, { name, ...extra }, 201);
const newProperty = (typeId: string, name: string, kind: string, config?: unknown): Promise<any> => t.ok('POST', `${B}/properties`, { typeId, name, kind, ...(config === undefined ? {} : { config }) }, 201);
const newNote = async (typeId?: string): Promise<any> => {
  const item = await t.ok('POST', `${B}/items`, { type: 'note', title: 'N' }, 201);
  if (typeId !== undefined) t.sdb.db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(typeId, item.id);
  return item;
};

describe('POST /items with the built-in kinds and a type (Milestone 1009)', () => {
  it('creates a task, a journal, a flashcard, a person and an event through the route; a built-in type id of the same kind is accepted', async () => {
    for (const kind of ['task', 'journal', 'flashcard', 'person', 'event']) {
      const item = await t.ok('POST', `${B}/items`, { type: kind, title: kind }, 201);
      expect(item).toMatchObject({ type: kind, title: kind });
      expect(item.typeId).toBeUndefined();
      // A note-like item has its (empty) body document from the start, like a note.
      expect(t.rows(`SELECT COUNT(*) AS n FROM doc_state WHERE doc_id LIKE '%${item.id}%'`)[0].n).toBe(1);
    }
    const typed = await t.ok('POST', `${B}/items`, { type: 'task', title: 'Typed', typeId: 'builtin:task' }, 201);
    expect(typed.type).toBe('task');
    const set = await t.ok('PUT', `${B}/items/${typed.id}/properties/builtin:task:status`, { value: 'doing', basedOnRevision: 0 });
    expect(JSON.stringify(set)).toContain('doing');
    const read = await t.ok('GET', `${B}/items/${typed.id}/properties`);
    expect(JSON.stringify(read)).toContain('builtin:task:status');
  });

  it('puts a note in an owner type and its default notebook; refuses a missing type (404 not-found) and a base-kind mismatch (409 type-immutable) with nothing written', async () => {
    const book = await t.ok('POST', `${B}/collections`, { name: 'Projects' }, 201);
    const type = await newType('Created-in', { defaultNotebookId: book.id });
    const item = await t.ok('POST', `${B}/items`, { type: 'note', title: 'In type', typeId: type.id }, 201);
    expect(item).toMatchObject({ type: 'note', typeId: type.id, collectionIds: [book.id] });
    const before = t.rows('SELECT COUNT(*) AS n FROM items');
    const ghost = await t.call('POST', `${B}/items`, { type: 'note', typeId: GHOST });
    expect([ghost.status, reasonOf(ghost)]).toEqual([404, 'not-found']);
    const wrongKind = await t.call('POST', `${B}/items`, { type: 'task', typeId: type.id });
    expect([wrongKind.status, reasonOf(wrongKind)]).toEqual([409, 'type-immutable']);
    const wrongBuiltin = await t.call('POST', `${B}/items`, { type: 'note', typeId: 'builtin:event' });
    expect([wrongBuiltin.status, reasonOf(wrongBuiltin)]).toEqual([409, 'type-immutable']);
    const badKind = await t.call('POST', `${B}/items`, { type: 'bookmark' });
    expect(badKind.status).toBe(400);
    expect(t.rows('SELECT COUNT(*) AS n FROM items')).toEqual(before);
  });
});

describe('credentials', () => {
  it('refuses an anonymous caller (401), a cookie without CSRF (403) and a device token (403) on every one of the 19 routes; accepts the owner bearer', async () => {
    const type = await newType('Guarded');
    const prop = await newProperty(type.id, 'Note', 'text');
    const item = await newNote(type.id);
    const probes: Array<[string, string, unknown?]> = [
      ['GET', `${B}/types`], ['GET', `${B}/types/${type.id}`], ['POST', `${B}/types`, { name: 'x' }], ['PATCH', `${B}/types/${type.id}`, { name: 'y' }], ['DELETE', `${B}/types/${type.id}`],
      ['POST', `${B}/types/reorder`, { orderedIds: [] }], ['POST', `${B}/types/${type.id}/move-items/preview`, { toTypeId: type.id }],
      ['POST', `${B}/types/${type.id}/move-items`, { toTypeId: type.id, confirmToken: 'c' }],
      ['GET', `${B}/properties?typeId=${type.id}`], ['POST', `${B}/properties`, { typeId: type.id, name: 'x', kind: 'text' }], ['PATCH', `${B}/properties/${prop.id}`, { name: 'z' }],
      ['DELETE', `${B}/properties/${prop.id}`], ['POST', `${B}/properties/reorder`, { typeId: type.id, orderedIds: [] }],
      ['POST', `${B}/properties/${prop.id}/kind-change/preview`, { kind: 'number' }], ['POST', `${B}/properties/${prop.id}/bulk-set/preview`, { value: 'x', itemIds: ['i'] }], ['POST', `${B}/properties/${prop.id}/kind-change`, { kind: 'number', confirmToken: 'c' }],
      ['GET', `${B}/items/${item.id}/properties`], ['PATCH', `${B}/items/${item.id}/properties`, { changes: [{ propertyId: prop.id, value: 'x', basedOnRevision: 0 }] }],
      ['PUT', `${B}/items/${item.id}/properties/${encodeURIComponent(prop.id)}`, { value: 'x', basedOnRevision: 0 }],
    ];
    expect(probes).toHaveLength(19);
    const before = t.rows('SELECT COUNT(*) AS n FROM change_feed');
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
    expect(t.rows('SELECT COUNT(*) AS n FROM change_feed')).toEqual(before);
    expect((await t.h.call('GET', `${B}/types`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
    expect((await t.h.call('PATCH', `${B}/items/${item.id}/properties`, { bearer: t.bearer, noOrigin: true, body: { changes: [{ propertyId: prop.id, value: 'by bearer', basedOnRevision: 0 }] } })).status).toBe(200);
  });
});

describe('types', () => {
  it('lists, creates, reads, edits, reorders and soft-deletes, with the contract shapes', async () => {
    const list = await t.ok('GET', `${B}/types`);
    expect(Value.Check(SaveSphereTypesResponse, list)).toBe(true);
    expect(list.types.slice(0, 2).map((x: any) => x.id)).toEqual(['builtin:note', 'builtin:file']);
    const project = await newType('Roadmap Item', { icon: 'flag', bodyTemplate: '## Goal' });
    expect(Value.Check(SaveSphereItemTypeEntry, project)).toBe(true);
    expect(project).toMatchObject({ name: 'Roadmap Item', baseKind: 'note', builtin: false, itemCount: 0, propertyCount: 0, revision: 1 });
    await newProperty(project.id, 'Status', 'select', OPTIONS);
    const detail = await t.ok('GET', `${B}/types/${project.id}`);
    expect(Value.Check(SaveSphereTypeDetailResponse, detail)).toBe(true);
    expect(detail.type.propertyCount).toBe(1);
    expect(detail.properties).toHaveLength(1);
    expect((await t.ok('GET', `${B}/types/builtin:task`)).type).toMatchObject({ id: 'builtin:task', builtin: true });
    expect((await t.ok('GET', `${B}/types/${encodeURIComponent('builtin:task')}`)).type.id).toBe('builtin:task');
    const edited = await t.ok('PATCH', `${B}/types/${project.id}`, { name: 'Roadmap', basedOnRevision: 1 });
    expect(edited).toMatchObject({ name: 'Roadmap', revision: 2 });
    const reordered = await t.ok('POST', `${B}/types/reorder`, { orderedIds: [project.id] });
    expect(reordered.types[0].id).toBe(project.id);
    const gone = await t.ok('DELETE', `${B}/types/${project.id}`);
    expect(gone.deletedAt).not.toBeNull();
    expect((await t.ok('GET', `${B}/types`)).types.map((x: any) => x.id)).not.toContain(project.id);
    expect((await t.ok('GET', `${B}/types?includeDeleted=true`)).types.map((x: any) => x.id)).toContain(project.id);
  });

  it('answers the typed reasons: name-taken, builtin-protected, type-immutable, type-has-items, not-found, invalid, limit-exceeded', async () => {
    const a = await newType('Alpha Type');
    const dup = await t.call('POST', `${B}/types`, { name: 'alpha type' });
    expect([dup.status, reasonOf(dup)]).toEqual([409, 'name-taken']);
    expect(dup.json.error.code).toBe('conflict');
    const builtinName = await t.call('POST', `${B}/types`, { name: 'TASK' });
    expect([builtinName.status, reasonOf(builtinName)]).toEqual([409, 'name-taken']);
    const del = await t.call('DELETE', `${B}/types/builtin:task`);
    expect([del.status, reasonOf(del)]).toEqual([409, 'builtin-protected']);
    const rebase = await t.call('PATCH', `${B}/types/builtin:task`, { baseKind: 'note' });
    expect([rebase.status, reasonOf(rebase)]).toEqual([409, 'builtin-protected']);
    const rebaseOwner = await t.call('PATCH', `${B}/types/${a.id}`, { baseKind: 'task' });
    expect([rebaseOwner.status, reasonOf(rebaseOwner)]).toEqual([409, 'type-immutable']);
    await newNote(a.id);
    const used = await t.call('DELETE', `${B}/types/${a.id}`);
    expect([used.status, reasonOf(used)]).toEqual([409, 'type-has-items']);
    expect(used.json.error.message).toContain('1 item');
    expect(t.rows(`SELECT COUNT(*) AS n FROM items WHERE type_id = '${a.id}'`)).toEqual([{ n: 1 }]);
    const missing = await t.call('GET', `${B}/types/${GHOST}`);
    expect([missing.status, reasonOf(missing)]).toEqual([404, 'not-found']);
    expect((await t.call('PATCH', `${B}/types/${a.id}`, {})).status).toBe(400);
    expect((await t.call('POST', `${B}/types`, { name: '   ' })).status).toBe(400);
    expect((await t.call('POST', `${B}/types`, { name: 'x', unknown: 1 })).status).toBe(400);
    expect((await t.call('GET', `${B}/types/bad%20id`)).status).toBe(400);
    const reorder = await t.call('POST', `${B}/types/reorder`, { orderedIds: [a.id, a.id] });
    expect([reorder.status, reasonOf(reorder)]).toEqual([400, 'invalid']);
  });
});

describe('property definitions', () => {
  it('defines, lists, renames, reorders and soft-deletes; every kind is accepted', async () => {
    const type = await newType('Props');
    const status = await newProperty(type.id, 'Status', 'select', OPTIONS);
    expect(Value.Check(SaveSpherePropertyDef, status)).toBe(true);
    for (const [kind, config] of [['text'], ['number'], ['checkbox'], ['date', { includeTime: true, timeZone: 'utc' }], ['multi-select', OPTIONS], ['url'], ['relation', { targetTypeId: null }]] as Array<[string, unknown?]>) {
      expect((await newProperty(type.id, `K ${kind}`, kind, config)).kind).toBe(kind);
    }
    const listed = await t.ok('GET', `${B}/properties?typeId=${type.id}`);
    expect(listed.properties).toHaveLength(8);
    expect(listed.properties[0].id).toBe(status.id);
    expect(await t.ok('PATCH', `${B}/properties/${status.id}`, { name: 'Phase', basedOnRevision: 1 })).toMatchObject({ name: 'Phase', revision: 2 });
    const order = await t.ok('POST', `${B}/properties/reorder`, { typeId: type.id, orderedIds: listed.properties.slice(1).map((p: any) => p.id).reverse() });
    expect(order.properties[0].name).toBe('K relation');
    const deleted = await t.ok('DELETE', `${B}/properties/${status.id}`);
    expect(deleted.property.deletedAt).not.toBeNull();
    expect(deleted.brokenDependents).toEqual([]);
    expect((await t.ok('GET', `${B}/properties?typeId=${type.id}`)).properties).toHaveLength(7);
    expect((await t.ok('GET', `${B}/properties?typeId=${type.id}&includeDeleted=true`)).properties).toHaveLength(8);
  });

  it('answers the typed reasons: invalid-config, invalid-formula, cycle, kind-change-requires-preview, builtin-protected, name-taken, limit-exceeded, not-found', async () => {
    const type = await newType('Reasons');
    const estimate = await newProperty(type.id, 'Estimate', 'number');
    const bad = async (body: Record<string, unknown>) => t.call('POST', `${B}/properties`, { typeId: type.id, ...body });
    const config = await bad({ name: 'Sel', kind: 'select', config: { options: [{ id: 'a', name: 'A', color: null }, { id: 'a', name: 'B', color: null }] } });
    expect([config.status, reasonOf(config)]).toEqual([400, 'invalid-config']);
    const formula = await bad({ name: 'Bad', kind: 'formula', config: { source: 'prop("' + estimate.id + '") +' } });
    expect([formula.status, reasonOf(formula)]).toEqual([400, 'invalid-formula']);
    expect(formula.json.error.message).toMatch(/character \d+/);
    const twice = await newProperty(type.id, 'Twice', 'formula', { source: `prop("${estimate.id}") * 2` });
    const next = await newProperty(type.id, 'Next', 'formula', { source: `prop("${twice.id}") + 1` });
    const cycle = await t.call('PATCH', `${B}/properties/${twice.id}`, { config: { source: `prop("${next.id}") + 1` } });
    expect([cycle.status, reasonOf(cycle)]).toEqual([409, 'cycle']);
    const kind = await t.call('PATCH', `${B}/properties/${estimate.id}`, { kind: 'text' });
    expect([kind.status, reasonOf(kind)]).toEqual([409, 'kind-change-requires-preview']);
    const dup = await bad({ name: 'estimate', kind: 'text' });
    expect([dup.status, reasonOf(dup)]).toEqual([409, 'name-taken']);
    t.sdb.db.prepare('UPDATE property_defs SET builtin = 1 WHERE id = ?').run(estimate.id);
    const del = await t.call('DELETE', `${B}/properties/${estimate.id}`);
    expect([del.status, reasonOf(del)]).toEqual([409, 'builtin-protected']);
    const missing = await t.call('PATCH', `${B}/properties/${GHOST}`, { name: 'x' });
    expect([missing.status, reasonOf(missing)]).toEqual([404, 'not-found']);
    expect((await bad({ name: 'x', kind: 'nonsense' })).status).toBe(400);
    expect((await t.call('GET', `${B}/properties`)).status).toBe(400);
    expect((await t.call('GET', `${B}/properties?typeId=${GHOST}`)).status).toBe(404);
    const have = t.rows(`SELECT COUNT(*) AS n FROM property_defs WHERE type_id = '${type.id}' AND deleted_at IS NULL`)[0].n as number;
    for (let n = have; n < 64; n += 1) t.ss.notes.structure.properties.create({ typeId: type.id, name: `F${n}`, kind: 'text' }, { kind: 'owner', id: 'o' });
    const over = await bad({ name: 'one too many', kind: 'text' });
    expect([over.status, reasonOf(over)]).toEqual([409, 'limit-exceeded']);
  });
});

describe('item property values', () => {
  it('reads an item (values in definition order, the read-only source_meta block) and writes with PATCH and PUT, in the contract shapes', async () => {
    const type = await newType('Values');
    const status = await newProperty(type.id, 'Status', 'select', OPTIONS);
    const notes = await newProperty(type.id, 'Notes', 'text');
    const related = await newProperty(type.id, 'Related', 'relation');
    const item = await newNote(type.id);
    const other = await newNote();
    t.sdb.db.prepare('UPDATE items SET source_meta = ? WHERE id = ?').run(JSON.stringify({ status: 'done', origin: 'import' }), item.id);

    const first = await t.ok('GET', `${B}/items/${item.id}/properties`);
    expect(Value.Check(SaveSphereItemPropertiesResponse, first)).toBe(true);
    // The on-demand promotion copied the matching key; the rest is the read-only block.
    expect(first).toMatchObject({ itemId: item.id, typeId: type.id, values: [{ propertyId: status.id, value: 'done', revision: 1 }], sourceMeta: { entries: { origin: 'import' }, promotedKeys: ['status'] } });
    expect(JSON.parse(t.rows(`SELECT source_meta FROM items WHERE id = '${item.id}'`)[0].source_meta)).toEqual({ status: 'done', origin: 'import' });

    const patched = await t.ok('PATCH', `${B}/items/${item.id}/properties`, {
      changes: [{ propertyId: notes.id, value: 'hello', basedOnRevision: 0 }, { propertyId: related.id, value: [other.id], basedOnRevision: 0 }, { propertyId: status.id, value: 'todo', basedOnRevision: 1 }],
    });
    expect(Value.Check(SaveSphereItemPropertiesWriteResponse, patched)).toBe(true);
    expect(patched.results.map((r: any) => [r.propertyId === notes.id ? 'notes' : r.propertyId === status.id ? 'status' : 'related', r.status, r.revision])).toEqual([['notes', 'applied', 1], ['related', 'applied', 1], ['status', 'applied', 2]]);
    expect(patched.linksChanged).toBe(1);
    const put = await t.ok('PUT', `${B}/items/${item.id}/properties/${encodeURIComponent(notes.id)}`, { value: null, basedOnRevision: 1 });
    expect(put.results).toEqual([{ propertyId: notes.id, status: 'cleared', value: null, revision: 0, updatedAt: null, conflict: null }]);
    const merged = await t.ok('PUT', `${B}/items/${item.id}/properties/${status.id}`, { value: 'done', basedOnRevision: 1, base: 'done', at: '2020-01-01T00:00:00.000Z' });
    // The editor saw 'done' (revision 1) and sent 'done' back: it changed nothing, so the newer stored value wins without a conflict.
    expect(merged.results[0]).toMatchObject({ status: 'unchanged', value: 'todo', conflict: null });
    expect(t.rows(`SELECT COUNT(*) AS n FROM links WHERE from_item_id = '${item.id}' AND kind = 'property'`)).toEqual([{ n: 1 }]);
    // The value is searchable: "status: to do" finds the item with a property snippet.
    const found = await t.ok('GET', `${B}/search?q=${encodeURIComponent('status: to do')}`);
    expect(found.results.map((r: any) => r.item.id)).toEqual([item.id]);
    expect(found.results[0].snippet).toMatchObject({ kind: 'property', blockId: status.id });
  });

  it('answers invalid-value (400, the property named, nothing written), unknown-property, computed-property, not-found and a 400 for a bad body', async () => {
    const type = await newType('Refusals');
    const estimate = await newProperty(type.id, 'Estimate', 'number');
    const twice = await newProperty(type.id, 'Twice', 'formula', { source: `prop("${estimate.id}") * 2` });
    const other = await newType('Elsewhere');
    const foreign = await newProperty(other.id, 'Foreign', 'text');
    const item = await newNote(type.id);
    const path = `${B}/items/${item.id}/properties`;
    const feed = t.rows('SELECT COUNT(*) AS n FROM change_feed');
    const invalid = await t.call('PATCH', path, { changes: [{ propertyId: estimate.id, value: 'abc', basedOnRevision: 0 }] });
    expect([invalid.status, reasonOf(invalid)]).toEqual([400, 'invalid-value']);
    expect(invalid.json.error.message).toContain('"Estimate"');
    const computed = await t.call('PATCH', path, { changes: [{ propertyId: twice.id, value: 4, basedOnRevision: 0 }] });
    expect([computed.status, reasonOf(computed)]).toEqual([409, 'computed-property']);
    const unknown = await t.call('PATCH', path, { changes: [{ propertyId: foreign.id, value: 'x', basedOnRevision: 0 }] });
    expect([unknown.status, reasonOf(unknown)]).toEqual([409, 'unknown-property']);
    const ghostItem = await t.call('GET', `${B}/items/${GHOST}/properties`);
    expect([ghostItem.status, reasonOf(ghostItem)]).toEqual([404, 'not-found']);
    expect((await t.call('PATCH', `${B}/items/${GHOST}/properties`, { changes: [{ propertyId: estimate.id, value: 1, basedOnRevision: 0 }] })).status).toBe(404);
    expect((await t.call('PATCH', path, { changes: [] })).status).toBe(400);
    expect((await t.call('PATCH', path, { changes: [{ propertyId: estimate.id, value: { a: 1 }, basedOnRevision: 0 }] })).status).toBe(400);
    expect((await t.call('PATCH', path, { changes: [{ propertyId: estimate.id, value: 1 }] })).status).toBe(400);
    expect((await t.call('PATCH', path, { changes: [{ propertyId: estimate.id, value: 1, basedOnRevision: 3 }] })).status).toBe(400);
    expect(t.rows('SELECT COUNT(*) AS n FROM change_feed')).toEqual(feed);
    expect(t.rows(`SELECT COUNT(*) AS n FROM item_properties WHERE item_id = '${item.id}'`)).toEqual([{ n: 0 }]);
  });

  it('answers a vault item like any unknown item (the generic not-found) and never indexes it', async () => {
    const type = await newType('Vaulted');
    const text = await newProperty(type.id, 'Text', 'text');
    const vaultRow = t.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vault_items'");
    expect(vaultRow).toHaveLength(1);
    // A vault item has no `items` row: whatever id the vault used, the item routes never see it.
    const res = await t.call('PUT', `${B}/items/${GHOST}/properties/${text.id}`, { value: 'secret', basedOnRevision: 0 });
    expect([res.status, reasonOf(res)]).toEqual([404, 'not-found']);
    expect(t.rows("SELECT COUNT(*) AS n FROM item_properties WHERE value_text = 'secret'")).toEqual([{ n: 0 }]);
  });
});

describe('audit trail', () => {
  it('writes the closed structure events with ids, kinds and counts only: never a name, a value or a template', async () => {
    const type = await newType('Audited Secret Name', { bodyTemplate: 'secret template text' });
    const prop = await newProperty(type.id, 'Secret Property Name', 'text');
    const item = await newNote(type.id);
    await t.ok('PATCH', `${B}/items/${item.id}/properties`, { changes: [{ propertyId: prop.id, value: 'secret value text', basedOnRevision: 0 }] });
    await t.ok('PATCH', `${B}/types/${type.id}`, { icon: 'moon' });
    await t.ok('DELETE', `${B}/properties/${prop.id}`);
    const events = listAudit(t.h.hub.hub.db, { limit: 200 }).filter((row) => row.event.startsWith('savesphere.'));
    const names = new Set(events.map((row) => row.event));
    for (const event of ['savesphere.type-created', 'savesphere.type-updated', 'savesphere.property-defined', 'savesphere.property-changed', 'savesphere.item-updated']) expect(names.has(event as never), event).toBe(true);
    const dump = JSON.stringify(events);
    for (const secret of ['Audited Secret Name', 'Secret Property Name', 'secret value text', 'secret template text']) expect(dump).not.toContain(secret);
  });
});

describe('limits (last: it fills the owner types)', () => {
  it('refuses the 101st owner type with 409 limit-exceeded and keeps the others', async () => {
    const live = (): number => t.rows('SELECT COUNT(*) AS n FROM item_types WHERE builtin = 0 AND deleted_at IS NULL')[0].n as number;
    for (let n = live(); n < 100; n += 1) t.ss.notes.structure.types.create({ name: `Filler ${n}` }, { kind: 'owner', id: 'o' });
    expect(live()).toBe(100);
    const over = await t.call('POST', `${B}/types`, { name: 'one too many' });
    expect([over.status, reasonOf(over)]).toEqual([409, 'limit-exceeded']);
    expect(live()).toBe(100);
  });
});
