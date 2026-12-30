import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { itemTitle } from '../../../core/savesphere/savesphere-view-model';
import { sameTarget } from './share-model';
import { sharePreview } from './sharing-preview';
import type { SharingGateway } from './sharing.port';
import { NOT_CONFIRMED, mapSharingError } from './sharing-errors';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebSharingOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  /** The shared password prompt; answers null when cancelled. */
  readonly requestStepUp: (message?: string) => Promise<string | null>;
  readonly fetch?: typeof fetch;
}

const MAX_PASSWORD_ATTEMPTS = 3;

const isHubCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'HubApiError' && (error as { code?: unknown }).code === code;

/** The owner's sharing calls over the shared Hub client and cookie session (every write carries the in-memory CSRF token). Holds nothing: no cache, no storage, no logging of links or addresses. */
export function createHubWebSharing(options: HubWebSharingOptions): SharingGateway {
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
      throw mapSharingError(error);
    }
  }

  /** As `run`, but answers a 403 `step-up-required` by asking for the password, confirming it and trying once more. */
  const stepped = <T>(call: (client: HubClient) => Promise<T>): Promise<T> =>
    run(async (client) => {
      try {
        return await call(client);
      } catch (error) {
        if (!isHubCode(error, 'step-up-required')) throw error;
      }
      let message: string | undefined;
      for (let attempt = 0; attempt < MAX_PASSWORD_ATTEMPTS; attempt++) {
        const password = await options.requestStepUp(message);
        if (password === null) break;
        try {
          hubCsrf.set((await client.stepUp(undefined, password)).csrfToken ?? undefined);
          return await call(client);
        } catch (error) {
          if (!isHubCode(error, 'forbidden')) throw error;
          message = (error as Error).message;
        }
      }
      throw new SaveSphereError('rejected', NOT_CONFIRMED, 'step-up-required');
    });

  return {
    state: () => run((c) => c.saveSphereSharingState(undefined)),
    setEnabled: (enabled) => stepped((c) => c.saveSphereUpdateSharingSettings(undefined, { enabled })),
    setPaused: (paused) => stepped(async (c) => (await c.saveSphereSetSharingPaused(undefined, paused)).state),
    shares: (target) => run(async (c) => (await c.saveSphereListShares(undefined, { targetKind: target.kind, targetId: target.id })).shares.filter((s) => s.revokedAt === null && sameTarget(s.target, target))),
    createShare: (body) => stepped((c) => c.saveSphereCreateShare(undefined, body)),
    updateShare: (shareId, body) => stepped((c) => c.saveSphereUpdateShare(undefined, shareId, body)),
    revokeShare: (shareId) => run((c) => c.saveSphereRevokeShare(undefined, shareId)),
    candidates: (body) => run((c) => c.saveSphereShareCandidates(undefined, body)),
    itemTitle: (itemId) => run(async (c) => itemTitle(await c.saveSphereGetItem(undefined, itemId))),
    presets: () => run(async (c) => (await c.saveSphereListSharePresets(undefined)).presets),
    guests: () => run((c) => c.saveSphereListGuests(undefined)),
    invite: (body) => stepped((c) => c.saveSphereInviteGuest(undefined, body)),
    revokeInvite: (inviteId) => run(async (c) => void (await c.saveSphereRevokeGuestInvite(undefined, inviteId))),
    inviteMail: () => run((c) => c.saveSphereInviteMail(undefined)),
    setInviteMail: (accountId) => stepped((c) => c.saveSphereSetInviteMail(undefined, { accountId })),
    addMember: (shareId, guestId) => stepped((c) => c.saveSphereAddShareMembers(undefined, shareId, [guestId])),
    removeMember: (shareId, guestId) => run((c) => c.saveSphereRemoveShareMember(undefined, shareId, guestId)),
    links: (target) => run(async (c) => (await c.saveSphereListPublicLinks(undefined)).links.filter((l) => l.revokedAt === null && sameTarget(l.target, target))),
    linkCandidates: (body) => run((c) => c.saveSpherePublicLinkCandidates(undefined, body)),
    createLink: (body) => stepped((c) => c.saveSphereCreatePublicLink(undefined, body)),
    revokeLink: (linkId) => run(async (c) => void (await c.saveSphereRevokePublicLink(undefined, linkId))),
    preview: (target) => run((c) => sharePreview(target, (kind, id, page) => (kind === 'view' ? c.saveSphereEvaluateView(undefined, id, page) : c.saveSphereEvaluateSavedSearch(undefined, id, page)))),
    allShares: () => run(async (c) => (await c.saveSphereListShares(undefined)).shares),
    allLinks: () => run(async (c) => (await c.saveSphereListPublicLinks(undefined)).links.filter((l) => l.revokedAt === null)),
    linkAccess: (linkId) => run((c) => c.saveSpherePublicLinkAccess(undefined, linkId)),
    sessions: (guestId) => run(async (c) => (await c.saveSphereListGuestSessions(undefined, guestId)).sessions),
    revokeSession: (guestId, sessionId) => run(async (c) => void (await c.saveSphereRevokeGuestSession(undefined, guestId, sessionId))),
    revokeSessions: (guestId) => run(async (c) => void (await c.saveSphereRevokeGuestSessions(undefined, guestId))),
    removeGuest: (guestId) => run(async (c) => void (await c.saveSphereRevokeGuest(undefined, guestId))),
    overview: () => run((c) => c.saveSphereShareOverview(undefined)),
    marks: (itemIds) => run((c) => c.saveSphereShareMarks(undefined, { itemIds: [...itemIds] })),
    treatAsMine: (body) => stepped(async (c) => void (await c.saveSphereTreatAsMine(undefined, body))),
  };
}
