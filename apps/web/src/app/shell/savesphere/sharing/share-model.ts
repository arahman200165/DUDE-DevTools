import type { SaveSphereGuest, SaveSphereGuestInvite, SaveSpherePublicLink, SaveSphereShare, SaveSphereShareCandidatesResponse, SaveSphereSharePreset, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import { SHARE_CAPABILITIES, type ShareCapability } from '@dude-devtools/savesphere/sharing/capabilities';

/** The pure view model of the Share dialog (32-SS6, Milestone 1078). */

export interface ShareSubjectOption {
  readonly label: string;
  readonly target: SaveSphereShareTarget;
}

/** What the dialog shares: a name and the ways it can be shared (a notebook or view can also be shared as its task list). */
export interface ShareSubject {
  readonly name: string;
  readonly options: readonly ShareSubjectOption[];
}

export type GuestAiPolicy = SaveSphereShare['aiPolicy'];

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

export const sameTarget = (a: SaveSphereShareTarget, b: SaveSphereShareTarget): boolean =>
  a.kind === b.kind && a.id === b.id && (a.kind !== 'task-list' || (b.kind === 'task-list' && a.source === b.source));

export const inCapabilityOrder = (set: ReadonlySet<ShareCapability>): ShareCapability[] => SHARE_CAPABILITIES.filter((c) => set.has(c));

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v) => b.includes(v));

/** The preset whose capabilities are exactly these, else '' ("Custom"). */
export const matchingPreset = (presets: readonly SaveSphereSharePreset[], capabilities: readonly ShareCapability[]): string =>
  presets.find((p) => sameSet(p.capabilities, capabilities))?.id ?? '';

/** `keep` is the stored date of an existing share; `date` is the end of a chosen local day. */
export type ExpiryChoice = 'never' | 'keep' | '1' | '7' | '30' | '90' | 'date';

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

export const membersOf = (share: SaveSphereShare, guests: readonly SaveSphereGuest[]): SaveSphereGuest[] => guests.filter((g) => share.memberGuestIds.includes(g.guestId));

export const pendingInvitesOf = (share: SaveSphereShare, invites: readonly SaveSphereGuestInvite[]): SaveSphereGuestInvite[] => invites.filter((i) => i.shareId === share.id && i.state === 'live');

/** Guests who have signed in before and are not in this share: they can be added without a new invite. */
export const addableGuests = (share: SaveSphereShare | null, guests: readonly SaveSphereGuest[]): SaveSphereGuest[] =>
  guests.filter((g) => g.state === 'bound' && !(share?.memberGuestIds.includes(g.guestId) ?? false));

export type Candidate = SaveSphereShareCandidatesResponse['items'][number];

export const VIA_LABELS: Readonly<Record<Candidate['via'][number], string>> = { wikilink: 'linked in text', card: 'canvas card', relation: 'relation', link: 'link' };

export function expiryText(expiresAt: string | null): string {
  return expiresAt === null ? 'Never expires' : `Expires ${new Date(expiresAt).toLocaleDateString()}`;
}

export const viewsText = (link: Pick<SaveSpherePublicLink, 'viewCount' | 'viewLimit'>): string =>
  link.viewLimit === null ? `${link.viewCount} ${link.viewCount === 1 ? 'view' : 'views'}` : `${link.viewCount} of ${link.viewLimit} views`;

export const previewText = (count: number, more: boolean): string => `${count.toLocaleString('en-US')}${more ? ' or more' : ''} ${count === 1 && !more ? 'item matches' : 'items match'} now`;

/** What happened to the invite email, in words (Milestone 1079). The link can be copied in every case. */
export function inviteEmailText(status: 'sent' | 'not-configured' | 'rate-limited' | 'failed'): string {
  switch (status) {
    case 'sent': return 'The invite was emailed. You can also copy the link.';
    case 'not-configured': return 'No email was sent. Copy the link and send it yourself.';
    case 'rate-limited': return 'No email was sent: too many invite emails recently. Copy the link and send it yourself.';
    case 'failed': return 'The email could not be sent. Copy the link and send it yourself.';
  }
}

const ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  join: 'accepted your invite', comment: 'commented', edit: 'edited', create: 'created', task: 'changed the task', 'task-complete': 'completed the task', rename: 'renamed',
  tag: 'changed tags', property: 'changed properties', 'annotation-layer': 'started annotating', upload: 'added a file', move: 'moved', remove: 'removed from a notebook',
  trash: 'moved to the trash', restore: 'restored',
};

/** What a guest did in one hour, as one phrase. */
export const activityText = (actions: readonly string[]): string => actions.map((action) => ACTIVITY_LABELS[action] ?? action).join(', ');
