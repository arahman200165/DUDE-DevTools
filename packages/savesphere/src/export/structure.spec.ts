import { describe, expect, it } from 'vitest';
import { EXPORT_FORMAT_VERSION, EXPORT_STATE_FORMAT_ID, EXPORT_STRUCTURE_FORMAT_ID } from './format.js';
import { validateExportNoteState, validateExportStructure } from './structure.js';
import { EXPORT_RECORD_SECTION_NAMES } from './records.js';

const ITEM = '0192a5c2-7a3b-7c3d-8e3f-123456789abc';
const ITEM2 = '0192a5c2-7a3b-7c3d-8e3f-123456789abd';
const T = '2026-12-06T00:00:00.000Z';
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, type: 'note', title: 'T', createdAt: T, updatedAt: T, pinned: false, archived: false, trashedAt: null, needsReview: false, deletedEdit: false, conflictOf: null,
  tags: ['a'], collectionIds: ['c1'], markdownPath: 'items/T.md', statePath: `states/${id}.json`, ...over,
});
const records = (over: Record<string, unknown> = {}) => ({ ...Object.fromEntries(EXPORT_RECORD_SECTION_NAMES.map((name) => [name, []])), ...over });
const structure = (over: Record<string, unknown> = {}) => ({
  format: EXPORT_STRUCTURE_FORMAT_ID, version: EXPORT_FORMAT_VERSION, exportId: 'e1',
  items: [item(ITEM), item(ITEM2, { markdownPath: 'items/T (2).md', conflictOf: ITEM, trashedAt: T, needsReview: true })],
  collections: [{ id: 'c1', name: 'Book', parentId: null, sort: 0, trashedAt: null, createdAt: T, updatedAt: T }],
  tags: [{ id: 't1', name: 'a' }],
  links: [{ id: 'l1', kind: 'related', source: 'manual', fromItemId: ITEM, fromBlockId: 'blk_1', toItemId: ITEM2, toBlockId: null, targetText: null, label: null, createdAt: T }],
  attachments: [{ id: 'a1', itemId: ITEM, name: 'x.png', mediaType: 'image/png', size: 3, role: 'attachment', sha256: 'a'.repeat(64), trashedAt: null, createdAt: T, path: 'originals/x.png' }],
  records: records(),
  blobs: [],
  ...over,
});

describe('export structure validation', () => {
  it('accepts a coherent structure', () => {
    expect(validateExportStructure(structure(), 'e1')).toEqual([]);
  });

  it('refuses another export, a bad enum, unsafe paths, duplicate ids and dangling references', () => {
    expect(validateExportStructure(structure(), 'other')[0]?.path).toBe('exportId');
    expect(validateExportStructure(structure({ items: [item(ITEM, { type: 'credential' })] }), 'e1')).not.toEqual([]);
    expect(validateExportStructure(structure({ items: [item(ITEM, { markdownPath: '../x.md' })] }), 'e1')).not.toEqual([]);
    expect(validateExportStructure(structure({ items: [item(ITEM), item(ITEM)] }), 'e1').map((p) => p.message)).toContain('Duplicate item id.');
    expect(validateExportStructure(structure({ items: [item(ITEM, { collectionIds: ['nope'] })] }), 'e1').map((p) => p.message)).toContain('Unknown collection.');
    expect(validateExportStructure(structure({ items: [item(ITEM, { conflictOf: ITEM2 })] }), 'e1').map((p) => p.message)).toContain('Unknown original.');
    expect(validateExportStructure(structure({ attachments: [{ ...structure().attachments[0]!, itemId: 'ghost' }] }), 'e1').map((p) => p.message)).toContain('Attachment of an unknown item.');
    expect(validateExportStructure(structure({ attachments: [{ ...structure().attachments[0]!, path: 'items/x.md' }] }), 'e1')).not.toEqual([]);
    expect(validateExportStructure(structure({ links: [{ ...structure().links[0]!, toItemId: 'ghost' }] }), 'e1').map((p) => p.message)).toContain('Link to an unknown item.');
    expect(validateExportStructure({}, 'e1')).toEqual([{ path: '$', message: 'Not a structure document.' }]);
  });

  it('a note needs a state part; a file may go without one', () => {
    expect(validateExportStructure(structure({ items: [item(ITEM, { statePath: null })] }), 'e1').map((p) => p.message)).toContain('A note or a canvas needs its state part.');
    expect(validateExportStructure(structure({ items: [item(ITEM, { type: 'file', statePath: null }), item(ITEM2)] }), 'e1')).toEqual([]);
  });

  it('a canvas needs a state part too (Milestone 990)', () => {
    expect(validateExportStructure(structure({ items: [item(ITEM, { type: 'canvas' }), item(ITEM2)] }), 'e1')).toEqual([]);
    expect(validateExportStructure(structure({ items: [item(ITEM, { type: 'canvas', statePath: null })] }), 'e1').map((p) => p.message)).toContain('A note or a canvas needs its state part.');
  });

  it('takes every base kind, and record rows with exactly their columns about items it holds (Milestone 1086)', () => {
    expect(validateExportStructure(structure({ items: [item(ITEM, { type: 'task' }), item(ITEM2, { type: 'bookmark', statePath: null })] }), 'e1')).toEqual([]);
    const flag = { item_id: ITEM, never_cloud: 1, updated_at: T };
    expect(validateExportStructure(structure({ records: records({ recognitionFlags: [flag] }) }), 'e1')).toEqual([]);
    const messages = (over: Record<string, unknown>) => validateExportStructure(structure({ records: records(over) }), 'e1').map((p) => p.message);
    expect(messages({ recognitionFlags: [{ ...flag, item_id: 'ghost' }] })).toContain('Row of an unknown item.');
    expect(messages({ recognitionFlags: [{ ...flag, extra: 1 }] })).toContain('Malformed row.');
    expect(messages({ recognitionFlags: [{ ...flag, never_cloud: true }] })).toContain('Malformed row.');
    expect(messages({ vaultItems: [] })).toContain('Unknown section.');
  });

  it('validates the note state document', () => {
    const state = { format: EXPORT_STATE_FORMAT_ID, version: EXPORT_FORMAT_VERSION, itemId: ITEM, yjsStateBase64: 'AAEC' };
    expect(validateExportNoteState(state, ITEM)).toBe(true);
    expect(validateExportNoteState(state, ITEM2)).toBe(false);
    expect(validateExportNoteState({ ...state, yjsStateBase64: 'A*B' }, ITEM)).toBe(false);
  });

  it('accepts a canvas state document and no other document kind (Milestone 990)', () => {
    const state = { format: EXPORT_STATE_FORMAT_ID, version: EXPORT_FORMAT_VERSION, itemId: ITEM, yjsStateBase64: 'AAEC' };
    expect(validateExportNoteState({ ...state, docKind: 'canvas' }, ITEM)).toBe(true);
    for (const docKind of ['note-body', 'pdf-annotations', 'Canvas', '', null, 1]) expect(validateExportNoteState({ ...state, docKind }, ITEM), String(docKind)).toBe(false);
  });
});
