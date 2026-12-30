import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewQuery } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import { OWNER, openNotesFixture } from '../notes-fixture.js';
import { createGrantResolver } from './grant-resolver.js';
import { createGuestReadModel } from './guest-read-model.js';
import { createPublicReadModel } from './public-read-model.js';
import { createShareCandidates } from './share-candidates.js';
import { createShareService } from './share-service.js';
import type { CreateShareInput } from './share-service.js';
import { writeSharingSettings } from './sharing-settings.js';

/** Query targets and the items one step away (32-SS6, Milestone 1057, PD-271, PD-273): what the routes cannot reach (damaged and drifted definitions, caching, the owner-only candidate list). */
const open: Array<() => void> = [];
afterEach(() => { while (open.length > 0) open.pop()!(); });

function fixture() {
  const f = openNotesFixture();
  open.push(f.close);
  writeSharingSettings(f.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, f.now());
  const shares = createShareService(f.ctx, { isLiveGuest: () => true });
  const engine = (): typeof f.structure => f.structure;
  const resolver = createGrantResolver({ db: f.db, now: f.now, engine });
  const item = (title: string, options: { type?: string; typeId?: string; tags?: string[]; collectionIds?: string[] } = {}): string => {
    f.advance();
    return f.items.create({ type: 'note', title, ...options }, OWNER).id;
  };
  const share = (target: CreateShareInput['target'], extra: Partial<CreateShareInput> = {}): string => shares.create({ target, capabilities: ['comment'], memberGuestIds: ['g1'], ...extra }, OWNER).id;
  const search = (query: ViewQuery, name = 'search'): string => f.structure.savedSearches.create({ name, query }, OWNER).id;
  const tagged = (tag: string): ViewQuery => ({ filters: [{ mode: 'and', conditions: [{ field: 'tags', op: 'has', value: tag }] }] });
  const reached = (shareId: string): string[] | null => resolver.access('g1').itemIds({ shareId, limit: 100 })?.ids.sort() ?? null;
  return { ...f, shares, resolver, engine, item, share, search, tagged, reached };
}

type Fixture = ReturnType<typeof fixture>;

function typed(f: Fixture) {
  const type = f.structure.types.create({ name: 'Job' }, OWNER);
  const status = f.structure.properties.create({ typeId: type.id, name: 'Status', kind: 'select', config: { options: [{ id: 'open', name: 'Open', color: null }, { id: 'done', name: 'Done', color: null }] } }, OWNER);
  const set = (itemId: string, propertyId: string, value: string | string[]): void => { f.structure.itemProperties.write(itemId, [{ propertyId, value, basedOnRevision: 0 }], OWNER); };
  return { type, status, set };
}

const is = (propertyId: string, value: string): ViewQuery => ({ filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId, op: 'is', value }] }] });

describe('query targets', () => {
  it('reaches the live matches, never a journal, flashcard or trashed one, plus the included items', () => {
    const f = fixture();
    const hit = f.item('hit', { tags: ['q'] });
    f.item('journal', { type: 'journal', tags: ['q'] });
    f.item('card', { type: 'flashcard', tags: ['q'] });
    const gone = f.item('gone', { tags: ['q'] });
    f.items.trash(gone, OWNER);
    const extra = f.item('extra');
    const id = f.share({ kind: 'saved-search', id: f.search(f.tagged('q')) }, { includedItemIds: [extra] });
    expect(f.reached(id)).toEqual([extra, hit].sort());
    const later = f.item('later', { tags: ['q'] });
    expect(f.reached(id)).toEqual([extra, hit, later].sort());
    // A query that asks for the trash still shows a guest nothing from it.
    const trash = f.share({ kind: 'saved-search', id: f.search({ filters: [{ mode: 'and', conditions: [{ field: 'flag', flag: 'trashed', value: true }] }] }, 'bin') });
    expect(f.reached(trash)).toEqual([]);
  });

  it('runs each query at most once per access, and not at all when other shares already give as much', () => {
    const f = fixture();
    const hit = f.item('hit', { tags: ['q'] });
    const other = f.item('other', { tags: ['q'] });
    f.share({ kind: 'saved-search', id: f.search(f.tagged('q')) });
    f.share({ kind: 'item', id: hit }, { capabilities: ['comment', 'edit'] });
    const spy = vi.spyOn(f.structure.queries, 'evaluateMembers');
    const access = f.resolver.access('g1');
    expect(spy).not.toHaveBeenCalled();
    expect(access.item(hit)?.capabilities).toEqual(['comment', 'edit']);
    expect(spy).not.toHaveBeenCalled();
    expect(access.item(other)?.capabilities).toEqual(['comment']);
    access.item(f.item('unmatched'));
    expect(access.can(other, 'comment')).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('unites a query share with a share that gives less', () => {
    const f = fixture();
    const hit = f.item('hit', { tags: ['q'] });
    f.share({ kind: 'item', id: hit }, { capabilities: ['download'] });
    f.share({ kind: 'saved-search', id: f.search(f.tagged('q')) }, { capabilities: ['edit'] });
    expect(f.resolver.access('g1').item(hit)?.capabilities).toEqual(['edit', 'download']);
  });

  it('reaches nothing once a condition would be dropped, where the owner’s own run would match more', () => {
    const f = fixture();
    const { type, status, set } = typed(f);
    const open = f.item('open', { typeId: type.id });
    set(open, status.id, 'open');
    f.item('plain');
    const extra = f.item('extra');
    const searchId = f.search(is(status.id, 'open'));
    const id = f.share({ kind: 'saved-search', id: searchId }, { includedItemIds: [extra] });
    expect(f.reached(id)).toEqual([extra, open].sort());

    f.structure.properties.delete(status.id, OWNER);
    expect(f.structure.queries.evaluateSavedSearch(searchId, {}).rows.length).toBeGreaterThan(1);
    expect(f.reached(id)).toBeNull();
    expect(f.resolver.access('g1').item(extra)).toBeNull();
  });

  it('reaches nothing for a removed select option, a damaged row, an unknown key, or with no engine', () => {
    const f = fixture();
    const { type, status, set } = typed(f);
    const open = f.item('open', { typeId: type.id });
    set(open, status.id, 'open');
    const searchId = f.search(is(status.id, 'done'));
    const id = f.share({ kind: 'saved-search', id: searchId });
    expect(f.reached(id)).toEqual([]);
    f.structure.properties.update(status.id, { config: { options: [{ id: 'open', name: 'Open', color: null }] } }, OWNER);
    expect(f.reached(id)).toBeNull();

    for (const stored of ['{"filter":[]}', '{"filters":{}}', '{"filters":[{"mode":"xor","conditions":[]}]}']) {
      f.db.prepare('UPDATE saved_searches SET query = ? WHERE id = ?').run(stored, searchId);
      expect(f.reached(id), stored).toBeNull();
    }
    f.db.prepare("UPDATE saved_searches SET query = '{}' WHERE id = ?").run(searchId);
    expect(f.reached(id)).toEqual([open]);
    expect(createGuestReadModel({ db: f.db, now: f.now }).shares('g1')).toEqual([]);
  });

  it('follows a view and its source, and ends with either', () => {
    const f = fixture();
    const notebook = f.collections.create({ name: 'nb' }, OWNER).id;
    const inside = f.item('inside', { tags: ['q'], collectionIds: [notebook] });
    f.item('outside', { tags: ['q'] });
    const view = f.structure.views.create({ name: 'view', kind: 'list', source: { kind: 'notebook', id: notebook }, query: f.tagged('q') }, OWNER).id;
    const id = f.share({ kind: 'view', id: view });
    expect(f.reached(id)).toEqual([inside]);
    f.collections.trash(notebook, OWNER);
    expect(f.reached(id)).toBeNull();

    const searchId = f.search(f.tagged('q'));
    const over = f.share({ kind: 'view', id: f.structure.views.create({ name: 'over', kind: 'table', source: { kind: 'saved-search', id: searchId } }, OWNER).id });
    expect(f.reached(over)).toHaveLength(2);
    f.structure.savedSearches.delete(searchId, OWNER);
    expect(f.reached(over)).toBeNull();
  });

  it('names a smart collection by the collection and ends with it', () => {
    const f = fixture();
    const hit = f.item('hit', { tags: ['q'] });
    const collection = f.collections.create({ name: 'Smart one' }, OWNER).id;
    const searchId = f.search(f.tagged('q'), 'the search behind it');
    transaction(f.db, () => f.structure.savedSearches.link(searchId, collection, OWNER));
    const id = f.share({ kind: 'saved-search', id: searchId });
    expect(f.resolver.access('g1').share(id)).toMatchObject({ title: 'Smart one', notebooks: [] });
    expect(f.reached(id)).toEqual([hit]);
    f.collections.trash(collection, OWNER);
    expect(f.reached(id)).toBeNull();
  });

  it('never runs a query for a notebook share: a smart collection nested in it stays hidden, with what is under it', () => {
    const f = fixture();
    const root = f.collections.create({ name: 'root' }, OWNER).id;
    const smart = f.collections.create({ name: 'smart', parentId: root }, OWNER).id;
    const hit = f.item('matched by the smart collection only', { tags: ['q'] });
    transaction(f.db, () => f.structure.savedSearches.link(f.search(f.tagged('q')), smart, OWNER));
    const id = f.share({ kind: 'notebook', id: root });
    const spy = vi.spyOn(f.structure.queries, 'evaluateMembers');
    const access = f.resolver.access('g1');
    expect(access.share(id)?.notebooks.map((n) => n.name)).toEqual(['root']);
    expect(access.item(hit)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('caps the members of both query plans', () => {
    const f = fixture();
    const { type } = typed(f);
    const double = f.structure.properties.create({ typeId: type.id, name: 'Two', kind: 'formula', config: { source: '1 + 1' } }, OWNER);
    for (const title of ['a', 'b', 'c']) f.item(title, { typeId: type.id });
    const formula = { filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: double.id, op: 'eq', value: 2 }] }] };
    for (const raw of [{}, formula]) {
      expect(f.structure.queries.evaluateMembers(raw, 10)).toMatchObject({ truncated: false });
      expect(f.structure.queries.evaluateMembers(raw, 10).ids).toHaveLength(3);
      const capped = f.structure.queries.evaluateMembers(raw, 2);
      expect([capped.ids.length, capped.truncated]).toEqual([2, true]);
    }
  });
});

describe('the items one step away from a proposed target', () => {
  const link = (f: Fixture, id: string, from: string, to: string | null, extra: { text?: string; block?: string } = {}): void => {
    f.db.prepare("INSERT INTO links(id, from_item_id, from_block_id, to_item_id, target_text, kind, source, created_at) VALUES(?, ?, ?, ?, ?, 'wikilink', 'wikilink', ?)")
      .run(id, from, extra.block ?? null, to, extra.text ?? to, new Date(f.now()).toISOString());
  };

  it('lists wikilinks, canvas cards, relations and typed links, and the typed links that name nothing', () => {
    const f = fixture();
    const { type } = typed(f);
    const relation = f.structure.properties.create({ typeId: type.id, name: 'Related', kind: 'relation', config: { targetTypeId: null } }, OWNER);
    const start = f.item('start', { typeId: type.id });
    const wiki = f.item('b wiki');
    const card = f.item('c card');
    const related = f.item('d relation');
    const manual = f.item('e manual');
    const journal = f.item('journal', { type: 'journal' });
    const trashed = f.item('trashed');
    const far = f.item('two steps away');
    link(f, 'l1', start, wiki);
    link(f, 'l2', start, card, { block: 'canvas-card' });
    link(f, 'l3', start, journal);
    link(f, 'l4', start, trashed);
    link(f, 'l5', start, null, { text: 'Nothing by this name' });
    link(f, 'l6', wiki, far);
    f.structure.itemProperties.write(start, [{ propertyId: relation.id, value: [related], basedOnRevision: 0 }], OWNER);
    f.links.create({ fromItemId: start, toItemId: manual, kind: 'related' });
    f.items.trash(trashed, OWNER);

    const candidates = createShareCandidates({ db: f.db, engine: f.engine });
    const found = candidates.list({ target: { kind: 'item', id: start } })!;
    expect(found.items.map((i) => [i.title, i.via])).toEqual([['b wiki', ['wikilink']], ['c card', ['card']], ['d relation', ['relation']], ['e manual', ['link']]]);
    expect(found.unresolved).toEqual([{ fromItemId: start, fromTitle: 'start', text: 'Nothing by this name' }]);
    expect(found.truncated).toBe(false);
    // Included items are reached, so their own links are one step away.
    const next = candidates.list({ target: { kind: 'item', id: start }, includedItemIds: [wiki] })!;
    expect(next.items.map((i) => i.title)).toEqual(['c card', 'd relation', 'e manual', 'two steps away']);
  });

  it('works for notebook and query targets, and answers null for a target that reaches nothing', () => {
    const f = fixture();
    const notebook = f.collections.create({ name: 'nb' }, OWNER).id;
    const inside = f.item('inside', { collectionIds: [notebook], tags: ['q'] });
    const outside = f.item('outside');
    link(f, 'l1', inside, outside);
    const candidates = createShareCandidates({ db: f.db, engine: f.engine });
    for (const target of [{ kind: 'notebook', id: notebook }, { kind: 'saved-search', id: f.search(f.tagged('q')) }] as const) {
      expect(candidates.list({ target })!.items.map((i) => i.itemId)).toEqual([outside]);
    }
    expect(candidates.list({ target: { kind: 'item', id: 'nope' } })).toBeNull();
    expect(candidates.list({ target: { kind: 'view', id: 'nope' } })).toBeNull();
  });
});

describe('bookmark details', () => {
  it('tells a guest a shared bookmark’s address, site and description, and nothing else of its row', () => {
    const f = fixture();
    const id = f.item('page');
    // Only a capture makes a bookmark; the row is what matters here.
    f.db.prepare("UPDATE items SET type = 'bookmark' WHERE id = ?").run(id);
    f.db.prepare("INSERT INTO bookmarks(item_id, url, normalized_url, final_url, site_name, description, fetch_state) VALUES(?, 'https://example.com/a', 'https://example.com/a', 'https://example.com/final', 'Example', 'About', 'done')").run(id);
    f.share({ kind: 'item', id });
    const read = createGuestReadModel({ db: f.db, now: f.now });
    expect(read.item('g1', id)!.bookmark).toEqual({ url: 'https://example.com/a', siteName: 'Example', description: 'About' });
    expect(read.item('g1', f.item('unshared'))).toBeNull();

    // A public link's visitor is told the same three (32-SS6, Milestone 1065).
    f.db.prepare(
      "INSERT INTO public_links(id, target_kind, item_id, token_hash, created_at, updated_at) VALUES('pl1', 'item', ?, ?, '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z')",
    ).run(id, 'a'.repeat(64));
    expect(createPublicReadModel({ db: f.db, now: f.now }).item('pl1', id)!.bookmark).toEqual({ url: 'https://example.com/a', siteName: 'Example', description: 'About' });
  });
});
