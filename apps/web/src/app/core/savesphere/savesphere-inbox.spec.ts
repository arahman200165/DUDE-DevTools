import { describe, expect, it } from 'vitest';
import { SAVESPHERE_CAPTURE_CHANNELS, SAVESPHERE_INBOX_BULK_MAX, SAVESPHERE_INBOX_TABS } from '@dude-devtools/contracts/hub';
import {
  CHANNEL_LABELS, DEFAULT_INBOX_FILTERS, DUPLICATE_BADGE, INBOX_BULK_MAX, INBOX_TABS, badgeLabel, badgeText, channelLabel, describeBulkResult, inboxFiltersEqual, inboxListOptions, moveActive,
  parseTagList, pruneSelection, settledIds, snoozeUntil, toInboxRow, toggleSelected, triageBody, wakeDelay,
} from './savesphere-inbox';
import { bookmark, inboxEntry, item } from './testing/fake-savesphere-port';

const NOW = Date.parse('2026-12-08T12:00:00.000Z');

describe('the inbox vocabulary matches the Hub contracts', () => {
  it('has a label for every capture channel and a tab for every Hub tab', () => {
    for (const channel of SAVESPHERE_CAPTURE_CHANNELS) expect(CHANNEL_LABELS[channel], channel).toBeTruthy();
    expect(INBOX_TABS.map((tab) => tab.id)).toEqual([...SAVESPHERE_INBOX_TABS]);
    expect(INBOX_BULK_MAX).toBe(SAVESPHERE_INBOX_BULK_MAX);
  });

  it('shows an unknown channel as its own id, never as nothing', () => {
    expect(channelLabel('quick')).toBe('Quick capture');
    expect(channelLabel('carrier-pigeon')).toBe('carrier-pigeon');
  });
});

describe('the list query', () => {
  it('hides snoozed items by default and carries only the filters that are set', () => {
    expect(inboxListOptions(DEFAULT_INBOX_FILTERS)).toEqual({ tab: 'all', snoozed: 'hide', limit: 50 });
    expect(inboxListOptions({ tab: 'duplicates', snoozedOnly: true, type: 'bookmark', channel: 'gmail' }, 'cur')).toEqual({
      tab: 'duplicates', snoozed: 'only', type: 'bookmark', channel: 'gmail', limit: 50, cursor: 'cur',
    });
  });

  it('compares filters field by field', () => {
    expect(inboxFiltersEqual(DEFAULT_INBOX_FILTERS, { ...DEFAULT_INBOX_FILTERS })).toBe(true);
    expect(inboxFiltersEqual(DEFAULT_INBOX_FILTERS, { ...DEFAULT_INBOX_FILTERS, snoozedOnly: true })).toBe(false);
  });
});

describe('toInboxRow', () => {
  it('shows the channel, type, host and when it was captured', () => {
    const entry = inboxEntry(item('a', { type: 'bookmark', title: 'A page' }), { bookmark: bookmark('a', { url: 'https://www.example.com/x', finalUrl: null }) });
    const row = toInboxRow(entry, NOW);
    expect(row).toMatchObject({ title: 'A page', typeLabel: 'Bookmark', channel: 'Quick capture', host: 'example.com', duplicate: false, seenAgain: null, snoozedUntil: null });
    expect(row.captured).toBe('7 d ago');
  });

  it('marks a duplicate by its reason or by being seen again, and words how often', () => {
    const byReason = inboxEntry(item('a'));
    byReason.item = { ...byReason.item, inboxReason: 'duplicate' };
    expect(toInboxRow(byReason, NOW).duplicate).toBe(true);
    const again = toInboxRow(inboxEntry(item('b'), { seenAgainCount: 2, lastSeenAt: '2026-12-08T10:00:00.000Z' }), NOW);
    expect(again.duplicate).toBe(true);
    expect(again.seenAgain).toBe('Seen again 2 times, last 2 h ago');
    expect(toInboxRow(inboxEntry(item('c'), { seenAgainCount: 1 }), NOW).seenAgain).toBe('Seen again once');
    expect(DUPLICATE_BADGE).toBe('Duplicate of an existing item');
  });

  it('names a needs-review reason, a conflict copy and a snooze that has not ended', () => {
    const entry = inboxEntry(item('a', { conflictOf: 'b' }), { channel: null });
    entry.item = { ...entry.item, inboxReason: 'needs-review', snoozedUntil: '2026-12-09T08:00:00.000Z' };
    const row = toInboxRow(entry, NOW);
    expect(row).toMatchObject({ reason: 'Needs review', channel: null, flags: ['Conflict copy'], snoozedUntil: 'Snoozed until 2026-12-09 08:00 UTC' });
    entry.item = { ...entry.item, snoozedUntil: '2026-12-08T11:00:00.000Z' };
    expect(toInboxRow(entry, NOW).snoozedUntil).toBeNull();
  });
});

describe('the words after a triage', () => {
  it('says what was done and what was not, with the first failure reason as a sentence', () => {
    expect(describeBulkResult('done', { applied: 3, unchanged: 0, failed: 0, results: [] })).toBe('3 items marked done.');
    expect(describeBulkResult('archive', { applied: 1, unchanged: 1, failed: 0, results: [] })).toBe('1 item archived; 1 item was already that way.');
    expect(describeBulkResult('file', {
      applied: 1, unchanged: 0, failed: 2, results: [{ itemId: 'x', status: 'failed', reason: 'limit-exceeded' }, { itemId: 'y', status: 'failed', reason: 'not-found' }],
    })).toBe('1 item filed; 2 items could not be changed (the first is at a limit (tags or notebooks per item)).');
    expect(describeBulkResult('tag', { applied: 0, unchanged: 0, failed: 0, results: [] })).toBe('Nothing changed.');
    expect(describeBulkResult('convert-to-task', { applied: 2, unchanged: 0, failed: 0, results: [] })).toBe('2 items turned into tasks.');
    expect(describeBulkResult('done', { applied: 0, unchanged: 0, failed: 1, results: [{ itemId: 'a', status: 'failed', reason: 'unavailable' }] })).toBe('1 item could not be changed (the first needs the Hub (restore it from the trash on the Hub first)).');
  });

  it('treats applied and unchanged ids as settled and a failed one as still there', () => {
    expect([...settledIds({ results: [{ itemId: 'a', status: 'applied' }, { itemId: 'b', status: 'unchanged' }, { itemId: 'c', status: 'failed' }] })]).toEqual(['a', 'b']);
  });

  it('builds the triage body only with the fields its action takes', () => {
    expect(triageBody('done', { collectionId: 'c', tags: ['t'] })).toEqual({ action: 'done' });
    expect(triageBody('file', { collectionId: 'c', tags: ['t'] })).toEqual({ action: 'file', collectionId: 'c' });
    expect(triageBody('tag', { collectionId: 'c', tags: ['t'] })).toEqual({ action: 'tag', tags: ['t'] });
  });

  it('reads a tag box into distinct names, at most the limit', () => {
    expect(parseTagList(' a, #b ,a,, \n c ')).toEqual(['a', 'b', 'c']);
    expect(parseTagList(Array.from({ length: 30 }, (_, i) => `t${i}`).join(','))).toHaveLength(20);
  });
});

describe('snooze and the wake timer', () => {
  const now = new Date(2026, 11, 8, 12, 0, 0);
  it('puts every choice in the future, mornings at 08:00 local', () => {
    const later = new Date(snoozeUntil('later-today', now));
    expect(later.getTime() - now.getTime()).toBe(4 * 60 * 60 * 1000);
    const tomorrow = new Date(snoozeUntil('tomorrow', now));
    expect([tomorrow.getDate(), tomorrow.getHours(), tomorrow.getMinutes()]).toEqual([9, 8, 0]);
    expect(new Date(snoozeUntil('next-week', now)).getDate()).toBe(15);
    expect(new Date(snoozeUntil('next-month', now)).getMonth()).toBe(0);
    for (const choice of ['later-today', 'tomorrow', 'next-week', 'next-month'] as const) {
      const days = (Date.parse(snoozeUntil(choice, now)) - now.getTime()) / 86_400_000;
      expect(days).toBeGreaterThan(0);
      expect(days).toBeLessThan(366);
    }
  });

  it('waits for the next wake, never under a second or over a day', () => {
    expect(wakeDelay(null, NOW)).toBeNull();
    expect(wakeDelay('nonsense', NOW)).toBeNull();
    expect(wakeDelay('2026-12-08T12:00:30.000Z', NOW)).toBe(31_000);
    expect(wakeDelay('2026-12-08T11:00:00.000Z', NOW)).toBe(1000);
    expect(wakeDelay('2027-12-08T11:00:00.000Z', NOW)).toBe(86_400_000);
  });
});

describe('badge, focus and selection', () => {
  it('caps the badge text and spells the count for a screen reader', () => {
    expect(badgeText(7)).toBe('7');
    expect(badgeText(100)).toBe('99+');
    expect(badgeLabel(1)).toBe('1 item in the inbox');
    expect(badgeLabel(12)).toBe('12 items in the inbox');
  });

  it('moves the active row inside the list', () => {
    expect(moveActive(-1, 1, 3)).toBe(0);
    expect(moveActive(0, 1, 3)).toBe(1);
    expect(moveActive(2, 1, 3)).toBe(2);
    expect(moveActive(0, -1, 3)).toBe(0);
    expect(moveActive(0, 1, 0)).toBe(-1);
  });

  it('toggles and prunes a selection without mutating it', () => {
    const one = new Set(['a']);
    const two = toggleSelected(one, 'b');
    expect([...one]).toEqual(['a']);
    expect([...two]).toEqual(['a', 'b']);
    expect([...toggleSelected(two, 'a')]).toEqual(['b']);
    expect([...pruneSelection(two, ['b', 'z'])]).toEqual(['b']);
  });
});
