import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { SaveSphereCommentAnchor, SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import { bindInkComments } from './bind-ink-comments';
import { CanvasCommentTools } from './canvas-comment-tools';
import { ItemCommentsState, type CommentsGateway } from './item-comments.state';
import { PdfCommentTools } from './pdf-comment-tools';

const thread = (id: string, anchor: SaveSphereCommentAnchor, orphaned = false): SaveSphereCommentThread => ({
  id, itemId: 'i1', anchor, quote: '', orphaned, resolved: null, createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z',
  comments: [{ id: `c-${id}`, author: { kind: 'guest', name: 'Ana' }, mine: false, body: 'Here', createdAt: '2026-12-02T00:00:00.000Z', editedAt: null }],
});

async function comments(threads: SaveSphereCommentThread[]): Promise<ItemCommentsState> {
  const state = new ItemCommentsState('i1', { list: vi.fn(async () => threads) } as unknown as CommentsGateway, () => null);
  await state.refresh();
  return state;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const click = (root: ParentNode, label: string): void => [...root.querySelectorAll('button')].find((b) => b.textContent!.trim() === label || b.getAttribute('aria-label') === label)!.click();

describe('PDF comment marks', () => {
  it('marks a thread on its page, chooses a page or selected text, and jumps to a thread', async () => {
    const page = document.createElement('div');
    document.body.appendChild(page);
    const transform = { scale: 1, rotation: 0, matrix: [1, 0, 0, -1, 0, 100], width: 80, height: 100 };
    const viewer = {
      on: vi.fn(() => () => undefined),
      getRenderedPages: () => [{ pageIndex: 0, element: page, overlay: page, transform }],
      getPageTransform: () => transform,
      selectionToAnchors: () => [{ pageIndex: 0, quads: [[1, 2, 3, 2, 1, 1, 3, 1]], quote: { exact: 'words' } }],
      scrollToDestination: vi.fn(),
      scrollElement: page,
    };
    const state = await comments([
      thread('t1', { kind: 'pdf', attachmentId: 'a1', page: 0, quads: [[10, 90, 30, 90, 10, 80, 30, 80]] }),
      thread('t2', { kind: 'pdf', attachmentId: 'other', page: 0, quads: [[0, 0, 1, 0, 0, 1, 1, 1]] }),
      thread('t3', { kind: 'pdf', attachmentId: 'a1', page: 0, quads: [[0, 0, 1, 0, 0, 1, 1, 1]] }, true),
    ]);
    const fixture = TestBed.createComponent(PdfCommentTools);
    fixture.componentRef.setInput('viewer', viewer);
    fixture.componentRef.setInput('comments', state);
    fixture.componentRef.setInput('attachmentId', 'a1');
    fixture.componentRef.setInput('canComment', true);
    fixture.detectChanges();
    expect(page.querySelectorAll('[data-comment-marker]')).toHaveLength(1);
    expect([...state.located()]).toEqual(['t1']);
    page.querySelector<HTMLElement>('[data-comment-marker]')!.click();
    expect(state.active()).toBe('t1');

    click(fixture.nativeElement, 'Comment on this page');
    // Through JSON, as it is sent: the corner arithmetic gives -0.
    expect(JSON.parse(JSON.stringify(state.target()!.anchor))).toEqual({ kind: 'pdf', attachmentId: 'a1', page: 0, quads: [[0, 100, 80, 100, 0, 0, 80, 0]] });
    click(fixture.nativeElement, 'Comment on selected text');
    expect(state.target()).toMatchObject({ detail: 'words', anchor: { quote: 'words' } });
    state.show('t1');
    fixture.detectChanges();
    expect(viewer.scrollToDestination).toHaveBeenCalledWith({ pageIndex: 0, x: 10, y: 90 });
    fixture.destroy();
    expect(page.querySelector('[data-comment-layer]')).toBeNull();
    page.remove();
  });
});

describe('canvas comment marks', () => {
  it('marks elements and points, and chooses the element or point at the centre of the view', async () => {
    const element = document.createElement('div');
    let hit: { id: string } | undefined = { id: 'el' };
    const view = {
      element,
      camera: { zoom: 1 },
      viewSize: { width: 200, height: 100 },
      index: { boundsOf: (id: string) => (id === 'el' ? { x0: 0, y0: 0, x1: 10, y1: 10 } : undefined), hitTest: () => hit },
      worldToScreen: (x: number, y: number) => [x, y],
      screenToWorld: (x: number, y: number) => [x, y],
      onCameraChange: () => () => undefined,
      reveal: vi.fn(),
    };
    const state = await comments([thread('t1', { kind: 'canvas', elementId: 'el' }), thread('t2', { kind: 'canvas', point: { x: 4, y: 5 } }), thread('t3', { kind: 'canvas', elementId: 'gone' })]);
    const fixture = TestBed.createComponent(CanvasCommentTools);
    fixture.componentRef.setInput('view', view);
    fixture.componentRef.setInput('store', { onChange: () => () => undefined });
    fixture.componentRef.setInput('comments', state);
    fixture.componentRef.setInput('canComment', true);
    fixture.detectChanges();
    expect(element.querySelectorAll('[data-comment-marker]')).toHaveLength(2);
    expect([...state.located()].sort()).toEqual(['t1', 't2']);
    click(fixture.nativeElement, 'Comment on the centre of the view');
    expect(state.target()!.anchor).toEqual({ kind: 'canvas', elementId: 'el' });
    hit = undefined;
    click(fixture.nativeElement, 'Comment on the centre of the view');
    expect(state.target()!.anchor).toEqual({ kind: 'canvas', point: { x: 100, y: 50 } });
    state.show('t2');
    fixture.detectChanges();
    expect(view.reveal).toHaveBeenCalledWith({ x0: 4, y0: 5, x1: 4, y1: 5 });
  });
});

describe('ink comment marks', () => {
  it('marks an ink block beside the editor, offers the whole drawing while marking, and cleans up', async () => {
    const host = document.createElement('div');
    const body = document.createElement('div');
    const block = document.createElement('div');
    body.appendChild(block);
    host.appendChild(body);
    document.body.appendChild(host);
    const editor = {
      isDestroyed: false,
      on: vi.fn(),
      off: vi.fn(),
      view: { dom: body, nodeDOM: () => block, state: { doc: { descendants: (visit: (node: unknown, position: number) => void) => visit({ type: { name: 'inkBlock' }, attrs: { blockId: 'b1' } }, 0) } } },
    };
    const state = await comments([thread('t1', { kind: 'ink', blockId: 'b1', rect: { x: 1, y: 2, width: 3, height: 4 } }), thread('t2', { kind: 'ink', blockId: 'gone', rect: { x: 0, y: 0, width: 1, height: 1 } })]);
    const unbind = bindInkComments(editor as never, state, TestBed.inject(Injector));
    TestBed.tick();
    await settle();
    expect(host.querySelectorAll('[data-comment-marker]')).toHaveLength(1);
    expect(body.querySelector('[data-comment-marker]')).toBeNull();
    expect([...state.located()]).toEqual(['t1']);
    expect(state.drawings()).toBe(1);
    state.marking.set(true);
    TestBed.tick();
    await settle();
    click(host, 'Comment on the whole of drawing 1');
    expect(state.target()!.anchor).toMatchObject({ kind: 'ink', blockId: 'b1' });
    expect(state.marking()).toBe(false);
    unbind();
    expect(host.children).toHaveLength(1);
    expect(state.located().size).toBe(0);
    host.remove();
  });
});
