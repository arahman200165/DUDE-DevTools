import { randomBytes, timingSafeEqual } from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * The vault's cryptography (32-SS2, Milestone 882, PD-175). Pure functions over `Uint8Array`s; no database, no clock, no logging.
 *
 * - One random 256-bit DATA KEY encrypts everything. A record is XChaCha20-Poly1305 (24-byte random nonce, 16-byte tag) with associated data that binds the
 *   record to its place: `dude.vault.v1`, the field kind (`title`, `body`, a wrap or the key check), the item id and the revision. A record copied to another item,
 *   revision or field fails to open, and so does a flipped bit anywhere.
 * - The data key is wrapped twice: under the MACHINE key (the primary wrap, sealed by the Hub secret store) and under a key derived from the one-time printable
 *   RECOVERY KEY. The recovery key is 22 random bytes (176 bits) plus a 3-byte checksum, printed as 40 Crockford base32 characters in groups of four. 176 random
 *   bits do not need a slow password KDF, so HKDF-SHA-256 with a per-vault random salt derives the wrapping key; the checksum only catches typos before any
 *   decryption is tried (it is not a secret and adds no strength).
 * - Failures carry no value: `VaultCryptoError` never includes a key, a plaintext or a ciphertext. Comparisons of secrets use `timingSafeEqual`.
 */
export const VAULT_FORMAT_VERSION = 1;
export const DATA_KEY_BYTES = 32;
export const NONCE_BYTES = 24;
export const TAG_BYTES = 16;
/** A wrapped 32-byte key: nonce, key, tag. */
export const WRAP_BYTES = NONCE_BYTES + DATA_KEY_BYTES + TAG_BYTES;
export const SALT_BYTES = 16;
const RECOVERY_SECRET_BYTES = 22;
const RECOVERY_CHECK_BYTES = 3;
const RECOVERY_TOTAL_BYTES = RECOVERY_SECRET_BYTES + RECOVERY_CHECK_BYTES;
const RECOVERY_INFO = new TextEncoder().encode('dude.savesphere.vault.recovery.v1');
const RECOVERY_CHECK_DOMAIN = new TextEncoder().encode('dude.savesphere.vault.recovery.check.v1');
/** What the key check seals: a fixed string, so a wrong key and a corrupt record are told apart. */
const KEY_CHECK_PLAINTEXT = new TextEncoder().encode('dude vault key check v1');

export class VaultCryptoError extends Error {
  constructor(readonly reason: 'authentication-failed' | 'malformed') {
    super(reason === 'authentication-failed' ? 'The vault record could not be decrypted (wrong key, wrong place or tampered).' : 'The vault record is malformed.');
    this.name = 'VaultCryptoError';
  }
}

export type AadKind = 'title' | 'body' | 'wrap-primary' | 'wrap-recovery' | 'key-check' | 'file-key' | 'file-meta' | 'file-chunk';

/** The associated data of a record. `id` and `revision` are empty and 0 for the wraps and the key check. */
export function aadFor(kind: AadKind, id = '', revision = 0): Uint8Array {
  return new TextEncoder().encode(`dude.vault.v1\u0000${kind}\u0000${id}\u0000${String(revision)}`);
}

export const generateDataKey = (): Uint8Array => new Uint8Array(randomBytes(DATA_KEY_BYTES));
export const generateMachineKey = generateDataKey;
export const generateSalt = (): Uint8Array => new Uint8Array(randomBytes(SALT_BYTES));

export interface Sealed { nonce: Uint8Array; ciphertext: Uint8Array }

export function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Sealed {
  const nonce = new Uint8Array(randomBytes(NONCE_BYTES));
  return { nonce, ciphertext: xchacha20poly1305(key, nonce, aad).encrypt(plaintext) };
}

export function open(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Uint8Array {
  if (nonce.length !== NONCE_BYTES || ciphertext.length < TAG_BYTES) throw new VaultCryptoError('malformed');
  try {
    return xchacha20poly1305(key, nonce, aad).decrypt(ciphertext);
  } catch {
    throw new VaultCryptoError('authentication-failed');
  }
}

/** `nonce || ciphertext` as one blob (the wraps and the key check). */
export function sealBlob(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array {
  const sealed = seal(key, plaintext, aad);
  const blob = new Uint8Array(sealed.nonce.length + sealed.ciphertext.length);
  blob.set(sealed.nonce, 0);
  blob.set(sealed.ciphertext, sealed.nonce.length);
  return blob;
}

export function openBlob(key: Uint8Array, blob: Uint8Array, aad: Uint8Array): Uint8Array {
  if (blob.length < NONCE_BYTES + TAG_BYTES) throw new VaultCryptoError('malformed');
  return open(key, blob.subarray(0, NONCE_BYTES), blob.subarray(NONCE_BYTES), aad);
}

export const wrapKey = (wrappingKey: Uint8Array, dataKey: Uint8Array, kind: 'wrap-primary' | 'wrap-recovery'): Uint8Array => sealBlob(wrappingKey, dataKey, aadFor(kind));

export function unwrapKey(wrappingKey: Uint8Array, wrap: Uint8Array, kind: 'wrap-primary' | 'wrap-recovery'): Uint8Array {
  const key = openBlob(wrappingKey, wrap, aadFor(kind));
  if (key.length !== DATA_KEY_BYTES) {
    key.fill(0);
    throw new VaultCryptoError('malformed');
  }
  return key;
}

export const makeKeyCheck = (dataKey: Uint8Array): Uint8Array => sealBlob(dataKey, KEY_CHECK_PLAINTEXT, aadFor('key-check'));

/** True when `dataKey` opens the stored key check (a constant-time compare of the opened constant). */
export function verifyKeyCheck(dataKey: Uint8Array, keyCheck: Uint8Array): boolean {
  try {
    return constantTimeEqual(openBlob(dataKey, keyCheck, aadFor('key-check')), KEY_CHECK_PLAINTEXT);
  } catch {
    return false;
  }
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export const zero = (...buffers: Array<Uint8Array | null | undefined>): void => {
  for (const buffer of buffers) buffer?.fill(0);
};

// ---- recovery key ----------------------------------------------------------------------------------------------------------------------------------------

/** Crockford base32: no I, L, O or U, so a printed key is read back without ambiguity. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]!;
  return out;
}

function decodeBase32(text: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

const checksumOf = (secret: Uint8Array): Uint8Array => sha256(new Uint8Array([...RECOVERY_CHECK_DOMAIN, ...secret])).subarray(0, RECOVERY_CHECK_BYTES);

export interface RecoveryKey {
  /** The printable key, shown to the owner once: ten groups of four characters. */
  display: string;
  /** The 22 secret bytes the wrapping key derives from; the caller zeroes it. */
  secret: Uint8Array;
}

export function generateRecoveryKey(): RecoveryKey {
  const secret = new Uint8Array(randomBytes(RECOVERY_SECRET_BYTES));
  const all = new Uint8Array(RECOVERY_TOTAL_BYTES);
  all.set(secret, 0);
  all.set(checksumOf(secret), RECOVERY_SECRET_BYTES);
  const text = encodeBase32(all);
  all.fill(0);
  return { display: (text.match(/.{4}/gu) ?? []).join('-'), secret };
}

/**
 * Reads what the owner typed or pasted: case, dashes and spaces are ignored, and the usual look-alikes (O for 0, I and L for 1) are folded. Returns the secret
 * bytes (the caller zeroes them), or null when the text has the wrong length, a foreign character or a checksum that does not match (a typo).
 */
export function parseRecoveryKey(text: string): Uint8Array | null {
  if (typeof text !== 'string' || text.length > 128) return null;
  const folded = text.toUpperCase().replace(/[\s-]/gu, '').replace(/O/gu, '0').replace(/[IL]/gu, '1');
  if (folded.length !== (RECOVERY_TOTAL_BYTES * 8) / 5) return null;
  const decoded = decodeBase32(folded);
  if (decoded === null || decoded.length < RECOVERY_TOTAL_BYTES) return null;
  const secret = decoded.slice(0, RECOVERY_SECRET_BYTES);
  const check = decoded.slice(RECOVERY_SECRET_BYTES, RECOVERY_TOTAL_BYTES);
  const ok = constantTimeEqual(check, checksumOf(secret));
  zero(decoded);
  if (!ok) {
    zero(secret);
    return null;
  }
  return secret;
}

/** The recovery wrap's key: HKDF-SHA-256 over the recovery secret with the vault's own random salt. */
export const deriveRecoveryWrapKey = (secret: Uint8Array, salt: Uint8Array): Uint8Array => hkdf(sha256, secret, salt, RECOVERY_INFO, DATA_KEY_BYTES);
