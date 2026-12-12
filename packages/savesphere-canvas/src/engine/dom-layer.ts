/**
 * The DOM layer of the canvas (PD-233): text and card elements are real DOM nodes, because they need real text input and live content. They sit above the tile canvas under ONE world-layer transform
 * (`translate(tx, ty) scale(zoom)` on the parent, so panning and zooming touch one style, not 260), are culled with the same `rbush` query as the tiles, and are capped at about 260 visible nodes
 * (the ones nearest the centre of the view win). A node narrower than 36 px on screen is not a node: the tile paints a placeholder instead.
 *
 * What a node contains is the host's business: `DomLayerRenderer` callbacks mount and update it (the default renderers here show plain text and a plain card; Milestone 991's text editing and
 * Milestone 993's live cards plug in through the same callbacks). A node is `pointer-events: none` so pan and zoom reach the view; an editor turns events on for its own node.
 */
import { IDENTITY, multiply } from '../geometry.js';
import type { CullEntry } from '../spatial-index.js';
import type { CanvasStore } from '../store.js';
import type { Bounds, CanvasElement, Matrix, Vec } from '../types.js';
import { resolveColor, type ThemeColors } from './element-painters.js';
import type { Camera } from './viewport.js';

/** About 260 visible nodes (PD-233); a view that wants more shows the ones nearest its centre. */
export const DOM_NODE_CAP = 260;

export type DomLayerKind = 'text' | 'card';

export interface DomNodeContext {
  colors: ThemeColors;
  store: CanvasStore;
}

export interface DomLayerRenderer {
  /** The node was just created (and is attached): fill it. */
  mount(node: HTMLElement, el: CanvasElement, ctx: DomNodeContext): void;
  /** The element changed (a local or remote edit) or the colours were re-read: bring the node up to date. Absent: the node is emptied and `mount` runs again. */
  update?(node: HTMLElement, el: CanvasElement, ctx: DomNodeContext): void;
  /** The node is about to be removed (scrolled out of view, over the cap, deleted). */
  unmount?(node: HTMLElement, el: CanvasElement): void;
}

export type DomLayerRenderers = Partial<Record<DomLayerKind, DomLayerRenderer>>;

export interface DomCandidate {
  element: CanvasElement;
  bounds: Bounds;
}

/** The text and card elements of a cull that are big enough to be nodes (not placeholders), in draw order. */
export function domCandidates(entries: readonly CullEntry[]): DomCandidate[] {
  const out: DomCandidate[] = [];
  for (const e of entries) if ((e.element.kind === 'text' || e.element.kind === 'card') && e.detail === 'full') out.push({ element: e.element, bounds: e.bounds });
  return out;
}

/** At most `cap` candidates, the nearest the world point `centre` first kept; the draw order of the kept ones is unchanged. */
export function selectDomNodes(candidates: readonly DomCandidate[], centre: Vec, cap: number = DOM_NODE_CAP): DomCandidate[] {
  if (candidates.length <= cap) return [...candidates];
  const dist = (c: DomCandidate): number => Math.hypot((c.bounds.x0 + c.bounds.x1) / 2 - centre[0], (c.bounds.y0 + c.bounds.y1) / 2 - centre[1]);
  const keep = new Set(
    candidates
      .map((c, i) => ({ i, d: dist(c) }))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .slice(0, Math.max(0, cap))
      .map((x) => x.i),
  );
  return candidates.filter((_, i) => keep.has(i));
}

const matrixCss = (m: Readonly<Matrix>): string => `matrix(${m[0]},${m[1]},${m[2]},${m[3]},${m[4]},${m[5]})`;

interface Mounted {
  node: HTMLElement;
  el: CanvasElement;
  dirty: boolean;
  /** The CSS transform last written, so an unchanged node is not touched. */
  matrix: string;
}

export interface DomSyncOptions {
  cap?: number;
  /** The transient drag layer's moving elements and its matrix: their nodes follow the drag. */
  transient?: { ids: ReadonlySet<string>; matrix: Readonly<Matrix> };
}

export interface DomSyncResult {
  mounted: number;
  /** More candidates than the cap: the farthest are not shown. */
  capped: boolean;
}

export class DomLayer {
  readonly element: HTMLElement;
  private readonly nodes = new Map<string, Mounted>();

  constructor(
    private readonly doc: Document,
    private renderers: DomLayerRenderers = DEFAULT_RENDERERS,
  ) {
    this.element = doc.createElement('div');
    this.element.setAttribute('data-canvas-dom-layer', '');
    Object.assign(this.element.style, { position: 'absolute', left: '0', top: '0', width: '0', height: '0', transformOrigin: '0 0', pointerEvents: 'none' });
  }

  get size(): number {
    return this.nodes.size;
  }

  mountedIds(): string[] {
    return Array.from(this.nodes.keys());
  }

  nodeFor(id: string): HTMLElement | undefined {
    return this.nodes.get(id)?.node;
  }

  setRenderers(renderers: DomLayerRenderers): void {
    this.renderers = renderers;
    this.markAllDirty();
  }

  /** The one transform of the whole layer. */
  setCamera(cam: Camera): void {
    this.element.style.transform = `translate(${cam.tx}px,${cam.ty}px) scale(${cam.zoom})`;
  }

  markDirty(ids: Iterable<string>): void {
    for (const id of ids) {
      const m = this.nodes.get(id);
      if (m) m.dirty = true;
    }
  }

  markAllDirty(): void {
    for (const m of this.nodes.values()) m.dirty = true;
  }

  /** Make the nodes match the candidates (capped, nearest `centre` first): create, update, reposition and remove. */
  sync(candidates: readonly DomCandidate[], centre: Vec, ctx: DomNodeContext, opt: DomSyncOptions = {}): DomSyncResult {
    const cap = opt.cap ?? DOM_NODE_CAP;
    const chosen = selectDomNodes(candidates, centre, cap);
    const keep = new Set(chosen.map((c) => c.element.id));
    for (const [id, m] of Array.from(this.nodes)) {
      if (!keep.has(id)) this.remove(id, m);
    }
    for (const c of chosen) {
      const el = c.element;
      const renderer = this.renderers[el.kind as DomLayerKind];
      if (!renderer) continue;
      let m = this.nodes.get(el.id);
      if (!m) {
        const node = this.doc.createElement('div');
        node.setAttribute('data-canvas-id', el.id);
        node.setAttribute('data-canvas-kind', el.kind);
        this.element.appendChild(node);
        m = { node, el, dirty: false, matrix: '' };
        this.nodes.set(el.id, m);
        this.layout(m, el, opt);
        renderer.mount(node, el, ctx);
      } else {
        m.el = el;
        this.layout(m, el, opt);
        if (m.dirty) {
          m.dirty = false;
          if (renderer.update) renderer.update(m.node, el, ctx);
          else {
            m.node.replaceChildren();
            renderer.mount(m.node, el, ctx);
          }
        }
      }
    }
    return { mounted: this.nodes.size, capped: candidates.length > cap };
  }

  private layout(m: Mounted, el: CanvasElement, opt: DomSyncOptions): void {
    const style = m.node.style;
    const matrix = opt.transient?.ids.has(el.id) ? multiply(el.transform ?? IDENTITY, opt.transient.matrix) : (el.transform ?? IDENTITY);
    const css = matrixCss(matrix);
    if (m.matrix === '') {
      Object.assign(style, { position: 'absolute', left: '0', top: '0', transformOrigin: '0 0', overflow: 'hidden', boxSizing: 'border-box', pointerEvents: 'none', contain: 'layout paint style' });
    }
    const size = `${el.w ?? 0}px`;
    const height = `${el.h ?? 0}px`;
    if (style.width !== size) style.width = size;
    if (style.height !== height) style.height = height;
    if (m.matrix !== css) {
      style.transform = css;
      m.matrix = css;
    }
  }

  private remove(id: string, m: Mounted): void {
    this.renderers[m.el.kind as DomLayerKind]?.unmount?.(m.node, m.el);
    m.node.remove();
    this.nodes.delete(id);
  }

  destroy(): void {
    for (const [id, m] of Array.from(this.nodes)) this.remove(id, m);
    this.element.remove();
  }
}

// ---- the default renderers: plain text and a plain card ---------------------------------------------------------------------------------------------------

const TEXT_SIZE = 16;
const TEXT_LINE = 20;
const SNIPPET_CHARS = 600;
const TITLE_CHARS = 200;

function fillText(node: HTMLElement, el: CanvasElement, ctx: DomNodeContext): void {
  node.style.color = resolveColor(el.style?.stroke, ctx.colors, ctx.colors.fg);
  node.style.font = `${TEXT_SIZE}px/${TEXT_LINE}px sans-serif`;
  node.style.whiteSpace = 'pre-wrap';
  node.style.overflowWrap = 'anywhere';
  node.textContent = ctx.store.text(el.id);
}

const textRenderer: DomLayerRenderer = { mount: fillText, update: fillText };

function fillCard(node: HTMLElement, el: CanvasElement, ctx: DomNodeContext): void {
  const data = (el.data as Record<string, unknown> | undefined) ?? {};
  const doc = node.ownerDocument;
  node.style.background = resolveColor(el.style?.fill, ctx.colors, ctx.colors.surface);
  node.style.border = `${typeof el.style?.sw === 'number' && el.style.sw >= 0 ? el.style.sw : 1}px solid ${resolveColor(el.style?.stroke, ctx.colors, ctx.colors.border)}`;
  node.style.borderRadius = '8px';
  node.style.padding = '8px 12px';
  node.style.color = ctx.colors.fg;
  node.style.font = '14px/1.35 sans-serif';
  const title = doc.createElement('div');
  title.textContent = (typeof data.title === 'string' ? data.title : '').replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS);
  Object.assign(title.style, { fontWeight: '600', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
  const children: HTMLElement[] = [title];
  const tags = Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === 'string').slice(0, 8) : [];
  if (tags.length > 0) {
    const line = doc.createElement('div');
    line.textContent = tags.map((t) => `#${t}`).join(' ');
    Object.assign(line.style, { color: ctx.colors.accent, fontSize: '11px', marginTop: '4px' });
    children.push(line);
  }
  if (typeof data.snippet === 'string' && data.snippet !== '') {
    const snippet = doc.createElement('div');
    snippet.textContent = data.snippet.slice(0, SNIPPET_CHARS);
    Object.assign(snippet.style, { color: ctx.colors.muted, fontSize: '12px', marginTop: '4px', overflow: 'hidden' });
    children.push(snippet);
  }
  node.replaceChildren(...children);
}

const cardRenderer: DomLayerRenderer = { mount: fillCard, update: fillCard };

export const DEFAULT_RENDERERS: DomLayerRenderers = { text: textRenderer, card: cardRenderer };
