import { MIRROR_BASE_BODY_MAX_CHARS } from '@dude-devtools/contracts';
import type { MirrorJournalFile, MirrorJournalReason, MirrorJournalRecord, MirrorRemovedRecord } from '@dude-devtools/contracts';
import type { DesktopMirrorPushPayload } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import {
  MIRROR_STATE_DIR, MirrorEchoGuard, blobLinksToMirrorPaths, composeMirrorFile, emitMirrorFrontMatter, inkLinksToMirrorPaths, isMirrorCanvasPath, isVaultItemType, mirrorContentHash, mirrorFoldKey, mirrorInkSidecarPath,
  planMirrorLayout, shortIdOf,
} from '@dude-devtools/savesphere';
import type { MirrorFilePlan, MirrorNotebook } from '@dude-devtools/savesphere';
import { MirrorRefusal, createMirrorGuards } from './mirror-guard';
import { MIRROR_TEMP_DIR, conflictFileName, mirrorParents } from './mirror-paths';
import { MirrorFsError, MirrorPortError } from './mirror-ports';
import type { MirrorAttachmentSource, MirrorFs, MirrorGrant, MirrorJournalPort, MirrorTrashPort } from './mirror-ports';

/**
 * The outgoing half of the Markdown mirror (32-SS3, Milestone 919 part B, PD-195): turns one changed SaveSphere item into a file under the granted folder. The engine imports neither Electron nor
 * `node:fs`; everything it touches is a port (`mirror-ports.ts`). Milestone 920 adds the incoming side on the same ports and the same `MirrorEchoGuard`.
 *
 * What it guarantees, each pinned by `mirror-engine.spec.ts` and the hostile-path specs:
 *  - **Never overwrites what it did not write.** A file is replaced only when its current SHA-256 equals the hash the journal recorded for it, re-checked right before the rename (the window between that check and
 *    `rename` is the one a plain `rename` cannot close; it is recorded as a limitation). A path that is occupied by something the journal does not know, or a file somebody edited since we wrote it, gets a
 *    conflict-safe sibling `<name> (conflict <device> <time>).md` and the item is flagged `needs-attention`; the original is untouched and the incoming side (920) decides what the edit means.
 *  - **Moves, never deletes.** A renamed or re-filed item is moved inside the folder (`rename`). A trashed item's file goes to the Windows Recycle Bin through `MirrorTrashPort`; when that is unavailable
 *    the push is refused with `recycle-unavailable`.
 *  - **One permanent delete** (`remove`, Milestone 1116): an item moved to the vault or permanently removed has its copies deleted for good (the Recycle Bin would keep the plaintext). Only files the journal says the mirror
 *    wrote, only while each still holds exactly what was written; anything else stays and is reported as `removed-kept`.
 *  - **Atomic.** Content is written to a private temp file under `.savesphere/tmp` and renamed into place (same volume), so a reader never sees half a file.
 *  - **Contained.** Every path is validated (`mirrorPathRefusal`), resolved by `resolveInRoot` (rejects `..`, drive-relative and absolute input) and checked directory by directory for links and junctions
 *    before anything is written; the mirror never touches anything outside its folder. The vault is never mirrored (`isVaultItemType`, and only notes, bookmarks, canvases and file items have a layout).
 *  - **Canvases (32-SS4, Milestone 990, PD-233) are read-only copies.** A canvas item is two files, `<title> [<id>].canvas.svg` and `.canvas.json`, written like the ink sidecars: a file that differs is replaced by the
 *    canvas's version (atomically, only over the exact bytes just read), an outside edit is counted and logged and never read back, a link or a directory in the way is left alone. The SVG is journaled so a rename moves both
 *    files and a trashed canvas sends both to the Recycle Bin; the incoming side never reads either and never treats a deleted one as the owner deleting the canvas (the next push writes it again).
 *  - **Echo suppression.** The hash of every text written is remembered (`MirrorEchoGuard`) and journaled, so the watcher event the write itself causes is recognised.
 */

export type MirrorEngineOutcome = 'written' | 'unchanged' | 'moved' | 'recycled' | 'released' | 'skipped' | 'needs-attention' | 'refused';
export type MirrorEngineReason = MirrorJournalReason | 'not-mirrored' | 'out-of-scope' | 'path-refused' | 'link-in-path' | 'too-large' | 'write-failed' | 'folder-unavailable' | 'invalid';
/** What happened to the SVG sidecars of a push (Milestone 969, PD-223): they are read-only copies, so a file somebody edited is put back and counted, never read. */
export interface MirrorSidecarStats { written: number; replaced: number; editsIgnored: number }
export interface MirrorEngineResult { readonly outcome: MirrorEngineOutcome; readonly reason?: MirrorEngineReason; readonly sidecars?: Readonly<MirrorSidecarStats> }
export interface MirrorRemovalResult { readonly outcome: 'removed' | 'needs-attention' | 'refused'; readonly reason?: MirrorEngineReason }
export interface MirrorEngineLogEvent { readonly kind: 'sidecar-edit-ignored'; readonly grantId: string; readonly path: string }

export const MIRROR_TEXT_MAX_BYTES = 16 * 1024 * 1024;
export const MIRROR_ATTACHMENT_MAX_BYTES = 512 * 1024 * 1024;
export const MIRROR_ATTACHMENT_CHUNK_BYTES = 4 * 1024 * 1024;
const CONFLICT_ATTEMPTS = 6;

export interface MirrorEngineDeps {
  fs: MirrorFs;
  journal: MirrorJournalPort;
  trash: MirrorTrashPort;
  attachments: MirrorAttachmentSource;
  /** SHA-256 hex of the bytes. */
  sha256Hex(bytes: Uint8Array): string;
  now(): number;
  /** A short, filesystem-safe name of this device for a conflict file (the mirror shortens and sanitizes it). */
  deviceLabel: string;
  yieldNow?(): Promise<void>;
  /** Optional sink for things worth a log line (a path and a closed kind, never content). */
  log?(event: MirrorEngineLogEvent): void;
}

const Refusal = MirrorRefusal;

const encoder = new TextEncoder();
const canvasJsonPathOf = (svgPath: string): string => svgPath.replace(/\.canvas\.svg$/, '.canvas.json');
const dirOf = (rel: string): string => { const i = rel.lastIndexOf('/'); return i < 0 ? '' : rel.slice(0, i); };

export function createMirrorEngine(deps: MirrorEngineDeps) {
  const fs = deps.fs;
  const yieldNow = deps.yieldNow ?? ((): Promise<void> => new Promise((resolve) => setImmediate(resolve)));
  const echoes = new Map<string, MirrorEchoGuard>();
  const echo = (grantId: string): MirrorEchoGuard => {
    let guard = echoes.get(grantId);
    if (guard === undefined) { guard = new MirrorEchoGuard(); echoes.set(grantId, guard); }
    return guard;
  };

  // ---- paths ---------------------------------------------------------------------------------------------------------------------------

  const { absOf, rootCheck, chainCheck } = createMirrorGuards(fs);

  async function ensureDirFor(grant: MirrorGrant, rel: string, allowStateDir = false): Promise<void> {
    await chainCheck(grant, rel, allowStateDir);
    const dir = dirOf(rel);
    if (dir !== '') {
      await fs.mkdirp(absOf(grant, dir, allowStateDir));
      await chainCheck(grant, rel, allowStateDir);
    }
  }

  const tempRel = (name: string): string => `${MIRROR_TEMP_DIR}/${name}.tmp`;

  // ---- writing -------------------------------------------------------------------------------------------------------------------------

  /** Writes `bytes` to a private temp file and renames it onto `rel` only when the file there is still exactly what we expect (`expectHash`, or nothing at all when null). */
  async function writeAtomically(grant: MirrorGrant, rel: string, bytes: Uint8Array, expectHash: string | null, tempName: string): Promise<'ok' | 'changed'> {
    const target = absOf(grant, rel);
    await ensureDirFor(grant, rel);
    const tmp = tempRel(tempName);
    await ensureDirFor(grant, tmp, true);
    const tempAbs = absOf(grant, tmp, true);
    await fs.writeTemp(tempAbs, bytes);
    const current = await fs.lstat(target);
    if (expectHash === null) {
      if (current !== null) return 'changed';
    } else {
      if (current === null || current.kind !== 'file') return 'changed';
      if ((await fs.hashFile(target)).sha256 !== expectHash) return 'changed';
    }
    await fs.rename(tempAbs, target);
    return 'ok';
  }

  /** A conflict-safe copy next to `rel`: created exclusively, so it can never replace a file. */
  async function writeSibling(grant: MirrorGrant, rel: string, bytes: Uint8Array): Promise<string> {
    for (let attempt = 1; attempt <= CONFLICT_ATTEMPTS; attempt++) {
      const name = conflictFileName(rel, deps.deviceLabel, new Date(deps.now()), attempt);
      const target = absOf(grant, name);
      await ensureDirFor(grant, name);
      try { await fs.writeNew(target, bytes); return name; } catch (error) { if (error instanceof MirrorFsError && error.code === 'exists') continue; throw error; }
    }
    throw new Refusal('write-failed');
  }

  // ---- attachments ---------------------------------------------------------------------------------------------------------------------

  async function placeAttachments(grant: MirrorGrant, plan: MirrorFilePlan, prev: MirrorJournalRecord | null, wrote: MirrorJournalFile[]): Promise<MirrorJournalReason | null> {
    let worst: MirrorJournalReason | null = null;
    for (const att of plan.attachments) {
      const target = absOf(grant, att.path);
      const existing = await fs.lstat(target);
      // content addressed: the name carries the start of the hash, so a file that is already there is the attachment (a different file under the name is never replaced)
      if (existing !== null) {
        if (existing.kind !== 'file') { worst = 'attachment-failed'; continue; }
        // claimed for the item when it holds the attachment's bytes (hashed once: the journal remembers it)
        if (prev?.files?.some((f) => f.path === att.path && f.hash === att.sha256) !== true && (await fs.hashFile(target)).sha256 === att.sha256) wrote.push({ path: att.path, hash: att.sha256 });
        continue;
      }
      await ensureDirFor(grant, att.path);
      const tmp = tempRel(`a-${att.sha256.slice(0, 24)}`);
      await ensureDirFor(grant, tmp, true);
      const tempAbs = absOf(grant, tmp, true);
      let offset = 0;
      let total = -1;
      let ok = true;
      for (;;) {
        const wanted = total < 0 ? MIRROR_ATTACHMENT_CHUNK_BYTES : Math.min(MIRROR_ATTACHMENT_CHUNK_BYTES, total - offset);
        if (total >= 0 && wanted <= 0) break;
        const slice = await deps.attachments.read(att.attachmentId, offset, wanted);
        if (slice === null || (slice.bytes.length === 0 && slice.size > 0)) { ok = false; break; }
        if (total < 0) {
          total = slice.size;
          if (total > MIRROR_ATTACHMENT_MAX_BYTES) { ok = false; worst = 'attachment-failed'; break; }
        }
        await fs.writeTemp(tempAbs, slice.bytes, { append: offset > 0 });
        offset += slice.bytes.length;
        if (offset >= total) break;
        await yieldNow();
      }
      if (!ok) { worst ??= 'attachment-unavailable'; continue; }
      if ((await fs.hashFile(tempAbs)).sha256 !== att.sha256) { worst = 'attachment-failed'; continue; }
      if ((await fs.lstat(target)) !== null) continue;
      await fs.rename(tempAbs, target);
      wrote.push({ path: att.path, hash: att.sha256 });
    }
    return worst;
  }

  // ---- ink and image sidecars ----------------------------------------------------------------------------------------------------------

  /**
   * Writes the SVG of each ink block and image overlay beside the note's file (`<stem>.ink/<blockId>.svg`). They are READ-ONLY copies of the document: a file that differs is replaced by the document's version
   * (atomically, only over the exact bytes just read), and when it is not what the engine last wrote it was edited outside, which is counted and logged and never read back. A stale file of a deleted block is left
   * (the engine has no delete verb). A link or a directory in the way is left alone.
   */
  async function placeSidecars(grant: MirrorGrant, plan: MirrorFilePlan, sidecars: DesktopMirrorPushPayload['inkSidecars'], stats: MirrorSidecarStats, wrote: MirrorJournalFile[]): Promise<void> {
    for (const sidecar of sidecars ?? []) {
      const rel = mirrorInkSidecarPath(plan.directory, plan.fileName, sidecar.blockId);
      if (rel === null) continue;
      const bytes = encoder.encode(sidecar.svg);
      if ((await placeReadOnly(grant, rel, bytes, stats)) !== 'blocked') wrote.push({ path: rel, hash: deps.sha256Hex(bytes) });
    }
  }

  /**
   * Puts one read-only copy at `rel`: written when absent, replaced when it differs (an edit made outside is counted and logged, never read), left alone when something that is not a file is in the way or when
   * the file changes between the read and the rename. `'blocked'` means "not placed because of what is there".
   */
  async function placeReadOnly(grant: MirrorGrant, rel: string, bytes: Uint8Array, stats: MirrorSidecarStats): Promise<'written' | 'replaced' | 'same' | 'blocked'> {
    const hash = deps.sha256Hex(bytes);
    await chainCheck(grant, rel);
    const existing = await fs.lstat(absOf(grant, rel));
    if (existing !== null && existing.kind !== 'file') return 'blocked';
    const current = existing === null ? null : (await fs.hashFile(absOf(grant, rel))).sha256;
    if (current === hash) { echo(grant.id).recordWrite(rel, hash); return 'same'; }
    const known = echo(grant.id).lastHash(rel);
    if ((await writeAtomically(grant, rel, bytes, current, `s-${hash.slice(0, 24)}`)) !== 'ok') return 'blocked';
    echo(grant.id).recordWrite(rel, hash);
    if (current === null) { stats.written += 1; return 'written'; }
    stats.replaced += 1;
    if (known !== undefined && known !== current) { stats.editsIgnored += 1; deps.log?.({ kind: 'sidecar-edit-ignored', grantId: grant.id, path: rel }); }
    return 'replaced';
  }

  // ---- one item ------------------------------------------------------------------------------------------------------------------------

  function planFor(grant: MirrorGrant, payload: DesktopMirrorPushPayload): { plan: MirrorFilePlan | null; excluded: string | null; notebooks: MirrorNotebook[] } {
    const notebooks: MirrorNotebook[] = payload.notebooks.map((n) => ({ id: n.id, name: n.name, parentId: n.parentId }));
    const layout = planMirrorLayout(
      [{ id: payload.itemId, type: payload.type, title: payload.title, trashed: payload.trashed, collectionIds: payload.collectionIds, attachments: payload.attachments.map((a) => ({ id: a.id, sha256: a.sha256, name: a.name })) }],
      notebooks,
      { scope: grant.scope, rootPathLength: grant.root.length },
    );
    return { plan: layout.byItemId.get(payload.itemId) ?? null, excluded: layout.excluded[0]?.reason ?? null, notebooks };
  }

  const record = (grant: MirrorGrant, r: MirrorJournalRecord): Promise<void> => deps.journal.record(grant.id, [r]);

  async function recycle(grant: MirrorGrant, itemId: string, prev: MirrorJournalRecord | null): Promise<MirrorEngineResult> {
    // `gone` (Milestone 920): the item was trashed BECAUSE its file was deleted on disk; there is no file to recycle and pushing the trash back out must not do anything (the reverse-echo guard)
    if (prev === null || prev.state === 'recycled' || prev.state === 'released' || prev.state === 'gone') return { outcome: 'skipped' };
    // a canvas is two files (its SVG is the journaled one): both go to the Recycle Bin
    const paths = isMirrorCanvasPath(prev.path) ? [prev.path, canvasJsonPathOf(prev.path)] : [prev.path];
    for (const rel of paths) {
      const target = absOf(grant, rel);
      await chainCheck(grant, rel);
      const stat = await fs.lstat(target);
      if (stat !== null) {
        if (stat.kind !== 'file') throw new Refusal('link-in-path');
        try { await deps.trash.moveToRecycleBin(target); } catch {
          await record(grant, { ...prev, state: 'needs-attention', reason: 'recycle-unavailable', writtenAt: prev.writtenAt });
          return { outcome: 'refused', reason: 'recycle-unavailable' };
        }
      }
      echo(grant.id).forget(rel);
    }
    await record(grant, { ...prev, state: 'recycled', reason: null, conflictPath: null, conflictHash: null });
    void itemId;
    return { outcome: 'recycled' };
  }

  /** One canvas item (Milestone 990): its SVG and JSON sidecar as read-only copies, journaled by the SVG's path so a rename moves both files and a trash recycles both. */
  async function pushCanvas(grant: MirrorGrant, payload: DesktopMirrorPushPayload, stats: MirrorSidecarStats): Promise<MirrorEngineResult> {
    await rootCheck(grant);
    const prev = (await deps.journal.lookup(grant.id, [payload.itemId]))[0] ?? null;
    if (payload.trashed) return recycle(grant, payload.itemId, prev);
    const { plan, excluded } = planFor(grant, payload);
    if (plan === null || plan.sidecarPath === undefined) {
      if (excluded === 'trashed') return recycle(grant, payload.itemId, prev);
      if (excluded === 'out-of-scope') {
        if (prev === null || prev.state === 'released' || prev.state === 'recycled') return { outcome: 'skipped', reason: 'out-of-scope' };
        await record(grant, { ...prev, state: 'released', reason: null });
        return { outcome: 'released' };
      }
      return { outcome: 'skipped', reason: 'not-mirrored' };
    }
    const canvas = payload.canvas;
    if (canvas === undefined) return { outcome: 'refused', reason: 'invalid' };
    const svgBytes = encoder.encode(canvas.svg);
    const jsonBytes = encoder.encode(canvas.json);
    if (svgBytes.length > MIRROR_TEXT_MAX_BYTES || jsonBytes.length > MIRROR_TEXT_MAX_BYTES) return { outcome: 'refused', reason: 'too-large' };

    // a renamed or re-filed canvas: both files move together, only when both targets are free (otherwise the files stay where they are and the item is flagged)
    let svgPath = plan.path;
    let jsonPath = plan.sidecarPath;
    let moved = false;
    let blocked = false;
    const live = prev !== null && (prev.state === 'written' || prev.state === 'needs-attention') && isMirrorCanvasPath(prev.path);
    if (live && prev.path !== plan.path) {
      const pairs: Array<[string, string]> = [[prev.path, plan.path], [canvasJsonPathOf(prev.path), plan.sidecarPath]];
      let free = true;
      for (const [from, to] of pairs) {
        await chainCheck(grant, to);
        const occupant = await fs.lstat(absOf(grant, to));
        if (occupant !== null && mirrorFoldKey(from) !== mirrorFoldKey(to)) free = false;
      }
      if (free) {
        for (const [from, to] of pairs) {
          await chainCheck(grant, from);
          const here = await fs.lstat(absOf(grant, from));
          if (here === null || here.kind !== 'file') continue;
          await ensureDirFor(grant, to);
          await fs.rename(absOf(grant, from), absOf(grant, to));
          echo(grant.id).rename(from, to);
          moved = true;
        }
      } else { blocked = true; svgPath = prev.path; jsonPath = canvasJsonPathOf(prev.path); }
    }

    const before = stats.written + stats.replaced;
    const placed = [await placeReadOnly(grant, svgPath, svgBytes, stats), await placeReadOnly(grant, jsonPath, jsonBytes, stats)];
    const occupied = placed.includes('blocked');
    const files = [[svgPath, svgBytes, placed[0]], [jsonPath, jsonBytes, placed[1]]].flatMap(([path, bytes, result]) => (result === 'blocked' ? [] : [{ path: path as string, hash: deps.sha256Hex(bytes as Uint8Array) }]));
    const flag: MirrorJournalReason | null = occupied ? 'path-occupied' : blocked ? 'move-blocked' : null;
    const hash = deps.sha256Hex(svgBytes);
    const now = deps.now();
    await record(grant, {
      itemId: payload.itemId, path: svgPath, textHash: hash, frontMatterRaw: null, writtenAt: stats.written + stats.replaced > before ? now : prev?.writtenAt ?? now,
      state: flag === null ? 'written' : 'needs-attention', reason: flag, conflictPath: null, conflictHash: null, files,
    });
    if (flag !== null) return { outcome: 'needs-attention', reason: flag };
    return { outcome: moved ? 'moved' : stats.written + stats.replaced > before ? 'written' : 'unchanged' };
  }

  async function pushInner(grant: MirrorGrant, payload: DesktopMirrorPushPayload, sidecarStats: MirrorSidecarStats): Promise<MirrorEngineResult> {
    if (isVaultItemType(payload.type) || (payload.type !== 'note' && payload.type !== 'bookmark' && payload.type !== 'canvas' && payload.type !== 'file')) return { outcome: 'skipped', reason: 'not-mirrored' };
    if (payload.type === 'canvas') return pushCanvas(grant, payload, sidecarStats);
    if (payload.body.length > MIRROR_TEXT_MAX_BYTES) return { outcome: 'refused', reason: 'too-large' };
    await rootCheck(grant);
    const prev = (await deps.journal.lookup(grant.id, [payload.itemId]))[0] ?? null;
    if (payload.trashed) return recycle(grant, payload.itemId, prev);
    const { plan, excluded, notebooks } = planFor(grant, payload);
    if (plan === null) {
      if (excluded === 'trashed') return recycle(grant, payload.itemId, prev);
      if (excluded === 'out-of-scope') {
        if (prev === null || prev.state === 'released' || prev.state === 'recycled') return { outcome: 'skipped', reason: 'out-of-scope' };
        await record(grant, { ...prev, state: 'released', reason: null });
        return { outcome: 'released' };
      }
      return { outcome: 'skipped', reason: 'not-mirrored' };
    }

    const journaled: MirrorJournalFile[] = [];
    const attachReason = await placeAttachments(grant, plan, prev, journaled);
    await placeSidecars(grant, plan, payload.inkSidecars, sidecarStats, journaled);
    // Journaled at once for an item that has a row, so no later early return can leave a file the journal does not know. A new item's files go with its first row.
    if (prev !== null && journaled.length > 0) await record(grant, { ...prev, files: journaled });

    const names = payload.collectionIds.map((id) => notebooks.find((n) => n.id === id)?.name).filter((n): n is string => n !== undefined);
    const frontMatterRaw = emitMirrorFrontMatter(
      { savesphereId: payload.itemId, type: payload.type, title: payload.title, tags: payload.tags, notebooks: names, created: payload.created, updated: payload.updated, url: payload.type === 'bookmark' ? payload.url ?? null : null },
      prev?.frontMatterRaw ?? null,
    );
    const body = inkLinksToMirrorPaths(blobLinksToMirrorPaths(payload.body, plan.directory, plan.attachments.map((a) => ({ sha256: a.sha256, path: a.path }))), plan.fileName);
    const text = composeMirrorFile(frontMatterRaw, body);
    const bytes = encoder.encode(text);
    if (bytes.length > MIRROR_TEXT_MAX_BYTES) return { outcome: 'refused', reason: 'too-large' };
    const hash = mirrorContentHash(text, deps.sha256Hex);
    const tempName = shortIdOf(payload.itemId, 16);
    const now = deps.now();
    const base: MirrorJournalRecord = { ...(journaled.length === 0 ? {} : { files: journaled }), itemId: payload.itemId, path: plan.path, textHash: hash, frontMatterRaw, writtenAt: now, state: 'written', reason: null, conflictPath: null, conflictHash: null, baseBody: payload.body.length <= MIRROR_BASE_BODY_MAX_CHARS ? payload.body : null };
    const settled = (path: string, written: boolean): MirrorJournalRecord => ({ ...base, path, writtenAt: written ? now : prev?.writtenAt ?? now, ...(attachReason === null ? {} : { state: 'needs-attention' as const, reason: attachReason }) });

    // ---- a new file (never mirrored, or its file went to the Recycle Bin earlier) ---------------------------------------------------------
    if (prev === null || prev.state === 'recycled' || prev.state === 'gone') {
      const existing = await fs.lstat(absOf(grant, plan.path));
      if (existing === null) {
        if ((await writeAtomically(grant, plan.path, bytes, null, tempName)) === 'ok') {
          echo(grant.id).recordWrite(plan.path, hash);
          await record(grant, settled(plan.path, true));
          return { outcome: 'written', ...(attachReason === null ? {} : { reason: attachReason }) };
        }
      } else if (existing.kind === 'file' && (await fs.hashFile(absOf(grant, plan.path))).sha256 === hash) {
        // the very same text is already there (the grant was removed and made again, or a write was journaled late): adopt it
        echo(grant.id).recordWrite(plan.path, hash);
        await record(grant, settled(plan.path, false));
        return { outcome: 'unchanged' };
      }
      const sibling = await writeSibling(grant, plan.path, bytes);
      echo(grant.id).recordWrite(sibling, hash);
      await record(grant, { ...base, path: sibling, state: 'needs-attention', reason: 'path-occupied' });
      return { outcome: 'needs-attention', reason: 'path-occupied' };
    }

    // ---- a file we wrote before -----------------------------------------------------------------------------------------------------------
    const here = prev.path;
    const hereAbs = absOf(grant, here);
    await chainCheck(grant, here);
    const stat = await fs.lstat(hereAbs);
    if (stat === null) {
      await record(grant, { ...prev, state: 'needs-attention', reason: 'file-missing' });
      return { outcome: 'needs-attention', reason: 'file-missing' };
    }
    if (stat.kind !== 'file') throw new Refusal('link-in-path');
    const currentHash = (await fs.hashFile(hereAbs)).sha256;

    if (currentHash === hash) {
      // the file already holds exactly this text (for example an outside edit that was merged into the item): in step again
      echo(grant.id).recordWrite(here, hash);
      // always recorded: it also refreshes the merge base (the body the file and the item agree on) that the incoming side compares with
      await record(grant, { ...settled(here, false), frontMatterRaw });
      return { outcome: 'unchanged' };
    }
    if (currentHash !== prev.textHash) {
      // edited outside since we wrote it: the original stays exactly as it is
      if (prev.conflictHash === hash && prev.conflictPath !== null && (await fs.lstat(absOf(grant, prev.conflictPath))) !== null) {
        return { outcome: 'needs-attention', reason: 'edited-outside' };
      }
      // the incoming side already kept the file's text in a conflict copy and flagged the item: a second copy (and a row that forgets that copy) would be made again after every scan
      if (prev.state === 'needs-attention' && prev.reason === 'conflict' && prev.conflictPath !== null && (await fs.lstat(absOf(grant, prev.conflictPath))) !== null) {
        return { outcome: 'needs-attention', reason: 'edited-outside' };
      }
      const sibling = await writeSibling(grant, here, bytes);
      echo(grant.id).recordWrite(sibling, hash);
      await record(grant, { ...prev, state: 'needs-attention', reason: 'edited-outside', conflictPath: sibling, conflictHash: hash });
      return { outcome: 'needs-attention', reason: 'edited-outside' };
    }

    // the file is exactly what we wrote: move it if the item was renamed or re-filed, then update it in place
    let finalPath = here;
    let moved = false;
    let blocked = false;
    const parkedAtSibling = prev.state === 'needs-attention' && prev.reason === 'path-occupied';
    if (here !== plan.path) {
      const targetAbs = absOf(grant, plan.path);
      await ensureDirFor(grant, plan.path);
      const occupant = await fs.lstat(targetAbs);
      const sameFile = mirrorFoldKey(here) === mirrorFoldKey(plan.path);
      if (occupant === null || sameFile) {
        await fs.rename(hereAbs, targetAbs);
        echo(grant.id).rename(here, plan.path);
        finalPath = plan.path;
        moved = true;
      } else blocked = true;
    }
    let wrote = false;
    if (hash !== prev.textHash) {
      if ((await writeAtomically(grant, finalPath, bytes, prev.textHash, tempName)) === 'changed') {
        const sibling = await writeSibling(grant, finalPath, bytes);
        echo(grant.id).recordWrite(sibling, hash);
        await record(grant, { ...prev, path: finalPath, state: 'needs-attention', reason: 'edited-outside', conflictPath: sibling, conflictHash: hash });
        return { outcome: 'needs-attention', reason: 'edited-outside' };
      }
      wrote = true;
    }
    echo(grant.id).recordWrite(finalPath, hash);
    const flag: MirrorJournalReason | null = blocked ? (parkedAtSibling ? 'path-occupied' : 'move-blocked') : attachReason;
    await record(grant, { ...settled(finalPath, wrote), ...(flag === null ? { state: 'written' as const, reason: null } : { state: 'needs-attention' as const, reason: flag }) });
    if (flag !== null && !moved && !wrote) return { outcome: 'needs-attention', reason: flag };
    return { outcome: moved ? 'moved' : wrote ? 'written' : 'unchanged', ...(flag === null ? {} : { reason: flag }) };
  }

  // ---- a permanently removed item ------------------------------------------------------------------------------------------------------

  async function removeInner(grant: MirrorGrant, row: MirrorRemovedRecord): Promise<MirrorRemovalResult> {
    await rootCheck(grant);
    // what the journal says the mirror wrote: the note or canvas file last, so its hash wins over an older entry for the same path
    const written = new Map<string, string>((row.files ?? []).map((f) => [f.path, f.hash]));
    if (row.conflictPath !== null && row.conflictHash !== null) written.set(row.conflictPath, row.conflictHash);
    written.set(row.path, row.textHash);
    const shared = new Set(row.shared ?? []);
    const kept: MirrorJournalFile[] = [];
    const inkDirs = new Set<string>();
    for (const [rel, hash] of written) {
      if (shared.has(rel)) continue;
      try {
        await chainCheck(grant, rel);
        const target = absOf(grant, rel);
        const stat = await fs.lstat(target);
        if (stat !== null) {
          if (stat.kind !== 'file' || (await fs.hashFile(target)).sha256 !== hash) { kept.push({ path: rel, hash }); continue; }
          await fs.removeFile(target);
        }
        if (dirOf(rel).endsWith('.ink')) inkDirs.add(dirOf(rel));
        echo(grant.id).forget(rel);
      } catch (error) {
        if (error instanceof MirrorPortError) throw error;
        kept.push({ path: rel, hash });
      }
    }
    // the engine's own temp files of this item (a write that did not finish leaves one)
    const temps = [shortIdOf(row.itemId, 16), ...[...written.values()].flatMap((hash) => [`a-${hash.slice(0, 24)}`, `s-${hash.slice(0, 24)}`])];
    for (const name of temps) {
      try {
        await chainCheck(grant, tempRel(name), true);
        const target = absOf(grant, tempRel(name), true);
        if ((await fs.lstat(target)) !== null) await fs.removeFile(target);
      } catch (error) { if (error instanceof MirrorPortError) throw error; }
    }
    for (const dir of inkDirs) await fs.removeEmptyDir(absOf(grant, dir));
    const first = kept[0];
    if (first === undefined) {
      await deps.journal.forget(grant.id, row.itemId);
      return { outcome: 'removed' };
    }
    await record(grant, {
      itemId: row.itemId, path: first.path, textHash: first.hash, frontMatterRaw: null, writtenAt: row.writtenAt, state: 'needs-attention', reason: 'removed-kept', conflictPath: null, conflictHash: null, baseBody: null,
      files: kept,
    });
    return { outcome: 'needs-attention', reason: 'removed-kept' };
  }

  return {
    /** Permanently deletes the unchanged copies of an item that was moved to the vault or permanently removed. Call only with a row from `journal.removed`. A failure leaves the row for the next sweep. */
    async removeCopies(grant: MirrorGrant, row: MirrorRemovedRecord): Promise<MirrorRemovalResult> {
      try {
        return await removeInner(grant, row);
      } catch (error) {
        if (error instanceof MirrorRefusal) return { outcome: 'refused', reason: error.reason };
        if (error instanceof MirrorPortError) throw error;
        return { outcome: 'refused', reason: 'write-failed' };
      }
    },
    /** Writes (or moves, or recycles) the file of one item for one grant. Throws `MirrorPortError` only when the journal (the Agent) cannot be reached; every other failure is a closed refusal. */
    async push(grant: MirrorGrant, payload: DesktopMirrorPushPayload): Promise<MirrorEngineResult> {
      const sidecarStats: MirrorSidecarStats = { written: 0, replaced: 0, editsIgnored: 0 };
      try {
        const result = await pushInner(grant, payload, sidecarStats);
        return sidecarStats.written + sidecarStats.replaced > 0 ? { ...result, sidecars: sidecarStats } : result;
      } catch (error) {
        if (error instanceof MirrorRefusal) return { outcome: 'refused', reason: error.reason };
        if (error instanceof MirrorPortError) throw error;
        if (error instanceof MirrorFsError) return { outcome: 'refused', reason: error.code === 'missing' ? 'folder-unavailable' : 'write-failed' };
        return { outcome: 'refused', reason: 'write-failed' };
      }
    },
    /** The echo guard of a grant: the hash of what the engine last wrote at each relative path (the incoming side compares a changed file with it). */
    echo,
    forgetGrant(grantId: string): void { echoes.delete(grantId); },
    /** For the incoming side (Milestone 920): the same containment checks and the exclusive, never-overwriting sibling writer the outgoing side uses. */
    toolkit: { absOf, rootCheck, chainCheck, writeSibling },
  };
}

export type MirrorEngine = ReturnType<typeof createMirrorEngine>;
void MIRROR_STATE_DIR;
