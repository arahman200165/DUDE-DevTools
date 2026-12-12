import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EXPORT_FORMAT_ID, EXPORT_FORMAT_VERSION } from './format.js';
import type { ExportManifest, ExportPart } from './format.js';
import { canonicalJson, manifestSelfHash, parseExportManifest, sealManifest, verifyExportBytes, verifyExportParts } from './manifest.js';

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const COUNTS = { items: 1, notes: 1, files: 0, trashedItems: 0, collections: 0, tags: 0, links: 0, attachments: 0, originals: 1, vaultItems: 0 };

function files(): Map<string, Uint8Array> {
  return new Map([['items/Note.md', enc('# Note\n')], ['structure.json', enc('{}')], ['originals/a.bin', enc('bytes')]]);
}

function manifestFor(map: Map<string, Uint8Array>, over: Partial<ExportManifest> = {}): ExportManifest {
  const parts: ExportPart[] = [];
  for (const [path, bytes] of map) parts.push({ path, bytes: bytes.length, sha256: sha(bytes), kind: path === 'structure.json' ? 'structure' : path === 'vault.enc' ? 'vault' : path.startsWith('items/') ? 'item-markdown' : 'original' });
  return sealManifest({ exportId: '0192a5c2-7a3b-7c3d-8e3f-123456789abc', createdAt: '2026-12-06T00:00:00.000Z', counts: COUNTS, parts, vault: { present: false }, ...over }, sha);
}

const pack = (map: Map<string, Uint8Array>, manifest: ExportManifest): Map<string, Uint8Array> => new Map([...map, ['manifest.json', enc(JSON.stringify(manifest))]]);

describe('export manifest', () => {
  it('seals with the format id, version and a self-hash that ignores key order', () => {
    const m = manifestFor(files());
    expect(m.format).toBe(EXPORT_FORMAT_ID);
    expect(m.version).toBe(EXPORT_FORMAT_VERSION);
    expect(m.selfSha256).toBe(manifestSelfHash(m, sha));
    const shuffled = JSON.parse(JSON.stringify({ selfSha256: m.selfSha256, parts: m.parts, vault: m.vault, counts: m.counts, createdAt: m.createdAt, exportId: m.exportId, version: m.version, format: m.format }));
    expect(manifestSelfHash(shuffled, sha)).toBe(m.selfSha256);
    expect(canonicalJson({ b: 1, a: [2, { d: undefined, c: 3 }] })).toBe('{"a":[2,{"c":3}],"b":1}');
  });

  it('verifies a faithful package', () => {
    const map = files();
    const result = verifyExportBytes(pack(map, manifestFor(map)), sha);
    expect(result.problems).toEqual([]);
    expect(result.manifest?.parts).toHaveLength(3);
  });

  it('takes an optional canvas count (Milestone 990) and refuses one that is not a count', () => {
    const map = files();
    const withCanvas = manifestFor(map, { counts: { ...COUNTS, canvases: 2 } });
    expect(withCanvas.counts.canvases).toBe(2);
    expect(parseExportManifest(enc(JSON.stringify(withCanvas)), sha).problems).toEqual([]);
    // a package without a canvas is byte for byte what it was: the key is simply absent
    expect(JSON.stringify(manifestFor(map).counts)).not.toContain('canvases');
    for (const bad of [-1, 1.5, '2', null]) {
      const tampered = JSON.parse(JSON.stringify(withCanvas));
      tampered.counts.canvases = bad;
      expect(parseExportManifest(enc(JSON.stringify(tampered)), sha).problems.map((p) => p.code), String(bad)).toContain('malformed');
    }
  });

  it('fails when one byte of a part is changed', () => {
    const map = files();
    const manifest = manifestFor(map);
    const tampered = pack(map, manifest);
    const original = tampered.get('originals/a.bin')!.slice();
    original[0] ^= 1;
    tampered.set('originals/a.bin', original);
    expect(verifyExportBytes(tampered, sha).problems).toEqual([expect.objectContaining({ code: 'hash-mismatch', path: 'originals/a.bin' })]);
  });

  it('fails on a size change, a missing part and an unlisted part', () => {
    const map = files();
    const manifest = manifestFor(map);
    const shorter = pack(map, manifest);
    shorter.set('items/Note.md', enc('# No'));
    expect(verifyExportBytes(shorter, sha).problems[0]).toMatchObject({ code: 'size-mismatch' });
    const missing = pack(map, manifest);
    missing.delete('structure.json');
    expect(verifyExportBytes(missing, sha).problems[0]).toMatchObject({ code: 'missing-part', path: 'structure.json' });
    const extra = pack(map, manifest);
    extra.set('items/Extra.md', enc('x'));
    expect(verifyExportBytes(extra, sha).problems[0]).toMatchObject({ code: 'unlisted-part', path: 'items/Extra.md' });
  });

  it('fails when the manifest itself is edited (self-hash), even to match a changed part', () => {
    const map = files();
    const manifest = manifestFor(map);
    const forged = { ...manifest, parts: manifest.parts.map((part) => (part.path === 'originals/a.bin' ? { ...part, sha256: sha(enc('other')), bytes: 5 } : part)) };
    const swapped = pack(map, forged as ExportManifest);
    swapped.set('originals/a.bin', enc('other'));
    expect(verifyExportBytes(swapped, sha).problems).toEqual([expect.objectContaining({ code: 'self-hash-mismatch' })]);
    expect(parseExportManifest(enc('not json'), sha).problems[0]).toMatchObject({ code: 'not-json' });
    expect(parseExportManifest(enc('{"format":"zip"}'), sha).problems[0]).toMatchObject({ code: 'wrong-format' });
    expect(parseExportManifest(enc(JSON.stringify({ ...manifest, version: 2 })), sha).problems[0]).toMatchObject({ code: 'unsupported-version' });
  });

  it('refuses unsafe, duplicate and mismatched part records even when the self-hash is valid', () => {
    const base = { exportId: 'e', createdAt: '2026-12-06T00:00:00.000Z', counts: COUNTS, vault: { present: false } as const };
    const good = { path: 'items/A.md', bytes: 1, sha256: sha(enc('a')), kind: 'item-markdown' as const };
    const cases: Array<[ExportPart[], string]> = [
      [[{ ...good, path: '../evil.md' }], 'unsafe-path'],
      [[{ ...good, path: '/abs.md' }], 'unsafe-path'],
      [[{ ...good, path: 'items/CON.md' }], 'unsafe-path'],
      [[good, { ...good, path: 'items/a.md' }], 'duplicate-path'],
      [[{ ...good, kind: 'original' }], 'kind-mismatch'],
      [[{ ...good, sha256: 'xyz' }], 'bad-hash'],
    ];
    for (const [parts, code] of cases) {
      const manifest = sealManifest({ ...base, parts }, sha);
      expect(parseExportManifest(enc(JSON.stringify(manifest)), sha).problems.map((p) => p.code), code).toContain(code);
    }
  });

  it('records the vault and refuses a record that disagrees with the part list', () => {
    const map = files();
    map.set('vault.enc', enc('cipher'));
    const present = { present: true, passphraseRequired: true, cipher: 'xchacha20poly1305', kdf: { name: 'argon2id', m: 65536, t: 3, p: 1, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }, part: 'vault.enc', items: 2, nonce: 'per-frame' } as const;
    const manifest = manifestFor(map, { vault: present });
    expect(parseExportManifest(enc(JSON.stringify(manifest)), sha).problems).toEqual([]);
    const lying = manifestFor(files(), { vault: present });
    expect(parseExportManifest(enc(JSON.stringify(lying)), sha).problems.map((p) => p.code)).toContain('vault-inconsistent');
    const hidden = manifestFor(map, { vault: { present: false } });
    expect(parseExportManifest(enc(JSON.stringify(hidden)), sha).problems.map((p) => p.code)).toContain('vault-inconsistent');
  });

  it('verifyExportParts reports every problem at once', () => {
    const map = files();
    const manifest = manifestFor(map);
    const problems = verifyExportParts(manifest, [{ path: 'items/Note.md', bytes: 1, sha256: 'a'.repeat(64) }, { path: 'zzz', bytes: 0, sha256: 'b'.repeat(64) }]);
    expect(problems.map((p) => p.code).sort()).toEqual(['missing-part', 'missing-part', 'size-mismatch', 'unlisted-part']);
  });
});
