import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import { OWNER_BRIDGE_OPS, OWNER_FAILURE_MESSAGES, OWNER_PASSWORD_MAX, ownerResultProblem, ownerRpcCode, parseOwnerCall } from '@dude-devtools/contracts';
import type { OwnerFailureCode, OwnerOp, OwnerOpDef, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import { HubManagerError } from './errors.js';
import type { OwnerSession } from './owner-session.js';
import { HubTransportError } from './pinned-transport.js';

/**
 * The Agent's side of the desktop owner bridge (32-SS6, Milestone 1081, PD-279): one runner per entry of `OWNER_BRIDGE_OPS`, each a typed api-client call with the owner bearer the Agent holds in memory.
 * It keeps nothing: parameters, passwords and answers exist only for the call, and a failure is a closed code with a fixed sentence (never the Hub's text).
 */
type Runners = { readonly [O in OwnerOp]: (api: HubClient, token: string, params: OwnerOpParams<O>) => Promise<OwnerOpResult<O>> };

export const OWNER_OP_RUNNERS: Runners = {
  'sharing.state': (api, t) => api.saveSphereSharingState(t),
  'sharing.update': (api, t, p) => api.saveSphereUpdateSharingSettings(t, p.body),
  'sharing.pause': (api, t, p) => api.saveSphereSetSharingPaused(t, p.paused),
  'sharing.overview': (api, t) => api.saveSphereShareOverview(t),
  'sharing.marks': (api, t, p) => api.saveSphereShareMarks(t, p),
  'sharing.treatAsMine': (api, t, p) => api.saveSphereTreatAsMine(t, p.body),
  'sharing.inviteMail': (api, t) => api.saveSphereInviteMail(t),
  'sharing.setInviteMail': (api, t, p) => api.saveSphereSetInviteMail(t, p),
  'shares.list': (api, t, p) => api.saveSphereListShares(t, p),
  'shares.get': (api, t, p) => api.saveSphereGetShare(t, p.shareId),
  'shares.create': (api, t, p) => api.saveSphereCreateShare(t, p.body),
  'shares.update': (api, t, p) => api.saveSphereUpdateShare(t, p.shareId, p.body),
  'shares.revoke': (api, t, p) => api.saveSphereRevokeShare(t, p.shareId),
  'shares.candidates': (api, t, p) => api.saveSphereShareCandidates(t, p),
  'shares.addMembers': (api, t, p) => api.saveSphereAddShareMembers(t, p.shareId, p.guestIds),
  'shares.removeMember': (api, t, p) => api.saveSphereRemoveShareMember(t, p.shareId, p.guestId),
  'shares.addItems': (api, t, p) => api.saveSphereAddShareItems(t, p.shareId, p.itemIds),
  'shares.removeItem': (api, t, p) => api.saveSphereRemoveShareItem(t, p.shareId, p.itemId),
  'presets.list': (api, t) => api.saveSphereListSharePresets(t),
  'presets.create': (api, t, p) => api.saveSphereCreateSharePreset(t, p.body),
  'presets.update': (api, t, p) => api.saveSphereUpdateSharePreset(t, p.presetId, p.body),
  'presets.delete': (api, t, p) => api.saveSphereDeleteSharePreset(t, p.presetId),
  'guests.list': (api, t) => api.saveSphereListGuests(t),
  'guests.invite': (api, t, p) => api.saveSphereInviteGuest(t, p.body),
  'guests.revokeInvite': (api, t, p) => api.saveSphereRevokeGuestInvite(t, p.inviteId),
  'guests.revoke': (api, t, p) => api.saveSphereRevokeGuest(t, p.guestId),
  'guests.sessions': (api, t, p) => api.saveSphereListGuestSessions(t, p.guestId),
  'guests.revokeSessions': (api, t, p) => api.saveSphereRevokeGuestSessions(t, p.guestId),
  'guests.revokeSession': (api, t, p) => api.saveSphereRevokeGuestSession(t, p.guestId, p.sessionId),
  'views.evaluate': (api, t, p) => api.saveSphereEvaluateView(t, p.viewId, p.body),
  'savedSearches.evaluate': (api, t, p) => api.saveSphereEvaluateSavedSearch(t, p.savedSearchId, p.body),
  'links.candidates': (api, t, p) => api.saveSpherePublicLinkCandidates(t, p),
  'links.list': (api, t, p) => api.saveSphereListPublicLinks(t, p),
  'links.get': (api, t, p) => api.saveSphereGetPublicLink(t, p.linkId),
  'links.create': (api, t, p) => api.saveSphereCreatePublicLink(t, p.body),
  'links.update': (api, t, p) => api.saveSphereUpdatePublicLink(t, p.linkId, p.body),
  'links.revoke': (api, t, p) => api.saveSphereRevokePublicLink(t, p.linkId),
  'links.access': (api, t, p) => api.saveSpherePublicLinkAccess(t, p.linkId),
  'comments.threads': (api, t, p) => api.saveSphereCommentThreads(t, p.itemId),
  'comments.create': (api, t, p) => api.saveSphereCreateCommentThread(t, p.itemId, p.body),
  'comments.reply': (api, t, p) => api.saveSphereReplyToCommentThread(t, p.itemId, p.threadId, p.text),
  'comments.setResolved': (api, t, p) => api.saveSphereResolveCommentThread(t, p.itemId, p.threadId, p.resolved),
  'comments.edit': (api, t, p) => api.saveSphereEditComment(t, p.itemId, p.commentId, p.text),
  'comments.delete': (api, t, p) => api.saveSphereDeleteComment(t, p.itemId, p.commentId),
};

/** The closed failure of anything that went wrong. `stepUp` marks the one call whose 403 means a wrong password. */
export function ownerFailureOf(error: unknown, stepUp = false): OwnerFailureCode {
  if (error instanceof HubManagerError) {
    switch (error.code) {
      case 'owner-not-signed-in': return 'signed-out';
      case 'owner-session-expired': return 'session-expired';
      case 'not-enrolled':
      case 'enrollment-revoked': return 'not-enrolled';
      case 'hub-unreachable': return 'offline';
      case 'tls-untrusted':
      case 'untrusted-tls':
      case 'authority-changed': return 'untrusted';
      default: return 'unavailable';
    }
  }
  if (error instanceof HubProtocolError) return 'failed';
  if (!(error instanceof HubApiError)) return 'failed';
  const { status, code, reason } = error;
  if (status === 400) return reason === 'limit-exceeded' ? 'limit-exceeded' : 'invalid';
  if (status === 401) return 'session-expired';
  if (status === 403) {
    if (code === 'step-up-required') return 'step-up-required';
    return stepUp ? 'wrong-password' : 'forbidden';
  }
  if (status === 404) return 'not-found';
  if (status === 409) {
    if (reason === 'revision-conflict' || reason === 'limit-exceeded' || reason === 'unavailable') return reason;
    if (reason === 'stale-revision') return 'revision-conflict';
    return 'conflict';
  }
  if (status === 413) return 'too-large';
  if (status === 423) return 'locked-out';
  if (status === 429) return 'rate-limited';
  if (code === 'oidc-unavailable' || reason === 'oidc-unavailable') return 'google-unavailable';
  return status >= 500 ? 'unavailable' : 'failed';
}

/** What the RPC server forwards: the `owner-bridge-<code>` RPC code and its fixed sentence. */
export class OwnerBridgeError extends Error {
  readonly code: string;
  constructor(readonly failure: OwnerFailureCode) {
    super(OWNER_FAILURE_MESSAGES[failure]);
    this.name = 'OwnerBridgeError';
    this.code = ownerRpcCode(failure);
  }
}

const refuse = (code: OwnerFailureCode): OwnerBridgeError => new OwnerBridgeError(code);

export interface OwnerBridge {
  call(params: unknown): Promise<unknown>;
  stepUp(params: unknown): Promise<{ ok: true; until: string }>;
}

/** `session` is read per call, so nothing outlives it; a throw from it (no Hub runtime) is `unavailable`. */
export function createOwnerBridge(session: () => Pick<OwnerSession, 'withOwner'>): OwnerBridge {
  const withOwner = async <T>(work: (api: HubClient, token: string) => Promise<T>, stepUp = false, timeoutMs?: number): Promise<T> => {
    // The connection layer reports every transport failure as unreachable; an oversize answer is noted before it gets there.
    let oversize = false;
    try {
      return await session().withOwner(async (api, token) => {
        try {
          return await work(api, token);
        } catch (error) {
          oversize = error instanceof HubTransportError && error.code === 'too-large';
          throw error;
        }
      }, timeoutMs === undefined ? {} : { timeoutMs });
    } catch (error) {
      if (oversize) throw refuse('too-large');
      throw refuse(ownerFailureOf(error, stepUp));
    }
  };

  return {
    async call(raw) {
      const request = (typeof raw === 'object' && raw !== null ? raw : {}) as { op?: unknown; params?: unknown };
      const parsed = parseOwnerCall(request.op, request.params);
      if (!parsed.ok) throw refuse(parsed.code);
      const run = OWNER_OP_RUNNERS[parsed.op] as (api: HubClient, token: string, params: unknown) => Promise<unknown>;
      const result = await withOwner((api, token) => run(api, token, parsed.params), false, (OWNER_BRIDGE_OPS[parsed.op] as OwnerOpDef).hubTimeoutMs);
      const problem = ownerResultProblem(parsed.op, result);
      if (problem !== null) throw refuse(problem);
      return result;
    },
    async stepUp(raw) {
      const password = (raw as { password?: unknown } | null)?.password;
      if (typeof password !== 'string' || password.length < 1 || password.length > OWNER_PASSWORD_MAX) throw refuse('invalid');
      const answer = await withOwner((api, token) => api.stepUp(token, password), true);
      return { ok: true, until: answer.steppedUpUntil };
    },
  };
}
