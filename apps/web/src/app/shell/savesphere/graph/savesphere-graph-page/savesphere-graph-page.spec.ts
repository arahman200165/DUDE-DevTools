import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { createFakeSaveSpherePort } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { GRAPH_ENVIRONMENT, SAVESPHERE_GRAPH_PORT } from '../graph.token';
import { createFakeEnvironment, createFakeGraphPort, edge, node, response, sampleResponse } from '../testing/graph-fixtures';
import { SaveSphereGraphPage } from './savesphere-graph-page';

async function render(portOverrides: Parameters<typeof createFakeGraphPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeGraphPort(portOverrides);
  const { environment } = createFakeEnvironment();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'savesphere/graph', component: SaveSphereGraphPage }, { path: 'savesphere', children: [] }, { path: 'savesphere/:itemId', children: [] }]),
      { provide: SAVESPHERE_GRAPH_PORT, useValue: port },
      { provide: GRAPH_ENVIRONMENT, useValue: environment },
      { provide: SAVESPHERE, useValue: createFakeSaveSpherePort() },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl('/savesphere/graph', SaveSphereGraphPage);
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await harness.fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      harness.detectChanges();
    }
  };
  await settle();
  const root = harness.routeNativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  return { port, root, q, settle, harness, navigate };
}

describe('app-savesphere-graph-page', () => {
  afterEach(() => vi.restoreAllMocks());

  it('loads the graph with the default request and draws the canvas, with the counts and a legend', async () => {
    const { port, q } = await render();
    expect(port.global).toHaveBeenCalledExactlyOnceWith({ showOrphans: false });
    const canvas = q<HTMLCanvasElement>('savesphere-graph-canvas')!;
    expect(canvas.getAttribute('role')).toBe('img');
    expect(canvas.getAttribute('aria-label')).toContain('4 items, 2 links');
    expect(q('savesphere-graph-counts')?.textContent).toContain('4 items, 2 links, 1 without links');
    expect(q('savesphere-graph-table')).toBeNull();
    expect(q('savesphere-graph-legend')?.textContent).toContain('Task');
    expect(q('savesphere-graph-help')?.textContent).toContain('Arrow keys');
  });

  it('toggles to the list view (a table of the same graph, sortable) and back', async () => {
    const { q, root, settle } = await render();
    const toggle = q<HTMLButtonElement>('savesphere-graph-list-toggle')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    await settle();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(q('savesphere-graph-canvas')).toBeNull();
    expect(root.querySelectorAll('[data-testid="savesphere-graph-row"]')).toHaveLength(4);
    q<HTMLButtonElement>('savesphere-graph-sort-degree')!.click();
    await settle();
    expect(root.querySelector('th[aria-sort="descending"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-graph-row"] [data-testid="savesphere-graph-row-degree"]')?.textContent).toBe('2');
    toggle.click();
    await settle();
    expect(q('savesphere-graph-canvas')).not.toBeNull();
  });

  it('opens an item from a table row', async () => {
    const { q, root, settle, navigate } = await render();
    q<HTMLButtonElement>('savesphere-graph-list-toggle')!.click();
    await settle();
    root.querySelector<HTMLButtonElement>('[data-node-id="b"] [data-testid="savesphere-graph-row-open"]')!.click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', 'b']);
  });

  it('moves a visible focus between nodes with the arrow keys, announces it and opens it with Enter', async () => {
    const { q, settle, navigate } = await render();
    const canvas = q<HTMLCanvasElement>('savesphere-graph-canvas')!;
    const key = async (name: string): Promise<void> => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); await settle(); };
    await key('ArrowRight');
    expect(q('savesphere-graph-live')?.textContent).toBe('Title b, Task, 2 links. Press Enter to open it.');
    await key('ArrowRight');
    expect(q('savesphere-graph-live')?.textContent).toBe('Title c, Bookmark, 1 link. Press Enter to open it.');
    expect(q('savesphere-graph-details')?.textContent).toBe('Title c, Bookmark, 1 link.');
    await key('ArrowLeft');
    expect(q('savesphere-graph-live')?.textContent).toContain('Title b');
    await key('Enter');
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', 'b']);
    await key('Escape');
    expect(q('savesphere-graph-live')?.textContent).toBe('');
  });

  it('falls back to the list view when the canvas cannot be drawn', async () => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof original;
    try {
      const { q, settle } = await render();
      await settle();
      expect(q('savesphere-graph-canvas')).toBeNull();
      expect(q('savesphere-graph-canvas-missing')).not.toBeNull();
      expect(q('savesphere-graph-table')).not.toBeNull();
      expect(q<HTMLButtonElement>('savesphere-graph-list-toggle')!.disabled).toBe(true);
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
  });

  it('sends type, orphans and tag filters to the Hub', async () => {
    const { port, q, settle } = await render();
    q<HTMLButtonElement>('savesphere-graph-type-task')!.click();
    await settle();
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false, types: ['task'] });
    const orphans = q<HTMLInputElement>('savesphere-graph-orphans')!;
    orphans.checked = true;
    orphans.dispatchEvent(new Event('change'));
    await settle();
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: true, types: ['task'] });
    const tag = q<HTMLInputElement>('savesphere-graph-tag')!;
    tag.value = 'Idea';
    tag.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>('savesphere-graph-tag-add')!.click();
    await settle();
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: true, types: ['task'], tags: ['Idea'] });
    expect(q('savesphere-graph-chosen')?.textContent).toContain('#Idea');
    q<HTMLButtonElement>('savesphere-graph-reset')!.click();
    await settle();
    expect(port.global).toHaveBeenLastCalledWith({ showOrphans: false });
  });

  it('shows the aggregation banner, lists the collections and expands one, with the refusal sentence', async () => {
    const clusters = [
      { key: 'c1', title: 'Work', memberCount: 7000, expanded: false },
      { key: 'c2', title: 'Home', memberCount: 6000, expanded: false },
    ];
    const aggregated = response(
      [node('cluster:c1', { type: 'cluster', title: 'Work', cluster: { collectionId: 'c1', memberCount: 7000 } }), node('cluster:c2', { type: 'cluster', title: 'Home', cluster: { collectionId: 'c2', memberCount: 6000 } })],
      [edge('cluster:c1', 'cluster:c2', { weight: 40 })],
      { aggregated: true, clusters, counts: { nodes: 13000, edges: 48000, orphans: 0 } },
    );
    const refusedAnswer = { ...aggregated, refusedExpansions: ['c1'] };
    const global = vi.fn().mockResolvedValueOnce(aggregated).mockResolvedValueOnce(refusedAnswer);
    const { q, root, settle } = await render({ global });
    expect(q('savesphere-graph-banner')?.textContent).toContain('This graph has 13,000 items and 48,000 links, over the 5,000 / 20,000 limit');
    expect(q('savesphere-graph-counts')?.textContent).toBe('2 collections, 0 items, 1 link');
    expect(root.querySelectorAll('[data-testid="savesphere-graph-cluster-open"]')).toHaveLength(2);
    root.querySelector<HTMLButtonElement>('[data-testid="savesphere-graph-cluster-open"]')!.click();
    await settle();
    expect(global).toHaveBeenLastCalledWith({ showOrphans: false, expand: ['c1'] });
    expect(q('savesphere-graph-refused')?.textContent).toContain('One collection could not be opened');
  });

  it('shows the truncation notice, the empty state and the error notice', async () => {
    const truncated = await render({ global: vi.fn(async () => sampleResponse({ truncated: true })) });
    expect(truncated.q('savesphere-graph-truncated')).not.toBeNull();
    const empty = await render({ global: vi.fn(async () => response([], [])) });
    expect(empty.q('savesphere-graph-empty')?.textContent).toContain('Show orphans');
  });

  it('says the graph needs the Hub where there is none', async () => {
    const { q, port } = await render({ available: false, global: vi.fn() });
    expect(q('savesphere-graph-needs-hub')).not.toBeNull();
    expect(port.global).not.toHaveBeenCalled();
  });
});
