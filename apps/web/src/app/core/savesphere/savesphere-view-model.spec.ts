import { describe, expect, it } from 'vitest';
import { saveSphereBlobPath, type SaveSphereBacklink, type SaveSphereCollectionNode, type SaveSphereLink } from '@dude-devtools/contracts/hub';
import { item } from './testing/fake-savesphere-port';
import {
  UNTITLED, canDragAsCard, appendPage, applyPatch, describeUpdateStatus, flattenCollections, formatBytes, formatRelativeTime, itemFlags, itemMatchesView, itemTitle, mergePatches, metaOf,
  collectionLabel, groupBacklinks, isEditableLink, normalizeLinkLabel, patchIsEmpty, removeItem, replaceItem, saveSphereBlobHref, toBacklinkRow, toItemRow, toOutgoingLinkRow, toPickerCandidates, toggled,
  unknownLinkTargets,
} from './savesphere-view-model';

const NOW = Date.parse('2026-12-06T12:00:00.000Z');

describe('SaveSphere view model', () => {
  it('builds the blob download path the contract does, and refuses a malformed hash', () => {
    const sha = 'a'.repeat(64);
    expect(saveSphereBlobHref(sha)).toBe(saveSphereBlobPath(sha));
    expect(saveSphereBlobHref('../etc/passwd')).toBeNull();
    expect(saveSphereBlobHref('A'.repeat(64))).toBeNull();
  });

  it('formats relative times and sizes', () => {
    expect(formatRelativeTime('2026-12-06T11:59:30.000Z', NOW)).toBe('just now');
    expect(formatRelativeTime('2026-12-06T11:55:00.000Z', NOW)).toBe('5 min ago');
    expect(formatRelativeTime('2026-12-06T09:00:00.000Z', NOW)).toBe('3 h ago');
    expect(formatRelativeTime('2026-12-03T12:00:00.000Z', NOW)).toBe('3 d ago');
    expect(formatRelativeTime('2026-09-01T12:00:00.000Z', NOW)).toBe('2026-09-01');
    expect(formatRelativeTime('2027-01-01T00:00:00.000Z', NOW)).toBe('2027-01-01');
    expect(formatRelativeTime('garbage', NOW)).toBe('garbage');
    expect([formatBytes(12), formatBytes(2048), formatBytes(5 * 1024 * 1024)]).toEqual(['12 B', '2.0 KiB', '5.0 MiB']);
  });

  it('shows an empty title as Untitled and every state as a text flag', () => {
    expect(itemTitle(item('a', { title: '  ' }))).toBe(UNTITLED);
    const flags = itemFlags(item('a', { pinned: true, archived: true, trashedAt: '2026-12-05T00:00:00.000Z', purgeEligible: true, needsReview: true, conflictOf: 'b', deletedEdit: true }));
    expect(flags).toEqual(['Pinned', 'Archived', 'In trash, eligible for purge', 'Needs review', 'Conflict copy', 'Edited after deletion']);
    expect(itemFlags(item('a', { type: 'file', awaitingTextRecognition: true }))).toEqual(['Awaiting text recognition']);
    expect(itemFlags(item('a', { type: 'file', awaitingTextRecognition: true, awaitingReason: 'page-not-rendered' }))).toEqual(['Awaiting text recognition: page not rendered, needs the rendering component']);
    expect(itemFlags(item('a', { type: 'file', awaitingTextRecognition: true, awaitingReason: 'nothing-recognized', lowConfidenceRecognition: true }))).toEqual(['Awaiting text recognition: nothing could be read on some pages', 'Low-confidence text recognition']);
    expect(itemFlags(item('a', { type: 'file', lowConfidenceRecognition: true }))).toEqual(['Low-confidence text recognition']);
    expect(itemFlags(item('a', { type: 'file', notRecognizableReason: 'nothing-recognized' }))).toEqual(['Not recognizable: nothing could be read on the handwritten pages']);
    expect(itemFlags(item('a', { type: 'file', notRecognizableReason: 'not-readable' }))).toEqual(['Not recognizable: the handwritten pages could not be read']);
    expect(itemFlags(item('a', { type: 'file' }))).toEqual([]);
    expect(toItemRow(item('a', { type: 'file', tags: ['x'] }), NOW)).toMatchObject({ typeLabel: 'File', tags: ['x'], trashed: false, updated: '5 d ago' });
  });

  it('maintains a list: replace, remove, and append without duplicates', () => {
    const list = [item('a'), item('b')];
    expect(replaceItem(list, item('b', { title: 'New' })).map((i) => i.title)).toEqual(['Title a', 'New']);
    expect(removeItem(list, 'a').map((i) => i.id)).toEqual(['b']);
    expect(appendPage(list, [item('b'), item('c')]).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('decides which view an edited item belongs to', () => {
    expect(itemMatchesView(item('a'), 'active')).toBe(true);
    expect(itemMatchesView(item('a', { archived: true }), 'active')).toBe(false);
    expect(itemMatchesView(item('a', { archived: true }), 'archived')).toBe(true);
    expect(itemMatchesView(item('a', { trashedAt: 'x' }), 'trash')).toBe(true);
    expect(itemMatchesView(item('a', { trashedAt: 'x', archived: true }), 'archived')).toBe(false);
  });

  it('coalesces patches with the later field winning and applies one locally', () => {
    expect(patchIsEmpty({})).toBe(true);
    const merged = mergePatches({ title: 'a', tags: ['x'] }, { title: 'b', pinned: true });
    expect(merged).toEqual({ title: 'b', tags: ['x'], pinned: true });
    expect(mergePatches(null, { title: 'z' })).toEqual({ title: 'z' });
    const base = item('a');
    expect(applyPatch(base, null)).toBe(base);
    expect(applyPatch(base, merged)).toMatchObject({ title: 'b', tags: ['x'], pinned: true, revision: 1 });
    expect(metaOf(item('a', { tags: ['t'], collectionIds: ['c'] }))).toMatchObject({ type: 'note', tags: ['t'], collectionIds: ['c'], trashedAt: null });
  });

  it('words a merge and a conflict copy, and stays quiet otherwise', () => {
    expect(describeUpdateStatus({ status: 'applied' })).toBeNull();
    expect(describeUpdateStatus({ status: 'unchanged' })).toBeNull();
    expect(describeUpdateStatus({ status: 'merged' })).toContain('merged');
    expect(describeUpdateStatus({ status: 'conflict-copied' })).toContain('conflict copy');
  });

  it('toggles an id in a list', () => {
    expect(toggled(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(toggled(['a', 'b'], 'a', false)).toEqual(['b']);
  });

  it('flattens the collection tree in display order and skips trashed collections', () => {
    const node = (id: string, children: SaveSphereCollectionNode[] = [], trashedAt: string | null = null): SaveSphereCollectionNode => ({
      id, kind: 'notebook', name: id.toUpperCase(), parentId: null, sort: 0, revision: 1, createdAt: 'x', updatedAt: 'x', trashedAt, children,
    });
    const flat = flattenCollections([node('a', [node('b', [node('c')]), node('gone', [], 'x')]), node('d')]);
    expect(flat.map((c) => `${c.depth}:${c.id}`)).toEqual(['0:a', '1:b', '2:c', '0:d']);
    expect(flat.map((c) => c.path)).toEqual(['A', 'A / B', 'A / B / C', 'D']);
    expect(collectionLabel(flat, 'c')).toBe('A / B / C');
    expect(collectionLabel(flat, 'gone')).toBe('Trashed collection');
  });

  it('labels links from known titles, wikilink text, or an honest fallback', () => {
    const link = (overrides: Partial<SaveSphereLink>): SaveSphereLink => ({
      id: 'l', kind: 'wikilink', source: 'wikilink', fromItemId: 'a', fromBlockId: null, toItemId: 'b', toBlockId: null, targetText: null, label: null, createdAt: 'x', ...overrides,
    });
    const titles = new Map([['b', 'Beta']]);
    expect(toOutgoingLinkRow(link({}), titles)).toMatchObject({ itemId: 'b', label: 'Beta', kindLabel: 'Wikilink' });
    expect(toOutgoingLinkRow(link({ toItemId: 'zz' }), titles).label).toBe('Linked item');
    expect(toOutgoingLinkRow(link({ toItemId: null, targetText: 'Ghost' }), titles)).toMatchObject({ itemId: null, label: 'Ghost' });
    expect(toOutgoingLinkRow(link({ toItemId: null }), titles).label).toBe('Unresolved link');
    expect(toOutgoingLinkRow(link({ label: 'see also', kind: 'related' }), titles).label).toBe('see also');
    expect(unknownLinkTargets([link({}), link({ toItemId: 'c' }), link({ toItemId: 'c' }), link({ toItemId: null })], titles)).toEqual(['c']);
    const backlink: SaveSphereBacklink = { linkId: 'l', kind: 'source', source: 'manual', label: null, fromItemId: 'q', fromTitle: '', fromTrashed: true, fromBlockId: null, toBlockId: null, createdAt: 'x' };
    expect(toBacklinkRow(backlink)).toMatchObject({ itemId: 'q', label: UNTITLED, kindLabel: 'Source', trashed: true, editable: false });
  });

  it('knows which outgoing links the owner may edit, and why the others are read-only', () => {
    const link = (overrides: Partial<SaveSphereLink>): SaveSphereLink => ({
      id: 'l', kind: 'related', source: 'manual', fromItemId: 'a', fromBlockId: null, toItemId: 'b', toBlockId: null, targetText: null, label: 'x', createdAt: 'x', ...overrides,
    });
    expect(isEditableLink(link({}))).toBe(true);
    expect(isEditableLink(link({ kind: 'source' }))).toBe(true);
    expect(isEditableLink(link({ kind: 'wikilink', source: 'wikilink' }))).toBe(false);
    expect(isEditableLink(link({ kind: 'derived-from' }))).toBe(false);
    expect(toOutgoingLinkRow(link({}), new Map())).toMatchObject({ linkId: 'l', editable: true, origin: null, ownLabel: 'x' });
    expect(toOutgoingLinkRow(link({ kind: 'wikilink', source: 'wikilink' }), new Map()).origin).toContain('body');
    expect(toOutgoingLinkRow(link({ kind: 'conflict-of' }), new Map())).toMatchObject({ editable: false, origin: 'kept by the system' });
  });

  it('groups backlinks by source item with the block anchors and passages', () => {
    const back = (linkId: string, fromItemId: string, fromBlockId: string | null, overrides: Partial<SaveSphereBacklink> = {}): SaveSphereBacklink => ({
      linkId, kind: 'wikilink', source: 'wikilink', label: null, fromItemId, fromTitle: `T-${fromItemId}`, fromTrashed: false, fromBlockId, toBlockId: null, createdAt: 'x', ...overrides,
    });
    const groups = groupBacklinks([back('1', 'a', 'b1'), back('2', 'b', 'b2'), back('3', 'a', 'b3', { label: 'see' }), back('4', 'c', null, { fromTitle: ' ', fromTrashed: true, kind: 'related', source: 'manual' })]);
    expect(groups.map((g) => [g.fromItemId, g.title, g.entries.length])).toEqual([['a', 'T-a', 2], ['b', 'T-b', 1], ['c', UNTITLED, 1]]);
    expect(groups[0]?.entries.map((e) => e.anchor)).toEqual(['b1', 'b3']);
    expect(groups[0]?.entries[1]).toMatchObject({ label: 'see', kindLabel: 'Wikilink' });
    expect(groups[2]).toMatchObject({ trashed: true });
    expect(groups[2]?.entries[0]).toMatchObject({ anchor: null, kindLabel: 'Related' });
    expect(groups[0]?.entries[0]?.passage).toBeNull();
    expect(groupBacklinks([back('5', 'a', 'b1', { passage: 'See the plan' })])[0]?.entries[0]?.passage).toBe('See the plan');
  });

  it('normalizes a link label and picker candidates', () => {
    expect(normalizeLinkLabel('  ')).toBeNull();
    expect(normalizeLinkLabel(' see also ')).toBe('see also');
    expect(normalizeLinkLabel('x'.repeat(201))).toBeUndefined();
    expect(toPickerCandidates([item('a', { title: 'A' }), item('me'), item('b', { title: '  ' })], 'me')).toEqual([{ id: 'a', title: 'A' }, { id: 'b', title: UNTITLED }]);
  });
});

describe('dragging a row onto a canvas (Milestone 993)', () => {
  it('a live row or hit can be dragged as a card, a trashed one cannot', () => {
    expect(canDragAsCard(toItemRow(item('a'), Date.now()))).toBe(true);
    expect(canDragAsCard(toItemRow(item('a', { trashedAt: '2026-12-02T10:00:00.000Z' }), Date.now()))).toBe(false);
  });
});
