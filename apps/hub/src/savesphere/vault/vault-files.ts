import { createHash } from 'node:crypto';
import {
  SAVESPHERE_VAULT_FILE_CHUNK_BYTES, SAVESPHERE_VAULT_FILE_MAX_BYTES, SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS, SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS, SAVESPHERE_VAULT_FILE_NAME_FORBIDDEN, SAVESPHERE_VAULT_FILE_TYPE_FORBIDDEN, saveSphereVaultFileChunkCount,
} from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { VaultCryptoError, aadFor, generateDataKey, open, seal, zero } from './crypto.js';
import { VaultError } from './vault-types.js';
import type { VaultFileMeta } from './vault-types.js';

/**
 * Encrypted vault files (32-SS6, Milestone 1088; schema in migration 0051): the rows and their cryptography, under the vault's XChaCha20-Poly1305 (`crypto.ts`). The
 * vault service decides who may call what; nothing here writes plaintext anywhere.
 */
export interface VaultFileRow {
  id: string;
  item_id: string | null;
  state: 'uploading' | 'ready';
  key_nonce: Uint8Array;
  key_ciphertext: Uint8Array;
  meta_nonce: Uint8Array;
  meta_ciphertext: Uint8Array;
  created_at: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function checkFileMeta(meta: VaultFileMeta): VaultFileMeta {
  const { name, type, size } = meta;
  if (typeof name !== 'string' || name.length === 0 || name.length > SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS || SAVESPHERE_VAULT_FILE_NAME_FORBIDDEN.test(name)) throw new VaultError('invalid', 'The file name is not valid.');
  if (typeof type !== 'string' || type.length > SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS || SAVESPHERE_VAULT_FILE_TYPE_FORBIDDEN.test(type)) throw new VaultError('invalid', 'The file type is not valid.');
  if (!Number.isSafeInteger(size) || size < 0) throw new VaultError('invalid', 'The file size is not valid.');
  if (size > SAVESPHERE_VAULT_FILE_MAX_BYTES) throw new VaultError('limit-exceeded', `A vault file is at most ${SAVESPHERE_VAULT_FILE_MAX_BYTES} bytes.`);
  return { name, type, size };
}

export const chunkLength = (size: number, index: number): number => Math.min(SAVESPHERE_VAULT_FILE_CHUNK_BYTES, size - index * SAVESPHERE_VAULT_FILE_CHUNK_BYTES);

const chunkAad = (fileId: string, size: number, index: number): Uint8Array => aadFor('file-chunk', `${fileId}|${index === saveSphereVaultFileChunkCount(size) - 1 ? 1 : 0}`, index);

/** Adds the row of a new file and returns its key (the caller zeroes it). `aadItemId` is the item the name is bound to, also while `rowItemId` is still NULL. */
export function insertFile(db: Db, dataKey: Uint8Array, input: { id: string; aadItemId: string; rowItemId: string | null; state: VaultFileRow['state']; meta: VaultFileMeta; at: string }): Uint8Array {
  const meta = checkFileMeta(input.meta);
  const fileKey = generateDataKey();
  const wrapped = seal(dataKey, fileKey, aadFor('file-key', input.id));
  const sealed = seal(fileKey, encoder.encode(JSON.stringify(meta)), aadFor('file-meta', `${input.id}|${input.aadItemId}`));
  db.prepare('INSERT INTO vault_files(id, item_id, state, key_nonce, key_ciphertext, meta_nonce, meta_ciphertext, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(input.id, input.rowItemId, input.state, wrapped.nonce, wrapped.ciphertext, sealed.nonce, sealed.ciphertext, input.at);
  return fileKey;
}

/** Unwraps the file key and the metadata; throws `invalid` for a record that does not open. */
export function openFile(dataKey: Uint8Array, row: VaultFileRow, itemId: string): { fileKey: Uint8Array; meta: VaultFileMeta } {
  try {
    const fileKey = open(dataKey, row.key_nonce, row.key_ciphertext, aadFor('file-key', row.id));
    const meta = JSON.parse(decoder.decode(open(fileKey, row.meta_nonce, row.meta_ciphertext, aadFor('file-meta', `${row.id}|${itemId}`)))) as VaultFileMeta;
    return { fileKey, meta };
  } catch {
    throw new VaultError('invalid', 'This file could not be decrypted.');
  }
}

/** Re-wraps every file key under a new data key (a rotate); content and metadata stay as they are. */
export function rewrapFileKeys(db: Db, oldKey: Uint8Array, newKey: Uint8Array): void {
  for (const row of db.prepare('SELECT id, key_nonce, key_ciphertext FROM vault_files').all() as unknown as VaultFileRow[]) {
    const fileKey = open(oldKey, row.key_nonce, row.key_ciphertext, aadFor('file-key', row.id));
    const wrapped = seal(newKey, fileKey, aadFor('file-key', row.id));
    zero(fileKey);
    db.prepare('UPDATE vault_files SET key_nonce = ?, key_ciphertext = ? WHERE id = ?').run(wrapped.nonce, wrapped.ciphertext, row.id);
  }
}

export function writeChunk(db: Db, fileKey: Uint8Array, fileId: string, size: number, index: number, bytes: Uint8Array): void {
  if (!Number.isSafeInteger(index) || index < 0 || index >= saveSphereVaultFileChunkCount(size) || bytes.length !== chunkLength(size, index)) throw new VaultError('invalid', 'That is not a chunk of this file.');
  const sealed = seal(fileKey, bytes, chunkAad(fileId, size, index));
  db.prepare('INSERT OR REPLACE INTO vault_file_chunks(file_id, idx, nonce, ciphertext) VALUES(?, ?, ?, ?)').run(fileId, index, sealed.nonce, sealed.ciphertext);
}

/** One decrypted chunk; a missing, moved, shortened or changed chunk throws `invalid`. */
export function readChunk(db: Db, fileKey: Uint8Array, fileId: string, size: number, index: number): Uint8Array {
  if (!Number.isSafeInteger(index) || index < 0 || index >= saveSphereVaultFileChunkCount(size)) throw new VaultError('not-found', 'That file has no such chunk.');
  const row = db.prepare('SELECT nonce, ciphertext FROM vault_file_chunks WHERE file_id = ? AND idx = ?').get(fileId, index) as { nonce: Uint8Array; ciphertext: Uint8Array } | undefined;
  try {
    if (row === undefined) throw new VaultCryptoError('malformed');
    const plain = open(fileKey, row.nonce, row.ciphertext, chunkAad(fileId, size, index));
    if (plain.length !== chunkLength(size, index)) throw new VaultCryptoError('malformed');
    return plain;
  } catch {
    throw new VaultError('invalid', 'This file is damaged: part of it is missing or was changed.');
  }
}

/** Every chunk in order, decrypted one at a time. */
export function* readChunks(db: Db, fileKey: Uint8Array, fileId: string, size: number): Generator<Uint8Array> {
  for (let index = 0; index < saveSphereVaultFileChunkCount(size); index += 1) yield readChunk(db, fileKey, fileId, size, index);
}

export const sha256Of = (chunks: Iterable<Uint8Array>): string => {
  const hash = createHash('sha256');
  for (const chunk of chunks) hash.update(chunk);
  return hash.digest('hex');
};
