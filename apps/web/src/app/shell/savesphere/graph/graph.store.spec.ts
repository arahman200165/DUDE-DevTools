import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { emptyFilterState } from './graph-model';
import { SaveSphereGraphStore, FILTER_DEBOUNCE_MS } from './graph.store';
import { SAVESPHERE_GRAPH_PORT } from './graph.token';
import { createFakeGraphPort, response, node, sampleResponse } from './testing/graph-fixtures';

function setup(overrides: Parameters<typeof createFakeGraphPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeGraphPort(overrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_GRAPH_PORT, useValue: port }, SaveSphereGraphStore] });
  return { port, store: TestBed.inject(SaveSphereGraphStore) };
}

describe('SaveSphereGraphStore', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('loads the local graph with its depth', async () => {
    const { port, store } = setup();
    await store.loadLocal('item-1', 2);
    expect(port.local).toHaveBeenCalledExactlyOnceWith('item-1', 2);
    expect(store.status()).toBe('ready');
    expect(store.graph().nodes).toHaveLength(4);
  });

  it('loads the global graph with the filter as request parameters and reloads at once on a server filter', async () => {
    const { port, store } = setup();
    await store.loadGlobal();
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false });
    store.setFilter({ ...emptyFilterState(), types: ['task'], showOrphans: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: true, types: ['task'] });
    expect(port.global).toHaveBeenCalledTimes(2);
  });

  it('filters the title at once on the loaded graph and asks the Hub after a pause, once for a burst', async () => {
    const { port, store } = setup();
    await store.loadGlobal();
    store.setFilter({ ...store.filter(), q: 'T' });
    store.setFilter({ ...store.filter(), q: 'Title b' });
    expect(store.graph().nodes.map((n) => n.id)).toEqual(['b']);
    expect(port.global).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS);
    expect(port.global).toHaveBeenCalledTimes(2);
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false, q: 'Title b' });
  });

  it('uses the portable layout key of a client-filtered graph, the Hub key when nothing was filtered out', async () => {
    const { store } = setup();
    await store.loadGlobal();
    const hubKey = sampleResponse().layoutCacheKey;
    expect(store.layoutKey()).toBe(hubKey);
    store.setFilter({ ...store.filter(), q: 'Title b' });
    expect(store.layoutKey()).not.toBe(hubKey);
    expect(store.layoutKey()).toMatch(/^[0-9a-f]{16}$/);
  });

  it('opens and closes clusters through expand and forgets them when a server filter changes', async () => {
    const { port, store } = setup();
    await store.loadGlobal();
    await store.expand('c1');
    await store.expand('c1');
    await store.expand('unfiled');
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false, expand: ['c1', 'unfiled'] });
    expect(port.global).toHaveBeenCalledTimes(3);
    await store.collapse('c1');
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false, expand: ['unfiled'] });
    store.setFilter({ ...store.filter(), tags: ['x'] });
    expect(store.expanded()).toEqual([]);
    store.resetFilter();
    await vi.advanceTimersByTimeAsync(0);
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false });
  });

  it('answers with the latest request only', async () => {
    let release: (r: ReturnType<typeof sampleResponse>) => void = () => undefined;
    const first = new Promise<ReturnType<typeof sampleResponse>>((resolve) => { release = resolve; });
    const global = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(response([node('z')], []));
    const { store } = setup({ global });
    const slow = store.loadGlobal();
    await store.loadGlobal();
    release(sampleResponse());
    await slow;
    expect(store.graph().nodes.map((n) => n.id)).toEqual(['z']);
  });

  it('turns a failure into a SaveSphereError and a status of error', async () => {
    const { store } = setup({ global: vi.fn().mockRejectedValue(new SaveSphereError('unavailable', 'The graph needs the Hub.')) });
    await store.loadGlobal();
    expect(store.status()).toBe('error');
    expect(store.error()?.message).toBe('The graph needs the Hub.');
  });
});
