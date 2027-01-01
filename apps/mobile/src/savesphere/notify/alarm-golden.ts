import { NOTIFY_LIST_PATH, buildNotificationPayload, isNotifyDeepLink } from '@dude-devtools/savesphere/notify/payload';
import { parseNotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import { planAlarms } from './alarm-plan';
import type { ArmableReminder } from './alarm-plan';

/**
 * The cross-language golden tables of the Android reminder alarms (32-SS5, Milestone 1040). The portable TypeScript rules are the source of truth; this file computes three JSON tables from them
 * (`modules/dude-devtools-alarms/fixtures/*.json`, checked in), the Kotlin module's JVM tests read the same files, and `alarm-golden.spec.ts` fails when a checked-in table differs from what the portable code
 * produces now (run it with `UPDATE_GOLDEN=1` to rewrite the tables after a deliberate change, then the Kotlin tests show whether the module followed).
 */

const A = '0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a01';
const B = '0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a02';
const C = '0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a03';

export function payloadGolden() {
  const idsets: Array<{ name: string; ids: string[] }> = [
    { name: 'none', ids: [] },
    { name: 'one-valid', ids: [A] },
    { name: 'one-valid-uppercase', ids: [A.toUpperCase()] },
    { name: 'one-invalid', ids: ['not an id'] },
    { name: 'two-valid', ids: [A, B] },
  ];
  const counts = [1, 2, 3, 9, 10, 99, 1000, 9999, 10000, 123456];
  const rows = [] as Array<Record<string, unknown>>;
  for (const count of counts) {
    for (const set of count === 1 || count === 2 ? idsets : idsets.slice(0, 1)) {
      const payload = buildNotificationPayload({ channel: 'android-notification', counts: { reminder: count }, ids: { reminder: set.ids } });
      if (payload === null) throw new Error('unexpected null payload');
      rows.push({ count, idsName: set.name, ids: set.ids, shownCount: payload.count, title: payload.title, text: payload.text, publicText: payload.publicText, deepLink: payload.deepLink });
    }
  }
  const cases: Array<{ name: string; counts: Record<string, number>; ids: Record<string, string[]> }> = [
    ...(['task', 'cards', 'review'] as const).flatMap((kind) => [
      { name: `one ${kind}`, counts: { [kind]: 1 }, ids: { [kind]: [A] } },
      { name: `one ${kind} without an id`, counts: { [kind]: 1 }, ids: { [kind]: [] } },
      { name: `several ${kind}`, counts: { [kind]: 5 }, ids: { [kind]: [A] } },
    ]),
    { name: 'two kinds', counts: { reminder: 1, task: 1 }, ids: { reminder: [A], task: [B] } },
    { name: 'four kinds', counts: { reminder: 2, task: 3, cards: 4, review: 5 }, ids: {} },
  ];
  const kindRows = cases.map(({ name, counts, ids }) => {
    const payload = buildNotificationPayload({ channel: 'android-notification', counts, ids });
    if (payload === null) throw new Error('unexpected null payload');
    return { name, counts, ids, shownCount: payload.count, text: payload.text, deepLink: payload.deepLink };
  });
  return { listPath: NOTIFY_LIST_PATH.reminder, rows, kindRows };
}

export function deepLinkGolden() {
  const accept = [...new Set(Object.values(NOTIFY_LIST_PATH)), `/savesphere/${A}`, `/savesphere/${A.toUpperCase()}`, `/savesphere/${B}`];
  const reject = [
    '', '/', 'app', 'savesphere/reminders', '/savesphere', '/savesphere/', '/savesphere/reminders/', '/savesphere/reminders?x=1', '/savesphere/reminders#a', '/savesphere/agenda ', ' /savesphere/agenda',
    'https://evil.test/app', '//evil.test/app', 'dude-devtools://savesphere/agenda', '/savesphere/../app', '/savesphere/./agenda', '/savesphere/not-a-uuid', `/savesphere/${A}/`, `/savesphere/${A}\n`, `/savesphere/${A}?a=b`,
    `/savesphere/${A}#x`, `/savesphere/${A}%2e`, `/savesphere/${A.slice(0, -1)}`, `/savesphere/${A}0`, '/app/', '/App', '/SAVESPHERE/agenda', '/vault', '/tools/base64', `/savesphere/${'a'.repeat(100)}`,
    '/savesphere/reminders\n', '/savesphere\\agenda',
  ];
  for (const path of accept) if (!isNotifyDeepLink(path)) throw new Error(`portable rejects ${path}`);
  for (const path of reject) if (isNotifyDeepLink(path)) throw new Error(`portable accepts ${path}`);
  return { accept, reject };
}

const row = (id: string, itemId: string, at: string, extra: Partial<ArmableReminder> = {}): ArmableReminder => ({
  id, itemId, itemType: 'task', kind: 'due', at, state: 'pending', snoozedUntil: null, trashedAt: null, archived: false, conflictOf: null, ...extra,
});

interface PlannerCase { name: string; now: string; tz: string; prefs: unknown; cap?: number; rows: ArmableReminder[] }

const NOW = '2026-12-18T12:00:00.000Z';
const QUIET = { quietHours: { enabled: true, start: '22:00', end: '07:00' } };
const many = Array.from({ length: 70 }, (_, i) => row(`rem:many-${String(i).padStart(2, '0')}`, A, new Date(Date.parse(NOW) + (i + 1) * 60_000).toISOString()));

export const PLANNER_CASES: PlannerCase[] = [
  { name: 'future and past pending, soonest first', now: NOW, tz: 'UTC', prefs: null, rows: [
    row('rem:b', B, '2026-12-18T15:00:00.000Z'), row('rem:a', A, '2026-12-18T13:00:00.000Z'), row('rem:old', C, '2026-12-18T09:00:00.000Z'), row('rem:old2', A, '2026-12-18T11:59:59.000Z') ] },
  { name: 'snoozed uses the snooze end, fired and dismissed are never planned', now: NOW, tz: 'UTC', prefs: null, rows: [
    row('rem:s1', A, '2026-12-18T08:00:00.000Z', { state: 'snoozed', snoozedUntil: '2026-12-18T14:00:00.000Z' }),
    row('rem:s2', B, '2026-12-18T08:00:00.000Z', { state: 'snoozed', snoozedUntil: '2026-12-18T11:00:00.000Z' }),
    row('rem:f', C, '2026-12-18T13:00:00.000Z', { state: 'fired' }), row('rem:d', C, '2026-12-18T13:30:00.000Z', { state: 'dismissed' }) ] },
  { name: 'trashed, archived, conflicted and vault items are never planned', now: NOW, tz: 'UTC', prefs: null, rows: [
    row('rem:ok', A, '2026-12-18T13:00:00.000Z'), row('rem:trash', B, '2026-12-18T13:00:00.000Z', { trashedAt: '2026-12-17T00:00:00.000Z' }),
    row('rem:arch', B, '2026-12-18T13:00:00.000Z', { archived: true }), row('rem:conf', B, '2026-12-18T13:00:00.000Z', { conflictOf: A }),
    row('rem:vault', B, '2026-12-18T13:00:00.000Z', { itemType: 'vault-note' }), row('rem:vault-past', B, '2026-12-18T10:00:00.000Z', { itemType: 'vault-login' }) ] },
  { name: 'pause all blocks everything and arms nothing', now: NOW, tz: 'UTC', prefs: { pauseAll: true }, rows: [ row('rem:a', A, '2026-12-18T13:00:00.000Z'), row('rem:p', B, '2026-12-18T10:00:00.000Z') ] },
  { name: 'the Android channel off blocks everything', now: NOW, tz: 'UTC', prefs: { channels: { 'android-notification': { enabled: false } } }, rows: [ row('rem:a', A, '2026-12-18T13:00:00.000Z') ] },
  { name: 'the reminder kind off blocks everything', now: NOW, tz: 'UTC', prefs: { channels: { 'android-notification': { kinds: { reminder: false } } } }, rows: [ row('rem:a', A, '2026-12-18T13:00:00.000Z') ] },
  { name: 'quiet hours defer to the end of the window in the device zone (UTC)', now: NOW, tz: 'UTC', prefs: QUIET, rows: [
    row('rem:late', A, '2026-12-18T23:30:00.000Z'), row('rem:early', B, '2026-12-19T03:00:00.000Z'), row('rem:day', C, '2026-12-18T15:00:00.000Z'), row('rem:edge', C, '2026-12-19T07:00:00.000Z') ] },
  { name: 'quiet hours are read in the device zone (New York), and a due reminder inside the window is deferred, not due', now: '2026-12-19T03:30:00.000Z', tz: 'America/New_York', prefs: QUIET, rows: [
    row('rem:evening', A, '2026-12-19T02:00:00.000Z'), row('rem:tonight', B, '2026-12-19T04:00:00.000Z'), row('rem:morning', C, '2026-12-19T13:00:00.000Z') ] },
  { name: 'only the nearest 64 are armed', now: NOW, tz: 'UTC', prefs: null, rows: many },
];

export function plannerGolden() {
  return PLANNER_CASES.map((c) => {
    const plan = planAlarms({ reminders: c.rows, prefs: parseNotifyPreferences(c.prefs), now: c.now, tz: c.tz, ...(c.cap === undefined ? {} : { cap: c.cap }) });
    return { name: c.name, now: c.now, tz: c.tz, prefs: c.prefs, rows: c.rows, expected: { arm: plan.arm, dueIds: plan.dueIds, dueItemIds: plan.dueItemIds, blocked: plan.blocked } };
  });
}
