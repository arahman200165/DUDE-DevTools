import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import { ItemCommentsPanel } from './item-comments-panel';
import { ItemCommentsState, type CommentsGateway } from './item-comments.state';

const comment = (id: string, mine: boolean, body: string) => ({ id, author: { kind: 'guest' as const, name: 'Ana' }, mine, body, createdAt: '2026-12-02T00:00:00.000Z', editedAt: null });
const thread = (over: Partial<SaveSphereCommentThread> = {}): SaveSphereCommentThread => ({
  id: 't1', itemId: 'i1', anchor: { kind: 'item' }, quote: '', orphaned: false, resolved: null, createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z',
  comments: [comment('c1', false, 'Theirs')], ...over,
});

async function make(options: { canComment?: boolean; ownerMode?: boolean; threads?: SaveSphereCommentThread[] } = {}) {
  let threads = options.threads ?? [thread()];
  const gateway = {
    list: vi.fn(async () => threads),
    create: vi.fn(async () => thread({ id: 't2' })),
    reply: vi.fn(async () => thread()),
    setResolved: vi.fn(async () => (threads = [thread({ resolved: { at: '2026-12-03T00:00:00.000Z', by: { kind: 'owner', name: 'Sam' } } })])[0]!),
    edit: vi.fn(async () => thread()),
    remove: vi.fn(async () => {
      threads = [];
      return null;
    }),
  } satisfies CommentsGateway;
  const state = new ItemCommentsState('i1', gateway, () => 'Failed.');
  await state.refresh();
  const fixture = TestBed.createComponent(ItemCommentsPanel);
  fixture.componentRef.setInput('state', state);
  fixture.componentRef.setInput('canComment', options.canComment ?? false);
  fixture.componentRef.setInput('ownerMode', options.ownerMode ?? false);
  const element = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  };
  await settle();
  const button = (label: string) => [...element.querySelectorAll('button')].find((b) => b.textContent!.trim() === label);
  const type = (selector: string, text: string): void => {
    const box = element.querySelector<HTMLTextAreaElement>(selector)!;
    box.value = text;
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return { gateway, state, element, settle, button, type };
}

describe('item comments panel', () => {
  it('shows threads with no way to write for a reader', async () => {
    const page = await make();
    expect(page.element.textContent).toContain('Theirs');
    expect(page.element.querySelector('textarea')).toBeNull();
    for (const label of ['Reply', 'Resolve', 'Edit', 'Delete']) expect(page.button(label)).toBeUndefined();
  });

  it('adds, replies, resolves, and comments on the selected text', async () => {
    const page = await make({ canComment: true });
    page.type('#item-comments-new', 'About the item');
    page.button('Add comment')!.click();
    await page.settle();
    expect(page.gateway.create).toHaveBeenLastCalledWith('i1', { kind: 'item' }, 'About the item');

    page.state.selection.set({ from: 'AAAA', to: 'BBBB', text: 'these words' });
    await page.settle();
    page.button('Comment on selected text “these words”')!.click();
    await page.settle();
    page.type('#item-comments-new', 'About the words');
    page.button('Add comment')!.click();
    await page.settle();
    expect(page.gateway.create).toHaveBeenLastCalledWith('i1', { kind: 'text', from: 'AAAA', to: 'BBBB' }, 'About the words');

    page.type('#comment-reply-t1', 'Agreed');
    page.button('Reply')!.click();
    await page.settle();
    expect(page.gateway.reply).toHaveBeenCalledWith('i1', 't1', 'Agreed');
    page.button('Resolve')!.click();
    await page.settle();
    expect(page.gateway.setResolved).toHaveBeenCalledWith('i1', 't1', true);
    expect(page.element.textContent).not.toContain('Theirs');
    page.button('Resolved (1)')!.click();
    await page.settle();
    expect(page.button('Reopen')).toBeDefined();
  });

  it('deletes only after the confirmation, and lets the owner delete another’s', async () => {
    const page = await make({ canComment: true, ownerMode: true });
    expect(page.button('Edit')).toBeUndefined();
    page.button('Delete')!.click();
    await page.settle();
    expect(page.gateway.remove).not.toHaveBeenCalled();
    page.button('Cancel')!.click();
    await page.settle();
    expect(page.button('Delete comment')).toBeUndefined();
    page.button('Delete')!.click();
    await page.settle();
    page.button('Delete comment')!.click();
    await page.settle();
    expect(page.gateway.remove).toHaveBeenCalledWith('i1', 'c1');
    expect(page.element.textContent).toContain('No comments yet.');
  });

  it('offers a guest their own comment to edit and delete, and nobody else’s', async () => {
    const page = await make({ canComment: true, threads: [thread({ comments: [comment('c1', false, 'Theirs'), comment('c2', true, 'Mine')] })] });
    expect(page.element.querySelectorAll('[aria-label="Delete comment by Ana"]')).toHaveLength(1);
    expect(page.element.querySelectorAll('[aria-label="Edit comment by Ana"]')).toHaveLength(1);
  });
});
