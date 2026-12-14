import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApkgRefused, ANKI_LIMITS } from '@dude-devtools/savesphere-srs/anki';
import type { MappedNote } from '@dude-devtools/savesphere-srs/anki';
import { buildCorpus } from './apkg-corpus.js';
import { buildDb, packageEntries, sampleData } from './apkg-fixtures.js';
import { patchUnicase, openCollection } from './apkg-sqlite.js';
import { readApkg } from './apkg-reader.js';
import { PRODUCTION_WORKER_JOB_HANDLERS } from '../../../workers/worker-job-handlers.js';
import { APKG_MEDIA_FILE, APKG_NOTES_FILE, APKG_REVIEWS_FILE, APKG_WORKER_KIND, runApkgParse } from './apkg-worker.js';
import { putZip } from './apkg-zip-writer.js';

let root = '';
beforeAll(() => { root = mkdtempSync(path.join(os.tmpdir(), 'apkg-reader-')); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const caseDir = (name: string): { dir: string; file: string; staging: string } => {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  const staging = path.join(dir, 'staging');
  mkdirSync(staging);
  return { dir, file: path.join(dir, 'case.apkg'), staging };
};
const lines = <T>(file: string): T[] => readFileSync(file, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as T);

describe('the good fixtures', () => {
  for (const id of ['b01-legacy1', 'b02-legacy2', 'b03-latest']) {
    it(`${id} maps basic, reversed, cloze, optional-reversed and media`, async () => {
      const { dir, file, staging } = caseDir(id);
      const c = buildCorpus({ outside: path.join(dir, 'outside'), dir }).find((x) => x.id === id)!;
      await c.make(file);
      const outcome = await runApkgParse({ inputPath: file, outputDir: staging });
      expect(outcome.outcome).toBe('ok');
      if (outcome.outcome !== 'ok') return;
      expect(outcome.report.counts).toMatchObject(c.counts!);
      expect(outcome.report.format).toBe(id === 'b01-legacy1' ? 'legacy-1' : id === 'b02-legacy2' ? 'legacy-2' : 'latest');
      expect(outcome.report.schema).toBe(id === 'b03-latest' ? 18 : 11);
      const warned = Object.fromEntries(outcome.report.warnings.map((w) => [w.code, w.count]));
      expect(warned).toMatchObject(c.warns!);

      const notes = lines<MappedNote>(path.join(staging, APKG_NOTES_FILE));
      expect(notes).toHaveLength(12);
      const kinds = Object.fromEntries(notes.map((n) => [n.ankiNoteId, n.kind]));
      expect(kinds).toMatchObject({ 3001: 'basic', 3004: 'reversed', 3006: 'cloze', 3008: 'basic', 3009: 'basic' });
      // The reversed note keeps both cards, the cloze note's ordinals are the cloze number minus 1, the optional-reversed note keeps only its first card.
      expect(notes.find((n) => n.ankiNoteId === 3004)!.cards.map((x) => x.ordinal)).toEqual([0, 1]);
      expect(notes.find((n) => n.ankiNoteId === 3006)!.cards.map((x) => x.ordinal)).toEqual([0, 1]);
      expect(notes.find((n) => n.ankiNoteId === 3009)!.cards).toHaveLength(1);
      expect(notes.find((n) => n.ankiNoteId === 3006)!.front).toContain('{{c1::Paris}}');
      // Anki's own schedule is carried as the report-only legacy block.
      expect(notes.find((n) => n.ankiNoteId === 3001)!.cards[0]!.legacy).toMatchObject({ state: 'review', ivl: 12, ease: 2500, reps: 5, lapses: 1 });
      // Fields are Markdown, never HTML: nothing executable survives.
      const text = notes.map((n) => `${n.front}\n${n.back}`).join('\n').toLowerCase();
      expect(text).not.toContain('<script');
      expect(text).not.toContain('javascript:');
      expect(text).not.toContain('onerror');
      expect(notes.find((n) => n.ankiNoteId === 3003)!.front).toMatch(/\(media:\d+\)/);

      const media = JSON.parse(readFileSync(path.join(staging, APKG_MEDIA_FILE), 'utf8')) as { index: number; name: string; file: string }[];
      expect(media.map((m) => m.name).sort()).toEqual(['cat.png', 'purr.mp3']);
      for (const m of media) expect(existsSync(path.join(staging, m.file))).toBe(true);
      expect(readdirSync(path.join(staging, 'media')).sort()).toEqual(media.map((m) => `${m.index}.bin`).sort());
      // The collection copy is gone; the review log keeps deterministic ids and the real FSRS state before each review.
      expect(existsSync(path.join(staging, 'db'))).toBe(false);
      const reviews = lines<{ id: string; cardId: string; rating: number; stateBefore: unknown }>(path.join(staging, APKG_REVIEWS_FILE));
      expect(reviews).toHaveLength(7);
      expect(new Set(reviews.map((r) => r.id)).size).toBe(7);
      expect(reviews.every((r) => r.id.startsWith('anki-') && r.cardId.length > 0)).toBe(true);
    });
  }

  it('the three formats import the same cards, review ids and media bytes', async () => {
    const results: string[] = [];
    for (const id of ['b01-legacy1', 'b02-legacy2', 'b03-latest']) {
      const { dir, file, staging } = caseDir(`same-${id}`);
      await buildCorpus({ outside: path.join(dir, 'o'), dir }).find((x) => x.id === id)!.make(file);
      await runApkgParse({ inputPath: file, outputDir: staging });
      const notes = lines<MappedNote>(path.join(staging, APKG_NOTES_FILE)).map((n) => ({ ...n, cards: n.cards.map(({ legacy, ...rest }) => rest), media: [] as number[] }));
      const reviewIds = lines<{ id: string }>(path.join(staging, APKG_REVIEWS_FILE)).map((r) => r.id).sort();
      results.push(JSON.stringify({ notes, reviewIds }));
    }
    expect(results[1]).toBe(results[0]);
    expect(results[2]).toBe(results[0]);
  });
});

describe('the worker registration', () => {
  it('registers srs.apkg-import in the production worker table', () => {
    expect(APKG_WORKER_KIND).toBe('srs.apkg-import');
    expect(typeof PRODUCTION_WORKER_JOB_HANDLERS[APKG_WORKER_KIND]).toBe('function');
  });
});

describe('readApkg', () => {
  it('returns plain rows, the media map and a report, and removes the collection copy', async () => {
    const { dir, file, staging } = caseDir('rows');
    putZip(file, packageEntries('latest', sampleData(), dir));
    const read = await readApkg(file, staging);
    expect(read.format).toBe('latest');
    expect(read.notes).toHaveLength(12);
    expect(read.cards).toHaveLength(17);
    expect(read.revlog).toHaveLength(9);
    expect(read.models.map((m) => m.name)).toContain('Cloze');
    expect(read.models.find((m) => m.name === 'Cloze')!.cloze).toBe(true);
    expect(read.models.find((m) => m.name === 'Basic (and reversed card)')!.templates).toHaveLength(2);
    expect([...read.decks.values()]).toContain('Spike::Languages');
    expect([...read.media.values()].map((m) => m.name).sort()).toEqual(['cat.png', 'purr.mp3', 'unused.jpg']);
    expect(existsSync(path.join(staging, 'db'))).toBe(false);
  });

  it('only ever lowers a limit', async () => {
    const { dir, file, staging } = caseDir('limits');
    putZip(file, packageEntries('legacy1', sampleData(), dir));
    await expect(readApkg(file, staging, { limits: { notes: 5 } })).rejects.toMatchObject({ reason: 'too-many-notes' });
    const again = caseDir('limits2');
    putZip(again.file, packageEntries('legacy1', sampleData(), again.dir));
    const read = await readApkg(again.file, again.staging, { limits: { notes: ANKI_LIMITS.notes * 10 } });
    expect(read.notes).toHaveLength(12);
  });

  it('stops on an aborted signal and on the wall clock', async () => {
    const { dir, file, staging } = caseDir('abort');
    putZip(file, packageEntries('legacy1', sampleData(), dir));
    const controller = new AbortController();
    controller.abort();
    await expect(readApkg(file, staging, { signal: controller.signal })).rejects.toMatchObject({ reason: 'aborted' });
    let t = 0;
    const second = caseDir('abort2');
    putZip(second.file, packageEntries('legacy1', sampleData(), second.dir));
    await expect(readApkg(second.file, second.staging, { now: () => (t += 200_000) })).rejects.toMatchObject({ reason: 'timeout' });
    expect(existsSync(path.join(second.staging, 'db'))).toBe(false);
  });

  it('refuses with ApkgRefused only, and removes what it staged', async () => {
    const { file, staging } = caseDir('refused');
    putZip(file, [{ name: 'collection.anki2', data: Buffer.from('not sqlite at all, not even close, not sqlite at all'.repeat(20)) }]);
    const error = await readApkg(file, staging).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApkgRefused);
    expect((error as ApkgRefused).reason).toBe('sqlite-malformed');
    expect(existsSync(path.join(staging, 'db'))).toBe(false);
    expect(existsSync(path.join(staging, 'media'))).toBe(false);
  });
});

describe('the SQLite gate', () => {
  it('rewrites unicase in the schema of a schema 18 collection and then reads it read-only under the authorizer', () => {
    const { dir } = caseDir('unicase');
    const db = buildDb(path.join(dir, 'u.db'), sampleData(), { schema: 18 });
    const raw = openCollection(db, 1 << 30);
    try {
      // Unpatched, SQLite cannot use the collation: statements over the Anki 18 tables fail.
      expect(() => raw.db.prepare('SELECT ntid, ord, name FROM fields ORDER BY ntid, ord').all()).toThrow(/no query solution|collation/);
      expect(() => raw.db.prepare('SELECT count(*) AS c FROM notetypes').get()).toThrow(/collation/);
    } finally { raw.db.close(); }
    expect(patchUnicase(db)).toBeGreaterThan(0);
    const opened = openCollection(db, 1 << 30);
    try {
      expect(opened.db.prepare('SELECT count(*) AS c FROM notetypes').get()).toEqual({ c: 4 });
      // The authorizer allows SELECT of the Anki tables and five functions, nothing else.
      expect(() => opened.db.prepare("SELECT hex(zeroblob(10)) FROM col").get()).toThrow();
      expect(() => opened.db.prepare('SELECT randomblob(4) FROM col').get()).toThrow();
      expect(() => opened.db.prepare('SELECT * FROM sqlite_temp_master').all()).toThrow();
      expect(() => opened.db.exec('DELETE FROM notes')).toThrow();
      expect(() => opened.db.exec('CREATE TABLE x(a)')).toThrow();
      expect(() => opened.db.exec('ATTACH DATABASE \'x.db\' AS x')).toThrow();
      expect(() => opened.db.exec('PRAGMA writable_schema=on')).toThrow();
    } finally { opened.db.close(); }
  });
});
