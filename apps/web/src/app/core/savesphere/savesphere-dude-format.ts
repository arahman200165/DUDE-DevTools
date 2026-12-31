import {
  SAVESPHERE_EXPORT_PASSPHRASE_MAX, SAVESPHERE_EXPORT_PASSPHRASE_MIN, SAVESPHERE_IMPORT_REFUSALS, saveSphereExportDownloadPath,
  type SaveSphereExportJob, type SaveSphereExportPreview, type SaveSphereImportJob, type SaveSphereImportMode, type SaveSphereImportPreview,
} from '@dude-devtools/contracts/hub';
import type { StateView } from './savesphere-mail-connections';
import type { CountRow } from './savesphere-import';
import { formatBytes } from './savesphere-view-model';

/**
 * The pure rules of the DUDE-DevTools-format export and import screens (32-SS3, Milestone 913; PD-197, PD-203; the routes are the 32-SS2 ones, Milestones 885 and 886): what a preview says, which choices the Hub
 * allows, whether the vault passphrase is acceptable, and the words of every job and refusal. No signal, no network. Every sentence is fixed text; the export passphrase is not modelled here at all
 * (it lives only in a password input and is read at the confirm click, like the Cloudflare token of the mail setup). The Hub exports the whole library or one
 * notebook (Milestone 1087).
 */

// ---- Export -----------------------------------------------------------------------------------------------------------------------------------------

export interface ExportPreviewView {
  readonly counts: readonly CountRow[];
  readonly size: string;
  readonly originals: string;
  readonly vaultLine: string;
  /** Whether the vault can be included now (it is unlocked and holds items). */
  readonly vaultChoice: 'none' | 'locked' | 'available';
  readonly blocked: string | null;
  readonly expiresAt: string;
}

export const EXPORT_NOTHING_YET = 'Nothing has been written yet. The package is only built when you confirm.';
export const EXPORT_HISTORY_NOTE = 'Version history is not exported. Items in the trash are, with their trash flag.';

export function toExportPreviewView(preview: SaveSphereExportPreview): ExportPreviewView {
  const s = preview.summary;
  const vaultChoice = s.vault.items + s.vault.trashed === 0 ? 'none' : s.vault.unlocked ? 'available' : 'locked';
  return {
    counts: [
      { key: 'items', label: 'Items', value: s.items },
      { key: 'notes', label: 'Notes', value: s.notes },
      { key: 'files', label: 'Files', value: s.files },
      { key: 'trashed', label: 'Of them in the trash', value: s.trashedItems },
      { key: 'collections', label: 'Collections', value: s.collections },
      { key: 'tags', label: 'Tags', value: s.tags },
      { key: 'links', label: 'Links', value: s.links },
      { key: 'attachments', label: 'Attachments', value: s.attachments },
    ],
    size: `About ${formatBytes(s.estimatedBytes)} of notes before compression.`,
    originals: `${s.originals} original file${s.originals === 1 ? '' : 's'}, ${formatBytes(s.originalBytes)}.`,
    vaultLine: vaultChoice === 'none' ? 'The vault is empty, so there is nothing to include.'
      : vaultChoice === 'locked' ? `The vault holds ${s.vault.items} item${s.vault.items === 1 ? '' : 's'} and is locked. Unlock it to include it; it is left out otherwise.`
        : `The vault holds ${s.vault.items} item${s.vault.items === 1 ? '' : 's'}. It can be included, sealed with a passphrase you choose.`,
    vaultChoice,
    blocked: s.running ? 'An export is already running. Wait for it to finish.' : s.retained >= s.retainLimit ? `You keep ${s.retained} packages, the most allowed (${s.retainLimit}). Delete one below first.` : null,
    expiresAt: preview.expiresAt,
  };
}

export interface PassphraseCheck { readonly ok: boolean; readonly message: string }

/** The export passphrase: 12 to 256 characters and confirmed by typing it twice. It is a parameter, never stored. */
export function checkExportPassphrase(passphrase: string, confirmation: string): PassphraseCheck {
  if (passphrase.length < SAVESPHERE_EXPORT_PASSPHRASE_MIN) return { ok: false, message: `Use at least ${SAVESPHERE_EXPORT_PASSPHRASE_MIN} characters.` };
  if (passphrase.length > SAVESPHERE_EXPORT_PASSPHRASE_MAX) return { ok: false, message: `Use at most ${SAVESPHERE_EXPORT_PASSPHRASE_MAX} characters.` };
  if (passphrase !== confirmation) return { ok: false, message: 'The two passphrases are not the same.' };
  return { ok: true, message: '' };
}

export const EXPORT_PASSPHRASE_WARNING = 'There is no way to recover this passphrase. Without it the vault in this package cannot be opened.';

/** A preview token lives 60 seconds on the Hub; the screen counts from its arrival so clock skew cannot matter. */
export const DUDE_PREVIEW_TTL_MS = 60_000;

export const EXPORT_STATUS_WORDS: Readonly<Record<string, StateView>> = {
  running: { label: 'Building', tone: 'wait' },
  complete: { label: 'Ready to download', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
};

export const EXPORT_ERROR_WORDS: Readonly<Record<string, string>> = {
  interrupted: 'The Hub restarted while building. Start the export again.',
  'blob-missing': 'A file the library points at is missing from the Hub, so the package could not be built.',
  'blob-corrupt': 'A stored file failed its check, so the package could not be built.',
  'write-failed': 'The Hub could not write the package (is the disk full?).',
  'vault-locked': 'The vault was locked while building. Unlock it and start again.',
  'vault-unreadable': 'The vault could not be read.',
  failed: 'The export failed.',
};

export interface ExportJobView {
  readonly id: string;
  readonly state: StateView;
  readonly when: string;
  readonly summary: string;
  readonly fileName: string;
  readonly size: string;
  readonly expires: string;
  readonly downloadHref: string | null;
  readonly sha256: string | null;
  readonly error: string | null;
  readonly busy: boolean;
  readonly canDelete: boolean;
  readonly includesVault: boolean;
}

const whenText = (iso: string | null): string => {
  if (iso === null) return 'not finished';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toLocaleString();
};

export function toExportJobView(job: SaveSphereExportJob): ExportJobView {
  const complete = job.status === 'complete';
  return {
    id: job.id,
    state: EXPORT_STATUS_WORDS[job.status] ?? { label: 'Unknown', tone: 'wait' },
    when: whenText(job.finishedAt ?? job.createdAt),
    summary: `${job.items} items, ${job.collections} collections, ${job.tags} tags, ${job.attachments} attachments${job.includesVault ? `, ${job.vaultItems} vault items` : ''}.`,
    fileName: job.fileName ?? '',
    size: complete ? formatBytes(job.bytes) : '',
    expires: complete ? `Kept until ${whenText(job.expiresAt)}.` : '',
    downloadHref: complete ? saveSphereExportDownloadPath(job.id) : null,
    sha256: job.sha256,
    error: job.status === 'failed' ? EXPORT_ERROR_WORDS[job.error ?? 'failed'] ?? EXPORT_ERROR_WORDS['failed'] : null,
    busy: job.status === 'running',
    canDelete: job.status !== 'running',
    includesVault: job.includesVault,
  };
}

export const sortByNewest = <T extends { readonly createdAt: string }>(jobs: readonly T[]): readonly T[] => [...jobs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

export const EXPORT_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  'export-in-progress': 'An export is already running.',
  'export-limit': 'You already keep the most packages allowed. Delete one first.',
  'confirmation-required': 'The review expired or was used. Review the export again.',
  'stale-plan': 'The vault changed since the review. Review the export again.',
  'weak-passphrase': 'That passphrase is too weak. Use a longer one.',
  'passphrase-required': 'Including the vault needs a passphrase.',
  'step-up-required': 'Including the vault needs your password. Nothing was exported.',
  'vault-locked': 'The vault is locked. Unlock it first, or leave it out.',
  network: 'The Hub could not be reached. Nothing was changed.',
  unavailable: 'SaveSphere is not available on this Hub right now.',
};

// ---- Import -----------------------------------------------------------------------------------------------------------------------------------------

export const IMPORT_REFUSAL_REASON_WORDS: Readonly<Record<string, string>> = {
  'not-a-package': 'That file is not a DUDE-DevTools SaveSphere export.',
  'unsupported-version': 'That package was made by a newer version of DUDE-DevTools. Update this Hub first.',
  'manifest-invalid': 'The package\'s manifest is damaged.',
  'manifest-tampered': 'The package failed its integrity check. It was changed after it was made, so it was not read.',
  'unsafe-path': 'The package contains an unsafe path and was refused.',
  'duplicate-path': 'The package contains the same path twice and was refused.',
  'part-damaged': 'A part of the package is damaged, so it cannot be imported.',
  'structure-invalid': 'The package\'s structure is not valid.',
  'state-invalid': 'A note in the package is not valid.',
  'state-too-large': 'A note in the package is larger than a note can be.',
  'limit-exceeded': 'The package is larger than this Hub allows.',
  'library-not-empty': 'This library is not empty. Choose to import as copies instead.',
  'vault-passphrase-required': 'The package holds a vault. Enter its passphrase, or leave the vault out.',
  'vault-passphrase-wrong': 'That passphrase does not open the vault in the package.',
  'vault-part-invalid': 'The vault part of the package is not valid.',
  'vault-unavailable': 'The vault on this Hub is not available (set it up and unlock it first), or leave it out.',
  'vault-full': 'The vault on this Hub cannot hold more items.',
  'blob-corrupt': 'A file in the package failed its check.',
  'write-failed': 'The Hub could not write the imported data.',
  interrupted: 'The Hub restarted while importing. What was written stays; check the library and import again if needed.',
  failed: 'The import failed.',
};

export const importRefusalWords = (reason: string | null | undefined): string => IMPORT_REFUSAL_REASON_WORDS[reason ?? 'failed'] ?? IMPORT_REFUSAL_REASON_WORDS['failed'];

export const IMPORT_STATUS_WORDS: Readonly<Record<string, StateView>> = {
  running: { label: 'Importing', tone: 'wait' },
  complete: { label: 'Imported', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
};

export interface DudeImportPreviewView {
  readonly counts: readonly CountRow[];
  readonly made: string;
  readonly size: string;
  readonly library: string;
  readonly conflicts: string | null;
  readonly modes: readonly { readonly mode: SaveSphereImportMode; readonly label: string; readonly description: string; readonly allowed: boolean }[];
  /** The mode to preselect: into an empty library when allowed, otherwise as copies. `null` when no mode is allowed. */
  readonly defaultMode: SaveSphereImportMode | null;
  readonly vault: 'none' | 'present';
  readonly vaultItems: number;
  readonly running: boolean;
  readonly packageSha256: string;
}

export function toDudeImportPreviewView(preview: SaveSphereImportPreview): DudeImportPreviewView {
  const s = preview.summary;
  const conflicts = s.conflicts.items + s.conflicts.collections + s.conflicts.attachments + s.conflicts.links;
  const modes = [
    { mode: 'into-empty' as const, label: 'Into this empty library', description: 'Keeps the package\'s identifiers. Only possible while this library has no items, collections or tags.', allowed: s.modes.intoEmpty },
    { mode: 'merge-as-copies' as const, label: 'Add as copies', description: 'Gives every imported item a new identifier and leaves what is here untouched.', allowed: s.modes.mergeAsCopies },
  ];
  return {
    counts: [
      { key: 'items', label: 'Items', value: s.items },
      { key: 'notes', label: 'Notes', value: s.notes },
      { key: 'files', label: 'Files', value: s.files },
      { key: 'trashed', label: 'Of them in the trash', value: s.trashedItems },
      { key: 'collections', label: 'Collections', value: s.collections },
      { key: 'tags', label: 'Tags', value: s.tags },
      { key: 'links', label: 'Links', value: s.links },
      { key: 'attachments', label: 'Attachments', value: s.attachments },
    ],
    made: `Made ${whenText(s.createdAt)}.`,
    size: `${formatBytes(s.packageBytes)} package, ${s.originals} original file${s.originals === 1 ? '' : 's'} (${formatBytes(s.originalBytes)}).`,
    library: s.library.empty ? 'This library is empty.' : `This library already holds ${s.library.items} items, ${s.library.collections} collections and ${s.library.tags} tags.`,
    conflicts: conflicts === 0 ? null : `${conflicts} identifiers in the package already exist here. Importing as copies gives them new ones.`,
    modes,
    defaultMode: s.modes.intoEmpty ? 'into-empty' : s.modes.mergeAsCopies ? 'merge-as-copies' : null,
    vault: s.vault.present ? 'present' : 'none',
    vaultItems: s.vault.items,
    running: s.running,
    packageSha256: s.packageSha256,
  };
}

export type DudeImportChoice = { readonly mode: SaveSphereImportMode | null; readonly vault: 'include' | 'skip'; readonly passphrase: string };

/** Whether Start can be offered for this preview and these choices, and why not. The passphrase is an argument for this check only. */
export function checkDudeImportChoice(view: DudeImportPreviewView | null, choice: DudeImportChoice): { readonly ok: boolean; readonly message: string } {
  if (view === null) return { ok: false, message: 'Review the package first.' };
  if (view.running) return { ok: false, message: 'An import is already running. Wait for it to finish.' };
  if (choice.mode === null || !view.modes.find((m) => m.mode === choice.mode)?.allowed) return { ok: false, message: 'Choose how to import.' };
  if (view.vault === 'present' && choice.vault === 'include' && (choice.passphrase.length === 0 || choice.passphrase.length > 1024)) return { ok: false, message: 'Enter the passphrase the package was exported with, or leave the vault out.' };
  return { ok: true, message: '' };
}

export const IMPORT_JOB_REFUSAL_FALLBACK = 'The import could not be started.';

export const IMPORT_START_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  'step-up-required': 'Importing needs your password. Nothing was imported.',
  'confirmation-required': 'The review expired or was used. Review the package again.',
  'stale-plan': 'The package changed since the review. Review it again.',
  'import-in-progress': 'An import is already running. Wait for it to finish.',
  'library-not-empty': 'This library is not empty. Choose to add the package as copies.',
  'passphrase-required': 'The package holds a vault. Enter its passphrase, or leave the vault out.',
  'upload-not-complete': 'The upload did not finish. Choose the package again.',
  conflict: 'An import is already running, or the library changed. Review the package again.',
  network: 'The Hub could not be reached. Nothing was changed.',
  unavailable: 'SaveSphere is not available on this Hub right now.',
};

export interface ImportJobView {
  readonly id: string;
  readonly state: StateView;
  readonly mode: string;
  readonly summary: string;
  readonly error: string | null;
  readonly busy: boolean;
  readonly size: string;
}

export function toImportJobView(job: SaveSphereImportJob): ImportJobView {
  return {
    id: job.id,
    state: IMPORT_STATUS_WORDS[job.status] ?? { label: 'Unknown', tone: 'wait' },
    mode: job.mode === 'into-empty' ? 'Into an empty library' : 'As copies',
    summary: `${job.items} items, ${job.collections} collections, ${job.tags} tags, ${job.attachments} attachments${job.includesVault ? `, ${job.vaultItems} vault items` : ''}.`,
    error: job.status === 'failed' ? importRefusalWords(job.error) : null,
    busy: job.status === 'running',
    size: formatBytes(job.bytes),
  };
}

/** The Hub words a refusal "message (reason)" with one closed reason from `SAVESPHERE_IMPORT_REFUSALS` in parentheses; this reads only that token and never shows the message itself. */
export function refusalReasonOf(message: string): string | null {
  const match = /\(([a-z][a-z-]{1,40})\)\s*$/.exec(message);
  return match !== null && SAVESPHERE_IMPORT_REFUSALS.includes(match[1] as (typeof SAVESPHERE_IMPORT_REFUSALS)[number]) ? match[1] : null;
}

/** The sentence for a failed DUDE-DevTools-format import call: the closed refusal reason when the message carries one, else the code's fixed sentence, else the fallback. Never the Hub's own text. */
export function dudeImportFailureWords(code: string, message: string, fallback = IMPORT_JOB_REFUSAL_FALLBACK): string {
  const reason = refusalReasonOf(message);
  if (reason !== null) return importRefusalWords(reason);
  return IMPORT_START_REFUSAL_WORDS[code] ?? fallback;
}
