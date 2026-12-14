import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapReviewError } from './review-errors';
import { REVIEW_NEEDS_HUB, type SaveSphereReviewPort } from './review.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebReviewOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web flashcard adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebReview(options: HubWebReviewOptions): SaveSphereReviewPort {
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
      throw mapReviewError(error);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    decks: () => run((c) => c.saveSphereListDecks(undefined)),
    queue: (deckId, limit) => run((c) => c.saveSphereDeckQueue(undefined, deckId, limit === undefined ? undefined : { limit })),
    rate: (itemId, ordinal, body) => run((c) => c.saveSphereRateCard(undefined, itemId, ordinal, body)),
    undoRate: (itemId, ordinal, body) => run((c) => c.saveSphereUndoCardReview(undefined, itemId, ordinal, body)),
    previewMake: (body) => run((c) => c.saveSphereCardsMakePreview(undefined, body)),
    confirmMake: (body) => run((c) => c.saveSphereCardsMakeConfirm(undefined, body)),
    previewReset: (body) => run((c) => c.saveSphereCardsResetPreview(undefined, body)),
    confirmReset: (body) => run((c) => c.saveSphereCardsResetConfirm(undefined, body)),
    undoReset: (body) => run((c) => c.saveSphereUndoCardsReset(undefined, body)),
    exportDeck: (options) => run((c) => c.saveSphereExportDeck(undefined, options)),
    settings: () => run((c) => c.saveSphereCardsSettings(undefined)),
    updateSettings: (body) => run((c) => c.saveSphereUpdateCardsSettings(undefined, body)),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says review needs the Hub. Never reaches a network. */
export function createUnavailableReview(): SaveSphereReviewPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', REVIEW_NEEDS_HUB));
  return {
    kind: 'unavailable', available: false, decks: reject, queue: reject, rate: reject, undoRate: reject, previewMake: reject, confirmMake: reject, previewReset: reject, confirmReset: reject, undoReset: reject, exportDeck: reject, settings: reject, updateSettings: reject,
  };
}
