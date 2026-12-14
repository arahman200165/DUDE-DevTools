import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GRAPH_ENVIRONMENT, SAVESPHERE_GRAPH_PORT } from '../graph.token';
import { createFakeEnvironment, createFakeGraphPort, node, response, sampleResponse } from '../testing/graph-fixtures';
import { SaveSphereLocalGraph } from './savesphere-local-graph';

@Component({ imports: [SaveSphereLocalGraph], template: '<app-savesphere-local-graph [itemId]="id" [openToken]="token" />' })
class Host {
  id = 'a';
  token: string | null = null;
}

async function render(portOverrides: Parameters<typeof createFakeGraphPort>[0] = {}, token: string | null = null) {
  TestBed.resetTestingModule();
  const port = createFakeGraphPort(portOverrides);
  const { environment } = createFakeEnvironment();
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_GRAPH_PORT, useValue: port }, { provide: GRAPH_ENVIRONMENT, useValue: environment }] });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.token = token;
  fixture.detectChanges();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  await settle();
  const root = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  return { port, q, root, settle, navigate, fixture };
}

describe('app-savesphere-local-graph', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads nothing until the section is opened, then loads depth 1', async () => {
    const { port, q, settle } = await render();
    expect(port.local).not.toHaveBeenCalled();
    expect(q('savesphere-local-graph-toggle')?.textContent).toContain('Show graph');
    q<HTMLButtonElement>('savesphere-local-graph-toggle')!.click();
    await settle();
    expect(port.local).toHaveBeenCalledExactlyOnceWith('a', 1);
    expect(q('savesphere-graph-canvas')).not.toBeNull();
    expect(q('savesphere-local-graph-counts')?.textContent).toContain('4 items, 2 links');
  });

  it('opens at once with a token (Ctrl+K Show local graph) and changes depth', async () => {
    const { port, q, settle } = await render({}, 'tok');
    expect(port.local).toHaveBeenCalledWith('a', 1);
    q<HTMLButtonElement>('savesphere-local-graph-depth-3')!.click();
    await settle();
    expect(port.local).toHaveBeenLastCalledWith('a', 3);
    expect(q('savesphere-local-graph-depth-3')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('toggles the list view, whose rows open that item', async () => {
    const { q, root, settle, navigate } = await render({}, 'tok');
    q<HTMLButtonElement>('savesphere-local-graph-list-toggle')!.click();
    await settle();
    expect(q('savesphere-graph-canvas')).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-node-id="b"] [data-testid="savesphere-graph-row-open"]')!.click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', 'b']);
    root.querySelector<HTMLButtonElement>('[data-node-id="a"] [data-testid="savesphere-graph-row-open"]')!.click();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('says there are no connections yet instead of drawing a lone node', async () => {
    const { q } = await render({ local: vi.fn(async () => response([node('a')], [])) }, 'tok');
    expect(q('savesphere-local-graph-empty')?.textContent).toContain('No connections yet');
    expect(q('savesphere-graph-canvas')).toBeNull();
  });

  it('shows the truncation sentence and an error notice with Retry', async () => {
    const truncated = await render({ local: vi.fn(async () => sampleResponse({ truncated: true })) }, 'tok');
    expect(truncated.root.textContent).toContain('larger than the 5,000-item limit');
    const failing = await render({ local: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(sampleResponse()) }, 'tok');
    expect(failing.root.querySelector('[role="alert"]')).not.toBeNull();
  });
});
