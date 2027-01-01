import type {
  DesktopHubResult, DesktopMirrorPushCanvas, DesktopMirrorPushInkSidecar, DesktopMirrorPushNotebook, DesktopMirrorPushPayload, DesktopSaveSphereBridge,
} from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereLocalCollection } from '@dude-devtools/contracts';
import { canvasDocId } from '@dude-devtools/savesphere';
import type { MirrorPayloadSource } from './mirror-driver';
import type { ReplicaDocIo } from '../replica-doc-applier';

/** The slice of `window.dude.savesphere` the builder reads (the fake bridge satisfies it). */
export type MirrorReplicaPort = Pick<DesktopSaveSphereBridge, 'getItem' | 'listCollections' | 'listAttachments'>;

/** The Markdown body of one note, WITHOUT front matter (main composes the file's front matter itself). */
export type MirrorDocToBody = (itemId: string) => Promise<string>;

/** The SVG sidecars of one note's ink blocks and image overlays (Milestone 969); empty for a note without ink. */
export type MirrorDocToSidecars = (itemId: string) => Promise<readonly DesktopMirrorPushInkSidecar[]>;

/** The two read-only files (`.canvas.svg`, `.canvas.json`) of one canvas item (Milestone 990), built from its canvas document with `canvasMirrorFiles` of `@dude-devtools/savesphere-canvas`. */
export type MirrorDocToCanvas = (itemId: string) => Promise<DesktopMirrorPushCanvas>;

export interface MirrorPayloadBuilderOptions {
  readonly replica: () => MirrorReplicaPort | undefined;
  readonly docToBody: MirrorDocToBody;
  /** Optional: the SVG sidecars of a note. Without it a push carries none (the external-editor copy has no ink folder). */
  readonly docToSidecars?: MirrorDocToSidecars;
  /**
   * Optional: the files of a canvas item. Without it a canvas is not mirrored (`build` answers null). The default wiring supplies `replicaDocToCanvas` (Milestone 994: the replica bridge reads a document by
   * `docId`, so the renderer can rebuild a canvas), so a canvas now reaches the folder mirror as its two read-only files.
   */
  readonly docToCanvas?: MirrorDocToCanvas;
  /** The collection tree is read once and reused for this long, so a first pass over thousands of notes does not ask for it each time. Default 2000. */
  readonly collectionsTtlMs?: number;
  readonly now?: () => number;
}

const unwrap = <T>(result: DesktopHubResult<T>): T => {
  if (!result.ok) throw new Error(result.error.code);
  return result.result;
};

/** Deepest notebook chain followed; a longer one (or a cycle) is cut. */
const CHAIN_DEPTH_MAX = 64;

/**
 * The real `MirrorPayloadSource` over the desktop replica (32-SS3, Milestone 919 part B): note and bookmark items only, plus canvases and (32-SS6, Milestone 1096) file items, whose page links each file (anything else, a vault item included, is `null`), `trashed` from `trashedAt`
 * (a trashed item sends an empty body), the notebook chains (every collection the item belongs to with its ancestors, each with its `parentId`, so main can plan the path and the scope), tags, the two
 * times, the attachments that are not trashed, and the Markdown body. The body is derived in `docToBody`, which is where Yjs lives: this file imports neither Yjs nor `@dude-devtools/savesphere-doc`, so the
 * default one (`replicaDocToBody`) loads both on demand. A failed replica call rejects, which the driver treats as transient.
 */
export class MirrorPayloadBuilder implements MirrorPayloadSource {
  private collections: { readonly at: number; readonly byId: ReadonlyMap<string, SaveSphereLocalCollection> } | null = null;

  constructor(private readonly options: MirrorPayloadBuilderOptions) {}

  async build(itemId: string): Promise<DesktopMirrorPushPayload | null> {
    const replica = this.options.replica();
    if (replica === undefined) throw new Error('unavailable');
    const item = unwrap(await replica.getItem({ itemId }));
    if (item === null || (item.type !== 'note' && item.type !== 'bookmark' && item.type !== 'canvas' && item.type !== 'file')) return null;
    const isCanvas = item.type === 'canvas';
    const trashed = item.trashedAt !== null;
    if (isCanvas && !trashed && this.options.docToCanvas === undefined) return null;
    const byId = await this.collectionsById(replica);
    const attachments = unwrap(await replica.listAttachments({ itemId }))
      .filter((attachment) => attachment.trashedAt === null)
      .map((attachment) => ({ id: attachment.id, sha256: attachment.sha256, name: attachment.name, size: attachment.size }));
    // A file item has no note document: its page is the links to its files, rewritten by main to the copies in `_attachments/`.
    const body = trashed || isCanvas ? '' : item.type === 'file' ? fileItemBody(attachments) : await this.options.docToBody(itemId);
    const inkSidecars = trashed || isCanvas || item.type === 'file' || this.options.docToSidecars === undefined ? [] : await this.options.docToSidecars(itemId);
    const canvas = isCanvas && !trashed ? await this.options.docToCanvas!(itemId) : undefined;
    return {
      itemId: item.id,
      type: item.type,
      title: item.title,
      trashed,
      body,
      tags: [...item.tags],
      notebooks: notebookChains(item.collectionIds, byId),
      collectionIds: [...item.collectionIds],
      created: item.createdAt,
      updated: item.updatedAt,
      attachments,
      ...(item.type === 'bookmark' && item.url ? { url: item.url } : {}),
      ...(inkSidecars.length === 0 ? {} : { inkSidecars }),
      ...(canvas === undefined ? {} : { canvas }),
    };
  }

  private async collectionsById(replica: MirrorReplicaPort): Promise<ReadonlyMap<string, SaveSphereLocalCollection>> {
    const now = (this.options.now ?? Date.now)();
    const ttl = this.options.collectionsTtlMs ?? 2000;
    if (this.collections !== null && now - this.collections.at < ttl) return this.collections.byId;
    const rows = unwrap(await replica.listCollections({ includeTrashed: true }));
    const byId = new Map(rows.map((row) => [row.id, row] as const));
    this.collections = { at: now, byId };
    return byId;
  }
}

/** One Markdown link per file; the name is escaped so it cannot end the link text. */
export function fileItemBody(files: readonly { readonly name: string; readonly sha256: string }[]): string {
  return files.map((file) => `[${file.name.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]+/g, ' ')}](/api/v1/savesphere/blobs/${file.sha256})\n`).join('\n');
}

/** Each collection the item belongs to plus its ancestors, once each, parents resolved through the flat list (a missing parent ends the chain, a cycle is cut). */
export function notebookChains(collectionIds: readonly string[], byId: ReadonlyMap<string, SaveSphereLocalCollection>): DesktopMirrorPushNotebook[] {
  const out = new Map<string, DesktopMirrorPushNotebook>();
  for (const start of collectionIds) {
    let id: string | null = start;
    for (let depth = 0; id !== null && depth < CHAIN_DEPTH_MAX; depth += 1) {
      const row = byId.get(id);
      if (row === undefined || out.has(row.id)) break;
      out.set(row.id, { id: row.id, name: row.name, parentId: row.parentId });
      id = row.parentId;
    }
  }
  return [...out.values()];
}

export interface ReplicaDocLoaders {
  readonly applier: () => Promise<typeof import('../replica-doc-applier')>;
  readonly markdown: () => Promise<typeof import('@dude-devtools/savesphere-doc/markdown')>;
  readonly doc: () => Promise<typeof import('@dude-devtools/savesphere-doc/ink')>;
  /** The portable canvas package (root entry: no DOM, no engine), loaded on demand with Yjs. */
  readonly canvas: () => Promise<typeof import('@dude-devtools/savesphere-canvas')>;
}

/** The default `docToSidecars`: the same read-only rebuild as `replicaDocToBody`, rendered with `inkSidecarsOf` (savesphere-ink, loaded on demand with the document package). */
export function replicaDocToSidecars(io: () => ReplicaDocIo | undefined, loaders: ReplicaDocLoaders = DEFAULT_LOADERS): MirrorDocToSidecars {
  return async (itemId) => {
    const bridge = io();
    if (bridge === undefined) throw new Error('unavailable');
    const [{ ReplicaDocApplier }, { inkSidecarsOf }] = await Promise.all([loaders.applier(), loaders.doc()]);
    const applier = await ReplicaDocApplier.open(bridge, itemId, { repair: false });
    try {
      return inkSidecarsOf(applier.doc).map((s) => ({ blockId: s.blockId, svg: s.svg }));
    } finally {
      applier.dispose();
    }
  };
}

/**
 * The default `docToCanvas` (Milestone 994): rebuilds the canvas's Y.Doc from the replica's opaque bytes BY `docId` (`canvas:<itemId>`, read-only: no repair, nothing appended) and writes the two mirror files with
 * `canvasMirrorFiles` (an opaque white SVG and the versioned JSON sidecar; no ink bytes and no card titles in the JSON). Yjs and the canvas package load on the first call, in their own chunk.
 */
export function replicaDocToCanvas(io: () => ReplicaDocIo | undefined, loaders: ReplicaDocLoaders = DEFAULT_LOADERS): MirrorDocToCanvas {
  return async (itemId) => {
    const bridge = io();
    if (bridge === undefined) throw new Error('unavailable');
    const [{ ReplicaDocApplier }, { CanvasStore, canvasMirrorFiles, canvasSnapshot }] = await Promise.all([loaders.applier(), loaders.canvas()]);
    const applier = await ReplicaDocApplier.open(bridge, itemId, { repair: false, docId: canvasDocId(itemId) });
    const store = new CanvasStore(applier.doc);
    try {
      const files = canvasMirrorFiles(canvasSnapshot(store));
      return { svg: files.svg, json: files.json };
    } finally {
      store.dispose();
      applier.dispose();
    }
  };
}

const DEFAULT_LOADERS: ReplicaDocLoaders = {
  canvas: () => import('@dude-devtools/savesphere-canvas'),
  applier: () => import('../replica-doc-applier'),
  markdown: () => import('@dude-devtools/savesphere-doc/markdown'),
  doc: () => import('@dude-devtools/savesphere-doc/ink'),
};

/**
 * The default `docToBody`: rebuilds the note's Y.Doc from the replica's opaque bytes with the lazy `ReplicaDocApplier` (read-only here: no repair, nothing appended) and renders it with
 * `noteToMarkdown`. Yjs and the document package load on the first call, in their own chunk, never with the main bundle.
 */
export function replicaDocToBody(io: () => ReplicaDocIo | undefined, loaders: ReplicaDocLoaders = DEFAULT_LOADERS): MirrorDocToBody {
  return async (itemId) => {
    const bridge = io();
    if (bridge === undefined) throw new Error('unavailable');
    const [{ ReplicaDocApplier }, { noteToMarkdown }] = await Promise.all([loaders.applier(), loaders.markdown()]);
    const applier = await ReplicaDocApplier.open(bridge, itemId, { repair: false });
    try {
      return noteToMarkdown(applier.doc, { titleOf: await applier.linkTitles() });
    } finally {
      applier.dispose();
    }
  };
}
