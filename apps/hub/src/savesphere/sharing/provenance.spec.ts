import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { contentFragment } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { transaction } from '@dude-devtools/sqlite-store';
import { addParagraph, docFixture, replica } from '../docs/doc-test-helpers.js';
import type { DocFixture } from '../docs/doc-test-helpers.js';
import { replaceDerivedPassages } from '../processing/derived-passages.js';
import { treatAsMine } from './provenance.js';

/** Which content guests wrote (32-SS6, Milestone 1076, PD-280): the real doc store, materializer and `savesphere.db`. */
const id = (n: number): string => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const NOTE = id(1);
const OTHER = id(2);
const SECRET = 'the guest secret sentence about herons';
const at = '2026-12-30T00:00:00.000Z';

describe('guest provenance', () => {
  let f: DocFixture;
  beforeEach(() => {
    f = docFixture();
    f.note(NOTE);
    f.note(OTHER);
    share('s-read', 'read');
  });
  afterEach(() => f.close());

  function share(shareId: string, policy: string, guest = 'g1'): void {
    f.db.prepare("INSERT INTO shares(id, target_kind, item_id, capabilities, ai_policy, created_at, updated_at) VALUES(?, 'item', ?, '[]', ?, ?, ?)").run(shareId, NOTE, policy, at, at);
    f.db.prepare('INSERT INTO share_members(share_id, guest_id, added_at) VALUES(?, ?, ?)').run(shareId, guest, at);
  }
  const current = (item: string): Uint8Array => f.store.diffSince(item, Y.encodeStateVector(new Y.Doc()));

  function write(item: string, guest: boolean, edit: (fragment: Y.XmlFragment) => void): void {
    const client = replica(current(item));
    for (const update of client.edit(edit)) {
      f.store.applyUpdate(item, update, null, guest ? { guest: { guestId: 'g1', clients: [client.doc.clientID], typedTitles: [] } } : {});
    }
    f.store.materializer.run(item);
  }
  const textOf = (fragment: Y.XmlFragment, index: number): Y.XmlText => (fragment.get(index) as Y.XmlElement).get(0) as Y.XmlText;
  const classes = (item: string): Record<string, number> =>
    Object.fromEntries((f.db.prepare('SELECT block_id, ai_class FROM doc_blocks WHERE item_id = ?').all(item) as Array<{ block_id: string; ai_class: number }>).map((r) => [r.block_id, r.ai_class]));

  it('marks the passage a guest typed in, keystroke by keystroke, until none of it is left', () => {
    write(NOTE, false, (x) => { addParagraph(x, 'mine', 'an owner paragraph'); addParagraph(x, 'theirs', 'owner start '); });
    for (const letter of 'xyz') write(NOTE, true, (x) => { const t = textOf(x, 1); t.insert(t.length, letter); });
    expect(classes(NOTE)).toEqual({ mine: 0, theirs: 1 });
    // Survives another pass and a re-encoded state.
    write(NOTE, false, (x) => { textOf(x, 0).insert(0, '! '); });
    expect(classes(NOTE)).toEqual({ mine: 0, theirs: 1 });
    write(NOTE, false, (x) => { const t = textOf(x, 1); t.delete(t.length - 3, 3); });
    expect(classes(NOTE)).toEqual({ mine: 0, theirs: 0 });
  });

  it('follows the strictest share and a later policy change', () => {
    share('s-full', 'full');
    write(NOTE, true, (x) => { addParagraph(x, 'theirs', SECRET); });
    expect(classes(NOTE)).toEqual({ theirs: 1 });
    f.db.prepare("UPDATE shares SET ai_policy = 'excluded' WHERE id = 's-full'").run();
    expect(classes(NOTE)).toEqual({ theirs: 2 });
    f.db.prepare("UPDATE shares SET ai_policy = 'full'").run();
    expect(classes(NOTE)).toEqual({ theirs: 0 });
    // A deleted share leaves its policy behind.
    f.db.prepare("UPDATE shares SET ai_policy = 'excluded' WHERE id = 's-read'").run();
    f.db.prepare('DELETE FROM shares').run();
    write(NOTE, false, (x) => { addParagraph(x, 'mine', 'owner'); });
    expect(classes(NOTE)).toEqual({ theirs: 2, mine: 0 });
  });

  it('finds a verbatim copy in another note, but not a phrase the owner had written before', () => {
    write(OTHER, false, (x) => { addParagraph(x, 'o', 'we meet at the meeting on tuesday'); });
    write(NOTE, true, (x) => { addParagraph(x, 'theirs', SECRET); addParagraph(x, 'common', 'at the meeting on'); });
    write(OTHER, false, (x) => { addParagraph(x, 'copy', `quoting: ${SECRET.slice(4, 24)} end`); });
    expect(classes(OTHER)).toEqual({ o: 0, copy: 1 });
  });

  it('keeps the mark on a short piece the owner splits into a new block', () => {
    write(NOTE, true, (x) => { addParagraph(x, 'theirs', 'abc defgh'); });
    write(NOTE, false, (x) => { textOf(x, 0).delete(4, 5); addParagraph(x, 'split', 'defgh'); });
    expect(classes(NOTE)).toEqual({ theirs: 1, split: 1 });
  });

  it('inherits recognized handwriting from the stroke', () => {
    const plain = (): Y.Doc => { const doc = new Y.Doc(); Y.applyUpdate(doc, current(NOTE)); return doc; };
    const client = { doc: plain() };
    const before = Y.encodeStateVector(client.doc);
    client.doc.transact(() => {
      const block = new Y.XmlElement('inkBlock');
      contentFragment(client.doc).insert(0, [block]);
      block.setAttribute('blockId', 'ink1');
      new InkStore(client.doc, { container: 'ink:ink1' }).add({ id: 's1', tool: 'pen', brush: 'marker', size: 2, color: 'auto', startTime: 100, points: [{ x: 1, y: 1, t: 0, pressure: 0.5, tilt: 0, orientation: 0 }, { x: 2, y: 2, t: 1, pressure: 0.5, tilt: 0, orientation: 0 }] } as never);
    });
    f.store.applyUpdate(NOTE, Y.encodeStateAsUpdate(client.doc, before), null, { guest: { guestId: 'g1', clients: [client.doc.clientID], typedTitles: [] } });
    const records = plain();
    const vector = Y.encodeStateVector(records);
    const strokeIds = [...records.getMap('ink:ink1').keys()];
    const source = records.getMap('ink:ink1').size === 1 ? 'device' : 'none';
    for (const [key, value] of Object.entries({ engine: 'e', engineVersion: '1', language: 'en', strokeHash: '0'.repeat(16), recognizedAt: 1, source, lines: [{ text: 'handwritten words', strokeIds }] })) records.getMap('inktext:ink1').set(key, value);
    f.store.applyUpdate(NOTE, Y.encodeStateAsUpdate(records, vector), null);
    f.store.materializer.run(NOTE);
    expect(classes(NOTE)).toEqual({ ink1: 1 });
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM guest_prints WHERE kind = 'stroke'").get()).toEqual({ n: 1 });
  });

  it('gives extracted text the mark of the attachment it came from', () => {
    f.db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, ?)').run('a'.repeat(64), at);
    f.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at, guest_id, guest_shares) VALUES('att', ?, ?, 'a.pdf', 'application/pdf', 1, 'attachment', ?, 'g1', '[\"s-read\"]')")
      .run(NOTE, 'a'.repeat(64), at);
    f.db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) VALUES('art', ?, 'snapshot', ?, 'p', '1', '', 'ok', ?)").run(NOTE, 'a'.repeat(64), at);
    transaction(f.db, () => replaceDerivedPassages(f.db, NOTE, 'art', ['text read from the file']));
    expect(classes(NOTE)).toEqual({ art: 1 });
    expect(transaction(f.db, () => treatAsMine(f.db, { kind: 'block', itemId: NOTE, blockId: 'art' }))).toBe(true);
    expect(classes(NOTE)).toEqual({ art: 0 });
  });

  it('"Treat as mine" clears one block and its copies', () => {
    write(NOTE, true, (x) => { addParagraph(x, 'one', SECRET); addParagraph(x, 'two', 'a second guest sentence entirely'); });
    write(OTHER, false, (x) => { addParagraph(x, 'copy', SECRET); });
    expect(classes(OTHER)).toEqual({ copy: 1 });
    expect(transaction(f.db, () => treatAsMine(f.db, { kind: 'block', itemId: NOTE, blockId: 'one' }))).toBe(true);
    expect(classes(NOTE)).toEqual({ one: 0, two: 1 });
    expect(classes(OTHER)).toEqual({ copy: 0 });
    expect(transaction(f.db, () => treatAsMine(f.db, { kind: 'item', itemId: NOTE }))).toBe(true);
    expect(classes(NOTE)).toEqual({ one: 0, two: 0 });
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM guest_ranges').get()).toEqual({ n: 0 });
    expect(treatAsMine(f.db, { kind: 'block', itemId: NOTE, blockId: 'nope' })).toBe(false);
  });

  it('takes a very large paste in bounded time and statements, and still finds a copy of part of it (Milestone 1077)', () => {
    let seed = 7;
    const word = (): string => Array.from({ length: 6 }, () => 'abcdefghijklmnopqrstuvwxyz'[(seed = (seed * 48271) % 2147483647) % 26]).join('');
    const paste = Array.from({ length: 29_000 }, word).join(' ');
    expect(paste.length).toBeGreaterThan(200_000);
    write(OTHER, false, (x) => { addParagraph(x, 'o', 'an owner paragraph already here'); });
    let statements = 0;
    const prepare = f.db.prepare.bind(f.db);
    f.db.prepare = ((sql: string) => {
      const statement = prepare(sql);
      return new Proxy(statement, { get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => { if (key === 'run' || key === 'get' || key === 'all') statements += 1; return (value as (...a: unknown[]) => unknown).apply(target, args); };
      } });
    }) as typeof f.db.prepare;
    const from = Date.now();
    try {
      write(NOTE, true, (x) => { addParagraph(x, 'theirs', paste); });
    } finally {
      f.db.prepare = prepare;
    }
    // One statement per 16-character window would be some 200,000.
    expect(statements).toBeLessThan(1_500);
    // A backstop only (the statement count is the bound): a Windows CI runner has taken 16.6 s.
    expect(Date.now() - from).toBeLessThan(45_000);
    expect(classes(NOTE)).toEqual({ theirs: 1 });
    write(OTHER, false, (x) => { addParagraph(x, 'copy', `quoting: ${paste.slice(150_000, 150_018)} end`); });
    expect(classes(OTHER)).toEqual({ o: 0, copy: 1 });
  }, 120_000);

  it('bounds the search for moved guest text when one update removes many pieces and inserts a lot (Milestone 1077)', () => {
    write(NOTE, true, (x) => { addParagraph(x, 'theirs', 'a'.repeat(3_000)); });
    const from = Date.now();
    write(NOTE, false, (x) => {
      const t = textOf(x, 0);
      for (let i = t.length - 1; i > 0; i -= 2) t.delete(i, 1);
      addParagraph(x, 'moved', 'a'.repeat(100_000));
    });
    expect(Date.now() - from).toBeLessThan(15_000);
    expect(classes(NOTE)).toEqual({ theirs: 1, moved: 1 });
  }, 120_000);

  it('carries the record to a conflict copy', () => {
    write(NOTE, true, (x) => { addParagraph(x, 'theirs', 'tiny'); });
    const copy = id(3);
    f.note(copy);
    f.store.copyDoc(NOTE, copy);
    f.store.materializer.run(copy);
    expect(classes(copy)).toEqual({ theirs: 1 });
  });
});
