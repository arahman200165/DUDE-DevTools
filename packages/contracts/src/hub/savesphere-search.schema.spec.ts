import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_SAVESPHERE_SEARCH_PATH, SAVESPHERE_SEARCH_DEGRADED_REASONS, SAVESPHERE_SEARCH_MAX_OFFSET, SAVESPHERE_SEARCH_MODES, SaveSphereSearchHeader, SaveSphereSearchHit, SaveSphereSearchQuery, SaveSphereSearchResponse } from './savesphere-search.schema.js';

const T = '2026-12-06T00:00:00.000Z';
const item = {
  id: 'i1', type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T, updatedAt: T,
  collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null,
};
const hit = { item, score: -2.5, titleRanges: [{ start: 0, end: 1 }], snippet: { blockId: 'b1', kind: 'paragraph', text: 'a needle', ranges: [{ start: 2, end: 8 }] } };

describe('SaveSphere search contract', () => {
  it('lives under the SaveSphere path', () => {
    expect(HUB_SAVESPHERE_SEARCH_PATH).toBe('/api/v1/savesphere/search');
  });

  it('takes a text query with optional filters, every value a string, and nothing else', () => {
    expect(Value.Check(SaveSphereSearchQuery, { q: 'needle' })).toBe(true);
    expect(Value.Check(SaveSphereSearchQuery, {
      q: 'a b', type: 'file', tag: 'x', collectionId: 'c1', includeDescendants: 'true', from: '2026-01-01', to: '2026-12-31T23:59:59Z', dateField: 'created', archived: 'any', trashed: 'false', limit: '50', offset: '500',
    })).toBe(true);
    for (const bad of [
      {}, { q: '' }, { q: 'x'.repeat(257) }, { q: 'a', type: 'secure-note' }, { q: 'a', type: 'folder' }, { q: 'a', limit: '0' }, { q: 'a', limit: '1000' }, { q: 'a', limit: 5 },
      { q: 'a', offset: '-1' }, { q: 'a', offset: '01' }, { q: 'a', archived: 'maybe' }, { q: 'a', trashed: true }, { q: 'a', dateField: 'due' }, { q: 'a', includeDescendants: 'yes' },
      { q: 'a', collectionId: 'has space' }, { q: 'a', extra: '1' },
    ]) expect(Value.Check(SaveSphereSearchQuery, bad), JSON.stringify(bad)).toBe(false);
    expect(SAVESPHERE_SEARCH_MAX_OFFSET).toBe(500);
  });

  it('describes a hit with structured highlights and no markup field, and refuses a malformed range', () => {
    expect(Value.Check(SaveSphereSearchHit, hit)).toBe(true);
    expect(Value.Check(SaveSphereSearchHit, { ...hit, snippet: null, titleRanges: [] })).toBe(true);
    for (const bad of [
      { titleRanges: [{ start: -1, end: 2 }] }, { titleRanges: [{ start: 0 }] }, { snippet: { ...hit.snippet, ranges: [{ start: 1.5, end: 3 }] } }, { snippet: { ...hit.snippet, text: undefined } },
      { snippet: { ...hit.snippet, kind: '' } }, { score: 'high' }, { item: { ...item, revision: 0 } },
    ]) expect(Value.Check(SaveSphereSearchHit, { ...hit, ...bad }), JSON.stringify(bad)).toBe(false);
  });

  it('pages with a next offset that is null on the last page', () => {
    expect(Value.Check(SaveSphereSearchResponse, { results: [hit], nextOffset: 20 })).toBe(true);
    expect(Value.Check(SaveSphereSearchResponse, { results: [], nextOffset: null })).toBe(true);
    for (const bad of [{ results: [hit] }, { results: [hit], nextOffset: 0 }, { results: [hit], nextOffset: '20' }, { nextOffset: null }]) expect(Value.Check(SaveSphereSearchResponse, bad), JSON.stringify(bad)).toBe(false);
  });

  it('takes an optional mode (Milestone 1029) and refuses an unknown one', () => {
    for (const mode of SAVESPHERE_SEARCH_MODES) expect(Value.Check(SaveSphereSearchQuery, { q: 'a', mode })).toBe(true);
    for (const bad of ['', 'vector', 'HYBRID', 1]) expect(Value.Check(SaveSphereSearchQuery, { q: 'a', mode: bad }), String(bad)).toBe(false);
  });

  it('carries an optional header and per-hit source, and stays valid without them (a replica answers neither)', () => {
    const header = { mode: 'hybrid', degraded: null, ftsHits: 12, vectorHits: 9, vectorCoverage: 0.97, timingMs: { fts: 40.5, embed: 120, vector: 80, total: 210 } };
    expect(Value.Check(SaveSphereSearchHeader, header)).toBe(true);
    for (const degraded of SAVESPHERE_SEARCH_DEGRADED_REASONS) expect(Value.Check(SaveSphereSearchHeader, { ...header, mode: 'fts', degraded, vectorCoverage: null }), degraded).toBe(true);
    for (const bad of [{ degraded: 'offline' }, { mode: 'vector' }, { ftsHits: -1 }, { vectorCoverage: 1.5 }, { timingMs: { fts: 1 } }]) expect(Value.Check(SaveSphereSearchHeader, { ...header, ...bad }), JSON.stringify(bad)).toBe(false);
    expect(Value.Check(SaveSphereSearchResponse, { results: [{ ...hit, matchedBy: 'both' }], nextOffset: null, header })).toBe(true);
    expect(Value.Check(SaveSphereSearchResponse, { results: [hit], nextOffset: null })).toBe(true);
    expect(Value.Check(SaveSphereSearchHit, { ...hit, matchedBy: 'neither' })).toBe(false);
  });
});

describe('a transcript passage in a search hit (Milestone 1030)', () => {
  const withSnippet = (extra: Record<string, unknown>) => ({ ...hit, snippet: { ...hit.snippet, kind: 'transcript', blockId: 't65-98.art1', attachmentId: 'att1', ...extra } });
  it('carries an optional start and end in milliseconds, and the old shape without them is still valid', () => {
    expect(Value.Check(SaveSphereSearchHit, withSnippet({ startMs: 65_000, endMs: 98_000 }))).toBe(true);
    expect(Value.Check(SaveSphereSearchHit, withSnippet({ startMs: 65_000 }))).toBe(true);
    expect(Value.Check(SaveSphereSearchHit, withSnippet({}))).toBe(true);
    expect(Value.Check(SaveSphereSearchHit, hit)).toBe(true);
  });
  it('refuses a negative or fractional time', () => {
    expect(Value.Check(SaveSphereSearchHit, withSnippet({ startMs: -1 }))).toBe(false);
    expect(Value.Check(SaveSphereSearchHit, withSnippet({ startMs: 1.5 }))).toBe(false);
    expect(Value.Check(SaveSphereSearchHit, withSnippet({ endMs: 'x' }))).toBe(false);
  });
});

