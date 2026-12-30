import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import Value from 'typebox/value';
import { WebSocket } from 'ws';
import type { ShareCapability } from '@dude-devtools/savesphere';
import {
  HUB_GUEST_DOC_CLOSE_REFUSED, HUB_GUEST_DOC_PATH, HUB_SAVESPHERE_DOC_PATH, REALTIME_CLOSE_CODES, SaveSphereGuestDocServerControl,
} from '@dude-devtools/contracts/hub';
import { captureUpdates, contentFragment, createNoteDoc, currentStrokeHash, writeRecord } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { createGuestStore } from '../../auth/guest/guest-store.js';
import type { GuestStore } from '../../auth/guest/guest-store.js';
import { ensureLayout } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import type { SaveSphereDb } from '../../savesphere-db/open.js';
import { listAudit } from '../../security/audit.js';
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
import { addParagraph, addTextWikilink } from './doc-test-helpers.js';
import { connectGuest, refusedUpgrade, waitUntil, welcomedGuest } from './guest-doc-test-client.js';
import type { GuestPeer, GuestSocketTarget } from './guest-doc-test-client.js';
import { createDocHost } from './wire.js';

const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const OPEN = { perMinute: 600_000, burst: 100_000 };

describe('guest document socket (/api/v1/guest/doc)', () => {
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
    const root = tempDir('hub-guestsocket-');
    const opened = openSaveSphereDb(ensureLayout(root));
    if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
    sdb = opened.store;
    const now = (): number => (h === undefined ? Date.now() : h.clock.t);
    notes = createNotesServices({ db: sdb.db, now });
    store = createDocStore({ db: sdb.db, now, host: createDocHost(notes.ctx, notes.links) });
    h = await startAuthHub({
      dataRoot: root,
      saveSphereDocs: { store, guestSocket: { checkIntervalMs: 100, maxConnections: 2, rateLimit: { max: 60, windowMs: 1000, maxBytes: 1024 * 1024 } } },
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
    // The Hub caps how many guests there may be.
    for (const id of made.splice(0)) guests.revokeGuest(id, { ownerId: h.ownerId });
    writeSharingSettings(sdb.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, h.clock.t);
  });
  afterAll(async () => {
    await h.close();
    store.dispose();
    sdb.close();
  });

  interface Guest { id: string; token: string }
  const guest = (): Guest => {
    guestCount += 1;
    const email = `g${guestCount}@example.com`;
    writeSharingSettings(sdb.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, h.clock.t);
    const invite = guests.createInvite({ email, shareId: 'seed', ownerId: h.ownerId });
    if (invite.status !== 'ok') throw new Error(invite.status);
    const redeemed = guests.redeemInvite(invite.invite.inviteId, { sub: `sub-${guestCount}`, email, emailVerifiedExactly: true, hd: undefined });
    if (redeemed.status !== 'ok') throw new Error(redeemed.reason);
    made.push(redeemed.guestId);
    return { id: redeemed.guestId, token: guests.createSession(redeemed.guestId).token };
  };
  const origin = (): string => `https://127.0.0.1:${h.hub.port}`;
  const target = (headers: Record<string, string>, path = HUB_GUEST_DOC_PATH): GuestSocketTarget => ({ url: `wss://127.0.0.1:${h.hub.port}${path}`, ca: h.hub.tls.certPem, headers });
  const as = (g: Guest): GuestSocketTarget => target({ cookie: `__Host-dude_guest=${g.token}`, origin: origin() });
  const join = async (g: Guest): Promise<GuestPeer> => { const peer = await welcomedGuest(as(g)); peers.push(peer); return peer; };

  const note = (title = 'A note'): string => notes.items.create({ type: 'note', title }, OWNER).id;
  const share = (itemId: string, capabilities: ShareCapability[], ...members: Guest[]): string =>
    shares.create({ target: { kind: 'item', id: itemId }, capabilities, memberGuestIds: members.map((m) => m.id) }, OWNER).id;
  /** The owner's replica of a note: edits go through the store as a device's would. */
  const ownerDoc = (itemId: string): { doc: Y.Doc; edit(run: (fragment: Y.XmlFragment, doc: Y.Doc) => void): void } => {
    const doc = createNoteDoc();
    Y.applyUpdate(doc, store.diffSince(itemId, Y.encodeStateVector(new Map<number, number>())));
    return { doc, edit: (run) => { for (const update of captureUpdates(doc, () => doc.transact(() => run(contentFragment(doc), doc)))) store.applyUpdate(itemId, update, null); } };
  };
  const paragraphIn = (text: string, block = `b-${Math.random().toString(36).slice(2)}`) => (doc: Y.Doc): void => { addParagraph(doc.getXmlFragment('content'), block, text); };
  const text = (doc: Y.Doc): string => doc.getXmlFragment('content').toString();
  /** Everything the Hub sent this peer, as readable bytes. */
  const sent = (peer: GuestPeer): string => `${peer.payloads.map((p) => Buffer.from(p.body).toString('utf8')).join('\n')}\n${JSON.stringify(peer.controls)}`;
  const serverText = (itemId: string): string => store.hubEdit(itemId, (doc) => doc.getXmlFragment('content').toString()).result;
  const updates = (itemId: string): Array<{ guest_id: string | null; device_id: string | null }> =>
    sdb.db.prepare('SELECT guest_id, device_id FROM doc_updates WHERE item_id = ? ORDER BY seq').all(itemId) as Array<{ guest_id: string | null; device_id: string | null }>;

  describe('credentials', () => {
    it('takes the guest cookie with a matching Origin, and nothing else', async () => {
      const g = guest();
      const cookie = `__Host-dude_guest=${g.token}`;
      for (const headers of [
        {}, { origin: origin() }, { cookie }, { cookie, origin: 'https://evil.example' },
        { cookie, origin: origin(), authorization: `Bearer ${g.token}` },
        { cookie, origin: origin(), 'sec-fetch-site': 'cross-site' },
        { cookie: `__Host-dude_session=${owner.cookie}`, origin: origin() },
        { cookie: `__Host-dude_guest=${owner.cookie}`, origin: origin() },
        { authorization: `Bearer ${g.token}` },
      ] as Array<Record<string, string>>) {
        expect(await refusedUpgrade(target(headers)), JSON.stringify(headers)).toBe(401);
      }
      const peer = await join(g);
      expect(peer.controls[0]).toMatchObject({ type: 'welcome', sessionKind: 'guest' });
    });

    it('opens nothing on the owner socket with a guest cookie', async () => {
      const g = guest();
      expect(await refusedUpgrade(target({ cookie: `__Host-dude_guest=${g.token}`, origin: origin() }, HUB_SAVESPHERE_DOC_PATH))).toBe(401);
      expect(await refusedUpgrade(target({ cookie: `__Host-dude_session=${g.token}`, origin: origin() }, HUB_SAVESPHERE_DOC_PATH))).toBe(401);
    });

    it('refuses the upgrade while sharing is off or paused', async () => {
      const g = guest();
      writeSharingSettings(sdb.db, { enabled: true, paused: true, aiGuestDefault: 'read' }, h.clock.t);
      expect(await refusedUpgrade(as(g))).toBe(403);
    });
  });

  describe('per document', () => {
    it('answers an item the guest cannot reach and one that does not exist alike', async () => {
      const g = guest();
      share(note(), ['edit'], g);
      const peer = await join(g);
      const unshared = await peer.open(1, note('Private'));
      const missing = await peer.open(2, '01900000-0000-7000-8000-00000000dead');
      expect([unshared.opened, missing.opened].map(({ channel: _channel, ...rest }) => rest)).toEqual([
        { type: 'doc-error', code: 'not-found', message: 'No such document.' }, { type: 'doc-error', code: 'not-found', message: 'No such document.' },
      ]);
    });

    it('gives a view-only guest the document and takes no write from them', async () => {
      const g = guest();
      const item = note();
      ownerDoc(item).edit((f) => { addParagraph(f, 'p1', 'the owner wrote this'); });
      share(item, [], g);
      const peer = await join(g);
      const { opened, doc } = await peer.open(1, item);
      expect(opened).toMatchObject({ type: 'opened', writable: false });
      expect(text(doc)).toContain('the owner wrote this');
      const before = serverText(item);
      const answer = await peer.write(1, paragraphIn('guest text'));
      expect(answer).toMatchObject({ type: 'refused', reason: 'read-only' });
      expect(await peer.closed).toEqual({ code: HUB_GUEST_DOC_CLOSE_REFUSED, reason: 'read-only' });
      expect(serverText(item)).toBe(before);
      expect(updates(item).every((u) => u.guest_id === null)).toBe(true);
      expect(listAudit(h.hub.hub.db, { limit: 20 }).some((e) => e.event === 'guest.refused' && e.actorId === g.id)).toBe(true);
    });

    it('applies an editor\'s write, records the guest with it and relays it to the owner and other guests', async () => {
      const [a, b] = [guest(), guest()];
      const item = note();
      share(item, ['edit'], a, b);
      const writer = await join(a);
      const reader = await join(b);
      await writer.open(1, item);
      const other = await reader.open(1, item);
      const relayed: Array<{ guestId: string | null }> = [];
      const stop = store.onApplied((event) => { if (event.itemId === item && event.origin === 'client') relayed.push({ guestId: event.guestId }); });
      expect(await writer.write(1, paragraphIn('from the guest'))).toMatchObject({ type: 'ack', duplicate: false });
      stop();
      expect(await waitUntil(() => text(other.doc).includes('from the guest'))).toBe(true);
      expect(serverText(item)).toContain('from the guest');
      expect(relayed).toEqual([{ guestId: a.id }]);
      expect(updates(item).at(-1)).toEqual({ guest_id: a.id, device_id: null });
      expect((sdb.db.prepare('SELECT guest_id FROM guest_doc_clients WHERE item_id = ?').all(item) as Array<{ guest_id: string }>).map((r) => r.guest_id)).toEqual([a.id]);
      // The writer goes on under the same client ID, and a saved version records who wrote last.
      expect(await writer.write(1, paragraphIn('and more'))).toMatchObject({ type: 'ack' });
      store.createSnapshot(item, 'named', { label: 'v' });
      expect(sdb.db.prepare('SELECT guest_id FROM doc_snapshots WHERE item_id = ?').get(item)).toEqual({ guest_id: a.id });
      for (const control of [...writer.controls, ...reader.controls]) expect(Value.Check(SaveSphereGuestDocServerControl, control), JSON.stringify(control)).toBe(true);
    });
  });

  describe('what a guest is sent', () => {
    it('is computed from the prepared document: no deleted text, pinned links, never the writer\'s bytes', async () => {
      const g = guest();
      const item = note();
      const hidden = note('Zq Hidden Title');
      const mine = ownerDoc(item);
      mine.edit((f) => { addParagraph(f, 'p1', 'zq-deleted-before'); });
      mine.edit((f) => { f.delete(0, 1); addParagraph(f, 'p2', 'kept'); });
      share(item, ['edit'], g);
      const peer = await join(g);
      const { doc } = await peer.open(1, item);
      expect(text(doc)).toContain('kept');

      // Typed and deleted again before the relay runs, then a typed link to an item the guest cannot reach.
      mine.edit((f) => { addParagraph(f, 'p3', 'zq-deleted-live'); });
      mine.edit((f) => { f.delete(f.length - 1, 1); });
      mine.edit((f) => { addTextWikilink(addParagraph(f, 'p4', 'see '), 'Zq Hidden Title'); });
      expect(await waitUntil(() => text(doc).includes(hidden))).toBe(true);
      expect(sent(peer)).not.toMatch(/zq-deleted|zq hidden title/i);
    });

    it('holds no recognition of erased strokes, on open or live', async () => {
      const g = guest();
      const item = note();
      const mine = ownerDoc(item);
      const change = (run: () => void): void => { for (const update of captureUpdates(mine.doc, run)) store.applyUpdate(item, update, null); };
      mine.edit((f) => { const block = new Y.XmlElement('inkBlock'); f.insert(0, [block]); block.setAttribute('blockId', 'ink1'); });
      const stroke = (id: string) => ({ id, tool: 'pen' as const, brush: 'pressure-pen' as const, size: 2, color: 'auto', startTime: 1, points: [0, 1, 2].map((i) => ({ x: i, y: i, t: i, pressure: 0.5, tilt: 0, orientation: 0 })) });
      change(() => { const ink = new InkStore(mine.doc, { container: 'ink:ink1' }); ink.add(stroke('s1')); ink.add(stroke('s2')); });
      const record = (words: string): void => {
        change(() => { writeRecord(mine.doc, 'ink1', { lines: [{ text: words, strokeIds: ['s1'] }], engine: 'test', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(mine.doc, 'ink1'), recognizedAt: 1, source: 'device' }); });
      };
      share(item, [], g);
      const peer = await join(g);
      await peer.open(1, item);
      record('zq-handwriting');
      change(() => { mine.doc.getMap('ink:ink1').delete('s1'); });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const late = await join(g);
      await late.open(1, item);
      expect(sent(late)).not.toContain('zq-handwriting');
    });

    it('is nothing while the document waits for an update, and arrives when it does', async () => {
      const g = guest();
      const item = note();
      share(item, ['edit'], g);
      const peer = await join(g);
      const { doc } = await peer.open(1, item);
      const mine = ownerDoc(item);
      const [first, second] = ['zq-first', 'zq-second'].map((words) => captureUpdates(mine.doc, () => mine.doc.transact(() => { addParagraph(contentFragment(mine.doc), words, words); }))[0]!);
      const seen = peer.payloads.length;
      store.applyUpdate(item, second!, null);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(peer.payloads.length).toBe(seen);
      const late = await join(g);
      expect((await late.open(1, item)).opened).toMatchObject({ type: 'doc-error', code: 'unavailable' });
      store.applyUpdate(item, first!, null);
      expect(await waitUntil(() => text(doc).includes('zq-first') && text(doc).includes('zq-second'))).toBe(true);
    });
  });

  describe('what a guest may write', () => {
    async function editor(): Promise<{ g: Guest; item: string; peer: GuestPeer; doc: Y.Doc }> {
      const g = guest();
      const item = note();
      ownerDoc(item).edit((f) => { addParagraph(f, 'p1', 'the owner text'); });
      share(item, ['edit'], g);
      const peer = await join(g);
      const { doc } = await peer.open(1, item);
      return { g, item, peer, doc };
    }
    const refusedWith = async (peer: GuestPeer, item: string, before: string, answer: Record<string, unknown>, reason: string): Promise<void> => {
      expect(answer).toMatchObject({ type: 'refused', reason });
      expect(await peer.closed).toEqual({ code: HUB_GUEST_DOC_CLOSE_REFUSED, reason });
      expect(serverText(item)).toBe(before);
      expect(updates(item).every((u) => u.guest_id === null)).toBe(true);
    };

    it('not under a client ID the guest did not introduce', async () => {
      const { item, peer, doc } = await editor();
      const before = serverText(item);
      const [ownerClient] = [...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()];
      doc.clientID = ownerClient!;
      await refusedWith(peer, item, before, await peer.write(1, paragraphIn('as the owner')), 'client-id');
    });

    it('not with a clock gap', async () => {
      const { item, peer, doc } = await editor();
      const before = serverText(item);
      const [, second] = ['one', 'two'].map((words) => captureUpdates(doc, () => paragraphIn(words)(doc))[0]!);
      await refusedWith(peer, item, before, await peer.push(1, second!), 'clock-gap');
    });

    it('not outside the note schema', async () => {
      const { item, peer } = await editor();
      const before = serverText(item);
      await refusedWith(peer, item, before, await peer.write(1, (d) => { d.getXmlFragment('content').insert(0, [new Y.XmlElement('script')]); }), 'schema');
    });

    it('not a reference to an item they cannot read', async () => {
      const { item, peer } = await editor();
      const hidden = note('Private');
      const before = serverText(item);
      await refusedWith(peer, item, before, await peer.write(1, (d) => {
        const link = new Y.XmlElement('wikilink');
        (d.getXmlFragment('content').get(0) as Y.XmlElement).insert(0, [link]);
        link.setAttribute('targetItemId', hidden);
      }), 'reference');
    });

    it('and never a typed [[Title]] that resolves: not on apply, not when the title appears, not when pinned', async () => {
      const { item, peer } = await editor();
      const other = guest();
      const existing = note('Zq Existing Title');
      expect(await peer.write(1, (d) => {
        const paragraph = d.getXmlFragment('content').get(0) as Y.XmlElement;
        addTextWikilink(paragraph, 'zq existing title');
        addTextWikilink(paragraph, 'Zq Later Title');
      })).toMatchObject({ type: 'ack' });
      store.materializer.run(item);
      const later = note('Zq Later Title');
      share(item, [], other);
      const reader = await join(other);
      const { doc } = await reader.open(1, item);
      store.materializer.run(item);
      const links = sdb.db.prepare('SELECT target_text, to_item_id FROM links WHERE from_item_id = ?').all(item) as Array<{ target_text: string; to_item_id: string | null }>;
      expect(links.map((l) => l.to_item_id)).toEqual([null, null]);
      expect(text(doc)).not.toContain(existing);
      expect(serverText(item)).not.toContain(existing);
      expect(serverText(item)).not.toContain(later);
    });
  });

  describe('a PDF annotation layer', () => {
    it('takes annotations while its attachment is part of the item', async () => {
      const g = guest();
      const item = note();
      const attachment = '01900000-0000-7000-8000-0000000000a1';
      const at = new Date(h.clock.t).toISOString();
      sdb.db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, ?)').run('c'.repeat(64), at);
      sdb.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'a.pdf', 'application/pdf', 1, 'attachment', ?)").run(attachment, item, 'c'.repeat(64), at);
      const { docId } = store.ensurePdfAnnotationLayer(item, attachment);
      share(item, ['edit'], g);
      const peer = await join(g);
      await peer.open(1, item, docId);
      const box = (id: string) => (doc: Y.Doc): void => { new AnnotationLayer(doc).addTextBox({ pageIndex: 0, id, rect: { x: 1, y: 1, width: 40, height: 20 }, text: id }); };
      expect(await peer.write(1, box('a1'))).toMatchObject({ type: 'ack' });
      sdb.db.prepare('UPDATE attachments SET trashed_at = ? WHERE id = ?').run(at, attachment);
      expect(await peer.write(1, box('a2'))).toMatchObject({ type: 'doc-error', code: 'not-found' });
      expect(updates(item).filter((u) => u.guest_id === g.id)).toHaveLength(1);
    });
  });

  describe('access ends', () => {
    async function open(capabilities: ShareCapability[] = ['edit']): Promise<{ g: Guest; item: string; shareId: string; peer: GuestPeer }> {
      const g = guest();
      const item = note();
      const shareId = share(item, capabilities, g);
      const peer = await join(g);
      expect((await peer.open(1, item)).opened).toMatchObject({ type: 'opened' });
      return { g, item, shareId, peer };
    }
    const closedWithin = async (peer: GuestPeer): Promise<{ code: number; reason: string }> =>
      Promise.race([peer.closed, new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('still open after 5 s')), 5000).unref())]);
    const revoked = (reason: string): { code: number; reason: string } => ({ code: REALTIME_CLOSE_CODES.revoked, reason });

    it('when the share is revoked', async () => {
      const { shareId, peer } = await open();
      shares.revoke(shareId, OWNER);
      expect(await closedWithin(peer)).toEqual(revoked('access-ended'));
    });

    it('when the share expires', async () => {
      const g = guest();
      const item = note();
      shares.create({ target: { kind: 'item', id: item }, capabilities: ['edit'], memberGuestIds: [g.id], expiresAt: new Date(h.clock.t + 60_000).toISOString() }, OWNER);
      const peer = await join(g);
      await peer.open(1, item);
      h.clock.t += 61_000;
      expect(await closedWithin(peer)).toEqual(revoked('access-ended'));
    });

    it('when the capabilities change, either way', async () => {
      const narrowed = await open(['edit']);
      shares.update(narrowed.shareId, { basedOnRevision: shares.get(narrowed.shareId)!.revision, capabilities: [] }, OWNER);
      expect(await closedWithin(narrowed.peer)).toEqual(revoked('access-changed'));
      const widened = await open([]);
      shares.update(widened.shareId, { basedOnRevision: shares.get(widened.shareId)!.revision, capabilities: ['edit'] }, OWNER);
      expect(await closedWithin(widened.peer)).toEqual(revoked('access-changed'));
    });

    it('when the item is trashed', async () => {
      const { item, peer } = await open();
      notes.items.trash(item, OWNER);
      expect(await closedWithin(peer)).toEqual(revoked('access-ended'));
    });

    it('when sharing is paused or switched off', async () => {
      for (const settings of [{ enabled: true, paused: true }, { enabled: false, paused: false }]) {
        writeSharingSettings(sdb.db, { enabled: true, paused: false, aiGuestDefault: 'read' }, h.clock.t);
        const { peer } = await open();
        writeSharingSettings(sdb.db, { ...settings, aiGuestDefault: 'read' }, h.clock.t);
        expect(await closedWithin(peer)).toEqual(revoked('sharing-off'));
      }
    });

    it('when the guest\'s sessions are revoked', async () => {
      const { g, peer } = await open();
      guests.revokeAllSessions(g.id, { ownerId: h.ownerId });
      expect(await closedWithin(peer)).toEqual(revoked('session-ended'));
    });
  });

  describe('what a write costs (Milestone 1077)', () => {
    const editor = async (): Promise<{ g: Guest; item: string; peer: GuestPeer; doc: Y.Doc }> => {
      const g = guest();
      const item = note();
      share(item, ['edit'], g);
      const peer = await join(g);
      const { doc } = await peer.open(1, item);
      return { g, item, peer, doc };
    };
    const emptyUpdate = Y.encodeStateAsUpdate(new Y.Doc());
    const usage = (g: Guest): Array<{ day: string; bytes: number; chars: number }> => sdb.db.prepare('SELECT day, bytes, chars FROM guest_doc_usage WHERE guest_id = ? ORDER BY day').all(g.id) as never;
    const spend = (g: Guest, day: string, bytes: number, chars = 0): void => void sdb.db.prepare('INSERT INTO guest_doc_usage(guest_id, day, bytes, chars) VALUES(?, ?, ?, ?)').run(g.id, day, bytes, chars);
    const today = (): string => new Date(h.clock.t).toISOString().slice(0, 10);

    it('reads no document for an empty update, or for a viewer\'s change', async () => {
      const g = guest();
      const item = note();
      ownerDoc(item).edit((f) => { addParagraph(f, 'p1', 'the owner wrote this'); });
      // Something deleted, so that the handshake's own answer carries a delete set.
      ownerDoc(item).edit((f) => { addParagraph(f, 'p2', 'gone'); f.delete(f.length - 1, 1); });
      share(item, [], g);
      const peer = await join(g);
      await peer.open(1, item);
      const diff = vi.spyOn(store, 'diffSince');
      const edit = vi.spyOn(store, 'hubEdit');
      try {
        expect(await peer.push(1, emptyUpdate)).toMatchObject({ type: 'ack', duplicate: true });
        expect(await peer.write(1, paragraphIn('guest text'))).toMatchObject({ type: 'refused', reason: 'read-only' });
        expect(diff).not.toHaveBeenCalled();
        expect(edit).not.toHaveBeenCalled();
      } finally {
        diff.mockRestore();
        edit.mockRestore();
      }
    });

    it('closes a guest who has used up the time the Hub spends on their documents', async () => {
      const { item, peer } = await editor();
      let clock = 0;
      const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1_000));
      try {
        let written = 0;
        for (; written < 6 && peer.ws.readyState === peer.ws.OPEN; written += 1) await Promise.race([peer.write(1, paragraphIn(`write ${written}`)).catch(() => undefined), peer.closed]);
        expect((await peer.closed).code).toBe(REALTIME_CLOSE_CODES.rateLimited);
        expect(serverText(item)).not.toContain('write 4');
      } finally {
        timer.mockRestore();
      }
    });

    it('closes a guest who adds more text in one window than one window allows', async () => {
      const { item, peer } = await editor();
      expect(await peer.write(1, paragraphIn('a'.repeat(200_000)))).toMatchObject({ type: 'ack' });
      void peer.write(1, paragraphIn('b'.repeat(100_000))).catch(() => undefined);
      expect((await peer.closed).code).toBe(REALTIME_CLOSE_CODES.rateLimited);
      expect(serverText(item)).not.toContain('bbbb');
    });

    it('counts what a guest writes and refuses past the day\'s bytes, the total bytes and the text ceilings', async () => {
      const first = await editor();
      expect(await first.peer.write(1, paragraphIn('counted words'))).toMatchObject({ type: 'ack' });
      expect(usage(first.g)).toEqual([{ day: today(), bytes: expect.any(Number), chars: expect.any(Number) }]);
      expect(usage(first.g)[0]!.chars).toBeGreaterThanOrEqual('counted words'.length);
      expect(usage(first.g)[0]!.bytes).toBeGreaterThan('counted words'.length);

      for (const [label, fill] of [
        ['day bytes', (g: Guest) => spend(g, today(), 8 * 1024 * 1024)],
        ['total bytes', (g: Guest) => spend(g, '2020-01-01', 64 * 1024 * 1024)],
        ['day text', (g: Guest) => spend(g, today(), 0, 1024 * 1024)],
        ['total text', (g: Guest) => spend(g, '2020-01-01', 0, 4 * 1024 * 1024)],
      ] as const) {
        const { g, item, peer } = await editor();
        fill(g);
        const before = serverText(item);
        expect(await peer.write(1, paragraphIn('one more')), label).toMatchObject({ type: 'refused', reason: 'quota' });
        expect((await peer.closed).code).toBe(HUB_GUEST_DOC_CLOSE_REFUSED);
        expect(serverText(item)).toBe(before);
      }
    });
  });

  describe('limits', () => {
    it('holds each guest to a number of sockets', async () => {
      const g = guest();
      await join(g);
      await join(g);
      expect(await refusedUpgrade(as(g))).toBe(429);
      await join(guest());
    });

    it('counts frames per guest across their sockets', async () => {
      const g = guest();
      const [one, two] = [await join(g), await join(g)];
      for (let i = 0; i < 35; i += 1) { one.send({ type: 'heartbeat' }); two.send({ type: 'heartbeat' }); }
      const closed = await Promise.race([one.closed, two.closed]);
      expect(closed.code).toBe(REALTIME_CLOSE_CODES.rateLimited);
    });

    it('requires a hello first', async () => {
      const peer = await connectGuest(as(guest()));
      peers.push(peer);
      peer.send({ type: 'heartbeat' });
      expect((await peer.closed).code).toBe(REALTIME_CLOSE_CODES.protocolError);
      expect(peer.ws.readyState).toBe(WebSocket.CLOSED);
    });
  });
});
