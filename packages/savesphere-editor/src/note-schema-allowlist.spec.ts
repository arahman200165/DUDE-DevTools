import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { NOTE_LEAF_NODES, NOTE_MARK_ATTRIBUTES, NOTE_NODE_ATTRIBUTES } from '@dude-devtools/savesphere-doc';
import { createSaveSphereExtensions } from './extensions.js';

/** The Hub checks a guest's update against `NOTE_NODE_ATTRIBUTES` (32-SS6, Milestone 1068): it must name exactly what this editor writes. */
describe('the portable note allowlist mirrors the editor schema', () => {
  const schema = getSchema(createSaveSphereExtensions());
  const attributes = (specs: Array<[string, { spec: { attrs?: object | null } }]>): Record<string, string[]> =>
    Object.fromEntries(specs.map(([name, type]) => [name, Object.keys(type.spec.attrs ?? {}).sort()]));
  const sorted = (lists: Readonly<Record<string, readonly string[]>>): Record<string, string[]> => Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, [...list].sort()]));

  it('names every node and its attributes', () => {
    expect(sorted(NOTE_NODE_ATTRIBUTES)).toEqual(attributes(Object.entries(schema.nodes).filter(([name]) => name !== 'doc' && name !== 'text')));
  });
  it('names every mark and its attributes', () => {
    expect(sorted(NOTE_MARK_ATTRIBUTES)).toEqual(attributes(Object.entries(schema.marks)));
  });
  it('names the leaf nodes', () => {
    expect([...NOTE_LEAF_NODES].sort()).toEqual(Object.entries(schema.nodes).filter(([name, type]) => type.isLeaf && name !== 'text').map(([name]) => name).sort());
  });
});
