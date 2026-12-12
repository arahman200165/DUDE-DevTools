/**
 * Copy, paste and duplicate for a canvas (PD-233, Milestone 991 part B). A selection is serialised to a versioned JSON payload (`dude-savesphere-canvas-clipboard`, version 1) that another canvas
 * (or another browser tab) can paste: frames carry their children, connectors between selected elements keep their bindings (an end whose target is not copied is frozen at the point it
 * had), relative z order is preserved, ink elements carry their stroke blob (base64), text elements their formatted runs. Paste gives every element a NEW ID, remaps bindings and frame parents,
 * places the group at a point or by a delta, and refuses more than 300 elements (one transaction).
 *
 * The payload is untrusted: it can come from any page or any other application. `parseClipboard` rebuilds every element from an allow-list, so nothing it does not know survives: unknown keys,
 * unknown kinds and shapes, non-finite or absurd numbers, colours that are not `#rrggbb[aa]` or a token name, links that are not http, https or mailto, ink blobs that do not decode, a parent that
 * is not a frame in the payload, a frame cycle, a binding to something outside the payload, a duplicate ID. A payload over 8 MiB, with more than 300 elements or nested too deep is refused.
 */
import { isInkColor, unpackStrokeData } from '@dude-devtools/savesphere-ink';
import { resolveConnector } from '../connectors.js';
import { CANVAS_LIMITS } from '../constants.js';
import { selectionBounds } from '../element-geometry.js';
import { boundsCenter, IDENTITY, invert, matrixOf, multiply, translation } from '../geometry.js';
import { fragmentRuns, type RichText, type TextRun } from '../text.js';
import type { CanvasStore } from '../store.js';
import { ANCHOR_SIDES, CANVAS_SHAPES, type AnchorSide, type Bounds, type CanvasElement, type ElementInit, type ElementKind, type Matrix, type Vec } from '../types.js';
import { movingSet } from './selection.js';

export const CLIPBOARD_FORMAT = 'dude-savesphere-canvas-clipboard';
export const CLIPBOARD_VERSION = 1;
/** The MIME type a host may use beside `text/plain` (the payload is the same JSON). */
export const CLIPBOARD_MIME = 'application/x-dude-savesphere-canvas+json';

export const CLIPBOARD_LIMITS = {
  maxElements: CANVAS_LIMITS.maxElementsPerTransaction,
  maxBytes: 8 * 1024 * 1024,
  maxInkBlobBytes: 256 * 1024,
  maxParagraphs: 500,
  maxRunsPerParagraph: 200,
  maxTextChars: 20_000,
  maxStringChars: 200,
  maxCoordinate: 1e7,
  maxStrokeWidth: 64,
  maxLinkChars: 2048,
} as const;

export interface ClipboardElement {
  id: string;
  kind: ElementKind;
  transform?: number[];
  w?: number;
  h?: number;
  style?: { stroke?: string; fill?: string | null; sw?: number; title?: string };
  /** `d` of a non-ink element, reduced to the keys its kind knows. */
  data?: Record<string, unknown>;
  /** The stroke blob of an ink element, base64. */
  ink?: string;
  color?: string;
  parent?: string;
  text?: RichText;
  bindA?: { id: string; a?: AnchorSide } | null;
  bindB?: { id: string; a?: AnchorSide } | null;
  pointA?: Vec;
  pointB?: Vec;
}

export interface ClipboardPayload {
  format: typeof CLIPBOARD_FORMAT;
  version: typeof CLIPBOARD_VERSION;
  /** World bounds of the copied elements, so a paste can centre them on a point. */
  bounds: Bounds;
  /** In draw order, bottom first. */
  elements: ClipboardElement[];
}

// ---------------------------------------------------------------------------------------------------- base64 (no host globals)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP: Record<string, number> = Object.fromEntries(Array.from(B64, (c, i) => [c, i]));

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? '=' : B64[c & 63]!;
  }
  return out;
}

/** Decode standard base64; `undefined` for anything that is not valid (a bad character, bad padding, a length that is not a multiple of four). */
export function base64ToBytes(text: string): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = B64_LOOKUP[text[i]!]!;
    const c1 = B64_LOOKUP[text[i + 1]!]!;
    const c2 = text[i + 2] === '=' ? 0 : B64_LOOKUP[text[i + 2]!]!;
    const c3 = text[i + 3] === '=' ? 0 : B64_LOOKUP[text[i + 3]!]!;
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- serialise

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export class ClipboardError extends Error {
  constructor(
    readonly code: 'empty' | 'too-many-elements',
    message: string,
  ) {
    super(message);
    this.name = 'ClipboardError';
  }
}

/**
 * Serialise `ids` (and the descendants of selected frames, and the connectors that join two of the copied elements). Throws `ClipboardError` for an empty selection and for more than 300
 * elements. Reading the store never changes it.
 */
export function serializeSelection(store: CanvasStore, ids: Iterable<string>): ClipboardPayload {
  const chosen = new Set(movingSet(store, ids));
  if (chosen.size === 0) throw new ClipboardError('empty', 'nothing to copy');
  // a connector between two copied elements comes along
  for (const el of store.list()) {
    if (el.kind !== 'connector' || chosen.has(el.id)) continue;
    if (el.bindA && el.bindB && chosen.has(el.bindA.id) && chosen.has(el.bindB.id)) chosen.add(el.id);
  }
  if (chosen.size > CLIPBOARD_LIMITS.maxElements) throw new ClipboardError('too-many-elements', `a copy holds at most ${CLIPBOARD_LIMITS.maxElements} elements (${chosen.size} selected)`);
  const els = store.list().filter((e) => chosen.has(e.id));
  const elements: ClipboardElement[] = els.map((el) => serializeElement(store, el, chosen));
  const bounds = selectionBounds(els, store.lookup) ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
  return { format: CLIPBOARD_FORMAT, version: CLIPBOARD_VERSION, bounds, elements };
}

function serializeElement(store: CanvasStore, el: CanvasElement, inSet: ReadonlySet<string>): ClipboardElement {
  const out: ClipboardElement = { id: el.id, kind: el.kind };
  if (el.transform) out.transform = [...el.transform];
  if (finite(el.w)) out.w = el.w;
  if (finite(el.h)) out.h = el.h;
  if (el.style) {
    const s: NonNullable<ClipboardElement['style']> = {};
    if (typeof el.style.stroke === 'string') s.stroke = el.style.stroke;
    if (typeof el.style.fill === 'string' || el.style.fill === null) s.fill = el.style.fill;
    if (finite(el.style.sw)) s.sw = el.style.sw;
    if (typeof el.style.title === 'string') s.title = el.style.title;
    out.style = s;
  }
  if (el.kind === 'ink') {
    if (el.data instanceof Uint8Array) out.ink = bytesToBase64(el.data);
    if (el.color) out.color = el.color;
  } else if (el.data && !(el.data instanceof Uint8Array)) out.data = { ...el.data };
  if (el.parent && inSet.has(el.parent)) out.parent = el.parent;
  if (el.kind === 'text') {
    const f = store.fragment(el.id);
    out.text = f ? fragmentRuns(f) : [];
  }
  if (el.kind === 'connector') {
    const r = resolveConnector(el, store.lookup);
    out.pointA = r.a;
    out.pointB = r.b;
    out.bindA = el.bindA && inSet.has(el.bindA.id) ? { id: el.bindA.id, ...(el.bindA.a ? { a: el.bindA.a } : {}) } : null;
    out.bindB = el.bindB && inSet.has(el.bindB.id) ? { id: el.bindB.id, ...(el.bindB.a ? { a: el.bindB.a } : {}) } : null;
  }
  return out;
}

export const stringifyClipboard = (payload: ClipboardPayload): string => JSON.stringify(payload);

// ---------------------------------------------------------------------------------------------------- parse (hostile input)

export type ParseResult = { ok: true; payload: ClipboardPayload } | { ok: false; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const KINDS: readonly ElementKind[] = ['ink', 'text', 'shape', 'connector', 'image', 'card', 'frame'];
const BOX: ReadonlySet<string> = new Set(['text', 'shape', 'image', 'card', 'frame']);
const TOKEN_COLORS = ['fg', 'muted', 'accent', 'bg', 'surface', 'border'];
const HEX = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_LINK = /^(?:https?:\/\/|mailto:)[^\s<>"']+$/i;
const SHA = /^[0-9a-f]{64}$/;

const colorOk = (v: unknown): v is string => typeof v === 'string' && (HEX.test(v) || TOKEN_COLORS.includes(v));
const idOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= CANVAS_LIMITS.maxIdLength;
const coord = (n: unknown): n is number => finite(n) && Math.abs(n) <= CLIPBOARD_LIMITS.maxCoordinate;
const vec = (v: unknown): Vec | undefined => (Array.isArray(v) && v.length === 2 && coord(v[0]) && coord(v[1]) ? [v[0], v[1]] : undefined);
/** Drop control characters other than tab and newline (they have no business in a label or a text run). */
function stripControls(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127) continue;
    out += s[i];
  }
  return out;
}
const clip = (s: string): string => stripControls(s).slice(0, CLIPBOARD_LIMITS.maxStringChars);

function cleanRuns(v: unknown): RichText | undefined {
  if (!Array.isArray(v) || v.length > CLIPBOARD_LIMITS.maxParagraphs) return undefined;
  const paragraphs: TextRun[][] = [];
  let chars = 0;
  for (const p of v) {
    if (!Array.isArray(p) || p.length > CLIPBOARD_LIMITS.maxRunsPerParagraph) return undefined;
    const runs: TextRun[] = [];
    for (const r of p) {
      if (!isObject(r)) return undefined;
      const t = own(r, 't');
      if (typeof t !== 'string') return undefined;
      const text = stripControls(t);
      chars += text.length;
      if (chars > CLIPBOARD_LIMITS.maxTextChars) return undefined;
      const run: TextRun = { t: text };
      if (own(r, 'bold') === true) run.bold = true;
      if (own(r, 'italic') === true) run.italic = true;
      if (own(r, 'strike') === true) run.strike = true;
      if (own(r, 'code') === true) run.code = true;
      const link = own(r, 'link');
      if (typeof link === 'string' && link.length <= CLIPBOARD_LIMITS.maxLinkChars && SAFE_LINK.test(link)) run.link = link;
      runs.push(run);
    }
    paragraphs.push(runs);
  }
  return paragraphs;
}

function cleanStyle(v: unknown): ClipboardElement['style'] | undefined {
  if (!isObject(v)) return undefined;
  const out: NonNullable<ClipboardElement['style']> = {};
  const stroke = own(v, 'stroke');
  if (colorOk(stroke)) out.stroke = stroke;
  const fill = own(v, 'fill');
  if (colorOk(fill) || fill === null) out.fill = fill;
  const sw = own(v, 'sw');
  if (finite(sw) && sw >= 0 && sw <= CLIPBOARD_LIMITS.maxStrokeWidth) out.sw = sw;
  const title = own(v, 'title');
  if (typeof title === 'string') out.title = clip(title);
  return out;
}

function cleanData(kind: ElementKind, v: unknown): Record<string, unknown> | undefined {
  if (!isObject(v)) return undefined;
  if (kind === 'shape') {
    const shape = own(v, 'shape');
    return typeof shape === 'string' && (CANVAS_SHAPES as readonly string[]).includes(shape) ? { shape } : undefined;
  }
  if (kind === 'card') {
    const out: Record<string, unknown> = {};
    const item = own(v, 'item');
    if (idOk(item)) out.item = item;
    const title = own(v, 'title');
    if (typeof title === 'string') out.title = clip(title);
    const snippet = own(v, 'snippet');
    if (typeof snippet === 'string') out.snippet = stripControls(snippet).slice(0, 600);
    const tags = own(v, 'tags');
    if (Array.isArray(tags)) out.tags = tags.filter((t): t is string => typeof t === 'string').slice(0, 8).map((t) => clip(t).slice(0, 64));
    return out;
  }
  if (kind === 'image') {
    const out: Record<string, unknown> = {};
    const sha = own(v, 'sha');
    if (typeof sha === 'string' && SHA.test(sha)) out.sha = sha;
    const alt = own(v, 'alt');
    if (typeof alt === 'string') out.alt = clip(alt);
    return out;
  }
  return undefined;
}

function cleanBinding(v: unknown): { id: string; a?: AnchorSide } | null {
  if (!isObject(v)) return null;
  const id = own(v, 'id');
  if (!idOk(id)) return null;
  const a = own(v, 'a');
  return typeof a === 'string' && (ANCHOR_SIDES as readonly string[]).includes(a) ? { id, a: a as AnchorSide } : { id };
}

function cleanElement(raw: unknown): ClipboardElement | undefined {
  if (!isObject(raw)) return undefined;
  const id = own(raw, 'id');
  const kind = own(raw, 'kind');
  if (!idOk(id) || typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) return undefined;
  const k = kind as ElementKind;
  const out: ClipboardElement = { id, kind: k };
  const x = own(raw, 'transform');
  if (x !== undefined) {
    if (!Array.isArray(x) || (x.length !== 2 && x.length !== 6) || !x.every(coord)) return undefined;
    const m = matrixOf(x as number[]);
    if (!invert(m)) return undefined;
    out.transform = [...(x as number[])];
  }
  const w = own(raw, 'w');
  const h = own(raw, 'h');
  if (w !== undefined) {
    if (!coord(w) || w < 0) return undefined;
    out.w = w;
  }
  if (h !== undefined) {
    if (!coord(h) || h < 0) return undefined;
    out.h = h;
  }
  if (BOX.has(k) && (out.w === undefined || out.h === undefined)) return undefined;
  const style = cleanStyle(own(raw, 'style'));
  if (style) out.style = style;
  if (k === 'ink') {
    const ink = own(raw, 'ink');
    if (typeof ink !== 'string' || ink.length > Math.ceil((CLIPBOARD_LIMITS.maxInkBlobBytes * 4) / 3) + 4) return undefined;
    const bytes = base64ToBytes(ink);
    if (!bytes || bytes.length === 0 || bytes.length > CLIPBOARD_LIMITS.maxInkBlobBytes) return undefined;
    try {
      const u = unpackStrokeData(bytes);
      if (u.points.length === 0 || u.points.length > CANVAS_LIMITS.maxPointsPerStroke) return undefined;
    } catch {
      return undefined;
    }
    out.ink = ink;
    const c = own(raw, 'color');
    if (typeof c === 'string' && isInkColor(c)) out.color = c;
  } else {
    const data = cleanData(k, own(raw, 'data'));
    if (data) out.data = data;
  }
  if (k === 'text') {
    const text = cleanRuns(own(raw, 'text'));
    if (!text) return undefined;
    out.text = text;
  }
  if (k === 'shape' && out.data?.shape === undefined) out.data = { shape: 'rectangle' };
  const parent = own(raw, 'parent');
  if (idOk(parent)) out.parent = parent;
  if (k === 'connector') {
    const a = vec(own(raw, 'pointA'));
    const b = vec(own(raw, 'pointB'));
    if (!a || !b) return undefined;
    out.pointA = a;
    out.pointB = b;
    out.bindA = cleanBinding(own(raw, 'bindA'));
    out.bindB = cleanBinding(own(raw, 'bindB'));
  }
  return out;
}

/**
 * Parse and sanitise a clipboard payload. Never throws. The result is rebuilt from an allow-list (see the file's comment); a frame parent or a binding that does not name an element of the
 * payload is dropped (a binding becomes the free end point), a frame cycle is cut, and an unusable element is left out. A payload with no usable element is refused.
 */
export function parseClipboard(text: string): ParseResult {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, reason: 'empty' };
  if (text.length > CLIPBOARD_LIMITS.maxBytes) return { ok: false, reason: 'too-large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not-json' };
  }
  if (!isObject(raw) || own(raw, 'format') !== CLIPBOARD_FORMAT) return { ok: false, reason: 'not-canvas-clipboard' };
  const version = own(raw, 'version');
  if (version !== CLIPBOARD_VERSION) return { ok: false, reason: 'unsupported-version' };
  const list = own(raw, 'elements');
  if (!Array.isArray(list)) return { ok: false, reason: 'malformed' };
  if (list.length > CLIPBOARD_LIMITS.maxElements) return { ok: false, reason: 'too-many-elements' };
  const elements: ClipboardElement[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    const el = cleanElement(r);
    if (!el || seen.has(el.id)) continue;
    seen.add(el.id);
    elements.push(el);
  }
  if (elements.length === 0) return { ok: false, reason: 'no-usable-elements' };
  const byId = new Map(elements.map((e) => [e.id, e]));
  for (const el of elements) {
    if (el.parent !== undefined && (el.parent === el.id || byId.get(el.parent)?.kind !== 'frame')) delete el.parent;
    if (el.kind === 'connector') {
      for (const end of ['bindA', 'bindB'] as const) {
        const b = el[end];
        if (b && (b.id === el.id || !byId.has(b.id) || byId.get(b.id)!.kind === 'connector')) el[end] = null;
      }
    }
  }
  // cut frame cycles
  for (const el of elements) {
    const trail = new Set<string>([el.id]);
    for (let p = el.parent; p !== undefined; p = byId.get(p)?.parent) {
      if (trail.has(p)) {
        delete el.parent;
        break;
      }
      trail.add(p);
    }
  }
  const boundsRaw = own(raw, 'bounds');
  let bounds = boundsFromElements(elements);
  if (isObject(boundsRaw)) {
    const b = { x0: own(boundsRaw, 'x0'), y0: own(boundsRaw, 'y0'), x1: own(boundsRaw, 'x1'), y1: own(boundsRaw, 'y1') };
    if (coord(b.x0) && coord(b.y0) && coord(b.x1) && coord(b.y1) && b.x1 >= b.x0 && b.y1 >= b.y0) bounds = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
  }
  return { ok: true, payload: { format: CLIPBOARD_FORMAT, version: CLIPBOARD_VERSION, bounds, elements } };
}

/** A rough bounds of sanitised elements (their transforms and sizes), for a payload that did not carry valid bounds. */
function boundsFromElements(els: readonly ClipboardElement[]): Bounds {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number): void => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const e of els) {
    if (e.kind === 'connector') {
      add(e.pointA![0], e.pointA![1]);
      add(e.pointB![0], e.pointB![1]);
      continue;
    }
    const m = matrixOf(e.transform);
    const w = e.w ?? 0;
    const h = e.h ?? 0;
    for (const [px, py] of [[0, 0], [w, 0], [w, h], [0, h]] as Vec[]) add(m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
}

// ---------------------------------------------------------------------------------------------------- paste

export interface PasteOptions {
  /** The world point the pasted group's centre goes to... */
  at?: Vec;
  /** ...or a plain shift (duplicate uses this). With neither, the payload keeps its place. */
  delta?: Vec;
  /** The ID of each new element. */
  newId: () => string;
  /** Put the pasted top-level elements into this frame (the frame under the paste point). Their own frames keep their children. */
  parent?: string;
}

export class PasteError extends Error {
  constructor(
    readonly code: 'too-many-elements',
    message: string,
  ) {
    super(message);
    this.name = 'PasteError';
  }
}

const shiftPoint = (p: Vec, dx: number, dy: number): Vec => [p[0] + dx, p[1] + dy];

/**
 * The elements to add for a (sanitised) payload: new IDs, bindings and frame parents remapped to them, positions shifted, z order preserved (the store puts the batch above the current
 * top in this order). Add them with `store.addMany` inside a history group. Throws `PasteError` for more than 300 elements.
 */
export function planPaste(payload: ClipboardPayload, opt: PasteOptions): ElementInit[] {
  if (payload.elements.length > CLIPBOARD_LIMITS.maxElements) throw new PasteError('too-many-elements', `a paste holds at most ${CLIPBOARD_LIMITS.maxElements} elements`);
  let dx = 0;
  let dy = 0;
  if (opt.delta) [dx, dy] = opt.delta;
  else if (opt.at) {
    const [cx, cy] = boundsCenter(payload.bounds);
    dx = opt.at[0] - cx;
    dy = opt.at[1] - cy;
  }
  const ids = new Map<string, string>();
  for (const el of payload.elements) ids.set(el.id, opt.newId());
  const shift = translation(dx, dy);
  return payload.elements.map((el): ElementInit => {
    const init: ElementInit = { id: ids.get(el.id)!, kind: el.kind };
    if (el.kind !== 'connector') {
      const base = el.transform ? matrixOf(el.transform) : (IDENTITY as Matrix);
      const moved = dx === 0 && dy === 0 ? base : multiply(base, shift);
      if (el.transform || dx !== 0 || dy !== 0) init.transform = moved;
    }
    if (el.w !== undefined) init.w = el.w;
    if (el.h !== undefined) init.h = el.h;
    if (el.style) init.style = { ...el.style };
    if (el.kind === 'ink') {
      const bytes = base64ToBytes(el.ink ?? '');
      if (bytes) init.data = bytes;
      if (el.color) init.color = el.color;
    } else if (el.data) init.data = { ...el.data };
    if (el.kind === 'text') init.richText = el.text ?? [];
    const parent = el.parent !== undefined ? ids.get(el.parent) : opt.parent;
    if (parent !== undefined) init.parent = parent;
    if (el.kind === 'connector') {
      for (const end of ['A', 'B'] as const) {
        const bind = el[`bind${end}`];
        const free = shiftPoint(el[`point${end}`]!, dx, dy);
        init[`point${end}`] = free;
        const target = bind ? ids.get(bind.id) : undefined;
        if (bind && target) init[`bind${end}`] = { id: target, ...(bind.a ? { a: bind.a } : {}) };
      }
    }
    return init;
  });
}

/** Duplicate: serialise and plan a paste shifted by `delta` (default 16 world units each way). */
export function planDuplicate(store: CanvasStore, ids: Iterable<string>, newId: () => string, delta: Vec = [16, 16]): ElementInit[] {
  return planPaste(serializeSelection(store, ids), { delta, newId });
}
