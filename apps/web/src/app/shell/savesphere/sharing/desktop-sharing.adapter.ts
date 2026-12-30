import type { OwnerFailureCode, OwnerOp, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import { OWNER_FAILURE_MESSAGES, isOwnerFailureCode } from '@dude-devtools/contracts';
import type { DesktopHubResult, DesktopOwnerBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { SaveSphereError, type SaveSphereErrorKind } from '../../../core/savesphere/savesphere.port';
import { itemTitle } from '../../../core/savesphere/savesphere-view-model';
import { localToItem } from '../../../core/savesphere/savesphere-replica-map';
import { sameTarget } from './share-model';
import { NEEDS_GOOGLE, NOT_CONFIRMED, SHARE_CHANGED, SHARING_LIMIT } from './sharing-errors';
import { sharePreview } from './sharing-preview';
import type { SharingGateway } from './sharing.port';

export const DESKTOP_SIGN_IN = 'Sign in as the Hub owner in Settings > Environment & Hub, then try again.';
const MAX_PASSWORD_ATTEMPTS = 3;

const KINDS: Partial<Record<OwnerFailureCode, SaveSphereErrorKind>> = {
  'signed-out': 'unauthorized', 'session-expired': 'unauthorized', offline: 'unreachable', untrusted: 'unreachable', 'not-enrolled': 'unavailable', unavailable: 'unavailable',
  'not-found': 'not-found', conflict: 'conflict', 'revision-conflict': 'conflict', 'too-large': 'too-large',
};

/** A closed owner-bridge failure as a `SaveSphereError` with a fixed sentence. */
export function mapOwnerError(code: string): SaveSphereError {
  const failure: OwnerFailureCode = isOwnerFailureCode(code) ? code : 'failed';
  if (failure === 'revision-conflict') return new SaveSphereError('conflict', SHARE_CHANGED, 'stale-revision', 409);
  if (failure === 'limit-exceeded') return new SaveSphereError('rejected', SHARING_LIMIT, failure, 409);
  if (failure === 'google-unavailable') return new SaveSphereError('rejected', NEEDS_GOOGLE, 'oidc-unavailable', 503);
  const message = failure === 'signed-out' || failure === 'session-expired' ? `${failure === 'session-expired' ? 'The owner session expired. ' : ''}${DESKTOP_SIGN_IN}` : OWNER_FAILURE_MESSAGES[failure];
  return new SaveSphereError(KINDS[failure] ?? 'rejected', message, failure);
}

export interface DesktopSharingOptions {
  /** The preload's bridges, looked up per call. */
  readonly owner: () => DesktopOwnerBridge | undefined;
  /** This device's copy, for the title of an included item. */
  readonly localItem: (itemId: string) => Promise<Parameters<typeof localToItem>[0] | null>;
  /** The paired Hub's address, to complete a public link when the Hub has no public address configured. */
  readonly hubUrl: () => Promise<string | null>;
  /** Asks for the owner password; null when cancelled. */
  readonly requestStepUp: (message?: string) => Promise<string | null>;
  /** After a change on the Hub, so this device's share marks catch up. Best effort. */
  readonly changed?: () => void;
}

/** The owner's sharing calls on a desktop (32-SS6, Milestone 1081; PD-279): the closed owner bridge, with the owner signed in on this computer's Device Agent. Holds nothing and logs nothing. */
export function createDesktopSharing(options: DesktopSharingOptions): SharingGateway {
  async function answer<T>(call: (bridge: DesktopOwnerBridge) => Promise<DesktopHubResult<T>>): Promise<DesktopHubResult<T>> {
    const bridge = options.owner();
    if (bridge === undefined) throw mapOwnerError('unavailable');
    try {
      return await call(bridge);
    } catch {
      return { ok: false, error: { code: 'unavailable', message: '' } };
    }
  }

  async function run<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<OwnerOpResult<O>> {
    const result = await answer((b) => b.call(op, params));
    if (!result.ok) throw mapOwnerError(result.error.code);
    return result.result;
  }

  async function write<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<OwnerOpResult<O>> {
    const result = await run(op, params);
    options.changed?.();
    return result;
  }

  /** As `write`, but answers `step-up-required` by asking for the password, confirming it and trying once more. */
  async function stepped<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<OwnerOpResult<O>> {
    try {
      return await write(op, params);
    } catch (error) {
      if (!(error instanceof SaveSphereError) || error.reason !== 'step-up-required') throw error;
    }
    let message: string | undefined;
    for (let attempt = 0; attempt < MAX_PASSWORD_ATTEMPTS; attempt++) {
      const password = await options.requestStepUp(message);
      if (password === null) break;
      const confirmed = await answer((b) => b.stepUp(password));
      if (confirmed.ok) return write(op, params);
      if (confirmed.error.code !== 'wrong-password') throw mapOwnerError(confirmed.error.code);
      message = OWNER_FAILURE_MESSAGES['wrong-password'];
    }
    throw new SaveSphereError('rejected', NOT_CONFIRMED, 'step-up-required');
  }

  const none = {} as Record<string, never>;

  return {
    state: () => run('sharing.state', none),
    setEnabled: (enabled) => stepped('sharing.update', { body: { enabled } }),
    setPaused: async (paused) => (await stepped('sharing.pause', { paused })).state,
    shares: async (target) => (await run('shares.list', { targetKind: target.kind, targetId: target.id })).shares.filter((s) => s.revokedAt === null && sameTarget(s.target, target)),
    createShare: (body) => stepped('shares.create', { body }),
    updateShare: (shareId, body) => stepped('shares.update', { shareId, body }),
    revokeShare: (shareId) => write('shares.revoke', { shareId }),
    candidates: (body) => run('shares.candidates', body),
    itemTitle: async (itemId) => {
      const item = await options.localItem(itemId);
      if (item === null) throw mapOwnerError('not-found');
      return itemTitle(localToItem(item));
    },
    presets: async () => (await run('presets.list', none)).presets,
    guests: () => run('guests.list', none),
    invite: (body) => stepped('guests.invite', { body }),
    revokeInvite: async (inviteId) => void (await write('guests.revokeInvite', { inviteId })),
    inviteMail: () => run('sharing.inviteMail', none),
    setInviteMail: (accountId) => stepped('sharing.setInviteMail', { accountId }),
    addMember: (shareId, guestId) => stepped('shares.addMembers', { shareId, guestIds: [guestId] }),
    removeMember: (shareId, guestId) => write('shares.removeMember', { shareId, guestId }),
    links: async (target) => (await run('links.list', none)).links.filter((l) => l.revokedAt === null && sameTarget(l.target, target)),
    linkCandidates: (body) => run('links.candidates', body),
    createLink: async (body) => {
      const result = await stepped('links.create', { body });
      if (result.url !== null) return result;
      const origin = await options.hubUrl().catch(() => null);
      return origin === null ? result : { ...result, url: `${origin.replace(/\/$/, '')}${result.path}` };
    },
    revokeLink: async (linkId) => void (await write('links.revoke', { linkId })),
    preview: (target) => sharePreview(target, (kind, id, body) => (kind === 'view' ? run('views.evaluate', { viewId: id, body }) : run('savedSearches.evaluate', { savedSearchId: id, body }))),
    allShares: async () => (await run('shares.list', none)).shares,
    allLinks: async () => (await run('links.list', none)).links.filter((l) => l.revokedAt === null),
    linkAccess: (linkId) => run('links.access', { linkId }),
    sessions: async (guestId) => (await run('guests.sessions', { guestId })).sessions,
    revokeSession: async (guestId, sessionId) => void (await write('guests.revokeSession', { guestId, sessionId })),
    revokeSessions: async (guestId) => void (await write('guests.revokeSessions', { guestId })),
    removeGuest: async (guestId) => void (await write('guests.revoke', { guestId })),
    overview: () => run('sharing.overview', none),
    marks: (itemIds) => run('sharing.marks', { itemIds: [...itemIds] }),
    treatAsMine: async (body) => void (await stepped('sharing.treatAsMine', { body })),
  };
}
