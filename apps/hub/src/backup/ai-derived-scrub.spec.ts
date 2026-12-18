import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { addBlobRef, recordBlob } from '../blobs/registry.js';
import { hubPaths } from '../config/data-dir.js';
import type { HubDb } from '../db/open-hub-db.js';
import { openFixtureHub, openSaveSphereFixture, randomCheapDeps, seedHubDb, tempRoot } from './backup-fixture.js';
import { createBackupExportFile } from './create-export.js';
import { applyRestore, previewRestore } from './restore.js';
import { dropAiDerivedData } from '../savesphere/ai/vectors/restore-support.js';
import { SAVESPHERE_SCRUBBED_ARTIFACT_KINDS, SAVESPHERE_SCRUBBED_TABLES, SAVESPHERE_SNAPSHOT_SPEC, createScrubbedSnapshotFile } from './snapshot.js';

/**
 * Milestone 1034 (PD-264): "A scrub removes vectors, summaries, proposals, threads and usage ledgers from support bundles and `VACUUM INTO` copies, as it does for recognition data." Vectors are not in `savesphere.db` (PD-255);
 * the rest are: the artifacts of kind `summary`, `proposal` and `thread` (and the `embedding` pointers), the `ai_proposals` rows and the summary passages. The owner's content (a transcript and its passages, recognition results)
 * and the owner's learning history (`ai_organize_prior`) are kept and restored. Sentinel text proves the raw bytes of a copy carry none of the scrubbed content.
 */
const PASSPHRASE = 'ai derived scrub spec';
const STAMP = '2026-12-17T10:00:00.000Z';
const AT = Date.parse(STAMP);
const roots: string[] = [];
const hubs: HubDb[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const hub of hubs.splice(0)) hub.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const SENTINELS = { summary: 'SENTINEL-SUMMARY-PASSAGE-1034', transcript: 'kept transcript passage about herons', thread: 'SENTINEL-COPILOT-QUESTION-1035', stored: 'SENTINEL-STORED-SUMMARY-1037' };

function seed(db: Db): void {
  db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('i1', 'note', 'N', ?, ?)").run(STAMP, STAMP);
  const artifact = (id: string, kind: string, output: string | null): void => {
    if (output !== null) recordBlob(db, { sha256: output, size: 10, now: AT });
    db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at) VALUES(?, 'i1', ?, ?, 'p', '1', '', 'ok', NULL, ?, ?, ?)")
      .run(id, kind, sha(id), output, output === null ? null : 10, STAMP);
    if (output !== null) addBlobRef(db, { sha256: output, ownerKind: 'derived-artifact', ownerId: id, now: AT });
  };
  for (const kind of SAVESPHERE_SCRUBBED_ARTIFACT_KINDS) artifact(`a-${kind}`, kind, sha(`blob-${kind}`));
  artifact('a-transcript', 'transcript', sha('blob-transcript'));
  artifact('a-ocr', 'ocr-text', sha('blob-ocr'));
  db.prepare("INSERT INTO ai_proposals(artifact_id, item_id, status, suggestion_count, content_hash, created_at) VALUES('a-proposal', 'i1', 'open', 2, 'h', ?)").run(STAMP);
  db.prepare("INSERT INTO copilot_threads(id, title, provider_id, model, turns, messages, created_at, updated_at) VALUES('th1', ?, 'p', 'm', 1, ?, ?, ?)").run(SENTINELS.thread, JSON.stringify([{ question: SENTINELS.thread }]), STAMP, STAMP);
  db.prepare("INSERT INTO summaries(id, target_kind, item_id, summary, points, source, has_unsupported, processor, processor_version, provider_id, model, source_hash, covered_items, covered_passages, candidate_items, dropped_passages, created_at) VALUES('sm1', 'item', 'i1', ?, '[]', 'notes', 0, 'summarize.cited', '1', 'p', 'm', ?, 1, 1, 1, 0, ?)").run(SENTINELS.stored, 'a'.repeat(64), STAMP);
  db.prepare("INSERT INTO ai_organize_prior(kind, key, accepted, rejected, never, updated_at) VALUES('tag', 'herons', 3, 1, 0, ?)").run(STAMP);
  db.prepare("INSERT INTO ai_organize_prior(kind, key, accepted, rejected, never, updated_at) VALUES('destination', 'birds', 0, 2, 1, ?)").run(STAMP);
  const block = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
  block.run('i1', 0, 'b0', 'paragraph', 'the owner wrote about herons', sha('p'));
  block.run('i1', 1_000_000, 's.a-summary', 'summary', SENTINELS.summary, sha('s'));
  block.run('i1', 1_000_001, 't0-5.a-transcript', 'transcript', SENTINELS.transcript, sha('t'));
  db.prepare("INSERT INTO ai_ledger(at, month, task, provider_id, model, input_tokens, output_tokens, cost_micro_usd) VALUES(1, '2026-12', 'embed', 'p', 'm', 1, 1, 1)").run();
}

const rows = (db: DatabaseSync | Db, sql: string): unknown[] => db.prepare(sql).all() as unknown[];

describe('the AI derived-content scrub (Milestone 1034, PD-264)', () => {
  it('a snapshot copy carries none of the summaries, proposals, threads, embeddings, ledger or their blob references, and keeps transcripts, recognition results and the learning counters', async () => {
    const root = tempRoot('ai-scrub');
    roots.push(root);
    const { hub, paths } = openFixtureHub(root);
    hubs.push(hub);
    const ss = openSaveSphereFixture(paths, () => AT);
    closers.push(ss.close);
    seed(ss.sdb);
    expect(SAVESPHERE_SCRUBBED_TABLES).toContain('ai_proposals');

    const snapshot = await createScrubbedSnapshotFile(ss.sdb, path.join(root, 'work'), SAVESPHERE_SNAPSHOT_SPEC);
    try {
      const copy = new DatabaseSync(snapshot.file);
      try {
        expect(rows(copy, 'SELECT id FROM derived_artifacts ORDER BY id')).toEqual([{ id: 'a-ocr' }, { id: 'a-transcript' }]);
        expect(rows(copy, 'SELECT COUNT(*) AS n FROM ai_proposals')).toEqual([{ n: 0 }]);
        expect(rows(copy, 'SELECT COUNT(*) AS n FROM ai_ledger')).toEqual([{ n: 0 }]);
        expect(rows(copy, 'SELECT COUNT(*) AS n FROM copilot_threads')).toEqual([{ n: 0 }]); // Copilot threads (Milestone 1035) are Hub-only and never travel
        expect(rows(copy, 'SELECT COUNT(*) AS n FROM summaries')).toEqual([{ n: 0 }]); // so are stored summaries (Milestone 1037)
        expect(rows(copy, "SELECT owner_id FROM blob_refs WHERE owner_kind = 'derived-artifact' ORDER BY owner_id")).toEqual([{ owner_id: 'a-ocr' }, { owner_id: 'a-transcript' }]);
        expect(rows(copy, 'SELECT blob_sha256 FROM blob_refs ORDER BY blob_sha256').length).toBe(2);
        expect(rows(copy, 'SELECT sha256 FROM blobs ORDER BY sha256')).toHaveLength(2); // the scrubbed artifacts' bytes are no longer catalogued, so a v2 backup carries none
        expect(rows(copy, 'SELECT block_id FROM doc_blocks ORDER BY ordinal')).toEqual([{ block_id: 'b0' }, { block_id: 't0-5.a-transcript' }]);
        expect(rows(copy, 'SELECT kind, key, accepted, rejected, never FROM ai_organize_prior ORDER BY kind')).toEqual([
          { kind: 'destination', key: 'birds', accepted: 0, rejected: 2, never: 1 },
          { kind: 'tag', key: 'herons', accepted: 3, rejected: 1, never: 0 },
        ]);
        expect(rows(copy, 'PRAGMA quick_check')).toEqual([{ quick_check: 'ok' }]);
      } finally {
        copy.close();
      }
      const raw = readFileSync(snapshot.file).toString('latin1');
      expect(raw).not.toContain(SENTINELS.summary);
      expect(raw).not.toContain(SENTINELS.thread);
      expect(raw).not.toContain(SENTINELS.stored);
      expect(raw).toContain('kept transcript passage about herons'); // positive control: the sentinel check can see text that is there
    } finally {
      snapshot.dispose();
    }
    // The live database is never touched by the copy.
    expect(rows(ss.sdb, 'SELECT COUNT(*) AS n FROM derived_artifacts')).toEqual([{ n: 6 }]);
    expect(rows(ss.sdb, 'SELECT COUNT(*) AS n FROM ai_proposals')).toEqual([{ n: 1 }]);
    expect(rows(ss.sdb, 'SELECT COUNT(*) AS n FROM copilot_threads')).toEqual([{ n: 1 }]);
    expect(rows(ss.sdb, 'SELECT COUNT(*) AS n FROM summaries')).toEqual([{ n: 1 }]);
  });

  it('a real backup restores the owner state: the counters, transcripts and recognition results come back; the restored index is sound', { timeout: 120_000 }, async () => {
    const root = tempRoot('ai-scrub-restore');
    roots.push(root);
    const { hub, paths } = openFixtureHub(root);
    hubs.push(hub);
    seedHubDb(hub.db);
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.configFile, JSON.stringify({ port: 9123, bind: 'lan', exposure: { mode: 'private', names: ['hub.lan'] } }));
    const ss = openSaveSphereFixture(paths, () => AT);
    closers.push(ss.close);
    seed(ss.sdb);
    const deps = randomCheapDeps(() => new Date(AT));
    const created = await createBackupExportFile({
      db: hub.db, paths, hubVersion: '1.2.3', hubInstanceId: hub.hubInstanceId, forTransfer: true, targetDir: path.join(root, 'out'),
      passphrase: PASSPHRASE, deps, now: () => AT, workDir: path.join(paths.backupsDir, '.tmp'), saveSphereDb: ss.sdb,
    });

    const target = tempRoot('ai-scrub-target');
    roots.push(target);
    const targetPaths = hubPaths(target);
    mkdirSync(targetPaths.dataDir, { recursive: true });
    await previewRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, deps, now: () => AT, newToken: () => 'tok-1' });
    await applyRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, confirmToken: 'tok-1', deps, now: () => AT, newId: () => 'restored-id', oldHubGoneConfirmed: true });

    const restored = openSqliteDatabase(targetPaths.saveSphereDbPath);
    closers.push(() => { try { restored.close(); } catch { /* closed */ } });
    expect(rows(restored, 'SELECT id FROM derived_artifacts ORDER BY id')).toEqual([{ id: 'a-ocr' }, { id: 'a-transcript' }]);
    expect(rows(restored, 'SELECT COUNT(*) AS n FROM ai_proposals')).toEqual([{ n: 0 }]);
    expect(rows(restored, 'SELECT kind, key, accepted, rejected, never FROM ai_organize_prior ORDER BY kind')).toEqual([
      { kind: 'destination', key: 'birds', accepted: 0, rejected: 2, never: 1 },
      { kind: 'tag', key: 'herons', accepted: 3, rejected: 1, never: 0 },
    ]);
    expect(rows(restored, "SELECT block_id FROM doc_blocks WHERE kind IN ('summary', 'transcript') ORDER BY ordinal")).toEqual([{ block_id: 't0-5.a-transcript' }]);
    // The rebuilt index finds the kept transcript passage and never the scrubbed summary.
    expect(rows(restored, "SELECT rowid FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'herons'").length).toBeGreaterThan(0);
    expect(rows(restored, "SELECT rowid FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'SENTINEL'")).toEqual([]);
    expect(rows(restored, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  });

  it('the restore-side scrub (an older backup that carried them) removes the artifacts, their blob references and the summary passages from a live index without corrupting it, and marks the bytes for the collector', async () => {
    const root = tempRoot('ai-scrub-drop');
    roots.push(root);
    const { hub, paths } = openFixtureHub(root);
    hubs.push(hub);
    const ss = openSaveSphereFixture(paths, () => AT);
    closers.push(ss.close);
    seed(ss.sdb);
    expect(dropAiDerivedData(ss.sdb, AT)).toBe(4);
    expect(rows(ss.sdb, 'SELECT id FROM derived_artifacts ORDER BY id')).toEqual([{ id: 'a-ocr' }, { id: 'a-transcript' }]);
    expect(rows(ss.sdb, 'SELECT COUNT(*) AS n FROM ai_proposals')).toEqual([{ n: 0 }]); // cascaded with its proposal artifact
    expect(rows(ss.sdb, "SELECT COUNT(*) AS n FROM blobs WHERE unreferenced_since IS NOT NULL")).toEqual([{ n: 4 }]);
    expect(rows(ss.sdb, "SELECT block_id FROM doc_blocks WHERE kind = 'summary'")).toEqual([]);
    expect(rows(ss.sdb, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    expect(dropAiDerivedData(ss.sdb, AT)).toBe(0);
  });
});
