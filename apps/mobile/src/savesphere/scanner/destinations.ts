import { validateImageFile } from '@dude-devtools/savesphere/image-file';
import { createErrorMessage } from '../capture/screen-model';
import type { CaptureDraft } from '../capture/store';
import { attachmentName, classifyAttachError, type NoteAttachDeps } from '../note-attach/model';
import { ABANDONED_SCAN_AGE_MS, HEAD_BYTES, PENDING_FILE, PENDING_VERSION, isScanId, parseManifest, pendingCount, serializeManifest, type PendingManifest, type PendingPage, type ScanFs } from './pending';
import { pageCountText, type ScanAnswer } from './model';

/**
 * The two destinations of a scan (32-SS4, Milestone 981, PD-228) over ports, so a node spec runs the whole flow:
 *
 * - **New PDF item** (`saveScanAsPdfItem`): the scan's PDF is handed to the 32-SS3 file capture queue, which copies it into its own folder and acknowledges only when the bytes are safe; the
 *   WorkManager upload job then sends it (offline too) and it lands in the inbox as a `file` item (PD-183). The Hub OCRs it later (PD-230); nothing here is OCR-specific.
 * - **Add to this note** (`addScanToNote`): every page is checked as an image (PD-236), hashed, recorded in a `pending.json`, placed in the open note at once as an `image` node keyed by its SHA-256
 *   (a pending image: it shows its alt text until the attachment row syncs) and uploaded as an attachment of the note through the Milestone 972 path. A page the Hub cannot take now stays on this phone
 *   and `drainPendingScanPages` finishes it on a later pass.
 *
 * A completed scan is never lost silently: its private files are deleted only after the capture queue holds the PDF, or after a page is uploaded. A failure leaves them and says so; the sheet's
 * Discard is the owner's own choice.
 */
export type DestinationOutcome =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string };

const two = (n: number): string => String(n).padStart(2, '0');
/** `2026-12-11 14.30`: the scan's local date and time, in a form every file system keeps. */
export function scanStamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
}

// ---- New PDF item ---------------------------------------------------------------------------------------------------------------------------------

export interface NewPdfDeps {
  /** `getCaptureQueueStore().create`: copies the file into the queue and resolves when its bytes are safe; rejects with the queue's own error. */
  createCapture(draft: CaptureDraft): Promise<unknown>;
  /** Tells the queue's listeners and schedules the upload (never throws). */
  afterQueued(): void;
  discardScan(scanId: string): Promise<void>;
  now(): number;
}

/** A scan delivered twice while its first delivery is still running (a double tap, a replayed result) shares that one run: two runs would queue two PDFs or place the pages twice. A finished run is forgotten, so a failed one can be retried. */
const inFlight = new Map<string, Promise<unknown>>();
function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running !== undefined) return running;
  const started: Promise<T> = run().finally(() => { if (inFlight.get(key) === started) inFlight.delete(key); });
  inFlight.set(key, started);
  return started;
}

export const SCAN_PDF_QUEUED = 'Saved on this phone as a PDF. It uploads when your Hub can be reached and then waits in your inbox.';

export function saveScanAsPdfItem(deps: NewPdfDeps, answer: ScanAnswer): Promise<DestinationOutcome> {
  if (answer.pdf === null || answer.scanId === null) return Promise.resolve({ ok: false, message: 'This scan has no PDF. Choose another destination.' });
  const { scanId, pdf } = answer;
  return once(`pdf:${scanId}`, () => queueScanPdf(deps, scanId, pdf));
}

async function queueScanPdf(deps: NewPdfDeps, scanId: string, pdf: string): Promise<DestinationOutcome> {
  const stamp = scanStamp(deps.now());
  try {
    await deps.createCapture({ title: `Scan ${stamp}`, files: [{ sourceUri: `file://${pdf}`, name: `Scan ${stamp}.pdf`, mime: 'application/pdf' }] });
  } catch (error) {
    // The scan stays on the phone: the sheet offers the choice again.
    return { ok: false, message: createErrorMessage(error) };
  }
  try { deps.afterQueued(); } catch { /* the job also runs when the app next opens */ }
  // The queue holds the bytes now; a failed cleanup must not turn this into a failure (a retry would queue the PDF twice). The sweep removes a leftover directory after a day.
  try { await deps.discardScan(scanId); } catch { /* swept later */ }
  return { ok: true, message: SCAN_PDF_QUEUED };
}

// ---- Add to this note ------------------------------------------------------------------------------------------------------------------------------

export interface NotePagesDeps {
  readonly fs: ScanFs;
  /** The Milestone 972 upload and attach ports. */
  readonly attach: Pick<NoteAttachDeps, 'upload' | 'addAttachment'>;
  /** Puts one `image` node per page at the caret of the open note; false when the note is not open and editable (nothing was placed). */
  place(pages: readonly { readonly sha256: string; readonly alt: string }[]): boolean;
  now(): number;
}

export const NOTE_PAGES_MESSAGES = {
  notOpen: 'This note is not open for editing, so the pages could not be placed. Open the note again, or choose New PDF item.',
  unreadable: 'A scanned page could not be read. Scan again.',
  tooMany: 'A scan has more pages than a note takes at once.',
  notConnected: 'This phone is not connected to a Hub, so the pages will upload after it is.',
} as const;

const jpegName = (stamp: string, index: number): string => attachmentName(`Scan ${stamp} page ${index + 1}.jpg`, `scan-page-${index + 1}.jpg`);

export function addScanToNote(deps: NotePagesDeps, itemId: string, answer: ScanAnswer): Promise<DestinationOutcome & { readonly pending?: number }> {
  if (answer.scanId === null || answer.pages.length === 0) return Promise.resolve({ ok: false, message: 'This scan has no pages. Choose New PDF item.' });
  if (answer.pages.length > 20) return Promise.resolve({ ok: false, message: NOTE_PAGES_MESSAGES.tooMany });
  const scanId = answer.scanId;
  return once(`note:${scanId}`, () => addPagesToNote(deps, itemId, scanId, answer));
}

async function addPagesToNote(deps: NotePagesDeps, itemId: string, scanId: string, answer: ScanAnswer): Promise<DestinationOutcome & { readonly pending?: number }> {
  const { fs } = deps;
  // A scan that is already recorded was placed once (the record is written before the placing and removed again when the note refused it): a second delivery places and uploads nothing.
  const recorded = parseManifest(await fs.readManifest(scanId).catch(() => null));
  if (recorded !== null) return { ok: true, pending: pendingCount(recorded), message: `${pageCountText(recorded.pages.length)} already added to the note.` };
  const stamp = scanStamp(deps.now());
  const pages: PendingPage[] = [];
  for (const [index, path] of answer.pages.entries()) {
    const file = `page-${String(index + 1).padStart(3, '0')}.jpg`;
    const uri = await fs.uriOf(scanId, file);
    if (!path.endsWith(`/${scanId}/${file}`)) return { ok: false, message: NOTE_PAGES_MESSAGES.unreadable };
    let size: number | null;
    let head: Uint8Array;
    try { size = await fs.size(uri); head = size === null ? new Uint8Array(0) : await fs.head(uri, Math.min(size, HEAD_BYTES)); } catch { return { ok: false, message: NOTE_PAGES_MESSAGES.unreadable }; }
    if (size === null || size < 1) return { ok: false, message: NOTE_PAGES_MESSAGES.unreadable };
    // The PD-236 limits (50 MiB, 10,000 px a side, 40 MP) from the bytes of the header; the scanner's pages are JPEG, and the stored type is the one the bytes have.
    const check = validateImageFile({ name: file, size, type: 'image/jpeg' }, head);
    if (!check.ok) return { ok: false, message: check.message };
    let sha256: string | null;
    try { sha256 = await fs.sha256(uri, size); } catch { sha256 = null; }
    if (sha256 === null) return { ok: false, message: NOTE_PAGES_MESSAGES.unreadable };
    pages.push({ file, name: jpegName(stamp, index), size, sha256, alt: `Scanned page ${index + 1}`, state: 'waiting' });
  }
  const manifest: PendingManifest = { version: PENDING_VERSION, itemId, createdAt: deps.now(), pages };
  // The record first: from here a crash or a kill leaves a scan that the next pass uploads, never one that is forgotten.
  try { await fs.writeManifest(scanId, serializeManifest(manifest)); } catch { return { ok: false, message: 'The scan could not be recorded on this phone. Check its free space and try again.' }; }
  if (!deps.place(pages.map(page => ({ sha256: page.sha256, alt: page.alt })))) {
    try { await fs.removeFile(scanId, PENDING_FILE); } catch { /* the directory sweep removes a leftover manifest only with its pages */ }
    return { ok: false, message: NOTE_PAGES_MESSAGES.notOpen };
  }
  const result = await drainPendingScanPages({ fs, attach: deps.attach, now: deps.now }, scanId);
  const waiting = pages.length - result.uploaded - result.refused;
  if (result.refused > 0) return { ok: true, pending: waiting, message: `${pageCountText(pages.length)} placed in the note. Your Hub did not accept ${result.refused === 1 ? 'one page' : `${result.refused} pages`}; the ${result.refused === 1 ? 'picture' : 'pictures'} will show as text only.` };
  if (waiting > 0) return { ok: true, pending: waiting, message: `${pageCountText(pages.length)} placed in the note. ${waiting === pages.length ? 'They are' : `${waiting} ${waiting === 1 ? 'is' : 'are'}`} waiting on this phone and will upload when your Hub can be reached.` };
  return { ok: true, pending: 0, message: `${pageCountText(pages.length)} added to the note.` };
}

export interface DrainResult {
  readonly uploaded: number;
  readonly waiting: number;
  readonly refused: number;
  /** No Hub is paired: nothing was tried. */
  readonly notConnected: boolean;
}

/** The passes run one after the other, in the order asked (two uploaders of the same scan would attach every page twice). */
let tail: Promise<unknown> = Promise.resolve();

/**
 * Uploads every waiting page of the recorded scans (or of one scan) as an attachment of its note through the Milestone 972 path. One pass at a time per process (a pass asked for while another runs waits for it). A page the Hub refuses (a 4xx) is
 * marked `refused` and never retried by itself; a transient failure (offline, a timeout) ends the pass and leaves the rest waiting. A page's file goes only after the Hub took it, and a scan's
 * directory only when every page is uploaded. A page sent again after a lost response answers the attachment already there (the same bytes and name, Milestone 1089).
 */
export function drainPendingScanPages(deps: { readonly fs: ScanFs; readonly attach: Pick<NoteAttachDeps, 'upload' | 'addAttachment'>; readonly now: () => number }, only?: string): Promise<DrainResult> {
  const next = tail.then(() => drainNow(deps, only));
  tail = next.catch(() => undefined);
  return next;
}

async function drainNow(deps: { readonly fs: ScanFs; readonly attach: Pick<NoteAttachDeps, 'upload' | 'addAttachment'> }, only?: string): Promise<DrainResult> {
  const { fs, attach } = deps;
  let uploaded = 0;
  let refused = 0;
  let waiting = 0;
  let notConnected = false;
  let stop = false;
  let ids: string[];
  try { ids = only === undefined ? await fs.list() : [only]; } catch { return { uploaded, waiting, refused, notConnected }; }
  for (const scanId of ids) {
    if (!isScanId(scanId)) continue;
    let manifest = parseManifest(await fs.readManifest(scanId).catch(() => null));
    if (manifest === null) continue;
    for (const [index, page] of manifest.pages.entries()) {
      if (page.state !== 'waiting') { if (page.state === 'refused') refused += 1; continue; }
      if (stop) { waiting += 1; continue; }
      let state: PendingPage['state'] = 'waiting';
      let alreadyTaken = false;
      try {
        const uri = await fs.uriOf(scanId, page.file);
        // A page's file is removed only after the Hub took the page, so a waiting page with no file is one whose manifest write was lost: it is done, and trying to upload a missing file would fail forever and block every pass behind it.
        if (await fs.size(uri).catch(() => undefined) === null) { state = 'uploaded'; alreadyTaken = true; } else {
          const upload = await attach.upload({ uri, size: page.size, name: page.name, mime: 'image/jpeg' });
          await attach.addAttachment(manifest.itemId, { uploadId: upload.uploadId, name: page.name, mediaType: 'image/jpeg', role: 'attachment' });
          state = 'uploaded';
        }
      } catch (error) {
        const kind = classifyAttachError(error);
        if (kind === 'refused') state = 'refused';
        else { stop = true; notConnected = kind === 'not-enrolled'; }
      }
      if (state === 'waiting') { waiting += 1; continue; }
      manifest = { ...manifest, pages: manifest.pages.map((p, i) => (i === index ? { ...p, state } : p)) };
      try { await fs.writeManifest(scanId, serializeManifest(manifest)); } catch { /* the page is uploaded; a stale manifest would upload it once more, which the next pass would only do if this write fails again */ }
      if (state === 'uploaded') { if (!alreadyTaken) uploaded += 1; await fs.removeFile(scanId, page.file).catch(() => undefined); } else refused += 1;
    }
    // Every page the Hub took: nothing is left to keep.
    if (manifest.pages.every(page => page.state === 'uploaded')) await fs.removeScan(scanId).catch(() => undefined);
  }
  return { uploaded, waiting, refused, notConnected };
}

/** How many scanned pages wait on this phone for the Hub, across every recorded scan (a note screen's "N pages waiting" line). */
export async function countWaitingScanPages(fs: ScanFs): Promise<number> {
  let total = 0;
  try {
    for (const scanId of await fs.list()) {
      if (!isScanId(scanId)) continue;
      const manifest = parseManifest(await fs.readManifest(scanId).catch(() => null));
      if (manifest !== null) total += pendingCount(manifest);
    }
  } catch { return total; }
  return total;
}

/**
 * Removes what nothing waits for: a scan directory with no readable manifest that is more than a day old (a scan nobody saved, or one whose app was killed before the choice) and a recorded
 * scan whose pages are all uploaded. A scan with a waiting or refused page, and any directory younger than a day, stays.
 */
export async function sweepScans(fs: ScanFs): Promise<number> {
  let removed = 0;
  try {
    for (const scanId of await fs.list()) {
      if (!isScanId(scanId)) continue;
      const manifest = parseManifest(await fs.readManifest(scanId).catch(() => null));
      if (manifest !== null) {
        if (manifest.pages.every(page => page.state === 'uploaded')) { await fs.removeScan(scanId); removed += 1; }
        continue;
      }
      const age = await fs.ageMs(scanId);
      if (age !== null && age > ABANDONED_SCAN_AGE_MS) { await fs.removeScan(scanId); removed += 1; }
    }
  } catch { /* the next sweep tries again */ }
  return removed;
}
