import { zipSync } from 'fflate';
import { buildFixturePdf } from '../../../processing/pdf-fixtures.js';
import { samsungVectorPdf } from '../../../recognition/samsung/samsung-vector-fixtures.js';
import type { SamsungVariant } from '../../../recognition/samsung/samsung-vector-fixtures.js';

/**
 * Synthetic Samsung Notes exports (32-SS3, Milestone 917). Spec support only: production code never imports this file. The PDFs are hand-written minimal files (`processing/pdf-fixtures.ts`): one with a
 * text layer, one that is only ink (an image, no text) and one that mixes both; every word in them is invented.
 */
export const textNotePdf = (edited = false): Buffer => buildFixturePdf({
  pages: [{ text: ['Weekly planning', edited ? 'Order two new whiteboards' : 'Book the lighthouse tour'] }, { text: ['Action items', 'Email the harbour office'] }],
  title: 'Planning (metadata title)', creationDate: 'D:20240105101500Z', modDate: 'D:20240106121500Z',
});
/** The RASTER ink case: every page is one image and there is no vector ink (a scan or a bitmap export; recovery finds no strokes and the page is read as an image). */
export const inkNotePdf = (): Buffer => buildFixturePdf({ pages: [{ image: true }, { image: true }, { image: true }] });
/** The VECTOR ink case (Milestone 987): three pages of invented handwriting drawn as vector paths with no text layer, in one of the three shapes recovery is built for (`recognition/samsung/samsung-vector-fixtures.ts`). */
export const vectorInkNotePdf = (variant: SamsungVariant = 'filled', pages = 3): Buffer => samsungVectorPdf({ variant, pages }).pdf;
export const mixedNotePdf = (): Buffer => buildFixturePdf({ pages: [{ text: ['Sketch with captions', 'The pelican drawing'] }, { image: true }] });

/** A ZIP of three notes (one in a folder) and a stray text file, which the importer skips. */
export function samsungNotesZip(edited = false): Uint8Array {
  return zipSync({
    'Meeting notes.pdf': textNotePdf(edited),
    'Sketch pad.pdf': inkNotePdf(),
    'Ideas/Mixed.pdf': mixedNotePdf(),
    'readme.txt': new TextEncoder().encode('not a pdf'),
  }, { level: 6 });
}
