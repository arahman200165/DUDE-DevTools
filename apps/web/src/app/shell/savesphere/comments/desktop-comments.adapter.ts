import type { SaveSphereLocalCommentWrite } from '@dude-devtools/contracts';
import type { SaveSphereCommentThread } from '@dude-devtools/contracts/hub';
import type { DesktopHubResult, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapReplicaError } from '../../../core/savesphere/savesphere-replica-map';
import type { CommentsGateway } from '../../../shared/components/item-comments/item-comments.state';

export const COMMENTS_UNAVAILABLE = 'Comments are not available in this desktop build.';
const REFUSALS: Readonly<Record<string, string>> = {
  'not-found': 'That comment is not on this device any more.',
  'unknown-item': 'That item is not on this device.',
  invalid: 'That comment could not be saved. It is 1 to 10,000 characters of text.',
  limit: 'This item has as many comments as it can hold.',
};

/** The owner's comments on a desktop (32-SS6, Milestone 1081): read from and written to this device's copy, so they work offline; the Agent sends them to the Hub. Every failure is a `SaveSphereError`. */
export function createDesktopComments(bridge: () => DesktopSaveSphereBridge | undefined): CommentsGateway {
  async function run<T>(pick: (b: DesktopSaveSphereBridge) => Promise<DesktopHubResult<T>> | undefined): Promise<T> {
    const b = bridge();
    const call = b === undefined ? undefined : pick(b);
    if (call === undefined) throw new SaveSphereError('unavailable', COMMENTS_UNAVAILABLE);
    let result: DesktopHubResult<T>;
    try {
      result = await call;
    } catch {
      throw mapReplicaError(undefined);
    }
    if (result.ok) return result.result;
    const refusal = REFUSALS[result.error.code];
    throw refusal === undefined ? mapReplicaError(result.error) : new SaveSphereError('rejected', refusal, result.error.code);
  }
  const written = async (pick: (b: DesktopSaveSphereBridge) => Promise<DesktopHubResult<SaveSphereLocalCommentWrite>> | undefined): Promise<SaveSphereCommentThread> => {
    const { thread } = await run(pick);
    if (thread === null) throw new SaveSphereError('not-found', REFUSALS['not-found']!);
    return thread;
  };
  return {
    list: async (itemId) => (await run((b) => b.listComments?.({ itemId }))).threads,
    create: (itemId, anchor, body) => written((b) => b.createComment?.({ itemId, anchor, body })),
    reply: (itemId, threadId, body) => written((b) => b.replyToComment?.({ itemId, threadId, body })),
    setResolved: (itemId, threadId, resolved) => written((b) => b.resolveComment?.({ itemId, threadId, resolved })),
    edit: (itemId, commentId, body) => written((b) => b.editComment?.({ itemId, commentId, body })),
    remove: async (itemId, commentId) => (await run((b) => b.deleteComment?.({ itemId, commentId }))).thread,
  };
}
