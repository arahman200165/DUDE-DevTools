import { describe, expect, it } from 'vitest';
import { AGENT_METHODS, isAgentMethod, parseAgentEvent } from './agent-protocol.js';
import {
  SAVESPHERE_AGENT_METHODS, SAVESPHERE_CHANGE_ITEMS_MAX, isSaveSphereCanvasDocRef, SAVESPHERE_METHODS, SAVESPHERE_UPDATE_MAX_BYTES, isSaveSphereAgentMethod, saveSphereBase64Size,
} from './savesphere-agent.js';
import type { SaveSphereAgentMethod } from './savesphere-agent.js';

const parse = (method: SaveSphereAgentMethod, value: unknown) => (SAVESPHERE_METHODS[method].parse as (v: unknown) => { ok: boolean; params?: unknown })(value);
const b64 = (n: number): string => Buffer.alloc(n, 1).toString('base64');
const ok = (method: SaveSphereAgentMethod, value: unknown): unknown => {
  const result = parse(method, value);
  expect(result.ok, `${method} ${JSON.stringify(value)}`).toBe(true);
  return result.params;
};
const refused = (method: SaveSphereAgentMethod, value: unknown): void => { expect(parse(method, value).ok, `${method} ${JSON.stringify(value)}`).toBe(false); };

describe('the SaveSphere method table', () => {
  it('names every method once, in the Agent allowlist, with a unique dude:savesphere channel', () => {
    const channels = SAVESPHERE_AGENT_METHODS.map((m) => SAVESPHERE_METHODS[m].channel);
    expect(new Set(channels).size).toBe(channels.length);
    for (const m of SAVESPHERE_AGENT_METHODS) {
      expect(m.startsWith('savesphere.')).toBe(true);
      expect(isAgentMethod(m)).toBe(true);
      expect(AGENT_METHODS.filter((x) => x === m)).toHaveLength(1);
      expect(SAVESPHERE_METHODS[m].channel).toMatch(/^dude:savesphere:[A-Za-z:]+$/);
      expect([0, 1]).toContain(SAVESPHERE_METHODS[m].arity);
    }
    expect(isSaveSphereAgentMethod('savesphere.items.list')).toBe(true);
    for (const v of ['savesphere.vault.unlock', 'constructor', '__proto__', 5, null]) expect(isSaveSphereAgentMethod(v)).toBe(false);
  });

  it('refuses every non-object and every object with an unknown key, with the prototype tricks too', () => {
    const polluted = JSON.parse('{"__proto__":{"itemId":"a"}}') as unknown;
    const inherited = Object.create({ itemId: 'a' }) as unknown;
    for (const method of SAVESPHERE_AGENT_METHODS) {
      for (const hostile of [null, undefined, [], ['a'], 'a', 5, true, { zzz: 1 }, polluted, inherited, new Map(), () => 1]) refused(method, hostile);
    }
  });
});

describe('strict parameters', () => {
  it('accepts exactly the documented shapes', () => {
    expect(ok('savesphere.status', {})).toEqual({});
    expect(ok('savesphere.enable', {})).toEqual({});
    expect(ok('savesphere.enable', { budgetBytes: 512 * 1024 ** 2 })).toEqual({ budgetBytes: 512 * 1024 ** 2 });
    expect(ok('savesphere.wipe', { discardPending: true })).toEqual({ discardPending: true });
    expect(ok('savesphere.items.list', {})).toEqual({});
    expect(ok('savesphere.items.list', { filter: { tag: 'a', trashed: 'any', archived: false, sort: 'title', direction: 'asc', limit: 500, offset: 0, collectionId: 'c1', includeDescendants: true } })).toBeTruthy();
    expect(ok('savesphere.items.search', { q: 'hello', options: { limit: 50, offset: 500, dateField: 'created', from: '2026-01-01' } })).toBeTruthy();
    expect(ok('savesphere.items.edit', { itemId: 'n1', patch: { title: 'T', pinned: true, tags: ['a'], collectionIds: ['c-1'] } })).toBeTruthy();
    for (const type of ['note', 'task']) expect(ok('savesphere.items.create', { type })).toEqual({ type });
    expect(ok('savesphere.saveStates', { itemIds: ['a', 'b'] })).toEqual({ itemIds: ['a', 'b'] });
    expect(ok('savesphere.ops.list', { states: ['rejected', 'conflict', 'conflict'] })).toEqual({ states: ['rejected', 'conflict'] });
    expect(ok('savesphere.attachments.read', { attachmentId: 'a1', start: 0, length: 8 * 1024 * 1024 })).toBeTruthy();
  });

  it('refuses ids that are not the Hub\'s shape, in every id position', () => {
    for (const id of ['', '../x', 'a/b', 'a b', 'a'.repeat(65), 5, null, {}, ['a'], 'a\u0000b', 'é']) {
      refused('savesphere.items.get', { itemId: id });
      refused('savesphere.items.trash', { itemId: id });
      refused('savesphere.doc.read', { itemId: id });
      refused('savesphere.links.list', { itemId: id });
      refused('savesphere.items.edit', { itemId: id, patch: { title: 'x' } });
      refused('savesphere.attachments.read', { attachmentId: id });
      refused('savesphere.items.list', { filter: { collectionId: id } });
      refused('savesphere.saveStates', { itemIds: [id] });
      refused('savesphere.items.create', { id });
    }
  });

  it('bounds numbers, lists and strings', () => {
    for (const budget of [0, -1, 1.5, NaN, Infinity, '1', 2 ** 53, null]) { refused('savesphere.enable', { budgetBytes: budget }); refused('savesphere.budget.set', { budgetBytes: budget }); }
    refused('savesphere.budget.set', {});
    refused('savesphere.items.list', { filter: { limit: 501 } });
    refused('savesphere.items.list', { filter: { limit: 0 } });
    refused('savesphere.items.list', { filter: { offset: -1 } });
    refused('savesphere.items.list', { filter: { type: 'secure-note' } });
    refused('savesphere.items.list', { filter: { type: 'credential' } });
    refused('savesphere.items.list', { filter: { sort: 'size' } });
    refused('savesphere.items.list', { filter: { trashed: 'yes' } });
    refused('savesphere.items.list', { filter: { unknown: 1 } });
    refused('savesphere.items.list', { filter: [] });
    refused('savesphere.items.search', { q: 'x'.repeat(257) });
    refused('savesphere.items.search', { q: 5 });
    refused('savesphere.items.search', { q: 'x', options: { limit: 51 } });
    refused('savesphere.items.search', { q: 'x', options: { offset: 501 } });
    refused('savesphere.items.search', { q: 'x', options: { pinned: true } });
    refused('savesphere.items.edit', { itemId: 'a', patch: {} });
    refused('savesphere.items.edit', { itemId: 'a', patch: { title: 'x'.repeat(301) } });
    refused('savesphere.items.edit', { itemId: 'a', patch: { tags: Array.from({ length: 51 }, (_, i) => `t${i}`) } });
    refused('savesphere.items.edit', { itemId: 'a', patch: { tags: ['x'.repeat(201)] } });
    refused('savesphere.items.edit', { itemId: 'a', patch: { tags: [''] } });
    refused('savesphere.items.edit', { itemId: 'a', patch: { collectionIds: ['../x'] } });
    refused('savesphere.items.edit', { itemId: 'a', patch: { type: 'note' } });
    refused('savesphere.items.create', { type: 'journal' });
    refused('savesphere.items.create', { title: 'x'.repeat(301) });
    refused('savesphere.saveStates', { itemIds: [] });
    refused('savesphere.saveStates', { itemIds: Array.from({ length: 201 }, (_, i) => `i${i}`) });
    refused('savesphere.ops.list', { states: [] });
    refused('savesphere.ops.list', { states: ['done'] });
    refused('savesphere.ops.dismiss', { opId: '' });
    refused('savesphere.ops.dismiss', { opId: 'x'.repeat(129) });
    refused('savesphere.attachments.read', { attachmentId: 'a', start: -1 });
    refused('savesphere.attachments.read', { attachmentId: 'a', length: 8 * 1024 * 1024 + 1 });
    refused('savesphere.wipe', { discardPending: 'yes' });
  });

  it('bounds an update to 256 KiB of well-formed base64 (PD-161)', () => {
    expect(ok('savesphere.doc.append', { itemId: 'a', update: b64(1) })).toBeTruthy();
    expect(ok('savesphere.doc.append', { itemId: 'a', update: b64(SAVESPHERE_UPDATE_MAX_BYTES), opId: 'op-1' })).toBeTruthy();
    refused('savesphere.doc.append', { itemId: 'a', update: b64(SAVESPHERE_UPDATE_MAX_BYTES + 1) });
    for (const update of ['', 'abc', 'abcd=', '====', 'ab!d', 'YQ==YQ==', 5, null, { length: 4 }, 'YQ=']) refused('savesphere.doc.append', { itemId: 'a', update });
    refused('savesphere.doc.append', { itemId: 'a', update: b64(3), opId: '../x' });
    refused('savesphere.doc.append', { itemId: 'a', update: b64(3), extra: 1 });
    expect(saveSphereBase64Size('YQ==')).toBe(1);
    expect(saveSphereBase64Size('YWJj')).toBe(3);
    expect(saveSphereBase64Size('YQ')).toBe(-1);
  });

  it('bounds derived passages and links in count, size and shape', () => {
    const passage = { blockId: 'b1', kind: 'paragraph', text: 'hello' };
    const link = { blockId: 'b1', targetItemId: 'n2' };
    expect(ok('savesphere.doc.setDerived', { itemId: 'a', derived: { passages: [passage], links: [link, { ...link, targetBlockId: 'b2', label: 'L' }] } })).toBeTruthy();
    const derived = (d: unknown) => ({ itemId: 'a', derived: d });
    refused('savesphere.doc.setDerived', derived({ passages: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: [], links: [], extra: 1 }));
    refused('savesphere.doc.setDerived', derived({ passages: Array.from({ length: 10_001 }, () => passage), links: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: [], links: Array.from({ length: 10_001 }, () => link) }));
    refused('savesphere.doc.setDerived', derived({ passages: [{ ...passage, text: 'x'.repeat(64 * 1024 + 1) }], links: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: Array.from({ length: 200 }, () => ({ ...passage, text: 'x'.repeat(64 * 1024) })), links: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: [{ ...passage, blockId: '../x' }], links: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: [{ ...passage, kind: '' }], links: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: [{ ...passage, extra: 1 }], links: [] }));
    refused('savesphere.doc.setDerived', derived({ passages: [], links: [{ ...link, targetItemId: '../x' }] }));
    refused('savesphere.doc.setDerived', derived({ passages: [], links: [{ ...link, label: '' }] }));
    refused('savesphere.doc.append', { itemId: 'a', update: b64(3), derived: { passages: [], links: [{ blockId: 'b' }] } });
  });
});

describe('the canvas type in list and search filters (Milestone 994)', () => {
  it('accepts canvas beside note, file and bookmark, and still refuses a vault type', () => {
    for (const type of ['note', 'file', 'bookmark', 'canvas']) {
      expect(ok('savesphere.items.list', { filter: { type } })).toEqual({ filter: { type } });
      expect(ok('savesphere.items.search', { q: 'x', options: { type } })).toEqual({ q: 'x', options: { type } });
    }
    for (const type of ['credential', 'secure-note', 'id-record', 'Canvas', '', 5]) {
      refused('savesphere.items.list', { filter: { type } });
      refused('savesphere.items.search', { q: 'x', options: { type } });
    }
  });
});

describe('the canvas doc id beside the item id (Milestone 994)', () => {
  const update = b64(3);
  const derived = { passages: [{ blockId: 'el1', kind: 'ink', text: 'hello' }], links: [] };
  const goodCalls = (docId: unknown): Array<[SaveSphereAgentMethod, unknown]> => [
    ['savesphere.doc.read', { itemId: 'c1', docId }],
    ['savesphere.doc.append', { itemId: 'c1', docId, update, opId: 'op-1', derived }],
    ['savesphere.doc.setDerived', { itemId: 'c1', docId, derived }],
  ];

  it('accepts canvas:<itemId> of the same item and passes it through; the item id alone is the note-body alias', () => {
    for (const [method, value] of goodCalls('canvas:c1')) expect((ok(method, value) as { docId?: string }).docId).toBe('canvas:c1');
    expect(ok('savesphere.doc.read', { itemId: 'c1' })).toEqual({ itemId: 'c1' });
    expect(ok('savesphere.doc.read', { itemId: 'c1', docId: undefined })).toEqual({ itemId: 'c1' });
    expect('docId' in (ok('savesphere.doc.setDerived', { itemId: 'c1', derived }) as object)).toBe(false);
    expect('docId' in (ok('savesphere.doc.append', { itemId: 'c1', update }) as object)).toBe(false);
    expect(ok('savesphere.doc.read', { itemId: 'a'.repeat(64), docId: `canvas:${'a'.repeat(64)}` })).toBeTruthy();
  });

  it.each([
    ['another item', 'canvas:c2'], ['another kind', 'pdf-annotations:att1:abc'], ['a pdf-annotations id of the item', 'pdf-annotations:c1'], ['the note-body alias as a doc id', 'c1'],
    ['a note-body prefix', 'note-body:c1'], ['an unknown kind', 'whiteboard:c1'], ['an empty id', ''], ['an empty item part', 'canvas:'], ['a prefix only', 'canvas'], ['upper-case kind', 'CANVAS:c1'],
    ['a trailing colon', 'canvas:c1:'], ['a suffix', 'canvas:c1x'], ['a path', 'canvas:../c1'], ['a space', 'canvas: c1'], ['a NUL', 'canvas:c1\u0000'], ['a newline', 'canvas:c1\n'],
    ['a long id', `canvas:${'c'.repeat(65)}`], ['a number', 5], ['null', null], ['an object', { toString: () => 'canvas:c1' }], ['an array', ['canvas:c1']], ['a boolean', true],
  ])('refuses a docId that is %s', (_name, docId) => {
    for (const [method, value] of goodCalls(docId)) refused(method, value);
  });

  it('refuses a docId without an item id, in any method that does not take one, and keeps the closed grammar', () => {
    refused('savesphere.doc.read', { docId: 'canvas:c1' });
    refused('savesphere.doc.read', { itemId: 'c1', docId: 'canvas:c1', extra: 1 });
    refused('savesphere.doc.append', { docId: 'canvas:c1', update });
    refused('savesphere.items.get', { itemId: 'c1', docId: 'canvas:c1' });
    refused('savesphere.items.trash', { itemId: 'c1', docId: 'canvas:c1' });
    refused('savesphere.doc.stale', { docId: 'canvas:c1' });
    expect(isSaveSphereCanvasDocRef('c1', 'canvas:c1')).toBe(true);
    expect(isSaveSphereCanvasDocRef('c1', 'canvas:c2')).toBe(false);
  });

  it('survives seeded mutation: a docId either parses as canvas:<itemId> or the call is refused, and nothing throws', () => {
    let a = 0x994 >>> 0;
    const rand = (): number => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pool: unknown[] = [
      'canvas:c1', 'canvas:c2', 'c1', '', 'canvas:', ':c1', 'canvas::c1', 'canvas:c1/', 'canvas:' + 'x'.repeat(5000), 'pdf-annotations:c1:c1', 'CANVAS:c1', 'canvas:c1\u0000',
      NaN, 0, -0, 1n, null, undefined, true, [], {}, ['canvas:c1'], Symbol('s'), () => 1, new Uint8Array(4), Object.create(null) as object, JSON.parse('{"__proto__":{"docId":"canvas:c1"}}') as object,
    ];
    const keys = ['docId', 'docid', 'doc_id', 'doc', 'itemId', 'update', 'opId', 'derived', '__proto__x', 'constructor'];
    const methods: SaveSphereAgentMethod[] = ['savesphere.doc.read', 'savesphere.doc.append', 'savesphere.doc.setDerived'];
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
    for (let i = 0; i < 1500; i++) {
      const method = pick(methods);
      const base: Record<string, unknown> = { itemId: pick(['c1', 'c2', 'a'.repeat(64), '../x']), docId: pick(pool) };
      if (method === 'savesphere.doc.append') base['update'] = pick([update, '', 'abc', b64(SAVESPHERE_UPDATE_MAX_BYTES + 1)]);
      if (method !== 'savesphere.doc.read') base['derived'] = pick([derived, { passages: [], links: [] }, {}, null]);
      for (let m = 0; m < Math.floor(rand() * 3); m++) base[pick(keys)] = pick(pool);
      let result: { ok: boolean; params?: unknown } | undefined;
      expect(() => { result = parse(method, base); }).not.toThrow();
      if (result!.ok) {
        const params = result!.params as { itemId: string; docId?: string };
        expect(Object.keys(params).every((k) => ['itemId', 'docId', 'update', 'opId', 'derived'].includes(k))).toBe(true);
        if (params.docId !== undefined) expect(params.docId).toBe(`canvas:${params.itemId}`);
      }
    }
    expect(({} as Record<string, unknown>)['docId']).toBeUndefined();
  });
});

describe('push events', () => {
  const change = { source: 'sync', items: ['a'], itemsTruncated: false, docs: [], state: false, outbox: true, blobs: false };
  it('parses a well-formed change and a status, and nothing else', () => {
    expect(parseAgentEvent({ type: 'event', event: 'savesphere.changed', change })).toEqual({ type: 'event', event: 'savesphere.changed', change });
    expect(parseAgentEvent({ type: 'event', event: 'savesphere.status', status: { phase: 'idle' } })).toBeTruthy();
    expect(parseAgentEvent({ type: 'event', event: 'savesphere.status', status: 'idle' })).toBeNull();
    for (const bad of [
      { ...change, source: 'elsewhere' }, { ...change, items: 'a' }, { ...change, items: [5] }, { ...change, items: Array.from({ length: SAVESPHERE_CHANGE_ITEMS_MAX + 1 }, () => 'a') },
      { ...change, docs: [null] }, { ...change, state: 1 }, { ...change, itemsTruncated: 'no' }, { ...change, items: ['a'.repeat(65)] }, null, 'x',
    ]) expect(parseAgentEvent({ type: 'event', event: 'savesphere.changed', change: bad })).toBeNull();
  });

  it('keeps only the known fields of a change', () => {
    const parsed = parseAgentEvent({ type: 'event', event: 'savesphere.changed', change: { ...change, title: 'leak' } });
    expect(JSON.stringify(parsed)).not.toContain('leak');
  });
});

describe('views, saved searches and smart collections (Milestone 1013)', () => {
  const cursor = 'eyJoIjoiMDAwMDAwMDAwMDAwMDAwMCIsImsiOltdLCJpZCI6ImEifQ';
  it('accepts exactly the documented shapes', () => {
    expect(ok('savesphere.views.list', {})).toEqual({});
    expect(ok('savesphere.views.list', { includeDeleted: true })).toEqual({ includeDeleted: true });
    expect(ok('savesphere.savedSearches.list', { includeDeleted: false })).toEqual({ includeDeleted: false });
    expect(ok('savesphere.collections.counts', {})).toEqual({});
    expect(ok('savesphere.collections.members', { collectionId: 'c1' })).toEqual({ collectionId: 'c1' });
    expect(ok('savesphere.collections.members', { collectionId: 'c1', cursor, pageSize: 200 })).toEqual({ collectionId: 'c1', cursor, pageSize: 200 });
    expect(ok('savesphere.collections.members', { collectionId: 'c1', cursor: null })).toEqual({ collectionId: 'c1', cursor: null });
    expect(ok('savesphere.views.evaluate', { viewId: 'v1' })).toEqual({ viewId: 'v1' });
    expect(ok('savesphere.views.evaluate', { viewId: 'v1', cursor, pageSize: 1, searchMode: 'fts' })).toEqual({ viewId: 'v1', cursor, pageSize: 1, searchMode: 'fts' });
    expect(ok('savesphere.savedSearches.evaluate', { savedSearchId: 's1', searchMode: 'hybrid' })).toEqual({ savedSearchId: 's1', searchMode: 'hybrid' });
    expect(ok('savesphere.query.evaluate', { query: {} })).toEqual({ query: {} });
    expect(ok('savesphere.query.evaluate', { query: { source: { kind: 'all' }, text: 'x', filters: [{ mode: 'and', conditions: [{ field: 'flag', flag: 'pinned', value: true }] }], pageSize: 20 }, searchMode: 'semantic' })).toBeTruthy();
  });

  it('refuses ids that are not the Hub\'s shape, in every id position', () => {
    for (const id of ['', '../x', 'a/b', 'a b', 'a'.repeat(65), 5, null, {}, ['a'], 'a\u0000b', 'é']) {
      refused('savesphere.collections.members', { collectionId: id });
      refused('savesphere.views.evaluate', { viewId: id });
      refused('savesphere.savedSearches.evaluate', { savedSearchId: id });
    }
  });

  it('bounds the cursor, the page size and the search mode', () => {
    for (const bad of ['', 'x'.repeat(2049), 5, {}, [], true]) {
      refused('savesphere.views.evaluate', { viewId: 'v', cursor: bad });
      refused('savesphere.savedSearches.evaluate', { savedSearchId: 's', cursor: bad });
      refused('savesphere.collections.members', { collectionId: 'c', cursor: bad });
    }
    for (const size of [0, -1, 201, 1.5, NaN, Infinity, '20', null]) {
      refused('savesphere.views.evaluate', { viewId: 'v', pageSize: size });
      refused('savesphere.collections.members', { collectionId: 'c', pageSize: size });
    }
    for (const mode of ['', 'FTS', 'vector', 'hybrid ', 5, null, {}, ['fts']]) {
      refused('savesphere.views.evaluate', { viewId: 'v', searchMode: mode });
      refused('savesphere.query.evaluate', { query: {}, searchMode: mode });
    }
    refused('savesphere.collections.members', { collectionId: 'c', searchMode: 'fts' });
    refused('savesphere.views.list', { includeDeleted: 'yes' });
    refused('savesphere.collections.counts', { collectionId: 'c' });
  });

  it('keeps an ad hoc query a bounded, plain, closed-key object', () => {
    refused('savesphere.query.evaluate', {});
    refused('savesphere.query.evaluate', { query: [] });
    refused('savesphere.query.evaluate', { query: 'text' });
    refused('savesphere.query.evaluate', { query: { bogus: 1 } });
    refused('savesphere.query.evaluate', { query: {}, extra: 1 });
    refused('savesphere.query.evaluate', { query: JSON.parse('{"__proto__":{"text":"x"}}') });
    refused('savesphere.query.evaluate', { query: { filters: [JSON.parse('{"__proto__":{"a":1}}')] } });
    refused('savesphere.query.evaluate', { query: { filters: [{ constructor: 1 }] } });
    refused('savesphere.query.evaluate', { query: { text: 'x'.repeat(64 * 1024) } });
    refused('savesphere.query.evaluate', { query: { filters: Array.from({ length: 201 }, () => ({})) } });
    refused('savesphere.query.evaluate', { query: { filters: [{ a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }] } });
    refused('savesphere.query.evaluate', { query: { text: NaN } });
    refused('savesphere.query.evaluate', { query: { pageSize: Infinity } });
    expect(parse('savesphere.query.evaluate', { query: { text: 1n } }).ok).toBe(false);
    refused('savesphere.query.evaluate', { query: { text: () => 1 } });
    refused('savesphere.query.evaluate', { query: { text: Symbol('s') } });
    refused('savesphere.query.evaluate', { query: { text: new Map() } });
    refused('savesphere.query.evaluate', { query: { source: Object.create({ kind: 'all' }) } });
    refused('savesphere.query.evaluate', { query: Object.create({ text: 'x' }) });
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 41; i++) wide[`k${i}`] = 1;
    refused('savesphere.query.evaluate', { query: { source: wide } });
  });

  it('survives seeded mutation: a request either parses to known keys of the right shape or is refused, and nothing throws', () => {
    let a = 0x1013 >>> 0;
    const rand = (): number => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pool: unknown[] = [
      'v1', '', 'fts', 'hybrid', 'semantic', cursor, 'x'.repeat(2049), 0, 1, 200, 201, -1, NaN, 1.5, Infinity, null, undefined, true, [], {}, ['a'], Symbol('s'), () => 1, 1n, new Uint8Array(2),
      Object.create(null) as object, JSON.parse('{"__proto__":{"viewId":"v1"}}') as object, { filters: [] }, { text: 'x' },
    ];
    const keys = ['viewId', 'savedSearchId', 'collectionId', 'cursor', 'pageSize', 'searchMode', 'query', 'includeDeleted', '__proto__x', 'constructor', 'extra'];
    const methods: SaveSphereAgentMethod[] = ['savesphere.views.evaluate', 'savesphere.savedSearches.evaluate', 'savesphere.collections.members', 'savesphere.query.evaluate', 'savesphere.views.list'];
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
    const allowed: Record<string, string[]> = {
      'savesphere.views.evaluate': ['viewId', 'cursor', 'pageSize', 'searchMode'], 'savesphere.savedSearches.evaluate': ['savedSearchId', 'cursor', 'pageSize', 'searchMode'],
      'savesphere.collections.members': ['collectionId', 'cursor', 'pageSize'], 'savesphere.query.evaluate': ['query', 'searchMode'], 'savesphere.views.list': ['includeDeleted'],
    };
    for (let i = 0; i < 2000; i++) {
      const method = pick(methods);
      const base: Record<string, unknown> = {};
      if (method === 'savesphere.views.evaluate') base['viewId'] = pick(['v1', 'v1', '../x', 5]);
      if (method === 'savesphere.savedSearches.evaluate') base['savedSearchId'] = pick(['s1', 's1', '', null]);
      if (method === 'savesphere.collections.members') base['collectionId'] = pick(['c1', 'c1', 'a b', undefined]);
      if (method === 'savesphere.query.evaluate') base['query'] = pick([{}, { text: 'x' }, [], 'q', { zzz: 1 }]);
      for (let m = 0; m < Math.floor(rand() * 4); m++) base[pick(keys)] = pick(pool);
      let result: { ok: boolean; params?: unknown } | undefined;
      expect(() => { result = parse(method, base); }).not.toThrow();
      if (result!.ok) {
        const params = result!.params as Record<string, unknown>;
        expect(Object.keys(params).every((k) => allowed[method]!.includes(k))).toBe(true);
        if ('pageSize' in params) expect(Number.isSafeInteger(params['pageSize']) && (params['pageSize'] as number) >= 1 && (params['pageSize'] as number) <= 200).toBe(true);
        if ('searchMode' in params) expect(['fts', 'hybrid', 'semantic']).toContain(params['searchMode']);
        if ('cursor' in params && params['cursor'] !== null) expect(typeof params['cursor'] === 'string' && (params['cursor'] as string).length <= 2048).toBe(true);
      }
    }
  });
});

describe('the graph parameters (Milestone 1103)', () => {
  it('accepts the documented shapes', () => {
    expect(ok('savesphere.graph.local', { itemId: 'n1' })).toEqual({ itemId: 'n1' });
    expect(ok('savesphere.graph.local', { itemId: 'n1', depth: 3 })).toEqual({ itemId: 'n1', depth: 3 });
    expect(ok('savesphere.graph.global', {})).toEqual({});
    const query = { types: ['note'], tags: ['a b'], collectionIds: ['c1'], expand: ['unfiled', 'other'], from: '2026-01-01', to: '2026-12-31', q: 'x', showOrphans: false };
    expect(ok('savesphere.graph.global', query)).toEqual(query);
  });

  it('refuses hostile values', () => {
    for (const value of [{ itemId: '../x' }, { itemId: 'n1', depth: 0 }, { itemId: 'n1', depth: 4 }, { itemId: 'n1', depth: 1.5 }, { itemId: 'n1', depth: '2' }, { depth: 1 }]) refused('savesphere.graph.local', value);
    for (const value of [
      { types: 'note' }, { types: [1] }, { types: [''] }, { tags: ['x'.repeat(129)] }, { collectionIds: ['../x'] }, { expand: ['cluster:x'] }, { expand: Array.from({ length: 201 }, (_, i) => `c${i}`) },
      { from: 5 }, { to: 'x'.repeat(41) }, { q: 'x'.repeat(257) }, { showOrphans: 'true' }, { limit: 1 }, { orphans: true },
    ]) refused('savesphere.graph.global', value);
  });
});

describe('a PDF annotation layer and a canvas created on the device (Milestone 1104)', () => {
  const layer = `pdf-annotations:att1:${'a'.repeat(64)}`;

  it('reads and appends a layer, takes no derived data for it, and refuses anything but the exact shape', () => {
    expect(ok('savesphere.doc.read', { itemId: 'n1', docId: layer })).toEqual({ itemId: 'n1', docId: layer });
    expect(ok('savesphere.doc.append', { itemId: 'n1', docId: layer, update: b64(3) })).toMatchObject({ docId: layer });
    refused('savesphere.doc.append', { itemId: 'n1', docId: layer, update: b64(3), derived: { passages: [], links: [] } });
    refused('savesphere.doc.setDerived', { itemId: 'n1', docId: layer, derived: { passages: [], links: [] } });
    for (const docId of [`pdf-annotations:att1:${'A'.repeat(64)}`, `pdf-annotations:att1:${'a'.repeat(63)}`, `pdf-annotations:../x:${'a'.repeat(64)}`, `${layer}x`, `${layer}\n`, `pdf-annotations::${'a'.repeat(64)}`]) {
      refused('savesphere.doc.read', { itemId: 'n1', docId });
    }
  });

  it('asks for a layer by two ids only, and creates a note, task or canvas and nothing else', () => {
    expect(ok('savesphere.annotations.ensure', { itemId: 'n1', attachmentId: 'a1' })).toEqual({ itemId: 'n1', attachmentId: 'a1' });
    for (const value of [{ itemId: 'n1' }, { itemId: 'n1', attachmentId: '../x' }, { itemId: 'n1', attachmentId: 'a1', path: 'C:/x' }]) refused('savesphere.annotations.ensure', value);
    expect(ok('savesphere.items.create', { type: 'canvas' })).toEqual({ type: 'canvas' });
    for (const type of ['file', 'vault-login', 'journal']) refused('savesphere.items.create', { type });
  });
});
