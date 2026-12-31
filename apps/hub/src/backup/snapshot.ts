import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { getMeta, transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { SAVESPHERE_FTS_TABLES, SAVESPHERE_FTS_TABLE_NAMES, clearSearchIndex } from '../savesphere-db/search-index.js';

/**
 * Tables holding transient credentials and sessions, plus per-instance notifications (PD-109); emptied in the snapshot copy (PD-070) and
 * on restore. `oidc_flows` (32-SS1, Milestone 841) holds in-flight sign-in attempts and PKCE verifiers. `linked_identities` is scrubbed too
 * (PD-145): a restored Hub is a new instance whose OAuth redirect origin and client may differ, so a restored Hub never trusts the
 * old links; the owner signs in with the password or a recovery code and links Google again. `throttle` and `ip_blocks` are kept. `devices.notifications_access` stays: it is a per-device grant, and every desktop
 * must re-pair after a restore anyway. `standby_grants` (Milestone 849, PD-151) is scrubbed: a warm-standby grant opens the backup
 * repository to a device, so a restored Hub (a new instance whose devices all re-pair) never carries one; the owner grants again. `vault_tokens` (Milestone 883, PD-177)
 * holds the hashes of the Android vault bearers: a token must never survive a restore (it would open the vault routes of a Hub whose devices all re-pair), so the
 * table is emptied in the snapshot copy and on restore. `guest_invites` and `guest_sessions` (32-SS6, Milestone 1054, migration 0015, PD-282) hold the hashes of one-time invite tokens and guest session
 * cookies: scrubbed, so a restored Hub never honours an invite or a session from before the restore. `guests` (who was invited and which Google subject is bound) is kept.
 */
export const SCRUBBED_TABLES = ['sessions', 'device_tokens', 'challenges', 'pairing_codes', 'setup_state', 'notifications', 'oidc_flows', 'linked_identities', 'standby_grants', 'vault_tokens', 'guest_invites', 'guest_sessions', 'phone_owner_credentials', 'phone_owner_tokens'] as const;

/**
 * Every other `dude-devtools.db` table: kept in a backup as is (`meta` and `audit_events` are kept too; `meta` is scrubbed per key below).
 * Together with `SCRUBBED_TABLES` this must name EVERY table of the Hub database; `backup/classification.spec.ts` fails on a new table
 * nobody classified, so each new migration decides its backup behaviour explicitly.
 */
export const HUB_KEPT_TABLES = [
  'meta', 'schema_migrations', 'environment', 'owner', 'owner_credentials', 'recovery_codes', 'devices', 'device_keys', 'throttle', 'audit_events',
  'tls_pins', 'tls_pin_acks', 'records', 'change_feed', 'applied_ops', 'device_sync_state', 'tls_proxy_pins', 'tls_proxy_pin_acks', 'web_access', 'ip_blocks',
  'collab_docs', 'collab_updates', 'collab_snapshots', 'collab_bases', 'guests',
] as const;

/**
 * `savesphere.db` tables emptied in its snapshot copy (32-SS1, Milestone 832). `audit_outbox` is transient: it only carries events
 * to `dude-devtools.db`'s audit log and a restored store must not replay them. The backup engine integrates `savesphere.db` at
 * Milestone 847; until then these lists are only exported and enforced by `backup/classification.spec.ts`. `jobs` (Milestone 834,
 * the durable queue) is operational state with leases and attempt counts that mean nothing on another machine: a restored Hub
 * starts with an empty queue and re-derives pending work from content state. `ingest_tokens` (Milestone 843, PD-149) holds capture
 * credentials (hashes, never secrets): scrubbed, so a restored Hub never carries one from before the restore and the owner mints new ones.
 * `uploads` and `upload_chunks` (Milestone 845, PD-148) are resumable-upload sessions: transient, because the chunk files they describe live under
 * `storage/uploads` and are never backed up (the expiry job releases an `upload` blob reference whose session is gone, which is the restore case).
 * `replicas` (Milestone 864, PD-171) is per-device state of this Hub: a restored Hub is a new instance whose desktops all re-pair, so no replica
 * registration, confirmed first-sync preview or served cursor carries over (like `device_sync_state` on `dude-devtools.db`); the owner enables and confirms again.
 * `vault_primary_wrap` (Milestone 882, PD-175) is the vault data key sealed under THIS machine's key (DPAPI LocalMachine or a 0600 file): machine-bound, so it is
 * emptied in the copy (and on restore) and a restored Hub opens the vault with the recovery key, which rewraps the data key under its own machine. The wrap is a
 * whole table, not a column of the header, because this scrub empties whole tables.
 * `computed_columns`, `computed_values` and `computed_dirty` (32-SS5, Milestone 1011, migration 0029, PD-245) are DERIVED, like the FTS indexes: the Hub's materialized formula and rollup columns and the
 * maintenance queue that keeps them current. They are never canonical, never synced and never in the change feed, so a backup carries none of them and a restored Hub finds every needed column missing
 * (`reconcile` at start) and backfills it again; a view evaluates by candidate scan until then.
 */
/**
 * `public_visits` (32-SS6, Milestone 1061, migration 0042, PD-282) are the live visit cookies of public links, hashed: scrubbed like the guest sessions. The links themselves and their per-day counts are kept.
 */
/**
 * `ai_disclosures` and `ai_ledger` (32-SS5, Milestone 1025, migration 0034, PD-252, PD-263) are the Hub-only AI usage records (counts, closed names and micro-USD estimates; no content, prompt or key): classified local-only like the
 * derived artifacts, so a backup and a support copy carry none of them. A restored Hub starts a new month-to-date (its spend cap is the owner's setting, kept in the `settings` row `ai`; the provider keys are only in the machine-bound secret store).
 */
export const SAVESPHERE_SCRUBBED_TABLES = ['audit_outbox', 'jobs', 'ingest_tokens', 'uploads', 'upload_chunks', 'replicas', 'vault_primary_wrap', 'export_jobs', 'import_jobs', 'import_staged_items', 'import_graph_runs', 'import_graph_items', 'import_graph_requests', 'recognition_backfill', 'computed_columns', 'computed_values', 'computed_dirty', 'ai_disclosures', 'ai_ledger', 'ai_proposals', 'copilot_threads', 'summaries', 'public_visits', 'replica_marks'] as const;

/**
 * PD-264 (Milestone 1034): the same scrub removes the AI's DERIVED CONTENT from every `VACUUM INTO` copy, and the Hub has one copy mechanism (the backup snapshot is also the support copy). `ai_proposals` (the decision state of a stored
 * proposal) is scrubbed with its `proposal` artifact, and `SAVESPHERE_SCRUBBED_ARTIFACT_KINDS` (`summary`, `proposal`, `thread`, `embedding`) name the `derived_artifacts` rows removed with their blob references (`scrubAiDerivedData`);
 * the passages of a summary in `doc_blocks` go with them. `transcript` artifacts and their passages are NOT scrubbed: like `recognition_pages` they are what the owner's own recordings contain (kept content that costs a long
 * run to recreate and travels with the audio it describes). `ai_organize_prior` (the owner's accept and reject counters per tag name and destination, never content) is owner learning history, KEPT and restored with the owner's
 * settings; no other category exists for it, and no provider ever reads it. A restore applies the same scrub again (an older backup, defence in depth): a proposal regenerates when the owner asks, a summary when it is requested, and
 * embeddings by the backfill.
 */
export const SAVESPHERE_SCRUBBED_ARTIFACT_KINDS = ['summary', 'proposal', 'thread', 'embedding'] as const;

const SCRUBBED_ARTIFACT_KIND_LIST = SAVESPHERE_SCRUBBED_ARTIFACT_KINDS.map((kind) => `'${kind}'`).join(', ');

/**
 * Removes the AI's derived content from a `savesphere.db` COPY (the snapshot, inside its scrub transaction): the artifacts of `SAVESPHERE_SCRUBBED_ARTIFACT_KINDS` with their blob references (the unreferenced bytes are then
 * dropped by the copy's own orphan sweep, so a v2 backup never carries them) and the summary passages. It never touches a live database (`restore` uses `dropAiDerivedArtifacts`, which also marks the blob for the collector).
 */
export function scrubAiDerivedData(copy: { exec(sql: string): unknown }): void {
  copy.exec(`DELETE FROM blob_refs WHERE owner_kind = 'derived-artifact' AND owner_id IN (SELECT id FROM derived_artifacts WHERE kind IN (${SCRUBBED_ARTIFACT_KIND_LIST}))`);
  copy.exec(`DELETE FROM derived_artifacts WHERE kind IN (${SCRUBBED_ARTIFACT_KIND_LIST})`);
  copy.exec("DELETE FROM doc_blocks WHERE kind = 'summary'");
}

/**
 * `savesphere.db` tables kept as is. Each content table added by a later milestone is classified here or above, never silently.
 * `blobs` and `blob_refs` (Milestone 833) are kept content metadata; the backup v2 engine (Milestone 847) carries the bytes of every
 * REFERENCED blob and drops unreferenced `blobs` rows from the copy (they are garbage the collector would remove, and a restored row
 * must always have its bytes). The notes core (`items`, `collections`, `collection_members`, `tags`, `item_tags`, `links`, Milestone 864) is
 * the owner's content, and the metadata sync tables that make it replicable (`change_feed`, `applied_ops`, `tombstones`) are kept with it, so a
 * restored Hub keeps its order, its operation idempotency and its deletions. The document store (`doc_state`, `doc_updates`, `doc_snapshots`,
 * `doc_blocks`, Milestone 866) is the owner's note bodies and their history: kept, `doc_blocks` included, so a restored Hub serves passages
 * without a rebuild (the materializer would recompute them from `doc_state` anyway). The FTS tables (`doc_blocks_fts` and `items_fts`, Milestone 869) are
 * derived and are classified separately below: `SAVESPHERE_FTS_TABLES`. `item_revisions` (metadata versions) and `settings` (owner settings such as the
 * history tiers, Milestone 873, migration 0011) are kept: the history and the owner's choices survive a restore. The vault (`vault_header`, `vault_items`,
 * `vault_revisions`, Milestone 882, migration 0012, and `vault_files`, `vault_file_chunks`, Milestone 1088, migration 0051) is kept as CIPHERTEXT: titles, bodies and revisions are sealed under the data key, the header carries only the
 * recovery wrap, and the machine-bound primary wrap is scrubbed above. None of them is in the change feed or the full-text index. The capture tables (Milestone 893,
 * migration 0016, 32-SS3) are kept: `capture_receipts` is the idempotency memory of the capture routes (a restored Hub answers a retried capture from its receipt rather than
 * creating the item twice, like `applied_ops`), `capture_events` the "seen again" history of an item, `bookmarks` the URL fields of a bookmark item and `derived_artifacts` the
 * record of what a processor derived from a source (the bytes are blobs, carried by their `blob_refs` like any other referenced blob). The new `items` columns (`inbox_at`,
 * `inbox_reason`, `snoozed_until`, `source_meta`, migration 0015) are owner content and travel with the table; nothing in them is scrubbed. The mail thread map (`mail_threads` and `mail_messages`, Milestone 905,
 * migration 0019, PD-192) is kept: it names the note each mail thread lives in and the Message-IDs already captured, so a restored Hub neither starts a second note for the next reply nor adds a
 * redelivered message again. The mail connection records (`mail_connections` and `mail_gmail_threads`, Milestone 907, migration 0020, PD-192) are kept too: they hold no secret (the refresh token is only in the machine-bound secret store, which a backup never carries), so a restored Hub keeps the link, the watched label and the sync position and says `reauthorize-needed` until the owner links the Google account again. `mail_graph_connections` (Milestone 908, migration 0021) is kept for the same reason (its refresh token is only in the secret store under `savesphere.mail.microsoft`). `mail_imap_connections` (Milestone 909, migration 0022) is kept the same way: the app password is only in the secret store under `savesphere.mail.imap`, so a restored Hub keeps the host, the user name (not a secret), the folder and the UID position and says `auth-failed` until the owner enters the password again. `capture_versions` (Milestone 910, migration 0023) is kept like `capture_receipts`: the SHA-256 version key of a watched file and the item it feeds, so a restored Hub adds the next save of that file to the same item rather than starting a new one. The import framework (Milestone 912, migration 0024, PD-197) keeps `import_runs` (the run history, the report and the original archive's blob reference, so the archive travels with the backup) and `import_sources` (the idempotency memory: the item each source id became and the hash that was imported, so a restored Hub re-runs an import without duplicating) and scrubs `import_staged_items` (the transient parse output: a restored Hub starts no commit from it, and a run that lost its staging fails `staging-lost`). The Microsoft Graph sources (Milestone 918, migration 0025) scrub `import_graph_runs`, `import_graph_items` (page and message content in flight) and `import_graph_requests` (the throttle ledger), and keep `import_graph_versions` (the last-modified time a page had when its import was committed, like `import_sources`); a Graph run that lost its row fails `staging-lost`. Document kinds (Milestone 967, migrations 0026 and 0027, PD-218, PD-229): `doc_state`, `doc_updates` and `doc_snapshots` are now keyed by `doc_id` and carry every document kind (note bodies, canvases and PDF annotation layers are all owner content, kept); `pdf_annotation_layers` is kept (it names which annotation document belongs to which attachment and exact PDF bytes, so a restored Hub keeps every layer); `recognition_pages` and `recognition_item_flags` are kept (what was recognized, by which engine and with what confidence, and the owner's "never send to cloud" choices); and `recognition_backfill` is scrubbed like the `jobs` queue (a job cursor: a restored Hub starts the walk again and the walk skips what already has a result). Structure (32-SS5, Milestone 1006, migration 0028, PD-243 to PD-246, PD-263): `item_types` (the nine seeded built-in rows and the owner's types), `property_defs`, `item_properties` (the stored property values with their `merge3` base; a computed formula or rollup value is never stored), `views` and `saved_searches` are owner content and are kept: a restored Hub keeps every type, property, value, view and saved search. A vault item has none of them (`items` cannot hold a vault type), so the vault exclusion is unchanged and nothing here is scrubbed. Sharing (32-SS6, Milestone 1054, migration 0039, PD-282): `shares`, `share_included_items`, `share_members` and `share_presets` are the owner's choices about who may reach what; they hold no token and are kept. `doc_link_text` (Milestone 1058, migration 0040) is the owner-only text of the blocks that link by ID, with the linked titles: derived from kept content like `doc_blocks`, and kept. `item_former_titles` (Milestone 1058, migration 0041) is the titles items used to have: owner content, kept, so a restored Hub still hides an old title from a guest. `guest_doc_clients` and `guest_typed_links` (Milestone 1068, migration 0044) are which Yjs client IDs and typed link titles a guest introduced: kept, so a restored Hub never resolves a guest's typed link. `guest_attachments` and `guest_activity` (Milestone 1069, migration 0045) are which files a guest uploaded and what guests changed: kept, so a restored Hub still counts a guest's stored bytes and shows who did what. `comment_threads` and `comments` (Milestone 1073, migration 0046) are the threads and what the owner and guests wrote: kept content. `guest_ranges`, `guest_prints` (hashes only) and `guest_share_policies` (Milestone 1076, migration 0047) are which content guests wrote and under which AI policy: kept, because without them a restored Hub would treat every guest word as the owner's. `guest_doc_usage` (Milestone 1077, migration 0048) is how much each guest has written to documents per day: kept, so a restore gives no quota back. `replica_marks` (Milestone 1080, migration 0049) is derived from shares, guest records and proposals and only serves replicas, which pair again after a restore: scrubbed.
 */
export const SAVESPHERE_KEPT_TABLES = [
  'meta', 'schema_migrations', 'blobs', 'blob_refs', 'items', 'collections', 'collection_members', 'tags', 'item_tags', 'links', 'change_feed', 'applied_ops', 'tombstones',
  'doc_state', 'doc_updates', 'doc_snapshots', 'doc_blocks', 'attachments', 'item_revisions', 'settings',
  'vault_header', 'vault_items', 'vault_revisions', 'vault_files', 'vault_file_chunks',
  'capture_receipts', 'capture_events', 'bookmarks', 'derived_artifacts',
  'mail_threads', 'mail_messages', 'mail_connections', 'mail_gmail_threads', 'mail_graph_connections', 'mail_imap_connections',
  'capture_versions',
  'import_runs', 'import_sources', 'import_graph_versions',
  'pdf_annotation_layers', 'recognition_pages', 'recognition_item_flags',
  'item_types', 'property_defs', 'item_properties', 'views', 'saved_searches', 'structure_revisions', 'task_completions', 'reminders', 'card_state', 'card_reviews', 'ai_organize_prior',
  'shares', 'share_included_items', 'share_members', 'share_presets', 'public_links', 'public_link_days', 'public_link_included_items',
  'doc_link_text',
  'item_former_titles',
  'guest_doc_clients', 'guest_typed_links', 'guest_attachments', 'guest_activity', 'comment_threads', 'comments',
  'guest_ranges', 'guest_prints', 'guest_share_policies', 'guest_doc_usage',
  'feed_compaction',
] as const;

/**
 * The `savesphere.db` full-text indexes (32-SS2, Milestone 869, migration 0010), classified as SCRUBBED but not through `SAVESPHERE_SCRUBBED_TABLES`: they
 * are external-content FTS5 tables, whose shadow tables (`_data`, `_idx`, `_docsize`, `_config`, `SAVESPHERE_FTS_TABLE_NAMES`) cannot be emptied with
 * `DELETE FROM` (clearing `_config` drops the format version and the table stops opening). The snapshot copy therefore runs FTS5's own `delete-all`
 * (`clearSearchIndex`), which removes every token and keeps the tables valid, and the restore rebuilds both indexes from the restored content
 * (`rebuildSearchIndex`). A backup thus never carries an index, only the text it was derived from. `backup/classification.spec.ts` counts these names as
 * classified and a spec asserts the copy's indexes are empty.
 */
export { SAVESPHERE_FTS_TABLES, SAVESPHERE_FTS_TABLE_NAMES };

/**
 * `savesphere.db` meta key prefixes removed from the snapshot copy (Milestone 847): `blob_lease:*` is a live claim of this process
 * (the backup's own lease is held while the copy is taken). The `queue_schedule:*` keys are kept (Milestone 834).
 */
/**
 * Files of the data directory that hold DERIVED data and are never part of a backup, a `VACUUM INTO` copy, a support copy, an export or a replica (32-SS5, Milestone 1028, PD-255 as amended by spike 1002): the vector store
 * `vectors.db`. It is a separate SQLite file opened only by `savesphere/ai/vectors`, so no table of `savesphere.db` or `dude-devtools.db` is a vector table (the `vec0` shadow tables the plan once expected do not exist
 * there), the backup engine names its files explicitly and never lists the directory, and a restore DELETES the file and the restored Hub re-embeds by the pipeline's backfill. `classification.spec.ts` and
 * `savesphere/ai/vectors/vectors-backup.spec.ts` keep it so.
 */
export const HUB_DERIVED_DATA_FILES = ['vectors.db'] as const;

export const SAVESPHERE_SCRUBBED_META_PREFIXES = ['blob_lease:'] as const;

/** Exact meta keys removed from the snapshot copy. */
export const SCRUBBED_META_KEYS = ['csrf_key', 'alerts_seen_seq', 'hub_addresses', 'reachability_last', 'acme_last_attempt'] as const;

/**
 * Meta key prefixes removed from the snapshot copy. The Hub writes `revoked_attempt:<via>:<deviceId>` (devices/revoked-attempts.ts);
 * PD-070 spells it `revoked-attempts`, so both spellings are scrubbed. `job_last:<id>` is a background job's last run (jobs/job-status.ts, PD-112).
 * `backup_dest` (Milestone 847) covers `backup_dest_state:<id>` and `backup_dest_journal:<id>`: the state and in-flight journal of this
 * machine's backup destinations, which a restored Hub does not have. `power_policy` (Milestone 851) is `power_policy_state`: the previous
 * power-plan values and regression state of THIS computer, which a restored Hub (another computer) must not "revert" to.
 */
export const SCRUBBED_META_PREFIXES = ['revoked_attempt', 'revoked-attempts', 'job_last:', 'backup_dest', 'power_policy'] as const;

/** Tables whose row counts go into the manifest (those that exist). */
export const COUNTED_TABLES = ['devices', 'records', 'audit_events', 'change_feed'] as const;
/** `savesphere.db` tables whose row counts go into a v2 manifest (as `savesphere.<table>`). */
export const SAVESPHERE_COUNTED_TABLES = ['blobs', 'blob_refs'] as const;

export interface ScrubbedSnapshot {
  bytes: Uint8Array;
  schemaVersion: number;
  dbMinReaderVersion: number;
  counts: Record<string, number>;
}

/** What one database's snapshot scrubs and counts. */
export interface SnapshotSpec {
  tables: readonly string[];
  metaKeys: readonly string[];
  metaPrefixes: readonly string[];
  counted: readonly string[];
  /** Extra scrub on the first copy, inside the scrub transaction. */
  extra?: (copy: DatabaseSync) => void;
}

export const HUB_SNAPSHOT_SPEC: SnapshotSpec = { tables: SCRUBBED_TABLES, metaKeys: SCRUBBED_META_KEYS, metaPrefixes: SCRUBBED_META_PREFIXES, counted: COUNTED_TABLES };

export const SAVESPHERE_SNAPSHOT_SPEC: SnapshotSpec = {
  tables: SAVESPHERE_SCRUBBED_TABLES,
  metaKeys: [],
  metaPrefixes: SAVESPHERE_SCRUBBED_META_PREFIXES,
  counted: SAVESPHERE_COUNTED_TABLES,
  extra: (copy) => {
    if (tableExists(copy, 'derived_artifacts') && tableExists(copy, 'doc_blocks') && tableExists(copy, 'blob_refs')) scrubAiDerivedData(copy);
    clearSearchIndex(copy);
    if (!tableExists(copy, 'blobs') || !tableExists(copy, 'blob_refs')) return;
    copy.exec('DELETE FROM blobs WHERE NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_sha256 = blobs.sha256)');
  },
};

/** A scrubbed snapshot on disk (streamed into a backup, never read whole); `dispose()` removes the file. */
export interface SnapshotFile {
  file: string;
  size: number;
  schemaVersion: number;
  dbMinReaderVersion: number;
  counts: Record<string, number>;
  dispose(): void;
}

const quote = (file: string): string => `'${file.replace(/'/g, "''")}'`;

function removeFile(file: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      rmSync(file + suffix, { force: true });
    } catch {
      /* best effort: a locked temp file is retried by nobody, but must not mask the original error */
    }
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/**
 * A consistent, scrubbed copy of a live database, as a file in `workDir`. Never writes to `db`. The first `VACUUM INTO` copy is
 * scrubbed, then vacuumed again into a second file: deleted rows leave residue in free pages, so the result always comes from a
 * fresh vacuum. The first file is always removed; the second is the caller's to `dispose()` (removed here on error).
 */
export async function createScrubbedSnapshotFile(db: Db, workDir: string, spec: SnapshotSpec = HUB_SNAPSHOT_SPEC): Promise<SnapshotFile> {
  mkdirSync(workDir, { recursive: true, mode: 0o700 });
  const token = randomBytes(8).toString('hex');
  const first = path.join(workDir, `snap-${token}.tmp`);
  const second = path.join(workDir, `snap-${token}-final.tmp`);
  try {
    db.exec(`VACUUM INTO ${quote(first)}`);

    let schemaVersion = 0;
    let dbMinReaderVersion = 0;
    const counts: Record<string, number> = {};
    const copy = new DatabaseSync(first);
    try {
      copy.exec('PRAGMA journal_mode = DELETE');
      copy.exec('PRAGMA secure_delete = ON');
      transaction(copy, () => {
        for (const table of spec.tables) if (tableExists(copy, table)) copy.exec(`DELETE FROM ${table}`);
        if (tableExists(copy, 'meta')) {
          const del = copy.prepare('DELETE FROM meta WHERE key = ?');
          for (const key of spec.metaKeys) del.run(key);
          const keys = (copy.prepare('SELECT key FROM meta').all() as Array<{ key: string }>).map((row) => row.key);
          for (const key of keys) if (spec.metaPrefixes.some((prefix) => key.startsWith(prefix))) del.run(key);
        }
        spec.extra?.(copy);
      });
      if (tableExists(copy, 'meta')) {
        schemaVersion = Number(getMeta(copy, 'schema_version')) || 0;
        dbMinReaderVersion = Number(getMeta(copy, 'min_reader_version')) || 0;
      }
      for (const table of spec.counted) {
        if (!tableExists(copy, table)) continue;
        counts[table] = Number((copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number | bigint }).n);
      }
      copy.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      copy.exec(`VACUUM INTO ${quote(second)}`);
    } finally {
      copy.close();
    }
    return { file: second, size: statSync(second).size, schemaVersion, dbMinReaderVersion, counts, dispose: () => removeFile(second) };
  } catch (error) {
    removeFile(second);
    throw error;
  } finally {
    removeFile(first);
  }
}

/** The v1 form (31G): the scrubbed `dude-devtools.db` copy as bytes (v1 backups are whole-buffer by design and capped at 512 MiB). */
export async function createScrubbedDbSnapshot(db: Db, workDir: string): Promise<ScrubbedSnapshot> {
  const snapshot = await createScrubbedSnapshotFile(db, workDir, HUB_SNAPSHOT_SPEC);
  try {
    return { bytes: new Uint8Array(readFileSync(snapshot.file)), schemaVersion: snapshot.schemaVersion, dbMinReaderVersion: snapshot.dbMinReaderVersion, counts: snapshot.counts };
  } finally {
    snapshot.dispose();
  }
}
