import { describe, expect, it } from 'vitest';
import {
  BRIDGE_CANVAS_BRUSH_MAX,
  BRIDGE_CANVAS_BRUSH_MIN,
  BRIDGE_CANVAS_COMMANDS,
  BRIDGE_CANVAS_MAX_PIXEL_RATIO,
  BRIDGE_CANVAS_MAX_SELECTION,
  BRIDGE_CANVAS_MAX_TRANSLATION,
  BRIDGE_CANVAS_ZOOM_MAX,
  BRIDGE_CANVAS_ZOOM_MIN,
  BRIDGE_CANVAS_TOOLS,
  BRIDGE_CARD_STATES,
  BRIDGE_CARD_THUMB_KINDS,
  BRIDGE_CARD_TYPES,
  BRIDGE_IMAGE_CHUNK_BYTES,
  BRIDGE_IMAGE_ERRORS,
  BRIDGE_IMAGE_MAX_BYTES,
  BRIDGE_IMAGE_TYPES,
  BRIDGE_INK_BRUSHES,
  BRIDGE_INK_CANCEL_REASONS,
  BRIDGE_INK_COMMANDS,
  BRIDGE_INK_MAX_POINTER_SAMPLES,
  BRIDGE_INK_MAX_POINTS,
  BRIDGE_INK_MAX_SAMPLE_GAP_MS,
  BRIDGE_INK_PAPERS,
  BRIDGE_INK_POINTER_PHASES,
  BRIDGE_INK_STROKE_MAX_BYTES,
  BRIDGE_INK_TOOLS,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_RECOGNIZE_ERRORS,
  BRIDGE_RECOGNIZE_MAX_STROKES,
  BRIDGE_RECOGNIZE_MAX_TOTAL_POINTS,
  MAX_CONTROL_FRAME_CHARS,
  MAX_INK_COLUMNS_FRAME_CHARS,
  MAX_INK_FRAME_CHARS,
  MAX_STATE_FRAME_CHARS,
  base64Length,
  bytesOf,
  bytesToBase64,
  encodeToEditor,
  encodeToNative,
  parseToEditor,
  parseToNative,
  type BridgeFailureReason,
} from './index.js';
import { RECOGNITION_LIMITS, RECOGNIZER_AVAILABILITIES } from '../ink-recognition.js';

/**
 * PD-236 "Bridge and IPC": a fuzzed validator spec for every bridge message added by Milestones 969 to 974. Each message type gets seeded, property-style generation of mutated valid
 * frames (wrong types, missing and extra fields, non-finite and huge numbers, `__proto__` and `constructor` keys, deep nesting, damaged base64, raw truncation) and boundary frames exactly at and
 * one past every documented limit. The parser must return a typed message or a typed rejection, never throw, and never touch `Object.prototype`. An independent oracle re-checks every
 * ACCEPTED mutant against the documented limits, so a validator that is too lenient fails here and not only one that throws.
 */
const SEED = 0x975b;
const CASES_PER_TYPE = 250;

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Dir = 'editor' | 'native';
type Obj = Record<string, unknown>;
interface Case {
  type: string;
  dir: Dir;
  /** The keys the message declares (besides `v` and `type`): the oracle's own copy of "strict". */
  keys: string[];
  valid(): Obj;
}

const col = (n: number, f: (i: number) => number): number[] => Array.from({ length: n }, (_, i) => f(i));
const b64 = (n: number): string => bytesToBase64(Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255));
const SHA = 'a'.repeat(64);

function columns(n: number): Obj {
  return { x: col(n, (i) => i * 1.5), y: col(n, (i) => i * 0.5), t: col(n, (i) => i * 8), pressure: col(n, () => 0.5), tilt: col(n, () => 0.7), orientation: col(n, () => 3.9), count: n };
}
const recStroke = (id: string, n: number): Obj => ({ id, x: col(n, (i) => i), y: col(n, (i) => i * 2), t: col(n, (i) => i * 5), startTime: 1_700_000_000_000 });

const CASES: Case[] = [
  { type: 'ink-tool', dir: 'editor', keys: ['active', 'tool', 'brush', 'size', 'color'], valid: () => ({ type: 'ink-tool', active: true, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto' }) },
  { type: 'ink-stroke', dir: 'editor', keys: ['blockId', 'strokeId', 'dataBase64', 'color'], valid: () => ({ type: 'ink-stroke', blockId: 'ink1', strokeId: 's1', dataBase64: b64(300), color: '#112233' }) },
  { type: 'ink-cancel', dir: 'editor', keys: ['blockId', 'strokeId', 'reason'], valid: () => ({ type: 'ink-cancel', blockId: 'ink1', strokeId: 's1', reason: 'palm' }) },
  { type: 'ink-stroke-columns', dir: 'editor', keys: ['blockId', 'strokeId', 'tool', 'brush', 'size', 'color', 'startTime', 'count', 'truncated', 'x', 'y', 't', 'pressure', 'tilt', 'orientation'], valid: () => ({ type: 'ink-stroke-columns', blockId: 'ink1', strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 1_700_000_000_000, truncated: false, ...columns(20) }) },
  { type: 'ink-pointer', dir: 'editor', keys: ['blockId', 'phase', 'x', 'y'], valid: () => ({ type: 'ink-pointer', blockId: 'ink1', phase: 'move', x: [1, 2, 3], y: [4, 5, 6] }) },
  { type: 'ink-command', dir: 'editor', keys: ['command', 'paper'], valid: () => ({ type: 'ink-command', command: 'set-paper', paper: 'grid' }) },
  { type: 'image-data', dir: 'editor', keys: ['requestId', 'sha256', 'mime', 'index', 'count', 'totalBytes', 'dataBase64'], valid: () => ({ type: 'image-data', requestId: 'r1', sha256: SHA, mime: 'image/png', index: 0, count: 1, totalBytes: 100, dataBase64: b64(100) }) },
  { type: 'image-error', dir: 'editor', keys: ['requestId', 'reason'], valid: () => ({ type: 'image-error', requestId: 'r1', reason: 'not-cached' }) },
  { type: 'insert-image', dir: 'editor', keys: ['sha256', 'alt'], valid: () => ({ type: 'insert-image', sha256: SHA, alt: 'a cat' }) },
  { type: 'scroll-to-block', dir: 'editor', keys: ['blockId'], valid: () => ({ type: 'scroll-to-block', blockId: 'b-1' }) },
  { type: 'recognize-result', dir: 'editor', keys: ['requestId', 'lines', 'error'], valid: () => ({ type: 'recognize-result', requestId: 'r1', lines: [{ text: 'hello' }, { text: 'world' }] }) },
  { type: 'recognizer-status', dir: 'editor', keys: ['state', 'modelBytes'], valid: () => ({ type: 'recognizer-status', state: 'ready', modelBytes: 20_000_000 }) },
  { type: 'ink-rect', dir: 'native', keys: ['blockId', 'visible', 'x', 'y', 'width', 'height', 'scale'], valid: () => ({ type: 'ink-rect', blockId: 'ink1', visible: true, x: 10, y: 20.5, width: 300, height: 240, scale: 2.625 }) },
  { type: 'ink-ack', dir: 'native', keys: ['blockId', 'strokeId'], valid: () => ({ type: 'ink-ack', blockId: 'ink1', strokeId: 's1' }) },
  { type: 'ink-cancel', dir: 'native', keys: ['blockId', 'strokeId', 'reason'], valid: () => ({ type: 'ink-cancel', blockId: 'ink1', strokeId: 's1', reason: 'limit' }) },
  { type: 'update-required', dir: 'native', keys: ['documentVersion', 'supportedVersion'], valid: () => ({ type: 'update-required', documentVersion: 3, supportedVersion: 2 }) },
  { type: 'image-request', dir: 'native', keys: ['requestId', 'sha256'], valid: () => ({ type: 'image-request', requestId: 'r1', sha256: SHA }) },
  { type: 'recognize-request', dir: 'native', keys: ['requestId', 'blockId', 'strokes', 'width', 'height'], valid: () => ({ type: 'recognize-request', requestId: 'r1', blockId: 'ink1', strokes: [recStroke('s1', 12), recStroke('s2', 5)], width: 640, height: 240 }) },
  { type: 'recognizer-status-request', dir: 'native', keys: [], valid: () => ({ type: 'recognizer-status-request' }) },
  { type: 'card-preview-request', dir: 'native', keys: ['requestId', 'itemId'], valid: () => ({ type: 'card-preview-request', requestId: 'r1', itemId: 'item-1' }) },
  { type: 'canvas-command', dir: 'editor', keys: ['command'], valid: () => ({ type: 'canvas-command', command: 'tool-rectangle' }) },
  { type: 'canvas-state', dir: 'native', keys: ['tool', 'canUndo', 'canRedo', 'selection', 'zoom'], valid: () => ({ type: 'canvas-state', tool: 'select', canUndo: true, canRedo: false, selection: 3, zoom: 1.25 }) },
  { type: 'card-preview-response', dir: 'editor', keys: ['requestId', 'itemId', 'state', 'title', 'itemType', 'tags', 'text', 'thumbKind', 'thumbSha256'], valid: () => ({ type: 'card-preview-response', requestId: 'r1', itemId: 'item-1', state: 'ready', title: 'Plan', itemType: 'note', tags: ['a', 'b'], text: 'First line\nSecond' }) },
  { type: 'canvas-ink-stroke', dir: 'editor', keys: ['strokeId', 'tool', 'brush', 'size', 'color', 'startTime', 'count', 'truncated', 'x', 'y', 't', 'pressure', 'tilt', 'orientation', 'viewLeft', 'viewTop', 'viewWidth', 'viewHeight', 'pixelRatio', 'tx', 'ty', 'zoom'], valid: () => ({ type: 'canvas-ink-stroke', strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 1_700_000_000_000, truncated: false, ...columns(20), viewLeft: 0, viewTop: 56, viewWidth: 1200, viewHeight: 800, pixelRatio: 2.625, tx: -120.5, ty: 40, zoom: 1.5 }) },
  { type: 'canvas-ink-rect', dir: 'native', keys: ['visible', 'x', 'y', 'width', 'height', 'scale', 'tx', 'ty', 'zoom'], valid: () => ({ type: 'canvas-ink-rect', visible: true, x: 10, y: 20.5, width: 1200, height: 800, scale: 2.625, tx: -120.5, ty: 40, zoom: 1.5 }) },
  { type: 'canvas-ink-ack', dir: 'native', keys: ['strokeId'], valid: () => ({ type: 'canvas-ink-ack', strokeId: 's1' }) },
  { type: 'canvas-ink-cancel', dir: 'native', keys: ['strokeId', 'reason'], valid: () => ({ type: 'canvas-ink-cancel', strokeId: 's1', reason: 'gesture' }) },
];

const REASONS: readonly BridgeFailureReason[] = ['frame-too-large', 'malformed', 'unsupported-version', 'unknown-type', 'invalid-field', 'payload-too-large'];

const send = (dir: Dir, raw: unknown) => (dir === 'editor' ? parseToEditor(raw) : parseToNative(raw));
const encode = (dir: Dir, message: never) => (dir === 'editor' ? encodeToEditor(message) : encodeToNative(message));
const frameOf = (message: Obj, version: unknown = BRIDGE_PROTOCOL_VERSION): string => JSON.stringify({ v: version, ...message });
const ok = (dir: Dir, message: Obj): void => {
  const result = send(dir, frameOf(message));
  expect(result.ok, JSON.stringify(result.ok ? '' : result).slice(0, 300)).toBe(true);
};
const bad = (dir: Dir, message: Obj, reason?: BridgeFailureReason, version: unknown = BRIDGE_PROTOCOL_VERSION): void => {
  const result = send(dir, frameOf(message, version));
  expect(result.ok, `${String(message.type)} ${JSON.stringify(message).slice(0, 100)} should be refused`).toBe(false);
  if (!result.ok && reason !== undefined) expect(result.reason, result.detail).toBe(reason);
};

// ---- the fuzz engine -----------------------------------------------------------------------------------------------------------------------------------------------

const INF = '@@INF@@';
const NINF = '@@-INF@@';
const DEEP = '@@DEEP@@';
const POLLUTE = '@@PROTO@@';
const PROTOKEY = '@@PROTOKEY@@';
const NASTY: unknown[] = [null, true, false, '', 'x', 'a'.repeat(129), 'a'.repeat(9000), 0, -1, 0.5, -0, 1e308, 2 ** 53, 2 ** 53 - 1, 2 ** 31, -(2 ** 31), 1e15 + 1, INF, NINF, [], {}, [1, 2, 3], ['a'], [null], [[1]], { a: 1 }, POLLUTE, DEEP, '😀'.repeat(70), '\u0000', 'ink1\n', 'AAAA', 'AAA', 'AAAA='];

function materialize(value: unknown): string {
  return JSON.stringify(value)
    .split(`"${INF}"`).join('1e999')
    .split(`"${NINF}"`).join('-1e999')
    .split(`"${DEEP}"`).join('['.repeat(3000) + ']'.repeat(3000))
    .split(`"${POLLUTE}"`).join('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}')
    .split(`"${PROTOKEY}"`).join('"__proto__"');
}

const pick = <T,>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
/** A fresh copy of one nasty value, so a mutation that pushes into a nested array never edits the shared table. */
const nasty = (r: () => number): unknown => {
  const value = pick(r, NASTY);
  return typeof value === 'object' && value !== null ? (JSON.parse(JSON.stringify(value)) as unknown) : value;
};

function damageText(r: () => number, text: string): string {
  switch (Math.floor(r() * 7)) {
    case 0: return text.slice(0, Math.max(0, text.length - 1 - Math.floor(r() * 3)));
    case 1: return `${text}=`;
    case 2: return text.length > 0 ? text.slice(0, text.length - 1) + pick(r, ['-', '_', ' ', '\n', '=', '.', 'é']) : '=';
    case 3: return text.slice(0, 2) + pick(r, ['=', '==', '-', '!']) + text.slice(2);
    case 4: return `${text}${text}`;
    case 5: return text.replace(/[+/]/g, pick(r, ['-', '_']));
    default: return text.slice(0, 1);
  }
}

/** One mutation of a (cloned) message object. */
function mutate(r: () => number, message: Obj, keys: string[]): void {
  const names = Object.keys(message).filter((k) => k !== 'type');
  const key = names.length > 0 ? pick(r, names) : 'x';
  const roll = r();
  if (roll < 0.28) {
    message[key] = nasty(r);
  } else if (roll < 0.4) {
    delete message[key];
  } else if (roll < 0.52) {
    message[pick(r, ['extra', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'v', 'count2', PROTOKEY])] = nasty(r);
  } else if (roll < 0.62) {
    const value = message[key];
    if (typeof value === 'string') message[key] = damageText(r, value);
  } else if (roll < 0.82) {
    const value = message[key];
    if (Array.isArray(value) && value.length > 0) {
      const index = Math.floor(r() * value.length);
      const op = r();
      const inner = value[index];
      if (typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
        const innerKeys = Object.keys(inner as Obj);
        const sub = r();
        if (sub < 0.4) (inner as Obj)[pick(r, innerKeys)] = nasty(r);
        else if (sub < 0.6) delete (inner as Obj)[pick(r, innerKeys)];
        else if (sub < 0.8) (inner as Obj)[pick(r, [PROTOKEY, 'constructor', 'path', 'extra'])] = nasty(r);
        else (inner as Obj)['text'] = nasty(r);
      } else if (op < 0.5) {
        value[index] = nasty(r);
      } else if (op < 0.8) {
        value.splice(index, 1); // unequal column lengths
      } else {
        value.push(...(value.slice(0, 1 + Math.floor(r() * 3)) as unknown[]));
      }
    } else if (Array.isArray(value)) {
      value.push(nasty(r));
    }
  } else if (roll < 0.9) {
    // Swap two values between fields: a number where an id was, an id where an enum was.
    const other = names.length > 1 ? pick(r, names) : key;
    [message[key], message[other]] = [message[other], message[key]];
  } else {
    message['type'] = pick(r, [...CASES.map((c) => c.type), 'ink', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty']);
  }
  void keys;
}

function rawDamage(r: () => number, raw: string): string {
  switch (Math.floor(r() * 5)) {
    case 0: return raw.slice(0, Math.floor(r() * raw.length));
    case 1: { const i = Math.floor(r() * raw.length); return raw.slice(0, i) + pick(r, ['"', '{', '}', '[', ',', ':', '\\', '\u0000', 'NaN', 'Infinity', 'null']) + raw.slice(i + 1); }
    case 2: return `{"__proto__":{"polluted":true},${raw.slice(1)}`;
    case 3: return `{"constructor":{"prototype":{"polluted":true}},${raw.slice(1)}`;
    default: return raw.replace(/:/, ':\n');
  }
}

function protoSnapshot(): string {
  return [Object.prototype, Array.prototype, Function.prototype].map((p) => Object.getOwnPropertyNames(p).sort().join(',')).join('|');
}

function safeParse(dir: Dir, raw: unknown) {
  let result: ReturnType<typeof send> | undefined;
  expect(() => { result = send(dir, raw); }, `parse threw on ${typeof raw === 'string' ? raw.slice(0, 120) : String(raw)}`).not.toThrow();
  return result!;
}

// ---- the oracle: what an accepted message must satisfy, written from the documented limits ---------------------------------------------------------------------------

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isId = (v: unknown, max = 128): boolean => typeof v === 'string' && v.length > 0 && v.length <= max;
const inRange = (v: unknown, lo: number, hi: number): boolean => isNum(v) && v >= lo && v <= hi;
const whole = (v: unknown, lo: number, hi: number): boolean => inRange(v, lo, hi) && Number.isSafeInteger(v);
const decodedLength = (text: string): number => (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
function timeColumnOk(column: unknown, max = 2 ** 31 - 1): boolean {
  if (!Array.isArray(column) || column.length > BRIDGE_INK_MAX_POINTS) return false;
  let previous = 0;
  for (const item of column) {
    if (!whole(item, 0, max) || (item as number) < previous || (item as number) - previous > BRIDGE_INK_MAX_SAMPLE_GAP_MS) return false;
    previous = item as number;
  }
  return true;
}
const realColumn = (column: unknown, lo: number, hi: number, max: number): boolean => Array.isArray(column) && column.length <= max && column.every((v) => inRange(v, lo, hi));
const b64Ok = (v: unknown, maxBytes: number, allowEmpty = false): boolean => {
  if (typeof v !== 'string' || v.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return false;
  const size = decodedLength(v);
  return size <= maxBytes && (allowEmpty || size > 0);
};

function oracle(m: Obj): string | null {
  const one = (cond: boolean, why: string): string | null => (cond ? null : why);
  switch (m.type) {
    case 'ink-tool': return one(typeof m.active === 'boolean' && (BRIDGE_INK_TOOLS as readonly unknown[]).includes(m.tool) && (BRIDGE_INK_BRUSHES as readonly unknown[]).includes(m.brush) && inRange(m.size, 0.1, 256) && typeof m.color === 'string' && /^(auto|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(m.color), 'ink-tool');
    case 'ink-stroke': return one(isId(m.blockId) && isId(m.strokeId) && b64Ok(m.dataBase64, BRIDGE_INK_STROKE_MAX_BYTES) && (m.color === undefined || (typeof m.color === 'string' && /^(auto|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(m.color))), 'ink-stroke');
    case 'ink-cancel': return one(isId(m.blockId) && isId(m.strokeId) && (BRIDGE_INK_CANCEL_REASONS as readonly unknown[]).includes(m.reason), 'ink-cancel');
    case 'ink-ack': return one(isId(m.blockId) && isId(m.strokeId), 'ink-ack');
    case 'ink-rect': return one(isId(m.blockId) && typeof m.visible === 'boolean' && inRange(m.x, -1e6, 1e6) && inRange(m.y, -1e6, 1e6) && inRange(m.width, 0, 1e6) && inRange(m.height, 0, 1e6) && inRange(m.scale, 0.1, 16), 'ink-rect');
    case 'update-required': return one(whole(m.documentVersion, 0, Number.MAX_SAFE_INTEGER) && whole(m.supportedVersion, 0, Number.MAX_SAFE_INTEGER), 'update-required');
    case 'ink-stroke-columns': {
      const n = m.count;
      const cols = ['x', 'y', 't', 'pressure', 'tilt', 'orientation'];
      const lengthsEqual = whole(n, 1, BRIDGE_INK_MAX_POINTS) && cols.every((c) => Array.isArray(m[c]) && (m[c] as unknown[]).length === n);
      return one(isId(m.blockId) && isId(m.strokeId) && (m.tool === 'pen' || m.tool === 'highlighter') && (BRIDGE_INK_BRUSHES as readonly unknown[]).includes(m.brush) && inRange(m.size, 0.1, 256)
        && (m.color === undefined || /^(auto|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(String(m.color))) && inRange(m.startTime, 0, 1e15) && (m.truncated === undefined || typeof m.truncated === 'boolean') && lengthsEqual
        && realColumn(m.x, -1e6, 1e6, BRIDGE_INK_MAX_POINTS) && realColumn(m.y, -1e6, 1e6, BRIDGE_INK_MAX_POINTS) && timeColumnOk(m.t) && realColumn(m.pressure, 0, 1, BRIDGE_INK_MAX_POINTS) && realColumn(m.tilt, 0, 1.5709, BRIDGE_INK_MAX_POINTS) && realColumn(m.orientation, 0, 6.2833, BRIDGE_INK_MAX_POINTS), 'ink-stroke-columns');
    }
    case 'ink-pointer': return one(isId(m.blockId) && (BRIDGE_INK_POINTER_PHASES as readonly unknown[]).includes(m.phase) && realColumn(m.x, -1e6, 1e6, BRIDGE_INK_MAX_POINTER_SAMPLES) && realColumn(m.y, -1e6, 1e6, BRIDGE_INK_MAX_POINTER_SAMPLES) && (m.x as unknown[]).length === (m.y as unknown[]).length, 'ink-pointer');
    case 'ink-command': return one((BRIDGE_INK_COMMANDS as readonly unknown[]).includes(m.command) && (m.paper === undefined || (BRIDGE_INK_PAPERS as readonly unknown[]).includes(m.paper)) && (m.command === 'set-paper') === (m.paper !== undefined), 'ink-command');
    case 'image-data': {
      if (!(isId(m.requestId) && typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256) && (BRIDGE_IMAGE_TYPES as readonly unknown[]).includes(m.mime))) return 'image-data header';
      const maxChunks = Math.ceil(BRIDGE_IMAGE_MAX_BYTES / BRIDGE_IMAGE_CHUNK_BYTES);
      if (!(whole(m.index, 0, maxChunks - 1) && whole(m.count, 1, maxChunks) && whole(m.totalBytes, 1, BRIDGE_IMAGE_MAX_BYTES) && b64Ok(m.dataBase64, BRIDGE_IMAGE_CHUNK_BYTES))) return 'image-data numbers';
      const index = m.index as number; const count = m.count as number; const total = m.totalBytes as number;
      if (index >= count || count !== Math.ceil(total / BRIDGE_IMAGE_CHUNK_BYTES)) return 'image-data relation';
      const expected = index === count - 1 ? total - index * BRIDGE_IMAGE_CHUNK_BYTES : BRIDGE_IMAGE_CHUNK_BYTES;
      return decodedLength(m.dataBase64 as string) === expected ? null : 'image-data chunk size';
    }
    case 'image-error': return one(isId(m.requestId) && (BRIDGE_IMAGE_ERRORS as readonly unknown[]).includes(m.reason), 'image-error');
    case 'image-request': return one(isId(m.requestId) && typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256), 'image-request');
    case 'insert-image': return one(typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256) && (m.alt === undefined || (typeof m.alt === 'string' && m.alt.length <= 1000)), 'insert-image');
    case 'scroll-to-block': return one(isId(m.blockId), 'scroll-to-block');
    case 'recognizer-status-request': return null;
    case 'canvas-command': return one((BRIDGE_CANVAS_COMMANDS as readonly unknown[]).includes(m.command), 'canvas-command');
    case 'canvas-state': return one((BRIDGE_CANVAS_TOOLS as readonly unknown[]).includes(m.tool) && typeof m.canUndo === 'boolean' && typeof m.canRedo === 'boolean' && whole(m.selection, 0, BRIDGE_CANVAS_MAX_SELECTION) && inRange(m.zoom, 0.1, 8), 'canvas-state');
    case 'canvas-ink-ack': return one(isId(m.strokeId), 'canvas-ink-ack');
    case 'canvas-ink-cancel': return one(isId(m.strokeId) && (BRIDGE_INK_CANCEL_REASONS as readonly unknown[]).includes(m.reason), 'canvas-ink-cancel');
    case 'canvas-ink-rect': return one(typeof m.visible === 'boolean' && inRange(m.x, -1e6, 1e6) && inRange(m.y, -1e6, 1e6) && inRange(m.width, 0, 1e6) && inRange(m.height, 0, 1e6) && inRange(m.scale, 0.1, BRIDGE_CANVAS_MAX_PIXEL_RATIO)
      && inRange(m.tx, -BRIDGE_CANVAS_MAX_TRANSLATION, BRIDGE_CANVAS_MAX_TRANSLATION) && inRange(m.ty, -BRIDGE_CANVAS_MAX_TRANSLATION, BRIDGE_CANVAS_MAX_TRANSLATION) && inRange(m.zoom, BRIDGE_CANVAS_ZOOM_MIN, BRIDGE_CANVAS_ZOOM_MAX), 'canvas-ink-rect');
    case 'canvas-ink-stroke': {
      const n = m.count;
      const cols = ['x', 'y', 't', 'pressure', 'tilt', 'orientation'];
      const lengthsEqual = whole(n, 1, BRIDGE_INK_MAX_POINTS) && cols.every((c) => Array.isArray(m[c]) && (m[c] as unknown[]).length === n);
      if (!(isId(m.strokeId) && (m.tool === 'pen' || m.tool === 'highlighter') && (BRIDGE_INK_BRUSHES as readonly unknown[]).includes(m.brush) && inRange(m.size, BRIDGE_CANVAS_BRUSH_MIN, BRIDGE_CANVAS_BRUSH_MAX)
        && (m.color === undefined || /^(auto|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(String(m.color))) && inRange(m.startTime, 0, 1e15) && (m.truncated === undefined || typeof m.truncated === 'boolean') && lengthsEqual)) return 'canvas-ink-stroke header';
      if (!(realColumn(m.x, -1e6, 1e6, BRIDGE_INK_MAX_POINTS) && realColumn(m.y, -1e6, 1e6, BRIDGE_INK_MAX_POINTS) && timeColumnOk(m.t) && realColumn(m.pressure, 0, 1, BRIDGE_INK_MAX_POINTS) && realColumn(m.tilt, 0, 1.5709, BRIDGE_INK_MAX_POINTS) && realColumn(m.orientation, 0, 6.2833, BRIDGE_INK_MAX_POINTS))) return 'canvas-ink-stroke columns';
      return inRange(m.viewLeft, -1e6, 1e6) && inRange(m.viewTop, -1e6, 1e6) && inRange(m.viewWidth, 1e-3, 1e6) && inRange(m.viewHeight, 1e-3, 1e6) && inRange(m.pixelRatio, 0.1, BRIDGE_CANVAS_MAX_PIXEL_RATIO)
        && inRange(m.tx, -BRIDGE_CANVAS_MAX_TRANSLATION, BRIDGE_CANVAS_MAX_TRANSLATION) && inRange(m.ty, -BRIDGE_CANVAS_MAX_TRANSLATION, BRIDGE_CANVAS_MAX_TRANSLATION) && inRange(m.zoom, BRIDGE_CANVAS_ZOOM_MIN, BRIDGE_CANVAS_ZOOM_MAX) ? null : 'canvas-ink-stroke view';
    }
    case 'card-preview-request': return one(isId(m.requestId) && isId(m.itemId), 'card-preview-request');
    case 'card-preview-response': {
      if (!(isId(m.requestId) && isId(m.itemId) && (BRIDGE_CARD_STATES as readonly unknown[]).includes(m.state))) return 'card-preview-response header';
      const content = ['title', 'itemType', 'tags', 'text', 'thumbKind', 'thumbSha256'].filter((k) => m[k] !== undefined);
      if (m.state === 'tombstone' || m.state === 'unavailable') return content.length === 0 ? null : 'card-preview-response carries content in an empty state';
      if (!(typeof m.title === 'string' && m.title.length <= 200 && (BRIDGE_CARD_TYPES as readonly unknown[]).includes(m.itemType))) return 'card-preview-response title or type';
      if (m.tags !== undefined && !(Array.isArray(m.tags) && m.tags.length <= 3 && m.tags.every((t) => typeof t === 'string' && t.length >= 1 && t.length <= 64))) return 'card-preview-response tags';
      if (m.text !== undefined && !(typeof m.text === 'string' && m.text.length <= 300)) return 'card-preview-response text';
      if ((m.thumbKind === undefined) !== (m.thumbSha256 === undefined)) return 'card-preview-response thumbnail pair';
      if (m.thumbKind !== undefined && !((BRIDGE_CARD_THUMB_KINDS as readonly unknown[]).includes(m.thumbKind) && typeof m.thumbSha256 === 'string' && /^[0-9a-f]{64}$/.test(m.thumbSha256))) return 'card-preview-response thumbnail';
      if (m.state === 'trashed') return m.text !== undefined || m.thumbKind !== undefined ? 'card-preview-response trashed body' : null;
      return m.text !== undefined && m.thumbKind !== undefined ? 'card-preview-response text and thumbnail' : null;
    }
    case 'recognizer-status': return one((RECOGNIZER_AVAILABILITIES as readonly unknown[]).includes(m.state) && (m.modelBytes === undefined || whole(m.modelBytes, 0, 2 ** 40)), 'recognizer-status');
    case 'recognize-result': {
      if (!isId(m.requestId) || (m.lines === undefined) === (m.error === undefined)) return 'recognize-result shape';
      if (m.error !== undefined) return (BRIDGE_RECOGNIZE_ERRORS as readonly unknown[]).includes(m.error) ? null : 'recognize-result error';
      const lines = m.lines as unknown[];
      if (!Array.isArray(lines) || lines.length > RECOGNITION_LIMITS.maxLines) return 'recognize-result lines';
      let total = 0;
      for (const line of lines) {
        const l = line as Obj;
        if (typeof l !== 'object' || l === null || Object.keys(l).some((k) => k !== 'text' && k !== 'strokeIds') || typeof l.text !== 'string' || l.text.length > RECOGNITION_LIMITS.maxLineChars) return 'recognize-result line';
        total += l.text.length;
      }
      return total <= RECOGNITION_LIMITS.maxTotalChars ? null : 'recognize-result total';
    }
    case 'recognize-request': {
      if (!(isId(m.requestId) && isId(m.blockId) && inRange(m.width, Number.MIN_VALUE, 1e6) && inRange(m.height, Number.MIN_VALUE, 1e6))) return 'recognize-request header';
      const strokes = m.strokes as Obj[];
      if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > BRIDGE_RECOGNIZE_MAX_STROKES) return 'recognize-request strokes';
      const ids = new Set<string>();
      let total = 0;
      for (const s of strokes) {
        if (typeof s !== 'object' || s === null || Object.keys(s).some((k) => !['id', 'x', 'y', 't', 'startTime'].includes(k))) return 'recognize-request stroke keys';
        if (!isId(s.id, RECOGNITION_LIMITS.maxStrokeIdChars) || ids.has(s.id as string) || !inRange(s.startTime, 0, 1e15)) return 'recognize-request stroke id';
        ids.add(s.id as string);
        const n = (s.x as unknown[]).length;
        if (n === 0 || (s.y as unknown[]).length !== n || (s.t as unknown[]).length !== n || !realColumn(s.x, -1e6, 1e6, BRIDGE_INK_MAX_POINTS) || !realColumn(s.y, -1e6, 1e6, BRIDGE_INK_MAX_POINTS) || !timeColumnOk(s.t)) return 'recognize-request columns';
        total += n;
      }
      return total <= BRIDGE_RECOGNIZE_MAX_TOTAL_POINTS ? null : 'recognize-request total points';
    }
    default: return `unexpected accepted type ${String(m.type)}`;
  }
}

// ---- 1. seeded mutation fuzz per message ---------------------------------------------------------------------------------------------------------------------------

describe(`bridge message fuzz (seed 0x${SEED.toString(16)}, ${CASES_PER_TYPE} mutated frames per message)`, () => {
  const declared = new Map<string, Set<string>>(CASES.map((c) => [`${c.dir}:${c.type}`, new Set(c.keys)]));
  const counts: Array<[string, number, number]> = [];

  for (const c of CASES) {
    it(`${c.type} (to ${c.dir}, seed 0x${SEED.toString(16)}): a typed message or a typed rejection, never a throw, never a polluted prototype, and every accepted mutant meets the documented limits`, () => {
      const r = prng(SEED ^ [...`${c.dir}${c.type}`].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261));
      const before = protoSnapshot();
      let accepted = 0;
      let rejected = 0;
      for (let i = 0; i < CASES_PER_TYPE; i++) {
        const message = c.valid();
        const rounds = i % 10 === 0 ? 0 : 1 + Math.floor(r() * 3);
        for (let k = 0; k < rounds; k++) mutate(r, message, c.keys);
        let raw = materialize({ v: BRIDGE_PROTOCOL_VERSION, ...message });
        if (i % 17 === 5) raw = rawDamage(r, raw);
        // Mutations may rewrite `v` through an added field; the common case keeps the right version.
        const result = safeParse(c.dir, raw);
        if (result.ok) {
          accepted++;
          const accepts = result.message as unknown as Obj;
          expect('v' in accepts).toBe(false);
          expect(Object.getPrototypeOf(accepts)).toBe(Object.prototype);
          expect(Object.prototype.hasOwnProperty.call(accepts, '__proto__')).toBe(false);
          const set = declared.get(`${c.dir}:${String(accepts.type)}`);
          // Only the new (strict) types are in this table; an accepted mutant of another type (a rewritten `type`) is checked by that type's own oracle when it is one of ours.
          if (set !== undefined) {
            for (const key of Object.keys(accepts)) expect(key === 'type' || set.has(key), `${String(accepts.type)} accepted undeclared ${key}`).toBe(true);
            expect(oracle(accepts), `accepted a frame the documented limits refuse: ${raw.slice(0, 200)}`).toBeNull();
          }
          // The encoder validates by parsing back, so an accepted message re-encodes.
          if (set !== undefined) expect(encode(c.dir, accepts as never).ok).toBe(true);
          for (const field of ['dataBase64', 'updateBase64', 'stateBase64']) if (typeof accepts[field] === 'string') expect(() => bytesOf(accepts[field] as string)).not.toThrow();
        } else {
          rejected++;
          expect(REASONS).toContain(result.reason);
          expect(typeof result.detail).toBe('string');
          // `detail` may echo hostile text (a type name, a key); every caller cuts it (the editor host to 512 characters before it travels in an `error` frame).
        }
        expect(({} as Obj).polluted).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
      }
      expect(protoSnapshot()).toBe(before);
      counts.push([c.type, accepted, rejected]);
      expect(accepted, `${c.type}: the unmutated frames are accepted`).toBeGreaterThanOrEqual(Math.floor(CASES_PER_TYPE / 10) - 5);
      expect(rejected, `${c.type}: mutants are refused`).toBeGreaterThan(CASES_PER_TYPE / 5);
    });
  }

  it('covers all twenty-six new message types (ink-cancel in both directions)', () => {
    expect(new Set(CASES.map((c) => c.type)).size).toBe(26);
    expect(CASES.length).toBe(27);
  });
});

describe(`bridge raw frame layer fuzz (seed 0x${SEED.toString(16)})`, () => {
  it('garbage, non-string input, wrong versions and every truncation of every valid frame are refused with a closed reason and never throw', () => {
    const r = prng(SEED);
    const before = protoSnapshot();
    const nonStrings: unknown[] = [undefined, null, 0, 1, NaN, true, {}, [], ['{}'], Symbol('x'), () => 'x', 10n, new Uint8Array([123, 125]), new String('{}')];
    for (const dir of ['editor', 'native'] as const) {
      for (const raw of nonStrings) {
        const result = safeParse(dir, raw);
        expect(result).toMatchObject({ ok: false, reason: 'malformed' });
      }
      for (let i = 0; i < 400; i++) {
        const len = Math.floor(r() * 200);
        const raw = Array.from({ length: len }, () => String.fromCharCode(Math.floor(r() * 0xd7ff))).join('');
        expect(safeParse(dir, raw).ok).toBe(false);
      }
      for (const raw of ['', ' ', 'null', 'true', '0', '[]', '"x"', '{}', '{"v":2}', '{"v":2,"type":null}', '{"v":"2","type":"ink-ack"}', '{"v":2.0000001,"type":"ink-ack"}', '{"v":3,"type":"ink-ack"}', '{"v":1,"type":"ink-ack"}', '{"type":"ink-ack"}']) {
        expect(safeParse(dir, raw).ok).toBe(false);
      }
    }
    for (const c of CASES) {
      const full = frameOf(c.valid());
      expect(send(c.dir, full).ok, c.type).toBe(true);
      for (let cut = 0; cut < full.length; cut += Math.max(1, Math.floor(full.length / 60))) {
        expect(safeParse(c.dir, full.slice(0, cut)), `${c.type} cut at ${cut}`).toMatchObject({ ok: false });
      }
      for (const version of [0, 1, 3, -1, '2', null, 2.5, NaN, Infinity]) bad(c.dir, c.valid(), 'unsupported-version', version);
    }
    expect(protoSnapshot()).toBe(before);
  });

  it('a type sent in the wrong direction is an unknown type, and the type itself cannot be a prototype member', () => {
    for (const c of CASES) {
      const other: Dir = c.dir === 'editor' ? 'native' : 'editor';
      if (c.type === 'ink-cancel') { ok(other, c.valid()); continue; }
      bad(other, c.valid(), 'unknown-type');
    }
    for (const type of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype']) {
      for (const dir of ['editor', 'native'] as const) bad(dir, { type }, 'unknown-type');
    }
  });

  it('deeply nested JSON in any field is a typed rejection (no stack overflow escapes), at several depths', () => {
    for (const depth of [100, 3_000, 100_000]) {
      const nest = '['.repeat(depth) + ']'.repeat(depth);
      for (const c of CASES) {
        const message = c.valid();
        const keys = Object.keys(message).filter((k) => k !== 'type');
        const key = keys[0];
        const text = key === undefined ? `{"v":2,"type":"${c.type}","extra":${nest}}` : frameOf({ ...message, [key]: '@@NEST@@' }).replace('"@@NEST@@"', nest);
        const result = safeParse(c.dir, text);
        expect(result.ok, `${c.type} depth ${depth}`).toBe(false);
      }
    }
    const asObject = '{"a":'.repeat(5_000) + '1' + '}'.repeat(5_000);
    for (const c of CASES) expect(safeParse(c.dir, `{"v":2,"type":"${c.type}","extra":${asObject}}`).ok).toBe(false);
  });

  it('prototype-pollution keys at the top level, inside a stroke and inside a line never reach Object.prototype and never get accepted', () => {
    const before = protoSnapshot();
    const evil = '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}';
    for (const c of CASES) {
      const text = frameOf(c.valid());
      const injected = `{"__proto__":{"polluted":true},${text.slice(1)}`;
      expect(safeParse(c.dir, injected), c.type).toMatchObject({ ok: false, reason: 'invalid-field' });
      expect(safeParse(c.dir, `{"constructor":{"prototype":{"polluted":true}},${text.slice(1)}`), c.type).toMatchObject({ ok: false });
      expect(safeParse(c.dir, `${text.slice(0, -1)},"__proto__":${evil}}`), c.type).toMatchObject({ ok: false });
    }
    const stroke = JSON.stringify(recStroke('s1', 3));
    const nested = frameOf({ type: 'recognize-request', requestId: 'r', blockId: 'b', strokes: ['@@S@@'], width: 10, height: 10 }).replace('"@@S@@"', `{"__proto__":{"polluted":true},${stroke.slice(1)}`);
    expect(safeParse('native', nested)).toMatchObject({ ok: false });
    const line = frameOf({ type: 'recognize-result', requestId: 'r', lines: ['@@L@@'] }).replace('"@@L@@"', '{"text":"hi","__proto__":{"polluted":true}}');
    expect(safeParse('editor', line)).toMatchObject({ ok: false });
    expect(protoSnapshot()).toBe(before);
    expect(({} as Obj).polluted).toBeUndefined();
  });
});

// ---- 2. boundary cases: accepted exactly at each limit, refused one past it ----------------------------------------------------------------------------------

describe('bridge boundaries (exactly at each documented limit)', () => {
  it('ink-tool: size 0.1 and 256, both colour forms, every tool and brush; one past is refused', () => {
    const tool = (over: Obj): Obj => ({ type: 'ink-tool', active: false, tool: 'pen', brush: 'marker', size: 1, color: 'auto', ...over });
    for (const size of [0.1, 256, 1e-1 + 0, 255.999]) ok('editor', tool({ size }));
    for (const size of [0.0999, 256.0001, 0, -1, 1e999 as number, NaN]) bad('editor', tool({ size }));
    for (const color of ['#aabbcc', '#AABBCCDD', 'auto']) ok('editor', tool({ color }));
    for (const color of ['#abc', '#aabbc', '#aabbccd', 'AUTO', 'red', '', '#gggggg', 7]) bad('editor', tool({ color }));
    for (const t of BRIDGE_INK_TOOLS) for (const brush of BRIDGE_INK_BRUSHES) ok('editor', tool({ tool: t, brush }));
    bad('editor', tool({ tool: 'brush' }));
    bad('editor', tool({ brush: 'airbrush' }));
    bad('editor', tool({ unknown: 1 }), 'invalid-field');
  });

  it('ink-stroke: a payload of exactly 128 KiB is accepted, 128 KiB + 1 and a 129 KiB payload are payload-too-large, a huge one is frame-too-large', () => {
    const stroke = (n: number): Obj => ({ type: 'ink-stroke', blockId: 'ink1', strokeId: 's1', dataBase64: b64(n) });
    ok('editor', stroke(BRIDGE_INK_STROKE_MAX_BYTES));
    expect(frameOf(stroke(BRIDGE_INK_STROKE_MAX_BYTES)).length).toBeLessThanOrEqual(MAX_INK_FRAME_CHARS);
    bad('editor', stroke(BRIDGE_INK_STROKE_MAX_BYTES + 1), 'payload-too-large');
    bad('editor', stroke(129 * 1024), 'payload-too-large');
    bad('editor', stroke(BRIDGE_INK_STROKE_MAX_BYTES + 2 * 1024 * 1024), 'frame-too-large');
    bad('editor', stroke(0), 'invalid-field');
    ok('editor', stroke(1));
    ok('editor', { ...stroke(10), color: '#00000080' });
    bad('editor', { ...stroke(10), color: 'x' });
    expect(base64Length(BRIDGE_INK_STROKE_MAX_BYTES) + 4096).toBe(MAX_INK_FRAME_CHARS);
    const big = encodeToEditor({ type: 'ink-stroke', blockId: 'a', strokeId: 'b', dataBase64: b64(129 * 1024) });
    expect(big).toMatchObject({ ok: false, reason: 'payload-too-large' });
  });

  it('truncated and odd base64 never gets past the validator for ink-stroke, image-data', () => {
    const good = b64(300);
    const variants = [good.slice(0, -1), good.slice(0, -2), good.slice(0, -3), `${good}=`, `${good}==`, `${good}A`, good.replace(/.$/, '-'), good.replace(/^./, '_'), ` ${good}`, `${good}\n`, good.replace(/^.{4}/, 'AA=='), 'AA=A', '====', '=', 'A', 'AA', 'AAA', 'AA==AA==', 'é'.repeat(4)];
    for (const v of variants) {
      const result = send('editor', frameOf({ type: 'ink-stroke', blockId: 'a', strokeId: 'b', dataBase64: v }));
      if (result.ok) {
        // Anything that was accepted must be canonical text that decodes without throwing.
        expect(() => bytesOf(v)).not.toThrow();
        expect(v.length % 4).toBe(0);
      }
    }
    for (const v of [good.slice(0, -1), `${good}=`, 'AA=A', '====', 'é'.repeat(4), ` ${good}`]) bad('editor', { type: 'ink-stroke', blockId: 'a', strokeId: 'b', dataBase64: v }, 'invalid-field');
    for (const v of [b64(100).slice(0, -1), `${b64(100)}A`, b64(100).replace(/.$/, '-')]) bad('editor', { type: 'image-data', requestId: 'r', sha256: SHA, mime: 'image/png', index: 0, count: 1, totalBytes: 100, dataBase64: v }, 'invalid-field');
  });

  it('ink-cancel (both directions), ink-ack and scroll-to-block: ids of 128 characters are accepted, 129 and empty are refused, every reason is accepted', () => {
    const id = (n: number): string => 'k'.repeat(n);
    for (const reason of BRIDGE_INK_CANCEL_REASONS) { ok('editor', { type: 'ink-cancel', blockId: 'b', strokeId: 's', reason }); ok('native', { type: 'ink-cancel', blockId: 'b', strokeId: 's', reason }); }
    for (const dir of ['editor', 'native'] as const) {
      ok(dir, { type: 'ink-cancel', blockId: id(128), strokeId: id(128), reason: 'palm' });
      bad(dir, { type: 'ink-cancel', blockId: id(129), strokeId: 's', reason: 'palm' }, 'invalid-field');
      bad(dir, { type: 'ink-cancel', blockId: '', strokeId: 's', reason: 'palm' }, 'invalid-field');
      bad(dir, { type: 'ink-cancel', blockId: 'b', strokeId: 's', reason: 'other' }, 'invalid-field');
    }
    ok('native', { type: 'ink-ack', blockId: id(128), strokeId: id(1) });
    bad('native', { type: 'ink-ack', blockId: id(129), strokeId: 's' }, 'invalid-field');
    bad('native', { type: 'ink-ack', blockId: 'b' }, 'invalid-field');
    ok('editor', { type: 'scroll-to-block', blockId: id(128) });
    bad('editor', { type: 'scroll-to-block', blockId: id(129) }, 'invalid-field');
    bad('editor', { type: 'scroll-to-block', blockId: '' }, 'invalid-field');
    bad('editor', { type: 'scroll-to-block', blockId: 'b', extra: 1 }, 'invalid-field');
  });

  it('ink-rect: the +-1e6 window, a zero size and a scale from 0.1 to 16 are accepted; one past, a negative size and non-finite values are refused', () => {
    const rect = (over: Obj): Obj => ({ type: 'ink-rect', blockId: 'b', visible: true, x: 0, y: 0, width: 10, height: 10, scale: 1, ...over });
    ok('native', rect({ x: 1e6, y: -1e6, width: 1e6, height: 0, scale: 16 }));
    ok('native', rect({ scale: 0.1, visible: false }));
    for (const over of [{ x: 1e6 + 1 }, { y: -1e6 - 1 }, { width: -0.001 }, { height: 1e6 + 1 }, { scale: 0.0999 }, { scale: 16.001 }, { scale: 0 }, { visible: 1 }, { x: '1' }, { x: null }]) bad('native', rect(over), 'invalid-field');
    for (const text of [frameOf(rect({ x: 1 })).replace('"x":1', '"x":1e999'), frameOf(rect({ x: 1 })).replace('"x":1', '"x":-1e999'), frameOf(rect({ x: 1 })).replace('"x":1', '"x":NaN')]) expect(parseToNative(text).ok).toBe(false);
  });

  it('update-required: whole non-negative versions up to 2^53 - 1 only', () => {
    ok('native', { type: 'update-required', documentVersion: 0, supportedVersion: 2 ** 53 - 1 });
    for (const documentVersion of [-1, 1.5, 2 ** 53, 1e308, '3', null, NaN]) bad('native', { type: 'update-required', documentVersion, supportedVersion: 2 }, 'invalid-field');
    bad('native', { type: 'update-required', documentVersion: 3 }, 'invalid-field');
  });

  it('ink-stroke-columns: 1 and 12,000 points, a gap of exactly 600,000 ms, and every value range are accepted; one past each is refused', () => {
    const base = (n: number, over: Obj = {}): Obj => ({ type: 'ink-stroke-columns', blockId: 'b', strokeId: 's', tool: 'highlighter', brush: 'highlighter', size: 8, startTime: 0, ...columns(n), ...over });
    ok('editor', base(1));
    ok('editor', base(BRIDGE_INK_MAX_POINTS));
    expect(frameOf(base(BRIDGE_INK_MAX_POINTS)).length).toBeLessThanOrEqual(MAX_INK_COLUMNS_FRAME_CHARS);
    bad('editor', base(BRIDGE_INK_MAX_POINTS + 1), 'invalid-field');
    bad('editor', base(0), 'invalid-field');
    bad('editor', base(5, { count: 6 }), 'invalid-field');
    bad('editor', base(5, { count: 4 }), 'invalid-field');
    bad('editor', base(5, { count: 5.5 }), 'invalid-field');
    // The gap rule: the first sample counts from 0, and every later one from the one before.
    ok('editor', base(3, { t: [0, BRIDGE_INK_MAX_SAMPLE_GAP_MS, 2 * BRIDGE_INK_MAX_SAMPLE_GAP_MS] }));
    ok('editor', base(3, { t: [BRIDGE_INK_MAX_SAMPLE_GAP_MS, BRIDGE_INK_MAX_SAMPLE_GAP_MS, BRIDGE_INK_MAX_SAMPLE_GAP_MS] }));
    bad('editor', base(3, { t: [0, BRIDGE_INK_MAX_SAMPLE_GAP_MS + 1, BRIDGE_INK_MAX_SAMPLE_GAP_MS + 2] }), 'invalid-field');
    bad('editor', base(3, { t: [BRIDGE_INK_MAX_SAMPLE_GAP_MS + 1, BRIDGE_INK_MAX_SAMPLE_GAP_MS + 1, BRIDGE_INK_MAX_SAMPLE_GAP_MS + 1] }), 'invalid-field');
    bad('editor', base(3, { t: [0, 2e9, 2e9] }), 'invalid-field');
    bad('editor', base(3, { t: [0, 5, 4] }), 'invalid-field');
    bad('editor', base(3, { t: [0, 1.5, 2] }), 'invalid-field');
    bad('editor', base(3, { t: [-1, 0, 1] }), 'invalid-field');
    // Ranges.
    ok('editor', base(2, { pressure: [0, 1], tilt: [0, 1.5709], orientation: [0, 6.2833], x: [-1e6, 1e6], y: [1e6, -1e6] }));
    for (const over of [{ pressure: [0, 1.0001] }, { pressure: [-0.0001, 1] }, { tilt: [0, 1.571] }, { orientation: [0, 6.2834] }, { x: [-1e6 - 1, 0] }, { y: [0, 1e6 + 1] }, { x: [0, '1'] }, { y: [null, 1] }, { pressure: [NaN, 1] }]) bad('editor', base(2, over), 'invalid-field');
    // Unequal column lengths, one column at a time, up and down.
    for (const name of ['x', 'y', 't', 'pressure', 'tilt', 'orientation']) {
      bad('editor', base(5, { [name]: columns(4)[name] }), 'invalid-field');
      bad('editor', base(5, { [name]: columns(6)[name] }), 'invalid-field');
    }
    // Scalars.
    ok('editor', base(2, { startTime: 1e15, size: 0.1, truncated: true, color: '#00ff00' }));
    for (const over of [{ startTime: 1e15 + 1 }, { startTime: -1 }, { size: 0.09 }, { size: 257 }, { tool: 'eraser' }, { tool: 'lasso' }, { brush: 'x' }, { truncated: 'yes' }, { color: 'blue' }]) bad('editor', base(2, over), 'invalid-field');
    bad('editor', { ...base(2), extra: 1 }, 'invalid-field');
    const withoutCount: Obj = base(2); delete withoutCount.count;
    bad('editor', withoutCount, 'invalid-field');
    // A 2 MiB frame bound.
    bad('editor', base(2, { blockId: 'b'.repeat(MAX_INK_COLUMNS_FRAME_CHARS) }), 'frame-too-large');
  });

  it('ink-pointer: 512 samples are accepted, 513 are refused; x and y must match; every phase is accepted', () => {
    const pointer = (n: number, m = n, over: Obj = {}): Obj => ({ type: 'ink-pointer', blockId: 'b', phase: 'down', x: col(n, (i) => i), y: col(m, (i) => -i), ...over });
    ok('editor', pointer(BRIDGE_INK_MAX_POINTER_SAMPLES));
    ok('editor', pointer(0));
    bad('editor', pointer(BRIDGE_INK_MAX_POINTER_SAMPLES + 1), 'invalid-field');
    bad('editor', pointer(5, 4), 'invalid-field');
    bad('editor', pointer(4, 5), 'invalid-field');
    for (const phase of BRIDGE_INK_POINTER_PHASES) ok('editor', pointer(2, 2, { phase }));
    bad('editor', pointer(2, 2, { phase: 'hover' }), 'invalid-field');
    ok('editor', pointer(2, 2, { x: [1e6, -1e6] }));
    bad('editor', pointer(2, 2, { x: [1e6 + 1, 0] }), 'invalid-field');
    bad('editor', pointer(2, 2, { y: [0, null] }), 'invalid-field');
    bad('editor', pointer(2, 2, { pressure: [1, 1] }), 'invalid-field');
  });

  it('ink-command: every command is accepted, `paper` exactly for set-paper', () => {
    for (const command of BRIDGE_INK_COMMANDS) {
      if (command === 'set-paper') {
        for (const paper of BRIDGE_INK_PAPERS) ok('editor', { type: 'ink-command', command, paper });
        bad('editor', { type: 'ink-command', command }, 'invalid-field');
        bad('editor', { type: 'ink-command', command, paper: 'lined' }, 'invalid-field');
      } else {
        ok('editor', { type: 'ink-command', command });
        bad('editor', { type: 'ink-command', command, paper: 'grid' }, 'invalid-field');
      }
    }
    bad('editor', { type: 'ink-command', command: 'format-disk' }, 'invalid-field');
    bad('editor', { type: 'ink-command' }, 'invalid-field');
  });

  it('image-data: a full chunk, the last short chunk, the 100-chunk 50 MiB image; every wrong relation and one byte too many or too few is refused', () => {
    const chunk = (over: Obj, bytes: number): Obj => ({ type: 'image-data', requestId: 'r', sha256: SHA, mime: 'image/webp', index: 0, count: 1, totalBytes: bytes, dataBase64: b64(bytes), ...over });
    ok('editor', chunk({}, 1));
    ok('editor', chunk({ count: 2, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES + 10 }, BRIDGE_IMAGE_CHUNK_BYTES));
    ok('editor', chunk({ index: 1, count: 2, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES + 10 }, 10));
    ok('editor', chunk({ index: 99, count: 100, totalBytes: BRIDGE_IMAGE_MAX_BYTES }, BRIDGE_IMAGE_CHUNK_BYTES));
    ok('editor', chunk({ index: 0, count: 1, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES }, BRIDGE_IMAGE_CHUNK_BYTES));
    bad('editor', chunk({ index: 99, count: 101, totalBytes: BRIDGE_IMAGE_MAX_BYTES + 1 }, BRIDGE_IMAGE_CHUNK_BYTES), 'invalid-field');
    bad('editor', chunk({ index: 100, count: 100, totalBytes: BRIDGE_IMAGE_MAX_BYTES }, BRIDGE_IMAGE_CHUNK_BYTES), 'invalid-field');
    bad('editor', chunk({ count: 0 }, 5), 'invalid-field');
    bad('editor', chunk({ totalBytes: 0 }, 5), 'invalid-field');
    bad('editor', chunk({ index: 1, count: 1 }, 5), 'invalid-field');
    bad('editor', chunk({ count: 2 }, 5), 'invalid-field');
    // A chunk of the wrong size for its place: too long, too short, non-final short, final full.
    bad('editor', chunk({ totalBytes: 100 }, 101), 'invalid-field');
    bad('editor', chunk({ totalBytes: 100 }, 99), 'invalid-field');
    bad('editor', chunk({ count: 2, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES + 10 }, BRIDGE_IMAGE_CHUNK_BYTES - 1), 'invalid-field');
    bad('editor', chunk({ index: 1, count: 2, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES + 10 }, 11), 'invalid-field');
    bad('editor', chunk({ count: 2, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES + 10 }, BRIDGE_IMAGE_CHUNK_BYTES + 1), 'payload-too-large');
    for (const over of [{ sha256: 'A'.repeat(64) }, { sha256: 'a'.repeat(63) }, { sha256: 'a'.repeat(65) }, { sha256: 'g'.repeat(64) }, { mime: 'image/svg+xml' }, { mime: 'text/html' }, { mime: 'IMAGE/PNG' }, { requestId: '' }, { index: -1 }, { index: 0.5 }, { totalBytes: NaN }]) bad('editor', chunk(over, 5), 'invalid-field');
    for (const mime of BRIDGE_IMAGE_TYPES) ok('editor', chunk({ mime }, 5));
    bad('editor', chunk({ extra: 1 }, 5), 'invalid-field');
    expect(frameOf(chunk({ count: 2, totalBytes: BRIDGE_IMAGE_CHUNK_BYTES + 10 }, BRIDGE_IMAGE_CHUNK_BYTES)).length).toBeLessThan(MAX_STATE_FRAME_CHARS);
  });

  it('image-request, image-error, insert-image: ids of 128 characters, every error reason, an alt of exactly 1,000 characters; one past is refused', () => {
    ok('native', { type: 'image-request', requestId: 'r'.repeat(128), sha256: SHA });
    bad('native', { type: 'image-request', requestId: 'r'.repeat(129), sha256: SHA }, 'invalid-field');
    bad('native', { type: 'image-request', requestId: 'r', sha256: SHA.toUpperCase() }, 'invalid-field');
    bad('native', { type: 'image-request', requestId: 'r', sha256: SHA, extra: 1 }, 'invalid-field');
    for (const reason of BRIDGE_IMAGE_ERRORS) ok('editor', { type: 'image-error', requestId: 'r', reason });
    bad('editor', { type: 'image-error', requestId: 'r', reason: 'because' }, 'invalid-field');
    bad('editor', { type: 'image-error', requestId: 'r' }, 'invalid-field');
    ok('editor', { type: 'insert-image', sha256: SHA });
    ok('editor', { type: 'insert-image', sha256: SHA, alt: '' });
    ok('editor', { type: 'insert-image', sha256: SHA, alt: 'a'.repeat(1000) });
    bad('editor', { type: 'insert-image', sha256: SHA, alt: 'a'.repeat(1001) }, 'invalid-field');
    bad('editor', { type: 'insert-image', sha256: SHA, alt: 5 }, 'invalid-field');
    bad('editor', { type: 'insert-image', sha256: SHA, alt: null }, 'invalid-field');
    bad('editor', { type: 'insert-image', sha256: 'abc' }, 'invalid-field');
    bad('editor', { type: 'insert-image', sha256: SHA, alt: 'a'.repeat(MAX_CONTROL_FRAME_CHARS) }, 'frame-too-large');
  });

  it('recognize-request: 4,000 strokes and 200,000 points in all, 12,000 points a stroke, ids of 64 characters; one past each limit is refused', () => {
    const req = (strokes: Obj[], over: Obj = {}): Obj => ({ type: 'recognize-request', requestId: 'r', blockId: 'b', strokes, width: 100, height: 50, ...over });
    const tiny = (i: number): Obj => ({ id: `s${i}`, x: [0], y: [0], t: [0], startTime: i });
    ok('native', req([tiny(0)]));
    ok('native', req(Array.from({ length: BRIDGE_RECOGNIZE_MAX_STROKES }, (_, i) => tiny(i))));
    bad('native', req(Array.from({ length: BRIDGE_RECOGNIZE_MAX_STROKES + 1 }, (_, i) => tiny(i))), 'invalid-field');
    bad('native', req([]), 'invalid-field');
    const zeros = (n: number): number[] => new Array<number>(n).fill(0);
    const wide = (id: string, n: number): Obj => ({ id, x: zeros(n), y: zeros(n), t: zeros(n), startTime: 0 });
    ok('native', req([wide('s', BRIDGE_INK_MAX_POINTS)]));
    bad('native', req([wide('s', BRIDGE_INK_MAX_POINTS + 1)]), 'invalid-field');
    const sixteen = Array.from({ length: 16 }, (_, i) => wide(`w${i}`, BRIDGE_INK_MAX_POINTS));
    const rest = BRIDGE_RECOGNIZE_MAX_TOTAL_POINTS - 16 * BRIDGE_INK_MAX_POINTS;
    ok('native', req([...sixteen, wide('last', rest)]));
    bad('native', req([...sixteen, wide('last', rest + 1)]), 'invalid-field');
    ok('native', req([wide('k'.repeat(RECOGNITION_LIMITS.maxStrokeIdChars), 1)]));
    bad('native', req([wide('k'.repeat(RECOGNITION_LIMITS.maxStrokeIdChars + 1), 1)]), 'invalid-field');
    bad('native', req([tiny(1), tiny(1)]), 'invalid-field');
    bad('native', req([{ ...tiny(1), id: '' }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), pressure: [1] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), path: 'C:\\x.png' }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), y: [0, 0] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), x: [] , y: [], t: [] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), t: [-1] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), x: [1e6 + 1] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), startTime: -1 }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), startTime: 1e15 + 1 }]), 'invalid-field');
    ok('native', req([{ id: 's', x: [-1e6], y: [1e6], t: [BRIDGE_INK_MAX_SAMPLE_GAP_MS], startTime: 1e15 }]));
    bad('native', req([{ ...tiny(1), x: [0, 0], y: [0, 0], t: [0, BRIDGE_INK_MAX_SAMPLE_GAP_MS + 1] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), x: [0, 0], y: [0, 0], t: [5, 4] }]), 'invalid-field');
    bad('native', req([{ ...tiny(1), t: [1.5] }]), 'invalid-field');
    for (const over of [{ width: 0 }, { height: 0 }, { width: -1 }, { height: 1e6 + 1 }, { width: NaN }, { width: '1' }, { width: null }]) bad('native', req([tiny(1)], over), 'invalid-field');
    ok('native', req([tiny(1)], { width: 1e6, height: 0.001 }));
    bad('native', req([tiny(1)], { extra: true }), 'invalid-field');
    bad('native', req([tiny(1)], { strokes: {} }), 'invalid-field');
    bad('native', req('x' as never), 'invalid-field');
  });

  it('recognize-result: 200 lines, 1,000 characters a line and 16,000 characters in all are accepted; one past each is refused; exactly one of lines and error', () => {
    const res = (over: Obj): Obj => ({ type: 'recognize-result', requestId: 'r', ...over });
    const line = (n: number): Obj => ({ text: 'x'.repeat(n) });
    ok('editor', res({ lines: [] }));
    ok('editor', res({ lines: [line(0)] }));
    ok('editor', res({ lines: Array.from({ length: RECOGNITION_LIMITS.maxLines }, () => line(80)) }));
    bad('editor', res({ lines: Array.from({ length: RECOGNITION_LIMITS.maxLines + 1 }, () => line(1)) }), 'invalid-field');
    ok('editor', res({ lines: [line(RECOGNITION_LIMITS.maxLineChars)] }));
    bad('editor', res({ lines: [line(RECOGNITION_LIMITS.maxLineChars + 1)] }), 'invalid-field');
    ok('editor', res({ lines: Array.from({ length: 16 }, () => line(1000)) }));
    bad('editor', res({ lines: [...Array.from({ length: 16 }, () => line(1000)), line(1)] }), 'invalid-field');
    expect(frameOf(res({ lines: Array.from({ length: 16 }, () => line(1000)) })).length).toBeLessThan(128 * 1024);
    for (const error of BRIDGE_RECOGNIZE_ERRORS) ok('editor', res({ error }));
    bad('editor', res({ error: 'boom: C:\\Users\\x\\file' }), 'invalid-field');
    bad('editor', res({}), 'invalid-field');
    bad('editor', res({ lines: [], error: 'failed' }), 'invalid-field');
    ok('editor', res({ lines: [{ text: 'a', strokeIds: ['s'] }] }));
    bad('editor', res({ lines: [{ text: 'a', strokeIds: [1] }] }), 'invalid-field');
    bad('editor', res({ lines: [{ text: 'a', strokeIds: Array.from({ length: 4001 }, () => 's') }] }), 'invalid-field');
    bad('editor', res({ lines: [{ txt: 'a' }] }), 'invalid-field');
    bad('editor', res({ lines: ['a'] }), 'invalid-field');
    bad('editor', res({ lines: [{ text: 5 }] }), 'invalid-field');
    bad('editor', res({ lines: [null] }), 'invalid-field');
    bad('editor', res({ lines: 'hello' }), 'invalid-field');
    bad('editor', res({ lines: [line(1)], extra: 1 }), 'invalid-field');
    // The frame guard: a result past 384 KiB is refused before its fields are looked at.
    bad('editor', res({ lines: [line(RECOGNITION_LIMITS.maxLineChars)], requestId: 'r', pad: 'p'.repeat(384 * 1024) }), 'frame-too-large');
    bad('editor', res({ lines: [{ text: '\u0000'.repeat(1000) }, ...Array.from({ length: 30 }, () => ({ text: '\u0000'.repeat(1000) }))] }));
  });

  it('recognizer-status and recognizer-status-request: the four states, a model size from 0 to 2^40; nothing else', () => {
    for (const state of RECOGNIZER_AVAILABILITIES) ok('editor', { type: 'recognizer-status', state });
    ok('editor', { type: 'recognizer-status', state: 'downloading', modelBytes: 0 });
    ok('editor', { type: 'recognizer-status', state: 'downloading', modelBytes: 2 ** 40 });
    for (const modelBytes of [-1, 2 ** 40 + 1, 1.5, NaN, '5', null, Infinity]) bad('editor', { type: 'recognizer-status', state: 'ready', modelBytes }, 'invalid-field');
    for (const state of ['READY', 'consent', '', null, 3]) bad('editor', { type: 'recognizer-status', state }, 'invalid-field');
    bad('editor', { type: 'recognizer-status', state: 'ready', path: 'C:\\' }, 'invalid-field');
    ok('native', { type: 'recognizer-status-request' });
    bad('native', { type: 'recognizer-status-request', extra: 1 }, 'invalid-field');
    expect(parseToNative(`{"v":2,"type":"recognizer-status-request","__proto__":{"x":1}}`).ok).toBe(false);
  });

  it('control frames are capped at 8 KiB: a long string in any strict control message is frame-too-large, one that fits is judged by its field', () => {
    for (const c of CASES.filter((x) => ['ink-tool', 'ink-cancel', 'ink-ack', 'ink-rect', 'update-required', 'image-request', 'image-error', 'insert-image', 'scroll-to-block', 'recognizer-status', 'recognizer-status-request', 'ink-command'].includes(x.type))) {
      const pad = frameOf({ ...c.valid(), padding: 'p'.repeat(MAX_CONTROL_FRAME_CHARS) });
      expect(send(c.dir, pad), c.type).toMatchObject({ ok: false, reason: 'frame-too-large' });
      const fits = frameOf({ ...c.valid(), padding: 'p' });
      expect(send(c.dir, fits), c.type).toMatchObject({ ok: false, reason: 'invalid-field' });
    }
  });

  it('a frame over the full-state size is refused before any parse, whatever it claims to be', () => {
    const huge = `{"v":2,"type":"scroll-to-block","blockId":"b","x":"${'a'.repeat(MAX_STATE_FRAME_CHARS)}"}`;
    for (const dir of ['editor', 'native'] as const) expect(send(dir, huge)).toMatchObject({ ok: false, reason: 'frame-too-large' });
  });

  it('the encoders refuse what the parsers would, for every new type (a sender can never emit a frame its peer refuses)', () => {
    for (const c of CASES) {
      expect(encode(c.dir, c.valid() as never).ok, c.type).toBe(true);
      expect(encode(c.dir, { ...c.valid(), notAField: 1 } as never), c.type).toMatchObject({ ok: false, reason: 'invalid-field' });
    }
  });
});
