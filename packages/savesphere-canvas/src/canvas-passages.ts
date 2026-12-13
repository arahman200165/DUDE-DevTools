/**
 * Search passages of a canvas (32-SS4, Milestone 994, PD-232). Read straight from the `Y.Doc` (no store, no observers, nothing written), so the Hub materializer, the desktop renderer and the
 * Android bundle derive the SAME passages from the same state and a trust boundary never has to believe a writer:
 *
 *  - `paragraph`: the text of a `text` element's fragment, one passage per element, `blockId` the element ID (the paragraphs joined by a newline, formatting dropped; the text is read from the
 *    fragment's runs, so a `<` that the user typed stays in it);
 *  - `ink`: the lines of the canvas's handwriting recognition records (`inktext:canvas`, Milestone 992), one passage per line, `blockId` the ID of the first stroke of the line that still exists. A
 *    record is a cache of what an engine read: when the strokes of a line were deleted the line is dropped (nothing to jump to), a stale record whose strokes still exist still indexes (a move changes the
 *    hash, not the words), and when an older record covers strokes a newer one already covers its line is skipped, so a re-read does not index the same words twice.
 *
 * Bounded (`CANVAS_PASSAGE_LIMITS`): a hostile or damaged document cannot make the index grow. An element ID that is not a plain identifier of 1 to 40 characters is skipped, because the result's jump
 * (`?element=<id>`) is read strictly with the same rule (`isCanvasElementId`).
 */
import * as Y from 'yjs';
import { readRecognitionRecords } from './canvas-ink-recognition.js';
import { ELEMENTS_MAP, ENTRY_KEYS as K } from './constants.js';
import { fragmentRuns } from './text.js';

/** The passage kinds a canvas yields: a paragraph kind for typed text and the closed PD-232 `ink` kind for handwriting. */
export type CanvasPassageKind = 'paragraph' | 'ink';

export interface CanvasPassage {
  /** The element the passage belongs to (the jump target). */
  blockId: string;
  kind: CanvasPassageKind;
  text: string;
}

export const CANVAS_PASSAGE_LIMITS = { maxPassages: 5000, maxPassageChars: 8000, maxTotalChars: 1_000_000 } as const;

const ELEMENT_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** A canvas element identifier as a jump or a passage may carry it: 1 to 40 of `A-Za-z0-9_-`. */
export const isCanvasElementId = (value: unknown): value is string => typeof value === 'string' && ELEMENT_ID.test(value);

/** The text a passage may hold: control characters (but not newlines) and lone surrogates removed, runs of spaces collapsed, bounded. */
function clean(raw: string): string {
  let text = '';
  for (const part of raw.normalize('NFC').split('\n')) {
    const line = part.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').replace(/[ \t]+/g, ' ').trim();
    if (line !== '') text = text === '' ? line : `${text}\n${line}`;
  }
  return text.length > CANVAS_PASSAGE_LIMITS.maxPassageChars ? text.slice(0, CANVAS_PASSAGE_LIMITS.maxPassageChars).trimEnd() : text;
}

/** The passages of a canvas document, text elements first (by element ID), then handwriting (newest record first). Deterministic for one state. */
export function canvasPassages(doc: Y.Doc): CanvasPassage[] {
  const out: CanvasPassage[] = [];
  let total = 0;
  const push = (passage: CanvasPassage): boolean => {
    if (passage.text === '' || out.length >= CANVAS_PASSAGE_LIMITS.maxPassages || total + passage.text.length > CANVAS_PASSAGE_LIMITS.maxTotalChars) return false;
    total += passage.text.length;
    out.push(passage);
    return true;
  };

  const elements = doc.getMap<Y.Map<unknown>>(ELEMENTS_MAP);
  const inkIds = new Set<string>();
  const textIds: string[] = [];
  elements.forEach((entry, id) => {
    if (!(entry instanceof Y.Map) || !isCanvasElementId(id)) return;
    const kind = entry.get(K.kind);
    if (kind === 'ink') inkIds.add(id);
    else if (kind === 'text') textIds.push(id);
  });
  for (const id of textIds.sort()) {
    const fragment = elements.get(id)?.get(K.fragment);
    if (!(fragment instanceof Y.XmlFragment)) continue;
    const text = clean(fragmentRuns(fragment).map((runs) => runs.map((run) => run.t).join('')).join('\n'));
    if (!push({ blockId: id, kind: 'paragraph', text })) break;
  }

  const claimed = new Set<string>();
  for (const record of readRecognitionRecords(doc).sort((a, b) => b.at - a.at)) {
    for (const line of record.lines) {
      const strokes = line.strokeIds.filter((strokeId) => inkIds.has(strokeId));
      const first = strokes[0];
      if (first === undefined || strokes.every((strokeId) => claimed.has(strokeId))) continue;
      const text = clean(line.text);
      if (text === '') continue;
      if (!push({ blockId: first, kind: 'ink', text })) return out;
      for (const strokeId of strokes) claimed.add(strokeId);
    }
  }
  return out;
}
