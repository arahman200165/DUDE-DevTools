import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { MIRROR_JOURNAL_REASONS } from '@dude-devtools/contracts';
import type { MirrorCursorRecord, MirrorJournalReason, MirrorJournalRecord } from '@dude-devtools/contracts';
import type { DesktopMirrorPushPayload } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { createMirrorEngine } from './mirror-engine';
import { createMirrorIncoming } from './mirror-incoming';
import type { MirrorIncomingDraft } from './mirror-incoming';
import { createMirrorService } from './mirror-service';
import { MirrorFsError, MirrorPortError } from './mirror-ports';
import type { MirrorAttachmentSource, MirrorFs, MirrorGrant, MirrorJournalPort, MirrorLibraryItem, MirrorLibraryPort, MirrorTrashPort } from './mirror-ports';

/** In-memory fakes for the mirror specs (no `node:fs`, no Electron). */
export const MIRROR_TEST_ROOT = process.platform === 'win32' ? 'C:\\notes\\mirror' : '/notes/mirror';
export const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export const NB1 = 'nb-aaaaaaaa';
export const NB2 = 'nb-bbbbbbbb';
export const ITEM1 = 'item-00000001';
export const ITEM2 = 'item-00000002';

interface Entry { kind: 'file' | 'dir' | 'link'; bytes: Uint8Array; mtimeMs: number }

export function createMemMirrorFs(root: string = MIRROR_TEST_ROOT) {
  const entries = new Map<string, Entry>();
  const calls: string[] = [];
  const hooks: { beforeRename?: (from: string, to: string) => void; failRename?: boolean; lockedRead?: string } = {};
  const sepOf = (p: string): string => (p.includes('\\') ? '\\' : '/');
  let clock = 1000;
  const mkdirs = (dir: string): void => {
    if (entries.has(dir)) return;
    if (dir !== root && dir !== dirname(dir)) mkdirs(dirname(dir));
    entries.set(dir, { kind: 'dir', bytes: new Uint8Array(), mtimeMs: clock++ });
  };
  mkdirs(root);
  const fs: MirrorFs = {
    async lstat(path) {
      calls.push(`lstat ${path}`);
      const e = entries.get(path);
      return e === undefined ? null : { kind: e.kind, size: e.bytes.length, mtimeMs: e.mtimeMs };
    },
    async hashFile(path) {
      calls.push(`hashFile ${path}`);
      const e = entries.get(path);
      if (e === undefined || e.kind !== 'file') throw new MirrorFsError('missing');
      return { sha256: sha(e.bytes), size: e.bytes.length };
    },
    async mkdirp(dir) { calls.push(`mkdirp ${dir}`); mkdirs(dir); },
    async writeTemp(path, data, options) {
      calls.push(`writeTemp ${path}`);
      const old = entries.get(path);
      const bytes = options?.append === true && old !== undefined ? Buffer.concat([old.bytes, data]) : Buffer.from(data);
      entries.set(path, { kind: 'file', bytes: new Uint8Array(bytes), mtimeMs: clock++ });
    },
    async writeNew(path, data) {
      calls.push(`writeNew ${path}`);
      if (entries.has(path)) throw new MirrorFsError('exists');
      entries.set(path, { kind: 'file', bytes: new Uint8Array(data), mtimeMs: clock++ });
    },
    async readdir(dir) {
      calls.push(`readdir ${dir}`);
      const here = entries.get(dir);
      if (here === undefined || here.kind !== 'dir') throw new MirrorFsError('missing');
      const prefix = dir.endsWith(sepOf(dir)) ? dir : dir + sepOf(dir);
      const out: Array<{ name: string; kind: 'file' | 'dir' | 'link' }> = [];
      for (const [path, e] of entries) if (path.startsWith(prefix) && !path.slice(prefix.length).includes(sepOf(dir)) && path.length > prefix.length) out.push({ name: path.slice(prefix.length), kind: e.kind });
      return out;
    },
    async readFile(path, maxBytes) {
      calls.push(`readFile ${path}`);
      const e = entries.get(path);
      if (e === undefined || e.kind !== 'file') throw new MirrorFsError('missing');
      if (hooks.lockedRead === path) throw new MirrorFsError('locked');
      return e.bytes.length > maxBytes ? null : new Uint8Array(e.bytes);
    },
    async removeFile(path) {
      calls.push(`removeFile ${path}`);
      if (hooks.lockedRead === path) throw new MirrorFsError('locked');
      if (entries.get(path)?.kind !== 'dir') entries.delete(path);
    },
    async removeEmptyDir(path) {
      calls.push(`removeEmptyDir ${path}`);
      if (![...entries.keys()].some((p) => p.startsWith(path + sepOf(path)))) entries.delete(path);
    },
    async rename(from, to) {
      calls.push(`rename ${from} -> ${to}`);
      hooks.beforeRename?.(from, to);
      if (hooks.failRename === true) throw new MirrorFsError('locked');
      const e = entries.get(from);
      if (e === undefined) throw new MirrorFsError('missing');
      entries.delete(from);
      entries.set(to, e);
    },
  };
  return {
    fs, root, calls, hooks, entries,
    abs: (rel: string): string => join(root, ...rel.split('/')),
    put(rel: string, text: string | Uint8Array, kind: Entry['kind'] = 'file'): void { const p = join(root, ...rel.split('/')); mkdirs(dirname(p)); entries.set(p, { kind, bytes: typeof text === 'string' ? Buffer.from(text) : text, mtimeMs: clock++ }); },
    link(rel: string): void { const p = join(root, ...rel.split('/')); mkdirs(dirname(p)); entries.set(p, { kind: 'link', bytes: new Uint8Array(), mtimeMs: clock++ }); },
    text(rel: string): string | null { const e = entries.get(join(root, ...rel.split('/'))); return e === undefined ? null : Buffer.from(e.bytes).toString('utf8'); },
    has(rel: string): boolean { return entries.has(join(root, ...rel.split('/'))); },
    files(): string[] { return [...entries].filter(([, e]) => e.kind === 'file').map(([p]) => p.slice(root.length + 1).split(/[\\/]/).join('/')).sort(); },
  };
}
export type MemMirrorFs = ReturnType<typeof createMemMirrorFs>;

export function createMemJournal() {
  const rows = new Map<string, MirrorJournalRecord>();
  const cursors = new Map<string, MirrorCursorRecord>();
  const behaviour: { down?: boolean } = {};
  /** Items the fake replica has proven removed. */
  const removedItems = new Set<string>();
  const key = (grantId: string, itemId: string): string => `${grantId}\u0000${itemId}`;
  const guard = (): void => { if (behaviour.down === true) throw new MirrorPortError('agent-unavailable'); };
  const withBase = (r: MirrorJournalRecord, include: boolean): MirrorJournalRecord => { const { baseBody, ...rest } = r; return include ? { ...rest, baseBody: baseBody ?? null } : { ...rest }; };
  const port: MirrorJournalPort = {
    async lookup(grantId, ids, options) { guard(); return ids.map((id) => rows.get(key(grantId, id))).filter((r): r is MirrorJournalRecord => r !== undefined).map((r) => withBase(r, options?.withBase === true)); },
    async lookupPath(grantId, path) { guard(); const found = [...rows].find(([k, r]) => k.startsWith(`${grantId}\u0000`) && r.path.toLowerCase() === path.toLowerCase()); return found === undefined ? null : withBase(found[1], true); },
    async lookupPaths(grantId, paths) { guard(); const want = new Set(paths.map((p) => p.toLowerCase())); return [...rows].filter(([k, r]) => k.startsWith(`${grantId}\u0000`) && want.has(r.path.toLowerCase())).map(([, r]) => withBase(r, true)); },
    async page(grantId, after, limit) {
      guard();
      const all = [...rows].filter(([k]) => k.startsWith(`${grantId}\u0000`)).map(([, r]) => r).sort((a, b) => (a.itemId < b.itemId ? -1 : 1)).filter((r) => after === null || r.itemId > after);
      const entries = all.slice(0, limit).map((r) => withBase(r, false));
      return { entries, next: all.length > limit ? entries[entries.length - 1]!.itemId : null };
    },
    async attention(grantId, limit) {
      guard();
      const all = [...rows].filter(([k, r]) => k.startsWith(`${grantId}\u0000`) && r.state === 'needs-attention').map(([, r]) => r).sort((a, b) => b.writtenAt - a.writtenAt);
      return { entries: all.slice(0, limit).map((r) => ({ itemId: r.itemId, path: r.path, reason: (r.reason ?? 'edited-outside') as MirrorJournalReason, conflictPath: r.conflictPath, writtenAt: r.writtenAt })), total: all.length };
    },
    async record(grantId, list) {
      guard();
      for (const r of list) {
        const old = rows.get(key(grantId, r.itemId));
        // like the Agent: an undefined base keeps the stored one, null clears it
        // and files only ever accumulate, a conflict copy that is no longer named included
        const files = new Map((old?.files ?? []).map((f) => [f.path, f.hash] as const));
        for (const f of [...(r.files ?? []), ...(old?.conflictPath != null && old.conflictHash != null && old.conflictPath !== r.conflictPath ? [{ path: old.conflictPath, hash: old.conflictHash }] : [])]) files.set(f.path, f.hash);
        rows.set(key(grantId, r.itemId), { ...r, ...(files.size === 0 ? {} : { files: [...files].map(([path, hash]) => ({ path, hash })) }), ...(r.baseBody === undefined ? (old?.baseBody === undefined ? {} : { baseBody: old.baseBody }) : {}) });
      }
    },
    async forget(grantId, itemId) {
      guard();
      let removed = 0;
      for (const k of [...rows.keys()]) if (k.startsWith(`${grantId}\u0000`) && (itemId === undefined || k === key(grantId, itemId))) { rows.delete(k); removed++; }
      if (itemId === undefined) cursors.delete(grantId);
      return removed;
    },
    async removed(grantId, after, limit) {
      guard();
      const ids = [...removedItems].sort().filter((id) => after === null || id > after).slice(0, limit);
      const entries = ids.flatMap((id) => {
        const row = rows.get(key(grantId, id));
        if (row === undefined) return [];
        const shared = (row.files ?? []).map((f) => f.path).filter((path) => [...rows].some(([k, other]) => k.startsWith(`${grantId}\u0000`) && other.itemId !== id && !removedItems.has(other.itemId) && other.files?.some((f) => f.path === path) === true));
        return [{ ...withBase(row, false), ...(shared.length === 0 ? {} : { shared }) }];
      });
      return { entries, next: ids.length === limit ? ids[ids.length - 1]! : null };
    },
    async removedAmong(ids) { guard(); return ids.filter((id) => removedItems.has(id)); },
    async counts(grantId) {
      guard();
      const byState = { written: 0, 'needs-attention': 0, recycled: 0, released: 0, gone: 0 };
      const byReason = Object.fromEntries(MIRROR_JOURNAL_REASONS.map((r) => [r, 0])) as Record<MirrorJournalReason, number>;
      let last: number | null = null;
      for (const [k, r] of rows) if (k.startsWith(`${grantId}\u0000`)) { byState[r.state]++; if (r.state === 'needs-attention' && r.reason !== null) byReason[r.reason]++; last = Math.max(last ?? 0, r.writtenAt); }
      return { byState, byReason, lastWrittenAt: last };
    },
    async getCursor(grantId) { guard(); return cursors.get(grantId) ?? { cursor: null, done: false }; },
    async setCursor(grantId, cursor, done) { guard(); cursors.set(grantId, { cursor, done }); },
  };
  return { port, rows, cursors, behaviour, removedItems, row: (grantId: string, itemId: string): MirrorJournalRecord | undefined => rows.get(key(grantId, itemId)) };
}

export function createMemTrash(mem: MemMirrorFs) {
  const trashed: string[] = [];
  const behaviour: { fail?: boolean } = {};
  const port: MirrorTrashPort = {
    async moveToRecycleBin(path) {
      if (behaviour.fail === true) throw new Error('no recycle bin');
      trashed.push(path);
      mem.entries.delete(path);
    },
  };
  return { port, trashed, behaviour };
}

export function createMemAttachments(blobs: Record<string, Uint8Array> = {}) {
  const reads: Array<[string, number, number]> = [];
  const source: MirrorAttachmentSource = {
    async read(id, start, length) {
      reads.push([id, start, length]);
      const blob = blobs[id];
      if (blob === undefined) return null;
      return { bytes: blob.slice(start, start + length), size: blob.length };
    },
  };
  return { source, blobs, reads };
}

export function testGrant(overrides: Partial<MirrorGrant> = {}): MirrorGrant {
  return { id: 'grant-1', root: MIRROR_TEST_ROOT, folderName: 'mirror', scope: { all: true }, grantedAt: '2026-12-09T10:00:00.000Z', ...overrides };
}

export function payload(overrides: Partial<DesktopMirrorPushPayload> = {}): DesktopMirrorPushPayload {
  return {
    itemId: ITEM1, type: 'note', title: 'Meeting notes', trashed: false, body: 'Hello world\n', tags: ['work'], notebooks: [{ id: NB1, name: 'Work', parentId: null }], collectionIds: [NB1],
    created: '2026-12-01T10:00:00.000Z', updated: '2026-12-09T10:00:00.000Z', attachments: [], ...overrides,
  };
}

export function createEngineKit(options: { attachments?: Record<string, Uint8Array> } = {}) {
  const mem = createMemMirrorFs();
  const journal = createMemJournal();
  const trash = createMemTrash(mem);
  const att = createMemAttachments(options.attachments);
  let now = Date.parse('2026-12-09T10:00:00Z');
  const engine = createMirrorEngine({ fs: mem.fs, journal: journal.port, trash: trash.port, attachments: att.source, sha256Hex: (bytes) => sha(bytes), now: () => now, deviceLabel: 'PC', yieldNow: async () => undefined });
  return { mem, journal, trash, att, engine, grant: testGrant(), tick: (ms = 60_000): void => { now += ms; } };
}

export function createMemLibrary(items: MirrorLibraryItem[] = [], notebooks: Array<{ id: string; name: string; parentId: string | null }> = [{ id: NB1, name: 'Work', parentId: null }, { id: NB2, name: 'Home', parentId: null }]) {
  const state = { items, notebooks, truncated: false, down: false };
  const port: MirrorLibraryPort = {
    async snapshot() { if (state.down) throw new MirrorPortError('replica-unavailable'); return { items: state.items, notebooks: state.notebooks, truncated: state.truncated }; },
  };
  return { port, state };
}

export function createServiceKit(options: { granted?: boolean; library?: MirrorLibraryItem[] } = {}) {
  const base = createEngineKit();
  const library = createMemLibrary(options.library ?? [
    { id: ITEM1, type: 'note', title: 'Meeting notes', trashed: false, collectionIds: [NB1] },
    { id: ITEM2, type: 'note', title: 'Groceries', trashed: false, collectionIds: [NB2] },
    { id: 'item-00000003', type: 'file', title: 'scan.pdf', trashed: false, collectionIds: [] },
    { id: 'item-00000004', type: 'note', title: 'Old', trashed: true, collectionIds: [] },
  ]);
  const stored: { grants: MirrorGrant[]; saves: number } = { grants: [], saves: 0 };
  const changes = { count: 0 };
  let n = 0;
  const state = { granted: options.granted ?? true };
  const service = createMirrorService({
    engine: base.engine, journal: base.journal.port, library: library.port,
    grants: { load: async () => stored.grants, save: async (g) => { stored.grants = [...g]; stored.saves++; } },
    fs: base.mem.fs, isRootGranted: () => state.granted, onChange: () => { changes.count++; }, now: () => Date.now(), newId: () => `grant-${++n}`, yieldNow: async () => undefined,
  });
  return { ...base, library, stored, changes, state, service };
}

// ---- the incoming side (Milestone 920) ------------------------------------------------------------------------------------------------------------

export function createIncomingKit() {
  const base = createEngineKit();
  const events: MirrorIncomingDraft[] = [];
  const tooLarge: string[] = [];
  const claimed = new Set<string>();
  const incoming = createMirrorIncoming({
    fs: base.mem.fs, journal: base.journal.port, engine: base.engine, sha256Hex: (bytes) => sha(bytes), now: () => Date.parse('2026-12-09T10:00:00Z') + 120_000,
    emit: (_grant, draft) => { events.push(draft); if (draft.itemId !== null) claimed.add(draft.itemId); }, hasPending: (_grantId, itemId) => claimed.has(itemId), noteTooLarge: (_grantId, path) => { tooLarge.push(path); },
    yieldNow: async () => undefined,
  });
  /** Pushes an item through the real outgoing engine and returns where its file went. */
  const pushNote = async (over: Partial<DesktopMirrorPushPayload> = {}): Promise<string> => {
    await base.engine.push(base.grant, payload(over));
    return base.journal.row(base.grant.id, over.itemId ?? ITEM1)!.path;
  };
  return { ...base, incoming, events, tooLarge, claimed, pushNote };
}
