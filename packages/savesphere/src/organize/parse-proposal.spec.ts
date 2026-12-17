import { describe, expect, it } from 'vitest';
import { parseProposal } from './parse-proposal.js';
import type { ProposalMeta } from './proposal.js';
import { HASH, ITEM_ID, NOTEBOOK_A, OTHER_ITEM, P_NUMBER, P_TEXT, TYPE_BOOK, uid } from './organize-testing.js';

const meta: ProposalMeta = { itemId: ITEM_ID, contentHash: HASH, processor: 'organization@organize-v1', createdAt: '2026-12-17T10:00:00.000Z' };
const ok = { confidence: 0.9, reason: 'because' };
const code = (raw: unknown, options?: Parameters<typeof parseProposal>[2]): string => {
  const result = parseProposal(raw, meta, options);
  return result.ok ? 'ok' : result.code;
};

const valid = {
  title: { value: 'A title', ...ok },
  typeId: { value: TYPE_BOOK, ...ok },
  tags: { values: [{ name: 'cooking', isNew: false, ...ok }, { name: 'thai', isNew: true, ...ok }] },
  notebook: { collectionId: NOTEBOOK_A, ...ok },
  links: [{ targetItemId: OTHER_ITEM, kind: 'related', ...ok }],
  properties: [{ propertyId: P_TEXT, value: 'x', ...ok }, { propertyId: P_NUMBER, value: 3, ...ok }, { propertyId: uid(700), value: ['a', 'b'], ...ok }, { propertyId: 'builtin:task:due', value: true, ...ok }],
};

describe('parseProposal', () => {
  it('parses a full response from text and from a value, carrying the caller meta', () => {
    for (const raw of [JSON.stringify(valid), valid]) {
      const result = parseProposal(raw, meta);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.proposal.itemId).toBe(ITEM_ID);
      expect(result.proposal.contentHash).toBe(HASH);
      expect(result.proposal.fields.title?.value).toBe('A title');
      expect(result.proposal.fields.tags?.values).toHaveLength(2);
      expect(result.proposal.fields.notebook?.collectionId).toBe(NOTEBOOK_A);
      expect(result.proposal.fields.properties).toHaveLength(4);
      expect(result.proposal.fields.nearDuplicates).toBeUndefined();
    }
  });

  it('accepts an empty object (nothing to suggest) and a notebook by new name', () => {
    expect(code('{}')).toBe('ok');
    expect(code({ notebook: { newName: 'Trips', ...ok } })).toBe('ok');
  });

  it('sanitises a reason: control characters become spaces, one line, 200 characters', () => {
    const result = parseProposal({ title: { value: 't', confidence: 1, reason: `line one\nline\ttwo\u0000${'x'.repeat(500)}` } }, meta);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const reason = result.proposal.fields.title!.reason;
    expect(reason.length).toBeLessThanOrEqual(200);
    expect(reason).not.toMatch(/[\u0000-\u001f]/);
    expect(reason.startsWith('line one line two')).toBe(true);
  });

  it('rejects text that is not JSON', () => {
    expect(code('not json')).toBe('not-json');
    expect(code('{"title":')).toBe('not-json');
    expect(code('')).toBe('not-json');
    expect(code("{'title': 1}")).toBe('not-json');
    expect(code('```json\n{}\n```')).toBe('not-json');
  });

  it('rejects the wrong shape', () => {
    for (const raw of ['null', '[]', '3', '"x"', 'true', null, undefined, 3, [], 'x'.repeat(10)].filter((raw) => raw !== 'x'.repeat(10))) {
      expect(code(raw)).toBe('schema');
    }
    expect(code({ title: 'a title' })).toBe('schema');
    expect(code({ title: { confidence: 0.5, reason: 'r' } })).toBe('schema');
    expect(code({ title: { value: 3, ...ok } })).toBe('schema');
    expect(code({ title: { value: 'a', confidence: 0.5 } })).toBe('schema');
    expect(code({ typeId: { value: 'not-a-type', ...ok } })).toBe('schema');
    expect(code({ tags: { values: [{ name: 'a', isNew: 'yes', ...ok }] } })).toBe('schema');
    expect(code({ tags: { values: 'a' } })).toBe('schema');
    expect(code({ notebook: { collectionId: 'nope', ...ok } })).toBe('schema');
    expect(code({ notebook: { ...ok } })).toBe('schema');
    expect(code({ notebook: { collectionId: NOTEBOOK_A, newName: 'x', ...ok } })).toBe('schema');
    expect(code({ links: [{ targetItemId: 'nope', ...ok }] })).toBe('schema');
    expect(code({ links: [{ targetItemId: OTHER_ITEM, kind: 'wikilink', ...ok }] })).toBe('schema');
    expect(code({ links: {} })).toBe('schema');
    expect(code({ properties: [{ propertyId: 'name-not-id', value: 1, ...ok }] })).toBe('schema');
    expect(code({ properties: [{ propertyId: P_TEXT, value: { a: 1 }, ...ok }] })).toBe('schema');
    expect(code({ properties: [{ propertyId: P_TEXT, value: [1], ...ok }] })).toBe('schema');
    expect(code({ properties: [{ propertyId: P_TEXT, ...ok }] })).toBe('schema');
  });

  it('rejects a bad meta', () => {
    expect(parseProposal({}, { ...meta, itemId: 'x' })).toEqual({ ok: false, code: 'schema' });
    expect(parseProposal({}, { ...meta, contentHash: 'abc' })).toEqual({ ok: false, code: 'schema' });
    expect(parseProposal({}, { ...meta, createdAt: 'yesterday' })).toEqual({ ok: false, code: 'schema' });
    expect(parseProposal({}, { ...meta, processor: '' })).toEqual({ ok: false, code: 'schema' });
  });

  it('rejects more than the limits', () => {
    const tags = (n: number) => ({ tags: { values: Array.from({ length: n }, (_, i) => ({ name: `t${i}`, isNew: true, ...ok })) } });
    expect(code(tags(12))).toBe('ok');
    expect(code(tags(13))).toBe('too-large');
    const links = (n: number) => ({ links: Array.from({ length: n }, (_, i) => ({ targetItemId: uid(1000 + i), ...ok })) });
    expect(code(links(10))).toBe('ok');
    expect(code(links(11))).toBe('too-large');
    const props = (n: number) => ({ properties: Array.from({ length: n }, (_, i) => ({ propertyId: uid(2000 + i), value: 1, ...ok })) });
    expect(code(props(20))).toBe('ok');
    expect(code(props(21))).toBe('too-large');
    expect(code({ title: { value: 'x'.repeat(301), ...ok } })).toBe('too-large');
    expect(code({ title: { value: 'x'.repeat(300), ...ok } })).toBe('ok');
    expect(code({ tags: { values: [{ name: 'x'.repeat(65), isNew: true, ...ok }] } })).toBe('too-large');
    expect(code({ title: { value: 'a', confidence: 1, reason: 'r'.repeat(2001) } })).toBe('too-large');
    expect(code({ properties: [{ propertyId: P_TEXT, value: 'x'.repeat(10_001), ...ok }] })).toBe('too-large');
    expect(code({ properties: [{ propertyId: P_TEXT, value: Array.from({ length: 101 }, () => 'a'), ...ok }] })).toBe('too-large');
    expect(code(`{"title":{"value":"${'x'.repeat(70_000)}","confidence":1,"reason":"r"}}`)).toBe('too-large');
  });

  it('rejects deep nesting and node bombs before the schema walk', () => {
    let deep: unknown = { value: 1 };
    for (let i = 0; i < 50; i++) deep = { a: deep };
    expect(code({ title: deep })).toBe('too-large');
    expect(code('['.repeat(20_000) + ']'.repeat(20_000))).toBe('too-large');
    expect(code(`{"title":${'['.repeat(30)}${']'.repeat(30)}}`)).toBe('too-large');
    expect(code({ properties: [{ propertyId: P_TEXT, value: Array.from({ length: 3000 }, () => 'a'), ...ok }] })).toBe('too-large');
    const cyclic: Record<string, unknown> = {};
    cyclic.title = cyclic;
    expect(code(cyclic)).toBe('too-large');
  });

  it('rejects a bad confidence', () => {
    for (const confidence of [-0.1, 1.1, NaN, Infinity, -Infinity, '0.9', null, true, [0.5], { v: 1 }, 1e308]) {
      expect(code({ title: { value: 'a', confidence, reason: 'r' } })).toBe('bad-confidence');
    }
    expect(code({ title: { value: 'a', confidence: 0, reason: 'r' } })).toBe('ok');
    expect(code({ title: { value: 'a', confidence: 1, reason: 'r' } })).toBe('ok');
    expect(code({ tags: { values: [{ name: 'a', isNew: true, confidence: 2, reason: 'r' }] } })).toBe('bad-confidence');
    expect(code('{"title":{"value":"a","confidence":1e999,"reason":"r"}}')).toBe('bad-confidence');
  });

  it('rejects unknown fields at every depth, body and prototype keys included', () => {
    for (const key of ['body', 'doc', 'deleted', 'trashed_at', 'id', 'vault', 'content', 'text', 'merge', 'delete', 'nearDuplicates']) {
      expect(code({ [key]: 'x' })).toBe('unknown-field');
    }
    expect(code({ title: { value: 'a', ...ok, body: 'rewrite' } })).toBe('unknown-field');
    expect(code({ tags: { values: [], extra: 1 } })).toBe('unknown-field');
    expect(code({ tags: { values: [{ name: 'a', isNew: true, ...ok, doc: {} }] } })).toBe('unknown-field');
    expect(code({ links: [{ targetItemId: OTHER_ITEM, ...ok, delete: true }] })).toBe('unknown-field');
    expect(code({ properties: [{ propertyId: P_TEXT, value: 'x', ...ok, kind: 'text' }] })).toBe('unknown-field');
  });

  it('rejects prototype-pollution keys and leaves Object.prototype untouched', () => {
    expect(code('{"__proto__":{"polluted":true}}')).toBe('unknown-field');
    expect(code('{"title":{"value":"a","confidence":1,"reason":"r","__proto__":{"polluted":true}}}')).toBe('unknown-field');
    expect(code('{"constructor":{"prototype":{"polluted":true}}}')).toBe('unknown-field');
    expect(code('{"tags":{"values":[{"name":"a","isNew":true,"confidence":1,"reason":"r","prototype":1}]}}')).toBe('unknown-field');
    expect(code(Object.create({ title: { value: 'inherited', ...ok } }))).toBe('schema');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('refuses a non-plain object and hostile accessors without throwing', () => {
    expect(code(new Map())).toBe('schema');
    expect(code(new (class Foo { title = 1 })())).toBe('schema');
    const accessor = {};
    Object.defineProperty(accessor, 'title', { enumerable: true, get() { throw new Error('boom'); } });
    expect(code(accessor)).toBe('schema');
    expect(code({ [Symbol('x')]: 1 })).toBe('unknown-field');
  });

  it('accepts near duplicates only when asked to (a stored proposal), and validates them', () => {
    const near = { nearDuplicates: [{ itemId: OTHER_ITEM, similarity: 0.95, reason: 'close', diff: { titleEqual: true, sameTags: false, sameSourceUrl: false } }] };
    expect(code(near)).toBe('unknown-field');
    expect(code(near, { allowNearDuplicates: true })).toBe('ok');
    expect(code({ nearDuplicates: [{ itemId: OTHER_ITEM, similarity: 2, reason: 'x' }] }, { allowNearDuplicates: true })).toBe('bad-confidence');
    expect(code({ nearDuplicates: Array.from({ length: 4 }, (_, i) => ({ itemId: uid(300 + i), similarity: 0.9, reason: 'x' })) }, { allowNearDuplicates: true })).toBe('too-large');
  });

  it('has no field through which a body edit could be expressed', () => {
    const result = parseProposal(valid, meta);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.proposal).sort()).toEqual(['contentHash', 'createdAt', 'fields', 'itemId', 'processor']);
    expect(Object.keys(result.proposal.fields).every((key) => ['title', 'typeId', 'tags', 'notebook', 'links', 'properties', 'nearDuplicates'].includes(key))).toBe(true);
  });
});
