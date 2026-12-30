import { Injectable, InjectionToken, inject } from '@angular/core';
import { HubApiError, HubProtocolError } from '@dude-devtools/api-client/errors';
import type { HubRequest, HubTransport } from '@dude-devtools/api-client/transport';
import {
  HUB_GUEST_CONTENT_PATHS, HUB_GUEST_PATHS, HUB_GUEST_VIEW_PATHS, guestAttachmentPath, guestAttachmentsPath, guestHistoryPath, guestItemDocumentPath, guestItemExportPath, guestItemPath,
  guestShareExportPath, guestShareItemsPath, guestSharePath, guestVersionPath,
} from '@dude-devtools/contracts/hub/guest-paths';
import type { GuestSessionResponse, GuestStartResponse } from '@dude-devtools/contracts/hub/guest-auth.schema';
import type {
  SaveSphereGuestDocumentResponse, SaveSphereGuestItemResponse, SaveSphereGuestItemsResponse, SaveSphereGuestShareResponse, SaveSphereGuestSharesResponse,
} from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import type {
  SaveSphereGuestAttachmentsResponse, SaveSphereGuestHistoryResponse, SaveSphereGuestSearchResponse, SaveSphereGuestVersionResponse,
} from '@dude-devtools/contracts/hub/savesphere-guest-content.schema';
import { createFetchHubTransport } from '../core/hub/fetch-hub-transport';

/** The CSRF value of the signed-in guest session, held in memory only. */
@Injectable({ providedIn: 'root' })
export class GuestCsrf {
  token: string | undefined;
}

export const GUEST_TRANSPORT = new InjectionToken<HubTransport>('dude.guest.transport', {
  providedIn: 'root',
  factory: () => {
    const csrf = inject(GuestCsrf);
    return createFetchHubTransport({ csrfToken: () => csrf.token });
  },
});

/** Reads a file's bytes with the guest cookie (images in a note become `blob:` URLs). A seam for specs. */
export const GUEST_BYTES = new InjectionToken<(url: string) => Promise<Blob>>('dude.guest.bytes', {
  providedIn: 'root',
  factory: () => async (url: string) => {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.blob();
  },
});

export const withQuery = (path: string, query: Record<string, string | undefined>): string => {
  const search = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined)).toString();
  return search === '' ? path : `${path}?${search}`;
};

/** Addresses the browser opens by itself (an image, a player, a download): the guest cookie travels with them. */
export const guestUrls = {
  view: (itemId: string, attachmentId: string): string => `${guestAttachmentPath(itemId, attachmentId)}?disposition=inline`,
  download: (itemId: string, attachmentId: string): string => `${guestAttachmentPath(itemId, attachmentId)}?disposition=attachment`,
  itemExport: (itemId: string): string => guestItemExportPath(itemId),
  shareExport: (shareId: string): string => guestShareExportPath(shareId),
} as const;

/** The Hub did not answer at all (offline, or the connection dropped). */
export class GuestOfflineError extends Error {
  constructor() {
    super('The Hub cannot be reached. Check your connection and try again.');
    this.name = 'GuestOfflineError';
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * The guest app's own calls (32-SS6, Milestone 1063, PD-270). It is not `createHubClient`: that one carries every route's TypeBox schema, which this bundle must not. Paths come from the schema-free
 * `guest-paths` module and the response types are type-only; an answer is checked for the fields the app reads. The guest cookie travels by itself; no bearer is ever sent.
 */
@Injectable({ providedIn: 'root' })
export class GuestApi {
  private readonly transport = inject(GUEST_TRANSPORT);
  private readonly csrf = inject(GuestCsrf);

  inviteStart(inviteToken: string): Promise<GuestStartResponse> {
    return this.call({ method: 'POST', path: HUB_GUEST_PATHS.inviteStart, body: { inviteToken } }, (body) => typeof body['authorizationUrl'] === 'string');
  }

  signInStart(): Promise<GuestStartResponse> {
    return this.call({ method: 'POST', path: HUB_GUEST_PATHS.signInStart, body: {} }, (body) => typeof body['authorizationUrl'] === 'string');
  }

  async session(): Promise<GuestSessionResponse> {
    const session = await this.call<GuestSessionResponse>({ method: 'GET', path: HUB_GUEST_PATHS.session }, (body) => isRecord(body['guest']) && typeof body['csrfToken'] === 'string');
    this.csrf.token = session.csrfToken;
    return session;
  }

  async signOut(): Promise<void> {
    await this.call({ method: 'POST', path: HUB_GUEST_PATHS.signOut }, (body) => body['ok'] === true);
    this.csrf.token = undefined;
  }

  shares(): Promise<SaveSphereGuestSharesResponse> {
    return this.call({ method: 'GET', path: HUB_GUEST_VIEW_PATHS.shares }, (body) => Array.isArray(body['shares']));
  }

  share(shareId: string): Promise<SaveSphereGuestShareResponse> {
    return this.call({ method: 'GET', path: guestSharePath(shareId) }, (body) => isRecord(body['share']) && Array.isArray(body['notebooks']));
  }

  shareItems(shareId: string, query: { notebookId?: string; cursor?: string } = {}): Promise<SaveSphereGuestItemsResponse> {
    return this.call({ method: 'GET', path: withQuery(guestShareItemsPath(shareId), query) }, (body) => Array.isArray(body['items']));
  }

  item(itemId: string): Promise<SaveSphereGuestItemResponse> {
    return this.call({ method: 'GET', path: guestItemPath(itemId) }, (body) => isRecord(body['item']) && Array.isArray(body['item']['links']));
  }

  document(itemId: string, docId?: string): Promise<SaveSphereGuestDocumentResponse> {
    return this.call({ method: 'GET', path: withQuery(guestItemDocumentPath(itemId), { docId }) }, (body) => typeof body['stateBase64'] === 'string');
  }

  attachments(itemId: string): Promise<SaveSphereGuestAttachmentsResponse> {
    return this.call({ method: 'GET', path: guestAttachmentsPath(itemId) }, (body) => Array.isArray(body['attachments']));
  }

  search(q: string, query: { shareId?: string; cursor?: string } = {}): Promise<SaveSphereGuestSearchResponse> {
    return this.call({ method: 'GET', path: withQuery(HUB_GUEST_CONTENT_PATHS.search, { q, ...query }) }, (body) => Array.isArray(body['results']));
  }

  history(itemId: string, cursor?: string): Promise<SaveSphereGuestHistoryResponse> {
    return this.call({ method: 'GET', path: withQuery(guestHistoryPath(itemId), { cursor }) }, (body) => Array.isArray(body['versions']));
  }

  version(itemId: string, versionId: string): Promise<SaveSphereGuestVersionResponse> {
    return this.call({ method: 'GET', path: guestVersionPath(itemId, versionId) }, (body) => typeof body['stateBase64'] === 'string');
  }

  private call<T>(request: HubRequest, valid: (body: Record<string, unknown>) => boolean): Promise<T> {
    return hubCall<T>(this.transport, request, valid);
  }
}

/** One call: an error envelope becomes `HubApiError`, no answer `GuestOfflineError`, and an answer without the fields the app reads `HubProtocolError`. */
export async function hubCall<T>(transport: HubTransport, request: HubRequest, valid: (body: Record<string, unknown>) => boolean): Promise<T> {
  let response;
  try {
    response = await transport.request(request);
  } catch {
    throw new GuestOfflineError();
  }
  const body = response.body;
  if (response.status < 200 || response.status >= 300) {
    const error = isRecord(body) ? body['error'] : undefined;
    if (isRecord(error) && typeof error['code'] === 'string' && typeof error['message'] === 'string') throw new HubApiError(response.status, error['code'], error['message']);
    throw new HubProtocolError(`The Hub answered HTTP ${response.status}.`, response.status);
  }
  if (!isRecord(body) || !valid(body)) throw new HubProtocolError('The Hub sent an answer this page does not understand.', response.status);
  return body as T;
}
