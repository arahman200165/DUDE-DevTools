import { describe, expect, it } from 'vitest';
import { createRequestOf, newItemChoices, planNewItem } from './new-item-model';
import { typeEntry } from './testing/structure-fixtures';

const types = [
  typeEntry('builtin:file', { name: 'File', baseKind: 'file', builtin: true, position: 1 }),
  typeEntry('builtin:note', { name: 'Note', builtin: true, position: 0 }),
  typeEntry('builtin:task', { name: 'Task', baseKind: 'task', builtin: true, position: 4, icon: 'task' }),
  typeEntry('builtin:canvas', { name: 'Canvas', baseKind: 'canvas', builtin: true, position: 3 }),
  typeEntry('proj', { name: 'Project', position: 9, bodyTemplate: '# Goal', defaultNotebookId: 'nb1' }),
  typeEntry('old', { name: 'Old', position: 10, deletedAt: '2026-12-01T00:00:00.000Z' }),
];

describe('the type picker of New', () => {
  it('lists notes, the five built-in kinds and owner types, in order, and leaves out file, bookmark, canvas and deleted types', () => {
    expect(newItemChoices(types).map((choice) => choice.typeId)).toEqual(['builtin:note', 'builtin:task', 'proj']);
  });

  it('a built-in type is its own base kind and needs no type row', () => {
    expect(planNewItem(types[2]!, new Set())).toEqual({ createType: 'task', assignTypeId: null, template: null, notebookId: null });
    expect(planNewItem(types[1]!, new Set())).toMatchObject({ createType: 'note', assignTypeId: null });
  });

  it('an owner type is a note put in the type row, with its template and its notebook when the notebook still exists', () => {
    const plan = planNewItem(types[4]!, new Set(['nb1']));
    expect(plan).toEqual({ createType: 'note', assignTypeId: 'proj', template: '# Goal', notebookId: 'nb1' });
    expect(createRequestOf(plan)).toEqual({ type: 'note', collectionIds: ['nb1'] });
    expect(planNewItem(types[4]!, new Set(['other'])).notebookId).toBeNull();
    expect(createRequestOf(planNewItem(types[4]!, new Set()))).toEqual({ type: 'note' });
  });

  it('a template of only whitespace is no template', () => {
    expect(planNewItem(typeEntry('t', { bodyTemplate: '  \n ' }), new Set()).template).toBeNull();
  });
});
