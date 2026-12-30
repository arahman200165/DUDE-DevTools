import { createHash } from 'node:crypto';
import { HUB_API_PREFIX } from '@dude-devtools/contracts/hub';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShareCapability } from '@dude-devtools/savesphere';
import { createGuestStore } from '../auth/guest/guest-store.js';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { createAiTriggers } from '../savesphere/ai/pipeline/triggers.js';
import { createDocStore } from '../savesphere/docs/doc-store.js';
import { createDocHost } from '../savesphere/docs/wire.js';
import { createNotesServices } from '../savesphere/index.js';
import { createGuestWriteBudget, GUEST_WRITES_PER_HOUR } from '../savesphere/sharing/guest-actions.js';
import { createShareService } from '../savesphere/sharing/share-service.js';
import { writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import { audit } from '../security/audit.js';
import { createDiskGuard } from '../uploads/disk-guard.js';
import { createUploadService } from '../uploads/upload-service.js';
import type { ApiResult } from './auth-test-helpers.js';
import { CROSS_SITE_NAVIGATION, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub } from './oidc-test-helpers.js';
import { request, tempDir } from './test-helpers.js';

/** What a guest changes outside documents (32-SS6, Milestone 1069, PD-274): each capability, the edges of the share, gentle delete and restore, tags and properties that tell nothing, and uploads with their limits. */
const FRIEND: FakeAccount = { sub: 'google-sub-friend', email: 'friend@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const ALL: ShareCapability[] = ['edit', 'add', 'move', 'trash', 'organize'];

async function start() {
  const paths = ensureLayout(tempDir('hub-guest-write-'));
  const blobs = createLocalBlobStore(paths);
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const db = sdb.db;
  let h!: OidcHub;
  const now = (): number => h?.clock.t ?? Date.now();
  const drainAudit = (): void => { if (h !== undefined) drainAuditOutbox(db, h.hub.hub.db, (input) => audit(h.hub.hub.db, input), now); };
  const notes = createNotesServices({ db, now, drainAudit });
  const uploads = createUploadService({ db, paths, blobs, now, drainAudit, guard: createDiskGuard({ probe: () => null }) });
  const docs = createDocStore({ db, now, host: createDocHost(notes.ctx, notes.links) });
  h = await startOidcHub({
    hub: { saveSphereDocs: { store: docs }, saveSphereSharing: { db }, saveSphereNotes: { services: notes, blobs }, uploads: { service: uploads }, rateLimit: { flood: OPEN, guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN } },
  });
  const store = createGuestStore({ db: h.hub.hub.db, now });
  const shares = createShareService(notes.ctx, { isLiveGuest: () => true });
  writeSharingSettings(db, { enabled: true, paused: false, aiGuestDefault: 'read' }, now());

  const created = store.createInvite({ email: FRIEND.email!, shareId: 'unused', ownerId: h.ownerId });
  if (created.status !== 'ok') throw new Error(created.status);
  const guestId = created.guest.guestId;
  const begin = await h.call('POST', '/guest/invite/start', { body: { inviteToken: created.token } });
  const binding = /__Host-dude_gflow_[0-9a-f]{16}=[^;]+/.exec([begin.raw.headers['set-cookie'] ?? []].flat().join('\n'))![0];
  const url = new URL(h.idp.authorize(begin.json.authorizationUrl, { account: FRIEND }).callbackUrl);
  const callback = await h.call('GET', `${url.pathname.replace('/api/v1', '')}${url.search}`, { headers: { ...CROSS_SITE_NAVIGATION, cookie: binding } });
  const cookie = /__Host-dude_guest=([^;]+)/.exec([callback.raw.headers['set-cookie'] ?? []].flat().join('\n'))![1]!;
  const headers = { cookie: `__Host-dude_guest=${cookie}` };
  const csrf: string = (await h.call('GET', '/guest/session', { headers })).json.csrfToken;

  const call = (method: string, path: string, body?: unknown): Promise<ApiResult> =>
    h.call(method, path, { headers, ...(method === 'GET' ? {} : { csrf }), ...(body === undefined ? {} : { body }) });
  /** The whole resumable upload of a small file, answering its upload id. */
  const upload = async (text: string, name = 'a.txt'): Promise<string> => {
    const bytes = Buffer.from(text);
    const session = await call('POST', '/guest/uploads', { size: bytes.length, name });
    if (session.status !== 201) throw new Error(`upload create ${session.status} ${session.raw.body}`);
    const id: string = session.json.uploadId;
    // The one raw body of the surface: the JSON helper cannot send it.
    const origin = { origin: `https://localhost:${h.hub.port}`, host: `localhost:${h.hub.port}` };
    const chunk = await request(h.hub.port, h.hub.tls.certPem, `${HUB_API_PREFIX}/guest/uploads/${id}/chunks/0`, {
      method: 'PUT', body: text, headers: { ...headers, ...origin, 'content-type': 'application/octet-stream', 'x-dude-csrf': csrf },
    });
    if (chunk.status !== 200) throw new Error(`chunk ${chunk.status} ${chunk.body}`);
    const done = await call('POST', `/guest/uploads/${id}/complete`);
    if (done.status !== 200) throw new Error(`complete ${done.status} ${done.raw.body}`);
    return id;
  };

  const notebook = (name: string, parentId: string | null = null): string => notes.collections.create({ name, parentId }, OWNER).id;
  const item = (title: string, collectionIds: string[] = [], type = 'note', tags: string[] = []): string => notes.items.create({ type, title, collectionIds, tags }, OWNER).id;
  const share = (input: Parameters<typeof shares.create>[0]['target'], capabilities: ShareCapability[]): string => shares.create({ target: input, capabilities, memberGuestIds: [guestId] }, OWNER).id;
  const column = (sql: string, ...params: string[]): unknown[] => (db.prepare(sql).all(...params) as unknown as Array<Record<string, unknown>>).map((row) => Object.values(row)[0]);
  /** An attachment row of an item (the bytes are not needed to register a layer). */
  const file = (itemId: string, id: string, mediaType: string): string => {
    const sha = createHash('sha256').update(id).digest('hex');
    const at = new Date(now()).toISOString();
    db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, ?)').run(sha, at);
    db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'a', ?, 1, 'attachment', ?)").run(id, itemId, sha, mediaType, at);
    return id;
  };
  const close = async (): Promise<void> => { await h.close(); docs.dispose(); sdb.close(); };
  return { h, db, blobs, notes, shares, guestId, csrf, headers, call, upload, notebook, item, share, column, file, close };
}

type World = Awaited<ReturnType<typeof start>>;

describe('a guest with every write capability on one notebook', () => {
  let w: World;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    w = await start();
    ids['root'] = w.notebook('Root');
    ids['child'] = w.notebook('Child', ids['root']);
    ids['outside'] = w.notebook('Outside');
    ids['inside'] = w.item('Inside', [ids['root']!]);
    ids['both'] = w.item('Both', [ids['root']!, ids['outside']!]);
    ids['unshared'] = w.item('Unshared', [ids['outside']!], 'note', ['secret-tag']);
    ids['ownerTrashed'] = w.item('Owner trashed', [ids['root']!]);
    w.notes.items.trash(ids['ownerTrashed']!, OWNER);
    ids['share'] = w.share({ kind: 'notebook', id: ids['root']! }, ALL);
  }, 60_000);
  afterAll(async () => { await w.close(); });

  it('creates items and nested notebooks inside it, as the guest, and nowhere else', async () => {
    const made = await w.call('POST', `/guest/notebooks/${ids['child']}/items`, { type: 'note', title: 'From a friend' });
    expect(made.status).toBe(200);
    expect(made.json.item).toMatchObject({ type: 'note', title: 'From a friend' });
    const id = made.json.item.id as string;
    expect(w.column('SELECT collection_id FROM collection_members WHERE item_id = ?', id)).toEqual([ids['child']]);
    expect(w.column('SELECT DISTINCT guest_id FROM item_revisions WHERE item_id = ?', id)).toEqual([w.guestId]);
    expect(w.notes.items.get(id)).toMatchObject({ inboxAt: null });
    expect(w.h.hub.hub.db.prepare("SELECT actor_kind, actor_id FROM audit_events WHERE event = 'guest.item-created' ORDER BY seq DESC LIMIT 1").get()).toEqual({ actor_kind: 'guest', actor_id: w.guestId });
    expect(w.column('SELECT action FROM guest_activity WHERE item_id = ?', id)).toEqual(['create']);

    const nested = await w.call('POST', `/guest/notebooks/${ids['child']}/notebooks`, { name: 'Ideas' });
    expect(nested.json.notebook).toMatchObject({ name: 'Ideas', parentId: ids['child'] });
    expect((await w.call('PATCH', `/guest/notebooks/${nested.json.notebook.id}`, { name: 'Better ideas' })).json.notebook.name).toBe('Better ideas');
    for (const path of [`/guest/notebooks/${ids['outside']}/items`, '/guest/notebooks/none/items']) expect((await w.call('POST', path, { type: 'note' })).status).toBe(404);
    expect((await w.call('POST', `/guest/notebooks/${ids['outside']}/notebooks`, { name: 'x' })).status).toBe(404);
    // The shared notebook itself is the owner's name.
    expect((await w.call('PATCH', `/guest/notebooks/${ids['root']}`, { name: 'x' })).status).toBe(404);
    expect((await w.call('POST', `/guest/notebooks/${ids['root']}/items`, { type: 'journal' })).status).toBe(400);
  });

  it('renames a shared item, without making an owner link resolve to it', async () => {
    const waiting = w.item('Waiting');
    w.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, target_text, source, created_at) VALUES('l1', ?, NULL, 'wikilink', 'Planted', 'wikilink', '2026-01-01T00:00:00.000Z')").run(waiting);
    expect((await w.call('PATCH', `/guest/items/${ids['inside']}`, { title: 'Planted' })).json.item.title).toBe('Planted');
    expect(w.column("SELECT to_item_id FROM links WHERE id = 'l1'")).toEqual([null]);
    expect((await w.call('PATCH', `/guest/items/${ids['unshared']}`, { title: 'x' })).status).toBe(404);
  });

  it('adds and removes tags, telling nothing about the library’s tags', async () => {
    const known = await w.call('POST', `/guest/items/${ids['inside']}/tags`, { name: 'secret-tag' });
    const fresh = await w.call('POST', `/guest/items/${ids['both']}/tags`, { name: 'brand-new' });
    expect([known.status, known.json]).toEqual([200, { tags: ['secret-tag'] }]);
    expect([fresh.status, fresh.json]).toEqual([200, { tags: ['brand-new'] }]);
    expect((await w.call('POST', `/guest/items/${ids['inside']}/tags/remove`, { name: 'secret-tag' })).json).toEqual({ tags: [] });
    expect((await w.call('POST', `/guest/items/${ids['inside']}/tags`, { name: 'a,b' })).status).toBe(400);
    expect((await w.call('POST', `/guest/items/${ids['unshared']}/tags`, { name: 'x' })).status).toBe(404);
  });

  it('takes a select by name and a relation only to what the guest can read, keeping what they cannot', async () => {
    const define = (name: string, kind: 'select' | 'relation', config = {}): string => w.notes.structure.properties.create({ typeId: 'builtin:note', name, kind, config }, OWNER).id;
    const state = define('State', 'select', { options: [{ id: 'o1', name: 'Open', color: null }] });
    const related = define('Related', 'relation');
    w.notes.structure.itemProperties.write(ids['inside']!, [{ propertyId: related, value: [ids['unshared']!], basedOnRevision: 0 }], OWNER);
    const path = `/guest/items/${ids['inside']}/properties`;
    const listed = await w.call('GET', path);
    expect(listed.raw.body).not.toContain('o1');
    expect(listed.json.properties).toEqual(expect.arrayContaining([
      { propertyId: state, name: 'State', kind: 'select', value: null, options: [], revision: 0 },
      { propertyId: related, name: 'Related', kind: 'relation', value: null, related: [{ private: true }], revision: 1 },
    ]));
    expect((await w.call('PATCH', path, { propertyId: state, value: 'Open', basedOnRevision: 0 })).json.property.value).toBe('Open');
    expect((await w.call('PATCH', path, { propertyId: state, value: 'Closed', basedOnRevision: 1 })).status).toBe(400);
    const set = await w.call('PATCH', path, { propertyId: related, value: [ids['both']], basedOnRevision: 1 });
    expect(set.json.property.related).toEqual([{ itemId: ids['both'], title: 'Both' }, { private: true }]);
    const hidden = await w.call('PATCH', path, { propertyId: related, value: [ids['unshared']], basedOnRevision: 2 });
    const missing = await w.call('PATCH', path, { propertyId: related, value: ['01890000-0000-7000-8000-00000000dead'], basedOnRevision: 2 });
    expect([hidden.status, hidden.raw.body]).toEqual([missing.status, missing.raw.body]);
    expect(hidden.status).toBe(400);
    expect((await w.call('PATCH', path, { propertyId: 'builtin:task:status', value: 'done', basedOnRevision: 0 })).status).toBe(404);
  });

  it('names as select options only those in use on items the guest can read', async () => {
    const tier = w.notes.structure.properties.create({ typeId: 'builtin:note', name: 'Tier', kind: 'multi-select', config: { options: [
      { id: 'seen', name: 'Seen', color: null }, { id: 'hidden', name: 'Hidden', color: null }, { id: 'unused', name: 'Unused', color: null },
    ] } }, OWNER).id;
    w.notes.structure.itemProperties.write(ids['both']!, [{ propertyId: tier, value: ['seen'], basedOnRevision: 0 }], OWNER);
    w.notes.structure.itemProperties.write(ids['unshared']!, [{ propertyId: tier, value: ['hidden'], basedOnRevision: 0 }], OWNER);
    const listed = await w.call('GET', `/guest/items/${ids['inside']}/properties`);
    expect(listed.json.properties.find((p: { propertyId: string }) => p.propertyId === tier).options).toEqual(['Seen']);
    expect(listed.raw.body).not.toContain('Hidden');
  });

  it('moves within the share only', async () => {
    const id = w.item('Mover', [ids['root']!]);
    expect((await w.call('POST', `/guest/items/${id}/move`, { fromNotebookId: ids['root'], toNotebookId: ids['outside'] })).status).toBe(404);
    expect((await w.call('POST', `/guest/items/${ids['both']}/move`, { fromNotebookId: ids['outside'], toNotebookId: ids['child'] })).status).toBe(404);
    expect((await w.call('POST', `/guest/items/${id}/move`, { fromNotebookId: ids['root'], toNotebookId: ids['child'] })).status).toBe(200);
    expect(w.column('SELECT collection_id FROM collection_members WHERE item_id = ?', id)).toEqual([ids['child']]);
  });

  it('deletes gently, and lists and restores what is in the trash', async () => {
    const trashedAt = (id: string): unknown => w.column('SELECT trashed_at FROM items WHERE id = ?', id)[0];
    const first = await w.call('POST', `/guest/items/${ids['both']}/trash`);
    const second = await w.call('POST', `/guest/items/${ids['inside']}/trash`);
    expect([first.status, first.json]).toEqual([second.status, second.json]);
    expect(trashedAt(ids['both']!)).toBeNull();
    expect(w.column('SELECT collection_id FROM collection_members WHERE item_id = ?', ids['both']!)).toEqual([ids['outside']]);
    expect(trashedAt(ids['inside']!)).not.toBeNull();
    expect((await w.call('GET', `/guest/items/${ids['both']}`)).status).toBe(404);
    expect((await w.call('GET', `/guest/items/${ids['inside']}`)).status).toBe(404);

    const list = await w.call('GET', `/guest/shares/${ids['share']}/trash`);
    expect(list.json.items.map((i: { id: string }) => i.id).sort()).toEqual([ids['inside'], ids['ownerTrashed']].sort());
    expect((await w.call('POST', `/guest/items/${ids['ownerTrashed']}/restore`)).status).toBe(200);
    expect((await w.call('POST', `/guest/items/${ids['inside']}/restore`)).status).toBe(200);
    expect(trashedAt(ids['inside']!)).toBeNull();
    expect((await w.call('POST', `/guest/items/${ids['unshared']}/restore`)).status).toBe(404);
  });

  it('adopts only its own completed uploads, once, and never by hash', async () => {
    const id = w.item('With files', [ids['root']!]);
    const mine = await w.upload('guest bytes');
    const attached = await w.call('POST', `/guest/items/${id}/attachments`, { uploadId: mine });
    expect(attached.status).toBe(200);
    expect(attached.json.attachment).toMatchObject({ name: 'a.txt', size: 11 });
    expect(w.column('SELECT guest_id FROM guest_attachments WHERE attachment_id = ?', attached.json.attachment.id)).toEqual([w.guestId]);
    expect((await w.call('POST', `/guest/items/${id}/attachments`, { uploadId: mine })).status).toBe(404);
    const sha = createHash('sha256').update('guest bytes').digest('hex');
    expect((await w.call('POST', `/guest/items/${id}/attachments`, { uploadId: sha })).status).toBe(404);
    w.db.prepare("INSERT INTO uploads(id, state, declared_size, chunk_size, chunk_count, principal_kind, principal_id, created_at, updated_at, expires_at, blob_sha256) VALUES('owner-upload', 'complete', 1, 1, 1, 'owner', 'owner-1', 1, 1, 1, ?)").run(sha);
    expect((await w.call('POST', `/guest/items/${id}/attachments`, { uploadId: 'owner-upload' })).status).toBe(404);
    expect((await w.call('GET', '/guest/uploads/owner-upload')).status).toBe(404);
    expect((await w.call('POST', `/guest/items/${ids['unshared']}/attachments`, { uploadId: await w.upload('other') })).status).toBe(404);
    const audited = w.h.hub.hub.db.prepare("SELECT DISTINCT actor_kind FROM audit_events WHERE event IN ('upload.created', 'upload.completed', 'savesphere.attachment-added')").all();
    expect(audited).toEqual([{ actor_kind: 'guest' }]);

    // A guest's recording starts no AI work.
    const queued: string[] = [];
    const triggers = createAiTriggers({ db: w.db, pipeline: { enqueueItem: () => undefined, enqueueTarget: (kind: string) => { queued.push(kind); }, supersedePending: () => undefined } as never });
    const sound = await w.call('POST', `/guest/items/${id}/attachments`, { uploadId: await w.upload('noise', 'a.mp3') });
    triggers.onAttachmentStored(id, sound.json.attachment.id);
    expect(queued).toEqual([]);
  });

  it('refuses a file over 100 MB and more than 2 GB in all', async () => {
    expect((await w.call('POST', '/guest/uploads', { size: 100 * 1024 * 1024 + 1 })).status).toBe(413);
    const insert = w.db.prepare("INSERT INTO uploads(id, state, declared_size, chunk_size, chunk_count, principal_kind, principal_id, created_at, updated_at, expires_at, completed_at) VALUES(?, 'aborted', ?, 1, 1, 'guest', ?, 1, 1, 1, 1)");
    insert.run('old-big', 2 * 1024 * 1024 * 1024 - 100, w.guestId);
    expect((await w.call('POST', '/guest/uploads', { size: 1000 })).status).toBe(409);
    w.db.prepare("DELETE FROM uploads WHERE id = 'old-big'").run();
    expect((await w.call('POST', '/guest/uploads', { size: 1000 })).status).toBe(201);
  });

  it('needs the CSRF value and the same origin, and takes no owner credential', async () => {
    const path = `/guest/items/${ids['both']}/trash`;
    expect((await w.h.call('POST', path, { headers: w.headers })).status).toBe(403);
    expect((await w.h.call('POST', path, { headers: { ...w.headers, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, csrf: w.csrf })).status).toBe(403);
    const owner = await w.h.signIn();
    expect((await w.h.call('POST', path, { cookie: owner.cookie, csrf: owner.csrf })).status).toBe(401);
  });
});

describe('a guest with less', () => {
  let w: World;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    w = await start();
    ids['book'] = w.notebook('Book');
    ids['chores'] = w.notebook('Chores');
    ids['sub'] = w.notebook('Sub', ids['chores']);
    ids['note'] = w.item('Note', [ids['book']!]);
    ids['file'] = w.item('File', [ids['book']!], 'file');
    ids['single'] = w.item('Single');
    // Everything but the one capability each route needs.
    ids['view'] = w.share({ kind: 'notebook', id: ids['book']! }, ['comment', 'history', 'download', 'search', 'tasks', 'aiText']);
    w.share({ kind: 'task-list', source: 'notebook', id: ids['chores']! } as never, ['add', 'edit', 'move', 'trash', 'tasks']);
    w.share({ kind: 'item', id: ids['single']! }, ['trash']);
  }, 60_000);
  afterAll(async () => { await w.close(); });

  it('is answered as if the thing were not there', async () => {
    const answers = [
      await w.call('POST', `/guest/notebooks/${ids['book']}/items`, { type: 'note' }),
      await w.call('POST', `/guest/notebooks/${ids['book']}/notebooks`, { name: 'x' }),
      await w.call('PATCH', `/guest/items/${ids['note']}`, { title: 'x' }),
      await w.call('POST', `/guest/items/${ids['note']}/trash`),
      await w.call('POST', `/guest/items/${ids['note']}/restore`),
      await w.call('GET', `/guest/shares/${ids['view']}/trash`),
      await w.call('POST', `/guest/items/${ids['note']}/move`, { fromNotebookId: ids['book'], toNotebookId: ids['book'] + 'x' }),
      await w.call('POST', `/guest/items/${ids['note']}/tags`, { name: 'x' }),
      await w.call('GET', `/guest/items/${ids['note']}/properties`),
      await w.call('POST', `/guest/items/${ids['note']}/attachments`, { uploadId: 'none' }),
    ];
    for (const res of answers) expect([res.status, res.json.error.code]).toEqual([404, 'not-found']);
  });

  it('registers no annotation layer without edit', async () => {
    const attachment = w.file(ids['note']!, '01900000-0000-7000-8000-0000000000b1', 'application/pdf');
    expect((await w.call('POST', `/guest/items/${ids['note']}/attachments/${attachment}/annotation-layer`)).status).toBe(404);
    expect(w.column('SELECT doc_id FROM pdf_annotation_layers')).toEqual([]);
  });

  it('adds only tasks to a task list, in its own notebook only', async () => {
    expect((await w.call('POST', `/guest/notebooks/${ids['chores']}/items`, { type: 'task', title: 'Sweep' })).status).toBe(200);
    expect((await w.call('POST', `/guest/notebooks/${ids['chores']}/items`, { type: 'note' })).status).toBe(404);
    expect((await w.call('POST', `/guest/notebooks/${ids['sub']}/items`, { type: 'task' })).status).toBe(404);
    expect((await w.call('POST', `/guest/notebooks/${ids['chores']}/notebooks`, { name: 'x' })).status).toBe(404);
  });

  it('can delete and restore a single shared item', async () => {
    expect((await w.call('POST', `/guest/items/${ids['single']}/trash`)).status).toBe(200);
    expect((await w.call('GET', `/guest/items/${ids['single']}`)).status).toBe(404);
    expect((await w.call('POST', `/guest/items/${ids['single']}/restore`)).status).toBe(200);
    expect((await w.call('GET', `/guest/items/${ids['single']}`)).status).toBe(200);
  });

  it('puts no file on a file item', async () => {
    const id = w.item('Shared file', [ids['chores']!], 'file');
    w.share({ kind: 'item', id }, ['add']);
    expect((await w.call('POST', `/guest/items/${id}/attachments`, { uploadId: await w.upload('x') })).status).toBe(400);
  });

  it('cannot upload with nothing to add to', async () => {
    const other = await start();
    try {
      other.share({ kind: 'item', id: other.item('Read only') }, ['edit']);
      expect((await other.call('POST', '/guest/uploads', { size: 1 })).status).toBe(404);
    } finally {
      await other.close();
    }
  }, 60_000);
});

describe('the annotation layer of a shared PDF', () => {
  let w: World;
  beforeAll(async () => { w = await start(); }, 60_000);
  afterAll(async () => { await w.close(); });

  it('is registered once for a guest who may edit, only for a PDF of that item, and can then be read', async () => {
    const item = w.item('Paper');
    const other = w.item('Other');
    w.share({ kind: 'item', id: item }, ['edit']);
    const pdf = w.file(item, '01900000-0000-7000-8000-0000000000c1', 'application/pdf');
    const image = w.file(item, '01900000-0000-7000-8000-0000000000c2', 'image/png');
    const foreign = w.file(other, '01900000-0000-7000-8000-0000000000c3', 'application/pdf');
    const layer = (attachment: string) => w.call('POST', `/guest/items/${item}/attachments/${attachment}/annotation-layer`);
    for (const attachment of [image, foreign, 'none']) expect((await layer(attachment)).status).toBe(404);
    const first = await layer(pdf);
    expect(first.status).toBe(200);
    expect((await layer(pdf)).json).toEqual(first.json);
    expect(w.column('SELECT doc_id FROM pdf_annotation_layers')).toEqual([first.json.docId]);
    expect(w.column("SELECT action FROM guest_activity WHERE action = 'annotation-layer'")).toHaveLength(1);
    expect((await w.call('GET', `/guest/items/${item}/document?docId=${encodeURIComponent(first.json.docId)}`)).status).toBe(200);
  });
});

describe('what a guest wrote outside documents (Milestone 1076)', () => {
  let w: World;
  beforeAll(async () => { w = await start(); }, 60_000);
  afterAll(async () => { await w.close(); });

  it('marks titles, new names, values and files as the guest\'s, and leaves the owner\'s alone', async () => {
    const book = w.notebook('Book');
    const owned = w.item('Owner title', [book], 'note', ['owner-tag']);
    w.share({ kind: 'notebook', id: book }, [...ALL, 'tasks']);
    const made = (await w.call('POST', `/guest/notebooks/${book}/items`, { type: 'task', title: 'A title the guest typed' })).json.item.id as string;
    await w.call('POST', `/guest/notebooks/${book}/notebooks`, { name: 'Guest notebook' });
    await w.call('POST', `/guest/items/${made}/tags`, { name: 'guest-tag' });
    await w.call('POST', `/guest/items/${made}/tags`, { name: 'owner-tag' });
    const upload = await w.upload('bytes', 'guest file.txt');
    expect((await w.call('POST', `/guest/items/${owned}/attachments`, { uploadId: upload })).status).toBe(200);
    expect(w.column('SELECT title_guest_id FROM items WHERE id = ?', made)).toEqual([w.guestId]);
    expect(w.column('SELECT title_guest_id FROM items WHERE id = ?', owned)).toEqual([null]);
    expect(w.column('SELECT name FROM collections WHERE guest_id IS NOT NULL')).toEqual(['Guest notebook']);
    expect(w.column('SELECT name FROM tags WHERE guest_id IS NOT NULL')).toEqual(['guest-tag']);
    expect(w.column('SELECT guest_id FROM attachments WHERE item_id = ?', owned)).toEqual([w.guestId]);
    // The owner's rewrite takes the title back; keeping the guest's words does not.
    const revision = () => w.notes.items.get(made)!.revision;
    w.notes.items.update(made, { basedOnRevision: revision(), patch: { title: 'A title the guest typed (checked)' } }, OWNER);
    expect(w.column('SELECT title_guest_id FROM items WHERE id = ?', made)).toEqual([w.guestId]);
    w.notes.items.update(made, { basedOnRevision: revision(), patch: { title: 'Mine now' } }, OWNER);
    expect(w.column('SELECT title_guest_id FROM items WHERE id = ?', made)).toEqual([null]);

    expect((await w.call('PATCH', `/guest/items/${made}/task`, { due: '2027-01-02' })).status).toBe(200);
    expect(w.column('SELECT property_id FROM item_properties WHERE item_id = ? AND guest_id IS NOT NULL', made)).toEqual(['builtin:task:due']);
    expect(w.column('SELECT DISTINCT ai_class FROM doc_blocks WHERE item_id = ? AND block_id = ?', made, 'builtin:task:due')).toEqual([1]);
  });
});

describe('the write budget', () => {
  it(`allows ${GUEST_WRITES_PER_HOUR} changes an hour per guest`, () => {
    let at = 0;
    const budget = createGuestWriteBudget(() => at);
    for (let i = 0; i < GUEST_WRITES_PER_HOUR; i += 1) expect(budget.take('a')).toBe(0);
    expect(budget.take('a')).toBe(3600);
    expect(budget.take('b')).toBe(0);
    at = 3600_000;
    expect(budget.take('a')).toBe(0);
  });
});

describe('once a share is revoked', () => {
  it('refuses every write on the next request, a finished upload and a new one included', async () => {
    const w = await start();
    try {
      const root = w.notebook('Root');
      const note = w.item('Note', [root]);
      const task = w.item('Task', [root], 'task');
      const share = w.share({ kind: 'notebook', id: root }, [...ALL, 'comment', 'tasks']);
      const comment = { anchor: { kind: 'item' }, body: 'before' };
      expect((await w.call('POST', `/guest/items/${note}/comment-threads`, comment)).status).toBeLessThan(300);
      const finished = await w.upload('held until the share was gone');
      w.shares.revoke(share, OWNER);
      const attempts: Array<[string, string, unknown?]> = [
        ['POST', `/guest/notebooks/${root}/items`, { type: 'note', title: 'x' }],
        ['POST', `/guest/notebooks/${root}/notebooks`, { name: 'x' }],
        ['PATCH', `/guest/items/${note}`, { title: 'x' }],
        ['POST', `/guest/items/${note}/tags`, { name: 'x' }],
        ['POST', `/guest/items/${note}/trash`],
        ['POST', `/guest/items/${note}/attachments`, { uploadId: finished }],
        ['PATCH', `/guest/items/${task}/task`, { status: 'doing' }],
        ['POST', `/guest/items/${task}/task/complete`],
        ['POST', `/guest/items/${note}/comment-threads`, comment],
        ['GET', `/guest/items/${note}/comment-threads`],
      ];
      for (const [method, path, body] of attempts) expect((await w.call(method, path, body)).status, `${method} ${path}`).toBe(404);
      expect([403, 404]).toContain((await w.call('POST', '/guest/uploads', { size: 1, name: 'y.txt' })).status);
      expect(w.column('SELECT title FROM items WHERE id = ?', note)).toEqual(['Note']);
      expect(w.column('SELECT COUNT(*) FROM attachments WHERE item_id = ?', note)).toEqual([0]);
    } finally {
      await w.close();
    }
  }, 60_000);
});

describe('guest task work', () => {
  let w: World;
  const ids: Record<string, string> = {};
  const set = (itemId: string, key: string, value: string): void => {
    const revision = (w.db.prepare('SELECT revision FROM item_properties WHERE item_id = ? AND property_id = ?').get(itemId, `builtin:task:${key}`) as { revision: number } | undefined)?.revision ?? 0;
    w.notes.structure.itemProperties.write(itemId, [{ propertyId: `builtin:task:${key}`, value, basedOnRevision: revision }], OWNER);
  };
  beforeAll(async () => {
    w = await start();
    ids['chores'] = w.notebook('Chores');
    ids['book'] = w.notebook('Book');
    ids['once'] = w.item('Once', [ids['chores']!], 'task');
    ids['daily'] = w.item('Daily', [ids['chores']!], 'task');
    ids['unworked'] = w.item('Unworked', [ids['book']!], 'task');
    ids['note'] = w.item('Note', [ids['chores']!]);
    ids['unshared'] = w.item('Unshared', [], 'task');
    set(ids['daily']!, 'due', '2026-01-05');
    set(ids['daily']!, 'recurrence', 'FREQ=DAILY');
    ids['list'] = w.share({ kind: 'task-list', source: 'notebook', id: ids['chores']! } as never, ['tasks']);
    ids['view'] = w.share({ kind: 'notebook', id: ids['book']! }, ['edit', 'add', 'organize']);
    w.share({ kind: 'notebook', id: ids['chores']! }, []);
  }, 60_000);
  afterAll(async () => { await w.close(); });

  const rows = async (shareId: string): Promise<Array<{ id: string; task?: unknown }>> => (await w.call('GET', `/guest/shares/${shareId}/items`)).json.items;
  const path = (id: string | undefined): string => `/guest/items/${id}/task`;

  it('tells status, due and priority in the task list', async () => {
    expect((await rows(ids['list']!)).find((row) => row.id === ids['daily'])!.task).toEqual({ status: 'todo', due: '2026-01-05', priority: null });
  });

  it('changes status, due and priority as the guest, and completes and reopens', async () => {
    const changed = await w.call('PATCH', path(ids['once']), { status: 'doing', due: '2027-03-01', priority: 'high' });
    expect([changed.status, changed.json]).toEqual([200, { task: { status: 'doing', due: '2027-03-01', priority: 'high' } }]);
    // The owner's reminders follow the new due.
    expect(w.column('SELECT COUNT(*) FROM reminders WHERE item_id = ?', ids['once']!)[0]).toBeGreaterThan(0);

    expect((await w.call('POST', `${path(ids['once'])}/complete`)).json.task.status).toBe('done');
    expect(w.column('SELECT COUNT(*) FROM task_completions WHERE task_id = ?', ids['once']!)).toEqual([1]);
    expect((await w.call('POST', `${path(ids['once'])}/complete`)).status).toBe(400);
    expect((await w.call('PATCH', path(ids['once']), { status: 'todo' })).json.task.status).toBe('todo');
    expect(w.column("SELECT COUNT(*) FROM item_properties WHERE item_id = ? AND property_id = 'builtin:task:completed_at'", ids['once']!)).toEqual([0]);

    expect(w.column('SELECT action FROM guest_activity WHERE item_id = ? ORDER BY seq', ids['once']!)).toEqual(['task', 'task-complete', 'task']);
    const actors = w.h.hub.hub.db.prepare("SELECT DISTINCT actor_kind, actor_id FROM audit_events WHERE event IN ('savesphere.task-completed', 'guest.item-updated')").all();
    expect(actors).toEqual([{ actor_kind: 'guest', actor_id: w.guestId }]);
  });

  it('advances a recurring task and creates nothing', async () => {
    const count = (): unknown => w.column('SELECT COUNT(*) FROM items')[0];
    const before = count();
    const done = await w.call('POST', `${path(ids['daily'])}/complete`);
    expect(done.json.task).toMatchObject({ status: 'todo' });
    expect(done.json.task.due > '2026-01-05').toBe(true);
    expect(count()).toBe(before);
  });

  it('refuses without the capability, outside the share and for what is not a task', async () => {
    for (const id of [ids['unworked'], ids['unshared']]) {
      expect((await w.call('PATCH', path(id), { status: 'doing' })).status).toBe(404);
      expect((await w.call('POST', `${path(id)}/complete`)).status).toBe(404);
    }
    // Task fields stay out of the property editor.
    expect((await w.call('PATCH', `/guest/items/${ids['unworked']}/properties`, { propertyId: 'builtin:task:status', value: 'done', basedOnRevision: 0 })).status).toBe(404);
    expect((await w.call('PATCH', path(ids['note']), { status: 'doing' })).status).toBe(404);
    expect((await w.call('PATCH', path(ids['once']), { status: 'done' })).status).toBe(400);
    expect((await w.call('PATCH', path(ids['once']), { due: 'soon' })).status).toBe(400);
    expect((await w.call('PATCH', path(ids['once']), {})).status).toBe(400);
    expect((await w.h.call('POST', `${path(ids['once'])}/complete`, { headers: w.headers })).status).toBe(403);
  });
});
