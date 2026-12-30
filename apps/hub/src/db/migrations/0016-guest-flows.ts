import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * 32-SS6 guest sign-in flows (Milestone 1055, PD-269 as amended by spike 1052). `oidc_flows` learns the `invite` and `guest` purposes. SQLite cannot change a CHECK, so the table is rebuilt; its rows are
 * transient (minutes) and are carried across. A `link` flow is still bound to the owner and the starting session; `signin`, `invite` and `guest` flows to nobody; only an `invite` flow names an invite
 * (`invite_id`, never the token or its hash), and removing the invite removes the flow. An `invite` or `guest` flow is bound to the browser that started it (`browser_hash`, the SHA-256 of a short-lived
 * cookie's value). Still scrubbed from every backup. No existing data changes, so the reader floor stays where earlier migrations left it.
 */
export const migration0016: Migration = {
  version: 16,
  name: 'guest-flows',
  minReaderVersion: 1,
  sql: `
CREATE TABLE oidc_flows_new (
  state_hash TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('signin', 'link', 'invite', 'guest')),
  owner_id TEXT REFERENCES owner(owner_id) ON DELETE CASCADE,
  session_hash TEXT,
  return_to TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  verified_sub TEXT CHECK (verified_sub IS NULL OR length(verified_sub) BETWEEN 1 AND 255),
  verified_email TEXT,
  verified_issuer TEXT,
  link_token_hash TEXT,
  link_expires_at TEXT,
  link_completed_at TEXT,
  invite_id TEXT REFERENCES guest_invites(invite_id) ON DELETE CASCADE,
  browser_hash TEXT CHECK (browser_hash IS NULL OR length(browser_hash) = 64),
  CHECK ((purpose = 'link' AND owner_id IS NOT NULL AND session_hash IS NOT NULL) OR (purpose <> 'link' AND owner_id IS NULL AND session_hash IS NULL)),
  CHECK ((purpose = 'invite') = (invite_id IS NOT NULL)),
  CHECK ((purpose IN ('invite', 'guest')) = (browser_hash IS NOT NULL))
) STRICT;
INSERT INTO oidc_flows_new(state_hash, nonce_hash, code_verifier, purpose, owner_id, session_hash, return_to, created_at, expires_at, consumed_at, verified_sub, verified_email, verified_issuer, link_token_hash, link_expires_at, link_completed_at)
  SELECT state_hash, nonce_hash, code_verifier, purpose, owner_id, session_hash, return_to, created_at, expires_at, consumed_at, verified_sub, verified_email, verified_issuer, link_token_hash, link_expires_at, link_completed_at FROM oidc_flows;
DROP TABLE oidc_flows;
ALTER TABLE oidc_flows_new RENAME TO oidc_flows;
CREATE INDEX oidc_flows_expires ON oidc_flows (expires_at);
CREATE UNIQUE INDEX oidc_flows_link_token ON oidc_flows (link_token_hash) WHERE link_token_hash IS NOT NULL;
`,
};
