import { Injectable, inject } from '@angular/core';
import type { HubRequest } from '@dude-devtools/api-client/transport';
import {
  HUB_PUBLIC_PATHS, publicLinkAttachmentPath, publicLinkAttachmentsPath, publicLinkDocumentPath, publicLinkItemPath, publicLinkItemsPath, publicLinkSharePath, publicLinkVisitPath,
} from '@dude-devtools/contracts/hub/public-paths';
import type {
  PublicLinkAttachmentsResponse, PublicLinkItemResponse, PublicLinkItemsResponse, PublicLinkOpenResponse, PublicLinkShareResponse, PublicLinkVisit,
} from '@dude-devtools/contracts/hub/public-link.schema';
import type { SaveSphereGuestDocumentResponse } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { GUEST_TRANSPORT, hubCall, isRecord, withQuery } from '../guest-api';

/** Addresses the browser opens by itself; the link's visit cookie travels with them. */
export const publicUrls = {
  view: (linkId: string, itemId: string, attachmentId: string): string => `${publicLinkAttachmentPath(linkId, itemId, attachmentId)}?disposition=inline`,
  download: (linkId: string, itemId: string, attachmentId: string): string => `${publicLinkAttachmentPath(linkId, itemId, attachmentId)}?disposition=attachment`,
} as const;

/** A public link's calls (32-SS6, Milestone 1065, PD-277). The token goes in one body and nowhere else; no bearer and no CSRF value is ever sent. */
@Injectable({ providedIn: 'root' })
export class PublicApi {
  private readonly transport = inject(GUEST_TRANSPORT);

  open(token: string, password?: string): Promise<PublicLinkOpenResponse> {
    const body = password === undefined ? { token } : { token, password };
    return this.call({ method: 'POST', path: HUB_PUBLIC_PATHS.open, body }, (answer) => answer['status'] === 'password-required' || (answer['status'] === 'open' && isRecord(answer['visit'])));
  }

  visit(linkId: string): Promise<PublicLinkVisit> {
    return this.call({ method: 'GET', path: publicLinkVisitPath(linkId) }, (body) => typeof body['linkId'] === 'string');
  }

  share(linkId: string): Promise<PublicLinkShareResponse> {
    return this.call({ method: 'GET', path: publicLinkSharePath(linkId) }, (body) => isRecord(body['share']) && Array.isArray(body['notebooks']));
  }

  items(linkId: string, query: { notebookId?: string; cursor?: string }): Promise<PublicLinkItemsResponse> {
    return this.call({ method: 'GET', path: withQuery(publicLinkItemsPath(linkId), query) }, (body) => Array.isArray(body['items']));
  }

  item(linkId: string, itemId: string): Promise<PublicLinkItemResponse> {
    return this.call({ method: 'GET', path: publicLinkItemPath(linkId, itemId) }, (body) => isRecord(body['item']) && Array.isArray(body['item']['links']));
  }

  document(linkId: string, itemId: string, docId?: string): Promise<SaveSphereGuestDocumentResponse> {
    return this.call({ method: 'GET', path: withQuery(publicLinkDocumentPath(linkId, itemId), { docId }) }, (body) => typeof body['stateBase64'] === 'string');
  }

  attachments(linkId: string, itemId: string): Promise<PublicLinkAttachmentsResponse> {
    return this.call({ method: 'GET', path: publicLinkAttachmentsPath(linkId, itemId) }, (body) => Array.isArray(body['attachments']));
  }

  private call<T>(request: HubRequest, valid: (body: Record<string, unknown>) => boolean): Promise<T> {
    return hubCall<T>(this.transport, request, valid);
  }
}
