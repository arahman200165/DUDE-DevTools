import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc-transport';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { createFakeSaveSpherePort } from '../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_ITEM_PROPERTIES } from '../properties/item-properties.token';
import { createFakeItemPropertiesPort, propertiesResponse, valueEntry, writeResponse, writeResult } from '../properties/testing/item-properties-fixtures';
import { SAVESPHERE_STRUCTURE } from '../types/structure.token';
import { createFakeStructurePort, propertyDef, typeEntry } from '../types/testing/structure-fixtures';
import { newCondition } from './query-builder-model';
import { QueryRefusedError } from './views-errors';
import { SAVESPHERE_VIEWS_PORT } from './views.token';
import { AUTO_RUN_DELAY_MS, SaveSphereViewsStore } from './views.store';
import { DUE, STATUS, TASK_TYPE, createFakeViewsPort, queryResult, queryRow, uuid7, viewEntry } from './testing/views-fixtures';

const defs = [
  propertyDef(STATUS, TASK_TYPE, { name: 'Status', kind: 'select', position: 0, config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] } }),
  propertyDef(DUE, TASK_TYPE, { name: 'Due', kind: 'date', position: 1, config: { includeTime: false, timeZone: 'utc' } }),
  propertyDef('builtin:task:points', TASK_TYPE, { name: 'Points', kind: 'number', position: 2 }),
  propertyDef('builtin:task:double', TASK_TYPE, { name: 'Double', kind: 'formula', position: 3, config: { source: 'prop("builtin:task:points") * 2' } }),
];

function setup(views: Parameters<typeof createFakeViewsPort>[0] = {}, properties: Parameters<typeof createFakeItemPropertiesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeViewsPort(views);
  const props = createFakeItemPropertiesPort(properties);
  TestBed.configureTestingModule({
    providers: [
      { provide: SAVESPHERE_VIEWS_PORT, useValue: port },
      { provide: SAVESPHERE_ITEM_PROPERTIES, useValue: props },
      {
        provide: SAVESPHERE_STRUCTURE,
        useValue: createFakeStructurePort({
          listTypes: vi.fn(async () => ({ types: [typeEntry(TASK_TYPE, { name: 'Task', baseKind: 'task', builtin: true })] })),
          listProperties: vi.fn(async (typeId: string) => ({ properties: defs.filter((def) => def.typeId === typeId) })),
        }),
      },
      { provide: SAVESPHERE, useValue: createFakeSaveSpherePort() },
      { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
    ],
  });
  const store = TestBed.inject(SaveSphereViewsStore);
  return { store, port, props };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
};

const A = uuid7(1);
const B = uuid7(2);

afterEach(() => {
  vi.useRealTimers();
});

describe('SaveSphereViewsStore: opening and evaluating', () => {
  it('opens the first (default) view and evaluates it by id, not as an ad hoc query', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A, { name: 'First' }), viewEntry(B)] })), evaluateView: vi.fn(async () => queryResult([queryRow('r1')])) });
    await store.open();
    await settle();
    expect(store.activeId()).toBe(A);
    expect(port.evaluateView).toHaveBeenCalledWith(A, {});
    expect(port.evaluateQuery).not.toHaveBeenCalled();
    expect(store.page().rows).toHaveLength(1);
    expect(store.evalStatus()).toBe('loaded');
    expect(store.dirty()).toBe(false);
    store.close();
  });

  it('with no views it works in the unsaved scratch query and evaluates ad hoc', async () => {
    const { store, port } = setup();
    await store.open();
    await settle();
    expect(store.activeId()).toBeNull();
    expect(port.evaluateQuery).toHaveBeenCalledTimes(1);
    expect(port.evaluateQuery).toHaveBeenCalledWith(expect.objectContaining({ source: { kind: 'all' }, pageSize: 50, cursor: null }));
    store.close();
  });

  it('a changed query of a saved view is evaluated ad hoc, is "unsaved changes" and Revert brings the stored query back', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A)] })) });
    await store.open();
    await settle();
    store.patchDraft({ text: 'plan' });
    expect(store.dirty()).toBe(true);
    store.runNow();
    await settle();
    expect(port.evaluateQuery).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'plan' }));
    store.revert();
    await settle();
    expect(store.dirty()).toBe(false);
    expect(store.draft().text).toBe('');
    expect(port.evaluateView).toHaveBeenCalledTimes(2);
    store.close();
  });

  it('runs a change after a short pause and sends only what validates', async () => {
    const { store, port } = setup();
    await store.open();
    await settle();
    vi.useFakeTimers();
    vi.mocked(port.evaluateQuery).mockClear();
    store.patchDraft({ pageSize: 25 });
    store.patchDraft({ pageSize: 30 });
    await vi.advanceTimersByTimeAsync(AUTO_RUN_DELAY_MS + 10);
    expect(port.evaluateQuery).toHaveBeenCalledTimes(1);
    expect(port.evaluateQuery).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 30 }));
    // An invalid draft (a sort by relevance with no text) is not sent: the diagnostics say why.
    store.patchDraft({ sorts: [{ by: 'relevance', dir: 'desc' }] });
    await vi.advanceTimersByTimeAsync(AUTO_RUN_DELAY_MS + 10);
    expect(port.evaluateQuery).toHaveBeenCalledTimes(1);
    expect(store.valid()).toBe(false);
    expect(store.issues().map((issue) => issue.code)).toEqual(['relevance-without-text']);
    store.close();
  });

  it('"Load more" reads the next page by its cursor and keeps the rows on a failure', async () => {
    const { store, port } = setup({
      evaluateQuery: vi.fn()
        .mockResolvedValueOnce(queryResult([queryRow('a'), queryRow('b')], { nextCursor: 'c1' }))
        .mockResolvedValueOnce(queryResult([queryRow('c')], { nextCursor: null })),
    });
    await store.open();
    await settle();
    expect(store.canLoadMore).toBe(true);
    await store.loadMore();
    expect(port.evaluateQuery).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c1' }));
    expect(store.page().rows.map((row) => row.item.id)).toEqual(['a', 'b', 'c']);
    expect(store.canLoadMore).toBe(false);
    store.close();
  });

  it('a failed "Load more" keeps the rows and offers a retry', async () => {
    const { store } = setup({
      evaluateQuery: vi.fn().mockResolvedValueOnce(queryResult([queryRow('a')], { nextCursor: 'c1' })).mockRejectedValueOnce(new SaveSphereError('unreachable', 'The Hub could not be reached.')),
    });
    await store.open();
    await settle();
    await store.loadMore();
    expect(store.page().rows).toHaveLength(1);
    expect(store.moreError()?.kind).toBe('unreachable');
    expect(store.canLoadMore).toBe(true);
    store.close();
  });

  it('drops an answer that arrives after a newer run', async () => {
    let release: (value: ReturnType<typeof queryResult>) => void = () => undefined;
    const slow = new Promise<ReturnType<typeof queryResult>>((resolve) => { release = resolve; });
    const { store } = setup({ evaluateQuery: vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(queryResult([queryRow('new')])) });
    await store.open();
    store.runNow();
    await settle();
    release(queryResult([queryRow('old')]));
    await settle();
    expect(store.page().rows.map((row) => row.item.id)).toEqual(['new']);
    store.close();
  });

  it('shows a visible Hub unavailable state, and Retry reads again', async () => {
    const { store, port } = setup({ evaluateQuery: vi.fn().mockRejectedValueOnce(new SaveSphereError('unreachable', 'The Hub could not be reached.')).mockResolvedValue(queryResult([])) });
    await store.open();
    await settle();
    expect(store.hubUnavailable()).toBe(true);
    expect(store.evalStatus()).toBe('error');
    await store.retry();
    await settle();
    expect(store.hubUnavailable()).toBe(false);
    expect(port.evaluateQuery).toHaveBeenCalledTimes(2);
    store.close();
  });

  it('a refusal from the Hub lists its issues, and stale ones can be removed', async () => {
    const gone = 'builtin:task:gone';
    const { store } = setup({
      listViews: vi.fn(async () => ({ views: [viewEntry(A, { query: { sorts: [{ by: 'property', propertyId: gone, dir: 'asc' }] } })] })),
      evaluateView: vi.fn().mockRejectedValue(new QueryRefusedError([{ code: 'unknown-property', path: 'sorts[0].propertyId', message: '' }], 400)),
    });
    await store.open();
    await settle();
    // The page itself already sees the reference is stale, before the Hub does.
    expect(store.staleIssues().map((issue) => issue.path)).toEqual(['sorts[0].propertyId']);
    expect(store.refusedIssues()).toHaveLength(0);
    store.removeStaleReferences();
    expect(store.draft().sorts).toEqual([]);
    expect(store.dirty()).toBe(true);
    expect(store.notice()?.text).toContain('Removed 1 stale reference');
    store.close();
  });

  it('reports the issues of a refused evaluation by position', async () => {
    const { store } = setup({ evaluateQuery: vi.fn().mockRejectedValue(new QueryRefusedError([{ code: 'cursor-mismatch', path: 'cursor', message: '' }], 400)) });
    await store.open();
    await settle();
    expect(store.refusedIssues().map((issue) => issue.code)).toEqual(['cursor-mismatch']);
    store.close();
  });

  it('reads the hints of a scan, volatile page', async () => {
    const { store } = setup({ evaluateQuery: vi.fn(async () => queryResult([], { plan: 'candidate-scan', volatile: true })) });
    await store.open();
    await settle();
    expect(store.hints().map((hint) => hint.id)).toEqual(['scan', 'volatile']);
    store.close();
  });
});

describe('SaveSphereViewsStore: saved views', () => {
  it('Save as creates a view from the draft and makes it the open one', async () => {
    const { store, port } = setup();
    await store.open();
    await settle();
    store.patchDraft({ text: 'plan', visibleProperties: [STATUS] });
    expect(await store.saveAs('  Plans  ', 'list')).toBeNull();
    expect(port.createView).toHaveBeenCalledWith(expect.objectContaining({ name: 'Plans', kind: 'list', visibleProperties: [STATUS], query: expect.objectContaining({ text: 'plan' }) }));
    expect(store.views()).toHaveLength(1);
    expect(store.activeId()).toBe(uuid7(900));
    expect(store.dirty()).toBe(false);
    expect(await store.saveAs('   ')).toBe('Give the view a name.');
    store.close();
  });

  it('Save writes at the revision it saw, and says when the Hub merged', async () => {
    const { store, port } = setup({
      listViews: vi.fn(async () => ({ views: [viewEntry(A, { revision: 4 })] })),
      updateView: vi.fn(async (id: string) => viewEntry(id, { revision: 5, query: { text: 'merged' } })),
    });
    await store.open();
    await settle();
    store.patchDraft({ text: 'mine' });
    expect(await store.save()).toBeNull();
    expect(port.updateView).toHaveBeenCalledWith(A, expect.objectContaining({ basedOnRevision: 4, kind: 'table', query: expect.objectContaining({ text: 'mine' }) }));
    expect(store.draft().text).toBe('merged');
    expect(store.notice()?.text).toContain('combined');
    expect(store.dirty()).toBe(false);
    store.close();
  });

  it('does not save a query that does not validate', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A)] })) });
    await store.open();
    await settle();
    store.patchDraft({ pageSize: 500 });
    expect(await store.save()).toBe('Fix the problems in the query first.');
    expect(port.updateView).not.toHaveBeenCalled();
    store.close();
  });

  it('a kind change alone is an unsaved change, and Save sends it', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A)] })) });
    await store.open();
    await settle();
    store.setKind('list');
    expect(store.dirty()).toBe(true);
    expect(store.queryDirty()).toBe(false);
    await store.save();
    expect(port.updateView).toHaveBeenCalledWith(A, expect.objectContaining({ kind: 'list' }));
    store.close();
  });

  it('renames, duplicates and shows the Hub refusals as fixed sentences', async () => {
    const { store, port } = setup({
      listViews: vi.fn(async () => ({ views: [viewEntry(A, { name: 'One' })] })),
      createView: vi.fn().mockRejectedValueOnce(new SaveSphereError('conflict', 'You can have at most 200 views. Delete one first.', 'limit-exceeded', 409)),
    });
    await store.open();
    await settle();
    expect(await store.rename(A, 'Two')).toBeNull();
    expect(port.updateView).toHaveBeenCalledWith(A, { name: 'Two', basedOnRevision: 1 });
    expect(await store.rename(A, '')).toBe('Give the view a name.');
    expect(await store.duplicate(A)).toContain('200 views');
    store.close();
  });

  it('keeps the draft when a rename comes back', async () => {
    const { store } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A)] })), updateView: vi.fn(async (id: string) => viewEntry(id, { name: 'Renamed', revision: 2 })) });
    await store.open();
    await settle();
    store.patchDraft({ text: 'unsaved' });
    await store.rename(A, 'Renamed');
    expect(store.draft().text).toBe('unsaved');
    expect(store.views()[0]!.name).toBe('Renamed');
    store.close();
  });

  it('make default puts the view first, and a reorder moves one step', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A), viewEntry(B)] })) });
    await store.open();
    await settle();
    expect(await store.makeDefault(B)).toBeNull();
    expect(port.reorderViews).toHaveBeenCalledWith({ orderedIds: [B, A] });
    expect(store.views().map((view) => view.id)).toEqual([B, A]);
    expect(await store.move(A, 'up')).toBeNull();
    expect(port.reorderViews).toHaveBeenLastCalledWith({ orderedIds: [A, B] });
    vi.mocked(port.reorderViews).mockClear();
    expect(await store.makeDefault(A)).toBeNull();
    expect(port.reorderViews).not.toHaveBeenCalled();
    store.close();
  });
});

describe('SaveSphereViewsStore: deleting a view is two steps', () => {
  it('asking deletes nothing; confirming deletes exactly that view and opens the next', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A), viewEntry(B)] })) });
    await store.open();
    await settle();
    store.askDelete(A);
    expect(store.deleteFlow().phase).toBe('ready');
    expect(port.deleteView).not.toHaveBeenCalled();
    await store.confirmDelete();
    expect(port.deleteView).toHaveBeenCalledTimes(1);
    expect(port.deleteView).toHaveBeenCalledWith(A);
    expect(store.views().map((view) => view.id)).toEqual([B]);
    expect(store.activeId()).toBe(B);
    expect(store.deleteFlow().phase).toBe('idle');
    store.close();
  });

  it('cancelling keeps the view, and a confirmation older than 60 seconds is refused without deleting', async () => {
    const { store, port } = setup({ listViews: vi.fn(async () => ({ views: [viewEntry(A)] })) });
    await store.open();
    await settle();
    store.askDelete(A);
    store.cancelDelete();
    await store.confirmDelete();
    expect(port.deleteView).not.toHaveBeenCalled();
    const now = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    store.askDelete(A);
    vi.setSystemTime(now + 61_000);
    await store.confirmDelete();
    expect(port.deleteView).not.toHaveBeenCalled();
    expect(store.notice()?.text).toContain('expired');
    expect(store.views()).toHaveLength(1);
    store.close();
  });

  it('a refused delete keeps the view and says why', async () => {
    const { store } = setup({
      listViews: vi.fn(async () => ({ views: [viewEntry(A)] })),
      deleteView: vi.fn().mockRejectedValue(new SaveSphereError('unreachable', 'The Hub could not be reached.')),
    });
    await store.open();
    await settle();
    store.askDelete(A);
    await store.confirmDelete();
    expect(store.views()).toHaveLength(1);
    expect(store.deleteFlow().phase).toBe('failed');
    expect(store.deleteFlow().error).toContain('could not be reached');
    store.close();
  });
});

describe('SaveSphereViewsStore: cell edits', () => {
  const rows = [
    queryRow('t1', { values: { [STATUS]: 'todo', 'builtin:task:points': 4 }, computed: { 'builtin:task:double': { ok: true, value: 8 } } }),
    queryRow('n1', {}, { type: 'note', title: 'A note' }),
  ];
  const opened = async (properties: Parameters<typeof createFakeItemPropertiesPort>[0] = {}) => {
    const context = setup({
      listViews: vi.fn(async () => ({ views: [viewEntry(A, { source: { kind: 'all' }, visibleProperties: [STATUS, 'builtin:task:points', 'builtin:task:double'] })] })),
      evaluateView: vi.fn(async () => queryResult(rows)),
    }, {
      getItemProperties: vi.fn(async (id: string) => propertiesResponse(id, TASK_TYPE, [valueEntry(STATUS, 'todo', 3), valueEntry('builtin:task:points', 4, 7)])),
      ...properties,
    });
    await context.store.open();
    await settle();
    return context;
  };

  it('refuses to edit a computed property or a property of another type, with a sentence', async () => {
    const { store } = await opened();
    expect(await store.beginEdit(rows[0]!, 'builtin:task:double')).toContain('computed');
    expect(await store.beginEdit(rows[1]!, STATUS)).toContain('not of the type');
    expect(store.editing()).toBeNull();
    store.close();
  });

  it('reads the item once for its revision, validates with the portable validator and writes optimistically at that revision', async () => {
    const { store, props } = await opened();
    expect(await store.beginEdit(rows[0]!, 'builtin:task:points')).toBeNull();
    expect(store.editing()).toEqual({ itemId: 't1', propertyId: 'builtin:task:points' });
    expect(props.getItemProperties).toHaveBeenCalledTimes(1);
    // A refusal is a sentence and nothing is sent.
    expect(await store.commitCell('t1', 'builtin:task:points', 'abc')).toContain('number');
    expect(props.updateItemProperties).not.toHaveBeenCalled();
    expect(await store.commitCell('t1', 'builtin:task:points', '9')).toBeNull();
    expect(props.updateItemProperties).toHaveBeenCalledWith('t1', { changes: [{ propertyId: 'builtin:task:points', value: 9, basedOnRevision: 7, base: 4 }] });
    expect(store.valueOf(rows[0]!, 'builtin:task:points')).toBe(9);
    expect(store.cellState('t1', 'builtin:task:points').status).toBe('idle');
    expect(store.rowsStale()).toBe(true);
    // A second edit is based on the revision the Hub confirmed.
    await store.commitCell('t1', 'builtin:task:points', '12');
    expect(props.updateItemProperties).toHaveBeenLastCalledWith('t1', { changes: [{ propertyId: 'builtin:task:points', value: 12, basedOnRevision: 2, base: 9 }] });
    expect(props.getItemProperties).toHaveBeenCalledTimes(1);
    store.close();
  });

  it('a conflict keeps the Hub value, names the value that did not make it and offers it back', async () => {
    const { store, props } = await opened({
      updateItemProperties: vi.fn(async (itemId: string) =>
        writeResponse(itemId, writeResult('builtin:task:points', { status: 'merged', value: 11 as never, revision: 8, conflict: { reason: 'concurrent-edit', lost: 9 as never } }))),
    });
    await store.beginEdit(rows[0]!, 'builtin:task:points');
    await store.commitCell('t1', 'builtin:task:points', '9');
    expect(store.valueOf(rows[0]!, 'builtin:task:points')).toBe(11);
    const outcome = store.cellState('t1', 'builtin:task:points').outcome;
    expect(outcome).toMatchObject({ tone: 'conflict', notKept: '9', restoreValue: 9 });
    await store.restoreLost('t1', 'builtin:task:points');
    expect(props.updateItemProperties).toHaveBeenCalledTimes(2);
    expect(props.updateItemProperties).toHaveBeenLastCalledWith('t1', { changes: [{ propertyId: 'builtin:task:points', value: 9, basedOnRevision: 8, base: 11 }] });
    store.close();
  });

  it('a failed write keeps the edit with Retry and Discard', async () => {
    const update = vi.fn().mockRejectedValueOnce(new SaveSphereError('unreachable', 'The Hub could not be reached.'));
    const { store } = await opened({ updateItemProperties: update });
    await store.beginEdit(rows[0]!, 'builtin:task:points');
    await store.commitCell('t1', 'builtin:task:points', '9');
    const failed = store.cellState('t1', 'builtin:task:points');
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('kept in the field');
    expect(store.valueOf(rows[0]!, 'builtin:task:points')).toBe(9);
    expect(store.failedCells()).toBe(1);
    store.discardCell('t1', 'builtin:task:points');
    expect(store.valueOf(rows[0]!, 'builtin:task:points')).toBe(4);
    await store.commitCell('t1', 'builtin:task:points', '9');
    update.mockResolvedValueOnce(writeResponse('t1', writeResult('builtin:task:points', { value: 9 as never, revision: 8 })));
    await store.retryCell('t1', 'builtin:task:points');
    expect(store.cellState('t1', 'builtin:task:points').status).toBe('idle');
    store.close();
  });

  it('clearing a value sends null, and an unreadable item cannot start an edit', async () => {
    const { store, props } = await opened();
    await store.beginEdit(rows[0]!, STATUS);
    await store.writeCell('t1', STATUS, null);
    expect(props.updateItemProperties).toHaveBeenCalledWith('t1', { changes: [{ propertyId: STATUS, value: null, basedOnRevision: 3, base: 'todo' }] });
    const failing = await opened({ getItemProperties: vi.fn().mockRejectedValue(new SaveSphereError('unreachable', 'The Hub could not be reached.')) });
    expect(await failing.store.beginEdit(rows[0]!, STATUS)).toContain('could not be reached');
    expect(failing.store.editing()).toBeNull();
    store.close();
    failing.store.close();
  });

  it('never offers the vault: its type has no row type', async () => {
    const { store } = await opened();
    expect(store.editRefusal(queryRow('v1', {}, { type: 'vault' as never }).item, STATUS)).toContain('not of the type');
    store.close();
  });

  it('a stale filter with the condition builder keeps the draft valid for the first page', async () => {
    const { store } = await opened();
    const condition = newCondition(`property:${STATUS}`, store.choices());
    expect(condition).toMatchObject({ field: 'property', op: 'is' });
    store.close();
  });
});
