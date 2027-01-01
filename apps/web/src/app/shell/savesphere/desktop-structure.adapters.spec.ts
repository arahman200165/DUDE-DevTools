import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../core/savesphere/savesphere.port';
import { QueryRefusedError } from './views/views-errors';
import { createDesktopItemProperties } from './properties/desktop-item-properties.adapter';
import { createDesktopJournal } from './journal/desktop-journal.adapter';
import { createDesktopReminders } from './reminders/desktop-reminders.adapter';
import { createDesktopReview } from './review/desktop-review.adapter';
import { createDesktopStructure } from './types/desktop-structure.adapter';
import { createDesktopTasks } from './tasks/desktop-tasks.adapter';
import { createDesktopViews } from './views/desktop-views.adapter';
import type { DesktopStructureHost } from './desktop-structure';

const AT = '2026-12-11T09:00:00.000Z';
const ok = <T>(result: T) => Promise.resolve({ ok: true as const, result });
const refused = (code: string) => Promise.resolve({ ok: false as const, error: { code, message: 'x' } });

const localItem = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, type: 'task', title: id, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: AT, updatedAt: AT, collectionIds: [], tags: [],
  deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', ...overrides,
});
const cardState = { itemId: 'c1', ordinal: 0, kind: 'basic', due: AT, stability: 1, difficulty: 5, elapsedDays: 0, scheduledDays: 1, learningStep: 0, reps: 1, lapses: 0, state: 'learning', lastReview: AT };
const taskState = { itemId: 't1', status: 'done', due: null, completedAt: AT };

/** A bridge whose methods are all scriptable; `host(undefined)` is a preload that does not carry the structure methods. */
function setup(methods: Record<string, unknown> = {}, bridge: boolean = true) {
  const fake = { createItem: vi.fn(), getItem: vi.fn(), listBacklinks: vi.fn(), ...methods } as never;
  const host: DesktopStructureHost = { available: true, bridge: () => (bridge ? fake : undefined) };
  return { host, fake: fake as Record<string, ReturnType<typeof vi.fn>> };
}

describe('desktop tasks adapter', () => {
  it('completes by the task id, with no revision id so the store undoes by the completion', async () => {
    const completeTask = vi.fn(() => ok({ opId: 'o', completion: { id: 't1@x', taskId: 't1', completedAt: AT, satisfiedDue: null }, task: taskState, advanced: false }));
    const { host } = setup({ completeTask });
    const port = createDesktopTasks(host);
    const response = await port.complete('t1', 'Europe/London');
    expect(completeTask).toHaveBeenCalledWith({ taskId: 't1', tz: 'Europe/London' });
    expect(response.revisionId).toBeNull();
    expect(response.task.status).toBe('done');
    expect(port.kind).toBe('desktop');
  });

  it('undoes a completion by its id and refuses an undo without one', async () => {
    const undoCompleteTask = vi.fn(() => ok({ opId: 'o', task: { ...taskState, status: 'todo', completedAt: null } }));
    const { host } = setup({ undoCompleteTask });
    const port = createDesktopTasks(host);
    const undone = await port.undoComplete('t1', { completionId: 't1@x' } as never);
    expect(undoCompleteTask).toHaveBeenCalledWith({ taskId: 't1', completionId: 't1@x' });
    expect(undone.removedCompletionId).toBe('t1@x');
    await expect(port.undoComplete('t1', {} as never)).rejects.toBeInstanceOf(SaveSphereError);
  });

  it('maps a closed refusal to a fixed sentence and a missing method to unavailable', async () => {
    const { host } = setup({ skipTask: vi.fn(() => refused('not-recurring')) });
    const port = createDesktopTasks(host);
    await expect(port.skip('t1')).rejects.toMatchObject({ message: expect.stringContaining('does not repeat') });
    const old = createDesktopTasks(setup({}).host);
    await expect(old.complete('t1')).rejects.toMatchObject({ kind: 'unavailable' });
    const none = createDesktopTasks(setup({}, false).host);
    await expect(none.complete('t1')).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('runs the Agenda as a local query and turns a refused query into QueryRefusedError', async () => {
    const result = { rows: [{ item: localItem('t1'), values: {}, computed: {} }], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: 'h', evaluatedAt: AT };
    const evaluateQuery = vi.fn(() => ok(result));
    const { host } = setup({ evaluateQuery });
    const port = createDesktopTasks(host);
    const answer = await port.evaluate({ filters: [] } as never);
    expect(answer.rows[0]!.item.id).toBe('t1');
    const refusedPort = createDesktopTasks(setup({ evaluateQuery: vi.fn(() => refused('invalid-query')) }).host);
    await expect(refusedPort.evaluate({} as never)).rejects.toBeInstanceOf(QueryRefusedError);
  });

  it('creates a task through the item create path and writes properties by set and clear', async () => {
    const createItem = vi.fn(() => ok(localItem('new')));
    const setProperty = vi.fn(() => ok({ opId: 'o', itemId: 'new', propertyId: 'p' }));
    const clearProperty = vi.fn(() => ok({ opId: 'o', itemId: 'new', propertyId: 'q' }));
    const { host } = setup({ createItem, setProperty, clearProperty });
    const port = createDesktopTasks(host);
    expect((await port.createTask('Call mum')).id).toBe('new');
    expect(createItem).toHaveBeenCalledWith({ type: 'task', title: 'Call mum' });
    await port.writeProperties('new', [{ propertyId: 'p', value: 'high' }, { propertyId: 'q', value: null }]);
    expect(setProperty).toHaveBeenCalledWith({ itemId: 'new', propertyId: 'p', value: 'high' });
    expect(clearProperty).toHaveBeenCalledWith({ itemId: 'new', propertyId: 'q' });
  });

  it('links a converted line back through the replica and has no soft-limit summary', async () => {
    const createLink = vi.fn(() => ok({}));
    const port = createDesktopTasks(setup({ createLink }).host);
    await port.linkToSource('t', 'n', 'b');
    expect(createLink).toHaveBeenCalledWith({ fromItemId: 't', toItemId: 'n', kind: 'source', label: null, toBlockId: 'b' });
    await expect(port.summary()).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('desktop reminders adapter', () => {
  const reminder = { id: 'r1', itemId: 'i1', kind: 'custom', at: AT, state: 'pending', snoozedUntil: null, updatedAt: AT };

  it('lists, creates, snoozes and deletes through the replica', async () => {
    const listReminders = vi.fn(() => ok({ reminders: [reminder] }));
    const createReminder = vi.fn(() => ok({ opId: 'o', reminder }));
    const updateReminder = vi.fn(() => ok({ opId: 'o', reminder: { ...reminder, state: 'snoozed' } }));
    const deleteReminder = vi.fn(() => ok({ opId: 'o' }));
    const port = createDesktopReminders(setup({ listReminders, createReminder, updateReminder, deleteReminder }).host, () => 'Europe/London');
    expect(await port.forItem('i1')).toEqual([reminder]);
    expect(listReminders).toHaveBeenCalledWith({ itemId: 'i1' });
    expect((await port.upTo('2027-01-01T00:00:00.000Z')).length).toBe(1);
    expect((await port.upTo('2020-01-01T00:00:00.000Z')).length).toBe(0);
    await port.create('i1', AT);
    expect((await port.update('r1', { state: 'snoozed', snoozedUntil: AT })).state).toBe('snoozed');
    expect(updateReminder).toHaveBeenCalledWith({ id: 'r1', state: 'snoozed', snoozedUntil: AT });
    await expect(port.remove('r1')).resolves.toBeUndefined();
  });

  it('maps a derived reminder refusal, answers the device settings and rejects what has no replica operation', async () => {
    const port = createDesktopReminders(setup({ deleteReminder: vi.fn(() => refused('derived')) }).host, () => 'Europe/London');
    await expect(port.remove('r1')).rejects.toMatchObject({ message: expect.stringContaining('follows the task') });
    expect(await port.settings()).toEqual({ defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: 'Europe/London' });
    await expect(port.update('r1', { at: AT } as never)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(port.reschedule({ kind: 'zone-changed' } as never)).rejects.toMatchObject({ kind: 'unavailable' });
    // The defaults were shown, so saving them over the owner's settings is refused.
    await expect(port.updateSettings({} as never)).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('reads, saves and reschedules on the Hub over the owner bridge', async () => {
    const settings = { defaultOffsetsMinutes: [60], quietHours: null, ownerTimeZone: 'UTC' };
    const call = vi.fn(async (op: string) => ({ ok: true, result: op === 'reminders.reschedule' ? { tasks: 1, upserted: 1, removed: 0 } : settings }));
    const port = createDesktopReminders({ ...setup({ syncNow: vi.fn(async () => undefined) }).host, owner: () => ({ call }) as never }, () => 'Europe/London');
    expect(await port.settings()).toEqual(settings);
    await port.updateSettings({ defaultOffsetsMinutes: [60] });
    expect(call).toHaveBeenCalledWith('reminders.updateSettings', { body: { defaultOffsetsMinutes: [60] } });
    expect(await port.reschedule({ kind: 'zone-changed', newTz: 'Europe/London' })).toMatchObject({ upserted: 1 });
  });

  it('reads item titles through the replica and leaves out items it does not hold', async () => {
    const getItem = vi.fn(({ itemId }: { itemId: string }) => ok(itemId === 'i1' ? localItem('i1', { title: 'Plan' }) : null));
    const port = createDesktopReminders(setup({ getItem }).host, () => 'UTC');
    expect([...(await port.titles(['i1', 'gone']))]).toEqual([['i1', 'Plan']]);
  });
});

describe('desktop journal adapter', () => {
  it('opens an entry with the Hub shape and the built-in template', async () => {
    const openJournal = vi.fn(() => ok({ opId: 'o', itemId: 'j1', created: true, restored: false }));
    const getItem = vi.fn(() => ok(localItem('j1', { type: 'journal', title: '2026-12-11' })));
    const listItemTypes = vi.fn(() => ok([]));
    const listItemProperties = vi.fn(() => ok([{ itemId: 'j1', propertyId: 'builtin:journal:date', value: '2026-12-07', base: null, revision: 1, updatedAt: AT }]));
    const port = createDesktopJournal(setup({ openJournal, getItem, listItemTypes, listItemProperties }).host);
    const opened = await port.open('week', '2026-12-09');
    expect(opened).toMatchObject({ item: { id: 'j1' }, period: 'week', localDate: '2026-12-07', created: true, restored: false });
    expect(opened.template).toContain('## Today');
  });

  it('says to sync once when the replica has no owner key yet, and lists entries and On this day', async () => {
    const port = createDesktopJournal(setup({
      openJournal: vi.fn(() => refused('not-synced')),
      listJournalEntries: vi.fn(() => ok({ entries: [{ id: 'j1', date: '2026-12-11', period: 'day' }] })),
      journalOnThisDay: vi.fn(() => ok({ entries: [{ id: 'j0', date: '2025-12-11', yearsAgo: 1 }] })),
    }).host);
    await expect(port.open('day', '2026-12-11')).rejects.toMatchObject({ message: expect.stringContaining('Sync once') });
    expect(await port.entries('2026-12-01', '2026-12-31')).toHaveLength(1);
    expect(await port.onThisDay('2026-12-11')).toEqual([{ id: 'j0', date: '2025-12-11', yearsAgo: 1 }]);
  });
});

describe('desktop review adapter', () => {
  const queue = {
    deckId: 'd1', now: AT, counts: { learning: 0, review: 0, new: 1, reviewDeferred: 0, newDeferred: 0 }, limits: { newPerDay: 20, reviewsPerDay: 200, doneNew: 0, doneReview: 0 },
    queue: [{ itemId: 'c1', ordinal: 0, title: 'T', kind: 'basic', state: 'new', due: AT, front: 'Q', back: 'A', intervals: [] }],
  };

  it('lists decks, answers a queue with its card text, rates and undoes', async () => {
    const listDecks = vi.fn(() => ok({ decks: [{ id: 'd1', name: 'Deck', parentId: null, total: 1, new: 1, learning: 0, due: 0, queue: 1 }] }));
    const cardQueue = vi.fn(() => ok(queue));
    const reviewCard = vi.fn(() => ok({ opId: 'o', reviewId: 'rv1', state: cardState }));
    const undoCardReview = vi.fn(() => ok({ opId: 'o', state: { ...cardState, state: 'new', reps: 0 } }));
    const port = createDesktopReview(setup({ listDecks, cardQueue, reviewCard, undoCardReview }).host, () => 'UTC');
    expect((await port.decks()).decks[0]!.name).toBe('Deck');
    const answered = await port.queue('d1', 50);
    expect(cardQueue).toHaveBeenCalledWith({ deckId: 'd1', limit: 50, tz: 'UTC' });
    expect(answered.queue[0]).toMatchObject({ front: 'Q', back: 'A' });
    const rated = await port.rate('c1', 0, { id: 'rv1', rating: 3, at: AT, durationMs: 1200 } as never);
    expect(reviewCard).toHaveBeenCalledWith({ itemId: 'c1', ordinal: 0, rating: 3, durationMs: 1200 });
    expect(rated.card.state).toBe('learning');
    const undone = await port.undoRate('c1', 0, { id: 'u1', at: AT } as never);
    expect(undone.card.reps).toBe(0);
  });

  it('refuses nothing-to-undo with a fixed sentence and rejects what has no replica operation', async () => {
    const port = createDesktopReview(setup({ undoCardReview: vi.fn(() => refused('nothing-to-undo')) }).host, () => 'UTC');
    await expect(port.undoRate('c1', 0, { id: 'u1', at: AT } as never)).rejects.toMatchObject({ message: expect.stringContaining('nothing left to undo') });
    expect(port.canManage).toBe(false);
    await expect(port.previewMake({} as never)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(port.previewReset({} as never)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(port.exportDeck({} as never)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(port.updateSettings({} as never)).rejects.toMatchObject({ kind: 'unavailable' });
    expect((await port.settings()).newPerDay).toBeGreaterThan(0);
  });

  it('saves a deck through the desktop (a cancel is not an error) and words the deck limit', async () => {
    const saveDeck = vi.fn(async (): Promise<unknown> => ({ ok: true, result: { saved: false } }));
    const port = createDesktopReview({ ...setup().host, owner: () => ({ call: vi.fn(), saveDeck }) as never }, () => 'UTC');
    expect(port.canManage).toBe(true);
    await expect(port.saveDeck!({ format: 'csv', deckId: 'd1', name: 'Deck' })).resolves.toBe(false);
    expect(saveDeck).toHaveBeenCalledWith({ format: 'csv', deckId: 'd1', name: 'Deck' });
    saveDeck.mockResolvedValueOnce({ ok: false, error: { code: 'limit-exceeded', message: 'x' } });
    await expect(port.saveDeck!({ format: 'csv', name: 'Deck' })).rejects.toMatchObject({ message: expect.stringContaining('50,000') });
  });
});

describe('desktop item properties adapter', () => {
  const stored = { itemId: 'i1', propertyId: 'p', value: 'a', base: null, revision: 2, updatedAt: AT };

  it('reads the typed values and writes by set and clear, reporting the stored revision and no write-time conflict', async () => {
    const getItem = vi.fn(() => ok(localItem('i1', { type: 'note', typeId: 'user:t1' })));
    let value = 'a';
    const listItemProperties = vi.fn(() => ok([{ ...stored, value }]));
    const setProperty = vi.fn(({ value: next }: { value: string }) => { value = next; return ok({ opId: 'o', itemId: 'i1', propertyId: 'p' }); });
    const clearProperty = vi.fn(() => ok({ opId: null, itemId: 'i1', propertyId: 'q' }));
    const port = createDesktopItemProperties(setup({ getItem, listItemProperties, setProperty, clearProperty }).host);
    expect(await port.getItemProperties('i1')).toMatchObject({ itemId: 'i1', typeId: 'user:t1', sourceMeta: null, values: [{ propertyId: 'p', value: 'a', revision: 2 }] });
    const written = await port.updateItemProperties('i1', { changes: [{ propertyId: 'p', value: 'b', basedOnRevision: 2 }, { propertyId: 'q', value: null, basedOnRevision: 0 }] });
    expect(written.results[0]).toMatchObject({ propertyId: 'p', status: 'applied', value: 'b', conflict: null });
    expect(written.results[1]).toMatchObject({ propertyId: 'q', status: 'unchanged', conflict: null });
  });

  it('maps an invalid value and a computed property to fixed sentences, and a missing item to not-found', async () => {
    const setProperty = vi.fn(() => refused('invalid-value'));
    const port = createDesktopItemProperties(setup({ setProperty, listItemProperties: vi.fn(() => ok([])), getItem: vi.fn(() => ok(null)) }).host);
    await expect(port.updateItemProperties('i1', { changes: [{ propertyId: 'p', value: 'x', basedOnRevision: 0 }] })).rejects.toMatchObject({ message: expect.stringContaining('not valid') });
    await expect(port.getItemProperties('gone')).rejects.toMatchObject({ kind: 'not-found' });
  });
});

describe('desktop structure and views adapters', () => {
  const type = { id: 'builtin:task', name: 'Task', icon: 'check', baseKind: 'task', bodyTemplate: null, defaultNotebookId: null, builtin: true, position: 0, revision: 1, createdAt: AT, updatedAt: AT, deletedAt: null };

  it('lists types and properties read only and refuses edits with the one sentence', async () => {
    const listItemTypes = vi.fn(() => ok([type]));
    const listPropertyDefs = vi.fn(() => ok([{ id: 'builtin:task:status' }]));
    const port = createDesktopStructure(setup({ listItemTypes, listPropertyDefs }).host);
    expect(port.editable).toBe(false);
    expect((await port.listTypes()).types[0]).toMatchObject({ id: 'builtin:task', propertyCount: 1, itemCount: 0 });
    expect((await port.getType('builtin:task')).properties).toHaveLength(1);
    await expect(port.getType('nope')).rejects.toMatchObject({ kind: 'not-found' });
    await expect(port.createType({ name: 'x' } as never)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(port.updateProperty('p', {} as never)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('lists and evaluates views over the replica and keeps their edits on the Hub', async () => {
    const result = { rows: [], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: 'h', evaluatedAt: AT };
    const evaluateView = vi.fn(() => ok(result));
    const port = createDesktopViews(setup({ listViews: vi.fn(() => ok([{ id: 'v1' }])), evaluateView, evaluateQuery: vi.fn(() => refused('invalid-query')) }).host);
    expect(port.editable).toBe(false);
    expect((await port.listViews()).views).toHaveLength(1);
    await port.evaluateView('v1', { cursor: 'c' });
    expect(evaluateView).toHaveBeenCalledWith({ viewId: 'v1', cursor: 'c' });
    await expect(port.evaluateQuery({} as never)).rejects.toBeInstanceOf(QueryRefusedError);
    await expect(port.createView({} as never)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(port.deleteView('v1')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
