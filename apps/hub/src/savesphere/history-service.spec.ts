import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { MS_PER_DAY, noteBodyDocId } from '@dude-devtools/savesphere';
import { BLOCK_ID_ATTR, collectBlocks, contentFragment, createNoteDoc, plainTextOf, isText } from '@dude-devtools/savesphere-doc';
import { DocError } from './docs/doc-store.js';
import type { DocStore } from './docs/doc-store.js';
import { addParagraph, replica } from './docs/doc-test-helpers.js';
import { createDocServices } from './docs/wire.js';
import { createHistoryService } from './history-service.js';
import type { HistoryService } from './history-service.js';
import { OWNER, openNotesFixture } from './notes-fixture.js';

/** The history service over a real savesphere.db, real Yjs and the document store, with the fixture's controllable clock. */
interface Fixture extends ReturnType<typeof openNotesFixture> {
  docs: DocStore;
  history: HistoryService;
  /** The live body's paragraphs, from the stored state. */
  body(itemId: string): string[];
  /** Applies an edit as a client writer would. */
  edit(itemId: string, run: (fragment: Y.XmlFragment) => void): void;
}

const open: Fixture[] = [];
afterEach(() => { for (const fx of open.splice(0)) { fx.docs.dispose(); fx.close(); } });

function fixture(): Fixture {
  const base = openNotesFixture('2026-06-01T00:00:00.000Z');
  const docs = createDocServices({ ctx: base.ctx, links: base.links });
  base.bindDocs({ ensureDoc: (id) => docs.ensureDoc(id), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const history = createHistoryService(base.ctx, { items: base.items, docs });
  const authors = new Map<string, ReturnType<typeof replica>>();
  const fx: Fixture = {
    ...base, docs, history,
    body: (itemId) => {
      const doc = createNoteDoc();
      Y.applyUpdate(doc, docs.getState(itemId).state);
      return collectBlocks(contentFragment(doc)).map((b) => (isText(b.element.get(0)) ? plainTextOf(b.element.get(0) as Y.XmlText) : ''));
    },
    edit: (itemId, run) => {
      let author = authors.get(itemId);
      if (author === undefined) { author = replica(docs.getState(itemId).state); authors.set(itemId, author); }
      for (const update of author.edit(run)) docs.applyUpdate(itemId, update, null);
    },
  };
  open.push(fx);
  return fx;
}

const snapshotKinds = (fx: Fixture, itemId: string): string[] => fx.history.list(itemId, { limit: 200 }).versions.filter((v) => v.source === 'document').map((v) => v.kind);
const audits = (fx: Fixture, name: string): Array<Record<string, unknown>> =>
  fx.outbox().filter((row) => row.event === `savesphere.${name}`).map((row) => JSON.parse(row.payload_json) as Record<string, unknown>);
/** Edits, goes quiet for six minutes and lets the idle sweep snapshot it. */
function editAndSnapshot(fx: Fixture, itemId: string, text: string): string {
  fx.edit(itemId, (f) => addParagraph(f, `b${f.length}`, text));
  fx.advance(6 * 60_000);
  expect(fx.docs.snapshotIfIdle()).toBe(1);
  return fx.history.list(itemId).versions.find((v) => v.source === 'document')!.id;
}

describe('history service: named versions', () => {
  it('saves the note as it is now under a name, keeps it through thinning and audits ids only', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    fx.edit(note.id, (f) => addParagraph(f, 'a', 'alpha'));
    const named = fx.history.nameVersion(note.id, '  Before the rewrite  ', OWNER);
    expect(named).toMatchObject({ kind: 'named', label: 'Before the rewrite', source: 'document' });
    fx.advance(800 * MS_PER_DAY);
    fx.history.thin();
    expect(snapshotKinds(fx, note.id)).toEqual(['named']);
    expect(JSON.stringify(audits(fx, 'version-named'))).not.toContain('rewrite');
    expect(audits(fx, 'version-named')).toHaveLength(1);
  });

  it('refuses a blank name, a file item and a trashed item', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    const file = fx.items.create({ type: 'file', title: 'F' }, OWNER);
    expect(() => fx.history.nameVersion(note.id, '   ', OWNER)).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => fx.history.nameVersion(file.id, 'x', OWNER)).toThrow(expect.objectContaining({ code: 'not-found' }));
    fx.items.trash(note.id, OWNER);
    expect(() => fx.history.nameVersion(note.id, 'x', OWNER)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(audits(fx, 'version-named')).toEqual([]);
  });
});

describe('history service: list', () => {
  it('lists document snapshots and metadata revisions together, newest first, and pages without a gap or a repeat', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'A' }, OWNER);
    editAndSnapshot(fx, note.id, 'one');
    fx.advance();
    fx.items.update(note.id, { basedOnRevision: 1, patch: { title: 'B' } }, OWNER);
    editAndSnapshot(fx, note.id, 'two');
    fx.advance();
    fx.items.setPinned(note.id, true, OWNER);
    const all = fx.history.list(note.id).versions;
    expect(all.map((v) => v.kind)).toEqual(['metadata', 'idle', 'metadata', 'idle', 'metadata']);
    expect(all.filter((v) => v.source === 'metadata').map((v) => v.revision)).toEqual([3, 2, 1]);
    expect(all.find((v) => v.source === 'document')).toMatchObject({ seq: 2, revision: null, label: null });
    expect(all.every((v) => v.id.startsWith(v.source === 'document' ? 'doc.' : 'meta.'))).toBe(true);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = fx.history.list(note.id, { limit: 2, ...(cursor === undefined ? {} : { cursor }) });
      expect(page.versions.length).toBeLessThanOrEqual(2);
      seen.push(...page.versions.map((v) => v.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(all.map((v) => v.id));
  });

  it('orders metadata revisions numerically even when they share a timestamp', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'T' }, OWNER);
    for (let i = 0; i < 11; i += 1) fx.items.update(note.id, { basedOnRevision: i + 1, patch: { title: `T${i}` } }, OWNER);
    expect(fx.history.list(note.id).versions.map((v) => v.revision)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('gives a file item metadata versions only and refuses an unknown item or a bad cursor', () => {
    const fx = fixture();
    const file = fx.items.create({ type: 'file', title: 'F' }, OWNER);
    expect(fx.history.list(file.id).versions.map((v) => v.source)).toEqual(['metadata']);
    expect(() => fx.history.list('missing')).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => fx.history.list(file.id, { cursor: 'nonsense' })).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});

describe('history service: compare', () => {
  it('returns both texts and a line diff, including against the live state', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    const first = editAndSnapshot(fx, note.id, 'alpha');
    const second = editAndSnapshot(fx, note.id, 'beta');
    const diff = fx.history.compare(note.id, first, second);
    expect(diff.from).toMatchObject({ id: first, source: 'document', kind: 'idle', text: 'alpha', truncated: false });
    expect(diff.to.text).toBe('alpha\nbeta');
    expect(diff.lines).toEqual([{ op: 'same', text: 'alpha' }, { op: 'add', text: 'beta' }]);
    expect(diff).toMatchObject({ added: 1, removed: 0, approximate: false });
    fx.edit(note.id, (f) => addParagraph(f, 'z', 'gamma'));
    const live = fx.history.compare(note.id, second, 'current');
    expect(live.to).toMatchObject({ id: 'current', kind: 'current', createdAt: null, text: 'alpha\nbeta\ngamma' });
    expect(live.lines.filter((l) => l.op === 'add')).toEqual([{ op: 'add', text: 'gamma' }]);
  });

  it('compares metadata versions as small text and refuses mixed sources, two currents and strangers', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'Old' }, OWNER);
    fx.advance();
    fx.items.update(note.id, { basedOnRevision: 1, patch: { title: 'New', pinned: true } }, OWNER);
    const meta = fx.history.compare(note.id, 'meta.1', 'current');
    expect(meta.from.text).toBe('Title: Old\nPinned: no\nArchived: no\nIn trash: no');
    expect(meta.to.text).toContain('Title: New');
    expect(meta.removed).toBe(1 + 1);
    expect(fx.history.compare(note.id, 'meta.1', 'meta.2').added).toBe(2);
    const snap = editAndSnapshot(fx, note.id, 'x');
    expect(() => fx.history.compare(note.id, snap, 'meta.1')).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => fx.history.compare(note.id, 'current', 'current')).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => fx.history.compare(note.id, 'meta.99', 'current')).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => fx.history.compare(note.id, 'doc.nope', 'current')).toThrow(expect.objectContaining({ code: 'not-found' }));
    const other = fx.items.create({ type: 'note', title: 'Other' }, OWNER);
    expect(() => fx.history.compare(other.id, snap, 'current')).toThrow(expect.objectContaining({ code: 'not-found' }));
  });

  it('cuts an over-long text at the byte cap and says so', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'Big' }, OWNER);
    const line = 'é'.repeat(1000);
    for (let i = 0; i < 6; i += 1) fx.edit(note.id, (f) => { for (let j = 0; j < 100; j += 1) addParagraph(f, `p${i}-${j}`, line); });
    fx.advance(6 * 60_000);
    fx.docs.snapshotIfIdle();
    const snap = fx.history.list(note.id).versions.find((v) => v.source === 'document')!;
    const diff = fx.history.compare(note.id, snap.id, 'current');
    expect(diff.from.truncated).toBe(true);
    expect(Buffer.byteLength(diff.from.text, 'utf8')).toBeLessThanOrEqual(512 * 1024);
    expect(diff.from.text.endsWith('é')).toBe(true);
  });
});

describe('history service: restore a document version (PD-166)', () => {
  it('writes a pre-restore snapshot, applies the difference forward, and is itself undoable; history only grows', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    const v1 = editAndSnapshot(fx, note.id, 'first');
    fx.edit(note.id, (f) => addParagraph(f, 'later', 'second'));
    fx.advance(6 * 60_000);
    fx.docs.snapshotIfIdle();
    fx.edit(note.id, (f) => addParagraph(f, 'latest', 'third'));
    expect(fx.body(note.id)).toEqual(['first', 'second', 'third']);
    const versionsBefore = fx.history.list(note.id, { limit: 200 }).versions.length;
    const seqBefore = fx.docs.getState(note.id).seq;
    const updatesBefore = (fx.db.prepare('SELECT COUNT(*) AS n FROM doc_updates WHERE item_id = ?').get(note.id) as { n: number }).n;

    fx.advance();
    const result = fx.history.restore(note.id, v1, OWNER);
    expect(result).toMatchObject({ itemId: note.id, restoredVersionId: v1, changed: true });
    expect(result.preRestoreVersionId).toMatch(/^doc\./);
    expect(result.seq).toBeGreaterThan(seqBefore);
    expect(fx.body(note.id)).toEqual(['first']);

    // The pre-restore snapshot is a version holding what was live, and history only grew.
    const pre = fx.history.list(note.id, { limit: 200 }).versions.find((v) => v.id === result.preRestoreVersionId);
    expect(pre).toMatchObject({ kind: 'pre-restore', source: 'document' });
    expect(fx.history.compare(note.id, result.preRestoreVersionId!, 'current').from.text).toBe('first\nsecond\nthird');
    expect(fx.history.list(note.id, { limit: 200 }).versions.length).toBeGreaterThan(versionsBefore);
    expect((fx.db.prepare('SELECT COUNT(*) AS n FROM doc_updates WHERE item_id = ?').get(note.id) as { n: number }).n).toBeGreaterThan(updatesBefore);
    expect(fx.db.prepare("SELECT origin FROM doc_updates WHERE item_id = ? AND seq > ? ORDER BY seq").all(note.id, seqBefore).every((r) => (r as { origin: string }).origin === 'restore')).toBe(true);

    // Undo: restoring the pre-restore snapshot brings back all three paragraphs.
    fx.advance();
    const undo = fx.history.restore(note.id, result.preRestoreVersionId!, OWNER);
    expect(undo.changed).toBe(true);
    expect(fx.body(note.id)).toEqual(['first', 'second', 'third']);
    expect(snapshotKinds(fx, note.id).filter((k) => k === 'pre-restore')).toHaveLength(2);

    // Audit rows hold ids, source and counts only.
    expect(audits(fx, 'version-restored')).toHaveLength(2);
    expect(audits(fx, 'version-restored')[0]).toMatchObject({ itemId: note.id, versionId: v1, source: 'document', preRestoreVersionId: result.preRestoreVersionId });
    expect(JSON.stringify(audits(fx, 'version-restored'))).not.toMatch(/first|second|third/);
  });

  it('a restore to what is already live changes nothing: no pre-restore snapshot, no update, no audit', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    const v1 = editAndSnapshot(fx, note.id, 'same');
    const seq = fx.docs.getState(note.id).seq;
    const result = fx.history.restore(note.id, v1, OWNER);
    expect(result).toMatchObject({ changed: false, preRestoreVersionId: null, seq });
    expect(snapshotKinds(fx, note.id)).toEqual(['idle']);
    expect(audits(fx, 'version-restored')).toEqual([]);
  });

  it('splits a large restore into updates of at most 64 KiB and keeps every block ID', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'Large' }, OWNER);
    const sentence = 'The quick brown fox jumps over the lazy dog while the tide comes in. ';
    for (let chunk = 0; chunk < 4; chunk += 1) fx.edit(note.id, (f) => { for (let i = chunk * 200; i < chunk * 200 + 200; i += 1) addParagraph(f, `big${i}`, sentence.repeat(4) + i); });
    fx.advance(6 * 60_000);
    fx.docs.snapshotIfIdle();
    const snap = fx.history.list(note.id).versions.find((v) => v.source === 'document')!.id;
    const original = fx.body(note.id);
    fx.edit(note.id, (f) => f.delete(0, f.length));
    expect(fx.body(note.id)).toEqual([]);
    const seq = fx.docs.getState(note.id).seq;
    fx.advance();
    fx.history.restore(note.id, snap, OWNER);
    expect(fx.body(note.id)).toEqual(original);
    const rows = fx.db.prepare("SELECT bytes FROM doc_updates WHERE item_id = ? AND origin = 'restore' AND seq > ? ORDER BY seq").all(note.id, seq) as Array<{ bytes: number }>;
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) expect(row.bytes).toBeLessThanOrEqual(64 * 1024);
    const doc = createNoteDoc();
    Y.applyUpdate(doc, fx.docs.getState(note.id).state);
    expect(collectBlocks(contentFragment(doc)).map((b) => b.element.getAttribute(BLOCK_ID_ATTR))).toEqual(original.map((_, i) => `big${i}`));
  });

  it('refuses a version of another item, an unknown version and a file item, without touching the body', () => {
    const fx = fixture();
    const a = fx.items.create({ type: 'note', title: 'A' }, OWNER);
    const b = fx.items.create({ type: 'note', title: 'B' }, OWNER);
    const snapOfA = editAndSnapshot(fx, a.id, 'a');
    fx.edit(b.id, (f) => addParagraph(f, 'b1', 'b'));
    const seq = fx.docs.getState(b.id).seq;
    expect(() => fx.history.restore(b.id, snapOfA, OWNER)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => fx.history.restore(b.id, 'doc.missing', OWNER)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => fx.history.restore(b.id, 'garbage', OWNER)).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => fx.history.restore('missing', snapOfA, OWNER)).toThrow(expect.objectContaining({ code: 'not-found' }));
    const file = fx.items.create({ type: 'file', title: 'F' }, OWNER);
    expect(() => fx.history.restore(file.id, snapOfA, OWNER)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(fx.docs.getState(b.id).seq).toBe(seq);
    expect(fx.docs.restoreSnapshot).toBeTypeOf('function');
    expect(() => fx.docs.restoreSnapshot(b.id, 'nope')).toThrow(DocError);
  });

  it('broadcasts each restore update to document subscribers with origin restore', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    const v1 = editAndSnapshot(fx, note.id, 'keep');
    fx.edit(note.id, (f) => addParagraph(f, 'x', 'drop'));
    const events: string[] = [];
    fx.docs.onApplied((event) => { events.push(event.origin); });
    fx.history.restore(note.id, v1, OWNER);
    expect(events.length).toBeGreaterThan(0);
    expect(new Set(events)).toEqual(new Set(['restore']));
  });
});

describe('history service: restore a metadata version', () => {
  it('re-applies title, pin and archive as a new revision, and the replaced state stays a version', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'Original' }, OWNER);
    fx.advance();
    fx.items.update(note.id, { basedOnRevision: 1, patch: { title: 'Changed', pinned: true, archived: true } }, OWNER);
    fx.advance();
    const result = fx.history.restore(note.id, 'meta.1', OWNER);
    expect(result).toMatchObject({ changed: true, preRestoreVersionId: null, seq: null });
    expect(fx.items.get(note.id)).toMatchObject({ title: 'Original', pinned: false, archived: false, revision: 3 });
    expect(fx.history.compare(note.id, 'meta.2', 'current').from.text).toContain('Title: Changed');
    expect(fx.history.restore(note.id, 'meta.2', OWNER).changed).toBe(true);
    expect(fx.items.get(note.id)).toMatchObject({ title: 'Changed', pinned: true, archived: true });
    expect(audits(fx, 'version-restored').map((a) => a.source)).toEqual(['metadata', 'metadata']);
    expect(fx.history.restore(note.id, 'meta.4', OWNER).changed).toBe(false);
  });
});

describe('history service: settings', () => {
  it('reports the defaults with their floors, stores a valid change and audits counts only', () => {
    const fx = fixture();
    const initial = fx.history.getSettings();
    expect(initial).toMatchObject({ tiers: { keepAllDays: 90, dailyUntilDays: 365 }, defaults: { keepAllDays: 90, dailyUntilDays: 365 }, updatedAt: null });
    expect(initial.limits).toEqual({ keepAllDays: { min: 14, max: 3650 }, dailyUntilDays: { min: 90, max: 3650 }, minDailySpanDays: 30 });
    fx.advance();
    const changed = fx.history.updateSettings({ keepAllDays: 30, dailyUntilDays: 200 }, OWNER);
    expect(changed.tiers).toEqual({ keepAllDays: 30, dailyUntilDays: 200 });
    expect(changed.updatedAt).toBe(new Date(fx.now()).toISOString());
    expect(fx.history.getSettings().tiers).toEqual({ keepAllDays: 30, dailyUntilDays: 200 });
    expect(audits(fx, 'settings-changed')).toEqual([{ setting: 'history.tiers', keepAllDays: 30, dailyUntilDays: 200 }]);
  });

  it('enforces the floors so history cannot be turned off, and stores nothing on a refusal', () => {
    const fx = fixture();
    for (const bad of [{ keepAllDays: 0, dailyUntilDays: 365 }, { keepAllDays: 13, dailyUntilDays: 365 }, { keepAllDays: 90, dailyUntilDays: 89 }, { keepAllDays: 90, dailyUntilDays: 100 }, { keepAllDays: 1.5, dailyUntilDays: 365 }, {}, null, { keepAllDays: 14, dailyUntilDays: 99999 }]) {
      expect(() => fx.history.updateSettings(bad, OWNER)).toThrow(expect.objectContaining({ code: 'invalid' }));
    }
    expect(fx.history.updateSettings({ keepAllDays: 14, dailyUntilDays: 90 + 0 }, OWNER).tiers).toEqual({ keepAllDays: 14, dailyUntilDays: 90 });
    expect(audits(fx, 'settings-changed')).toHaveLength(1);
  });

  it('never lets a stored value below the floors weaken history', () => {
    const fx = fixture();
    fx.db.prepare("INSERT INTO settings(key, value, updated_at) VALUES('history.tiers', '{\"keepAllDays\":1,\"dailyUntilDays\":2}', ?)").run('2026-06-01T00:00:00.000Z');
    expect(fx.history.getSettings()).toMatchObject({ tiers: { keepAllDays: 90, dailyUntilDays: 365 }, updatedAt: null });
    fx.db.prepare("UPDATE settings SET value = '[1,2]'").run();
    expect(fx.history.getSettings().tiers).toEqual({ keepAllDays: 90, dailyUntilDays: 365 });
  });
});

describe('history service: thinning (PD-165)', () => {
  const addSnapshot = (fx: Fixture, itemId: string, id: string, kind: string, daysAgo: number, hour = 0): void => {
    const at = new Date(fx.now() - daysAgo * MS_PER_DAY + hour * 3_600_000).toISOString();
    fx.db.prepare('INSERT INTO doc_snapshots(id, doc_id, item_id, seq, state, bytes, kind, created_at) VALUES(?, ?, ?, 0, ?, 0, ?, ?)').run(id, noteBodyDocId(itemId), itemId, new Uint8Array([0]), kind, at);
  };
  const ids = (fx: Fixture): string[] => (fx.db.prepare('SELECT id FROM doc_snapshots ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);

  it('keeps everything inside 90 days, one a day to a year, one a month after, and never a named or pre-restore snapshot', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    addSnapshot(fx, note.id, 'recent-a', 'idle', 10, 1);
    addSnapshot(fx, note.id, 'recent-b', 'idle', 10, 2);
    addSnapshot(fx, note.id, 'edge-a', 'idle', 90, 0);
    addSnapshot(fx, note.id, 'daily-old', 'idle', 120, 1);
    addSnapshot(fx, note.id, 'daily-new', 'idle', 120, 5);
    addSnapshot(fx, note.id, 'monthly-old', 'idle', 500, 0);
    addSnapshot(fx, note.id, 'monthly-new', 'idle', 499, 0);
    addSnapshot(fx, note.id, 'named', 'named', 800, 0);
    addSnapshot(fx, note.id, 'pre', 'pre-restore', 800, 1);
    addSnapshot(fx, note.id, 'base', 'restore-base', 800, 2);
    const result = fx.history.thin();
    expect(result).toMatchObject({ items: 1, snapshots: expect.any(Number) });
    expect(ids(fx)).toEqual(['base', 'daily-new', 'edge-a', 'monthly-new', 'named', 'pre', 'recent-a', 'recent-b']);
    expect(result.snapshots).toBe(2);
    expect(audits(fx, 'history-thinned')).toEqual([{ items: 1, snapshots: 2, revisions: 0 }]);
    // Idempotent: a second run removes and audits nothing.
    expect(fx.history.thin()).toEqual({ items: 1, snapshots: 0, revisions: 0 });
    expect(audits(fx, 'history-thinned')).toHaveLength(1);
  });

  it('thins metadata revisions like snapshots, keeps the current revision, and leaves attachments and blobs alone', () => {
    const fx = fixture();
    const file = fx.items.create({ type: 'file', title: 'F' }, OWNER);
    fx.db.prepare("INSERT INTO blobs(sha256, size, created_at, state) VALUES(?, 1, ?, 'ok')").run('a'.repeat(64), '2025-01-01T00:00:00.000Z');
    fx.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('att', ?, ?, 'f.txt', 'text/plain', 1, 'original', ?)").run(file.id, 'a'.repeat(64), '2025-01-01T00:00:00.000Z');
    const old = (revision: number, daysAgo: number, hour: number): void => {
      fx.db.prepare('INSERT OR REPLACE INTO item_revisions(item_id, revision, title, pinned, archived, trashed, created_at) VALUES(?, ?, ?, 0, 0, 0, ?)')
        .run(file.id, revision, `r${revision}`, new Date(fx.now() - daysAgo * MS_PER_DAY + hour * 3_600_000).toISOString());
    };
    fx.db.prepare('DELETE FROM item_revisions').run();
    old(1, 200, 1); old(2, 200, 6); old(3, 5, 0); old(4, 5, 1);
    const result = fx.history.thin();
    expect(result).toMatchObject({ snapshots: 0, revisions: 1 });
    expect((fx.db.prepare('SELECT revision FROM item_revisions ORDER BY revision').all() as Array<{ revision: number }>).map((r) => r.revision)).toEqual([2, 3, 4]);
    expect((fx.db.prepare('SELECT COUNT(*) AS n FROM attachments').get() as { n: number }).n).toBe(1);
    expect((fx.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as { n: number }).n).toBe(1);
  });

  it('applies the owner tiers, retroactively and never below the floors', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    addSnapshot(fx, note.id, 'x1', 'idle', 30, 1);
    addSnapshot(fx, note.id, 'x2', 'idle', 30, 2);
    expect(fx.history.thin().snapshots).toBe(0);
    fx.history.updateSettings({ keepAllDays: 14, dailyUntilDays: 90 }, OWNER);
    expect(fx.history.thin().snapshots).toBe(1);
    expect(ids(fx)).toEqual(['x2']);
  });

  it('skips items whose history is all inside the keep-all period without reading it', () => {
    const fx = fixture();
    const note = fx.items.create({ type: 'note', title: 'N' }, OWNER);
    addSnapshot(fx, note.id, 'fresh', 'idle', 1);
    expect(fx.history.thin()).toEqual({ items: 0, snapshots: 0, revisions: 0 });
  });
});
