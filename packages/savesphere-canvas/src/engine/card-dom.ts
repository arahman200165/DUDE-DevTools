/**
 * The DOM of a live item card (32-SS4, Milestone 993, PD-234). A card is a node of the canvas's DOM layer, so it draws above ink and shapes (PD-233, "DOM layers draw above canvas elements") and is culled and
 * capped with the text nodes. What it shows is the CURRENT preview of the item it points at (`CardPreviewCache`), never anything stored in the document: the item type's word, the title, up to three tags and
 * either the first lines of a note (more lines as the card grows: `cardLines`) or a thumbnail. Every string is set with `textContent`, so a hostile title cannot inject markup.
 *
 * States: `ready`; `loading` (the first answer is on its way); a tombstone, "Item deleted" (a purged item), or the same words with the title and a Restore button while the item is in the trash; a vault card, "Vault item"
 * and nothing else (the cache never asks a source about it); `unavailable`, "Item unavailable".
 *
 * Interaction. The node stays `pointer-events: none` so the canvas keeps selecting, moving and resizing it; the two buttons inside it (the title, which opens the item, and Restore) turn pointer events on for
 * themselves and stop `pointerdown` from reaching the canvas, so one tap opens on a touch screen as well. A double click, a double tap and Enter on a selected card open the item through the controller's
 * `open-card` event. Colours come only from the injected `ThemeColors` (the app's design tokens).
 */
import {
  CARD_LAYOUT,
  CARD_PREVIEW_LIMITS,
  CARD_TYPE_LABELS,
  cardAccessibleName,
  cardLines,
  cardItemId,
  cardOffersRestore,
  cardOpensItem,
  cardSubtitle,
  cardTitleText,
  type CardPreview,
  type CardThumbRef,
} from '../cards/card-model.js';
import type { CardPreviewCache } from '../cards/preview-cache.js';
import type { CanvasStore } from '../store.js';
import type { CanvasElement } from '../types.js';
import { resolveColor } from './element-painters.js';
import type { DomLayerRenderer, DomNodeContext } from './dom-layer.js';

export interface CardRendererOptions {
  cache: CardPreviewCache;
  /** Open the item a card points at (a tap on the title, a double click or tap, Enter). Called only for a card whose item exists and is not in the trash. */
  open(itemId: string): void;
  /** Restore a trashed item (the Restore button). Absent: no Restore is offered. The host owns the confirmation convention (restoring is not destructive and asks for none). */
  restore?(itemId: string): void | Promise<void>;
  /**
   * A thumbnail's image URL (an object URL the host made from the attachment's bytes), or null when there is none. Asked once per distinct reference per node. The card checks the decoded size
   * against `CARD_PREVIEW_LIMITS.maxThumbPixels` when the image loads and drops one that is larger.
   */
  thumbnail?(ref: CardThumbRef): Promise<string | null>;
}

interface NodeState {
  thumbKey: string;
  thumbToken: number;
  /** The URL the host gave for `thumbKey` (so a re-fill of the node does not ask again or reload the picture). */
  thumbUrl: string | null;
  /** The thumbnail area of the latest fill: where a late answer lands. */
  box: HTMLElement | null;
}

const STATE = new WeakMap<HTMLElement, NodeState>();

const stateOf = (node: HTMLElement): NodeState => {
  let s = STATE.get(node);
  if (!s) {
    s = { thumbKey: '', thumbToken: 0, thumbUrl: null, box: null };
    STATE.set(node, s);
  }
  return s;
};

const FONT = 'sans-serif';

function styled<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, css: Partial<CSSStyleDeclaration>, text?: string): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  Object.assign(el.style, css);
  if (text !== undefined) el.textContent = text;
  return el;
}

/** The preview a card shows for an element: the cache's (a vault card never reaches the source). */
export const previewOf = (cache: CardPreviewCache, el: Pick<CanvasElement, 'kind' | 'data'>): CardPreview => cache.peekCard(el);

function button(doc: Document, label: string, text: string, color: string, accent: string, onActivate: () => void, css: Partial<CSSStyleDeclaration> = {}): HTMLButtonElement {
  const b = styled(doc, 'button', { all: 'unset', cursor: 'pointer', pointerEvents: 'auto', color, font: `600 14px/${CARD_LAYOUT.headerHeight}px ${FONT}`, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left', ...css }, text);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.tabIndex = 0;
  // the canvas must not start a selection or a drag from a button; the click itself is the activation
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  b.addEventListener('dblclick', (e) => e.stopPropagation());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onActivate();
  });
  b.addEventListener('keydown', (e) => {
    // Enter and Space activate through the click the browser makes; keep canvas shortcuts (delete, arrows...) from firing on a focused button
    e.stopPropagation();
  });
  b.addEventListener('focus', () => {
    b.style.outline = `2px solid ${accent}`;
    b.style.outlineOffset = '1px';
  });
  b.addEventListener('blur', () => {
    b.style.outline = 'none';
  });
  return b;
}

/** Build a card's DOM for its current preview. Exported for the host's specs; the renderer below calls it. */
export function fillCard(node: HTMLElement, el: CanvasElement, ctx: DomNodeContext, options: CardRendererOptions): void {
  const doc = node.ownerDocument;
  const preview = previewOf(options.cache, el);
  const colors = ctx.colors;
  const h = typeof el.h === 'number' ? el.h : 0;
  const itemId = cardItemId(el);
  const muted = preview.state === 'ready' ? colors.fg : colors.muted;
  Object.assign(node.style, {
    background: resolveColor(el.style?.fill, colors, colors.surface),
    border: `${typeof el.style?.sw === 'number' && el.style.sw >= 0 ? el.style.sw : 1}px solid ${resolveColor(el.style?.stroke, colors, colors.border)}`,
    borderRadius: '8px',
    padding: `${CARD_LAYOUT.padding}px`,
    color: colors.fg,
    font: `12px/${CARD_LAYOUT.lineHeight}px ${FONT}`,
    display: 'flex',
    flexDirection: 'column',
    gap: '0',
  } satisfies Partial<CSSStyleDeclaration>);
  node.setAttribute('role', 'group');
  node.setAttribute('aria-roledescription', 'item card');
  node.setAttribute('aria-label', cardAccessibleName(preview));
  node.setAttribute('data-card-state', preview.state);
  if (preview.state === 'loading') node.setAttribute('aria-busy', 'true');
  else node.removeAttribute('aria-busy');

  const children: HTMLElement[] = [];
  const header = styled(doc, 'div', { display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0', height: `${CARD_LAYOUT.headerHeight}px`, flex: '0 0 auto' });
  if (preview.state === 'ready' && preview.type !== null) header.appendChild(styled(doc, 'span', { color: colors.muted, fontSize: '11px', flex: '0 0 auto', border: `1px solid ${colors.border}`, borderRadius: '4px', padding: '0 4px', lineHeight: '14px' }, CARD_TYPE_LABELS[preview.type]));
  const title = cardTitleText(preview);
  if (cardOpensItem(preview.state) && itemId !== undefined) {
    header.appendChild(button(doc, `Open ${cardAccessibleName(preview)}`, title, colors.fg, colors.accent, () => options.open(itemId)));
  } else {
    header.appendChild(styled(doc, 'span', { font: `600 14px/${CARD_LAYOUT.headerHeight}px ${FONT}`, color: muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title));
  }
  children.push(header);

  if (preview.state === 'trashed') {
    const sub = cardSubtitle(preview);
    if (sub !== '') children.push(styled(doc, 'div', { color: colors.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '0 0 auto' }, sub));
    if (cardOffersRestore(preview.state) && options.restore !== undefined && itemId !== undefined) {
      const restore = button(doc, `Restore ${sub === '' ? 'the item' : sub} from the trash`, 'Restore', colors.accent, colors.accent, () => {
        restore.disabled = true;
        const done = (): void => {
          restore.disabled = false;
        };
        try {
          void Promise.resolve(options.restore!(itemId)).then(done, done);
        } catch {
          done();
        }
      }, { font: `600 12px/${CARD_LAYOUT.lineHeight}px ${FONT}`, textDecoration: 'underline', marginTop: '4px', alignSelf: 'flex-start' });
      children.push(restore);
    }
  }

  if (preview.state === 'ready') {
    if (preview.tags.length > 0) children.push(styled(doc, 'div', { color: colors.accent, fontSize: '11px', lineHeight: `${CARD_LAYOUT.tagsHeight}px`, height: `${CARD_LAYOUT.tagsHeight}px`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '0 0 auto' }, preview.tags.map((t) => `#${t}`).join(' ')));
    if (preview.thumb !== undefined) {
      children.push(thumbBox(doc, node, preview.thumb, options));
    } else {
      const lines = cardLines(preview.text, h, preview.tags.length > 0);
      if (lines.length > 0) {
        const box = styled(doc, 'div', { color: colors.muted, overflow: 'hidden', maxHeight: `${lines.length * CARD_LAYOUT.lineHeight}px`, overflowWrap: 'anywhere', flex: '0 0 auto' });
        for (const line of lines) box.appendChild(styled(doc, 'div', { whiteSpace: 'normal' }, line));
        children.push(box);
      }
    }
  }
  if (preview.thumb === undefined || preview.state !== 'ready') {
    const st = stateOf(node);
    st.thumbKey = '';
    st.thumbUrl = null;
    st.thumbToken += 1;
  }
  node.replaceChildren(...children);
}

/** The thumbnail area: empty until the host has the image's URL. The same reference on the same node is asked of the host once; a re-fill reuses the URL it gave. */
function thumbBox(doc: Document, node: HTMLElement, ref: CardThumbRef, options: CardRendererOptions): HTMLElement {
  const box = styled(doc, 'div', { flex: '1 1 auto', minHeight: '0', marginTop: '4px', overflow: 'hidden', borderRadius: '4px' });
  const request = options.thumbnail;
  if (request === undefined) return box;
  const state = stateOf(node);
  const key = `${ref.kind}:${ref.sha256}`;
  state.box = box;
  const show = (url: string, into: HTMLElement): void => {
    const img = styled(doc, 'img', { display: 'block', width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' });
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('load', () => {
      if (img.naturalWidth * img.naturalHeight > CARD_PREVIEW_LIMITS.maxThumbPixels) img.remove();
    });
    img.addEventListener('error', () => img.remove());
    img.src = url;
    into.appendChild(img);
  };
  if (state.thumbKey === key) {
    if (state.thumbUrl !== null) show(state.thumbUrl, box);
    return box;
  }
  state.thumbKey = key;
  state.thumbUrl = null;
  const token = ++state.thumbToken;
  void request(ref).then((url) => {
    if (url === null || stateOf(node).thumbToken !== token) return;
    stateOf(node).thumbUrl = url;
    const target = stateOf(node).box;
    if (target !== null) show(url, target);
  }, () => undefined);
  return box;
}

export function createCardRenderer(options: CardRendererOptions): DomLayerRenderer {
  return {
    mount: (node, el, ctx) => fillCard(node, el, ctx, options),
    update: (node, el, ctx) => fillCard(node, el, ctx, options),
    unmount: (node) => {
      stateOf(node).thumbToken += 1;
    },
  };
}

/**
 * Keep the cards fresh: when the cache learns an item changed, the cards that point at it are marked dirty so the next frame re-reads their preview. The `item -> cards` index is rebuilt only when the store
 * changed, so a burst of notifications over a canvas of thousands of elements is one pass. Returns the unsubscribe function.
 */
export function bindCardCache(store: CanvasStore, cache: CardPreviewCache, markDirty: (ids: readonly string[]) => void): () => void {
  let revision = -1;
  let index = new Map<string, string[]>();
  const rebuild = (): void => {
    if (revision === store.revision) return;
    revision = store.revision;
    index = new Map();
    for (const el of store.list()) {
      const item = cardItemId(el);
      if (item === undefined) continue;
      const ids = index.get(item);
      if (ids) ids.push(el.id);
      else index.set(item, [el.id]);
    }
  };
  return cache.onChange((itemId) => {
    rebuild();
    const ids = index.get(itemId);
    if (ids) markDirty(ids);
  });
}
