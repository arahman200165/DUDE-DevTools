import { describe, expect, it } from 'vitest';
import { INBOX_REASONS } from './capture.js';
import { INBOX_TRIAGE_ACTIONS, NOT_IN_INBOX, enterInbox, hasDuplicateBadge, isInboxTriageAction, isShownInInbox, leaveInbox, snoozeInbox } from './inbox.js';

const T1 = '2026-12-07T10:00:00.000Z';
const T2 = '2026-12-07T11:00:00.000Z';
const T3 = '2026-12-08T09:00:00.000Z';

describe('inbox reducers', () => {
  it('enters the inbox with a reason and the time, and every reason is accepted', () => {
    for (const reason of INBOX_REASONS) expect(enterInbox(NOT_IN_INBOX, reason, T1)).toEqual({ inboxAt: T1, inboxReason: reason, snoozedUntil: null });
  });

  it('re-entering (a duplicate capture) resurfaces the item: new time, new reason, snooze ended', () => {
    const snoozed = snoozeInbox(enterInbox(NOT_IN_INBOX, 'capture', T1), T3);
    expect(snoozed.snoozedUntil).toBe(T3);
    expect(enterInbox(snoozed, 'duplicate', T2)).toEqual({ inboxAt: T2, inboxReason: 'duplicate', snoozedUntil: null });
  });

  it('leaves the inbox through every triage action, taking the reason and the snooze with it', () => {
    expect([...INBOX_TRIAGE_ACTIONS]).toEqual(['file', 'tag', 'archive', 'trash', 'done']);
    const state = snoozeInbox(enterInbox(NOT_IN_INBOX, 'needs-review', T1), T3);
    expect(leaveInbox(state)).toEqual(NOT_IN_INBOX);
    expect(leaveInbox(NOT_IN_INBOX)).toEqual(NOT_IN_INBOX);
    for (const action of INBOX_TRIAGE_ACTIONS) expect(isInboxTriageAction(action)).toBe(true);
    expect(isInboxTriageAction('snooze')).toBe(false);
    expect(isInboxTriageAction(undefined)).toBe(false);
  });

  it('snoozes only an item that is in the inbox', () => {
    expect(snoozeInbox(NOT_IN_INBOX, T3)).toEqual(NOT_IN_INBOX);
  });

  it('shows an untriaged item unless it is snoozed past now, and a snooze ends at its instant', () => {
    const state = enterInbox(NOT_IN_INBOX, 'capture', T1);
    expect(isShownInInbox(state, T2)).toBe(true);
    expect(isShownInInbox(NOT_IN_INBOX, T2)).toBe(false);
    const snoozed = snoozeInbox(state, T3);
    expect(isShownInInbox(snoozed, T2)).toBe(false);
    expect(isShownInInbox(snoozed, T3)).toBe(true);
    expect(isShownInInbox(snoozed, '2026-12-09T00:00:00.000Z')).toBe(true);
  });

  it('badges only an untriaged duplicate', () => {
    expect(hasDuplicateBadge(enterInbox(NOT_IN_INBOX, 'duplicate', T1))).toBe(true);
    expect(hasDuplicateBadge(enterInbox(NOT_IN_INBOX, 'capture', T1))).toBe(false);
    expect(hasDuplicateBadge(leaveInbox(enterInbox(NOT_IN_INBOX, 'duplicate', T1)))).toBe(false);
  });
});

describe('the inbox list rules (Milestone 1022)', () => {
  const member = (over: Partial<import('./inbox.js').InboxMember> = {}): import('./inbox.js').InboxMember => ({ inboxAt: T1, inboxReason: 'capture', snoozedUntil: null, trashedAt: null, deletedEdit: false, ...over });

  it('is a member when untriaged and live, or trashed as a deleted-edit item', async () => {
    const { isInboxMember } = await import('./inbox.js');
    expect(isInboxMember(member())).toBe(true);
    expect(isInboxMember(member({ inboxAt: null, inboxReason: null }))).toBe(false);
    expect(isInboxMember(member({ trashedAt: T2 }))).toBe(false);
    expect(isInboxMember(member({ trashedAt: T2, deletedEdit: true, inboxReason: 'needs-review' }))).toBe(true);
  });

  it('filters by tab and by the snooze view, a snooze ending at its instant', async () => {
    const { matchesInboxTab, matchesSnoozeFilter } = await import('./inbox.js');
    expect(matchesInboxTab(member(), 'all')).toBe(true);
    expect(matchesInboxTab(member({ inboxReason: 'needs-review' }), 'needs-review')).toBe(true);
    expect(matchesInboxTab(member(), 'duplicates')).toBe(false);
    const snoozed = member({ snoozedUntil: T3 });
    expect(matchesSnoozeFilter(snoozed, 'hide', T2)).toBe(false);
    expect(matchesSnoozeFilter(snoozed, 'only', T2)).toBe(true);
    expect(matchesSnoozeFilter(snoozed, 'show', T2)).toBe(true);
    expect(matchesSnoozeFilter(snoozed, 'hide', T3)).toBe(true);
    expect(matchesSnoozeFilter(snoozed, 'only', T3)).toBe(false);
  });

  it('counts what is shown, what a snooze hides and when the next one ends, and orders newest first', async () => {
    const { countInbox, compareInbox } = await import('./inbox.js');
    const counts = countInbox([
      member(), member({ inboxReason: 'needs-review' }), member({ inboxReason: 'duplicate' }), member({ snoozedUntil: T3 }), member({ snoozedUntil: '2026-12-09T00:00:00.000Z' }),
      member({ inboxAt: null, inboxReason: null }), member({ trashedAt: T2 }),
    ], T2);
    expect(counts).toEqual({ total: 3, needsReview: 1, duplicates: 1, snoozed: 2, nextWakeAt: '2026-12-08T09:00:00.000Z' });
    // The snooze that ended at 12-09 is past T2 (12-07), so it still hides; at 12-09T00:00:01 it shows.
    expect(countInbox([member({ snoozedUntil: '2026-12-09T00:00:00.000Z' })], '2026-12-09T00:00:01.000Z').total).toBe(1);
    const sorted = [{ inboxAt: T1, id: 'a' }, { inboxAt: T2, id: 'b' }, { inboxAt: T2, id: 'c' }].sort(compareInbox);
    expect(sorted.map((e) => e.id)).toEqual(['c', 'b', 'a']);
  });
});
