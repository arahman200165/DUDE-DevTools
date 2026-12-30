import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import type { CommentsGateway } from '../../../shared/components/item-comments/item-comments.state';
import { mapTasksError } from '../tasks/tasks-errors';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebCommentsOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/** The owner's comments over the shared Hub client and cookie session (every write carries the in-memory CSRF token). Holds nothing; every failure leaves as a `SaveSphereError`. */
export function createHubWebComments(options: HubWebCommentsOptions): CommentsGateway {
  const transport = createFetchHubTransport({ fetch: options.fetch, csrfToken: () => hubCsrf.get() });
  let clientPromise: Promise<HubClient> | undefined;
  const load = (): Promise<HubClient> =>
    (clientPromise ??= options.loadApiClient().then(
      (module) => module.createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 }),
      (error: unknown) => {
        clientPromise = undefined;
        throw error;
      },
    ));
  async function run<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      return await call(await load());
    } catch (error) {
      throw mapTasksError(error);
    }
  }
  return {
    list: (itemId) => run(async (c) => (await c.saveSphereCommentThreads(undefined, itemId)).threads),
    create: (itemId, anchor, body) => run(async (c) => (await c.saveSphereCreateCommentThread(undefined, itemId, { anchor, body })).thread),
    reply: (itemId, threadId, body) => run(async (c) => (await c.saveSphereReplyToCommentThread(undefined, itemId, threadId, body)).thread),
    setResolved: (itemId, threadId, resolved) => run(async (c) => (await c.saveSphereResolveCommentThread(undefined, itemId, threadId, resolved)).thread),
    edit: (itemId, commentId, body) => run(async (c) => (await c.saveSphereEditComment(undefined, itemId, commentId, body)).thread),
    remove: (itemId, commentId) => run(async (c) => (await c.saveSphereDeleteComment(undefined, itemId, commentId)).thread),
  };
}
