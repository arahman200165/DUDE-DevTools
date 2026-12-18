import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v36 (32-SS5, Milestone 1035, PD-258, PD-254): the Copilot's threads. Nothing here rewrites an existing row's meaning.
 *
 * `copilot_threads`: one row per conversation. PD-258 calls a thread a `thread` derived artifact, but a `derived_artifacts` row belongs to ONE item (`item_id NOT NULL REFERENCES items`, identity per item) and a thread
 * spans whatever the question retrieved, so a thread has its own small table beside the artifact kinds (the `thread` kind stays reserved and unused). The row holds the title (derived from the first question, no model call),
 * the provider and model of the latest turn, the turn count and the messages as JSON: each turn's question, the model's answer text and its claims with the verified citations as item and block IDS (never a copy of a passage).
 *
 * Hub-only and never synced: not in the change feed, a replica, an export or a support copy. It is classified SCRUBBED (`SAVESPHERE_SCRUBBED_TABLES`), so a backup, a `VACUUM INTO` copy and a restore carry no thread: the
 * answers are derived content of the owner's notes. At most 200 threads and 50 turns each are enforced by the store, not by the schema.
 * Never edit once shipped.
 */
export const saveSphereMigration0036: Migration = {
  version: 36,
  name: 'copilot-threads',
  minReaderVersion: 36,
  sql: `
CREATE TABLE copilot_threads (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  provider_id TEXT NOT NULL CHECK (length(provider_id) <= 64),
  model TEXT NOT NULL CHECK (length(model) <= 128),
  turns INTEGER NOT NULL DEFAULT 0 CHECK (turns BETWEEN 0 AND 50),
  messages TEXT NOT NULL CHECK (json_valid(messages) AND length(messages) <= 4194304),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_copilot_threads_updated ON copilot_threads(updated_at DESC, id);
`,
};
