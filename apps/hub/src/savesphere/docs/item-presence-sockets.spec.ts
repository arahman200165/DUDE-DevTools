import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import Value from 'typebox/value';
import type { ShareCapability } from '@dude-devtools/savesphere';
import {
  HUB_GUEST_DOC_PATH, HUB_GUEST_PRESENCE_PATH, HUB_REALTIME_PATH, HUB_SAVESPHERE_DOC_PATH, REALTIME_CLOSE_CODES, RealtimeEventData, SaveSphereGuestDocServerControl,
} from '@dude-devtools/contracts/hub';
import { createGuestStore } from '../../auth/guest/guest-store.js';
import type { GuestStore } from '../../auth/guest/guest-store.js';
import { ensureLayout } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import type { SaveSphereDb } from '../../savesphere-db/open.js';
import { startAuthHub } from '../../server/auth-test-helpers.js';
import type { AuthHub, Signed } from '../../server/auth-test-helpers.js';
import { tempDir } from '../../server/test-helpers.js';
import { createNotesServices } from '../index.js';
import type { NotesServices } from '../index.js';
import { createShareService } from '../sharing/share-service.js';
import type { ShareService } from '../sharing/share-service.js';
import { writeSharingSettings } from '../sharing/sharing-settings.js';
import { createDocStore } from './doc-store.js';
import type { DocStore } from './doc-store.js';
import { connectGuest, waitUntil, welcomedGuest } from './guest-doc-test-client.js';
import type { GuestMessage, GuestPeer, GuestSocketTarget } from './guest-doc-test-client.js';
import { createDocHost } from './wire.js';

const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const OPEN = { perMinute: 600_000, burst: 100_000 };

/** "Who is here" (Milestone 1072, PD-275) over the three sockets it uses. */
describe('item presence', () => {
  let h: AuthHub;
  let owner: Signed;
  let sdb: SaveSphereDb;
  let store: DocStore;
  let notes: NotesServices;
  let shares: ShareService;
  let guests: GuestStore;
  let guestCount = 0;
  const peers: GuestPeer[] = [];
  const made: string[] = [];

  beforeAll(async () => {
    const root = tempDir('hub-presence-');
    const opened = openSaveSphereDb(ensureLayout(root));
    if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
    sdb = opened.store;
    const now = (): number => (h === undefined ? Date.now() : h.clock.t);
    notes = createNotesServices({ db: sdb.db, now });
    store = createDocStore({ db: sdb.db, now, host: createDocHost(notes.ctx, notes.links) });
    h = await startAuthHub({
      dataRoot: root,
      saveSphereDocs: { store, guestSocket: { checkIntervalMs: 100, maxConnections: 2 } },
      saveSphereSharing: { db: sdb.db },
      saveSphereNotes: { services: notes },
      rateLimit: { flood: OPEN, guestAddress: OPEN, guest: OPEN },
    });
    owner = await h.signIn();
    guests = createGuestStore({ db: h.hub.hub.db, now });
    shares = createShareService(notes.ctx, { isLiveGuest: (id) => guests.listGuests().some((g) => g.guestId === id && g.revokedAt === null) });
  });
  afterEach(async () => {
    for (const p of peers.splice(0)) p.destroy();
    for (const id of made.splice(0)) guests.revokeGuest(id, { ownerId: h.ownerId });
  });
  afterAll(async () => {
    await h.close();
    store.dispose();
    sdb.close();
  });

  interface Guest { id: string; token: string }
  const guest = (displayName?: string): Guest => {
    guestCount += 1;
    const email = `p${guestCount}@example.com`;
    writeSharingSettings(sdb.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, h.clock.t);
    const invite = guests.createInvite({ email, shareId: 'seed', ownerId: h.ownerId, displayName });
    if (invite.status !== 'ok') throw new Error(invite.status);
    const redeemed = guests.redeemInvite(invite.invite.inviteId, { sub: `psub-${guestCount}`, email, emailVerifiedExactly: true, hd: undefined });
    if (redeemed.status !== 'ok') throw new Error(redeemed.reason);
    made.push(redeemed.guestId);
    return { id: redeemed.guestId, token: guests.createSession(redeemed.guestId).token };
  };
  const target = (path: string, cookie: string): GuestSocketTarget => ({ url: `wss://127.0.0.1:${h.hub.port}${path}`, ca: h.hub.tls.certPem, headers: { cookie, origin: `https://127.0.0.1:${h.hub.port}` } });
  const keep = async (peer: Promise<GuestPeer>): Promise<GuestPeer> => { const p = await peer; peers.push(p); return p; };
  const presence = (g: Guest): Promise<GuestPeer> => keep(welcomedGuest(target(HUB_GUEST_PRESENCE_PATH, `__Host-dude_guest=${g.token}`)));
  const ownerCookie = (): string => `__Host-dude_session=${owner.cookie}`;
  const realtime = (): Promise<GuestPeer> => keep(welcomedGuest(target(HUB_REALTIME_PATH, ownerCookie())));
  const ownerOpens = async (itemId: string): Promise<GuestPeer> => {
    const peer = await keep(welcomedGuest(target(HUB_SAVESPHERE_DOC_PATH, ownerCookie())));
    await peer.open(1, itemId);
    return peer;
  };

  const note = (title = 'A note'): string => notes.items.create({ type: 'note', title }, OWNER).id;
  const share = (itemId: string, capabilities: ShareCapability[], ...members: Guest[]): string =>
    shares.create({ target: { kind: 'item', id: itemId }, capabilities, memberGuestIds: members.map((m) => m.id) }, OWNER).id;
  /** The newest list a presence socket or the owner's realtime socket was told for an item. */
  const names = (peer: GuestPeer, itemId: string): string[] | undefined => {
    const told = peer.controls
      .map((m: GuestMessage) => (m['type'] === 'presence' && m['item'] === itemId ? m : m['event'] === 'item-presence' && m['data'].itemId === itemId ? m['data'] : undefined))
      .filter((m) => m !== undefined);
    return told.at(-1)?.people.map((p: { name: string }) => p.name);
  };
  const sees = async (peer: GuestPeer, itemId: string, expected: string[]): Promise<void> => {
    await waitUntil(() => JSON.stringify(names(peer, itemId)) === JSON.stringify(expected));
    expect(names(peer, itemId)).toEqual(expected);
  };

  it('tells each viewer the others on the item they have open, by name only', async () => {
    const [ana, bo] = [guest('Ana'), guest()];
    const item = note();
    const secret = note('Private');
    share(item, [], ana, bo);
    const rt = await realtime();
    const first = await presence(ana);
    first.send({ type: 'watch', item });
    await sees(first, item, []);
    await sees(rt, item, ['Ana']);
    await ownerOpens(secret);
    const ownerHere = await ownerOpens(item);
    await waitUntil(() => names(first, item)?.length === 1);
    const ownerName = names(first, item)![0]!;
    expect(ownerName).not.toContain('@');
    const second = await presence(bo);
    second.send({ type: 'watch', item });
    await sees(second, item, [ownerName, 'Ana']);
    await sees(first, item, [ownerName, 'Guest']);
    await sees(rt, item, ['Ana', 'Guest']);

    // A guest hears of their one item alone; nothing carries an email or a guest id.
    const heard = JSON.stringify([first.controls, second.controls]);
    expect(heard).not.toContain(secret);
    for (const hidden of ['@example.com', ana.id, bo.id]) expect(heard).not.toContain(hidden);
    for (const control of [...first.controls, ...second.controls]) expect(Value.Check(SaveSphereGuestDocServerControl, control), JSON.stringify(control)).toBe(true);
    for (const m of rt.controls.filter((x) => x['event'] === 'item-presence')) expect(Value.Check(RealtimeEventData['item-presence'], m['data'])).toBe(true);
    // The owner is told of guests only: nothing about the note only the owner has open.
    expect(names(rt, secret)).toBeUndefined();

    // Leaving, by closing either kind of socket.
    ownerHere.ws.close();
    await sees(first, item, ['Guest']);
    second.ws.close();
    await sees(first, item, []);
    await sees(rt, item, ['Ana']);

    // A realtime socket that connects late hears who is already there.
    await sees(await realtime(), item, ['Ana']);
  });

  it('counts an open document channel, and drops a guest whose access ends or sharing pauses', async () => {
    const [ana, bo] = [guest('Ana'), guest('Bo')];
    const item = note();
    const shareId = share(item, ['edit'], ana);
    share(item, [], bo);
    const rt = await realtime();
    const editor = await keep(welcomedGuest(target(HUB_GUEST_DOC_PATH, `__Host-dude_guest=${ana.token}`)));
    await editor.open(1, item);
    await sees(rt, item, ['Ana']);
    const watcher = await presence(bo);
    watcher.send({ type: 'watch', item });
    await sees(watcher, item, ['Ana']);

    shares.revoke(shareId, OWNER);
    expect((await editor.closed).code).toBe(REALTIME_CLOSE_CODES.revoked);
    await sees(watcher, item, []);
    await sees(rt, item, ['Bo']);

    writeSharingSettings(sdb.db, { enabled: true, paused: true, aiGuestDefault: 'read' }, h.clock.t);
    expect(await watcher.closed).toEqual({ code: REALTIME_CLOSE_CODES.revoked, reason: 'sharing-off' });
    await sees(rt, item, []);
  });

  it('tells a presence socket and the owner that the watched item\'s comments changed, by item id only (Milestone 1073)', async () => {
    const g = guest('Ana');
    const [item, other] = [note(), note('Private')];
    share(item, [], g);
    const rt = await realtime();
    const watcher = await presence(g);
    watcher.send({ type: 'watch', item });
    await sees(watcher, item, []);
    h.hub.app.itemComments.emit(other);
    h.hub.app.itemComments.emit(item);
    await waitUntil(() => watcher.controls.some((m) => m['type'] === 'comments'));
    expect(watcher.controls.filter((m) => m['type'] === 'comments')).toEqual([{ type: 'comments', item }]);
    await waitUntil(() => rt.controls.filter((m) => m['event'] === 'item-comments').length === 2);
  });

  it('closes a presence socket that asks for an item it may not read, or for a document', async () => {
    const g = guest('Ana');
    share(note(), [], g);
    const hidden = note('Private');
    for (const item of [hidden, '01900000-0000-7000-8000-00000000dead']) {
      const peer = await presence(g);
      peer.send({ type: 'watch', item });
      expect(await peer.closed).toEqual({ code: REALTIME_CLOSE_CODES.revoked, reason: 'access-ended' });
    }
    const documents = await presence(g);
    documents.send({ type: 'open', channel: 1, item: hidden });
    expect((await documents.closed).code).toBe(REALTIME_CLOSE_CODES.protocolError);
    // And a document socket takes no watch.
    const doc = await keep(connectGuest(target(HUB_GUEST_DOC_PATH, `__Host-dude_guest=${g.token}`)));
    doc.send({ type: 'watch', item: hidden });
    expect((await doc.closed).code).toBe(REALTIME_CLOSE_CODES.protocolError);
  });
});
