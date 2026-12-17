import { describe, expect, it } from 'vitest';
import {
  AUTO_APPLY_WARNING, EDIT_TAGS_MAX, NEVER_TAGS_MAX, acceptOutcomeText, acceptRequest, acceptableKinds, buildEdits, buildFieldRows, clampThreshold, confidenceBand, confidenceText, duplicateDiffText, duplicatesOf,
  editDraftFor, formatConfidence, meterPercent, neverTagsFor, organizeErrorText, organizeOutcome, pinRequest, rejectOutcomeText, rejectRequest, toggleAutoField, toggleNever, undoOutcomeText,
} from './organize-view';
import { proposalFixture } from './testing/organize-fixtures';

describe('confidence wording', () => {
  it('formats a percentage and bands it, clamping nonsense to a safe value', () => {
    expect(formatConfidence(0.925)).toBe('93%');
    expect(formatConfidence(Number.NaN)).toBe('0%');
    expect(formatConfidence(7)).toBe('100%');
    expect(confidenceBand(0.85)).toBe('high');
    expect(confidenceBand(0.84)).toBe('medium');
    expect(confidenceBand(0.6)).toBe('medium');
    expect(confidenceBand(0.59)).toBe('low');
    expect(confidenceBand(-1)).toBe('low');
  });

  it('always words the band as well as the number, and meters in whole percent', () => {
    expect(confidenceText(0.92)).toBe('High confidence, 92%');
    expect(confidenceText(0.4)).toBe('Low confidence, 40%');
    expect(meterPercent(0.555)).toBe(56);
    expect(meterPercent(2)).toBe(100);
  });
});

describe('buildFieldRows', () => {
  it('lists the fields in display order with the proposed values as plain text, new tags marked and the least sure entry setting the field confidence', () => {
    const rows = buildFieldRows(proposalFixture());
    expect(rows.map((r) => r.kind)).toEqual(['title', 'type_id', 'tags', 'notebook', 'links', 'properties']);
    const tags = rows.find((r) => r.kind === 'tags')!;
    expect(tags.entries.map((e) => [e.text, e.isNew])).toEqual([['planning', false], ['q1-okrs', true]]);
    expect(tags.confidence).toBe(0.55);
    expect(rows.find((r) => r.kind === 'type_id')!.entries[0]!.text).toBe('Meeting');
    expect(rows.find((r) => r.kind === 'links')!.entries[0]!.text).toBe('Related: Roadmap');
    expect(rows.find((r) => r.kind === 'properties')!.entries[0]!.text).toBe('Due: Friday');
    expect(rows.filter((r) => r.editable).map((r) => r.kind)).toEqual(['title', 'tags', 'notebook']);
  });

  it('marks a notebook that does not exist yet as new, and words a missing label without showing an id', () => {
    const rows = buildFieldRows(proposalFixture({ fields: { notebook: { newName: 'Reading list', confidence: 0.9, reason: 'r' }, typeId: { value: 'type-secret-id', confidence: 0.9, reason: 'r' } } }));
    expect(rows.find((r) => r.kind === 'notebook')!.entries[0]).toMatchObject({ text: 'Reading list', isNew: true });
    expect(rows.find((r) => r.kind === 'type_id')!.entries[0]!.text).toBe('Another type');
  });

  it('shows a pinned field as pinned and leaves it out of Accept all, skips decided fields, and leaves out kinds with nothing suggested', () => {
    const rows = buildFieldRows(proposalFixture({ pins: { title: true, destination: true }, decidedFields: ['type_id'] }));
    expect(rows.find((r) => r.kind === 'title')!.pinned).toBe('title');
    expect(rows.find((r) => r.kind === 'notebook')!.pinned).toBe('destination');
    expect(rows.find((r) => r.kind === 'tags')!.pinned).toBeNull();
    expect(rows.some((r) => r.kind === 'type_id')).toBe(false);
    expect(acceptableKinds(rows)).toEqual(['tags', 'links', 'properties']);
    expect(buildFieldRows(proposalFixture({ fields: {} }))).toEqual([]);
  });

  it('returns hostile text unchanged as text (rendering it is the template\'s interpolation, never HTML)', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const rows = buildFieldRows(proposalFixture({ fields: { title: { value: hostile, confidence: 0.9, reason: hostile } } }));
    expect(rows[0]!.entries[0]).toMatchObject({ text: hostile, reason: hostile });
  });
});

describe('payloads', () => {
  it('accepts exactly the named kinds, once each, with the owner\'s edits when there are some', () => {
    expect(acceptRequest(['title', 'tags', 'title'])).toEqual({ fields: ['title', 'tags'] });
    expect(acceptRequest(['title'], { title: 'Mine' })).toEqual({ fields: ['title'], edits: { title: 'Mine' } });
  });

  it('builds a title edit, trimming and refusing an empty or over-long one in words', () => {
    expect(buildEdits('title', { title: '  New title  ' })).toEqual({ ok: true, edits: { title: 'New title' } });
    expect(buildEdits('title', { title: '   ' })).toMatchObject({ ok: false });
    expect(buildEdits('title', { title: 'x'.repeat(301) })).toMatchObject({ ok: false });
  });

  it('builds a tag edit from comma or line separated names, de-duplicated, with the limits as messages', () => {
    expect(buildEdits('tags', { tagsText: '#a, b\nb, c ' })).toEqual({ ok: true, edits: { tags: ['a', 'b', 'c'] } });
    expect(buildEdits('tags', { tagsText: ' , ' })).toMatchObject({ ok: false });
    expect(buildEdits('tags', { tagsText: Array.from({ length: EDIT_TAGS_MAX + 1 }, (_, i) => `t${i}`).join(',') })).toMatchObject({ ok: false });
    expect(buildEdits('tags', { tagsText: 'x'.repeat(65) })).toMatchObject({ ok: false });
  });

  it('builds a notebook edit from a chosen notebook or a new name, and nothing for a field that has no editor', () => {
    expect(buildEdits('notebook', { collectionId: 'col-1', newCollectionName: 'ignored' })).toEqual({ ok: true, edits: { collectionId: 'col-1' } });
    expect(buildEdits('notebook', { collectionId: '', newCollectionName: ' Reading ' })).toEqual({ ok: true, edits: { newCollectionName: 'Reading' } });
    expect(buildEdits('notebook', { collectionId: '', newCollectionName: '' })).toMatchObject({ ok: false });
    expect(buildEdits('links', {})).toMatchObject({ ok: false });
  });

  it('opens each editor with the suggested value', () => {
    const rows = buildFieldRows(proposalFixture());
    expect(editDraftFor(rows[0]!)).toEqual({ title: 'Quarterly planning notes' });
    expect(editDraftFor(rows.find((r) => r.kind === 'tags')!)).toEqual({ tagsText: 'planning, q1-okrs' });
    expect(editDraftFor(rows.find((r) => r.kind === 'notebook')!)).toEqual({ collectionId: '', newCollectionName: '' });
  });

  it('collects never-suggest tags only for rejected tags that were shown, within the limit', () => {
    const rows = buildFieldRows(proposalFixture());
    let chosen: ReadonlySet<string> = new Set();
    chosen = toggleNever(chosen, 'q1-okrs');
    chosen = toggleNever(chosen, 'not-shown');
    expect([...chosen]).toEqual(['q1-okrs', 'not-shown']);
    expect(neverTagsFor(rows, ['tags'], chosen)).toEqual(['q1-okrs']);
    expect(neverTagsFor(rows, ['title'], chosen)).toEqual([]);
    expect([...toggleNever(chosen, 'q1-okrs')]).toEqual(['not-shown']);
    const many = new Set(Array.from({ length: 40 }, (_, i) => `t${i}`));
    const manyRows = buildFieldRows(proposalFixture({ fields: { tags: { values: [...many].map((name) => ({ name, isNew: false, confidence: 0.9, reason: 'r' })).slice(0, 12) } } }));
    expect(neverTagsFor(manyRows, ['tags'], many).length).toBeLessThanOrEqual(NEVER_TAGS_MAX);
    expect(rejectRequest(['tags', 'title'], ['q1-okrs'])).toEqual({ fields: ['tags', 'title'], neverSuggestTags: ['q1-okrs'] });
    expect(rejectRequest(['title'], [])).toEqual({ fields: ['title'] });
  });

  it('pins one more field at a time, never builds an unpin and says nothing is to do for one already pinned', () => {
    expect(pinRequest(undefined, 'title')).toEqual({ pins: { title: true } });
    expect(pinRequest({ title: true }, 'tags')).toEqual({ pins: { title: true, tags: true } });
    expect(pinRequest({ title: true }, 'title')).toBeNull();
  });
});

describe('outcomes in words', () => {
  it('says what an accept applied, that it is an "AI" revision that can be undone, and what was left alone and why', () => {
    const text = acceptOutcomeText({
      proposalId: 'p', itemId: 'i', mode: 'suggest', revisionId: 'r1', status: 'applied',
      applied: [{ field: 'title', detail: 'x', confidence: 0.9, reason: 'r' }, { field: 'tags', detail: '2 tags', confidence: 0.9, reason: 'r' }, { field: 'tags', detail: '1', confidence: 0.9, reason: 'r' }],
      skipped: [{ field: 'notebook', reason: 'pinned' }, { field: 'links', reason: 'unknown-item' }],
    });
    expect(text).toContain('Applied title, tags.');
    expect(text).toContain('"AI" revision');
    expect(text).toContain('notebook (pinned, so the AI leaves it alone)');
    expect(text).toContain('links (that item no longer exists)');
    expect(acceptOutcomeText({ proposalId: 'p', itemId: 'i', mode: 'suggest', revisionId: null, status: 'open', applied: [], skipped: [] })).toBe('Nothing was applied.');
  });

  it('words a rejection, an undo and the organize request outcomes', () => {
    expect(rejectOutcomeText({ proposalId: 'p', itemId: 'i', rejected: ['title', 'tags'], pinned: ['title', 'tags'], blockedTags: 2, status: 'rejected' })).toBe('Rejected title, tags. The AI will not change the title, tags of this item again. 2 tags will not be suggested again.');
    expect(undoOutcomeText({ proposalId: 'p', itemId: 'i', restored: 2, skipped: 1, pinned: ['title'], status: 'open' })).toContain('Undone: 2 parts put back, 1 left alone because you changed it since.');
    expect(organizeOutcome({ itemId: 'i', queued: true }).link).toBeNull();
    expect(organizeOutcome({ itemId: 'i', queued: false, reason: 'task-disabled' })).toMatchObject({ link: 'settings' });
    expect(organizeOutcome({ itemId: 'i', queued: false, reason: 'paused' })).toMatchObject({ link: 'processing' });
    expect(organizeOutcome({ itemId: 'i', queued: false, reason: 'engine-missing' }).text).toContain('No provider is configured');
    expect(organizeOutcome({ itemId: 'i', queued: false, reason: 'already-queued' }).link).toBeNull();
    expect(organizeErrorText('stale-proposal')).toContain('Refresh');
    expect(organizeErrorText('proposal-decided')).not.toBeNull();
    expect(organizeErrorText('nope')).toBeNull();
  });
});

describe('near-duplicates', () => {
  const dup = { itemId: 'item-2', title: 'Quarterly plan', similarity: 0.93, reason: 'Nearly the same text.', diff: { titleEqual: false, sameTags: true, sameSourceUrl: true } };

  it('words the small diff and prefers the proposal\'s own near-duplicates, else the route\'s', () => {
    expect(duplicateDiffText(dup)).toBe('Has the same tags, the same source address.');
    expect(duplicateDiffText({ ...dup, diff: undefined })).toContain('differ');
    const hint = { flow: 'merge-by-hand' as const, copy: 'Open it and merge by hand.' };
    expect(duplicatesOf(proposalFixture({ nearDuplicates: [dup], mergeHint: hint }), null)).toEqual({ duplicates: [dup], hint });
    expect(duplicatesOf(null, { itemId: 'item-1', duplicates: [dup], mergeHint: hint })).toEqual({ duplicates: [dup], hint });
    expect(duplicatesOf(null, null)).toEqual({ duplicates: [], hint: null });
  });
});

describe('quick settings helpers', () => {
  it('clamps a threshold to 0.5-0.99 in whole percent and falls back to 0.85', () => {
    expect(clampThreshold(0.123)).toBe(0.5);
    expect(clampThreshold(5)).toBe(0.99);
    expect(clampThreshold(0.874)).toBe(0.87);
    expect(clampThreshold(Number.NaN)).toBe(0.85);
  });

  it('switches an automatic field on or off in display order, without repeats, and never offers links', () => {
    expect(toggleAutoField([], 'tags', true)).toEqual(['tags']);
    expect(toggleAutoField(['tags'], 'title', true)).toEqual(['title', 'tags']);
    expect(toggleAutoField(['title', 'tags'], 'tags', false)).toEqual(['title']);
    expect(toggleAutoField(['tags'], 'tags', true)).toEqual(['tags']);
    expect(AUTO_APPLY_WARNING).toBe('Applied only to inbox items you have not edited, above the threshold.');
  });
});
