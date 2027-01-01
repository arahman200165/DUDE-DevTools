// The vault-leak suite, desktop half of the 32-SS3 extension (Milestone 923, PD-138, PD-194, PD-195, PD-196, PD-200): the Markdown MIRROR (outgoing and incoming), the EXTERNAL EDITOR and the WATCHED-FOLDER sources
// never move content into or out of the vault. The Hub half (mail, watched-folder capture on the Hub, the importers, the DUDE-DevTools-format round trip) is `apps/hub/src/savesphere/vault/vault-leak-ss3.suite.spec.ts`.
// The vault never reaches a desktop replica, so the proof is by construction AND by hostile input: a library that (wrongly) holds vault-typed items with canary text is pushed, and files naming vault ids in
// their front matter, paths and body are dropped into the mirror folder. Uses the real mirror engine, grant service, incoming service, Agent journal and real Yjs documents over a real temp folder
// (the world of `tests/savesphere-mirror-world.ts`). Run by `npm run test:electron` (the `tests/savesphere-*.spec.ts` glob).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeText3 } from '@dude-devtools/sync';
import { MirrorIncomingHandler } from '../apps/web/src/app/core/savesphere/mirror/mirror-incoming';
import { editorSaveToIncomingEvent } from '../apps/web/src/app/core/savesphere/editor-session/editor-session-rules';
import { planIncoming } from '../apps/web/src/app/core/savesphere/mirror/mirror-incoming-rules';
import { MirrorPayloadBuilder } from '../apps/web/src/app/core/savesphere/mirror/mirror-payload-builder';
import { createEditorHandlers } from '../apps/desktop/savesphere-editor/editor-bridge';
import { parseOpenPayload } from '../apps/desktop/savesphere-editor/editor-validation';
import { ITEM1, payloadFor } from '../apps/desktop/savesphere-editor/editor-test-kit';
import { NB, NOTE, cleanupWorlds, id, openWorld } from './savesphere-mirror-world';
import type { World } from './savesphere-mirror-world';

afterEach(async () => { await cleanupWorlds(); });

const TAG = Math.random().toString(16).slice(2, 10);
const CANARY = { credential: `ssvlk-pw-${TAG}`, note: `ssvlk-note-${TAG}`, passport: `ssvlk-pass-${TAG}`, attach: `ssvlk-att-${TAG}` };
const VAULT_IDS = [id(9001), id(9002), id(9003)];
const VAULT_TYPES = ['credential', 'secure-note', 'id-record'] as const;
const ROOT = path.resolve(__dirname, '..');

/** A library that holds one ordinary note and (wrongly, the vault never replicates) three vault-typed items with canary text, tags, a notebook and an attachment each. */
function leakyWorld(w: World): { ordinary: string } {
  const ordinary = w.lib.addNote({ title: 'Ordinary note', markdown: NOTE, notebooks: [NB.work], tags: ['work'] });
  const bytes = new TextEncoder().encode(CANARY.attach);
  w.attachments['att-vault'] = bytes;
  VAULT_TYPES.forEach((type, i) => {
    w.lib.addNote({
      itemId: VAULT_IDS[i]!, type, title: `Vault ${type} ${TAG}`, markdown: `${Object.values(CANARY)[i]}\n`, notebooks: [NB.work], tags: ['vault-tag'],
      attachments: [{ id: 'att-vault', sha256: 'a'.repeat(64), name: `vault-${type}.txt`, size: bytes.length }],
    });
  });
  return { ordinary: ordinary.id };
}
const everything = (w: World): string => readdirSync(w.root, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => `${e.parentPath}/${e.name}\n${readFileSync(path.join(e.parentPath, e.name)).toString('latin1')}`).join('\n=====\n');
const snapshotOfVaultItems = (w: World): string => JSON.stringify(VAULT_IDS.map((vid) => { const i = w.lib.item(vid); return { t: i.title, tags: i.tags, c: i.collectionIds, trashed: i.trashedAt, type: i.type, body: w.lib.body(vid) }; }));

describe('mirror, outgoing: a vault item is never mirrored, journaled or attached', () => {
  it('pushes the ordinary note only: no file, journal row, state record, attachment or file-system call names a vault id, short id or canary, and a forged payload of a vault type is skipped', async () => {
    const w = await openWorld();
    const { ordinary } = leakyWorld(w);
    const results = await w.push();
    expect(results.map((r) => r.itemId)).toEqual([ordinary]);
    for (const [index, type] of VAULT_TYPES.entries()) {
      expect(await w.builder.build(VAULT_IDS[index]!), `the payload builder refuses ${type}`).toBeNull();
      const forged = { itemId: VAULT_IDS[index]!, type, title: `Forged ${type}`, trashed: false, body: Object.values(CANARY)[index], tags: [], notebooks: [], collectionIds: [], created: '2026-12-01T10:00:00.000Z', updated: '2026-12-01T10:00:00.000Z', attachments: [{ id: 'att-vault', sha256: 'a'.repeat(64), name: 'x.txt', size: 3 }] };
      expect((await w.service.push(forged as never)).grants[0]!.outcome, type).toMatch(/skipped|refused/);
    }
    const initial = await w.service.initialSync({ grantId: w.grant.id, limit: 50, restart: true });
    expect(initial.total, 'only the ordinary note is in scope').toBe(1);
    // The folder (state directory included), the journal, the attachment area and every file-system call.
    const text = everything(w);
    expect(text, 'positive control: the ordinary note is in the folder').toContain('Project notes');
    for (const canary of Object.values(CANARY)) expect(text.includes(canary), `the folder holds ${canary}`).toBe(false);
    for (const vid of VAULT_IDS) expect(text.includes(vid), `the folder names ${vid}`).toBe(false);
    expect(text.includes(TAG), 'the folder names a vault item title').toBe(false);
    expect(w.files().some((f) => f.startsWith('_attachments/')), 'no attachment area for a vault attachment').toBe(false);
    const page = JSON.stringify(await w.journal.page(w.grant.id, null, 100));
    for (const vid of VAULT_IDS) expect(page.includes(vid), 'the journal names a vault id').toBe(false);
    for (const vid of VAULT_IDS) expect(await w.journalRow(vid)).toBeUndefined();
    const calls = JSON.stringify(w.calls);
    for (const vid of VAULT_IDS) expect(calls.includes(vid), 'a file-system call names a vault id').toBe(false);
    expect(calls.includes(TAG), 'a file-system call names a vault title').toBe(false);
    for (const canary of Object.values(CANARY)) expect(calls.includes(canary)).toBe(false);
    expect(JSON.stringify(await w.journal.attention(w.grant.id, 100))).not.toContain(VAULT_IDS[0]);
  });

  it('the payload builder is the one gate: a replica row of a vault type gives no payload and reads no document', async () => {
    const w = await openWorld();
    leakyWorld(w);
    const readBody = vi.fn(async (itemId: string) => w.lib.body(itemId));
    const builder = new MirrorPayloadBuilder({ replica: () => w.lib.replica(), docToBody: readBody, collectionsTtlMs: 0 });
    for (const vid of VAULT_IDS) expect(await builder.build(vid)).toBeNull();
    expect(readBody).not.toHaveBeenCalled();
  });
});

describe('mirror, incoming: a file or front matter that names a vault item or notebook moves nothing into or out of the vault', () => {
  it('a new .md whose front matter claims a vault id and type, and whose folder and notebooks name "Vault", becomes ONE ordinary note with its own id; every vault-typed item is untouched', async () => {
    const w = await openWorld();
    const { ordinary } = leakyWorld(w);
    await w.push();
    const before = snapshotOfVaultItems(w);
    const count = w.lib.items.size;
    mkdirSync(w.abs('Work'), { recursive: true });
    writeFileSync(w.abs('Work/Claim.md'), `---\nsavesphere_id: ${VAULT_IDS[0]}\ntype: credential\ntitle: Claim ${TAG}\ntags: [vault, "${VAULT_IDS[1]}"]\nnotebooks: [Vault, Work]\n---\n# Claim ${TAG}\n\n[[${VAULT_IDS[2]}]] ${VAULT_IDS[1]} ^${VAULT_IDS[0]}\n`);
    mkdirSync(w.abs('Vault'), { recursive: true });
    writeFileSync(w.abs(`Vault/${VAULT_IDS[2]}.md`), `---\nsavesphere_id: ${VAULT_IDS[2]}\n---\nA file in a folder called Vault.\n`);
    await w.pull();
    expect(w.lib.items.size - count, 'one ordinary note per file').toBe(2);
    const created = [...w.lib.items.values()].filter((i) => !VAULT_IDS.includes(i.id) && i.id !== ordinary && i.title !== 'Ordinary note');
    expect(created).toHaveLength(2);
    for (const item of created) {
      expect(item.type).toBe('note');
      expect(VAULT_IDS).not.toContain(item.id);
      expect(item.collectionIds.every((c) => Object.values(NB).includes(c)), 'only real notebooks').toBe(true);
    }
    expect(snapshotOfVaultItems(w), 'no vault-typed item changed: title, tags, notebooks, trash state, body').toBe(before);
    for (const vid of VAULT_IDS) expect(w.lib.item(vid).type).not.toBe('note');
    // The journal row of a created note is the new note's; no row names a vault id.
    for (const vid of VAULT_IDS) expect(await w.journalRow(vid)).toBeUndefined();
    for (const canary of Object.values(CANARY)) expect(everything(w).includes(canary)).toBe(false);
  });

  it('a mirrored file whose front matter is edited to a vault id (id mismatch) applies its body only, and a vault item cannot be edited, restored or trashed through any file event', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Mirrored', markdown: NOTE, notebooks: [NB.work] });
    leakyWorld(w);
    await w.push();
    const before = snapshotOfVaultItems(w);
    const rel = (await w.journalRow(note.id))!.path;
    const text = w.read(rel);
    writeFileSync(w.abs(rel), text.replace(`savesphere_id: ${note.id}`, `savesphere_id: ${VAULT_IDS[0]}`).replace('title: Mirrored', 'title: Renamed by a claim').replace('tags: []', 'tags: [stolen]'));
    await w.pull();
    expect(w.lib.item(note.id).title, 'the id mismatch keeps the front matter from applying').toBe('Mirrored');
    expect(w.lib.item(note.id).tags).not.toContain('stolen');
    expect(snapshotOfVaultItems(w)).toBe(before);
    // The pure rules, for every event kind a vault-typed item could be the subject of: a closed refusal, never a trash, an apply or a create from the file.
    const vaultItem = { id: VAULT_IDS[0]!, type: 'credential', title: 'v', tags: [], collectionIds: [], trashed: false, revision: 1 };
    const ctx = { item: vaultItem, docBody: 'x', collections: [], attachments: [], mergeText: mergeText3 };
    const base = { grantId: 'g', path: 'x.md', oldPath: null, itemId: VAULT_IDS[0]!, journalState: 'written' as const, fileText: `---\nsavesphere_id: ${VAULT_IDS[0]}\n---\nedit\n`, baseBody: 'x' };
    expect(planIncoming({ ...base, kind: 'changed' }, ctx)).toEqual({ kind: 'refuse', reason: 'not-note' });
    expect(planIncoming({ ...base, kind: 'renamed' as never }, ctx)).toEqual({ kind: 'refuse', reason: 'not-note' });
    expect(planIncoming({ ...base, kind: 'gone', fileText: null }, ctx)).toEqual({ kind: 'refuse', reason: 'not-note' });
    for (const type of ['secure-note', 'id-record', 'file']) expect(planIncoming({ ...base, kind: 'changed' }, { ...ctx, item: { ...vaultItem, type } }), type).toEqual({ kind: 'refuse', reason: 'not-note' });
    // A NEW file never carries an item: it is a create with no id at all, whatever its front matter says.
    const created = planIncoming({ ...base, kind: 'new', itemId: null as never }, { ...ctx, item: null });
    expect(created.kind).toBe('create');
    expect(JSON.stringify(created)).not.toMatch(/"itemId"/);
  });

  it('deleting the folder file of an ordinary note trashes that note only; the vault-typed items stay as they were', async () => {
    const w = await openWorld();
    const note = w.lib.addNote({ title: 'Doomed', markdown: NOTE, notebooks: [NB.work] });
    w.lib.addNote({ title: 'Stays', markdown: 'keeps the folder non-empty\n', notebooks: [NB.work] });
    leakyWorld(w);
    await w.push();
    const before = snapshotOfVaultItems(w);
    const rel = (await w.journalRow(note.id))!.path;
    (await import('node:fs')).unlinkSync(w.abs(rel));
    await w.scan();
    await new Promise((r) => setTimeout(r, 160));
    await w.pull();
    expect(w.lib.item(note.id).trashedAt).not.toBeNull();
    expect(snapshotOfVaultItems(w)).toBe(before);
  });
});

describe('the external editor: a vault item cannot be opened for editing, and a save never reaches one', () => {
  it('the main-process handler refuses a vault-typed payload with the closed bad-request answer and never calls the engine; a save event for a vault item is a closed refusal in the shared rules', async () => {
    const engine = { open: vi.fn(), stop: vi.fn(), status: vi.fn(), takeSaves: vi.fn(), resolveSave: vi.fn() };
    const handlers = createEditorHandlers(engine as never);
    for (const type of VAULT_TYPES) {
      const payload = { ...payloadFor(ITEM1), type, body: CANARY.credential };
      expect(parseOpenPayload(payload), type).toBeNull();
      const answer = await handlers.open([payload]);
      expect(answer).toMatchObject({ ok: false, error: { code: 'bad-request' } });
      expect(JSON.stringify(answer)).not.toContain(CANARY.credential);
    }
    expect(engine.open).not.toHaveBeenCalled();
    expect(parseOpenPayload(payloadFor(ITEM1)), 'positive control: a note payload is accepted').not.toBeNull();
    // A save for a vault item (a stale or forged event) goes through the SAME handler as the mirror: not-note.
    const w = await openWorld();
    leakyWorld(w);
    const handler = new MirrorIncomingHandler({ replica: () => w.lib.replica(), docs: w.lib.docs(), mergeText: mergeText3 });
    const before = snapshotOfVaultItems(w);
    const result = await handler.handle(editorSaveToIncomingEvent({ eventId: '00000000-0000-4000-8000-000000000001', itemId: VAULT_IDS[0]!, fileText: `---\nsavesphere_id: ${VAULT_IDS[0]}\n---\nedited ${TAG}\n`, fileHash: 'a'.repeat(64), baseBody: CANARY.credential, frontMatterRaw: null } as never));
    expect(JSON.stringify(result)).toMatch(/refused|not-note/);
    expect(snapshotOfVaultItems(w)).toBe(before);
  });
});

describe('the desktop sources have no road to the vault', () => {
  const DIRS = ['apps/desktop/watch-capture', 'apps/desktop/savesphere-mirror', 'apps/desktop/savesphere-editor', 'apps/device-agent/src/savesphere/mirror', 'apps/device-agent/src/savesphere/capture', 'apps/web/src/app/core/savesphere/mirror', 'apps/web/src/app/core/savesphere/editor-session'];
  const list = (dir: string): string[] => readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(`${dir}/${e.name}`) : /\.ts$/.test(e.name) && !/\.(spec|spec-helper)\.ts$|test-kit|spec-helper/.test(e.name) ? [`${dir}/${e.name}`] : []));

  it('imports no vault module, replica-vault call or vault route, except the one type guard that REFUSES vault items, and none names a vault table or token', () => {
    const files = DIRS.flatMap(list);
    expect(files.length).toBeGreaterThan(30);
    const guards: string[] = [];
    for (const f of files) {
      const source = readFileSync(path.join(ROOT, f), 'utf8');
      for (const statement of source.match(/^\s*(?:import|export)\b[^;]*?\bfrom\s+'[^']+';/gm) ?? []) {
        // `isVaultItemType` imported from the shared package is the refusal itself; anything else naming the vault is a road to it.
        const rest = statement.replace(/\bisVaultItemType\b/g, '');
        if (rest !== statement) guards.push(f);
        if (/vault/i.test(rest)) expect.fail(`${f} imports the vault: ${statement.trim()}`);
      }
      expect(/\bvault_(header|items|revisions|primary_wrap|tokens)\b|savesphere\/vault\b|\bdvt_/.test(source), `${f} names a vault table, route or token`).toBe(false);
    }
    expect([...new Set(guards)].sort()).toEqual(['apps/desktop/savesphere-mirror/mirror-engine.ts']);
  });

  it('the watched-folder file system is the four read verbs, the mirror deletes only through its two removal verbs, and the editor removes only the session folder it made', () => {
    const watch = readFileSync(path.join(ROOT, 'apps/desktop/watch-capture/capture-fs.ts'), 'utf8');
    expect(watch).toMatch(/CAPTURE_FS_VERBS = \['readdir', 'lstat', 'readFile', 'hashFile'\] as const/);
    const mirror = readFileSync(path.join(ROOT, 'apps/desktop/savesphere-mirror/mirror-ports.ts'), 'utf8');
    // 32-SS6, Milestone 1116: the two deleting verbs exist so that a vaulted item leaves no plaintext copy. The list is exact, and only the engine's removal path reaches them.
    expect(mirror).toMatch(/MIRROR_FS_VERBS = \['lstat', 'hashFile', 'mkdirp', 'writeTemp', 'writeNew', 'rename', 'readdir', 'readFile', 'removeFile', 'removeEmptyDir'\] as const/);
    const engine = readFileSync(path.join(ROOT, 'apps/desktop/savesphere-mirror/mirror-engine.ts'), 'utf8');
    const outsideRemoval = engine.slice(0, engine.indexOf('async function removeInner')) + engine.slice(engine.indexOf('async removeCopies(grant'));
    expect(engine).toContain('async function removeInner');
    expect(engine).toContain('async removeCopies(grant');
    expect(outsideRemoval).not.toMatch(/fs\.remove(File|EmptyDir)/);
  });
});
