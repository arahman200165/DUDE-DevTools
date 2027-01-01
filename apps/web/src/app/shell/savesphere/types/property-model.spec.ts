import { describe, expect, it } from 'vitest';
import {
  addOption, checkPropertyDraft, configSummary, configOfDraft, createBody, dependentNames, moveOption, newDraft, optionColorOf, optionErrors, propertyDeleteText, propertyLimitReached, propertyRows,
  recolorOption, removeOption, renameOption, reorderedPropertyIds, rollupTargetChoices, reverseRelationDefs, updatePatch, draftOfDef, type OptionDraft,
} from './property-model';
import { propertyDef } from './testing/structure-fixtures';

const ctx = { typeName: (id: string) => (id === 'proj' ? 'Project' : null), propertyName: (id: string) => (id === 'rel' ? 'Tasks' : null) };
const opts: OptionDraft[] = [{ id: 'a', name: 'Todo', color: null }, { id: 'b', name: 'Done', color: 'success' }];

describe('property rows', () => {
  it('orders live definitions by position and summarises each kind', () => {
    const defs = [
      propertyDef('s', 'proj', { name: 'Status', kind: 'select', position: 1, config: { options: opts } }),
      propertyDef('t', 'proj', { name: 'Title', position: 0, builtin: true }),
      propertyDef('gone', 'proj', { name: 'Gone', position: 2, deletedAt: '2026-12-01T00:00:00.000Z' }),
      propertyDef('r', 'proj', { name: 'Total', kind: 'rollup', position: 3, config: { relationPropertyId: 'rel', targetPropertyId: 'x', aggregate: 'sum' } }),
    ];
    const rows = propertyRows(defs, ctx);
    expect(rows.map((row) => row.id)).toEqual(['t', 's', 'r']);
    expect(rows[1]!.summary).toBe('2 options');
    expect(rows[2]).toMatchObject({ computed: true, summary: 'Sum via: Tasks' });
    expect(rows[0]!.builtin).toBe(true);
    expect(configSummary({ kind: 'relation', config: { targetTypeId: 'proj' } }, ctx)).toBe('To: Project');
    expect(configSummary({ kind: 'date', config: { includeTime: true, timeZone: 'utc' } }, ctx)).toBe('With time');
  });

  it('reorders by one step and knows the 64-property limit', () => {
    expect(reorderedPropertyIds(['a', 'b', 'c'], 'c', 'up')).toEqual(['a', 'c', 'b']);
    expect(reorderedPropertyIds(['a'], 'a', 'down')).toBeNull();
    const many = Array.from({ length: 64 }, (_, i) => propertyDef(`p${i}`, 'proj', { name: `P${i}` }));
    expect(propertyLimitReached(many)).toBe(true);
    expect(propertyLimitReached(many.slice(1))).toBe(false);
  });

  it('a delete says what it breaks, and a built-in is refused', () => {
    expect(propertyDeleteText({ builtin: true }, [])).toMatchObject({ allowed: false });
    expect(propertyDeleteText({ builtin: false }, []).text).toContain('Nothing reads it');
    expect(propertyDeleteText({ builtin: false }, ['A', 'B']).text).toContain('2 formula or rollups');
    const defs = [
      propertyDef('x', 'proj', { name: 'X' }),
      propertyDef('f', 'proj', { name: 'F', kind: 'formula', config: { source: 'prop("x") + 1' } }),
      propertyDef('r', 'proj', { name: 'R', kind: 'rollup', config: { relationPropertyId: 'q', targetPropertyId: 'x', aggregate: 'sum' } }),
      propertyDef('o', 'proj', { name: 'O' }),
    ];
    expect(dependentNames(defs, 'x')).toEqual(['F', 'R']);
    expect(dependentNames(defs, 'o')).toEqual([]);
  });
});

describe('options editor logic', () => {
  it('adds, renames, recolors, reorders and removes', () => {
    expect(addOption(opts, 'Doing', 'c').map((o) => o.name)).toEqual(['Todo', 'Done', 'Doing']);
    expect(renameOption(opts, 'a', 'Open')[0]!.name).toBe('Open');
    expect(recolorOption(opts, 'a', 'warning')[0]!.color).toBe('warning');
    expect(moveOption(opts, 'b', 'up').map((o) => o.id)).toEqual(['b', 'a']);
    expect(moveOption(opts, 'a', 'up').map((o) => o.id)).toEqual(['a', 'b']);
    expect(removeOption(opts, 'a').map((o) => o.id)).toEqual(['b']);
  });

  it('flags an empty name and a repeat without regard to case', () => {
    expect(optionErrors(opts)).toEqual({});
    expect(optionErrors([...opts, { id: 'c', name: ' done ', color: null }])).toEqual({ c: 'Another option has this name.' });
    expect(optionErrors([{ id: 'a', name: '  ', color: null }])).toEqual({ a: 'An option needs a name.' });
  });

  it('draws only token colors', () => {
    expect(optionColorOf('success')).toBe('success');
    expect(optionColorOf('#ff0000')).toBeNull();
    expect(optionColorOf(null)).toBeNull();
  });
});

describe('checkPropertyDraft', () => {
  const sibs = [propertyDef('a', 'proj', { name: 'Status', kind: 'select', config: { options: opts } }), propertyDef('n', 'proj', { name: 'Estimate', kind: 'number' })];

  it('creates a text property and builds the create body', () => {
    const draft = { ...newDraft('text'), name: ' Notes ' };
    const check = checkPropertyDraft(draft, sibs, 'proj', null);
    expect(check.ok).toBe(true);
    if (check.ok) expect(createBody('proj', draft, check)).toEqual({ typeId: 'proj', name: 'Notes', kind: 'text', config: {} });
  });

  it('refuses an empty or repeated name (case-insensitively) before any request', () => {
    expect(checkPropertyDraft(newDraft('text'), sibs, 'proj', null)).toMatchObject({ ok: false });
    const repeat = checkPropertyDraft({ ...newDraft('text'), name: 'status' }, sibs, 'proj', null);
    expect(repeat.ok).toBe(false);
    if (!repeat.ok) expect(repeat.errors.name).toMatch(/already has a property/);
  });

  it('refuses select options that repeat', () => {
    const check = checkPropertyDraft({ ...newDraft('select'), name: 'S', options: [{ id: 'a', name: 'X', color: null }, { id: 'b', name: 'x', color: null }] }, [], 'proj', null);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.errors.options).toEqual({ b: 'Another option has this name.' });
  });

  it('an edit sends only a changed name or config, with the revision, and nothing when nothing changed', () => {
    const current = sibs[0]!;
    const same = checkPropertyDraft(draftOfDef(current, { typeId: 'proj', selfId: current.id, defs: sibs }), sibs, 'proj', current);
    expect(same.ok && updatePatch(current, same)).toBeNull();
    const renamed = checkPropertyDraft({ ...draftOfDef(current, { typeId: 'proj', selfId: current.id, defs: sibs }), name: 'State' }, sibs, 'proj', current);
    expect(renamed.ok && updatePatch(current, renamed)).toEqual({ name: 'State', basedOnRevision: 1 });
    const recolored = checkPropertyDraft({ ...draftOfDef(current, { typeId: 'proj', selfId: current.id, defs: sibs }), options: recolorOption(opts, 'a', 'error') }, sibs, 'proj', current);
    expect(recolored.ok && updatePatch(current, recolored)).toMatchObject({ config: { options: [{ id: 'a', color: 'error' }, { id: 'b' }] } });
  });

  it('checks a formula with the engine and stores property IDs, not names', () => {
    const draft = { ...newDraft('formula'), name: 'Double', formula: 'prop("Estimate") * 2' };
    const check = checkPropertyDraft(draft, sibs, 'proj', null);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.config).toEqual({ source: 'prop("n") * 2' });
  });

  it('shows the engine position and message for a bad formula and sends nothing', () => {
    const check = checkPropertyDraft({ ...newDraft('formula'), name: 'Bad', formula: 'prop("Estimate") +' }, sibs, 'proj', null);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.errors.formula?.message).toBeTruthy();
  });

  it('builds the config of each kind', () => {
    expect(configOfDraft({ ...newDraft('date'), includeTime: true, timeZone: 'utc' }, '')).toEqual({ includeTime: true, timeZone: 'utc' });
    expect(configOfDraft({ ...newDraft('relation'), targetTypeId: 'proj' }, '')).toEqual({ targetTypeId: 'proj' });
    expect(configOfDraft(newDraft('relation'), '')).toEqual({ targetTypeId: null });
    expect(configOfDraft({ ...newDraft('rollup'), relationPropertyId: 'r', targetPropertyId: 't', aggregate: 'sum' }, '')).toEqual({ relationPropertyId: 'r', targetPropertyId: 't', aggregate: 'sum' });
    expect(configOfDraft({ ...newDraft('select'), options: [{ id: 'a', name: ' Open ', color: 'bogus' }] }, '')).toEqual({ options: [{ id: 'a', name: 'Open', color: null }] });
  });

  it('lists the properties of the relation target type for a rollup', () => {
    const defs = [
      propertyDef('rel', 'proj', { name: 'Tasks', kind: 'relation', config: { targetTypeId: 'task' } }),
      propertyDef('s', 'task', { name: 'Points', kind: 'number' }),
      propertyDef('f', 'task', { name: 'F', kind: 'formula', config: { source: '1' } }),
    ];
    expect(rollupTargetChoices(defs, defs[0]).map((d) => d.id)).toEqual(['s']);
    expect(rollupTargetChoices(defs, undefined)).toEqual([]);
  });
});

describe('reverse rollup choices (Milestone 1097)', () => {
  const own = [
    propertyDef('builtin:task:proj', 'task', { kind: 'relation', config: { targetTypeId: 'project' } as never }),
    propertyDef('builtin:task:est', 'task', { kind: 'number' }),
  ];

  it('offers relations of other types that point here, aggregates their type and keeps the direction in the config', () => {
    const [relation] = reverseRelationDefs(own, 'project');
    expect(relation?.id).toBe('builtin:task:proj');
    expect(rollupTargetChoices(own, relation, true).map((def) => def.id).sort()).toEqual(['builtin:task:est', 'builtin:task:proj']);
    const draft = { ...newDraft('rollup'), name: 'Total', relationPropertyId: 'builtin:task:proj', targetPropertyId: 'builtin:task:est', aggregate: 'sum' as const, reverse: true };
    const check = checkPropertyDraft(draft, own, 'project', null);
    expect(check).toMatchObject({ ok: true, config: { relationPropertyId: 'builtin:task:proj', targetPropertyId: 'builtin:task:est', aggregate: 'sum', reverse: true } });
    expect(checkPropertyDraft({ ...draft, reverse: false }, own, 'project', null).ok).toBe(false);
  });
});
