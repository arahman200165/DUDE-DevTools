import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The 32-SS4 vault-leak COVERAGE MATRIX (Milestone 996, PD-236, PD-237): for every new 32-SS4 surface and every vault-bearing entity, the test that proves the vault does not leak there is
 * registered by name. The proofs themselves are the Milestone 975, 982, 989 and 995 blocks of `vault-leak.suite.spec.ts` (and the narrower client and package specs); this spec does not repeat them, it
 * fails when a surface has no covering test (or a covering test was renamed or skipped), and when a surface or entity is added to the list without a row. The exit pass block of the same suite
 * (Milestone 996) fills the holes this matrix found: the backups, the raw bytes, the log and the audit trail after every new surface ran, and ink on an image overlay.
 *
 * The three entities: `vault-id` is a real vault item's id (it has NO `items` row, so nothing derived may name it); `moved-into-vault` is an ordinary source that moves into the vault after it was
 * derived (a `vault_items` row appears under its id, as at Milestones 975, 982, 989 and 995); `vault-text` is the vault's own text (its markers, titles and fields) or a preview resolver's answer.
 */
const ROOT = path.resolve(__dirname, '../../../../..');
const HUB = 'apps/hub/src/savesphere/vault/vault-leak.suite.spec.ts';
const CARD_VAULT = 'packages/savesphere-canvas/src/engine/card-vault.spec.ts';
const EXPORT_SVG = 'packages/savesphere-canvas/src/export-svg.spec.ts';
const CARD_LINKS = 'packages/savesphere-canvas/src/cards/card-links.spec.ts';

export const SURFACES = [
  'ink-note', 'ink-image-overlay', 'ink-pdf-layer', 'ink-canvas', 'annotations', 'scans-ocr', 'recognition-passages', 'canvas-cards', 'canvas-text-passages', 'canvas-ink-passages',
  'canvas-export-dude', 'canvas-mirror', 'canvas-svg', 'replica-feeds', 'search', 'backups', 'audit-events', 'logs',
] as const;
export const ENTITIES = ['vault-id', 'moved-into-vault', 'vault-text'] as const;
type Surface = (typeof SURFACES)[number];
type Entity = (typeof ENTITIES)[number];
interface Cover { readonly file: string; readonly title: string }
const c = (file: string, title: string): Cover => ({ file, title });
const h = (title: string): Cover => c(HUB, title);

const EXIT_AUDIT = h('no audit row of either database names a title');
const EXIT_LOG = h('the Hub log, after every canvas, annotation, recognition, scan and export call');
const EXIT_SNAPSHOT = h('a plaintext savesphere.db snapshot keeps the new tables and no vault text');
const EXIT_CLASSIFIED = h('every table of the live database is classified, the new ones included');
const IMAGE_OVERLAY = h('ink on an IMAGE overlay');
const MOVED_INK = h('including a note that already holds ink and then moves into the vault');
const PDF_ID = h('the layer, document and export routes refuse every vault id');
const PDF_MOVED = h('a PDF that moves into the vault after it was annotated');
const PDF_AUDIT = h('the audit rows of a layer name ids only, never the comment text');
const OCR_ID = h('a real vault item (no `items` row) is refused by every recognition path');
const OCR_MOVED = h('after each source moves into the vault, every path skips it');
const OCR_AUDIT = h('no recognition audit row names recognized text');
const CARD_NO_ROWS = h('no link row, backlink, derived passage, FTS row or feed row exists for a vault item');
const CARD_ID_ONLY = h('a card to a vault item stores the ID only');
const CARD_MOVED = h('an item that moves INTO the vault after a card exists');
const CARD_EXPORT = h('the default export carries the canvas with its card ids in the Yjs state only');
const CARD_MIRROR_SVG = h('the mirror sidecar and the SVG export never name a vault card');
const REPLICA_ROUTES = h('replica routes of a confirmed device');

/** Every cell of the matrix. A cell is a list of tests, any one of which must exist (the first is the proof, the others its neighbours). */
export const MATRIX: Readonly<Record<Surface, Readonly<Record<Entity, readonly Cover[]>>>> = {
  'ink-note': { 'vault-id': [h('no ink passage, FTS row, record or document exists for a vault item')], 'moved-into-vault': [MOVED_INK], 'vault-text': [h('handwriting recognized in a vault note never reaches an ink passage')] },
  'ink-image-overlay': { 'vault-id': [IMAGE_OVERLAY, h('the image node')], 'moved-into-vault': [IMAGE_OVERLAY], 'vault-text': [IMAGE_OVERLAY] },
  'ink-pdf-layer': { 'vault-id': [PDF_ID], 'moved-into-vault': [PDF_MOVED], 'vault-text': [PDF_AUDIT] },
  'ink-canvas': { 'vault-id': [CARD_ID_ONLY, IMAGE_OVERLAY], 'moved-into-vault': [CARD_MOVED], 'vault-text': [CARD_MIRROR_SVG] },
  annotations: { 'vault-id': [PDF_ID], 'moved-into-vault': [PDF_MOVED], 'vault-text': [PDF_AUDIT] },
  'scans-ocr': { 'vault-id': [OCR_ID], 'moved-into-vault': [OCR_MOVED], 'vault-text': [OCR_AUDIT] },
  'recognition-passages': { 'vault-id': [h('refuses to queue OCR for a vault id')], 'moved-into-vault': [OCR_MOVED, h('the re-run counts no vault item')], 'vault-text': [h('the cloud slot is closed to a vault id by id'), OCR_AUDIT] },
  'canvas-cards': { 'vault-id': [CARD_NO_ROWS, c(CARD_LINKS, 'a vault card is not in the set')], 'moved-into-vault': [CARD_MOVED], 'vault-text': [CARD_ID_ONLY, c(CARD_VAULT, 'a hostile source that answers the secret for every item')] },
  'canvas-text-passages': { 'vault-id': [CARD_NO_ROWS], 'moved-into-vault': [CARD_MOVED], 'vault-text': [h('the canvas audit rows (creation) name the item and counts only, and after all of it no marker')] },
  'canvas-ink-passages': { 'vault-id': [CARD_NO_ROWS], 'moved-into-vault': [CARD_MOVED], 'vault-text': [IMAGE_OVERLAY] },
  'canvas-export-dude': { 'vault-id': [CARD_EXPORT], 'moved-into-vault': [CARD_MOVED, CARD_EXPORT], 'vault-text': [CARD_EXPORT] },
  'canvas-mirror': { 'vault-id': [CARD_MIRROR_SVG], 'moved-into-vault': [CARD_MOVED], 'vault-text': [c(EXPORT_SVG, 'the mirror sidecar records no item ID for a vault card')] },
  'canvas-svg': { 'vault-id': [c(EXPORT_SVG, 'a vault card ALWAYS reads Vault item')], 'moved-into-vault': [c(CARD_VAULT, 'the same card re-made as a vault card')], 'vault-text': [c(CARD_VAULT, 'the SVG export of the same card never asks a resolver')] },
  'replica-feeds': { 'vault-id': [h('the replica routes carry no ink passage or record of a vault item'), REPLICA_ROUTES], 'moved-into-vault': [OCR_MOVED], 'vault-text': [REPLICA_ROUTES] },
  search: { 'vault-id': [h('search never returns a vault `ink` snippet')], 'moved-into-vault': [PDF_MOVED], 'vault-text': [h('item, search, feed, collection, tag, review, trash, link, history, document and attachment routes')] },
  backups: { 'vault-id': [EXIT_SNAPSHOT], 'moved-into-vault': [EXIT_CLASSIFIED], 'vault-text': [EXIT_SNAPSHOT, h('a plaintext savesphere.db snapshot holds the vault only as ciphertext')] },
  'audit-events': { 'vault-id': [EXIT_AUDIT], 'moved-into-vault': [h('the recognition sweep and the `ink.recognize` job skip a vault item')], 'vault-text': [EXIT_AUDIT] },
  logs: { 'vault-id': [EXIT_LOG], 'moved-into-vault': [EXIT_LOG], 'vault-text': [EXIT_LOG, h('the captured structured log names routes, statuses and ids only')] },
};

const read = (file: string): string => readFileSync(path.join(ROOT, file), 'utf8');
/** A registered test: a line that opens an `it(` or `test(` call (not skipped) and holds the title. */
function registered(file: string, title: string): boolean {
  return read(file).split('\n').some((line) => /^\s*(it|test)(\.each\([^)]*\))?\(/.test(line) && line.includes(title) && !/\.(skip|todo)\(/.test(line));
}
/** The vitest runners that pick the file up (the three roots the covering tests live under). */
const RUNNER = /^(apps\/hub\/.*|packages\/.*)\.spec\.ts$/;

describe('every 32-SS4 surface has a covering vault-leak test for every vault-bearing entity', () => {
  it('has a row for every surface and every entity, and no row or entity nobody listed', () => {
    expect(Object.keys(MATRIX).sort()).toEqual([...SURFACES].sort());
    for (const surface of SURFACES) expect(Object.keys(MATRIX[surface]).sort(), surface).toEqual([...ENTITIES].sort());
    expect(SURFACES.length * ENTITIES.length).toBe(54);
  });

  it.each(SURFACES.flatMap((surface) => ENTITIES.map((entity) => [surface, entity] as const)))('%s x %s: a registered, unskipped test covers it', (surface, entity) => {
    const covers = MATRIX[surface][entity];
    expect(covers.length).toBeGreaterThan(0);
    for (const cover of covers) {
      expect(existsSync(path.join(ROOT, cover.file)), `${cover.file} exists`).toBe(true);
      expect(RUNNER.test(cover.file), `${cover.file} is picked up by the hub or packages runner`).toBe(true);
      expect(registered(cover.file, cover.title), `${cover.file} has a test "${cover.title}"`).toBe(true);
    }
  });

  it('the Hub suite still holds one block per track of 32-SS4 and the exit pass (a deleted block would leave its rows pointing at nothing, but also a missing describe)', () => {
    const text = read(HUB);
    for (const block of ['handwriting and the vault', 'PDF annotations and the vault', 'the recognition framework', 'every recognition path and the vault', 'canvas cards and the vault', 'the 32-SS4 exit pass']) {
      expect(text, block).toMatch(new RegExp(`describe\\('[^']*${block}`));
    }
  });

  it('every test the matrix names is a positive-control-backed one: the blocks it points at each carry a positive control', () => {
    const text = read(HUB);
    for (const control of ['positive controls: each path writes an `ocr` passage', 'positive control: an ordinary PDF', 'positive controls: an ordinary note with ink', 'positive controls: an ordinary card makes a link', 'positive controls: the blocks above left every 32-SS4 table populated']) {
      expect(text, control).toContain(control);
    }
  });
});
