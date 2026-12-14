import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS, SaveSphereCommandSource } from './savesphere-command-source';
import { SaveSphereNavigator } from './savesphere-navigator';
import { hitLink, snippetKindLabel, toSearchHitRow } from './savesphere-search';
import { TYPE_LABELS, canDragAsCard, itemMatchesView, toItemRow, typeIconOf } from './savesphere-view-model';
import { SaveSphereStore } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';
import { applied, createFakeSaveSpherePort, hit, item } from './testing/fake-savesphere-port';

const canvas = (id: string, over: Parameters<typeof item>[1] = {}) => item(id, { type: 'canvas', ...over });

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { port, navigate, store: TestBed.inject(SaveSphereStore), source: TestBed.inject(SaveSphereCommandSource), navigator: TestBed.inject(SaveSphereNavigator) };
};

describe('New canvas (Milestone 994)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is offered only where the port can create a canvas, as a palette command and a store capability', () => {
    const without = setup();
    expect(without.store.canCreateCanvas).toBe(false);
    expect(without.source.commands().some((c) => c.id === 'savesphere:new-canvas')).toBe(false);
    const withIt = setup({ createCanvas: vi.fn(async () => canvas('c1')) });
    expect(withIt.store.canCreateCanvas).toBe(true);
    expect(withIt.source.commands().map((c) => c.title)).toContain('New canvas');
  });

  it('creates through the port\'s canvas method (never createItem), opens the canvas page', async () => {
    const created = canvas('c1', { title: '' });
    const { port, navigate, source } = setup({ createCanvas: vi.fn(async () => created) });
    await source.commands().find((c) => c.id === 'savesphere:new-canvas')!.execute();
    expect(port.createItem).not.toHaveBeenCalled();
    expect((port as unknown as { createCanvas: ReturnType<typeof vi.fn> }).createCanvas).toHaveBeenCalledWith({ title: '' });
    expect(navigate).toHaveBeenCalledWith(['/savesphere', 'c1', 'canvas']);
  });

  it('words a refusal and a host without the Hub, and stays on the list', async () => {
    const refused = setup({ createCanvas: vi.fn(async () => { throw new Error('nope'); }) });
    expect(await refused.store.createCanvas()).toBeNull();
    expect(refused.store.notice()?.kind).toBe('error');
    const none = setup();
    expect(await none.store.createCanvas()).toBeNull();
    expect(none.store.notice()?.text).toMatch(/needs the Hub/);
    await none.navigator.createCanvas();
    expect(none.navigate).toHaveBeenCalledWith(['/savesphere']);
  });

  it('the palette opens a canvas result on its page and any other on the detail', async () => {
    const { source, navigate } = setup({ search: vi.fn(async () => ({ results: [hit(canvas('c1')), hit(item('n1'))], nextOffset: null })) });
    const commands = await source.searchCommands('x', new AbortController().signal);
    await commands.find((c) => c.id === 'savesphere:item:c1')!.execute();
    expect(navigate).toHaveBeenLastCalledWith(['/savesphere', 'c1', 'canvas'], {});
    await commands.find((c) => c.id === 'savesphere:item:n1')!.execute();
    expect(navigate).toHaveBeenLastCalledWith(['/savesphere', 'n1']);
  });
});

describe('canvas rows and the item operations on a canvas (Milestone 994)', () => {
  it('a canvas row has the canvas icon, the type word and a link to its page; others link to the detail', () => {
    const row = toItemRow(canvas('c1'), Date.now());
    expect(row.typeIcon).toBe('canvas');
    expect(row.typeLabel).toBe('Canvas');
    expect(row.link).toEqual(['/savesphere', 'c1', 'canvas']);
    expect(toItemRow(item('n1'), Date.now()).link).toEqual(['/savesphere', 'n1']);
    const icons = Object.fromEntries(Object.keys(TYPE_LABELS).map((t) => [t, typeIconOf(t as keyof typeof TYPE_LABELS)]));
    expect(icons).toEqual({
      note: 'note', file: 'file', bookmark: 'bookmark', canvas: 'canvas',
      task: 'note', journal: 'note', flashcard: 'note', person: 'note', event: 'note',
      'secure-note': 'secure', credential: 'secure', 'id-record': 'secure',
    });
    for (const kind of ['task', 'journal', 'flashcard', 'person', 'event'] as const) expect(typeIconOf(kind)).not.toBe('secure');
  });

  it('list maintenance is type blind: view membership, dragging as a card', () => {
    expect(itemMatchesView(canvas('c1'), 'active')).toBe(true);
    expect(itemMatchesView(canvas('c1', { archived: true }), 'archived')).toBe(true);
    expect(itemMatchesView(canvas('c1', { trashedAt: '2026-12-02T10:00:00.000Z' }), 'trash')).toBe(true);
    expect(canDragAsCard(toItemRow(canvas('c1'), 0))).toBe(true);
    expect(canDragAsCard(toItemRow(canvas('c1', { trashedAt: '2026-12-02T10:00:00.000Z' }), 0))).toBe(false);
  });

  it('pin, archive, trash and restore go through the same store calls as a note', async () => {
    const c = canvas('c1');
    const { port, store } = setup({
      listItems: vi.fn(async () => ({ items: [c], nextCursor: null })),
      updateItem: vi.fn(async (_id: string, body: { basedOnRevision: number; patch: object }) => applied(c, body.patch)),
      trashItem: vi.fn(async () => ({ ...c, trashedAt: '2026-12-02T10:00:00.000Z', revision: 2 })),
      restoreItem: vi.fn(async () => ({ ...c, revision: 3 })),
    });
    await store.loadList();
    await store.setPinned(c, true);
    expect(port.updateItem).toHaveBeenLastCalledWith('c1', expect.objectContaining({ patch: { pinned: true } }));
    await store.setArchived(c, true);
    expect(port.updateItem).toHaveBeenLastCalledWith('c1', expect.objectContaining({ patch: { archived: true } }));
    await store.trash(c);
    expect(port.trashItem).toHaveBeenCalledWith('c1');
    await store.restore({ ...c, trashedAt: '2026-12-02T10:00:00.000Z' });
    expect(port.restoreItem).toHaveBeenCalledWith('c1');
    expect(store.notice()?.kind).not.toBe('error');
  });
});

describe('search hits on a canvas (Milestone 994)', () => {
  const textHit = hit(canvas('c1'), { snippet: { blockId: 'el-1', kind: 'paragraph', text: 'plan', ranges: [] } });
  const inkHit = hit(canvas('c1'), { snippet: { blockId: 'stroke_2', kind: 'ink', text: 'hello', ranges: [] } });

  it('says where the words were found', () => {
    expect(snippetKindLabel('paragraph', 'el-1', 'canvas')).toBe('a canvas');
    expect(snippetKindLabel('ink', 'el-1', 'canvas')).toBe('handwriting on a canvas');
    expect(snippetKindLabel('ink', 'b1', 'note')).toBe('handwriting');
    expect(toSearchHitRow(textHit, 0).snippet?.kindLabel).toBe('a canvas');
    expect(toSearchHitRow(inkHit, 0).snippet?.kindLabel).toBe('handwriting on a canvas');
  });

  it('jumps to the canvas page with the element in the query and no fragment', () => {
    expect(hitLink(textHit)).toEqual({ commands: ['/savesphere', 'c1', 'canvas'], queryParams: { element: 'el-1' }, fragment: null, opensPdf: false });
    expect(hitLink(inkHit).queryParams).toEqual({ element: 'stroke_2' });
  });

  it('a title hit opens the canvas with no jump, and a hostile block id is never put in the address', () => {
    expect(hitLink(hit(canvas('c1')))).toEqual({ commands: ['/savesphere', 'c1', 'canvas'], queryParams: null, fragment: null, opensPdf: false });
    for (const blockId of ['a b', '<script>', '../x', 'x'.repeat(41), '']) {
      expect(hitLink(hit(canvas('c1'), { snippet: { blockId, kind: 'paragraph', text: 't', ranges: [] } })).queryParams, blockId).toBeNull();
    }
  });

  it('a note hit is unchanged', () => {
    expect(hitLink(hit(item('n1'), { snippet: { blockId: 'b1', kind: 'paragraph', text: 't', ranges: [] } }))).toMatchObject({ commands: ['/savesphere', 'n1'], fragment: 'b1' });
  });
});
