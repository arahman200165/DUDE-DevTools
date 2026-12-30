import { inject } from '@angular/core';
import type { GuestContent } from '../guest-content';
import { PublicApi, publicUrls } from './public-api';
import { PublicLink } from './public-link.service';

/**
 * A public link's content in the shapes the shared pages and readers take (32-SS6, Milestone 1065). A link tells less than a guest is told: no tags, properties, history, comments, search or export, and
 * download only unless the link hides it. The link's id comes from the open visit.
 */
export function publicContent(): GuestContent {
  const api = inject(PublicApi);
  const link = inject(PublicLink);
  const linkId = (): string => link.visit()?.linkId ?? '';
  const capabilities = (): 'download'[] => (link.visit()?.hideDownloads === false ? ['download'] : []);
  return {
    isPublic: true,
    async share(shareId) {
      const { share, notebooks } = await api.share(shareId);
      return { share: { shareId, kind: share.kind, title: share.title, capabilities: [], expiresAt: null }, notebooks };
    },
    async shareItems(shareId, query) {
      const { items, nextCursor } = await api.items(shareId, query);
      return { items: items.map((item) => ({ ...item, capabilities: capabilities() })), nextCursor };
    },
    async item(itemId) {
      const { item } = await api.item(linkId(), itemId);
      return { ...item, capabilities: capabilities(), tags: [], properties: [] };
    },
    attachments: async (itemId) => (await api.attachments(linkId(), itemId)).attachments,
    document: (itemId, docId) => api.document(linkId(), itemId, docId),
    viewUrl: (itemId, attachmentId) => publicUrls.view(linkId(), itemId, attachmentId),
    downloadUrl: (itemId, attachmentId) => publicUrls.download(linkId(), itemId, attachmentId),
    itemLink: (itemId, ...reader) => ['/s', linkId(), 'items', itemId, ...reader],
    listLink: () => ['/s', linkId()],
    failed: (error) => link.failed(error),
  };
}
