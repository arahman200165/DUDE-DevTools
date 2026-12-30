import { HubApiError } from '@dude-devtools/api-client/errors';
import { CARD_TYPE_LABELS, emptyPreview, type CardPreview, type CardPreviewCache, type CardPreviewSource } from '@dude-devtools/savesphere-canvas';
import type { DomLayerRenderer } from '@dude-devtools/savesphere-canvas/engine';
import type { GuestContent } from '../guest-content';

/**
 * Item cards of a shared canvas (32-SS6, Milestone 1064). The canvas holds only the item's id: a title is asked of the guest item route, never read from the document. An item this guest cannot
 * reach (or a vault item) reads "Private item".
 */
export function guestCardSource(content: Pick<GuestContent, 'item'>, failed: (error: unknown) => void): CardPreviewSource {
  return {
    async get(itemId: string): Promise<CardPreview> {
      try {
        const item = await content.item(itemId);
        return { itemId, state: 'ready', title: item.title, type: item.type, tags: [] };
      } catch (error) {
        if (error instanceof HubApiError && error.status === 404) return emptyPreview(itemId, 'tombstone');
        failed(error);
        return emptyPreview(itemId, 'unavailable');
      }
    },
    subscribe: () => () => undefined,
  };
}

export function guestCardLabel(preview: Pick<CardPreview, 'state' | 'title'>): string {
  if (preview.state === 'ready') return preview.title || 'Untitled';
  if (preview.state === 'loading') return 'Loading…';
  return preview.state === 'unavailable' ? 'Item unavailable' : 'Private item';
}

export function guestCardRenderer(cache: CardPreviewCache, open: (itemId: string) => void): DomLayerRenderer {
  const fill: DomLayerRenderer['mount'] = (node, element, { colors }) => {
    const preview = cache.peekCard(element);
    const doc = node.ownerDocument;
    Object.assign(node.style, { background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: '8px', padding: '10px', color: colors.muted, font: '14px/1.35 sans-serif' });
    const label = guestCardLabel(preview);
    if (preview.state !== 'ready') {
      node.replaceChildren(doc.createTextNode(label));
      return;
    }
    const type = doc.createElement('div');
    type.textContent = preview.type === null ? '' : CARD_TYPE_LABELS[preview.type];
    Object.assign(type.style, { fontSize: '11px' });
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, { all: 'revert', background: 'none', border: '0', padding: '0', cursor: 'pointer', pointerEvents: 'auto', color: colors.fg, font: 'inherit', fontWeight: '600', textAlign: 'left', textDecoration: 'underline' });
    // A tap on the title opens the item: the canvas must not start a pan from it.
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('keydown', (event) => event.stopPropagation());
    button.addEventListener('click', () => open(preview.itemId));
    node.replaceChildren(type, button);
  };
  return { mount: fill, update: fill, unmount: () => undefined };
}
