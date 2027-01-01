import { MIRROR_BASE_BODY_MAX_CHARS } from '@dude-devtools/contracts';
import type { MirrorJournalRecord } from '@dude-devtools/contracts';
import { DESKTOP_MIRROR_INCOMING_TEXT_MAX_BYTES } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { DesktopMirrorIncomingEvent, DesktopMirrorIncomingResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { MIRROR_ATTACHMENTS_DIR, MIRROR_STATE_DIR, MirrorEchoGuard, isMirrorCanvasPath, isMirrorSidecarPath, mirrorFoldKey, parseMirrorFrontMatter, splitMirrorFile } from '@dude-devtools/savesphere';
import { MirrorRefusal, createMirrorGuards } from './mirror-guard';
import type { MirrorEngine } from './mirror-engine';
import { MirrorFsError, MirrorPortError } from './mirror-ports';
import type { MirrorDirEntry, MirrorFs, MirrorGrant, MirrorJournalPort } from './mirror-ports';
import { mirrorPathRefusal } from './mirror-paths';

/**
 * The INCOMING half of the Markdown mirror (32-SS3, Milestone 920, PD-195 "Incoming" and "Deletes and conflicts"). No Electron and no `node:fs` here: everything is a port, like the outgoing engine.
 *
 * Main watches, reads and journals; it has no Yjs, so it never merges or edits a document. It turns what it sees in a granted folder into `DesktopMirrorIncomingEvent`s (the renderer decides what they mean
 * and applies them) and journals the renderer's answer (`applyResult`). READ-ONLY toward the folder except for ONE write: a conflict copy, created exclusively (`writeNew`), never over anything.
 *
 *  - `processPath` looks at one path (a live watcher event that has settled); `scan` walks the whole folder in bounded batches (the catch-up at every start, at a watcher overflow and at a wake from sleep).
 *  - Ignored: dot folders (`.savesphere`, `.git`), `_attachments`, anything that is not `.md`, temp and lock names, our own conflict copies, links, and echoes (a file whose hash is what the engine wrote).
 *  - A file over 2 MiB (PD-204) is never read: it is recorded `too-large` and never applied.
 *  - A file gone from disk becomes a `gone` event, but only for a row that is active (`written` or `needs-attention`): a file we sent to the Recycle Bin (`recycled`) or one already `gone` never trashes
 *    the item again, which is the half of the reverse-echo guard that lives here (the other half is the engine skipping a push of an item that is `gone`).
 *  - A new `.md` whose front matter carries the `savesphere_id` of a journaled item whose own file is no longer there is a RENAME (`renamed`); with the old file still there it is a copy and a new item.
 */

export const MIRROR_SCAN_BATCH = 200;
export const MIRROR_READ_CONCURRENCY = 3;
export const MIRROR_JOURNAL_SCAN_PAGE = 500;
export const MIRROR_FILES_MAX = 200_000;

export type MirrorIncomingSkip = 'excluded' | 'link' | 'echo' | 'unchanged' | 'already-conflict' | 'too-large' | 'unreadable' | 'not-utf8' | 'released' | 'no-row' | 'changed-while-reading' | 'read-only-sidecar';
export type MirrorIncomingOutcome = { readonly kind: 'queued' } | { readonly kind: 'skipped'; readonly reason: MirrorIncomingSkip } | { readonly kind: 'gone-candidate'; readonly itemId: string } | { readonly kind: 'rescan' } | { readonly kind: 'retry' };

export type MirrorIncomingDraft = Omit<DesktopMirrorIncomingEvent, 'eventId'> & { readonly readAt: number };

export class MirrorRootUnavailableError extends Error { constructor() { super('folder-unavailable'); this.name = 'MirrorRootUnavailableError'; } }

export interface MirrorIncomingDeps {
  fs: MirrorFs;
  journal: MirrorJournalPort;
  engine: MirrorEngine;
  sha256Hex(bytes: Uint8Array): string;
  now(): number;
  /** The sink of events (the service queues them). */
  emit(grant: MirrorGrant, draft: MirrorIncomingDraft): void;
  /** Whether an event for this item is already waiting or in flight (so a rename is not also reported as a delete). */
  hasPending(grantId: string, itemId: string): boolean;
  /** A new file over the size rule was seen (no row to record it on). */
  noteTooLarge(grantId: string, path: string): void;
  /** A scan leaves a file alone whose mtime is younger than this (a writer may still be at work; the live path settles it, or the scan's retry picks it up). Default 2000. */
  scanMinAgeMs?: number;
  yieldNow?(): Promise<void>;
}

export interface MirrorScanCursor {
  /** The folders still to visit (the last one is next). */
  dirs: string[];
  /** A folder that was stopped part way: how many of its notes were already looked at. */
  skip: { dir: string; count: number } | null;
  phase: 'walk' | 'gone';
  journalAfter: string | null;
  files: number;
  sawFile: boolean;
}
export interface MirrorScanContext { readonly signal: AbortSignal; onProgress?(done: number, total: number | null): void }
export interface MirrorScanSummary { complete: boolean; cursor: MirrorScanCursor | null; retry: number; queued: number }

const CONFLICT_COPY = / \(conflict [^()]* \d{4}-\d{2}-\d{2} \d{4}(?: \d+)?\)\.md$/i;
const TEMP_NAME = /^(?:~\$|\.~lock\.|\.#)|~$|\.(?:tmp|part|crdownload|swp|swx|bak)$/i;
const ACTIVE: ReadonlySet<string> = new Set(['written', 'needs-attention']);
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Whether a relative path is a file the incoming side looks at: a `.md` outside dot folders and `_attachments`, not a temp, lock or conflict-copy name. */
export function isIncomingCandidate(rel: string): boolean {
  if (mirrorPathRefusal(rel) !== null) return false;
  const segments = rel.split('/');
  const name = segments[segments.length - 1] as string;
  if (!name.toLowerCase().endsWith('.md') || name.length <= 3) return false;
  for (const segment of segments) {
    if (segment.startsWith('.')) return false; // a dot folder or a hidden file
  }
  if (segments[0]!.toLowerCase() === MIRROR_ATTACHMENTS_DIR || segments[0]!.toLowerCase() === MIRROR_STATE_DIR) return false;
  return !TEMP_NAME.test(name) && !CONFLICT_COPY.test(name);
}

/** Whether a directory name is entered by the scan. */
export const isIncomingFolder = (name: string, depth: number): boolean => !name.startsWith('.') && !(depth === 0 && name.toLowerCase() === MIRROR_ATTACHMENTS_DIR);

export function createMirrorIncoming(deps: MirrorIncomingDeps) {
  const { fs, journal, engine } = deps;
  const guards = createMirrorGuards(fs);
  const scanMinAgeMs = deps.scanMinAgeMs ?? 2000;
  const yieldNow = deps.yieldNow ?? ((): Promise<void> => new Promise((resolve) => setImmediate(resolve)));

  // ---- one file ----------------------------------------------------------------------------------------------------------------------

  /** Reads a file we decided to report. Null (with a reason) when it must not be applied. */
  async function readFor(abs: string, expectHash: string): Promise<{ text: string; hash: string } | { skip: MirrorIncomingSkip } | 'retry'> {
    let bytes: Uint8Array | null;
    try { bytes = await fs.readFile(abs, DESKTOP_MIRROR_INCOMING_TEXT_MAX_BYTES); } catch (error) {
      if (error instanceof MirrorFsError && error.code === 'locked') return 'retry';
      return error instanceof MirrorFsError && error.code === 'missing' ? 'retry' : { skip: 'unreadable' };
    }
    if (bytes === null) return { skip: 'too-large' };
    const hash = deps.sha256Hex(bytes);
    if (hash !== expectHash) return 'retry'; // a writer is still at work: the next settle looks again
    try { return { text: decoder.decode(bytes), hash }; } catch { return { skip: 'not-utf8' }; }
  }

  async function noteTooLarge(grant: MirrorGrant, rel: string, row: MirrorJournalRecord | null): Promise<void> {
    if (row !== null && ACTIVE.has(row.state)) {
      if (!(row.state === 'needs-attention' && row.reason === 'too-large')) await journal.record(grant.id, [{ ...row, state: 'needs-attention', reason: 'too-large' }]);
    } else if (row === null) deps.noteTooLarge(grant.id, rel);
  }

  /** Whether the item was moved to the vault or permanently removed: its files are then never read back into the library. */
  const isRemoved = async (itemId: string): Promise<boolean> => (await journal.removedAmong([itemId])).length > 0;

  /** The decision for a file that exists, given its journal row (or none). */
  async function decideFile(grant: MirrorGrant, rel: string, abs: string, size: number, row: MirrorJournalRecord | null): Promise<MirrorIncomingOutcome> {
    if (size > DESKTOP_MIRROR_INCOMING_TEXT_MAX_BYTES) { await noteTooLarge(grant, rel, row); return { kind: 'skipped', reason: 'too-large' }; }
    let hash: string;
    try { hash = (await fs.hashFile(abs)).sha256; } catch (error) { return error instanceof MirrorFsError && error.code === 'locked' ? { kind: 'retry' } : { kind: 'skipped', reason: 'unreadable' }; }
    if (engine.echo(grant.id).isEcho(rel, hash)) return { kind: 'skipped', reason: 'echo' };
    if (row !== null) {
      if (row.state === 'released' || row.reason === 'removed-kept' || (await isRemoved(row.itemId))) return { kind: 'skipped', reason: 'released' };
      const sameFile = mirrorFoldKey(row.path) === mirrorFoldKey(rel);
      if (sameFile && row.textHash === hash && (row.state === 'written' || row.state === 'needs-attention')) return { kind: 'skipped', reason: 'unchanged' };
      if (sameFile && row.state === 'needs-attention' && row.reason === 'conflict' && row.conflictHash === hash) return { kind: 'skipped', reason: 'already-conflict' };
    }
    const read = await readFor(abs, hash);
    if (read === 'retry') return { kind: 'retry' };
    if ('skip' in read) return { kind: 'skipped', reason: read.skip };
    const readAt = deps.now();
    if (row !== null) {
      deps.emit(grant, { grantId: grant.id, kind: 'changed', path: rel, oldPath: null, itemId: row.itemId, journalState: row.state, fileText: read.text, fileHash: read.hash, baseBody: row.baseBody ?? null, frontMatterRaw: row.frontMatterRaw, readAt });
      return { kind: 'queued' };
    }
    // a file the journal does not know: a rename, or a copy, or a new item
    const split = splitMirrorFile(read.text);
    let claimed: MirrorJournalRecord | null = null;
    if (split.frontMatterRaw !== null) {
      const parsed = parseMirrorFrontMatter(split.frontMatterRaw);
      const id = parsed.ok ? parsed.fields.savesphereId : undefined;
      if (id !== undefined) {
        if (row === null && (await isRemoved(id))) return { kind: 'skipped', reason: 'released' };
        const found = (await journal.lookup(grant.id, [id], { withBase: true }))[0] ?? null;
        if (found !== null && mirrorFoldKey(found.path) !== mirrorFoldKey(rel) && !deps.hasPending(grant.id, found.itemId)) {
          const oldAbs = guards.absOf(grant, found.path);
          if ((await fs.lstat(oldAbs)) === null) claimed = found;
        }
      }
    }
    if (claimed !== null) {
      deps.emit(grant, { grantId: grant.id, kind: 'renamed', path: rel, oldPath: claimed.path, itemId: claimed.itemId, journalState: claimed.state, fileText: read.text, fileHash: read.hash, baseBody: claimed.baseBody ?? null, frontMatterRaw: claimed.frontMatterRaw, readAt });
    } else {
      deps.emit(grant, { grantId: grant.id, kind: 'new', path: rel, oldPath: null, itemId: null, journalState: null, fileText: read.text, fileHash: read.hash, baseBody: null, frontMatterRaw: null, readAt });
    }
    return { kind: 'queued' };
  }

  function missing(row: MirrorJournalRecord | null): MirrorIncomingOutcome {
    if (row === null) return { kind: 'skipped', reason: 'no-row' };
    // a file we sent to the Recycle Bin, one that is already gone, one released from the mirror: nothing to do (the reverse-echo guard)
    if (!ACTIVE.has(row.state) || row.reason === 'removed-kept') return { kind: 'skipped', reason: 'unchanged' };
    return { kind: 'gone-candidate', itemId: row.itemId };
  }

  /** A live path (the watcher reported it and it has settled). */
  async function processPath(grant: MirrorGrant, rel: string): Promise<MirrorIncomingOutcome> {
    try {
      // an ink or image SVG the mirror wrote is read-only: an edit to it is never read, applied or journaled (the next push puts the document's version back)
      if (isMirrorSidecarPath(rel)) return { kind: 'skipped', reason: 'read-only-sidecar' };
      if (!isIncomingCandidate(rel)) {
        // a folder that vanished or moved takes its notes with it: only a full scan can tell which
        const last = rel.split('/').pop() as string;
        if (!last.includes('.') && !last.startsWith('.') && (await fs.lstat(guards.absOf(grant, rel))) === null) return { kind: 'rescan' };
        return { kind: 'skipped', reason: 'excluded' };
      }
      const abs = guards.absOf(grant, rel);
      await guards.rootCheck(grant);
      await guards.chainCheck(grant, rel);
      const stat = await fs.lstat(abs);
      const row = await journal.lookupPath(grant.id, rel);
      if (stat === null) return missing(row);
      if (stat.kind !== 'file') return { kind: 'skipped', reason: 'link' };
      return await decideFile(grant, rel, abs, stat.size, row);
    } catch (error) {
      if (error instanceof MirrorPortError) throw error;
      if (error instanceof MirrorRefusal) {
        if (error.reason === 'folder-unavailable') throw new MirrorRootUnavailableError();
        return { kind: 'skipped', reason: 'link' };
      }
      return { kind: 'skipped', reason: 'unreadable' };
    }
  }

  /** A `gone-candidate` that stayed missing for the grace period: re-checks everything, then reports it. */
  async function confirmGone(grant: MirrorGrant, rel: string): Promise<boolean> {
    if (!isIncomingCandidate(rel)) return false;
    const abs = guards.absOf(grant, rel);
    await guards.rootCheck(grant);
    const row = await journal.lookupPath(grant.id, rel);
    if (row === null || !ACTIVE.has(row.state) || row.reason === 'removed-kept' || deps.hasPending(grant.id, row.itemId)) return false;
    if (await isRemoved(row.itemId)) return false;
    if ((await fs.lstat(abs)) !== null) return false;
    deps.emit(grant, { grantId: grant.id, kind: 'gone', path: row.path, oldPath: null, itemId: row.itemId, journalState: row.state, fileText: null, fileHash: null, baseBody: null, frontMatterRaw: null, readAt: deps.now() });
    return true;
  }

  // ---- the catch-up scan -----------------------------------------------------------------------------------------------------------------

  async function processBatch(grant: MirrorGrant, rels: readonly string[], summary: { retry: number; queued: number }): Promise<void> {
    const rows = await journal.lookupPaths(grant.id, rels);
    const byKey = new Map(rows.map((r) => [mirrorFoldKey(r.path), r] as const));
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        if (index >= rels.length) return;
        const rel = rels[index] as string;
        try {
          const stat = await fs.lstat(guards.absOf(grant, rel));
          if (stat === null || stat.kind !== 'file') continue;
          if (deps.now() - stat.mtimeMs < scanMinAgeMs) { summary.retry += 1; continue; } // too fresh to tell a finished save from one in progress
          const outcome = await decideFile(grant, rel, guards.absOf(grant, rel), stat.size, byKey.get(mirrorFoldKey(rel)) ?? null);
          if (outcome.kind === 'queued') summary.queued += 1;
          else if (outcome.kind === 'retry') summary.retry += 1;
        } catch (error) { if (error instanceof MirrorPortError) throw error; summary.retry += 1; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MIRROR_READ_CONCURRENCY, rels.length) }, worker));
  }

  /**
   * Walks the folder in batches of at most 200 files (one journal lookup per batch, at most 3 files read at once, the event loop yielded between batches), then looks at every active journal row whose
   * file is gone. A `cursor` (the folders still to visit, then the journal position) lets an aborted scan resume without repeating a file. An unreadable folder root is an error (an unplugged drive,
   * a dropped share) and a walk that saw no file at all marks nothing gone.
   */
  async function scan(grant: MirrorGrant, ctx: MirrorScanContext, resume: MirrorScanCursor | null): Promise<MirrorScanSummary> {
    const root = await fs.lstat(grant.root).catch(() => null);
    if (root === null || root.kind !== 'dir') throw new MirrorRootUnavailableError();
    const cursor: MirrorScanCursor = resume ?? { dirs: [''], skip: null, phase: 'walk', journalAfter: null, files: 0, sawFile: false };
    const summary = { retry: 0, queued: 0 };
    const aborted = (): boolean => ctx.signal.aborted;
    let batch: string[] = [];

    const flush = async (): Promise<void> => {
      if (batch.length === 0) return;
      const rels = batch;
      batch = [];
      await processBatch(grant, rels, summary);
      cursor.files += rels.length;
      ctx.onProgress?.(cursor.files, null);
      await yieldNow();
    };

    if (cursor.phase === 'walk') {
      while (cursor.dirs.length > 0 && !aborted() && cursor.files < MIRROR_FILES_MAX) {
        const dir = cursor.dirs[cursor.dirs.length - 1] as string;
        let entries: MirrorDirEntry[];
        try {
          await guards.chainCheck(grant, dir === '' ? 'x' : `${dir}/x`);
          entries = await fs.readdir(dir === '' ? grant.root : guards.absOf(grant, dir));
        } catch (error) {
          if (error instanceof MirrorPortError) throw error;
          if (dir === '') throw new MirrorRootUnavailableError();
          cursor.dirs.pop(); // vanished, unreadable or a link: skip this folder
          continue;
        }
        const depth = dir === '' ? 0 : dir.split('/').length;
        const skip = cursor.skip !== null && cursor.skip.dir === dir ? cursor.skip.count : 0;
        cursor.skip = null;
        const subfolders: string[] = [];
        let seenInDir = 0;
        for (const entry of entries) {
          const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
          if (entry.kind === 'dir') { if (isIncomingFolder(entry.name, depth)) subfolders.push(rel); }
          else if (entry.kind === 'file' && isIncomingCandidate(rel)) {
            seenInDir += 1;
            if (seenInDir <= skip) continue;
            cursor.sawFile = true;
            batch.push(rel);
            if (batch.length >= MIRROR_SCAN_BATCH) {
              await flush();
              if (aborted()) { cursor.skip = { dir, count: seenInDir }; return { complete: false, cursor, ...summary }; } // this folder stays next, resumed after the notes already looked at
            }
          }
        }
        cursor.dirs.pop();
        for (const sub of subfolders) cursor.dirs.push(sub);
      }
      await flush();
      if (aborted() || cursor.dirs.length > 0) return { complete: false, cursor, ...summary };
      cursor.phase = 'gone';
      cursor.journalAfter = null;
    }

    // phase two: active rows whose file is no longer there
    if (cursor.sawFile || cursor.files > 0) {
      for (;;) {
        if (aborted()) return { complete: false, cursor, ...summary };
        const page = await journal.page(grant.id, cursor.journalAfter, MIRROR_JOURNAL_SCAN_PAGE);
        for (const row of page.entries) {
          // a canvas's files are read-only copies: a missing one is not the owner deleting the canvas (the next push writes it again)
          if (!ACTIVE.has(row.state) || isMirrorCanvasPath(row.path) || deps.hasPending(grant.id, row.itemId)) continue;
          try {
            const abs = guards.absOf(grant, row.path);
            await guards.chainCheck(grant, row.path);
            if ((await fs.lstat(abs)) === null) { if (await confirmGone(grant, row.path)) summary.queued += 1; }
          } catch (error) { if (error instanceof MirrorPortError) throw error; /* a row whose path is refused is left alone */ }
        }
        cursor.journalAfter = page.next;
        await yieldNow();
        if (page.next === null) break;
      }
    }
    return { complete: true, cursor: null, ...summary };
  }

  // ---- what the renderer did ---------------------------------------------------------------------------------------------------------------

  const fitBase = (base: string): string | null => (base.length <= MIRROR_BASE_BODY_MAX_CHARS ? base : null);

  /**
   * Journals the renderer's answer to one event. `applied` and `created` record the FILE's hash as the written one (the file already holds the text; nothing is written back) with the file's body as the
   * new merge base: a merge result that differs from the file reaches the file through the ordinary outgoing push of the changed document. `conflict` writes the file's text beside it as
   * `<name> (conflict <device> <time>).md` (exclusive create, re-checked against the hash that was read) and changes neither the file nor the item. `trashed` marks the row `gone`.
   */
  async function applyResult(grant: MirrorGrant, pending: MirrorIncomingDraft, result: DesktopMirrorIncomingResult): Promise<'done' | 'retry'> {
    const prev = pending.itemId === null ? null : (await journal.lookup(grant.id, [pending.itemId]))[0] ?? null;
    const writtenAt = pending.readAt;
    if (pending.itemId !== null && (await isRemoved(pending.itemId))) return 'done'; // removed while the event waited: nothing is journaled over the removal
    switch (result.outcome) {
      case 'applied':
      case 'created': {
        if (pending.fileHash === null) return 'done';
        if (pending.kind === 'renamed' && pending.oldPath !== null) engine.echo(grant.id).rename(pending.oldPath, pending.path);
        await journal.record(grant.id, [{
          itemId: result.itemId, path: pending.path, textHash: pending.fileHash, frontMatterRaw: result.frontMatterRaw, writtenAt, state: 'written', reason: result.warning ?? null, conflictPath: null, conflictHash: null, baseBody: fitBase(result.base),
        }]);
        return 'done';
      }
      case 'trashed': {
        if (prev === null) return 'done';
        engine.echo(grant.id).forget(prev.path);
        await journal.record(grant.id, [{ ...prev, state: 'gone', reason: null, conflictPath: null, conflictHash: null }]);
        return 'done';
      }
      case 'conflict': {
        if (prev === null || pending.fileHash === null) return 'done';
        const { absOf, chainCheck, writeSibling } = engine.toolkit;
        try {
          await chainCheck(grant, pending.path);
          const bytes = await fs.readFile(absOf(grant, pending.path), DESKTOP_MIRROR_INCOMING_TEXT_MAX_BYTES);
          if (bytes === null || deps.sha256Hex(bytes) !== pending.fileHash) return 'retry'; // it changed again: the next event decides
          const sibling = await writeSibling(grant, pending.path, bytes);
          await journal.record(grant.id, [{ ...prev, state: 'needs-attention', reason: 'conflict', conflictPath: sibling, conflictHash: pending.fileHash }]);
        } catch (error) {
          if (error instanceof MirrorPortError) throw error;
          return 'retry';
        }
        return 'done';
      }
      case 'refused': {
        if (result.reason === 'too-large') await noteTooLarge(grant, pending.path, prev);
        return 'done';
      }
      case 'retry': return 'retry';
      case 'ignored': return 'done';
    }
  }

  /** Whether a `gone` or `renamed` event is still true right before it is handed out (the engine may have moved the file, the file may be back). */
  async function stillHolds(grant: MirrorGrant, draft: MirrorIncomingDraft): Promise<boolean> {
    if (draft.itemId === null) return true;
    const row = (await journal.lookup(grant.id, [draft.itemId]))[0] ?? null;
    if (row === null) return false;
    if (draft.kind === 'gone') return ACTIVE.has(row.state) && (await fs.lstat(guards.absOf(grant, row.path))) === null;
    if (draft.kind === 'renamed') return draft.oldPath !== null && (await fs.lstat(guards.absOf(grant, draft.oldPath))) === null && (await fs.lstat(guards.absOf(grant, draft.path))) !== null;
    return true;
  }

  return { processPath, confirmGone, scan, applyResult, stillHolds };
}

export type MirrorIncoming = ReturnType<typeof createMirrorIncoming>;
