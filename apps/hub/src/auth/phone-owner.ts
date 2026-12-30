import { createHash, randomBytes } from 'node:crypto';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { PHONE_OWNER_CREDENTIAL_PREFIX, PHONE_OWNER_CREDENTIAL_TTL_MS, PHONE_OWNER_TOKEN_PREFIX, PHONE_OWNER_TOKEN_TTL_MS } from '@dude-devtools/contracts/hub';
import type { PhoneSignIn } from '@dude-devtools/contracts/hub';
import { STEP_UP_WINDOW_MS } from './sessions.js';

/**
 * The Android owner credential and its short-lived tokens (32-SS6, Milestone 1082, PD-283). Only SHA-256 hashes are stored; raw values are returned once. Every resolve re-checks the whole
 * chain (token unexpired; credential unrevoked and unexpired; device an active enrolled Android phone), so revoking, unenrolling or restoring is effective on the next request.
 * One live credential per phone. A token is stepped up only by a password entry (`steppedUpAt`), never by the stored credential.
 */
export { PHONE_OWNER_CREDENTIAL_PREFIX, PHONE_OWNER_TOKEN_PREFIX };
const BODY = /^[A-Za-z0-9_-]{43}$/;
const iso = (ms: number): string => new Date(ms).toISOString();
export const hashPhoneSecret = (raw: string): string => createHash('sha256').update(raw).digest('hex');
const mint = (prefix: string): string => `${prefix}${randomBytes(32).toString('base64url')}`;
const wellFormed = (raw: string, prefix: string): boolean => typeof raw === 'string' && raw.startsWith(prefix) && BODY.test(raw.slice(prefix.length));

/** Only an active, paired Android phone may hold or use the credential (PD-283). */
const ACTIVE_PHONE = `d.kind = 'desktop' AND d.platform = 'android' AND d.revoked_at IS NULL AND d.unenrolled_at IS NULL AND d.needs_re_pair = 0`;

export const isAndroidPhone = (db: Db, deviceId: string): boolean =>
  db.prepare(`SELECT 1 FROM devices d WHERE d.device_id = ? AND ${ACTIVE_PHONE}`).get(deviceId) !== undefined;

export interface IssuedPhoneToken { token: string; expiresAt: number }

function issueToken(db: Db, credentialId: string, credentialExpiresAt: number, now: number, steppedUp: boolean): IssuedPhoneToken {
  const token = mint(PHONE_OWNER_TOKEN_PREFIX);
  const expiresAt = Math.min(now + PHONE_OWNER_TOKEN_TTL_MS, credentialExpiresAt);
  db.prepare('DELETE FROM phone_owner_tokens WHERE expires_at <= ?').run(iso(now));
  db.prepare('INSERT INTO phone_owner_tokens(token_hash, credential_id, issued_at, expires_at, stepped_up_at) VALUES(?, ?, ?, ?, ?)').run(
    hashPhoneSecret(token), credentialId, iso(now), iso(expiresAt), steppedUp ? iso(now) : null,
  );
  return { token, expiresAt };
}

export interface MintedPhoneSignIn extends IssuedPhoneToken {
  credentialId: string;
  /** Null for a password-only sign-in (`persist: false`). */
  secret: string | null;
  credentialExpiresAt: number;
}

/** Mints for a phone whose password the caller already verified, ending any earlier credential of that phone. */
export function mintPhoneSignIn(db: Db, input: { deviceId: string; ownerId: string; persist: boolean; now: number }): MintedPhoneSignIn {
  const secret = input.persist ? mint(PHONE_OWNER_CREDENTIAL_PREFIX) : null;
  const credentialId = randomBytes(12).toString('base64url');
  const credentialExpiresAt = input.now + (input.persist ? PHONE_OWNER_CREDENTIAL_TTL_MS : PHONE_OWNER_TOKEN_TTL_MS);
  return transaction(db, () => {
    revokePhoneSignInsForDevice(db, input.deviceId, input.now);
    // Dead rows are kept for a while only so a list never needs them; 30 days past expiry they are gone.
    db.prepare('DELETE FROM phone_owner_credentials WHERE expires_at <= ?').run(iso(input.now - PHONE_OWNER_CREDENTIAL_TTL_MS));
    db.prepare('INSERT INTO phone_owner_credentials(credential_id, secret_hash, device_id, owner_id, created_at, expires_at, last_used_at, revoked_at) VALUES(?, ?, ?, ?, ?, ?, ?, NULL)').run(
      credentialId, secret === null ? null : hashPhoneSecret(secret), input.deviceId, input.ownerId, iso(input.now), iso(credentialExpiresAt), iso(input.now),
    );
    return { credentialId, secret, credentialExpiresAt, ...issueToken(db, credentialId, credentialExpiresAt, input.now, true) };
  });
}

export interface ExchangedPhoneToken extends IssuedPhoneToken { credentialId: string; ownerId: string; credentialExpiresAt: number }

/** Exchanges the stored secret for a token, only for the phone it was minted on. The token is not stepped up. */
export function exchangePhoneSecret(db: Db, input: { deviceId: string; secret: string; now: number }): ExchangedPhoneToken | null {
  if (!wellFormed(input.secret, PHONE_OWNER_CREDENTIAL_PREFIX)) return null;
  return transaction(db, () => {
    const row = db.prepare(
      `SELECT c.credential_id AS credential_id, c.owner_id AS owner_id, c.expires_at AS expires_at FROM phone_owner_credentials c JOIN devices d ON d.device_id = c.device_id
       WHERE c.secret_hash = ? AND c.device_id = ? AND c.revoked_at IS NULL AND c.expires_at > ? AND ${ACTIVE_PHONE}`,
    ).get(hashPhoneSecret(input.secret), input.deviceId, iso(input.now)) as { credential_id: string; owner_id: string; expires_at: string } | undefined;
    if (!row) return null;
    db.prepare('UPDATE phone_owner_credentials SET last_used_at = ? WHERE credential_id = ?').run(iso(input.now), row.credential_id);
    const credentialExpiresAt = Date.parse(row.expires_at);
    return { credentialId: row.credential_id, ownerId: row.owner_id, credentialExpiresAt, ...issueToken(db, row.credential_id, credentialExpiresAt, input.now, false) };
  });
}

export interface PhoneTokenContext { tokenHash: string; credentialId: string; deviceId: string; ownerId: string; issuedAt: string; expiresAt: string; steppedUpAt: string | null }

export function resolvePhoneToken(db: Db, raw: string, now: number): PhoneTokenContext | null {
  if (!wellFormed(raw, PHONE_OWNER_TOKEN_PREFIX)) return null;
  const row = db.prepare(
    `SELECT t.token_hash AS tokenHash, t.credential_id AS credentialId, c.device_id AS deviceId, c.owner_id AS ownerId, t.issued_at AS issuedAt, t.expires_at AS expiresAt, t.stepped_up_at AS steppedUpAt
     FROM phone_owner_tokens t JOIN phone_owner_credentials c ON c.credential_id = t.credential_id JOIN devices d ON d.device_id = c.device_id
     WHERE t.token_hash = ? AND t.expires_at > ? AND c.revoked_at IS NULL AND c.expires_at > ? AND ${ACTIVE_PHONE}`,
  ).get(hashPhoneSecret(raw), iso(now), iso(now)) as PhoneTokenContext | undefined;
  return row ?? null;
}

/** A password entry on this token. Returns when the step-up ends. */
export function stepUpPhoneToken(db: Db, tokenHash: string, now: number): number {
  db.prepare('UPDATE phone_owner_tokens SET stepped_up_at = ? WHERE token_hash = ?').run(iso(now), tokenHash);
  return now + STEP_UP_WINDOW_MS;
}

/** Ends a phone's sign-in (sign-out, a new sign-in, device revoke or unenroll). Returns the credential ids ended. */
export function revokePhoneSignInsForDevice(db: Db, deviceId: string, now: number): string[] {
  const rows = db.prepare('SELECT credential_id FROM phone_owner_credentials WHERE device_id = ? AND revoked_at IS NULL').all(deviceId) as unknown as Array<{ credential_id: string }>;
  if (rows.length > 0) db.prepare('UPDATE phone_owner_credentials SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL').run(iso(now), deviceId);
  return rows.map((r) => r.credential_id);
}

/** Ends every phone sign-in (a password change, a recovery, a reset or "sign out everywhere"). */
export function revokeAllPhoneSignIns(db: Db, now: number): number {
  return Number(db.prepare('UPDATE phone_owner_credentials SET revoked_at = ? WHERE revoked_at IS NULL').run(iso(now)).changes);
}

export function revokePhoneSignIn(db: Db, credentialId: string, now: number): { deviceId: string } | null {
  const row = db.prepare('SELECT device_id FROM phone_owner_credentials WHERE credential_id = ? AND revoked_at IS NULL').get(credentialId) as { device_id: string } | undefined;
  if (!row) return null;
  db.prepare('UPDATE phone_owner_credentials SET revoked_at = ? WHERE credential_id = ?').run(iso(now), credentialId);
  return { deviceId: row.device_id };
}

/** The live, stored sign-ins for the Devices page (password-only ones end by themselves in 15 minutes and are not listed). No hash leaves. */
export function listPhoneSignIns(db: Db, now: number): PhoneSignIn[] {
  return db.prepare(
    `SELECT c.credential_id AS credentialId, c.device_id AS deviceId, d.display_name AS deviceName, c.created_at AS createdAt, c.expires_at AS expiresAt, c.last_used_at AS lastUsedAt
     FROM phone_owner_credentials c JOIN devices d ON d.device_id = c.device_id
     WHERE c.revoked_at IS NULL AND c.secret_hash IS NOT NULL AND c.expires_at > ? AND ${ACTIVE_PHONE} ORDER BY c.created_at DESC, c.credential_id`,
  ).all(iso(now)) as unknown as PhoneSignIn[];
}
