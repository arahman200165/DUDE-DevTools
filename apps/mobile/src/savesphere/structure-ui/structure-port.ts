import type { PropertyDefRecord, ViewRecord, SavedSearchRecord } from '@dude-devtools/savesphere/structure';
import type { SaveSphereReminder } from '@dude-devtools/contracts/hub';
import type { ReminderState } from '@dude-devtools/savesphere/reminder';
import type { MobileReplica } from '../replica';
import type { ReplicaEvaluateRequest, ReplicaItem, ReplicaItemType, ReplicaPropertyValue, ReplicaQueryResult } from '../types';
import type { Agenda, DeckRow, QueueResult } from '../structure-reads';
import { StructureUiError, STRUCTURE_UNAVAILABLE, mapStructureError } from './errors';

/**
 * The structure port of the Android screens (32-SS5, Milestone 1021): the ONE seam the agenda, journal, review, property and view screens read and write through. It is the Android twin of the web's desktop adapters
 * over `window.dude.savesphere`: an async surface over `runtime.replica` (`structureEdits`, `structureReads`, the entity reads and the view evaluator) that turns every refusal into a `StructureUiError` with a fixed
 * sentence. Nothing here reaches the network or the Hub: an edit is written to this device and queued, a read is answered from this device (PD-096: no background sync). A screen with no runtime gets the
 * `unavailable` port, which rejects everything the same way.
 */

export type ReplicaForStructure = Pick<MobileReplica, 'structureEdits' | 'structureReads' | 'getItem' | 'listItems' | 'search' | 'createItem' | 'listPropertyDefs' | 'listItemProperties' | 'listViews' | 'listSavedSearches' | 'evaluateView' | 'evaluateSavedSearch'>;

export interface ItemProperties {
  readonly item: ReplicaItem;
  readonly typeId: string;
  readonly defs: readonly PropertyDefRecord[];
  readonly values: ReadonlyMap<string, { readonly value: ReplicaPropertyValue; readonly revision: number }>;
}

export interface StructurePort {
  readonly available: boolean;
  agenda(tz: string): Promise<Agenda>;
  completeTask(taskId: string, tz: string): Promise<{ completionId: string; advanced: boolean }>;
  undoComplete(taskId: string, completionId: string): Promise<void>;
  skipTask(taskId: string, tz: string): Promise<void>;
  undoSkip(taskId: string): Promise<void>;
  /** A new task item, then its property writes one after the other (the first refusal stops the rest; the task stays). */
  createTask(title: string, writes: ReadonlyArray<{ readonly propertyId: string; readonly value: string }>): Promise<string>;
  itemProperties(itemId: string): Promise<ItemProperties>;
  setProperty(itemId: string, propertyId: string, value: ReplicaPropertyValue | null): Promise<void>;
  titlesOf(itemIds: readonly string[]): Promise<ReadonlyMap<string, string | null>>;
  /** The items of this device a relation may point to (of `targetTypeId`, or any), matching `query` or most recently changed, without `exclude`. */
  relationCandidates(targetTypeId: string | null, query: string, exclude: readonly string[]): Promise<ReadonlyArray<{ readonly id: string; readonly title: string }>>;
  remindersOf(itemId: string): Promise<readonly SaveSphereReminder[]>;
  /** The reminders due now on this device (the replica's portable `dueReminders`: quiet hours applied, trashed items left out) and the instant it read them at. */
  dueReminders(): Promise<{ readonly reminders: readonly SaveSphereReminder[]; readonly now: string }>;
  createReminder(itemId: string, at: string): Promise<void>;
  updateReminder(id: string, state: ReminderState, snoozedUntil?: string | null): Promise<void>;
  deleteReminder(id: string): Promise<void>;
  journalEntries(from: string, to: string): Promise<ReadonlyArray<{ readonly id: string; readonly date: string; readonly period: 'day' | 'week' }>>;
  onThisDay(today: string): Promise<ReadonlyArray<{ readonly id: string; readonly date: string; readonly yearsAgo: number }>>;
  openJournal(period: 'day' | 'week', localDate: string): Promise<{ readonly itemId: string; readonly created: boolean; readonly restored: boolean }>;
  decks(tz: string): Promise<readonly DeckRow[]>;
  queue(deckId: string | null, tz: string): Promise<QueueResult>;
  review(itemId: string, ordinal: number, rating: 1 | 2 | 3 | 4, durationMs: number): Promise<void>;
  undoReview(itemId: string, ordinal: number): Promise<void>;
  views(): Promise<{ readonly views: readonly ViewRecord[]; readonly searches: readonly SavedSearchRecord[] }>;
  evaluateView(viewId: string, request?: ReplicaEvaluateRequest): Promise<ReplicaQueryResult>;
  evaluateSavedSearch(searchId: string, request?: ReplicaEvaluateRequest): Promise<ReplicaQueryResult>;
  /** The definitions the views can show (every type's), for the column headings. */
  defsOf(typeIds: readonly string[]): Promise<readonly PropertyDefRecord[]>;
}

async function run<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (error) { throw mapStructureError(error); }
}

const TITLES_MAX = 40;
const CANDIDATES_MAX = 20;
const CANDIDATE_PAGE = 500;
const CANDIDATE_PAGES = 4;

export function createStructurePort(replica: ReplicaForStructure): StructurePort {
  const edits = replica.structureEdits;
  const reads = replica.structureReads;
  return {
    available: true,
    agenda: (tz) => run(() => reads.taskAgenda({ tz })),
    completeTask: (taskId, tz) => run(async () => { const done = await edits.completeTask(taskId, { tz }); return { completionId: done.completion.id, advanced: done.advanced }; }),
    undoComplete: (taskId, completionId) => run(async () => { await edits.undoCompleteTask(taskId, completionId); }),
    skipTask: (taskId, tz) => run(async () => { await edits.skipTask(taskId, { tz }); }),
    undoSkip: (taskId) => run(async () => { await edits.undoSkipTask(taskId); }),
    createTask: (title, writes) => run(async () => {
      const task = await replica.createItem({ type: 'task', title });
      for (const write of writes) await edits.setProperty(task.id, write.propertyId, write.value);
      return task.id;
    }),
    itemProperties: (itemId) => run(async () => {
      const item = await replica.getItem(itemId);
      if (item === null) throw new StructureUiError('not-found', 'That item is not on this device any more.', 'unknown-item');
      const typeId = item.typeId ?? `builtin:${item.type}`;
      const [defs, stored] = await Promise.all([replica.listPropertyDefs(typeId), replica.listItemProperties([itemId])]);
      const values = new Map<string, { value: ReplicaPropertyValue; revision: number }>();
      for (const entry of stored) values.set(entry.propertyId, { value: entry.value as ReplicaPropertyValue, revision: entry.revision });
      return { item, typeId, defs, values };
    }),
    setProperty: (itemId, propertyId, value) => run(async () => { if (value === null) await edits.clearProperty(itemId, propertyId); else await edits.setProperty(itemId, propertyId, value); }),
    titlesOf: (itemIds) => run(async () => {
      const out = new Map<string, string | null>();
      for (const id of itemIds.slice(0, TITLES_MAX)) { const item = await replica.getItem(id); out.set(id, item === null || item.trashedAt !== null ? null : item.title); }
      return out;
    }),
    relationCandidates: (targetTypeId, query, exclude) => run(async () => {
      const skip = new Set(exclude);
      const out: { id: string; title: string }[] = [];
      const take = (items: readonly ReplicaItem[]): void => {
        for (const item of items) {
          if (out.length >= CANDIDATES_MAX) return;
          if (skip.has(item.id) || item.trashedAt !== null || item.conflictOf !== null || (targetTypeId !== null && (item.typeId ?? `builtin:${item.type}`) !== targetTypeId)) continue;
          out.push({ id: item.id, title: item.title });
        }
      };
      const type = targetTypeId?.startsWith('builtin:') === true ? targetTypeId.slice('builtin:'.length) as ReplicaItemType : undefined;
      if (query.trim() !== '') {
        take((await replica.search(query.trim(), { limit: 50, ...(type === undefined ? {} : { type }) })).results.map(hit => hit.item));
        return out;
      }
      for (let page = 0; page < CANDIDATE_PAGES && out.length < CANDIDATES_MAX; page++) {
        const items = await replica.listItems({ limit: CANDIDATE_PAGE, offset: page * CANDIDATE_PAGE, ...(type === undefined ? {} : { type }) });
        take(items);
        if (items.length < CANDIDATE_PAGE) break;
      }
      return out;
    }),
    remindersOf: (itemId) => run(() => reads.listReminders({ itemId })),
    dueReminders: () => run(() => reads.dueReminders()),
    createReminder: (itemId, at) => run(async () => { await edits.createReminder(itemId, at); }),
    updateReminder: (id, state, snoozedUntil) => run(async () => { await edits.updateReminder(id, snoozedUntil === undefined ? { state } : { state, snoozedUntil }); }),
    deleteReminder: (id) => run(async () => { await edits.deleteReminder(id); }),
    journalEntries: (from, to) => run(() => reads.journalEntries({ from, to })),
    onThisDay: (today) => run(() => reads.journalOnThisDay({ today })),
    openJournal: (period, localDate) => run(async () => { const opened = await edits.openJournal(period, localDate); return { itemId: opened.itemId, created: opened.created, restored: opened.restored }; }),
    decks: (tz) => run(() => reads.listDecks({ tz })),
    queue: (deckId, tz) => run(() => reads.cardQueue({ tz, ...(deckId === null ? {} : { deckId }) })),
    review: (itemId, ordinal, rating, durationMs) => run(async () => { await edits.reviewCard(itemId, ordinal, rating, durationMs); }),
    undoReview: (itemId, ordinal) => run(async () => { await edits.undoReviewCard(itemId, ordinal); }),
    views: () => run(async () => ({ views: await replica.listViews(), searches: await replica.listSavedSearches() })),
    evaluateView: (viewId, request) => run(() => replica.evaluateView(viewId, request)),
    evaluateSavedSearch: (searchId, request) => run(() => replica.evaluateSavedSearch(searchId, request)),
    defsOf: (typeIds) => run(async () => (await Promise.all(typeIds.map(typeId => replica.listPropertyDefs(typeId)))).flat()),
  };
}

/** The port of a screen with no SaveSphere runtime: every call rejects `unavailable`. */
export function unavailablePort(): StructurePort {
  const reject = (): Promise<never> => Promise.reject(new StructureUiError('unavailable', STRUCTURE_UNAVAILABLE));
  return {
    available: false, relationCandidates: reject, agenda: reject, completeTask: reject, undoComplete: reject, skipTask: reject, undoSkip: reject, createTask: reject, itemProperties: reject, setProperty: reject, titlesOf: reject,
    remindersOf: reject, dueReminders: reject, createReminder: reject, updateReminder: reject, deleteReminder: reject, journalEntries: reject, onThisDay: reject, openJournal: reject, decks: reject, queue: reject, review: reject,
    undoReview: reject, views: reject, evaluateView: reject, evaluateSavedSearch: reject, defsOf: reject,
  };
}
