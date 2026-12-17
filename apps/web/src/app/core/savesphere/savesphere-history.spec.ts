import { describe, expect, it } from 'vitest';
import { checkHistoryDays, compareEnds, describeComparison, describeEnd, describeRestore, draftOf, groupVersionsByDay, toDiffRows, toggleSelection, toVersionRow } from './savesphere-history';
import { historySettings, version } from './testing/fake-savesphere-port';

const NOW = Date.parse('2026-12-06T15:00:00.000Z');
const at = (id: string, createdAt: string, overrides = {}) => version(id, { createdAt, ...overrides });

describe('toVersionRow', () => {
  it('labels each kind and carries the size of a document snapshot or the revision of a metadata version', () => {
    expect(toVersionRow(at('doc.a', '2026-12-06T14:05:00.000Z', { kind: 'idle', bytes: 2048 }), 'UTC')).toMatchObject({ kindLabel: 'Idle snapshot', time: '14:05', detail: '2.0 KiB', label: null });
    expect(toVersionRow(at('doc.b', '2026-12-06T14:05:00.000Z', { kind: 'named', label: 'Before the rewrite' }), 'UTC')).toMatchObject({ kindLabel: 'Manual snapshot', label: 'Before the rewrite' });
    expect(toVersionRow(at('doc.c', '2026-12-06T14:05:00.000Z', { kind: 'pre-restore' }), 'UTC').kindLabel).toBe('Pre-restore snapshot');
    expect(toVersionRow(at('meta.4', '2026-12-06T14:05:00.000Z', { revision: 4 }), 'UTC')).toMatchObject({ kindLabel: 'Metadata revision', detail: 'revision 4', source: 'metadata' });
  });

  it('shows who made a metadata version an applied AI organization proposal made, and nobody for the owner\'s own', () => {
    const ai = toVersionRow(at('meta.5', '2026-12-06T14:05:00.000Z', { revision: 5, actor: 'ai' }), 'UTC');
    expect(ai).toMatchObject({ kindLabel: 'Metadata revision', actorLabel: 'AI organization' });
    expect(ai.name).toBe('Metadata revision, AI organization, Sun, Dec 6, 2026 14:05');
    expect(toVersionRow(at('meta.4', '2026-12-06T14:05:00.000Z', { revision: 4 }), 'UTC').actorLabel).toBeNull();
  });

  it('puts the kind, the label and the date in the accessible name, and tolerates an unparsable instant', () => {
    const row = toVersionRow(at('doc.b', '2026-12-06T14:05:00.000Z', { kind: 'named', label: 'Draft' }), 'UTC');
    expect(row.name).toBe('Manual snapshot Draft, Sun, Dec 6, 2026 14:05');
    expect(toVersionRow(at('doc.x', 'not a date'), 'UTC')).toMatchObject({ time: 'not a date' });
  });
});

describe('groupVersionsByDay', () => {
  it('groups newest first by calendar day with Today and Yesterday headings and keeps order', () => {
    const groups = groupVersionsByDay([
      at('doc.1', '2026-12-06T14:00:00.000Z'), at('doc.2', '2026-12-06T09:00:00.000Z'),
      at('meta.3', '2026-12-05T23:30:00.000Z'), at('doc.4', '2026-12-01T10:00:00.000Z'),
    ], NOW, 'UTC');
    expect(groups.map((g) => [g.day, g.heading, g.versions.map((v) => v.id)])).toEqual([
      ['2026-12-06', 'Today', ['doc.1', 'doc.2']], ['2026-12-05', 'Yesterday', ['meta.3']], ['2026-12-01', 'Tue, Dec 1, 2026', ['doc.4']],
    ]);
  });

  it('splits the day at the zone boundary and is empty for no versions', () => {
    const late = at('doc.1', '2026-12-06T23:30:00.000Z');
    expect(groupVersionsByDay([late], NOW, 'UTC')[0].day).toBe('2026-12-06');
    expect(groupVersionsByDay([late], NOW, 'Asia/Tokyo')[0].day).toBe('2026-12-07');
    expect(groupVersionsByDay([], NOW, 'UTC')).toEqual([]);
  });
});

describe('picking versions to compare', () => {
  const list = [at('doc.new', '2026-12-06T14:00:00.000Z'), at('meta.5', '2026-12-06T13:00:00.000Z'), at('doc.mid', '2026-12-05T10:00:00.000Z'), at('doc.old', '2026-12-01T10:00:00.000Z')];

  it('toggles, keeps at most two and drops the older pick for a third', () => {
    let selected: readonly string[] = [];
    selected = toggleSelection(selected, 'doc.old', list);
    selected = toggleSelection(selected, 'doc.new', list);
    expect(selected).toEqual(['doc.old', 'doc.new']);
    expect(toggleSelection(selected, 'doc.mid', list)).toEqual(['doc.new', 'doc.mid']);
    expect(toggleSelection(selected, 'doc.old', list)).toEqual(['doc.new']);
    expect(toggleSelection(selected, 'doc.unknown', list)).toEqual(selected);
  });

  it('starts over when the pick is of the other source (document with document, metadata with metadata)', () => {
    expect(toggleSelection(['doc.old'], 'meta.5', list)).toEqual(['meta.5']);
    expect(toggleSelection(['doc.old', 'doc.mid'], 'meta.5', list)).toEqual(['meta.5']);
  });

  it('compares one pick with the current state and two older to newer whatever the click order', () => {
    expect(compareEnds([], list)).toBeNull();
    expect(compareEnds(['doc.mid'], list)).toEqual({ from: 'doc.mid', to: 'current' });
    expect(compareEnds(['doc.new', 'doc.old'], list)).toEqual({ from: 'doc.old', to: 'doc.new' });
    expect(compareEnds(['doc.old', 'doc.new'], list)).toEqual({ from: 'doc.old', to: 'doc.new' });
  });
});

describe('toDiffRows', () => {
  const same = (n: number) => Array.from({ length: n }, (_, i) => ({ op: 'same' as const, text: `s${i}` }));

  it('marks every changed line with + or a minus sign and a spoken prefix', () => {
    const rows = toDiffRows([{ op: 'remove', text: 'old' }, { op: 'add', text: 'new' }]);
    expect(rows).toMatchObject([{ kind: 'remove', marker: '−', spoken: 'Removed', text: 'old' }, { kind: 'add', marker: '+', spoken: 'Added', text: 'new' }]);
  });

  it('folds a long unchanged run to context on each side and says how many lines it hid', () => {
    const rows = toDiffRows([{ op: 'add', text: 'top' }, ...same(10), { op: 'remove', text: 'bottom' }], 2);
    expect(rows.map((r) => `${r.marker}${r.text}`)).toEqual(['+top', ' s0', ' s1', '…6 unchanged lines', ' s8', ' s9', '−bottom']);
    expect(rows[3]).toMatchObject({ kind: 'gap', spoken: '6 unchanged lines' });
  });

  it('keeps context only next to a change at the head and the tail, and never folds a run of one line', () => {
    expect(toDiffRows([...same(10), { op: 'add', text: 'x' }, ...same(10)], 2).map((r) => r.text)).toEqual(['8 unchanged lines', 's8', 's9', 'x', 's0', 's1', '8 unchanged lines']);
    expect(toDiffRows([{ op: 'add', text: 'a' }, ...same(5), { op: 'add', text: 'b' }], 2).map((r) => r.kind)).toEqual(['add', 'same', 'same', 'same', 'same', 'same', 'add']);
    expect(toDiffRows([{ op: 'add', text: 'a' }, ...same(1), { op: 'add', text: 'b' }], 0).map((r) => r.kind)).toEqual(['add', 'same', 'add']);
    expect(toDiffRows([], 3)).toEqual([]);
    // Identical versions: nothing to read, so the whole text folds to one gap row.
    expect(toDiffRows(same(2), 3).map((r) => r.text)).toEqual(['2 unchanged lines']);
  });
});

describe('describeComparison and describeEnd', () => {
  const side = { truncated: false };
  it('words the counts and both caveats', () => {
    expect(describeComparison({ added: 0, removed: 0, approximate: false, from: side, to: side })).toBe('No differences between these two versions.');
    expect(describeComparison({ added: 1, removed: 2, approximate: false, from: side, to: side })).toBe('1 line added, 2 lines removed.');
    const caveats = describeComparison({ added: 3, removed: 1, approximate: true, from: { truncated: true }, to: side });
    expect(caveats).toContain('one replacement');
    expect(caveats).toContain('was cut');
  });

  it('names an end as Current, or as its kind with the owner label and the time', () => {
    expect(describeEnd({ kind: 'current', label: null, createdAt: null })).toBe('Current');
    expect(describeEnd({ kind: 'named', label: 'Draft', createdAt: '2026-12-06T14:05:00.000Z' }, 'UTC')).toBe('Manual snapshot "Draft", Sun, Dec 6, 2026 14:05');
    expect(describeEnd({ kind: 'idle', label: null, createdAt: null }, 'UTC')).toBe('Idle snapshot');
  });
});

describe('describeRestore', () => {
  const doc = { source: 'document' as const, kindLabel: 'Idle snapshot', time: '14:05' };
  it('says what was kept, what changed and when nothing did', () => {
    expect(describeRestore(doc, { changed: true })).toContain('pre-restore version');
    expect(describeRestore({ source: 'metadata', kindLabel: 'Metadata revision', time: '09:00' }, { changed: true })).toContain('title, pin and archive');
    expect(describeRestore(doc, { changed: false })).toBe('Nothing changed: the item already matches that version.');
  });
});

describe('checkHistoryDays', () => {
  const limits = historySettings().limits;

  it('reads the drafts and enforces the floors, the ceilings and the daily span the Hub sent', () => {
    expect(checkHistoryDays({ keepAllDays: '90', dailyUntilDays: '365' }, limits)).toEqual({ ok: true, keepAllDays: 90, dailyUntilDays: 365 });
    expect(checkHistoryDays({ keepAllDays: ' 14 ', dailyUntilDays: '120' }, limits)).toMatchObject({ ok: true, keepAllDays: 14 });
    const low = checkHistoryDays({ keepAllDays: '7', dailyUntilDays: '60' }, limits);
    expect(low).toMatchObject({ ok: false });
    expect(!low.ok && low.errors).toEqual(['Keep every version must be 14 to 3650 days.', 'Keep one per day must be 90 to 3650 days.']);
    expect(checkHistoryDays({ keepAllDays: '3651', dailyUntilDays: '3650' }, limits)).toMatchObject({ ok: false });
  });

  it('refuses a daily tier too close to the first, and values that are not whole numbers', () => {
    const close = checkHistoryDays({ keepAllDays: '100', dailyUntilDays: '120' }, limits);
    expect(!close.ok && close.errors[0]).toContain('at least 30 days past');
    const junk = checkHistoryDays({ keepAllDays: '1.5', dailyUntilDays: '' }, limits);
    expect(!junk.ok && junk.errors).toEqual(['Keep every version must be a whole number of days.', 'Keep one per day must be a whole number of days.']);
    expect(checkHistoryDays({ keepAllDays: '-5', dailyUntilDays: '100' }, limits)).toMatchObject({ ok: false });
  });

  it('turns the stored tiers into drafts', () => {
    expect(draftOf(historySettings())).toEqual({ keepAllDays: '90', dailyUntilDays: '365' });
  });
});
