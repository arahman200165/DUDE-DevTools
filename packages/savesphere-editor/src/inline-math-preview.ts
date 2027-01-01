import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import { findInlineMath, type InlineMathSpan } from '@dude-devtools/savesphere-doc';
import { renderMathToHtml } from './math.js';

/** The class of the hidden source; the host stylesheet gives it `display: none`. */
export const INLINE_MATH_SOURCE_CLASS = 'dude-math-source';
export const INLINE_MATH_CLASS = 'dude-math-inline';

/** The preview of one span. KaTeX output with `trust: false` (math.ts); the source stays the document's text. */
function preview(latex: string, view: EditorView, getPos: () => number | undefined): HTMLElement {
  const dom = view.dom.ownerDocument.createElement('span');
  dom.className = INLINE_MATH_CLASS;
  dom.contentEditable = 'false';
  dom.textContent = latex;
  void renderMathToHtml(latex, false).then(html => {
    dom.innerHTML = html;
  });
  // A click puts the caret into the source, which shows it.
  dom.addEventListener('mousedown', event => {
    const pos = getPos();
    if (!view.editable || pos === undefined) return;
    event.preventDefault();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(pos + 1, view.state.doc.content.size))));
    view.focus();
  });
  return dom;
}

function decorate(editor: Editor, state: EditorState, cache: WeakMap<ProseNode, InlineMathSpan[]>): DecorationSet {
  const decorations: Decoration[] = [];
  const editing = editor.isEditable && editor.isFocused;
  const { from: selectionFrom, to: selectionTo } = state.selection;
  const code = state.schema.marks['code'];
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    let spans = cache.get(node);
    // A leaf (a wikilink, a hard break) counts as one line break, so offsets match positions and no span crosses one.
    if (!spans) cache.set(node, (spans = findInlineMath(node.textBetween(0, node.content.size, '\n', '\n'))));
    for (const span of spans) {
      const from = pos + 1 + span.from;
      const to = pos + 1 + span.to;
      if (code && state.doc.rangeHasMark(from, to, code)) continue;
      if (editing && selectionFrom <= to && selectionTo >= from) continue;
      decorations.push(Decoration.widget(from, (view, getPos) => preview(span.latex, view, getPos), { key: `math:${span.latex}`, side: -1, ignoreSelection: true }));
      decorations.push(Decoration.inline(from, to, { class: INLINE_MATH_SOURCE_CLASS }));
    }
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

/** `$x^2$` drawn as math while the caret is elsewhere (32-SS6, Milestone 1096). The text is the document; nothing here writes to it. */
export const InlineMathPreview = Extension.create({
  name: 'inlineMathPreview',
  addProseMirrorPlugins() {
    const editor = this.editor;
    const cache = new WeakMap<ProseNode, InlineMathSpan[]>();
    return [new Plugin({ key: new PluginKey('dudeInlineMath'), props: { decorations: state => decorate(editor, state, cache) } })];
  },
});
