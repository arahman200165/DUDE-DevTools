import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../config/data-dir.js';
import { openHubDb } from '../db/open-hub-db.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { HUB_KEPT_TABLES, SAVESPHERE_FTS_TABLES, HUB_DERIVED_DATA_FILES, SAVESPHERE_FTS_TABLE_NAMES, SAVESPHERE_KEPT_TABLES, SAVESPHERE_SCRUBBED_ARTIFACT_KINDS, SAVESPHERE_SCRUBBED_TABLES, SCRUBBED_TABLES } from './snapshot.js';

const tablesOf = (db: Db): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);

/** A table is either emptied in a backup copy or kept; this fails the moment a migration adds one nobody classified. */
function unclassified(actual: string[], scrubbed: readonly string[], kept: readonly string[]): string[] {
  return actual.filter((name) => !scrubbed.includes(name) && !kept.includes(name));
}

describe('backup scrub classification covers every table of both databases', () => {
  const root = hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-classify-')));
  const hub = openHubDb({ dbFile: root.dbFile, preMigrationDir: root.preMigrationDir });
  const store = openSaveSphereDb(root);
  if (hub.status !== 'ready' || store.status !== 'ready') throw new Error('expected both databases ready');
  const hubTables = tablesOf(hub.hub.db);
  const saveSphereTables = tablesOf(store.store.db);

  it('classifies every dude-devtools.db table (real migrations) as scrubbed or kept', () => {
    expect(hubTables.length).toBeGreaterThan(20);
    expect(unclassified(hubTables, SCRUBBED_TABLES, HUB_KEPT_TABLES)).toEqual([]);
  });

  it('classifies every savesphere.db table (real migrations) as scrubbed or kept', () => {
    expect(saveSphereTables).toContain('audit_outbox');
    expect(unclassified(saveSphereTables, [...SAVESPHERE_SCRUBBED_TABLES, ...SAVESPHERE_FTS_TABLE_NAMES], SAVESPHERE_KEPT_TABLES)).toEqual([]);
  });

  it('lists no table twice and no table that does not exist', () => {
    // The FTS indexes (virtual tables and shadow tables) are scrubbed through `SAVESPHERE_FTS_TABLE_NAMES`: emptied with `delete-all`, rebuilt after a restore.
    for (const [scrubbed, kept, actual] of [[SCRUBBED_TABLES, HUB_KEPT_TABLES, hubTables], [[...SAVESPHERE_SCRUBBED_TABLES, ...SAVESPHERE_FTS_TABLE_NAMES], SAVESPHERE_KEPT_TABLES, saveSphereTables]] as const) {
      const all = [...scrubbed, ...kept];
      expect(new Set(all).size).toBe(all.length);
      expect(all.filter((name) => !actual.includes(name))).toEqual([]);
    }
  });

  it('keeps vectors out of both databases: they are derived, live in the separate vectors.db and are never in a backup, a copy, an export or a replica (32-SS5, Milestone 1028, PD-255)', () => {
    expect(HUB_DERIVED_DATA_FILES).toEqual(['vectors.db']);
    expect(path.basename(root.vectorsDbPath)).toBe(HUB_DERIVED_DATA_FILES[0]);
    for (const table of [...hubTables, ...saveSphereTables]) expect(table).not.toMatch(/vec|embedding|vector/i);
  });

  it('treats the audit outbox as transient (scrubbed)', () => {
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('audit_outbox');
  });

  it('scrubs the in-flight OIDC flows and the linked identities (a restored Hub re-links Google after a password or recovery sign-in, PD-145)', () => {
    expect(SCRUBBED_TABLES).toContain('oidc_flows');
    expect(SCRUBBED_TABLES).toContain('linked_identities');
    expect(HUB_KEPT_TABLES).not.toContain('oidc_flows');
    expect(HUB_KEPT_TABLES).not.toContain('linked_identities');
  });

  it('scrubs the warm-standby grants: a restored Hub never opens its backups to a device the owner has not granted again (PD-151)', () => {
    expect(SCRUBBED_TABLES).toContain('standby_grants');
    expect(HUB_KEPT_TABLES).not.toContain('standby_grants');
  });

  it('scrubs the Android vault tokens: a token never survives a restore (PD-177)', () => {
    expect(SCRUBBED_TABLES).toContain('vault_tokens');
    expect(HUB_KEPT_TABLES).not.toContain('vault_tokens');
  });

  it('keeps guests and shares and scrubs guest sessions and invite tokens (32-SS6, Milestone 1054, PD-282)', () => {
    for (const table of ['guest_invites', 'guest_sessions']) {
      expect(hubTables).toContain(table);
      expect(SCRUBBED_TABLES).toContain(table);
      expect(HUB_KEPT_TABLES).not.toContain(table);
    }
    expect(HUB_KEPT_TABLES).toContain('guests');
    expect(SCRUBBED_TABLES).not.toContain('guests');
    for (const table of ['shares', 'share_included_items', 'share_members', 'share_presets', 'public_links', 'public_link_days', 'comment_threads', 'comments']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
  });

  it('scrubs public-link visit sessions and keeps the links (32-SS6, Milestone 1061, PD-282)', () => {
    expect(saveSphereTables).toContain('public_visits');
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('public_visits');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('public_visits');
  });

  it('treats the job queue as transient (scrubbed)', () => {
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('jobs');
  });

  it('scrubs the ingest tokens: a restored Hub never carries a capture credential from before the restore, the owner reissues (PD-149)', () => {
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('ingest_tokens');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('ingest_tokens');
  });

  it('treats resumable-upload sessions as transient (scrubbed): the chunk files they describe are never backed up (PD-148)', () => {
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('uploads');
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('upload_chunks');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('uploads');
  });

  it('keeps the notes content and its sync order, and scrubs the per-device replica registrations (PD-158, PD-171)', () => {
    for (const table of ['items', 'collections', 'collection_members', 'tags', 'item_tags', 'links', 'change_feed', 'applied_ops', 'tombstones']) {
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('replicas');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('replicas');
  });

  it('keeps the document store: note bodies, their update log, history snapshots and the materialized passages (PD-158, PD-165)', () => {
    for (const table of ['doc_state', 'doc_updates', 'doc_snapshots', 'doc_blocks']) {
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
  });

  it('keeps the vault as ciphertext (header with the recovery wrap, items, revisions) and scrubs the machine-bound primary wrap (PD-175)', () => {
    for (const table of ['vault_header', 'vault_items', 'vault_revisions', 'vault_files', 'vault_file_chunks']) {
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('vault_primary_wrap');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('vault_primary_wrap');
    // No vault table is a feed or a full-text table: the vault is never replicated or indexed (PD-176).
    expect(SAVESPHERE_FTS_TABLE_NAMES.filter((name) => name.startsWith('vault_'))).toEqual([]);
  });

  it('keeps the capture tables: the idempotency receipts, the seen-again history, the bookmark fields and the derived-artifact records (32-SS3, Milestone 893, PD-182 to PD-185, PD-190)', () => {
    for (const table of ['capture_receipts', 'capture_events', 'bookmarks', 'derived_artifacts']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
  });

  it('keeps the watched-file version map: the SHA-256 key of a watched file and the item it feeds (32-SS3, Milestone 910, PD-185)', () => {
    expect(saveSphereTables).toContain('capture_versions');
    expect(SAVESPHERE_KEPT_TABLES).toContain('capture_versions');
    expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain('capture_versions');
  });

  it('keeps the import run history and the import idempotency memory, and scrubs the transient staged items (32-SS3, Milestone 912, PD-197)', () => {
    for (const table of ['import_runs', 'import_sources']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
    expect(saveSphereTables).toContain('import_staged_items');
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('import_staged_items');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('import_staged_items');
  });

  it('keeps the annotation-layer map and the recognition results and scrubs the recognition backfill cursor (32-SS4, Milestone 967, PD-218, PD-229)', () => {
    for (const table of ['doc_state', 'doc_updates', 'doc_snapshots', 'pdf_annotation_layers', 'recognition_pages', 'recognition_item_flags']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
    expect(saveSphereTables).toContain('recognition_backfill');
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('recognition_backfill');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('recognition_backfill');
  });

  it('keeps the structure tables (types, property definitions and values, views, saved searches) as owner content and scrubs none (32-SS5, Milestone 1006, PD-243 to PD-246, PD-264)', () => {
    for (const table of ['item_types', 'property_defs', 'item_properties', 'views', 'saved_searches', 'structure_revisions', 'task_completions', 'reminders', 'card_state', 'card_reviews']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
  });

  it('scrubs the AI disclosure log and usage ledger: Hub-only derived usage records, local-only (32-SS5, Milestone 1025, PD-252, PD-263)', () => {
    for (const table of ['ai_disclosures', 'ai_ledger']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).not.toContain(table);
    }
  });

  it('scrubs the stored proposals with the proposal, summary, thread and embedding artifacts and keeps the owner learning counters (32-SS5, Milestone 1034, PD-257, PD-264)', () => {
    expect(saveSphereTables).toContain('ai_proposals');
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('ai_proposals');
    expect(SAVESPHERE_KEPT_TABLES).not.toContain('ai_proposals');
    expect(SAVESPHERE_SCRUBBED_ARTIFACT_KINDS).toEqual(['summary', 'proposal', 'thread', 'embedding']); // `transcript` stays, like the recognition results
    expect(saveSphereTables).toContain('ai_organize_prior');
    expect(SAVESPHERE_KEPT_TABLES).toContain('ai_organize_prior');
    expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain('ai_organize_prior');
  });

  it('scrubs the materialized computed columns, their values and the maintenance queue: derived like the FTS indexes, rebuilt after a restore (32-SS5, Milestone 1011, PD-245)', () => {
    for (const table of ['computed_columns', 'computed_values', 'computed_dirty']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).not.toContain(table);
    }
  });

  it('scrubs the in-flight Graph import tables and keeps the Graph version memory (32-SS3, Milestone 918)', () => {
    for (const table of ['import_graph_runs', 'import_graph_items', 'import_graph_requests']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).not.toContain(table);
    }
    expect(saveSphereTables).toContain('import_graph_versions');
    expect(SAVESPHERE_KEPT_TABLES).toContain('import_graph_versions');
    expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain('import_graph_versions');
  });

  it('keeps the mail thread map: the note each thread lives in and the Message-IDs already captured (32-SS3, Milestone 905, PD-192)', () => {
    for (const table of ['mail_threads', 'mail_messages']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
  });

  it('keeps the mail connection records, which hold no secret: the refresh token is only in the secret store and a restored Hub says reauthorize-needed (32-SS3, Milestone 907, PD-192)', () => {
    for (const table of ['mail_connections', 'mail_gmail_threads', 'mail_graph_connections', 'mail_imap_connections']) {
      expect(saveSphereTables).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).toContain(table);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(table);
    }
  });

  it('scrubs the job history of the complete export and the verified import: files and runs of this Hub that a restored Hub never had (Milestones 885 and 886)', () => {
    for (const table of ['export_jobs', 'import_jobs']) {
      expect(SAVESPHERE_SCRUBBED_TABLES).toContain(table);
      expect(SAVESPHERE_KEPT_TABLES).not.toContain(table);
    }
  });

  it('the checker itself flags an unclassified table', () => {
    expect(unclassified([...saveSphereTables, 'brand_new'], [...SAVESPHERE_SCRUBBED_TABLES, ...SAVESPHERE_FTS_TABLE_NAMES], SAVESPHERE_KEPT_TABLES)).toEqual(['brand_new']);
  });

  it('scrubs the full-text indexes (derived, rebuilt after a restore) and never keeps one (Milestone 869)', () => {
    expect(SAVESPHERE_FTS_TABLES).toEqual(['doc_blocks_fts', 'items_fts', 'doc_link_text_fts']);
    // Every FTS name really exists (virtual tables and the four shadow tables each) and none is also kept or in the DELETE-FROM list.
    expect(SAVESPHERE_FTS_TABLE_NAMES).toHaveLength(15);
    expect(SAVESPHERE_FTS_TABLE_NAMES.filter((name) => !saveSphereTables.includes(name))).toEqual([]);
    for (const name of SAVESPHERE_FTS_TABLE_NAMES) {
      expect(SAVESPHERE_KEPT_TABLES).not.toContain(name);
      expect(SAVESPHERE_SCRUBBED_TABLES).not.toContain(name);
    }
  });
});
