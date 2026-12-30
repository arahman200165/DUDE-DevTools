import { signal } from '@angular/core';
import type {
  SaveSphereGuest, SaveSphereGuestInvite, SaveSphereGuestSession, SaveSpherePublicLink, SaveSpherePublicLinkAccessResponse, SaveSphereShare, SaveSphereShareOverviewResponse,
  SaveSphereShareTarget, SaveSphereSharingState, SaveSphereTreatAsMineRequest,
} from '@dude-devtools/contracts/hub';
import { sameTarget } from './share-model';
import type { SharingGateway } from './sharing.port';
import { mapSharingError } from './sharing-errors';
import type { ShareMessage } from './share-dialog.state';

export const GONE = 'Something that no longer exists';

const KIND_LABELS: Readonly<Record<SaveSphereShareTarget['kind'], string>> = { item: 'Item', notebook: 'Notebook', 'saved-search': 'Saved search', view: 'View', 'task-list': 'Task list' };

export const targetKindLabel = (target: SaveSphereShareTarget): string => KIND_LABELS[target.kind];

/** The state of the Sharing screen (32-SS6, Milestone 1078; PD-279). Memory only; every write is followed by a re-read, so the screen shows what the Hub holds. */
export class SharingPageState {
  readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  readonly loadError = signal<string | null>(null);
  readonly sharing = signal<SaveSphereSharingState | null>(null);
  readonly shares = signal<readonly SaveSphereShare[]>([]);
  readonly links = signal<readonly SaveSpherePublicLink[]>([]);
  readonly guests = signal<readonly SaveSphereGuest[]>([]);
  readonly invites = signal<readonly SaveSphereGuestInvite[]>([]);
  readonly overview = signal<SaveSphereShareOverviewResponse | null>(null);
  readonly sessions = signal<Readonly<Record<string, readonly SaveSphereGuestSession[]>>>({});
  readonly access = signal<Readonly<Record<string, SaveSpherePublicLinkAccessResponse['days']>>>({});
  readonly busy = signal(false);
  readonly message = signal<ShareMessage | null>(null);

  constructor(private readonly gateway: SharingGateway, private readonly changed: () => void = () => undefined) {}

  nameOf(target: SaveSphereShareTarget): string {
    const entry = this.overview()?.targets.find((t) => sameTarget(t.target, target));
    if (entry === undefined) return GONE;
    return entry.name === '' ? (target.kind === 'item' ? 'Untitled' : GONE) : entry.name;
  }

  guestLabel(guestId: string): string {
    const guest = this.guests().find((g) => g.guestId === guestId);
    return guest === undefined ? 'Someone removed' : guest.displayName || guest.email;
  }

  async load(): Promise<void> {
    this.status.set('loading');
    this.loadError.set(null);
    try {
      await this.read();
      this.status.set('ready');
    } catch (error) {
      this.loadError.set(mapSharingError(error).message);
      this.status.set('error');
    }
  }

  private async read(): Promise<void> {
    const [sharing, shares, links, people, overview] = await Promise.all([this.gateway.state(), this.gateway.allShares(), this.gateway.allLinks(), this.gateway.guests(), this.gateway.overview()]);
    this.sharing.set(sharing);
    this.shares.set(shares);
    this.links.set(links);
    this.guests.set(people.guests.filter((g) => g.state !== 'revoked'));
    this.invites.set(people.invites.filter((i) => i.state === 'live'));
    this.overview.set(overview);
  }

  setPaused(paused: boolean): Promise<void> {
    return this.run(async () => {
      await this.gateway.setPaused(paused);
      this.sessions.set({});
    }, paused ? 'All sharing is paused. Every guest was signed out and every link is closed.' : 'Sharing is on again. Guests sign in again to come back.');
  }

  revokeShare(shareId: string): Promise<void> {
    return this.run(() => this.gateway.revokeShare(shareId), 'This share has ended.');
  }

  revokeLink(linkId: string): Promise<void> {
    return this.run(() => this.gateway.revokeLink(linkId), 'Link revoked. It stops working at once.');
  }

  revokeInvite(inviteId: string): Promise<void> {
    return this.run(() => this.gateway.revokeInvite(inviteId), 'Invite cancelled.');
  }

  removeGuest(guestId: string): Promise<void> {
    return this.run(() => this.gateway.removeGuest(guestId), 'Guest removed. Their sessions, invites and access ended.');
  }

  signOutAll(guestId: string): Promise<void> {
    return this.run(async () => {
      await this.gateway.revokeSessions(guestId);
      this.sessions.update(({ [guestId]: _gone, ...rest }) => rest);
    }, 'Signed out everywhere. They can sign in again while they have access.');
  }

  signOut(guestId: string, sessionId: string): Promise<void> {
    return this.run(async () => {
      await this.gateway.revokeSession(guestId, sessionId);
      const sessions = await this.gateway.sessions(guestId);
      this.sessions.update((all) => ({ ...all, [guestId]: sessions }));
    }, 'That session was signed out.');
  }

  treatAsMine(body: SaveSphereTreatAsMineRequest): Promise<void> {
    return this.run(() => this.gateway.treatAsMine(body), 'That name is now treated as yours.');
  }

  async loadSessions(guestId: string): Promise<void> {
    try {
      const sessions = await this.gateway.sessions(guestId);
      this.sessions.update((all) => ({ ...all, [guestId]: sessions }));
    } catch (error) {
      this.message.set({ kind: 'error', text: mapSharingError(error).message });
    }
  }

  async loadAccess(linkId: string): Promise<void> {
    try {
      const { days } = await this.gateway.linkAccess(linkId);
      this.access.update((all) => ({ ...all, [linkId]: days }));
    } catch (error) {
      this.message.set({ kind: 'error', text: mapSharingError(error).message });
    }
  }

  private async run(work: () => Promise<unknown>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      await work();
      this.changed();
      await this.read();
      this.message.set({ kind: 'info', text: done });
    } catch (error) {
      this.message.set({ kind: 'error', text: mapSharingError(error).message });
    } finally {
      this.busy.set(false);
    }
  }
}
