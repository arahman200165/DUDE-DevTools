import { describe, expect, it, vi } from 'vitest';
import { INBOX_BULK_MAX } from '@dude-devtools/savesphere/inbox';
import { handOff } from '../ask-ui/ask-model';
import type { InboxEntryRow } from '../inbox-reads';
import type { ReplicaItem } from '../types';
import {
  EMPTY_COUNTS, INBOX_TAB_INFO, SUGGESTIONS_OFFLINE_NOTE, SUGGESTIONS_PINNED_NOTE, SUGGESTIONS_SLOT, badgeLabel, suggestionsSlotView, badgeText, describeOutcome, entryTitle, parseSnoozePick, parseTagList, pruneSelection, queueBanner, selectAll, selectionLabel, settledIds,
  snapshotOf, snoozePresets, tabAccessibilityLabel, tabCount, tabTitle, toInboxRow, toggleSelected, trashMessage, wakeDelay,
} from './inbox-model';

const NOW = '2026-12-14T10:00:00.000Z';
const nowMs = Date.parse(NOW);

const item = (overrides: Partial<ReplicaItem> = {}): ReplicaItem => ({
  id: 'i1', type: 'note', typeId: null, title: 'Read the RFC', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: '2026-12-13T10:00:00.000Z',
  updatedAt: '2026-12-13T10:00:00.000Z', collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: null,
  syncState: 'synced', ...overrides,
} as ReplicaItem);
const entry = (overrides: Partial<ReplicaItem> = {}, bookmark: InboxEntryRow['bookmark'] = null): InboxEntryRow => ({ item: item(overrides), channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark });

describe('the tabs and the badge', () => {
  const counts = { total: 5, needsReview: 2, duplicates: 1, snoozed: 3, nextWakeAt: null };
  it('counts each tab and speaks it', () => {
    expect(INBOX_TAB_INFO.map(info => tabCount(info.id, counts))).toEqual([5, 2, 1]);
    expect(tabTitle(INBOX_TAB_INFO[1], counts)).toBe('Needs review 2');
    expect(tabAccessibilityLabel(INBOX_TAB_INFO[2], counts)).toBe('Duplicates, 1 item');
    expect(tabAccessibilityLabel(INBOX_TAB_INFO[0], EMPTY_COUNTS)).toBe('All, 0 items');
  });
  it('caps the home badge at 99+ and names it for a screen reader', () => {
    expect(badgeText(7)).toBe('7');
    expect(badgeText(100)).toBe('99+');
    expect(entryTitle(0)).toBe('Inbox');
    expect(entryTitle(120)).toBe('Inbox 99+');
    expect(badgeLabel(1)).toBe('1 item in the inbox');
  });
  it('asks again when the earliest snooze ends: at least a second, at most a day, never for none', () => {
    expect(wakeDelay(null, nowMs)).toBeNull();
    expect(wakeDelay('not a date', nowMs)).toBeNull();
    expect(wakeDelay(new Date(nowMs + 60_000).toISOString(), nowMs)).toBe(61_000);
    expect(wakeDelay(new Date(nowMs - 5_000).toISOString(), nowMs)).toBe(1000);
    expect(wakeDelay(new Date(nowMs + 30 * 86_400_000).toISOString(), nowMs)).toBe(86_400_000);
  });
});

describe('a row', () => {
  it('shows the reason as a word, the capture time and a spoken label with every flag', () => {
    const row = toInboxRow(entry({ inboxReason: 'duplicate', tags: ['rfc'], syncState: 'pending' }), nowMs);
    expect(row).toMatchObject({ title: 'Read the RFC', typeLabel: 'Note', reason: 'Duplicate', canFinishHere: true, canConvert: true, tags: ['rfc'] });
    expect(row.flags).toEqual(['Waiting to sync']);
    expect(row.accessibilityLabel).toBe('Read the RFC. Note. Duplicate. captured 1 d ago. Waiting to sync');
  });
  it('names every reason, falls back to Captured, and shows an untitled item', () => {
    expect(['capture', 'duplicate', 'needs-review', 'import-report'].map(reason => toInboxRow(entry({ inboxReason: reason as never }), nowMs).reason)).toEqual(['Captured', 'Duplicate', 'Needs review', 'Import report']);
    expect(toInboxRow(entry({ title: '  ' }), nowMs).title).toBe('Untitled');
  });
  it('says snoozed only while the snooze is in the future', () => {
    expect(toInboxRow(entry({ snoozedUntil: '2026-12-14T12:00:00.000Z' }), nowMs).snoozed).toBe('Snoozed until 2026-12-14 12:00 UTC');
    expect(toInboxRow(entry({ snoozedUntil: '2026-12-14T09:00:00.000Z' }), nowMs).snoozed).toBeNull();
  });
  it('limits an item edited after deletion to file, tag and archive, and does not convert a task', () => {
    const edited = toInboxRow(entry({ trashedAt: '2026-12-13T11:00:00.000Z', deletedEdit: true, inboxReason: 'needs-review' }), nowMs);
    expect(edited).toMatchObject({ canFinishHere: false, canConvert: false });
    expect(edited.flags).toContain('Edited after deletion');
    expect(toInboxRow(entry({ type: 'task' }), nowMs)).toMatchObject({ canFinishHere: true, canConvert: false });
  });
  it('shows a bookmark host without www', () => {
    const bookmark = { itemId: 'i1', url: 'https://www.example.com/a', finalUrl: null } as never;
    expect(toInboxRow(entry({ type: 'bookmark' }, bookmark), nowMs).host).toBe('example.com');
  });
});

describe('the selection', () => {
  it('toggles, selects all within the Hub bulk limit and prunes rows that left the list', () => {
    const one = toggleSelected(new Set(), 'a');
    expect([...one]).toEqual(['a']);
    expect([...toggleSelected(one, 'a')]).toEqual([]);
    const many = Array.from({ length: INBOX_BULK_MAX + 5 }, (_, i) => `i${i}`);
    expect(selectAll(many).size).toBe(INBOX_BULK_MAX);
    const full = selectAll(many);
    expect(toggleSelected(full, 'extra').size).toBe(INBOX_BULK_MAX);
    expect([...pruneSelection(new Set(['a', 'b']), ['b', 'c'])]).toEqual(['b']);
    const same = new Set(['a']);
    expect(pruneSelection(same, ['a', 'z'])).toBe(same);
    expect(selectionLabel(0)).toBe('Nothing selected');
    expect(selectionLabel(2)).toBe('2 items selected');
  });
});

describe('snooze', () => {
  it('offers later today, tomorrow morning and next week, all in the future and within a year', () => {
    const presets = snoozePresets(NOW, 'UTC');
    expect(presets.map(preset => preset.id)).toEqual(['later-today', 'tomorrow', 'next-week']);
    expect(presets.map(preset => preset.until)).toEqual(['2026-12-14T14:00:00.000Z', '2026-12-15T08:00:00.000Z', '2026-12-21T08:00:00.000Z']);
    for (const preset of presets) expect(Date.parse(preset.until)).toBeGreaterThan(nowMs);
  });
  it('reads the morning in the owner zone', () => {
    expect(snoozePresets(NOW, 'America/New_York').find(preset => preset.id === 'tomorrow')?.until).toBe('2026-12-15T13:00:00.000Z');
  });
  it('checks a picked day and time like the Hub does', () => {
    expect(parseSnoozePick('2026-12-24', '', NOW, 'UTC')).toEqual({ ok: true, until: '2026-12-24T08:00:00.000Z' });
    expect(parseSnoozePick('2026-12-24', '17:30', NOW, 'UTC')).toEqual({ ok: true, until: '2026-12-24T17:30:00.000Z' });
    expect(parseSnoozePick('tomorrow', '', NOW, 'UTC')).toMatchObject({ ok: false });
    expect(parseSnoozePick('2026-12-24', '5pm', NOW, 'UTC')).toMatchObject({ ok: false });
    expect(parseSnoozePick('2026-02-31', '', NOW, 'UTC')).toMatchObject({ ok: false });
    expect(parseSnoozePick('2026-12-14', '09:00', NOW, 'UTC')).toEqual({ ok: false, problem: 'A snooze must end in the future.' });
    expect(parseSnoozePick('2028-12-14', '09:00', NOW, 'UTC')).toEqual({ ok: false, problem: 'A snooze lasts at most a year.' });
  });
});

describe('tags', () => {
  it('parses a tag box: commas and newlines, no leading #, distinct, at most twenty', () => {
    expect(parseTagList('a, #b\n##c,  ,a')).toEqual(['a', 'b', 'c']);
    expect(parseTagList('')).toEqual([]);
    expect(parseTagList(Array.from({ length: 30 }, (_, i) => `t${i}`).join(',')).length).toBe(20);
  });
});

describe('outcomes and undo', () => {
  const results = (rows: Array<[string, 'applied' | 'unchanged' | 'failed', string?]>) => rows.map(([itemId, status, reason]) => ({ itemId, status, ...(reason === undefined ? {} : { reason }) }));
  it('says what was done, what was already so and the first failure, and that nothing needs the network', () => {
    const text = describeOutcome({ action: 'archive', applied: 2, unchanged: 1, failed: 1, results: results([['a', 'applied'], ['b', 'applied'], ['c', 'unchanged'], ['d', 'failed', 'hub-only']]) });
    expect(text).toBe('2 items archived; 1 item was already that way; 1 item could not be changed (the first needs the Hub (it was edited after it was deleted elsewhere; restore it there first)). Saved on this phone; it syncs with your Hub when you sync.');
    expect(describeOutcome({ action: 'file', applied: 0, unchanged: 0, failed: 0, results: [] })).toBe('Nothing changed.');
    expect(describeOutcome({ action: 'convert-to-task', applied: 1, unchanged: 0, failed: 0, results: results([['a', 'applied']]) })).toContain('1 item turned into tasks');
  });
  it('lists the items a triage settled', () => {
    expect([...settledIds({ results: results([['a', 'applied'], ['b', 'failed', 'invalid'], ['c', 'unchanged']]) })]).toEqual(['a', 'c']);
  });
  it('keeps what Undo needs and words the trash message', () => {
    expect(snapshotOf(entry({ id: 'x', title: 'Gone', snoozedUntil: '2026-12-20T08:00:00.000Z' }))).toEqual({ id: 'x', title: 'Gone', inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: '2026-12-20T08:00:00.000Z' });
    expect(trashMessage(['Gone'], 1)).toBe('Moved “Gone” to the trash.');
    expect(trashMessage(['a', 'b'], 2)).toBe('Moved 2 items to the trash.');
    expect(trashMessage(['a'], 0)).toBe('Nothing was moved to the trash.');
  });
});

describe('the queue banner and the suggestions slot', () => {
  it('is silent when connected with an empty queue, and plain about offline, waiting and refused changes', () => {
    expect(queueBanner({ connected: true, waiting: 0, failed: 0 })).toBeNull();
    expect(queueBanner({ connected: true, waiting: 2, failed: 0 })).toBe('2 changes are waiting to sync. Pull down to sync now.');
    expect(queueBanner({ connected: false, waiting: 1, failed: 0 })).toBe('Offline or not connected to your Hub. Changes are saved on this phone and sync when you connect. 1 change is waiting to sync.');
    expect(queueBanner({ connected: true, waiting: 0, failed: 1 })).toBe('1 change was refused by the Hub and put back.');
  });
  it('says suggestions are made on the Hub and are not on this phone (no count, no AI-features promise)', () => {
    expect(SUGGESTIONS_SLOT.text).toMatch(/made on your Hub/);
    expect(SUGGESTIONS_SLOT.text).toMatch(/not shown on this phone/);
    expect(SUGGESTIONS_SLOT.text).not.toMatch(/\d/);
  });
});

describe('suggestionsSlotView (Milestone 1042)', () => {
  const PUBLIC = { kind: 'connected', trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' } as const;
  it('offers the one Hub inbox URL only for a connection with a public certificate', () => {
    const view = suggestionsSlotView(PUBLIC);
    expect(view.url).toBe('https://hub.example-owner.dev/savesphere/inbox');
    expect(view.domain).toBe('hub.example-owner.dev');
    expect(view.note).toContain('nothing from this inbox leaves the phone');
  });
  it('offers nothing when not connected (a connect note) or pinned (a browser cannot verify it), and builds no URL', () => {
    for (const connection of [{ kind: 'offline' }, { kind: 'unconfigured' }, { kind: 'connected', trustMode: 'pinned' }, { kind: 'connected', trustMode: 'public-ca', trustDomain: 'localhost' }, { kind: 'connected', trustMode: 'public-ca', trustDomain: 'https://evil.example/x' }] as const) {
      const view = suggestionsSlotView(connection);
      expect(view.url, JSON.stringify(connection)).toBeNull();
      expect(view.domain).toBeNull();
    }
    expect(suggestionsSlotView({ kind: 'offline' }).note).toBe(SUGGESTIONS_OFFLINE_NOTE);
    expect(suggestionsSlotView({ kind: 'connected', trustMode: 'pinned' }).note).toBe(SUGGESTIONS_PINNED_NOTE);
  });
  it('hands off only the plan-built inbox URL, never a vault or item URL, a query, or another host', async () => {
    const view = suggestionsSlotView(PUBLIC);
    const open = vi.fn(async () => undefined);
    expect(await handOff(view.plan, view.url!, open)).toEqual({ ok: true, message: null });
    expect(open).toHaveBeenCalledWith('https://hub.example-owner.dev/savesphere/inbox');
    for (const url of ['https://hub.example-owner.dev/savesphere/inbox?q=secret', 'https://hub.example-owner.dev/vault', 'https://evil.example/savesphere/inbox', 'http://hub.example-owner.dev/savesphere/inbox']) expect(await handOff(view.plan, url, open), url).toEqual({ ok: false, message: null });
    expect(open).toHaveBeenCalledTimes(1);
    expect(await handOff(suggestionsSlotView({ kind: 'connected', trustMode: 'pinned' }).plan, 'https://hub.example-owner.dev/savesphere/inbox', open)).toEqual({ ok: false, message: null });
    expect(open).toHaveBeenCalledTimes(1);
  });
});
