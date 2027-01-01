import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PropertyConfig } from '@dude-devtools/savesphere';
import { SAVESPHERE_SHARE_CAPABILITIES } from '@dude-devtools/contracts/hub';
import { createGuestStore } from '../../auth/guest/guest-store.js';
import type { FakeAccount } from '../../auth/oidc/fake-idp.js';
import { createLocalBlobStore } from '../../blobs/local-blob-store.js';
import { ensureLayout } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import { audit } from '../../security/audit.js';
import type { ApiResult } from '../../server/auth-test-helpers.js';
import { GUEST_ROUTE_SWEEP, PUBLIC_ROUTE_SWEEP, untarred } from '../../server/guest-sweep-test-helpers.js';
import type { SweepRequest, SweepWorld } from '../../server/guest-sweep-test-helpers.js';
import { CROSS_SITE_NAVIGATION, startOidcHub } from '../../server/oidc-test-helpers.js';
import type { OidcHub } from '../../server/oidc-test-helpers.js';
import { tempDir } from '../../server/test-helpers.js';
import { addParagraph, addWikilink, replica } from '../docs/doc-test-helpers.js';
import { welcomedGuest } from '../docs/guest-doc-test-client.js';
import { createHubSaveSphere } from '../docs/wire.js';
import type { HubSaveSphere } from '../docs/wire.js';
import { createCommentService } from '../sharing/comment-service.js';
import { createPublicLinkService } from '../sharing/link-service.js';
import { createShareService } from '../sharing/share-service.js';
import { writeSharingSettings } from '../sharing/sharing-settings.js';
import { memoryMachineKeys } from '../vault/vault-fixture.js';

/**
 * THE WHOLE-PHASE GUEST EXIT SWEEP (32-SS6, Milestone 1116, PD-270, PD-273, PD-287, PD-291, PD-294). `server/guest-leak.spec.ts` proves every guest and public route over a library that only ever had a
 * vault note; `exit/vault-leak-exit.spec.ts` proves the owner surface. This one covers what the wrap-up half added, over the REAL vault routes:
 *
 *  - a shared, publicly linked note with a file and a comment is MOVED INTO THE VAULT: every guest route, the document socket and every public route then treat it, its vault record and its vault file as
 *    unknown, and hand out none of its words, file name or bytes;
 *  - an unshared note that links to a shared one: the owner's backlink carries the passage, no guest or public answer does;
 *  - a rollup over the items that link here: private to a guest while one linking item is unshared, and it stops reading an item once that item is in the vault.
 */
const FRIEND: FakeAccount = { sub: 'google-sub-exit', email: 'exit@example.com' };
const OPEN = { perMinute: 600_000, burst: 100_000 };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const UNKNOWN = '01900000-0000-7000-8000-00000000dead';
const S = '/savesphere';
const M = {
  title: 'zq-movedTitle-marker', body: 'zq-movedBody-marker', comment: 'zq-movedComment-marker', fileName: 'zq-movedFile-marker.txt', fileBytes: 'zq-movedBytes-marker',
  kept: 'zq-keptTitle-marker', linkerTitle: 'zq-linkerTitle-marker', passage: 'zq-linkerPassage-marker', unsharedTask: 'zq-unsharedTask-marker',
} as const;
/** What no guest and no visitor may ever read, before or after the move. */
const NEVER = [M.linkerTitle, M.passage, M.unsharedTask];
/** What they may read only until the note is in the vault. */
const MOVED = [M.title, M.body, M.comment, M.fileName, M.fileBytes];

let h: OidcHub;
let ss: HubSaveSphere;
let guest: { id: string; cookie: string; csrf: string };
let owner: { cookie: string; csrf: string };
let close: () => Promise<void>;
const ids: Record<string, string> = {};
const visits: Record<'notebook' | 'item', { linkId: string; cookie: string }> = {} as never;
const before: Record<string, string> = {};
let vaultFileId = '';

const asGuest = (request: SweepRequest): Promise<ApiResult> => h.call(request.method, request.path, {
  ...(request.body === undefined ? {} : { body: request.body }),
  ...(request.csrf === true ? { csrf: guest.csrf } : {}),
  ...(request.anonymous === true ? {} : { headers: { cookie: `__Host-dude_guest=${guest.cookie}` } }),
});
const get = (p: string): Promise<ApiResult> => asGuest({ method: 'GET', path: p });
const visit = (name: 'notebook' | 'item', p: string): Promise<ApiResult> => h.call('GET', p, { headers: { cookie: visits[name].cookie } });
const asOwner = (method: string, p: string, body?: unknown): Promise<ApiResult> => h.call(method, p, { cookie: owner.cookie, csrf: owner.csrf, ...(body === undefined ? {} : { body }) });

/** Everything a holder of the answer can read: headers, body, a decoded document state and the files of an export. */
function seen(res: ApiResult): string {
  const state = typeof res.json?.stateBase64 === 'string' ? Buffer.from(res.json.stateBase64, 'base64').toString('utf8') : '';
  const archive = res.raw.headers['content-type'] === 'application/gzip' ? [...untarred(res.raw.bytes!)].map(([name, bytes]) => `${name}\n${bytes.toString('utf8')}`).join('\n') : '';
  return `${JSON.stringify(res.raw.headers)}\n${res.raw.body}\n${state}\n${archive}\n${res.raw.bytes?.toString('latin1') ?? ''}`.toLowerCase();
}
const leaked = (text: string, forbidden: readonly string[]): string[] => forbidden.filter((value) => text.toLowerCase().includes(value.toLowerCase()));

async function signInGuest(token: string): Promise<{ cookie: string; csrf: string }> {
  const start = await h.call('POST', '/guest/invite/start', { body: { inviteToken: token } });
  const binding = /__Host-dude_gflow_[0-9a-f]{16}=[^;]+/.exec([start.raw.headers['set-cookie'] ?? []].flat().join('\n'))![0];
  const url = new URL(h.idp.authorize(start.json.authorizationUrl, { account: FRIEND }).callbackUrl);
  const callback = await h.call('GET', `${url.pathname.replace('/api/v1', '')}${url.search}`, { headers: { ...CROSS_SITE_NAVIGATION, cookie: binding } });
  const cookie = /__Host-dude_guest=([^;]+)/.exec([callback.raw.headers['set-cookie'] ?? []].flat().join('\n'))![1]!;
  const session = await h.call('GET', '/guest/session', { headers: { cookie: `__Host-dude_guest=${cookie}` } });
  return { cookie, csrf: session.json.csrfToken };
}

beforeAll(async () => {
  const paths = ensureLayout(tempDir('hub-guest-vault-exit-'));
  const blobs = createLocalBlobStore(paths);
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  let clock: () => number = Date.now;
  ss = createHubSaveSphere({
    db: sdb.db, hubDb: () => h.hub.hub.db, auditWriter: (input) => audit(h.hub.hub.db, input), now: () => clock(), blobs, machineKeys: memoryMachineKeys(),
    exports: { dir: path.join(paths.storageDir, 'exports'), blobs, kdf: { m: 8, t: 1, p: 1 } },
  });
  h = await startOidcHub({
    hub: {
      saveSphereSharing: { db: sdb.db }, saveSphereDocs: { store: ss.docs }, saveSphereNotes: { services: ss.notes, blobs },
      saveSphereVault: { service: ss.vault!, idleWatchMs: 0 }, saveSphereVaultMove: { service: ss.vaultMove! },
      rateLimit: { flood: OPEN, read: OPEN, guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN, publicAddress: OPEN, publicOpen: OPEN },
    } as never,
  });
  clock = () => h.clock.t;
  close = async () => { await h.close(); ss.vault?.dispose(); ss.docs.dispose(); sdb.close(); };
  owner = await h.signIn();
  const { notes, docs } = ss;
  writeSharingSettings(sdb.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, h.clock.t);

  ids['notebook'] = notes.collections.create({ name: 'Shared' }, OWNER).id;
  const item = (key: string, title: string, options: { shared?: boolean; type?: string; typeId?: string } = {}): string => {
    h.clock.t += 1000;
    ids[key] = notes.items.create({
      type: options.type ?? 'note', title, collectionIds: options.shared === false ? [] : [ids['notebook']!], ...(options.typeId === undefined ? {} : { typeId: options.typeId }),
    }, OWNER).id;
    return ids[key]!;
  };
  const write = (itemId: string, text: string, linkTo?: string): void => {
    const author = replica(docs.getState(itemId).state);
    for (const update of author.edit((fragment) => { const paragraph = addParagraph(fragment, 'b1', text); if (linkTo !== undefined) addWikilink(paragraph, linkTo, 'see'); })) docs.applyUpdate(itemId, update, null);
    docs.materializer.run(itemId);
  };

  // The note that will move: words, a comment and a file.
  write(item('moved', M.title), M.body);
  createCommentService({ ctx: notes.ctx, docs: () => docs }).create(ids['moved']!, { kind: 'item' }, M.comment, { kind: 'owner', id: OWNER.id, name: 'Owner' });
  const stored = await blobs.put(Buffer.from(M.fileBytes));
  const at = new Date(h.clock.t).toISOString();
  sdb.db.prepare('INSERT OR IGNORE INTO blobs(sha256, size, created_at) VALUES(?, ?, ?)').run(stored.sha256, stored.size, at);
  sdb.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('att-moved', ?, ?, ?, 'text/plain', ?, 'attachment', ?)")
    .run(ids['moved']!, stored.sha256, M.fileName, stored.size, at);

  // A shared note and an unshared note that links to it.
  write(item('kept', M.kept), 'kept body');
  write(item('linker', M.linkerTitle, { shared: false }), M.passage, ids['kept']!);

  // A project whose total reads the tasks that link to it.
  const project = notes.structure.types.create({ name: 'Project' }, OWNER).id;
  const task = notes.structure.types.create({ name: 'Task item' }, OWNER).id;
  const property = (typeId: string, name: string, kind: 'relation' | 'number' | 'rollup', config: PropertyConfig = {}): string => notes.structure.properties.create({ typeId, name, kind, config }, OWNER).id;
  const relation = property(task, 'Project', 'relation', { targetTypeId: project });
  const estimate = property(task, 'Est', 'number');
  ids['total'] = property(project, 'Total', 'rollup', { relationPropertyId: relation, targetPropertyId: estimate, aggregate: 'sum', reverse: true });
  item('project', 'Project one', { typeId: project });
  const linked = (key: string, title: string, points: number, shared: boolean): void => {
    const id = item(key, title, { typeId: task, shared });
    notes.structure.itemProperties.write(id, [{ propertyId: relation, value: [ids['project']!], basedOnRevision: 0 }, { propertyId: estimate, value: points, basedOnRevision: 0 }], OWNER);
  };
  linked('sharedTask', 'Shared task', 3, true);
  linked('unsharedTask', M.unsharedTask, 4, false);

  const store = createGuestStore({ db: h.hub.hub.db, now: () => h.clock.t });
  const invite = store.createInvite({ email: FRIEND.email!, shareId: 'unused', ownerId: h.ownerId });
  if (invite.status !== 'ok') throw new Error(invite.status);
  guest = { id: invite.guest.guestId, ...(await signInGuest(invite.token)) };

  const shares = createShareService(notes.ctx, { isLiveGuest: () => true });
  const capabilities = [...SAVESPHERE_SHARE_CAPABILITIES];
  ids['notebookShare'] = shares.create({ target: { kind: 'notebook', id: ids['notebook']! }, capabilities, memberGuestIds: [guest.id] }, OWNER).id;
  ids['itemShare'] = shares.create({ target: { kind: 'item', id: ids['moved']! }, capabilities, memberGuestIds: [guest.id] }, OWNER).id;
  const links = createPublicLinkService(notes.ctx);
  for (const [name, target] of [['notebook', { kind: 'notebook' as const, id: ids['notebook']! }], ['item', { kind: 'item' as const, id: ids['moved']! }]] as const) {
    const made = links.create({ target }, OWNER);
    const res = await h.call('POST', '/public/open', { body: { token: made.token } });
    visits[name] = { linkId: made.link.id, cookie: /__Host-dude_visit_[^;]+/.exec([res.raw.headers['set-cookie'] ?? []].flat().join('\n'))![0] };
  }

  // What the guest and the visitor could read while the note was an ordinary note (the positive controls).
  before['document'] = seen(await get(`/guest/items/${ids['moved']}/document`));
  before['file'] = seen(await get(`/guest/items/${ids['moved']}/attachments/att-moved`));
  before['comments'] = seen(await get(`/guest/items/${ids['moved']}/comment-threads`));
  before['public'] = seen(await visit('item', `/public/links/${visits.item.linkId}/items/${ids['moved']}/document`));
  before['project'] = (await get(`/guest/items/${ids['project']}`)).raw.body;
}, 120_000);
afterAll(async () => { await close?.(); });

const totalOf = async (): Promise<{ private: boolean; value: unknown }> =>
  (await get(`/guest/items/${ids['project']}`)).json.item.properties.find((p: { propertyId: string }) => p.propertyId === ids['total']);

describe('a backlink passage stays with the owner', () => {
  it('is on the owner backlink of the shared note and in no guest or public answer about it', async () => {
    const mine = await asOwner('GET', `${S}/items/${ids['kept']}/backlinks`);
    expect(mine.status, mine.raw.body).toBe(200);
    expect(mine.raw.body).toContain(M.passage);
    const answers = [
      await get(`/guest/items/${ids['kept']}`), await get(`/guest/items/${ids['kept']}/document`), await get(`/guest/items/${ids['kept']}/export`), await get(`/guest/items/${ids['kept']}/history`),
      await get(`/guest/search?q=${M.passage}`), await get(`/guest/shares/${ids['notebookShare']}/export`),
      await visit('notebook', `/public/links/${visits.notebook.linkId}/items/${ids['kept']}`), await visit('notebook', `/public/links/${visits.notebook.linkId}/items/${ids['kept']}/document`),
    ];
    for (const [i, res] of answers.entries()) {
      expect(res.status, `answer ${i}: ${res.raw.body.slice(0, 160)}`).toBe(200);
      // The search answer echoes no query; every other answer is about the linked-to note.
      expect(leaked(seen(res), NEVER), `answer ${i}`).toEqual([]);
    }
  });
});

describe('a rollup over the items that link here', () => {
  it('is private to a guest while one linking item is unshared', async () => {
    expect(before['project']).not.toContain(M.unsharedTask);
    expect(await totalOf()).toMatchObject({ private: true, value: null });
    const exported = seen(await get(`/guest/items/${ids['project']}/export`));
    expect(exported).toContain('"total": "private"');
    expect(leaked(exported, NEVER)).toEqual([]);
  });
});

describe('a shared note moved into the vault', () => {
  let vaultItemId = '';

  it('was readable to the guest and the visitor first', () => {
    expect(before['document']).toContain(M.body.toLowerCase());
    expect(before['file']).toContain(M.fileBytes.toLowerCase());
    expect(before['comments']).toContain(M.comment.toLowerCase());
    expect(before['public']).toContain(M.body.toLowerCase());
  });

  it('moves through the vault routes with its file, and takes its linking task out of the rollup the same way', async () => {
    const made = await asOwner('POST', `${S}/vault/create`, {});
    expect(made.status, made.raw.body).toBeLessThan(300);
    const move = async (itemId: string, files: boolean): Promise<string> => {
      const preview = await asOwner('POST', `${S}/vault/move/preview`, { itemId });
      expect(preview.status, preview.raw.body).toBe(200);
      const done = await asOwner('POST', `${S}/vault/move`, { itemId, confirmToken: preview.json.confirmToken, ...(files ? { moveFiles: true } : {}) });
      expect(done.status, done.raw.body).toBe(200);
      return done.json.vaultItemId as string;
    };
    vaultItemId = await move(ids['moved']!, true);
    const files = await asOwner('GET', `${S}/vault/items/${vaultItemId}/files`);
    expect(files.json.files.map((f: { name: string }) => f.name), files.raw.body).toEqual([M.fileName]);
    vaultFileId = files.json.files[0].id;
    await move(ids['unsharedTask']!, false);
    // The vault is never read by a rollup: what is left is all shared.
    expect(await totalOf()).toMatchObject({ private: false, value: 3 });
  }, 120_000);

  it('answers every guest route about it, its vault record and its file as it answers an unknown id', async () => {
    const same = async (p: (id: string) => string): Promise<void> => {
      const unknown = await get(p(UNKNOWN));
      for (const id of [ids['moved']!, vaultItemId]) {
        const got = await get(p(id));
        expect([got.status, got.raw.body], p(id)).toEqual([unknown.status, unknown.raw.body]);
      }
      expect(unknown.status, p(UNKNOWN)).toBe(404);
    };
    for (const tail of ['', '/document', '/attachments', '/attachments/att-moved', '/export', '/history', '/comment-threads']) await same((id) => `/guest/items/${id}${tail}`);
    await same((id) => `/guest/items/${id}/attachments/${vaultFileId}`);
    expect((await get(`/guest/shares/${ids['itemShare']}`)).status).toBe(404);
  });

  it('gives none of it on any guest route, the writes included, or over the document socket', async () => {
    const itemIds = [ids['moved']!, vaultItemId, ids['kept']!, ids['project']!, UNKNOWN];
    const world: SweepWorld = {
      shareIds: [ids['notebookShare']!, ids['itemShare']!], notebookIds: [ids['notebook']!], itemIds, layers: [], inviteToken: 'x'.repeat(43),
      queries: ['marker', ...MOVED],
      attachments: [{ itemId: ids['moved']!, attachmentId: 'att-moved' }, { itemId: ids['kept']!, attachmentId: 'att-moved' }, { itemId: ids['moved']!, attachmentId: vaultFileId }, { itemId: vaultItemId, attachmentId: vaultFileId }],
      versions: [{ itemId: ids['moved']!, versionId: 'no-such-version' }, { itemId: vaultItemId, versionId: 'no-such-version' }],
      comments: [],
    };
    const forbidden = [...MOVED, ...NEVER, vaultItemId, vaultFileId];
    // Reads first, then writes, and sign-out last.
    const order = Object.entries(GUEST_ROUTE_SWEEP).sort(([, a], [, b]) => Number(a.endsSession === true) - Number(b.endsSession === true) || Number(a.writes === true) - Number(b.writes === true));
    const peer = await welcomedGuest({
      url: `wss://127.0.0.1:${h.hub.port}/api/v1/guest/doc`, ca: h.hub.tls.certPem,
      headers: { cookie: `__Host-dude_guest=${guest.cookie}`, origin: `https://127.0.0.1:${h.hub.port}` },
    });
    // The positive control: the socket does open the note that stayed.
    expect((await peer.open(2, ids['kept']!)).opened.type).toBe('opened');
    peer.send({ type: 'close', channel: 2 });
    for (const id of [ids['moved']!, vaultItemId]) {
      const { opened } = await peer.open(1, id);
      expect(opened.type, id).not.toBe('opened');
      peer.send({ type: 'close', channel: 1 });
    }
    expect(leaked(peer.payloads.map((p) => Buffer.from(p.body).toString('utf8')).join('\n'), forbidden)).toEqual([]);
    peer.destroy();
    let calls = 0;
    for (const [route, entry] of order) {
      if (entry.writes === true) h.clock.t += 60_000;
      for (const request of entry.requests(world)) {
        const res = await asGuest(request);
        calls += 1;
        expect(res.status, `${route} ${request.path}`).toBeLessThan(500);
        // A refusal may name back the id the caller asked with; nothing else may be there.
        const asked = forbidden.filter((value) => !request.path.includes(value));
        expect(leaked(seen(res), asked), `${request.method} ${request.path} (${res.status})`).toEqual([]);
      }
    }
    expect(calls).toBeGreaterThan(100);
  }, 240_000);

  it('gives a visitor none of it through either link, and the link to the note itself is over', async () => {
    const world: SweepWorld = {
      shareIds: [], notebookIds: [ids['notebook']!], itemIds: [ids['moved']!, vaultItemId, ids['kept']!, UNKNOWN], layers: [], inviteToken: '', queries: [],
      attachments: [{ itemId: ids['moved']!, attachmentId: 'att-moved' }, { itemId: vaultItemId, attachmentId: vaultFileId }, { itemId: ids['kept']!, attachmentId: 'att-moved' }], versions: [], comments: [],
    };
    const forbidden = [...MOVED, ...NEVER, vaultItemId, vaultFileId];
    for (const name of ['notebook', 'item'] as const) {
      for (const [route, requests] of Object.entries(PUBLIC_ROUTE_SWEEP)) {
        for (const request of requests(visits[name].linkId, world)) {
          const res = await visit(name, request.path);
          expect(res.status, `${route} ${request.path}`).toBeLessThan(500);
          expect(leaked(seen(res), forbidden.filter((value) => !request.path.includes(value))), `${name} ${request.path}`).toEqual([]);
          if (name === 'item' && route.endsWith('/items')) expect([401, 404], request.path).toContain(res.status);
        }
      }
    }
  }, 120_000);
});
