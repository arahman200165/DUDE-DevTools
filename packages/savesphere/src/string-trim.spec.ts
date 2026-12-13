import { describe, expect, it } from 'vitest';
import { collapseRuns, trimEndChars, trimStartChars } from './string-trim.js';

describe('string-trim', () => {
  it('trims only the requested characters from the requested end', () => {
    expect(trimStartChars('-._ name.-', '-._ ')).toBe('name.-');
    expect(trimEndChars('-._ name.- ', '-. ')).toBe('-._ name');
    expect(trimStartChars('name', '-')).toBe('name');
    expect(trimEndChars('name', '-')).toBe('name');
    expect(trimEndChars('...', '.')).toBe('');
  });

  it('collapses runs of one character and leaves the rest alone', () => {
    expect(collapseRuns('a   b  c d', ' ')).toBe('a b c d');
    expect(collapseRuns('a..b.c...', '.')).toBe('a.b.c.');
    expect(collapseRuns('__a__', '_')).toBe('_a_');
    expect(collapseRuns('', '_')).toBe('');
  });

  it('stays linear on a long run that is not at the end of the string', () => {
    const run = 'a' + ' '.repeat(200_000) + 'b';
    const start = performance.now();
    expect(trimEndChars(run, ' ')).toBe(run);
    expect(collapseRuns(run, ' ')).toBe('a b');
    expect(performance.now() - start).toBeLessThan(500);
  });
});
