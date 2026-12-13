import { afterEach, describe, expect, it } from 'vitest';
import { bytesOf, feedEntry, hubItem, makeReplica } from './replica-fixtures.js';

/**
 * The vault-leak suite's replica half for handwriting (32-SS4, Milestone 975, PD-224, PD-232, PD-236): a vault item never gets a document, a derived `ink` passage or an FTS hit on the desktop replica,
 * whatever the renderer (or a hostile one) sends through the derived-update path. The Hub never feeds a vault item (the Hub-side cases live in `vault-leak.suite.spec.ts`); this proves the replica
 * refuses one anyway.
 */
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
const setup = (): ReturnType<typeof makeReplica> => { const made = makeReplica(); closers.push(made.close); return made; };
const MARK = 'vaultinkmarker';
const ink = (blockId = 'ink1', text = `${MARK} handwriting`) => ({ blockId, kind: 'ink', text });
const VAULT_TYPES = ['credential', 'secure-note', 'id-record'] as const;
const vaultItem = (id: string, type: (typeof VAULT_TYPES)[number]): ReturnType<typeof hubItem> => ({ ...hubItem(id), type } as unknown as ReturnType<typeof hubItem>);
const page = (ids: string[]) => ({ entries: ids.map((id, i) => feedEntry(i + 1, 'item', id)), nextSeq: ids.length, headSeq: ids.length });

describe('desktop replica: handwriting and the vault', () => {
  it('refuses every vault type in a feed page, stores no row, and finds nothing of it by search or by document', () => {
    const { replica } = setup();
    const items = [hubItem('ok'), ...VAULT_TYPES.map((type) => vaultItem(`v-${type}`, type))];
    const applied = replica.applyFeedPage(page(items.map((i) => i.id)), { items });
    expect(applied.refusedVault).toBe(VAULT_TYPES.length);
    for (const type of VAULT_TYPES) {
      const id = `v-${type}`;
      expect(replica.getItem(id)).toBeNull();
      expect(() => replica.appendLocalUpdate(id, bytesOf(1), { derived: { passages: [ink()], links: [] } })).toThrow(expect.objectContaining({ code: 'unknown-item' }));
      expect(() => replica.replaceDerived(id, { passages: [ink()], links: [] })).toThrow(expect.objectContaining({ code: 'unknown-item' }));
      // The document id form of the reference (`note-body:<id>`) is refused the same way.
      expect(() => replica.appendLocalUpdate(`note-body:${id}`, bytesOf(1), { derived: { passages: [ink()], links: [] } })).toThrow(expect.objectContaining({ code: 'unknown-item' }));
      expect(replica.materializeDoc(id)).toBeNull();
      // The canvas doc id (Milestone 994) and its derived passages are refused the same way: a vault item has no canvas document and no `ink` passage.
      expect(() => replica.appendLocalUpdate(`canvas:${id}`, bytesOf(1), { derived: { passages: [ink()], links: [] } })).toThrow(expect.objectContaining({ code: 'unknown-item' }));
      expect(() => replica.replaceDerived(`canvas:${id}`, { passages: [ink()], links: [] })).toThrow(expect.objectContaining({ code: 'unknown-item' }));
      expect(replica.materializeDoc(`canvas:${id}`)).toBeNull();
    }
    expect(replica.search(MARK).results).toEqual([]);
    expect(replica.outbox().docUpdates.pending).toBe(0);
    expect(replica.search('Item').results.map((r) => r.item.id)).toEqual(['ok']);
  });

  it('an ordinary note keeps its ink passage and finds it, while the same text sent for a vault id changes nothing (positive control)', () => {
    const { replica } = setup();
    const items = [hubItem('a'), vaultItem('v1', 'secure-note')];
    replica.applyFeedPage(page(['a', 'v1']), { items });
    replica.appendLocalUpdate('a', bytesOf(1), { derived: { passages: [ink('ink1', 'quokka itinerary')], links: [] } });
    expect(replica.search('quokka').results[0]?.snippet).toMatchObject({ blockId: 'ink1', kind: 'ink' });
    expect(() => replica.replaceDerived('v1', { passages: [ink('ink1', 'quokka itinerary')], links: [] })).toThrow(expect.objectContaining({ code: 'unknown-item' }));
    expect(replica.search('quokka').results.map((r) => r.item.id)).toEqual(['a']);
  });

  it('an item the Hub later re-sends as a vault type is refused: the stored note keeps its type and no vault type ever replaces it', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['a']), { items: [hubItem('a')] });
    replica.appendLocalUpdate('a', bytesOf(1), { derived: { passages: [ink('ink1', 'plainhandwriting')], links: [] } });
    const moved = replica.applyFeedPage({ entries: [feedEntry(2, 'item', 'a', 'upsert', 2)], nextSeq: 2, headSeq: 2 }, { items: [{ ...vaultItem('a', 'secure-note'), revision: 2 }] });
    expect(moved.refusedVault).toBe(1);
    expect(replica.getItem('a')?.type).toBe('note');
    // The device never holds vault content, so whatever it still has under that id is what an ordinary item had; a vault-typed query is refused outright.
    expect(() => replica.search('plainhandwriting', { type: 'secure-note' as 'note' })).toThrow(expect.objectContaining({ code: 'vault-type' }));
    expect(() => replica.listItems({ type: 'credential' as 'note' })).toThrow(expect.objectContaining({ code: 'vault-type' }));
  });

  it('a derived ink passage of an ordinary note is bounded: oversize text is skipped and too many passages are refused', () => {
    const { replica } = setup();
    replica.applyFeedPage(page(['a']), { items: [hubItem('a')] });
    replica.appendLocalUpdate('a', bytesOf(1), { derived: { passages: [ink('big', 'x'.repeat(64 * 1024 + 1)), ink('empty', ''), ink('fine', 'kept words')], links: [] } });
    expect(replica.search('kept').results).toHaveLength(1);
    expect(() => replica.replaceDerived('a', { passages: new Array(10_001).fill(ink()), links: [] })).toThrow(expect.objectContaining({ code: 'limit' }));
  });
});
