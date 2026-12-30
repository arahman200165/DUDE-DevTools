import { Injectable, inject } from '@angular/core';
import { HubApiError } from '@dude-devtools/api-client/errors';
import { blobSource, guestUploads, uploadFileResumable, webCryptoSha256, type UploadProgress } from '@dude-devtools/api-client/upload-file';
import {
  HUB_GUEST_UPLOADS_PATH, guestAnnotationLayerPath, guestAttachmentsPath, guestItemMovePath, guestItemPath, guestItemPropertiesPath, guestItemRestorePath, guestItemTagRemovePath, guestItemTagsPath, guestItemTaskCompletePath,
  guestItemTaskPath, guestItemTrashPath, guestNestedNotebooksPath, guestNotebookItemsPath, guestNotebookPath, guestShareTrashPath, guestUploadChunkPath, guestUploadCompletePath, guestUploadPath,
} from '@dude-devtools/contracts/hub/guest-paths';
import type { SaveSphereGuestAttachment } from '@dude-devtools/contracts/hub/savesphere-guest-content.schema';
import type { SaveSphereGuestItem, SaveSphereGuestItemsResponse, SaveSphereGuestNotebook, SaveSphereGuestTask } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import type {
  SaveSphereGuestEditableProperty, SaveSphereGuestPropertyUpdateRequest, SaveSphereGuestTaskUpdateRequest,
} from '@dude-devtools/contracts/hub/savesphere-guest-write.schema';
import type { HubRequest } from '@dude-devtools/api-client/transport';
import { GUEST_TRANSPORT, hubCall, isRecord, withQuery } from '../guest-api';
import { GuestSession } from '../guest-session.service';

/** The Hub's own `content-type` and hash header of an upload chunk (`uploads.schema.ts`, which carries TypeBox). */
const CHUNK_TYPE = 'application/octet-stream';
const CHUNK_HASH_HEADER = 'x-chunk-sha256';

/**
 * What a guest changes outside documents (32-SS6, Milestone 1071, PD-274): the routes of 1069 and 1070. Only lazy editing chunks use it, so none of it is in the initial bundle. The guest cookie and the
 * CSRF value travel with the transport.
 */
@Injectable({ providedIn: 'root' })
export class GuestWriteApi {
  private readonly transport = inject(GUEST_TRANSPORT);
  private readonly session = inject(GuestSession);

  createItem(notebookId: string, type: 'note' | 'task', title: string): Promise<{ item: SaveSphereGuestItem }> {
    return this.call({ method: 'POST', path: guestNotebookItemsPath(notebookId), body: { type, title } }, (body) => isRecord(body['item']));
  }

  createNotebook(parentId: string, name: string): Promise<{ notebook: SaveSphereGuestNotebook }> {
    return this.call({ method: 'POST', path: guestNestedNotebooksPath(parentId), body: { name } }, (body) => isRecord(body['notebook']));
  }

  renameNotebook(notebookId: string, name: string): Promise<{ notebook: SaveSphereGuestNotebook }> {
    return this.call({ method: 'PATCH', path: guestNotebookPath(notebookId), body: { name } }, (body) => isRecord(body['notebook']));
  }

  renameItem(itemId: string, title: string): Promise<unknown> {
    return this.call({ method: 'PATCH', path: guestItemPath(itemId), body: { title } }, (body) => isRecord(body['item']));
  }

  trash(itemId: string): Promise<unknown> {
    return this.call({ method: 'POST', path: guestItemTrashPath(itemId) }, (body) => body['ok'] === true);
  }

  restore(itemId: string): Promise<unknown> {
    return this.call({ method: 'POST', path: guestItemRestorePath(itemId) }, (body) => body['ok'] === true);
  }

  trashed(shareId: string, cursor?: string): Promise<SaveSphereGuestItemsResponse> {
    return this.call({ method: 'GET', path: withQuery(guestShareTrashPath(shareId), { cursor }) }, (body) => Array.isArray(body['items']));
  }

  move(itemId: string, fromNotebookId: string, toNotebookId: string): Promise<unknown> {
    return this.call({ method: 'POST', path: guestItemMovePath(itemId), body: { fromNotebookId, toNotebookId } }, (body) => body['ok'] === true);
  }

  tag(itemId: string, name: string, add: boolean): Promise<{ tags: string[] }> {
    return this.call({ method: 'POST', path: add ? guestItemTagsPath(itemId) : guestItemTagRemovePath(itemId), body: { name } }, (body) => Array.isArray(body['tags']));
  }

  properties(itemId: string): Promise<{ properties: SaveSphereGuestEditableProperty[] }> {
    return this.call({ method: 'GET', path: guestItemPropertiesPath(itemId) }, (body) => Array.isArray(body['properties']));
  }

  setProperty(itemId: string, change: SaveSphereGuestPropertyUpdateRequest): Promise<{ property: SaveSphereGuestEditableProperty }> {
    return this.call({ method: 'PATCH', path: guestItemPropertiesPath(itemId), body: change }, (body) => isRecord(body['property']));
  }

  updateTask(itemId: string, change: SaveSphereGuestTaskUpdateRequest): Promise<{ task: SaveSphereGuestTask }> {
    return this.call({ method: 'PATCH', path: guestItemTaskPath(itemId), body: change }, (body) => isRecord(body['task']));
  }

  completeTask(itemId: string): Promise<{ task: SaveSphereGuestTask }> {
    return this.call({ method: 'POST', path: guestItemTaskCompletePath(itemId) }, (body) => isRecord(body['task']));
  }

  /** A PDF's annotation layer, registered when it has none (needs `edit`). */
  annotationLayer(itemId: string, attachmentId: string): Promise<{ docId: string }> {
    return this.call({ method: 'POST', path: guestAnnotationLayerPath(itemId, attachmentId) }, (body) => typeof body['docId'] === 'string');
  }

  /** The resumable upload of one file and its adoption by the item. The file stays in memory and is read a chunk at a time. */
  async attach(itemId: string, file: File, onProgress: (progress: UploadProgress) => void): Promise<SaveSphereGuestAttachment> {
    const session = (body: Record<string, unknown>): boolean => typeof body['uploadId'] === 'string';
    const uploads = guestUploads({
      guestCreateUpload: (body) => this.call({ method: 'POST', path: HUB_GUEST_UPLOADS_PATH, body }, session),
      guestUploadStatus: (id) => this.call({ method: 'GET', path: guestUploadPath(id) }, session),
      guestPutUploadChunk: (id, index, bytes, options) => this.call(
        { method: 'PUT', path: guestUploadChunkPath(id, index), rawBody: bytes, headers: { 'content-type': CHUNK_TYPE, ...(options?.sha256 === undefined ? {} : { [CHUNK_HASH_HEADER]: options.sha256 }) } },
        (body) => typeof body['receivedChunks'] === 'number',
      ),
      guestCompleteUpload: (id) => this.call({ method: 'POST', path: guestUploadCompletePath(id) }, session),
    });
    const stored = await uploadFileResumable(uploads, blobSource(file), {
      name: file.name.slice(0, 255), mime: file.type || undefined, sha256Hex: webCryptoSha256(crypto.subtle), maxAttempts: 3, onProgress,
    });
    const { attachment } = await this.call<{ attachment: SaveSphereGuestAttachment }>(
      { method: 'POST', path: guestAttachmentsPath(itemId), body: { uploadId: stored.uploadId } }, (body) => isRecord(body['attachment']),
    );
    return attachment;
  }

  /** The sentence for a change that failed: the Hub's own for a refusal or a limit, or null when the failure changed the whole page's state. */
  failed(error: unknown): string | null {
    if (error instanceof HubApiError && [400, 409, 413, 429].includes(error.status)) return error.message;
    if (error instanceof HubApiError && error.status === 404) return 'That is not allowed, or the item is no longer shared with you.';
    return this.session.failed(error);
  }

  private call<T>(request: HubRequest, valid: (body: Record<string, unknown>) => boolean): Promise<T> {
    return hubCall<T>(this.transport, request, valid);
  }
}
