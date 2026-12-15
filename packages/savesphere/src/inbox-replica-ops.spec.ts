import { describe, expect, it } from 'vitest';
import { INBOX_BULK_MAX, INBOX_PAGE_MAX, INBOX_SNOOZE_MAX_MS, INBOX_TAGS_MAX } from './inbox.js';
import {
  checkInboxTriageRequest, checkSnoozeUntil, planArchive, planConvertToTask, planDone, planFile, planInboxTriage, planReturn, planSnooze, planTag, planTrash, planUnsnooze,
} from './inbox-replica-ops.js';
import type { InboxPlan, InboxPlanItem, InboxStep } from './inbox-replica-ops.js';

const NOW = '2026-12-14T09:00:00.000Z';
const LATER = '2026-12-15T08:00:00.000Z';

const item = (over: Partial<InboxPlanItem> = {}): InboxPlanItem => ({
  id: 'n1', type: 'note', title: 'A captured note', archived: false, tags: [], collectionIds: [], trashedAt: null, deletedEdit: false,
  inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: null, ...over,
});
const ok = (plan: InboxPlan): Extract<InboxPlan, { ok: true }> => { expect(plan.ok).toBe(true); return plan as Extract<InboxPlan, { ok: true }>; };
const stepTypes = (steps: readonly InboxStep[]): string[] => steps.map((s) => s.type);

describe('inbox replica planners (PD-261)', () => {
  it('files into a live collection: one item.update with the set and the inbox leave', () => {
    const plan = ok(planFile(item(), { id: 'c1', trashed: false }));
    expect(plan.steps).toEqual([{ type: 'item.update', id: 'n1', patch: { collectionIds: ['c1'], inboxAt: null } }]);
    expect(plan.local).toEqual({ inbox: { inboxAt: null, inboxReason: null, snoozedUntil: null }, collectionIds: ['c1'] });
  });

  it('files an item already in the collection by leaving the inbox only, and is unchanged when there is nothing at all to do', () => {
    expect(ok(planFile(item({ collectionIds: ['c1'] }), { id: 'c1', trashed: false })).steps).toEqual([{ type: 'item.update', id: 'n1', patch: { inboxAt: null } }]);
    const idle = ok(planFile(item({ collectionIds: ['c1'], inboxAt: null, inboxReason: null }), { id: 'c1', trashed: false }));
    expect(idle).toMatchObject({ changed: false, steps: [] });
  });

  it('refuses a collection that is missing or trashed, and a full item', () => {
    expect(planFile(item(), undefined)).toMatchObject({ ok: false, code: 'not-found' });
    expect(planFile(item(), { id: 'c1', trashed: true })).toMatchObject({ ok: false, code: 'invalid' });
    const full = Array.from({ length: 50 }, (_, i) => `c${String(i).padStart(2, '0')}`);
    expect(planFile(item({ collectionIds: full }), { id: 'new', trashed: false })).toMatchObject({ ok: false, code: 'limit-exceeded' });
  });

  it('tags with normalized names and leaves the inbox; refuses no names, too many and an unusable name', () => {
    const plan = ok(planTag(item({ tags: ['old'] }), ['Fresh', '#fresh', 'old']));
    expect(plan.steps).toEqual([{ type: 'item.update', id: 'n1', patch: { tags: ['fresh', 'old'], inboxAt: null } }]);
    expect(planTag(item(), [])).toMatchObject({ ok: false, code: 'invalid' });
    expect(planTag(item(), Array.from({ length: INBOX_TAGS_MAX + 1 }, (_, i) => `t${i}`))).toMatchObject({ ok: false, code: 'invalid' });
    expect(planTag(item(), ['   '])).toMatchObject({ ok: false, code: 'invalid' });
    expect(planTag(item({ tags: Array.from({ length: 50 }, (_, i) => `t${String(i).padStart(2, '0')}`) }), ['extra'])).toMatchObject({ ok: false, code: 'limit-exceeded' });
  });

  it('archives and leaves, and an archived item only leaves', () => {
    expect(ok(planArchive(item())).steps).toEqual([{ type: 'item.update', id: 'n1', patch: { archived: true, inboxAt: null } }]);
    expect(ok(planArchive(item({ archived: true }))).steps).toEqual([{ type: 'item.update', id: 'n1', patch: { inboxAt: null } }]);
  });

  it('trashes with the existing soft delete and nothing else; done is the leave alone', () => {
    const trash = ok(planTrash(item(), NOW));
    expect(trash.steps).toEqual([{ type: 'item.trash', id: 'n1' }]);
    expect(trash.local).toEqual({ inbox: { inboxAt: null, inboxReason: null, snoozedUntil: null }, trashedAt: NOW });
    expect(ok(planDone(item())).steps).toEqual([{ type: 'item.update', id: 'n1', patch: { inboxAt: null } }]);
    expect(ok(planDone(item({ inboxAt: null, inboxReason: null }))).changed).toBe(false);
  });

  it('snoozes with the Hub rules: future, at most a year, canonical, only an item that is in the inbox', () => {
    const plan = ok(planSnooze(item(), '2026-12-15T08:00:00Z', NOW));
    expect(plan.steps).toEqual([{ type: 'item.update', id: 'n1', patch: { snoozedUntil: LATER } }]);
    expect(plan.local.inbox).toMatchObject({ inboxAt: '2026-12-13T10:00:00.000Z', snoozedUntil: LATER });
    expect(planSnooze(item(), '2026-12-14T08:00:00.000Z', NOW)).toMatchObject({ ok: false, code: 'invalid' });
    expect(planSnooze(item(), NOW, NOW)).toMatchObject({ ok: false, code: 'invalid' });
    expect(planSnooze(item(), new Date(Date.parse(NOW) + INBOX_SNOOZE_MAX_MS + 1000).toISOString(), NOW)).toMatchObject({ ok: false, code: 'invalid' });
    expect(planSnooze(item(), 'not a date', NOW)).toMatchObject({ ok: false, code: 'invalid' });
    expect(ok(planSnooze(item({ inboxAt: null, inboxReason: null }), LATER, NOW)).changed).toBe(false);
    expect(ok(planSnooze(item({ snoozedUntil: LATER }), LATER, NOW)).changed).toBe(false);
    expect(checkSnoozeUntil(LATER, NOW)).toEqual({ ok: true, until: LATER });
  });

  it('unsnoozes only a snoozed item; return re-enters a triaged item with reason capture', () => {
    expect(ok(planUnsnooze(item({ snoozedUntil: LATER }))).steps).toEqual([{ type: 'item.update', id: 'n1', patch: { snoozedUntil: null } }]);
    expect(ok(planUnsnooze(item())).changed).toBe(false);
    const back = ok(planReturn(item({ inboxAt: null, inboxReason: null }), NOW));
    expect(back.steps).toEqual([{ type: 'item.update', id: 'n1', patch: { inboxAt: NOW, inboxReason: 'capture' } }]);
    expect(back.local.inbox).toEqual({ inboxAt: NOW, inboxReason: 'capture', snoozedUntil: null });
    expect(ok(planReturn(item({ snoozedUntil: LATER }), NOW)).steps).toEqual([{ type: 'item.update', id: 'n1', patch: { snoozedUntil: null } }]);
  });

  it('converts to a task without changing the base kind: a new task, a source link, and the leave', () => {
    const plan = ok(planConvertToTask(item({ title: '  Call the dentist  ' }), 'task-1'));
    expect(plan.steps).toEqual([
      { type: 'item.create', id: 'task-1', itemType: 'task', title: 'Call the dentist' },
      { type: 'link.create', fromItemId: 'task-1', toItemId: 'n1', kind: 'source' },
      { type: 'item.update', id: 'n1', patch: { inboxAt: null } },
    ]);
    expect(plan.local.createdTask).toEqual({ id: 'task-1', title: 'Call the dentist' });
    expect(planConvertToTask(item({ type: 'task' }), 't')).toMatchObject({ ok: false, code: 'already-task' });
    expect(planConvertToTask(item({ trashedAt: NOW }), 't')).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('a trashed deleted-edit item is restored first by a keeping action, and the other actions are Hub-only', () => {
    const waiting = item({ trashedAt: '2026-12-10T00:00:00.000Z', deletedEdit: true, inboxReason: 'needs-review' });
    expect(stepTypes(ok(planArchive(waiting)).steps)).toEqual(['item.restore', 'item.update']);
    expect(ok(planArchive(waiting)).local.trashedAt).toBeNull();
    expect(stepTypes(ok(planFile(waiting, { id: 'c1', trashed: false })).steps)).toEqual(['item.restore', 'item.update']);
    expect(stepTypes(ok(planTag(waiting, ['keep'])).steps)).toEqual(['item.restore', 'item.update']);
    for (const plan of [planDone(waiting), planTrash(waiting, NOW), planSnooze(waiting, LATER, NOW), planUnsnooze(waiting), planReturn(waiting, NOW)]) expect(plan).toMatchObject({ ok: false, code: 'hub-only' });
    // A trashed item that is not a deleted-edit one takes no edit at all.
    const trashed = item({ trashedAt: '2026-12-10T00:00:00.000Z', inboxAt: null, inboxReason: null });
    expect(planArchive(trashed)).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('checks a request as a whole before any item (the Hub prepare) and dispatches every action', () => {
    expect(checkInboxTriageRequest({ action: 'file' }, NOW)).toMatchObject({ code: 'not-found' });
    expect(checkInboxTriageRequest({ action: 'file', collection: { id: 'c', trashed: true } }, NOW)).toMatchObject({ code: 'invalid' });
    expect(checkInboxTriageRequest({ action: 'tag', tags: [] }, NOW)).toMatchObject({ code: 'invalid' });
    expect(checkInboxTriageRequest({ action: 'snooze', until: NOW }, NOW)).toMatchObject({ code: 'invalid' });
    expect(checkInboxTriageRequest({ action: 'convert-to-task' }, NOW)).toMatchObject({ code: 'invalid' });
    expect(checkInboxTriageRequest({ action: 'nope' as never }, NOW)).toMatchObject({ code: 'invalid' });
    expect(checkInboxTriageRequest({ action: 'done' }, NOW)).toBeNull();
    const inputs = [
      { action: 'file', collection: { id: 'c1', trashed: false } }, { action: 'tag', tags: ['a'] }, { action: 'archive' }, { action: 'trash' }, { action: 'done' },
      { action: 'snooze', until: LATER }, { action: 'unsnooze' }, { action: 'return' }, { action: 'convert-to-task', taskId: 't1' },
    ] as const;
    for (const input of inputs) expect(planInboxTriage(item({ snoozedUntil: LATER }), input, NOW).ok).toBe(true);
  });

  it('keeps the ceilings the Hub states', () => {
    expect(INBOX_BULK_MAX).toBe(200);
    expect(INBOX_PAGE_MAX).toBe(200);
  });
});
