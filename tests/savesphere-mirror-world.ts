// The mirror world of the Track C suites (32-SS3, Milestone 923): a COPY of the world of tests/savesphere-mirror-roundtrip.spec.ts (the real engine, grant service, incoming service, Agent journal and real Yjs documents over a real temp folder), kept as a
// helper so the vault-leak spec can drive the same pieces. Spec support only.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';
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

export const closers: Array<() => void> = [];
export const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const DEVICE = 'device-1';
const T_SKEW = 60_000;
const NOW = (): number => Date.now() + T_SKEW; // every file is "settled" (the scan reads files older than two seconds)
export const id = (n: number): string => `01926b8e-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const NB = { work: 'nb-work-0001', projects: 'nb-projects-0002', home: 'nb-home-0003' };

// ---- the library the renderer's replica stands in for -----------------------------------------------------------------------------------------------------

export interface LibItem {
  id: string; type: string; title: string; tags: string[]; collectionIds: string[]; trashedAt: string | null; createdAt: string; updatedAt: string; doc: Y.Doc;
  attachments: Array<{ id: string; sha256: string; name: string; size: number }>;
}
interface LibNotebook { id: string; name: string; parentId: string | null }

const ok = <T>(result: T): { ok: true; result: T } => ({ ok: true, result });
const counterOf = (prefix: string): (() => string) => { let n = 0; return () => `${prefix}${(++n).toString(36)}`; };

export class Library {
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

export const NOTE = [
  '# Project notes',
  'The quick brown fox jumps over the lazy dog near the old river bank today.',
  'Second paragraph about gardens and rivers and the long walk home in autumn.',
  'Third paragraph about planning the winter trip with all the necessary maps.',
  '- first item\n- second item\n  - nested item',
  'Last paragraph here with the closing remarks of this note.',
].join('\n\n') + '\n';

export interface World {
  base: string; root: string; recycle: string; outside: string;
  lib: Library;
  grant: MirrorGrant;
  calls: FsCall[];
  trashed: string[];
  journal: MirrorJournalPort;
  agentDown: { value: boolean };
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

export async function openWorld(options: { scope?: { all: true } | { notebookIds: string[] } } = {}): Promise<World> {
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
  const { journal, down } = agentJournal();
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
    base, root, recycle, outside, lib, grant, calls, trashed, journal, agentDown: down, engine, service, incoming: incomingService, handler, runner, builder, attachments,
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


export async function cleanupWorlds(): Promise<void> {
  for (const close of closers.splice(0)) close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  cleanupTemp();
}
