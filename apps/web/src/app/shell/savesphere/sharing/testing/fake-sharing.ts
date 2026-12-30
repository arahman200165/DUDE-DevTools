import type { SaveSphereShare } from '@dude-devtools/contracts/hub';
import type { SharingGateway } from '../sharing.port';

export const fakeShare = (patch: Partial<SaveSphereShare> = {}): SaveSphereShare => ({
  id: 's1', target: { kind: 'item', id: 'i1' }, capabilities: ['download', 'search', 'aiText'], aiPolicy: 'full', expiresAt: null, includedItemIds: [], memberGuestIds: [], revision: 1,
  createdAt: '2029-01-01T00:00:00.000Z', updatedAt: '2029-01-01T00:00:00.000Z', revokedAt: null, ...patch,
});

/** A gateway that records calls and holds its shares in memory. */
export function fakeSharing(overrides: Partial<SharingGateway> = {}) {
  const calls: Array<readonly [string, unknown]> = [];
  let shares: SaveSphereShare[] = [];
  const state = { enabled: true, paused: false, aiGuestDefault: 'read' as const };
  const gateway: SharingGateway = {
    state: async () => state,
    setEnabled: async (enabled) => ({ ...state, enabled }),
    setPaused: async (paused) => ({ ...state, paused }),
    shares: async () => shares,
    createShare: async (body) => {
      calls.push(['createShare', body]);
      const share = fakeShare({ target: body.target, capabilities: body.capabilities, aiPolicy: body.aiPolicy ?? 'full' });
      shares = [...shares, share];
      return share;
    },
    updateShare: async (id, body) => {
      calls.push(['updateShare', body]);
      const share = fakeShare({ id, revision: 2 });
      shares = [share];
      return share;
    },
    revokeShare: async (id) => {
      calls.push(['revokeShare', id]);
      shares = [];
      return fakeShare({ id, revokedAt: '2029-02-01T00:00:00.000Z' });
    },
    candidates: async () => ({ items: [{ itemId: 'i2', type: 'note', title: 'Linked', via: ['wikilink'] }], unresolved: [], truncated: false }),
    itemTitle: async () => 'Elsewhere',
    presets: async () => [],
    guests: async () => ({ guests: [], invites: [] }),
    inviteMail: async () => ({ accountId: null, accounts: [] }),
    setInviteMail: async (accountId) => (calls.push(['setInviteMail', accountId]), { accountId, accounts: [] }),
    invite: async (body) => {
      calls.push(['invite', body]);
      return {
        guest: { guestId: 'g1', email: body.email, displayName: '', state: 'invited', createdAt: '2029-01-01T00:00:00.000Z', boundAt: null, lastSeenAt: null, revokedAt: null, liveSessions: 0, shareIds: [] },
        invite: { inviteId: 'v1', guestId: 'g1', email: body.email, shareId: body.shareId, state: 'live', createdAt: '2029-01-01T00:00:00.000Z', expiresAt: '2029-01-08T00:00:00.000Z', consumedAt: null },
        link: 'https://hub.example/shared#invite=token',
        email: { status: 'not-configured', code: null },
      };
    },
    revokeInvite: async (id) => void calls.push(['revokeInvite', id]),
    addMember: async (id, guestId) => (calls.push(['addMember', guestId]), fakeShare({ id })),
    removeMember: async (id, guestId) => (calls.push(['removeMember', guestId]), fakeShare({ id })),
    links: async () => [],
    linkCandidates: async () => ({ items: [], unresolved: [], truncated: false }),
    createLink: async (body) => {
      calls.push(['createLink', body]);
      return { link: { id: 'l1', target: body.target, includedItemIds: [], hasPassword: false, expiresAt: null, viewLimit: null, viewCount: 0, lastViewedAt: null, stripMetadata: true, hideDownloads: false, state: 'live', revision: 1, createdAt: '2029-01-01T00:00:00.000Z', updatedAt: '2029-01-01T00:00:00.000Z', revokedAt: null }, path: '/s/#secret', url: null };
    },
    revokeLink: async (id) => void calls.push(['revokeLink', id]),
    preview: async () => null,
    allShares: async () => shares,
    allLinks: async () => [],
    linkAccess: async () => ({ days: [] }),
    sessions: async () => [],
    revokeSession: async (_guestId, sessionId) => void calls.push(['revokeSession', sessionId]),
    revokeSessions: async (guestId) => void calls.push(['revokeSessions', guestId]),
    removeGuest: async (guestId) => void calls.push(['removeGuest', guestId]),
    overview: async () => ({ targets: [], notebooks: [], guestNotebooks: [], guestTags: [], activity: [] }),
    marks: async () => ({ items: [] }),
    treatAsMine: async (body) => void calls.push(['treatAsMine', body]),
    ...overrides,
  };
  return { gateway, calls, setShares: (next: SaveSphereShare[]) => (shares = next) };
}
