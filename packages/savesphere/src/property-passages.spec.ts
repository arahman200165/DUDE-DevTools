import { describe, expect, it } from 'vitest';
import { PROPERTY_PASSAGE_MAX_LENGTH } from './limits.js';
import { propertyPassageText, propertyPassages } from './property-passages.js';
import type { PassagePropertyDef } from './property-passages.js';
import { toFormulaPropertyDef, toFormulaTypeDefs, rollupFnOf } from './formula-bridge.js';
import type { BridgeDefinition } from './formula-bridge.js';

const ID = '01890000-0000-7000-8000-00000000000a';
const defs: PassagePropertyDef[] = [
  { id: 'status', name: 'Status', kind: 'select', config: { options: [{ id: 'done', name: 'Done', color: null }] }, position: 0 },
  { id: 'tags', name: 'Tags', kind: 'multi-select', config: { options: [{ id: 'a', name: 'alpha', color: null }, { id: 'b', name: 'beta', color: null }] }, position: 1 },
  { id: 'due', name: 'Due', kind: 'date', config: {}, position: 2 },
  { id: 'pts', name: 'Points', kind: 'number', config: {}, position: 3 },
  { id: 'flag', name: 'Urgent', kind: 'checkbox', config: {}, position: 4 },
  { id: 'rel', name: 'Project', kind: 'relation', config: { targetTypeId: null }, position: 5 },
  { id: 'calc', name: 'Calc', kind: 'formula', config: { source: '1' }, position: 6 },
  { id: 'url', name: 'Link', kind: 'url', config: {}, position: 7 },
  { id: 'txt', name: 'Notes', kind: 'text', config: {}, position: 8 },
];

describe('propertyPassages (PD-244 search)', () => {
  it('builds "Name: value" lines in definition order and skips relation, computed and unchecked values', () => {
    const values = { txt: 'free text', status: 'done', tags: ['b', 'a'], due: '2026-12-13', pts: 8, flag: true, rel: [ID], calc: 'x', url: 'https://example.com' };
    expect(propertyPassages(defs, values).map((p) => p.text)).toEqual([
      'Status: Done', 'Tags: beta, alpha', 'Due: 2026-12-13', 'Points: 8', 'Urgent: yes', 'Link: https://example.com', 'Notes: free text',
    ]);
    expect(propertyPassages(defs, { ...values, flag: false }).map((p) => p.propertyId)).not.toContain('flag');
    expect(propertyPassages(defs, values)[0]).toEqual({ propertyId: 'status', name: 'Status', text: 'Status: Done' });
  });

  it('skips unknown options, empty values, deleted definitions and missing keys; accepts a Map', () => {
    expect(propertyPassages(defs, { status: 'gone', tags: ['zzz'], txt: '' })).toEqual([]);
    expect(propertyPassages([{ ...defs[8]!, deletedAt: '2026-12-13T00:00:00.000Z' }], { txt: 'x' })).toEqual([]);
    expect(propertyPassages(defs, new Map([['pts', 0]])).map((p) => p.text)).toEqual(['Points: 0']);
    expect(propertyPassages(defs, {})).toEqual([]);
  });

  it('reads values through own keys only and cuts a long value', () => {
    const inherited = Object.create({ txt: 'inherited' }) as Record<string, never>;
    expect(propertyPassages(defs, inherited)).toEqual([]);
    const long = propertyPassages(defs, { txt: 'x'.repeat(5000) })[0]!;
    expect(long.text).toHaveLength(PROPERTY_PASSAGE_MAX_LENGTH);
    expect(long.text.startsWith('Notes: xxx')).toBe(true);
  });

  it('orders by position then by the order given', () => {
    const shuffled = [defs[8]!, defs[0]!];
    expect(propertyPassages(shuffled, { txt: 'b', status: 'done' }).map((p) => p.propertyId)).toEqual(['status', 'txt']);
    expect(propertyPassageText(defs[5]!, [ID])).toBeNull();
    expect(propertyPassageText({ ...defs[0]!, kind: 'bogus' as never }, 'done')).toBeNull();
  });
});

describe('formula bridge (the input of @dude-devtools/savesphere-formula)', () => {
  const def = (over: Partial<BridgeDefinition> & Pick<BridgeDefinition, 'id' | 'kind'>): BridgeDefinition => ({ typeId: 't1', name: over.id, config: {}, ...over });

  it('maps every kind to the engine shape and the aggregate spelling', () => {
    expect(toFormulaPropertyDef(def({ id: 'a', kind: 'number' }))).toEqual({ id: 'a', name: 'a', kind: 'number' });
    expect(toFormulaPropertyDef(def({ id: 'r', kind: 'relation', config: { targetTypeId: 'builtin:task' } }))).toEqual({ id: 'r', name: 'r', kind: 'relation', targetType: 'builtin:task' });
    expect(toFormulaPropertyDef(def({ id: 'r', kind: 'relation', config: { targetTypeId: null } }))).toEqual({ id: 'r', name: 'r', kind: 'relation' });
    expect(toFormulaPropertyDef(def({ id: 'f', kind: 'formula', config: { source: 'prop("a") + 1' } }))).toEqual({ id: 'f', name: 'f', kind: 'formula', expr: 'prop("a") + 1' });
    expect(toFormulaPropertyDef(def({ id: 'u', kind: 'rollup', config: { relationPropertyId: 'r', targetPropertyId: 'p', aggregate: 'percent-checked' } }))).toEqual({
      id: 'u', name: 'u', kind: 'rollup', relation: 'r', target: 'p', fn: 'percent_checked',
    });
    expect(toFormulaPropertyDef(def({ id: 'u', kind: 'rollup', config: { relationPropertyId: 'r', targetPropertyId: null, aggregate: 'count' } }))).toMatchObject({ target: '', fn: 'count' });
    expect(rollupFnOf('earliest')).toBe('earliest');
  });

  it('groups live definitions by type in position order and leaves out deleted rows and conflict copies', () => {
    const types = toFormulaTypeDefs([
      def({ id: 'b', kind: 'text', position: 2 }), def({ id: 'a', kind: 'text', position: 1 }), def({ id: 'gone', kind: 'text', deletedAt: '2026-12-13T00:00:00.000Z' }),
      def({ id: 'copy', kind: 'text', conflictOf: 'a' }), def({ id: 'z', kind: 'number', typeId: 't2' }),
    ]);
    expect(types.map((t) => [t.id, t.props.map((p) => p.id)])).toEqual([['t1', ['a', 'b']], ['t2', ['z']]]);
  });
});
