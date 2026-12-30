import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';

/**
 * Comment anchors over a note body (32-SS6, Milestone 1074, PD-276). Highlights are ProseMirror DECORATIONS: nothing here changes the document or the Yjs state, so a view-only reader sends nothing.
 * An anchor is two encoded Yjs relative positions (base64), so it follows the text through edits. Needs an editor bound to a document (Collaboration); without one it highlights and offers nothing.
 */
export interface CommentHighlight {
  /** The thread. */
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** A resolved thread is highlighted only while it is the active one. */
  readonly resolved: boolean;
}

/** A selection of note text a comment can be attached to. */
export interface CommentSelection {
  readonly from: string;
  readonly to: string;
  /** For showing what was selected only: the Hub derives the stored quote itself. */
  readonly text: string;
}

export interface CommentHighlightsHost {
  /** A highlight was clicked. */
  onActivate?(threadId: string): void;
  /** The threads whose text is in the document as drawn, whenever that set changes. */
  onLocated?(threadIds: ReadonlySet<string>): void;
  /** The text selected in the body; null when the selection in the body collapses. A selection moved elsewhere (to the comment box) is not reported. */
  onSelection?(selection: CommentSelection | null): void;
}

export interface CommentHighlights {
  set(list: readonly CommentHighlight[], activeId: string | null): void;
  /** Scrolls to the thread's text and puts the focus there. False when the text is not in the document. */
  reveal(threadId: string): boolean;
  destroy(): void;
}

interface State {
  readonly list: readonly CommentHighlight[];
  readonly active: string | null;
  readonly located: ReadonlySet<string>;
  readonly decorations: DecorationSet;
}

export const COMMENT_HIGHLIGHT_CLASS = 'dude-comment-highlight';
export const COMMENT_ACTIVE_CLASS = 'dude-comment-active';

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

function positionOf(state: EditorState, encoded: string): number | null {
  const sync = ySyncPluginKey.getState(state);
  if (!sync?.binding || sync.binding.mapping.size === 0) return null;
  try {
    return relativePositionToAbsolutePosition(sync.doc, sync.type, Y.decodeRelativePosition(fromBase64(encoded)), sync.binding.mapping);
  } catch {
    return null;
  }
}

function build(state: EditorState, list: readonly CommentHighlight[], active: string | null): State {
  const decorations: Decoration[] = [];
  const located = new Set<string>();
  for (const highlight of list) {
    const a = positionOf(state, highlight.from);
    const b = positionOf(state, highlight.to);
    if (a === null || b === null || a === b) continue;
    const [from, to] = a < b ? [a, b] : [b, a];
    located.add(highlight.id);
    const isActive = highlight.id === active;
    if (highlight.resolved && !isActive) continue;
    // The active thread's text can take the focus in a read-only body (set here, not on the element: ProseMirror redraws what is changed under it).
    const attributes: Record<string, string> = isActive
      ? { class: `${COMMENT_HIGHLIGHT_CLASS} ${COMMENT_ACTIVE_CLASS}`, 'data-comment-thread': highlight.id, tabindex: '-1' }
      : { class: COMMENT_HIGHLIGHT_CLASS, 'data-comment-thread': highlight.id };
    decorations.push(Decoration.inline(from, to, attributes, { id: highlight.id }));
  }
  return { list, active, located, decorations: DecorationSet.create(state.doc, decorations) };
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((id) => b.has(id));

export function attachCommentHighlights(editor: Editor, host: CommentHighlightsHost = {}): CommentHighlights {
  const key = new PluginKey<State>('dude-comment-highlights');
  let reported: ReadonlySet<string> = new Set();
  const plugin = new Plugin<State>({
    key,
    state: {
      init: (_config, state) => build(state, [], null),
      apply(tr, previous, _old, state) {
        const meta = tr.getMeta(key) as { list: readonly CommentHighlight[]; active: string | null } | undefined;
        if (meta !== undefined) return build(state, meta.list, meta.active);
        // A change from the Yjs side replaces the content, so positions are read again. A local edit is not in the Yjs document yet: what is drawn is moved with it.
        if ((tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined)?.isChangeOrigin === true) return build(state, previous.list, previous.active);
        return tr.docChanged ? { ...previous, decorations: previous.decorations.map(tr.mapping, tr.doc) } : previous;
      },
    },
    props: { decorations: (state) => key.getState(state)?.decorations },
    view: () => ({
      update(view) {
        const located = key.getState(view.state)?.located;
        if (located === undefined || sameSet(located, reported)) return;
        reported = located;
        host.onLocated?.(located);
      },
    }),
  });
  editor.registerPlugin(plugin);

  const view = editor.view;
  const document = view.dom.ownerDocument;

  const readSelection = (): void => {
    if (editor.isDestroyed || host.onSelection === undefined) return;
    const selection = document.getSelection();
    const { anchorNode, focusNode } = selection ?? {};
    if (!selection || !anchorNode || !focusNode || !view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return;
    if (selection.isCollapsed) return host.onSelection(null);
    const sync = ySyncPluginKey.getState(view.state);
    if (!sync?.binding) return;
    try {
      // The DOM selection, not the editor's: a read-only body keeps no selection of its own.
      const a = view.posAtDOM(anchorNode, selection.anchorOffset);
      const b = view.posAtDOM(focusNode, selection.focusOffset);
      const [from, to] = a < b ? [a, b] : [b, a];
      const text = view.state.doc.textBetween(from, to, ' ', ' ').trim();
      if (text === '') return host.onSelection(null);
      const encode = (position: number): string => toBase64(Y.encodeRelativePosition(absolutePositionToRelativePosition(position, sync.type, sync.binding.mapping)));
      host.onSelection({ from: encode(from), to: encode(to), text });
    } catch {
      host.onSelection(null);
    }
  };
  document.addEventListener('selectionchange', readSelection);

  const onClick = (event: Event): void => {
    const id = (event.target as Element | null)?.closest?.('[data-comment-thread]')?.getAttribute('data-comment-thread');
    if (id) host.onActivate?.(id);
  };
  view.dom.addEventListener('click', onClick);

  const send = (list: readonly CommentHighlight[], active: string | null): void => {
    if (!editor.isDestroyed) view.dispatch(view.state.tr.setMeta(key, { list, active }).setMeta('addToHistory', false));
  };

  return {
    set: send,
    reveal(threadId) {
      if (editor.isDestroyed) return false;
      const current = key.getState(view.state);
      if (current === undefined || !current.located.has(threadId)) return false;
      if (current.active !== threadId) send(current.list, threadId);
      const [found] = key.getState(view.state)!.decorations.find(undefined, undefined, (spec) => spec['id'] === threadId);
      if (found === undefined) return false;
      const element = [...view.dom.querySelectorAll<HTMLElement>('[data-comment-thread]')].find((node) => node.getAttribute('data-comment-thread') === threadId);
      element?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
      if (view.editable) {
        // The caret, not a selection: nothing is offered as a new comment, and the next key types there.
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(found.from))));
        view.focus();
      } else {
        element?.focus();
      }
      return true;
    },
    destroy() {
      document.removeEventListener('selectionchange', readSelection);
      if (editor.isDestroyed) return;
      view.dom.removeEventListener('click', onClick);
      editor.unregisterPlugin(key);
    },
  };
}
