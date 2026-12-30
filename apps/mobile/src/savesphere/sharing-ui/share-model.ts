import type { SaveSphereGuest, SaveSphereGuestInvite, SaveSpherePublicLink, SaveSphereShare, SaveSphereShareCandidatesResponse, SaveSphereSharePreset, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import { SHARE_CAPABILITIES, type ShareCapability } from '@dude-devtools/savesphere/sharing/capabilities';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';

/** The pure view model of the Android Share and Sharing screens (32-SS6, Milestone 1083), the twin of the web app's `share-model.ts`. */

export type GuestAiPolicy = SaveSphereShare['aiPolicy'];
export type ShareKind = 'item' | 'notebook' | 'view' | 'saved-search';

export const SHARE_ROUTE = '/savesphere/share';
export const SHARING_ROUTE = '/savesphere/sharing';
export const SHARING_ENTRY = { route: SHARING_ROUTE, testID: 'sharing-entry', title: 'Sharing', hint: 'Who you share with, public links, and pause' } as const;

export const shareRoute = (kind: ShareKind, id: string): string => `${SHARE_ROUTE}?kind=${kind}&id=${encodeURIComponent(id)}`;

const ROUTE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const one = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

/** The Sharing screen, offering "Treat as mine" for one item: where an item goes when that needs the password (the screen asks only after a press). */
export const treatAsMineRoute = (itemId: string): string => `${SHARING_ROUTE}?treat=${encodeURIComponent(itemId)}`;

export function treatParam(value: unknown): string | null {
  const id = one(value);
  return typeof id === 'string' && ROUTE_ID.test(id) ? id : null;
}

/** The share screen's parameters, or null for anything else. */
export function shareParams(kind: unknown, id: unknown): { readonly kind: ShareKind; readonly id: string } | null {
  const k = one(kind);
  const i = one(id);
  if (k !== 'item' && k !== 'notebook' && k !== 'view' && k !== 'saved-search') return null;
  return typeof i === 'string' && ROUTE_ID.test(i) ? { kind: k, id: i } : null;
}

export interface ShareOption { readonly label: string; readonly target: SaveSphereShareTarget }

/** A notebook or view can be shared whole or as its task list. */
export function shareOptions(kind: ShareKind, id: string): readonly ShareOption[] {
  if (kind === 'item') return [{ label: 'Item', target: { kind, id } }];
  if (kind === 'saved-search') return [{ label: 'Saved search', target: { kind, id } }];
  return [{ label: kind === 'view' ? 'View' : 'Notebook', target: { kind, id } }, { label: 'Task list', target: { kind: 'task-list', source: kind, id } }];
}

/** Whether "Share" is offered on an item: never for a journal entry, a flashcard or a trashed item (vault items are not on the replica). */
export const canShareItem = (item: { readonly type: string; readonly trashedAt: string | null }): boolean => item.trashedAt === null && isShareableItemType(item.type);

export const sameTarget = (a: SaveSphereShareTarget, b: SaveSphereShareTarget): boolean =>
  a.kind === b.kind && a.id === b.id && (a.kind !== 'task-list' || (b.kind === 'task-list' && a.source === b.source));

export const isQueryTarget = (target: SaveSphereShareTarget): boolean =>
  target.kind === 'view' || target.kind === 'saved-search' || (target.kind === 'task-list' && target.source === 'view');

export const CAPABILITY_LABELS: Readonly<Record<ShareCapability, string>> = {
  comment: 'Comment',
  edit: 'Edit content',
  add: 'Add items and attachments',
  tasks: 'Work tasks',
  move: 'Move within the share',
  trash: 'Trash and restore',
  organize: 'Tags and properties',
  history: 'Version history',
  download: 'Download and export',
  search: 'Search',
  aiText: 'AI text and OCR',
};

export const AI_POLICY_OPTIONS: readonly { readonly value: GuestAiPolicy; readonly label: string }[] = [
  { value: 'full', label: 'Use guest writing fully (search, Ask, organizing, summaries)' },
  { value: 'read', label: 'Read only: search and Ask may cite guest writing, nothing else uses it' },
  { value: 'excluded', label: 'Keep guest writing away from AI' },
];

export const HISTORY_NOTE = 'Version history, if you allow it, includes text you deleted before sharing.';
export const DOWNLOAD_NOTE = 'Original files an invited guest views or downloads keep their photo location and other metadata.';
export const INCLUDES_NOTE = 'Anything linked that you do not tick shows as “Private item”, with no title or preview. Links added later do the same until included.';
export const PUBLIC_LINK_NOTE = 'Anyone who has a link can read without signing in. History, comments, tags and search are never shown. Content is live: later edits show too.';
export const QUERY_NOTE = 'New matches are shared automatically. Journal entries, flashcards, vault items and the trash are never shared.';
export const CLOUDFLARE_NOTE = 'This Hub is reached through a public address. If that is a Cloudflare Tunnel, Cloudflare can read the traffic.';
export const LINK_ONCE_NOTE = 'A link’s address is shown only when it is made. If you lost it, revoke that link and make another.';

export const VIA_LABELS: Readonly<Record<SaveSphereShareCandidatesResponse['items'][number]['via'][number], string>> = { wikilink: 'linked in text', card: 'canvas card', relation: 'relation', link: 'link' };
export type Candidate = SaveSphereShareCandidatesResponse['items'][number];

export const inCapabilityOrder = (set: ReadonlySet<ShareCapability>): ShareCapability[] => SHARE_CAPABILITIES.filter((c) => set.has(c));
export function toggle<T>(list: readonly T[], value: T, on: boolean): T[] {
  const rest = list.filter((entry) => entry !== value);
  return on ? [...rest, value] : rest;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v) => b.includes(v));

/** The preset whose capabilities are exactly these, else '' ("Custom"). */
export const matchingPreset = (presets: readonly SaveSphereSharePreset[], capabilities: readonly ShareCapability[]): string =>
  presets.find((p) => sameSet(p.capabilities, capabilities))?.id ?? '';

/** `keep` is the stored date of an existing share; `date` is the end of a chosen local day. */
export type ExpiryChoice = 'never' | 'keep' | '1' | '7' | '30' | '90' | 'date';

export const SHARE_EXPIRY_CHOICES: readonly { readonly value: ExpiryChoice; readonly label: string }[] = [
  { value: 'never', label: 'Never' }, { value: '1', label: 'In 1 day' }, { value: '7', label: 'In 7 days' }, { value: '30', label: 'In 30 days' }, { value: '90', label: 'In 90 days' }, { value: 'date', label: 'On a date' },
];

export const LINK_EXPIRY_CHOICES: readonly { readonly value: string; readonly label: string }[] = [
  { value: '1', label: 'In 1 day' }, { value: '7', label: 'In 7 days' }, { value: '30', label: 'In 30 days' }, { value: '90', label: 'In 90 days' }, { value: '365', label: 'In 1 year' }, { value: 'never', label: 'Never' },
];

/** The instant to send: undefined to leave the stored one, null for never, false when the chosen date is missing or past. */
export function shareExpiry(choice: ExpiryChoice, date: string, now: number): string | null | undefined | false {
  if (choice === 'keep') return undefined;
  if (choice === 'never') return null;
  if (choice !== 'date') return new Date(now + Number(choice) * 86_400_000).toISOString();
  const end = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T23:59:59`).getTime() : NaN;
  return end > now ? new Date(end).toISOString() : false;
}

export interface ShareDraft {
  readonly capabilities: readonly ShareCapability[];
  readonly aiPolicy: GuestAiPolicy;
  readonly expiry: ExpiryChoice;
  readonly date: string;
  readonly included: readonly string[];
}

export const draftOf = (share: SaveSphereShare): ShareDraft => ({
  capabilities: share.capabilities,
  aiPolicy: share.aiPolicy,
  expiry: share.expiresAt === null ? 'never' : 'keep',
  date: '',
  included: share.includedItemIds,
});

export const isDirty = (share: SaveSphereShare, draft: ShareDraft): boolean =>
  !sameSet(share.capabilities, draft.capabilities) || share.aiPolicy !== draft.aiPolicy || !sameSet(share.includedItemIds, draft.included)
  || (share.expiresAt === null ? draft.expiry !== 'never' : draft.expiry !== 'keep');

export interface LinkForm {
  readonly password: string;
  /** Days, or 'never'. */
  readonly expiry: string;
  readonly viewLimit: string;
  readonly stripMetadata: boolean;
  readonly hideDownloads: boolean;
  readonly included: readonly string[];
}

export const NEW_LINK_FORM: LinkForm = { password: '', expiry: '30', viewLimit: '', stripMetadata: true, hideDownloads: false, included: [] };
export const BAD_DATE = 'Choose an expiry date in the future (YYYY-MM-DD).';
export const BAD_PASSWORD = 'A link password is at least 8 characters, or leave it empty.';
export const BAD_VIEW_LIMIT = 'The view limit is a whole number from 1, or leave it empty.';
export const BAD_EMAIL = 'Type the guest’s email address.';
export const SAVE_FIRST = 'Save your changes to this share before inviting.';

/** The view limit to send (null is none), or false when it is not one. */
export function parseViewLimit(text: string): number | null | false {
  if (text.trim() === '') return null;
  const limit = Number(text);
  return Number.isInteger(limit) && limit >= 1 && limit <= 1_000_000 ? limit : false;
}

export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+$/.test(value) && value.length <= 254;

export const membersOf = (share: SaveSphereShare, guests: readonly SaveSphereGuest[]): SaveSphereGuest[] => guests.filter((g) => share.memberGuestIds.includes(g.guestId));
export const pendingInvitesOf = (share: SaveSphereShare, invites: readonly SaveSphereGuestInvite[]): SaveSphereGuestInvite[] => invites.filter((i) => i.shareId === share.id && i.state === 'live');
/** Guests who have signed in before and are not in this share: they can be added without a new invite. */
export const addableGuests = (share: SaveSphereShare | null, guests: readonly SaveSphereGuest[]): SaveSphereGuest[] =>
  guests.filter((g) => g.state === 'bound' && !(share?.memberGuestIds.includes(g.guestId) ?? false));

export const guestName = (guest: Pick<SaveSphereGuest, 'displayName' | 'email'>): string => guest.displayName || guest.email;
export const dateText = (instant: string | null): string => (instant === null ? 'never' : new Date(instant).toLocaleDateString());
export const expiryText = (expiresAt: string | null): string => (expiresAt === null ? 'Never expires' : `Expires ${new Date(expiresAt).toLocaleDateString()}`);
export const viewsText = (link: Pick<SaveSpherePublicLink, 'viewCount' | 'viewLimit'>): string =>
  link.viewLimit === null ? `${link.viewCount} ${link.viewCount === 1 ? 'view' : 'views'}` : `${link.viewCount} of ${link.viewLimit} views`;
export const linkStateText = (state: SaveSpherePublicLink['state']): string => (state === 'live' ? 'Live' : state === 'expired' ? 'Expired' : state === 'exhausted' ? 'View limit reached' : 'Ended');
export const previewText = (count: number, more: boolean): string => `${count.toLocaleString('en-US')}${more ? ' or more' : ''} ${count === 1 && !more ? 'item matches' : 'items match'} now`;

/** What happened to the invite email, in words. The link can be shared in every case. */
export function inviteEmailText(status: 'sent' | 'not-configured' | 'rate-limited' | 'failed'): string {
  switch (status) {
    case 'sent': return 'The invite was emailed. You can also share the link.';
    case 'not-configured': return 'No email was sent. Share the link yourself.';
    case 'rate-limited': return 'No email was sent: too many invite emails recently. Share the link yourself.';
    case 'failed': return 'The email could not be sent. Share the link yourself.';
  }
}

const ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  join: 'accepted your invite', comment: 'commented', edit: 'edited', create: 'created', task: 'changed the task', 'task-complete': 'completed the task', rename: 'renamed',
  tag: 'changed tags', property: 'changed properties', 'annotation-layer': 'started annotating', upload: 'added a file', move: 'moved', remove: 'removed from a notebook',
  trash: 'moved to the trash', restore: 'restored',
};
export const activityText = (actions: readonly string[]): string => actions.map((action) => ACTIVITY_LABELS[action] ?? action).join(', ');

const KIND_LABELS: Readonly<Record<SaveSphereShareTarget['kind'], string>> = { item: 'Item', notebook: 'Notebook', 'saved-search': 'Saved search', view: 'View', 'task-list': 'Task list' };
export const targetKindLabel = (target: SaveSphereShareTarget): string => KIND_LABELS[target.kind];
export const GONE = 'Something that no longer exists';

export function targetName(targets: readonly { readonly target: SaveSphereShareTarget; readonly name: string }[], target: SaveSphereShareTarget): string {
  const entry = targets.find((t) => sameTarget(t.target, target));
  if (entry === undefined) return GONE;
  return entry.name === '' ? (target.kind === 'item' ? 'Untitled' : GONE) : entry.name;
}
