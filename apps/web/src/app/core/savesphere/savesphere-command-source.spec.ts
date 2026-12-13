import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { CanvasCardAdderRegistry } from './canvas/canvas-card-adder';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS, SaveSphereCommandSource } from './savesphere-command-source';
import { SaveSphereStore } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort, hit, item } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  return { port, navigate, source: TestBed.inject(SaveSphereCommandSource), store: () => TestBed.inject(SaveSphereStore) };
};

describe('SaveSphereCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE provider', () => {
    const { source } = setup();
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
  });

  it('offers the static commands, all of kind savesphere with stable ids', () => {
    const { source } = setup();
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['New note', 'Open SaveSphere', 'Search notes…', 'Needs review', 'Trash', 'Capture to SaveSphere…']);
    expect(commands.map((c) => c.id)).toEqual(['savesphere:new-note', 'savesphere:open', 'savesphere:search', 'savesphere:needs-review', 'savesphere:trash', 'savesphere:capture']);
    expect(commands.every((c) => c.kind === 'savesphere')).toBe(true);
  });

  it('Capture to SaveSphere… opens the capture page, and is absent where there is no inbox', async () => {
    const { source, navigate } = setup();
    await source.commands().find((c) => c.id === 'savesphere:capture')!.execute();
    expect(navigate).toHaveBeenCalledWith(['/savesphere/capture']);
    const without = setup({ capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
    expect(without.source.commands().some((c) => c.id === 'savesphere:capture')).toBe(false);
    expect(without.source.commands()).toHaveLength(5);
  });

  it('offers Add item card to canvas only while a canvas page is registered, and it opens that canvas\'s picker (Milestone 993)', async () => {
    const { source } = setup();
    expect(source.commands().some((c) => c.id === 'savesphere:add-item-card')).toBe(false);
    const registry = TestBed.inject(CanvasCardAdderRegistry);
    const openPicker = vi.fn();
    const off = registry.register({ openPicker });
    const command = source.commands().find((c) => c.id === 'savesphere:add-item-card')!;
    expect(command.title).toBe('Add item card to canvas');
    await command.execute();
    expect(openPicker).toHaveBeenCalledTimes(1);
    off();
    expect(source.commands().some((c) => c.id === 'savesphere:add-item-card')).toBe(false);
  });

  it('is absent on a host without SaveSphere, in both paths', async () => {
    const { source, port } = setup({ available: false });
    expect(source.commands()).toEqual([]);
    expect(await source.searchCommands('notes', new AbortController().signal)).toEqual([]);
    expect(port.search).not.toHaveBeenCalled();
  });

  it('opens the library on the matching slice', async () => {
    const { source, navigate, store } = setup();
    const byId = (id: string) => source.commands().find((c) => c.id === id)!;
    await byId('savesphere:trash').execute();
    expect(navigate).toHaveBeenLastCalledWith(['/savesphere']);
    expect(store().filters().view).toBe('trash');
    await byId('savesphere:needs-review').execute();
    expect(store().filters().view).toBe('active');
    await byId('savesphere:open').execute();
    expect(store().filters()).toMatchObject({ view: 'active', pinnedOnly: false, needsReviewOnly: false });
  });

  it('Search notes… opens the library and asks for the search box', async () => {
    const { source, navigate, store } = setup();
    await source.commands().find((c) => c.id === 'savesphere:search')!.execute();
    expect(navigate).toHaveBeenCalledWith(['/savesphere']);
    expect(store().searchFocusRequested()).toBe(true);
  });

  it('New note creates a note and opens it', async () => {
    const { source, port, navigate } = setup();
    await source.commands().find((c) => c.id === 'savesphere:new-note')!.execute();
    expect(port.createItem).toHaveBeenCalledWith({ type: 'note', title: '' });
    expect(navigate).toHaveBeenCalledWith(['/savesphere', 'new']);
  });

  describe('searchCommands (the async path)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('returns a "Search notes for" command and one command per hit, through port.search', async () => {
      const { source, port, navigate } = setup({ search: vi.fn(async () => ({ results: [hit(item('a', { title: 'Alpha' })), hit(item('b', { title: '' }))], nextOffset: null })) });
      const commands = await source.searchCommands('  alp ', new AbortController().signal);
      expect(port.search).toHaveBeenCalledWith('alp', { limit: 8 });
      expect(commands.map((c) => [c.id, c.title, c.kind])).toEqual([
        ['savesphere:search-for', 'Search notes for “alp”', 'savesphere'],
        ['savesphere:item:a', 'Alpha', 'savesphere'],
        ['savesphere:item:b', 'Untitled', 'savesphere'],
      ]);
      await commands[2].execute();
      expect(navigate).toHaveBeenCalledWith(['/savesphere', 'b']);
    });

    it('runs the typed query on the library page from "Search notes for"', async () => {
      const { source, store } = setup();
      const [searchFor] = await source.searchCommands('alpha', new AbortController().signal);
      await searchFor.execute();
      expect(store().searchText()).toBe('alpha');
    });

    it('answers nothing for a blank query without calling the Hub, and drops an answer whose request was aborted', async () => {
      const controller = new AbortController();
      const { source, port } = setup({ search: vi.fn(async () => { controller.abort(); return { results: [hit(item('a'))], nextOffset: null }; }) });
      expect(await source.searchCommands('   ', new AbortController().signal)).toEqual([]);
      expect(port.search).not.toHaveBeenCalled();
      expect(await source.searchCommands('alpha', controller.signal)).toEqual([]);
    });

    it('lets a Hub failure reject (the palette treats it as no results)', async () => {
      const { source } = setup({ search: vi.fn(async () => { throw new Error('down'); }) });
      await expect(source.searchCommands('alpha', new AbortController().signal)).rejects.toThrow('down');
    });
  });
});
