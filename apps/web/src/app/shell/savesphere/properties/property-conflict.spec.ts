import { describe, expect, it } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { propertyDef } from '../types/testing/structure-fixtures';
import { CONFLICT_TEXT, describeFailure, describeWrite } from './property-conflict';

const multi = propertyDef('m', 'x', { kind: 'multi-select', config: { options: [{ id: 'a', name: 'Alpha', color: null }, { id: 'b', name: 'Beta', color: null }, { id: 'c', name: 'Gamma', color: null }] } });
const text = propertyDef('t', 'x', { kind: 'text' });
const num = propertyDef('n', 'x', { kind: 'number' });
const lookup = () => undefined;

describe('describeWrite', () => {
  it('a plain write is "Saved." with nothing to review', () => {
    const outcome = describeWrite(num, { attempted: 5, base: null }, { status: 'applied', value: 5, conflict: null }, lookup);
    expect(outcome).toMatchObject({ tone: 'saved', message: 'Saved.', nowShows: '5', notKept: null, restoreValue: null });
  });

  it('unchanged and cleared say so', () => {
    expect(describeWrite(num, { attempted: 5, base: 5 }, { status: 'unchanged', value: 5, conflict: null }, lookup).tone).toBe('unchanged');
    expect(describeWrite(num, { attempted: null, base: 5 }, { status: 'cleared', value: null, conflict: null }, lookup)).toMatchObject({ tone: 'cleared', nowShows: 'empty' });
  });

  it('an add-wins set merge names what each side added and keeps every addition', () => {
    // The editor saw [a], added b; somewhere else c was added; the Hub holds [a, b, c].
    const outcome = describeWrite(multi, { attempted: ['a', 'b'], base: ['a'] }, { status: 'merged', value: ['a', 'b', 'c'], conflict: null }, lookup);
    expect(outcome.tone).toBe('merged');
    expect(outcome.yourAdditions).toEqual(['Beta']);
    expect(outcome.elsewhereAdditions).toEqual(['Gamma']);
    expect(outcome.nowShows).toBe('Alpha, Beta, Gamma');
    expect(outcome.restoreValue).toBeNull();
  });

  it('a text merge is said to be the merged text', () => {
    const outcome = describeWrite(text, { attempted: 'mine', base: 'x' }, { status: 'merged', value: 'mine and theirs', conflict: null }, lookup);
    expect(outcome).toMatchObject({ tone: 'merged', nowShows: 'mine and theirs' });
    expect(outcome.message).toContain('merged both edits');
  });

  it('a lossy merge names the value that did not make it and offers it back (nothing is dropped silently)', () => {
    const outcome = describeWrite(num, { attempted: 5, base: 1 }, { status: 'merged', value: 7, conflict: { reason: 'concurrent-edit', lost: 5 } }, lookup);
    expect(outcome).toMatchObject({ tone: 'conflict', message: CONFLICT_TEXT['concurrent-edit'], nowShows: '7', notKept: '5', restoreValue: 5 });
  });

  it('a limit conflict says the list was cut', () => {
    const outcome = describeWrite(multi, { attempted: ['a'], base: [] }, { status: 'merged', value: ['b'], conflict: { reason: 'limit-exceeded', lost: ['a'] } }, lookup);
    expect(outcome.message).toBe(CONFLICT_TEXT['limit-exceeded']);
    expect(outcome.restoreValue).toEqual(['a']);
  });
});

describe('describeFailure', () => {
  it('says the edit is kept when the Hub cannot be reached', () => {
    expect(describeFailure(new SaveSphereError('unreachable', 'The Hub could not be reached.'))).toBe('Not saved. The Hub could not be reached. Your edit is kept in the field.');
  });

  it('a refusal keeps the fixed sentence, and anything else is generic', () => {
    expect(describeFailure(new SaveSphereError('rejected', 'That value is not valid for the property.', 'invalid-value'))).toBe('Not saved. That value is not valid for the property.');
    expect(describeFailure(new Error('boom <script>'))).not.toContain('boom');
  });
});
