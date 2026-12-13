import { describe, expect, it } from 'vitest';
import { compileSchema, dependenciesOf, evaluateProperty, fromDisplay, nameIndex, referencedIds, parse, renameReferences, toDisplay } from './index.js';
import { MemoryHost } from './__fixtures__/memory-host.js';

const props = [
  { id: 'a1', name: 'Estimate' },
  { id: 'a2', name: 'Say "hi"' },
  { id: 'a3', name: 'back\\slash' },
  { id: 'a4', name: 'Done' },
  { id: 'a5', name: 'Done' }, // a duplicate name is ambiguous
  { id: 'a6', name: 'line\nbreak' },
];
const index = nameIndex(props);

describe('dependenciesOf', () => {
  it('lists the referenced property IDs once each, in order, including inside lambdas, lists and calls', () => {
    expect(dependenciesOf('prop("b") + prop("a") * prop("b")')).toEqual({ ok: true, ids: ['b', 'a'] });
    expect(dependenciesOf('sum(map(prop("tags"), t => length(t) + prop("n")))')).toEqual({ ok: true, ids: ['tags', 'n'] });
    expect(dependenciesOf('[prop("x"), -prop("y")]')).toEqual({ ok: true, ids: ['x', 'y'] });
    expect(dependenciesOf('concat("prop(\\"fake\\")", 1)')).toEqual({ ok: true, ids: [] });
    expect(dependenciesOf('1 + 2')).toEqual({ ok: true, ids: [] });
    expect(referencedIds(parse('if(prop("c"), prop("a"), prop("b"))'))).toEqual(['c', 'a', 'b']);
  });
  it('returns the syntax error instead of throwing', () => {
    expect(dependenciesOf('prop("a") +')).toMatchObject({ ok: false, error: { code: 'syntax' } });
    expect(dependenciesOf('x'.repeat(1001))).toMatchObject({ ok: false, error: { code: 'too-long' } });
  });
});

describe('toDisplay and fromDisplay', () => {
  it('map IDs to names and back, leaving everything else alone', () => {
    const stored = 'prop("a1") * 2 + length("prop(\\"a1\\")")';
    const shown = toDisplay(stored, index);
    expect(shown).toMatchObject({ ok: true, changed: true, source: 'prop("Estimate") * 2 + length("prop(\\"a1\\")")' });
    if (!shown.ok) return;
    const back = fromDisplay(shown.source, index);
    expect(back).toMatchObject({ ok: true, source: stored });
  });
  it('quote and escape names that need it', () => {
    const shown = toDisplay('prop("a2") + prop("a3")', index);
    expect(shown).toMatchObject({ ok: true, source: String.raw`prop("Say \"hi\"") + prop("back\\slash")` });
    if (!shown.ok) return;
    expect(fromDisplay(shown.source, index)).toMatchObject({ ok: true, source: 'prop("a2") + prop("a3")' });
    const nl = toDisplay('prop("a6")', index);
    expect(nl).toMatchObject({ ok: true, source: String.raw`prop("line\nbreak")` });
    if (nl.ok) expect(fromDisplay(nl.source, index)).toMatchObject({ ok: true, source: 'prop("a6")' });
  });
  it('leave an unknown ID in place and refuse an unknown or ambiguous name with a position', () => {
    expect(toDisplay('prop("zz")', index)).toMatchObject({ ok: true, changed: false, source: 'prop("zz")' });
    expect(fromDisplay('1 + prop("Nope")', index)).toMatchObject({ ok: false, error: { code: 'unknown-prop', pos: 9 } });
    expect(fromDisplay('prop("Done")', index)).toMatchObject({ ok: false, error: { code: 'unknown-prop', pos: 5 } });
  });
  it('report a lexical error instead of throwing', () => {
    expect(fromDisplay('prop("Estimate") +* `', index)).toMatchObject({ ok: false, error: { code: 'syntax' } });
    expect(toDisplay('"unclosed', index)).toMatchObject({ ok: false, error: { code: 'syntax' } });
  });
  it('mapBack turns a position in the stored form (where the checker reports) into the position in the text the user typed', () => {
    const shown = fromDisplay('prop("Estimate") + "a"', index);
    if (!shown.ok) throw new Error('fromDisplay');
    expect(shown.source).toBe('prop("a1") + "a"');
    expect(shown.mapBack(0)).toBe(0);
    expect(shown.mapBack(11)).toBe(17); // the plus sign
    expect(shown.mapBack(13)).toBe(19); // the text literal
    expect(shown.mapBack(7)).toBe(5); // inside the replaced literal: its start
  });
  it('a name that cannot be written is refused', () => {
    const idx = nameIndex([{ id: 'x', name: 'bad\u0001name' }]);
    expect(toDisplay('prop("x")', idx)).toMatchObject({ ok: false, error: { code: 'syntax', pos: 5 } });
  });
  it('treats hostile names as plain data', () => {
    const idx = nameIndex([{ id: 'p1', name: '__proto__' }, { id: 'p2', name: 'constructor' }, { id: '__proto__', name: 'toString' }]);
    expect(idx.idOf('__proto__')).toBe('p1');
    expect(idx.idOf('constructor')).toBe('p2');
    expect(idx.idOf('hasOwnProperty')).toBeUndefined();
    expect(idx.nameOf('__proto__')).toBe('toString');
    expect(fromDisplay('prop("constructor")', idx)).toMatchObject({ ok: true, source: 'prop("p2")' });
    expect(({} as Record<string, unknown>).p2).toBeUndefined();
  });
});

describe('renameReferences', () => {
  it('remaps IDs (for a duplicated type or an import) and a rename of the name never touches the stored formula', () => {
    expect(renameReferences('prop("a") + prop("b") + prop("c")', (id) => (id === 'a' ? 'A2' : id === 'b' ? 'b' : undefined)))
      .toMatchObject({ ok: true, changed: true, source: 'prop("A2") + prop("b") + prop("c")' });
    const before = 'prop("a1") + 1';
    const renamed = nameIndex([{ id: 'a1', name: 'Totally new name' }]);
    // the stored formula is the same text whatever the property is called
    expect(toDisplay(before, renamed)).toMatchObject({ ok: true, source: 'prop("Totally new name") + 1' });
    expect(before).toBe('prop("a1") + 1');
  });
  it('a formula stored by ID evaluates the same after the property is renamed', () => {
    const run = (name: string): unknown => {
      const c = compileSchema([{ id: 't', props: [{ id: 'a1', name, kind: 'number' }, { id: 'f', name: 'F', kind: 'formula', expr: 'prop("a1") + 1' }] }]);
      if (!c.ok) throw new Error('compile');
      const r = evaluateProperty(new MemoryHost([{ id: 'i', v: { a1: 41 }, r: {} }]), c.schema.get('t', 'f')!, 'i');
      return r.ok ? r.value : r.error.code;
    };
    expect(run('Before')).toBe(42);
    expect(run('After')).toBe(42);
  });
});
