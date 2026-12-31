import { afterEach, describe, expect, it } from 'vitest';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from '../vectors/vectors-fixture.js';
import type { StoreHarness } from '../vectors/vectors-fixture.js';
import { createNearDuplicateFinder } from './near-duplicates.js';
import type { NearDuplicateStore } from './near-duplicates.js';
import { openOrganizeFixture } from './organize-fixture.js';
import type { OrganizeFixture } from './organize-fixture.js';

let f: OrganizeFixture | undefined;
let harness: StoreHarness | undefined;
afterEach(() => { f?.close(); f = undefined; harness?.cleanup(); harness = undefined; });

const unavailable: NearDuplicateStore = { available: () => false, open: () => false, modelMeta: () => null, entriesOfItem: () => [], vectorOf: () => undefined, knnBatch: async (queries) => queries.map(() => []) };

describe('near-duplicates without vectors', () => {
  it('answers empty with a reason when the vector library is unavailable, never calling a model', async () => {
    f = openOrganizeFixture({ vectors: unavailable });
    const id = f.makeNote();
    const result = await f.organize.service.nearDuplicates(id);
    expect(result).toMatchObject({ itemId: id, duplicates: [], reason: 'vectors-unavailable', mergeHint: { flow: 'merge-by-hand' } });
    expect(f.provider.calls).toHaveLength(0);
  });

  it('an unknown or trashed item is not found', async () => {
    f = openOrganizeFixture({ vectors: unavailable });
    await expect(f!.organize.service.nearDuplicates('nope')).rejects.toThrow();
  });

  it('a store with a model but no vectors for the item says not-embedded', async () => {
    f = openOrganizeFixture();
    const id = f.makeNote();
    const finder = createNearDuplicateFinder({ db: f.db, store: { ...unavailable, available: () => true, open: () => true, modelMeta: () => TEST_MODEL }, tagsOf: () => [] });
    expect(await finder.find(id)).toEqual({ duplicates: [], reason: 'not-embedded' });
  });
});

describe.skipIf(!realLibraryLoads)(`near-duplicates over the real vectors.db (${realLibraryLoads ? 'real library' : REAL_LIBRARY_SKIP_NOTE})`, () => {
  function setup() {
    harness = openStoreHarness();
    harness.store.open();
    harness.store.ensureModel(TEST_MODEL);
    f = openOrganizeFixture({ vectors: harness.store });
    const [a, b, c] = seededVectors(3);
    const near = Float32Array.from(a!, (x, i) => x + (i % 7 === 0 ? 0.0005 : 0));
    const put = (itemId: string, vector: Float32Array): void => { harness!.store.upsert([{ itemId, blockId: 'b0', seq: 0, chunk: 0, kind: 'paragraph', contentHash: `h-${itemId}`, vector }]); };
    return { a: a!, b: b!, c: c!, near, put };
  }

  it('finds the near-identical item, excluding itself, the unrelated one and the trash; the AI never merges', async () => {
    const { a, near, c, put } = setup();
    const x = f!.makeNote('Pad thai', 'one');
    const y = f!.makeNote('Pad thai', 'two');
    const z = f!.makeNote('Something else', 'three');
    const gone = f!.makeNote('Pad thai', 'four');
    put(x, a); put(y, near); put(z, c); put(gone, near);
    f!.items.trash(gone, f!.OWNER);
    const result = await f!.organize.service.nearDuplicates(x);
    expect(result.duplicates.map((d) => d.itemId)).toEqual([y]);
    expect(result.duplicates[0]).toMatchObject({ title: 'Pad thai', diff: { titleEqual: true } });
    expect(result.duplicates[0]!.similarity).toBeGreaterThan(0.92);
    expect(result.mergeHint.flow).toBe('merge-by-hand');
    // nothing was merged, deleted or edited
    expect(f!.item(x).trashedAt ?? null).toBeNull();
    expect(f!.item(y).trashedAt ?? null).toBeNull();
    expect(f!.provider.calls).toHaveLength(0);
  });

  it('a stored proposal carries the near-duplicates and the vault never appears among them', async () => {
    const { a, near, put } = setup();
    f!.answer.current = JSON.stringify({ title: { value: 'New', confidence: 0.9, reason: 'r' } });
    const x = f!.makeNote('Pad thai', 'one');
    const y = f!.makeNote('Pad thai again', 'two');
    const secret = f!.makeNote('Secret', 'three');
    f!.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(secret);
    put(x, a); put(y, near); put(secret, near);
    await f!.organizeNow(x);
    const view = (await f!.organize.service.forItem(x))!;
    expect(view.nearDuplicates.map((d) => d.itemId)).toEqual([y]);
    expect(view.mergeHint).toMatchObject({ flow: 'merge-by-hand' });
    expect(view.suggestionCount).toBe(1);
  });

  it('vectorOf returns the stored vector, dequantized', () => {
    const { a, put } = setup();
    put('item-x', a);
    const row = harness!.store.entriesOfItem('item-x')[0]!;
    const back = harness!.store.vectorOf(row.rowid)!;
    expect(back).toHaveLength(384);
    expect(Math.abs(back[0]! - a[0]!)).toBeLessThan(0.5 / 235.9 + 1e-6);
    expect(harness!.store.vectorOf(999_999)).toBeUndefined();
  });
});
