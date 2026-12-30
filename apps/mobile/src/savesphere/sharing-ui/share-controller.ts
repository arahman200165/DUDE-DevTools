import type {
  SaveSphereGuest, SaveSphereGuestInvite, SaveSphereInviteMailState, SaveSpherePublicLink, SaveSphereShare, SaveSphereShareCandidatesResponse, SaveSphereSharePreset, SaveSphereShareTarget,
  SaveSphereSharingState,
} from '@dude-devtools/contracts/hub';
import type { ShareCapability } from '@dude-devtools/savesphere/sharing/capabilities';
import { BUILTIN_SHARE_PRESETS } from '@dude-devtools/savesphere/sharing/presets';
import type { PhoneOwnerController } from '../owner/phone-owner';
import { IDLE, createActionRunner, createStore, type ActionState } from './owner-actions';
import { describeSharingError } from './sharing-errors';
import type { SharePreview, SharingPort } from './sharing-port';
import {
  BAD_DATE, BAD_EMAIL, BAD_PASSWORD, BAD_VIEW_LIMIT, NEW_LINK_FORM, SAVE_FIRST, draftOf, inCapabilityOrder, inviteEmailText, isDirty, isEmail, isQueryTarget, parseViewLimit, shareExpiry, toggle,
  type Candidate, type LinkForm, type ShareDraft, type ShareOption,
} from './share-model';

/** The state of one Share screen (32-SS6, Milestone 1083; the twin of the web dialog's `ShareDialogState` and `PublicLinksState`). Memory only; every write is followed by a re-read, so the screen shows what the Hub holds. */

export interface ShareViewState extends ActionState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly optionIndex: number;
  readonly sharing: SaveSphereSharingState | null;
  readonly shares: readonly SaveSphereShare[];
  readonly selectedId: string | null;
  readonly draft: ShareDraft;
  readonly presets: readonly SaveSphereSharePreset[];
  readonly guests: readonly SaveSphereGuest[];
  readonly invites: readonly SaveSphereGuestInvite[];
  readonly inviteMail: SaveSphereInviteMailState | null;
  readonly candidates: SaveSphereShareCandidatesResponse | null;
  readonly candidatesError: string | null;
  /** Titles of included items that are no longer one step away. */
  readonly otherTitles: Readonly<Record<string, string>>;
  readonly preview: SharePreview | null;
  readonly previewStatus: 'none' | 'loading' | 'ready' | 'error';
  /** The one-time invite link: in memory only, shown once. */
  readonly inviteLink: { readonly email: string; readonly link: string; readonly delivery: string } | null;
  readonly linksStatus: 'idle' | 'loading' | 'ready' | 'error';
  readonly links: readonly SaveSpherePublicLink[];
  readonly linkCandidates: SaveSphereShareCandidatesResponse | null;
  readonly form: LinkForm;
  /** The new public link's address: in memory only, shown once. */
  readonly created: string | null;
}

export interface ShareController {
  state(): ShareViewState;
  subscribe(listener: () => void): () => void;
  target(): SaveSphereShareTarget;
  share(): SaveSphereShare | null;
  dirty(): boolean;
  /** The candidates, plus every included item the list does not offer, so each can be unticked. */
  includeRows(): readonly Candidate[];
  load(): Promise<void>;
  selectOption(index: number): Promise<void>;
  select(shareId: string | null): void;
  patch(change: Partial<ShareDraft>): void;
  toggleCapability(capability: ShareCapability, on: boolean): void;
  applyPreset(id: string): void;
  toggleIncluded(itemId: string, on: boolean): void;
  save(): Promise<void>;
  invite(email: string, displayName: string): Promise<void>;
  addGuest(guestId: string): Promise<void>;
  removeMember(guestId: string): Promise<void>;
  revokeInvite(inviteId: string): Promise<void>;
  stopSharing(): Promise<void>;
  loadLinks(): Promise<void>;
  patchForm(change: Partial<LinkForm>): void;
  toggleLinkIncluded(itemId: string, on: boolean): void;
  createLink(): Promise<void>;
  revokeLink(linkId: string): Promise<void>;
  confirmPassword(password: string): Promise<void>;
  cancelPassword(): void;
}

export function createShareController(port: SharingPort, owner: Pick<PhoneOwnerController, 'stepUp' | 'view' | 'origin'>, options: readonly ShareOption[]): ShareController {
  const newDraft = (sharing: SaveSphereSharingState | null): ShareDraft =>
    ({ capabilities: BUILTIN_SHARE_PRESETS[0]!.capabilities, aiPolicy: sharing?.aiGuestDefault ?? 'read', expiry: 'never', date: '', included: [] });
  const store = createStore<ShareViewState>({
    ...IDLE, status: 'idle', optionIndex: 0, sharing: null, shares: [], selectedId: null, draft: newDraft(null), presets: [], guests: [], invites: [], inviteMail: null, candidates: null,
    candidatesError: null, otherTitles: {}, preview: null, previewStatus: 'none', inviteLink: null, linksStatus: 'idle', links: [], linkCandidates: null, form: NEW_LINK_FORM, created: null,
  });
  let generation = 0;
  const target = (): SaveSphereShareTarget => options[store.get().optionIndex]!.target;
  const share = (): SaveSphereShare | null => store.get().shares.find((s) => s.id === store.get().selectedId) ?? null;
  const dirty = (): boolean => { const current = share(); return current === null || isDirty(current, store.get().draft); };
  const fail = (text: string): void => store.merge({ notice: { kind: 'error', text } });
  const say = (text: string): void => store.merge({ notice: { kind: 'info', text } });

  const select = (shareId: string | null): void => {
    store.merge({ selectedId: shareId });
    const current = share();
    store.merge({ draft: current === null ? newDraft(store.get().sharing) : draftOf(current), inviteLink: null });
  };

  /** Re-reads shares and people, keeping unsaved edits of the selected share. */
  const reload = async (): Promise<void> => {
    const at = generation;
    const [shares, people] = await Promise.all([port.shares(target()), port.guests()]);
    if (at === generation) store.merge({ shares, guests: people.guests, invites: people.invites });
  };
  const runner = createActionRunner(store, owner, async () => { await reload(); select(store.get().selectedId); });

  const loadPreview = async (at: number): Promise<void> => {
    if (!isQueryTarget(target())) { store.merge({ preview: null, previewStatus: 'none' }); return; }
    store.merge({ previewStatus: 'loading' });
    try {
      const preview = await port.preview(target());
      if (at === generation) store.merge({ preview, previewStatus: preview === null ? 'none' : 'ready' });
    } catch {
      if (at === generation) store.merge({ previewStatus: 'error' });
    }
  };

  const loadCandidates = async (at: number): Promise<void> => {
    store.merge({ candidatesError: null });
    try {
      const list = await port.candidates({ target: target() });
      if (at !== generation) return;
      store.merge({ candidates: list });
      const listed = new Set(list.items.map((c) => c.itemId));
      const missing = [...new Set(store.get().shares.flatMap((s) => s.includedItemIds))].filter((id) => !listed.has(id));
      const titles = await Promise.all(missing.map(async (id) => [id, await port.itemTitle(id).catch(() => 'Included item')] as const));
      if (at === generation) store.merge({ otherTitles: Object.fromEntries(titles) });
    } catch (error) {
      if (at === generation) store.merge({ candidatesError: describeSharingError(error).message });
    }
  };

  const load = async (): Promise<void> => {
    const at = ++generation;
    store.merge({ status: 'loading', inviteLink: null, created: null, candidates: null, linksStatus: 'idle', links: [], linkCandidates: null, form: NEW_LINK_FORM });
    // The whole load is one action, so a password step finishes all of it.
    const ran = await runner.run(async () => {
      // One after another first: the first call raises the biometric, and the others then share its token.
      const sharing = await port.state();
      const [shares, presets, people, inviteMail] = await Promise.all([port.shares(target()), port.presets(), port.guests(), port.inviteMail().catch(() => null)]);
      if (at !== generation) return;
      store.merge({ sharing, inviteMail, shares, presets, guests: people.guests, invites: people.invites, status: 'ready' });
      select(shares[0]?.id ?? null);
      await Promise.all([loadCandidates(at), loadPreview(at)]);
    });
    if (!ran && at === generation) store.merge({ status: 'error' });
  };

  /** Creates or updates the selected share from the draft; null when nothing was sent. */
  const save = async (): Promise<SaveSphereShare | null> => {
    const draft = store.get().draft;
    const current = share();
    const expiresAt = shareExpiry(draft.expiry, draft.date, Date.now());
    if (expiresAt === false) { fail(BAD_DATE); return null; }
    if (current !== null && !dirty()) return current;
    const fields = { capabilities: [...draft.capabilities], aiPolicy: draft.aiPolicy, includedItemIds: [...draft.included], ...(expiresAt === undefined ? {} : { expiresAt }) };
    const saved = current === null ? await port.createShare({ target: target(), ...fields }) : await port.updateShare(current.id, { basedOnRevision: current.revision, ...fields });
    const shares = store.get().shares;
    store.merge({ shares: current === null ? [...shares, saved] : shares.map((s) => (s.id === saved.id ? saved : s)), selectedId: saved.id, draft: draftOf(saved) });
    return saved;
  };

  const readLinks = async (): Promise<void> => {
    store.merge({ links: await port.links(target()) });
  };

  return {
    state: store.get,
    subscribe: store.subscribe,
    target,
    share,
    dirty,
    includeRows() {
      const { candidates, otherTitles } = store.get();
      const items = candidates?.items ?? [];
      const listed = new Set(items.map((c) => c.itemId));
      const rest = (share()?.includedItemIds ?? []).filter((id) => !listed.has(id)).map((id) => ({ itemId: id, type: '', title: otherTitles[id] ?? 'Included item', via: [] }));
      return [...items, ...rest];
    },
    load,
    async selectOption(index) {
      if (index === store.get().optionIndex || options[index] === undefined) return;
      store.merge({ optionIndex: index });
      await load();
    },
    select,
    patch: (change) => store.merge({ draft: { ...store.get().draft, ...change } }),
    toggleCapability(capability, on) {
      const set = new Set(store.get().draft.capabilities);
      if (on) set.add(capability); else set.delete(capability);
      store.merge({ draft: { ...store.get().draft, capabilities: inCapabilityOrder(set) } });
    },
    applyPreset(id) {
      const preset = store.get().presets.find((p) => p.id === id);
      if (preset !== undefined) store.merge({ draft: { ...store.get().draft, capabilities: preset.capabilities } });
    },
    toggleIncluded: (itemId, on) => store.merge({ draft: { ...store.get().draft, included: toggle(store.get().draft.included, itemId, on) } }),
    async save() {
      await runner.run(async () => { if ((await save()) !== null) say('Share saved.'); });
    },
    async invite(email, displayName) {
      const address = email.trim();
      if (!isEmail(address)) return fail(BAD_EMAIL);
      await runner.run(async () => {
        let current = share();
        if (current === null) current = await save();
        else if (dirty()) return fail(SAVE_FIRST);
        if (current === null) return;
        const name = displayName.trim();
        const result = await port.invite({ email: address, shareId: current.id, ...(name === '' ? {} : { displayName: name }) });
        store.merge({ inviteLink: { email: result.invite.email, link: result.link, delivery: inviteEmailText(result.email.status) } });
        await reload();
      });
    },
    async addGuest(guestId) {
      await runner.run(async () => {
        const current = share() ?? await save();
        if (current === null) return;
        await port.addMember(current.id, guestId);
        await reload();
        say('Added to this share.');
      });
    },
    async removeMember(guestId) {
      const current = share();
      if (current === null) return;
      await runner.run(async () => { await port.removeMember(current.id, guestId); await reload(); say('Removed from this share.'); });
    },
    async revokeInvite(inviteId) {
      await runner.run(async () => {
        await port.revokeInvite(inviteId);
        store.merge({ inviteLink: null });
        await reload();
        say('Invite cancelled.');
      });
    },
    async stopSharing() {
      const current = share();
      if (current === null) return;
      await runner.run(async () => {
        await port.revokeShare(current.id);
        store.merge({ selectedId: null });
        await reload();
        select(store.get().shares[0]?.id ?? null);
        say('This share has ended.');
      });
    },
    async loadLinks() {
      if (store.get().linksStatus === 'ready' || store.get().linksStatus === 'loading') return;
      const at = generation;
      store.merge({ linksStatus: 'loading' });
      const ran = await runner.run(async () => {
        await readLinks();
        // The linked-item list is extra: without it a link is still made, of the target alone.
        const linkCandidates = await port.linkCandidates({ target: target() }).catch(() => null);
        if (at === generation) store.merge({ linksStatus: 'ready', linkCandidates });
      });
      if (!ran && at === generation) store.merge({ linksStatus: 'error' });
    },
    patchForm: (change) => store.merge({ form: { ...store.get().form, ...change } }),
    toggleLinkIncluded: (itemId, on) => store.merge({ form: { ...store.get().form, included: toggle(store.get().form.included, itemId, on) } }),
    async createLink() {
      const form = store.get().form;
      if (form.password !== '' && [...form.password].length < 8) return fail(BAD_PASSWORD);
      const viewLimit = parseViewLimit(form.viewLimit);
      if (viewLimit === false) return fail(BAD_VIEW_LIMIT);
      await runner.run(async () => {
        const result = await port.createLink({
          target: target(),
          includedItemIds: [...form.included],
          ...(form.password === '' ? {} : { password: form.password }),
          expiresInDays: form.expiry === 'never' ? null : Number(form.expiry),
          viewLimit,
          stripMetadata: form.stripMetadata,
          hideDownloads: form.hideDownloads,
        });
        store.merge({ created: result.url ?? `${(owner.origin() ?? '').replace(/\/$/, '')}${result.path}`, form: NEW_LINK_FORM });
        await readLinks();
      });
    },
    async revokeLink(linkId) {
      await runner.run(async () => {
        await port.revokeLink(linkId);
        store.merge({ created: null });
        await readLinks();
        say('Link revoked. It stops working at once.');
      });
    },
    confirmPassword: runner.confirmPassword,
    cancelPassword: runner.cancelPassword,
  };
}
