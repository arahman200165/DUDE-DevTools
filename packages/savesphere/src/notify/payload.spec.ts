import { describe, expect, it } from 'vitest';
import { seeded } from '../resurface/resurface-testing.js';
import { NOTIFY_CHANNELS, NOTIFY_KINDS } from './model.js';
import { NOTIFICATION_PUBLIC_TEXT, NOTIFICATION_TITLE, NOTIFY_COUNT_MAX, NOTIFY_LIST_PATH, buildNotificationPayload, clampNotifyCount, deepLinkFor, isNotifyDeepLink, normalizeNotifyCounts, notifyMixedText, notifyTextFor } from './payload.js';

const ID = '0198f8a0-0000-7000-8000-000000000001';
const SENTINEL = 'SENTINEL-Quarterly-Salary-9f3a';

describe('content-free payload (Milestone 1039, PD-260)', () => {
  it('pluralises every kind', () => {
    expect(notifyTextFor('reminder', 1)).toBe('1 reminder is due');
    expect(notifyTextFor('reminder', 2)).toBe('2 reminders are due');
    expect(notifyTextFor('task', 1)).toBe('1 task is due today');
    expect(notifyTextFor('task', 3)).toBe('3 tasks are due today');
    expect(notifyTextFor('cards', 1)).toBe('1 card is due');
    expect(notifyTextFor('cards', 5)).toBe('5 cards are due');
    expect(notifyTextFor('review', 1)).toBe('1 item to review');
    expect(notifyTextFor('review', 4)).toBe('4 items to review');
  });

  it('builds one kind: the sentence, the generic title and public text, and the list link', () => {
    const payload = buildNotificationPayload({ channel: 'desktop-toast', counts: { reminder: 2 } })!;
    expect(payload).toEqual({
      channel: 'desktop-toast', kind: 'reminder', count: 2, counts: { reminder: 2, task: 0, cards: 0, review: 0 },
      title: NOTIFICATION_TITLE, text: '2 reminders are due', publicText: NOTIFICATION_PUBLIC_TEXT, deepLink: '/savesphere/reminders',
    });
    expect(NOTIFICATION_TITLE).toBe('DUDE-DevTools');
    expect(buildNotificationPayload({ channel: 'in-app', counts: { task: 3 } })).toMatchObject({ text: '3 tasks are due today', deepLink: '/savesphere/agenda' });
    expect(buildNotificationPayload({ channel: 'in-app', counts: { cards: 5 } })).toMatchObject({ text: '5 cards are due', deepLink: '/savesphere/review' });
    expect(buildNotificationPayload({ channel: 'email-digest', counts: { review: 4 } })).toMatchObject({ text: '4 items to review', deepLink: '/savesphere/resurfaced' });
  });

  it('combines several kinds into ONE replaced-by-count notification that opens the Home panels', () => {
    const payload = buildNotificationPayload({ channel: 'android-notification', counts: { reminder: 1, task: 2 } })!;
    expect(payload).toMatchObject({ kind: 'mixed', count: 3, text: '3 things need your attention', deepLink: '/app' });
    expect(payload.counts).toEqual({ reminder: 1, task: 2, cards: 0, review: 0 });
    expect(notifyMixedText(7)).toBe('7 things need your attention');
  });

  it('produces no payload for zero, missing, negative or unreadable counts, or an unknown channel', () => {
    expect(buildNotificationPayload({ channel: 'in-app', counts: {} })).toBeNull();
    expect(buildNotificationPayload({ channel: 'in-app', counts: { reminder: 0, task: -4, cards: Number.NaN, review: 0.4 } })).toBeNull();
    expect(buildNotificationPayload({ channel: 'sms' as never, counts: { reminder: 3 } })).toBeNull();
    expect(buildNotificationPayload(undefined as never)).toBeNull();
    expect(buildNotificationPayload({ channel: 'in-app', counts: null as never })).toBeNull();
  });

  it('clamps counts to a whole number from 0 to 9,999', () => {
    expect(clampNotifyCount(3.9)).toBe(3);
    expect(clampNotifyCount(-1)).toBe(0);
    expect(clampNotifyCount(1e9)).toBe(NOTIFY_COUNT_MAX);
    expect(clampNotifyCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampNotifyCount('5')).toBe(0);
    expect(buildNotificationPayload({ channel: 'in-app', counts: { reminder: 123456 } })).toMatchObject({ count: 9999, text: '9999 reminders are due' });
    expect(buildNotificationPayload({ channel: 'in-app', counts: { cards: 1.9 } })?.text).toBe('1 card is due');
    expect(normalizeNotifyCounts({ reminder: 2, task: '9', toString: 4 })).toEqual({ reminder: 2, task: 0, cards: 0, review: 0 });
  });

  it('links an id only for exactly one item of exactly one kind, and falls back to the list for a bad id', () => {
    expect(buildNotificationPayload({ channel: 'in-app', counts: { reminder: 1 }, ids: { reminder: [ID] } })?.deepLink).toBe(`/savesphere/${ID}`);
    expect(buildNotificationPayload({ channel: 'in-app', counts: { reminder: 2 }, ids: { reminder: [ID] } })?.deepLink).toBe('/savesphere/reminders');
    expect(buildNotificationPayload({ channel: 'in-app', counts: { reminder: 1, task: 1 }, ids: { reminder: [ID] } })?.deepLink).toBe('/app');
    expect(buildNotificationPayload({ channel: 'in-app', counts: { reminder: 1 }, ids: { reminder: ['../../etc/passwd'] } })?.deepLink).toBe('/savesphere/reminders');
    expect(buildNotificationPayload({ channel: 'in-app', counts: { cards: 1 }, ids: { cards: [ID] } })?.deepLink).toBe('/savesphere/review');
  });

  describe('deepLinkFor', () => {
    it('is a path built from constants for every kind', () => {
      for (const kind of [...NOTIFY_KINDS, 'mixed'] as const) expect(deepLinkFor({ kind })).toBe(NOTIFY_LIST_PATH[kind]);
      expect(deepLinkFor({ kind: 'task', ids: [] })).toBe('/savesphere/agenda');
      expect(deepLinkFor({ kind: 'task', ids: [ID, '0198f8a0-0000-7000-8000-000000000002'] })).toBe('/savesphere/agenda');
      expect(deepLinkFor({ kind: 'review', ids: [ID.toUpperCase()] })).toBe(`/savesphere/${ID}`);
    });

    it('rejects anything that is not an id, all or nothing, and never makes a URL', () => {
      const bad = ['', 'abc', `${ID}/../x`, `${ID}?q=1`, `${ID}#x`, 'https://evil.example/0198f8a0-0000-7000-8000-000000000001', '//evil.example', SENTINEL, ' ' + ID, `${ID}\n`, 'javascript:alert(1)', 42, null, {}];
      for (const id of bad) expect(deepLinkFor({ kind: 'reminder', ids: [id as string] })).toBeNull();
      expect(deepLinkFor({ kind: 'reminder', ids: [ID, 'nope'] })).toBeNull();
      expect(deepLinkFor({ kind: 'bogus' as never })).toBeNull();
      expect(deepLinkFor({ kind: 'reminder', ids: 'x' as never })).toBeNull();
      expect(deepLinkFor({ kind: 'task', ids: Array.from({ length: 51 }, () => ID) })).toBeNull();
      for (const kind of [...NOTIFY_KINDS, 'mixed'] as const) {
        const link = deepLinkFor({ kind, ids: [ID] })!;
        expect(link).toMatch(/^\/[a-z/0-9-]+$/);
        expect(link).not.toMatch(/:|\/\/|\?|#/);
      }
    });
  });

  describe('the content-free invariant', () => {
    it('has no field a title can be passed in (type level)', () => {
      // @ts-expect-error counts take numbers, not text
      buildNotificationPayload({ channel: 'in-app', counts: { reminder: 'Title' } });
      // @ts-expect-error there is no title field
      buildNotificationPayload({ channel: 'in-app', counts: { reminder: 1 }, title: 'Title' });
      // @ts-expect-error a locale is an enum
      buildNotificationPayload({ channel: 'in-app', counts: { reminder: 1 }, locale: 'Title' });
      // @ts-expect-error a channel is an enum
      buildNotificationPayload({ channel: 'Title', counts: { reminder: 1 } });
      expect(true).toBe(true);
    });

    it('never lets a sentinel string through any public entry point (a seeded fuzz)', () => {
      const rand = seeded(260);
      const hostile = (): unknown => {
        const options: unknown[] = [SENTINEL, `${SENTINEL}${ID}`, { toString: () => SENTINEL }, [SENTINEL], { title: SENTINEL }, Number(SENTINEL), 3, 0, -2, 1e12, `${ID}`, null, undefined];
        return options[Math.floor(rand() * options.length)];
      };
      const outputs: unknown[] = [];
      for (let i = 0; i < 300; i += 1) {
        const counts: Record<string, unknown> = {};
        for (const key of [...NOTIFY_KINDS, 'title', 'text', 'name', SENTINEL]) if (rand() < 0.6) counts[key] = hostile();
        const ids: Record<string, unknown> = {};
        for (const key of [...NOTIFY_KINDS, SENTINEL]) if (rand() < 0.5) ids[key] = rand() < 0.5 ? [hostile(), hostile()] : hostile();
        const channel = rand() < 0.2 ? hostile() : NOTIFY_CHANNELS[Math.floor(rand() * NOTIFY_CHANNELS.length)];
        const input = { channel, counts, ids, locale: rand() < 0.5 ? hostile() : 'en', title: SENTINEL, text: SENTINEL, publicText: SENTINEL, deepLink: SENTINEL };
        outputs.push(buildNotificationPayload(input as never));
        outputs.push(normalizeNotifyCounts(counts));
        outputs.push(deepLinkFor({ kind: hostile() as never, ids: [hostile()] as never }));
        outputs.push(deepLinkFor({ kind: NOTIFY_KINDS[i % 4]!, ids: [hostile()] as never }));
        outputs.push(notifyTextFor(NOTIFY_KINDS[i % 4]!, hostile() as never));
        outputs.push(notifyMixedText(hostile() as never));
        outputs.push(clampNotifyCount(hostile()));
      }
      const text = JSON.stringify(outputs);
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain('Quarterly');
      expect(text).not.toContain('Salary');
      for (const payload of outputs) {
        if (payload === null || typeof payload !== 'object' || !('text' in payload)) continue;
        const p = payload as { title: string; text: string; publicText: string; deepLink: string };
        expect(p.title).toBe('DUDE-DevTools');
        expect(p.publicText).toBe('DUDE-DevTools');
        expect(p.text).toMatch(/^\d+ (reminders? (is|are) due|tasks? (is|are) due today|cards? (is|are) due|items? to review|things need your attention)$/);
        expect(p.deepLink).toMatch(/^\/(app|savesphere\/(reminders|agenda|review|resurfaced|[0-9a-f-]{36}))$/);
      }
    });
  });
  describe('isNotifyDeepLink (Milestone 1040: a receiver checks a link before navigating)', () => {
    it('accepts exactly what the builder produces', () => {
      for (const kind of [...NOTIFY_KINDS, 'mixed'] as const) {
        expect(isNotifyDeepLink(deepLinkFor({ kind }))).toBe(true);
        expect(isNotifyDeepLink(deepLinkFor({ kind, ids: [ID] }))).toBe(true);
      }
      expect(isNotifyDeepLink(`/savesphere/${ID}`)).toBe(true);
    });

    it('refuses anything that is not one of those paths', () => {
      for (const bad of [
        '', '/', '/savesphere', '/savesphere/', '/savesphere/reminders/', '/savesphere/reminders?x=1', '/savesphere/reminders#a', '//evil.example/savesphere/reminders', 'https://evil.example/savesphere/reminders',
        'javascript:alert(1)', 'dude-devtools://tool/base64', '/savesphere/../settings', '/savesphere/%2e%2e/settings', '/savesphere/not-an-id', `/savesphere/${ID}/x`, `/savesphere/${ID}?q=1`, '/settings', '/app/x', '\\savesphere\\reminders',
        `/savesphere/${SENTINEL}`, 'x'.repeat(500), null, undefined, 42, {}, [],
      ]) expect(isNotifyDeepLink(bad)).toBe(false);
    });
  });
});
