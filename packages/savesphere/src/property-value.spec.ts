import { describe, expect, it } from 'vitest';
import { PROPERTY_TEXT_MAX_LENGTH, PROPERTY_URL_MAX_LENGTH, RELATIONS_PER_PROPERTY_MAX, SELECT_OPTIONS_MAX } from './limits.js';
import { isValidPropertyValue, normalizePropertyUrl, propertyValuesEqual, validatePropertyValue } from './property-value.js';
import type { PropertyValueDef } from './property-value.js';
import { PROPERTY_KINDS, defaultPropertyConfig } from './structure.js';

const ID_A = '01890000-0000-7000-8000-00000000000a';
const ID_B = '01890000-0000-7000-8000-00000000000b';
const options = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `o${i}`, name: `Option ${i}`, color: null }));
const select: PropertyValueDef = { kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: 'green' }] } };
const multi: PropertyValueDef = { kind: 'multi-select', config: { options: options(100) } };

const code = (def: PropertyValueDef, value: unknown, context?: Parameters<typeof validatePropertyValue>[2]) => {
  const r = validatePropertyValue(def, value, context);
  return r.ok ? 'ok' : r.code;
};

describe('validatePropertyValue (PD-244)', () => {
  it('covers all eight stored kinds and refuses the computed kinds', () => {
    for (const kind of PROPERTY_KINDS) expect(validatePropertyValue({ kind, config: defaultPropertyConfig(kind) }, undefined).ok).toBe(false);
    for (const kind of ['formula', 'rollup'] as const) {
      expect(validatePropertyValue({ kind, config: defaultPropertyConfig(kind) }, 'x')).toMatchObject({ ok: false, code: 'computed-kind' });
      expect(validatePropertyValue({ kind, config: defaultPropertyConfig(kind) }, 1)).toMatchObject({ ok: false, code: 'computed-kind' });
    }
    expect(validatePropertyValue({ kind: 'bogus' as never, config: {} }, 'x')).toMatchObject({ ok: false });
  });

  it('text: 1 to 10,000 characters, an empty string is a clear', () => {
    const def: PropertyValueDef = { kind: 'text', config: {} };
    expect(validatePropertyValue(def, 'hello')).toEqual({ ok: true, value: 'hello' });
    expect(code(def, '')).toBe('empty');
    expect(code(def, 'x'.repeat(PROPERTY_TEXT_MAX_LENGTH))).toBe('ok');
    expect(code(def, 'x'.repeat(PROPERTY_TEXT_MAX_LENGTH + 1))).toBe('too-long');
    expect(code(def, 5)).toBe('wrong-type');
    expect(code(def, null)).toBe('wrong-type');
    expect(code(def, ['a'])).toBe('wrong-type');
  });

  it('number: finite only, -0 stored as 0', () => {
    const def: PropertyValueDef = { kind: 'number', config: {} };
    expect(validatePropertyValue(def, 12.5)).toEqual({ ok: true, value: 12.5 });
    expect(Object.is((validatePropertyValue(def, -0) as { value: number }).value, 0)).toBe(true);
    for (const bad of [NaN, Infinity, -Infinity]) expect(code(def, bad)).toBe('not-finite');
    expect(code(def, '5')).toBe('wrong-type');
  });

  it('checkbox: a boolean only', () => {
    const def: PropertyValueDef = { kind: 'checkbox', config: {} };
    expect(validatePropertyValue(def, false)).toEqual({ ok: true, value: false });
    expect(code(def, 0)).toBe('wrong-type');
    expect(code(def, 'true')).toBe('wrong-type');
  });

  it('url: absolute http, https or mailto, at most 2,048 characters, trimmed', () => {
    const def: PropertyValueDef = { kind: 'url', config: {} };
    expect(validatePropertyValue(def, ' https://example.com/a?b=1 ')).toEqual({ ok: true, value: 'https://example.com/a?b=1' });
    expect(code(def, 'http://example.com')).toBe('ok');
    expect(code(def, 'mailto:me@example.com')).toBe('ok');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://example.com', 'example.com', '//example.com', 'https://', 'https://exa mple.com', 'mailto:', 'not a url', 'http:/']) {
      expect(code(def, bad), bad).toBe('invalid-url');
    }
    expect(code(def, '   ')).toBe('empty');
    const long = `https://example.com/${'a'.repeat(PROPERTY_URL_MAX_LENGTH)}`;
    expect(code(def, long)).toBe('too-long');
    expect(code(def, `https://example.com/${'a'.repeat(PROPERTY_URL_MAX_LENGTH - 20)}`)).toBe('ok');
    expect(normalizePropertyUrl('https://example.com/\u0000')).toBeNull();
    expect(normalizePropertyUrl(5)).toBeNull();
  });

  it('date: a calendar date, or with includeTime also a UTC instant', () => {
    const dateOnly: PropertyValueDef = { kind: 'date', config: { includeTime: false, timeZone: 'owner' } };
    const withTime: PropertyValueDef = { kind: 'date', config: { includeTime: true, timeZone: 'utc' } };
    expect(code(dateOnly, '2026-12-13')).toBe('ok');
    expect(code(dateOnly, '2026-12-13T10:00:00Z')).toBe('invalid-date');
    expect(code(withTime, '2026-12-13T10:00:00.250Z')).toBe('ok');
    expect(code(withTime, '2026-12-13')).toBe('ok');
    for (const bad of ['2026-02-30', '2026-13-01', '12/13/2026', '2026-12-13T10:00:00', '2026-12-13T10:00:00+01:00', '']) expect(code(withTime, bad), bad).toBe('invalid-date');
    expect(code(withTime, 20261213)).toBe('wrong-type');
    expect(code({ kind: 'date', config: {} }, '2026-12-13T10:00:00Z')).toBe('invalid-date');
  });

  it('select: an existing option ID', () => {
    expect(validatePropertyValue(select, 'done')).toEqual({ ok: true, value: 'done' });
    expect(code(select, 'Done')).toBe('unknown-option');
    expect(code(select, 'nope')).toBe('unknown-option');
    expect(code(select, ['done'])).toBe('wrong-type');
    expect(code({ kind: 'select', config: {} }, 'done')).toBe('unknown-option');
  });

  it('multi-select: at most 100 option IDs of the definition, repeats removed', () => {
    expect(validatePropertyValue(multi, ['o3', 'o1', 'o3'])).toEqual({ ok: true, value: ['o3', 'o1'] });
    expect(code(multi, [])).toBe('empty');
    expect(code(multi, ['o1', 'zzz'])).toBe('unknown-option');
    expect(code(multi, 'o1')).toBe('wrong-type');
    expect(code(multi, [1])).toBe('wrong-type');
    expect(validatePropertyValue(multi, options(SELECT_OPTIONS_MAX).map((o) => o.id)).ok).toBe(true);
    expect(code(multi, Array.from({ length: SELECT_OPTIONS_MAX * 4 + 1 }, () => 'o1'))).toBe('too-many');
  });

  it('relation: at most 100 distinct item IDs, the target type checked when the context can tell', () => {
    const def: PropertyValueDef = { kind: 'relation', config: { targetTypeId: 'builtin:task' } };
    expect(validatePropertyValue(def, [ID_A, ID_B, ID_A])).toEqual({ ok: true, value: [ID_A, ID_B] });
    expect(code(def, [])).toBe('empty');
    expect(code(def, ['../x'])).toBe('invalid-id');
    expect(code(def, ID_A)).toBe('wrong-type');
    const ids = Array.from({ length: RELATIONS_PER_PROPERTY_MAX + 1 }, (_, i) => `01890000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    expect(code(def, ids)).toBe('too-many');
    expect(code(def, ids.slice(0, RELATIONS_PER_PROPERTY_MAX))).toBe('ok');
    const types: Record<string, string | null | undefined> = { [ID_A]: 'builtin:task', [ID_B]: 'builtin:person' };
    const context = { typeRowOfItem: (id: string) => (Object.prototype.hasOwnProperty.call(types, id) ? types[id] : undefined) };
    expect(code(def, [ID_A], context)).toBe('ok');
    expect(code(def, [ID_A, ID_B], context)).toBe('wrong-target-type');
    expect(code(def, ['01890000-0000-7000-8000-0000000000ff'], context)).toBe('unknown-item');
    expect(code({ kind: 'relation', config: { targetTypeId: null } }, [ID_A, ID_B], context)).toBe('ok');
  });

  it('isValidPropertyValue and propertyValuesEqual', () => {
    expect(isValidPropertyValue(select, 'todo')).toBe(true);
    expect(isValidPropertyValue(select, 'x')).toBe(false);
    expect(propertyValuesEqual(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(propertyValuesEqual(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(propertyValuesEqual(null, null)).toBe(true);
    expect(propertyValuesEqual(0, null)).toBe(false);
    expect(propertyValuesEqual('1', 1)).toBe(false);
  });
});
