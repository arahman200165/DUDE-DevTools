import { describe, expect, it } from 'vitest';
import { NOTIFY_METHODS, NOTIFY_TOAST_COUNT_MAX, parseAgentEvent, parseToastRequest } from '@dude-devtools/contracts';
import type { SaveSphereToastRequest } from '@dude-devtools/contracts';
import { defaultNotifyPreferences, isNotifyDeepLink, parseNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyPreferences, Reminder } from '@dude-devtools/savesphere';
import { createNotifySweeper } from './notify-sweeper.js';
import type { NotifySnapshot } from './notify-snapshot.js';

/**
 * Milestone 1045 gate (32-SS5, PD-260, PD-264): the Agent's reminder sweeper fed HOSTILE replica data and hostile preferences. The sweeper decides and builds the toast ONLY with `buildNotificationPayload`; whatever the
 * replica holds (ids that are not ids, instants that are not instants, a huge backlog, a vault or trashed item) and whatever a preference row says, every frame it emits must pass the strict contract parser AND the portable
 * `isNotifyDeepLink`, carry no replica text, and never throw. (1040's spec runs a real replica of sentinel titles; this one attacks the ids, the instants, the counts and the preferences.)
 */
const NOW = '2026-12-18T10:00:00.000Z';
const T0 = '2026-12-01T00:00:00.000Z';
const SENTINEL = 'SENTINEL-Quarterly-Salary-9f3a';
const GOOD_ID = '0198f8a0-0000-7000-8000-00000000000a';
const OTHER_ID = '0198f8a0-0000-7000-8000-00000000000b';

const reminder = (itemId: string, at = '2026-12-18T09:00:00Z', over: Partial<Reminder> = {}): Reminder => ({ id: `rem:${itemId}:${at}`, itemId, kind: 'custom', at, state: 'pending', updatedAt: T0, ...over });
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, type: 'note', archived: false, trashedAt: null as string | null, ...over });
const snapshot = (over: Partial<NotifySnapshot> = {}): NotifySnapshot => ({ items: [], reminders: [], tasks: [], cardState: [], nextCardDueMs: null, ...over });

function run(snap: NotifySnapshot | null, prefs: NotifyPreferences = defaultNotifyPreferences(), connected = true) {
  const frames: string[] = [];
  const toasts: SaveSphereToastRequest[] = [];
  const armed: number[] = [];
  const sweeper = createNotifySweeper({
    read: () => snap, preferences: () => prefs, now: () => new Date(NOW), timeZone: () => 'UTC',
    emit: (toast) => { if (!connected) return false; toasts.push(toast); frames.push(JSON.stringify({ type: 'event', event: 'savesphere.notify.toast', toast })); return true; },
    timers: { set: (_fn, ms) => { armed.push(ms); return armed.length; }, clear: () => undefined },
  });
  sweeper.start();
  const result = sweeper.sweep();
  return { result, toasts, frames, armed, sweeper };
}

/** Everything the sweeper emits must survive the same two checks desktop main applies, as a wire frame. */
function expectWellFormed(toasts: readonly SaveSphereToastRequest[], frames: readonly string[]): void {
  for (const toast of toasts) {
    expect(parseToastRequest(toast)).toEqual(toast);
    expect(isNotifyDeepLink(toast.deepLink)).toBe(true);
    expect(toast.count).toBeGreaterThanOrEqual(1);
    expect(toast.count).toBeLessThanOrEqual(NOTIFY_TOAST_COUNT_MAX);
  }
  for (const frame of frames) expect(parseAgentEvent(JSON.parse(frame))).not.toBeNull();
}

describe('hostile ids never reach a link, a frame or a toast', () => {
  const HOSTILE_IDS = [
    SENTINEL, `${SENTINEL}/../../etc`, '../../settings', '/app', '//evil.example/x', 'https://evil.example/', 'javascript:alert(1)', 'data:text/html,x', `${GOOD_ID}/../x`, `${GOOD_ID}?x=1`, `${GOOD_ID}#x`, `${GOOD_ID}\n`, `${GOOD_ID} `,
    `${GOOD_ID}\u200b`, GOOD_ID.slice(0, -1), `${GOOD_ID}0`, GOOD_ID.replace('0198', '０１９８'), '__proto__', 'constructor', '', ' ', 'x'.repeat(100_000), '\0', '<script>alert(1)</script>', 'C:\\Windows\\win.ini',
  ];

  it.each(HOSTILE_IDS.map((id) => [id.slice(0, 40), id] as const))('a due reminder on item %j links to the list, never to that id, and the frame carries no id text', (_label, id) => {
    const { toasts, frames } = run(snapshot({ items: [item(id)], reminders: [reminder(id)] }));
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toEqual({ kind: 'reminder', count: 1, title: 'DUDE-DevTools', text: '1 reminder is due', deepLink: '/savesphere/reminders' });
    expectWellFormed(toasts, frames);
    expect(frames.join('')).not.toContain(SENTINEL);
    expect(frames.join('')).not.toMatch(/evil|javascript|etc|\.\.|<script/);
  });

  it('one genuine id links to the item (lower-cased), and a hostile id beside it never does', () => {
    const one = run(snapshot({ items: [item(GOOD_ID.toUpperCase())], reminders: [reminder(GOOD_ID.toUpperCase())] }));
    expect(one.toasts[0]!.deepLink).toBe(`/savesphere/${GOOD_ID}`);
    const two = run(snapshot({ items: [item(GOOD_ID), item(OTHER_ID)], reminders: [reminder(GOOD_ID), reminder(OTHER_ID)] }));
    expect(two.toasts[0]!.deepLink).toBe('/savesphere/reminders');
    const hostileTwo = run(snapshot({ items: [item(GOOD_ID), item('../../x')], reminders: [reminder(GOOD_ID), reminder('../../x')] }));
    expectWellFormed(hostileTwo.toasts, hostileTwo.frames);
    expect(hostileTwo.toasts[0]!.deepLink).toBe('/savesphere/reminders');
  });

  it('a reminder or task whose item is a vault, trashed, archived, shared or unknown item is not announced at all', () => {
    const snap = snapshot({
      items: [item(GOOD_ID, { vault: true }), item(OTHER_ID, { trashedAt: T0 }), item('0198f8a0-0000-7000-8000-00000000000c', { archived: true }), item('0198f8a0-0000-7000-8000-00000000000d', { shared: true }), item('0198f8a0-0000-7000-8000-00000000000e', { type: 'secure-note' }), item('0198f8a0-0000-7000-8000-00000000000f', { type: 'credential' })],
      reminders: ['', 'b', 'c', 'd', 'e', 'f', '1'].map((c) => reminder(`0198f8a0-0000-7000-8000-00000000000${c || 'a'}`, '2026-12-18T09:00:00Z', { id: `r${c}` })),
      tasks: [{ itemId: GOOD_ID, status: 'todo', due: '2026-12-18' }],
    });
    const { toasts } = run(snap);
    expect(toasts).toEqual([]);
  });
});

describe('hostile instants, statuses and cards are skipped, never thrown on', () => {
  const BAD_INSTANTS = ['', 'NaN', 'not a date', '9999-99-99', '2026-13-45T25:61:61Z', '+275760-09-13T00:00:00.001Z', '-000001-01-01T00:00:00Z', '0'.repeat(1000), SENTINEL, '2026-12-18T09:00:00Z; DROP TABLE reminders', '１２３４-12-18', 'Infinity', '2026-12-18T09:00:00+99:99'];

  it.each(BAD_INSTANTS.map((s) => [s.slice(0, 30), s] as const))('a reminder at %j and a task due %j never throw and give a well-formed result', (_label, bad) => {
    const snap = snapshot({
      items: [item(GOOD_ID), item(OTHER_ID, { type: 'task' })],
      reminders: [reminder(GOOD_ID, bad)],
      tasks: [{ itemId: OTHER_ID, status: 'todo', due: bad }],
      cardState: [{ itemId: GOOD_ID, state: 'review', due: bad } as never],
      nextCardDueMs: Number.NaN,
    });
    const out = run(snap, parseNotifyPreferences({ channels: { 'desktop-toast': { enabled: true, kinds: { reminder: true, task: true, cards: true, review: true } } } }));
    expectWellFormed(out.toasts, out.frames);
    expect(out.armed.every((ms) => Number.isFinite(ms) && ms >= 1_000 && ms <= 15 * 60_000)).toBe(true);
    expect(Number.isFinite(out.result.nextAt)).toBe(true);
  });

  it('a hostile task status or a card state that is not a state is not due', () => {
    const snap = snapshot({
      items: [item(GOOD_ID, { type: 'task' })],
      tasks: [{ itemId: GOOD_ID, status: SENTINEL, due: '2026-12-18' }, { itemId: GOOD_ID, status: '__proto__', due: '2026-12-17' }, { itemId: GOOD_ID, status: 'done', due: '2026-12-18' }],
    });
    const { toasts, frames } = run(snap);
    expectWellFormed(toasts, frames);
    expect(frames.join('')).not.toContain(SENTINEL);
  });
});

describe('a huge backlog is clamped and still a well-formed frame', () => {
  it('20,000 due reminders, tasks and cards give one toast within the contract count bound', () => {
    const n = 20_000;
    const ids = Array.from({ length: n }, (_, i) => `0198f8a0-0000-7000-8000-${i.toString(16).padStart(12, '0')}`);
    const snap = snapshot({
      items: ids.map((id) => item(id)),
      reminders: ids.map((id) => reminder(id)),
      tasks: ids.map((id) => ({ itemId: id, status: 'todo', due: '2026-12-18' })),
      cardState: ids.map((id) => ({ itemId: id, state: 'review', due: '2026-12-18T00:00:00Z' }) as never),
    });
    const prefs = parseNotifyPreferences({ channels: { 'desktop-toast': { enabled: true, kinds: { reminder: true, task: true, cards: true, review: true } } } });
    const { toasts, frames } = run(snap, prefs);
    expect(toasts).toHaveLength(1);
    expectWellFormed(toasts, frames);
    expect(toasts[0]!.count).toBeLessThanOrEqual(NOTIFY_TOAST_COUNT_MAX);
    expect(toasts[0]!.deepLink).toBe('/app');
    expect(toasts[0]!.text).toMatch(/^\d{1,5} things need your attention$/);
  });
});

describe('hostile preferences are the defaults, never an unexpected delivery', () => {
  const POLLUTED = [
    JSON.parse('{"__proto__":{"pauseAll":false,"channels":{"desktop-toast":{"enabled":true}}}}'), JSON.parse('{"constructor":{"prototype":{"pauseAll":true}}}'), JSON.parse('{"channels":{"__proto__":{"desktop-toast":{"enabled":false}}}}'),
    { pauseAll: 'yes', channels: 'x', quietHours: [] }, { pauseAll: NaN, channels: { 'desktop-toast': { enabled: 'true', kinds: 'all' } } }, { channels: { 'desktop-toast': { kinds: { reminder: 1, task: null } } }, quietHours: { start: 99, end: -1 } },
    null, 5, 'prefs', [], [[]], { [SENTINEL]: SENTINEL }, Object.assign(Object.create(null), { pauseAll: true }), { snoozeDefaultMinutes: -1 }, { snoozeDefaultMinutes: 1e12 }, { quietHours: { start: '25:00', end: '99:99', tz: SENTINEL } },
  ];

  it('parseNotifyPreferences is total on every shape, never pollutes Object.prototype, and gives something the sweeper can run with', () => {
    for (const raw of POLLUTED) {
      let prefs!: NotifyPreferences;
      expect(() => { prefs = parseNotifyPreferences(raw); }).not.toThrow();
      expect(({} as Record<string, unknown>)['pauseAll']).toBeUndefined();
      expect(({} as Record<string, unknown>)['channels']).toBeUndefined();
      const out = run(snapshot({ items: [item(GOOD_ID)], reminders: [reminder(GOOD_ID)] }), prefs);
      expectWellFormed(out.toasts, out.frames);
      expect(JSON.stringify(prefs)).not.toContain(SENTINEL);
    }
  });

  it('a pause in the stored row still pauses, and a hostile row never turns a switched-off channel on', () => {
    const paused = run(snapshot({ items: [item(GOOD_ID)], reminders: [reminder(GOOD_ID)] }), parseNotifyPreferences({ pauseAll: true }));
    expect(paused.toasts).toEqual([]);
    const off = run(snapshot({ items: [item(GOOD_ID)], reminders: [reminder(GOOD_ID)] }), parseNotifyPreferences({ channels: { 'desktop-toast': { enabled: false } }, __proto__: { channels: { 'desktop-toast': { enabled: true } } } }));
    expect(off.toasts).toEqual([]);
  });
});

describe('nothing is remembered when no desktop took the frame, and a hostile report cannot change what is announced', () => {
  it('a refused emit is retried on the next sweep, and notify.report refuses every shape but the three closed events', () => {
    const snap = snapshot({ items: [item(GOOD_ID)], reminders: [reminder(GOOD_ID)] });
    expect(run(snap, defaultNotifyPreferences(), false).result.fired).toBe(false);
    const parse = NOTIFY_METHODS['notify.report'].parse;
    for (const bad of [null, undefined, 0, '', 'shown', ['shown'], {}, { event: 'SHOWN' }, { event: 'shown ' }, { event: ['shown'] }, { event: { toString: () => 'shown' } }, { event: 'shown', extra: 1 }, { event: 'resume', count: 5 },
      JSON.parse('{"__proto__":{"event":"shown"}}'), JSON.parse('{"event":"shown","__proto__":{}}'), { event: '__proto__' }, { event: 'constructor' }, { event: SENTINEL }]) {
      expect(parse(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});
