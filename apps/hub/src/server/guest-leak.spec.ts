import { createHash } from 'node:crypto';
import https from 'node:https';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { PropertyConfig, PropertyDefKind, ViewQuery } from '@dude-devtools/savesphere';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import { captureUpdates, contentFragment, createNoteDoc, currentStrokeHash, writeRecord } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { transaction } from '@dude-devtools/sqlite-store';
import { createGuestStore } from '../auth/guest/guest-store.js';
import type { GuestStore } from '../auth/guest/guest-store.js';
import type { FakeAccount } from '../auth/oidc/fake-idp.js';
import type { BlobStore } from '../blobs/blob-store.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { createDocStore } from '../savesphere/docs/doc-store.js';
import { welcomedGuest } from '../savesphere/docs/guest-doc-test-client.js';
import type { DocStore } from '../savesphere/docs/doc-store.js';
import { addParagraph, addTextWikilink, addWikilink } from '../savesphere/docs/doc-test-helpers.js';
import { createDocHost } from '../savesphere/docs/wire.js';
import { createNotesServices } from '../savesphere/index.js';
import type { NotesServices } from '../savesphere/index.js';
import { jpegWithMetadata, paint, pngWithMetadata, webpWithMetadata } from '../savesphere/sharing/image-test-helpers.js';
import { createCommentService } from '../savesphere/sharing/comment-service.js';
import { createPublicLinkService, hashLinkPassword } from '../savesphere/sharing/link-service.js';
import type { CreatePublicLinkInput, PublicLinkService } from '../savesphere/sharing/link-service.js';
import { createShareService } from '../savesphere/sharing/share-service.js';
import type { CreateShareInput, ShareService } from '../savesphere/sharing/share-service.js';
import { writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import { memoryMachineKeys } from '../savesphere/vault/vault-fixture.js';
import { createVaultService } from '../savesphere/vault/vault-service.js';
import { CHEAP } from './auth-test-helpers.js';
import type { ApiResult } from './auth-test-helpers.js';
import { GUEST_ROUTE_SWEEP, PUBLIC_ROUTE_SWEEP, untarred } from './guest-sweep-test-helpers.js';
import type { SweepRequest, SweepWorld } from './guest-sweep-test-helpers.js';
import { CROSS_SITE_NAVIGATION, startOidcHub } from './oidc-test-helpers.js';
import type { OidcHub } from './oidc-test-helpers.js';
import { HUB_API_CSP } from '../security/headers.js';
import { tempDir } from './test-helpers.js';

/**
 * The guest leak suite (32-SS6, Milestones 1056 and 1057, PD-270, PD-271, PD-273). One library holds shared and unshared content, several share shapes for two guests and marker strings everywhere a guest must not
 * reach. Every route under `/api/v1/guest/` is called (`guest-sweep-test-helpers.ts`), and no forbidden string or id may appear in any header, body, cursor, decoded document state or unpacked export. Each string is "forbidden to a guest unless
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
  docs: DocStore;
  blobs: BlobStore;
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
  const paths = ensureLayout(tempDir('hub-guest-leak-'));
  const blobs = createLocalBlobStore(paths);
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const db = sdb.db;
  const routes: string[] = [];
  let clock: () => number = Date.now;
  const now = (): number => clock();
  const notes = createNotesServices({ db, now });
  const docs = createDocStore({ db, now, host: createDocHost(notes.ctx, notes.links) });
  const h = await startOidcHub({
    hub: {
      saveSphereDocs: { store: docs },
      saveSphereSharing: { db },
      saveSphereNotes: { services: notes, blobs },
      rateLimit: { flood: OPEN, guestAddress: OPEN, guestSignIn: OPEN, guest: OPEN, publicAddress: OPEN, publicOpen: OPEN },
      configure: (app) => { app.addHook('onRoute', (route) => { for (const method of [route.method].flat()) if (route.url.startsWith('/api/v1/guest/') || route.url.startsWith('/api/v1/public/')) routes.push(`${method === 'HEAD' ? 'GET' : method} ${route.url}`); }); },
    },
  });
  clock = () => h.clock.t;
  const store = createGuestStore({ db: h.hub.hub.db, now });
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
  const item = (key: string, options: { type?: string; typeKey?: string; in?: string[]; tags?: string[] } = {}): string => {
    h.clock.t += 1000;
    return keep(key, notes.items.create({
      type: options.type ?? 'note', title: mark(key), collectionIds: (options.in ?? []).map((n) => ids[n]!), tags: (options.tags ?? []).map(mark),
      ...(options.typeKey === undefined ? {} : { typeId: ids[options.typeKey]! }),
    }, OWNER).id);
  };
  const tagged = (...tags: string[]): ViewQuery => ({ filters: [{ mode: 'or', conditions: tags.map((tag) => ({ field: 'tags', op: 'has', value: mark(tag) })) }] });
  const property = (key: string, typeKey: string, kind: PropertyDefKind, config: PropertyConfig = {}): string =>
    keep(key, notes.structure.properties.create({ typeId: ids[typeKey]!, name: mark(key), kind, config }, OWNER).id);
  const set = (itemKey: string, propertyKey: string, value: string | string[]): void => {
    notes.structure.itemProperties.write(ids[itemKey]!, [{ propertyId: ids[propertyKey]!, value, basedOnRevision: 0 }], OWNER);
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
  keep('sharedCanvas', notes.items.createCanvas({ title: mark('sharedCanvas') }, OWNER).id);

  // A type whose items are shared, with every kind of property a guest can meet, and a type no guest meets.
  keep('jobType', notes.structure.types.create({ name: mark('jobType') }, OWNER).id);
  keep('otherType', notes.structure.types.create({ name: mark('otherType') }, OWNER).id);
  property('statusProp', 'jobType', 'select', { options: [{ id: 'used', name: mark('usedOption'), color: null }, { id: 'unused', name: mark('unusedOption'), color: null }] });
  property('textProp', 'jobType', 'text');
  property('relProp', 'jobType', 'relation', { targetTypeId: ids['jobType']! });
  const rollupOf = (target: string, aggregate: 'unique' | 'count'): PropertyConfig => ({ relationPropertyId: ids['relProp']!, targetPropertyId: ids[target]!, aggregate });
  property('rollupProp', 'jobType', 'rollup', rollupOf('textProp', 'unique'));
  property('countProp', 'jobType', 'rollup', rollupOf('textProp', 'count'));
  property('formulaProp', 'jobType', 'formula', { source: `prop("${ids['textProp']!}")` });
  property('deepProp', 'jobType', 'formula', { source: `prop("${ids['rollupProp']!}")` });
  property('emptyProp', 'jobType', 'text');
  property('otherProp', 'otherType', 'text');

  item('relShared', { typeKey: 'jobType', in: ['rootNb'] });
  item('relSecret', { typeKey: 'jobType' });
  item('typedMixed', { typeKey: 'jobType', in: ['rootNb'] });
  item('typedClean', { typeKey: 'jobType', in: ['rootNb'] });
  item('otherTyped', { typeKey: 'otherType' });
  set('relShared', 'textProp', mark('relSharedText'));
  set('relSecret', 'textProp', mark('relSecretText'));
  set('typedMixed', 'statusProp', 'used');
  set('typedMixed', 'textProp', mark('typedText'));
  set('typedMixed', 'relProp', [ids['relShared']!, ids['relSecret']!]);
  set('typedClean', 'relProp', [ids['relShared']!]);
  set('otherTyped', 'otherProp', mark('otherValue'));

  // Query targets: what each shared query matches, what it must still leave out, and queries nobody shared.
  item('queryHit', { tags: ['tagQuery'] });
  item('queryTask', { type: 'task', tags: ['tagQuery'] });
  item('queryJournal', { type: 'journal', tags: ['tagQuery'] });
  item('queryFlashcard', { type: 'flashcard', tags: ['tagQuery'] });
  item('queryTrashed', { tags: ['tagQuery'] });
  item('viewNote', { typeKey: 'jobType', tags: ['tagView'] });
  item('viewTask', { type: 'task', tags: ['tagView'] });
  item('smartHit', { tags: ['tagSmart'] });
  item('nestedSmartHit', { tags: ['tagNested'] });
  item('otherQueryHit', { tags: ['tagOtherQuery'] });
  set('viewNote', 'statusProp', 'used');

  const smartSearch = notes.structure.savedSearches.create({ name: mark('smartSearch'), query: tagged('tagNested') }, OWNER);
  transaction(db, () => notes.structure.savedSearches.link(smartSearch.id, ids['smartNb']!, OWNER));
  notebook('smartSharedNb');
  keep('smartShared', notes.structure.savedSearches.create({ name: mark('smartSharedSearch'), query: tagged('tagSmart') }, OWNER).id);
  transaction(db, () => notes.structure.savedSearches.link(ids['smartShared']!, ids['smartSharedNb']!, OWNER));
  keep('search', notes.structure.savedSearches.create({ name: mark('searchName'), query: tagged('tagQuery', 'searchFilterValue') }, OWNER).id);
  keep('view', notes.structure.views.create({ name: mark('viewName'), kind: 'board', query: { ...tagged('tagView', 'viewFilterValue'), groupBy: ids['statusProp']! } }, OWNER).id);
  keep('otherSearch', notes.structure.savedSearches.create({ name: mark('otherSearchName'), query: tagged('tagOtherQuery', 'otherFilterValue') }, OWNER).id);
  keep('otherView', notes.structure.views.create({ name: mark('otherViewName'), kind: 'list', query: tagged('tagOtherQuery') }, OWNER).id);
  notes.items.trash(ids['trashed']!, OWNER);
  notes.items.trash(ids['queryTrashed']!, OWNER);
  notes.collections.trash(ids['trashedNb']!, OWNER);

  // Links, passages, files and fields that are not part of the metadata read model, on shared and unshared items alike.
  notes.links.create({ fromItemId: ids['sharedNote']!, toItemId: ids['unshared']!, kind: 'related', label: mark('linkLabel') });
  notes.links.create({ fromItemId: ids['sharedNote']!, toItemId: ids['sharedSecond']!, kind: 'related', label: mark('sharedLinkLabel') });
  notes.links.create({ fromItemId: ids['unshared']!, toItemId: ids['sharedSecond']!, kind: 'related' });
  const passage = db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b1', 'paragraph', ?, 'h')");
  passage.run(ids['unshared']!, mark('unsharedBody'));
  passage.run(ids['journal']!, mark('journalBody'));
  db.prepare('UPDATE items SET source_meta = ? WHERE id = ?').run(JSON.stringify({ from: mark('sourceMeta') }), ids['sharedNote']!);
  const files: Array<{ itemId: string; attachmentId: string }> = [];
  const attach = async (attachmentId: string, key: string, name: string, content: string, mediaType = 'text/plain'): Promise<void> => {
    const stored = await blobs.put(Buffer.from(content));
    db.prepare('INSERT OR IGNORE INTO blobs(sha256, size, created_at) VALUES(?, ?, ?)').run(stored.sha256, stored.size, new Date(now()).toISOString());
    db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, ?, ?, ?, 'attachment', ?)")
      .run(attachmentId, ids[key]!, stored.sha256, name, mediaType, stored.size, new Date(now()).toISOString());
    files.push({ itemId: ids[key]!, attachmentId });
  };
  await attach('att-1', 'sharedNote', mark('sharedAttachment'), mark('sharedFileBytes'));
  await attach('att-2', 'unshared', mark('unsharedAttachment'), mark('unsharedFileBytes'));
  await attach('att-3', 'sharedNote', mark('trashedAttachment'), mark('trashedFileBytes'));
  db.prepare("UPDATE attachments SET trashed_at = ? WHERE id = 'att-3'").run(new Date(now()).toISOString());
  await attach('att-bob', 'bobOnly', mark('bobAttachment'), mark('bobFileBytes'));
  // Asked for through an item that does not own them.
  files.push({ itemId: ids['sharedNote']!, attachmentId: 'att-2' }, { itemId: ids['sharedSecond']!, attachmentId: 'att-1' }, { itemId: ids['bobOnly']!, attachmentId: 'att-1' }, { itemId: ids['sharedNote']!, attachmentId: 'no-such-file' });
  const versions: Array<{ itemId: string; versionId: string }> = [];
  const snapshot = (key: string, label?: string): void => {
    h.clock.t += 1000;
    const versionId = docs.createSnapshot(ids[key]!, label === undefined ? 'idle' : 'named', label === undefined ? {} : { label: mark(label) });
    versions.push({ itemId: ids[key]!, versionId });
  };

  // Documents (Milestone 1058): each shared one holds something its guest must not be handed. Sharing a note hands out its text, its aliases, its unresolved typed links and the IDs its links point at.
  const write = (ref: Parameters<DocStore['applyUpdate']>[0], doc: Y.Doc, change: () => void): void => {
    for (const update of captureUpdates(doc, change)) docs.applyUpdate(ref, update, null);
  };
  const noteDoc = createNoteDoc();
  const noteId = ids['sharedNote']!;
  write(noteId, noteDoc, () => noteDoc.transact(() => {
    const paragraph = addParagraph(contentFragment(noteDoc), 'b1', mark('sharedBody'));
    addWikilink(paragraph, ids['unshared']!, mark('wikilinkLabel'));
    addTextWikilink(paragraph, mark('unresolvedText'));
    addParagraph(contentFragment(noteDoc), 'b2', mark('deletedText'));
    const ink = new Y.XmlElement('inkBlock');
    contentFragment(noteDoc).push([ink]);
    ink.setAttribute('blockId', 'ink1');
  }));
  // A version from before anything was deleted: history hands it out (the owner chose that).
  snapshot('sharedNote', 'snapshotLabel');
  write(noteId, noteDoc, () => contentFragment(noteDoc).delete(1, 1));
  const stroke = (strokeId: string) => ({ id: strokeId, tool: 'pen' as const, brush: 'pressure-pen' as const, size: 2.4, color: 'auto', startTime: 1, points: [0, 1, 2].map((i) => ({ x: i * 5, y: i * 3, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });
  write(noteId, noteDoc, () => { const strokes = new InkStore(noteDoc, { container: 'ink:ink1' }); strokes.add(stroke('s1')); strokes.add(stroke('s2')); });
  write(noteId, noteDoc, () => { writeRecord(noteDoc, 'ink1', { lines: [{ text: mark('erasedInk'), strokeIds: ['s1'] }], engine: 'test', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(noteDoc, 'ink1'), recognizedAt: 1, source: 'device' }); });
  write(noteId, noteDoc, () => noteDoc.getMap('ink:ink1').delete('s1'));
  // A version holding the recognition of the erased stroke: stale there too.
  snapshot('sharedNote');
  docs.materializer.run(noteId);
  // A typed link that names an unshared item: pinned to its ID before the note leaves.
  const secondDoc = createNoteDoc();
  write(ids['sharedSecond']!, secondDoc, () => secondDoc.transact(() => addTextWikilink(addParagraph(contentFragment(secondDoc), 'b1', 'see '), 'zq-unsharedInParent-marker')));
  // A version saved while the link was still typed as a title.
  snapshot('sharedSecond');
  docs.materializer.run(ids['sharedSecond']!);
  for (const [key, text] of [['unshared', 'unsharedHistory'], ['bobOnly', 'bobBody']] as const) {
    const other = createNoteDoc();
    write(ids[key]!, other, () => other.transact(() => addParagraph(contentFragment(other), 'b1', mark(text))));
    docs.materializer.run(ids[key]!);
    snapshot(key);
  }
  // A version asked for through an item it does not belong to.
  for (const version of [...versions]) versions.push({ itemId: ids[version.itemId === ids['sharedNote'] ? 'sharedSecond' : 'sharedNote']!, versionId: version.versionId });
  versions.push({ itemId: ids['sharedNote']!, versionId: 'no-such-version' });
  // A canvas with an older card that stored a title, and recognition of a stroke that was erased.
  const canvas = new Y.Doc();
  write({ itemId: ids['sharedCanvas']!, docId: canvasDocId(ids['sharedCanvas']!) }, canvas, () => canvas.transact(() => {
    canvas.getMap<Y.Map<unknown>>('elements').set('card1', new Y.Map<unknown>([['k', 'card'], ['z', 'a0'], ['w', 240], ['h', 120], ['d', { item: ids['unshared']!, title: mark('cardTitle') }]]));
    new CanvasStore(canvas).add({ id: 't1', kind: 'text', w: 200, h: 40, text: mark('canvasText') });
    canvas.getMap('inktext:canvas').set('gone', { engine: 'e', version: '1', language: 'en', source: 'device', at: 1, lines: [{ text: mark('canvasErased'), strokeIds: ['gone-stroke'] }] });
  }));
  docs.canvasCards.run(ids['sharedCanvas']!);

  // PDF annotation layers: a shared one holding the recognition of erased handwriting, and an unshared one.
  const layers: Array<{ itemId: string; docId: string }> = [];
  for (const [attachmentId, key, marker] of [['pdf-1', 'sharedSecond', 'pdfErased'], ['pdf-2', 'unshared', 'unsharedPdf']] as const) {
    await attach(attachmentId, key, 'a.pdf', `${key} pdf bytes`, 'application/pdf');
    const { docId } = docs.ensurePdfAnnotationLayer(ids[key]!, attachmentId);
    const layer = new Y.Doc();
    write({ itemId: ids[key]!, docId }, layer, () => layer.getMap('inktext:pg1').set('lines', [{ text: mark(marker), strokeIds: [] }]));
    layers.push({ itemId: ids[key]!, docId });
  }
  // A layer asked for through an item that does not own it.
  layers.push({ itemId: ids['sharedNote']!, docId: layers[1]!.docId });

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
  keep('notebookShare', share({ target: { kind: 'notebook', id: ids['rootNb']! }, capabilities: ['comment', 'history', 'download', 'search'], includedItemIds: [ids['included']!], memberGuestIds: members }));
  keep('itemShare', share({ target: { kind: 'item', id: ids['single']! }, capabilities: ['edit'], includedItemIds: [ids['sharedCanvas']!], memberGuestIds: members }));
  keep('taskShare', share({ target: { kind: 'task-list', source: 'notebook', id: ids['choresNb']! }, capabilities: ['tasks'], memberGuestIds: members }));
  keep('searchShare', share({ target: { kind: 'saved-search', id: ids['search']! }, capabilities: ['comment'], includedItemIds: [ids['querySubject']!], memberGuestIds: members }));
  keep('viewShare', share({ target: { kind: 'view', id: ids['view']! }, capabilities: ['comment'], memberGuestIds: members }));
  keep('viewListShare', share({ target: { kind: 'task-list', source: 'view', id: ids['view']! }, capabilities: ['tasks'], memberGuestIds: members }));
  keep('expiredShare', share({ target: { kind: 'item', id: ids['expired']! }, capabilities: [], expiresAt: new Date(now() + 1000).toISOString(), memberGuestIds: members }));
  keep('smartShare', share({ target: { kind: 'saved-search', id: ids['smartShared']! }, capabilities: ['comment'], memberGuestIds: members }));
  keep('revokedShare', share({ target: { kind: 'item', id: ids['revoked']! }, capabilities: [], memberGuestIds: members }));
  shares.revoke(ids['revokedShare']!, OWNER);
  keep('bobShare', share({ target: { kind: 'item', id: ids['bobOnly']! }, capabilities: ['trash', 'history', 'download', 'search'], memberGuestIds: [bob.id] }));
  h.clock.t += 2000; // the short share has expired

  const inviteToken = invite('newcomer@example.com').token;

  // The owner's comments on a shared item, an unshared one and bob's, each with a quote-bearing marker body; then each asked for through another item too.
  const commenting = createCommentService({ ctx: notes.ctx, docs: () => docs });
  const comments: Array<{ itemId: string; threadId: string; commentId: string }> = [];
  for (const [key, marker] of [['sharedNote', 'sharedComment'], ['unshared', 'unsharedComment'], ['bobOnly', 'bobComment']] as const) {
    const made = commenting.create(ids[key]!, { kind: 'item' }, mark(marker), { kind: 'owner', id: OWNER.id, name: 'Owner' });
    comments.push({ itemId: ids[key]!, threadId: made.id, commentId: made.comments[0]!.id });
  }
  comments.push({ ...comments[1]!, itemId: ids['sharedNote']! }, { ...comments[2]!, itemId: ids['sharedNote']! });

  const call: World['call'] = (guest, request) => h.call(request.method, request.path, {
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(request.csrf === true ? { csrf: guest.csrf } : {}),
    ...(request.anonymous === true ? {} : { headers: { cookie: `__Host-dude_guest=${guest.cookie}` } }),
  });

  const shareKeys = ['notebookShare', 'itemShare', 'taskShare', 'searchShare', 'viewShare', 'viewListShare', 'smartShare', 'expiredShare', 'revokedShare', 'bobShare'];
  return {
    h, sdb, store, notes, shares, routes, ids, universe, ann, bob, cat, inviteToken, call, share, docs, blobs,
    sweepWorld: () => ({
      shareIds: shareKeys.map((key) => ids[key]!),
      notebookIds: Object.keys(ids).filter((key) => key.endsWith('Nb')).map((key) => ids[key]!),
      itemIds: [...(db.prepare('SELECT id FROM items').all() as unknown as Array<{ id: string }>).map((r) => r.id), ids['vaultNote']!, MISSING_ITEM],
      layers,
      inviteToken,
      queries: [...universe].filter(([key]) => !key.startsWith('id:')).map(([, value]) => value),
      attachments: files,
      versions,
      comments,
    }),
    close: async () => { await h.close(); docs.dispose(); sdb.close(); },
  };
}

/** What ann was given by notebook, item, task list and include; then by the shared queries. */
const ANN_ITEMS = [
  'sharedNote', 'sharedSecond', 'childNote', 'childEvent', 'included', 'single', 'choreTask', 'choreSubTask', 'relShared', 'typedMixed', 'typedClean',
  'querySubject', 'queryHit', 'queryTask', 'viewNote', 'viewTask', 'smartHit', 'sharedCanvas',
];

/** What a document hands ann beyond her metadata: the note's own words, the aliases and unresolved typed links its owner wrote, and the IDs (never the titles) its links and cards point at (PD-273). */
const DOCUMENT_ALLOWED = ['canvasText', 'sharedBody', 'wikilinkLabel', 'unresolvedText', 'id:unshared', 'id:unsharedInParent'];

/** A comment on an item the guest can read is answered by the comment routes, and by no other. */
const COMMENT_ROUTES = (markers: readonly string[]): Record<string, readonly string[]> => Object.fromEntries(['/comment-threads', '/replies', '/resolve', '/reopen'].map((end) => [end, markers]));

/** What the content routes hand each guest beyond the metadata, by the end of the route. Everything else stays forbidden there too: an export names no unshared id, and nothing is handed out trashed. */
const CONTENT_ALLOWED: Record<'ann' | 'bob' | 'cat', Readonly<Record<string, readonly string[]>>> = {
  ann: {
    '/document': DOCUMENT_ALLOWED,
    // A version from before sharing holds what was deleted since.
    '/history/:versionId': [...DOCUMENT_ALLOWED, 'deletedText'],
    '/search': ['sharedBody', 'wikilinkLabel', 'unresolvedText'],
    '/attachments': ['sharedAttachment'],
    '/attachments/:attachmentId': ['sharedAttachment', 'sharedFileBytes'],
    ...COMMENT_ROUTES(['sharedComment']),
    '/export': ['canvasText', 'sharedBody', 'wikilinkLabel', 'unresolvedText', 'sharedAttachment', 'sharedFileBytes'],
  },
  bob: {
    '/search': ['bobBody'],
    '/history/:versionId': ['bobBody'],
    '/attachments': ['bobAttachment'],
    '/attachments/:attachmentId': ['bobAttachment', 'bobFileBytes'],
    ...COMMENT_ROUTES(['bobComment']),
    '/export': ['bobBody', 'bobAttachment', 'bobFileBytes'],
    '/document': ['bobBody'],
  },
  cat: {},
};

/** What each guest may be told. Everything else seeded is forbidden to them. */
const ALLOWED: Record<'ann' | 'bob' | 'cat', readonly string[]> = {
  ann: [
    'rootNb', 'childNb', 'choresNb', 'smartSharedNb', 'searchName', 'viewName',
    ...ANN_ITEMS,
    'tagShared', 'tagSingle', 'tagQuery', 'tagView', 'tagSmart',
    // Properties of a shared item's type that have a value, and the chosen option only.
    'statusProp', 'textProp', 'relProp', 'rollupProp', 'countProp', 'formulaProp', 'deepProp', 'usedOption', 'typedText', 'relSharedText',
    ...['rootNb', 'childNb', 'choresNb', ...ANN_ITEMS, 'notebookShare', 'itemShare', 'taskShare', 'searchShare', 'viewShare', 'viewListShare', 'smartShare'].map((key) => `id:${key}`),
    ...['statusProp', 'textProp', 'relProp', 'rollupProp', 'countProp', 'formulaProp', 'deepProp'].map((key) => `id:${key}`),
  ],
  bob: ['bobOnly', 'tagBob', 'id:bobOnly', 'id:bobShare', 'id:bobGuest', 'bobEmail'],
  cat: [],
};

const forbiddenFor = (w: World, who: keyof typeof ALLOWED): Array<[string, string]> => [...w.universe].filter(([key]) => !ALLOWED[who].includes(key));

/** The bytes of a document state and everything a holder can read back from it. */
function decoded(stateBase64: string): string {
  const bytes = Buffer.from(stateBase64, 'base64');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytes);
  const roots = [...doc.share.keys()].map((name) => (name === 'content' ? doc.getXmlFragment(name).toString() : JSON.stringify(doc.getMap(name).toJSON())));
  return `${bytes.toString('utf8')}\n${roots.join('\n')}`;
}

/** Headers and body as sent, the document a state decodes to, the files of an export, plus what any cursor in the body decodes to. Lower-cased: tag names are stored case-folded. */
function seen(res: ApiResult): string {
  const cursor = typeof res.json?.nextCursor === 'string' ? Buffer.from(res.json.nextCursor, 'base64url').toString('utf8') : '';
  const state = typeof res.json?.stateBase64 === 'string' ? decoded(res.json.stateBase64) : '';
  // A file as bytes too, so nothing hides behind a text decoding.
  const binary = res.json === undefined || res.json === null ? res.raw.bytes?.toString('latin1') ?? '' : '';
  const archive = res.raw.headers['content-type'] === 'application/gzip' ? [...untarred(res.raw.bytes!)].map(([path, bytes]) => `${path}\n${bytes.toString('utf8')}`).join('\n') : '';
  return `${JSON.stringify(res.raw.headers)}\n${res.raw.body}\n${state}\n${archive}\n${cursor}\n${binary}`.toLowerCase();
}

function expectNothingForbidden(res: ApiResult, forbidden: Array<[string, string]>, where: string): void {
  const text = seen(res);
  const leaked = forbidden.filter(([, value]) => text.includes(value.toLowerCase())).map(([key]) => key);
  expect(leaked, `${where} answered ${res.status}`).toEqual([]);
}

/** Calls every swept route as `guest`, following cursors, and returns the answers. */
async function sweep(w: World, guest: Guest, writes = false): Promise<Array<{ route: string; request: SweepRequest; res: ApiResult }>> {
  const world = w.sweepWorld();
  const answers: Array<{ route: string; request: SweepRequest; res: ApiResult }> = [];
  const entries = Object.entries(GUEST_ROUTE_SWEEP).filter(([, entry]) => (entry.writes === true) === writes).sort(([, a], [, b]) => Number(a.endsSession === true) - Number(b.endsSession === true));
  for (const [route, entry] of entries) {
    // A new hour for each write route, so the guest's hourly write budget does not answer 429 for the routes swept last (Milestone 1070).
    if (writes) w.h.clock.t += 60 * 60 * 1000;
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

/** What this route may hand this guest; the most specific (longest) route ending wins. */
function contentOf(who: keyof typeof CONTENT_ALLOWED, route: string): readonly string[] {
  const ending = Object.keys(CONTENT_ALLOWED[who]).filter((end) => route.endsWith(end)).sort((a, b) => b.length - a.length)[0];
  return ending === undefined ? [] : CONTENT_ALLOWED[who][ending]!;
}

const titlesOf = (res: ApiResult): string[] => (res.json.items as Array<{ title: string }>).map((i) => i.title.slice(3, -'-marker'.length)).sort();
const get = (w: World, guest: Guest, path: string): Promise<ApiResult> => w.call(guest, { method: 'GET', path });

describe('guest leak sweep', () => {
  let w: World;
  beforeAll(async () => { w = await seed(); }, 60_000);
  afterAll(async () => { await w.close(); });

  it('covers every registered guest and public route, and lists no route that is not registered', () => {
    expect([...new Set(w.routes)].sort()).toEqual([...Object.keys(GUEST_ROUTE_SWEEP), ...Object.keys(PUBLIC_ROUTE_SWEEP), 'POST /api/v1/public/open'].sort());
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
      const content = contentOf(who, route);
      expectNothingForbidden(res, forbidden.filter(([key]) => !content.includes(key)), `${request.method} ${request.path}`);
      if (request.path.startsWith('/guest/') && res.status !== 429) expect(res.raw.headers['cache-control'], request.path).toBe('no-store');
    }
    // Not vacuous: every route answered successfully at least once (cat has no share to open).
    const succeeded = new Set(answers.filter((a) => a.res.status === 200).map((a) => a.route));
    const expected = Object.keys(GUEST_ROUTE_SWEEP).filter((route) => GUEST_ROUTE_SWEEP[route]!.socket !== true && GUEST_ROUTE_SWEEP[route]!.writes !== true && (who !== 'cat' || !/:shareId|:itemId/.test(route)));
    expect([...succeeded].sort()).toEqual(expected.sort());
  }, 300_000);

  it.each(['ann', 'bob', 'cat'] as const)('sends nothing %s was not given over the document socket', async (who) => {
    const session = w.store.createSession(w[who].id);
    const peer = await welcomedGuest({
      url: `wss://127.0.0.1:${w.h.hub.port}/api/v1/guest/doc`, ca: w.h.hub.tls.certPem,
      headers: { cookie: `__Host-dude_guest=${session.token}`, origin: `https://127.0.0.1:${w.h.hub.port}` },
    });
    const world = w.sweepWorld();
    const wanted = [...world.itemIds.map((item) => ({ item, docId: undefined as string | undefined })), ...world.layers.map((layer) => ({ item: layer.itemId, docId: layer.docId as string | undefined }))];
    const replicas: string[] = [];
    for (const { item, docId } of wanted) {
      const { opened, doc } = await peer.open(1, item, docId);
      if (opened.type === 'opened') replicas.push(decoded(Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64')));
      peer.send({ type: 'close', channel: 1 });
    }
    const text = [...replicas, ...peer.payloads.map((p) => Buffer.from(p.body).toString('utf8')), JSON.stringify(peer.controls.filter((m) => m.type !== 'opened'))].join('\n').toLowerCase();
    const content = who === 'ann' ? DOCUMENT_ALLOWED : who === 'bob' ? ['bobBody'] : [];
    const leaked = forbiddenFor(w, who).filter(([key, value]) => !content.includes(key) && text.includes(value.toLowerCase())).map(([key]) => key);
    expect(leaked).toEqual([]);
    if (who === 'cat') expect(replicas).toEqual([]);
    else expect(replicas.length).toBeGreaterThan(0);
    peer.destroy();
  }, 120_000);

  it('hands out each shared document prepared, and audits that the owner content changed', async () => {
    const read = async (key: string, query = ''): Promise<string> => decoded((await get(w, w.ann, `/guest/items/${w.ids[key]}/document${query}`)).json.stateBase64);
    const note = await read('sharedNote');
    for (const kept of ['zq-sharedBody-marker', 'zq-wikilinkLabel-marker', 'zq-unresolvedText-marker', `targetItemId="${w.ids['unshared']}"`]) expect(note).toContain(kept);
    expect(await read('sharedSecond')).toContain(`targetItemId="${w.ids['unsharedInParent']}"`);
    expect(await read('sharedCanvas')).toContain(w.ids['unshared']);
    const pdf = w.sweepWorld().layers[0]!;
    const layer = await get(w, w.ann, `/guest/items/${pdf.itemId}/document?docId=${encodeURIComponent(pdf.docId)}`);
    expect(layer.json).toMatchObject({ docId: pdf.docId, kind: 'pdf-annotations' });
    const events = w.h.hub.hub.db.prepare("SELECT actor_kind, detail_json FROM audit_events WHERE event = 'savesphere.doc-prepared'").all() as unknown as Array<{ actor_kind: string; detail_json: string }>;
    expect(events.length).toBeGreaterThan(0);
    expect(new Set(events.map((e) => e.actor_kind))).toEqual(new Set(['guest']));
  });

  it('gives ann exactly the seven shares that reach something, with only the shared names', async () => {
    const res = await get(w, w.ann, '/guest/shares');
    const entry = (key: string, kind: string, title: string, capabilities: string[]): unknown => ({ shareId: w.ids[key], kind, title: `zq-${title}-marker`, capabilities, expiresAt: null });
    expect(res.json.shares).toHaveLength(7);
    expect(res.json.shares).toEqual(expect.arrayContaining([
      entry('notebookShare', 'notebook', 'rootNb', ['comment', 'history', 'download', 'search']),
      entry('itemShare', 'item', 'single', ['edit']),
      entry('taskShare', 'task-list', 'choresNb', ['tasks']),
      entry('searchShare', 'saved-search', 'searchName', ['comment']),
      entry('viewShare', 'view', 'viewName', ['comment']),
      entry('viewListShare', 'task-list', 'viewName', ['tasks']),
      entry('smartShare', 'saved-search', 'smartSharedNb', ['comment']),
    ]));
  });

  it('lists what each shared query matches now, and tells nothing about the query itself', async () => {
    const list = async (key: string): Promise<string[]> => titlesOf(await get(w, w.ann, `/guest/shares/${w.ids[key]}/items`));
    expect(await list('searchShare')).toEqual(['queryHit', 'querySubject', 'queryTask']);
    expect(await list('viewShare')).toEqual(['viewNote', 'viewTask']);
    expect(await list('viewListShare')).toEqual(['viewTask']);
    expect(await list('smartShare')).toEqual(['smartHit']);
    for (const key of ['searchShare', 'viewShare', 'viewListShare', 'smartShare']) {
      const res = await get(w, w.ann, `/guest/shares/${w.ids[key]}`);
      expect(Object.keys(res.json.share).sort()).toEqual(['capabilities', 'expiresAt', 'kind', 'shareId', 'title']);
      expect(res.json.notebooks).toEqual([]);
      expect((await get(w, w.ann, `/guest/shares/${w.ids[key]}/items?notebookId=${w.ids['smartSharedNb']}`)).status).toBe(404);
    }
    const base = `/guest/shares/${w.ids['searchShare']}/items`;
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const res: ApiResult = await get(w, w.ann, `${base}?limit=1${cursor === null ? '' : `&cursor=${cursor}`}`);
      paged.push(...res.json.items.map((i: { id: string }) => i.id));
      cursor = res.json.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual((await get(w, w.ann, base)).json.items.map((i: { id: string }) => i.id));
    expect(new Set(paged).size).toBe(3);
  });

  it('tells a shared item’s properties, with a private placeholder for whatever reads something unshared', async () => {
    const properties = async (key: string): Promise<Record<string, unknown>> => {
      const res = await get(w, w.ann, `/guest/items/${w.ids[key]}`);
      return Object.fromEntries((res.json.item.properties as Array<{ name: string; private: boolean; value: unknown; related?: unknown }>).map((p) => [p.name.slice(3, -'-marker'.length), p.related ?? (p.private ? 'PRIVATE' : p.value)]));
    };
    const relShared = { itemId: w.ids['relShared'], title: 'zq-relShared-marker' };
    expect(await properties('typedMixed')).toEqual({
      statusProp: 'zq-usedOption-marker', textProp: 'zq-typedText-marker', relProp: [relShared, { private: true }],
      rollupProp: 'PRIVATE', countProp: 'PRIVATE', formulaProp: 'zq-typedText-marker', deepProp: 'PRIVATE',
    });
    const clean = await properties('typedClean');
    expect(clean).toMatchObject({ relProp: [relShared], countProp: 1 });
    expect(JSON.stringify([clean['rollupProp'], clean['deepProp']])).toContain('zq-relSharedText-marker');
    expect(await properties('single')).toEqual({});
  });

  it('turns what a rollup reads private, or readable, on the next request', async () => {
    const rollup = async (): Promise<{ private: boolean }> =>
      (await get(w, w.ann, `/guest/items/${w.ids['typedClean']}`)).json.item.properties.find((p: { propertyId: string }) => p.propertyId === w.ids['rollupProp']);
    w.notes.items.trash(w.ids['relShared']!, OWNER);
    expect(await rollup()).toMatchObject({ private: true, value: null });
    w.notes.items.restore(w.ids['relShared']!, OWNER);
    expect(await rollup()).toMatchObject({ private: false });
  });

  it('lists links among shared items, unshared targets as placeholders and no unshared backlinks', async () => {
    const note = (await get(w, w.ann, `/guest/items/${w.ids['sharedNote']}`)).json.item;
    expect(note.links).toHaveLength(3);
    expect(note.links).toEqual(expect.arrayContaining([
      { kind: 'related', target: { itemId: w.ids['sharedSecond'], title: 'zq-sharedSecond-marker' } },
      { kind: 'related', target: { private: true } },
      { kind: 'wikilink', target: { private: true } },
    ]));
    expect(note.backlinks).toEqual([]);
    const second = (await get(w, w.ann, `/guest/items/${w.ids['sharedSecond']}`)).json.item;
    expect(second.backlinks).toEqual([{ kind: 'related', itemId: w.ids['sharedNote'], title: 'zq-sharedNote-marker' }]);
    const related = (await get(w, w.ann, `/guest/items/${w.ids['relShared']}`)).json.item;
    expect(related.backlinks.map((b: { kind: string; itemId: string }) => [b.kind, b.itemId]).sort()).toEqual([['property', w.ids['typedClean']], ['property', w.ids['typedMixed']]].sort());
  });

  it('lists a notebook share with its nested notebooks and nothing above the shared root', async () => {
    const res = await get(w, w.ann, `/guest/shares/${w.ids['notebookShare']}`);
    expect(res.json.notebooks).toEqual([
      { id: w.ids['rootNb'], name: 'zq-rootNb-marker', parentId: null },
      { id: w.ids['childNb'], name: 'zq-childNb-marker', parentId: w.ids['rootNb'] },
    ]);
    const base = `/guest/shares/${w.ids['notebookShare']}/items`;
    expect(titlesOf(await get(w, w.ann, base))).toEqual(['childEvent', 'childNote', 'included', 'relShared', 'sharedNote', 'sharedSecond', 'typedClean', 'typedMixed']);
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
    expect(new Set(paged).size).toBe(8);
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
      capabilities: ['comment', 'history', 'download', 'search'], tags: ['zq-tagshared-marker'], notebooks: [{ id: w.ids['rootNb'], name: 'zq-rootNb-marker' }],
      properties: [], links: expect.any(Array), backlinks: [],
    });
    const single = await get(w, w.ann, `/guest/items/${w.ids['single']}`);
    expect(single.json.item).toMatchObject({ capabilities: ['edit'], notebooks: [] });
  });

  it('answers the same 404 for unshared, never-shareable, trashed, vault and unknown items', async () => {
    const bodies = new Set<string>();
    for (const id of [...['unshared', 'unsharedInParent', 'journal', 'flashcard', 'trashed', 'inTrashedNb', 'queryJournal', 'queryFlashcard', 'queryTrashed', 'nestedSmartHit', 'otherQueryHit', 'relSecret', 'otherTyped', 'expired', 'revoked', 'bobOnly', 'vaultNote'].map((key) => w.ids[key]!), MISSING_ITEM]) {
      const res = await get(w, w.ann, `/guest/items/${id}`);
      expect(res.status).toBe(404);
      bodies.add(res.raw.body);
    }
    expect(bodies.size).toBe(1);
  });

  it('refuses an owner session, a bearer and no credential on the read routes', async () => {
    const owner = await w.h.signIn();
    for (const route of Object.keys(GUEST_ROUTE_SWEEP).filter((r) => r.startsWith('GET '))) {
      const path = route.slice('GET /api/v1'.length).replace(':shareId', w.ids['notebookShare']!).replace(':itemId', w.ids['sharedNote']!).replace(':attachmentId', 'att-1').replace(':versionId', 'v1')
        + (route.endsWith('/search') ? '?q=a' : '');
      expect((await w.h.call('GET', path)).status, `anonymous ${path}`).toBe(401);
      expect((await w.h.call('GET', path, { cookie: owner.cookie })).status, `owner ${path}`).toBe(401);
      expect((await w.h.call('GET', path, { headers: { cookie: `__Host-dude_guest=${w.ann.cookie}`, authorization: 'Bearer dob_x' } })).status, `bearer ${path}`).toBe(401);
    }
  });
});

describe('guest write sweep', () => {
  let w: World;
  beforeAll(async () => { w = await seed(); }, 60_000);
  afterAll(async () => { await w.close(); });

  /**
   * Everything the owner keeps, apart from the items a guest here may change (ann may edit `single` and the canvas included in that share and work the tasks of the two task lists, bob may delete
   * `bobOnly`).
   */
  const owners = (who: 'ann' | 'bob' | 'cat'): unknown[] => {
    const tasks = who === 'ann' ? ['choreTask', 'choreSubTask', 'viewTask'] : [];
    const may = JSON.stringify(['single', 'sharedCanvas', 'bobOnly', ...tasks].map((key) => w.ids[key]));
    const rows = (sql: string): unknown => w.sdb.db.prepare(sql.replace('(may)', '(SELECT value FROM json_each(?))')).all(may);
    return [
      rows('SELECT id, type, title, trashed_at FROM items WHERE id NOT IN (may) ORDER BY id'),
      rows('SELECT item_id, collection_id FROM collection_members WHERE item_id NOT IN (may) ORDER BY 1, 2'),
      rows('SELECT item_id, tag_id FROM item_tags WHERE item_id NOT IN (may) ORDER BY 1, 2'),
      rows('SELECT item_id, property_id, revision FROM item_properties WHERE item_id NOT IN (may) ORDER BY 1, 2'),
      rows('SELECT id, item_id FROM attachments WHERE item_id NOT IN (may) ORDER BY id'),
      w.sdb.db.prepare('SELECT id, parent_id, name, trashed_at FROM collections ORDER BY id').all(),
      w.sdb.db.prepare('SELECT c.id, c.body, t.resolved_at FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.item_id = ? ORDER BY c.id').all(w.ids['unshared']!),
    ];
  };

  it.each(['ann', 'bob', 'cat'] as const)('tells %s nothing they were not given and changes nothing they may not', async (who) => {
    const session = w.store.createSession(w[who].id);
    const before = owners(who);
    const answers = await sweep(w, { id: w[who].id, cookie: session.token, csrf: session.csrfToken }, true);
    for (const { route, request, res } of answers) {
      expect(res.status, `${route} ${request.path}`).toBeLessThan(500);
      expect(res.status, `${route} ${request.path}`).not.toBe(429);
      const content = contentOf(who, route);
      expectNothingForbidden(res, forbiddenFor(w, who).filter(([key]) => !content.includes(key)), `${request.method} ${request.path}`);
    }
    expect(owners(who)).toEqual(before);
    const succeeded = [...new Set(answers.filter((a) => a.res.status === 200).map((a) => a.route))].sort();
    const threadRoutes = ['', '/:threadId/reopen', '/:threadId/replies', '/:threadId/resolve'].map((end) => `POST /api/v1/guest/items/:itemId/comment-threads${end}`);
    const expected = who === 'ann' ? ['PATCH /api/v1/guest/items/:itemId', 'PATCH /api/v1/guest/items/:itemId/task', ...threadRoutes, 'POST /api/v1/guest/items/:itemId/task/complete']
      : who === 'bob' ? ['GET /api/v1/guest/shares/:shareId/trash', 'POST /api/v1/guest/items/:itemId/restore', 'POST /api/v1/guest/items/:itemId/trash'] : [];
    expect(succeeded).toEqual(expected);
  }, 300_000);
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

  it('follows a query as items start and stop matching, and drops it with its search or view', async () => {
    const added = w.notes.items.create({ type: 'note', title: 'added later', tags: ['zq-tagQuery-marker'] }, OWNER).id;
    const status = async (): Promise<number> => (await get(w, w.ann, `/guest/items/${added}`)).status;
    expect(await status()).toBe(200);
    w.notes.items.trash(added, OWNER);
    expect(await status()).toBe(404);
    w.notes.structure.savedSearches.delete(w.ids['search']!, OWNER);
    expect(await sharedStatus('queryHit')).toBe(404);
    expect(await sharedStatus('querySubject')).toBe(404);
    w.notes.structure.views.delete(w.ids['view']!, OWNER);
    expect(await sharedStatus('viewNote')).toBe(404);
    expect(await sharedStatus('viewTask')).toBe(404);
    w.notes.collections.trash(w.ids['smartSharedNb']!, OWNER);
    expect(await sharedStatus('smartHit')).toBe(404);
  });

  it('revoking a share, pausing, turning sharing off and revoking the guest each end access at once', async () => {
    w.shares.revoke(w.ids['itemShare']!, OWNER);
    expect(await sharedStatus('single')).toBe(404);
    for (const settings of [{ enabled: true, paused: true }, { enabled: false, paused: false }]) {
      writeSharingSettings(w.sdb.db, { ...settings, aiGuestDefault: 'read' }, w.h.clock.t);
      const note = `/guest/items/${w.ids['sharedNote']}`;
      const share = `/guest/shares/${w.ids['notebookShare']}`;
      for (const path of ['/guest/shares', share, `${share}/items`, `${share}/export`, note, `${note}/document`, '/guest/search?q=marker', `${note}/attachments`, `${note}/attachments/att-1`, `${note}/export`, `${note}/history`, `${note}/history/v1`]) {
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

describe('guest content: search, files, export and history', () => {
  let w: World;
  beforeAll(async () => { w = await seed(); }, 60_000);
  afterAll(async () => { await w.close(); });

  const item = (key: string, rest = ''): string => `/guest/items/${w.ids[key]}${rest}`;
  const found = async (q: string, extra = ''): Promise<string[]> => {
    const res = await get(w, w.ann, `/guest/search?q=${encodeURIComponent(q)}${extra}`);
    expect(res.status, q).toBe(200);
    return res.json.results.map((r: { item: { id: string } }) => r.item.id);
  };
  const exported = async (path: string): Promise<Map<string, string>> => {
    const res = await get(w, w.ann, path);
    expect(res.status, path).toBe(200);
    expect(res.raw.headers['content-type']).toBe('application/gzip');
    expect(res.raw.headers['content-disposition']).toContain('attachment;');
    return new Map([...untarred(res.raw.bytes!)].map(([name, bytes]) => [name, bytes.toString('utf8')]));
  };
  /** Every stored version, document state and update: reading as a guest must not change them. */
  const stored = (): string => JSON.stringify(['SELECT id, hex(state) AS s FROM doc_snapshots ORDER BY id', 'SELECT doc_id, hex(state) AS s, last_seq FROM doc_state ORDER BY doc_id', 'SELECT COUNT(*) AS n FROM doc_updates'].map((sql) => w.sdb.db.prepare(sql).all()));

  it('answers a missing capability exactly like a missing item', async () => {
    // `single` is shared with `edit` only: read, and no search, download or history.
    w.sdb.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) SELECT 'att-single', ?, blob_sha256, name, media_type, size, role, created_at FROM attachments WHERE id = 'att-1'").run(w.ids['single']!);
    expect((await get(w, w.ann, item('single', '/attachments'))).json.attachments.map((a: { id: string }) => a.id)).toEqual(['att-single']);
    const same = async (held: string, unknown: string): Promise<void> => {
      const [a, b] = [await get(w, w.ann, held), await get(w, w.ann, unknown)];
      expect([a.status, a.raw.body], held).toEqual([404, b.raw.body]);
    };
    const gone = `/guest/items/${MISSING_ITEM}`;
    await same(item('single', '/attachments/att-single'), `${gone}/attachments/att-single`);
    await same(item('single', '/export'), `${gone}/export`);
    await same(item('single', '/history'), `${gone}/history`);
    await same(item('single', '/history/v1'), `${gone}/history/v1`);
    await same(`/guest/shares/${w.ids['itemShare']}/export`, '/guest/shares/no-such-share/export');
    await same(`/guest/search?q=marker&shareId=${w.ids['itemShare']}`, '/guest/search?q=marker&shareId=no-such-share');
    expect(await found('zq-single-marker')).toEqual([]);
  });

  it('finds only what the guest can read, by the words the guest can be shown', async () => {
    const before = stored();
    const res = await get(w, w.ann, '/guest/search?q=sharedBody');
    expect(res.json.results).toHaveLength(1);
    expect(res.json.results[0].item.id).toBe(w.ids['sharedNote']);
    expect(res.json.results[0].snippet).toMatchObject({ blockId: 'b1', kind: 'paragraph' });
    const { text, ranges } = res.json.results[0].snippet;
    expect(ranges.map((r: { start: number; end: number }) => text.slice(r.start, r.end))).toContain('sharedBody');
    expect(await found('zq-unresolvedText-marker')).toEqual([w.ids['sharedNote']]);
    expect(await found('zq-sharedSecond-marker')).toEqual([w.ids['sharedSecond']]);
    // Unshared, journal and deleted text; a linked title (the owner's search finds that through its own index); a title typed as a link; stale recognition; a file name.
    for (const hidden of ['unsharedBody', 'journalBody', 'deletedText', 'unshared', 'unsharedInParent', 'erasedInk', 'unsharedPdf', 'unsharedHistory', 'sharedAttachment']) {
      expect(await found(`zq-${hidden}-marker`), hidden).toEqual([]);
    }
    expect(w.notes.search.search({ q: 'zq-unshared-marker' }).results.map((r) => r.item.id)).toContain(w.ids['sharedNote']);
    expect(stored()).toBe(before);

    const all = await found('marker');
    expect(all.length).toBeGreaterThan(3);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page: ApiResult = await get(w, w.ann, `/guest/search?q=marker&limit=2${cursor === null ? '' : `&cursor=${cursor}`}`);
      paged.push(...page.json.results.map((r: { item: { id: string } }) => r.item.id));
      cursor = page.json.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual(all);
  });

  it('searches OCR and transcript text only with AI text, and only of a live file', async () => {
    const db = w.sdb.db;
    const sha = (db.prepare("SELECT blob_sha256 AS s FROM attachments WHERE id = 'att-1'").get() as { s: string }).s;
    db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, created_at) VALUES('art1', ?, 'ocr', ?, 'ocr', '1', ?)").run(w.ids['sharedNote']!, sha, new Date().toISOString());
    db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 1000000000, 'img.art1', 'ocr', 'zq-ocrText-marker', 'h')").run(w.ids['sharedNote']!);
    expect(await found('zq-ocrText-marker')).toEqual([]);
    const reading = w.share({ target: { kind: 'item', id: w.ids['sharedNote']! }, capabilities: ['aiText'], memberGuestIds: [w.ann.id] });
    expect(await found('zq-ocrText-marker')).toEqual([w.ids['sharedNote']]);
    db.prepare("UPDATE attachments SET trashed_at = ? WHERE id = 'att-1'").run(new Date().toISOString());
    expect(await found('zq-ocrText-marker')).toEqual([]);
    db.prepare("UPDATE attachments SET trashed_at = NULL WHERE id = 'att-1'").run();
    w.shares.revoke(reading, OWNER);
    expect(await found('zq-ocrText-marker')).toEqual([]);
  });

  it('lists live files and serves them by attachment id, inert and never stored', async () => {
    const list = (await get(w, w.ann, item('sharedSecond', '/attachments'))).json.attachments;
    expect(list).toEqual([expect.objectContaining({ id: 'pdf-1', name: 'a.pdf', mediaType: 'application/pdf', annotationDocId: w.sweepWorld().layers[0]!.docId })]);
    expect(list[0]).not.toHaveProperty('sha256');
    const viewed = await get(w, w.ann, item('sharedSecond', '/attachments/pdf-1?disposition=inline'));
    expect(viewed.status).toBe(200);
    expect(viewed.raw.body).toBe('sharedSecond pdf bytes');
    expect(viewed.raw.headers).toMatchObject({ 'content-type': 'application/pdf', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': `${HUB_API_CSP}; sandbox` });
    expect(viewed.raw.headers['content-disposition']).toMatch(/^inline;/);
    expect(w.h.hub.hub.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE event = 'guest.downloaded'").get()).toEqual({ n: 0 });
    const pdf = await get(w, w.ann, item('sharedSecond', '/attachments/pdf-1'));
    expect(pdf.raw.headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-security-policy': HUB_API_CSP });
    expect(pdf.raw.headers['content-disposition']).toMatch(/^attachment;/);
    const part = await w.h.call('GET', item('sharedSecond', '/attachments/pdf-1'), { headers: { cookie: `__Host-dude_guest=${w.ann.cookie}`, range: 'bytes=0-5' } });
    expect([part.status, part.raw.body]).toEqual([206, 'shared']);
    expect((await get(w, w.ann, item('sharedNote', '/attachments'))).json.attachments.map((a: { id: string }) => a.id)).toEqual(['att-1']);
    const unknown = await get(w, w.ann, item('sharedNote', '/attachments/no-such-file'));
    for (const id of ['att-3', 'att-2', 'pdf-1']) {
      const res = await get(w, w.ann, item('sharedNote', `/attachments/${id}`));
      expect([res.status, res.raw.body], id).toEqual([404, unknown.raw.body]);
    }
    const sha = createHash('sha256').update('sharedSecond pdf bytes').digest('hex');
    expect((await get(w, w.ann, item('sharedSecond', `/attachments/${sha}`))).status).toBe(404);
    const rows = w.h.hub.hub.db.prepare("SELECT actor_kind FROM audit_events WHERE event = 'guest.downloaded'").all();
    expect(rows).toEqual([{ actor_kind: 'guest' }]);
  });

  it('shows a viewable file to a guest who may only read, and downloads nothing', async () => {
    // `single` is shared with `edit` only.
    const add = w.sdb.db.prepare("INSERT OR REPLACE INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) SELECT ?, ?, blob_sha256, ?, ?, size, 'attachment', created_at FROM attachments WHERE id = 'att-1'");
    const files = { 'v-png': 'image/png', 'v-video': 'video/mp4', 'v-pdf': 'application/pdf', 'v-svg': 'image/svg+xml', 'v-html': 'text/html', 'v-text': 'text/plain', 'v-zip': 'application/zip' };
    for (const [id, type] of Object.entries(files)) add.run(id, w.ids['single']!, id, type);
    const list = (await get(w, w.ann, item('single', '/attachments'))).json.attachments as Array<{ id: string; sha256?: string }>;
    expect(list.filter((a) => a.sha256 !== undefined).map((a) => a.id)).toEqual(['v-png']);
    for (const [id, type] of [['v-png', 'image/png'], ['v-video', 'video/mp4'], ['v-pdf', 'application/pdf']] as const) {
      for (const query of ['', '?disposition=inline']) {
        const res = await get(w, w.ann, item('single', `/attachments/${id}${query}`));
        expect(res.status, `${id}${query}`).toBe(200);
        expect(res.raw.headers).toMatchObject({ 'content-type': type, 'x-content-type-options': 'nosniff', 'content-security-policy': `${HUB_API_CSP}; sandbox`, 'cache-control': 'no-store' });
        expect(res.raw.headers['content-disposition']).toMatch(/^inline;/);
      }
    }
    const unknown = await get(w, w.ann, item('single', '/attachments/no-such-file'));
    for (const path of ['v-png?disposition=attachment', 'v-pdf?disposition=attachment', 'v-svg', 'v-svg?disposition=inline', 'v-html?disposition=inline', 'v-text?disposition=inline', 'v-zip']) {
      const res = await get(w, w.ann, item('single', `/attachments/${path}`));
      expect([res.status, res.raw.body], path).toEqual([404, unknown.raw.body]);
    }
    // With download, a type that can run is still never inline.
    for (const [id, type] of [['v-svg', 'image/svg+xml'], ['v-html', 'text/html']] as const) add.run(`d-${id}`, w.ids['sharedNote']!, id, type);
    for (const id of ['d-v-svg', 'd-v-html']) {
      const res = await get(w, w.ann, item('sharedNote', `/attachments/${id}?disposition=inline`));
      expect(res.raw.headers['content-disposition'], id).toMatch(/^attachment;/);
    }
    w.sdb.db.prepare("DELETE FROM attachments WHERE id LIKE 'v-%' OR id LIKE 'd-v-%'").run();
  });

  it('hands out saved versions prepared like the live document, through their own item only, changing nothing', async () => {
    const before = stored();
    const list = (await get(w, w.ann, item('sharedNote', '/history'))).json;
    expect(list.versions).toHaveLength(2);
    expect(Object.keys(list.versions[0]).sort()).toEqual(['createdAt', 'versionId']);
    const paged = (await get(w, w.ann, item('sharedNote', '/history?limit=1'))).json;
    expect(paged.versions).toEqual([list.versions[0]]);
    expect((await get(w, w.ann, item('sharedNote', `/history?limit=1&cursor=${paged.nextCursor}`))).json).toEqual({ versions: [list.versions[1]], nextCursor: null });
    const version = async (key: string, id: string): Promise<string> => decoded((await get(w, w.ann, item(key, `/history/${id}`))).json.stateBase64);
    const oldest = await version('sharedNote', list.versions[1].versionId);
    expect(oldest).toContain('zq-deletedText-marker');
    const newest = await version('sharedNote', list.versions[0].versionId);
    for (const gone of ['zq-deletedText-marker', 'zq-erasedInk-marker']) expect(newest).not.toContain(gone);
    const typed = (await get(w, w.ann, item('sharedSecond', '/history'))).json.versions[0].versionId;
    const linked = await version('sharedSecond', typed);
    expect(linked).toContain(`targetItemId="${w.ids['unsharedInParent']}"`);
    expect(linked).not.toContain('zq-unsharedInParent-marker');
    const unknown = await get(w, w.ann, item('sharedSecond', '/history/no-such-version'));
    const others = w.sweepWorld().versions.filter((v) => v.itemId === w.ids['unshared'] || v.itemId === w.ids['bobOnly']).map((v) => v.versionId);
    for (const id of [list.versions[0].versionId, ...others]) {
      const res = await get(w, w.ann, item('sharedSecond', `/history/${id}`));
      expect([res.status, res.raw.body]).toEqual([404, unknown.raw.body]);
    }
    expect(stored()).toBe(before);
  });

  it('exports readable copies of what may be downloaded, with private placeholders', async () => {
    const before = stored();
    const one = await exported(item('sharedNote', '/export'));
    expect([...one.keys()].sort()).toEqual(['items/zq-sharedNote-marker.ink/ink1.svg', 'items/zq-sharedNote-marker.md', 'originals/zq-sharedAttachment-marker']);
    expect(one.get('originals/zq-sharedAttachment-marker')).toBe('zq-sharedFileBytes-marker');
    expect(one.get('items/zq-sharedNote-marker.md')).toContain('[[Private item|zq-wikilinkLabel-marker]]');
    const typed = await exported(item('typedMixed', '/export'));
    expect(typed.get('items/zq-typedMixed-marker.md')).toContain('["zq-relShared-marker","Private item"]');
    expect(typed.get('items/zq-typedMixed-marker.md')).toContain('"zq-rollupProp-marker": "Private"');
    const share = await exported(`/guest/shares/${w.ids['notebookShare']}/export`);
    expect([...share.keys()].filter((name) => name.endsWith('.md'))).toHaveLength(8);
    expect([...share.values()].join('\n')).toContain('[[Private item]]');
    expect(stored()).toBe(before);

    // A canvas, once downloadable and searchable: an older card's stored title is never used.
    expect(await found('zq-canvasText-marker')).toEqual([]);
    w.share({ target: { kind: 'item', id: w.ids['sharedCanvas']! }, capabilities: ['download', 'search'], memberGuestIds: [w.ann.id] });
    expect(await found('zq-canvasText-marker')).toEqual([w.ids['sharedCanvas']]);
    for (const hidden of ['cardTitle', 'canvasErased']) expect(await found(`zq-${hidden}-marker`), hidden).toEqual([]);
    const canvas = await exported(item('sharedCanvas', '/export'));
    expect(canvas.get('items/zq-sharedCanvas-marker.svg')).toContain('>Private item</text>');
    expect([...canvas.values()].join('\n')).not.toContain('zq-cardTitle-marker');
    expect(w.h.hub.hub.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE event = 'guest.exported'").get()).toEqual({ n: 4 });
  });
});

describe('a renamed link target keeps its old title from guests', () => {
  let w: World;
  beforeAll(async () => {
    w = await seed();
    // `sharedSecond` still holds the link as typed text; nothing has read it yet.
    const id = w.ids['unsharedInParent']!;
    w.universe.set('renamedUnshared', 'zq-renamedUnshared-marker');
    w.notes.items.update(id, { basedOnRevision: w.notes.items.get(id)!.revision, patch: { title: 'zq-renamedUnshared-marker' } }, OWNER);
  }, 60_000);
  afterAll(async () => { await w.close(); });

  const OLD = 'zq-unsharedInParent-marker';
  const second = (rest: string): Promise<ApiResult> => get(w, w.ann, `/guest/items/${w.ids['sharedSecond']}${rest}`);
  const check = (res: ApiResult): void => {
    const state = decoded(res.json.stateBase64);
    expect(state).toContain(`targetItemId="${w.ids['unsharedInParent']}"`);
    expect(state).not.toContain(OLD);
    expect(state).not.toContain('zq-renamedUnshared-marker');
  };

  it('on a live read, then in a version saved while the link was still typed', async () => {
    check(await second('/document'));
    const [version] = (await second('/history')).json.versions;
    const saved = createNoteDoc();
    Y.applyUpdate(saved, (w.sdb.db.prepare('SELECT state FROM doc_snapshots WHERE id = ?').get(version.versionId) as { state: Uint8Array }).state);
    expect(contentFragment(saved).toString()).toContain(OLD);
    check(await second(`/history/${version.versionId}`));
    // The live read pinned the OWNER's document too, exactly as for a current title.
    const owned = createNoteDoc();
    Y.applyUpdate(owned, w.docs.getState(w.ids['sharedSecond']!).state);
    expect(contentFragment(owned).toString()).not.toContain(OLD);
  });

  it('in search and export', async () => {
    expect((await get(w, w.ann, `/guest/search?q=${OLD}`)).json.results).toEqual([]);
    const res = await second('/export');
    const text = [...untarred(res.raw.bytes!)].map(([, bytes]) => bytes.toString('utf8')).join('\n');
    expect(text).toContain('[[Private item]]');
    expect(text).not.toContain(OLD);
    expect(text).not.toContain('zq-renamedUnshared-marker');
  });

  it('on every route', async () => {
    const session = w.store.createSession(w.ann.id);
    const forbidden = forbiddenFor(w, 'ann');
    expect(forbidden.map(([key]) => key)).toEqual(expect.arrayContaining(['unsharedInParent', 'renamedUnshared']));
    for (const { route, request, res } of await sweep(w, { id: w.ann.id, cookie: session.token, csrf: session.csrfToken })) {
      const ending = Object.keys(CONTENT_ALLOWED.ann).filter((end) => route.endsWith(end)).sort((a, b) => b.length - a.length)[0];
      const content = ending === undefined ? [] : CONTENT_ALLOWED.ann[ending]!;
      expectNothingForbidden(res, forbidden.filter(([key]) => !content.includes(key)), `${request.method} ${request.path}`);
    }
  }, 300_000);
});

// ── Public links (Milestone 1062) ─────────────────────────────────────────────────────────────────────────

const LINK_PASSWORD = 'a password for this link';

interface Visit {
  linkId: string;
  token: string;
  cookie: string;
}

/** What each link may tell, by universe key. Everything else seeded is forbidden on it. */
const NOTEBOOK_ITEMS = ['sharedNote', 'sharedSecond', 'childNote', 'childEvent', 'included', 'relShared', 'typedMixed', 'typedClean'];
const reached = (items: string[], others: string[] = []): string[] => [...others, ...items, ...items.map((key) => `id:${key}`), ...others.filter((key) => key.endsWith('Nb')).map((key) => `id:${key}`)];
/** By route ending: what the content of the notebook's items adds (the shared note's words, its aliases, the IDs its links point at, its files). */
const NOTE_CONTENT: Readonly<Record<string, readonly string[]>> = {
  '/document': ['canvasText', 'sharedBody', 'wikilinkLabel', 'unresolvedText', 'id:unshared', 'id:unsharedInParent'],
  '/attachments': ['sharedAttachment'],
  '/attachments/:attachmentId': ['sharedAttachment', 'sharedFileBytes'],
};
const LINKS: Readonly<Record<string, { allowed: string[]; content: Readonly<Record<string, readonly string[]>> }>> = {
  notebook: { allowed: reached(NOTEBOOK_ITEMS, ['rootNb', 'childNb']), content: NOTE_CONTENT },
  hidden: { allowed: reached(NOTEBOOK_ITEMS, ['rootNb', 'childNb']), content: { ...NOTE_CONTENT, '/attachments/:attachmentId': [] } },
  unstripped: { allowed: reached(NOTEBOOK_ITEMS, ['rootNb', 'childNb']), content: NOTE_CONTENT },
  password: { allowed: reached(NOTEBOOK_ITEMS, ['rootNb', 'childNb']), content: NOTE_CONTENT },
  item: { allowed: reached(['single', 'sharedCanvas']), content: { '/document': ['canvasText', 'id:unshared'] } },
  tasks: { allowed: reached(['choreTask', 'choreSubTask'], ['choresNb']), content: {} },
  search: { allowed: reached(['queryHit', 'queryTask', 'querySubject'], ['searchName']), content: {} },
  view: { allowed: reached(['viewNote', 'viewTask'], ['viewName']), content: {} },
  viewList: { allowed: reached(['viewTask'], ['viewName']), content: {} },
  smart: { allowed: reached(['smartHit'], ['smartSharedNb']), content: {} },
};

interface PublicWorld extends World {
  links: PublicLinkService;
  visits: Record<string, Visit>;
  open(token: string, password?: string): Promise<ApiResult>;
  visit(name: string, request: SweepRequest, extra?: Record<string, string>): Promise<ApiResult>;
  get(name: string, path: string, extra?: Record<string, string>): Promise<ApiResult>;
}

/** The seeded library plus photos full of metadata, live handwriting recognition and one visit on each kind of link. */
async function seedPublic(): Promise<PublicWorld> {
  const w = await seed();
  const db = w.sdb.db;
  const now = (): number => w.h.clock.t;

  const painted = paint();
  const at = new Date(now()).toISOString();
  const photos: Array<[string, Buffer, string]> = [
    ['photo-jpeg', jpegWithMetadata(painted.jpeg, 'zq-photo-marker'), 'image/jpeg'],
    ['photo-png', pngWithMetadata(painted.png, 'zq-photo-marker'), 'image/png'],
    ['photo-webp', webpWithMetadata(painted.webp, 'zq-photo-marker'), 'image/webp'],
    // Called a text file; its bytes say what it is.
    ['photo-hidden', jpegWithMetadata(painted.jpeg, 'zq-photo-marker', 1), 'text/plain'],
    ['photo-gif', Buffer.from('GIF89a zq-photo-marker-gif'), 'image/gif'],
    ['photo-broken', Buffer.from('\xff\xd8\xff\xe1\xff\xffzq-photo-marker-broken', 'latin1'), 'image/jpeg'],
  ];
  const world = w.sweepWorld();
  for (const [id, bytes, mediaType] of photos) {
    const stored = await w.blobs.put(bytes);
    db.prepare('INSERT OR IGNORE INTO blobs(sha256, size, created_at) VALUES(?, ?, ?)').run(stored.sha256, stored.size, at);
    db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, ?, ?, ?, 'attachment', ?)")
      .run(id, w.ids['sharedNote']!, stored.sha256, `${id}.bin`, mediaType, stored.size, at);
    (world.attachments as Array<{ itemId: string; attachmentId: string }>).push({ itemId: w.ids['sharedNote']!, attachmentId: id });
  }
  w.universe.set('photo', 'zq-photo-marker');
  w.sweepWorld = () => world;

  // Recognition that still covers ink the documents hold: a guest is given it, a public visitor is not.
  const noteDoc = createNoteDoc();
  Y.applyUpdate(noteDoc, w.docs.hubEdit({ itemId: w.ids['sharedNote']!, docId: noteBodyDocId(w.ids['sharedNote']!) }, (doc) => Y.encodeStateAsUpdate(doc)).result);
  for (const update of captureUpdates(noteDoc, () => writeRecord(noteDoc, 'ink1', { lines: [{ text: 'zq-liveInk-marker', strokeIds: ['s2'] }], engine: 'test', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(noteDoc, 'ink1'), recognizedAt: 1, source: 'device' }))) {
    w.docs.applyUpdate(w.ids['sharedNote']!, update, null);
  }
  w.docs.hubEdit({ itemId: w.ids['sharedCanvas']!, docId: canvasDocId(w.ids['sharedCanvas']!) }, (doc) => {
    doc.getMap('inktext:canvas').set('t1', { engine: 'e', version: '1', language: 'en', source: 'device', at: 1, lines: [{ text: 'zq-liveCanvasInk-marker', strokeIds: ['t1'] }] });
  });
  w.universe.set('liveInk', 'zq-liveInk-marker');
  w.universe.set('liveCanvasInk', 'zq-liveCanvasInk-marker');

  const links = createPublicLinkService(w.notes.ctx);
  const open: PublicWorld['open'] = (token, password) => w.h.call('POST', '/public/open', { body: { token, ...(password === undefined ? {} : { password }) } });
  const visits: Record<string, Visit> = {};
  const make = async (name: string, input: CreatePublicLinkInput, password?: string): Promise<void> => {
    const made = links.create({ ...input, ...(password === undefined ? {} : { password: await hashLinkPassword(password, CHEAP) }) }, OWNER);
    const res = await open(made.token, password);
    const cookie = /__Host-dude_visit_[^;]+/.exec([res.raw.headers['set-cookie'] ?? []].flat().join('\n'))?.[0];
    expect(cookie, `${name}: ${res.status} ${res.raw.body}`).toBeDefined();
    visits[name] = { linkId: made.link.id, token: made.token, cookie: cookie! };
  };
  const ids = w.ids;
  const notebook = { target: { kind: 'notebook' as const, id: ids['rootNb']! }, includedItemIds: [ids['included']!] };
  await make('notebook', notebook);
  await make('hidden', { ...notebook, hideDownloads: true });
  await make('unstripped', { ...notebook, stripMetadata: false });
  await make('password', notebook, LINK_PASSWORD);
  await make('item', { target: { kind: 'item', id: ids['single']! }, includedItemIds: [ids['sharedCanvas']!] });
  await make('tasks', { target: { kind: 'task-list', source: 'notebook', id: ids['choresNb']! } });
  await make('search', { target: { kind: 'saved-search', id: ids['search']! }, includedItemIds: [ids['querySubject']!] });
  await make('view', { target: { kind: 'view', id: ids['view']! } });
  await make('viewList', { target: { kind: 'task-list', source: 'view', id: ids['view']! } });
  await make('smart', { target: { kind: 'saved-search', id: ids['smartShared']! } });

  const visit: PublicWorld['visit'] = (name, request, extra = {}) => w.h.call(request.method, request.path, { headers: { cookie: visits[name]!.cookie, ...extra } });
  return { ...w, links, visits, open, visit, get: (name, path, extra) => visit(name, { method: 'GET', path }, extra) };
}

/** Starts reading a file, holds back, makes the change, then reads on: how much arrived, and whether it ended whole. */
function readSlowly(h: OidcHub, path: string, cookie: string, change: () => void): Promise<{ received: number; complete: boolean }> {
  return new Promise((resolve, reject) => {
    let received = 0;
    const req = https.request({ host: '127.0.0.1', port: h.hub.port, path, ca: h.hub.tls.certPem, servername: 'localhost', headers: { cookie, host: `localhost:${h.hub.port}` } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
      res.once('data', () => {
        res.pause();
        setTimeout(() => {
          change();
          res.resume();
        }, 100);
      });
      res.on('data', (chunk: Buffer) => { received += chunk.length; });
      res.on('error', () => undefined);
      res.on('close', () => resolve({ received, complete: res.complete }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function publicSweep(w: PublicWorld, name: string): Promise<Array<{ route: string; request: SweepRequest; res: ApiResult }>> {
  const world = w.sweepWorld();
  const answers: Array<{ route: string; request: SweepRequest; res: ApiResult }> = [];
  for (const [route, requests] of Object.entries(PUBLIC_ROUTE_SWEEP)) {
    for (const request of requests(w.visits[name]!.linkId, world)) {
      let next: SweepRequest | undefined = request;
      for (let page = 0; next !== undefined && page < 100; page += 1) {
        const res: ApiResult = await w.visit(name, next);
        answers.push({ route, request: next, res });
        const cursor: unknown = res.json?.nextCursor;
        next = typeof cursor === 'string' ? { ...request, path: `${request.path}${request.path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` } : undefined;
      }
    }
  }
  return answers;
}

const publicHeaders = (res: ApiResult): unknown => [res.raw.headers['x-robots-tag'], res.raw.headers['referrer-policy'], res.raw.headers['cache-control'], String(res.raw.headers['content-security-policy']).startsWith("default-src 'none'; frame-ancestors 'none'")];
const PUBLIC_HEADERS = ['noindex, nofollow, noarchive', 'no-referrer', 'no-store', true];

describe('public link leak sweep', () => {
  let w: PublicWorld;
  beforeAll(async () => { w = await seedPublic(); }, 60_000);
  afterAll(async () => { await w.close(); });

  it.each(Object.keys(LINKS))('answers a visitor of the %s link nothing the link does not publish, on any route', async (name) => {
    const link = LINKS[name]!;
    const forbidden = [...w.universe].filter(([key]) => !link.allowed.includes(key));
    const answers = await publicSweep(w, name);
    for (const { route, request, res } of answers) {
      expect(res.status, `${route} ${request.path}`).toBeLessThan(500);
      expect(publicHeaders(res), request.path).toEqual(PUBLIC_HEADERS);
      const ending = Object.keys(link.content).filter((end) => route.endsWith(end)).sort((a, b) => b.length - a.length)[0];
      const content = ending === undefined ? [] : link.content[ending]!;
      // The unstripped link sends the stored file: its metadata is the point of that option.
      const extra = name === 'unstripped' && route.endsWith('/attachments/:attachmentId') ? ['photo'] : [];
      expectNothingForbidden(res, forbidden.filter(([key]) => !content.includes(key) && !extra.includes(key)), `${name}: ${request.path}`);
    }
    // Not vacuous: every route answered successfully. A file is served only where the link reaches one.
    const succeeded = new Set(answers.filter((a) => a.res.status === 200).map((a) => a.route));
    const expected = Object.keys(PUBLIC_ROUTE_SWEEP).filter((route) => !route.endsWith(':attachmentId') || LINKS[name]!.content['/attachments'] !== undefined);
    expect([...succeeded].sort()).toEqual(expected.sort());
  }, 300_000);

  it('takes a visit for its own link only, and no other credential', async () => {
    const world = w.sweepWorld();
    const owner = await w.h.signIn();
    const session = w.store.createSession(w.ann.id);
    const other = w.visits['item']!;
    const own = w.visits['notebook']!;
    for (const [route, requests] of Object.entries(PUBLIC_ROUTE_SWEEP)) {
      const request = requests(own.linkId, world)[0]!;
      const statuses = async (headers: Record<string, string>): Promise<number> => (await w.h.call('GET', request.path, { headers })).status;
      expect(await statuses({}), `anonymous ${route}`).toBe(401);
      expect(await statuses({ cookie: owner.cookie }), `owner ${route}`).toBe(401);
      expect(await statuses({ cookie: `__Host-dude_guest=${session.token}` }), `guest ${route}`).toBe(401);
      expect(await statuses({ cookie: other.cookie }), `another link ${route}`).toBe(401);
      // The other visit's value under this link's cookie name.
      expect(await statuses({ cookie: `__Host-dude_visit_${own.linkId}=${other.cookie.split('=')[1]}` }), `renamed ${route}`).toBe(401);
      expect(await statuses({ cookie: own.cookie, authorization: 'Bearer dob_x' }), `bearer ${route}`).toBe(401);
    }
    // And a visit opens nothing else.
    for (const path of [`/guest/items/${w.ids['sharedNote']}`, '/guest/shares', '/savesphere/public-links', `/savesphere/items/${w.ids['sharedNote']}`]) {
      expect((await w.get('notebook', path)).status, path).toBe(401);
    }
  });

  it('lists each link’s items live, with private placeholders and no tags or properties', async () => {
    const list = async (name: string): Promise<string[]> => titlesOf(await w.get(name, `/public/links/${w.visits[name]!.linkId}/items`));
    expect(await list('notebook')).toEqual(['childEvent', 'childNote', 'included', 'relShared', 'sharedNote', 'sharedSecond', 'typedClean', 'typedMixed']);
    expect(await list('item')).toEqual(['sharedCanvas', 'single']);
    expect(await list('tasks')).toEqual(['choreSubTask', 'choreTask']);
    expect(await list('search')).toEqual(['queryHit', 'querySubject', 'queryTask']);
    expect(await list('view')).toEqual(['viewNote', 'viewTask']);
    expect(await list('viewList')).toEqual(['viewTask']);
    expect(await list('smart')).toEqual(['smartHit']);
    const id = w.visits['notebook']!.linkId;
    expect((await w.get('notebook', `/public/links/${id}/share`)).json).toEqual({
      share: { kind: 'notebook', title: 'zq-rootNb-marker' },
      notebooks: [{ id: w.ids['rootNb'], name: 'zq-rootNb-marker', parentId: null }, { id: w.ids['childNb'], name: 'zq-childNb-marker', parentId: w.ids['rootNb'] }],
    });
    const note = (await w.get('notebook', `/public/links/${id}/items/${w.ids['sharedNote']}`)).json.item;
    expect(Object.keys(note).sort()).toEqual(['backlinks', 'createdAt', 'id', 'links', 'notebooks', 'title', 'type', 'updatedAt']);
    expect(note.links).toEqual(expect.arrayContaining([{ kind: 'related', target: { private: true } }, { kind: 'wikilink', target: { private: true } }]));
    // A query share follows the library.
    w.notes.items.create({ type: 'note', title: 'zq-laterMatch-marker', tags: ['zq-tagQuery-marker', 'zq-searchFilterValue-marker'] }, OWNER);
    expect(await list('search')).toContain('laterMatch');
  });

  it('answers the same 404 for unticked, never-shareable, trashed, vault and unknown items', async () => {
    const id = w.visits['notebook']!.linkId;
    const bodies = new Set<string>();
    for (const item of [...['unshared', 'journal', 'flashcard', 'trashed', 'inTrashedNb', 'single', 'choreTask', 'vaultNote'].map((key) => w.ids[key]!), MISSING_ITEM]) {
      for (const tail of ['', '/document', '/attachments', '/attachments/att-1']) {
        const res = await w.get('notebook', `/public/links/${id}/items/${item}${tail}`);
        expect(res.status, `${item}${tail}`).toBe(404);
        bodies.add(res.raw.body);
      }
    }
    expect(bodies.size).toBe(1);
  });

  it('gives the note without any recognition, which a guest is still given, and changes nothing of the owner’s', async () => {
    const state = async (key: string): Promise<string> => decoded((await w.get('notebook', `/public/links/${w.visits['notebook']!.linkId}/items/${w.ids[key]}/document`)).json.stateBase64);
    const note = await state('sharedNote');
    expect(note).toContain('zq-sharedBody-marker');
    expect(note).not.toContain('zq-liveInk-marker');
    const canvas = decoded((await w.get('item', `/public/links/${w.visits['item']!.linkId}/items/${w.ids['sharedCanvas']}/document`)).json.stateBase64);
    expect(canvas).toContain('zq-canvasText-marker');
    expect(canvas).not.toContain('zq-liveCanvasInk-marker');
    expect(decoded((await get(w, w.ann, `/guest/items/${w.ids['sharedNote']}/document`)).json.stateBase64)).toContain('zq-liveInk-marker');
    expect(await state('sharedNote')).toBe(note);
  });

  it('prepares a public document once per saved revision, and again when a typed title starts to name an item', async () => {
    const path = `/public/links/${w.visits['notebook']!.linkId}/items/${w.ids['sharedNote']}/document`;
    const body = async (): Promise<string> => (await w.get('notebook', path)).json.stateBase64 as string;
    const first = await body();
    const work = vi.spyOn(w.docs, 'hubEdit');
    try {
      expect(await body()).toBe(first);
      expect(work).not.toHaveBeenCalled();

      // The typed title stays as typed until an item holds it; then the next read pins it.
      expect(decoded(first)).toContain('zq-unresolvedText-marker');
      w.notes.items.create({ type: 'note', title: 'zq-unresolvedText-marker' }, OWNER);
      expect(decoded(await body())).not.toContain('zq-unresolvedText-marker');
      expect(work).toHaveBeenCalled();

      const before = await body();
      work.mockClear();
      const doc = createNoteDoc();
      Y.applyUpdate(doc, Buffer.from(before, 'base64'));
      for (const update of captureUpdates(doc, () => doc.transact(() => void addParagraph(contentFragment(doc), 'b9', 'zq-sharedBody-marker again')))) {
        w.docs.applyUpdate(w.ids['sharedNote']!, update, null);
      }
      expect(await body()).not.toBe(before);
      expect(work).toHaveBeenCalled();
    } finally {
      work.mockRestore();
    }
  });

  it('serves images without their metadata, under their real type, whole and in ranges', async () => {
    const path = (name: string, file: string): string => `/public/links/${w.visits[name]!.linkId}/items/${w.ids['sharedNote']}/attachments/${file}`;
    for (const [file, type] of [['photo-jpeg', 'image/jpeg'], ['photo-png', 'image/png'], ['photo-webp', 'image/webp']] as const) {
      for (const disposition of ['inline', 'attachment']) {
        const res = await w.get('notebook', `${path('notebook', file)}?disposition=${disposition}`);
        expect(res.status, file).toBe(200);
        expect(res.raw.bytes!.toString('latin1')).not.toContain('zq-photo');
        expect(Number(res.raw.headers['content-length'])).toBe(res.raw.bytes!.length);
        expect(res.raw.headers['content-type']).toBe(type);
        expect(res.raw.headers['content-security-policy']).toContain('sandbox');
        expect(res.raw.headers['etag']).toBeUndefined();
      }
      const whole = (await w.get('notebook', `${path('notebook', file)}?disposition=inline`)).raw.bytes!;
      const size = whole.length;
      for (const [range, start, end] of [['bytes=0-9', 0, 9], ['bytes=12-70', 12, 70], ['bytes=-20', size - 20, size - 1], [`bytes=${size - 30}-`, size - 30, size - 1]] as const) {
        const part = await w.get('notebook', `${path('notebook', file)}?disposition=inline`, { range });
        expect(part.status, range).toBe(206);
        expect(part.raw.headers['content-range']).toBe(`bytes ${start}-${end}/${size}`);
        expect(part.raw.bytes!.equals(whole.subarray(start, end + 1))).toBe(true);
      }
      // Past the end of what is served, though inside the stored file.
      expect((await w.get('notebook', `${path('notebook', file)}?disposition=inline`, { range: `bytes=${size}-` })).status).toBe(416);
    }
    // A photo called a text file is cleaned all the same.
    const hidden = await w.get('notebook', path('notebook', 'photo-hidden'));
    expect([hidden.status, hidden.raw.bytes!.toString('latin1').includes('zq-photo')]).toEqual([200, false]);
    for (const file of ['photo-gif', 'photo-broken']) {
      const res = await w.get('notebook', path('notebook', file));
      expect([res.status, res.raw.body.includes('zq-photo')], file).toEqual([403, false]);
    }
    expect((await w.get('unstripped', path('unstripped', 'photo-jpeg'))).raw.bytes!.toString('latin1')).toContain('zq-photo-marker-exif');
    expect((await w.get('unstripped', path('unstripped', 'photo-gif'))).status).toBe(200);

    const listed = async (name: string): Promise<Record<string, any>> =>
      Object.fromEntries((await w.get(name, `/public/links/${w.visits[name]!.linkId}/items/${w.ids['sharedNote']}/attachments`)).json.attachments.map((a: { id: string }) => [a.id, a]));
    const stripped = await listed('notebook');
    expect(stripped['photo-jpeg']).toMatchObject({ available: true, sha256: expect.any(String) });
    expect(stripped['photo-jpeg']).not.toHaveProperty('size');
    expect(stripped['photo-gif']).toMatchObject({ available: false });
    expect(stripped['photo-gif']).not.toHaveProperty('sha256');
    expect((await listed('unstripped'))['photo-gif']).toMatchObject({ available: true, size: expect.any(Number), sha256: expect.any(String) });
  });

  it('keeps downloads to viewing when the link hides them', async () => {
    const path = (file: string, query = ''): string => `/public/links/${w.visits['hidden']!.linkId}/items/${w.ids['sharedNote']}/attachments/${file}${query}`;
    const view = await w.get('hidden', path('photo-png'));
    expect([view.status, String(view.raw.headers['content-disposition']).startsWith('inline')]).toEqual([200, true]);
    expect((await w.get('hidden', path('photo-png', '?disposition=attachment'))).status).toBe(404);
    expect((await w.get('hidden', path('att-1'))).status).toBe(404);
    expect((await w.get('notebook', `/public/links/${w.visits['notebook']!.linkId}/items/${w.ids['sharedNote']}/attachments/att-1`)).status).toBe(200);
  });

  it('cuts a file that is still being sent when the link stops allowing it', async () => {
    const big = Buffer.alloc(24 * 1024 * 1024, 7);
    const stored = await w.blobs.put(big);
    const db = w.sdb.db;
    db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, ?, ?)').run(stored.sha256, stored.size, new Date(w.h.clock.t).toISOString());
    db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('big', ?, ?, 'big.bin', 'application/zip', ?, 'attachment', ?)")
      .run(w.ids['sharedSecond']!, stored.sha256, stored.size, new Date(w.h.clock.t).toISOString());
    const changes: Array<[string, (linkId: string) => void]> = [
      ['revoke', (linkId) => void w.links.revoke(linkId, OWNER)],
      ['hide downloads', (linkId) => void w.links.update(linkId, { basedOnRevision: w.links.get(linkId)!.revision, hideDownloads: true }, OWNER)],
    ];
    for (const [label, change] of changes) {
      const made = w.links.create({ target: { kind: 'item', id: w.ids['sharedSecond']! } }, OWNER);
      const cookie = /__Host-dude_visit_[^;]+/.exec([(await w.open(made.token)).raw.headers['set-cookie'] ?? []].flat().join('\n'))![0];
      const { received, complete } = await readSlowly(w.h, `/api/v1/public/links/${made.link.id}/items/${w.ids['sharedSecond']}/attachments/big`, cookie, () => change(made.link.id));
      expect([received < big.length, complete], label).toEqual([true, false]);
    }
  }, 60_000);

  it('ends with sharing paused, the link revoked or the target trashed', async () => {
    const path = (name: string): string => `/public/links/${w.visits[name]!.linkId}/items`;
    w.notes.collections.trash(w.ids['choresNb']!, OWNER);
    expect((await w.get('tasks', path('tasks'))).status).toBe(404);
    w.links.revoke(w.visits['view']!.linkId, OWNER);
    expect((await w.get('view', path('view'))).status).toBe(401);
    writeSharingSettings(w.sdb.db, { enabled: true, paused: true, aiGuestDefault: 'read' }, w.h.clock.t);
    const paused = await w.get('notebook', path('notebook'));
    expect([paused.status, publicHeaders(paused)]).toEqual([403, PUBLIC_HEADERS]);
  });
});
