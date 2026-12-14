import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { JOURNAL_NEEDS_HUB, type SaveSphereJournalPort } from './journal.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebJournalOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web journal adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebJournal(options: HubWebJournalOptions): SaveSphereJournalPort {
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
    kind: 'hub-web',
    available: true,
    open: (period, localDate) => run((c) => c.saveSphereOpenJournalEntry(undefined, { period, localDate })),
    entries: (from, to) => run(async (c) => (await c.saveSphereListJournalEntries(undefined, { from, to })).entries),
    onThisDay: (today, maxYears) => run(async (c) => (await c.saveSphereJournalOnThisDay(undefined, today, maxYears === undefined ? undefined : { maxYears })).entries),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says the journal needs the Hub. Never reaches a network. */
export function createUnavailableJournal(): SaveSphereJournalPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', JOURNAL_NEEDS_HUB));
  return { kind: 'unavailable', available: false, open: reject, entries: reject, onThisDay: reject };
}
