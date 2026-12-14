import { APKG_REEXPORT_HINT_REASONS, APKG_REFUSED_MESSAGES, APKG_WARNING_MESSAGES } from '@dude-devtools/savesphere-srs/anki';
import type {
  GraphConnection, SaveSphereImportAnkiPreview, SaveSphereImportAnkiRefusal, SaveSphereImportGraphStatus, SaveSphereImportReport, SaveSphereImportRun, SaveSphereImportRunPreview, SaveSphereImportRunState, SaveSphereImportSource,
} from '@dude-devtools/contracts/hub';
import { UPLOAD_MAX_SIZE } from './savesphere-upload';
import { formatBytes } from './savesphere-view-model';
import type { StateView } from './savesphere-mail-connections';

/**
 * The pure rules of Settings > SaveSphere > Import and export > Import from another app (32-SS3, Milestone 913; PD-197): the closed list of source kinds, which of them the Hub can run, the file check
 * before an upload, the words and tones of a run's state, the preview, the progress line and the report. No signal and no network: the panel calls the `HubAdminPort` and these only decide what is
 * shown. Every sentence is fixed text. Nothing the archive or the Hub wrote is ever put into a sentence: sample titles and source ids are shown only as DATA in their own list (PD-136), and an unknown
 * closed code from a newer Hub is worded safely, never echoed.
 */

/** Destructive-Action Contract class of a commit: it writes items, collections and tags to the Hub library; no source file or archive is changed. */
export const IMPORT_COMMIT_CONSEQUENCE_CLASS = ['database-write'] as const;
export const IMPORT_COMMIT_ACTION = 'savesphere.import-run-commit';

// ---- The ten source kinds ---------------------------------------------------------------------------------------------------------------------------

export interface ImportSourceKind {
  readonly kind: string;
  readonly label: string;
  /** What the owner picks to upload; `null` for a source that has no file at all. */
  readonly upload: { readonly extensions: readonly string[]; readonly hint: string } | null;
  readonly note: string;
  /** Milestone 918: the source can also start from a linked Microsoft connection (OneNote always, Teams for a work or school account only). */
  readonly graph?: boolean;
}

/** The closed client-side list (PD-197). The Hub decides which of them it can run (`GET /imports/sources`); the others read "not available yet". */
export const IMPORT_SOURCE_KINDS: readonly ImportSourceKind[] = [
  { kind: 'samsung-notes-pdf', label: 'Samsung Notes', upload: { extensions: ['.pdf', '.zip'], hint: 'A PDF exported from Samsung Notes, or a ZIP of several.' }, note: 'Each PDF becomes a file with its text.' },
  { kind: 'evernote-enex', label: 'Evernote', upload: { extensions: ['.enex', '.zip'], hint: 'An .enex export, or a .zip of several.' }, note: 'Notes, tags and attachments.' },
  { kind: 'onenote', label: 'OneNote', upload: null, graph: true, note: 'OneNote is read through your Microsoft connection, not from a file.' },
  { kind: 'whatsapp', label: 'WhatsApp', upload: { extensions: ['.txt', '.zip'], hint: 'A chat export (.txt or .zip).' }, note: 'One note per chat; links become bookmarks.' },
  { kind: 'teams', label: 'Microsoft Teams', upload: { extensions: ['.zip', '.json'], hint: 'The personal data export from Microsoft.' }, graph: true, note: 'Your own chat history. A work or school account can also read it through your Microsoft connection.' },
  { kind: 'instagram', label: 'Instagram', upload: { extensions: ['.zip', '.json'], hint: 'The JSON download from Instagram.' }, note: 'Saved posts become bookmarks; conversations between two people become notes.' },
  { kind: 'tiktok', label: 'TikTok', upload: { extensions: ['.zip', '.json'], hint: 'The JSON download from TikTok.' }, note: 'Favorites and likes become bookmarks; short links are resolved in the background.' },
  { kind: 'mbox-eml', label: 'Mail (mbox or eml)', upload: { extensions: ['.mbox', '.eml', '.zip'], hint: 'An .mbox file, an .eml file or a .zip of them.' }, note: 'Messages arrive with their threads.' },
  { kind: 'folder-markdown', label: 'A folder of files or Markdown', upload: { extensions: ['.zip', '.md', '.markdown', '.txt'], hint: 'A .zip of the folder, or one Markdown or text file. On the desktop app you can pick the folder itself.' }, note: 'Folders become collections.' },
  { kind: 'anki-apkg', label: 'Anki', upload: { extensions: ['.apkg', '.colpkg'], hint: 'An Anki package (.apkg or .colpkg) exported from Anki.' }, note: 'Decks become deck collections; cards keep their review history and are scheduled again from it.' },
  { kind: 'browser-bookmarks', label: 'Browser bookmarks', upload: { extensions: ['.html', '.htm'], hint: 'The bookmarks file your browser exports (HTML).' }, note: 'Folders become collections.' },
];

export interface ImportSourceOption {
  readonly kind: string;
  readonly label: string;
  /** Whether the Hub can run it now. */
  readonly available: boolean;
  /** Whether a file can be uploaded for it (a source without a file is never startable here). */
  readonly startable: boolean;
  /** Whether it can start from a linked Microsoft connection (the Hub lists `graph` for it). */
  readonly viaConnection: boolean;
  readonly status: string;
  readonly hint: string;
  readonly accept: string;
}

/** The ten kinds, each marked available only when the Hub lists it as registered. A kind the Hub lists but the client does not know is not offered (the client list is closed). */
export function buildSourceOptions(registered: readonly (Pick<SaveSphereImportSource, 'kind'> & { readonly accepts?: readonly string[] })[]): readonly ImportSourceOption[] {
  const known = new Set(registered.map((source) => source.kind));
  const graphKinds = new Set(registered.filter((source) => source.accepts?.includes('graph') === true).map((source) => source.kind));
  return IMPORT_SOURCE_KINDS.map((source): ImportSourceOption => {
    const available = known.has(source.kind);
    const startable = available && source.upload !== null;
    const viaConnection = source.graph === true && graphKinds.has(source.kind);
    return {
      kind: source.kind,
      label: source.label,
      available,
      startable,
      viaConnection,
      status: !available ? 'Not available yet' : source.upload === null ? 'Needs your Microsoft connection' : 'Available',
      hint: source.upload?.hint ?? source.note,
      accept: source.upload?.extensions.join(',') ?? '',
    };
  });
}

export const NO_SOURCES_MESSAGE = 'This Hub has no importers installed yet. Each one arrives with a later update; the list below shows what is planned.';

// ---- Choosing the file -------------------------------------------------------------------------------------------------------------------------------

export type FileCheck = { readonly ok: true; readonly fileName: string } | { readonly ok: false; readonly message: string };

const lowerExtension = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
};

/** A bare display name for the run: no path, no control characters, at most 255 characters. */
export function safeRunFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = [...base].filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join('').trim();
  return clean.slice(0, 255);
}

/** The check before anything is uploaded: a source that takes a file, a non-empty file of a size the upload accepts, and (when the source names them) one of its extensions. */
export function checkImportFile(kind: string, file: { readonly name: string; readonly size: number } | null): FileCheck {
  const source = IMPORT_SOURCE_KINDS.find((candidate) => candidate.kind === kind);
  if (source === undefined || source.upload === null) return { ok: false, message: 'Choose a source that imports from a file.' };
  if (file === null) return { ok: false, message: 'Choose the file to import.' };
  if (file.size <= 0) return { ok: false, message: 'That file is empty.' };
  if (file.size > UPLOAD_MAX_SIZE) return { ok: false, message: 'That file is too large to upload.' };
  const fileName = safeRunFileName(file.name);
  if (fileName === '') return { ok: false, message: 'That file has no usable name.' };
  if (!source.upload.extensions.includes(lowerExtension(fileName))) return { ok: false, message: `${source.label} expects ${source.upload.extensions.join(', ')}. ${source.upload.hint}` };
  return { ok: true, fileName };
}

// ---- Run state, progress and failures --------------------------------------------------------------------------------------------------------------

const STATE_WORDS: Readonly<Record<SaveSphereImportRunState, StateView>> = {
  staged: { label: 'Reading the archive', tone: 'wait' },
  parsing: { label: 'Reading the archive', tone: 'wait' },
  previewed: { label: 'Ready to review', tone: 'ok' },
  committing: { label: 'Importing', tone: 'wait' },
  committed: { label: 'Imported', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'off' },
  failed: { label: 'Failed', tone: 'bad' },
};

export const runStateView = (state: string): StateView => (STATE_WORDS as Readonly<Record<string, StateView>>)[state] ?? { label: 'Unknown', tone: 'wait' };

/** The state of a run in words: a Microsoft run that is listing or fetching says so (and says paused), instead of "reading the archive". */
export function runStateViewOf(run: SaveSphereImportRun): StateView {
  if (isGraphRun(run) && run.state === 'staged') {
    if (run.graph.paused !== null) return { label: 'Paused', tone: 'bad' };
    return { label: run.graph.phase === 'fetching' ? 'Fetching from Microsoft' : 'Listing from Microsoft', tone: 'wait' };
  }
  if (isGraphRun(run) && run.state === 'previewed' && run.graph.phase === 'listed') return { label: 'Listed, ready to fetch', tone: 'ok' };
  return runStateView(run.state);
}

/** A run the screen keeps asking about: the Hub is working on it. */
export const isRunBusy = (state: string): boolean => state === 'staged' || state === 'parsing' || state === 'committing';

/** A run that is not finished and may be cancelled. */
export const canCancelRun = (state: string): boolean => state === 'staged' || state === 'parsing' || state === 'previewed' || state === 'committing';

/** Only a previewed run is reviewed and committed. A committing run that stopped (a restart) is queued again by the Hub itself, so there is no resume button. */
export const canReviewRun = (state: string): boolean => state === 'previewed';

export const IMPORT_POLL_MS = 2_000;
export const IMPORT_POLL_MAX_MS = 15_000;
/** The next wait between polls of a busy run: it grows while nothing changes, so a long parse does not hammer the Hub. */
export const nextPollDelay = (previous: number, changed: boolean, base = IMPORT_POLL_MS, max = IMPORT_POLL_MAX_MS): number => (changed ? base : Math.min(max, Math.round(previous * 1.5)));

export const FAILURE_WORDS: Readonly<Record<string, string>> = {
  'archive-refused': 'The archive was refused: it is unsafe or larger than the limits allow.',
  'archive-unreadable': 'The archive could not be read. It may be damaged or not a file of this kind.',
  'source-unsupported': 'This Hub cannot import that kind of file yet.',
  'parse-timeout': 'Reading the archive took too long and was stopped.',
  'parse-out-of-memory': 'The archive is too large to read in one go.',
  'parse-failed': 'The archive could not be read.',
  'too-many-items': 'The archive holds more items than one import allows. Split it and import the parts.',
  'staging-too-large': 'The archive holds more text than one import allows. Split it and import the parts.',
  'staging-lost': 'The Hub lost the staged items. Start the import again.',
  'archive-missing': 'The uploaded archive is no longer on the Hub. Upload it again.',
  interrupted: 'The import was interrupted. Cancel it and start it again; items already written are skipped the second time.',
  'commit-failed': 'The import stopped with an error. Start it again; items already written are skipped the second time.',
  // Milestone 918 (Microsoft sources).
  'graph-connection-missing': 'The Microsoft connection was removed, so nothing more can be read. Link it again and start a new import.',
  'graph-chat-not-found': 'Microsoft has no chat with yourself for this account, so there is nothing to import.',
  'graph-denied': 'Microsoft refused the read. The account may not allow it; check the connection and your permissions.',
  'graph-fetch-failed': 'Microsoft kept failing to answer, so the import stopped. What was already fetched is kept. Start it again later.',
  // Milestone 1019 (Anki): the reason itself comes from `ankiRefusalWords`.
  'anki-refused': 'The Anki package was refused.',
};

// ---- Anki (Milestone 1019) -------------------------------------------------------------------------------------------------------------------------

/** The hint is offered for the three newer-version reasons only (PD-250). */
export const ANKI_REEXPORT_HINT = 'In Anki, export the deck again with "Support older Anki versions" ticked, then import that file.';

/** One sentence for a closed refusal reason: the reader's own sentence, plus the re-export hint for a newer package or schema. A code a newer Hub invented is worded safely, never echoed. */
export function ankiRefusalWords(reason: string | undefined): string {
  const known = reason === undefined ? undefined : (APKG_REFUSED_MESSAGES as Readonly<Record<string, string>>)[reason];
  if (known === undefined) return 'The Anki package was refused.';
  return (APKG_REEXPORT_HINT_REASONS as readonly string[]).includes(reason ?? '') ? `${known} ${ANKI_REEXPORT_HINT}` : `${known} Nothing was imported.`;
}

export interface AnkiPreviewView {
  readonly summary: string;
  /** Deck names are data from the package: shown in their own list, never in a sentence. */
  readonly decks: readonly { readonly name: string; readonly cards: number }[];
  readonly decksNote: string;
  readonly counts: readonly CountRow[];
  readonly history: string;
  readonly legacy: string;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const FORMAT_WORDS: Readonly<Record<string, string>> = { 'legacy-1': 'an older Anki package', 'legacy-2': 'an Anki package', latest: 'a recent Anki package' };

/** The Anki block of the preview: counts, the decks, what review history maps and where the scheduling state comes from. Every sentence is fixed text over counts; no field content is ever shown. */
export function toAnkiPreviewView(anki: SaveSphereImportAnkiPreview): AnkiPreviewView {
  const l = anki.legacy;
  return {
    summary: `This is ${FORMAT_WORDS[anki.format] ?? 'an Anki package'} (collection schema ${anki.schema}) with ${plural(anki.deckCount, 'deck')}, ${plural(anki.notes.total, 'note')} and ${plural(anki.cards.total, 'card')}.`,
    decks: anki.decks,
    decksNote: anki.deckCount > anki.decks.length ? `The first ${anki.decks.length} of ${anki.deckCount} decks. Deck names come from the package and are shown as they are.` : 'Deck names come from the package and are shown as they are.',
    counts: [
      { key: 'notes', label: 'Notes', value: anki.notes.total },
      { key: 'basic', label: 'Basic notes', value: anki.notes.basic },
      { key: 'reversed', label: 'Reversed notes (two cards each)', value: anki.notes.reversed },
      { key: 'cloze', label: 'Cloze notes', value: anki.notes.cloze },
      { key: 'other', label: 'Other note types (imported as basic)', value: anki.notes.other },
      { key: 'cards', label: 'Cards', value: anki.cards.total },
      { key: 'media', label: 'Media files', value: anki.media.count },
      { key: 'reviews', label: 'Reviews in the history', value: anki.reviews.total },
    ],
    history: anki.fsrs.fromLog
      ? `The review history is kept in full. ${plural(anki.fsrs.cardsFromLog, 'card')} with history will be scheduled again by replaying it, so their next review date is recalculated, not copied; the other ${anki.fsrs.cardsNew} stay new.`
      : 'The package has no review history, so every card starts as new.',
    legacy: `What Anki had recorded: ${l.newCards} new, ${l.learning} learning, ${l.review} review, ${l.relearning} relearning; ${l.suspended} suspended and ${l.buried} buried (those two states are not carried over).`,
  };
}


export const failureWords = (code: string | null): string => (code === null ? '' : FAILURE_WORDS[code] ?? 'The import failed.');

/** The reasons the Hub's routes refuse a request, by closed code. */
export const IMPORT_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  'source-unsupported': 'This Hub cannot import that kind of file yet.',
  'stale-plan': 'What would be imported changed since you reviewed it. Review it again.',
  'import-run-state': 'That run is not in a state that allows this. Refresh the list.',
  conflict: 'That run is not in a state that allows this. Refresh the list.',
  'upload-not-complete': 'The upload did not finish. Upload the file again.',
  'step-up-required': 'Importing needs your password. Nothing was imported.',
  unavailable: 'SaveSphere is not available on this Hub right now.',
  'not-found': 'That import no longer exists.',
  'teams-not-supported': 'A personal Microsoft account cannot be read through Microsoft for Teams. Use the data export file from Microsoft instead.',
  'teams-consent-needed': 'This work or school connection was linked without Teams. Link it again with Teams switched on, then start the import.',
  network: 'The Hub could not be reached. Nothing was changed.',
};

export const refusalWords = (code: string, fallback: string): string => IMPORT_REFUSAL_WORDS[code] ?? fallback;

/** One line that says where a run is, in counts only. */
export function runProgressLine(run: SaveSphereImportRun): string {
  if (isGraphRun(run) && (run.graph.phase !== 'fetched' || run.state === 'failed' || run.state === 'cancelled' || run.state === 'previewed')) return graphProgressLine(run);
  const { items } = run.staged;
  switch (run.state) {
    case 'staged':
    case 'parsing':
      return items > 0 ? `${items} items read so far.` : 'Reading the archive. Nothing has been imported.';
    case 'previewed':
      return `${items} items found. Nothing has been imported yet.`;
    case 'committing':
      return `Importing: ${run.commit.done} of ${items} items handled.`;
    case 'committed':
      return `Done: ${run.commit.created} new, ${run.commit.versioned} updated, ${run.commit.unchanged} unchanged, ${run.commit.skipped} skipped, ${run.commit.failed} failed.`;
    case 'cancelled':
      return 'Cancelled. Nothing more will be imported.';
    case 'failed':
      return run.error === 'anki-refused' ? ankiRefusalWords(run.refusal) : failureWords(run.error);
    default:
      return '';
  }
}

/** 0 to 100 for a determinate bar while committing, otherwise null (an indeterminate state has no percentage). */
export function runPercent(run: Pick<SaveSphereImportRun, 'state' | 'staged' | 'commit'>): number | null {
  if (run.state !== 'committing' || run.staged.items <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((run.commit.done / run.staged.items) * 100)));
}

export const uploadPercent = (progress: { readonly receivedBytes: number; readonly totalBytes: number } | null): number | null =>
  progress === null || progress.totalBytes <= 0 ? null : Math.max(0, Math.min(100, Math.floor((progress.receivedBytes / progress.totalBytes) * 100)));

/** A run in the list: its source, the file name (data), the time and the state. */
export interface RunRowView {
  readonly id: string;
  readonly source: string;
  readonly fileName: string;
  readonly when: string;
  readonly state: StateView;
  readonly summary: string;
  readonly busy: boolean;
  readonly canReview: boolean;
  readonly canCancel: boolean;
  readonly hasReport: boolean;
}

const whenText = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toLocaleString();
};

export const sourceLabel = (kind: string): string => IMPORT_SOURCE_KINDS.find((source) => source.kind === kind)?.label ?? 'Another source';

export function toRunRow(run: SaveSphereImportRun): RunRowView {
  return {
    id: run.id,
    source: sourceLabel(run.sourceKind),
    fileName: run.fileName ?? '',
    when: whenText(run.createdAt),
    state: runStateViewOf(run),
    summary: runProgressLine(run),
    busy: isRunBusy(run.state),
    canReview: canReviewRun(run.state),
    canCancel: canCancelRun(run.state),
    hasReport: run.state === 'committed' || (run.state === 'cancelled' && run.commit.done > 0) || (run.state === 'failed' && run.commit.done > 0),
  };
}

export const sortRuns = (runs: readonly SaveSphereImportRun[]): readonly SaveSphereImportRun[] => [...runs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

// ---- Warnings ---------------------------------------------------------------------------------------------------------------------------------------

export const WARNING_WORDS: Readonly<Record<string, string>> = {
  'duplicate-source-id': 'Some items appear twice in the archive; only one of each is kept.',
  'entry-skipped': 'Some files in the archive were skipped.',
  'entry-unreadable': 'Some files in the archive could not be read.',
  'item-invalid': 'Some items were not valid and are left out.',
  'item-too-large': 'Some items are too large for a note and will be stored as files.',
  'attachment-too-large': 'Some attachments are too large and are left out.',
  'attachment-skipped': 'Some attachments were skipped.',
  'too-many-attachments': 'Some items have more attachments than are kept.',
  'title-clipped': 'Some titles were shortened.',
  'tags-clipped': 'Some items have more tags than are kept.',
  'collection-depth': 'Some folders are nested deeper than collections allow and were flattened.',
  'item-failed': 'Some items could not be written.',
  'item-in-trash': 'Some items were in the source\'s trash.',
  // Importer codes (Milestone 914).
  'duplicate-url': 'Some bookmarks appear more than once in the file; only the first of each is kept.',
  'content-refused': 'Some notes were too large or too unusual to convert; they are kept with their title and attachments only.',
  'encrypted-content': 'Some notes had encrypted text, which cannot be read and is left out.',
  'attachment-missing': 'Some notes point at an attachment the export does not contain.',
  // Importer codes (Milestone 915).
  'message-unparseable': 'Some messages (mail or chat) could not be read and are left out.',
  'message-too-large': 'Some mail messages are larger than the 25 MiB limit and are left out.',
  'message-limit': 'The file holds more messages than one import takes; the rest are left out.',
  'thread-split': 'Some mail threads were too large to hold together and continue in a second note.',
  'date-format-guessed': 'The chat\'s dates could not be told apart (day first or month first); a likely order was used.',
  // Importer codes (Milestone 916).
  'group-thread-skipped': 'Some group conversations were skipped; only conversations between two people are imported.',
  'list-skipped': 'Some lists in the export (favorite collections, shopping) are not imported.',
  'short-link-pending': 'Some TikTok links are short links. They are kept as they are and resolved to the real video address in the background after the import.',
  'short-link-unresolved': 'Some TikTok short links could not be resolved and stay as short links.',
  // Importer codes (Milestone 917).
  'pages-without-text': 'Some PDFs have pages with no text (handwriting or a scan). The pages are kept and marked awaiting text recognition.',
  'pdf-text-unreadable': 'The text of some PDFs could not be read (encrypted or damaged). The files are imported without searchable text.',
  // Importer codes (Milestone 918).
  'pages-not-fetched': 'Some pages were not fetched yet, so they are not part of this import. Fetch again later to bring them in.',
  'page-fetch-failed': 'Microsoft could not give some pages (deleted, too large or unreadable); they are left out.',
  // Anki codes (Milestone 1019): the importer's own closed sentences.
  ...APKG_WARNING_MESSAGES,
};

export const warningWords = (code: string): string => WARNING_WORDS[code] ?? 'Something in the archive needed attention.';

export interface WarningRowView { readonly code: string; readonly text: string; readonly count: number; readonly sourceIds: readonly string[] }

export const toWarningRows = (warnings: readonly { readonly code: string; readonly count: number; readonly sourceIds: readonly string[] }[]): readonly WarningRowView[] =>
  warnings.map((warning) => ({ code: warning.code, text: warningWords(warning.code), count: warning.count, sourceIds: warning.sourceIds }));

// ---- Microsoft sources (Milestone 918) -----------------------------------------------------------------------------------------------------------

/** The shortest the throttle can promise is stated as a limit, never as a speed: Microsoft allows 120 requests a minute and 400 an hour per user. */
export const GRAPH_THROTTLE_NOTE = 'Reading is paced to Microsoft\'s limits (120 requests a minute, 400 an hour), so a large notebook takes a while. It is safe to close this page; the Hub carries on and picks up again after a restart.';
export const TEAMS_GRAPH_NOTE = 'Reading Teams through Microsoft works only with a work or school account that was linked with Teams switched on. For a personal Microsoft account, use the data export file from Microsoft instead.';
/** Sent with a resume: while fetching, the Hub accepts any digest. */
export const GRAPH_RESUME_DIGEST = '0'.repeat(64);

export interface GraphConnectionChoice {
  readonly id: string;
  /** The masked account address as the Hub gives it (data). */
  readonly account: string;
  readonly kindLabel: string;
  readonly usable: boolean;
  readonly reason: string | null;
}

/** The linked Microsoft connections the owner may start this kind from. OneNote works with any enabled connection; Teams only with a work or school account that was linked with Teams. */
export function graphConnectionChoices(connections: readonly GraphConnection[], kind: string): readonly GraphConnectionChoice[] {
  return connections.map((c): GraphConnectionChoice => {
    const kindLabel = c.accountKind === 'work' ? 'Work or school account' : 'Personal account';
    let reason: string | null = null;
    if (kind === 'teams' && c.accountKind !== 'work') reason = 'A personal account cannot be read for Teams this way.';
    else if (kind === 'teams' && !c.teamsAvailable) reason = 'Linked without Teams. Link it again with Teams on.';
    else if (c.lastError === 'admin-consent-required') reason = 'Waiting for your organization\'s administrator.';
    return { id: c.id, account: c.accountHint, kindLabel, usable: reason === null, reason };
  });
}

export const GRAPH_PAUSE_WORDS: Readonly<Record<string, string>> = {
  'reauthorize-needed': 'Paused: Microsoft needs you to sign in to the connection again. Link it again, then resume.',
  'admin-consent-required': 'Paused: your organization\'s administrator has to approve the app. Resume once they have.',
  'client-rejected': 'Paused: Microsoft rejected the app registration. Check it in the connection settings, then resume.',
  'secret-unreadable': 'Paused: the Hub could not read the saved sign-in. Link the connection again, then resume.',
  unavailable: 'Paused: Microsoft kept failing to answer. Resume later.',
};

export const graphPauseWords = (code: string | null): string => (code === null ? '' : GRAPH_PAUSE_WORDS[code] ?? 'Paused: the Hub could not go on. Resume later.');

/** A run of a Microsoft source, with its status. */
export type GraphRun = SaveSphereImportRun & { readonly graph: SaveSphereImportGraphStatus };
export const isGraphRun = (run: SaveSphereImportRun): run is GraphRun => run.graph !== undefined;

/** The estimate as words: requests and a duration, never a promise. */
export function graphEstimateLine(graph: Pick<SaveSphereImportGraphStatus, 'estimate' | 'remaining' | 'phase'>): string {
  const { requests, minutes } = graph.estimate;
  if (requests === null || minutes === null) return 'The length of a chat is not known before reading it.';
  if (requests === 0) return 'Nothing is left to fetch.';
  const time = minutes < 1 ? 'less than a minute' : minutes < 60 ? `about ${minutes} minute${minutes === 1 ? '' : 's'}` : `about ${Math.round((minutes / 60) * 10) / 10} hours`;
  return `About ${requests} requests to Microsoft, which takes ${time} at the allowed pace.`;
}

/** What the listing found, in counts. */
export function graphListingLine(graph: Pick<SaveSphereImportGraphStatus, 'listed'>, kind: string): string {
  const { notebooks, sections, pages, chat } = graph.listed;
  if (kind === 'teams') return chat ? 'Your chat with yourself was found.' : 'No chat with yourself was found.';
  return `${notebooks} notebook${notebooks === 1 ? '' : 's'}, ${sections} section${sections === 1 ? '' : 's'} and ${pages} page${pages === 1 ? '' : 's'} found.`;
}

/** "N pages not fetched yet" while pages remain after a partial fetch; empty when there is nothing to say. */
export function notFetchedLine(graph: Pick<SaveSphereImportGraphStatus, 'remaining' | 'phase'>, kind: string): string {
  if (kind === 'teams' || graph.remaining <= 0 || graph.phase === 'listed') return '';
  return `${graph.remaining} page${graph.remaining === 1 ? '' : 's'} not fetched yet.`;
}

/** Progress of a Microsoft run in words (counts only). */
export function graphProgressLine(run: GraphRun): string {
  const g = run.graph;
  const teams = run.sourceKind === 'teams';
  if (run.state === 'cancelled') return 'Cancelled. Nothing more will be fetched or imported.';
  if (run.state === 'failed') return failureWords(run.error);
  if (g.paused !== null) return `${graphPauseWords(g.paused)} ${notFetchedLine(g, run.sourceKind)}`.trim();
  switch (g.phase) {
    case 'listing':
      return teams ? 'Looking for your chat with yourself. Nothing has been fetched.' : 'Listing your notebooks and pages. Nothing has been fetched.';
    case 'listed':
      return `${graphListingLine(g, run.sourceKind)} Nothing has been fetched yet.`;
    case 'fetching': {
      const done = teams ? `${g.fetched} message${g.fetched === 1 ? '' : 's'} read` : `${g.fetched} of ${g.fetched + g.remaining + g.failed} pages fetched${g.unchanged > 0 ? `, ${g.unchanged} unchanged since last time` : ''}`;
      return `Fetching: ${done}.${g.backoffUntil === null ? '' : ' Microsoft asked for a pause; waiting before the next try.'}`;
    }
    default:
      return run.state === 'previewed' ? `${run.staged.items} items found${g.remaining > 0 ? `; ${notFetchedLine(g, run.sourceKind).replace(/\.$/, '')}` : ''}. Nothing has been imported yet.` : '';
  }
}

export interface GraphActions {
  /** The listing is on screen and fetching has not started: "Fetch the pages". */
  readonly canStartFetch: boolean;
  /** Fetching paused or backing off: "Resume". */
  readonly canResume: boolean;
  /** Fetching is under way (or paused) and some content exists: "Stop fetching and use what was fetched". */
  readonly canFinishNow: boolean;
}

export function graphActions(run: SaveSphereImportRun): GraphActions {
  if (!isGraphRun(run)) return { canStartFetch: false, canResume: false, canFinishNow: false };
  const g = run.graph;
  const live = run.state === 'staged' && g.phase === 'fetching';
  return {
    canStartFetch: run.state === 'previewed' && g.phase === 'listed' && (g.listed.pages > 0 || g.listed.chat),
    canResume: live && (g.paused !== null || g.backoffUntil !== null),
    canFinishNow: live && g.fetched > 0,
  };
}

/** Whether a Microsoft run is working on its own now (listing, or fetching and not paused): the screen keeps asking. */
export const isGraphBusy = (run: SaveSphereImportRun): boolean => isGraphRun(run) && run.state === 'staged' && (run.graph.phase === 'listing' || (run.graph.phase === 'fetching' && run.graph.paused === null));

// ---- The preview ------------------------------------------------------------------------------------------------------------------------------------

export interface CountRow { readonly key: string; readonly label: string; readonly value: number }

export interface SampleRowView {
  readonly key: string;
  /** Archive text: shown as data in its own list, never in a sentence. */
  readonly title: string;
  readonly typeLabel: string;
  readonly path: string;
  readonly tags: readonly string[];
  readonly flags: readonly string[];
}

export interface ImportPreviewView {
  readonly runId: string;
  readonly digest: string;
  readonly staged: readonly CountRow[];
  readonly plan: readonly CountRow[];
  readonly sample: readonly SampleRowView[];
  readonly sampleNote: string;
  readonly warnings: readonly WarningRowView[];
  readonly empty: boolean;
  readonly nothingYet: string;
  /** Set for an Anki package: the decks, the counts and what the review history becomes. */
  readonly anki: AnkiPreviewView | null;
}

const TYPE_LABELS: Readonly<Record<string, string>> = { note: 'Note', bookmark: 'Bookmark', file: 'File' };

export function toImportPreviewView(preview: SaveSphereImportRunPreview): ImportPreviewView {
  const { run, plan, types } = preview;
  const total = run.staged.items;
  return {
    runId: run.id,
    digest: preview.digest,
    staged: preview.anki !== undefined ? [{ key: 'items', label: 'Notes found', value: total }, { key: 'attachments', label: 'Media files', value: run.staged.attachments }] : [
      { key: 'items', label: 'Items found', value: total },
      { key: 'notes', label: 'Notes', value: types.notes },
      { key: 'bookmarks', label: 'Bookmarks', value: types.bookmarks },
      { key: 'files', label: 'Files', value: types.files },
      { key: 'attachments', label: 'Attachments', value: run.staged.attachments },
    ],
    plan: [
      { key: 'create', label: 'New items', value: plan.create },
      { key: 'newVersion', label: 'Items with a changed source (a new version)', value: plan.newVersion },
      { key: 'unchanged', label: 'Already imported and unchanged (skipped)', value: plan.unchanged },
    ],
    sample: preview.sample.map((item): SampleRowView => ({
      key: `${item.ordinal}`,
      title: item.title,
      typeLabel: TYPE_LABELS[item.type] ?? 'Item',
      path: item.collectionPath.join(' / '),
      tags: item.tags,
      flags: [...(item.tooLarge ? ['too large for a note, stored as a file'] : []), ...(item.attachments > 0 ? [`${item.attachments} attachment${item.attachments === 1 ? '' : 's'}`] : []), ...(item.pages === undefined ? [`${formatBytes(item.bodyBytes)} of text`] : [`${item.pages.total} page${item.pages.total === 1 ? '' : 's'}`, ...(item.pages.withoutText > 0 ? [`${item.pages.withoutText} without text (awaiting text recognition)`] : [])])],
    })),
    sampleNote: total > preview.sample.length ? `The first ${preview.sample.length} of ${total} items, in archive order.` : `All ${total} items.`,
    warnings: toWarningRows(run.warnings),
    empty: total === 0,
    nothingYet: 'Nothing has been imported yet. Nothing is searchable, synced or sent to AI until you import.',
    anki: preview.anki === undefined ? null : toAnkiPreviewView(preview.anki),
  };
}

/** Importing is offered for a previewed run with something to do that the preview still describes (the digest is the one the commit repeats). */
export function canCommitPreview(preview: ImportPreviewView | null, busy: boolean): boolean {
  if (preview === null || busy) return false;
  return !preview.empty && preview.plan[0].value + preview.plan[1].value > 0;
}

// ---- The report -------------------------------------------------------------------------------------------------------------------------------------

export interface ImportReportView {
  readonly headline: string;
  readonly counts: readonly CountRow[];
  readonly warnings: readonly WarningRowView[];
  readonly tooLarge: readonly { readonly sourceId: string; readonly title: string; readonly size: string; readonly reason: string }[];
  readonly failed: readonly { readonly sourceId: string; readonly reason: string }[];
  readonly finished: string;
}

const TOO_LARGE_WORDS: Readonly<Record<string, string>> = { 'source-too-large': 'The text is larger than a note can hold.', 'state-too-large': 'The built note would be larger than a note can hold.' };
const FAILED_WORDS: Readonly<Record<string, string>> = { 'item-failed': 'Could not be written.', 'item-invalid': 'Was not valid.', 'attachment-too-large': 'An attachment was too large.' };

/** The report: counts, closed warnings and the two short lists (identifiers and titles as data). It carries no content. */
export function toImportReportView(report: SaveSphereImportReport): ImportReportView {
  const c = report.counts;
  const headline = report.state === 'committed' ? 'The import is finished.' : report.state === 'cancelled' ? 'The import was cancelled; what was already written stays.' : report.state === 'failed' ? 'The import stopped; what was already written stays.' : 'The import is not finished yet.';
  return {
    headline,
    counts: report.anki === undefined ? [
      { key: 'staged', label: 'Items in the archive', value: c.staged },
      { key: 'created', label: 'Created', value: c.created },
      { key: 'versioned', label: 'New versions', value: c.versioned },
      { key: 'unchanged', label: 'Unchanged (skipped)', value: c.unchanged },
      { key: 'skipped', label: 'Skipped', value: c.skipped },
      { key: 'failed', label: 'Failed', value: c.failed },
      { key: 'tooLarge', label: 'Stored as files (too large for a note)', value: c.tooLarge },
      { key: 'attachments', label: 'Attachments', value: c.attachments },
    ] : [
      { key: 'staged', label: 'Notes in the package', value: c.staged },
      { key: 'created', label: 'Notes created', value: c.created },
      { key: 'versioned', label: 'Notes updated (tags, cards, media added)', value: c.versioned },
      { key: 'unchanged', label: 'Already imported and unchanged (skipped)', value: c.unchanged },
      { key: 'skipped', label: 'Skipped', value: c.skipped },
      { key: 'failed', label: 'Failed', value: c.failed },
      { key: 'decks', label: 'Deck collections', value: report.anki.decks },
      { key: 'cards', label: 'Cards created', value: report.anki.cardsCreated },
      { key: 'cardsExisting', label: 'Cards already there', value: report.anki.cardsExisting },
      { key: 'media', label: 'Media files attached', value: report.anki.mediaAttached },
      { key: 'reviews', label: 'Reviews added to the history', value: report.anki.reviewsAppended },
      { key: 'reviewsDuplicate', label: 'Reviews already in the history', value: report.anki.reviewsDuplicate },
      { key: 'replayed', label: 'Cards scheduled again from their history', value: report.anki.cardsReplayed },
    ],
    warnings: toWarningRows(report.warnings),
    tooLarge: report.tooLarge.map((row) => ({ sourceId: row.sourceId, title: row.title, size: formatBytes(row.bytes), reason: TOO_LARGE_WORDS[row.reason] ?? 'Too large for a note.' })),
    failed: report.failed.map((row) => ({ sourceId: row.sourceId, reason: FAILED_WORDS[row.reason] ?? 'Could not be imported.' })),
    finished: report.finishedAt === null ? 'Not finished' : whenText(report.finishedAt),
  };
}
