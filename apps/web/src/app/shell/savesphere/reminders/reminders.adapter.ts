import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapLimit } from '../properties/map-limit';
import { mapRemindersError } from './reminders-errors';
import { REMINDERS_NEED_HUB, type SaveSphereRemindersPort } from './reminders.port';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebRemindersOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

const TITLE_CONCURRENCY = 6;

/**
 * Hub-web reminders adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing:
 * no cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebReminders(options: HubWebRemindersOptions): SaveSphereRemindersPort {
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
      throw mapRemindersError(error);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    forItem: (itemId) => run(async (c) => (await c.saveSphereListReminders(undefined, { itemId, limit: 50 })).reminders),
    upTo: (to) => run(async (c) => (await c.saveSphereListReminders(undefined, { to, limit: 200 })).reminders),
    create: (itemId, at) => run((c) => c.saveSphereCreateReminder(undefined, { itemId, at })),
    update: (id, body) => run((c) => c.saveSphereUpdateReminder(undefined, id, body)),
    remove: (id) => run(async (c) => void (await c.saveSphereDeleteReminder(undefined, id))),
    reschedule: (body) => run((c) => c.saveSphereRescheduleReminders(undefined, body)),
    settings: () => run((c) => c.saveSphereReminderSettings(undefined)),
    updateSettings: (body) => run((c) => c.saveSphereUpdateReminderSettings(undefined, body)),
    titles: (ids) =>
      run(async (c) => {
        const unique = [...new Set(ids)];
        const found = await mapLimit(unique, TITLE_CONCURRENCY, async (id) => {
          try {
            return [id, (await c.saveSphereGetItem(undefined, id)).title] as const;
          } catch {
            return null;
          }
        });
        return new Map(found.filter((entry): entry is readonly [string, string] => entry !== null));
      }),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says reminders need the Hub. Never reaches a network. */
export function createUnavailableReminders(): SaveSphereRemindersPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', REMINDERS_NEED_HUB));
  return { kind: 'unavailable', available: false, forItem: reject, upTo: reject, create: reject, update: reject, remove: reject, reschedule: reject, settings: reject, updateSettings: reject, titles: reject };
}
