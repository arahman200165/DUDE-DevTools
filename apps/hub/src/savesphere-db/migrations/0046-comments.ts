import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v46 (32-SS6, Milestone 1073, PD-276): comments. New tables only. Timestamps are ISO-8601 UTC TEXT.
 *
 * `comment_threads` is one thread on an item: what it is anchored to (`anchor` is the closed JSON of `parseCommentAnchor`; `attachment_id` repeats a PDF anchor's attachment so trashing it can find its threads),
 * the quoted text, whether the target is gone (`orphaned`) and who resolved it. `comments` is its comments, the first included. An author name is what the Hub held when the comment was written; the author ID is
 * the owner's or the guest's and is never told to anyone. Threads cascade with their item (a purge) and comments with their thread. Nothing here is part of a Yjs document.
 * All are kept content. Never edit once shipped.
 */
export const saveSphereMigration0046: Migration = {
  version: 46,
  name: 'comments',
  minReaderVersion: 46,
  sql: `
CREATE TABLE comment_threads (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  anchor_kind TEXT NOT NULL CHECK (anchor_kind IN ('item', 'text', 'pdf', 'ink', 'canvas')),
  anchor TEXT NOT NULL CHECK (length(anchor) <= 16384),
  attachment_id TEXT,
  quote TEXT NOT NULL,
  orphaned INTEGER NOT NULL DEFAULT 0 CHECK (orphaned IN (0, 1)),
  resolved_at TEXT,
  resolved_by_kind TEXT CHECK (resolved_by_kind IN ('owner', 'guest')),
  resolved_by_name TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_comment_threads_item ON comment_threads(item_id, created_at);
CREATE INDEX idx_comment_threads_attachment ON comment_threads(attachment_id) WHERE attachment_id IS NOT NULL;
CREATE TABLE comments (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('owner', 'guest')),
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  edited_at TEXT
) STRICT;
CREATE INDEX idx_comments_thread ON comments(thread_id, id);
`,
};
