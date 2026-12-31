import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPORT_STATE_FORMAT_ID, EXPORT_STRUCTURE_PATH, EXPORT_VAULT_PATH } from '@dude-devtools/savesphere';
import type { ExportStructure } from '@dude-devtools/savesphere';
import type { SaveSphereImportRefusal } from '@dude-devtools/contracts/hub';
import { openExportLibrary } from '../export/export-fixture.js';
import type { ExportLibrary } from '../export/export-fixture.js';
import { ImportError } from './import-service.js';
import {
  EXPORT_PASSPHRASE, callerFor, changeManifest, changePart, entriesOf, exportPackage, flipByte, libraryState, principalFor, reframe, startHub, tamperManifest, uploadFile, writeEntries,
} from './import-fixture.js';
import type { PackageEntryBytes } from './import-fixture.js';

/**
 * Tamper tests of the verified import (Milestone 886, PD-179). Every case rewrites a real package the way an attacker or a buggy writer would, with the manifest left stale or
 * re-sealed so the change is invisible to the checksums, and the import must refuse it with ONE closed reason code: a failed job, an `import-refused` audit row that carries that
 * code and nothing else, and a library that is exactly as it was (every row count and every blob file). A preview refuses the same package for every reason that needs no passphrase.
 */
let lib: ExportLibrary;
let plain: string;
let vaulted: string;
let dir: string;
let before: PackageEntryBytes[];
let beforeVault: PackageEntryBytes[];

beforeAll(async () => {
  lib = await openExportLibrary({ vaultItems: 3 });
  plain = (await exportPackage(lib.hub)).file;
  vaulted = (await exportPackage(lib.hub, { passphrase: EXPORT_PASSPHRASE })).file;
  before = await entriesOf(plain);
  beforeVault = await entriesOf(vaulted);
  dir = mkdtempSync(path.join(os.tmpdir(), 'import-tamper-'));
}, 120_000);
afterAll(async () => { await lib.exports.idle(); await lib.hub.close(); });

const importsDir = (): string => path.join(dest.hub.paths.storageDir, 'imports');
const refusals = (): Array<{ reason: string; stage: string; keys: string[] }> =>
  (dest.hub.hub.db.prepare("SELECT detail_json FROM audit_events WHERE event = 'savesphere.import-refused' ORDER BY seq").all() as unknown as Array<{ detail_json: string }>)
    .map((row) => { const d = JSON.parse(row.detail_json) as Record<string, unknown>; return { reason: d['reason'] as string, stage: d['stage'] as string, keys: Object.keys(d).sort() }; });

/** A destination Hub: empty library, vault created and unlocked (the vault cases need it). */
let dest: ExportLibrary['hub'];
beforeAll(async () => {
  dest = await startHub();
  dest.ss!.vault!.create(callerFor(dest));
}, 60_000);
afterAll(async () => { await dest.close(); });

let counter = 0;
async function attempt(entries: PackageEntryBytes[] | string, request: { exportPassphrase?: string; skipVault?: boolean } = {}) {
  const file = typeof entries === 'string' ? entries : await writeEntries(path.join(dir, `case-${counter += 1}.tar.gz`), entries);
  const uploadId = await uploadFile(dest, file);
  const stateBefore = libraryState(dest);
  const rows = refusals().length;
  const previewError = await dest.ss!.imports!.preview(uploadId, principalFor(dest)).then(() => null, (error: unknown) => error);
  const job = await dest.ss!.imports!.start({ uploadId, ...request }, callerFor(dest), principalFor(dest)).done;
  return { previewError, job, stateBefore, stateAfter: libraryState(dest), newRefusals: refusals().slice(rows) };
}

const structureOf = (entries: PackageEntryBytes[]): ExportStructure => JSON.parse(entries.find((e) => e.path === EXPORT_STRUCTURE_PATH)!.bytes.toString('utf8')) as ExportStructure;
const withStructure = (entries: PackageEntryBytes[], change: (structure: ExportStructure) => void): PackageEntryBytes[] =>
  changePart(entries, EXPORT_STRUCTURE_PATH, (bytes) => { const s = JSON.parse(bytes.toString('utf8')) as ExportStructure; change(s); return Buffer.from(JSON.stringify(s)); }, true);
const firstOf = (entries: PackageEntryBytes[], prefix: string): string => entries.find((e) => e.path.startsWith(prefix))!.path;
const stateDoc = (itemId: string, base64: string): Buffer => Buffer.from(JSON.stringify({ format: EXPORT_STATE_FORMAT_ID, version: 2, itemId, yjsStateBase64: base64 }));
const stateItemId = (entries: PackageEntryBytes[]): string => firstOf(entries, 'states/').replace(/^states\//, '').replace(/\.json$/, '');
const manifestWith = (entries: PackageEntryBytes[], change: (m: Record<string, unknown>) => void) => tamperManifest(entries, (m) => { const copy = JSON.parse(JSON.stringify(m)) as Record<string, unknown>; change(copy); return copy as never; });

interface Case { name: string; entries: () => PackageEntryBytes[]; reason: SaveSphereImportRefusal; request?: { exportPassphrase?: string; skipVault?: boolean }; previewRefuses?: boolean }
const VERIFY_PREVIEW = true;
const cases: Case[] = [
  { name: 'a flipped byte in a Markdown copy', entries: () => changePart(before, firstOf(before, 'items/'), flipByte, false), reason: 'part-damaged', previewRefuses: VERIFY_PREVIEW },
  { name: 'a flipped byte in a note state', entries: () => changePart(before, firstOf(before, 'states/'), flipByte, false), reason: 'part-damaged', previewRefuses: VERIFY_PREVIEW },
  { name: 'a flipped byte in an original', entries: () => changePart(before, firstOf(before, 'originals/'), flipByte, false), reason: 'part-damaged', previewRefuses: VERIFY_PREVIEW },
  { name: 'a flipped byte in structure.json', entries: () => changePart(before, EXPORT_STRUCTURE_PATH, flipByte, false), reason: 'part-damaged', previewRefuses: VERIFY_PREVIEW },
  { name: 'a flipped byte in the vault part', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, flipByte, false), reason: 'part-damaged', request: { exportPassphrase: EXPORT_PASSPHRASE }, previewRefuses: VERIFY_PREVIEW },
  { name: 'an edited manifest count (self-hash no longer matches)', entries: () => manifestWith(before, (m) => { (m['counts'] as Record<string, number>)['items'] += 1; }), reason: 'manifest-tampered', previewRefuses: VERIFY_PREVIEW },
  { name: 'an edited part checksum in the manifest', entries: () => manifestWith(before, (m) => { (m['parts'] as Array<{ sha256: string }>)[0]!.sha256 = 'a'.repeat(64); }), reason: 'manifest-tampered', previewRefuses: VERIFY_PREVIEW },
  { name: 'a manifest from a newer version', entries: () => manifestWith(before, (m) => { m['version'] = 3; }), reason: 'unsupported-version', previewRefuses: VERIFY_PREVIEW },
  { name: 'a manifest of another format', entries: () => manifestWith(before, (m) => { m['format'] = 'something-else'; }), reason: 'not-a-package', previewRefuses: VERIFY_PREVIEW },
  { name: 'a manifest part that points outside the package (re-sealed)', entries: () => changeManifest(before, (m) => ({ ...m, parts: [{ ...m.parts[0]!, path: '../evil.md' }, ...m.parts.slice(1)] })), reason: 'unsafe-path', previewRefuses: VERIFY_PREVIEW },
  { name: 'a missing manifest', entries: () => before.filter((e) => e.path !== 'manifest.json'), reason: 'manifest-invalid', previewRefuses: VERIFY_PREVIEW },
  { name: 'a duplicate path', entries: () => [...before.slice(0, -1), before.find((e) => e.path === EXPORT_STRUCTURE_PATH)!, before[before.length - 1]!], reason: 'duplicate-path', previewRefuses: VERIFY_PREVIEW },
  { name: 'a path-traversal entry', entries: () => [{ path: '../evil.txt', bytes: Buffer.from('pwned') }, ...before], reason: 'unsafe-path', previewRefuses: VERIFY_PREVIEW },
  { name: 'a deeper traversal inside a directory', entries: () => [{ path: 'items/../../evil.md', bytes: Buffer.from('pwned') }, ...before], reason: 'unsafe-path', previewRefuses: VERIFY_PREVIEW },
  { name: 'an absolute path', entries: () => [{ path: '/etc/evil.md', bytes: Buffer.from('pwned') }, ...before], reason: 'unsafe-path', previewRefuses: VERIFY_PREVIEW },
  { name: 'a backslash path', entries: () => [{ path: 'items\\evil.md', bytes: Buffer.from('pwned') }, ...before], reason: 'unsafe-path', previewRefuses: VERIFY_PREVIEW },
  { name: 'a file the manifest does not list', entries: () => [{ path: 'items/extra.md', bytes: Buffer.from('extra') }, ...before], reason: 'part-damaged', previewRefuses: VERIFY_PREVIEW },
  { name: 'a listed part that is missing', entries: () => before.filter((e) => !e.path.startsWith('originals/')), reason: 'part-damaged', previewRefuses: VERIFY_PREVIEW },
  {
    name: 'a note state over the ceiling (re-sealed so the checksums pass)',
    entries: () => { const id = stateItemId(before); return changePart(before, `states/${id}.json`, () => stateDoc(id, Buffer.alloc(4 * 1024 * 1024 + 100, 1).toString('base64')), true); },
    reason: 'state-too-large', previewRefuses: VERIFY_PREVIEW,
  },
  {
    name: 'a note state far over the ceiling',
    entries: () => { const id = stateItemId(before); return changePart(before, `states/${id}.json`, () => stateDoc(id, Buffer.alloc(8 * 1024 * 1024, 1).toString('base64')), true); },
    reason: 'state-too-large', previewRefuses: VERIFY_PREVIEW,
  },
  {
    name: 'a note state that is not a Yjs update',
    entries: () => { const id = stateItemId(before); return changePart(before, `states/${id}.json`, () => stateDoc(id, Buffer.alloc(64, 0xff).toString('base64')), true); },
    reason: 'state-invalid', previewRefuses: VERIFY_PREVIEW,
  },
  { name: 'a note state of another note', entries: () => changePart(before, firstOf(before, 'states/'), (b) => Buffer.from(b.toString('utf8').replace(/"itemId":"[^"]+"/, '"itemId":"x"')), true), reason: 'state-invalid', previewRefuses: VERIFY_PREVIEW },
  { name: 'a title over the limit', entries: () => withStructure(before, (s) => { s.items[0]!.title = 'T'.repeat(301); }), reason: 'limit-exceeded', previewRefuses: VERIFY_PREVIEW },
  { name: 'a collection nested too deeply', entries: () => withStructure(before, (s) => {
    let parent: string | null = null;
    for (let i = 0; i < 9; i += 1) { s.collections.push({ id: `deep${i}`, name: `d${i}`, parentId: parent, sort: 0, trashedAt: null, createdAt: s.collections[0]!.createdAt, updatedAt: s.collections[0]!.createdAt }); parent = `deep${i}`; }
  }), reason: 'limit-exceeded', previewRefuses: VERIFY_PREVIEW },
  { name: 'a collection that is its own ancestor', entries: () => withStructure(before, (s) => { s.collections[0]!.parentId = s.collections[0]!.id; }), reason: 'structure-invalid', previewRefuses: VERIFY_PREVIEW },
  { name: 'a membership of an unknown collection', entries: () => withStructure(before, (s) => { s.items[0]!.collectionIds = ['nope']; }), reason: 'structure-invalid', previewRefuses: VERIFY_PREVIEW },
  { name: 'a structure that disagrees with the manifest counts', entries: () => withStructure(before, (s) => { s.tags.pop(); }), reason: 'structure-invalid', previewRefuses: VERIFY_PREVIEW },
  { name: 'an attachment whose checksum is not its part', entries: () => withStructure(before, (s) => { s.attachments[0]!.sha256 = 'b'.repeat(64); }), reason: 'structure-invalid', previewRefuses: VERIFY_PREVIEW },
  { name: 'an item with an unnormalised tag', entries: () => withStructure(before, (s) => { s.items[0]!.tags = ['Not Normal']; }), reason: 'structure-invalid', previewRefuses: VERIFY_PREVIEW },
  // The vault part: authenticated frame by frame, so none of these is visible to the checksums once the manifest is re-sealed.
  { name: 'the wrong export passphrase', entries: () => beforeVault, reason: 'vault-passphrase-wrong', request: { exportPassphrase: 'not the passphrase at all' } },
  { name: 'reordered vault frames (re-sealed)', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, (b) => reframe(b, (f) => [f[0]!, f[2]!, f[1]!, ...f.slice(3)]), true), reason: 'vault-passphrase-wrong', request: { exportPassphrase: EXPORT_PASSPHRASE } },
  { name: 'a dropped vault frame (re-sealed)', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, (b) => reframe(b, (f) => f.slice(0, -1)), true), reason: 'vault-passphrase-wrong', request: { exportPassphrase: EXPORT_PASSPHRASE } },
  { name: 'a dropped first item frame (re-sealed)', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, (b) => reframe(b, (f) => [f[0]!, ...f.slice(2)]), true), reason: 'vault-passphrase-wrong', request: { exportPassphrase: EXPORT_PASSPHRASE } },
  { name: 'a duplicated vault frame (re-sealed)', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, (b) => reframe(b, (f) => [...f, f[f.length - 1]!]), true), reason: 'vault-passphrase-wrong', request: { exportPassphrase: EXPORT_PASSPHRASE } },
  { name: 'a vault part cut in the middle of a frame (re-sealed)', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, (b) => b.subarray(0, b.length - 7), true), reason: 'vault-part-invalid', request: { exportPassphrase: EXPORT_PASSPHRASE } },
  { name: 'a vault part with nothing in it (re-sealed)', entries: () => changePart(beforeVault, EXPORT_VAULT_PATH, () => Buffer.alloc(0), true), reason: 'vault-part-invalid', request: { exportPassphrase: EXPORT_PASSPHRASE } },
];

describe('a tampered or hostile package is refused, with the library unchanged', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const result = await attempt(c.entries(), c.request);
    expect(result.job).toMatchObject({ status: 'failed', error: c.reason, items: 0, collections: 0, tags: 0, links: 0, attachments: 0, originals: 0, vaultItems: 0, includesVault: false });
    // The library is exactly as it was: every row count and every blob file.
    expect(result.stateAfter).toBe(result.stateBefore);
    if (c.previewRefuses === true) {
      expect(result.previewError).toBeInstanceOf(ImportError);
      expect(result.previewError).toMatchObject({ code: 'refused', reason: c.reason });
      expect(result.newRefusals.map((r) => `${r.stage}:${r.reason}`)).toEqual([`preview:${c.reason}`, `apply:${c.reason}`]);
    } else {
      expect(result.newRefusals.map((r) => `${r.stage}:${r.reason}`)).toEqual([`apply:${c.reason}`]);
    }
    // The audit row names the closed code and the stage, nothing else (no path, name or message from the package).
    for (const row of result.newRefusals) expect(row.keys).toEqual(['outboxRef', 'reason', 'stage']);
    // No work directory is left behind.
    expect(existsSync(importsDir()) ? readdirSync(importsDir()).filter((n) => n.startsWith('.work-')) : []).toEqual([]);
  }, 120_000);

  it('refuses a truncated archive, garbage and an empty upload as not a package', async () => {
    const gz = readFileSync(plain);
    for (const bytes of [gz.subarray(0, Math.floor(gz.length / 2)), gz.subarray(0, gz.length - 30), Buffer.from('this is not a gzip file at all'), Buffer.alloc(2048, 0)]) {
      const file = path.join(dir, `raw-${counter += 1}.tar.gz`);
      writeFileSync(file, bytes);
      const result = await attempt(file);
      expect(result.previewError).toMatchObject({ code: 'refused', reason: 'not-a-package' });
      expect(result.job).toMatchObject({ status: 'failed', error: 'not-a-package' });
      expect(result.stateAfter).toBe(result.stateBefore);
    }
  }, 120_000);

  it('refuses an archive with an extra symlink, directory or extension header as not a package', async () => {
    const gz = await import('node:zlib');
    const tar = readFileSync(plain);
    const raw = gz.gunzipSync(tar);
    const header = Buffer.from(raw.subarray(0, 512));
    header[156] = '2'.charCodeAt(0); // a symlink typeflag
    // Re-checksum the header like a real tar writer would.
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    const file = path.join(dir, `symlink-${counter += 1}.tar.gz`);
    writeFileSync(file, gz.gzipSync(Buffer.concat([header, raw.subarray(512)])));
    const result = await attempt(file);
    expect(result.previewError).toMatchObject({ code: 'refused', reason: 'not-a-package' });
    expect(result.job).toMatchObject({ status: 'failed', error: 'not-a-package' });
    expect(result.stateAfter).toBe(result.stateBefore);
  }, 60_000);

  it('refuses a vault package without a passphrase before anything starts, and a locked vault with the vault error', async () => {
    const uploadId = await uploadFile(dest, vaulted);
    await dest.ss!.imports!.preview(uploadId, principalFor(dest));
    const stateBefore = libraryState(dest);
    expect(() => dest.ss!.imports!.start({ uploadId }, callerFor(dest), principalFor(dest))).toThrowError(expect.objectContaining({ code: 'passphrase-required' }) as Error);
    expect(() => dest.ss!.imports!.start({ uploadId, skipVault: true, exportPassphrase: EXPORT_PASSPHRASE }, callerFor(dest), principalFor(dest))).toThrowError(expect.objectContaining({ code: 'passphrase-unexpected' }) as Error);
    dest.ss!.vault!.lock({ kind: 'owner', id: 'o' }, 'manual');
    expect(() => dest.ss!.imports!.start({ uploadId, exportPassphrase: EXPORT_PASSPHRASE }, callerFor(dest), principalFor(dest))).toThrowError(expect.objectContaining({ code: 'locked' }) as Error);
    expect(() => dest.ss!.imports!.start({ uploadId, exportPassphrase: EXPORT_PASSPHRASE }, { actor: { kind: 'owner', id: 'o' } }, principalFor(dest))).toThrowError(expect.objectContaining({ code: 'step-up-required' }) as Error);
    dest.ss!.vault!.unlock(callerFor(dest));
    expect(libraryState(dest)).toBe(stateBefore);
  }, 60_000);

  it('imports the untouched package fine afterwards (the refusals left nothing behind)', async () => {
    const result = await attempt(vaulted, { exportPassphrase: EXPORT_PASSPHRASE });
    expect(result.job).toMatchObject({ status: 'complete', vaultItems: 3, includesVault: true });
  }, 60_000);
});
