import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { PROP_DUE, PROP_PRIORITY, PROP_STATUS, UNDO_WINDOW_MS, AGENDA_TICK_MS } from './tasks-model';
import { SaveSphereTasksStore } from './tasks.store';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from './tasks.token';
import { completeResponse, createFakeTasksPort, fixedEnvironment, queryResult, taskRow } from './testing/tasks-fixtures';

function setup(overrides: Parameters<typeof createFakeTasksPort>[0] = {}, now?: () => Date) {
  TestBed.resetTestingModule();
  const port = createFakeTasksPort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_TASKS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment(now) }] });
  return { port, store: TestBed.inject(SaveSphereTasksStore) };
}

afterEach(() => vi.useRealTimers());

describe('SaveSphereTasksStore: reading a bucket', () => {
  it('evaluates the bucket as a query with the owner-local date, paged at 50', async () => {
    const { port, store } = setup({ evaluate: vi.fn(async () => queryResult([taskRow('a', { status: 'todo', due: '2026-12-11' })])) });
    await store.select('today');
    expect(store.tasks().map((task) => task.id)).toEqual(['a']);
    const query = port.evaluate.mock.calls[0]![0] as { pageSize: number; filters: Array<{ conditions: Array<{ op: string; value?: string }> }> };
    expect(query.pageSize).toBe(50);
    expect(query.filters[0]!.conditions).toContainEqual(expect.objectContaining({ op: 'on', value: '2026-12-11' }));
    expect(store.current().status).toBe('loaded');
  });

  it('load more appends the next page by the cursor', async () => {
    const evaluate = vi.fn()
      .mockResolvedValueOnce(queryResult([taskRow('a', { status: 'todo' })], { nextCursor: 'c1' }))
      .mockResolvedValueOnce(queryResult([taskRow('b', { status: 'todo' })]));
    const { store } = setup({ evaluate });
    await store.select('no-date');
    expect(store.canLoadMore()).toBe(true);
    await store.loadMore();
    expect(store.tasks().map((task) => task.id)).toEqual(['a', 'b']);
    expect(evaluate.mock.calls[1]![0]).toMatchObject({ cursor: 'c1' });
    expect(store.canLoadMore()).toBe(false);
  });

  it('a refused read leaves the bucket in an error state with a fixed sentence', async () => {
    const { store } = setup({ evaluate: vi.fn(async () => { throw new TypeError('failed to fetch'); }) });
    await store.select('today');
    expect(store.current().status).toBe('error');
    expect(store.current().error?.message).toContain('could not be reached');
  });

  it('shows the soft-limit banner only when the Hub says it is over', async () => {
    const within = setup();
    await within.store.loadSummary();
    expect(within.store.banner()).toBeNull();
    const over = setup({ summary: vi.fn(async () => ({ total: 20_001, softLimit: 20_000, overSoftLimit: true })) });
    await over.store.loadSummary();
    expect(over.store.banner()).toContain('20,000');
  });
});

describe('SaveSphereTasksStore: completing and undoing', () => {
  const task = { id: 'a', title: 'Pay rent', status: 'todo' as const, due: '2026-12-11', priority: 'none' as const, completedAt: null, recurrence: null };

  it('completes, removes the row at once and offers Undo for 10 seconds', async () => {
    vi.useFakeTimers();
    const { port, store } = setup({ evaluate: vi.fn(async () => queryResult([taskRow('a', { status: 'todo', due: '2026-12-11' })])) });
    await store.select('today');
    port.evaluate.mockImplementation(async () => queryResult([]));
    expect(await store.complete(task)).toBe(true);
    expect(port.complete).toHaveBeenCalledExactlyOnceWith('a', 'America/New_York');
    expect(store.tasks()).toEqual([]);
    expect(store.undoOffer()).toMatchObject({ taskId: 'a', title: 'Pay rent', revisionId: 'rev-1' });
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS - 1);
    expect(store.undoOffer()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.undoOffer()).toBeNull();
  });

  it('Undo hands the completion revision to the Hub and reads the bucket again', async () => {
    const { port, store } = setup();
    await store.select('today');
    await store.complete(task);
    port.evaluate.mockImplementation(async () => queryResult([taskRow('a', { status: 'todo', due: '2026-12-11' })]));
    expect(await store.undo()).toBe(true);
    expect(port.undoComplete).toHaveBeenCalledExactlyOnceWith('a', { revisionId: 'rev-1' });
    expect(store.undoOffer()).toBeNull();
    expect(store.tasks().map((t) => t.id)).toEqual(['a']);
  });

  it('a replayed completion (no revision) is undone by its completion id', async () => {
    const { port, store } = setup({ complete: vi.fn(async (id: string) => completeResponse(id, { revisionId: null, replayed: true })) });
    await store.complete(task);
    await store.undo();
    expect(port.undoComplete).toHaveBeenCalledWith('a', { completionId: `a@${'2026-12-11T17:00:00.000Z'}` });
  });

  it('an undo the Hub refuses (the task changed) says so with a fixed sentence and drops the offer', async () => {
    const { store } = setup({ undoComplete: vi.fn(async () => { throw Object.assign(new Error('stale'), { name: 'HubApiError', status: 409, reason: 'stale-plan' }); }) });
    await store.complete(task);
    expect(await store.undo()).toBe(false);
    expect(store.notice()).toEqual({ kind: 'error', text: expect.stringContaining('can no longer be undone') });
    expect(store.undoOffer()).toBeNull();
  });

  it('a recurring task that advanced stays in the list', async () => {
    const { port, store } = setup({ evaluate: vi.fn(async () => queryResult([taskRow('a', { status: 'todo', due: '2026-12-11' })])), complete: vi.fn(async (id: string) => completeResponse(id, { advanced: true })) });
    await store.select('today');
    port.evaluate.mockImplementation(async () => queryResult([taskRow('a', { status: 'todo', due: '2026-12-18' })]));
    await store.complete(task);
    expect(store.tasks().map((t) => t.due)).toEqual(['2026-12-18']);
  });

  it('a recurring task that advanced says what is next and keeps the zone with the request', async () => {
    const { port, store } = setup({ complete: vi.fn(async (id: string) => completeResponse(id, { advanced: true, task: { itemId: id, status: 'todo', due: '2026-12-18', completedAt: null, itemRevision: 2 } })) });
    await store.complete(task);
    expect(port.complete).toHaveBeenCalledWith('a', 'America/New_York');
    expect(store.notice()).toEqual({ kind: 'info', text: 'Completed “Pay rent”. Next: Fri, Dec 18.' });
    expect(store.undoOffer()).toMatchObject({ kind: 'complete', advanced: true, nextLabel: 'Fri, Dec 18' });
  });

  it('skips an occurrence with the zone, says what is next and offers Undo that restores it', async () => {
    const { port, store } = setup();
    expect(await store.skip(task)).toBe(true);
    expect(port.skip).toHaveBeenCalledExactlyOnceWith('a', 'America/New_York');
    expect(port.complete).not.toHaveBeenCalled();
    expect(store.notice()).toEqual({ kind: 'info', text: 'Skipped “Pay rent”. Next: Fri, Dec 18.' });
    expect(store.undoOffer()).toMatchObject({ kind: 'skip', taskId: 'a', revisionId: 'skip-1', nextLabel: 'Fri, Dec 18' });
    expect(await store.undo()).toBe(true);
    expect(port.undoSkip).toHaveBeenCalledExactlyOnceWith('a', { revisionId: 'skip-1' });
    expect(port.undoComplete).not.toHaveBeenCalled();
    expect(store.undoOffer()).toBeNull();
  });

  it('a skip the Hub refuses (the task does not repeat) leaves a fixed sentence and no offer', async () => {
    const { store } = setup({ skip: vi.fn(async () => { throw Object.assign(new Error('no'), { name: 'HubApiError', status: 400, reason: 'invalid' }); }) });
    expect(await store.skip(task)).toBe(false);
    expect(store.notice()).toEqual({ kind: 'error', text: expect.stringContaining('not a task') });
    expect(store.undoOffer()).toBeNull();
  });

  it('writes the recurrence rule as an ordinary property write and can clear it', async () => {
    const { port, store } = setup();
    await store.setRecurrence(task, 'FREQ=WEEKLY;BYDAY=MO');
    await store.setRecurrence(task, null, { refresh: false });
    expect(port.writeProperties.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['a', [{ propertyId: 'builtin:task:recurrence', value: 'FREQ=WEEKLY;BYDAY=MO' }]],
      ['a', [{ propertyId: 'builtin:task:recurrence', value: null }]],
    ]);
    expect(port.evaluate).toHaveBeenCalledTimes(1);
  });

  it('a second press while the first is in flight does nothing', async () => {
    let release: () => void = () => undefined;
    const { port, store } = setup({ complete: vi.fn(() => new Promise((resolve) => { release = () => resolve(completeResponse('a')); })) });
    const first = store.complete(task);
    expect(store.isBusy('a')).toBe(true);
    expect(await store.complete(task)).toBe(false);
    release();
    await first;
    expect(port.complete).toHaveBeenCalledTimes(1);
  });
});

describe('SaveSphereTasksStore: editing, creating and converting', () => {
  const task = { id: 'a', title: 'Pay rent', status: 'todo' as const, due: null, priority: 'none' as const, completedAt: null, recurrence: null };

  it('sets and clears the due and the priority as ordinary property writes', async () => {
    const { port, store } = setup();
    await store.setDue(task, '2026-12-12');
    await store.setPriority(task, 'high');
    await store.setPriority(task, 'none');
    expect(port.writeProperties.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['a', [{ propertyId: PROP_DUE, value: '2026-12-12' }]],
      ['a', [{ propertyId: PROP_PRIORITY, value: 'high' }]],
      ['a', [{ propertyId: PROP_PRIORITY, value: null }]],
    ]);
  });

  it('creates the item, then writes status, due and priority as new values', async () => {
    const { port, store } = setup();
    const { quickAddPreview } = await import('./tasks-model');
    const created = await store.createFromPreview(quickAddPreview('buy milk tomorrow !high', { now: '2026-12-11T17:00:00.000Z', tz: 'America/New_York' }));
    expect(created?.id).toBe('new-task');
    expect(port.createTask).toHaveBeenCalledExactlyOnceWith('buy milk');
    expect(port.writeProperties).toHaveBeenCalledWith('new-task', [
      { propertyId: PROP_STATUS, value: 'todo' }, { propertyId: PROP_DUE, value: '2026-12-12' }, { propertyId: PROP_PRIORITY, value: 'high' },
    ], { fresh: true });
  });

  it('keeps the task and says what failed when the property write fails after the create', async () => {
    const { store } = setup({ writeProperties: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }) });
    const { quickAddPreview } = await import('./tasks-model');
    const created = await store.createFromPreview(quickAddPreview('buy milk tomorrow', { now: '2026-12-11T17:00:00.000Z', tz: 'America/New_York' }));
    expect(created).not.toBeNull();
    expect(store.notice()?.text).toContain('The task was created');
  });

  it('converts a line: creates the task, writes its properties and links it to the note block', async () => {
    const { port, store } = setup();
    const { convertPlan } = await import('./tasks-model');
    const plan = convertPlan({ text: 'Send the invoice tomorrow', blockId: 'blk-1', checklist: true, checked: false }, 'note-1', { now: '2026-12-11T17:00:00.000Z', tz: 'America/New_York' })!;
    const result = await store.convert('note-1', plan);
    expect(result?.problems).toEqual([]);
    expect(port.linkToSource).toHaveBeenCalledExactlyOnceWith('new-task', 'note-1', 'blk-1');
  });

  it('reports a link that did not save without losing the task', async () => {
    const { store } = setup({ linkToSource: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }) });
    const { convertPlan } = await import('./tasks-model');
    const plan = convertPlan({ text: 'Send the invoice', blockId: 'blk-1', checklist: true }, 'note-1', { now: '2026-12-11T17:00:00.000Z', tz: 'America/New_York' })!;
    const result = await store.convert('note-1', plan);
    expect(result?.task.id).toBe('new-task');
    expect(result?.problems.join(' ')).toContain('not linked back');
  });

  it('reads the converted lines of a note from its source links and their tasks', async () => {
    const { store } = setup({
      sourceLinks: vi.fn(async () => [{ taskId: 'a', blockId: 'blk-1' }, { taskId: 'gone', blockId: 'blk-2' }]),
      evaluate: vi.fn(async () => queryResult([taskRow('a', { status: 'done' }, 'Send the invoice')])),
    });
    expect(await store.noteTasks('note-1')).toEqual([{ blockId: 'blk-1', taskId: 'a', title: 'Send the invoice', status: 'done' }]);
  });
});

describe('SaveSphereTasksStore: staying fresh while the page is visible', () => {
  const visibility = (state: 'visible' | 'hidden') => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);

  it('re-evaluates a volatile result on the 60-second tick only while visible, and on focus', async () => {
    vi.useFakeTimers();
    const evaluate = vi.fn(async () => queryResult([taskRow('a', { status: 'todo', due: '2026-12-11' })], { volatile: true }));
    const { store } = setup({ evaluate });
    await store.select('today');
    const stop = store.watch();
    evaluate.mockClear();
    const hidden = visibility('hidden');
    await vi.advanceTimersByTimeAsync(AGENDA_TICK_MS);
    expect(evaluate).not.toHaveBeenCalled();
    hidden.mockRestore();
    const visible = visibility('visible');
    await vi.advanceTimersByTimeAsync(AGENDA_TICK_MS);
    expect(evaluate).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(evaluate).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(AGENDA_TICK_MS * 2);
    expect(evaluate).toHaveBeenCalledTimes(2);
    visible.mockRestore();
  });

  it('a non-volatile result is read again on the tick only when the local day changed', async () => {
    vi.useFakeTimers();
    let nowMs = Date.parse('2026-12-11T17:00:00.000Z');
    const evaluate = vi.fn(async () => queryResult([]));
    const { store } = setup({ evaluate }, () => new Date(nowMs));
    await store.select('today');
    const stop = store.watch();
    evaluate.mockClear();
    const visible = visibility('visible');
    nowMs += AGENDA_TICK_MS;
    await vi.advanceTimersByTimeAsync(AGENDA_TICK_MS);
    expect(evaluate).not.toHaveBeenCalled();
    nowMs = Date.parse('2026-12-12T06:00:00.000Z');
    await vi.advanceTimersByTimeAsync(AGENDA_TICK_MS);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(store.today()).toBe('2026-12-12');
    stop();
    visible.mockRestore();
  });
});
