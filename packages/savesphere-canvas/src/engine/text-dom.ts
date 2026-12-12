/**
 * The static DOM of a text element (PD-233, Milestone 991 part B). Outside editing a text element is a plain node built from the fragment's formatted runs: no Tiptap, no ProseMirror, nothing to
 * mount for the hundreds of text elements of a canvas. Marks become `strong`, `em`, `s`, `code` and `a` (only for an `http:`, `https:` or `mailto:` address); the text is set with `textContent`,
 * never as HTML, so a hostile run cannot inject markup. The one element being edited is skipped by `update` (the editor owns its node) and `onUnmount` tells the host when its node is culled.
 */
import { fragmentRuns, type TextRun } from '../text.js';
import { resolveColor } from './element-painters.js';
import type { DomLayerRenderer, DomNodeContext } from './dom-layer.js';

export const TEXT_FONT_PX = 16;
export const TEXT_LINE_PX = 20;

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

export const isSafeLink = (href: unknown): href is string => typeof href === 'string' && SAFE_LINK.test(href.trim()) && href.length <= 2048;

/** One paragraph of runs as DOM nodes. An empty paragraph keeps its line with a `br`. */
export function renderParagraph(doc: Document, runs: readonly TextRun[]): HTMLElement {
  const p = doc.createElement('p');
  p.style.margin = '0';
  let any = false;
  for (const run of runs) {
    if (run.t === '') continue;
    any = true;
    let leaf: Node = doc.createTextNode(run.t);
    const wrap = (tag: string, apply?: (el: HTMLElement) => void): void => {
      const el = doc.createElement(tag);
      apply?.(el);
      el.appendChild(leaf);
      leaf = el;
    };
    if (run.code) wrap('code', (el) => Object.assign(el.style, { fontFamily: 'monospace' }));
    if (run.strike) wrap('s');
    if (run.italic) wrap('em');
    if (run.bold) wrap('strong');
    if (run.link && isSafeLink(run.link)) {
      wrap('a', (el) => {
        el.setAttribute('href', run.link!);
        el.setAttribute('rel', 'noopener noreferrer nofollow');
        el.style.textDecoration = 'underline';
      });
    }
    p.appendChild(leaf);
  }
  if (!any) p.appendChild(doc.createElement('br'));
  return p;
}

/** Fill `node` with the runs (replacing what it held). */
export function renderTextContent(node: HTMLElement, runs: readonly (readonly TextRun[])[]): void {
  const doc = node.ownerDocument;
  node.replaceChildren(...(runs.length === 0 ? [renderParagraph(doc, [])] : runs.map((r) => renderParagraph(doc, r))));
}

export interface TextRendererOptions {
  /** True for the element being edited: its node belongs to the editor and is not touched. */
  isEditing?: (id: string) => boolean;
  /** The node of this element is about to be removed (culled, over the cap, deleted). */
  onUnmount?: (id: string) => void;
}

export function createTextRenderer(options: TextRendererOptions = {}): DomLayerRenderer {
  const fill = (node: HTMLElement, id: string, ctx: DomNodeContext, color: unknown): void => {
    node.style.color = resolveColor(color, ctx.colors, ctx.colors.fg);
    if (options.isEditing?.(id)) return;
    Object.assign(node.style, { font: `${TEXT_FONT_PX}px/${TEXT_LINE_PX}px sans-serif`, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
    const frag = ctx.store.fragment(id);
    renderTextContent(node, frag ? fragmentRuns(frag) : []);
  };
  return {
    mount: (node, el, ctx) => fill(node, el.id, ctx, el.style?.stroke),
    update: (node, el, ctx) => fill(node, el.id, ctx, el.style?.stroke),
    unmount: (_node, el) => options.onUnmount?.(el.id),
  };
}
