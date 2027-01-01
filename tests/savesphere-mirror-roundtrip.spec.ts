// The Markdown mirror round trip (32-SS3, Milestone 922, PD-195, PD-196, PD-200, PD-201): the REAL mirror engine, grant service, incoming service and file system of the desktop over a REAL temporary folder,
// the REAL Device Agent journal (device store migration 0009 and the main-only `mirror.*` runtime), the real Yjs documents of a library and the real pure cores of the renderer and the packages
// (`MirrorPayloadBuilder`, `MirrorIncomingRunner`, `planIncoming`, `noteToMarkdown`, `markdownToDoc`, `applyMarkdownEdit`, `decideMirrorMerge`, `mergeText3`). The Recycle Bin is a folder next to the mirror
// (the Windows shell is the one thing a spec cannot call). Lives here, not under apps/desktop or apps/device-agent, because it needs both workspaces and the renderer's pure rules.
// Run by `npm run test:electron` (vitest.electron.config.mts includes tests/savesphere-*.spec.ts). A scan is driven by the service's own `rescan`, never by a timer; the only timers are the real watcher's
// settle checks in the live-change test and the editor engine's, both a few tens of milliseconds.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIRROR_JOURNAL_REASONS } from '@dude-devtools/contracts';
import type { MirrorAgentMethod, MirrorAgentMethodMap } from '@dude-devtools/contracts';
import type { DesktopMirrorPushPayload } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { splitMirrorFile, parseMirrorFrontMatter } from '@dude-devtools/savesphere';
import { blockIdOf, contentFragment } from '@dude-devtools/savesphere-doc/doc';
import { noteToMarkdown } from '@dude-devtools/savesphere-doc/markdown';
import { applyMarkdownEdit } from '@dude-devtools/savesphere-doc/markdown-apply';
import { markdownToDoc } from '@dude-devtools/savesphere-doc/markdown-to-doc';
import { mergeText3 } from '@dude-devtools/sync';
import { cleanupTemp, openReady, tempDir } from '../apps/device-agent/src/testing/test-utils.js';
import { feedEntry, makeReplica } from '../apps/device-agent/src/savesphere/replica-fixtures.js';
import { createMirrorRuntime } from '../apps/device-agent/src/savesphere/mirror/mirror-runtime.js';
import { createMirrorEngine } from '../apps/desktop/savesphere-mirror/mirror-engine';
import { createMirrorIncoming } from '../apps/desktop/savesphere-mirror/mirror-incoming';
import { createMirrorIncomingService } from '../apps/desktop/savesphere-mirror/mirror-incoming-service';
import { createNodeMirrorFs } from '../apps/desktop/savesphere-mirror/mirror-fs';
import { createMirrorService } from '../apps/desktop/savesphere-mirror/mirror-service';
import { MIRROR_FS_VERBS, MirrorPortError } from '../apps/desktop/savesphere-mirror/mirror-ports';
import type { MirrorFs, MirrorGrant, MirrorJournalPort, MirrorLibraryItem } from '../apps/desktop/savesphere-mirror/mirror-ports';
import { watchMirrorFolder } from '../apps/desktop/savesphere-mirror/mirror-watcher';
import { createEditorEngine } from '../apps/desktop/savesphere-editor/editor-engine';
import { createNodeEditorFs } from '../apps/desktop/savesphere-editor/editor-fs';
import { MirrorIncomingHandler, MirrorIncomingRunner } from '../apps/web/src/app/core/savesphere/mirror/mirror-incoming';
import type { IncomingDocs, IncomingReplica } from '../apps/web/src/app/core/savesphere/mirror/mirror-incoming';
import { MirrorPayloadBuilder } from '../apps/web/src/app/core/savesphere/mirror/mirror-payload-builder';
import type { MirrorReplicaPort } from '../apps/web/src/app/core/savesphere/mirror/mirror-payload-builder';
import { editorSaveToIncomingEvent } from '../apps/web/src/app/core/savesphere/editor-session/editor-session-rules';

// The test wires its own desktop ports and connects directly to the in-process Agent.
vi.mock('electron', () => ({}));

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  cleanupTemp();
});
const closers: Array<() => void> = [];

const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const DEVICE = 'device-1';
const T_SKEW = 60_000;
const NOW = (): number => Date.now() + T_SKEW; // every file is "settled" (the scan reads files older than two seconds)
const id = (n: number): string => `01926b8e-0000-7000-8000-${String(n).padStart(12, '0')}`;
const NB = { work: 'nb-work-0001', projects: 'nb-projects-0002', home: 'nb-home-0003' };

// ---- the library the renderer's replica stands in for -----------------------------------------------------------------------------------------------------

interface LibItem {
  id: string; type: string; title: string; tags: string[]; collectionIds: string[]; trashedAt: string | null; createdAt: string; updatedAt: string; doc: Y.Doc;
  attachments: Array<{ id: string; sha256: string; name: string; size: number }>;
}
interface LibNotebook { id: string; name: string; parentId: string | null }

const ok = <T>(result: T): { ok: true; result: T } => ({ ok: true, result });
const counterOf = (prefix: string): (() => string) => { let n = 0; return () => `${prefix}${(++n).toString(36)}`; };

class Library {
  readonly items = new Map<string, LibItem>();
  readonly notebooks = new Map<string, LibNotebook>();
  /** Bytes of every Yjs update any document produced, by item (the size of an edit). */
  readonly updates: Array<{ itemId: string; bytes: number }> = [];
  private nextId = 1;
  private readonly makeId = counterOf('b');

  addNotebook(notebookId: string, name: string, parentId: string | null = null): void { this.notebooks.set(notebookId, { id: notebookId, name, parentId }); }

  private watch(item: LibItem): void { item.doc.on('update', (update: Uint8Array) => { this.updates.push({ itemId: item.id, bytes: update.length }); }); }

  addNote(o: { title: string; markdown: string; notebooks?: string[]; tags?: string[]; type?: string; attachments?: LibItem['attachments']; itemId?: string }): LibItem {
    const itemId = o.itemId ?? id(this.nextId++);
    const doc = markdownToDoc(o.markdown, { makeId: this.makeId }).doc;
    const item: LibItem = {
      id: itemId, type: o.type ?? 'note', title: o.title, tags: [...(o.tags ?? [])], collectionIds: [...(o.notebooks ?? [])], trashedAt: null, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z',
      doc, attachments: o.attachments ?? [],
    };
    this.watch(item);
    this.items.set(itemId, item);
    return item;
  }

  item(itemId: string): LibItem { const item = this.items.get(itemId); if (item === undefined) throw new Error(`no item ${itemId}`); return item; }
  body(itemId: string): string { return noteToMarkdown(this.item(itemId).doc); }

  /** What `window.dude.savesphere` answers (the slice the builder and the incoming handler use). */
  replica(): MirrorReplicaPort & IncomingReplica {
    const row = (i: LibItem) => ({ id: i.id, type: i.type, title: i.title, tags: i.tags, collectionIds: i.collectionIds, trashedAt: i.trashedAt, createdAt: i.createdAt, updatedAt: i.updatedAt, revision: 1 });
    return {
      getItem: async ({ itemId }: { itemId: string }) => ok(this.items.has(itemId) ? row(this.item(itemId)) : null),
      listCollections: async () => ok([...this.notebooks.values()].map((n) => ({ id: n.id, kind: 'notebook', name: n.name, parentId: n.parentId, sort: 0, revision: 1, createdAt: '', updatedAt: '', trashedAt: null }))),
      listAttachments: async ({ itemId }: { itemId: string }) => ok(this.item(itemId).attachments.map((a) => ({ ...a, itemId, mediaType: 'image/png', role: 'attachment', trashedAt: null, createdAt: '', blob: 'present' }))),
      editItem: async ({ itemId, patch }: { itemId: string; patch: { title?: string; tags?: string[]; collectionIds?: string[] } }) => {
        const item = this.item(itemId);
        if (patch.title !== undefined) item.title = patch.title;
        if (patch.tags !== undefined) item.tags = [...patch.tags];
        if (patch.collectionIds !== undefined) item.collectionIds = [...patch.collectionIds];
        return ok(row(item));
      },
      createItem: async (params?: { title?: string; tags?: string[]; collectionIds?: string[] }) => {
        const item = this.addNote({ title: params?.title ?? 'Untitled', markdown: '', ...(params?.tags === undefined ? {} : { tags: params.tags }), ...(params?.collectionIds === undefined ? {} : { notebooks: params.collectionIds }) });
        return ok(row(item));
      },
      trashItem: async ({ itemId }: { itemId: string }) => { this.item(itemId).trashedAt = '2026-12-09T11:00:00.000Z'; return ok(row(this.item(itemId))); },
      restoreItem: async ({ itemId }: { itemId: string }) => { this.item(itemId).trashedAt = null; return ok(row(this.item(itemId))); },
    } as unknown as MirrorReplicaPort & IncomingReplica;
  }

  /** The document side of the incoming handler: the same calls `replicaIncomingDocs` makes, over the live documents. */
  docs(): IncomingDocs {
    return {
      readBody: async (itemId) => this.body(itemId),
      applyBody: async (itemId, body, options) => {
        const doc = this.item(itemId).doc;
        applyMarkdownEdit(doc, noteToMarkdown(doc), body, { trustBlockIds: options.trustBlockIds, origin: 'savesphere:mirror' });
      },
    };
  }
}

// ---- the real file system behind a recording facade --------------------------------------------------------------------------------------------------------

interface FsCall { verb: string; paths: string[] }

function recordingFs(real: MirrorFs, calls: FsCall[]): MirrorFs {
  const wrapped: Record<string, unknown> = {};
  for (const verb of MIRROR_FS_VERBS) {
    wrapped[verb] = (...args: unknown[]) => {
      calls.push({ verb, paths: args.filter((a): a is string => typeof a === 'string') });
      return (real as unknown as Record<string, (...a: unknown[]) => unknown>)[verb]!(...args);
    };
  }
  return wrapped as unknown as MirrorFs;
}

/** The Agent's journal over the real runtime and a real device store (what `agent-mirror-port.ts` maps over the host). */
function agentJournal(): { journal: MirrorJournalPort; down: { value: boolean }; hubDeletes(...itemIds: string[]): void } {
  const store = openReady(tempDir());
  // The real replica: the only proof of a permanent removal is an item delete row of the Hub's feed applied to it.
  const { replica, close } = makeReplica();
  closers.push(close);
  const runtime = createMirrorRuntime({ db: store.db, deviceId: () => DEVICE, now: () => Date.now(), readReplica: (fn) => fn(replica.db) });
  let seq = 0;
  const hubDeletes = (...itemIds: string[]): void => {
    const entries = itemIds.map((itemId) => feedEntry(++seq, 'item', itemId, 'delete', 0));
    replica.applyFeedPage({ entries, nextSeq: seq, headSeq: seq }, {});
  };
  const down = { value: false };
  async function call<M extends MirrorAgentMethod>(method: M, params: MirrorAgentMethodMap[M]['params']): Promise<MirrorAgentMethodMap[M]['result']> {
    if (down.value) throw new MirrorPortError('agent-unavailable');
    return runtime.call(method, params);
  }
  const journal: MirrorJournalPort = {
    lookup: (grantId, itemIds, options) => call('mirror.journal.lookup', { grantId, itemIds: [...itemIds], ...(options?.withBase === true ? { withBase: true } : {}) }),
    lookupPath: (grantId, p) => call('mirror.journal.lookupPath', { grantId, path: p }),
    lookupPaths: (grantId, paths) => call('mirror.journal.lookupPaths', { grantId, paths: [...paths] }),
    page: (grantId, after, limit) => call('mirror.journal.page', { grantId, after, limit }),
    attention: (grantId, limit) => call('mirror.journal.attention', { grantId, limit }),
    record: async (grantId, entries) => { await call('mirror.journal.record', { grantId, entries: [...entries] }); },
    forget: async (grantId, itemId) => (await call('mirror.journal.forget', { grantId, ...(itemId === undefined ? {} : { itemId }) })).removed,
    removed: (grantId, after, limit) => call('mirror.journal.removed', { grantId, after, limit }),
    removedAmong: async (itemIds) => (await call('mirror.items.removed', { itemIds: [...itemIds] })).itemIds,
    counts: (grantId) => call('mirror.journal.counts', { grantId }),
    getCursor: (grantId) => call('mirror.cursor.get', { grantId }),
    setCursor: async (grantId, cursor, done) => { await call('mirror.cursor.set', { grantId, cursor, done }); },
  };
  void MIRROR_JOURNAL_REASONS;
  return { journal, down, hubDeletes };
}

const NOTE = [
  '# Project notes',
  'The quick brown fox jumps over the lazy dog near the old river bank today.',
  'Second paragraph about gardens and rivers and the long walk home in autumn.',
  'Third paragraph about planning the winter trip with all the necessary maps.',
  '- first item\n- second item\n  - nested item',
  'Last paragraph here with the closing remarks of this note.',
].join('\n\n') + '\n';

interface World {
  base: string; root: string; recycle: string; outside: string;
  lib: Library;
  grant: MirrorGrant;
  calls: FsCall[];
  trashed: string[];
  journal: MirrorJournalPort;
  agentDown: { value: boolean };
  /** The replica applies item delete rows of the Hub's feed (a move to the vault, or a purge). */
  hubDeletes(...itemIds: string[]): void;
  engine: ReturnType<typeof createMirrorEngine>;
  service: ReturnType<typeof createMirrorService>;
  incoming: ReturnType<typeof createMirrorIncomingService>;
  handler: MirrorIncomingHandler;
  runner: MirrorIncomingRunner;
  builder: MirrorPayloadBuilder;
  attachments: Record<string, Uint8Array>;
  /** Pushes the items (all of them, or the listed) through the renderer's payload builder and the grant service. */
  push(...ids: string[]): Promise<Array<{ itemId: string; outcome: string; reason?: string }>>;
  /** One scan of the folder against the journal, then every event it queued is handled by the renderer's runner. */
  pull(): Promise<void>;
  /** push, pull, push, pull: what the driver and the incoming runner do until nothing is left. */
  settle(rounds?: number): Promise<void>;
  scan(): Promise<void>;
  abs(rel: string): string;
  read(rel: string): string;
  files(): string[];
  filesOf(item: string): string[];
  journalRow(itemId: string): Promise<{ path: string; state: string; reason: string | null; conflictPath: string | null } | undefined>;
  sizeOf(rel: string): number;
}

async function openWorld(options: { scope?: { all: true } | { notebookIds: string[] } } = {}): Promise<World> {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'dude-mirror-rt-')));
  closers.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const root = path.join(base, 'root');
  const recycle = path.join(base, 'recycle');
  const outside = path.join(base, 'outside');
  for (const dir of [root, recycle, outside]) mkdirSync(dir);
  const lib = new Library();
  lib.addNotebook(NB.work, 'Work');
  lib.addNotebook(NB.projects, 'Projects', NB.work);
  lib.addNotebook(NB.home, 'Home');
  const calls: FsCall[] = [];
  const fs = recordingFs(createNodeMirrorFs(), calls);
  const { journal, down, hubDeletes } = agentJournal();
  const trashed: string[] = [];
  const attachments: Record<string, Uint8Array> = {};
  const trash = {
    moveToRecycleBin: async (absolute: string): Promise<void> => {
      trashed.push(absolute);
      renameSync(absolute, path.join(recycle, `${trashed.length}-${path.basename(absolute)}`));
    },
  };
  const engine = createMirrorEngine({
    fs, journal, trash, attachments: { read: async (attachmentId, start, length) => { const blob = attachments[attachmentId]; return blob === undefined ? null : { bytes: blob.slice(start, start + length), size: blob.length }; } },
    sha256Hex: (bytes) => sha(bytes), now: NOW, deviceLabel: 'PC', yieldNow: async () => undefined,
  });
  const stored: { grants: MirrorGrant[] } = { grants: [] };
  const library = {
    snapshot: async () => ({
      items: [...lib.items.values()].map((i): MirrorLibraryItem => ({ id: i.id, type: i.type, title: i.title, trashed: i.trashedAt !== null, collectionIds: i.collectionIds })),
      notebooks: [...lib.notebooks.values()].map((n) => ({ id: n.id, name: n.name, parentId: n.parentId })),
      truncated: false,
    }),
  };
  const service = createMirrorService({
    engine, journal, library, grants: { load: async () => stored.grants, save: async (g) => { stored.grants = [...g]; } }, fs, isRootGranted: () => true, onChange: () => undefined, now: NOW, yieldNow: async () => undefined,
  });
  const preview = await service.preview(1, { rootPath: root, scope: options.scope ?? { all: true } });
  await service.confirm(1, preview.token);
  const grant = (await service.grantsSnapshot())[0]!;

  let incomingService!: ReturnType<typeof createMirrorIncomingService>;
  const incoming = createMirrorIncoming({
    fs, journal, engine, sha256Hex: (bytes) => sha(bytes), now: NOW,
    emit: (g, d) => incomingService.emit(g, d), hasPending: (g, i) => incomingService.hasPending(g, i), noteTooLarge: (g, p) => incomingService.noteTooLarge(g, p), yieldNow: async () => undefined,
  });
  incomingService = createMirrorIncomingService({ incoming, fs, exclusive: (g, work) => service.exclusive(g, work), onReady: () => undefined, onChange: () => undefined, now: NOW, settleMs: 40, graceMs: 80, reconcileMs: 3_600_000 });
  service.setIncoming({ attach: (g) => incomingService.attach(g), detach: (g) => incomingService.detach(g), status: (g) => incomingService.status(g) });
  closers.push(() => incomingService.stopAll());
  incomingService.attach(grant); // what `service.startIncoming()` does for a grant made earlier

  const replica = lib.replica();
  const handler = new MirrorIncomingHandler({ replica: () => replica, docs: lib.docs(), mergeText: mergeText3 });
  const runner = new MirrorIncomingRunner({
    replica: () => replica, docs: lib.docs(), mergeText: mergeText3, batch: 10,
    bridge: {
      takeIncoming: async (p) => ok(await incomingService.take(p?.limit ?? 10)) as never,
      resolveIncoming: async (r) => { await incomingService.resolve(r); return ok({ ok: true as const }) as never; },
    },
  });
  const builder = new MirrorPayloadBuilder({ replica: () => replica, docToBody: async (itemId) => lib.body(itemId), collectionsTtlMs: 0 });

  const abs = (rel: string): string => path.join(root, ...rel.split('/'));
  const walk = (dir: string, prefix = ''): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));
  const w: World = {
    base, root, recycle, outside, lib, grant, calls, trashed, journal, agentDown: down, hubDeletes, engine, service, incoming: incomingService, handler, runner, builder, attachments,
    async push(...ids) {
      const out: Array<{ itemId: string; outcome: string; reason?: string }> = [];
      for (const itemId of ids.length === 0 ? [...lib.items.keys()] : ids) {
        const payload = await builder.build(itemId);
        if (payload === null) continue;
        const result = await service.push(payload);
        out.push({ itemId, outcome: result.grants[0]!.outcome, ...(result.grants[0]!.reason === undefined ? {} : { reason: result.grants[0]!.reason }) });
      }
      return out;
    },
    async scan() {
      incomingService.rescan(grant.id);
      for (let i = 0; i < 400 && incomingService.status(grant.id).incoming.phase === 'scanning'; i += 1) await new Promise((r) => setTimeout(r, 5));
    },
    async pull() { await w.scan(); await runner.pump(); },
    async settle(rounds = 2) { for (let i = 0; i < rounds; i += 1) { await w.push(); await w.pull(); } await w.push(); },
    abs, read: (rel) => readFileSync(abs(rel), 'utf8'), files: () => walk(root).filter((f) => !f.startsWith('.savesphere/')).sort(),
    filesOf: (needle) => walk(root).filter((f) => f.includes(needle)),
    async journalRow(itemId) { const row = (await journal.lookup(grant.id, [itemId]))[0]; return row === undefined ? undefined : { path: row.path, state: row.state, reason: row.reason, conflictPath: row.conflictPath }; },
    sizeOf: (rel) => readFileSync(abs(rel)).length,
  };
  return w;
}

const front = (text: string) => parseMirrorFrontMatter(splitMirrorFile(text).frontMatterRaw ?? '');
const wordsOf = (text: string): string => text.replace(/\s+/g, ' ');
const withoutFront = (text: string): string => splitMirrorFile(text).body;

// ---- (a) outgoing -------------------------------------------------------------------------------------------------------------------------------------------

describe('outgoing: the library becomes files', () => {
  it('writes notes with front matter in nested notebook folders, attachments into _attachments, an unfiled note into the root and a bookmark with its address', async () => {
    const w = await openWorld();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const pngSha = sha(png);
    w.attachments['att-1'] = png;
    const plan = w.lib.addNote({ title: 'Project plan', markdown: `${NOTE}\n[image: diagram.png](/api/v1/savesphere/blobs/${pngSha})\n`, notebooks: [NB.projects], tags: ['work', 'plan'], attachments: [{ id: 'att-1', sha256: pngSha, name: 'diagram.png', size: png.length }] });
    const loose = w.lib.addNote({ title: 'Loose thought', markdown: 'Just a thought.\n' });
    const results = await w.push();
    expect(results.map((r) => r.outcome)).toEqual(['written', 'written']);

    const planFile = (await w.journalRow(plan.id))!.path;
    expect(planFile).toMatch(/^Work\/Projects\/Project plan \[[0-9a-f]{8}\]\.md$/);
    const text = w.read(planFile);
    const parsed = front(text);
    expect(parsed.ok).toBe(true);
    expect(text.startsWith('---\n')).toBe(true);
    expect(parsed.ok && parsed.fields).toMatchObject({ savesphereId: plan.id, title: 'Project plan', tags: ['work', 'plan'], notebooks: ['Projects'] });
    // The blob link is a relative path to the attachment file, and the bytes are there, hash verified.
    expect(text).toMatch(/\]\(\.\.\/\.\.\/_attachments\/[^)]+diagram\.png\)/);
    expect(text).not.toContain('/api/v1/savesphere/blobs/');
    const attached = w.files().filter((f) => f.startsWith('_attachments/'));
    expect(attached).toHaveLength(1);
    expect(sha(readFileSync(w.abs(attached[0]!)))).toBe(pngSha);
    // Block ids are in the file as trailing suffixes, so an incoming edit can keep them.
    expect(withoutFront(text)).toMatch(/ \^b\d+/);

    expect((await w.journalRow(loose.id))!.path).toMatch(/^Loose thought \[[0-9a-f]{8}\]\.md$/);
    // Items are written exactly once: a second push changes nothing.
    expect((await w.push()).map((r) => r.outcome)).toEqual(['unchanged', 'unchanged']);
  });

  it('writes a bookmark with its address in the front matter', async () => {
    const w = await openWorld();
    const bookmark = w.lib.addNote({ title: 'A link', markdown: 'Why I saved it.\n', type: 'bookmark' });
    const payload = { ...(await w.builder.build(bookmark.id))!, url: 'https://example.test/article?id=1' } as DesktopMirrorPushPayload;
    const result = await w.service.push(payload);
    expect(result.grants[0]!.outcome).toBe('written');
    const text = w.read((await w.journalRow(bookmark.id))!.path);
    expect(text).toContain('https://example.test/article?id=1');
    expect(front(text).ok && front(text)).toMatchObject({ fields: { type: 'bookmark' } });
  });

  it('moves the file when the title or the notebook changes (the same item, one file, nothing left behind)', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Old title', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    const first = (await w.journalRow(note.id))!.path;
    expect(first).toMatch(/^Work\/Old title /);
    const before = w.read(first);

    note.title = 'New title';
    expect((await w.push())[0]!.outcome).toBe('moved');
    const second = (await w.journalRow(note.id))!.path;
    expect(second).toMatch(/^Work\/New title /);
    expect(existsSync(w.abs(first))).toBe(false);
    expect(withoutFront(w.read(second))).toBe(withoutFront(before));

    note.collectionIds = [NB.home];
    expect((await w.push())[0]!.outcome).toBe('moved');
    const third = (await w.journalRow(note.id))!.path;
    expect(third).toMatch(/^Home\/New title /);
    expect(w.files().filter((f) => f.endsWith('.md'))).toEqual([third]);
  });

  it('moves a trashed item to the Recycle Bin with the trash verb (never a delete) and brings it back when it is restored', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Doomed', markdown: 'Words to keep.\n', notebooks: [NB.work] });
    await w.push();
    const first = (await w.journalRow(note.id))!.path;
    note.trashedAt = '2026-12-09T12:00:00.000Z';
    expect((await w.push())[0]!.outcome).toBe('recycled');
    expect(w.trashed).toEqual([w.abs(first)]);
    expect(existsSync(w.abs(first))).toBe(false);
    expect(readdirSync(w.recycle)).toHaveLength(1);
    expect(readFileSync(path.join(w.recycle, readdirSync(w.recycle)[0]!), 'utf8')).toContain('Words to keep.');
    expect((await w.journalRow(note.id))!.state).toBe('recycled');
    // No file-system verb the mirror owns deletes anything.
    expect(new Set(w.calls.map((c) => c.verb))).toEqual(new Set(w.calls.map((c) => c.verb).filter((v) => (MIRROR_FS_VERBS as readonly string[]).includes(v))));
    expect(MIRROR_FS_VERBS).not.toContain('unlink');

    note.trashedAt = null;
    expect((await w.push())[0]!.outcome).toBe('written');
    expect(existsSync(w.abs((await w.journalRow(note.id))!.path))).toBe(true);
  });
});

// ---- (b) incoming -------------------------------------------------------------------------------------------------------------------------------------------

async function editFile(w: World, itemId: string, change: (text: string) => string): Promise<string> {
  const rel = (await w.journalRow(itemId))!.path;
  const next = change(w.read(rel));
  writeFileSync(w.abs(rel), next);
  return rel;
}

/** The Yjs state of the blocks: ids in order and the element objects themselves. */
const blocksOf = (doc: Y.Doc): Array<{ id: string | undefined; el: Y.XmlElement }> => contentFragment(doc).toArray().filter((n): n is Y.XmlElement => n instanceof Y.XmlElement).map((el) => ({ id: blockIdOf(el), el }));

function insertWord(doc: Y.Doc, paragraph: number, wordIndex: number, token: string): void {
  const paragraphs = blocksOf(doc).filter(({ el }) => el.nodeName === 'paragraph').map(({ el }) => el);
  const text = paragraphs[paragraph]!.toArray().find((n): n is Y.XmlText => n instanceof Y.XmlText)!;
  const plain = text.toDelta().map((d: { insert: unknown }) => String(d.insert)).join('');
  const words = plain.split(' ');
  const at = words.slice(0, wordIndex).join(' ').length + (wordIndex > 0 ? 1 : 0);
  doc.transact(() => text.insert(at, `${token} `));
}

describe('removal: an item moved to the vault leaves no copy the mirror wrote', () => {
  it('deletes the unchanged note and attachment for good (no Recycle Bin), keeps an edited file, ignores an item that is only missing, and never writes or reads the item again', async () => {
    const w = await openWorld();
    const secret = Buffer.from('attachment bytes of the vaulted note');
    w.attachments['att-1'] = secret;
    const gone = w.lib.addNote({ title: 'Goes to the vault', markdown: 'vaulted-canary\n', attachments: [{ id: 'att-1', sha256: sha(secret), name: 'secret.bin', size: secret.length }] });
    const edited = w.lib.addNote({ title: 'Edited outside', markdown: 'before the edit\n' });
    const missing = w.lib.addNote({ title: 'Only missing', markdown: 'still here\n' });
    await w.push();
    const pathOf = async (item: string): Promise<string> => (await w.journalRow(item))!.path;
    const [goneFile, editedFile, missingFile] = [await pathOf(gone.id), await pathOf(edited.id), await pathOf(missing.id)];
    const attachment = w.files().find((f) => f.startsWith('_attachments/'))!;
    const stalePayload = (await w.builder.build(gone.id))!;
    writeFileSync(w.abs(editedFile), 'my own words\n');

    // The Hub moves two items to the vault; the third is merely absent from this copy, which proves nothing.
    w.hubDeletes(gone.id, edited.id);
    for (const item of [gone.id, edited.id, missing.id]) w.lib.items.delete(item);
    await w.service.sweepRemoved();

    expect(w.files()).not.toContain(goneFile);
    expect(w.files()).not.toContain(attachment);
    expect(w.trashed, 'the Recycle Bin would keep the plain text').toEqual([]);
    expect(await w.journalRow(gone.id)).toBeUndefined();
    expect(w.read(editedFile)).toBe('my own words\n');
    expect(await w.journalRow(edited.id)).toMatchObject({ state: 'needs-attention', reason: 'removed-kept' });
    expect(w.files()).toContain(missingFile);

    expect((await w.service.push(stalePayload)).grants[0]).toMatchObject({ outcome: 'skipped', reason: 'not-mirrored' });
    const count = w.lib.items.size;
    await w.pull();
    expect(w.files()).not.toContain(goneFile);
    expect(w.lib.items.size, 'the kept file is not read back into the library').toBe(count);
  });
});

describe('incoming: edits in the files come back to the notes', () => {
  it('applies an edit made in a file to the document as a minimal forward edit that keeps every block and its id', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    const before = blocksOf(note.doc);
    const stateBytes = Y.encodeStateAsUpdate(note.doc).length;
    const updatesBefore = w.lib.updates.length;
    await editFile(w, note.id, (t) => t.replace('lazy dog', 'sleepy dog'));
    await w.pull();

    expect(w.lib.body(note.id)).toContain('sleepy dog');
    expect(w.lib.body(note.id)).not.toContain('lazy dog');
    const after = blocksOf(note.doc);
    expect(after.map((b) => b.id)).toEqual(before.map((b) => b.id));
    // The untouched blocks are the very same Yjs elements; only the edited paragraph's text changed.
    const identical = after.filter((b, i) => b.el === before[i]!.el).length;
    expect(identical).toBe(before.length);
    const sizes = w.lib.updates.slice(updatesBefore).map((u) => u.bytes);
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThan(300);
    expect(Math.max(...sizes)).toBeLessThan(stateBytes / 4);
    expect(w.runner.stats.applied).toBe(1);
    // The journal base moved: the next scan sees nothing to do, and the next push has nothing to write.
    await w.pull();
    expect(w.runner.stats.applied).toBe(1);
    expect((await w.push())[0]!.outcome).toBe('unchanged');
  });

  it('merges an edit in the file and an edit in another block of the document, and two edits far apart in one block', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    // different blocks: the file changes paragraph 1, the document changes paragraph 3 (before the file's change is brought back)
    await editFile(w, note.id, (t) => t.replace('quick brown fox', 'FILEEDIT fox'));
    insertWord(note.doc, 3, 2, 'DOCEDIT');
    await w.pull();
    expect(w.lib.body(note.id)).toContain('FILEEDIT');
    expect(w.lib.body(note.id)).toContain('DOCEDIT');
    await w.settle();
    expect(w.read((await w.journalRow(note.id))!.path)).toContain('DOCEDIT');
    expect(w.read((await w.journalRow(note.id))!.path)).toContain('FILEEDIT');

    // the same block, words far apart
    await editFile(w, note.id, (t) => t.replace('Second paragraph', 'SECONDFILE paragraph'));
    insertWord(note.doc, 2, 11, 'LATEDOC');
    await w.pull();
    expect(w.lib.body(note.id)).toContain('SECONDFILE');
    expect(w.lib.body(note.id)).toContain('LATEDOC');
    expect(w.runner.stats.conflicts).toBe(0);
  });

  it('turns a same-block conflict into a conflict file and leaves the document and the file exactly as the two sides wrote them', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    const rel = (await w.journalRow(note.id))!.path;
    // both sides rewrite the same words of the same paragraph
    const userText = await editFile(w, note.id, (t) => t.replace('quick brown fox', 'FILE-SIDE-WORDS'));
    void userText;
    const fileAfterUserEdit = w.read(rel);
    applyMarkdownEdit(note.doc, w.lib.body(note.id), w.lib.body(note.id).replace('quick brown fox', 'DOC-SIDE-WORDS'), { trustBlockIds: true });
    const docAfterEdit = w.lib.body(note.id);
    await w.pull();

    expect(w.runner.stats.conflicts).toBe(1);
    expect((await w.journalRow(note.id))).toMatchObject({ state: 'needs-attention', reason: 'conflict' });
    // Nothing was applied: the document keeps its own side, and the user's file is untouched, byte for byte.
    expect(w.lib.body(note.id)).toBe(docAfterEdit);
    expect(w.read(rel)).toBe(fileAfterUserEdit);
    // The incoming side kept the file's text in ONE conflict copy; the document's side is the note itself. Pushes and scans afterwards never add copies (a bug found by this suite: each scan + push
    // pair used to add two more, because the push replaced the row's conflict record with its own).
    expect(w.files().filter((f) => f.includes('(conflict'))).toHaveLength(1);
    for (let i = 0; i < 4; i += 1) { await w.push(); await w.pull(); }
    const conflicts = w.files().filter((f) => f.includes('(conflict'));
    expect(conflicts, JSON.stringify(w.files())).toHaveLength(1);
    expect(w.read(conflicts[0]!)).toContain('FILE-SIDE-WORDS');
    expect(w.read(rel)).toBe(fileAfterUserEdit);
    expect(w.lib.body(note.id)).toBe(docAfterEdit);
    expect(w.lib.body(note.id)).toContain('DOC-SIDE-WORDS');
    expect(w.runner.stats.applied).toBe(0);
    expect(w.runner.stats.conflicts).toBe(1);
    expect((await w.journalRow(note.id))!.conflictPath).toBe(conflicts[0]);
  });

  it('turns an edited title and tags in the front matter into metadata changes, and ignores a read-only key', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work], tags: ['one'] });
    await w.push();
    await editFile(w, note.id, (t) => t.replace(/^title: .*$/m, 'title: Renamed in the file').replace(/^tags:\n(  - .*\n)+/m, 'tags: [one, two]\n').replace(/^created: .*$/m, 'created: 1999-01-01T00:00:00.000Z'));
    await w.pull();
    expect(note.title).toBe('Renamed in the file');
    expect([...note.tags].sort()).toEqual(['one', 'two']);
    expect(note.createdAt).toBe('2026-12-01T10:00:00.000Z');
    expect(w.runner.stats.applied).toBe(1);
  });

  it('creates a note from a new .md file in a notebook folder (title from its first heading, notebook from the folder, body kept)', async () => {
    const w = await openWorld();
    w.lib.addNote({ title: 'Anchor', markdown: 'x\n', notebooks: [NB.work] });
    await w.push();
    mkdirSync(w.abs('Work'), { recursive: true });
    writeFileSync(w.abs('Work/Dropped in.md'), '# A dropped heading\n\nBody of the dropped file.\n');
    await w.pull();
    const created = [...w.lib.items.values()].find((i) => i.title === 'A dropped heading');
    expect(created).toBeDefined();
    expect(created!.collectionIds).toEqual([NB.work]);
    expect(w.lib.body(created!.id)).toContain('Body of the dropped file.');
    expect(w.runner.stats.created).toBe(1);
    expect(await w.journalRow(created!.id)).toMatchObject({ state: 'written' });
    // The user's file is still there, byte for byte.
    expect(w.read('Work/Dropped in.md')).toBe('# A dropped heading\n\nBody of the dropped file.\n');
  });

  it('moves the item of a deleted file to the SaveSphere trash (recoverable), does not recreate the file, and restores the item when the file returns', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    const rel = (await w.journalRow(note.id))!.path;
    const text = w.read(rel);
    w.lib.addNote({ title: 'Stays', markdown: 'Another note keeps the folder from looking empty.\n', notebooks: [NB.work] });
    await w.push();
    unlinkSync(w.abs(rel));
    await w.scan();
    await new Promise((r) => setTimeout(r, 120)); // the grace period of the incoming service
    await w.pull();
    expect(note.trashedAt).not.toBeNull();
    expect(w.runner.stats.trashed).toBe(1);
    expect(existsSync(w.abs(rel))).toBe(false);
    // No ping-pong: the push that follows (the item is trashed) does not write the file back, and nothing is hard-deleted.
    await w.push();
    await w.pull();
    expect(existsSync(w.abs(rel))).toBe(false);
    expect(w.lib.items.has(note.id)).toBe(true);
    expect(w.lib.body(note.id)).toContain('quick brown fox');
    // The file comes back (restored by the user): the item is restored.
    writeFileSync(w.abs(rel), text);
    await w.pull();
    expect(note.trashedAt).toBeNull();
  });

  it('sees a live change through the real watcher, after the file has settled', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    const handle = watchMirrorFolder(w.root, (rel) => w.incoming.notifyChange(w.grant.id, rel), () => w.incoming.rescan(w.grant.id), () => undefined);
    expect(handle).not.toBeNull();
    closers.push(() => handle?.close());
    await w.scan();
    await new Promise((r) => setTimeout(r, 300)); // our own write settled: nothing to report
    await w.runner.pump();
    expect(w.runner.stats.applied).toBe(0);
    await editFile(w, note.id, (t) => t.replace('old river bank', 'LIVE river bank'));
    const end = Date.now() + 8000;
    while (!w.lib.body(note.id).includes('LIVE') && Date.now() < end) { await w.runner.pump(); await new Promise((r) => setTimeout(r, 40)); }
    expect(w.lib.body(note.id)).toContain('LIVE river bank');
  });
});

// ---- (d) echo suppression and (e) catch-up ------------------------------------------------------------------------------------------------------------------

describe('echo suppression and catch-up', () => {
  it('never reads its own write back as an edit: after pushes, scans queue nothing and the document is not touched', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    await w.push();
    const updates = w.lib.updates.length;
    for (let i = 0; i < 3; i += 1) { await w.scan(); expect((await w.incoming.take(50)).events).toEqual([]); }
    // a document edit is pushed to the file (an outgoing write) and that write is not an incoming edit either
    insertWord(note.doc, 1, 3, 'OUTGOING');
    expect((await w.push())[0]!.outcome).toBe('written');
    await w.scan();
    expect((await w.incoming.take(50)).events).toEqual([]);
    expect(w.runner.stats).toMatchObject({ applied: 0, created: 0, trashed: 0, conflicts: 0 });
    expect(w.lib.updates.length).toBe(updates + 1); // only the test's own edit
  });

  it('catches up at the next start with what changed while the app was closed: an edit, a new file and a deleted file, plus an edit made in the app meanwhile', async () => {
    const w = await openWorld();
    const edited = w.lib.addNote({ title: 'Edited while closed', markdown: NOTE, notebooks: [NB.work] });
    const doomed = w.lib.addNote({ title: 'Deleted while closed', markdown: 'Short note.\n', notebooks: [NB.work] });
    const meanwhile = w.lib.addNote({ title: 'Changed in the app', markdown: 'Original app text.\n', notebooks: [NB.home] });
    await w.push();
    w.incoming.detach(w.grant.id); // DUDE-DevTools is closed
    await editFile(w, edited.id, (t) => t.replace('winter trip', 'CLOSEDEDIT trip'));
    unlinkSync(w.abs((await w.journalRow(doomed.id))!.path));
    mkdirSync(w.abs('Home'), { recursive: true });
    writeFileSync(w.abs('Home/Written while closed.md'), 'A brand new note, written while closed.\n');
    insertWord(meanwhile.doc, 0, 1, 'APPEDIT');

    w.incoming.attach(w.grant); // the next start
    for (let i = 0; i < 400 && w.incoming.status(w.grant.id).incoming.phase === 'scanning'; i += 1) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 150));
    await w.pull();
    expect(w.lib.body(edited.id)).toContain('CLOSEDEDIT trip');
    expect(doomed.trashedAt).not.toBeNull();
    const fresh = [...w.lib.items.values()].find((i) => i.title.startsWith('Written while closed') || w.lib.body(i.id).includes('brand new note'));
    expect(fresh).toBeDefined();
    expect(fresh!.collectionIds).toEqual([NB.home]);
    // The change made in the app meanwhile is pushed out, not lost.
    await w.push();
    expect(w.read((await w.journalRow(meanwhile.id))!.path)).toContain('APPEDIT');
  });
});

// ---- (c) both directions: nothing is ever lost ----------------------------------------------------------------------------------------------------------------

function seeded(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 0x100000000; };
}

describe('both directions at once converge or conflict, and no side loses a word', () => {
  it('over seeded random edit sequences: every word either side added is in the document, the file or a conflict file; and the two agree or the item needs attention', async () => {
    const w = await openWorld();
    const started = Date.now();
    let rounds = 0;
    let conflicts = 0;
    // At least MIN_ROUNDS seeds always run (a slow CI runner must not fail the bar it set itself); extra seeds run while the time budget lasts.
    const MIN_ROUNDS = 15;
    for (let seed = 1; seed <= 60 && (rounds < MIN_ROUNDS || Date.now() - started < 15_000); seed += 1) {
      const rnd = seeded(seed * 7919);
      const paragraphs = Array.from({ length: 6 }, (_, p) => `p${p} ${Array.from({ length: 12 }, (_, k) => `w${p}x${k}`).join(' ')}`);
      const note = w.lib.addNote({ title: `Property ${seed}`, markdown: `${paragraphs.join('\n\n')}\n`, notebooks: [NB.work] });
      await w.push(note.id);
      const tokens: string[] = [];
      const ops = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < ops; k += 1) {
        const token = `${rnd() < 0.5 ? 'FILE' : 'DOC'}S${seed}K${k}`;
        const p = Math.floor(rnd() * 6);
        const idx = 1 + Math.floor(rnd() * 11);
        tokens.push(token);
        if (token.startsWith('FILE')) {
          await editFile(w, note.id, (t) => t.split('\n').map((line) => {
            if (!line.startsWith(`p${p} `)) return line;
            const words = line.split(' ');
            words.splice(idx, 0, token);
            return words.join(' ');
          }).join('\n'));
        } else insertWord(note.doc, p, idx, token);
        if (rnd() < 0.3) await w.pull(); // sometimes the two sides meet in between
      }
      await w.settle(3);

      const row = (await w.journalRow(note.id))!;
      const fileText = w.read(row.path);
      const doc = w.lib.body(note.id);
      const conflictFiles = w.files().filter((f) => f.includes('(conflict') && f.includes(`Property ${seed}`)).map((f) => w.read(f));
      for (const token of tokens) {
        const somewhere = doc.includes(token) || fileText.includes(token) || conflictFiles.some((c) => c.includes(token));
        expect(somewhere, `seed ${seed}: ${token} is nowhere`).toBe(true);
      }
      const agree = wordsOf(withoutFront(fileText).replace(/ \^b\w+/g, '')).trim() === wordsOf(doc.replace(/ \^b\w+/g, '')).trim();
      if (!agree) {
        conflicts += 1;
        expect(row.state, `seed ${seed}: the sides differ, so the item needs attention`).toBe('needs-attention');
        expect(conflictFiles.length + (row.conflictPath === null ? 0 : 1)).toBeGreaterThan(0);
      }
      rounds += 1;
    }
    expect(rounds).toBeGreaterThanOrEqual(MIN_ROUNDS);
    expect(conflicts).toBeLessThanOrEqual(rounds);
  }, 120_000);
});

// ---- (f) safety ---------------------------------------------------------------------------------------------------------------------------------------------

const insideRoot = (root: string, p: string): boolean => {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

describe('safety: nothing leaves the folder, nothing is overwritten', () => {
  it('writes only inside the folder, whatever the titles and notebook names say, and every name is a safe Windows name', async () => {
    const w = await openWorld();
    const hostile = ['..', '.', 'CON', 'con.txt', 'NUL', 'trailing dot.', 'trailing space ', ' leading', 'x'.repeat(300), '日本語の ノート 🎉', 'A:B*C?D<E>F|G"H', '../../escape', '..\\..\\escape', 'C:\\Windows\\evil', '/etc/passwd', 'a/b\\c', 'COM1', 'lpt9.md'];
    hostile.forEach((name, i) => { w.lib.addNotebook(`nb-h-${i}`, name); w.lib.addNote({ title: name, markdown: `Body ${i}.\n`, notebooks: [`nb-h-${i}`] }); });
    w.lib.addNote({ title: hostile[8]!, markdown: 'Same long title.\n', notebooks: [] });
    const results = await w.push();
    expect(results.every((r) => ['written', 'refused', 'skipped'].includes(r.outcome))).toBe(true);
    expect(results.filter((r) => r.outcome === 'written').length).toBeGreaterThan(hostile.length - 3);

    expect(w.calls.length).toBeGreaterThan(0);
    for (const call of w.calls) {
      expect(MIRROR_FS_VERBS as readonly string[]).toContain(call.verb);
      for (const p of call.paths) expect(insideRoot(w.root, p), `${call.verb} ${p}`).toBe(true);
    }
    expect(readdirSync(w.base).sort()).toEqual(['outside', 'recycle', 'root']);
    expect(readdirSync(w.outside)).toEqual([]);
    for (const file of w.files()) {
      expect(file.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !s.endsWith('.') && !s.endsWith(' ') && !RESERVED.test(s) && s.length <= 255 && !/[<>:"|?*\\]/.test(s)), file).toBe(true);
      expect(file.length).toBeLessThan(240);
    }
    expect(readdirSync(w.root).filter((e) => e !== '.savesphere' && !/^[^.]/.test(e))).toEqual([]);
  });

  it('never mirrors a vault item, and refuses a payload that claims a type it does not mirror', async () => {
    const w = await openWorld();
    w.lib.addNote({ title: 'Real note', markdown: 'visible\n', notebooks: [NB.work] });
    w.lib.addNote({ title: 'Bank login', markdown: 'VAULT-SECRET-PASSWORD\n', type: 'credential' });
    const results = await w.push();
    expect(results).toHaveLength(1);
    const forged = { itemId: id(99), type: 'credential', title: 'Forged', trashed: false, body: 'VAULT-SECRET-PASSWORD', tags: [], notebooks: [], collectionIds: [], created: '2026-12-01T10:00:00.000Z', updated: '2026-12-01T10:00:00.000Z', attachments: [] };
    expect((await w.service.push(forged as never)).grants[0]!.outcome).toMatch(/skipped|refused/);
    const initial = await w.service.initialSync({ grantId: w.grant.id, limit: 50, restart: true });
    expect(initial.total).toBe(1); // only the note is in scope; vault items never are
    expect(initial.itemIds).toEqual([]); // and it has its journal row already
    for (const file of w.files()) expect(w.read(file)).not.toMatch(/VAULT-SECRET/);
  });

  it('never overwrites a file it did not write (a foreign file with the target name, or a file the user changed)', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Contested', markdown: 'Our text.\n', notebooks: [NB.work] });
    await w.push();
    const rel = (await w.journalRow(note.id))!.path;
    // the journal forgets the item (a new device, a reset) while a foreign file sits at the target name
    await w.journal.forget(w.grant.id, note.id);
    writeFileSync(w.abs(rel), 'FOREIGN FILE THE USER OWNS\n');
    const result = await w.push();
    expect(w.read(rel)).toBe('FOREIGN FILE THE USER OWNS\n');
    expect(['needs-attention', 'written', 'moved']).toContain(result[0]!.outcome);
    // and a file the user edited since our write is never replaced either: the document edit becomes a conflict file
    const other = w.lib.addNote({ title: 'Edited by the user', markdown: 'Original.\n', notebooks: [NB.work] });
    await w.push(other.id);
    const otherRel = (await w.journalRow(other.id))!.path;
    writeFileSync(w.abs(otherRel), `${w.read(otherRel)}\nUser addition.\n`);
    const userBytes = w.read(otherRel);
    insertWord(other.doc, 0, 0, 'DOCSIDE');
    const outcome = (await w.push(other.id))[0]!;
    expect(outcome.outcome).toBe('needs-attention');
    expect(w.read(otherRel)).toBe(userBytes);
    expect(w.files().some((f) => f.includes('(conflict'))).toBe(true);
  });

  it('refuses to write through a junction or symbolic link out of the folder (skipped where the OS cannot make one)', async () => {
    const w = await openWorld();
    w.lib.addNotebook('nb-link', 'Linked');
    try {
      symlinkSync(w.outside, w.abs('Linked'), 'junction');
    } catch {
      console.warn('SKIPPED: this machine cannot create a junction or symbolic link');
      return;
    }
    const note = w.lib.addNote({ title: 'Through the link', markdown: 'Should never land outside.\n', notebooks: ['nb-link'] });
    const result = (await w.push(note.id))[0]!;
    expect(result.outcome).toBe('refused');
    expect(readdirSync(w.outside)).toEqual([]);
    // and a scan does not read through it either
    writeFileSync(path.join(w.outside, 'Secret outside.md'), 'OUTSIDE CONTENT\n');
    await w.pull();
    expect([...w.lib.items.values()].some((i) => w.lib.body(i.id).includes('OUTSIDE CONTENT'))).toBe(false);
  });

  it('keeps the journal and the files consistent when the Agent is away: nothing is written, nothing is lost, and the next push catches up', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Agent away', markdown: 'Body.\n', notebooks: [NB.work] });
    w.agentDown.value = true;
    const down = (await w.push())[0]!;
    expect(down.outcome).toBe('refused');
    expect(w.files()).toEqual([]);
    w.agentDown.value = false;
    expect((await w.push())[0]!.outcome).toBe('written');
    expect(w.files()).toHaveLength(1);
    void note;
  });
});

// ---- (g) the external editor reaches the same merge path -----------------------------------------------------------------------------------------------------

describe('external editor: a rename-over save goes through the same merge', () => {
  it('opens a session copy, sees an editor saving by temp file and rename, and brings the save back through the mirror handler (merged with a concurrent edit of the note)', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Project notes', markdown: NOTE, notebooks: [NB.work] });
    const sessionsRoot = path.join(w.base, 'sessions');
    const editorFs = createNodeEditorFs(sessionsRoot);
    let counter = 0;
    const engine = createEditorEngine({
      fs: editorFs, opener: async () => '', sha256Hex: (b) => sha(b), now: () => Date.now(), newSessionId: () => `${(++counter).toString(16).padStart(16, '0')}`, newEventId: () => `save-${++counter}`,
      deviceLabel: 'PC', onChange: () => undefined, onSavesReady: () => undefined, settleMs: 40, pollMs: 60_000, graceMs: 80,
    });
    const payload = (await w.builder.build(note.id))!;
    const opened = await engine.open(payload);
    expect(opened.session.itemId).toBe(note.id);
    const sid = readdirSync(sessionsRoot)[0]!;
    const copy = readdirSync(path.join(sessionsRoot, sid)).find((f) => f.endsWith('.md'))!;
    const copyPath = path.join(sessionsRoot, sid, copy);
    const original = readFileSync(copyPath, 'utf8');
    expect(original.startsWith('---\n')).toBe(true);
    closers.push(() => { void engine.shutdown(); });

    // The editor saves by writing a temp file and renaming it over the copy; meanwhile the note changed in the app.
    insertWord(note.doc, 3, 2, 'INAPP');
    writeFileSync(`${copyPath}.tmp4242`, original.replace('lazy dog', 'EDITORSAVE dog'));
    renameSync(`${copyPath}.tmp4242`, copyPath);
    let saves: Awaited<ReturnType<typeof engine.takeSaves>>['events'] = [];
    const end = Date.now() + 8000;
    while (saves.length === 0 && Date.now() < end) { await new Promise((r) => setTimeout(r, 40)); saves = engine.takeSaves().events; }
    expect(saves).toHaveLength(1);
    const before = w.handler.stats.applied;
    const result = await w.handler.handle(editorSaveToIncomingEvent(saves[0]!));
    expect(result.outcome).toBe('applied');
    expect(w.handler.stats.applied).toBe(before + 1);
    await engine.resolveSave(result);
    expect(w.lib.body(note.id)).toContain('EDITORSAVE dog');
    expect(w.lib.body(note.id)).toContain('INAPP');

    // A second save that rewrites the same words as the note conflicts: a conflict copy beside the file, the note and the file are not overwritten.
    applyMarkdownEdit(note.doc, w.lib.body(note.id), w.lib.body(note.id).replace('EDITORSAVE dog', 'APPSIDE dog'), { trustBlockIds: true });
    const second = readFileSync(copyPath, 'utf8').replace('EDITORSAVE dog', 'EDITORSIDE dog');
    writeFileSync(`${copyPath}.tmp4343`, second);
    renameSync(`${copyPath}.tmp4343`, copyPath);
    saves = [];
    const end2 = Date.now() + 8000;
    while (saves.length === 0 && Date.now() < end2) { await new Promise((r) => setTimeout(r, 40)); saves = engine.takeSaves().events; }
    expect(saves).toHaveLength(1);
    const conflict = await w.handler.handle(editorSaveToIncomingEvent(saves[0]!));
    expect(conflict.outcome).toBe('conflict');
    await engine.resolveSave(conflict);
    expect(w.lib.body(note.id)).toContain('APPSIDE dog');
    expect(readFileSync(copyPath, 'utf8')).toBe(second);
    expect(readdirSync(path.join(sessionsRoot, sid)).some((f) => f.includes('(conflict'))).toBe(true);
  });
});

