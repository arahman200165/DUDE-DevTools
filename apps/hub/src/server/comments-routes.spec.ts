import { createHash } from 'node:crypto';
import { canvasDocId } from '@dude-devtools/savesphere';
import { contentFragment } from '@dude-devtools/savesphere-doc';
import type { ShareCapability } from '@dude-devtools/savesphere';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createGuestStore } from '../auth/guest/guest-store.js';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { createDocStore } from '../savesphere/docs/doc-store.js';
import { createDocHost } from '../savesphere/docs/wire.js';
import { createNotesServices } from '../savesphere/index.js';
import { createShareService } from '../savesphere/sharing/share-service.js';
import { writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import { audit } from '../security/audit.js';
import type { ApiResult } from './auth-test-helpers.js';
import { enrolled } from './device-test-helpers.js';
import { CROSS_SITE_NAVIGATION, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub } from './oidc-test-helpers.js';
import { tempDir } from './test-helpers.js';

/** Comment threads and replies (32-SS6, Milestone 1073, PD-276): who may read and write them, the anchors and the orphaned state, the limits, and what the feed, the audit and a purge hold. */
const FRIEND: FakeAccount = { sub: 'google-sub-friend', email: 'friend@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const AT = '2026-03-01T00:00:00.000Z';

async function start() {
  const paths = ensureLayout(tempDir('hub-comments-'));
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const db = sdb.db;
  let h!: OidcHub;
  const now = (): number => h?.clock.t ?? Date.now();
  const drainAudit = (): void => { if (h !== undefined) drainAuditOutbox(db, h.hub.hub.db, (input) => audit(h.hub.hub.db, input), now); };
  const notes = createNotesServices({ db, now, drainAudit });
  const docs = createDocStore({ db, now, host: createDocHost(notes.ctx, notes.links) });
  h = await startOidcHub({
    hub: { saveSphereDocs: { store: docs }, saveSphereSharing: { db }, saveSphereNotes: { services: notes }, rateLimit: { flood: OPEN, guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN } },
  });
  const store = createGuestStore({ db: h.hub.hub.db, now });
  const shares = createShareService(notes.ctx, { isLiveGuest: () => true });
  writeSharingSettings(db, { enabled: true, paused: false, aiGuestDefault: 'read' }, now());
  const owner = await h.signIn();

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

  const mine = (method: string, path: string, body?: unknown): Promise<ApiResult> =>
    h.call(method, `/savesphere${path}`, { cookie: owner.cookie, csrf: owner.csrf, ...(body === undefined ? {} : { body }) });
  const theirs = (method: string, path: string, body?: unknown): Promise<ApiResult> =>
    h.call(method, `/guest${path}`, { headers, ...(method === 'GET' ? {} : { csrf }), ...(body === undefined ? {} : { body }) });
  const item = (title: string): string => notes.items.create({ type: 'note', title }, OWNER).id;
  const share = (itemId: string, capabilities: ShareCapability[]): string => shares.create({ target: { kind: 'item', id: itemId }, capabilities, memberGuestIds: [guestId] }, OWNER).id;
  const rows = <T = Record<string, unknown>>(sql: string, ...params: string[]): T[] => db.prepare(sql).all(...params) as unknown as T[];
  const close = async (): Promise<void> => { await h.close(); docs.dispose(); sdb.close(); };
  return { h, db, notes, docs, owner, guestId, mine, theirs, item, share, rows, close };
}

type World = Awaited<ReturnType<typeof start>>;

const threads = (itemId: string): string => `/items/${itemId}/comment-threads`;
const onItem = { anchor: { kind: 'item' }, body: 'First' };

/** A note whose one paragraph is `text`, with a way to say where a character is and to delete the lot. */
function write(w: World, itemId: string, text: string) {
  return w.docs.hubEdit(itemId, (doc) => {
    const leaf = new Y.XmlText(text);
    const paragraph = new Y.XmlElement('paragraph');
    contentFragment(doc).insert(0, [paragraph]);
    paragraph.insert(0, [leaf]);
    const at = (index: number): string => Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(leaf, index))).toString('base64');
    return { from: at(text.indexOf('keep')), to: at(text.length) };
  }).result;
}

describe('comment threads', () => {
  let w: World;
  beforeAll(async () => { w = await start(); });
  afterAll(async () => { await w.close(); });

  it('tells a guest without history no quote of words that are gone, orphaned or not', async () => {
    const edited = w.item('Edited under a thread');
    const emptied = w.item('Emptied');
    const kept = w.item('With history');
    w.share(edited, ['comment']);
    w.share(emptied, ['comment']);
    w.share(kept, ['comment', 'history']);
    for (const id of [edited, emptied, kept]) {
      const at = write(w, id, 'before keep these words');
      expect((await w.theirs('POST', threads(id), { anchor: { kind: 'text', ...at }, body: 'On it' })).json.thread.quote).toBe('keep these words');
    }
    // Still anchored, but no longer the same words.
    w.docs.hubEdit(edited, (doc) => {
      const leaf = (contentFragment(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText;
      leaf.delete(leaf.toString().indexOf('these'), 'these '.length);
    });
    for (const id of [emptied, kept]) w.docs.hubEdit(id, (doc) => { contentFragment(doc).delete(0, contentFragment(doc).length); });

    expect((await w.theirs('GET', threads(edited))).json.threads[0]).toMatchObject({ orphaned: false, quote: '' });
    const gone = await w.theirs('GET', threads(emptied));
    expect(gone.json.threads[0]).toMatchObject({ orphaned: true, quote: '' });
    // Every other answer that carries the thread too.
    const reply = await w.theirs('POST', `${threads(emptied)}/${gone.json.threads[0].id}/replies`, { body: 'Where did it go?' });
    expect(reply.json.thread.quote).toBe('');
    expect(reply.raw.body).not.toContain('keep these');
    expect((await w.theirs('GET', threads(kept))).json.threads[0]).toMatchObject({ orphaned: true, quote: 'keep these words' });
    for (const id of [edited, emptied]) expect((await w.mine('GET', threads(id))).json.threads[0].quote).toBe('keep these words');
  });

  it('lets the owner start, answer, resolve, reopen, edit and delete, and keeps rows, feed and audit', async () => {
    const id = w.item('Mine');
    const changed: string[] = [];
    const stop = w.h.hub.app.itemComments.onChange((itemId) => changed.push(itemId));
    const made = await w.mine('POST', threads(id), onItem);
    expect(made.status, made.raw.body).toBe(200);
    const thread = made.json.thread;
    expect(thread).toMatchObject({ itemId: id, anchor: { kind: 'item' }, quote: '', orphaned: false, resolved: null, comments: [{ body: 'First', mine: true, editedAt: null, author: { kind: 'owner' } }] });
    expect(made.raw.body).not.toContain(w.h.ownerId);
    const replied = await w.mine('POST', `${threads(id)}/${thread.id}/replies`, { body: 'Second' });
    expect(replied.json.thread.comments.map((c: { body: string }) => c.body)).toEqual(['First', 'Second']);
    expect((await w.mine('POST', `${threads(id)}/${thread.id}/resolve`)).json.thread.resolved.by.kind).toBe('owner');
    expect((await w.mine('POST', `${threads(id)}/${thread.id}/reopen`)).json.thread.resolved).toBeNull();
    const [first, second] = replied.json.thread.comments as Array<{ id: string }>;
    const edited = await w.mine('PATCH', `/items/${id}/comments/${first!.id}`, { body: 'First again' });
    expect(edited.json.thread.comments[0]).toMatchObject({ body: 'First again' });
    expect(edited.json.thread.comments[0].editedAt).not.toBeNull();
    expect((await w.mine('DELETE', `/items/${id}/comments/${second!.id}`)).json.thread.comments).toHaveLength(1);
    expect((await w.mine('DELETE', `/items/${id}/comments/${first!.id}`)).json.thread).toBeNull();
    expect((await w.mine('GET', threads(id))).json.threads).toEqual([]);
    stop();
    expect(changed.length).toBeGreaterThanOrEqual(7);
    expect(new Set(changed)).toEqual(new Set([id]));

    const feed = w.rows<{ k: string; op: string }>("SELECT entity_kind AS k, op FROM change_feed WHERE entity_kind IN ('comment', 'comment-thread') ORDER BY seq").map((r) => `${r.k}:${r.op}`);
    expect(feed).toContain('comment:upsert');
    expect(feed).toContain('comment:delete');
    expect(feed.at(-1)).toBe('comment-thread:delete');
    const audits = w.h.hub.hub.db.prepare("SELECT event, detail_json AS detail FROM audit_events WHERE event LIKE 'savesphere.comment%'").all() as Array<{ event: string; detail: string }>;
    expect(new Set(audits.map((a) => a.event)).size).toBe(5);
    expect(audits.map((a) => a.detail).join('')).not.toMatch(/First|Second/);
  });

  it('answers 404 for a missing or vault item and refuses a device credential and bad input', async () => {
    const id = w.item('Edges');
    expect((await w.mine('GET', threads('nope'))).status).toBe(404);
    expect((await w.mine('POST', threads('nope'), onItem)).status).toBe(404);
    const { token } = await enrolled(w.h, w.owner);
    expect((await w.h.call('GET', `/savesphere${threads(id)}`, { bearer: token, noOrigin: true })).status).toBe(403);
    for (const body of ['', '   ', 'x'.repeat(10_001)]) expect((await w.mine('POST', threads(id), { anchor: { kind: 'item' }, body })).status, String(body.length)).toBe(400);
    expect((await w.mine('POST', threads(id), { anchor: { kind: 'item' }, body: 'x'.repeat(10_000) })).status).toBe(200);
    for (const anchor of [{ kind: 'item', extra: 1 }, { kind: 'text', from: 'AAAA', to: 'AAAA' }, { kind: 'canvas', elementId: 'a' }, { kind: 'pdf', attachmentId: 'a', page: 0, quads: [] }]) {
      expect((await w.mine('POST', threads(id), { anchor, body: 'x' })).status, JSON.stringify(anchor)).toBe(400);
    }
  });

  it('holds 1,000 comments an item', async () => {
    const id = w.item('Full');
    const thread = (await w.mine('POST', threads(id), onItem)).json.thread;
    const insert = w.db.prepare("INSERT INTO comments(id, thread_id, author_kind, author_id, author_name, body, created_at) VALUES(?, ?, 'owner', 'o', 'Owner', 'x', ?)");
    for (let i = 0; i < 999; i += 1) insert.run(`full-${i}`, thread.id, AT);
    const over = await w.mine('POST', `${threads(id)}/${thread.id}/replies`, { body: 'one too many' });
    expect(over.status).toBe(400);
    expect(over.json.error.reason).toBe('limit-exceeded');
    expect((await w.mine('POST', threads(id), onItem)).status).toBe(400);
  });

  it('lets a guest read with read access and write only with comment, and only their own', async () => {
    const readable = w.item('Readable');
    const open = w.item('Open');
    const hidden = w.item('Hidden');
    w.share(readable, []);
    w.share(open, ['comment']);
    const ownersThread = (await w.mine('POST', threads(open), onItem)).json.thread;
    await w.mine('POST', threads(readable), onItem);
    const hiddenThread = (await w.mine('POST', threads(hidden), onItem)).json.thread;

    const seen = await w.theirs('GET', threads(readable));
    expect(seen.status).toBe(200);
    expect(seen.json.threads[0].comments[0]).toMatchObject({ body: 'First', mine: false, author: { kind: 'owner' } });
    expect((await w.theirs('POST', threads(readable), onItem)).status).toBe(404);
    for (const path of [threads(hidden), threads('nope')]) {
      expect((await w.theirs('GET', path)).status).toBe(404);
      expect((await w.theirs('POST', path, onItem)).status).toBe(404);
    }
    // A thread or comment of another item is not reachable through a shared one.
    expect((await w.theirs('POST', `${threads(open)}/${hiddenThread.id}/replies`, { body: 'x' })).status).toBe(404);
    expect((await w.theirs('PATCH', `/items/${open}/comments/${hiddenThread.comments[0].id}`, { body: 'x' })).status).toBe(404);

    const reply = await w.theirs('POST', `${threads(open)}/${ownersThread.id}/replies`, { body: 'From a guest' });
    expect(reply.status, reply.raw.body).toBe(200);
    const own = reply.json.thread.comments[1];
    expect(own).toMatchObject({ mine: true, author: { kind: 'guest' } });
    expect(own.author.name).not.toContain('@');
    expect(reply.raw.body).not.toContain(w.guestId);
    expect((await w.theirs('PATCH', `/items/${open}/comments/${ownersThread.comments[0].id}`, { body: 'x' })).status).toBe(404);
    expect((await w.theirs('DELETE', `/items/${open}/comments/${ownersThread.comments[0].id}`)).status).toBe(404);
    expect((await w.theirs('PATCH', `/items/${open}/comments/${own.id}`, { body: 'Changed' })).status).toBe(200);
    expect((await w.theirs('POST', `${threads(open)}/${ownersThread.id}/resolve`)).json.thread.resolved.by.kind).toBe('guest');
    expect(w.rows("SELECT action FROM guest_activity WHERE item_id = ?", open)).toEqual([{ action: 'comment' }]);
    // The owner cannot rewrite a guest's comment, but may delete it.
    expect((await w.mine('PATCH', `/items/${open}/comments/${own.id}`, { body: 'x' })).status).toBe(404);
    expect((await w.mine('DELETE', `/items/${open}/comments/${own.id}`)).status).toBe(200);
  });

  it('derives a text quote without link titles, orphans it when the text goes and keeps the quote', async () => {
    const id = w.item('Body');
    const at = write(w, id, 'before keep [[Secret title]] and [[Other|alias]] end');
    const made = await w.mine('POST', threads(id), { anchor: { kind: 'text', ...at }, body: 'About this' });
    expect(made.status, made.raw.body).toBe(200);
    expect(made.json.thread.quote).toBe('keep [link] and alias end');
    w.docs.hubEdit(id, (doc) => { contentFragment(doc).delete(0, contentFragment(doc).length); });
    // The stored row follows the document without anyone reading.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(w.rows('SELECT orphaned FROM comment_threads WHERE item_id = ?', id)).toEqual([{ orphaned: 1 }]);
    expect((await w.mine('GET', threads(id))).json.threads[0]).toMatchObject({ orphaned: true, quote: 'keep [link] and alias end' });
    expect((await w.mine('POST', threads(id), { anchor: { kind: 'text', ...at }, body: 'gone' })).status).toBe(400);
  });

  it('anchors to a PDF of the item and to a canvas element, and follows both', async () => {
    const id = w.item('Files');
    const sha = createHash('sha256').update('pdf').digest('hex');
    w.db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, ?)').run(sha, AT);
    w.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('att-1', ?, ?, 'a.pdf', 'application/pdf', 1, 'attachment', ?)").run(id, sha, AT);
    const anchor = { kind: 'pdf', attachmentId: 'att-1', page: 2, quads: [[0, 0, 1, 0, 0, 1, 1, 1]] };
    const made = await w.mine('POST', threads(id), { anchor: { ...anchor, quote: 'selected words' }, body: 'x' });
    expect(made.json.thread).toMatchObject({ anchor, quote: 'selected words', orphaned: false });
    expect((await w.mine('POST', threads(w.item('Other')), { anchor, body: 'x' })).status).toBe(400);
    const { attachments } = w.notes;
    attachments.trash(id, 'att-1', OWNER);
    expect((await w.mine('GET', threads(id))).json.threads[0]).toMatchObject({ orphaned: true, quote: 'selected words' });
    attachments.restore(id, 'att-1', OWNER);
    expect((await w.mine('GET', threads(id))).json.threads[0].orphaned).toBe(false);

    const canvas = 'canvas-1';
    w.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'canvas', 'Board', ?, ?)").run(canvas, AT, AT);
    const ref = { itemId: canvas, docId: canvasDocId(canvas) };
    w.docs.hubEdit(ref, (doc) => { doc.getMap('elements').set('el-1', new Y.Map()); });
    expect((await w.mine('POST', threads(canvas), { anchor: { kind: 'canvas', elementId: 'el-2' }, body: 'x' })).status).toBe(400);
    expect((await w.mine('POST', threads(canvas), { anchor: { kind: 'canvas', elementId: 'el-1' }, body: 'x' })).status).toBe(200);
    expect((await w.mine('POST', threads(canvas), { anchor: { kind: 'canvas', point: { x: 4, y: -4 } }, body: 'x' })).status).toBe(200);
    w.docs.hubEdit(ref, (doc) => { doc.getMap('elements').delete('el-1'); });
    expect((await w.mine('GET', threads(canvas))).json.threads.map((t: { orphaned: boolean }) => t.orphaned)).toEqual([true, false]);
  });

  it('removes an item\'s comments when the item is purged', async () => {
    const id = w.item('Gone');
    await w.mine('POST', threads(id), onItem);
    w.db.prepare('DELETE FROM items WHERE id = ?').run(id);
    expect(w.rows('SELECT id FROM comment_threads WHERE item_id = ?', id)).toEqual([]);
    expect(w.rows('SELECT c.id FROM comments c LEFT JOIN comment_threads t ON t.id = c.thread_id WHERE t.id IS NULL')).toEqual([]);
  });
});
