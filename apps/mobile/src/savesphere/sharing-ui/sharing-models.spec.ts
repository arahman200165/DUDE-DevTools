import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { SaveSphereReplicaMark } from '@dude-devtools/contracts/hub';
import { describe, expect, it, vi } from 'vitest';
import type { ReplicaCommentThread } from '../types';
import { anchorView, authorLine, canPost, splitThreads } from './comments-model';
import { chipsOf, filingLines } from './marks-model';
import { canShareItem, shareExpiry, shareOptions, shareParams, shareRoute, treatAsMineRoute, treatParam } from './share-model';
import { createSharingPort, type ReplicaForSharing } from './sharing-port';

const mark = (over: Partial<SaveSphereReplicaMark>): SaveSphereReplicaMark => ({
  kind: 'collection', id: 'n1', people: false, link: false, via: [], tasksOnly: false, guestCreated: false, guestWritten: false, guestName: null, lastGuestEditAt: null, suggestionCount: 0, ...over,
} as SaveSphereReplicaMark);

describe('share marks and filing warnings from the replica', () => {
  it('says each mark in words', () => {
    expect(chipsOf(mark({ people: true, link: true, guestWritten: true, guestName: 'Ana', kind: 'item', via: ['notebook'] })).map((c) => [c.label, c.hint])).toEqual([
      ['Shared', 'Shared with people through a notebook'], ['Public link', 'Anyone with a link can read it through a notebook'], ['Guest writing', 'Something here was written by Ana'],
    ]);
    expect(chipsOf(undefined)).toEqual([]);
  });

  it('warns only where something becomes visible', () => {
    const names = new Map([['n1', 'Plans']]);
    const marks = [mark({ people: true }), mark({ id: 'n2', link: true, tasksOnly: true })];
    expect(filingLines(marks, names, { notebookIds: ['n1'], itemTypes: ['note'], what: 'this item' })).toEqual(['“Plans” is shared: this item will be visible to the people it is shared with.']);
    expect(filingLines(marks, names, { notebookIds: ['n2'], itemTypes: ['note'], what: 'this item' })).toEqual([]);
    expect(filingLines(marks, names, { notebookIds: ['n1', 'n2'], itemTypes: ['task'], taskListsOnly: true, what: 'this task' })).toEqual(['This notebook is shared: this task will be visible to anyone with its public link.']);
    expect(filingLines(marks, names, { notebookIds: ['n1'], itemTypes: ['journal'], what: 'this item' })).toEqual([]);
    expect(filingLines(marks, names, { notebookIds: ['other'], what: 'this item' })).toEqual([]);
  });
});

describe('what can be shared and how the screen is reached', () => {
  it('takes only its own route parameters', () => {
    expect(shareRoute('saved-search', 'builtin_1')).toBe('/savesphere/share?kind=saved-search&id=builtin_1');
    expect(shareParams('view', 'v1')).toEqual({ kind: 'view', id: 'v1' });
    expect(shareParams('task-list', 'v1')).toBeNull();
    expect(shareParams('item', '../x')).toBeNull();
    expect(shareParams(undefined, undefined)).toBeNull();
  });
  it('offers a task list for notebooks and views only, and never a journal, flashcard or trashed item', () => {
    expect(shareOptions('notebook', 'n1').map((o) => o.target.kind)).toEqual(['notebook', 'task-list']);
    expect(shareOptions('item', 'i1')).toHaveLength(1);
    expect(canShareItem({ type: 'note', trashedAt: null })).toBe(true);
    expect(canShareItem({ type: 'journal', trashedAt: null })).toBe(false);
    expect(canShareItem({ type: 'note', trashedAt: '2026-01-01' })).toBe(false);
    expect(shareExpiry('keep', '', 0)).toBeUndefined();
    expect(shareExpiry('1', '', 0)).toBe(new Date(86_400_000).toISOString());
    expect(shareExpiry('date', 'soon', 0)).toBe(false);
  });
  it('counts a query on this phone without the never-shared and trashed rows', async () => {
    const row = (title: string, type: string, trashedAt: string | null = null) => ({ item: { title, type, trashedAt } });
    const evaluateView = vi.fn(async () => ({ rows: [row('a', 'task'), row('b', 'note'), row('c', 'journal'), row('d', 'task', 'x')], nextCursor: null }));
    const port = createSharingPort({ withOwnerToken: vi.fn() }, { evaluateView, evaluateSavedSearch: vi.fn(), getItem: vi.fn() } as unknown as ReplicaForSharing);
    await expect(port.preview({ kind: 'view', id: 'v' })).resolves.toEqual({ count: 2, more: false, titles: ['a', 'b'] });
    await expect(port.preview({ kind: 'task-list', source: 'view', id: 'v' })).resolves.toMatchObject({ count: 1 });
    await expect(port.preview({ kind: 'notebook', id: 'n' })).resolves.toBeNull();
  });
});

const thread = (anchor: ReplicaCommentThread['anchor'], over: Partial<ReplicaCommentThread> = {}): ReplicaCommentThread =>
  ({ id: 't', itemId: 'i', anchor, quote: 'second line', orphaned: false, resolved: null, createdAt: '', updatedAt: '', pending: false, comments: [], ...over });

describe('comment anchors', () => {
  const note = { id: 'i', type: 'note' as const };
  const passages = [{ blockId: 'b1', text: 'first' }, { blockId: 'b2', text: 'the second line here' }];

  it('jumps where the phone can and says where it cannot', () => {
    expect(anchorView(thread({ kind: 'item' }), note, passages, new Set())).toEqual({ label: null, jump: null });
    expect(anchorView(thread({ kind: 'text', from: 'AA==', to: 'AA==' }), note, passages, new Set()).jump).toMatchObject({ kind: 'block', blockId: 'b2' });
    const gone = anchorView(thread({ kind: 'text', from: 'AA==', to: 'AA==' }, { orphaned: true }), note, passages, new Set());
    expect(gone).toEqual({ label: 'On a passage (the commented part is gone)', jump: null });
    const pdf = thread({ kind: 'pdf', attachmentId: 'a1', page: 2, quads: [] });
    expect(anchorView(pdf, note, passages, new Set(['a1'])).jump).toMatchObject({ kind: 'route', route: '/savesphere/pdf?item=i&attachment=a1&page=2' });
    expect(anchorView(pdf, note, passages, new Set()).jump).toBeNull();
    expect(anchorView(thread({ kind: 'ink', blockId: 'b9', rect: { x: 0, y: 0, width: 1, height: 1 } }), note, passages, new Set()).jump).toMatchObject({ kind: 'block', blockId: 'b9' });
    expect(anchorView(thread({ kind: 'canvas', elementId: 'e1' }), { id: 'i', type: 'canvas' }, [], new Set()).jump).toMatchObject({ route: '/savesphere/canvas?item=i&element=e1' });
    expect(anchorView(thread({ kind: 'canvas', point: { x: 0, y: 0 } }), { id: 'i', type: 'canvas' }, [], new Set()).label).toBe('At a point on the canvas');
  });

  it('separates resolved threads, bounds a body and marks a guest and an unsent comment', () => {
    const resolved = thread({ kind: 'item' }, { resolved: { at: '', by: { kind: 'owner', name: 'You' } } });
    expect(splitThreads([resolved, thread({ kind: 'item' })])).toMatchObject({ open: [{ resolved: null }], resolved: [resolved] });
    expect(canPost('  ')).toBe(false);
    expect(canPost('x'.repeat(10_001))).toBe(false);
    const line = authorLine({ id: 'c', author: { kind: 'guest', name: 'Ana' }, mine: false, body: '', createdAt: '2026-01-01T00:00:00Z', editedAt: null, pending: true });
    expect(line).toContain('Ana (guest)');
    expect(line).toContain('waiting to sync');
  });
});

/**
 * Comments and marks are the replica's (offline); only the sharing port reaches the Hub, through the owner token. The screens that show one-time links are screenshot-gated and open no dialog window.
 */
describe('sharing boundaries', () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const source = (file: string): string => readFileSync(path.join(root, file), 'utf8');
  const files = [
    ...readdirSync(path.join(root, 'src', 'savesphere', 'sharing-ui')).filter((f) => !f.includes('.spec.')).map((f) => `src/savesphere/sharing-ui/${f}`),
    'src/ui/savesphere-sharing-parts.tsx', 'src/ui/savesphere-comments-panel.tsx', 'src/ui/savesphere-item-sharing.tsx', 'src/screens/savesphere-share-screen.tsx', 'src/screens/savesphere-sharing-screen.tsx',
  ];
  it('has no fetch, storage, logging, dialog window or hex colour', () => {
    const forbidden = /\bfetch\(|XMLHttpRequest|SecureStore|expo-sqlite|console\.|<Modal\b|Alert\.|#[0-9a-fA-F]{6}\b/;
    expect(files.filter((file) => forbidden.test(source(file)))).toEqual([]);
  });
  it('hands "Treat as mine" to the screen that asks for the password, by item id only', () => {
    expect(treatAsMineRoute('n1')).toBe('/savesphere/sharing?treat=n1');
    expect(treatParam(['n1'])).toBe('n1');
    expect(treatParam('a/../b')).toBeNull();
    expect(source('src/ui/savesphere-item-sharing.tsx')).toContain('router.push(treatAsMineRoute(item.id))');
    expect(source('src/ui/savesphere-item-sharing.tsx')).not.toContain('PasswordPrompt');
  });
  it('wraps both routes in the screenshot gate', () => {
    for (const route of ['app/savesphere/share.tsx', 'app/savesphere/sharing.tsx']) expect(source(route)).toContain('<SecureScreenGate>');
  });
});
