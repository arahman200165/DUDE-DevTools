import type { SaveSphereVaultDestroyPreview, SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultItemType } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_VAULT_FIELDS, SAVESPHERE_VAULT_FIELD_MAX_BYTES, SAVESPHERE_VAULT_ITEM_MAX_BYTES, SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES } from '@dude-devtools/contracts/hub';
import type { SaveSphereError } from './savesphere.port';

/**
 * The pure model of the vault screens (32-SS2, Milestone 883, chunk B2; PD-156, PD-175, PD-176): field specs and drafts, the countdown and clipboard wording, the
 * one-time recovery key panel reducer, the destroy flow reducer (the Destructive-Action Contract's confirmation boundary) and the clipboard guard. Nothing here
 * touches the DOM, a port or storage. A sentence built here never contains a title, a field value or a key.
 */

// ---- Types and fields --------------------------------------------------------------------------------------------------------------------------------

export const VAULT_TYPE_LABELS: Readonly<Record<SaveSphereVaultItemType, string>> = {
  'secure-note': 'Secure note',
  credential: 'Credential',
  'id-record': 'ID record',
};
export const VAULT_TYPES: readonly SaveSphereVaultItemType[] = ['secure-note', 'credential', 'id-record'];

export type VaultInput = 'text' | 'secret' | 'textarea' | 'date' | 'url';

export interface VaultFieldSpec {
  readonly name: string;
  readonly label: string;
  readonly input: VaultInput;
  /** A copy-to-clipboard button goes with it (it asks the Hub for the value; the value is never read from the list). */
  readonly copy: boolean;
  /** Hidden in the read view until revealed (and for 30 seconds only). */
  readonly secret: boolean;
}

const field = (name: string, label: string, input: VaultInput, copy = false, secret = false): VaultFieldSpec => ({ name, label, input, copy, secret });

/** The closed field sets of the contract (`SAVESPHERE_VAULT_FIELDS`), with how each is edited and shown. A spec pins the names equal. */
export const VAULT_FIELD_SPECS: Readonly<Record<SaveSphereVaultItemType, readonly VaultFieldSpec[]>> = {
  'secure-note': [field('body', 'Note (Markdown or plain text)', 'textarea', true, true)],
  credential: [
    field('username', 'Username', 'text', true),
    field('password', 'Password', 'secret', true, true),
    field('url', 'Website address', 'url', true),
    field('notes', 'Notes', 'textarea'),
  ],
  'id-record': [
    field('kind', 'Kind of record (passport, licence, ...)', 'text'),
    field('number', 'Number', 'secret', true, true),
    field('holder', 'Holder', 'text'),
    field('issuer', 'Issued by', 'text'),
    field('expires', 'Expires', 'date'),
    field('notes', 'Notes', 'textarea'),
  ],
};

export const VAULT_TITLE_MAX_CHARS = 200;

export interface VaultDraft {
  readonly title: string;
  readonly fields: Readonly<Record<string, string>>;
}

export const emptyDraft = (type: SaveSphereVaultItemType): VaultDraft => ({ title: '', fields: Object.fromEntries(VAULT_FIELD_SPECS[type].map((spec) => [spec.name, ''])) });

export const draftOf = (item: Pick<SaveSphereVaultItem, 'type' | 'title' | 'fields'>): VaultDraft => ({
  title: item.title,
  fields: Object.fromEntries(VAULT_FIELD_SPECS[item.type].map((spec) => [spec.name, item.fields[spec.name] ?? ''])),
});

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** The sentence for a draft the Hub would refuse (the Hub's own limits), or null when it can be saved. */
export function validateDraft(type: SaveSphereVaultItemType, draft: VaultDraft): string | null {
  const title = draft.title.trim();
  if (title === '') return 'Give the item a title.';
  if ([...title].length > VAULT_TITLE_MAX_CHARS) return `The title is limited to ${VAULT_TITLE_MAX_CHARS} characters.`;
  let total = 0;
  for (const spec of VAULT_FIELD_SPECS[type]) {
    const size = byteLength(draft.fields[spec.name] ?? '');
    const note = type === 'secure-note' && spec.name === 'body';
    if (size > (note ? SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES : SAVESPHERE_VAULT_FIELD_MAX_BYTES)) return `${spec.label} is too large (${note ? '1 MiB' : '64 KiB'} at most).`;
    total += size;
  }
  return total > SAVESPHERE_VAULT_ITEM_MAX_BYTES ? 'This item is too large.' : null;
}

/** The request fields of a draft: every field of the type (an emptied one is sent empty, so it is cleared on an update) and no other name. */
export const draftFields = (type: SaveSphereVaultItemType, draft: VaultDraft): Record<string, string> =>
  Object.fromEntries(VAULT_FIELD_SPECS[type].map((spec) => [spec.name, draft.fields[spec.name] ?? '']));

export const draftsEqual = (type: SaveSphereVaultItemType, a: VaultDraft, b: VaultDraft): boolean =>
  a.title === b.title && VAULT_FIELD_SPECS[type].every((spec) => (a.fields[spec.name] ?? '') === (b.fields[spec.name] ?? ''));

/** The names of the contract's field sets, used by a spec to pin `VAULT_FIELD_SPECS` to them. */
export const contractFieldNames = (type: SaveSphereVaultItemType): readonly string[] => SAVESPHERE_VAULT_FIELDS[type];

export const itemRowText = (item: Pick<SaveSphereVaultItemSummary, 'type' | 'title'>): string => (item.title.trim() === '' ? 'Untitled' : item.title);

// ---- Idle countdown --------------------------------------------------------------------------------------------------------------------------------

/** "4:32" for the remaining time, never negative. */
export function formatCountdown(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The visible idle note ("Locks itself in 4:32 if nothing happens"). It is not a live region: only the lock itself is announced. */
export const idleNote = (remainingMs: number): string =>
  remainingMs <= 0 ? 'Locking now.' : `The vault locks itself in ${formatCountdown(remainingMs)} if nothing happens.`;

/** How often an unlocked page asks the Hub whether the vault is still unlocked (the idle lock runs on the Hub). */
export const VAULT_STATUS_POLL_MS = 15_000;
export const VAULT_TICK_MS = 1_000;

export const VAULT_NOTICES = {
  lockedIdle: 'The vault locked itself and everything it showed was cleared from this page.',
  lockedNow: 'The vault is locked. Everything it showed was cleared from this page.',
  lockFailed: 'The Hub could not be reached to lock the vault. This page cleared everything it held; the Hub locks itself after its idle time.',
  unlocked: 'The vault is unlocked.',
  recoveryKeyLost: 'The recovery key was cleared from this page. If you did not save it, unlock the vault and use Rotate to make a new one.',
} as const;

// ---- Clipboard guard -------------------------------------------------------------------------------------------------------------------------------

export const VAULT_CLIPBOARD_CLEAR_MS = 30_000;
export const VAULT_REVEAL_MS = 30_000;

export interface ClipboardGuardDeps {
  write(text: string): Promise<void>;
  /** May reject (permission) or be unavailable. */
  read?(): Promise<string>;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Called with the polite live-region sentence of each outcome (never containing the value). */
  announce(message: string): void;
  clearAfterMs?: number;
}

/**
 * Puts one secret on the clipboard on the owner's click and takes it off again after 30 seconds, best effort: the clipboard is cleared only if it still holds
 * the value (a different value the owner copied meanwhile is left alone); when the browser will not let the page read it, it is cleared anyway, because a secret
 * left on the clipboard is the worse outcome. A second copy restarts the timer for the new value. `flush` is the same check run now (lock, leaving the page).
 */
export function createClipboardGuard(deps: ClipboardGuardDeps): { copy(value: string, label: string): Promise<boolean>; flush(): Promise<void>; pending(): boolean } {
  const ms = deps.clearAfterMs ?? VAULT_CLIPBOARD_CLEAR_MS;
  let held: string | null = null;
  let timer: unknown;

  async function clearIfHeld(): Promise<void> {
    const value = held;
    held = null;
    if (timer !== undefined) deps.clearTimer(timer);
    timer = undefined;
    if (value === null) return;
    try {
      if (deps.read !== undefined) {
        let current: string | null = null;
        try {
          current = await deps.read();
        } catch {
          current = null;
        }
        if (current !== null && current !== value) {
          deps.announce('The clipboard now holds something else, so it was left alone.');
          return;
        }
      }
      await deps.write('');
      deps.announce('The clipboard was cleared.');
    } catch {
      deps.announce('The clipboard could not be cleared. Copy something else to replace it.');
    }
  }

  return {
    async copy(value, label) {
      try {
        await deps.write(value);
      } catch {
        deps.announce(`${label} could not be copied: this browser did not allow clipboard access.`);
        return false;
      }
      if (timer !== undefined) deps.clearTimer(timer);
      held = value;
      timer = deps.setTimer(() => void clearIfHeld(), ms);
      deps.announce(`${label} copied. The clipboard clears in ${Math.round(ms / 1000)} seconds.`);
      return true;
    },
    flush: clearIfHeld,
    pending: () => held !== null,
  };
}

// ---- The one-time recovery key panel ------------------------------------------------------------------------------------------------------------------

export type RecoveryOrigin = 'create' | 'rotate';

/** The panel holds the key from the moment the Hub answered until the owner dismisses it; `key` is null whenever the panel is closed. */
export interface RecoveryPanel {
  readonly phase: 'closed' | 'shown';
  readonly origin: RecoveryOrigin | null;
  readonly key: string | null;
  readonly acknowledged: boolean;
  readonly copied: boolean;
}

export const RECOVERY_CLOSED: RecoveryPanel = { phase: 'closed', origin: null, key: null, acknowledged: false, copied: false };

export type RecoveryEvent =
  | { readonly kind: 'show'; readonly key: string; readonly origin: RecoveryOrigin }
  | { readonly kind: 'acknowledge'; readonly acknowledged: boolean }
  | { readonly kind: 'copied' }
  | { readonly kind: 'dismiss' }
  /** Lock, sign-out, leaving the page or the window going away: the key goes whether or not it was saved. */
  | { readonly kind: 'force-clear' };

/** The panel cannot be dismissed before the owner states the key is saved; the key is never part of a closed state. */
export function reduceRecovery(state: RecoveryPanel, event: RecoveryEvent): RecoveryPanel {
  switch (event.kind) {
    case 'show':
      return { phase: 'shown', origin: event.origin, key: event.key, acknowledged: false, copied: false };
    case 'acknowledge':
      return state.phase === 'shown' ? { ...state, acknowledged: event.acknowledged } : state;
    case 'copied':
      return state.phase === 'shown' ? { ...state, copied: true } : state;
    case 'dismiss':
      return state.phase === 'shown' && state.acknowledged ? RECOVERY_CLOSED : state;
    case 'force-clear':
      return RECOVERY_CLOSED;
  }
}

export const canDismissRecovery = (state: RecoveryPanel): boolean => state.phase === 'shown' && state.acknowledged;

export const RECOVERY_SENTENCES = {
  title: { create: 'Write down your vault recovery key', rotate: 'Write down your new vault recovery key' },
  once: 'This key is shown once. DUDE-DevTools and the Hub keep no copy, and it cannot be shown again.',
  why: 'If the Hub is restored onto another machine, or its machine key is lost, this key is the only way to open the vault. Without it the contents are gone.',
  where: 'Print it or write it on paper and keep it somewhere safe and separate from this computer. Do not store it in a note, an email or a cloud drive.',
  rotateOld: 'The previous recovery key no longer works.',
  acknowledge: 'I have saved the recovery key',
  privacy: 'The key is held in memory only and is removed from this page when you continue, lock the vault or leave.',
} as const;

// ---- Rotate ------------------------------------------------------------------------------------------------------------------------------------------

export const ROTATE_SENTENCES = {
  explain: 'Rotating makes a new vault key, re-encrypts every item and revision, and gives you a new recovery key. The old recovery key stops working.',
  confirm: 'Rotate the vault key',
} as const;

// ---- Destroy (the Destructive-Action Contract) --------------------------------------------------------------------------------------------------------

/** The Hub's destroy confirmation lives 60 seconds, counted from when the preview ARRIVED on this page so a skewed clock cannot make it look valid. */
export const DESTROY_TOKEN_TTL_MS = 60_000;
export const DESTROY_PHRASE = 'destroy vault';

export type DestroyPhase = 'closed' | 'previewing' | 'ready' | 'applying' | 'done' | 'failed';

export interface DestroyFlow {
  readonly phase: DestroyPhase;
  /** The single-use token of the preview. It is set only in `ready` and is gone (null) once the apply has begun, so it can be sent once. */
  readonly token: string | null;
  readonly counts: { readonly items: number; readonly trashed: number; readonly revisions: number; readonly files: number } | null;
  readonly previewedAt: number;
  readonly phrase: string;
  readonly result: { readonly items: number; readonly revisions: number } | null;
  readonly error: SaveSphereError | null;
}

export const DESTROY_CLOSED: DestroyFlow = { phase: 'closed', token: null, counts: null, previewedAt: 0, phrase: '', result: null, error: null };

export type DestroyEvent =
  | { readonly kind: 'open' }
  | { readonly kind: 'previewed'; readonly preview: Pick<SaveSphereVaultDestroyPreview, 'confirmToken' | 'items' | 'trashed' | 'revisions' | 'files'>; readonly now: number }
  | { readonly kind: 'preview-failed'; readonly error: SaveSphereError }
  | { readonly kind: 'phrase'; readonly text: string }
  | { readonly kind: 'applied'; readonly result: { readonly items: number; readonly revisions: number } }
  | { readonly kind: 'apply-failed'; readonly error: SaveSphereError }
  | { readonly kind: 'close' };

export function reduceDestroy(state: DestroyFlow, event: DestroyEvent): DestroyFlow {
  switch (event.kind) {
    case 'open':
      return state.phase === 'applying' ? state : { ...DESTROY_CLOSED, phase: 'previewing' };
    case 'previewed':
      return state.phase === 'previewing'
        ? { ...DESTROY_CLOSED, phase: 'ready', token: event.preview.confirmToken, counts: { items: event.preview.items, trashed: event.preview.trashed, revisions: event.preview.revisions, files: event.preview.files }, previewedAt: event.now }
        : state;
    case 'preview-failed':
      return state.phase === 'previewing' ? { ...DESTROY_CLOSED, phase: 'failed', error: event.error } : state;
    case 'phrase':
      return state.phase === 'ready' ? { ...state, phrase: event.text } : state;
    case 'applied':
      return state.phase === 'applying' ? { ...DESTROY_CLOSED, phase: 'done', result: event.result } : state;
    case 'apply-failed':
      // The single-use token may be spent: a new preview is the only way forward.
      return state.phase === 'applying' ? { ...DESTROY_CLOSED, phase: 'failed', counts: state.counts, error: event.error } : state;
    case 'close':
      return state.phase === 'applying' ? state : DESTROY_CLOSED;
  }
}

export const destroyPhraseMatches = (phrase: string): boolean => phrase.trim() === DESTROY_PHRASE;
export const destroyPreviewIsFresh = (previewedAt: number, now: number): boolean => now - previewedAt < DESTROY_TOKEN_TTL_MS;

/** Whether the destroy button may act now: a ready preview, still fresh, with the phrase typed exactly. */
export const canApplyDestroy = (state: DestroyFlow, now: number): boolean =>
  state.phase === 'ready' && state.token !== null && destroyPhraseMatches(state.phrase) && destroyPreviewIsFresh(state.previewedAt, now);

/**
 * The only way to a destroy request: a fresh ready preview with the phrase typed. It returns the token to send ONCE and the state that no longer holds it
 * (`applying`), or null (nothing is sent) when any condition fails.
 */
export function beginDestroyApply(state: DestroyFlow, now: number): { readonly next: DestroyFlow; readonly confirmToken: string } | null {
  if (!canApplyDestroy(state, now) || state.token === null) return null;
  return { confirmToken: state.token, next: { ...state, phase: 'applying', token: null, error: null } };
}

export const DESTROY_SENTENCES = {
  title: 'Destroy the vault',
  permanent: 'Destroying the vault permanently deletes every item, every revision, every file and the vault key from the Hub. It cannot be undone, and without the recovery key no copy can be opened.',
  backups: 'Backups of the Hub keep the encrypted vault until they pass their own retention; they can be opened only with the recovery key.',
  stepUp: 'You may be asked for your owner password again before anything is deleted.',
  expired: 'The preview is older than 60 seconds, so nothing was sent. Preview again.',
} as const;

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

export function destroyCountRows(counts: NonNullable<DestroyFlow['counts']>): readonly { readonly label: string; readonly value: string }[] {
  return [
    { label: 'Items deleted', value: counts.items.toLocaleString('en-US') },
    { label: 'Items in the vault trash deleted', value: counts.trashed.toLocaleString('en-US') },
    { label: 'Stored earlier revisions deleted', value: counts.revisions.toLocaleString('en-US') },
    { label: 'Encrypted files deleted', value: counts.files.toLocaleString('en-US') },
  ];
}

export const describeDestroyResult = (result: { readonly items: number; readonly revisions: number }): string =>
  `The vault was destroyed: ${plural(result.items, 'item', 'items')} and ${plural(result.revisions, 'revision', 'revisions')} were deleted.`;

export const destroyPhraseHint = `Type "${DESTROY_PHRASE}" to enable the button.`;
