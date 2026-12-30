import { CANVAS_RECOGNITION_MAP, ELEMENTS_MAP, readRecognition } from '@dude-devtools/savesphere-canvas';
import { currentStrokeHash, inkContainers, inkMapName, readRecord, recognitionMapName } from '@dude-devtools/savesphere-doc';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import type * as Y from 'yjs';

/**
 * The recognition scrub (32-SS6, Milestone 1058, PD-274 as amended by spike 1049): a handwriting recognition record is a cache of what an engine read, and it outlives the ink. Before a document is served to a
 * guest, every record that no longer covers ink the document holds is removed. A removed record is only recomputed work.
 */
const RECORD_PREFIX = recognitionMapName('');

/** Whether the ink store of one block (or PDF page) holds any stroke. */
const hasStrokes = (doc: Y.Doc, blockId: string): boolean => doc.share.has(inkMapName(blockId)) && doc.getMap(inkMapName(blockId)).size > 0;

/** Removes stale records in place and returns how many. Call inside a transaction of `doc` (a Hub edit). */
export function scrubRecognition(doc: Y.Doc, kind: DocKind): number {
  let removed = 0;
  if (kind === 'canvas') {
    if (!doc.share.has(CANVAS_RECOGNITION_MAP)) return 0;
    const records = doc.getMap<unknown>(CANVAS_RECOGNITION_MAP);
    const elements = doc.getMap<unknown>(ELEMENTS_MAP);
    for (const key of [...records.keys()]) {
      const record = readRecognition(doc, key);
      // Damaged, or a line read from a stroke that is gone (erasing gives a stroke a new ID), or a line that names no stroke at all.
      if (record !== undefined && record.lines.every((line) => line.strokeIds.length > 0 && line.strokeIds.every((id) => elements.has(id)))) continue;
      records.delete(key);
      removed += 1;
    }
    return removed;
  }
  // In a note a record belongs to a live ink block or image; in an annotation layer it belongs to a page, which cannot be deleted.
  const live = kind === 'note-body' ? new Set(inkContainers(doc).map((c) => c.blockId)) : null;
  for (const name of [...doc.share.keys()]) {
    if (!name.startsWith(RECORD_PREFIX)) continue;
    const blockId = name.slice(RECORD_PREFIX.length);
    const map = doc.getMap<unknown>(name);
    if (map.size === 0) continue;
    const record = readRecord(doc, blockId);
    if (record !== undefined && (live === null || live.has(blockId)) && hasStrokes(doc, blockId) && record.strokeHash === currentStrokeHash(doc, blockId)) continue;
    map.clear();
    removed += 1;
  }
  return removed;
}
