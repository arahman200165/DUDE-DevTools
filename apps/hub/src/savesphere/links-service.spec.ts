import { afterEach, describe, expect, it } from 'vitest';
import { SaveSphereError } from './index.js';
import { OWNER, openNotesFixture } from './notes-fixture.js';

let fx: ReturnType<typeof openNotesFixture>;
afterEach(() => fx?.close());

const fail = (fn: () => unknown): SaveSphereError => {
  try { fn(); } catch (error) { if (error instanceof SaveSphereError) return error; throw error; }
  throw new Error('expected a SaveSphereError');
};

const note = (title: string) => fx.items.create({ type: 'note', title }, OWNER);

describe('links service: typed links', () => {
  it('creates idempotently, edits the label and removes; the system kinds and self links are refused', () => {
    fx = openNotesFixture();
    const a = note('A');
    const b = note('B');
    const link = fx.links.create({ fromItemId: a.id, toItemId: b.id, kind: 'related', label: 'see also' });
    expect(link).toMatchObject({ kind: 'related', source: 'manual', fromItemId: a.id, toItemId: b.id, label: 'see also' });
    expect(fx.links.create({ fromItemId: a.id, toItemId: b.id, kind: 'related', label: 'ignored' }).id).toBe(link.id);
    expect(fx.links.create({ fromItemId: a.id, toItemId: b.id, kind: 'source' }).id).not.toBe(link.id);
    expect(fx.links.updateLabel(link.id, null).label).toBeNull();
    expect(fx.links.remove(link.id)).toBe(true);
    expect(fx.links.remove(link.id)).toBe(false);
    expect(fx.links.get(link.id)).toBeUndefined();
    for (const kind of ['wikilink', 'conflict-of', 'derived-from'] as const) expect(fail(() => fx.links.create({ fromItemId: a.id, toItemId: b.id, kind })).code).toBe('invalid');
    expect(fail(() => fx.links.create({ fromItemId: a.id, toItemId: a.id, kind: 'related' })).code).toBe('invalid');
    expect(fail(() => fx.links.create({ fromItemId: a.id, toItemId: '00000000-0000-7000-8000-000000000000', kind: 'related' })).code).toBe('not-found');
    expect(fail(() => fx.links.create({ fromItemId: a.id, toItemId: b.id, kind: 'related', toBlockId: 'bad id' })).code).toBe('invalid');
    expect(fail(() => fx.links.create({ fromItemId: a.id, toItemId: b.id, kind: 'source', label: '' })).code).toBe('invalid');
  });

  it('writes feed rows (and a tombstone on removal) for manual links', () => {
    fx = openNotesFixture();
    const a = note('A');
    const b = note('B');
    const link = fx.links.create({ fromItemId: a.id, toItemId: b.id, kind: 'related' });
    fx.links.remove(link.id);
    const rows = fx.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'link' AND entity_id = ? ORDER BY seq").all(link.id) as { op: string }[];
    expect(rows.map((row) => row.op)).toEqual(['upsert', 'delete']);
    expect(fx.db.prepare("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'link'").get()).toEqual({ n: 1 });
  });
});

describe('links service: wikilink resolution', () => {
  it('resolves a title case-insensitively, skips the trash and prefers the oldest item of that title', () => {
    fx = openNotesFixture();
    const target = note('Meeting Notes');
    expect(fx.links.resolveTitle('meeting notes')).toBe(target.id);
    expect(fx.links.resolveTitle('  ')).toBeNull();
    expect(fx.links.resolveTitle('Nothing')).toBeNull();
    fx.items.trash(target.id, OWNER);
    expect(fx.links.resolveTitle('Meeting Notes')).toBeNull();
    fx.items.restore(target.id, OWNER);
    fx.advance();
    const twin = note('Meeting Notes');
    expect(fx.links.resolveTitle('Meeting Notes')).toBe(target.id);
    expect(twin.id).not.toBe(target.id);
  });

  it('parses and resolves wikilink text, with the block id and label', () => {
    fx = openNotesFixture();
    const target = note('Plan');
    expect(fx.links.resolveWikilink('[[Plan#^abc_1|the plan]]')).toMatchObject({ itemId: target.id, token: { title: 'Plan', blockId: 'abc_1', label: 'the plan' } });
    expect(fx.links.resolveWikilink('[[Plan]] and more')).toBeNull();
    expect(fx.links.resolveWikilink('[[Unknown]]')).toMatchObject({ itemId: null });
    expect(fx.links.resolveWikilinksIn('see [[Plan]], [[Ghost]] and \\[[escaped]]').map((r) => [r.token.title, r.itemId])).toEqual([['Plan', target.id], ['Ghost', null]]);
  });

  it('stores an unresolved wikilink with a null target and resolves it when an item with that title is created or renamed', () => {
    fx = openNotesFixture();
    const source = note('Source');
    const result = fx.links.replaceDerivedLinks(source.id, [
      { blockId: 'b1', targetText: 'Future' },
      { blockId: 'b2', targetText: 'Renamed' },
    ]);
    expect(result).toEqual({ added: 2, removed: 0, kept: 0, skipped: 0 });
    const unresolved = () => fx.links.listFrom(source.id).filter((l) => l.toItemId === null).map((l) => l.targetText);
    expect(unresolved()).toEqual(['Future', 'Renamed']);

    const future = note('future');
    expect(fx.links.listFrom(source.id).find((l) => l.targetText === 'Future')).toMatchObject({ toItemId: future.id, source: 'wikilink', kind: 'wikilink', fromBlockId: 'b1' });

    const other = note('Draft');
    fx.items.update(other.id, { basedOnRevision: 1, patch: { title: 'Renamed' } }, OWNER);
    expect(fx.links.listFrom(source.id).find((l) => l.targetText === 'Renamed')!.toItemId).toBe(other.id);
    expect(unresolved()).toEqual([]);
    const feed = fx.db.prepare("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'link' AND op = 'upsert'").get() as { n: number };
    expect(feed.n).toBe(4);
  });

  it('keeps a wikilink to a trashed title unresolved until that item is restored', () => {
    fx = openNotesFixture();
    const source = note('Source');
    const gone = note('Restored');
    fx.items.trash(gone.id, OWNER);
    fx.links.replaceDerivedLinks(source.id, [{ blockId: 'b1', targetText: 'Restored' }]);
    expect(fx.links.listFrom(source.id)[0]!.toItemId).toBeNull();
    fx.items.restore(gone.id, OWNER);
    expect(fx.links.listFrom(source.id)[0]!.toItemId).toBe(gone.id);
  });

  it('does not resolve a link to a second item of the same title', () => {
    fx = openNotesFixture();
    const source = note('Source');
    const first = note('Twin');
    fx.links.replaceDerivedLinks(source.id, [{ blockId: 'b1', targetText: 'twin' }]);
    expect(fx.links.listFrom(source.id)[0]!.toItemId).toBe(first.id);
    fx.advance();
    note('Twin');
    expect(fx.links.listFrom(source.id)[0]!.toItemId).toBe(first.id);
  });
});

describe('links service: derived links', () => {
  it('replaces only the wikilink rows, keeps unchanged links (and their ids), and feeds only real differences', () => {
    fx = openNotesFixture();
    const source = note('Source');
    const one = note('One');
    const two = note('Two');
    const manual = fx.links.create({ fromItemId: source.id, toItemId: one.id, kind: 'related' });
    const first = fx.links.replaceDerivedLinks(source.id, [
      { blockId: 'b1', targetItemId: one.id, targetBlockId: 'tb1', label: 'one' },
      { blockId: 'b2', targetItemId: two.id },
    ]);
    expect(first).toEqual({ added: 2, removed: 0, kept: 0, skipped: 0 });
    const ids = fx.links.listFrom(source.id).filter((l) => l.source === 'wikilink').map((l) => l.id);
    const before = fx.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number };

    expect(fx.links.replaceDerivedLinks(source.id, [
      { blockId: 'b2', targetItemId: two.id },
      { blockId: 'b1', targetItemId: one.id, targetBlockId: 'tb1', label: 'one' },
    ])).toEqual({ added: 0, removed: 0, kept: 2, skipped: 0 });
    expect((fx.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n).toBe(before.n);

    const swap = fx.links.replaceDerivedLinks(source.id, [{ blockId: 'b2', targetItemId: two.id }, { blockId: 'b9', targetItemId: one.id }]);
    expect(swap).toEqual({ added: 1, removed: 1, kept: 1, skipped: 0 });
    const after = fx.links.listFrom(source.id);
    expect(after.find((l) => l.id === manual.id)).toBeDefined();
    expect(after.filter((l) => l.source === 'wikilink').map((l) => l.id)).toContain(ids[1]);
    expect(after.filter((l) => l.source === 'wikilink').map((l) => l.id)).not.toContain(ids[0]);
    expect(fx.links.replaceDerivedLinks(source.id, [])).toMatchObject({ removed: 2 });
    expect(fx.links.listFrom(source.id).map((l) => l.id)).toEqual([manual.id]);
  });

  it('skips targets that do not exist, malformed block ids and duplicates', () => {
    fx = openNotesFixture();
    const source = note('Source');
    const one = note('One');
    const result = fx.links.replaceDerivedLinks(source.id, [
      { blockId: 'b1', targetItemId: one.id },
      { blockId: 'b1', targetItemId: one.id },
      { blockId: 'b2', targetItemId: '00000000-0000-7000-8000-000000000000' },
      { blockId: 'not valid', targetItemId: one.id },
      { blockId: 'b3', targetText: '' },
    ]);
    expect(result).toEqual({ added: 1, removed: 0, kept: 0, skipped: 4 });
    expect(fail(() => fx.links.replaceDerivedLinks('missing', [])).code).toBe('not-found');
  });

  it('refuses to edit or remove a derived link by hand', () => {
    fx = openNotesFixture();
    const source = note('Source');
    const one = note('One');
    fx.links.replaceDerivedLinks(source.id, [{ blockId: 'b1', targetItemId: one.id }]);
    const derived = fx.links.listFrom(source.id)[0]!;
    expect(fail(() => fx.links.remove(derived.id)).code).toBe('invalid');
    expect(fail(() => fx.links.updateLabel(derived.id, 'x')).code).toBe('invalid');
  });
});

describe('links service: backlinks', () => {
  it('lists the sources with their block anchors, filters by target block and hides the trash', () => {
    fx = openNotesFixture();
    const target = note('Target');
    const s1 = note('First source');
    fx.advance();
    const s2 = note('Second source');
    fx.advance();
    fx.links.replaceDerivedLinks(s1.id, [{ blockId: 'src1', targetItemId: target.id, targetBlockId: 'tgt1' }]);
    fx.advance();
    fx.links.replaceDerivedLinks(s2.id, [{ blockId: 'src2', targetItemId: target.id }]);
    fx.advance();
    const manual = fx.links.create({ fromItemId: s2.id, toItemId: target.id, kind: 'source' });

    const all = fx.links.backlinks(target.id).links;
    expect(all.map((l) => [l.fromTitle, l.fromBlockId, l.toBlockId, l.source])).toEqual([
      ['Second source', null, null, 'manual'],
      ['Second source', 'src2', null, 'wikilink'],
      ['First source', 'src1', 'tgt1', 'wikilink'],
    ]);
    expect(all[0]!.linkId).toBe(manual.id);
    expect(fx.links.backlinks(target.id, { blockId: 'tgt1' }).links.map((l) => l.fromItemId)).toEqual([s1.id]);
    fx.items.trash(s1.id, OWNER);
    expect(fx.links.backlinks(target.id).links).toHaveLength(2);
    expect(fx.links.backlinks(target.id, { includeTrashed: true }).links.find((l) => l.fromItemId === s1.id)).toMatchObject({ fromTrashed: true });
    expect(fail(() => fx.links.backlinks(target.id, { blockId: 'bad id' })).code).toBe('invalid');
  });

  it('carries the start of the source block as the passage, and none for a link by hand (Milestone 1096)', () => {
    fx = openNotesFixture();
    const target = note('Target');
    const source = note('Source');
    fx.db.prepare('INSERT INTO doc_blocks (item_id, ordinal, block_id, kind, text, hash) VALUES (?, 0, ?, ?, ?, ?)').run(source.id, 'src1', 'paragraph', 'x'.repeat(300), 'h');
    fx.links.replaceDerivedLinks(source.id, [{ blockId: 'src1', targetItemId: target.id }]);
    expect(fx.links.backlinks(target.id).links[0]!.passage).toBe(`${'x'.repeat(240)}…`);
    fx.links.create({ fromItemId: source.id, toItemId: target.id, kind: 'related' });
    expect(fx.links.backlinks(target.id).links.map((l) => l.passage).filter((p) => p === null)).toHaveLength(1);
  });

  it('pages with a cursor', () => {
    fx = openNotesFixture();
    const target = note('Target');
    const sources = Array.from({ length: 5 }, (_, i) => { fx.advance(); const s = note(`S${i}`); fx.links.create({ fromItemId: s.id, toItemId: target.id, kind: 'related' }); return s; });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = fx.links.backlinks(target.id, { limit: 2, ...(cursor === undefined ? {} : { cursor }) });
      seen.push(...page.links.map((l) => l.fromItemId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(sources.map((s) => s.id).reverse());
  });
});
