import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * 32-SS6 guest principals (Milestone 1054, PD-269, PD-282). A guest is never a row in `owner` or `sessions`, and none of these tables refers to either.
 *
 * `guests`: one row per person the owner invited, created unbound with the invited address. The first redemption binds the Google `sub` (`provider`, `sub`, `bound_at` are set together) and later sign-ins
 * match on `sub` only; `email` and `hd` are then display data. Among guests that are not revoked an address and a subject are each unique. `guests` is KEPT in backups.
 * `guest_invites`: one-time links, only the SHA-256 of the token stored, with the invited address and the share it was made for (`share_id` names a row of `savesphere.db`, so there is no foreign key).
 * `guest_sessions`: the `__Host-dude_guest` cookie sessions, hashes of the token and of the CSRF value only, with a rolling 30-day `expires_at`.
 * Invites and sessions are SCRUBBED from backups and cleared on restore (`backup/snapshot.ts`). New tables only, so the reader floor stays where earlier migrations left it.
 */
export const migration0015: Migration = {
  version: 15,
  name: 'guests',
  minReaderVersion: 1,
  sql: `
CREATE TABLE guests (
  guest_id TEXT PRIMARY KEY,
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  display_name TEXT NOT NULL DEFAULT '' CHECK (length(display_name) <= 80),
  provider TEXT CHECK (provider = 'google'),
  sub TEXT CHECK (length(sub) BETWEEN 1 AND 255),
  hd TEXT CHECK (length(hd) <= 254),
  created_at TEXT NOT NULL,
  bound_at TEXT,
  last_seen_at TEXT,
  revoked_at TEXT,
  CHECK ((sub IS NULL) = (provider IS NULL) AND (sub IS NULL) = (bound_at IS NULL))
) STRICT;
CREATE UNIQUE INDEX guests_live_email ON guests(email COLLATE NOCASE) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX guests_live_subject ON guests(provider, sub) WHERE revoked_at IS NULL AND sub IS NOT NULL;
CREATE TABLE guest_invites (
  invite_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  guest_id TEXT NOT NULL REFERENCES guests(guest_id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  share_id TEXT NOT NULL CHECK (length(share_id) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  revoked_at TEXT
) STRICT;
CREATE INDEX guest_invites_guest ON guest_invites(guest_id);
CREATE TABLE guest_sessions (
  session_hash TEXT PRIMARY KEY CHECK (length(session_hash) = 64),
  guest_id TEXT NOT NULL REFERENCES guests(guest_id) ON DELETE CASCADE,
  csrf_hash TEXT NOT NULL CHECK (length(csrf_hash) = 64),
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  user_agent TEXT,
  ip TEXT
) STRICT;
CREATE INDEX guest_sessions_guest ON guest_sessions(guest_id);
`,
};
