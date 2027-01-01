import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mock = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => unknown>() }));
vi.mock('electron', () => ({
  app: { getPath: () => 'C:/ud', isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => mock.handlers.set(channel, handler) },
}));

import type { AgentEvent, SaveSphereAgentMethod } from '@dude-devtools/contracts';
import { SAVESPHERE_AGENT_METHODS, SAVESPHERE_METHODS } from '@dude-devtools/contracts';
import type { DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import { registerSaveSphereHandlers } from './savesphere-bridge';

const own = { id: 'own', send: vi.fn(), isDestroyed: () => false };
const foreign = { id: 'foreign' };
const window = { webContents: own, isDestroyed: () => false } as any;

type Handler = (event: { sender: unknown }, ...args: unknown[]) => Promise<any>;
const call = (channel: string, sender: unknown, ...args: unknown[]) => (mock.handlers.get(channel) as Handler)({ sender }, ...args);
const b64 = (n: number): string => Buffer.alloc(n, 1).toString('base64');

interface Case { channel: string; method: SaveSphereAgentMethod; args: unknown[]; params: unknown; invalid: unknown[][] }
const VALID = {
  status: { channel: 'dude:savesphere:status', method: 'savesphere.status', args: [], params: {}, invalid: [[{}], [1]] },
  enable: { channel: 'dude:savesphere:enable', method: 'savesphere.enable', args: [{ budgetBytes: 512 * 1024 ** 2 }], params: { budgetBytes: 512 * 1024 ** 2 }, invalid: [[], [{ budgetBytes: 0 }], [{ budgetBytes: '1' }], [{ extra: 1 }], [{}, {}]] },
  confirm: { channel: 'dude:savesphere:confirm', method: 'savesphere.confirm', args: [{}], params: {}, invalid: [[], [{ budgetBytes: -5 }], ['x']] },
  disable: { channel: 'dude:savesphere:disable', method: 'savesphere.disable', args: [], params: {}, invalid: [[{}], ['x']] },
  wipe: { channel: 'dude:savesphere:wipe', method: 'savesphere.wipe', args: [{ discardPending: true }], params: { discardPending: true }, invalid: [[], [{ discardPending: 1 }], [{ path: 'C:/Windows' }], [true]] },
  getBudget: { channel: 'dude:savesphere:budget:get', method: 'savesphere.budget.get', args: [], params: {}, invalid: [[{}]] },
  setBudget: { channel: 'dude:savesphere:budget:set', method: 'savesphere.budget.set', args: [{ budgetBytes: 1024 ** 3 }], params: { budgetBytes: 1024 ** 3 }, invalid: [[], [{}], [{ budgetBytes: 1.5 }], [{ budgetBytes: Infinity }], [1024]] },
  syncNow: { channel: 'dude:savesphere:syncNow', method: 'savesphere.syncNow', args: [], params: {}, invalid: [[{}]] },
  listItems: { channel: 'dude:savesphere:items:list', method: 'savesphere.items.list', args: [{ filter: { tag: 'a', limit: 10 } }], params: { filter: { tag: 'a', limit: 10 } }, invalid: [[], [{ filter: { limit: 501 } }], [{ filter: { type: 'credential' } }], [{ filter: [] }], [{ filter: { collectionId: '../x' } }]] },
  getItem: { channel: 'dude:savesphere:items:get', method: 'savesphere.items.get', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{}], [{ itemId: '../x' }], [{ itemId: 'n1', extra: 1 }], ['n1']] },
  searchItems: { channel: 'dude:savesphere:items:search', method: 'savesphere.items.search', args: [{ q: 'hello' }], params: { q: 'hello' }, invalid: [[], [{}], [{ q: 'x'.repeat(257) }], [{ q: 'x', options: { limit: 51 } }], [{ q: 5 }]] },
  listNeedsReview: { channel: 'dude:savesphere:items:needsReview', method: 'savesphere.items.needsReview', args: [{ limit: 5 }], params: { limit: 5 }, invalid: [[], [{ limit: 0 }], [{ limit: 501 }]] },
  listTags: { channel: 'dude:savesphere:tags:list', method: 'savesphere.tags.list', args: [], params: {}, invalid: [[{}]] },
  listCollections: { channel: 'dude:savesphere:collections:list', method: 'savesphere.collections.list', args: [{ includeTrashed: true }], params: { includeTrashed: true }, invalid: [[], [{ includeTrashed: 'y' }]] },
  listCollectionMembers: { channel: 'dude:savesphere:collections:members', method: 'savesphere.collections.members', args: [{ collectionId: 'c1', pageSize: 50 }], params: { collectionId: 'c1', pageSize: 50 }, invalid: [[], [{}], [{ collectionId: '../x' }], [{ collectionId: 'c1', pageSize: 201 }], [{ collectionId: 'c1', searchMode: 'fts' }]] },
  countCollectionMembers: { channel: 'dude:savesphere:collections:counts', method: 'savesphere.collections.counts', args: [], params: {}, invalid: [[{}], ['x']] },
  listViews: { channel: 'dude:savesphere:views:list', method: 'savesphere.views.list', args: [{ includeDeleted: true }], params: { includeDeleted: true }, invalid: [[], [{ includeDeleted: 'y' }], [{ extra: 1 }]] },
  listSavedSearches: { channel: 'dude:savesphere:savedSearches:list', method: 'savesphere.savedSearches.list', args: [{}], params: {}, invalid: [[], [{ includeDeleted: 1 }]] },
  evaluateView: { channel: 'dude:savesphere:views:evaluate', method: 'savesphere.views.evaluate', args: [{ viewId: 'v1', pageSize: 20, searchMode: 'fts' }], params: { viewId: 'v1', pageSize: 20, searchMode: 'fts' }, invalid: [[], [{ viewId: '' }], [{ viewId: 'v1', pageSize: 0 }], [{ viewId: 'v1', searchMode: 'vector' }], [{ viewId: 'v1', cursor: 5 }]] },
  evaluateSavedSearch: { channel: 'dude:savesphere:savedSearches:evaluate', method: 'savesphere.savedSearches.evaluate', args: [{ savedSearchId: 's1', searchMode: 'hybrid' }], params: { savedSearchId: 's1', searchMode: 'hybrid' }, invalid: [[], [{ savedSearchId: '../x' }], [{ savedSearchId: 's1', pageSize: 201 }]] },
  evaluateQuery: { channel: 'dude:savesphere:query:evaluate', method: 'savesphere.query.evaluate', args: [{ query: { text: 'x', pageSize: 10 } }], params: { query: { text: 'x', pageSize: 10 } }, invalid: [[], [{}], [{ query: [] }], [{ query: { bogus: 1 } }], [{ query: {}, searchMode: 'x' }]] },
  listItemTypes: { channel: 'dude:savesphere:types:list', method: 'savesphere.types.list', args: [{ includeDeleted: true }], params: { includeDeleted: true }, invalid: [[], [{ includeDeleted: 'y' }]] },
  listPropertyDefs: { channel: 'dude:savesphere:properties:defs', method: 'savesphere.properties.defs', args: [{ typeId: 'builtin:task' }], params: { typeId: 'builtin:task' }, invalid: [[], [{}], [{ typeId: '../x y' }], [{ typeId: 'builtin:task', includeDeleted: 1 }]] },
  listItemProperties: { channel: 'dude:savesphere:properties:list', method: 'savesphere.properties.list', args: [{ itemIds: ['n1'] }], params: { itemIds: ['n1'] }, invalid: [[], [{ itemIds: [] }], [{ itemIds: ['../x'] }]] },
  setProperty: { channel: 'dude:savesphere:properties:set', method: 'savesphere.properties.set', args: [{ itemId: 't1', propertyId: 'builtin:task:due', value: '2026-12-20' }], params: { itemId: 't1', propertyId: 'builtin:task:due', value: '2026-12-20' }, invalid: [[], [{ itemId: 't1', propertyId: 'builtin:task:due' }], [{ itemId: 't1', propertyId: 'p', value: { a: 1 } }], [{ itemId: '../x', propertyId: 'p', value: 1 }], [{ itemId: 't1', propertyId: 'p', value: Number.NaN }]] },
  clearProperty: { channel: 'dude:savesphere:properties:clear', method: 'savesphere.properties.clear', args: [{ itemId: 't1', propertyId: 'builtin:task:due' }], params: { itemId: 't1', propertyId: 'builtin:task:due' }, invalid: [[], [{ itemId: 't1' }], [{ itemId: 't1', propertyId: 'a b' }]] },
  completeTask: { channel: 'dude:savesphere:tasks:complete', method: 'savesphere.tasks.complete', args: [{ taskId: 't1', tz: 'Europe/Paris' }], params: { taskId: 't1', tz: 'Europe/Paris' }, invalid: [[], [{}], [{ taskId: 't1', tz: 'not a zone' }], [{ taskId: 't1', at: 'x' }]] },
  undoCompleteTask: { channel: 'dude:savesphere:tasks:undoComplete', method: 'savesphere.tasks.undoComplete', args: [{ taskId: 't1', completionId: 'c1' }], params: { taskId: 't1', completionId: 'c1' }, invalid: [[], [{ taskId: 't1' }], [{ taskId: 't1', completionId: '../x' }]] },
  skipTask: { channel: 'dude:savesphere:tasks:skip', method: 'savesphere.tasks.skip', args: [{ taskId: 't1' }], params: { taskId: 't1' }, invalid: [[], [{ taskId: '' }]] },
  undoSkipTask: { channel: 'dude:savesphere:tasks:undoSkip', method: 'savesphere.tasks.undoSkip', args: [{ taskId: 't1' }], params: { taskId: 't1' }, invalid: [[], [{ taskId: 't1', extra: 1 }]] },
  taskAgenda: { channel: 'dude:savesphere:tasks:agenda', method: 'savesphere.tasks.agenda', args: [{ tz: 'UTC', limit: 20 }], params: { tz: 'UTC', limit: 20 }, invalid: [[], [{ limit: 0 }], [{ limit: 501 }], [{ tz: 5 }]] },
  listTaskCompletions: { channel: 'dude:savesphere:tasks:completions', method: 'savesphere.tasks.completions', args: [{ taskId: 't1', limit: 10 }], params: { taskId: 't1', limit: 10 }, invalid: [[], [{ taskId: 't1', limit: 1001 }], [{ limit: 5 }]] },
  createReminder: { channel: 'dude:savesphere:reminders:create', method: 'savesphere.reminders.create', args: [{ itemId: 'n1', at: '2026-12-20T09:00:00.000Z' }], params: { itemId: 'n1', at: '2026-12-20T09:00:00.000Z' }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', at: 'soon' }]] },
  updateReminder: { channel: 'dude:savesphere:reminders:update', method: 'savesphere.reminders.update', args: [{ id: 'rem:n1:due:0', state: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' }], params: { id: 'rem:n1:due:0', state: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' }, invalid: [[], [{ id: 'r1' }], [{ id: 'r1', state: 'gone' }], [{ id: 'r 1', state: 'fired' }], [{ id: 'r1', state: 'snoozed', snoozedUntil: 'later' }]] },
  deleteReminder: { channel: 'dude:savesphere:reminders:delete', method: 'savesphere.reminders.delete', args: [{ id: 'r1' }], params: { id: 'r1' }, invalid: [[], [{ id: '../x' }]] },
  listReminders: { channel: 'dude:savesphere:reminders:list', method: 'savesphere.reminders.list', args: [{ itemId: 'n1', state: 'pending' }], params: { itemId: 'n1', state: 'pending' }, invalid: [[], [{ state: 'gone' }], [{ itemId: '../x' }]] },
  dueReminders: { channel: 'dude:savesphere:reminders:due', method: 'savesphere.reminders.due', args: [], params: {}, invalid: [[{}], ['x']] },
  openJournal: { channel: 'dude:savesphere:journal:open', method: 'savesphere.journal.open', args: [{ period: 'day', localDate: '2026-12-14' }], params: { period: 'day', localDate: '2026-12-14' }, invalid: [[], [{ period: 'month', localDate: '2026-12-14' }], [{ period: 'day', localDate: '14/12/2026' }], [{ period: 'day' }]] },
  listJournalEntries: { channel: 'dude:savesphere:journal:entries', method: 'savesphere.journal.entries', args: [{ from: '2026-12-01', to: '2026-12-31' }], params: { from: '2026-12-01', to: '2026-12-31' }, invalid: [[], [{ from: '2026-12-01' }], [{ from: 'a', to: 'b' }]] },
  journalOnThisDay: { channel: 'dude:savesphere:journal:onThisDay', method: 'savesphere.journal.onThisDay', args: [{ today: '2026-12-14', maxYears: 5 }], params: { today: '2026-12-14', maxYears: 5 }, invalid: [[], [{ today: 'x' }], [{ today: '2026-12-14', maxYears: 101 }]] },
  listDecks: { channel: 'dude:savesphere:cards:decks', method: 'savesphere.cards.decks', args: [{ tz: 'UTC' }], params: { tz: 'UTC' }, invalid: [[], [{ tz: 7 }], [{ deckId: 'c1' }]] },
  cardQueue: { channel: 'dude:savesphere:cards:queue', method: 'savesphere.cards.queue', args: [{ deckId: 'c1', limit: 20 }], params: { deckId: 'c1', limit: 20 }, invalid: [[], [{ deckId: '../x' }], [{ limit: 0 }], [{ limit: 501 }]] },
  reviewCard: { channel: 'dude:savesphere:cards:review', method: 'savesphere.cards.review', args: [{ itemId: 'f1', ordinal: 0, rating: 3, durationMs: 1200 }], params: { itemId: 'f1', ordinal: 0, rating: 3, durationMs: 1200 }, invalid: [[], [{ itemId: 'f1', ordinal: 0 }], [{ itemId: 'f1', ordinal: 0, rating: 5 }], [{ itemId: 'f1', ordinal: 99, rating: 3 }], [{ itemId: 'f1', ordinal: 0, rating: 3, durationMs: -1 }]] },
  setResurface: { channel: 'dude:savesphere:resurface:set', method: 'savesphere.resurface.set', args: [{ itemId: 'n1', action: 'dismiss' }], params: { itemId: 'n1', action: 'dismiss' }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', action: 'snooze' }], [{ itemId: 'n1', action: 'never', until: '2027-01-01T00:00:00.000Z' }]] },
  listComments: { channel: 'dude:savesphere:comments:list', method: 'savesphere.comments.list', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{}], [{ itemId: '../x' }], [{ itemId: 'n1', extra: 1 }]] },
  createComment: { channel: 'dude:savesphere:comments:create', method: 'savesphere.comments.create', args: [{ itemId: 'n1', anchor: { kind: 'item' }, body: 'Hi' }], params: { itemId: 'n1', anchor: { kind: 'item' }, body: 'Hi' }, invalid: [[], [{ itemId: 'n1', body: 'Hi' }], [{ itemId: 'n1', anchor: { kind: 'other' }, body: 'Hi' }], [{ itemId: 'n1', anchor: { kind: 'item' }, body: ' ' }]] },
  replyToComment: { channel: 'dude:savesphere:comments:reply', method: 'savesphere.comments.reply', args: [{ itemId: 'n1', threadId: 't1', body: 'Hi' }], params: { itemId: 'n1', threadId: 't1', body: 'Hi' }, invalid: [[], [{ itemId: 'n1', body: 'Hi' }], [{ itemId: 'n1', threadId: 't1', body: 'x'.repeat(10_001) }]] },
  resolveComment: { channel: 'dude:savesphere:comments:setResolved', method: 'savesphere.comments.setResolved', args: [{ itemId: 'n1', threadId: 't1', resolved: true }], params: { itemId: 'n1', threadId: 't1', resolved: true }, invalid: [[], [{ itemId: 'n1', threadId: 't1' }], [{ itemId: 'n1', threadId: 't1', resolved: 1 }]] },
  editComment: { channel: 'dude:savesphere:comments:edit', method: 'savesphere.comments.edit', args: [{ itemId: 'n1', commentId: 'c1', body: 'Hi' }], params: { itemId: 'n1', commentId: 'c1', body: 'Hi' }, invalid: [[], [{ itemId: 'n1', body: 'Hi' }], [{ itemId: 'n1', commentId: 'c1', body: '' }]] },
  deleteComment: { channel: 'dude:savesphere:comments:delete', method: 'savesphere.comments.delete', args: [{ itemId: 'n1', commentId: 'c1' }], params: { itemId: 'n1', commentId: 'c1' }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', commentId: '../x' }]] },
  listShareMarks: { channel: 'dude:savesphere:marks:list', method: 'savesphere.marks.list', args: [{ kind: 'item', ids: ['n1'] }], params: { kind: 'item', ids: ['n1'] }, invalid: [[], [{}], [{ kind: 'vault' }], [{ kind: 'item', ids: [] }], [{ kind: 'item', ids: ['../x'] }]] },
  undoCardReview: { channel: 'dude:savesphere:cards:undoReview', method: 'savesphere.cards.undoReview', args: [{ itemId: 'f1', ordinal: 0 }], params: { itemId: 'f1', ordinal: 0 }, invalid: [[], [{ itemId: 'f1' }], [{ itemId: 'f1', ordinal: 1.5 }]] },
  listInbox: { channel: 'dude:savesphere:inbox:list', method: 'savesphere.inbox.list', args: [{ tab: 'needs-review', type: 'bookmark', snoozed: 'only', limit: 20, cursor: 'abc' }], params: { tab: 'needs-review', type: 'bookmark', snoozed: 'only', limit: 20, cursor: 'abc' }, invalid: [[{ tab: 'other' }], [{ type: 'canvas' }], [{ snoozed: 'maybe' }], [{ limit: 0 }], [{ limit: 201 }], [{ from: 'x' }], [{ cursor: '' }], [{ extra: 1 }]] },
  inboxCount: { channel: 'dude:savesphere:inbox:count', method: 'savesphere.inbox.count', args: [], params: {}, invalid: [[{}], ['x']] },
  triageInbox: {
    channel: 'dude:savesphere:inbox:triage', method: 'savesphere.inbox.triage', args: [{ itemIds: ['n1', 'n2', 'n1'], action: 'snooze', until: '2026-12-20T08:00:00.000Z' }], params: { itemIds: ['n1', 'n2'], action: 'snooze', until: '2026-12-20T08:00:00.000Z' },
    invalid: [[], [{ itemIds: [], action: 'done' }], [{ itemIds: ['n1'] }], [{ itemIds: ['n1'], action: 'purge' }], [{ itemIds: ['../x'], action: 'done' }], [{ itemIds: Array.from({ length: 201 }, (_, i) => `n${i}`), action: 'done' }],
      [{ itemIds: ['n1'], action: 'file', collectionId: '../x' }], [{ itemIds: ['n1'], action: 'tag', tags: [] }], [{ itemIds: ['n1'], action: 'tag', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }], [{ itemIds: ['n1'], action: 'snooze', until: 'soon' }], [{ itemIds: ['n1'], action: 'done', typeId: 'task' }]],
  },
  graphLocal: { channel: 'dude:savesphere:graph:local', method: 'savesphere.graph.local', args: [{ itemId: 'n1', depth: 2 }], params: { itemId: 'n1', depth: 2 }, invalid: [[], [{}], [{ itemId: '../x' }], [{ itemId: 'n1', depth: 4 }], [{ itemId: 'n1', depth: '2' }], [{ itemId: 'n1', extra: 1 }]] },
  graphGlobal: { channel: 'dude:savesphere:graph:global', method: 'savesphere.graph.global', args: [{ types: ['note'], tags: ['a b'], showOrphans: true }], params: { types: ['note'], tags: ['a b'], showOrphans: true }, invalid: [[], [{ types: 'note' }], [{ collectionIds: ['../x'] }], [{ expand: Array.from({ length: 201 }, (_, i) => `c${i}`) }], [{ tags: ['x'.repeat(129)] }], [{ q: 'x'.repeat(257) }], [{ from: 5 }], [{ showOrphans: 'yes' }], [{ limit: 1 }], [JSON.parse('{"__proto__":{"q":"x"}}')]] },
  listLinks: { channel: 'dude:savesphere:links:list', method: 'savesphere.links.list', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{ itemId: '' }]] },
  listBacklinks: { channel: 'dude:savesphere:backlinks:list', method: 'savesphere.backlinks.list', args: [{ itemId: 'n1', includeTrashed: false }], params: { itemId: 'n1', includeTrashed: false }, invalid: [[], [{ itemId: 'n1', includeTrashed: 1 }]] },
  listAttachments: { channel: 'dude:savesphere:attachments:list', method: 'savesphere.attachments.list', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{ itemId: 5 }]] },
  createItem: { channel: 'dude:savesphere:items:create', method: 'savesphere.items.create', args: [{ title: 'T', tags: ['a'] }], params: { title: 'T', tags: ['a'] }, invalid: [[], [{ type: 'journal' }], [{ title: 'x'.repeat(301) }], [{ tags: 'a' }], [{ collectionIds: ['../x'] }]] },
  editItem: { channel: 'dude:savesphere:items:edit', method: 'savesphere.items.edit', args: [{ itemId: 'n1', patch: { pinned: true } }], params: { itemId: 'n1', patch: { pinned: true } }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', patch: {} }], [{ itemId: 'n1', patch: { type: 'file' } }], [{ itemId: 'n1', patch: { title: 5 } }]] },
  trashItem: { channel: 'dude:savesphere:items:trash', method: 'savesphere.items.trash', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{ itemId: '../x' }], [{ itemId: 'n1' }, 1]] },
  restoreItem: { channel: 'dude:savesphere:items:restore', method: 'savesphere.items.restore', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{ itemId: '' }]] },
  readDoc: { channel: 'dude:savesphere:doc:read', method: 'savesphere.doc.read', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{ itemId: 'n1/../x' }], [{ itemId: 'c1', docId: 'canvas:c2' }], [{ itemId: 'c1', docId: 'pdf-annotations:c1' }], [{ docId: 'canvas:c1' }]] },
  ensureAnnotationLayer: { channel: 'dude:savesphere:annotations:ensure', method: 'savesphere.annotations.ensure', args: [{ itemId: 'n1', attachmentId: 'a1' }], params: { itemId: 'n1', attachmentId: 'a1' }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', attachmentId: '../x' }], [{ itemId: 'n1', attachmentId: 'a1', docId: 'canvas:n1' }]] },
  addAttachment: { channel: 'dude:savesphere:attachments:add', method: 'savesphere.attachments.add', args: [{ itemId: 'n1', uploadId: 'u1' }], params: { itemId: 'n1', uploadId: 'u1' }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', uploadId: '../x' }], [{ itemId: 'n1', uploadId: 'u1', path: 'C:/x' }]] },
  resolveReview: { channel: 'dude:savesphere:items:resolveReview', method: 'savesphere.items.resolveReview', args: [{ itemId: 'n1' }], params: { itemId: 'n1' }, invalid: [[], [{}], [{ itemId: '../x' }]] },
  createCollection: { channel: 'dude:savesphere:collections:create', method: 'savesphere.collections.create', args: [{ name: 'Work', parentId: null }], params: { name: 'Work', parentId: null }, invalid: [[], [{ name: 'Work' }], [{ name: '', parentId: null }], [{ name: 'x'.repeat(1001), parentId: null }], [{ name: 'a', parentId: '../x' }]] },
  updateCollection: { channel: 'dude:savesphere:collections:update', method: 'savesphere.collections.update', args: [{ id: 'c1', parentId: null }], params: { id: 'c1', parentId: null }, invalid: [[], [{ id: 'c1' }], [{ id: 'c1', name: 5 }], [{ id: '../x', name: 'n' }], [{ id: 'c1', name: 'n', sort: 1 }]] },
  setCollectionTrashed: { channel: 'dude:savesphere:collections:setTrashed', method: 'savesphere.collections.setTrashed', args: [{ id: 'c1', trashed: true }], params: { id: 'c1', trashed: true }, invalid: [[], [{ id: 'c1' }], [{ id: 'c1', trashed: 'yes' }]] },
  createLink: { channel: 'dude:savesphere:links:create', method: 'savesphere.links.create', args: [{ fromItemId: 'a', toItemId: 'b', kind: 'source', label: null }], params: { fromItemId: 'a', toItemId: 'b', kind: 'source', label: null }, invalid: [[], [{ fromItemId: 'a', toItemId: 'b', kind: 'wikilink', label: null }], [{ fromItemId: 'a', toItemId: '../x', kind: 'related', label: null }], [{ fromItemId: 'a', toItemId: 'b', kind: 'related', label: '' }], [{ fromItemId: 'a', toItemId: 'b', kind: 'source', label: null, toBlockId: '../x' }]] },
  updateLink: { channel: 'dude:savesphere:links:update', method: 'savesphere.links.update', args: [{ linkId: 'l1', label: 'x' }], params: { linkId: 'l1', label: 'x' }, invalid: [[], [{ linkId: 'l1' }], [{ linkId: 'l1', label: 5 }]] },
  removeLink: { channel: 'dude:savesphere:links:remove', method: 'savesphere.links.remove', args: [{ linkId: 'l1' }], params: { linkId: 'l1' }, invalid: [[], [{}], [{ linkId: '../x' }], [{ linkId: 'l1', all: true }]] },
  appendDocUpdate: {
    channel: 'dude:savesphere:doc:append', method: 'savesphere.doc.append', args: [{ itemId: 'n1', update: b64(10), opId: 'op-1' }], params: { itemId: 'n1', update: b64(10), opId: 'op-1' },
    invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', docId: 'note-body:n1', update: b64(1) }], [{ itemId: 'n1', update: '' }], [{ itemId: 'n1', update: 'not base64!' }], [{ itemId: 'n1', update: b64(256 * 1024 + 1) }], [{ itemId: 'n1', update: b64(1), opId: '../x' }],
      [{ itemId: 'n1', update: b64(1), derived: { passages: [], links: [{}] } }], [{ itemId: 'n1', update: b64(1), derived: { passages: Array.from({ length: 10_001 }, () => ({ blockId: 'b', kind: 'p', text: 't' })), links: [] } }]],
  },
  setDerived: { channel: 'dude:savesphere:doc:setDerived', method: 'savesphere.doc.setDerived', args: [{ itemId: 'n1', derived: { passages: [], links: [] } }], params: { itemId: 'n1', derived: { passages: [], links: [] } }, invalid: [[], [{ itemId: 'n1' }], [{ itemId: 'n1', derived: {} }], [{ itemId: 'n1', docId: 'canvas:n2', derived: { passages: [], links: [] } }]] },
  listStaleDerived: { channel: 'dude:savesphere:doc:stale', method: 'savesphere.doc.stale', args: [], params: {}, invalid: [[{}]] },
  getSaveStates: { channel: 'dude:savesphere:saveStates', method: 'savesphere.saveStates', args: [{ itemIds: ['n1'] }], params: { itemIds: ['n1'] }, invalid: [[], [{ itemIds: [] }], [{ itemIds: ['../x'] }], [{ itemIds: Array.from({ length: 201 }, (_, i) => `i${i}`) }]] },
  listOps: { channel: 'dude:savesphere:ops:list', method: 'savesphere.ops.list', args: [{ states: ['rejected'] }], params: { states: ['rejected'] }, invalid: [[], [{ states: [] }], [{ states: ['done'] }]] },
  dismissOp: { channel: 'dude:savesphere:ops:dismiss', method: 'savesphere.ops.dismiss', args: [{ opId: 'op-1' }], params: { opId: 'op-1' }, invalid: [[], [{ opId: '' }], [{ opId: 5 }]] },
  readAttachment: { channel: 'dude:savesphere:attachments:read', method: 'savesphere.attachments.read', args: [{ attachmentId: 'a1', start: 0, length: 100 }], params: { attachmentId: 'a1', start: 0, length: 100 }, invalid: [[], [{ attachmentId: 'a1', length: 0 }], [{ attachmentId: 'a1', start: -1 }], [{ attachmentId: '../x' }], [{ path: 'C:/x' }]] },
  notifyStatus: { channel: 'dude:savesphere:notify:status', method: 'savesphere.notify.status', args: [], params: {}, invalid: [[{}], [1], ['x']] },
// `uploadAttachmentPiece` takes a File, so it has its own handler (`savesphere-attach-bridge.ts`).
} satisfies Record<Exclude<keyof DesktopSaveSphereBridge, 'onStatusChanged' | 'onChanged' | 'uploadAttachmentPiece'>, Case>;

function fakeHost(handler: (method: string, params: unknown, options?: unknown) => unknown = () => ({ ok: true })) {
  const calls: Array<{ method: string; params: unknown; options?: any }> = [];
  const listeners = new Set<(e: AgentEvent) => void>();
  const host = {
    call: async (method: string, params: unknown, options?: unknown) => {
      calls.push({ method, params, options });
      const out = handler(method, params, options);
      if (out instanceof Error) throw out;
      return out;
    },
    onEvent: (l: (e: AgentEvent) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  } as unknown as DeviceStoreHost;
  return { host, calls, push: (frame: unknown) => listeners.forEach((l) => l(frame as AgentEvent)) };
}

describe('savesphere bridge', () => {
  let ctx: ReturnType<typeof fakeHost>;
  const setup = (handler?: (method: string, params: unknown) => unknown) => {
    mock.handlers.clear();
    own.send.mockClear();
    ctx = fakeHost(handler);
    registerSaveSphereHandlers(window, () => ctx.host);
  };
  beforeEach(() => setup());

  it('registers exactly one channel per bridge method, and the table and the cases agree', () => {
    expect([...mock.handlers.keys()].sort()).toEqual(Object.values(VALID).map((v) => v.channel).sort());
    expect(Object.values(VALID).map((v) => v.method).sort()).toEqual([...SAVESPHERE_AGENT_METHODS].sort());
    for (const v of Object.values(VALID)) expect(SAVESPHERE_METHODS[v.method].channel).toBe(v.channel);
  });

  it('has a preload line for every channel and both pushes, and no channel the table does not name', () => {
    const preload = readFileSync(resolve(__dirname, 'savesphere-renderer-bridge.ts'), 'utf-8');
    for (const v of Object.values(VALID)) {
      const channel = v.channel.replace('dude:savesphere', '${namespace}');
      expect(preload, v.channel).toContain('ipcRenderer.invoke(`' + channel + '`');
    }
    expect(preload).toContain('ipcRenderer.on(`${namespace}:statusChanged`');
    expect(preload).toContain('ipcRenderer.on(`${namespace}:changed`');
    // Milestone 1040: the push main sends when a reminder toast is clicked (a validated path; `savesphere-notify-toasts.ts` sends it)
    expect(preload).toContain('ipcRenderer.on(`${namespace}:notify:open`');
    const used = [...preload.matchAll(/`\$\{namespace\}(:[A-Za-z:]+)`/g)].map((m) => 'dude:savesphere' + m[1]);
    const allowed = new Set([...Object.values(VALID).map((v) => v.channel), 'dude:savesphere:statusChanged', 'dude:savesphere:changed', 'dude:savesphere:notify:open', 'dude:savesphere:attach:piece']);
    for (const channel of used) expect(allowed.has(channel), channel).toBe(true);
  });

  it('every handler checks the sender', () => {
    const source = readFileSync(resolve(__dirname, 'savesphere-bridge.ts'), 'utf-8');
    expect(source.match(/ipcMain\.handle\(/g)).toHaveLength(1);
    expect(source.indexOf('own(event.sender)')).toBeGreaterThan(source.indexOf('ipcMain.handle('));
    expect(source.indexOf('own(event.sender)')).toBeLessThan(source.indexOf('definition.parse'));
  });

  it.each(Object.entries(VALID))('%s rejects a foreign sender before the agent', async (_name, v) => {
    expect(await call(v.channel, foreign, ...v.args)).toEqual({ ok: false, error: { code: 'forbidden', message: 'forbidden' } });
    expect(ctx.calls).toEqual([]);
  });

  it.each(Object.entries(VALID))('%s rejects invalid payloads before the agent', async (_name, v) => {
    for (const args of v.invalid) {
      expect(await call(v.channel, own, ...args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    }
    expect(ctx.calls).toEqual([]);
  });

  it.each(Object.entries(VALID))('%s refuses hostile payloads whatever the method', async (_name, v) => {
    const polluted = JSON.parse('{"__proto__":{"itemId":"a"}}') as unknown;
    for (const hostile of [null, 'x', 5, [], { zzz: 1 }, polluted, Object.create({ itemId: 'a' })]) {
      if (v.args.length === 0) continue;
      expect(await call(v.channel, own, hostile), String(hostile)).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    }
    expect(ctx.calls).toEqual([]);
  });

  it.each(Object.entries(VALID))('%s forwards the parsed parameters from this window, and nothing else', async (_name, v) => {
    const result = await call(v.channel, own, ...v.args);
    expect(result).toEqual({ ok: true, result: { ok: true } });
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0].method).toBe(v.method);
    expect(ctx.calls[0].params).toEqual(v.params);
  });

  it.each([
    ['doc.read', 'dude:savesphere:doc:read', 'savesphere.doc.read', { itemId: 'c1', docId: 'canvas:c1' }],
    ['doc.append', 'dude:savesphere:doc:append', 'savesphere.doc.append', { itemId: 'c1', docId: 'canvas:c1', update: b64(10), derived: { passages: [{ blockId: 'el1', kind: 'ink', text: 'hi' }], links: [] } }],
    ['doc.setDerived', 'dude:savesphere:doc:setDerived', 'savesphere.doc.setDerived', { itemId: 'c1', docId: 'canvas:c1', derived: { passages: [], links: [] } }],
  ])('%s forwards a canvas docId of the same item to the agent (Milestone 994)', async (_name, channel, method, payload) => {
    expect(await call(channel, own, payload)).toEqual({ ok: true, result: { ok: true } });
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0].method).toBe(method);
    expect(ctx.calls[0].params).toEqual(payload);
  });

  it('gives the long methods a longer timeout than the default and leaves the rest alone', async () => {
    await call(VALID.syncNow.channel, own);
    await call(VALID.readAttachment.channel, own, ...VALID.readAttachment.args);
    await call(VALID.getItem.channel, own, ...VALID.getItem.args);
    expect(ctx.calls[0].options.timeoutMs).toBeGreaterThan(60_000);
    expect(ctx.calls[1].options.timeoutMs).toBeGreaterThan(60_000);
    expect(ctx.calls[2].options.timeoutMs).toBeUndefined();
  });

  it('keeps the agent\'s code and message for a refusal, hides anything else, and reports an absent agent as unavailable', async () => {
    setup(() => new DeviceStoreError('pending-changes', 'Some changes have not reached the Hub yet.'));
    expect(await call(VALID.wipe.channel, own, ...VALID.wipe.args)).toEqual({ ok: false, error: { code: 'pending-changes', message: 'Some changes have not reached the Hub yet.' } });
    setup(() => new Error('C:\\Users\\me\\secret\\path failed at stack frame'));
    const internal = await call(VALID.getItem.channel, own, ...VALID.getItem.args);
    expect(internal).toEqual({ ok: false, error: { code: 'internal', message: 'The SaveSphere request failed.' } });
    expect(JSON.stringify(internal)).not.toContain('secret');
    mock.handlers.clear();
    registerSaveSphereHandlers(window, () => null);
    expect(await call(VALID.getItem.channel, own, ...VALID.getItem.args)).toEqual({ ok: false, error: { code: 'unavailable', message: 'The device agent is not running.' } });
  });

  describe('pushes', () => {
    it('forwards the status and the change to this window and ignores every other event', () => {
      const status = { phase: 'idle' };
      const change = { source: 'sync', items: ['a'], itemsTruncated: false, docs: [], state: false, outbox: false, blobs: false };
      ctx.push({ type: 'event', event: 'savesphere.status', status });
      ctx.push({ type: 'event', event: 'savesphere.changed', change });
      ctx.push({ type: 'event', event: 'sync.status', status: {} });
      ctx.push({ type: 'event', event: 'hub.status', status: {} });
      expect(own.send.mock.calls).toEqual([['dude:savesphere:statusChanged', status], ['dude:savesphere:changed', change]]);
    });

    it('sends nothing to a destroyed window', () => {
      mock.handlers.clear();
      const gone = { webContents: { ...own, isDestroyed: () => true }, isDestroyed: () => true } as any;
      const c = fakeHost();
      registerSaveSphereHandlers(gone, () => c.host);
      own.send.mockClear();
      c.push({ type: 'event', event: 'savesphere.status', status: {} });
      expect(own.send).not.toHaveBeenCalled();
    });
  });
});
