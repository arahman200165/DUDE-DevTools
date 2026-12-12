/**
 * The inline editor of a canvas text element (PD-233, Milestone 991 part B). A minimal Tiptap instance bound with Collaboration to the element's `f` Y.XmlFragment: paragraphs and the inline marks of
 * the note schema (bold, italic, strike, code, link) and nothing else, no headings, lists, tables or wikilinks. It is mounted ONLY while the element is edited (`CanvasView` renders every other
 * text element as a static DOM node) and destroyed when the edit ends, so a canvas with hundreds of text elements carries one editor at most.
 *
 * Undo while editing is the Collaboration extension's (its own `UndoManager` over this fragment); the canvas history does not record the typing. Remote updates are held by the sync layer's
 * `RemoteUpdateHold` while an IME composes (see `savesphere-canvas`): this module only exposes `dom`, the element composition events fire on.
 *
 * Browser-only (Tiptap and ProseMirror), loaded by dynamic import on the first edit.
 */
import { Editor, type Extensions } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import StarterKit from '@tiptap/starter-kit';
import type * as Y from 'yjs';

export interface CanvasTextEditorOptions {
  /** The node the editor mounts into (the DOM layer's node of the element, emptied first). */
  element: HTMLElement;
  /** The element's `f` fragment. */
  fragment: Y.XmlFragment;
  /** The accessible name of the editing region. */
  label?: string;
  /** Escape was pressed: the host ends the edit. */
  onEscape?: () => void;
  /** The editor lost focus (the user clicked or tabbed away): the host ends the edit. */
  onBlur?: () => void;
  /** The content (and so the height) changed. */
  onChange?: () => void;
}

export interface CanvasTextEditor {
  /** The editable element; composition events fire on it. */
  readonly dom: HTMLElement;
  /** The Tiptap editor, for commands (the toolbar's bold and italic) and specs. */
  readonly editor: Editor;
  focus(position?: 'start' | 'end' | 'all'): void;
  /** No text at all (only empty paragraphs). */
  isEmpty(): boolean;
  /** The height of the content in CSS pixels at zoom 1, to fit the element's box when the edit ends. */
  contentHeight(): number;
  destroy(): void;
}

/** The extension set: the StarterKit pared down to paragraphs, text, hard breaks and the five inline marks, bound to the fragment. */
export function canvasTextExtensions(fragment: Y.XmlFragment): Extensions {
  return [
    StarterKit.configure({
      undoRedo: false, // the Collaboration extension brings Yjs undo
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      codeBlock: false,
      horizontalRule: false,
      underline: false,
      dropcursor: false,
      gapcursor: false,
      trailingNode: false,
      // the host decides what a click on a link does; the editor never navigates
      link: { openOnClick: false, autolink: false, linkOnPaste: true },
      paragraph: { HTMLAttributes: { style: 'margin:0' } },
    }),
    Collaboration.configure({ fragment }),
  ];
}

export function createCanvasTextEditor(options: CanvasTextEditorOptions): CanvasTextEditor {
  const { element } = options;
  element.replaceChildren();
  const editor = new Editor({
    element,
    extensions: canvasTextExtensions(options.fragment),
    editable: true,
    autofocus: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': options.label ?? 'Text element',
        style: 'outline:none;min-height:1em;white-space:pre-wrap;overflow-wrap:anywhere;cursor:text',
      },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Escape') {
          options.onEscape?.();
          return true;
        }
        return false;
      },
    },
    onUpdate: () => options.onChange?.(),
    onBlur: () => options.onBlur?.(),
  });
  const dom = editor.view.dom as HTMLElement;
  // the DOM layer's nodes ignore the pointer so pan and zoom reach the view; the node being edited takes it
  element.style.pointerEvents = 'auto';
  return {
    dom,
    editor,
    focus: (position = 'end') => {
      editor.commands.focus(position);
    },
    isEmpty: () => editor.state.doc.textContent.trim() === '',
    contentHeight: () => Math.ceil(dom.scrollHeight),
    destroy: () => {
      element.style.pointerEvents = 'none';
      editor.destroy();
      element.replaceChildren();
    },
  };
}
