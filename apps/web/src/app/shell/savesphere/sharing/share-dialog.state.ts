import { computed, signal } from '@angular/core';
import type { SaveSphereInviteMailState, SaveSphereGuest, SaveSphereGuestInvite, SaveSphereShare, SaveSphereShareCandidatesResponse, SaveSphereSharePreset, SaveSphereSharingState } from '@dude-devtools/contracts/hub';
import { BUILTIN_SHARE_PRESETS } from '@dude-devtools/savesphere/sharing/presets';
import type { ShareCapability } from '@dude-devtools/savesphere/sharing/capabilities';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { inviteEmailText, draftOf, inCapabilityOrder, isDirty, shareExpiry, type Candidate, type ShareDraft, type ShareSubject } from './share-model';
import type { SharePreview, SharingGateway } from './sharing.port';
import { mapSharingError } from './sharing-errors';

export const BAD_DATE = 'Choose an expiry date in the future.';
export const SAVE_FIRST = 'Save your changes to this share before inviting.';

export interface ShareMessage {
  readonly kind: 'info' | 'error';
  readonly text: string;
}

/** The state of one open Share dialog (32-SS6, Milestone 1078). Memory only; every write is followed by a re-read, so the screen shows what the Hub holds. */
export class ShareDialogState {
  readonly optionIndex = signal(0);
  readonly target = computed(() => this.subject.options[this.optionIndex()]!.target);
  readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  readonly loadError = signal<SaveSphereError | null>(null);
  readonly sharing = signal<SaveSphereSharingState | null>(null);
  readonly shares = signal<readonly SaveSphereShare[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly share = computed(() => this.shares().find((s) => s.id === this.selectedId()) ?? null);
  readonly draft = signal<ShareDraft>(this.newDraft());
  readonly dirty = computed(() => {
    const share = this.share();
    return share === null || isDirty(share, this.draft());
  });
  readonly presets = signal<readonly SaveSphereSharePreset[]>([]);
  readonly guests = signal<readonly SaveSphereGuest[]>([]);
  readonly invites = signal<readonly SaveSphereGuestInvite[]>([]);
  readonly candidates = signal<SaveSphereShareCandidatesResponse | null>(null);
  readonly candidatesError = signal<string | null>(null);
  /** Titles of included items that are no longer one step away. */
  private readonly otherTitles = signal<Readonly<Record<string, string>>>({});
  /** The candidates, plus every included item the list does not offer, so each can be unticked. */
  readonly includeRows = computed<readonly Candidate[]>(() => {
    const items = this.candidates()?.items ?? [];
    const listed = new Set(items.map((c) => c.itemId));
    const titles = this.otherTitles();
    const rest = (this.share()?.includedItemIds ?? []).filter((id) => !listed.has(id)).map((id) => ({ itemId: id, type: '', title: titles[id] ?? 'Included item', via: [] }));
    return [...items, ...rest];
  });
  readonly preview = signal<SharePreview | null>(null);
  readonly previewStatus = signal<'none' | 'loading' | 'ready' | 'error'>('none');
  readonly inviteLink = signal<{ readonly email: string; readonly link: string; readonly delivery: string } | null>(null);
  readonly inviteMail = signal<SaveSphereInviteMailState | null>(null);
  readonly busy = signal(false);
  readonly message = signal<ShareMessage | null>(null);

  private generation = 0;

  constructor(private readonly gateway: SharingGateway, readonly subject: ShareSubject) {}

  private newDraft(): ShareDraft {
    return { capabilities: BUILTIN_SHARE_PRESETS[0]!.capabilities, aiPolicy: this.sharing()?.aiGuestDefault ?? 'full', expiry: 'never', date: '', included: [] };
  }

  async selectOption(index: number): Promise<void> {
    if (index === this.optionIndex() || this.subject.options[index] === undefined) return;
    this.optionIndex.set(index);
    await this.load();
  }

  async load(): Promise<void> {
    const at = ++this.generation;
    const target = this.target();
    this.status.set('loading');
    this.loadError.set(null);
    this.message.set(null);
    this.inviteLink.set(null);
    this.candidates.set(null);
    try {
      const [sharing, shares, presets, people, inviteMail] = await Promise.all([
        this.gateway.state(), this.gateway.shares(target), this.gateway.presets(), this.gateway.guests(), this.gateway.inviteMail().catch(() => null),
      ]);
      if (at !== this.generation) return;
      this.sharing.set(sharing);
      this.inviteMail.set(inviteMail);
      this.shares.set(shares);
      this.presets.set(presets);
      this.guests.set(people.guests);
      this.invites.set(people.invites);
      this.select(shares[0]?.id ?? null);
      this.status.set('ready');
    } catch (error) {
      if (at !== this.generation) return;
      this.loadError.set(mapSharingError(error));
      this.status.set('error');
      return;
    }
    await Promise.all([this.loadCandidates(at), this.refreshPreview()]);
  }

  async refreshPreview(): Promise<void> {
    const at = this.generation;
    const target = this.target();
    if (target.kind !== 'view' && target.kind !== 'saved-search' && !(target.kind === 'task-list' && target.source === 'view')) {
      this.preview.set(null);
      this.previewStatus.set('none');
      return;
    }
    this.previewStatus.set('loading');
    try {
      const preview = await this.gateway.preview(target);
      if (at !== this.generation) return;
      this.preview.set(preview);
      this.previewStatus.set(preview === null ? 'none' : 'ready');
    } catch {
      if (at === this.generation) this.previewStatus.set('error');
    }
  }

  private async loadCandidates(at: number): Promise<void> {
    this.candidatesError.set(null);
    try {
      const list = await this.gateway.candidates({ target: this.target() });
      if (at !== this.generation) return;
      this.candidates.set(list);
      const listed = new Set(list.items.map((c) => c.itemId));
      const missing = [...new Set(this.shares().flatMap((s) => s.includedItemIds))].filter((id) => !listed.has(id));
      const titles = await Promise.all(missing.map(async (id) => [id, await this.gateway.itemTitle(id).catch(() => 'Included item')] as const));
      if (at === this.generation) this.otherTitles.set(Object.fromEntries(titles));
    } catch (error) {
      if (at === this.generation) this.candidatesError.set(mapSharingError(error).message);
    }
  }

  select(shareId: string | null): void {
    this.selectedId.set(shareId);
    const share = this.share();
    this.draft.set(share === null ? this.newDraft() : draftOf(share));
    this.inviteLink.set(null);
  }

  patch(change: Partial<ShareDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }));
  }

  toggleCapability(capability: ShareCapability, on: boolean): void {
    const set = new Set(this.draft().capabilities);
    if (on) set.add(capability);
    else set.delete(capability);
    this.patch({ capabilities: inCapabilityOrder(set) });
  }

  applyPreset(id: string): void {
    const preset = this.presets().find((p) => p.id === id);
    if (preset !== undefined) this.patch({ capabilities: preset.capabilities });
  }

  toggleIncluded(itemId: string, on: boolean): void {
    const rest = this.draft().included.filter((id) => id !== itemId);
    this.patch({ included: on ? [...rest, itemId] : rest });
  }

  async save(): Promise<void> {
    await this.run(async () => {
      if ((await this.store()) !== null) this.message.set({ kind: 'info', text: 'Share saved.' });
    });
  }

  /** Makes an invite for an address. A share that does not exist yet is made first. Answers whether a link was made. */
  async invite(email: string, displayName: string): Promise<boolean> {
    let made = false;
    await this.run(async () => {
      let share = this.share();
      if (share === null) share = await this.store();
      else if (this.dirty()) return this.fail(SAVE_FIRST);
      if (share === null) return;
      const name = displayName.trim();
      const result = await this.gateway.invite({ email: email.trim(), shareId: share.id, ...(name === '' ? {} : { displayName: name }) });
      this.inviteLink.set({ email: result.invite.email, link: result.link, delivery: inviteEmailText(result.email.status) });
      made = true;
      await this.reload();
    });
    return made;
  }

  /** Allows one account to email invites, or stops it (`null`). */
  async setInviteMail(accountId: string | null): Promise<void> {
    await this.run(async () => {
      this.inviteMail.set(await this.gateway.setInviteMail(accountId));
      this.message.set({ kind: 'info', text: accountId === null ? 'Invites are no longer emailed.' : 'New invites are emailed from that account.' });
    });
  }

  async addGuest(guestId: string): Promise<void> {
    await this.run(async () => {
      let share = this.share();
      if (share === null) share = await this.store();
      if (share === null) return;
      await this.gateway.addMember(share.id, guestId);
      await this.reload();
      this.message.set({ kind: 'info', text: 'Added to this share.' });
    });
  }

  async removeMember(guestId: string): Promise<void> {
    const share = this.share();
    if (share === null) return;
    await this.run(async () => {
      await this.gateway.removeMember(share.id, guestId);
      await this.reload();
      this.message.set({ kind: 'info', text: 'Removed from this share.' });
    });
  }

  async revokeInvite(inviteId: string): Promise<void> {
    await this.run(async () => {
      await this.gateway.revokeInvite(inviteId);
      this.inviteLink.set(null);
      await this.reload();
      this.message.set({ kind: 'info', text: 'Invite cancelled.' });
    });
  }

  async stopSharing(): Promise<void> {
    const share = this.share();
    if (share === null) return;
    await this.run(async () => {
      await this.gateway.revokeShare(share.id);
      this.selectedId.set(null);
      await this.reload();
      this.select(this.shares()[0]?.id ?? null);
      this.message.set({ kind: 'info', text: 'This share has ended.' });
    });
  }

  /** Creates or updates the selected share from the draft; null when nothing was sent. */
  private async store(): Promise<SaveSphereShare | null> {
    const draft = this.draft();
    const current = this.share();
    const expiresAt = shareExpiry(draft.expiry, draft.date, Date.now());
    if (expiresAt === false) {
      this.fail(BAD_DATE);
      return null;
    }
    if (current !== null && !this.dirty()) return current;
    const fields = { capabilities: [...draft.capabilities], aiPolicy: draft.aiPolicy, includedItemIds: [...draft.included], ...(expiresAt === undefined ? {} : { expiresAt }) };
    const saved = current === null
      ? await this.gateway.createShare({ target: this.target(), ...fields })
      : await this.gateway.updateShare(current.id, { basedOnRevision: current.revision, ...fields });
    this.shares.update((shares) => (current === null ? [...shares, saved] : shares.map((s) => (s.id === saved.id ? saved : s))));
    this.selectedId.set(saved.id);
    this.draft.set(draftOf(saved));
    return saved;
  }

  /** Re-reads shares and people, keeping unsaved edits of the selected share. */
  private async reload(): Promise<void> {
    const at = this.generation;
    const [shares, people] = await Promise.all([this.gateway.shares(this.target()), this.gateway.guests()]);
    if (at !== this.generation) return;
    this.shares.set(shares);
    this.guests.set(people.guests);
    this.invites.set(people.invites);
  }

  private fail(text: string): void {
    this.message.set({ kind: 'error', text });
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      await work();
    } catch (error) {
      const failure = mapSharingError(error);
      if (failure.reason === 'stale-revision') {
        await this.reload().catch(() => undefined);
        this.select(this.selectedId());
      }
      this.fail(failure.message);
    } finally {
      this.busy.set(false);
    }
  }
}
