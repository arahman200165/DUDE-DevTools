/**
 * The framing of `vault.enc` (Milestone 885, PD-178). The part is a sequence of frames: `[u32 big-endian length N][24-byte nonce][N - 24 bytes ciphertext]`
 * where N counts the nonce and the ciphertext (XChaCha20-Poly1305: the ciphertext ends in its 16-byte tag). Frame 0 seals a JSON header
 * `{"format":"dude-savesphere-vault","version":2,"items":<count>}`; then each vault item is one frame of JSON (`ExportVaultItem`) followed, for each of its `files` in
 * order, by that file's content as raw chunk frames (`ceil(size / SAVESPHERE_VAULT_FILE_CHUNK_BYTES)` of them, none for an empty file). Every frame is
 * authenticated with `exportVaultFrameAad(exportId, index, final)`, so a frame cannot be dropped, reordered, duplicated, truncated (the last frame carries
 * `final = 1`) or moved to another export. The key is Argon2id of the owner's export passphrase with the manifest's salt and parameters. The encryption
 * itself lives in the Hub (`@noble/ciphers`); this module holds the shared format so the importer reads exactly what the exporter wrote.
 */
export const EXPORT_VAULT_FORMAT_ID = 'dude-savesphere-vault';
export const EXPORT_VAULT_FORMAT_VERSION = 2;
export const EXPORT_VAULT_NONCE_BYTES = 24;
export const EXPORT_VAULT_TAG_BYTES = 16;
/** Largest frame an importer accepts (one vault item is about 1 MiB of text, up to six times that once JSON escaped; a file chunk is 4 MiB). */
export const EXPORT_VAULT_FRAME_MAX_BYTES = 8 * 1024 * 1024;
export const EXPORT_VAULT_KDF_SALT_BYTES = 16;
export const EXPORT_VAULT_KEY_BYTES = 32;

const encoder = new TextEncoder();

/** The associated data of one frame. */
export const exportVaultFrameAad = (exportId: string, index: number, final: boolean): Uint8Array =>
  encoder.encode(`savesphere-export-vault/v1|${exportId}|${index}|${final ? 1 : 0}`);

export interface ExportVaultHeader {
  format: typeof EXPORT_VAULT_FORMAT_ID;
  version: number;
  items: number;
}

/** One vault item as the export carries it (current state only; ciphertext revision history is not exported). */
export interface ExportVaultItem {
  id: string;
  type: 'secure-note' | 'credential' | 'id-record';
  title: string;
  fields: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
  /** The item's files; their bytes are the chunk frames after the item's frame. */
  files?: ExportVaultFile[];
}

export interface ExportVaultFile {
  name: string;
  type: string;
  size: number;
}

/** Prefixes `nonceAndCiphertext` with its 4-byte big-endian length. */
export function frameBytes(nonceAndCiphertext: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + nonceAndCiphertext.length);
  new DataView(out.buffer).setUint32(0, nonceAndCiphertext.length, false);
  out.set(nonceAndCiphertext, 4);
  return out;
}

/** Splits a whole `vault.enc` into its `[nonce | ciphertext]` frames; null when the bytes are not a clean sequence of frames. */
export function splitVaultFrames(bytes: Uint8Array): Uint8Array[] | null {
  const frames: Uint8Array[] = [];
  let at = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (at < bytes.length) {
    if (at + 4 > bytes.length) return null;
    const length = view.getUint32(at, false);
    at += 4;
    if (length < EXPORT_VAULT_NONCE_BYTES + EXPORT_VAULT_TAG_BYTES || length > EXPORT_VAULT_FRAME_MAX_BYTES || at + length > bytes.length) return null;
    frames.push(bytes.subarray(at, at + length));
    at += length;
  }
  return frames.length === 0 ? null : frames;
}
