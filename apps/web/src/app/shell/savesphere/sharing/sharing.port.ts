import type {
  SaveSphereGuestInviteCreateRequest, SaveSphereGuestInviteCreateResponse, SaveSphereGuestsResponse, SaveSpherePublicLink, SaveSpherePublicLinkCreateRequest,
  SaveSpherePublicLinkCreateResponse, SaveSphereShare, SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse, SaveSphereShareCreateRequest, SaveSphereSharePreset,
  SaveSphereShareTarget, SaveSphereShareUpdateRequest, SaveSphereSharingState, SaveSphereGuestSession, SaveSpherePublicLinkAccessResponse, SaveSphereShareMarksResponse,
  SaveSphereShareOverviewResponse, SaveSphereTreatAsMineRequest, SaveSphereInviteMailState,
} from '@dude-devtools/contracts/hub';

/** What a query target exposes right now: a count (`more` when the Hub holds further pages) and the first titles. */
export interface SharePreview {
  readonly count: number;
  readonly more: boolean;
  readonly titles: readonly string[];
}

/**
 * The owner's sharing calls (32-SS6, Milestone 1078; PD-271 to PD-273, PD-277, PD-279), on Hub web and a desktop, with the credential taken out. A call that gives more access or loosens a protection asks for the password when the Hub wants it again, then runs once more.
 * Every method rejects with a `SaveSphereError`.
 */
export interface SharingGateway {
  state(): Promise<SaveSphereSharingState>;
  setEnabled(enabled: boolean): Promise<SaveSphereSharingState>;
  setPaused(paused: boolean): Promise<SaveSphereSharingState>;
  /** The live (not revoked) shares of exactly this target. */
  shares(target: SaveSphereShareTarget): Promise<readonly SaveSphereShare[]>;
  createShare(body: SaveSphereShareCreateRequest): Promise<SaveSphereShare>;
  updateShare(shareId: string, body: SaveSphereShareUpdateRequest): Promise<SaveSphereShare>;
  revokeShare(shareId: string): Promise<SaveSphereShare>;
  candidates(body: SaveSphereShareCandidatesRequest): Promise<SaveSphereShareCandidatesResponse>;
  itemTitle(itemId: string): Promise<string>;
  presets(): Promise<readonly SaveSphereSharePreset[]>;
  guests(): Promise<SaveSphereGuestsResponse>;
  invite(body: SaveSphereGuestInviteCreateRequest): Promise<SaveSphereGuestInviteCreateResponse>;
  revokeInvite(inviteId: string): Promise<void>;
  /** Which account may email invites, and which could (Milestone 1079). */
  inviteMail(): Promise<SaveSphereInviteMailState>;
  /** An account id allows it; null stops it. */
  setInviteMail(accountId: string | null): Promise<SaveSphereInviteMailState>;
  addMember(shareId: string, guestId: string): Promise<SaveSphereShare>;
  removeMember(shareId: string, guestId: string): Promise<SaveSphereShare>;
  /** Links of exactly this target that are not revoked. */
  links(target: SaveSphereShareTarget): Promise<readonly SaveSpherePublicLink[]>;
  linkCandidates(body: SaveSphereShareCandidatesRequest): Promise<SaveSphereShareCandidatesResponse>;
  createLink(body: SaveSpherePublicLinkCreateRequest): Promise<SaveSpherePublicLinkCreateResponse>;
  revokeLink(linkId: string): Promise<void>;
  /** Null for a target that is not a query (an item or a notebook). */
  preview(target: SaveSphereShareTarget): Promise<SharePreview | null>;

  // The Sharing screen and share marks (PD-279).
  /** Every share and link that is not revoked, ended ones included. */
  allShares(): Promise<readonly SaveSphereShare[]>;
  allLinks(): Promise<readonly SaveSpherePublicLink[]>;
  linkAccess(linkId: string): Promise<SaveSpherePublicLinkAccessResponse>;
  sessions(guestId: string): Promise<readonly SaveSphereGuestSession[]>;
  revokeSession(guestId: string, sessionId: string): Promise<void>;
  revokeSessions(guestId: string): Promise<void>;
  removeGuest(guestId: string): Promise<void>;
  overview(): Promise<SaveSphereShareOverviewResponse>;
  marks(itemIds: readonly string[]): Promise<SaveSphereShareMarksResponse>;
  treatAsMine(body: SaveSphereTreatAsMineRequest): Promise<void>;
}
