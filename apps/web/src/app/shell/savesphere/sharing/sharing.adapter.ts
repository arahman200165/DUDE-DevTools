import type { HubClient } from '@dude-devtools/api-client';
import type { SaveSphereQueryResult, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { itemTitle } from '../../../core/savesphere/savesphere-view-model';
import { sameTarget } from './share-model';
import type { SharePreview, SharingGateway } from './sharing.port';
import { NOT_CONFIRMED, mapSharingError } from './sharing-errors';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebSharingOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  /** The shared password prompt; answers null when cancelled. */
  readonly requestStepUp: (message?: string) => Promise<string | null>;
  readonly fetch?: typeof fetch;
}

const PREVIEW_PAGE = 100;
const PREVIEW_PAGES = 10;
const PREVIEW_TITLES = 10;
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

  async function preview(client: HubClient, target: SaveSphereShareTarget): Promise<SharePreview | null> {
    const viewId = target.kind === 'view' || (target.kind === 'task-list' && target.source === 'view') ? target.id : null;
    if (viewId === null && target.kind !== 'saved-search') return null;
    let cursor: string | null = null;
    let count = 0;
    let truncated = false;
    const titles: string[] = [];
    for (let page = 0; page < PREVIEW_PAGES; page++) {
      const body: { cursor: string | null; pageSize: number } = { cursor, pageSize: PREVIEW_PAGE };
      const result: SaveSphereQueryResult = viewId !== null ? await client.saveSphereEvaluateView(undefined, viewId, body) : await client.saveSphereEvaluateSavedSearch(undefined, target.id, body);
      // What a share never reaches (PD-271) is left out of the count.
      for (const { item } of result.rows) {
        if (item.trashedAt !== null || !isShareableItemType(item.type)) continue;
        count++;
        if (titles.length < PREVIEW_TITLES) titles.push(itemTitle(item));
      }
      truncated ||= result.truncated;
      cursor = result.nextCursor;
      if (cursor === null) break;
    }
    return { count, more: cursor !== null || truncated, titles };
  }

  return {
    state: () => run((c) => c.saveSphereSharingState(undefined)),
    setEnabled: (enabled) => run((c) => c.saveSphereUpdateSharingSettings(undefined, { enabled })),
    setPaused: (paused) => run(async (c) => (await c.saveSphereSetSharingPaused(undefined, paused)).state),
    shares: (target) => run(async (c) => (await c.saveSphereListShares(undefined, { targetKind: target.kind, targetId: target.id })).shares.filter((s) => s.revokedAt === null && sameTarget(s.target, target))),
    createShare: (body) => run((c) => c.saveSphereCreateShare(undefined, body)),
    updateShare: (shareId, body) => run((c) => c.saveSphereUpdateShare(undefined, shareId, body)),
    revokeShare: (shareId) => run((c) => c.saveSphereRevokeShare(undefined, shareId)),
    candidates: (body) => run((c) => c.saveSphereShareCandidates(undefined, body)),
    itemTitle: (itemId) => run(async (c) => itemTitle(await c.saveSphereGetItem(undefined, itemId))),
    presets: () => run(async (c) => (await c.saveSphereListSharePresets(undefined)).presets),
    guests: () => run((c) => c.saveSphereListGuests(undefined)),
    invite: (body) => stepped((c) => c.saveSphereInviteGuest(undefined, body)),
    revokeInvite: (inviteId) => run(async (c) => void (await c.saveSphereRevokeGuestInvite(undefined, inviteId))),
    inviteMail: () => run((c) => c.saveSphereInviteMail(undefined)),
    setInviteMail: (accountId) => stepped((c) => c.saveSphereSetInviteMail(undefined, { accountId })),
    addMember: (shareId, guestId) => run((c) => c.saveSphereAddShareMembers(undefined, shareId, [guestId])),
    removeMember: (shareId, guestId) => run((c) => c.saveSphereRemoveShareMember(undefined, shareId, guestId)),
    links: (target) => run(async (c) => (await c.saveSphereListPublicLinks(undefined)).links.filter((l) => l.revokedAt === null && sameTarget(l.target, target))),
    linkCandidates: (body) => run((c) => c.saveSpherePublicLinkCandidates(undefined, body)),
    createLink: (body) => stepped((c) => c.saveSphereCreatePublicLink(undefined, body)),
    revokeLink: (linkId) => run(async (c) => void (await c.saveSphereRevokePublicLink(undefined, linkId))),
    preview: (target) => run((c) => preview(c, target)),
    allShares: () => run(async (c) => (await c.saveSphereListShares(undefined)).shares),
    allLinks: () => run(async (c) => (await c.saveSphereListPublicLinks(undefined)).links.filter((l) => l.revokedAt === null)),
    linkAccess: (linkId) => run((c) => c.saveSpherePublicLinkAccess(undefined, linkId)),
    sessions: (guestId) => run(async (c) => (await c.saveSphereListGuestSessions(undefined, guestId)).sessions),
    revokeSession: (guestId, sessionId) => run(async (c) => void (await c.saveSphereRevokeGuestSession(undefined, guestId, sessionId))),
    revokeSessions: (guestId) => run(async (c) => void (await c.saveSphereRevokeGuestSessions(undefined, guestId))),
    removeGuest: (guestId) => run(async (c) => void (await c.saveSphereRevokeGuest(undefined, guestId))),
    overview: () => run((c) => c.saveSphereShareOverview(undefined)),
    marks: (itemIds) => run((c) => c.saveSphereShareMarks(undefined, { itemIds: [...itemIds] })),
    treatAsMine: (body) => run(async (c) => void (await c.saveSphereTreatAsMine(undefined, body))),
  };
}
