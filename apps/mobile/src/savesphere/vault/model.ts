import { SAVESPHERE_VAULT_FIELD_MAX_BYTES, SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES, type SaveSphereVaultItem, type SaveSphereVaultItemSummary, type SaveSphereVaultItemType, type SaveSphereVaultState } from '@dude-devtools/contracts/hub';
import { utf8ByteLength } from '../../kit/text-bytes';

/**
 * The Android vault's shared vocabulary (32-SS2, Milestone 884, PD-175 to PD-177). Everything here is pure. The vault is ONLINE-ONLY on the phone: nothing in
 * `src/savesphere/vault/` writes to SQLite, a file, AsyncStorage, SecureStore or a log, and nothing here imports the replica.
 */

/** How long a revealed secret stays visible before it is hidden again. */
export const REVEAL_MS = 30_000;
/** How long the system file picker may be up before the vault locks on return (leaving the app otherwise locks at once). */
export const PICKER_LOCK_AFTER_MS = 2 * 60_000;
/** How long a copied value may stay on the clipboard before a best-effort clear. */
export const CLIPBOARD_CLEAR_MS = 30_000;
/** The vault locks itself this long before its token expires, so a call never fails half way through an edit. */
export const EXPIRY_MARGIN_MS = 10_000;
/** The Hub never mints a token for longer than this (`SAVESPHERE_VAULT_TOKEN_TTL_SECONDS.max`); a longer `expiresAt` is clamped to it. */
export const MAX_TOKEN_LIFE_MS = 15 * 60_000;
/** The shortest life accepted from a mint answer that carries an unusable `expiresAt`. */
export const FALLBACK_TOKEN_LIFE_MS = 60_000;

export const VAULT_TYPES: readonly SaveSphereVaultItemType[] = ['credential', 'secure-note', 'id-record'];
export const VAULT_TYPE_LABEL: Readonly<Record<SaveSphereVaultItemType, string>> = { credential: 'Credential', 'secure-note': 'Secure note', 'id-record': 'ID record' };

export interface VaultFieldSpec {
  readonly name: string;
  readonly label: string;
  /** Masked until the owner reveals it; the plaintext of a hidden secret never leaves the controller. */
  readonly secret: boolean;
  readonly multiline: boolean;
}

const spec = (name: string, label: string, secret = false, multiline = false): VaultFieldSpec => ({ name, label, secret, multiline });
/** The closed field sets of `@dude-devtools/contracts/hub` `SAVESPHERE_VAULT_FIELDS`, with labels and the masked ones (a password, an ID number). */
export const VAULT_FIELD_SPECS: Readonly<Record<SaveSphereVaultItemType, readonly VaultFieldSpec[]>> = {
  'secure-note': [spec('body', 'Note', false, true)],
  credential: [spec('username', 'Username'), spec('password', 'Password', true), spec('url', 'Website'), spec('notes', 'Notes', false, true)],
  'id-record': [spec('kind', 'Kind of ID'), spec('number', 'Number', true), spec('holder', 'Holder'), spec('issuer', 'Issuer'), spec('expires', 'Expires'), spec('notes', 'Notes', false, true)],
};

export type VaultState = 'unavailable' | 'locked' | 'password-prompt' | 'unlocking' | 'unlocked';
export type UnavailableReason = 'not-connected' | 'not-enrolled' | 'offline' | 'no-vault' | 'recovery-required' | 'hub-unavailable';
export type LockReason = 'user' | 'background' | 'expired' | 'hub-locked' | 'disconnected' | 'unavailable';

export const unavailableText = (reason: UnavailableReason): string => {
  switch (reason) {
    case 'not-connected': return 'The vault needs your Hub. Connect this phone to your Hub first (Settings, Environment & Hub).';
    case 'not-enrolled': return 'The vault is reached through SaveSphere. Turn SaveSphere on for this phone first (Settings, SaveSphere on this device).';
    case 'offline': return 'Your Hub cannot be reached right now. The vault works only while the Hub is reachable; nothing is stored on this phone.';
    case 'no-vault': return 'There is no vault on your Hub yet. Create it from DUDE-DevTools on your desktop or in the browser; a phone cannot create one.';
    case 'recovery-required': return 'The vault needs its recovery key on the Hub. Open it from DUDE-DevTools on your desktop first.';
    case 'hub-unavailable': return 'This Hub does not offer the vault to phones.';
  }
};

/** What the lock leaves on screen (a calm sentence, never a title or a value). `user` says nothing extra. */
export const lockNotice = (reason: LockReason): string | null => {
  switch (reason) {
    case 'user': return null;
    case 'background': return 'The vault locked because DUDE-DevTools went to the background.';
    case 'expired': return 'The vault locked because its short session ended. Unlock it again to continue.';
    case 'hub-locked': return 'The vault was locked on your Hub. Unlock it again to continue.';
    case 'disconnected': return 'The vault locked because this phone is no longer connected to its Hub.';
    case 'unavailable': return null;
  }
};

export interface VaultSummaryView {
  readonly id: string;
  readonly type: SaveSphereVaultItemType;
  readonly typeLabel: string;
  readonly title: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly trashed: boolean;
  readonly accessibilityLabel: string;
}

export const toSummaryView = (item: SaveSphereVaultItemSummary): VaultSummaryView => ({
  id: item.id, type: item.type, typeLabel: VAULT_TYPE_LABEL[item.type], title: item.title, revision: item.revision, updatedAt: item.updatedAt, trashed: item.trashedAt !== null,
  accessibilityLabel: `${VAULT_TYPE_LABEL[item.type]}, ${item.title}${item.trashedAt === null ? '' : ', in trash'}`,
});

export interface VaultFieldView extends VaultFieldSpec {
  /** The plaintext, or null while a secret is hidden. Never set for a hidden secret. */
  readonly value: string | null;
  readonly empty: boolean;
  readonly revealed: boolean;
  /** Epoch milliseconds at which a revealed secret hides again. */
  readonly hidesAt: number | null;
}

export interface VaultItemView {
  readonly id: string;
  readonly type: SaveSphereVaultItemType;
  readonly typeLabel: string;
  readonly title: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly trashed: boolean;
  /** Set when this is an earlier stored state of the item, read-only. */
  readonly viewingRevision: number | null;
  readonly fields: readonly VaultFieldView[];
}

export interface VaultFileRow { readonly id: string; readonly name: string; readonly size: number; readonly sizeLabel: string }
export interface VaultFilesView {
  /** The item these rows belong to; null until a list was asked for. */
  readonly itemId: string | null;
  /** Null while the list is loading or could not be read. */
  readonly rows: readonly VaultFileRow[] | null;
  readonly busy: boolean;
  readonly progress: { readonly kind: 'upload' | 'download'; readonly name: string; readonly done: number; readonly total: number } | null;
  /** Step one of a delete: what would go. Nothing is deleted until it is confirmed. */
  readonly pendingDelete: { readonly fileId: string; readonly name: string; readonly sizeLabel: string } | null;
  readonly problem: string | null;
  readonly message: string | null;
}
export const NO_VAULT_FILES: VaultFilesView = { itemId: null, rows: null, busy: false, progress: null, pendingDelete: null, problem: null, message: null };

export const fileSizeLabel = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

/** The sentence for a field longer than the Hub takes (a secure note's body 1 MiB, anything else 64 KiB, in UTF-8 bytes), or null. */
export function fieldLimitProblem(type: SaveSphereVaultItemType, fields: Readonly<Record<string, string>>): string | null {
  for (const field of VAULT_FIELD_SPECS[type]) {
    const note = type === 'secure-note' && field.name === 'body';
    if (utf8ByteLength(fields[field.name] ?? '') > (note ? SAVESPHERE_VAULT_NOTE_BODY_MAX_BYTES : SAVESPHERE_VAULT_FIELD_MAX_BYTES)) return `${field.label} is too long: at most ${note ? '1 MiB' : '64 KiB'}.`;
  }
  return null;
}

export interface VaultRevisionRow { readonly revision: number; readonly createdAt: string }

/** A form's state (create or edit). A secret field is empty in an edit: empty means "keep what is stored". */
export interface VaultDraft {
  /** null for a new item. */
  readonly id: string | null;
  readonly type: SaveSphereVaultItemType;
  readonly title: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly basedOnRevision: number | null;
}

export interface VaultView {
  readonly state: VaultState;
  readonly reason: UnavailableReason | null;
  /** The last refusal or status sentence (role alert); null when there is none. */
  readonly notice: string | null;
  /** A short sentence for a polite live region ("Vault unlocked", "Vault locked"). */
  readonly announcement: string;
  /** When the current token ends (epoch ms), null while locked. */
  readonly expiresAt: number | null;
  readonly items: readonly VaultSummaryView[];
  readonly listMode: 'live' | 'trash' | 'search';
  readonly item: VaultItemView | null;
  /** The files of the open item (Milestone 1088): names are decrypted values and go with everything else on a lock. */
  readonly files: VaultFilesView;
  /** Increments on every change. */
  readonly version: number;
}

export type VaultFailureKind =
  | 'wrong-password' | 'locked-out' | 'device-rejected' | 'expired' | 'vault-locked' | 'no-vault' | 'recovery-required' | 'hub-unavailable' | 'not-found' | 'invalid'
  | 'not-connected' | 'offline' | 'refused' | 'busy' | 'not-unlocked' | 'step-up' | 'file';

export type VaultOutcome<T = undefined> =
  | { readonly ok: true; readonly value: T; readonly superseded?: boolean; readonly id?: string; readonly message?: string }
  | { readonly ok: false; readonly kind: VaultFailureKind; readonly message: string };

/** The decrypted answer of the Hub, as the controller holds it (memory only). */
export type VaultItemPlain = SaveSphereVaultItem;
export type VaultHubState = SaveSphereVaultState;

/** The text of Settings > SaveSphere > "Android security for the vault": what the phone keeps (nothing) and how long a token lives. Pure, so a spec pins the numbers to the contract. */
export function vaultSecurityNotes(ttl: { readonly default: number; readonly max: number }): readonly string[] {
  const minutes = (seconds: number): string => `${Math.round(seconds / 60)} minutes`;
  return [
    `Unlocking asks for your Hub password again. Your Hub then gives this phone a short-lived vault key that lasts ${minutes(ttl.default)} (never more than ${minutes(ttl.max)}).`,
    'The key is kept in memory only. It is never saved on this phone, never in a backup and never in the SaveSphere copy; the vault itself stays on your Hub.',
    'The vault locks when you tap Lock, when its key runs out, when DUDE-DevTools goes to the background and when this phone disconnects from its Hub. It stays open while Android\'s file picker is up for a vault file (up to 2 minutes). A copied value is cleared from the clipboard after 30 seconds if nothing else replaced it.',
    'The vault cannot be created, rotated or erased from a phone, and permanent purge stays on desktop and web.',
    'Not yet blocked: Android may still show the vault in the recent-apps preview, and a screenshot or screen recording can capture what is on screen.',
  ];
}
