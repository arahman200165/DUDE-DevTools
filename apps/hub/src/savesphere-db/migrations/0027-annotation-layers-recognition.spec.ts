import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { noteBodyDocId, pdfAnnotationsDocId } from '@dude-devtools/savesphere';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0027 } from './0027-annotation-layers-recognition.js';

const T = '2026-12-10T00:00:00.000Z';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0027-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const count = (db: Db, table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function seed(db: Db): void {
  db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('f', 'file', 'Chart', ?, ?)").run(T, T);
  db.prepare("INSERT INTO blobs(sha256, size, created_at) VALUES(?, 3, ?)").run(SHA, T);
  db.prepare("INSERT INTO blobs(sha256, size, created_at) VALUES(?, 3, ?)").run(SHA2, T);
  db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('at1', 'f', ?, 'chart.pdf', 'application/pdf', 3, 'original', ?)").run(SHA, T);
  db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, created_at) VALUES('da1', 'f', 'ocr-text', ?, 'ocr', '1', ?)").run(SHA, T);
  db.prepare("INSERT INTO doc_state(doc_id, item_id, kind, state, state_bytes, updated_at) VALUES('note-body:f', 'f', 'note-body', x'00', 1, ?)").run(T);
}

describe('savesphere.db migration 0027 annotation layers and recognition', () => {
  it('is registered twenty-seventh and floors the reader at 27', () => {
    expect(SAVESPHERE_MIGRATIONS[26]).toBe(saveSphereMigration0027);
    expect(saveSphereMigration0027).toMatchObject({ version: 27, name: 'annotation-layers-recognition', minReaderVersion: 27 });
    expect(checksumOf(saveSphereMigration0027)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('upgrades a store at version 26 without touching its rows and an older Hub refuses it', () => {
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 26));
    seed(before.db);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 27), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('27');
    expect(getMeta(after.db, 'min_reader_version')).toBe('27');
    expect(count(after.db, 'items')).toBe(1);
    expect(after.db.prepare('SELECT doc_id, kind FROM doc_state').all()).toEqual([{ doc_id: noteBodyDocId('f'), kind: 'note-body' }]);
    expect(count(after.db, 'derived_artifacts')).toBe(1);
    const tables = (after.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'recognition_%' OR name = 'pdf_annotation_layers') ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toEqual(['pdf_annotation_layers', 'recognition_backfill', 'recognition_item_flags', 'recognition_pages']);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 26) }).status).toBe('incompatible');
  });

  it('maps an annotation layer to its document, once per exact source bytes', () => {
    const { db, close } = openReady();
    seed(db);
    const layer = (docId: string, attachment: string, sha: string): void => {
      db.prepare('INSERT INTO pdf_annotation_layers(doc_id, item_id, attachment_id, source_sha256, created_at) VALUES(?, ?, ?, ?, ?)').run(docId, 'f', attachment, sha, T);
    };
    expect(() => layer(pdfAnnotationsDocId('at1', SHA), 'at1', SHA)).not.toThrow();
    expect(() => layer(pdfAnnotationsDocId('at1', SHA), 'at1', SHA)).toThrow(); // one layer per doc_id
    expect(() => layer('pdf-annotations:other', 'at1', SHA)).toThrow(); // and per (item, attachment, bytes)
    expect(() => layer(pdfAnnotationsDocId('at1', SHA2), 'at1', SHA2)).not.toThrow(); // different bytes, a different layer
    expect(() => layer('note-body:x', 'at1', SHA)).toThrow(); // only the pdf-annotations form
    expect(() => layer(pdfAnnotationsDocId('at1', 'zz'), 'at1', 'zz')).toThrow(); // a real SHA-256
    expect(() => layer(pdfAnnotationsDocId('nope', SHA), 'nope', SHA)).toThrow(); // a real attachment
    close();
  });

  it('removes the layer document with the layer and the layer with its attachment or item', () => {
    const { db, close } = openReady();
    seed(db);
    const docId = pdfAnnotationsDocId('at1', SHA);
    db.prepare('INSERT INTO pdf_annotation_layers(doc_id, item_id, attachment_id, source_sha256, created_at) VALUES(?, ?, ?, ?, ?)').run(docId, 'f', 'at1', SHA, T);
    db.prepare("INSERT INTO doc_state(doc_id, item_id, kind, state, state_bytes, updated_at) VALUES(?, 'f', 'pdf-annotations', x'00', 1, ?)").run(docId, T);
    db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, update_bytes, bytes, at) VALUES(?, 'f', 1, x'00', 1, ?)").run(docId, T);
    db.prepare("DELETE FROM attachments WHERE id = 'at1'").run();
    expect(count(db, 'pdf_annotation_layers')).toBe(0);
    expect(db.prepare('SELECT doc_id FROM doc_state').all()).toEqual([{ doc_id: noteBodyDocId('f') }]); // the note body stays
    expect(count(db, 'doc_updates')).toBe(0);
    close();
  });

  it('records per-page recognition, closes its words and cascades from the artifact and the item', () => {
    const { db, close } = openReady();
    seed(db);
    const page = (artifact: string, n: number, state: string, extra: Partial<{ confidence: number | null; reduced: number; engine: string }> = {}): void => {
      db.prepare('INSERT INTO recognition_pages(artifact_id, page, item_id, state, engine, engine_version, confidence, reduced_resolution, recognized_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(artifact, n, 'f', state, extra.engine ?? 'tesseract', '7.0.0', extra.confidence ?? 0.91, extra.reduced ?? 0, T);
    };
    page('da1', 1, 'recognized');
    page('da1', 2, 'low-confidence', { confidence: 0.2, reduced: 1 });
    page('da1', 3, 'empty', { confidence: null });
    expect(() => page('da1', 1, 'recognized')).toThrow(); // one result per page
    expect(() => page('da1', 4, 'maybe')).toThrow();
    expect(() => page('da1', 5, 'recognized', { confidence: 1.5 })).toThrow();
    expect(() => page('da1', 6, 'recognized', { engine: '' })).toThrow();
    expect(() => page('missing', 1, 'recognized')).toThrow();
    expect(count(db, 'recognition_pages')).toBe(3);
    db.prepare("DELETE FROM derived_artifacts WHERE id = 'da1'").run();
    expect(count(db, 'recognition_pages')).toBe(0);
    close();
  });

  it('stores the per-item cloud exclusion and the backfill cursor', () => {
    const { db, close } = openReady();
    seed(db);
    db.prepare("INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES('f', 1, ?)").run(T);
    expect(() => db.prepare("INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES('missing', 1, ?)").run(T)).toThrow();
    expect(() => db.prepare("UPDATE recognition_item_flags SET never_cloud = 2 WHERE item_id = 'f'").run()).toThrow();
    db.prepare("INSERT INTO recognition_backfill(name, updated_at) VALUES('ocr-backfill', ?)").run(T);
    expect(db.prepare('SELECT state, scanned, queued, cursor_item_id FROM recognition_backfill').get()).toEqual({ state: 'idle', scanned: 0, queued: 0, cursor_item_id: null });
    expect(() => db.prepare("UPDATE recognition_backfill SET state = 'sleeping'").run()).toThrow();
    db.prepare("DELETE FROM items WHERE id = 'f'").run();
    expect(count(db, 'recognition_item_flags')).toBe(0);
    expect(count(db, 'recognition_backfill')).toBe(1); // a job cursor, not item content
    close();
  });
});
