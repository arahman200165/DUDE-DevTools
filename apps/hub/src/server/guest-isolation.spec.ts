import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createGuestStore } from '../auth/guest/guest-store.js';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import type { BlobStore } from '../blobs/blob-store.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { createNotesServices } from '../savesphere/index.js';
import { createShareService } from '../savesphere/sharing/share-service.js';
import { writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import type { ApiResult } from './auth-test-helpers.js';
import { untarred } from './guest-sweep-test-helpers.js';
import { GUEST_AUDIT_ROWS_PER_HOUR } from './routes/guest-content.js';
import { CROSS_SITE_NAVIGATION, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub } from './oidc-test-helpers.js';
import { tempDir } from './test-helpers.js';

/**
 * What a guest is being sent stops when their access does, and a guest cannot fill the audit log (32-SS6, Milestone 1060, PD-270, PD-281). The blob store is wrapped so that a change can be made after
 * the first half of a file has gone out.
 */
const FRIEND: FakeAccount = { sub: 'google-sub-friend', email: 'friend@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };

const open: Array<() => Promise<void>> = [];
afterEach(async () => { while (open.length > 0) await open.pop()!(); });

async function start() {
  const paths = ensureLayout(tempDir('hub-guest-isolation-'));
  const stored = createLocalBlobStore(paths);
  /** Runs once, between the two halves of the next file that is read. */
  let pending: (() => void) | undefined;
  const blobs: BlobStore = {
    ...stored,
    async open(sha, range) {
      const inner = await stored.open(sha, range);
      return Readable.from((async function* () {
        const parts: Buffer[] = [];
        for await (const part of inner) parts.push(part as Buffer);
        const whole = Buffer.concat(parts);
        yield whole.subarray(0, whole.length >> 1);
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        const change = pending;
        pending = undefined;
        change?.();
        yield whole.subarray(whole.length >> 1);
      })(), { objectMode: false, highWaterMark: 1 });
    },
  };
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const db = sdb.db;
  let h!: OidcHub;
  const now = (): number => h.clock.t;
  const notes = createNotesServices({ db, now });
  h = await startOidcHub({ hub: { saveSphereSharing: { db }, saveSphereNotes: { services: notes, blobs }, rateLimit: { flood: OPEN, guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN } } });
  open.push(async () => { await h.close(); sdb.close(); });
  const store = createGuestStore({ db: h.hub.hub.db, now });
  const shares = createShareService(notes.ctx, { isLiveGuest: () => true });
  writeSharingSettings(db, { enabled: true, paused: false, aiGuestDefault: 'read' }, now());

  const stamp = '2026-03-01T00:00:00.000Z';
  const item = (id: string, updatedAt = stamp): void => { db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'file', ?, ?, ?)").run(id, id, stamp, updatedAt); };
  const content = randomBytes(256 * 1024);
  const file = await stored.put(content);
  db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, ?, ?)').run(file.sha256, file.size, stamp);
  const attach = (id: string, itemId: string): void => {
    db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, ?, 'application/zip', ?, 'attachment', ?)").run(id, itemId, file.sha256, `${id}.zip`, file.size, stamp);
  };
  db.prepare("INSERT INTO collections(id, name, created_at, updated_at) VALUES('book', 'Book', ?, ?)").run(stamp, stamp);
  // Newest change first: `first` leads a share export.
  item('first', '2026-03-02T00:00:00.000Z');
  item('second');
  for (const id of ['first', 'second']) {
    attach(`file-${id}`, id);
    db.prepare("INSERT INTO collection_members(collection_id, item_id, added_at) VALUES('book', ?, ?)").run(id, stamp);
  }

  const created = store.createInvite({ email: FRIEND.email!, shareId: 'unused', ownerId: h.ownerId });
  if (created.status !== 'ok') throw new Error(created.status);
  const guestId = created.guest.guestId;
  const begin = await h.call('POST', '/guest/invite/start', { body: { inviteToken: created.token } });
  const binding = /__Host-dude_gflow_[0-9a-f]{16}=[^;]+/.exec([begin.raw.headers['set-cookie'] ?? []].flat().join('\n'))![0];
  const url = new URL(h.idp.authorize(begin.json.authorizationUrl, { account: FRIEND }).callbackUrl);
  const callback = await h.call('GET', `${url.pathname.replace('/api/v1', '')}${url.search}`, { headers: { ...CROSS_SITE_NAVIGATION, cookie: binding } });
  const cookie = /__Host-dude_guest=([^;]+)/.exec([callback.raw.headers['set-cookie'] ?? []].flat().join('\n'))![1]!;
  const share = shares.create({ target: { kind: 'notebook', id: 'book' }, capabilities: ['download'], memberGuestIds: [guestId] }, OWNER).id;

  const get = (path: string): Promise<ApiResult> => h.call('GET', path, { headers: { cookie: `__Host-dude_guest=${cookie}` } });
  /** The answer's bytes when it arrived whole with a 200, else null (cut off, or refused). */
  const whole = async (path: string): Promise<Buffer | null> => {
    try {
      const res = await get(path);
      return res.status === 200 ? res.raw.bytes! : null;
    } catch {
      return null;
    }
  };
  const rows = (event: string): number => Number((h.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE event = ?').get(event) as { n: number }).n);
  return { h, db, sdb, store, shares, share, guestId, content, item, attach, get, whole, rows, during: (change: () => void) => { pending = change; } };
}

type World = Awaited<ReturnType<typeof start>>;

const CHANGES: ReadonlyArray<readonly [string, (w: World) => void]> = [
  ['sharing is paused', (w) => writeSharingSettings(w.db, { enabled: true, paused: true, aiGuestDefault: 'read' }, w.h.clock.t)],
  ['the guest is removed', (w) => { w.store.revokeGuest(w.guestId, { ownerId: w.h.ownerId }); }],
  ['the session is ended', (w) => { w.store.revokeAllSessions(w.guestId, { ownerId: w.h.ownerId }); }],
  ['the share is revoked', (w) => { w.shares.revoke(w.share, OWNER); }],
  ['the guest is taken out of the share', (w) => { w.shares.removeMembers(w.share, [w.guestId], OWNER); }],
  ['download is taken away', (w) => { w.shares.update(w.share, { basedOnRevision: 1, capabilities: [] }, OWNER); }],
  ['the item is moved out', (w) => { w.db.prepare("DELETE FROM collection_members WHERE item_id = 'first'").run(); }],
];

const ROUTES: ReadonlyArray<readonly [string, (w: World) => string]> = [
  ['a file download', () => '/guest/items/first/attachments/file-first'],
  ['an item export', () => '/guest/items/first/export'],
  ['a share export', (w) => `/guest/shares/${w.share}/export`],
];

describe('an answer being sent when access ends', () => {
  it('arrives whole while nothing changes', async () => {
    const w = await start();
    w.during(() => undefined);
    expect((await w.whole('/guest/items/first/attachments/file-first'))?.equals(w.content)).toBe(true);
    for (const path of ['/guest/items/first/export', `/guest/shares/${w.share}/export`]) {
      w.during(() => undefined);
      expect(untarred((await w.whole(path))!).get('originals/file-first.zip')?.equals(w.content), path).toBe(true);
    }
  });

  for (const [route, path] of ROUTES) {
    for (const [name, change] of CHANGES) {
      it(`cuts ${route} when ${name}`, async () => {
        const w = await start();
        w.during(() => change(w));
        expect(await w.whole(path(w))).toBeNull();
      });
    }
  }

  it('cuts a share export before an item that left the share after it started', async () => {
    const w = await start();
    w.during(() => { w.db.prepare("DELETE FROM collection_members WHERE item_id = 'second'").run(); });
    expect(await w.whole(`/guest/shares/${w.share}/export`)).toBeNull();
  });
});

describe('download and export audit rows', () => {
  it('are bounded per guest and hour, with one marker row, however many things are asked for', async () => {
    const w = await start();
    const files = GUEST_AUDIT_ROWS_PER_HOUR + 10;
    for (let i = 0; i < files; i += 1) w.attach(`many-${i}`, 'first');
    for (let i = 0; i < files; i += 1) expect((await w.get(`/guest/items/first/attachments/many-${i}`)).status).toBe(200);
    expect((await w.get('/guest/items/first/export')).status).toBe(200);
    expect([w.rows('guest.downloaded'), w.rows('guest.exported'), w.rows('guest.audit-limited')]).toEqual([GUEST_AUDIT_ROWS_PER_HOUR, 0, 1]);
    w.h.clock.t += 60 * 60_000;
    expect((await w.get('/guest/items/first/attachments/many-0')).status).toBe(200);
    expect([w.rows('guest.downloaded'), w.rows('guest.audit-limited')]).toEqual([GUEST_AUDIT_ROWS_PER_HOUR + 1, 1]);
  });
});
