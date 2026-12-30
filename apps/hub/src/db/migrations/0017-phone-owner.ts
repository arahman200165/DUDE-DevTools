import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * 32-SS6 Android owner sign-in (Milestone 1082, PD-283). `phone_owner_credentials` is the device-bound credential a password mints on an enrolled phone: only the SHA-256 of its secret is
 * stored (NULL for a password-only sign-in that keeps nothing), and it expires absolutely. `phone_owner_tokens` are the 15-minute tokens it is exchanged for (hash only); `stepped_up_at`
 * is set only by a password entry. Both are scrubbed from every backup. No existing data changes, so the reader floor stays where earlier migrations left it.
 */
export const migration0017: Migration = {
  version: 17,
  name: 'phone-owner',
  minReaderVersion: 1,
  sql: `
CREATE TABLE phone_owner_credentials (
  credential_id TEXT PRIMARY KEY,
  secret_hash TEXT UNIQUE CHECK (secret_hash IS NULL OR length(secret_hash) = 64),
  device_id TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owner(owner_id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
) STRICT;
CREATE INDEX phone_owner_credentials_device ON phone_owner_credentials(device_id);
CREATE TABLE phone_owner_tokens (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  credential_id TEXT NOT NULL REFERENCES phone_owner_credentials(credential_id) ON DELETE CASCADE,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  stepped_up_at TEXT
) STRICT;
CREATE INDEX phone_owner_tokens_credential ON phone_owner_tokens(credential_id);
`,
};
