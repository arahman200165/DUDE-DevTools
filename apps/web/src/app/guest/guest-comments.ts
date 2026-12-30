import { Injectable, inject } from '@angular/core';
import { guestCommentPath, guestCommentReopenPath, guestCommentRepliesPath, guestCommentResolvePath, guestCommentThreadsPath } from '@dude-devtools/contracts/hub/guest-paths';
import type { SaveSphereCommentAnchorInput, SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import type { HubRequest } from '@dude-devtools/api-client/transport';
import { GUEST_TRANSPORT, hubCall, isRecord } from './guest-api';
import type { GuestContent } from './guest-content';
import { ItemCommentsState, type CommentsGateway } from '../shared/components/item-comments/item-comments.state';

/** One item's comments for a guest page, being read. */
export function guestItemComments(itemId: string, gateway: CommentsGateway, content: GuestContent): ItemCommentsState {
  const comments = new ItemCommentsState(itemId, gateway, (error) => content.failed(error));
  void comments.refresh();
  return comments;
}

/** A signed-in guest's comment calls (32-SS6, Milestone 1074). Reached only from the item page, so none of it is in the initial bundle. */
@Injectable({ providedIn: 'root' })
export class GuestComments implements CommentsGateway {
  private readonly transport = inject(GUEST_TRANSPORT);

  async list(itemId: string): Promise<readonly SaveSphereCommentThread[]> {
    const answer = await hubCall<{ threads: SaveSphereCommentThread[] }>(this.transport, { method: 'GET', path: guestCommentThreadsPath(itemId) }, (body) => Array.isArray(body['threads']));
    return answer.threads;
  }

  create(itemId: string, anchor: SaveSphereCommentAnchorInput, body: string): Promise<SaveSphereCommentThread> {
    return this.thread({ method: 'POST', path: guestCommentThreadsPath(itemId), body: { anchor, body } });
  }

  reply(itemId: string, threadId: string, body: string): Promise<SaveSphereCommentThread> {
    return this.thread({ method: 'POST', path: guestCommentRepliesPath(itemId, threadId), body: { body } });
  }

  setResolved(itemId: string, threadId: string, resolved: boolean): Promise<SaveSphereCommentThread> {
    return this.thread({ method: 'POST', path: (resolved ? guestCommentResolvePath : guestCommentReopenPath)(itemId, threadId) });
  }

  edit(itemId: string, commentId: string, body: string): Promise<SaveSphereCommentThread> {
    return this.thread({ method: 'PATCH', path: guestCommentPath(itemId, commentId), body: { body } });
  }

  async remove(itemId: string, commentId: string): Promise<SaveSphereCommentThread | null> {
    const answer = await hubCall<{ thread: SaveSphereCommentThread | null }>(this.transport, { method: 'DELETE', path: guestCommentPath(itemId, commentId) }, (body) => body['thread'] === null || isRecord(body['thread']));
    return answer.thread;
  }

  private async thread(request: HubRequest): Promise<SaveSphereCommentThread> {
    return (await hubCall<{ thread: SaveSphereCommentThread }>(this.transport, request, (body) => isRecord(body['thread']))).thread;
  }
}
