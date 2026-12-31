import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v51 (32-SS6, Milestone 1088): encrypted files of vault items. CIPHERTEXT ONLY, apart from the blob store, so blob dedupe, garbage
 * collection, replicas and guests never see them. Each file has its own random key, sealed by the vault data key (a rotate only re-wraps it); the name, media type and
 * size are sealed under the file key, and every chunk is bound to its file, its index and whether it is the last one. `item_id` is NULL only while a move into the
 * vault has encrypted a file but not yet committed. Both tables are kept in backups. Never edit once shipped.
 */
export const saveSphereMigration0051: Migration = {
  version: 51,
  name: 'vault-files',
  minReaderVersion: 51,
  sql: `
CREATE TABLE vault_files (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  item_id TEXT REFERENCES vault_items(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('uploading', 'ready')),
  key_nonce BLOB NOT NULL CHECK (length(key_nonce) = 24),
  key_ciphertext BLOB NOT NULL CHECK (length(key_ciphertext) = 48),
  meta_nonce BLOB NOT NULL CHECK (length(meta_nonce) = 24),
  meta_ciphertext BLOB NOT NULL CHECK (length(meta_ciphertext) >= 16),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_vault_files_item ON vault_files(item_id, created_at, id);
CREATE TABLE vault_file_chunks (
  file_id TEXT NOT NULL REFERENCES vault_files(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL CHECK (idx >= 0),
  nonce BLOB NOT NULL CHECK (length(nonce) = 24),
  ciphertext BLOB NOT NULL CHECK (length(ciphertext) >= 16),
  PRIMARY KEY (file_id, idx)
) STRICT;
`,
};
