/**
 * "Convert to text" on the canvas (32-SS4, Milestone 992; PD-223, PD-233): select ink elements, recognise them, and create a `text` element at the selection's bounds. Pure and host-free: the engine
 * is injected (`RecognizeFn`), so the Windows ink recognizer, the Hub, ML Kit and a spec's fake all drive the same code, and nothing here can start recognition by itself. Recognition is only ever
 * run because the caller asked for it for a selection the user chose (never silently, never in the background; the consent rules of the engines stay the engines').
 *
 * It mirrors the note behaviour of Milestone 974 where it can:
 *  - the text is every recognised line, whole and in line order, joined with single spaces into ONE paragraph; a stroke the recognition does not cover is not silently dropped: the plan refuses
 *    ("some of the selection could not be read") instead of converting part of it;
 *  - the ink is KEPT unless the caller asks to replace it, and a replace deletes the ink and adds the text element in one `CanvasHistory` step, so one undo restores both.
 *
 * Which part is canvas-specific: the strokes go to the engine in coordinates relative to the selection's top-left corner (a recognizer wants a writing area, not an absolute position on an
 * infinite canvas), the strokes' transforms (a move or a resize) are applied first, and an ink element that annotates an image goes with the selection like any other.
 */
import { applyToPoint, type Matrix } from '@dude-devtools/savesphere-ink';
import { boundRecognitionLines, readRecognition, recognitionKeyOf, writeRecognition, type CanvasRecognitionRecord } from './canvas-ink-recognition.js';
import { elementBounds } from './element-geometry.js';
import { canvasErrorMessage } from './errors.js';
import { decodeInkElement } from './ink-element.js';
import type { CanvasHistory } from './interaction/history.js';
import { frameAtPoint } from './interaction/commands.js';
import type { CanvasStore } from './store.js';
import type { Bounds, ElementInit } from './types.js';

/** The most ink elements one conversion reads (the Windows recognizer takes 4,000; a page of notes is far under this). */
export const CONVERT_LIMITS = { maxStrokes: 1000, pad: 8, minTextWidth: 120, maxTextWidth: 960, lineHeight: 24, charWidth: 8 } as const;

/** One stroke as an engine takes it: plain columns, coordinates relative to the selection's origin. Structurally the same as `RecognitionStroke` of `@dude-devtools/savesphere`. */
export interface CanvasRecognitionStroke {
  id: string;
  x: number[];
  y: number[];
  /** Milliseconds since this stroke's first sample (integers, never decreasing). */
  t: number[];
  pressure: number[];
  startTime: number;
}

/** What an engine receives for a selection: structurally a `DecodedStrokeSet` of `@dude-devtools/savesphere`. */
export interface CanvasRecognitionInput {
  strokes: CanvasRecognitionStroke[];
  width: number;
  height: number;
}

/** A recognised line as an engine answers it (structurally `RecognizedLine`). */
export interface CanvasRecognizedLine {
  text: string;
  strokeIds?: readonly string[];
}

export interface CanvasRecognitionResult {
  lines: readonly CanvasRecognizedLine[];
}

/** The injected engine: reads the strokes of one selection, honours the signal. */
export type RecognizeFn = (input: CanvasRecognitionInput, signal: AbortSignal) => Promise<CanvasRecognitionResult>;

/** The ink elements of a selection, in drawing order (by start time, then ID), with the bounds they cover. */
export interface CanvasInkSelection {
  /** The ink element IDs that exist, in drawing order. */
  ids: string[];
  bounds: Bounds;
  input: CanvasRecognitionInput;
  /** The world position of the input's origin: add it to a recognised coordinate to get back to the canvas. */
  origin: [number, number];
}

/** The ink elements among `ids` and the input an engine would read for them, or `undefined` when none of them is readable ink. */
export function canvasInkSelection(store: CanvasStore, ids: Iterable<string>): CanvasInkSelection | undefined {
  const picked: { id: string; start: number }[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const el = store.get(id);
    if (el?.kind !== 'ink') continue;
    const s = decodeInkElement(el);
    if (s && s.points.length > 0) picked.push({ id, start: s.startTime });
  }
  if (picked.length === 0) return undefined;
  picked.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ordered = picked.slice(0, CONVERT_LIMITS.maxStrokes);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const world: { id: string; startTime: number; pts: { x: number; y: number; t: number; p: number }[] }[] = [];
  for (const { id } of ordered) {
    const el = store.get(id)!;
    const s = decodeInkElement(el)!;
    const m: Matrix | undefined = s.transform;
    const pts = s.points.map((p) => {
      const [wx, wy] = m ? applyToPoint(m, p.x, p.y) : [p.x, p.y];
      if (wx < x0) x0 = wx;
      if (wx > x1) x1 = wx;
      if (wy < y0) y0 = wy;
      if (wy > y1) y1 = wy;
      return { x: wx, y: wy, t: p.t, p: p.pressure };
    });
    world.push({ id, startTime: s.startTime, pts });
  }
  const origin: [number, number] = [x0 - CONVERT_LIMITS.pad, y0 - CONVERT_LIMITS.pad];
  const strokes: CanvasRecognitionStroke[] = world.map((w) => ({
    id: w.id,
    x: w.pts.map((p) => p.x - origin[0]),
    y: w.pts.map((p) => p.y - origin[1]),
    t: w.pts.map((p) => p.t),
    pressure: w.pts.map((p) => p.p),
    startTime: w.startTime,
  }));
  // the bounds of what the selection covers, brush width included (the text element sits where the handwriting was)
  let bounds: Bounds | undefined;
  for (const { id } of ordered) {
    const b = elementBounds(store.get(id)!, store.lookup);
    if (b) bounds = bounds ? { x0: Math.min(bounds.x0, b.x0), y0: Math.min(bounds.y0, b.y0), x1: Math.max(bounds.x1, b.x1), y1: Math.max(bounds.y1, b.y1) } : { ...b };
  }
  const box = bounds ?? { x0, y0, x1, y1 };
  return {
    ids: ordered.map((o) => o.id),
    bounds: box,
    input: { strokes, width: Math.max(1, Math.ceil(x1 - origin[0] + CONVERT_LIMITS.pad)), height: Math.max(1, Math.ceil(y1 - origin[1] + CONVERT_LIMITS.pad)) },
    origin,
  };
}

export type CanvasConvertReason = 'no-selection' | 'not-recognized' | 'empty-text' | 'unreadable';

export const CANVAS_CONVERT_MESSAGES = {
  'no-selection': 'Select some ink first: use the lasso, or click a stroke.',
  'not-recognized': 'This selection has not been recognized yet.',
  'empty-text': 'Nothing could be read from this selection.',
  unreadable: 'Some of the selected ink could not be read, so nothing was converted. Select less, or write it again.',
  available: 'Create a text element from the recognized handwriting. The ink stays unless you choose to replace it.',
  'too-many': `That is more ink than can be converted at once (${CONVERT_LIMITS.maxStrokes} strokes at most). Select less.`,
} as const;

export interface CanvasConvertPlan {
  readonly available: boolean;
  readonly reason: CanvasConvertReason | null;
  readonly message: string;
  /** The text of the paragraph, empty unless available. */
  readonly text: string;
  /** The ink elements the text comes from. */
  readonly inkIds: readonly string[];
  /** Where the text element goes. */
  readonly bounds: Bounds | null;
}

const clean = (text: string): string => text.normalize('NFC').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * What converting `ids` would do given the lines an engine read for exactly this selection (`undefined` before any recognition). Never writes. When lines name stroke IDs, every selected stroke
 * must be covered by some line; an engine that names none (it cannot say) is trusted for the lines it returned.
 */
export function planCanvasConvert(store: CanvasStore, ids: Iterable<string>, lines: readonly CanvasRecognizedLine[] | undefined): CanvasConvertPlan {
  const picked = canvasInkSelection(store, ids);
  const none = (reason: CanvasConvertReason, message: string, inkIds: readonly string[] = [], bounds: Bounds | null = null): CanvasConvertPlan => ({ available: false, reason, message, text: '', inkIds, bounds });
  if (!picked) return none('no-selection', CANVAS_CONVERT_MESSAGES['no-selection']);
  if (lines === undefined) return none('not-recognized', CANVAS_CONVERT_MESSAGES['not-recognized'], picked.ids, picked.bounds);
  const cleaned = lines.map((l) => ({ text: clean(l.text), ids: l.strokeIds ?? [] })).filter((l) => l.text.length > 0);
  if (cleaned.length === 0) return none('empty-text', CANVAS_CONVERT_MESSAGES['empty-text'], picked.ids, picked.bounds);
  const named = cleaned.some((l) => l.ids.length > 0);
  if (named) {
    const covered = new Set(cleaned.flatMap((l) => l.ids));
    if (picked.ids.some((id) => !covered.has(id))) return none('unreadable', CANVAS_CONVERT_MESSAGES.unreadable, picked.ids, picked.bounds);
  }
  return { available: true, reason: null, message: CANVAS_CONVERT_MESSAGES.available, text: cleaned.map((l) => l.text).join(' '), inkIds: picked.ids, bounds: picked.bounds };
}

/** The size of the text element for a text and a width: a first guess (the editor fits the height to its content when the element is edited). */
export function estimateTextBox(text: string, selectionWidth: number): { w: number; h: number } {
  const w = Math.round(Math.min(CONVERT_LIMITS.maxTextWidth, Math.max(CONVERT_LIMITS.minTextWidth, selectionWidth)));
  const perLine = Math.max(1, Math.floor(w / CONVERT_LIMITS.charWidth));
  const lines = Math.max(1, Math.ceil(text.length / perLine));
  return { w, h: lines * CONVERT_LIMITS.lineHeight + 8 };
}

export type CanvasConvertResult =
  | { ok: true; textId: string; text: string; replaced: number }
  | { ok: false; reason: CanvasConvertReason | 'refused'; message: string };

export interface CanvasConvertOptions {
  /** The text to write (from a plan; this function writes exactly `plan.text`). */
  plan: CanvasConvertPlan;
  /** Delete the ink in the same undo step. Default false: the ink stays. */
  replace?: boolean;
  newId: () => string;
}

/**
 * Create the text element (a `text` element whose `Y.XmlFragment` holds one paragraph) at the selection's top-left, in the frame that holds its centre, in ONE undo step of `history`; with `replace`
 * the ink is deleted in the same step. A store refusal (a full canvas) writes nothing and says so. The new element is placed above the current top, so it is not hidden by the ink it came from.
 */
export function convertCanvasInkToText(store: CanvasStore, history: CanvasHistory, options: CanvasConvertOptions): CanvasConvertResult {
  const { plan } = options;
  if (!plan.available || plan.bounds === null) return { ok: false, reason: plan.reason ?? 'no-selection', message: plan.message };
  const b = plan.bounds;
  const box = estimateTextBox(plan.text, b.x1 - b.x0);
  const ink = plan.inkIds.filter((id) => store.get(id)?.kind === 'ink');
  if (ink.length === 0) return { ok: false, reason: 'no-selection', message: CANVAS_CONVERT_MESSAGES['no-selection'] };
  const parent = frameAtPoint(store, [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
  const init: ElementInit = { id: options.newId(), kind: 'text', transform: [1, 0, 0, 1, b.x0, b.y0], w: box.w, h: box.h, style: { stroke: 'fg' }, text: plan.text, ...(parent ? { parent } : {}) };
  try {
    history.group(() => {
      store.add(init);
      if (options.replace === true) store.remove(ink);
    });
  } catch (e) {
    return { ok: false, reason: 'refused', message: canvasErrorMessage(e).text };
  }
  return { ok: true, textId: init.id, text: plan.text, replaced: options.replace === true ? ink.length : 0 };
}

/** The handwriting engine an orchestrated conversion asks (structurally `InkRecognizer` of `@dude-devtools/savesphere`). */
export interface CanvasRecognizer {
  readonly id: string;
  readonly version: string;
  readonly language: string;
  readonly source: 'device' | 'hub';
  /** Only `ready` lets the engine run (the consent rules of the note editor): a recogniser that needs consent or is still downloading is never started from here. */
  available(): Promise<'ready' | 'needs-consent' | 'downloading' | 'unavailable'>;
  recognize: RecognizeFn;
}

export type CanvasConvertFlowResult = CanvasConvertResult | { ok: false; reason: 'no-engine' | 'engine-unavailable' | 'engine-failed' | 'aborted'; message: string };

export type CanvasRecognizerAvailability = Awaited<ReturnType<CanvasRecognizer['available']>>;

export interface CanvasConvertFlowOptions {
  /** The selected element IDs (non-ink is ignored). */
  ids: readonly string[];
  /** The engine. `null` where this device has none (the Hub reads canvas ink with Milestone 994). */
  recognizer: CanvasRecognizer | null;
  replace?: boolean;
  newId: () => string;
  signal?: AbortSignal;
  now?: () => number;
}

export const CANVAS_FLOW_MESSAGES = {
  'no-engine': 'This device has no handwriting recognizer, so ink on a canvas cannot be converted here yet.',
  'engine-unavailable': 'The handwriting recognizer is not ready on this device.',
  'engine-consent': 'The handwriting recognizer needs your permission before it can read anything. Nothing was sent.',
  'engine-downloading': 'The handwriting recognizer is still downloading. Try again in a moment.',
  'engine-failed': 'The handwriting could not be read. Nothing was changed.',
  aborted: 'Converting was cancelled. Nothing was changed.',
} as const;

/**
 * The whole "Convert to text" action for a selection, run ONLY because the user asked for it (the caller is the click handler; nothing here starts on a timer or a selection). It finds the record of this exact ink
 * for this engine and reuses it; otherwise it asks the engine once, keeps the bounded answer as a record, and creates the text element in one undo step. A failure leaves the canvas untouched.
 */
export async function convertSelectedInk(store: CanvasStore, history: CanvasHistory, options: CanvasConvertFlowOptions): Promise<CanvasConvertFlowResult> {
  const picked = canvasInkSelection(store, options.ids);
  if (!picked) return { ok: false, reason: 'no-selection', message: CANVAS_CONVERT_MESSAGES['no-selection'] };
  if (picked.ids.length >= CONVERT_LIMITS.maxStrokes && options.ids.length > CONVERT_LIMITS.maxStrokes) return { ok: false, reason: 'unreadable', message: CANVAS_CONVERT_MESSAGES['too-many'] };
  const key = recognitionKeyOf(picked.ids.map((id) => store.get(id)!));
  const known = readRecognition(store.doc, key);
  const engine = options.recognizer;
  let lines: readonly CanvasRecognizedLine[] | undefined = known && engine && known.engine === engine.id && known.version === engine.version ? known.lines : undefined;
  if (lines === undefined) {
    if (engine === null) return { ok: false, reason: 'no-engine', message: CANVAS_FLOW_MESSAGES['no-engine'] };
    const ready: CanvasRecognizerAvailability = await engine.available().catch(() => 'unavailable' as const);
    if (ready !== 'ready') return { ok: false, reason: 'engine-unavailable', message: ready === 'needs-consent' ? CANVAS_FLOW_MESSAGES['engine-consent'] : ready === 'downloading' ? CANVAS_FLOW_MESSAGES['engine-downloading'] : CANVAS_FLOW_MESSAGES['engine-unavailable'] };
    const signal = options.signal ?? new AbortController().signal;
    let reply: CanvasRecognitionResult;
    try {
      reply = await engine.recognize(picked.input, signal);
    } catch {
      return signal.aborted ? { ok: false, reason: 'aborted', message: CANVAS_FLOW_MESSAGES.aborted } : { ok: false, reason: 'engine-failed', message: CANVAS_FLOW_MESSAGES['engine-failed'] };
    }
    if (signal.aborted) return { ok: false, reason: 'aborted', message: CANVAS_FLOW_MESSAGES.aborted };
    const bounded = boundRecognitionLines(reply.lines, new Set(picked.ids));
    lines = bounded;
    // the ink may have been edited while the engine worked: keep the answer only for the ink it was read from
    const still = canvasInkSelection(store, picked.ids);
    if (!still || recognitionKeyOf(still.ids.map((id) => store.get(id)!)) !== key) return { ok: false, reason: 'unreadable', message: 'The ink changed while it was being read. Nothing was converted; try again.' };
    if (bounded.length > 0) {
      const record: CanvasRecognitionRecord = { engine: engine.id, version: engine.version, language: engine.language, source: engine.source, lines: bounded, at: (options.now ?? Date.now)() };
      writeRecognition(store.doc, key, record);
    }
  }
  const plan = planCanvasConvert(store, picked.ids, lines);
  return convertCanvasInkToText(store, history, { plan, newId: options.newId, ...(options.replace === true ? { replace: true } : {}) });
}
