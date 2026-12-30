import { InjectionToken, inject } from '@angular/core';
import type { SaveSphereGuestItemDetail, SaveSphereGuestItemsResponse, SaveSphereGuestShareResponse } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import type { SaveSphereGuestAttachment } from '@dude-devtools/contracts/hub/savesphere-guest-content.schema';
import { GuestApi, guestUrls } from './guest-api';
import { GuestSession } from './guest-session.service';

/** An item's file as a page shows it. A public link may not tell a size, and may not serve an image type at all. */
export type GuestFile = Omit<SaveSphereGuestAttachment, 'size'> & { readonly size?: number; readonly available?: boolean };

/**
 * Where the shared pages and readers get their content (32-SS6, Milestone 1065, PD-278): a signed-in guest's routes, or, on a public link's page, that link's routes (`public/public-content.ts`, provided
 * by the public routes). A page asks this and nothing else, so both surfaces draw with the same readers.
 */
export interface GuestContent {
  /** True on a public link's page: no sign-in, search, version history or export there. */
  readonly isPublic: boolean;
  share(shareId: string): Promise<SaveSphereGuestShareResponse>;
  shareItems(shareId: string, query: { notebookId?: string; cursor?: string }): Promise<SaveSphereGuestItemsResponse>;
  item(itemId: string): Promise<SaveSphereGuestItemDetail>;
  attachments(itemId: string): Promise<readonly GuestFile[]>;
  document(itemId: string, docId?: string): Promise<{ readonly stateBase64: string }>;
  viewUrl(itemId: string, attachmentId: string): string;
  downloadUrl(itemId: string, attachmentId: string): string;
  /** Router commands to an item's page, or to a reader under it. */
  itemLink(itemId: string, ...reader: string[]): string[];
  /** Router commands back to the list the guest came from. */
  listLink(shareId: string | undefined): string[];
  /** A call failed. The sentence to show in the page, or null when the failure changed the whole page's state. */
  failed(error: unknown): string | null;
}

export const GUEST_CONTENT = new InjectionToken<GuestContent>('dude.guest.content', {
  providedIn: 'root',
  factory: (): GuestContent => {
    const api = inject(GuestApi);
    const session = inject(GuestSession);
    return {
      isPublic: false,
      share: (shareId) => api.share(shareId),
      shareItems: (shareId, query) => api.shareItems(shareId, query),
      item: async (itemId) => (await api.item(itemId)).item,
      attachments: async (itemId) => (await api.attachments(itemId)).attachments,
      document: (itemId, docId) => api.document(itemId, docId),
      viewUrl: guestUrls.view,
      downloadUrl: guestUrls.download,
      itemLink: (itemId, ...reader) => ['/shared/items', itemId, ...reader],
      listLink: (shareId) => (shareId === undefined ? ['/shared'] : ['/shared/shares', shareId]),
      failed: (error) => session.failed(error),
    };
  },
});
