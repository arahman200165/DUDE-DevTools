import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transaction } from '@dude-devtools/sqlite-store';
import { createGuestStore } from '../auth/guest/guest-store.js';
import type { GuestStore } from '../auth/guest/guest-store.js';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { createNotesServices } from '../savesphere/index.js';
import type { NotesServices } from '../savesphere/index.js';
import { createShareService } from '../savesphere/sharing/share-service.js';
import type { CreateShareInput, ShareService } from '../savesphere/sharing/share-service.js';
import { writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import { memoryMachineKeys } from '../savesphere/vault/vault-fixture.js';
import { createVaultService } from '../savesphere/vault/vault-service.js';
import type { ApiResult } from './auth-test-helpers.js';
import { GUEST_ROUTE_SWEEP } from './guest-sweep-test-helpers.js';
import type { SweepRequest, SweepWorld } from './guest-sweep-test-helpers.js';
import { CROSS_SITE_NAVIGATION, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub } from './oidc-test-helpers.js';
import { tempDir } from './test-helpers.js';

/**
 * The guest leak suite (32-SS6, Milestone 1056, PD-270, PD-271, PD-273). One library holds shared and unshared content, several share shapes for two guests and marker strings everywhere a guest must not
 * reach. Every route under `/api/v1/guest/` is called (`guest-sweep-test-helpers.ts`), and no forbidden string or id may appear in any header, body or cursor. Each string is "forbidden to a guest unless
 * listed as allowed", so a new marker is forbidden by default.
 */
const ANN: FakeAccount = { sub: 'google-sub-ann', email: 'ann@example.com' };
const BOB: FakeAccount = { sub: 'google-sub-bob', email: 'bob@example.com' };
const CAT: FakeAccount = { sub: 'google-sub-cat', email: 'cat@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const MISSING_ITEM = '01900000-0000-7000-8000-00000000dead';

interface Guest {
  id: string;
  cookie: string;
  csrf: string;
}

interface World {
  h: OidcHub;
  sdb: SaveSphereDb;
  store: GuestStore;
  notes: NotesServices;
  shares: ShareService;
  routes: string[];
  ids: Record<string, string>;
  /** Every marker string and id seeded, by a readable key. */
  universe: Map<string, string>;
  ann: Guest;
  bob: Guest;
  cat: Guest;
  inviteToken: string;
  sweepWorld(): SweepWorld;
  call(guest: Guest, request: SweepRequest): Promise<ApiResult>;
  share(input: CreateShareInput): string;
  close(): Promise<void>;
}

async function signInGuest(h: OidcHub, token: string, account: FakeAccount): Promise<{ cookie: string; csrf: string }> {
  const start = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
  const binding = /__Host-dude_gflow_[0-9a-f]{16}=[^;]+/.exec([start.raw.headers['set-cookie'] ?? []].flat().join('\n'))?.[0] ?? '';
  const url = new URL(h.idp.authorize(start.json.authorizationUrl, { account }).callbackUrl);
  const callback = await h.call('GET', `${url.pathname.replace('/api/v1', '')}${url.search}`, { headers: { ...CROSS_SITE_NAVIGATION, cookie: binding } });
  const cookie = /__Host-dude_guest=([^;]+)/.exec([callback.raw.headers['set-cookie'] ?? []].flat().join('\n'))?.[1] ?? '';
  const session = await h.call('GET', '/guest/session', { headers: { cookie: `__Host-dude_guest=${cookie}` } });
  return { cookie, csrf: session.json.csrfToken };
}

async function seed(): Promise<World> {
  const opened = openSaveSphereDb(ensureLayout(tempDir('hub-guest-leak-')));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const db = sdb.db;
  const routes: string[] = [];
  const h = await startOidcHub({
    hub: {
      saveSphereSharing: { db },
      rateLimit: { flood: OPEN, guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN },
      configure: (app) => { app.addHook('onRoute', (route) => { for (const method of [route.method].flat()) if (route.url.startsWith('/api/v1/guest/')) routes.push(`${method === 'HEAD' ? 'GET' : method} ${route.url}`); }); },
    },
  });
  const now = (): number => h.clock.t;
  const store = createGuestStore({ db: h.hub.hub.db, now });
  const notes = createNotesServices({ db, now });
  const shares = createShareService(notes.ctx, { isLiveGuest: (guestId) => store.listGuests().some((g) => g.guestId === guestId && g.revokedAt === null) });
  writeSharingSettings(db, { enabled: true, paused: false, aiGuestDefault: 'read' }, now());

  const universe = new Map<string, string>();
  const ids: Record<string, string> = {};
  const mark = (key: string): string => {
    const value = `zq-${key}-marker`;
    universe.set(key, value);
    return value;
  };
  const keep = (key: string, id: string): string => {
    ids[key] = id;
    universe.set(`id:${key}`, id);
    return id;
  };
  const notebook = (key: string, parent?: string): string => keep(key, notes.collections.create({ name: mark(key), parentId: parent === undefined ? null : ids[parent]! }, OWNER).id);
  const item = (key: string, options: { type?: string; in?: string[]; tags?: string[] } = {}): string => {
    h.clock.t += 1000;
    return keep(key, notes.items.create({ type: options.type ?? 'note', title: mark(key), collectionIds: (options.in ?? []).map((n) => ids[n]!), tags: (options.tags ?? []).map(mark) }, OWNER).id);
  };

  // Notebooks: the shared root sits under a parent no guest may learn of.
  notebook('parentNb');
  notebook('rootNb', 'parentNb');
  notebook('childNb', 'rootNb');
  notebook('siblingNb', 'parentNb');
  notebook('otherNb');
  notebook('choresNb', 'parentNb');
  notebook('choresSubNb', 'choresNb');
  notebook('trashedNb', 'rootNb');
  notebook('smartNb', 'rootNb');

  item('sharedNote', { in: ['rootNb', 'otherNb'], tags: ['tagShared'] });
  item('sharedSecond', { in: ['rootNb'] });
  item('childNote', { in: ['childNb'] });
  item('childEvent', { type: 'event', in: ['childNb'] });
  item('included');
  item('single', { in: ['otherNb'], tags: ['tagSingle'] });
  item('unshared', { in: ['siblingNb'], tags: ['tagUnshared'] });
  item('unsharedInParent', { in: ['parentNb'] });
  item('journal', { type: 'journal', in: ['rootNb'], tags: ['tagJournal'] });
  item('flashcard', { type: 'flashcard', in: ['rootNb'] });
  item('trashed', { in: ['rootNb'] });
  item('inTrashedNb', { in: ['trashedNb'] });
  item('choreTask', { type: 'task', in: ['choresNb'] });
  item('choreSubTask', { type: 'task', in: ['choresSubNb'] });
  item('choreNote', { in: ['choresNb'] });
  item('bobOnly', { in: ['siblingNb'], tags: ['tagBob'] });
  item('expired');
  item('revoked');
  item('querySubject', { type: 'task' });

  const smartSearch = notes.structure.savedSearches.create({ name: mark('smartSearch') }, OWNER);
  transaction(db, () => notes.structure.savedSearches.link(smartSearch.id, ids['smartNb']!, OWNER));
  keep('search', notes.structure.savedSearches.create({ name: mark('searchName') }, OWNER).id);
  keep('view', notes.structure.views.create({ name: mark('viewName'), kind: 'list' }, OWNER).id);
  notes.items.trash(ids['trashed']!, OWNER);
  notes.collections.trash(ids['trashedNb']!, OWNER);

  // Links, passages, files and fields that are not part of the metadata read model, on shared and unshared items alike.
  notes.links.create({ fromItemId: ids['sharedNote']!, toItemId: ids['unshared']!, kind: 'related', label: mark('linkLabel') });
  db.prepare("INSERT INTO links(id, from_item_id, to_item_id, target_text, kind, label, source, created_at) VALUES('wl-1', ?, ?, ?, 'wikilink', ?, 'wikilink', ?)")
    .run(ids['sharedNote']!, ids['unshared']!, mark('wikilinkTarget'), mark('wikilinkLabel'), new Date(now()).toISOString());
  const passage = db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b1', 'paragraph', ?, 'h')");
  passage.run(ids['sharedNote']!, mark('sharedBody'));
  passage.run(ids['unshared']!, mark('unsharedBody'));
  passage.run(ids['journal']!, mark('journalBody'));
  db.prepare('UPDATE items SET source_meta = ? WHERE id = ?').run(JSON.stringify({ from: mark('sourceMeta') }), ids['sharedNote']!);
  db.prepare("INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, ?)").run('a'.repeat(64), new Date(now()).toISOString());
  const attach = db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, ?, 'text/plain', 1, 'attachment', ?)");
  attach.run('att-1', ids['sharedNote']!, 'a'.repeat(64), mark('sharedAttachment'), new Date(now()).toISOString());
  attach.run('att-2', ids['unshared']!, 'a'.repeat(64), mark('unsharedAttachment'), new Date(now()).toISOString());

  // The vault: its own tables, encrypted; neither its ids nor its titles may ever be answered.
  const vault = createVaultService(notes.ctx, { machineKeys: memoryMachineKeys() });
  vault.create({ actor: OWNER, stepUp: { kind: 'step-up', bindingId: 's', verifiedAt: now() } });
  keep('vaultNote', vault.createItem(OWNER, { type: 'secure-note', title: mark('vaultTitle'), fields: { body: mark('vaultBody') } }).id);
  vault.dispose();

  const invite = (email: string): { token: string; guestId: string } => {
    const made = store.createInvite({ email, shareId: 'share-x', ownerId: h.ownerId });
    if (made.status !== 'ok') throw new Error(made.status);
    return { token: made.token, guestId: made.guest.guestId };
  };
  const signIn = async (account: FakeAccount): Promise<Guest> => {
    const made = invite(account.email!);
    return { id: made.guestId, ...(await signInGuest(h, made.token, account)) };
  };
  const ann = await signIn(ANN);
  const bob = await signIn(BOB);
  const cat = await signIn(CAT);
  keep('bobGuest', bob.id);
  universe.set('bobEmail', BOB.email!);

  const share = (input: CreateShareInput): string => shares.create(input, OWNER).id;
  const members = [ann.id];
  keep('notebookShare', share({ target: { kind: 'notebook', id: ids['rootNb']! }, capabilities: ['comment', 'download'], includedItemIds: [ids['included']!], memberGuestIds: members }));
  keep('itemShare', share({ target: { kind: 'item', id: ids['single']! }, capabilities: ['edit'], memberGuestIds: members }));
  keep('taskShare', share({ target: { kind: 'task-list', source: 'notebook', id: ids['choresNb']! }, capabilities: ['tasks'], memberGuestIds: members }));
  keep('searchShare', share({ target: { kind: 'saved-search', id: ids['search']! }, capabilities: ['comment'], includedItemIds: [ids['querySubject']!], memberGuestIds: members }));
  keep('viewShare', share({ target: { kind: 'view', id: ids['view']! }, capabilities: ['comment'], memberGuestIds: members }));
  keep('viewListShare', share({ target: { kind: 'task-list', source: 'view', id: ids['view']! }, capabilities: ['tasks'], memberGuestIds: members }));
  keep('expiredShare', share({ target: { kind: 'item', id: ids['expired']! }, capabilities: [], expiresAt: new Date(now() + 1000).toISOString(), memberGuestIds: members }));
  keep('revokedShare', share({ target: { kind: 'item', id: ids['revoked']! }, capabilities: [], memberGuestIds: members }));
  shares.revoke(ids['revokedShare']!, OWNER);
  keep('bobShare', share({ target: { kind: 'item', id: ids['bobOnly']! }, capabilities: ['trash'], memberGuestIds: [bob.id] }));
  h.clock.t += 2000; // the short share has expired

  const inviteToken = invite('newcomer@example.com').token;

  const call: World['call'] = (guest, request) => h.call(request.method, request.path, {
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(request.csrf === true ? { csrf: guest.csrf } : {}),
    ...(request.anonymous === true ? {} : { headers: { cookie: `__Host-dude_guest=${guest.cookie}` } }),
  });

  const shareKeys = ['notebookShare', 'itemShare', 'taskShare', 'searchShare', 'viewShare', 'viewListShare', 'expiredShare', 'revokedShare', 'bobShare'];
  return {
    h, sdb, store, notes, shares, routes, ids, universe, ann, bob, cat, inviteToken, call, share,
    sweepWorld: () => ({
      shareIds: shareKeys.map((key) => ids[key]!),
      notebookIds: Object.keys(ids).filter((key) => key.endsWith('Nb')).map((key) => ids[key]!),
      itemIds: [...(db.prepare('SELECT id FROM items').all() as unknown as Array<{ id: string }>).map((r) => r.id), ids['vaultNote']!, MISSING_ITEM],
      inviteToken,
    }),
    close: async () => { await h.close(); sdb.close(); },
  };
}

/** What each guest may be told. Everything else seeded is forbidden to them. */
const ALLOWED: Record<'ann' | 'bob' | 'cat', readonly string[]> = {
  ann: [
    'rootNb', 'childNb', 'choresNb',
    'sharedNote', 'sharedSecond', 'childNote', 'childEvent', 'included', 'single', 'choreTask', 'choreSubTask',
    'tagShared', 'tagSingle',
    ...['rootNb', 'childNb', 'choresNb', 'sharedNote', 'sharedSecond', 'childNote', 'childEvent', 'included', 'single', 'choreTask', 'choreSubTask', 'notebookShare', 'itemShare', 'taskShare'].map((key) => `id:${key}`),
  ],
  bob: ['bobOnly', 'tagBob', 'id:bobOnly', 'id:bobShare', 'id:bobGuest', 'bobEmail'],
  cat: [],
};

const forbiddenFor = (w: World, who: keyof typeof ALLOWED): Array<[string, string]> => [...w.universe].filter(([key]) => !ALLOWED[who].includes(key));

/** Headers and body as sent, plus what any cursor in the body decodes to. Lower-cased: tag names are stored case-folded. */
function seen(res: ApiResult): string {
  const cursor = typeof res.json?.nextCursor === 'string' ? Buffer.from(res.json.nextCursor, 'base64url').toString('utf8') : '';
  return `${JSON.stringify(res.raw.headers)}\n${res.raw.body}\n${cursor}`.toLowerCase();
}

function expectNothingForbidden(res: ApiResult, forbidden: Array<[string, string]>, where: string): void {
  const text = seen(res);
  const leaked = forbidden.filter(([, value]) => text.includes(value.toLowerCase())).map(([key]) => key);
  expect(leaked, `${where} answered ${res.status}`).toEqual([]);
}

/** Calls every swept route as `guest`, following cursors, and returns the answers. */
async function sweep(w: World, guest: Guest): Promise<Array<{ route: string; request: SweepRequest; res: ApiResult }>> {
  const world = w.sweepWorld();
  const answers: Array<{ route: string; request: SweepRequest; res: ApiResult }> = [];
  const entries = Object.entries(GUEST_ROUTE_SWEEP).sort(([, a], [, b]) => Number(a.endsSession === true) - Number(b.endsSession === true));
  for (const [route, entry] of entries) {
    for (const request of entry.requests(world)) {
      let next: SweepRequest | undefined = request;
      for (let page = 0; next !== undefined && page < 100; page += 1) {
        const res: ApiResult = await w.call(guest, next);
        answers.push({ route, request: next, res });
        const cursor: unknown = res.json?.nextCursor;
        next = typeof cursor === 'string' ? { ...request, path: `${request.path}${request.path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` } : undefined;
      }
    }
  }
  return answers;
}

const titlesOf = (res: ApiResult): string[] => (res.json.items as Array<{ title: string }>).map((i) => i.title.slice(3, -'-marker'.length)).sort();
const get = (w: World, guest: Guest, path: string): Promise<ApiResult> => w.call(guest, { method: 'GET', path });

describe('guest leak sweep', () => {
  let w: World;
  beforeAll(async () => { w = await seed(); }, 60_000);
  afterAll(async () => { await w.close(); });

  it('covers every registered guest route, and lists no route that is not registered', () => {
    expect([...new Set(w.routes)].sort()).toEqual(Object.keys(GUEST_ROUTE_SWEEP).sort());
  });

  it.each(['ann', 'bob', 'cat'] as const)('answers nothing %s was not given, on any route', async (who) => {
    // A fresh session each time: the sweep ends with sign-out.
    const guest = w[who];
    const session = w.store.createSession(guest.id);
    const fresh: Guest = { id: guest.id, cookie: session.token, csrf: session.csrfToken };
    const forbidden = forbiddenFor(w, who);
    const answers = await sweep(w, fresh);
    for (const { route, request, res } of answers) {
      expect(res.status, `${route} ${request.path}`).toBeLessThan(500);
      expectNothingForbidden(res, forbidden, `${request.method} ${request.path}`);
      if (request.path.startsWith('/guest/') && res.status !== 429) expect(res.raw.headers['cache-control'], request.path).toBe('no-store');
    }
    // Not vacuous: every route answered successfully at least once (cat has no share to open).
    const succeeded = new Set(answers.filter((a) => a.res.status === 200).map((a) => a.route));
    const expected = Object.keys(GUEST_ROUTE_SWEEP).filter((route) => who !== 'cat' || !/:shareId|:itemId/.test(route));
    expect([...succeeded].sort()).toEqual(expected.sort());
  }, 120_000);

  it('gives ann exactly the three shares that reach something, with only the shared names', async () => {
    const res = await get(w, w.ann, '/guest/shares');
    expect(res.json.shares).toEqual([
      { shareId: w.ids['notebookShare'], kind: 'notebook', title: 'zq-rootNb-marker', capabilities: ['comment', 'download'], expiresAt: null },
      { shareId: w.ids['itemShare'], kind: 'item', title: 'zq-single-marker', capabilities: ['edit'], expiresAt: null },
      { shareId: w.ids['taskShare'], kind: 'task-list', title: 'zq-choresNb-marker', capabilities: ['tasks'], expiresAt: null },
    ]);
  });

  it('lists a notebook share with its nested notebooks and nothing above the shared root', async () => {
    const res = await get(w, w.ann, `/guest/shares/${w.ids['notebookShare']}`);
    expect(res.json.notebooks).toEqual([
      { id: w.ids['rootNb'], name: 'zq-rootNb-marker', parentId: null },
      { id: w.ids['childNb'], name: 'zq-childNb-marker', parentId: w.ids['rootNb'] },
    ]);
    const base = `/guest/shares/${w.ids['notebookShare']}/items`;
    expect(titlesOf(await get(w, w.ann, base))).toEqual(['childEvent', 'childNote', 'included', 'sharedNote', 'sharedSecond']);
    expect(titlesOf(await get(w, w.ann, `${base}?notebookId=${w.ids['childNb']}`))).toEqual(['childEvent', 'childNote']);
    for (const hidden of ['parentNb', 'siblingNb', 'otherNb', 'trashedNb', 'smartNb']) expect((await get(w, w.ann, `${base}?notebookId=${w.ids[hidden]}`)).status, hidden).toBe(404);
  });

  it('pages newest first without repeating or skipping', async () => {
    const base = `/guest/shares/${w.ids['notebookShare']}/items`;
    const all = (await get(w, w.ann, base)).json.items.map((i: { id: string }) => i.id);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const res: ApiResult = await get(w, w.ann, `${base}?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`);
      paged.push(...res.json.items.map((i: { id: string }) => i.id));
      cursor = res.json.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual(all);
    expect(new Set(paged).size).toBe(5);
  });

  it('shows a task list as its tasks and the list name only', async () => {
    const res = await get(w, w.ann, `/guest/shares/${w.ids['taskShare']}`);
    expect(res.json.notebooks).toEqual([{ id: w.ids['choresNb'], name: 'zq-choresNb-marker', parentId: null }]);
    expect(titlesOf(await get(w, w.ann, `/guest/shares/${w.ids['taskShare']}/items`))).toEqual(['choreSubTask', 'choreTask']);
    expect((await get(w, w.ann, `/guest/items/${w.ids['choreNote']}`)).status).toBe(404);
  });

  it('answers item detail with its tags, its shared notebooks and its own capabilities', async () => {
    const shared = await get(w, w.ann, `/guest/items/${w.ids['sharedNote']}`);
    expect(shared.json.item).toEqual({
      id: w.ids['sharedNote'], type: 'note', title: 'zq-sharedNote-marker', createdAt: expect.any(String), updatedAt: expect.any(String),
      capabilities: ['comment', 'download'], tags: ['zq-tagshared-marker'], notebooks: [{ id: w.ids['rootNb'], name: 'zq-rootNb-marker' }],
    });
    const single = await get(w, w.ann, `/guest/items/${w.ids['single']}`);
    expect(single.json.item).toMatchObject({ capabilities: ['edit'], notebooks: [] });
  });

  it('answers the same 404 for unshared, never-shareable, trashed, vault and unknown items', async () => {
    const bodies = new Set<string>();
    for (const id of [...['unshared', 'unsharedInParent', 'journal', 'flashcard', 'trashed', 'inTrashedNb', 'querySubject', 'expired', 'revoked', 'bobOnly', 'vaultNote'].map((key) => w.ids[key]!), MISSING_ITEM]) {
      const res = await get(w, w.ann, `/guest/items/${id}`);
      expect(res.status).toBe(404);
      bodies.add(res.raw.body);
    }
    expect(bodies.size).toBe(1);
  });

  it('refuses an owner session, a bearer and no credential on the read routes', async () => {
    const owner = await w.h.signIn();
    for (const route of Object.keys(GUEST_ROUTE_SWEEP).filter((r) => r.startsWith('GET '))) {
      const path = route.slice('GET /api/v1'.length).replace(':shareId', w.ids['notebookShare']!).replace(':itemId', w.ids['sharedNote']!);
      expect((await w.h.call('GET', path)).status, `anonymous ${path}`).toBe(401);
      expect((await w.h.call('GET', path, { cookie: owner.cookie })).status, `owner ${path}`).toBe(401);
      expect((await w.h.call('GET', path, { headers: { cookie: `__Host-dude_guest=${w.ann.cookie}`, authorization: 'Bearer dob_x' } })).status, `bearer ${path}`).toBe(401);
    }
  });
});

describe('guest access ends on the next request', () => {
  let w: World;
  beforeAll(async () => { w = await seed(); }, 60_000);
  afterAll(async () => { await w.close(); });

  const sharedStatus = async (key = 'sharedNote'): Promise<number> => (await get(w, w.ann, `/guest/items/${w.ids[key]}`)).status;

  it('moves in and out with the notebook membership and the trash', async () => {
    expect(await sharedStatus('childNote')).toBe(200);
    w.notes.collections.removeItem(w.ids['childNb']!, w.ids['childNote']!, OWNER);
    expect(await sharedStatus('childNote')).toBe(404);
    w.notes.collections.addItem(w.ids['childNb']!, w.ids['childNote']!, OWNER);
    w.notes.collections.move(w.ids['childNb']!, w.ids['parentNb']!, OWNER);
    expect(await sharedStatus('childNote')).toBe(404);
    w.notes.collections.move(w.ids['childNb']!, w.ids['rootNb']!, OWNER);
    w.notes.items.trash(w.ids['childNote']!, OWNER);
    expect(await sharedStatus('childNote')).toBe(404);
    w.notes.items.restore(w.ids['childNote']!, OWNER);
    expect(await sharedStatus('childNote')).toBe(200);
  });

  it('drops a share whose notebook or item is in the trash, included items too', async () => {
    w.notes.collections.trash(w.ids['rootNb']!, OWNER);
    expect(await sharedStatus()).toBe(404);
    expect(await sharedStatus('included')).toBe(404);
    expect((await get(w, w.ann, `/guest/shares/${w.ids['notebookShare']}`)).status).toBe(404);
    w.notes.collections.restore(w.ids['rootNb']!, OWNER);
    expect(await sharedStatus()).toBe(200);
  });

  it('follows the included list, the members and the capabilities', async () => {
    expect(await sharedStatus('included')).toBe(200);
    w.shares.removeIncludedItems(w.ids['notebookShare']!, [w.ids['included']!], OWNER);
    expect(await sharedStatus('included')).toBe(404);
    const current = w.shares.get(w.ids['notebookShare']!)!;
    w.shares.update(current.id, { basedOnRevision: current.revision, capabilities: [] }, OWNER);
    expect((await get(w, w.ann, `/guest/items/${w.ids['sharedNote']}`)).json.item.capabilities).toEqual([]);
    w.shares.removeMembers(w.ids['notebookShare']!, [w.ann.id], OWNER);
    expect(await sharedStatus()).toBe(404);
    w.shares.addMembers(w.ids['notebookShare']!, [w.ann.id], OWNER);
    expect(await sharedStatus()).toBe(200);
  });

  it('unites the capabilities of two shares reaching one item, and loses each as it ends', async () => {
    const extra = w.share({ target: { kind: 'item', id: w.ids['sharedNote']! }, capabilities: ['edit'], expiresAt: new Date(w.h.clock.t + 60_000).toISOString(), memberGuestIds: [w.ann.id] });
    const capabilities = async (): Promise<string[]> => (await get(w, w.ann, `/guest/items/${w.ids['sharedNote']}`)).json.item.capabilities;
    expect(await capabilities()).toEqual(['edit']);
    w.h.clock.t += 61_000;
    expect(await capabilities()).toEqual([]);
    expect((await get(w, w.ann, `/guest/shares/${extra}`)).status).toBe(404);
  });

  it('revoking a share, pausing, turning sharing off and revoking the guest each end access at once', async () => {
    w.shares.revoke(w.ids['itemShare']!, OWNER);
    expect(await sharedStatus('single')).toBe(404);
    for (const settings of [{ enabled: true, paused: true }, { enabled: false, paused: false }]) {
      writeSharingSettings(w.sdb.db, { ...settings, aiGuestDefault: 'read' }, w.h.clock.t);
      for (const path of ['/guest/shares', `/guest/shares/${w.ids['notebookShare']}`, `/guest/shares/${w.ids['notebookShare']}/items`, `/guest/items/${w.ids['sharedNote']}`]) {
        const res = await get(w, w.ann, path);
        expect(res.status, path).toBe(403);
        expectNothingForbidden(res, [...w.universe], path);
      }
    }
    writeSharingSettings(w.sdb.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, w.h.clock.t);
    expect(await sharedStatus()).toBe(200);
    w.store.revokeGuest(w.ann.id, { ownerId: w.h.ownerId });
    expect(await sharedStatus()).toBe(401);
  });
});
