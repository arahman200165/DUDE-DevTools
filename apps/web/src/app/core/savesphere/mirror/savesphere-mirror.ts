import type {
  DesktopMirrorAttentionRow, DesktopMirrorErrorCode, DesktopMirrorGrantPreview, DesktopMirrorGrantStatus, DesktopMirrorPhase, DesktopMirrorScope,
} from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { employerReminderRequired } from '../savesphere-work-device';

/**
 * The pure rules of the Markdown mirror's settings panel on the desktop (32-SS3, Milestone 919 part B; PD-195): the scope built from the checkbox state, what the preview says, the status words of a
 * grant, the fixed sentence for every closed code of the main process and the confirmation guard. No signal, no bridge. Every sentence is fixed text: the folder name, the notebook names and the
 * sample paths are DATA shown in their own elements, never inside a sentence, and nothing a note said is ever involved. The action writes files into a folder the owner picked, so its class is
 * `filesystem-write`: step one, Preview, counts and writes nothing; step two, "Start mirroring" with that preview's single-use token, is the only gesture that creates (or changes) the grant.
 */
export const MIRROR_ACTION = 'savesphere.mirror-grant';
export const MIRROR_CONSEQUENCE_CLASS = ['filesystem-write'] as const;
/** The main process's token lives 60 seconds; the screen counts from the preview's arrival so clock skew cannot matter. */
export const MIRROR_REVIEW_TTL_MS = 60_000;
/** The most notebook ids one grant can name. */
export const MIRROR_NOTEBOOKS_MAX = 500;

/** The promise every mirror screen makes, in one place. */
export const MIRROR_STANDING_SENTENCE =
  'SaveSphere never overwrites your files. When an item is moved to the trash, its file goes to the Windows Recycle Bin. When an item is moved to the vault or purged, the unchanged files SaveSphere wrote for it are permanently deleted. A file you edited is kept, in plain text. Stopping leaves every file where it is.';
/** The one line that says what the incoming side does (Milestone 920). */
export const MIRROR_INCOMING_SENTENCE =
  'Changes you make to these files in another app are brought back into SaveSphere. If a passage was changed on both sides, SaveSphere writes a conflict copy beside the file and changes nothing.';
export const MIRROR_NOTHING_WRITTEN = 'Nothing has been written yet.';
export const MIRROR_CHANGE_NOTE =
  'This folder already has a mirror. Changing its notebooks needs a new preview and a new confirmation; files that were already written stay where they are.';
export const MIRROR_STOP_NOTE = 'Stopping keeps every file in the folder and deletes nothing.';
export const MIRROR_NOTEBOOKS_UNAVAILABLE = 'The notebook list is not available on this device right now, so only all notebooks can be mirrored.';

export const MIRROR_ERROR_WORDS: Readonly<Record<string, string>> = {
  'bad-request': 'That request was not valid.',
  forbidden: 'That folder was not picked with the folder picker. Pick it again.',
  unavailable: 'The Markdown mirror is not available right now.',
  'not-granted': 'That folder is not being mirrored.',
  'folder-unusable': 'That folder cannot be used for the mirror. Choose another folder.',
  overlap: 'That folder overlaps another mirror folder. Choose a folder that does not contain one and is not inside one.',
  empty: 'There is nothing to write: the chosen notebooks have no notes or bookmarks.',
  'confirmation-required': 'The preview expired or was already used. Preview again.',
  'not-found': 'That mirror no longer exists.',
  'too-large': 'The library is too large to review for a mirror in one step. Choose fewer notebooks.',
  'replica-unavailable': 'The copy of SaveSphere on this device is not available. Turn it on in Settings, Sync, SaveSphere first.',
};

/** The fixed sentence of a closed code; an unknown code (or any text from the main process) gets the generic one and is never echoed. */
export const mirrorErrorWords = (code: string): string => MIRROR_ERROR_WORDS[code] ?? 'The Markdown mirror request failed. No files were changed.';

export const MIRROR_LAST_ERROR_WORDS: Readonly<Record<DesktopMirrorErrorCode, string>> = {
  'folder-unavailable': 'The folder cannot be reached (is the drive connected?). Mirroring continues when it is back.',
  'replica-unavailable': 'The copy of SaveSphere on this device cannot be read right now.',
  'agent-unavailable': 'The background service is not responding. Mirroring continues when it is back.',
  'write-failed': 'A file could not be written. It will be tried again.',
  'recycle-unavailable': 'A file could not be moved to the Recycle Bin, so it was left where it is.',
};

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

// ---- Scope --------------------------------------------------------------------------------------------------------------------------------

export interface MirrorScopeInput {
  /** The "All notebooks" choice. */
  readonly all: boolean;
  /** The ticked notebooks (ignored while `all`). */
  readonly notebookIds: readonly string[];
}

export type MirrorScopeResult = { readonly ok: true; readonly scope: DesktopMirrorScope } | { readonly ok: false; readonly message: string };

/** The scope of the checkbox state: every notebook, or the chosen ones (at least one, each once, at most 500). */
export function buildMirrorScope(input: MirrorScopeInput): MirrorScopeResult {
  if (input.all) return { ok: true, scope: { all: true } };
  const seen = new Set<string>();
  for (const id of input.notebookIds) if (typeof id === 'string' && id.length > 0) seen.add(id);
  if (seen.size === 0) return { ok: false, message: 'Choose at least one notebook, or choose all notebooks.' };
  if (seen.size > MIRROR_NOTEBOOKS_MAX) return { ok: false, message: `At most ${MIRROR_NOTEBOOKS_MAX} notebooks can be chosen. Choose all notebooks instead.` };
  return { ok: true, scope: { all: false, notebookIds: [...seen] } };
}

/** The checkbox state an existing scope stands for (Change notebooks starts from the grant's own). */
export function scopeToInput(scope: DesktopMirrorScope): MirrorScopeInput {
  return scope.all === true ? { all: true, notebookIds: [] } : { all: false, notebookIds: scope.notebookIds };
}

export interface MirrorNotebookOption {
  readonly id: string;
  /** Data: the notebook's name with its parents ("Work / Projects"). */
  readonly label: string;
}

/** The checklist: the live notebooks of the replica's collection list, labelled with their path and sorted by it. */
export function toNotebookOptions(rows: readonly { readonly id: string; readonly kind: string; readonly name: string; readonly parentId: string | null; readonly trashedAt: string | null }[]): MirrorNotebookOption[] {
  const byId = new Map(rows.map((row) => [row.id, row] as const));
  const label = (id: string): string => {
    const parts: string[] = [];
    let at: string | null = id;
    for (let depth = 0; at !== null && depth < 64; depth += 1) {
      const row = byId.get(at);
      if (row === undefined) break;
      parts.unshift(row.name);
      at = row.parentId;
    }
    return parts.join(' / ');
  };
  return rows.filter((row) => row.kind === 'notebook' && row.trashedAt === null).map((row) => ({ id: row.id, label: label(row.id) })).sort((a, b) => a.label.localeCompare(b.label));
}

export const describeMirrorScope =(scope: DesktopMirrorScope): string =>
  scope.all === true ? 'All notebooks' : plural(scope.notebookIds.length, 'notebook', 'notebooks');

// ---- Preview ------------------------------------------------------------------------------------------------------------------------------

export interface MirrorPreviewView {
  /** Data: shown in its own element. */
  readonly folderName: string;
  readonly change: boolean;
  readonly summary: string;
  readonly notebookSentence: string;
  /** Data: up to twenty names, each in its own element. */
  readonly notebooks: readonly string[];
  readonly moreNotebooks: string | null;
  readonly fileItems: string | null;
  readonly collisions: string | null;
  readonly lengthened: string | null;
  readonly flattened: string | null;
  readonly truncated: string | null;
  readonly changeNote: string | null;
  /** Data: ten relative paths. */
  readonly samples: readonly string[];
  readonly nothingWritten: string;
  readonly standing: string;
}

export function toMirrorPreviewView(preview: DesktopMirrorGrantPreview): MirrorPreviewView {
  const checkedAll = preview.collisionsChecked >= preview.files;
  return {
    folderName: preview.folderName,
    change: preview.change,
    summary: `${plural(preview.files, 'file', 'files')} would be written: ${plural(preview.notes, 'note', 'notes')} and ${plural(preview.bookmarks, 'bookmark', 'bookmarks')}.`,
    notebookSentence: preview.scope.all === true
      ? `All notebooks (${preview.notebookCount}) are included.`
      : `${plural(preview.notebookCount, 'notebook is', 'notebooks are')} included.`,
    notebooks: preview.notebookNames,
    moreNotebooks: preview.notebookCount > preview.notebookNames.length ? `and ${preview.notebookCount - preview.notebookNames.length} more` : null,
    fileItems: preview.fileItems > 0 ? `${plural(preview.fileItems, 'file item gets', 'file items get')} a page that links the file in _attachments.` : null,
    collisions: preview.collisions > 0
      ? `${plural(preview.collisions, 'planned file already exists', 'planned files already exist')} in the folder${checkedAll ? '' : ` (the first ${preview.collisionsChecked} were checked)`}. They are never overwritten: a conflict copy is written beside them instead.`
      : null,
    lengthened: preview.lengthenedNames > 0 ? `${plural(preview.lengthenedNames, 'file name gets', 'file names get')} a longer ID suffix because two titles were the same.` : null,
    flattened: preview.flattened > 0 ? `${plural(preview.flattened, 'note is', 'notes are')} written without notebook folders because the path would be too long.` : null,
    truncated: preview.truncated ? 'The library is very large, so the counts above cover only part of it.' : null,
    changeNote: preview.change ? MIRROR_CHANGE_NOTE : null,
    samples: preview.samples,
    nothingWritten: MIRROR_NOTHING_WRITTEN,
    standing: MIRROR_STANDING_SENTENCE,
  };
}

/** Whether a preview is still fresh (its token is bound to the minute it arrived). */
export const mirrorReviewFresh = (arrivedAt: number, now: number): boolean => now - arrivedAt < MIRROR_REVIEW_TTL_MS;

// ---- Confirmation guard -------------------------------------------------------------------------------------------------------------------

export interface MirrorConfirmState {
  /** A preview was taken and its token has not been spent. */
  readonly hasToken: boolean;
  readonly arrivedAt: number | null;
  readonly now: number;
  /** A confirm or a preview is already running. */
  readonly busy: boolean;
  readonly workDevice: boolean;
  readonly acknowledged: boolean;
}

export type MirrorConfirmCheck = { readonly ok: true } | { readonly ok: false; readonly reason: 'no-preview' | 'expired' | 'busy' | 'reminder'; readonly message: string };

/** The one check "Start mirroring" runs on click, whatever the button looked like: a fresh, unspent preview, nothing running, and the employer reminder acknowledged where it applies. */
export function canConfirmMirror(state: MirrorConfirmState): MirrorConfirmCheck {
  if (state.busy) return { ok: false, reason: 'busy', message: 'Another step is still running.' };
  if (!state.hasToken || state.arrivedAt === null) return { ok: false, reason: 'no-preview', message: 'Preview the folder first.' };
  if (!mirrorReviewFresh(state.arrivedAt, state.now)) return { ok: false, reason: 'expired', message: 'The preview expired. Preview again.' };
  if (employerReminderRequired('mirror', { workDevice: state.workDevice }) && !state.acknowledged) {
    return { ok: false, reason: 'reminder', message: 'Check the box that says your employer allows this first.' };
  }
  return { ok: true };
}

// ---- Status -------------------------------------------------------------------------------------------------------------------------------

export type MirrorTone = 'ok' | 'busy' | 'warn' | 'error';

export interface MirrorStatusView {
  readonly grantId: string;
  /** Data. */
  readonly folderName: string;
  readonly scope: string;
  /** A glyph and a word: the state is never colour alone. */
  readonly glyph: string;
  readonly word: string;
  readonly tone: MirrorTone;
  /** Catching up: how far the first pass is. */
  readonly progress: string | null;
  readonly folderNote: string | null;
  readonly errorNote: string | null;
  readonly attention: string | null;
  /** Milestone 920: files whose changes in the folder conflict with the note (a conflict copy was written). */
  readonly conflicts: string | null;
  readonly tooLarge: string | null;
  readonly gone: string | null;
  /** The incoming side in words: watching, scanning (with progress), unavailable, or null while it is off. */
  readonly incoming: string | null;
  readonly incomingTone: MirrorTone;
  readonly recycled: string | null;
  readonly released: string | null;
  readonly written: string;
  readonly lastWritten: string | null;
  readonly workNote: string | null;
}

const PHASE_VIEW: Readonly<Record<DesktopMirrorPhase, { glyph: string; word: string; tone: MirrorTone }>> = {
  'catching-up': { glyph: '~', word: 'Catching up', tone: 'busy' },
  idle: { glyph: '+', word: 'Mirroring', tone: 'ok' },
  unavailable: { glyph: '!', word: 'Unavailable', tone: 'error' },
};

const INCOMING_TONE: Readonly<Record<DesktopMirrorGrantStatus['incoming']['phase'], MirrorTone>> = { off: 'warn', scanning: 'busy', watching: 'ok', unavailable: 'error' };

const INCOMING_ERROR_WORDS: Readonly<Record<string, string>> = {
  'folder-unavailable': 'The folder cannot be read, so changes made in it are not seen.',
  'agent-unavailable': 'The background service is not responding, so changes made in the folder wait.',
  'scan-failed': 'Looking through the folder failed. It is tried again later.',
};

/** Words for what the incoming side is doing now; counts only, never a path. */
export function incomingWords(grant: DesktopMirrorGrantStatus): string | null {
  const incoming = grant.incoming;
  if (incoming.phase === 'off') return null;
  const pending = incoming.pending > 0 ? ` ${plural(incoming.pending, 'change is', 'changes are')} waiting.` : '';
  const error = incoming.lastError === null ? '' : ` ${INCOMING_ERROR_WORDS[incoming.lastError] ?? ''}`;
  if (incoming.phase === 'unavailable') return `Changes in the folder are not being read.${error}`;
  if (incoming.phase === 'scanning') {
    const progress = incoming.progress === null ? '' : incoming.progress.total === null ? ` ${incoming.progress.done} files looked at so far.` : ` ${incoming.progress.done} of ${incoming.progress.total} files looked at.`;
    return `Looking through the folder for changes.${progress}${pending}`;
  }
  return `Watching the folder for changes.${pending}${error}`;
}

/** The default time words: the viewer's local date and time. Injectable so specs do not depend on the time zone. */
export function formatMirrorTime(iso: string): string | null {
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? null : when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function toMirrorStatusView(grant: DesktopMirrorGrantStatus, format: (iso: string) => string | null = formatMirrorTime): MirrorStatusView {
  const phase = PHASE_VIEW[grant.phase] ?? PHASE_VIEW.unavailable;
  const sync = grant.initialSync;
  const progress = sync.done || grant.phase !== 'catching-up'
    ? null
    : sync.total === null ? `${sync.processed} processed so far.` : `${sync.processed} of ${sync.total} processed.`;
  const last = grant.lastWrittenAt === null ? null : format(grant.lastWrittenAt);
  return {
    grantId: grant.grantId,
    folderName: grant.folderName,
    scope: describeMirrorScope(grant.scope),
    glyph: phase.glyph,
    word: phase.word,
    tone: phase.tone,
    progress,
    folderNote: grant.folderAvailable ? null : 'The folder is not available right now. Nothing is written until it is back.',
    errorNote: grant.lastError === null ? null : MIRROR_LAST_ERROR_WORDS[grant.lastError] ?? null,
    attention: grant.needsAttention > 0
      ? `${plural(grant.needsAttention, 'file needs', 'files need')} attention. SaveSphere left ${grant.needsAttention === 1 ? 'it' : 'them'} as ${grant.needsAttention === 1 ? 'it is' : 'they are'} and did not overwrite anything.`
      : null,
    conflicts: grant.conflicts > 0
      ? `${plural(grant.conflicts, 'file has a conflict', 'files have conflicts')}: the note and the file were both changed. A conflict copy was written beside ${grant.conflicts === 1 ? 'it' : 'each'} and nothing was overwritten.`
      : null,
    tooLarge: grant.tooLarge > 0 ? `${plural(grant.tooLarge, 'file is', 'files are')} too large to read back, so ${grant.tooLarge === 1 ? 'its' : 'their'} changes were not applied.` : null,
    gone: grant.gone > 0 ? `${plural(grant.gone, 'file was', 'files were')} deleted in the folder, so ${grant.gone === 1 ? 'its note was' : 'their notes were'} moved to the SaveSphere trash. Restore from there.` : null,
    incoming: incomingWords(grant),
    incomingTone: INCOMING_TONE[grant.incoming.phase] ?? 'warn',
    recycled: grant.recycled > 0 ? `${plural(grant.recycled, 'file', 'files')} moved to the Recycle Bin because ${grant.recycled === 1 ? 'its' : 'their'} note was trashed.` : null,
    released: grant.released > 0 ? `${plural(grant.released, 'file', 'files')} released: SaveSphere stopped updating ${grant.released === 1 ? 'it' : 'them'} and left ${grant.released === 1 ? 'it' : 'them'} in the folder.` : null,
    written: `${plural(grant.written, 'file', 'files')} written.`,
    lastWritten: last === null ? null : `Last written ${last}.`,
    workNote: grant.workDevice ? 'This is a work device: the files in this folder count as work data.' : null,
  };
}

// ---- Needs attention ----------------------------------------------------------------------------------------------------------------------

/** One fixed sentence for every closed reason; nothing a file said is ever shown as a sentence. */
export const MIRROR_ATTENTION_WORDS: Readonly<Record<string, string>> = {
  'removed-kept': 'This item was moved to the vault or purged, but this file was changed or could not be deleted, so it is still here in plain text. Delete it yourself.',
  conflict: 'Changed in the note and in the file. A conflict copy was written beside it; the file itself was not touched.',
  'edited-outside': 'Edited in another app while the note changed too. A copy of the note was written beside it.',
  'path-occupied': 'Another file already has this name, so it was left alone.',
  'file-missing': 'The file is missing from the folder.',
  'attachment-unavailable': 'An attachment could not be read, so the file was not written.',
  'attachment-failed': 'An attachment could not be written.',
  'recycle-unavailable': 'The file could not be moved to the Recycle Bin, so it was left where it is.',
  'move-blocked': 'The file could not be moved to its new notebook folder.',
  'too-large': 'The file is too large to read back, so its changes were not applied.',
  'front-matter-refused': 'The block at the top of the file was not understood, so only the text was applied.',
};
export const MIRROR_ATTENTION_FALLBACK = 'This file needs attention.';
/** How many rows the panel asks for at a time. */
export const MIRROR_ATTENTION_PAGE = 20;

export interface MirrorAttentionView {
  readonly itemId: string;
  /** Data: the path inside the mirrored folder. */
  readonly path: string;
  readonly sentence: string;
  /** True when a conflict copy exists, so "Open conflict file" can show it. */
  readonly hasConflictFile: boolean;
}

export interface MirrorAttentionList {
  readonly rows: readonly MirrorAttentionView[];
  readonly more: string | null;
}

export function toMirrorAttentionList(rows: readonly DesktopMirrorAttentionRow[], total: number): MirrorAttentionList {
  const views = rows.map((row) => ({
    itemId: row.itemId, path: row.path, sentence: MIRROR_ATTENTION_WORDS[row.reason] ?? MIRROR_ATTENTION_FALLBACK, hasConflictFile: row.conflictPath !== null,
  }));
  const hidden = total - views.length;
  return { rows: views, more: hidden > 0 ? `and ${hidden} more` : null };
}
