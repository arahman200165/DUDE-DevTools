import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { HubApiError, bytesSource, uploadFileResumable, webCryptoSha256 } from '@dude-devtools/api-client';
import { SAVESPHERE_REPLICA_FEED_VERSION, type SaveSphereItem, type SaveSphereMetadataOpEnvelope } from '@dude-devtools/contracts/hub';
import { VAULT_ITEM_TYPES, createUuidv7Generator } from '@dude-devtools/savesphere';
import { hubClient, runHubCli, spawnExtraHub, type ExtraHub } from '../hub/hub-helpers';
import { OWNER_PASSWORD, bootstrapOwner } from './sync-helpers';
import { ReplicaDevice, createEditClock, docFromState, makeRoot, removeRoot, shapeOf, type NoteShape } from './savesphere-helpers';
import { paragraph } from '../../packages/savesphere-doc/src/__fixtures__/note-builder';
import type { ReplicaItem } from '../../apps/device-agent/src/savesphere/replica-types';
import * as Y from 'yjs';

/**
 * Phase 32-SS2 exit gate (PD-180), desktop offline-merge half (Milestone 879): two desktop Agent replicas (a real `savesphere-replica.db`, file blob store and
 * `createReplicaSyncDriver` each, over the real typed client) against ONE real Hub (the compiled TEST bundle, its own data directory). There is no Electron
 * UI here, so the renderer's Yjs applier is the `ReplicaDevice` test stand-in (`savesphere-helpers.ts`): it produces the opaque updates and derived passages
 * with `@dude-devtools/savesphere-doc` and applies what the Agent hands back. A device is "offline" for as long as the spec does not call its `syncOnce`.
 *
 * What it proves, in order: consent, preview and budget confirmation and an equal first sync; concurrent body edits merge without markers; metadata rules
 * (title last-writer-wins, tags add-wins, archive and pin both kept); an unmergeable tag union becomes a linked `conflict-of` copy flagged for review with
 * nothing lost; an edit to an item trashed elsewhere keeps it in the trash, edit applied, clock reset and not purge eligible; operation and document
 * idempotency and a restart resuming from the cursors; a purge arriving as a tombstone that removes rows, passages and blobs; and the vault never being
 * present. Serial: every test builds on the state the one before left.
 */
test.describe.configure({ mode: 'serial' });

const MIB = 1024 * 1024;
const BUDGET = 512 * MIB;
const OWNER = { password: OWNER_PASSWORD };
/** Test-bundle knob: plain secret files on every OS, so provisioning needs no OS secret store. */
const HUB_ENV = { DUDE_HUB_TEST_PLAIN_SECRETS: '1' };

let root = '';
let hub: ExtraHub;
let A: ReplicaDevice;
let B: ReplicaDevice;
let owner = '';
const timings: Array<[string, number]> = [];

/** Item ids are UUIDv7 (the Hub refuses anything else); the keys name what each note is for. */
const newItemId = createUuidv7Generator(() => Date.now(), (length) => randomBytes(length));
const ids = { body: newItemId(), meta: newItemId(), copy: newItemId(), trash: newItemId(), purge: newItemId(), keep: newItemId() } as const;
const attachment = { bytes: randomBytes(3000), sha: '' };
attachment.sha = createHash('sha256').update(attachment.bytes).digest('hex');

const api = () => hubClient(hub.target);
const newOwner = (): Promise<string> => A.device.ownerBearer(OWNER.password);

async function hubItems(): Promise<SaveSphereItem[]> {
  const out: SaveSphereItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await api().saveSphereListItems(owner, { trashed: 'any', archived: 'any', limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    out.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return out.sort((x, y) => x.id.localeCompare(y.id));
}

const comparable = (i: SaveSphereItem | ReplicaItem) => ({
  id: i.id, type: i.type, title: i.title, pinned: i.pinned, archived: i.archived, needsReview: i.needsReview, trashedAt: i.trashedAt, purgeEligible: i.purgeEligible,
  revision: i.revision, collectionIds: [...i.collectionIds].sort(), tags: [...i.tags].sort(), deletedEdit: i.deletedEdit, conflictOf: i.conflictOf,
});

const library = (d: ReplicaDevice) => d.replica.listItems({ trashed: 'any', archived: 'any', limit: 500, sort: 'title', direction: 'asc' }).map(comparable).sort((x, y) => x.id.localeCompare(y.id));

/** The Hub's merged body of a note, as a shape. */
async function hubShape(itemId: string): Promise<NoteShape> {
  return shapeOf(docFromState((await api().saveSphereGetDoc(owner, itemId)).state));
}

/** Both replicas hold exactly what the Hub holds: the same items (every metadata field) and the same note bodies (text and block ids). */
async function expectConverged(label: string, noteIds: readonly string[]): Promise<void> {
  const hubView = (await hubItems()).map(comparable);
  expect(library(A), `${label}: A matches the Hub`).toEqual(hubView);
  expect(library(B), `${label}: B matches the Hub`).toEqual(hubView);
  for (const id of noteIds) {
    const reference = await hubShape(id);
    expect(A.shape(id), `${label}: A body of ${id}`).toEqual(reference);
    expect(B.shape(id), `${label}: B body of ${id}`).toEqual(reference);
    expect(A.freshShape(id), `${label}: A reopened body of ${id}`).toEqual(reference);
    expect(B.freshShape(id), `${label}: B reopened body of ${id}`).toEqual(reference);
  }
}

/** Runs `work` and records how long it took (the spec's timings are reported in the Milestone 879 note). */
async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await work();
  } finally {
    timings.push([label, Math.round(performance.now() - started)]);
  }
}

const textOf = (shape: NoteShape): string => shape.text;
const NO_MARKERS = /<<<<|>>>>|====|CONFLICT|\[merge\]/i;

test.beforeAll(() => {
  root = makeRoot();
});

test.afterAll(async () => {
  console.log(`[879] timings (ms): ${timings.map(([label, ms]) => `${label}=${ms}`).join(', ')}`);
  A?.dispose();
  B?.dispose();
  await hub?.stop().catch(() => undefined);
  removeRoot(root);
});

test('setup: one Hub, two enrolled desktops, consent, preview and budget confirmation, an equal first sync', async () => {
  test.setTimeout(240_000);
  // A fresh Hub is not provisioned: SaveSphere's content store exists only after `dude-devtools-hub provision` (the admin pipe) and a restart (as e2e/hub/70-platform does).
  const dataDir = path.join(root, 'hub');
  hub = await spawnExtraHub(dataDir, HUB_ENV);
  await bootstrapOwner(hub.target);
  const provisioned = await runHubCli(['provision', '--json', '--data-dir', dataDir], { timeoutMs: 180_000 });
  // The exit code reflects the optional components (tunnel, OIDC, backup secrets are not configured here); the content store, blob store and index are what SaveSphere needs.
  const report = (JSON.parse(provisioned.stdout.trim()) as { report?: { components: Array<{ id: string; state: string }> }; components?: Array<{ id: string; state: string }> });
  const components = report.report?.components ?? report.components ?? [];
  for (const id of ['content-store', 'blob-store', 'fts']) expect(components.find((c) => c.id === id)?.state, `${id}: ${provisioned.stdout}${provisioned.stderr}`).toBe('ready');
  await hub.stop();
  hub = await spawnExtraHub(dataDir, HUB_ENV);
  const clock = createEditClock();
  A = await ReplicaDevice.enroll('A', hub.target, clock, root);
  B = await ReplicaDevice.enroll('B', hub.target, clock, root);
  owner = await newOwner();

  // Nothing is replicated until the device itself turned the category on: the Hub refuses with the closed consent reason.
  await expect(A.driver.enable()).rejects.toMatchObject({ status: 403, reason: 'category-disabled' });
  expect(A.replica.state()).toMatchObject({ enabled: false, confirmed: false });

  for (const d of [A, B]) await d.device.reportState(0, { savesphere: true });
  await A.driver.enable();
  const empty = await A.driver.preview(BUDGET);
  expect(empty).toMatchObject({ vaultExcluded: true, fits: true, counts: { items: 0, attachments: 0 } });
  // Until the owner confirms the preview, a sync downloads nothing and says why.
  expect(await A.driver.syncOnce()).toMatchObject({ outcome: 'not-enabled' });
  await A.driver.confirm(BUDGET);
  expect(A.replica.state()).toMatchObject({ enabled: true, confirmed: true, budgetBytes: BUDGET });

  // A writes the library: five notes with bodies (and one control note), all created offline-first through the outbox.
  const titles: Record<string, string> = { body: 'Body merge note', meta: 'Metadata rules', copy: 'Tag limit note', trash: 'Trash me', purge: 'Purge me', keep: 'Control note' };
  for (const key of Object.keys(ids) as Array<keyof typeof ids>) {
    A.replica.createItem({ id: ids[key], type: 'note', title: titles[key] });
    A.edit(ids[key], (f) => f.push([paragraph(`${titles[key]}: first paragraph alpha`, `${key}-p1`), paragraph(`${titles[key]}: second paragraph beta`, `${key}-p2`), paragraph(`${titles[key]}: third paragraph gamma`, `${key}-p3`)]));
  }
  await timed('A first sync', () => A.settle());
  expect(A.replica.listOps(['rejected']).map((o) => `${o.type}:${o.reason}:${o.message}`)).toEqual([]);
  expect(A.replica.outbox().ops).toMatchObject({ pending: 0, inflight: 0, rejected: 0, conflict: 0 });
  expect(A.replica.outbox().docUpdates).toEqual({ pending: 0, inflight: 0, failed: 0 });

  // The owner adds a file to the purge note on the Hub; A downloads it inside its budget.
  const owned = await newOwner();
  const uploaded = await uploadFileResumable(api(), bytesSource(attachment.bytes), { auth: owned, name: 'evidence.bin', mime: 'application/octet-stream', sha256: attachment.sha, sha256Hex: webCryptoSha256(globalThis.crypto.subtle) });
  await api().saveSphereAddAttachment(owned, ids.purge, { uploadId: uploaded.uploadId, name: 'evidence.bin', mediaType: 'application/octet-stream' });
  await A.settle();
  expect(A.replica.usage().blobBytes).toBe(attachment.bytes.length);

  // B previews a real library before it agrees to copy it.
  await B.driver.enable();
  const preview = await B.driver.preview(BUDGET);
  expect(preview.counts).toMatchObject({ items: 6, notes: 6, attachments: 1 });
  expect(preview.attachmentBytes).toBe(attachment.bytes.length);
  expect(preview.documentBytes).toBeGreaterThan(0);
  expect(preview).toMatchObject({ fits: true, allFits: true, vaultExcluded: true });
  await B.driver.confirm(BUDGET);
  await timed('B first sync', () => B.settle());
  for (const d of [A, B]) for (const id of Object.values(ids)) d.openDoc(id);
  B.refresh();

  await expectConverged('first sync', Object.values(ids));
  expect(B.replica.readBlob(attachment.sha)).toEqual(new Uint8Array(attachment.bytes));
  expect(B.replica.usage().blobBytes).toBe(attachment.bytes.length);
  // Titles and passages are searchable offline on the copy.
  expect(B.replica.search('alpha').results.map((h) => h.item.id).sort()).toEqual(Object.values(ids).sort());
});

test('a. concurrent body edits to one note merge without markers: same text, same block ids, found by search', async () => {
  test.setTimeout(120_000);
  // Both go offline (nobody syncs). A edits the first paragraph and appends one; B edits the same paragraph elsewhere and inserts one.
  A.edit(ids.body, (f) => {
    ((f.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'zephyrine ');
    f.push([paragraph('appended by A about zephyrine', 'a-new-1')]);
  });
  B.edit(ids.body, (f) => {
    const text = (f.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(text.length, ' quokka');
    f.insert(1, [paragraph('inserted by B about quokka', 'b-new-1')]);
  });
  expect(textOf(A.shape(ids.body))).not.toContain('quokka');
  expect(textOf(B.shape(ids.body))).not.toContain('zephyrine');
  expect(A.replica.outbox().docUpdates.pending).toBeGreaterThan(0);

  await timed('reconnect (a)', async () => {
    await A.settle();
    await B.settle();
    // Each side learns of the other's edit when the Hub's materializer has written the document's feed row.
    await A.syncUntil("B's edit", () => A.shape(ids.body).text.includes('quokka'));
    await B.syncUntil("A's edit", () => B.shape(ids.body).text.includes('zephyrine'));
  });

  const merged = await hubShape(ids.body);
  expect(merged.text).toContain('zephyrine Body merge note: first paragraph alpha quokka');
  expect(merged.text).toContain('quokka');
  expect(merged.text).not.toMatch(NO_MARKERS);
  expect(merged.blockIds).toEqual(expect.arrayContaining(['a-new-1', 'b-new-1', 'body-p1', 'body-p2', 'body-p3']));
  expect(new Set(merged.blockIds).size, 'no duplicate block ids').toBe(merged.blockIds.length);
  for (const d of [A, B]) {
    expect(d.shape(ids.body)).toEqual(merged);
    expect(d.freshShape(ids.body)).toEqual(merged);
    expect(d.replica.outbox().docUpdates).toEqual({ pending: 0, inflight: 0, failed: 0 });
    // The full-text index on both replicas found both concurrent edits (derived passages follow the merged text).
    for (const word of ['zephyrine', 'quokka']) expect(d.replica.search(word).results.map((h) => h.item.id), `${d.name} finds ${word}`).toContain(ids.body);
  }
  await expectConverged('after (a)', [ids.body]);
  // The Hub's own index agrees (its materializer runs a moment after the last update).
  await expect.poll(async () => (await api().saveSphereSearch(owner, 'quokka')).results.map((h) => h.item.id)).toContain(ids.body);
});

test('b. concurrent metadata: title last-writer-wins by edit time, tags add-wins, archive and pin both kept', async () => {
  test.setTimeout(120_000);
  expect(A.replica.getItem(ids.meta)!.revision).toBe(B.replica.getItem(ids.meta)!.revision);
  // Neither has seen the other. A edits first (earlier clock), B edits later; A also archives and adds a tag, B also pins and adds a different tag.
  A.replica.editItem(ids.meta, { title: 'Title by A', tags: ['alpha-tag'], archived: true });
  B.replica.editItem(ids.meta, { title: 'Title by B', tags: ['beta-tag'], pinned: true });

  // The EARLIER edit reaches the Hub first: the later edit must still win the title (the Hub compares when each edit was made, not who arrived first).
  await timed('reconnect (b, early edit first)', async () => {
    await A.settle();
    await B.settle();
    await A.settle();
  });
  expect(A.replica.listOps(['acked']).filter((o) => o.type === 'item.update').map((o) => o.status)).toEqual(['applied']);
  expect(B.replica.listOps(['acked']).map((o) => [o.type, o.status])).toEqual([['item.update', 'merged']]);
  const first = (await hubItems()).find((i) => i.id === ids.meta)!;
  expect(first).toMatchObject({ title: 'Title by B', pinned: true, archived: true, needsReview: false, conflictOf: null, trashedAt: null });
  expect([...first.tags].sort(), 'add-wins: both concurrent tags kept').toEqual(['alpha-tag', 'beta-tag']);
  await expectConverged('after (b) round 1', [ids.meta]);

  // Round 2, the other arrival order: A edits earlier, B edits later, and now the LATER edit reaches the Hub FIRST.
  A.replica.editItem(ids.meta, { title: 'Round two by A', tags: ['alpha-tag', 'beta-tag', 'gamma-tag'] });
  B.replica.editItem(ids.meta, { title: 'Round two by B', tags: ['beta-tag', 'delta-tag'] }); // removes alpha-tag, adds delta-tag
  await B.settle();
  await A.settle();
  await B.settle();
  const second = (await hubItems()).find((i) => i.id === ids.meta)!;
  expect(second.title, 'last writer wins whichever order the edits arrive in').toBe('Round two by B');
  // Add-wins against the common base: both additions survive, and the one removal B made (alpha-tag, which A merely kept) is honoured.
  expect([...second.tags].sort()).toEqual(['beta-tag', 'delta-tag', 'gamma-tag']);
  expect(second).toMatchObject({ pinned: true, archived: true });
  await expectConverged('after (b) round 2', [ids.meta]);
});

test('c. an unmergeable concurrent change becomes a linked conflict-of copy flagged needs_review on both devices, nothing lost', async () => {
  test.setTimeout(120_000);
  const aTags = Array.from({ length: 26 }, (_, i) => `a-tag-${String(i + 1).padStart(2, '0')}`);
  const bTags = Array.from({ length: 26 }, (_, i) => `b-tag-${String(i + 1).padStart(2, '0')}`);
  // Each side stays under the 50-tag limit on its own; together (52) they cannot merge, the one case merge3 cannot settle.
  A.replica.editItem(ids.copy, { tags: aTags });
  B.replica.editItem(ids.copy, { tags: bTags, title: 'Tag limit note, B' });
  await timed('reconnect (c)', async () => {
    await A.settle();
    await B.settle();
  });

  const op = B.replica.listOps(['conflict']).find((o) => o.type === 'item.update' && o.itemId === ids.copy);
  expect(op, 'B\'s edit was settled with a conflict copy').toBeDefined();
  expect(op).toMatchObject({ state: 'conflict', status: 'conflict-copied' });
  const copyId = op!.conflictCopyId!;
  expect(copyId).toBeTruthy();

  const hubAll = await hubItems();
  const original = hubAll.find((i) => i.id === ids.copy)!;
  const copy = hubAll.find((i) => i.id === copyId)!;
  expect(copy).toMatchObject({ conflictOf: ids.copy, needsReview: true, type: 'note' });
  expect(original).toMatchObject({ conflictOf: null, needsReview: false });
  // Nothing lost: the two sides' tags are all there, one side on the item and the other on its copy.
  expect([...original.tags, ...copy.tags].sort()).toEqual([...aTags, ...bTags].sort());
  expect(original.tags).toHaveLength(26);
  expect(copy.tags).toHaveLength(26);
  const links = await api().saveSphereListItemLinks(owner, copyId);
  expect(links.links.map((l) => [l.kind, l.fromItemId, l.toItemId])).toContainEqual(['conflict-of', copyId, ids.copy]);

  // The copy's body arrives on both devices (the Hub copied the original's body into it).
  await A.syncUntil('the copy and its body', () => A.replica.getItem(copyId) !== null && A.replica.materializeDoc(copyId) !== null);
  await B.syncUntil('the copy and its body', () => B.replica.getItem(copyId) !== null && B.replica.materializeDoc(copyId) !== null);
  for (const d of [A, B]) {
    expect(d.replica.needsReview().map((i) => i.id), `${d.name} lists the copy for review`).toContain(copyId);
    expect(d.replica.getItem(copyId)).toMatchObject({ conflictOf: ids.copy, needsReview: true });
    expect(d.replica.listLinks(copyId).map((l) => [l.kind, l.toItemId]), `${d.name} holds the conflict-of link`).toContainEqual(['conflict-of', ids.copy]);
  }
  const body = await hubShape(copyId);
  expect(body.text).toContain('Tag limit note: first paragraph alpha');
  await expectConverged('after (c)', [ids.copy, copyId]);
  // The copy is an ordinary item that stays in Needs review until the owner resolves it on the Hub.
  expect((await api().saveSphereListNeedsReview(owner)).items.map((i) => i.id)).toContain(copyId);
});

test('d. an item trashed on one device and edited on the other stays in the trash with the edit applied, its clock reset, and is not purge eligible', async () => {
  test.setTimeout(120_000);
  A.replica.trashItem(ids.trash);
  B.replica.editItem(ids.trash, { title: 'Edited by B while deleted' });
  B.edit(ids.trash, (f) => {
    const text = (f.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(text.length, ' phoenix');
  });
  await A.settle();
  const trashedByA = (await hubItems()).find((i) => i.id === ids.trash)!;
  expect(trashedByA.trashedAt).not.toBeNull();
  expect(trashedByA).toMatchObject({ deletedEdit: false, needsReview: false, purgeEligible: false });
  await new Promise((resolve) => setTimeout(resolve, 30)); // the reset stamp is the Hub's clock: make it strictly later

  await timed('reconnect (d)', () => B.settle());
  const rule = (await hubItems()).find((i) => i.id === ids.trash)!;
  expect(rule.trashedAt, 'still in the trash').not.toBeNull();
  expect(Date.parse(rule.trashedAt!), 'the trash clock restarted').toBeGreaterThan(Date.parse(trashedByA.trashedAt!));
  expect(rule).toMatchObject({ title: 'Edited by B while deleted', deletedEdit: true, needsReview: true, purgeEligible: false });
  const op = B.replica.listOps(['conflict']).find((o) => o.type === 'item.update' && o.itemId === ids.trash);
  expect(op, 'B\'s edit is kept as a finished conflict record, not dropped').toMatchObject({ state: 'conflict', deletedEdit: true });

  await A.syncUntil("B's body edit", () => A.shape(ids.trash).text.includes('phoenix'));
  await B.sync();
  for (const d of [A, B]) {
    const row = d.replica.getItem(ids.trash)!;
    expect(row, `${d.name}`).toMatchObject({ title: 'Edited by B while deleted', deletedEdit: true, needsReview: true, purgeEligible: false });
    expect(row.trashedAt).toBe(rule.trashedAt);
    expect(d.replica.needsReview().map((i) => i.id), `${d.name} lists it for review`).toContain(ids.trash);
    expect(d.replica.listItems({}).map((i) => i.id), `${d.name}: hidden from the live list`).not.toContain(ids.trash);
    expect(d.shape(ids.trash).text).toContain('phoenix');
  }
  await expectConverged('after (d)', [ids.trash]);

  // Nothing marked it purge eligible: the Hub's trash summary and a default purge selection (every eligible item) both exclude it.
  const fresh = await newOwner();
  expect(await api().saveSphereTrashSummary(fresh)).toMatchObject({ trashed: 1, purgeEligible: 0 });
  const preview = await api().saveSpherePurgePreview(fresh, {});
  expect(preview.summary).toMatchObject({ mode: 'eligible', items: 0 });
  expect(Date.now() - Date.parse(rule.trashedAt!), 'the retention window has hardly started').toBeLessThan(5 * 60_000);
});

test('d2. a body-only edit to an item trashed elsewhere takes the same rule: kept in the trash, flagged, clock reset', async () => {
  test.setTimeout(120_000);
  A.replica.trashItem(ids.keep);
  B.edit(ids.keep, (f) => f.push([paragraph('written by B after A deleted the note', 'keep-late')]));
  await A.settle();
  const trashedByA = (await hubItems()).find((i) => i.id === ids.keep)!;
  expect(trashedByA).toMatchObject({ deletedEdit: false, needsReview: false });
  await new Promise((resolve) => setTimeout(resolve, 30));
  await B.settle();
  const after = (await hubItems()).find((i) => i.id === ids.keep)!;
  expect(after.trashedAt).not.toBeNull();
  expect(Date.parse(after.trashedAt!)).toBeGreaterThan(Date.parse(trashedByA.trashedAt!));
  expect(after).toMatchObject({ deletedEdit: true, needsReview: true, purgeEligible: false });
  expect((await hubShape(ids.keep)).text).toContain('written by B after A deleted the note');
  await A.syncUntil("B's body edit", () => A.shape(ids.keep).text.includes('written by B'));
  await B.sync();
  await expectConverged('after (d2)', [ids.keep]);
  expect(await api().saveSphereTrashSummary(await newOwner())).toMatchObject({ trashed: 2, purgeEligible: 0 });
});

test('e. replaying a pushed batch or a lost acknowledgement creates no duplicates, and a restarted Agent resumes from its cursors', async () => {
  test.setTimeout(120_000);
  const idem = newItemId();
  A.replica.createItem({ id: idem, type: 'note', title: 'Idempotent note' });
  A.replica.trashItem(idem);
  A.replica.restoreItem(idem);
  A.edit(idem, (f) => f.push([paragraph('written once, pushed twice', 'idem-p1')]));
  expect(A.replica.outbox().ops.pending).toBe(3);
  expect(A.replica.outbox().docUpdates.pending).toBe(1);

  // The Hub commits the whole batch but the reply never arrives (a dropped connection), then the Agent dies: nothing is acknowledged locally.
  A.faults.loseOpAck = 1;
  A.faults.loseDocAck = 1;
  const lost = await A.trySync();
  expect(lost).toMatchObject({ outcome: 'failed', error: { phase: 'ops', kind: 'unavailable' } });
  expect((await hubItems()).filter((i) => i.id === idem)).toHaveLength(1);
  A.restart();
  expect(A.replica.outbox().ops.pending + A.replica.outbox().ops.inflight, 'the unacknowledged operations survived the restart').toBe(3);
  expect(A.replica.outbox().docUpdates.pending + A.replica.outbox().docUpdates.inflight).toBe(1);

  // The restarted Agent resends; the Hub answers every operation as a duplicate. The document push is lost the same way once, then repeated.
  const resend = await A.trySync();
  expect(resend.ops).toMatchObject({ sent: 3, duplicates: 3, applied: 0, rejected: 0 });
  expect(resend.error).toMatchObject({ phase: 'docs-push' });
  const again = await A.sync();
  expect(again.docs.pushed).toBe(1);
  expect(A.replica.outbox()).toMatchObject({ ops: { pending: 0, inflight: 0, rejected: 0 }, docUpdates: { pending: 0, inflight: 0, failed: 0 } });

  // Exactly one item, three revisions (create, trash, restore), one stored update.
  expect((await hubItems()).filter((i) => i.id === idem)).toHaveLength(1);
  expect((await hubItems()).find((i) => i.id === idem)).toMatchObject({ title: 'Idempotent note', revision: 3, trashedAt: null, deletedEdit: false });
  const log = await api().saveSpherePullDocUpdates(owner, idem, { afterSeq: 0, limit: 500 });
  expect(log.updates).toHaveLength(1);
  const feedRows = async (): Promise<number> => {
    let count = 0;
    for (let after = 0; ;) {
      const page = await A.device.call((client, token) => client.saveSphereReplicaReadFeed(token, { afterSeq: after, limit: 1000, feedVersion: SAVESPHERE_REPLICA_FEED_VERSION }));
      count += page.entries.filter((e) => e.entityKind === 'item' && e.entityId === idem).length;
      if (!page.hasMore) return count;
      after = page.nextSeq;
    }
  };
  expect(await feedRows(), 'one feed row per operation').toBe(3);

  // Replaying the acknowledged batch by hand (what a lost acknowledgement looks like to the Hub) is answered duplicate and changes nothing.
  const envelopes = A.replica.listOps(['acked']).filter((o) => o.itemId === idem).map((o) => o.envelope as SaveSphereMetadataOpEnvelope);
  expect(envelopes).toHaveLength(3);
  const head = (await A.device.call((client, token) => client.saveSphereReplicaReadFeed(token, { afterSeq: 0, limit: 1, feedVersion: SAVESPHERE_REPLICA_FEED_VERSION }))).headSeq;
  const replay = await A.device.call((client, token) => client.saveSphereReplicaPushOps(token, envelopes));
  expect(replay.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
  expect(replay.headSeq).toBe(head);
  const sameUpdate = log.updates[0]!.update;
  const replayedDoc = await A.device.call((client, token) => client.saveSphereReplicaPushDocUpdates(token, idem, [sameUpdate]));
  expect(replayedDoc).toMatchObject({ results: [{ duplicate: true }], lastSeq: 1 });
  expect((await api().saveSpherePullDocUpdates(owner, idem, { afterSeq: 0, limit: 500 })).updates).toHaveLength(1);
  expect(await feedRows()).toBe(3);

  // A crash between runs resumes from the stored cursors: B changes one item, A restarts, and only the new rows are read.
  await B.settle();
  await A.settle();
  const cursor = A.replica.feedCursor();
  B.replica.editItem(ids.meta, { title: 'Changed by B before A restarts' });
  await B.settle();
  A.restart();
  expect(A.replica.feedCursor(), 'the cursor is durable').toBe(cursor);
  const newRows = (await A.device.call((client, token) => client.saveSphereReplicaReadFeed(token, { afterSeq: cursor, limit: 1000, feedVersion: SAVESPHERE_REPLICA_FEED_VERSION }))).entries.length;
  expect(newRows).toBeGreaterThan(0);
  const resumed = await A.sync();
  expect(resumed.feed).toMatchObject({ pages: 1, entries: newRows });
  expect(A.replica.getItem(ids.meta)!.title).toBe('Changed by B before A restarts');
  await B.settle();
  await expectConverged('after (e)', [ids.meta, idem]);
});

test('f. a purged item arrives as a tombstone and is removed with its passages and its blob from both replicas', async () => {
  test.setTimeout(120_000);
  for (const d of [A, B]) {
    expect(d.replica.listAttachments(ids.purge), d.name).toHaveLength(1);
    expect(d.replica.usage().blobBytes).toBe(attachment.bytes.length);
  }
  const blobFiles = (d: ReplicaDevice): string[] => {
    const dir = path.join(d.dir, 'blobs');
    if (!existsSync(dir)) return [];
    const found: string[] = [];
    const walk = (current: string): void => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(path.join(current, entry.name));
        else found.push(entry.name);
      }
    };
    walk(dir);
    return found.filter((name) => name.includes(attachment.sha));
  };
  expect(blobFiles(A)).not.toHaveLength(0);
  expect(blobFiles(B)).not.toHaveLength(0);

  // The owner trashes the note from a device, then permanently deletes it on the Hub (preview, then confirm with its single-use token, behind step-up).
  A.replica.trashItem(ids.purge);
  await A.settle();
  await B.settle();
  const fresh = await newOwner();
  const preview = await api().saveSpherePurgePreview(fresh, { itemIds: [ids.purge] });
  expect(preview.summary).toMatchObject({ mode: 'items', items: 1, attachments: 1, blobCount: 1 });
  expect(preview.consequenceClass).toEqual(['database-write', 'filesystem-write']);
  const done = await api().saveSpherePurge(fresh, { itemIds: [ids.purge], confirmToken: preview.confirmToken });
  expect(done).toMatchObject({ purged: 1, attachments: 1, blobsDeleted: 1, bytesFreed: attachment.bytes.length, blobsDeferred: 0 });
  await expect(api().saveSphereGetItem(owner, ids.purge)).rejects.toMatchObject({ status: 404 });
  // The token is single use.
  await expect(api().saveSpherePurge(fresh, { itemIds: [ids.purge], confirmToken: preview.confirmToken })).rejects.toBeInstanceOf(HubApiError);

  for (const d of [A, B]) {
    const status = await d.sync();
    expect(status.feed.tombstones, `${d.name} received the tombstone`).toBeGreaterThanOrEqual(1);
    expect(d.replica.getItem(ids.purge), d.name).toBeNull();
    expect(d.replica.listAttachments(ids.purge)).toEqual([]);
    expect(d.replica.materializeDoc(ids.purge)).toBeNull();
    expect(d.replica.search('Purge me').results.map((h) => h.item.id)).not.toContain(ids.purge);
    expect(d.replica.usage().blobBytes, `${d.name}: the blob's bytes are freed`).toBe(0);
    expect(d.replica.readBlob(attachment.sha)).toBeNull();
    expect(blobFiles(d), `${d.name}: no blob file left on disk`).toEqual([]);
    for (const table of ['docs', 'doc_updates', 'doc_pending', 'passages', 'outbox_ops']) {
      expect((d.replica.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE item_id = ?`).get(ids.purge) as { n: number }).n, `${d.name}.${table}`).toBe(0);
    }
  }
  await expectConverged('after (f)', [ids.body, ids.meta, ids.copy, ids.trash, ids.keep]);
  expect((await hubItems()).map((i) => i.id)).not.toContain(ids.purge);
});

test('g. the vault is never present: refused on the replica, in its schema, and by the Hub', async () => {
  test.setTimeout(60_000);
  expect(VAULT_ITEM_TYPES.length).toBeGreaterThan(0);
  for (const type of VAULT_ITEM_TYPES) {
    for (const d of [A, B]) {
      // The Agent's service refuses to create one ...
      expect(() => d.replica.createItem({ type, title: 'secret' })).toThrow(expect.objectContaining({ code: 'vault-type' }));
      // ... the schema cannot hold one even if the service were bypassed (the CHECK on items.type is the last line) ...
      expect(() => d.replica.db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, ?, '', 't', 't')").run(`vault-${type}`, type)).toThrow(/CHECK constraint/i);
    }
    // ... and the Hub refuses an operation that names one, stores nothing, and has no row for the entities route to return.
    const id = newItemId();
    const rejected = await A.device.call((client, token) => client.saveSphereReplicaPushOps(token, [{ opId: `vault-${id}`, at: new Date().toISOString(), op: { type: 'item.create', id, itemType: type, title: 'secret' } }]));
    expect(rejected.results[0]).toMatchObject({ status: 'rejected', reason: 'vault-type' });
    expect((await A.device.call((client, token) => client.saveSphereReplicaReadEntities(token, [{ kind: 'item', id }]))).items).toEqual([]);
    expect((await hubItems()).map((i) => i.id)).not.toContain(id);
  }
  for (const d of [A, B]) {
    expect(d.replica.listItems({ trashed: 'any', archived: 'any', limit: 500 }).map((i) => i.type).filter((t) => t !== 'note' && t !== 'file')).toEqual([]);
    const tables = (d.replica.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all() as Array<{ name: string }>).map((r) => r.name);
    expect(tables.filter((name) => /vault|secure|credential|id_record/i.test(name)), `${d.name}: no vault table`).toEqual([]);
    expect(d.statuses.reduce((n, s) => n + s.feed.refusedVault, 0), `${d.name}: the Hub never sent a vault row`).toBe(0);
  }
});

test('the replicas end intact: database and full-text integrity, an empty outbox, one library', async () => {
  for (const d of [A, B]) {
    await d.settle();
    expect((d.replica.db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check).toBe('ok');
    expect(() => d.replica.db.exec("INSERT INTO passages_fts(passages_fts) VALUES('integrity-check')")).not.toThrow();
    expect(() => d.replica.db.exec("INSERT INTO items_fts(items_fts) VALUES('integrity-check')")).not.toThrow();
    expect(d.replica.hasPendingChanges()).toBe(false);
    expect(d.replica.state()).toMatchObject({ enabled: true, confirmed: true, lastError: null });
  }
  await expectConverged('final', [ids.body, ids.meta, ids.copy, ids.trash, ids.keep]);
});
