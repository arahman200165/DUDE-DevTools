import { describe, expect, it } from 'vitest';
import { checkFormulaText, checkRollupChoice, displayOfStored, referencableNames, type FormulaContext } from './formula-diagnostics';
import { propertyDef } from './testing/structure-fixtures';

const defs = [
  propertyDef('est', 'proj', { name: 'Estimate', kind: 'number', position: 0 }),
  propertyDef('due', 'proj', { name: 'Due', kind: 'date', position: 1 }),
  propertyDef('tasks', 'proj', { name: 'Tasks', kind: 'relation', config: { targetTypeId: 'task' }, position: 2 }),
  propertyDef('pts', 'task', { name: 'Points', kind: 'number' }),
];
const context: FormulaContext = { typeId: 'proj', selfId: null, defs };

describe('formula diagnostics', () => {
  it('maps names to stored ids and reports the result type', () => {
    const check = checkFormulaText('prop("Estimate") * 2', context);
    expect(check).toMatchObject({ ok: true, stored: 'prop("est") * 2', resultType: 'number', dependencies: ['est'] });
  });

  it('shows the stored form back as names', () => {
    expect(displayOfStored('prop("est") * 2', context)).toBe('prop("Estimate") * 2');
    expect(displayOfStored('prop("unknown-id")', context)).toBe('prop("unknown-id")');
  });

  it('an unknown name is an error at the literal, in the text as typed', () => {
    const check = checkFormulaText('1 + prop("Nope")', context);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.diagnostic.code).toBe('unknown-prop');
      expect(check.diagnostic.position).toBe(9);
      expect(check.diagnostic.where).toBe('Position 10');
    }
  });

  it('a type error is mapped back onto the typed text', () => {
    const check = checkFormulaText('prop("Estimate") + "x"', context);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.diagnostic.message.length).toBeGreaterThan(0);
      expect(check.diagnostic.position).not.toBeNull();
      expect(check.diagnostic.position!).toBeLessThanOrEqual('prop("Estimate") + "x"'.length);
    }
  });

  it('refuses an empty formula and a formula over the length limit', () => {
    expect(checkFormulaText('  ', context)).toMatchObject({ ok: false, diagnostic: { message: 'A formula cannot be empty.', position: null } });
    expect(checkFormulaText(`1${' + 1'.repeat(300)}`, context)).toMatchObject({ ok: false });
  });

  it('a formula cannot read itself (a cycle)', () => {
    const self = propertyDef('f', 'proj', { name: 'F', kind: 'formula', config: { source: '1' } });
    const check = checkFormulaText('prop("F")', { typeId: 'proj', selfId: 'f', defs: [...defs, self] });
    expect(check.ok).toBe(false);
  });

  it('lists the names a formula may read, without the property being edited', () => {
    const self = propertyDef('f', 'proj', { name: 'F', kind: 'formula', config: { source: '1' } });
    expect(referencableNames({ typeId: 'proj', selfId: 'f', defs: [...defs, self] })).toEqual(['Estimate', 'Due', 'Tasks']);
  });

  it('checks a rollup through a relation', () => {
    const ok = checkRollupChoice({ relationPropertyId: 'tasks', targetPropertyId: 'pts', aggregate: 'sum' }, context);
    expect(ok).toMatchObject({ ok: true, resultType: 'number' });
    expect(checkRollupChoice({ relationPropertyId: '', targetPropertyId: null, aggregate: 'sum' }, context)).toMatchObject({ ok: false });
    expect(checkRollupChoice({ relationPropertyId: 'tasks', targetPropertyId: null, aggregate: 'count' }, context)).toMatchObject({ ok: false });
    expect(checkRollupChoice({ relationPropertyId: 'tasks', targetPropertyId: 'missing', aggregate: 'sum' }, context)).toMatchObject({ ok: false });
  });
});
