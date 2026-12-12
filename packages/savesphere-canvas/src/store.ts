/**
 * The canvas store (PD-233). One `Y.Map` named `elements`, keyed by element ID. Each entry is a nested `Y.Map`, so every field
 * merges on its own (a move and a restyle of one element both survive) and a write to a deleted element is a no-op by
 * construction (delete wins over move, as for ink strokes, PD-219). See `ENTRY_KEYS` for the keys.
 *
 * Rules the store keeps:
 *  - Adds are batches. A batch over a limit is refused whole, with a closed `CanvasError` code, and writes nothing.
 *  - Two concurrent moves, two concurrent z changes and two concurrent restyles are last-writer-wins; the z order is the total
 *    order (z, ID), so concurrent inserts at one place order the same way everywhere.
 *  - A connector bound to a deleted element becomes free at its free point; it is never deleted.
 *  - A frame groups the elements whose `p` names it. Deleting a frame releases its children unless the caller asks to delete them.
 *  - The document must keep `gc` on (the default), so an erased ink element's binary is freed.
 */
import * as Y from 'yjs';
import { isInkColor, matrixFromField, matrixToField, multiply, type PlacedStroke } from '@dude-devtools/savesphere-ink';
import { resolveConnector, type ElementLookup, type ResolvedConnector } from './connectors.js';
import { CANVAS_LIMITS, ELEMENT_KINDS, ELEMENTS_MAP, ENTRY_KEYS as K } from './constants.js';
import { elementBounds, selectionBounds } from './element-geometry.js';
import { CanvasError } from './errors.js';
import { boundsCenter, matrixOf, rotateAbout, translation } from './geometry.js';
import { decodeInkElement, inkElements, type InkElementOptions } from './ink-element.js';
import { compareZ, isOrderKey, keyBetween, keysAfter, reorderKey, sortByZ, type ReorderMove } from './order.js';
import { fillFragment, fillFragmentRuns, fragmentText } from './text.js';
import {
  ANCHOR_SIDES,
  CANVAS_SHAPES,
  INK_SHAPE_HINTS,
  type AnchorSide,
  type Binding,
  type Bounds,
  type CanvasElement,
  type CanvasStatus,
  type CanvasUsage,
  type ChangeSet,
  type ElementInit,
  type ElementKind,
  type ElementStyle,
  type Matrix,
  type ShapeKind,
  type Vec,
} from './types.js';

export interface CanvasStoreOptions {
  /** The origin of every transaction this store writes, so a `Y.UndoManager` can track exactly the local edits (default: none). */
  origin?: unknown;
  /** Names the extra pieces when `addInk` splits a stroke over the point limit. */
  newId?: () => string;
}

export interface TransformOptions {
  /** Moving, rotating or scaling a frame carries its descendants with it (default true: a frame groups its children). */
  withChildren?: boolean;
}

export interface RemoveOptions {
  /** Delete the descendants of removed frames too. The default releases them (their parent is cleared). */
  deleteChildren?: boolean;
}

export interface AddOptions {
  /** Also check an estimate of the encoded document against the 4 MiB PD-161 ceiling (encodes the document first: slower). */
  checkDocSize?: boolean;
}

const KINDS: readonly string[] = ELEMENT_KINDS;
const BOX_KINDS: ReadonlySet<string> = new Set(['text', 'shape', 'image', 'card', 'frame']);

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Y.AbstractType);
const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The stored form of a transform: two numbers for a translation, else six. Throws `invalid-transform` for anything not finite and invertible. */
function toField(x: Matrix | readonly number[]): number[] {
  const bad = (): never => {
    throw new CanvasError('invalid-transform', 'canvas: a transform is two or six finite numbers and must be invertible');
  };
  if (x.length === 2) return x.every(Number.isFinite) ? [x[0]!, x[1]!] : bad();
  if (x.length !== 6 || !x.every(Number.isFinite)) return bad();
  if (Math.abs(x[0]! * x[3]! - x[1]! * x[2]!) < 1e-12) bad();
  return matrixToField(x as Matrix);
}

function toBinding(b: Binding | string | null | undefined): Binding | null | undefined {
  if (b === undefined || b === null) return b;
  const out: Binding = typeof b === 'string' ? { id: b } : { id: b.id };
  if (typeof b !== 'string' && b.a !== undefined) {
    if (!ANCHOR_SIDES.includes(b.a)) throw new CanvasError('invalid-element', 'canvas: unknown connector anchor side');
    out.a = b.a;
  }
  if (!out.id || typeof out.id !== 'string') throw new CanvasError('invalid-element', 'canvas: a binding needs an element id');
  return out;
}

/** The limit on elements in one transaction for this batch: 350 when it is all ink, else 300. */
export const batchLimit = (items: readonly { kind: ElementKind }[]): number =>
  items.every((i) => i.kind === 'ink') ? CANVAS_LIMITS.maxInkPerTransaction : CANVAS_LIMITS.maxElementsPerTransaction;

/** Split a list of elements into legal batches (see `batchLimit`), keeping the order. Frames must come before their children. */
export function chunkElements<T extends { kind: ElementKind }>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let mixed = false;
  for (const item of items) {
    const nowMixed = mixed || item.kind !== 'ink';
    const limit = nowMixed ? CANVAS_LIMITS.maxElementsPerTransaction : CANVAS_LIMITS.maxInkPerTransaction;
    if (cur.length >= limit) {
      out.push(cur);
      cur = [];
      mixed = item.kind !== 'ink';
    } else mixed = nowMixed;
    cur.push(item);
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

const bytesToHex = (d: Uint8Array): string => Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');

export class CanvasStore {
  readonly doc: Y.Doc;
  readonly map: Y.Map<Y.Map<unknown>>;
  private readonly origin: unknown;
  private readonly newId: (() => string) | undefined;
  private readonly listeners = new Set<(c: ChangeSet) => void>();
  private revisionCounter = 0;
  private sorted: CanvasElement[] | undefined;
  private sortedAt = -1;

  constructor(doc: Y.Doc = new Y.Doc(), options: CanvasStoreOptions = {}) {
    if (!doc.gc) throw new CanvasError('document-gc-off', 'canvas store: the document must keep garbage collection on (gc: true)');
    this.doc = doc;
    this.map = doc.getMap<Y.Map<unknown>>(ELEMENTS_MAP);
    this.origin = options.origin;
    this.newId = options.newId;
    this.map.observeDeep(this.onDeep);
  }

  /** Stop observing the document. */
  dispose(): void {
    this.map.unobserveDeep(this.onDeep);
    this.listeners.clear();
  }

  /** Counts up on every change to the elements, local or remote. */
  get revision(): number {
    return this.revisionCounter;
  }

  /** Listen for changes (one call per transaction). Returns the unsubscribe function. */
  onChange(listener: (c: ChangeSet) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly onDeep = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction): void => {
    const added = new Set<string>();
    const removed = new Set<string>();
    const touched = new Set<string>();
    for (const ev of events) {
      if (ev.target === this.map) {
        for (const [id, change] of (ev as Y.YMapEvent<Y.Map<unknown>>).changes.keys) {
          if (change.action === 'add') added.add(id);
          else if (change.action === 'delete') removed.add(id);
          else touched.add(id); // the entry was replaced by another with the same ID
        }
      } else {
        const id = ev.path[0];
        if (typeof id === 'string') touched.add(id);
      }
    }
    // report each ID by its end state in this transaction
    for (const id of added) if (!this.map.has(id)) added.delete(id);
    for (const id of removed) if (this.map.has(id)) touched.add(id);
    const updated = new Set<string>();
    for (const id of touched) {
      if (!this.map.has(id)) removed.add(id);
      else if (!added.has(id)) updated.add(id);
    }
    for (const id of [...removed]) if (this.map.has(id)) removed.delete(id);
    this.revisionCounter++;
    this.sorted = undefined;
    if (this.listeners.size === 0) return;
    const set: ChangeSet = { added: [...added], updated: [...updated], removed: [...removed], local: tr.local, origin: tr.origin };
    for (const l of [...this.listeners]) l(set);
  };

  // ---------------------------------------------------------------------------------------------------- reading

  get size(): number {
    return this.map.size;
  }
  has(id: string): boolean {
    return this.map.has(id);
  }
  ids(): string[] {
    return Array.from(this.map.keys());
  }

  private read(id: string, e: Y.Map<unknown>): CanvasElement | undefined {
    const kind = e.get(K.kind);
    if (typeof kind !== 'string' || !KINDS.includes(kind)) return undefined;
    const z = e.get(K.z);
    const out: CanvasElement = { id, kind: kind as ElementKind, z: typeof z === 'string' ? z : '' };
    const x = e.get(K.transform);
    if (Array.isArray(x)) {
      const m = matrixFromField(x as number[]);
      if (m && m.every(Number.isFinite)) out.transform = m;
    }
    const w = e.get(K.width);
    const h = e.get(K.height);
    if (isNumber(w)) out.w = w;
    if (isNumber(h)) out.h = h;
    const s = e.get(K.style);
    if (isPlainObject(s)) out.style = s as ElementStyle;
    const d = e.get(K.data);
    if (d instanceof Uint8Array || isPlainObject(d)) out.data = d;
    const c = e.get(K.color);
    if (typeof c === 'string') out.color = c;
    const p = e.get(K.parent);
    if (typeof p === 'string' && p) out.parent = p;
    if (kind === 'ink') {
      const h = e.get(K.shapeHint);
      if (typeof h === 'string' && (INK_SHAPE_HINTS as readonly string[]).includes(h)) out.hint = h as ShapeKind;
      const o = e.get(K.overlay);
      if (typeof o === 'string' && o) out.overlayOf = o;
    }
    if (kind === 'connector') {
      const readBinding = (v: unknown): Binding | null | undefined => {
        if (v === null) return null;
        if (!isPlainObject(v) || typeof v.id !== 'string') return undefined;
        const b: Binding = { id: v.id };
        if (typeof v.a === 'string' && ANCHOR_SIDES.includes(v.a as AnchorSide)) b.a = v.a as AnchorSide;
        return b;
      };
      const ba = readBinding(e.get(K.bindA));
      const bb = readBinding(e.get(K.bindB));
      if (ba !== undefined) out.bindA = ba;
      if (bb !== undefined) out.bindB = bb;
      const pa = e.get(K.pointA);
      const pb = e.get(K.pointB);
      if (isVec(pa)) out.pointA = pa;
      if (isVec(pb)) out.pointB = pb;
    }
    return out;
  }

  /** One element, read from the document. An entry with a damaged kind is not an element. */
  get(id: string): CanvasElement | undefined {
    const e = this.map.get(id);
    return e ? this.read(id, e) : undefined;
  }

  /** The lookup function the geometry and connector helpers take. */
  readonly lookup: ElementLookup = (id) => this.get(id);

  /** Every element in the total order (z, ID), bottom first. Cached until the document changes: do not mutate the result. */
  list(): readonly CanvasElement[] {
    if (!this.sorted || this.sortedAt !== this.revisionCounter) {
      const all: CanvasElement[] = [];
      this.map.forEach((e, id) => {
        const el = this.read(id, e);
        if (el) all.push(el);
      });
      this.sorted = sortByZ(all);
      this.sortedAt = this.revisionCounter;
    }
    return this.sorted;
  }

  /** The stroke of an ink element (`id`, colour `c` and transform `x` as in the ink store), or undefined. */
  stroke(id: string): PlacedStroke | undefined {
    const el = this.get(id);
    return el ? decodeInkElement(el) : undefined;
  }

  fragment(id: string): Y.XmlFragment | undefined {
    const f = this.map.get(id)?.get(K.fragment);
    return f instanceof Y.XmlFragment ? f : undefined;
  }

  /** The plain text of a text element. */
  text(id: string): string {
    const f = this.fragment(id);
    return f ? fragmentText(f) : '';
  }

  bounds(id: string): Bounds | undefined {
    const el = this.get(id);
    return el ? elementBounds(el, this.lookup) : undefined;
  }

  /** The end points of a connector (undefined when `id` is not a connector). */
  connector(id: string): ResolvedConnector | undefined {
    const el = this.get(id);
    return el?.kind === 'connector' ? resolveConnector(el, this.lookup) : undefined;
  }

  /** The frame an element belongs to, or undefined when it has none or the named frame is gone or is not a frame. */
  parentOf(id: string): string | undefined {
    const p = this.get(id)?.parent;
    return p && this.get(p)?.kind === 'frame' ? p : undefined;
  }

  private childIndex(): Map<string, string[]> {
    const index = new Map<string, string[]>();
    this.map.forEach((e, id) => {
      const p = e.get(K.parent);
      if (typeof p === 'string' && p) {
        const list = index.get(p);
        if (list) list.push(id);
        else index.set(p, [id]);
      }
    });
    return index;
  }

  /** The direct children of a frame, in (z, ID) order. */
  childrenOf(frameId: string): CanvasElement[] {
    const out: CanvasElement[] = [];
    for (const id of this.childIndex().get(frameId) ?? []) {
      const el = this.get(id);
      if (el) out.push(el);
    }
    return sortByZ(out);
  }

  /** Every descendant of the given frames (children, their children...), without the frames themselves. Safe against a cycle a merge created. */
  descendantsOf(frameIds: Iterable<string>): string[] {
    const index = this.childIndex();
    const seen = new Set<string>(frameIds);
    const out: string[] = [];
    const stack = [...seen];
    while (stack.length > 0) {
      const f = stack.pop()!;
      for (const c of index.get(f) ?? []) {
        if (seen.has(c)) continue;
        seen.add(c);
        out.push(c);
        stack.push(c);
      }
    }
    return out;
  }

  /**
   * The ink elements that annotate the given images (their overlays), in no particular order. An overlay whose image is gone is not returned for it (it is ordinary ink again). Not recursive:
   * an overlay is ink, and ink has no overlay.
   */
  overlaysOf(imageIds: Iterable<string>): string[] {
    const wanted = new Set(imageIds);
    if (wanted.size === 0) return [];
    const out: string[] = [];
    this.map.forEach((e, id) => {
      if (e.get(K.kind) !== 'ink') return;
      const o = e.get(K.overlay);
      if (typeof o === 'string' && wanted.has(o) && this.map.get(o)?.get(K.kind) === 'image') out.push(id);
    });
    return out;
  }

  /** The connectors with an end bound to `id`. */
  connectorsBoundTo(id: string): CanvasElement[] {
    const out: CanvasElement[] = [];
    this.map.forEach((e, cid) => {
      if (e.get(K.kind) !== 'connector') return;
      const ba = e.get(K.bindA) as { id?: unknown } | null | undefined;
      const bb = e.get(K.bindB) as { id?: unknown } | null | undefined;
      if (ba?.id === id || bb?.id === id) {
        const el = this.read(cid, e);
        if (el) out.push(el);
      }
    });
    return out;
  }

  // ---------------------------------------------------------------------------------------------------- limits

  usage(): CanvasUsage {
    const byKind = Object.fromEntries(ELEMENT_KINDS.map((k) => [k, 0])) as Record<ElementKind, number>;
    let inkBytes = 0;
    this.map.forEach((e) => {
      const k = e.get(K.kind);
      if (typeof k === 'string' && KINDS.includes(k)) byKind[k as ElementKind]++;
      if (k === 'ink') {
        const d = e.get(K.data);
        if (d instanceof Uint8Array) inkBytes += d.length + CANVAS_LIMITS.inkByteOverhead;
      }
    });
    return { elements: this.map.size, inkElements: byKind.ink, inkBytes, byKind };
  }

  /** The canvas against the limits. `full` means the editor offers "Continue in a new canvas". */
  status(): CanvasStatus {
    const u = this.usage();
    const elementsRemaining = CANVAS_LIMITS.maxElements - u.elements;
    const inkBytesRemaining = CANVAS_LIMITS.maxEncodedInkBytes - u.inkBytes;
    return {
      ...u,
      elementsRemaining,
      inkBytesRemaining,
      full: elementsRemaining <= 0 || inkBytesRemaining <= CANVAS_LIMITS.inkByteOverhead,
      overLimit: elementsRemaining < 0 || inkBytesRemaining < 0,
    };
  }

  /** The size of the whole document as one update, in bytes (compare with `CANVAS_LIMITS.maxDocBytes`). */
  encodedSize(): number {
    return Y.encodeStateAsUpdate(this.doc).length;
  }

  /** Throws `doc-too-large` when the encoded document is over the PD-161 ceiling. */
  assertDocSize(): void {
    const size = this.encodedSize();
    if (size > CANVAS_LIMITS.maxDocBytes) throw new CanvasError('doc-too-large', `canvas: the document is ${size} bytes; the ceiling is ${CANVAS_LIMITS.maxDocBytes}`);
  }

  // ---------------------------------------------------------------------------------------------------- adding

  private validateInit(init: ElementInit): void {
    const bad = (m: string): never => {
      throw new CanvasError('invalid-element', `canvas: element ${String(init.id).slice(0, 40)}: ${m}`);
    };
    if (typeof init.id !== 'string' || init.id.length === 0 || init.id.length > CANVAS_LIMITS.maxIdLength) bad('the id must be 1 to 128 characters');
    if (!KINDS.includes(init.kind)) bad('unknown kind');
    if (init.z !== undefined && !isOrderKey(init.z)) throw new CanvasError('invalid-order-key', `canvas: element ${init.id}: invalid z key`);
    if (init.transform !== undefined) toField(init.transform);
    if (BOX_KINDS.has(init.kind) && (!isNumber(init.w) || !isNumber(init.h))) bad('a box element needs a finite w and h');
    if (init.w !== undefined && (!isNumber(init.w) || init.w < 0)) bad('w must be a finite number of at least 0');
    if (init.h !== undefined && (!isNumber(init.h) || init.h < 0)) bad('h must be a finite number of at least 0');
    if (init.style !== undefined && !isPlainObject(init.style)) bad('style must be an object');
    if (init.kind === 'ink') {
      if (!(init.data instanceof Uint8Array) || init.data.length === 0) bad('an ink element needs its stroke blob in data');
    } else if (init.data !== undefined && !isPlainObject(init.data)) bad('data must be an object');
    if (init.kind === 'shape') {
      const shape = (init.data as Record<string, unknown> | undefined)?.shape;
      if (shape !== undefined && !CANVAS_SHAPES.includes(shape as never)) bad('unknown shape');
    }
    if (init.color !== undefined && !isInkColor(init.color)) bad('colour must be auto, #rrggbb or #rrggbbaa');
    if (init.hint !== undefined && (init.kind !== 'ink' || !INK_SHAPE_HINTS.includes(init.hint))) bad('only an ink element has a shape hint, and it must be a known shape');
    if (init.overlayOf !== undefined && (init.kind !== 'ink' || typeof init.overlayOf !== 'string' || init.overlayOf.length === 0 || init.overlayOf.length > CANVAS_LIMITS.maxIdLength || init.overlayOf === init.id)) bad('only an ink element has an overlay target, and it must be an element id');
    if (init.parent !== undefined && (typeof init.parent !== 'string' || !init.parent)) bad('parent must be a frame id');
    if (init.text !== undefined && (init.kind !== 'text' || typeof init.text !== 'string')) bad('only a text element has text');
    if (init.richText !== undefined && (init.kind !== 'text' || !Array.isArray(init.richText))) bad('only a text element has rich text');
    if (init.kind !== 'connector' && (init.bindA !== undefined || init.bindB !== undefined || init.pointA !== undefined || init.pointB !== undefined)) bad('only a connector has bindings and end points');
    toBinding(init.bindA);
    toBinding(init.bindB);
    if (init.pointA !== undefined && !isVec(init.pointA)) bad('pointA must be two finite numbers');
    if (init.pointB !== undefined && !isVec(init.pointB)) bad('pointB must be two finite numbers');
  }

  private entry(init: ElementInit, z: string): Y.Map<unknown> {
    const e = new Y.Map<unknown>();
    e.set(K.kind, init.kind);
    e.set(K.z, z);
    if (init.transform !== undefined) e.set(K.transform, toField(init.transform));
    if (init.w !== undefined) e.set(K.width, init.w);
    if (init.h !== undefined) e.set(K.height, init.h);
    if (init.style) e.set(K.style, { ...init.style });
    if (init.data !== undefined) e.set(K.data, init.data instanceof Uint8Array ? init.data : { ...init.data });
    if (init.color && init.color !== 'auto') e.set(K.color, init.color);
    if (init.hint) e.set(K.shapeHint, init.hint);
    if (init.overlayOf) e.set(K.overlay, init.overlayOf);
    if (init.parent) e.set(K.parent, init.parent);
    const ba = toBinding(init.bindA);
    const bb = toBinding(init.bindB);
    if (ba !== undefined) e.set(K.bindA, ba);
    if (bb !== undefined) e.set(K.bindB, bb);
    if (init.pointA) e.set(K.pointA, [init.pointA[0], init.pointA[1]]);
    if (init.pointB) e.set(K.pointB, [init.pointB[0], init.pointB[1]]);
    if (init.kind === 'text') e.set(K.fragment, new Y.XmlFragment()); // integrated by the caller's set(); filled after that
    return e;
  }

  private topZ(): string | null {
    let topZ: string | null = null;
    let topId = '';
    this.map.forEach((e, id) => {
      const z = e.get(K.z);
      if (!isOrderKey(z)) return;
      if (topZ === null || compareZ(z, id, topZ, topId) > 0) {
        topZ = z;
        topId = id;
      }
    });
    return topZ;
  }

  /**
   * Add elements in one transaction. The whole batch is refused, with nothing written, when it exceeds 300 elements (350 when
   * it is all ink), would take the canvas past 10,000 elements or 3 MiB of encoded ink, repeats an ID or names one that
   * exists, or names a parent that is not a frame. Elements without `z` go above the current top in batch order.
   */
  addMany(inits: readonly ElementInit[], options: AddOptions = {}): string[] {
    if (inits.length === 0) return [];
    for (const init of inits) this.validateInit(init);
    const limit = batchLimit(inits);
    if (inits.length > limit) throw new CanvasError('batch-too-large', `canvas: a transaction holds at most ${limit} elements (${inits.length} given); split the batch with chunkElements`);
    const ids = new Set<string>();
    for (const init of inits) {
      if (ids.has(init.id) || this.map.has(init.id)) throw new CanvasError('duplicate-id', `canvas: element ${init.id} already exists`);
      ids.add(init.id);
    }
    const usage = this.usage();
    if (usage.elements + inits.length > CANVAS_LIMITS.maxElements) throw new CanvasError('too-many-elements', `canvas: a canvas holds at most ${CANVAS_LIMITS.maxElements} elements`);
    let inkBytes = 0;
    for (const init of inits) if (init.kind === 'ink') inkBytes += (init.data as Uint8Array).length + CANVAS_LIMITS.inkByteOverhead;
    if (usage.inkBytes + inkBytes > CANVAS_LIMITS.maxEncodedInkBytes) throw new CanvasError('too-much-encoded-ink', `canvas: a canvas holds at most ${CANVAS_LIMITS.maxEncodedInkBytes} bytes of encoded ink`);
    this.checkParents(inits);
    this.checkOverlays(inits);
    const missing = inits.filter((i) => i.z === undefined).length;
    const fresh = missing > 0 ? keysAfter(this.topZ(), missing) : [];
    let next = 0;
    const planned = inits.map((init) => ({ init, z: init.z ?? fresh[next++]! }));
    if (options.checkDocSize) {
      const estimate = planned.reduce((n, p) => n + 60 + (p.init.data instanceof Uint8Array ? p.init.data.length : 40), 0);
      if (this.encodedSize() + estimate > CANVAS_LIMITS.maxDocBytes) throw new CanvasError('doc-too-large', `canvas: the document would pass ${CANVAS_LIMITS.maxDocBytes} bytes`);
    }
    this.doc.transact(() => {
      for (const { init, z } of planned) {
        const e = this.entry(init, z);
        this.map.set(init.id, e);
        if (init.kind === 'text' && init.richText) fillFragmentRuns(e.get(K.fragment) as Y.XmlFragment, init.richText);
        else if (init.kind === 'text' && init.text) fillFragment(e.get(K.fragment) as Y.XmlFragment, init.text);
      }
    }, this.origin);
    return planned.map((p) => p.init.id);
  }

  add(init: ElementInit): string {
    return this.addMany([init])[0]!;
  }

  /** Add a stroke as ink element(s): a stroke over 12,000 points is split (needs `newId` here or in the store options). Returns the IDs written. */
  addInk(stroke: Parameters<typeof inkElements>[0], opt: InkElementOptions = {}): string[] {
    return this.addMany(inkElements(stroke, { newId: this.newId, ...opt }));
  }

  private checkParents(inits: readonly ElementInit[]): void {
    const inBatch = new Map(inits.map((i) => [i.id, i]));
    const parentOf = (id: string): string | undefined => {
      const b = inBatch.get(id);
      return b ? b.parent : (this.map.get(id)?.get(K.parent) as string | undefined);
    };
    for (const init of inits) {
      if (!init.parent) continue;
      const kind = inBatch.get(init.parent)?.kind ?? this.get(init.parent)?.kind;
      if (kind !== 'frame') throw new CanvasError('invalid-parent', `canvas: element ${init.id}: the parent ${init.parent} is not a frame`);
      const seen = new Set([init.id]);
      for (let p: string | undefined = init.parent; p; p = parentOf(p)) {
        if (seen.has(p)) throw new CanvasError('frame-cycle', `canvas: element ${init.id} would be inside itself`);
        seen.add(p);
      }
    }
  }

  /** An ink element's `overlayOf` must name an image element that exists or is in the same batch. */
  private checkOverlays(inits: readonly ElementInit[]): void {
    const inBatch = new Map(inits.map((i) => [i.id, i]));
    for (const init of inits) {
      if (init.overlayOf === undefined) continue;
      const kind = inBatch.get(init.overlayOf)?.kind ?? this.map.get(init.overlayOf)?.get(K.kind);
      if (kind !== 'image') throw new CanvasError('invalid-parent', `canvas: element ${init.id}: the overlay target ${init.overlayOf} is not an image`);
    }
  }

  // ---------------------------------------------------------------------------------------------------- changing

  private write(fn: () => void): void {
    this.doc.transact(fn, this.origin);
  }

  /** Expand `ids` to the existing elements, plus the descendants of frames among them when `withChildren`. */
  private expand(ids: readonly string[], withChildren: boolean): string[] {
    const set = new Set(ids.filter((id) => this.map.has(id)));
    if (withChildren) {
      const frames = [...set].filter((id) => this.map.get(id)?.get(K.kind) === 'frame');
      if (frames.length > 0) for (const d of this.descendantsOf(frames)) set.add(d);
      const images = [...set].filter((id) => this.map.get(id)?.get(K.kind) === 'image');
      if (images.length > 0) for (const d of this.overlaysOf(images)) set.add(d);
    }
    return [...set];
  }

  /**
   * Compose `m` with the transform of each element (a move, a scale or a rotation of a selection) and write only `x`, never
   * the data. A connector has no transform: its free end points move, and its bound ends follow their targets. A no-op for
   * elements that are gone (delete wins over move).
   */
  transform(ids: readonly string[], m: Readonly<Matrix>, options: TransformOptions = {}): void {
    toField(m);
    const targets = this.expand(ids, options.withChildren ?? true);
    if (targets.length === 0) return;
    this.write(() => {
      for (const id of targets) {
        const e = this.map.get(id);
        if (!e) continue;
        if (e.get(K.kind) === 'connector') {
          const el = this.read(id, e);
          if (!el) continue;
          const ends = [
            [el.bindA, el.pointA, K.pointA],
            [el.bindB, el.pointB, K.pointB],
          ] as const;
          for (const [bind, point, key] of ends) {
            if (bind && this.map.has(bind.id)) continue; // a bound end follows its target
            const p = point ?? [0, 0];
            e.set(key, [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]);
          }
          continue;
        }
        const cur = matrixOf(e.get(K.transform) as number[] | undefined);
        e.set(K.transform, matrixToField(multiply(cur, m)));
      }
    });
  }

  /** Translate by (dx, dy). */
  move(ids: readonly string[], dx: number, dy: number, options: TransformOptions = {}): void {
    this.transform(ids, translation(dx, dy), options);
  }

  /** Rotate by `angle` radians about `center` (default: the centre of the selection's bounds). */
  rotate(ids: readonly string[], angle: number, center?: Vec, options: TransformOptions = {}): void {
    if (!Number.isFinite(angle)) throw new CanvasError('invalid-transform', 'canvas: the angle must be finite');
    let c = center;
    if (!c) {
      const els = this.expand(ids, options.withChildren ?? true)
        .map((id) => this.get(id))
        .filter((e): e is CanvasElement => !!e);
      const b = selectionBounds(els, this.lookup);
      if (!b) return;
      c = boundsCenter(b);
    }
    this.transform(ids, rotateAbout(angle, c[0], c[1]), options);
  }

  /**
   * Set the size of a box element, and optionally its transform (resizing from a corner other than the top-left moves the
   * origin). Ink and connectors have no size: resize them with `transform`. A no-op for an element that is gone.
   */
  resize(id: string, w: number, h: number, transform?: Matrix): void {
    if (!isNumber(w) || !isNumber(h) || w < 0 || h < 0) throw new CanvasError('invalid-element', 'canvas: w and h must be finite numbers of at least 0');
    const e = this.map.get(id);
    if (!e) return;
    if (!BOX_KINDS.has(e.get(K.kind) as string)) throw new CanvasError('invalid-element', 'canvas: only a box element has a size');
    const field = transform ? toField(transform) : undefined;
    this.write(() => {
      e.set(K.width, w);
      e.set(K.height, h);
      if (field) e.set(K.transform, field);
    });
  }

  /** Merge a patch into the style (the style is one value: concurrent restyles of one element are last-writer-wins). A key set to `undefined` is removed. */
  restyle(ids: readonly string[], patch: Partial<ElementStyle>): void {
    this.write(() => {
      for (const id of ids) {
        const e = this.map.get(id);
        if (!e) continue;
        const cur = e.get(K.style);
        const next: Record<string, unknown> = { ...(isPlainObject(cur) ? cur : {}), ...patch };
        for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
        e.set(K.style, next);
      }
    });
  }

  /** Recolour ink elements (`auto`, `#rrggbb` or `#rrggbbaa`). Other kinds are untouched. */
  recolor(ids: readonly string[], color: string): void {
    if (!isInkColor(color)) throw new CanvasError('invalid-element', 'canvas: colour must be auto, #rrggbb or #rrggbbaa');
    this.write(() => {
      for (const id of ids) {
        const e = this.map.get(id);
        if (e && e.get(K.kind) === 'ink') e.set(K.color, color);
      }
    });
  }

  /** Merge a patch into the data object of a non-ink element (`shape`, `item`, `sha`...). */
  setData(id: string, patch: Record<string, unknown>): void {
    const e = this.map.get(id);
    if (!e || e.get(K.kind) === 'ink') return;
    const cur = e.get(K.data);
    const next = { ...(isPlainObject(cur) ? cur : {}), ...patch };
    if (e.get(K.kind) === 'shape' && next.shape !== undefined && !CANVAS_SHAPES.includes(next.shape as never)) throw new CanvasError('invalid-element', 'canvas: unknown shape');
    this.write(() => e.set(K.data, next));
  }

  /** Replace the text of a text element. For live editing use the fragment with a Tiptap `Collaboration` binding instead. */
  setText(id: string, text: string): void {
    const f = this.fragment(id);
    if (!f) return;
    this.write(() => {
      if (f.length > 0) f.delete(0, f.length);
      fillFragment(f, text);
    });
  }

  /** Set one element's z key (an explicit key, for a drag that computed it). */
  setZ(id: string, z: string): void {
    if (!isOrderKey(z)) throw new CanvasError('invalid-order-key', 'canvas: invalid z key');
    const e = this.map.get(id);
    if (e) this.write(() => e.set(K.z, z));
  }

  /** The z key that puts an element between two neighbours of the current order (`null` is an open end). */
  zBetween(below: string | null, above: string | null): string {
    const lo = below ? this.map.get(below)?.get(K.z) : null;
    const hi = above ? this.map.get(above)?.get(K.z) : null;
    return keyBetween(typeof lo === 'string' ? lo : null, typeof hi === 'string' ? hi : null);
  }

  /**
   * Bring to front, send to back, or move one place forward or backward. Several elements keep their relative order. A
   * no-op for elements that are gone and for an element already there.
   */
  reorder(ids: readonly string[], move: ReorderMove): void {
    const wanted = new Set(ids.filter((id) => this.map.has(id)));
    if (wanted.size === 0) return;
    const order = sortByZ(this.list().map((e) => ({ id: e.id, z: e.z })));
    const chosen = order.filter((o) => wanted.has(o.id));
    const writes: [string, string][] = [];
    if (move === 'front' || move === 'back') {
      const rest = order.filter((o) => !wanted.has(o.id));
      const keys = move === 'front' ? keysAfter(rest.length ? rest[rest.length - 1]!.z : null, chosen.length) : this.keysBelow(rest.length ? rest[0]!.z : null, chosen.length);
      chosen.forEach((c, i) => writes.push([c.id, keys[i]!]));
    } else {
      // one place at a time, starting from the side the move heads for, so selected elements do not jump over each other
      let working = order.slice();
      for (const c of move === 'forward' ? chosen.slice().reverse() : chosen) {
        const z = reorderKey(working, c.id, move);
        if (z === undefined) continue;
        writes.push([c.id, z]);
        working = sortByZ(working.map((o) => (o.id === c.id ? { id: o.id, z } : o)));
      }
    }
    if (writes.length === 0) return;
    this.write(() => {
      for (const [id, z] of writes) this.map.get(id)?.set(K.z, z);
    });
  }

  private keysBelow(bottom: string | null, n: number): string[] {
    const out: string[] = [];
    let hi = isOrderKey(bottom) ? bottom : null;
    for (let i = 0; i < n; i++) {
      hi = keyBetween(null, hi);
      out.push(hi);
    }
    return out.reverse();
  }

  /** Put elements into a frame, or (with `null`) out of any frame. Refuses a parent that is not a frame and a cycle. A no-op for elements that are gone. */
  reparent(ids: readonly string[], frameId: string | null): void {
    if (frameId !== null) {
      if (this.get(frameId)?.kind !== 'frame') throw new CanvasError('invalid-parent', `canvas: ${frameId} is not a frame`);
      const frames = ids.filter((id) => this.map.get(id)?.get(K.kind) === 'frame');
      const inside = new Set([...ids, ...this.descendantsOf(frames)]);
      let p: string | undefined = frameId;
      for (let hops = 0; p && hops < CANVAS_LIMITS.maxElements; hops++) {
        if (inside.has(p)) throw new CanvasError('frame-cycle', 'canvas: a frame cannot be moved inside itself');
        p = this.map.get(p)?.get(K.parent) as string | undefined;
      }
    }
    this.write(() => {
      for (const id of ids) {
        const e = this.map.get(id);
        if (!e) continue;
        if (frameId) e.set(K.parent, frameId);
        else e.delete(K.parent);
      }
    });
  }

  /**
   * Bind (or, with `null`, unbind) one end of a connector. Binding writes only that end's key, so rebinding both ends of one
   * connector on two replicas merges. A free point may be given: it is where the end sits while unbound. A no-op when the
   * connector is gone.
   */
  bindConnector(id: string, end: 'a' | 'b', target: string | null, options: { anchor?: AnchorSide; freePoint?: Vec } = {}): void {
    const e = this.map.get(id);
    if (!e) return;
    if (e.get(K.kind) !== 'connector') throw new CanvasError('invalid-element', 'canvas: only a connector has bindings');
    if (target !== null) {
      if (target === id) throw new CanvasError('invalid-element', 'canvas: a connector cannot bind to itself');
      const kind = this.map.get(target)?.get(K.kind);
      if (kind === undefined) throw new CanvasError('unknown-element', `canvas: ${target} does not exist`);
      if (kind === 'connector') throw new CanvasError('invalid-element', 'canvas: a connector cannot bind to a connector');
    }
    if (options.freePoint !== undefined && !isVec(options.freePoint)) throw new CanvasError('invalid-element', 'canvas: the free point must be two finite numbers');
    const binding = target === null ? null : toBinding({ id: target, a: options.anchor });
    this.write(() => {
      e.set(end === 'a' ? K.bindA : K.bindB, binding);
      if (options.freePoint) e.set(end === 'a' ? K.pointA : K.pointB, [options.freePoint[0], options.freePoint[1]]);
    });
  }

  /**
   * Delete elements. Returns the IDs that existed. A frame's children are released (their parent is cleared) unless
   * `deleteChildren`. A connector bound to a deleted element is kept, unbound, with its free point where that end was.
   */
  remove(ids: readonly string[], options: RemoveOptions = {}): string[] {
    const gone = new Set(this.expand(ids, options.deleteChildren ?? false));
    if (gone.size === 0) return [];
    // an image's overlay ink is the image's own and leaves with it
    const images = [...gone].filter((id) => this.map.get(id)?.get(K.kind) === 'image');
    if (images.length > 0) for (const o of this.overlaysOf(images)) gone.add(o);
    // the places of connector ends that lose their target, read before the deletion
    const refree: { id: string; a?: Vec; b?: Vec }[] = [];
    const orphans: string[] = [];
    this.map.forEach((e, cid) => {
      if (gone.has(cid)) return;
      const p = e.get(K.parent);
      if (typeof p === 'string' && gone.has(p)) orphans.push(cid);
      if (e.get(K.kind) !== 'connector') return;
      const ba = e.get(K.bindA) as { id?: unknown } | null | undefined;
      const bb = e.get(K.bindB) as { id?: unknown } | null | undefined;
      const lostA = typeof ba?.id === 'string' && gone.has(ba.id);
      const lostB = typeof bb?.id === 'string' && gone.has(bb.id);
      if (!lostA && !lostB) return;
      const el = this.read(cid, e);
      if (!el) return;
      const r = resolveConnector(el, this.lookup);
      refree.push({ id: cid, a: lostA ? r.a : undefined, b: lostB ? r.b : undefined });
    });
    this.write(() => {
      for (const id of gone) this.map.delete(id);
      for (const r of refree) {
        const e = this.map.get(r.id);
        if (!e) continue;
        if (r.a) {
          e.set(K.bindA, null);
          e.set(K.pointA, r.a);
        }
        if (r.b) {
          e.set(K.bindB, null);
          e.set(K.pointB, r.b);
        }
      }
      for (const id of orphans) this.map.get(id)?.delete(K.parent);
    });
    return [...gone];
  }

  // ---------------------------------------------------------------------------------------------------- snapshots

  /** A canonical JSON string of the whole document (IDs and keys sorted, binary as hex, fragments as XML) for byte-for-byte comparison of replicas. */
  canonicalJson(): string {
    const out: Record<string, unknown> = {};
    for (const id of Array.from(this.map.keys()).sort()) {
      const e = this.map.get(id)!;
      const o: Record<string, unknown> = {};
      for (const k of Array.from(e.keys()).sort()) {
        const v = e.get(k);
        o[k] = v instanceof Uint8Array ? `u8:${bytesToHex(v)}` : v instanceof Y.XmlFragment ? `xml:${v.toString()}` : v;
      }
      out[id] = o;
    }
    return JSON.stringify(out);
  }
}
