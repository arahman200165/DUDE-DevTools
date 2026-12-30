import type {
  SaveSphereGuest, SaveSphereGuestInvite, SaveSphereGuestSession, SaveSpherePublicLink, SaveSpherePublicLinkAccessResponse, SaveSphereShare, SaveSphereShareOverviewResponse,
  SaveSphereSharingState, SaveSphereTreatAsMineRequest,
} from '@dude-devtools/contracts/hub';
import type { PhoneOwnerController } from '../owner/phone-owner';
import { IDLE, createActionRunner, createStore, type ActionState } from './owner-actions';
import type { SharingPort } from './sharing-port';

/** The state of the Sharing screen (32-SS6, Milestone 1083; the twin of the web `SharingPageState`). Memory only; every write is followed by a re-read, so the screen shows what the Hub holds. */

export interface SharingViewState extends ActionState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly sharing: SaveSphereSharingState | null;
  readonly shares: readonly SaveSphereShare[];
  readonly links: readonly SaveSpherePublicLink[];
  readonly guests: readonly SaveSphereGuest[];
  readonly invites: readonly SaveSphereGuestInvite[];
  readonly overview: SaveSphereShareOverviewResponse | null;
  readonly sessions: Readonly<Record<string, readonly SaveSphereGuestSession[]>>;
  readonly access: Readonly<Record<string, SaveSpherePublicLinkAccessResponse['days']>>;
}

export interface SharingController {
  state(): SharingViewState;
  subscribe(listener: () => void): () => void;
  guestLabel(guestId: string): string;
  load(): Promise<void>;
  setEnabled(): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  revokeShare(shareId: string): Promise<void>;
  revokeLink(linkId: string): Promise<void>;
  revokeInvite(inviteId: string): Promise<void>;
  removeGuest(guestId: string): Promise<void>;
  signOutAll(guestId: string): Promise<void>;
  signOut(guestId: string, sessionId: string): Promise<void>;
  treatAsMine(body: SaveSphereTreatAsMineRequest): Promise<void>;
  loadSessions(guestId: string): Promise<void>;
  loadAccess(linkId: string): Promise<void>;
  confirmPassword(password: string): Promise<void>;
  cancelPassword(): void;
}

export function createSharingController(port: SharingPort, owner: Pick<PhoneOwnerController, 'stepUp' | 'view'>): SharingController {
  const store = createStore<SharingViewState>({ ...IDLE, status: 'idle', sharing: null, shares: [], links: [], guests: [], invites: [], overview: null, sessions: {}, access: {} });
  const runner = createActionRunner(store, owner);

  const read = async (): Promise<void> => {
    // One first: it raises the biometric when needed, and the others then share its token.
    const sharing = await port.state();
    const [shares, links, people, overview] = await Promise.all([port.allShares(), port.allLinks(), port.guests(), port.overview()]);
    store.merge({
      status: 'ready', sharing, shares, links, overview,
      guests: people.guests.filter((g) => g.state !== 'revoked'),
      invites: people.invites.filter((i) => i.state === 'live'),
    });
  };
  const act = async (work: () => Promise<void>, done: string): Promise<void> => {
    await runner.run(async () => {
      await work();
      await read();
      store.merge({ notice: { kind: 'info', text: done } });
    });
  };

  return {
    state: store.get,
    subscribe: store.subscribe,
    guestLabel(guestId) {
      const guest = store.get().guests.find((g) => g.guestId === guestId);
      return guest === undefined ? 'Someone removed' : guest.displayName || guest.email;
    },
    async load() {
      if (store.get().status !== 'ready') store.merge({ status: 'loading' });
      const ran = await runner.run(read);
      if (!ran && store.get().status !== 'ready') store.merge({ status: 'error' });
    },
    setEnabled: () => act(() => port.setEnabled(true), 'Sharing is on.'),
    setPaused: (paused) => act(async () => { await port.setPaused(paused); store.merge({ sessions: {} }); },
      paused ? 'All sharing is paused. Every guest was signed out and every link is closed.' : 'Sharing is on again. Guests sign in again to come back.'),
    revokeShare: (shareId) => act(() => port.revokeShare(shareId), 'This share has ended.'),
    revokeLink: (linkId) => act(() => port.revokeLink(linkId), 'Link revoked. It stops working at once.'),
    revokeInvite: (inviteId) => act(() => port.revokeInvite(inviteId), 'Invite cancelled.'),
    removeGuest: (guestId) => act(() => port.removeGuest(guestId), 'Guest removed. Their sessions, invites and access ended.'),
    signOutAll: (guestId) => act(async () => {
      await port.revokeSessions(guestId);
      const { [guestId]: _gone, ...rest } = store.get().sessions;
      store.merge({ sessions: rest });
    }, 'Signed out everywhere. They can sign in again while they have access.'),
    signOut: (guestId, sessionId) => act(async () => {
      await port.revokeSession(guestId, sessionId);
      store.merge({ sessions: { ...store.get().sessions, [guestId]: await port.sessions(guestId) } });
    }, 'That session was signed out.'),
    treatAsMine: (body) => act(() => port.treatAsMine(body), body.kind === 'item' ? 'Treated as yours. The mark goes after the next sync.' : 'That name is now treated as yours.'),
    async loadSessions(guestId) {
      await runner.run(async () => { store.merge({ sessions: { ...store.get().sessions, [guestId]: await port.sessions(guestId) } }); });
    },
    async loadAccess(linkId) {
      await runner.run(async () => { const { days } = await port.linkAccess(linkId); store.merge({ access: { ...store.get().access, [linkId]: days } }); });
    },
    confirmPassword: runner.confirmPassword,
    cancelPassword: runner.cancelPassword,
  };
}
