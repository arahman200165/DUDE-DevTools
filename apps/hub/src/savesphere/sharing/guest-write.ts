import type { HubGuestDocRefusal } from '@dude-devtools/contracts/hub';
import { isBlockId, isItemId } from '@dude-devtools/savesphere';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import { CANVAS_LIMITS, ELEMENTS_MAP, ELEMENT_KINDS, ENTRY_KEYS } from '@dude-devtools/savesphere-canvas';
import {
  CONTENT_FIELD, EDITOR_SCHEMA_VERSION, META_FIELD, NOTE_LEAF_NODES, NOTE_MARK_ATTRIBUTES, NOTE_NODE_ATTRIBUTES, SCHEMA_VERSION_META_KEY, WIKILINK_NODE_NAME,
  blockIdOfInkMap,
} from '@dude-devtools/savesphere-doc';
import { INK_LIMITS, measureInkMap, unpackStrokeData } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer, readAnnotation } from '@dude-devtools/savesphere-pdf/annotations';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { guestOfClient } from './guest-records.js';
import type { GuestWrite } from './guest-records.js';
import { ownerTitleOf } from '../links-service.js';

/**
 * THE check a guest's update passes before it is applied (32-SS6, Milestone 1068, PD-274 as amended by spikes 1049 and 1050). It changes nothing: it applies the update to a throwaway copy of the document
 * and answers whether the store may apply it to the real one.
 *
 * - Only Yjs client IDs the guest introduced, or new ones; no clock gap and no pending structure or delete.
 * - A guest who may not edit may only send what changes nothing (the empty answer of the sync handshake).
 * - What the update ADDS follows the document kind's schema and ceilings. What was already there is not judged, so older owner content never blocks a guest.
 * - No title beside a link ID, no card data beyond `item` and `vault`, no new reference to an item or attachment the guest cannot read.
 * - Nothing here may depend on an item the guest cannot read: a title is only ever compared for a readable one, and text that merely holds an ID or a hash (a link address) is never looked up.
 * - A `[[Title]]` the guest writes is reported in `typedTitles`, so that it never resolves in this item.
 */
export interface GuestWriteInput {
  /** The whole current document as an update (from the store's loaded document). */
  state: Uint8Array;
  update: Uint8Array;
  kind: DocKind;
  docId: string;
  itemId: string;
  guestId: string;
  db: Db;
  writable: boolean;
  /** Whether the guest can read an item now. */
  canRead(itemId: string): boolean;
}

export type GuestWriteVerdict =
  /** The update adds and removes nothing: nothing to apply. */
  | { status: 'noop' }
  | { status: 'ok'; write: GuestWrite }
  | { status: 'refused'; reason: HubGuestDocRefusal };

class Refused extends Error {
  constructor(readonly reason: HubGuestDocRefusal) {
    super(reason);
  }
}

const no = (reason: HubGuestDocRefusal = 'schema'): never => {
  throw new Refused(reason);
};

type AnyType = Y.AbstractType<unknown>;

const TOKEN_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g;
const SHA_RE = /^[0-9a-f]{64}$/;
const SAFE_SCHEMES = ['http', 'https', 'mailto', 'tel'];
const TITLE_MAX = 1000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
const isPrimitive = (value: unknown): boolean => value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
const isNumbers = (value: unknown, ...lengths: number[]): boolean => Array.isArray(value) && lengths.includes(value.length) && value.every((n) => typeof n === 'number' && Number.isFinite(n));
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

function safeHref(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, ''));
  return scheme === null || SAFE_SCHEMES.includes(scheme[1]!.toLowerCase());
}

/** The one value of a map-style item (`ContentAny`, a string attribute, a byte array or a nested type); anything else is refused. */
function valueOf(item: Y.Item): unknown {
  const content = item.content;
  if (content instanceof Y.ContentAny) return content.arr[content.arr.length - 1];
  if (content instanceof Y.ContentString) return content.str;
  if (content instanceof Y.ContentBinary) return content.content;
  if (content instanceof Y.ContentType) return content.type;
  return no();
}

/** A mark on a run of text: a name this editor knows, with its own attributes and a safe link. */
function checkMark(key: string, value: unknown): void {
  const name = key.replace(/--.*$/, '');
  const allowed = NOTE_MARK_ATTRIBUTES[name];
  if (allowed === undefined) no();
  if (value === null) return;
  if (!isRecord(value) || !onlyKeys(value, allowed!) || !Object.values(value).every(isPrimitive)) no();
  if (name === 'link' && (value as Record<string, unknown>)['href'] !== null && !safeHref((value as Record<string, unknown>)['href'])) no();
}

/** An item inside an `XmlText`: characters and mark boundaries only. */
function checkTextItem(item: Y.Item): void {
  if (item.parentSub !== null) no();
  const content = item.content;
  if (content instanceof Y.ContentString) return;
  if (content instanceof Y.ContentFormat) return checkMark(content.key, content.value);
  no();
}

const TEXT_BLOCKS = ['paragraph', 'heading', 'codeBlock', 'mathBlock'];
const INLINE_NODES = ['wikilink', 'hardBreak'];
/** The nodes that live only inside one kind of parent. */
const ONLY_INSIDE: Readonly<Record<string, readonly string[]>> = {
  listItem: ['bulletList', 'orderedList'],
  taskItem: ['taskList'],
  tableRow: ['table'],
  tableCell: ['tableRow'],
  tableHeader: ['tableRow'],
};

function checkNoteAttribute(node: string, name: string, value: unknown): void {
  if (!NOTE_NODE_ATTRIBUTES[node]!.includes(name)) no();
  if (!(isPrimitive(value) || (Array.isArray(value) && value.every(isPrimitive)))) no();
  if (value === null || value === undefined) return;
  if (node === 'image' && name === 'sha256' && !(typeof value === 'string' && (value === '' || SHA_RE.test(value)))) no();
  if (node === WIKILINK_NODE_NAME) {
    if (typeof value !== 'string') no();
    if (name === 'targetItemId' && !isItemId(value)) no();
    if (name === 'blockId' && value !== '' && !isBlockId(value)) no();
    if ((value as string).length > TITLE_MAX) no('too-large');
  }
}

/** A new item of a note body's content. */
function checkContentItem(item: Y.Item, root: AnyType): void {
  const parent = item.parent as AnyType;
  if (parent instanceof Y.XmlText) return checkTextItem(item);
  if (parent !== root && !(parent instanceof Y.XmlElement)) no();
  const node = parent === root ? undefined : (parent as Y.XmlElement).nodeName;
  if (node !== undefined && NOTE_NODE_ATTRIBUTES[node] === undefined) no();
  if (item.parentSub !== null) {
    if (node === undefined) no();
    return checkNoteAttribute(node!, item.parentSub, valueOf(item));
  }
  if (node !== undefined && NOTE_LEAF_NODES.includes(node)) no();
  const child = item.content instanceof Y.ContentType ? (item.content.type as AnyType) : undefined;
  if (child instanceof Y.XmlText) {
    if (node === undefined || !TEXT_BLOCKS.includes(node)) no();
    return;
  }
  if (!(child instanceof Y.XmlElement)) no();
  const name = (child as Y.XmlElement).nodeName;
  if (NOTE_NODE_ATTRIBUTES[name] === undefined) no();
  if (INLINE_NODES.includes(name)) {
    if (node !== 'paragraph' && node !== 'heading') no();
    return;
  }
  if (node !== undefined && TEXT_BLOCKS.includes(node)) no();
  if (ONLY_INSIDE[name] !== undefined && !ONLY_INSIDE[name]!.includes(node ?? '')) no();
}

/** A new item of an ink container (`ink:<id>`): a stroke entry, or one field of one. */
function checkInkItem(item: Y.Item, root: AnyType): void {
  const parent = item.parent as AnyType;
  const key = item.parentSub;
  if (key === null) no();
  if (parent === root) {
    const entry = valueOf(item);
    if (!(entry instanceof Y.Map) || !(entry.get('d') instanceof Uint8Array) || key!.length > CANVAS_LIMITS.maxIdLength) no();
    return;
  }
  if (parent._item?.parent !== root) no();
  checkStrokeField(key!, valueOf(item));
}

function checkStrokeData(value: unknown): void {
  if (!(value instanceof Uint8Array)) no();
  try {
    if (unpackStrokeData(value as Uint8Array).points.length > INK_LIMITS.maxPointsPerStroke) no('too-large');
  } catch (error) {
    if (error instanceof Refused) throw error;
    no();
  }
}

function checkStrokeField(key: string, value: unknown): void {
  if (key === 'd') return checkStrokeData(value);
  if (key === 'c' || key === 'h') {
    if (typeof value !== 'string' || value.length > 64) no();
    return;
  }
  if (key !== 'x' || !isNumbers(value, 2, 6)) no();
}

const CANVAS_KEYS: readonly string[] = Object.values(ENTRY_KEYS);

/** One field of a canvas element, judged by the kind the element has after the update. */
function checkCanvasField(kind: unknown, key: string, value: unknown): void {
  const K = ENTRY_KEYS;
  if (!CANVAS_KEYS.includes(key)) no();
  switch (key) {
    case K.kind:
      if (!(ELEMENT_KINDS as readonly unknown[]).includes(value)) no();
      return;
    case K.z:
    case K.color:
    case K.parent:
    case K.overlay:
      if (value !== null && (typeof value !== 'string' || value.length > CANVAS_LIMITS.maxIdLength)) no();
      return;
    case K.transform:
      if (!isNumbers(value, 2, 6)) no();
      return;
    case K.width:
    case K.height:
      // `h` is also the ink shape hint (`shapeHint`): a name on ink, the height elsewhere.
      if (key === K.shapeHint && kind === 'ink' ? typeof value !== 'string' || value.length > 64 : typeof value !== 'number' || !Number.isFinite(value)) no();
      return;
    case K.style:
      if (!isRecord(value) || !Object.values(value).every(isPrimitive)) no();
      return;
    case K.bindA:
    case K.bindB:
      if (value !== null && !(isRecord(value) && onlyKeys(value, ['id', 'a']) && Object.values(value).every((v) => typeof v === 'string'))) no();
      return;
    case K.pointA:
    case K.pointB:
      if (value !== null && !isNumbers(value, 2)) no();
      return;
    case K.fragment:
      if (!(value instanceof Y.XmlFragment)) no();
      return;
    default:
      return checkCanvasData(kind, value);
  }
}

function checkCanvasData(kind: unknown, value: unknown): void {
  if (kind === 'ink') return checkStrokeData(value);
  if (!isRecord(value)) no();
  const data = value as Record<string, unknown>;
  if (kind === 'card') {
    if (!onlyKeys(data, ['item', 'vault']) || typeof data['item'] !== 'string' || (data['vault'] !== undefined && typeof data['vault'] !== 'boolean')) no('card-data');
    return;
  }
  if (kind === 'image') {
    if (!onlyKeys(data, ['sha']) || typeof data['sha'] !== 'string' || !SHA_RE.test(data['sha'])) no();
    return;
  }
  if (kind === 'shape') {
    if (!onlyKeys(data, ['shape']) || typeof data['shape'] !== 'string' || data['shape'].length > 32) no();
    return;
  }
  // No other kind stores data.
  no();
}

/** A new item below `elements.<id>.f`: paragraphs of marked text. */
function checkCanvasText(item: Y.Item): void {
  const parent = item.parent as AnyType;
  if (parent instanceof Y.XmlText) return checkTextItem(item);
  if (item.parentSub !== null) no();
  const child = item.content instanceof Y.ContentType ? (item.content.type as AnyType) : undefined;
  if (parent instanceof Y.XmlElement) {
    if (parent.nodeName !== 'paragraph' || !(child instanceof Y.XmlText)) no();
    return;
  }
  // Directly under the fragment.
  if (child instanceof Y.XmlText) return;
  if (!(child instanceof Y.XmlElement) || child.nodeName !== 'paragraph') no();
}

/** Every non-deleted item of a document that is (partly) at or beyond the clock `from` gives for its client. */
function itemsSince(doc: Y.Doc, from: (client: number) => number | undefined): Y.Item[] {
  const items: Y.Item[] = [];
  for (const [client, structs] of doc.store.clients) {
    const start = from(client);
    if (start === undefined) continue;
    for (const struct of structs) if (struct instanceof Y.Item && !struct.deleted && struct.id.clock + struct.length > start) items.push(struct);
  }
  return items;
}

const rootOf = (item: Y.Item): { name: string; root: AnyType } => {
  let type = item.parent as AnyType;
  while (type._item !== null) type = type._item.parent as AnyType;
  return { name: Y.findRootTypeKey(type), root: type };
};

/** The IDs and hashes an item's stored value names (not what is typed as text): what the document already refers to. */
function tokensOf(item: Y.Item, into: Set<string>): void {
  const scan = (value: unknown, depth: number): void => {
    if (typeof value === 'string') for (const found of value.toLowerCase().match(TOKEN_RE) ?? []) into.add(found);
    else if (depth < 8 && Array.isArray(value)) value.forEach((v) => scan(v, depth + 1));
    else if (depth < 8 && isRecord(value)) for (const [key, v] of Object.entries(value)) { scan(key, depth + 1); scan(v, depth + 1); }
  };
  const content = item.content;
  if (content instanceof Y.ContentAny || content instanceof Y.ContentJSON) scan(content.arr, 0);
  else if (content instanceof Y.ContentFormat) { scan(content.key, 0); scan(content.value, 0); }
  // A string attribute (not the characters of a text).
  else if (content instanceof Y.ContentString && item.parentSub !== null) scan(content.str, 0);
}

interface Link {
  targetItemId: string | undefined;
  targetText: string | undefined;
  label: string | undefined;
}

/** Every wikilink of a note body, by the Yjs ID of its element. */
function wikilinks(doc: Y.Doc): Map<string, Link> {
  const links = new Map<string, Link>();
  const walk = (parent: Y.XmlFragment): void => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName !== WIKILINK_NODE_NAME) { walk(child); continue; }
      const id = child._item!.id;
      links.set(`${id.client}:${id.clock}`, { targetItemId: text(child.getAttribute('targetItemId')), targetText: text(child.getAttribute('targetText')), label: text(child.getAttribute('label')) });
    }
  };
  walk(doc.getXmlFragment(CONTENT_FIELD));
  return links;
}

/** Judges the links the update added or changed; returns the titles the guest typed. */
function checkLinks(input: GuestWriteInput, before: Map<string, Link>, after: Map<string, Link>, structured: Set<string>): string[] {
  const titleOf = ownerTitleOf(input.db);
  const pairs = new Set([...before.values()].map((l) => `${l.targetItemId}\0${l.label}`));
  const typed: string[] = [];
  for (const [key, link] of after) {
    const old = before.get(key);
    if (old !== undefined && old.targetItemId === link.targetItemId && old.targetText === link.targetText && old.label === link.label) continue;
    if (link.targetItemId !== undefined) {
      if (link.targetText !== undefined) no('link-title');
      if (old?.targetItemId !== link.targetItemId) structured.add(link.targetItemId);
      // Only the current title of an item the guest can read: comparing any other title would answer a guess at it.
      const repeats = link.label !== undefined && input.canRead(link.targetItemId) && link.label.toLowerCase() === titleOf(link.targetItemId)?.toLowerCase();
      if (repeats && !pairs.has(`${link.targetItemId}\0${link.label}`)) no('link-title');
    } else if (link.targetText !== undefined) {
      typed.push(link.targetText);
    }
  }
  return typed;
}

/**
 * No new reference to an item or attachment the guest cannot read. `structured` names what a field reads as an item or a blob (a link ID, an image hash, a card): it must be readable, and nothing by that name,
 * a hidden item and a vault item are all answered alike. An ID or hash inside other text (a link address) is not a reference (nothing is served because a document names it) and is not looked up, since any
 * answer that depended on it would say whether the hidden thing exists.
 */
function checkReferences(input: GuestWriteInput, structured: Set<string>): void {
  const { db } = input;
  const attachment = db.prepare('SELECT item_id AS itemId FROM attachments WHERE id = ?');
  const blob = db.prepare('SELECT item_id AS itemId FROM attachments WHERE blob_sha256 = ? AND trashed_at IS NULL');
  const readable = (rows: unknown[]): boolean => (rows as Array<{ itemId: string }>).some((row) => input.canRead(row.itemId));
  for (const token of structured) {
    const ok = SHA_RE.test(token) ? readable(blob.all(token)) : input.canRead(token) || readable(attachment.all(token));
    if (!ok) no('reference');
  }
}

function checkNoteBody(input: GuestWriteInput, added: Y.Item[], doc: Y.Doc, structured: Set<string>): void {
  let ink = false;
  for (const item of added) {
    const { name, root } = rootOf(item);
    if (name === CONTENT_FIELD) checkContentItem(item, root);
    else if (name === META_FIELD) {
      const value = valueOf(item);
      if ((item.parent as AnyType) !== root || item.parentSub !== SCHEMA_VERSION_META_KEY || !(Number.isInteger(value) && (value as number) >= 1 && (value as number) <= EDITOR_SCHEMA_VERSION)) no();
    } else if (isBlockId(blockIdOfInkMap(name))) {
      checkInkItem(item, root);
      ink = true;
    } else no();
    // The images a note names by hash.
    if (name === CONTENT_FIELD && item.parentSub === 'sha256' && (item.parent as Y.XmlElement).nodeName === 'image') {
      const sha = text(valueOf(item));
      if (sha !== undefined) structured.add(sha);
    }
  }
  if (ink) checkInkCeilings(input, doc, (name) => blockIdOfInkMap(name) !== undefined);
}

/** The ink ceilings, refused only for an update that adds to them. */
function checkInkCeilings(input: GuestWriteInput, after: Y.Doc, isInk: (name: string) => boolean): void {
  const usage = (doc: Y.Doc): { bytes: number; most: number } => {
    let bytes = 0;
    let most = 0;
    for (const name of [...doc.share.keys()].filter(isInk)) {
      const used = measureInkMap(doc.getMap<Y.Map<unknown>>(name));
      bytes += used.bytes;
      most = Math.max(most, used.strokes);
    }
    return { bytes, most };
  };
  const before = new Y.Doc();
  try {
    Y.applyUpdate(before, input.state);
    const was = usage(before);
    const now = usage(after);
    if ((now.bytes > INK_LIMITS.maxInkBytesPerNote && now.bytes > was.bytes) || (now.most > INK_LIMITS.maxStrokesPerContainer && now.most > was.most)) no('too-large');
  } finally {
    before.destroy();
  }
}

function checkCanvas(input: GuestWriteInput, added: Y.Item[], doc: Y.Doc, sizeBefore: number, structured: Set<string>): void {
  const elements = doc.getMap<unknown>(ELEMENTS_MAP);
  /** The element an item belongs to, and whether it sits below the element's text fragment. */
  const elementOf = (item: Y.Item): { entry: Y.Map<unknown>; depth: number } => {
    let type = item.parent as AnyType;
    let depth = 0;
    while (type._item !== null && type._item.parent !== elements) {
      type = type._item.parent as AnyType;
      depth += 1;
    }
    return { entry: type as unknown as Y.Map<unknown>, depth };
  };
  /** Elements whose kind the update set: every field is judged again. */
  const whole = new Set<Y.Map<unknown>>();
  let ink = false;
  for (const item of added) {
    const { name, root } = rootOf(item);
    if (name !== ELEMENTS_MAP) no();
    if ((item.parent as AnyType) === root) {
      const entry = valueOf(item);
      const id = item.parentSub;
      if (id === null || id === '' || id.length > CANVAS_LIMITS.maxIdLength || !(entry instanceof Y.Map) || !entry.has(ENTRY_KEYS.kind)) no();
      whole.add(entry as Y.Map<unknown>);
      continue;
    }
    const { entry, depth } = elementOf(item);
    if (depth > 0) {
      checkCanvasText(item);
      continue;
    }
    const key = item.parentSub;
    if (key === null) no();
    if (key === ENTRY_KEYS.kind) whole.add(entry);
    checkCanvasField(entry.get(ENTRY_KEYS.kind), key!, valueOf(item));
    if (key === ENTRY_KEYS.data) collectCanvasData(entry, structured);
  }
  for (const entry of whole) {
    const kind = entry.get(ENTRY_KEYS.kind);
    for (const [key, value] of entry) checkCanvasField(kind, key, value);
    if (entry.has(ENTRY_KEYS.data)) collectCanvasData(entry, structured);
    if (kind === 'ink') ink = true;
  }
  if (elements.size > CANVAS_LIMITS.maxElements && elements.size > sizeBefore) no('too-large');
  if (ink || added.some((item) => item.content instanceof Y.ContentBinary)) checkCanvasInk(input, doc);
}

function collectCanvasData(entry: Y.Map<unknown>, structured: Set<string>): void {
  const data = entry.get(ENTRY_KEYS.data);
  if (!isRecord(data)) return;
  const kind = entry.get(ENTRY_KEYS.kind);
  if (kind === 'card') {
    // A guest has no vault, so a card for a vault item is never theirs to make.
    if (data['vault'] === true) no('reference');
    structured.add(String(data['item']).toLowerCase());
  }
  if (kind === 'image') structured.add(String(data['sha']));
}

function checkCanvasInk(input: GuestWriteInput, after: Y.Doc): void {
  const bytes = (doc: Y.Doc): number => {
    let total = 0;
    for (const entry of doc.getMap<unknown>(ELEMENTS_MAP).values()) {
      const data = entry instanceof Y.Map && entry.get(ENTRY_KEYS.kind) === 'ink' ? entry.get(ENTRY_KEYS.data) : undefined;
      if (data instanceof Uint8Array) total += data.length + CANVAS_LIMITS.inkByteOverhead;
    }
    return total;
  };
  const before = new Y.Doc();
  try {
    Y.applyUpdate(before, input.state);
    const now = bytes(after);
    if (now > CANVAS_LIMITS.maxEncodedInkBytes && now > bytes(before)) no('too-large');
  } finally {
    before.destroy();
  }
}

const ANNOTATION_MAP_RE = /^annot:(0|[1-9][0-9]{0,3})$/;
const INK_PAGE_RE = /^ink:pg(0|[1-9][0-9]{0,3})$/;
const ANNOTATION_KEYS = ['k', 'c', 't', 'q', 'qt', 'r', 'o', 'z', 'fs', 'b'];

function checkAnnotationLayer(input: GuestWriteInput, added: Y.Item[], doc: Y.Doc): void {
  const touched = new Map<Y.Map<unknown>, { page: number; id: string }>();
  for (const item of added) {
    const { name, root } = rootOf(item);
    if (INK_PAGE_RE.test(name)) {
      checkInkItem(item, root);
      continue;
    }
    const page = Number(ANNOTATION_MAP_RE.exec(name)?.[1] ?? no());
    const parent = item.parent as AnyType;
    if (parent instanceof Y.Text) {
      // The body of a comment or text box: plain characters. Its annotation is judged whole, so growing only the text still meets the ceiling.
      const entry = parent._item?.parent as AnyType | undefined;
      if (!(item.content instanceof Y.ContentString) || parent._item?.parentSub !== 'b' || !(entry instanceof Y.Map) || entry._item?.parent !== root) no();
      touched.set(entry as Y.Map<unknown>, { page, id: (entry as Y.Map<unknown>)._item!.parentSub! });
      continue;
    }
    if (item.parentSub === null) no();
    if (parent === root) {
      const entry = valueOf(item);
      if (!(entry instanceof Y.Map)) no();
      touched.set(entry as Y.Map<unknown>, { page, id: item.parentSub! });
      continue;
    }
    if (parent._item?.parent !== root) no();
    if (!ANNOTATION_KEYS.includes(item.parentSub!)) no();
    touched.set(parent as unknown as Y.Map<unknown>, { page, id: parent._item!.parentSub! });
  }
  for (const [entry, { page, id }] of touched) {
    for (const [key, value] of entry) {
      if (!ANNOTATION_KEYS.includes(key)) no();
      if (key === 'b') { if (!(value instanceof Y.Text) || value.length > 10_000) no(); }
      else if (key === 'qt') { if (!isRecord(value) || !onlyKeys(value, ['e', 'p', 's']) || !Object.values(value).every((v) => typeof v === 'string' && v.length <= 2_000)) no(); }
      else if (!(isPrimitive(value) || (Array.isArray(value) && value.length <= 8 * 64 && value.every(isPrimitive)))) no();
    }
    if (readAnnotation(page, id, entry) === undefined) no();
  }
  if (added.length === 0) return;
  const before = new Y.Doc();
  try {
    Y.applyUpdate(before, input.state);
    const was = new AnnotationLayer(before).status();
    const now = new AnnotationLayer(doc).status();
    if (now.overLimit && (now.annotations > was.annotations || now.textBytes > was.textBytes || now.inkBytes > was.inkBytes)) no('too-large');
  } finally {
    before.destroy();
  }
}

export function validateGuestWrite(input: GuestWriteInput): GuestWriteVerdict {
  const refused = (reason: HubGuestDocRefusal): GuestWriteVerdict => ({ status: 'refused', reason });
  const doc = new Y.Doc();
  try {
    let decoded: ReturnType<typeof Y.decodeUpdate>;
    try { decoded = Y.decodeUpdate(input.update); } catch { return refused('invalid-update'); }
    if (decoded.structs.some((struct) => struct instanceof Y.Skip)) return refused('clock-gap');
    // Nothing added and nothing deleted: answered before the document is read.
    if (decoded.structs.length === 0 && decoded.ds.clients.size === 0) return { status: 'noop' };

    Y.applyUpdate(doc, input.state);
    const vector = Y.decodeStateVector(Y.encodeStateVector(doc));
    const before = new Set<string>();
    for (const item of itemsSince(doc, () => 0)) tokensOf(item, before);
    const links = input.kind === 'note-body' ? wikilinks(doc) : new Map<string, Link>();
    const sizeBefore = input.kind === 'canvas' ? doc.getMap(ELEMENTS_MAP).size : 0;

    let changed = false;
    doc.on('update', () => { changed = true; });
    try { Y.applyUpdate(doc, input.update); } catch { return refused('invalid-update'); }
    if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return refused('clock-gap');
    if (!changed) return { status: 'noop' };
    if (!input.writable) return refused('read-only');

    const introduced = new Set<number>();
    for (const struct of decoded.structs) if (struct.id.clock + struct.length > (vector.get(struct.id.client) ?? 0)) introduced.add(struct.id.client);
    for (const client of introduced) {
      const holder = guestOfClient(input.db, input.docId, client);
      if (holder === undefined ? vector.has(client) : holder !== input.guestId) return refused('client-id');
    }

    const added = itemsSince(doc, (client) => (introduced.has(client) ? (vector.get(client) ?? 0) : undefined));
    const structured = new Set<string>();
    let typedTitles: string[] = [];
    if (input.kind === 'note-body') {
      checkNoteBody(input, added, doc, structured);
      typedTitles = checkLinks(input, links, wikilinks(doc), structured);
    } else if (input.kind === 'canvas') {
      checkCanvas(input, added, doc, sizeBefore, structured);
    } else {
      checkAnnotationLayer(input, added, doc);
    }
    for (const token of before) structured.delete(token);
    checkReferences(input, structured);
    return { status: 'ok', write: { guestId: input.guestId, clients: [...introduced], typedTitles } };
  } catch (error) {
    if (error instanceof Refused) return refused(error.reason);
    // Anything the checks could not read is not something to apply.
    return refused('invalid-update');
  } finally {
    doc.destroy();
  }
}
