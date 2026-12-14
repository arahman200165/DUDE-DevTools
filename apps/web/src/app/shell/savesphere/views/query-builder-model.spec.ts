import { describe, expect, it } from 'vitest';
import { validateQuery, type QueryCondition, type QueryIssue } from '@dude-devtools/savesphere';
import { propertyDef, typeEntry } from '../types/testing/structure-fixtures';
import {
  LIMITS, LIMIT_TEXT, addCondition, addGroup, addSort, canAddGroup, clampPageSize, cycleSort, describeIssue, describePath, draftFromView, draftSignature, draftToRaw, draftsEqual, emptyDraft,
  fieldKeyOf, issueText, issuesByArea, moveColumn, moveSort, newCondition, operandKindOf, operatorsFor, parseList, parseNumberInput, pruneStale, removeCondition, removeGroup, setGroupMode, sortDirOf,
  sortKeyOf, sortRankOf, storedFromDraft, toggleColumn, withGroup, withOperand, withOperator, withRelative, ISSUE_TEXT,
} from './query-builder-model';
import { buildQueryDefs, propertyChoices } from './view-defs';
import { viewEntry } from './testing/views-fixtures';

const T = 'builtin:task';
const defs = [
  propertyDef('builtin:task:status', T, { name: 'Status', kind: 'select', position: 0, config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] } }),
  propertyDef('builtin:task:due', T, { name: 'Due', kind: 'date', position: 1, config: { includeTime: false, timeZone: 'owner' } }),
  propertyDef('builtin:task:points', T, { name: 'Points', kind: 'number', position: 2 }),
  propertyDef('builtin:task:flag', T, { name: 'Flag', kind: 'checkbox', position: 3 }),
  propertyDef('builtin:task:notes', T, { name: 'Notes', kind: 'text', position: 4 }),
  propertyDef('builtin:task:labels', T, { name: 'Labels', kind: 'multi-select', position: 5, config: { options: [{ id: 'a', name: 'Alpha', color: null }] } }),
  propertyDef('builtin:task:rel', T, { name: 'Related', kind: 'relation', position: 6, config: { targetTypeId: null } }),
  propertyDef('builtin:task:double', T, { name: 'Double', kind: 'formula', position: 7, config: { source: 'prop("builtin:task:points") * 2' } }),
  propertyDef('builtin:task:broken', T, { name: 'Broken', kind: 'formula', position: 8, config: { source: 'prop("builtin:task:nowhere") * 2' } }),
];
const types = [typeEntry(T, { name: 'Task', builtin: true })];
const choices = propertyChoices(defs, types);
const queryDefs = buildQueryDefs(defs);
const validate = (raw: Record<string, unknown>) => validateQuery(raw, queryDefs);
const key = (id: string): string => `property:builtin:task:${id}`;

describe('property choices', () => {
  it('knows which properties sort and group, and gives a formula its result type', () => {
    const by = (id: string) => choices.find((choice) => choice.id === `builtin:task:${id}`)!;
    expect(by('status')).toMatchObject({ sortable: true, groupable: true, family: 'select' });
    expect(by('labels')).toMatchObject({ sortable: false, groupable: false });
    expect(by('rel')).toMatchObject({ sortable: false, groupable: true });
    expect(by('double')).toMatchObject({ computed: true, family: 'number', sortable: true, groupable: false });
    // A formula that does not compile has no family, so nothing can be built over it.
    expect(by('broken').family).toBeNull();
    expect(queryDefs.find((def) => def.id === 'builtin:task:double')?.resultType).toBe('number');
  });

  it('labels two same-named properties of different types with their type', () => {
    const more = propertyChoices([...defs, propertyDef('builtin:event:status', 'builtin:event', { name: 'Status', kind: 'text' })], [...types, typeEntry('builtin:event', { name: 'Event', position: 1 })]);
    expect(more.filter((choice) => choice.name === 'Status').map((choice) => choice.label)).toEqual(['Status (Task)', 'Status (Event)']);
  });
});

describe('conditions', () => {
  it('offers the operators of each property kind and the value editor each needs', () => {
    const kindOf = (id: string, op?: string) => {
      const base = newCondition(key(id), choices);
      return operandKindOf(op === undefined ? base : withOperator(base, op, choices), choices);
    };
    expect(operatorsFor(newCondition(key('points'), choices), choices).map((o) => o.value)).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not-empty']);
    expect(operatorsFor(newCondition(key('flag'), choices), choices).map((o) => o.value)).toEqual(['is']);
    expect(kindOf('notes')).toBe('text');
    expect(kindOf('points')).toBe('number');
    expect(kindOf('points', 'between')).toBe('number-range');
    expect(kindOf('points', 'empty')).toBe('none');
    expect(kindOf('flag')).toBe('bool');
    expect(kindOf('due', 'before')).toBe('date');
    expect(kindOf('due', 'between')).toBe('date-range');
    expect(kindOf('due', 'relative')).toBe('relative');
    expect(kindOf('status')).toBe('option');
    expect(kindOf('status', 'any-of')).toBe('options');
    expect(kindOf('labels', 'has-all')).toBe('options');
    expect(kindOf('rel')).toBe('item');
    expect(kindOf('rel', 'has-any')).toBe('items');
    // A computed number is filtered like a number.
    expect(kindOf('double')).toBe('number');
  });

  it('starts a fresh condition as valid as it can be and switching the operator drops the old operand', () => {
    const due = withOperator(newCondition(key('due'), choices), 'between', choices);
    expect(due).toEqual({ field: 'property', propertyId: 'builtin:task:due', op: 'between', from: '', to: '' });
    const flipped = withOperator(withOperand(newCondition(key('points'), choices), { value: 7 }), 'between', choices);
    expect(flipped).not.toHaveProperty('value');
    expect(newCondition('date:updated', choices)).toMatchObject({ field: 'date', dateField: 'updated', op: 'relative', relative: 'today' });
    expect(newCondition('flag:pinned', choices)).toEqual({ field: 'flag', flag: 'pinned', value: true });
    expect(fieldKeyOf(newCondition('flag:archived', choices))).toBe('flag:archived');
    expect(fieldKeyOf(due)).toBe(key('due'));
  });

  it('relative dates keep days only for the two that take it', () => {
    const rel = withOperator(newCondition('date:created', choices), 'relative', choices);
    expect(withRelative(rel, 'next-days')).toMatchObject({ relative: 'next-days', days: 7 });
    expect(withRelative(withRelative(rel, 'next-days'), 'this-week')).not.toHaveProperty('days');
  });

  it('every fresh condition that needs no typing validates, and one that needs a value says so by its position', () => {
    const ready: QueryCondition[] = [
      newCondition(key('flag'), choices), newCondition('date:updated', choices), newCondition(key('points'), choices), withOperator(newCondition(key('notes'), choices), 'empty', choices),
      newCondition('flag:pinned', choices), newCondition('inbox', choices), withOperator(newCondition('links', choices), 'has-backlink', choices),
    ];
    for (const condition of ready) {
      const raw = { ...draftToRaw(emptyDraft()), filters: [{ mode: 'and', conditions: [condition] }] };
      const result = validate(raw);
      expect(result.ok, JSON.stringify(condition)).toBe(true);
    }
    const missing = validate({ ...draftToRaw(emptyDraft()), filters: [{ mode: 'and', conditions: [newCondition(key('status'), choices)] }] });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.issues[0]).toMatchObject({ path: 'filters[0].conditions[0].value' });
  });

  it('parses number and list text', () => {
    expect(parseNumberInput(' 3,5 ')).toBe(3.5);
    expect(parseNumberInput('abc')).toBeNull();
    expect(parseNumberInput('')).toBeNull();
    expect(parseNumberInput('Infinity')).toBeNull();
    expect(parseList(' a, b ,,a')).toEqual(['a', 'b']);
  });
});

describe('filter groups and limits', () => {
  it('refuses an eleventh group and a twenty-first condition', () => {
    let draft = emptyDraft();
    for (let i = 0; i < 12; i++) draft = addGroup(draft);
    expect(draft.filters).toHaveLength(LIMITS.groups);
    expect(canAddGroup(draft)).toBe(false);
    let group = addGroup(emptyDraft());
    for (let i = 0; i < 25; i++) group = addCondition(group, 0, newCondition('flag:pinned', choices));
    expect(group.filters[0]!.conditions).toHaveLength(LIMITS.conditions);
  });

  it('adds, switches the mode of and removes groups and conditions', () => {
    let draft = addGroup(addGroup(emptyDraft()));
    draft = setGroupMode(addCondition(draft, 1, newCondition('flag:pinned', choices)), 1, 'or');
    expect(draft.filters[1]).toMatchObject({ mode: 'or' });
    draft = removeCondition(draft, 1, 0);
    expect(draft.filters[1]!.conditions).toEqual([]);
    expect(removeGroup(draft, 0).filters).toHaveLength(1);
  });
});

describe('sorts', () => {
  it('cycles ascending, descending, off on a plain click and keeps others on Shift', () => {
    let sorts = cycleSort([], 'title', false).sorts;
    expect(sorts).toEqual([{ by: 'title', dir: 'asc' }]);
    sorts = cycleSort(sorts, 'title', false).sorts;
    expect(sorts).toEqual([{ by: 'title', dir: 'desc' }]);
    expect(cycleSort(sorts, 'title', false).sorts).toEqual([]);
    // A plain click on another column replaces the sorts; Shift adds.
    expect(cycleSort(sorts, 'property:builtin:task:due', false).sorts).toEqual([{ by: 'property', propertyId: 'builtin:task:due', dir: 'asc' }]);
    const two = cycleSort(sorts, 'property:builtin:task:due', true).sorts;
    expect(two.map(sortKeyOf)).toEqual(['title', 'property:builtin:task:due']);
    expect(sortRankOf(two, 'property:builtin:task:due')).toBe(2);
    expect(sortRankOf([two[0]!], 'title')).toBeNull();
    // Shift cycles in place and removes at the end of the cycle.
    expect(sortDirOf(cycleSort(two, 'title', true).sorts, 'title')).toBeNull();
  });

  it('refuses a sixth sort with a sentence', () => {
    let sorts = cycleSort([], 'title', false).sorts;
    for (const key of ['updated', 'created', 'property:builtin:task:due', 'property:builtin:task:points']) sorts = cycleSort(sorts, key, true).sorts;
    expect(sorts).toHaveLength(LIMITS.sorts);
    const refused = cycleSort(sorts, 'property:builtin:task:status', true);
    expect(refused.refused).toBe(LIMIT_TEXT.sorts);
    expect(refused.sorts).toEqual(sorts);
    expect(addSort(sorts, 'relevance').refused).toBe(LIMIT_TEXT.sorts);
  });

  it('reorders and defaults relevance to descending', () => {
    const sorts = [{ by: 'title' as const, dir: 'asc' as const }, { by: 'updated' as const, dir: 'desc' as const }];
    expect(moveSort(sorts, 1, -1).map(sortKeyOf)).toEqual(['updated', 'title']);
    expect(moveSort(sorts, 0, -1)).toEqual(sorts);
    expect(addSort([], 'relevance').sorts).toEqual([{ by: 'relevance', dir: 'desc' }]);
  });
});

describe('grouping and columns', () => {
  it('a date group gets a bucket and others do not', () => {
    expect(withGroup('builtin:task:due', choices)).toEqual({ propertyId: 'builtin:task:due', bucket: 'month' });
    expect(withGroup('builtin:task:status', choices)).toEqual({ propertyId: 'builtin:task:status' });
    expect(withGroup('', choices)).toBeNull();
  });

  it('toggles and moves columns and refuses a 65th', () => {
    expect(toggleColumn(['a'], 'b').visible).toEqual(['a', 'b']);
    expect(toggleColumn(['a', 'b'], 'a').visible).toEqual(['b']);
    const full = Array.from({ length: LIMITS.columns }, (_, i) => `c${i}`);
    expect(toggleColumn(full, 'extra')).toEqual({ visible: full, refused: LIMIT_TEXT.columns });
    expect(moveColumn(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(moveColumn(['a', 'b'], 'a', -1)).toEqual(['a', 'b']);
    expect(clampPageSize(999)).toBe(200);
    expect(clampPageSize(0)).toBe(1);
    expect(clampPageSize(Number.NaN)).toBe(50);
  });
});

describe('the stored form', () => {
  it('round-trips a view through the draft and the stored form', () => {
    const view = viewEntry('v1', {
      source: { kind: 'type', id: T },
      query: { text: 'plan', filters: [{ mode: 'or', conditions: [{ field: 'flag', flag: 'pinned', value: true }] }], sorts: [{ by: 'updated', dir: 'desc' }], groupBy: 'builtin:task:due_month' },
      visibleProperties: ['builtin:task:status'], pageSize: 100,
    });
    const draft = draftFromView(view);
    expect(draft.group).toEqual({ propertyId: 'builtin:task:due', bucket: 'month' });
    expect(storedFromDraft(draft)).toEqual({ source: view.source, query: view.query, visibleProperties: view.visibleProperties, pageSize: 100 });
    expect(draftsEqual(draft, draftFromView(view))).toBe(true);
    expect(draftsEqual(draft, { ...draft, text: 'other' })).toBe(false);
    expect(draftSignature(emptyDraft())).toContain('"pageSize":50');
    const result = validate(draftToRaw(draft));
    expect(result.ok).toBe(true);
  });
});

describe('issues', () => {
  it('says every closed code in plain words and the position in words', () => {
    for (const code of Object.keys(ISSUE_TEXT)) expect(issueText({ code }).length).toBeGreaterThan(10);
    expect(issueText({ code: 'something-new' })).toContain('not valid');
    expect(describePath('filters[1].conditions[2].op')).toBe('Filter group 2, condition 3, operator');
    expect(describePath('sorts[0].propertyId')).toBe('Sort 1, property');
    expect(describePath('visibleProperties[4]')).toBe('Property 5 to show');
    expect(describePath('group.bucket')).toBe('Grouping');
    expect(describePath('')).toBe('The query');
    expect(describeIssue({ code: 'unknown-property', path: 'group.propertyId', message: 'x' })).toEqual({ where: 'Grouping', text: ISSUE_TEXT['unknown-property'] });
  });

  it('never repeats the Hub text of a hostile key', () => {
    const result = validate({ ...draftToRaw(emptyDraft()), ['<script>alert(1)</script>']: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) for (const issue of result.issues) expect(issueText(issue)).not.toContain('script');
  });

  it('refuses the hostile and the over-limit cases with the closed codes', () => {
    const codes = (raw: unknown): string[] => {
      const result = validateQuery(raw, queryDefs);
      return result.ok ? [] : result.issues.map((issue) => issue.code);
    };
    expect(codes({ ...draftToRaw(emptyDraft()), filters: Array.from({ length: 11 }, () => ({ mode: 'and', conditions: [] })) })).toContain('too-many-groups');
    expect(codes({ ...draftToRaw(emptyDraft()), sorts: Array.from({ length: 6 }, () => ({ by: 'title', dir: 'asc' })) })).toContain('too-many-sorts');
    expect(codes({ ...draftToRaw(emptyDraft()), pageSize: 201 })).toContain('invalid-page-size');
    expect(codes({ ...draftToRaw(emptyDraft()), text: 'x'.repeat(257) })).toContain('text-too-long');
    expect(codes({ ...draftToRaw(emptyDraft()), sorts: [{ by: 'relevance', dir: 'desc' }] })).toContain('relevance-without-text');
    expect(codes({ ...draftToRaw(emptyDraft()), group: { propertyId: 'builtin:task:double' } })).toContain('ungroupable-property');
    expect(codes({ ...draftToRaw(emptyDraft()), filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: "builtin:task:status' OR 1=1 --", op: 'is', value: 'x' }] }] })).toContain('invalid-property-id');
  });
});

describe('stale references', () => {
  it('removes the conditions, sorts, grouping and columns that point at a missing property', () => {
    const gone = 'builtin:task:gone';
    const draft = {
      ...emptyDraft(),
      filters: [{ mode: 'and' as const, conditions: [newCondition('flag:pinned', choices), { field: 'property', propertyId: gone, op: 'empty' } as QueryCondition] }],
      sorts: [{ by: 'property' as const, propertyId: gone, dir: 'asc' as const }, { by: 'title' as const, dir: 'asc' as const }],
      group: { propertyId: gone },
      visibleProperties: ['builtin:task:status', gone],
    };
    const result = validate(draftToRaw(draft));
    expect(result.ok).toBe(false);
    const issues = (result as { issues: QueryIssue[] }).issues;
    const pruned = pruneStale(draft, issues);
    expect(pruned.removed).toBe(4);
    expect(pruned.draft.filters[0]!.conditions).toHaveLength(1);
    expect(pruned.draft.sorts).toEqual([{ by: 'title', dir: 'asc' }]);
    expect(pruned.draft.group).toBeNull();
    expect(pruned.draft.visibleProperties).toEqual(['builtin:task:status']);
    expect(validate(draftToRaw(pruned.draft)).ok).toBe(true);
    // Other problems are left for the owner.
    expect(pruneStale(draft, [{ code: 'invalid-value', path: 'filters[0].conditions[0].value', message: '' }]).removed).toBe(0);
  });

  it('groups issues by the condition or sort they belong to', () => {
    const by = issuesByArea([
      { code: 'invalid-value', path: 'filters[0].conditions[1].value', message: '' }, { code: 'invalid-sort', path: 'sorts[2].by', message: '' }, { code: 'invalid-page-size', path: 'pageSize', message: '' },
    ]);
    expect(by.conditions.get('0:1')).toHaveLength(1);
    expect(by.sorts.get(2)).toHaveLength(1);
    expect(by.other).toHaveLength(1);
  });
});
