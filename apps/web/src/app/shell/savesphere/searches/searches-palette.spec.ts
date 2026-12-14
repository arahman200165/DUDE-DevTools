import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from '../../../core/savesphere/savesphere-command-source';
import { SaveSphereSearchesCommandSource } from '../../../core/savesphere/savesphere-searches-command-source';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc-transport';
import { COMMAND_SOURCE } from '../../../shared/models/command-source.model';
import { resetPaletteListClock } from './searches-palette';
import { SaveSphereSearchesStore } from './searches.store';
import { SAVESPHERE_SEARCHES_PORT } from './searches.token';
import { createFakeSearchesPort, fakeLibraryPort, savedSearch } from './testing/searches-fixtures';

function setup(searches: Parameters<typeof createFakeSearchesPort>[0] = {}, library = fakeLibraryPort()) {
  TestBed.resetTestingModule();
  const port = createFakeSearchesPort({
    listSearches: vi.fn(async () => ({ savedSearches: [savedSearch('a', { name: 'Weekly review', position: 0 }), savedSearch('s', { name: 'Reading list', position: 1, smartCollectionOf: 'c1' })] })),
    ...searches,
  });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]), { provide: SAVESPHERE_SEARCHES_PORT, useValue: port }, { provide: SAVESPHERE, useValue: library }, { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
      ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS,
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { port, library, navigate, source: TestBed.inject(SaveSphereSearchesCommandSource), signal: new AbortController().signal };
}

describe('SaveSphereSearchesCommandSource (Ctrl+K entries for saved searches and smart collections)', () => {
  beforeEach(() => resetPaletteListClock());
  afterEach(() => vi.restoreAllMocks());

  it('is registered as a COMMAND_SOURCE and contributes no static command and no read on startup', () => {
    const { source, port } = setup();
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    expect(source.commands()).toEqual([]);
    expect(port.listSearches).not.toHaveBeenCalled();
  });

  it('answers a typed text with the matching entries, and choosing one opens it on the library page', async () => {
    const { source, signal, navigate, port } = setup();
    const commands = await source.searchCommands('weekly', signal);
    expect(commands.map((c) => [c.id, c.title, c.kind])).toEqual([['savesphere:search:a', 'Saved search: Weekly review', 'savesphere']]);
    const smart = await source.searchCommands('reading', signal);
    expect(smart[0]!.title).toBe('Smart collection: Reading list');
    // one list read serves both questions (a short freshness window)
    expect(port.listSearches).toHaveBeenCalledTimes(1);
    await commands[0]!.execute();
    const store = TestBed.inject(SaveSphereSearchesStore);
    expect(store.target()).toEqual({ kind: 'saved', id: 'a' });
    expect(navigate).toHaveBeenCalledWith(['/savesphere']);
    await smart[0]!.execute();
    expect(store.target()).toEqual({ kind: 'smart', collectionId: 'c1' });
  });

  it('a Hub that does not answer gives no entries and no error', async () => {
    const { source, signal } = setup({ listSearches: vi.fn(async () => { throw new Error('down'); }) });
    await expect(source.searchCommands('weekly', signal)).resolves.toEqual([]);
  });

  it('asks nothing where SaveSphere or the saved-search port is unavailable, for a blank text, or after the query was superseded', async () => {
    const off = setup({ available: false });
    await expect(off.source.searchCommands('weekly', off.signal)).resolves.toEqual([]);
    expect(off.port.listSearches).not.toHaveBeenCalled();

    const noLibrary = setup({}, { ...fakeLibraryPort(), available: false } as ReturnType<typeof fakeLibraryPort>);
    await expect(noLibrary.source.searchCommands('weekly', noLibrary.signal)).resolves.toEqual([]);
    expect(noLibrary.port.listSearches).not.toHaveBeenCalled();

    const blank = setup();
    await expect(blank.source.searchCommands('  ', blank.signal)).resolves.toEqual([]);
    expect(blank.port.listSearches).not.toHaveBeenCalled();

    const aborted = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(aborted.source.searchCommands('weekly', controller.signal)).resolves.toEqual([]);
  });
});
