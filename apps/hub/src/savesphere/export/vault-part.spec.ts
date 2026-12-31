import { describe, expect, it } from 'vitest';
import { EXPORT_VAULT_FORMAT_ID, frameBytes, splitVaultFrames } from '@dude-devtools/savesphere';
import type { ExportVaultItem } from '@dude-devtools/savesphere';
import { VaultPartError, createVaultSealer, deriveExportVaultKey, openVaultPart } from './vault-part.js';

/** The vault part's crypto in isolation: Argon2id then XChaCha20-Poly1305 frames bound to the export id, the frame index and a final flag. */
const KDF = { m: 8, t: 1, p: 1 };
const PASSPHRASE = 'correct horse battery staple';
const items: Array<Omit<ExportVaultItem, 'files'>> = [0, 1, 2].map((i) => ({
  id: `item-${i}`, type: 'credential', title: `Title ${i}`, fields: { password: `secret-${i}`, note: 'ünïcödé ✓' }, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', trashedAt: i === 2 ? '2026-12-02T00:00:00.000Z' : null,
}));

async function seal(list: typeof items, exportId = 'export-1', passphrase = PASSPHRASE): Promise<{ bytes: Uint8Array; kdf: ReturnType<typeof kdfOf> }> {
  const frames: Uint8Array[] = [];
  const sealer = await createVaultSealer({ exportId, passphrase, kdf: KDF, writeFrame: (frame) => { frames.push(frame); } });
  sealer.begin(list.length);
  for (const item of list) sealer.add(item);
  sealer.end();
  const bytes = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const frame of frames) { bytes.set(frame, at); at += frame.length; }
  return { bytes, kdf: kdfOf(sealer.kdf) };
}
const kdfOf = (kdf: { m: number; t: number; p: number; salt: string }) => ({ m: kdf.m, t: kdf.t, p: kdf.p, salt: kdf.salt });
const open = (sealed: { bytes: Uint8Array; kdf: ReturnType<typeof kdfOf> }, over: { exportId?: string; passphrase?: string; bytes?: Uint8Array } = {}) =>
  openVaultPart({ bytes: over.bytes ?? sealed.bytes, exportId: over.exportId ?? 'export-1', passphrase: over.passphrase ?? PASSPHRASE, kdf: sealed.kdf });
const reason = async (run: Promise<unknown>): Promise<string | undefined> => { try { await run; } catch (error) { return error instanceof VaultPartError ? error.reason : `other:${(error as Error).message}`; } return undefined; };

describe('vault part', () => {
  it('round-trips every item exactly, including the trash flag and non-ASCII text', async () => {
    const sealed = await seal(items);
    const opened = await open(sealed);
    expect(opened.header).toMatchObject({ format: EXPORT_VAULT_FORMAT_ID, items: 3 });
    expect(opened.items).toEqual(items);
  });

  it('holds an empty vault as a header alone', async () => {
    const sealed = await seal([]);
    expect(splitVaultFrames(sealed.bytes)).toHaveLength(1);
    expect((await open(sealed)).items).toEqual([]);
  });

  it('never repeats a nonce and never shows plaintext, the passphrase or a field name in the clear', async () => {
    const sealed = await seal(items);
    const frames = splitVaultFrames(sealed.bytes)!;
    expect(frames).toHaveLength(4);
    expect(new Set(frames.map((f) => Buffer.from(f.subarray(0, 24)).toString('hex'))).size).toBe(4);
    const text = Buffer.from(sealed.bytes).toString('latin1');
    for (const needle of ['secret-', 'Title', 'password', 'credential', 'correct horse', 'item-']) expect(text.includes(needle), needle).toBe(false);
    // Two seals of the same data differ (fresh salt and nonces).
    expect(Buffer.from((await seal(items)).bytes).equals(Buffer.from(sealed.bytes))).toBe(false);
  });

  it('fails the same way for a wrong passphrase, a different export id and any changed byte', async () => {
    const sealed = await seal(items);
    expect(await reason(open(sealed, { passphrase: `${PASSPHRASE} ` }))).toBe('wrong-passphrase-or-damaged');
    expect(await reason(open(sealed, { exportId: 'export-2' }))).toBe('wrong-passphrase-or-damaged');
    for (const position of [4, 30, Math.floor(sealed.bytes.length / 2), sealed.bytes.length - 1]) {
      const copy = Buffer.from(sealed.bytes);
      copy[position] = copy[position]! ^ 0x01;
      const result = await reason(open(sealed, { bytes: copy }));
      expect(['wrong-passphrase-or-damaged', 'malformed'], `byte ${position}`).toContain(result);
    }
  });

  it('refuses a truncated part, a dropped frame, a duplicated frame and reordered frames', async () => {
    const sealed = await seal(items);
    const frames = splitVaultFrames(sealed.bytes)!;
    const join = (list: Uint8Array[]): Uint8Array => { const out: number[] = []; for (const f of list) out.push(...frameBytes(f)); return new Uint8Array(out); };
    expect(await reason(open(sealed, { bytes: sealed.bytes.subarray(0, sealed.bytes.length - 1) }))).toBe('malformed');
    expect(await reason(open(sealed, { bytes: join(frames.slice(0, 3)) }))).toBeDefined(); // the last item dropped: the final flag is missing
    expect(await reason(open(sealed, { bytes: join([frames[0]!, frames[2]!, frames[3]!]) }))).toBeDefined(); // a middle item dropped
    expect(await reason(open(sealed, { bytes: join([...frames, frames[3]!]) }))).toBeDefined(); // a frame repeated
    expect(await reason(open(sealed, { bytes: join([frames[0]!, frames[2]!, frames[1]!, frames[3]!]) }))).toBeDefined(); // reordered
    expect(await reason(open(sealed, { bytes: new Uint8Array(0) }))).toBe('malformed');
  });

  it('carries files as chunk frames after their item, and refuses a dropped chunk frame', async () => {
    const data = new Uint8Array(4 * 1024 * 1024 + 7).fill(3);
    const frames: Uint8Array[] = [];
    const sealer = await createVaultSealer({ exportId: 'export-1', passphrase: PASSPHRASE, kdf: KDF, writeFrame: (frame) => { frames.push(frame); } });
    sealer.begin(2);
    sealer.add({ ...items[0]!, files: [{ name: 'a.bin', type: 'x/y', size: data.length, chunks: [data.subarray(0, 4 * 1024 * 1024), data.subarray(4 * 1024 * 1024)] }] });
    sealer.add(items[1]!);
    sealer.end();
    expect(frames).toHaveLength(5);
    const kdf = kdfOf(sealer.kdf);
    const opened = await openVaultPart({ bytes: Buffer.concat(frames), exportId: 'export-1', passphrase: PASSPHRASE, kdf });
    expect(opened.items[0]!.files).toEqual([{ name: 'a.bin', type: 'x/y', size: data.length }]);
    // The sealer zeroes each chunk after sealing it.
    expect(Buffer.concat(opened.files[0]!).equals(Buffer.alloc(4 * 1024 * 1024 + 7, 3))).toBe(true);
    for (const drop of [2, 4]) {
      expect(await reason(openVaultPart({ bytes: Buffer.concat(frames.filter((_, i) => i !== drop)), exportId: 'export-1', passphrase: PASSPHRASE, kdf }))).toBe('wrong-passphrase-or-damaged');
    }
  });

  it('refuses a seal that does not add exactly the announced count', async () => {
    const make = async () => createVaultSealer({ exportId: 'e', passphrase: PASSPHRASE, kdf: KDF, writeFrame: () => undefined });
    const short = await make();
    short.begin(2);
    short.add(items[0]!);
    expect(() => short.end()).toThrow('export-vault-count-mismatch');
    const extra = await make();
    extra.begin(1);
    extra.add(items[0]!);
    expect(() => extra.add(items[1]!)).toThrow('export-vault-count-mismatch');
  });

  it('derives with Argon2id: the same inputs agree, any change disagrees, and the passphrase is normalised', async () => {
    const salt = new Uint8Array(16).fill(3);
    const a = await deriveExportVaultKey(PASSPHRASE, salt, KDF);
    expect(a).toHaveLength(32);
    expect(Buffer.from(await deriveExportVaultKey(PASSPHRASE, salt, KDF)).equals(Buffer.from(a))).toBe(true);
    expect(Buffer.from(await deriveExportVaultKey(`${PASSPHRASE}x`, salt, KDF)).equals(Buffer.from(a))).toBe(false);
    expect(Buffer.from(await deriveExportVaultKey(PASSPHRASE, new Uint8Array(16).fill(4), KDF)).equals(Buffer.from(a))).toBe(false);
    expect(Buffer.from(await deriveExportVaultKey('Ａ'.repeat(12), salt, KDF)).equals(Buffer.from(await deriveExportVaultKey('A'.repeat(12), salt, KDF)))).toBe(true);
  });
});
