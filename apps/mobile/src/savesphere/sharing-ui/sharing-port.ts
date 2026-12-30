import type { Bearer, HubClient } from '@dude-devtools/api-client';
import type {
  SaveSphereGuestInviteCreateRequest, SaveSphereGuestInviteCreateResponse, SaveSphereGuestSession, SaveSphereGuestsResponse, SaveSphereInviteMailState, SaveSpherePublicLink,
  SaveSpherePublicLinkAccessResponse, SaveSpherePublicLinkCreateRequest, SaveSpherePublicLinkCreateResponse, SaveSphereShare, SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse,
  SaveSphereShareCreateRequest, SaveSphereShareOverviewResponse, SaveSphereSharePreset, SaveSphereShareTarget, SaveSphereShareUpdateRequest, SaveSphereSharingState, SaveSphereTreatAsMineRequest,
} from '@dude-devtools/contracts/hub';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';
import type { PhoneOwnerController } from '../owner/phone-owner';
import type { MobileReplica } from '../replica';
import type { ReplicaQueryResult } from '../types';
import { isQueryTarget, sameTarget } from './share-model';

/** What a query target exposes right now: a count (`more` when it stopped counting) and the first titles. Counted on this phone's copy. */
export interface SharePreview { readonly count: number; readonly more: boolean; readonly titles: readonly string[] }

export const PREVIEW_TITLES = 10;
export const PREVIEW_COUNT_MAX = 1000;

/**
 * The owner's sharing calls from the phone (32-SS6, Milestone 1083; PD-279, PD-283). Every Hub call goes through `withOwnerToken` (the biometric when no live token is held) and only reaches routes on the phone
 * allowlist; previews and titles are read from the replica, so no other Hub route is called. Nothing is cached or stored.
 */
export interface SharingPort {
  state(): Promise<SaveSphereSharingState>;
  setEnabled(enabled: boolean): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  /** The live (not revoked) shares of exactly this target. */
  shares(target: SaveSphereShareTarget): Promise<readonly SaveSphereShare[]>;
  allShares(): Promise<readonly SaveSphereShare[]>;
  createShare(body: SaveSphereShareCreateRequest): Promise<SaveSphereShare>;
  updateShare(shareId: string, body: SaveSphereShareUpdateRequest): Promise<SaveSphereShare>;
  revokeShare(shareId: string): Promise<void>;
  candidates(body: SaveSphereShareCandidatesRequest): Promise<SaveSphereShareCandidatesResponse>;
  presets(): Promise<readonly SaveSphereSharePreset[]>;
  guests(): Promise<SaveSphereGuestsResponse>;
  /** Needs a password entry in the last 5 minutes. */
  invite(body: SaveSphereGuestInviteCreateRequest): Promise<SaveSphereGuestInviteCreateResponse>;
  revokeInvite(inviteId: string): Promise<void>;
  inviteMail(): Promise<SaveSphereInviteMailState>;
  addMember(shareId: string, guestId: string): Promise<void>;
  removeMember(shareId: string, guestId: string): Promise<void>;
  links(target: SaveSphereShareTarget): Promise<readonly SaveSpherePublicLink[]>;
  allLinks(): Promise<readonly SaveSpherePublicLink[]>;
  linkCandidates(body: SaveSphereShareCandidatesRequest): Promise<SaveSphereShareCandidatesResponse>;
  /** Needs a password entry in the last 5 minutes. The address it answers is shown once. */
  createLink(body: SaveSpherePublicLinkCreateRequest): Promise<SaveSpherePublicLinkCreateResponse>;
  revokeLink(linkId: string): Promise<void>;
  linkAccess(linkId: string): Promise<SaveSpherePublicLinkAccessResponse>;
  sessions(guestId: string): Promise<readonly SaveSphereGuestSession[]>;
  revokeSession(guestId: string, sessionId: string): Promise<void>;
  revokeSessions(guestId: string): Promise<void>;
  removeGuest(guestId: string): Promise<void>;
  overview(): Promise<SaveSphereShareOverviewResponse>;
  treatAsMine(body: SaveSphereTreatAsMineRequest): Promise<void>;
  /** Null for a target that is not a query. */
  preview(target: SaveSphereShareTarget): Promise<SharePreview | null>;
  itemTitle(itemId: string): Promise<string>;
}

export type ReplicaForSharing = Pick<MobileReplica, 'getItem' | 'evaluateView' | 'evaluateSavedSearch'>;

export function createSharingPort(owner: Pick<PhoneOwnerController, 'withOwnerToken'>, replica: ReplicaForSharing): SharingPort {
  const call = <T>(run: (api: HubClient, token: Bearer) => Promise<T>): Promise<T> => owner.withOwnerToken(run);
  const done = async (run: (api: HubClient, token: Bearer) => Promise<unknown>): Promise<void> => { await call(run); };

  const allShares = async (): Promise<readonly SaveSphereShare[]> => (await call((api, token) => api.saveSphereListShares(token))).shares;
  const allLinks = async (): Promise<readonly SaveSpherePublicLink[]> => (await call((api, token) => api.saveSphereListPublicLinks(token))).links;

  return {
    state: () => call((api, token) => api.saveSphereSharingState(token)),
    setEnabled: (enabled) => done((api, token) => api.saveSphereUpdateSharingSettings(token, { enabled })),
    setPaused: (paused) => done((api, token) => api.saveSphereSetSharingPaused(token, paused)),
    shares: async (target) => (await allShares()).filter((share) => sameTarget(share.target, target)),
    allShares,
    createShare: (body) => call((api, token) => api.saveSphereCreateShare(token, body)),
    updateShare: (shareId, body) => call((api, token) => api.saveSphereUpdateShare(token, shareId, body)),
    revokeShare: (shareId) => done((api, token) => api.saveSphereRevokeShare(token, shareId)),
    candidates: (body) => call((api, token) => api.saveSphereShareCandidates(token, body)),
    presets: async () => (await call((api, token) => api.saveSphereListSharePresets(token))).presets,
    guests: () => call((api, token) => api.saveSphereListGuests(token)),
    invite: (body) => call((api, token) => api.saveSphereInviteGuest(token, body)),
    revokeInvite: (inviteId) => done((api, token) => api.saveSphereRevokeGuestInvite(token, inviteId)),
    inviteMail: () => call((api, token) => api.saveSphereInviteMail(token)),
    addMember: (shareId, guestId) => done((api, token) => api.saveSphereAddShareMembers(token, shareId, [guestId])),
    removeMember: (shareId, guestId) => done((api, token) => api.saveSphereRemoveShareMember(token, shareId, guestId)),
    links: async (target) => (await allLinks()).filter((link) => sameTarget(link.target, target)),
    allLinks,
    linkCandidates: (body) => call((api, token) => api.saveSpherePublicLinkCandidates(token, body)),
    createLink: (body) => call((api, token) => api.saveSphereCreatePublicLink(token, body)),
    revokeLink: (linkId) => done((api, token) => api.saveSphereRevokePublicLink(token, linkId)),
    linkAccess: (linkId) => call((api, token) => api.saveSpherePublicLinkAccess(token, linkId)),
    sessions: async (guestId) => (await call((api, token) => api.saveSphereListGuestSessions(token, guestId))).sessions,
    revokeSession: (guestId, sessionId) => done((api, token) => api.saveSphereRevokeGuestSession(token, guestId, sessionId)),
    revokeSessions: (guestId) => done((api, token) => api.saveSphereRevokeGuestSessions(token, guestId)),
    removeGuest: (guestId) => done((api, token) => api.saveSphereRevokeGuest(token, guestId)),
    overview: () => call((api, token) => api.saveSphereShareOverview(token)),
    treatAsMine: (body) => done((api, token) => api.saveSphereTreatAsMine(token, body)),
    async preview(target) {
      if (!isQueryTarget(target)) return null;
      const search = target.kind === 'saved-search';
      const tasksOnly = target.kind === 'task-list';
      const titles: string[] = [];
      let count = 0;
      let cursor: string | null = null;
      do {
        const page: ReplicaQueryResult = search ? await replica.evaluateSavedSearch(target.id, { cursor }) : await replica.evaluateView(target.id, { cursor });
        for (const { item } of page.rows) {
          if (item.trashedAt !== null || !isShareableItemType(item.type) || (tasksOnly && item.type !== 'task')) continue;
          count++;
          if (titles.length < PREVIEW_TITLES) titles.push(item.title || 'Untitled');
        }
        cursor = page.nextCursor;
      } while (cursor !== null && count < PREVIEW_COUNT_MAX);
      return { count, more: cursor !== null, titles };
    },
    async itemTitle(itemId) { return (await replica.getItem(itemId))?.title || 'Included item'; },
  };
}
