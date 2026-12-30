import { effect, untracked, type Injector } from '@angular/core';
import type { Editor } from '@tiptap/core';
import { attachCommentHighlights } from '@dude-devtools/savesphere-editor/comment-highlights';
import { bindInkComments } from './bind-ink-comments';
import type { ItemCommentsState } from './item-comments.state';

/**
 * Connects a note body to its comments (Milestone 1074): highlights, the selection to comment on, jumping to a thread's text, and marks on drawings (1075). Import it only from a component that already holds the editor (it brings
 * Tiptap with it). Call it untracked; returns the unbind.
 */
export function bindNoteComments(editor: Editor, comments: ItemCommentsState, injector: Injector): () => void {
  const highlights = attachCommentHighlights(editor, {
    onActivate: (threadId) => comments.activate(threadId),
    onLocated: (ids) => comments.setLocated('text', ids),
    onSelection: (selection) => comments.selection.set(selection),
  });
  const draw = effect(() => {
    const list = comments.highlights();
    const active = comments.active();
    untracked(() => highlights.set(list, active));
  }, { injector });
  // Only a request made while this body is open.
  let seen = untracked(comments.reveal);
  const jump = effect(() => {
    const request = comments.reveal();
    if (request === null || request === seen) return;
    seen = request;
    untracked(() => highlights.reveal(request.threadId));
  }, { injector });
  const unbindInk = bindInkComments(editor, comments, injector);
  return () => {
    draw.destroy();
    jump.destroy();
    highlights.destroy();
    comments.setLocated('text', new Set());
    unbindInk();
    comments.selection.set(null);
  };
}
