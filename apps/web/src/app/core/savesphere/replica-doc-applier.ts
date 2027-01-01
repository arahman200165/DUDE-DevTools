import * as Y from 'yjs';
import type { DesktopHubResult, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereLocalDerived, SaveSphereLocalDoc, SaveSphereLocalItemSave } from '@dude-devtools/contracts';
import { canvasPassages } from '@dude-devtools/savesphere-canvas';
import { DOC_UPDATE_CEILING_BYTES, createNoteDoc, extractFromDoc, repairDuplicateBlockIds, updateFromBase64, updateToBase64 } from '@dude-devtools/savesphere-doc';

/**
 * The renderer half of the desktop replica's documents (Milestone 878, PD-157, PD-158, PD-169). The Agent stores a note's Yjs state as opaque bytes and never
 * imports Yjs, so the renderer rebuilds the `Y.Doc`, applies what the Hub changed, and ships every local change back together with the passages and links it
 * derives from the document (the same `@dude-devtools/savesphere-doc` extraction the Hub materializer uses). This module imports Yjs: only lazy chunks (the editor, the derived
 * refresher) may import it, never the eager registry or `savesphere.token.ts`.
 *
 * A `canvas` document (Milestone 994, PD-218, PD-232) opens the same way by its `doc_id` (`canvas:<itemId>`): a plain `Y.Doc` (garbage collection on, like the canvas session's), no block-ID repair, and the derived data
 * is the canvas's passages from `canvasPassages` (text elements as `paragraph`, recognized handwriting as `ink`, the block ID the element ID) and no links. It imports the canvas package ROOT only (DOM-free; never the
 * `engine` entry, which is the shell's).
 *
 * A PDF annotation layer (`pdf-annotations:<attachmentId>:<sha256>`, Milestone 1104) is a plain `Y.Doc` too, and derives nothing: the Hub indexes its text.
 */

/** The slice of `window.dude.savesphere` the applier needs (the fake bridge satisfies it). */
export type ReplicaDocIo = Pick<DesktopSaveSphereBridge, 'readDoc' | 'appendDocUpdate' | 'setDerived' | 'getItem' | 'getSaveStates' | 'listStaleDerived'>;

/** Origin of every change that came from the replica (the Hub's updates): relayed to the editor, never appended again. */
export const REPLICA_REMOTE_ORIGIN = Symbol('savesphere-replica-remote');
/** Origin of the rebuild from stored bytes. */
const LOAD_ORIGIN = Symbol('savesphere-replica-load');
/** Origin of a change that came from the editor's document session; `applyFromSession` appends it itself so it can answer the frame. */
export const REPLICA_SESSION_ORIGIN = Symbol('savesphere-replica-session');

/** A passage over this is cut, a document over these counts is derived only in part: the Agent's `parseDerived` refuses the whole call otherwise. */
export const DERIVED_LIMITS = { passages: 10_000, links: 10_000, passageChars: 64 * 1024, totalChars: 8 * 1024 * 1024 } as const;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CANVAS_DOC_ID = /^canvas:([A-Za-z0-9_-]{1,64})$/;

/** The `doc_id` of a canvas item's document. */
export const canvasDocIdOf = (itemId: string): string => `canvas:${itemId}`;

const PDF_DOC_ID = /^pdf-annotations:[A-Za-z0-9_-]{1,64}:[0-9a-f]{64}$/;
export const isPdfAnnotationsDocId = (docId: string | undefined): boolean => docId !== undefined && PDF_DOC_ID.test(docId);

/** The note body's reference is the item id alone; a canvas is addressed by `{ itemId, docId: 'canvas:<itemId>' }`. */
function docRef(itemId: string, docId: string | undefined): { itemId: string; docId?: string } {
  return docId === undefined ? { itemId } : { itemId, docId };
}

/** The passages and resolved wikilinks of a document in the shape `savesphere.doc.append` and `setDerived` take (bounded so the Agent accepts it). */
export function deriveFromDoc(doc: Y.Doc): SaveSphereLocalDerived {
  const extracted = extractFromDoc(doc);
  const passages: SaveSphereLocalDerived['passages'] = [];
  let total = 0;
  for (const passage of extracted.passages) {
    if (passages.length >= DERIVED_LIMITS.passages || !ID.test(passage.blockId)) continue;
    const text = passage.text.length > DERIVED_LIMITS.passageChars ? passage.text.slice(0, DERIVED_LIMITS.passageChars) : passage.text;
    if (total + text.length > DERIVED_LIMITS.totalChars) break;
    total += text.length;
    passages.push({ blockId: passage.blockId, kind: passage.fieldKind, text });
  }
  const links: SaveSphereLocalDerived['links'] = [];
  for (const link of extracted.links) {
    if (links.length >= DERIVED_LIMITS.links || !ID.test(link.blockId) || !ID.test(link.targetItemId)) continue;
    const targetBlockId = link.targetBlockId !== undefined && ID.test(link.targetBlockId) ? link.targetBlockId : undefined;
    const label = link.label !== undefined && link.label.length > 0 && link.label.length <= 200 ? link.label : undefined;
    links.push({ blockId: link.blockId, targetItemId: link.targetItemId, ...(targetBlockId === undefined ? {} : { targetBlockId }), ...(label === undefined ? {} : { label }) });
  }
  return { passages, links };
}

/** The passages of a canvas document in the shape `savesphere.doc.append` and `setDerived` take (bounded so the Agent accepts it); a canvas has no links on a replica. */
export function deriveFromCanvas(doc: Y.Doc): SaveSphereLocalDerived {
  const passages: SaveSphereLocalDerived['passages'] = [];
  let total = 0;
  for (const passage of canvasPassages(doc)) {
    if (passages.length >= DERIVED_LIMITS.passages || !ID.test(passage.blockId)) continue;
    const text = passage.text.length > DERIVED_LIMITS.passageChars ? passage.text.slice(0, DERIVED_LIMITS.passageChars) : passage.text;
    if (text.length === 0) continue;
    if (total + text.length > DERIVED_LIMITS.totalChars) break;
    total += text.length;
    passages.push({ blockId: passage.blockId, kind: passage.kind, text });
  }
  return { passages, links: [] };
}

/** Why a local change did not reach the replica. `update-too-large` is the PD-161 frame ceiling (256 KiB); `unavailable` is any other refusal or a failed IPC call. */
export type ReplicaApplyFailure = 'update-too-large' | 'unavailable';

export interface ReplicaApplierEvents {
  /** The Hub's change was applied to the document: relay it to the editor's copy. */
  remote(update: Uint8Array): void;
  /** A local change is durable in the replica; `save` is the item's PD-164 state now. */
  saved(save: SaveSphereLocalItemSave): void;
  /** A local change was refused (never stored); the document and the replica now differ and the owner must discard and reload. */
  failed(code: ReplicaApplyFailure): void;
}

export interface ReplicaOpenOptions {
  /** PD-162: repair duplicate block IDs in a local-origin transaction (skip for a trashed note, which is never touched). Ignored for a canvas. */
  readonly repair?: boolean;
  /** `canvas:<itemId>` opens that item's canvas document (the item must be a canvas; the Agent refuses anything else). Absent: the item's note body. */
  readonly docId?: string;
  readonly events?: ReplicaApplierEvents;
}

const unwrap = <T>(result: DesktopHubResult<T>): T => {
  if (!result.ok) throw new Error(result.error.code);
  return result.result;
};

/** What `applyFromSession` reports for the frame it handled: nothing changed (a duplicate) or the append outcome. */
export type SessionApplyResult = { readonly ok: true; readonly duplicate: boolean } | { readonly ok: false; readonly code: ReplicaApplyFailure };

/**
 * One note's (or canvas's) document as the replica holds it. `doc` is built from the stored snapshot, numbered updates and pending local updates (all opaque), is the server-side
 * copy the editor's own document syncs with (see `desktop-doc.transport.ts`) and appends every local transaction to the replica in order, one IPC call each, with the
 * derived passages and links computed from the document at that moment. A frame over the 256 KiB ceiling is refused (`failed('update-too-large')`) and never sent;
 * splitting a bulk insert into transactions of at most 64 KiB (PD-161) is the writer's job (the editor's paste handling, the Hub-side restore), so a single
 * over-large transaction cannot be repaired here and the owner is asked to discard it.
 */
export class ReplicaDocApplier {
  readonly doc: Y.Doc;
  /** The newest Hub-numbered update the replica held when this document was built (the `seq` the editor session is told on open). */
  lastSeq: number;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  private constructor(
    private readonly io: ReplicaDocIo, readonly itemId: string, readonly docId: string | undefined, doc: Y.Doc, lastSeq: number, private readonly events: ReplicaApplierEvents | undefined,
  ) {
    this.doc = doc;
    this.lastSeq = lastSeq;
    // Anything that is neither a load, the Hub's change nor a session frame is a change the applier or the host made itself (the PD-162 repair): append it.
    doc.on('update', this.onUpdate);
  }

  /** Reads the replica's copy and builds the document. Rejects with the Agent's error code when the replica cannot be read. */
  static async open(io: ReplicaDocIo, itemId: string, options: ReplicaOpenOptions = {}): Promise<ReplicaDocApplier> {
    const { docId } = options;
    if (docId !== undefined && docId !== canvasDocIdOf(itemId) && !isPdfAnnotationsDocId(docId)) throw new Error('unsupported-doc');
    const stored = unwrap(await io.readDoc(docRef(itemId, docId)));
    // A canvas is a plain Y.Doc with garbage collection on, as the canvas session's own copy is; a note body carries the editor's schema.
    const doc = docId === undefined ? createNoteDoc() : new Y.Doc();
    if (stored !== null) applyStored(doc, stored, LOAD_ORIGIN);
    const applier = new ReplicaDocApplier(io, itemId, docId, doc, stored?.lastSeq ?? 0, options.events);
    if (options.repair === true && docId === undefined) {
      repairDuplicateBlockIds(doc);
      await applier.idle();
    }
    return applier;
  }

  /** Everything this copy has that a peer with state vector `stateVector` lacks (the body of a sync step 2). */
  diffSince(stateVector: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc, stateVector);
  }

  /**
   * The titles of the items this note links to by ID, from the replica (a link stores no title, PD-273): what Markdown is written with, and read back against. An item the replica does not hold has none.
   */
  async linkTitles(): Promise<(targetItemId: string) => string | undefined> {
    const titles = new Map<string, string>();
    for (const id of new Set(extractFromDoc(this.doc).links.map((link) => link.targetItemId))) {
      try {
        const item = unwrap(await this.io.getItem({ itemId: id }));
        if (item !== null) titles.set(id, item.title);
      } catch {
        // not readable: the link is written by its alias, or as untitled, and reads back as the same link
      }
    }
    return (id) => titles.get(id);
  }

  /** Resolves when every append queued so far has been answered. */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.doc.off('update', this.onUpdate);
    this.doc.destroy();
  }

  /**
   * A frame from the editor's session (a sync step 2 or an update). It is applied to this copy and what actually changed is appended to the replica; the
   * answer says whether anything changed (`duplicate: true` means the frame held nothing new) or why it was refused. The mirror may hold a refused change, so
   * after a failure the owner must discard and reopen (the transport builds a fresh applier then).
   */
  applyFromSession(update: Uint8Array): Promise<SessionApplyResult> {
    const emitted: Uint8Array[] = [];
    const collect = (changed: Uint8Array, origin: unknown): void => {
      if (origin === REPLICA_SESSION_ORIGIN) emitted.push(changed);
    };
    this.doc.on('update', collect);
    try {
      Y.applyUpdate(this.doc, update, REPLICA_SESSION_ORIGIN);
    } catch {
      return Promise.resolve({ ok: false, code: 'unavailable' });
    } finally {
      this.doc.off('update', collect);
    }
    if (emitted.length === 0) return Promise.resolve({ ok: true, duplicate: true });
    return this.enqueue(async () => {
      for (const part of emitted) {
        const failure = await this.append(part);
        if (failure !== null) return { ok: false, code: failure } as const;
      }
      return { ok: true, duplicate: false } as const;
    });
  }

  /**
   * The Hub changed this note (the Agent stored numbered updates): re-read the replica's copy and apply what this document lacks (Yjs ignores what it has, so
   * re-applying is harmless). When it changed anything the editor is told through `events.remote` and the derived passages and links are replaced (`setDerived`).
   * Returns whether the document changed.
   */
  async syncRemote(): Promise<boolean> {
    const stored = unwrap(await this.io.readDoc(docRef(this.itemId, this.docId)));
    if (stored === null || this.disposed) return false;
    const before = Y.encodeStateVector(this.doc);
    applyStored(this.doc, stored, REPLICA_REMOTE_ORIGIN);
    this.lastSeq = Math.max(this.lastSeq, stored.lastSeq);
    const after = Y.encodeStateVector(this.doc);
    const changed = before.length !== after.length || before.some((byte, index) => byte !== after[index]);
    if (changed) await this.pushDerived();
    return changed;
  }

  /** Replaces the replica's passages and links for this note from the current document. */
  async pushDerived(): Promise<void> {
    if (isPdfAnnotationsDocId(this.docId)) return;
    await this.enqueue(async () => {
      try {
        unwrap(await this.io.setDerived({ ...docRef(this.itemId, this.docId), derived: this.derive() }));
      } catch {
        // The notes stay readable and the item stays listed as needing derivation (`savesphere.doc.stale`); the refresher tries again.
      }
    });
  }

  /** The item's PD-164 save state now. */
  async saveState(): Promise<SaveSphereLocalItemSave | null> {
    try {
      return unwrap(await this.io.getSaveStates({ itemIds: [this.itemId] }))[0] ?? null;
    } catch {
      return null;
    }
  }

  // ---- internals ---------------------------------------------------------------------------------------------------------------------------------------

  private readonly onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.disposed || origin === LOAD_ORIGIN || origin === REPLICA_SESSION_ORIGIN) return;
    if (origin === REPLICA_REMOTE_ORIGIN) {
      this.events?.remote(update);
      return;
    }
    void this.enqueue(async () => {
      const failure = await this.append(update);
      if (failure !== null) this.events?.failed(failure);
    });
  };

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private derive(): SaveSphereLocalDerived {
    return this.docId === undefined ? deriveFromDoc(this.doc) : deriveFromCanvas(this.doc);
  }

  /** One IPC append for one transaction; null on success. */
  private async append(update: Uint8Array): Promise<ReplicaApplyFailure | null> {
    if (update.byteLength > DOC_UPDATE_CEILING_BYTES) return 'update-too-large';
    try {
      const result = await this.io.appendDocUpdate({
        ...docRef(this.itemId, this.docId), update: updateToBase64(update), ...(isPdfAnnotationsDocId(this.docId) ? {} : { derived: this.derive() }),
      });
      if (!result.ok) return 'unavailable';
      this.events?.saved(result.result.save);
      return null;
    } catch {
      return 'unavailable';
    }
  }
}

/** Applies the stored snapshot, then every numbered update in order, then the pending local updates. Bytes the document already has change nothing. */
function applyStored(doc: Y.Doc, stored: SaveSphereLocalDoc, origin: symbol): void {
  doc.transact(() => {
    if (stored.snapshot !== null) Y.applyUpdate(doc, updateFromBase64(stored.snapshot), origin);
    for (const entry of [...stored.updates].sort((a, b) => a.seq - b.seq)) Y.applyUpdate(doc, updateFromBase64(entry.update), origin);
    for (const entry of stored.pending) Y.applyUpdate(doc, updateFromBase64(entry.update), origin);
  }, origin);
}

/** Re-derives one note's passages and links, or one canvas's passages, from the replica's stored bytes (no editor open): what a remote change or a fresh sync leaves stale. */
export async function refreshDerivedFor(io: ReplicaDocIo, itemId: string, docId?: string): Promise<void> {
  const applier = await ReplicaDocApplier.open(io, itemId, { repair: false, ...(docId === undefined ? {} : { docId }) });
  try {
    await applier.pushDerived();
  } finally {
    applier.dispose();
  }
}

/**
 * Every note and canvas whose derived data is stale (`savesphere.doc.stale`: a note by its item id, a canvas by its `canvas:<itemId>` doc id), refreshed one at a time. Never throws; returns how many it
 * refreshed. An entry that is neither an item id nor a canvas doc id is skipped.
 */
export async function refreshStaleDerived(io: ReplicaDocIo, limit = 50): Promise<number> {
  let done = 0;
  try {
    const { itemIds } = unwrap(await io.listStaleDerived());
    for (const id of itemIds.slice(0, limit)) {
      try {
        const canvas = CANVAS_DOC_ID.exec(id);
        if (canvas === null && !ID.test(id)) continue;
        if (canvas === null) await refreshDerivedFor(io, id);
        else await refreshDerivedFor(io, canvas[1]!, id);
        done += 1;
      } catch {
        // one unreadable note does not stop the rest
      }
    }
  } catch {
    // the replica is not readable now; the next sync tries again
  }
  return done;
}
