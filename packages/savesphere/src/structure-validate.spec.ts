import { describe, expect, it } from 'vitest';
import { OWNER_ITEM_TYPES_MAX, PROPERTIES_PER_TYPE_MAX } from './limits.js';
import {
  countLiveDefs, countOwnerTypes, isStoredPropertyDefKind, isStructureNameTaken, planItemTypeDelete, planPropertyDefDelete, planReorder, removedOptionIds, validateItemTypeCreate, validateItemTypeUpdate,
  validatePropertyDefCreate, validatePropertyDefUpdate,
} from './structure-validate.js';
import type { ItemTypeRowLike, PropertyDefRowLike } from './structure-validate.js';

const NOTEBOOK = '01890000-0000-7000-8000-0000000000aa';
const ownerType = (i: number, extra: Partial<ItemTypeRowLike> = {}): ItemTypeRowLike => ({ id: `01890000-0000-7000-8000-${String(i).padStart(12, '0')}`, name: `Type ${i}`, builtin: false, ...extra });
const builtinType: ItemTypeRowLike = { id: 'builtin:task', name: 'Task', builtin: true };
const prop = (i: number, extra: Partial<PropertyDefRowLike> = {}): PropertyDefRowLike => ({ id: `01890000-0000-7000-8000-${String(i).padStart(12, '0')}`, name: `Prop ${i}`, ...extra });

describe('name rules', () => {
  it('compares names case-insensitively over every letter, ignores deleted rows and conflict copies, and excludes self', () => {
    const rows = [{ id: 'a', name: 'Straße' }, { id: 'b', name: 'Gone', deletedAt: '2026-12-13T00:00:00.000Z' }, { id: 'c', name: 'Copy', conflictOf: 'a' }];
    expect(isStructureNameTaken('STRAßE', rows)).toBe(true);
    expect(isStructureNameTaken('ÉCOLE', [{ id: 'x', name: 'école' }])).toBe(true);
    expect(isStructureNameTaken('  straße ', rows)).toBe(true);
    expect(isStructureNameTaken('straße', rows, 'a')).toBe(false);
    expect(isStructureNameTaken('Gone', rows)).toBe(false);
    expect(isStructureNameTaken('Copy', rows)).toBe(false);
  });
});

describe('validateItemTypeCreate (PD-243)', () => {
  it('normalizes a new owner type', () => {
    expect(validateItemTypeCreate({ name: '  Project ', icon: 'folder', bodyTemplate: '# Goal', defaultNotebookId: NOTEBOOK }, { existing: [builtinType] })).toEqual({
      ok: true, value: { name: 'Project', icon: 'folder', bodyTemplate: '# Goal', defaultNotebookId: NOTEBOOK },
    });
    expect(validateItemTypeCreate({ name: 'Plain' }, { existing: [] })).toEqual({ ok: true, value: { name: 'Plain', icon: '', bodyTemplate: null, defaultNotebookId: null } });
  });

  it('refuses a bad name, a duplicate (also against a built-in) and the 101st owner type', () => {
    for (const name of ['', '   ', 'x'.repeat(81), 'a\nb', 5, null]) expect(validateItemTypeCreate({ name }, { existing: [] })).toMatchObject({ ok: false, issues: [{ field: 'name', code: 'invalid-name' }] });
    expect(validateItemTypeCreate({ name: 'task' }, { existing: [builtinType] })).toMatchObject({ ok: false, issues: [{ code: 'duplicate-name' }] });
    const full = Array.from({ length: OWNER_ITEM_TYPES_MAX }, (_, i) => ownerType(i));
    expect(countOwnerTypes([...full, builtinType, ownerType(999, { deletedAt: '2026-12-13T00:00:00.000Z' })])).toBe(OWNER_ITEM_TYPES_MAX);
    expect(validateItemTypeCreate({ name: 'One more' }, { existing: full })).toMatchObject({ ok: false, issues: [{ code: 'limit-exceeded' }] });
    expect(validateItemTypeCreate({ name: 'One more' }, { existing: full.slice(1) }).ok).toBe(true);
  });

  it('refuses a bad icon, template and notebook', () => {
    const bad = validateItemTypeCreate({ name: 'X', icon: '<b>', bodyTemplate: 'y'.repeat(20_001), defaultNotebookId: 'nope' }, { existing: [] });
    expect(bad).toMatchObject({ ok: false });
    if (!bad.ok) expect(bad.issues.map((i) => i.code).sort()).toEqual(['invalid-icon', 'invalid-notebook', 'invalid-template']);
  });
});

describe('validateItemTypeUpdate', () => {
  const current = { ...ownerType(1), baseKind: 'note' };
  it('changes only the fields present and keeps names unique', () => {
    expect(validateItemTypeUpdate(current, { name: ' Renamed ' }, { existing: [current] })).toEqual({ ok: true, value: { name: 'Renamed' } });
    expect(validateItemTypeUpdate(current, { name: 'type 1' }, { existing: [current] }).ok).toBe(true);
    expect(validateItemTypeUpdate(current, { name: 'TASK' }, { existing: [current, builtinType] })).toMatchObject({ ok: false, issues: [{ code: 'duplicate-name' }] });
    expect(validateItemTypeUpdate(current, { bodyTemplate: null, defaultNotebookId: null }, { existing: [current] })).toEqual({ ok: true, value: { bodyTemplate: null, defaultNotebookId: null } });
    expect(validateItemTypeUpdate(current, {}, { existing: [current] })).toMatchObject({ ok: false, issues: [{ code: 'empty-patch' }] });
  });

  it('never changes a base kind: built-ins are protected, owner types stay note', () => {
    expect(validateItemTypeUpdate({ ...builtinType, baseKind: 'task' }, { baseKind: 'note' }, { existing: [] })).toMatchObject({ ok: false, issues: [{ field: 'baseKind', code: 'builtin-protected' }] });
    expect(validateItemTypeUpdate(current, { baseKind: 'task' }, { existing: [] })).toMatchObject({ ok: false, issues: [{ code: 'invalid-base-kind' }] });
    expect(validateItemTypeUpdate({ ...builtinType, baseKind: 'task' }, { baseKind: 'task', icon: 'check' }, { existing: [] })).toEqual({ ok: true, value: { icon: 'check' } });
  });

  it('lets the owner rename and re-icon a built-in type', () => {
    expect(validateItemTypeUpdate({ ...builtinType, baseKind: 'task' }, { name: 'To-do', bodyTemplate: '- [ ] ' }, { existing: [builtinType] })).toEqual({ ok: true, value: { name: 'To-do', bodyTemplate: '- [ ] ' } });
  });
});

describe('planItemTypeDelete and planPropertyDefDelete', () => {
  it('refuses a built-in, and an owner type that still has items', () => {
    expect(planItemTypeDelete({ builtin: true }, 0)).toEqual({ ok: false, code: 'builtin-protected', itemCount: 0 });
    expect(planItemTypeDelete({ builtin: false }, 3)).toEqual({ ok: false, code: 'has-items', itemCount: 3 });
    expect(planItemTypeDelete({ builtin: false }, 0)).toEqual({ ok: true });
    expect(planPropertyDefDelete({ builtin: true })).toEqual({ ok: false, code: 'builtin-protected' });
    expect(planPropertyDefDelete({ builtin: false })).toEqual({ ok: true });
  });
});

describe('validatePropertyDefCreate (PD-244)', () => {
  it('normalizes a name, a kind and its closed config', () => {
    expect(validatePropertyDefCreate({ name: ' Status ', kind: 'select', config: { options: [{ id: 'todo', name: 'To do' }], junk: 1 } }, { existing: [] })).toEqual({
      ok: true, value: { name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }] } },
    });
    expect(validatePropertyDefCreate({ name: 'Due', kind: 'date' }, { existing: [] })).toEqual({ ok: true, value: { name: 'Due', kind: 'date', config: { includeTime: false, timeZone: 'owner' } } });
    expect(validatePropertyDefCreate({ name: 'Total', kind: 'formula', config: { source: '1+1' } }, { existing: [] }).ok).toBe(true);
  });

  it('refuses a bad name, kind or config, a duplicate in the type, and the 65th property', () => {
    expect(validatePropertyDefCreate({ name: '', kind: 'text' }, { existing: [] })).toMatchObject({ ok: false, issues: [{ code: 'invalid-name' }] });
    expect(validatePropertyDefCreate({ name: 'X', kind: 'bogus' }, { existing: [] })).toMatchObject({ ok: false, issues: [{ code: 'invalid-kind' }] });
    expect(validatePropertyDefCreate({ name: 'X', kind: 'text', config: { a: 1 } }, { existing: [] })).toMatchObject({ ok: false, issues: [{ code: 'invalid-config' }] });
    expect(validatePropertyDefCreate({ name: 'X', kind: 'select', config: { options: [{ id: 'a', name: 'A' }, { id: 'b', name: 'a' }] } }, { existing: [] })).toMatchObject({ ok: false, issues: [{ code: 'invalid-config' }] });
    expect(validatePropertyDefCreate({ name: 'prop 1', kind: 'text' }, { existing: [prop(1)] })).toMatchObject({ ok: false, issues: [{ code: 'duplicate-name' }] });
    const full = Array.from({ length: PROPERTIES_PER_TYPE_MAX }, (_, i) => prop(i));
    expect(countLiveDefs([...full, prop(900, { deletedAt: '2026-12-13T00:00:00.000Z' })])).toBe(PROPERTIES_PER_TYPE_MAX);
    expect(validatePropertyDefCreate({ name: 'Extra', kind: 'text' }, { existing: full })).toMatchObject({ ok: false, issues: [{ code: 'limit-exceeded' }] });
    expect(validatePropertyDefCreate({ name: 'Extra', kind: 'text' }, { existing: full.slice(1) }).ok).toBe(true);
  });
});

describe('validatePropertyDefUpdate', () => {
  const status = { ...prop(1, { name: 'Status' }), kind: 'select' as const, config: { options: [{ id: 'a', name: 'A', color: null }, { id: 'b', name: 'B', color: null }] } };

  it('refuses a kind change on this path: it needs the previewed migration', () => {
    expect(validatePropertyDefUpdate(status, { kind: 'text' }, { existing: [status] })).toMatchObject({ ok: false, issues: [{ field: 'kind', code: 'kind-change-requires-preview' }] });
    expect(validatePropertyDefUpdate(status, { kind: 'select', name: 'Stage' }, { existing: [status] })).toEqual({ ok: true, value: { name: 'Stage', removedOptionIds: [] } });
  });

  it('reports the select options a new config removes', () => {
    const result = validatePropertyDefUpdate(status, { config: { options: [{ id: 'b', name: 'B' }, { id: 'c', name: 'C' }] } }, { existing: [status] });
    expect(result).toMatchObject({ ok: true, value: { removedOptionIds: ['a'] } });
    expect(removedOptionIds(status.config, { options: [] })).toEqual(['a', 'b']);
    expect(removedOptionIds({}, status.config)).toEqual([]);
  });

  it('keeps names unique within the type and refuses an empty patch or a config of the wrong shape', () => {
    expect(validatePropertyDefUpdate(status, { name: 'owner' }, { existing: [status, prop(2, { name: 'Owner' })] })).toMatchObject({ ok: false, issues: [{ code: 'duplicate-name' }] });
    expect(validatePropertyDefUpdate(status, { name: 'status' }, { existing: [status] }).ok).toBe(true);
    expect(validatePropertyDefUpdate(status, {}, { existing: [status] })).toMatchObject({ ok: false, issues: [{ code: 'empty-patch' }] });
    expect(validatePropertyDefUpdate(status, { config: { includeTime: true } }, { existing: [status] })).toMatchObject({ ok: true });
    expect(validatePropertyDefUpdate(status, { config: 'x' }, { existing: [status] })).toMatchObject({ ok: false, issues: [{ code: 'invalid-config' }] });
  });

  it('knows which kinds store values', () => {
    expect(isStoredPropertyDefKind('text')).toBe(true);
    expect(isStoredPropertyDefKind('formula')).toBe(false);
    expect(isStoredPropertyDefKind('rollup')).toBe(false);
  });
});

describe('planReorder', () => {
  it('puts the requested IDs first and keeps the rest in their order', () => {
    expect(planReorder(['a', 'b', 'c', 'd'], ['c', 'a'])).toEqual({ ok: true, value: ['c', 'a', 'b', 'd'] });
    expect(planReorder(['a', 'b'], [])).toEqual({ ok: true, value: ['a', 'b'] });
  });
  it('refuses an unknown or repeated ID as a whole', () => {
    expect(planReorder(['a', 'b'], ['a', 'z'])).toMatchObject({ ok: false, issues: [{ code: 'invalid-order' }] });
    expect(planReorder(['a', 'b'], ['a', 'a'])).toMatchObject({ ok: false });
    expect(planReorder(['a'], ['__proto__'])).toMatchObject({ ok: false });
  });
});
