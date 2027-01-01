import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NOTIFY_CHANNELS, NOTIFY_COUNT_MAX, NOTIFY_KINDS, buildNotificationPayload, collectDueCounts, defaultNotifyPreferences, normalizeNotifyCounts,
} from '@dude-devtools/savesphere';
import type { CollectItem, NotifyPreferences, Reminder } from '@dude-devtools/savesphere';
import { listAudit } from '../../../security/audit.js';
import { startStructureHub } from '../../../server/savesphere-structure-test-helpers.js';
import type { StructureHub } from '../../../server/savesphere-structure-test-helpers.js';
import { createDigestService } from '../digest/digest-service.js';
import { readDigestState, writeDigestState } from '../digest/digest-state.js';
import {
  DAY, OWNER, S, SENTINELS, WORLD_COUNTS, WORLD_IDS, createSendWorld, everythingSent, seedWorld, sentGraphBodies, sentMimes,
} from './notify-gate-fixture.js';

/**
 * THE CONTENT-FREE GATE, every channel (32-SS5, Milestone 1045, PD-260, PD-264). One world of items, reminders, tasks and cards whose titles, notes, tags, property values and notebook names each carry a unique
 * sentinel; every outgoing path is driven (the portable payload builder, the due counts, the Hub test route, the digest through Gmail and Graph, the digest test route, the audit trail) and NO sentinel may appear
 * in any byte that leaves, with every encoding undone. The oracle is the PD text: a notification is a count, a fixed sentence and a path; the vault, the trash and archived items are never counted.
 * The desktop toast frame is proven in `apps/device-agent/src/savesphere/notify/notify-content-free-gate.spec.ts` (the Hub cannot import the Agent).
 */
const SENTENCE = /^\d{1,5} (reminders? (is|are) due|tasks? (is|are) due today|cards? (is|are) due|items? to review|things need your attention)$/;
const PATH = /^\/(app|savesphere\/(reminders|agenda|review|resurfaced|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))$/;

function expectClean(text: string, what: string): void {
  for (const sentinel of SENTINELS) expect(text, `${what} leaks ${sentinel}`).not.toContain(sentinel);
  expect(text, `${what} carries sentinel-shaped text`).not.toMatch(/SENT-[A-Z]+-/);
}

describe('the portable builders', () => {
  const HOSTILE_COUNTS: unknown[] = [
    Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0, 0.9, 1.9, 9999, 10_000, 1e9, Number.MAX_SAFE_INTEGER, '5', S.title, { valueOf: () => 5 }, { toString: () => S.note }, [S.tag], null, undefined, true, 10n,
  ];
  const HOSTILE_IDS: unknown[] = [S.title, [S.note], [S.tag, S.property], 'not-an-id', [''], Array.from({ length: 60 }, () => WORLD_IDS.note), [`${WORLD_IDS.note}/../${S.title}`], [`${WORLD_IDS.note}?q=${S.note}`], { 0: WORLD_IDS.note, length: 1 }, null, 42];

  it('every channel and kind, with hostile counts, ids, locale and extra fields, yields only a closed sentence, a count and a path', () => {
    let built = 0;
    for (const channel of NOTIFY_CHANNELS) {
      for (const kind of NOTIFY_KINDS) {
        for (const count of HOSTILE_COUNTS) {
          for (const ids of HOSTILE_IDS) {
            const input = { channel, counts: { [kind]: count, [S.title]: 9, title: S.title }, ids: { [kind]: ids, [S.note]: [S.tag] }, locale: S.property, title: S.card, text: S.task, deepLink: S.trashed, publicText: S.archived };
            const payload = buildNotificationPayload(input as never);
            if (payload === null) continue;
            built += 1;
            expectClean(JSON.stringify(payload), `${channel}/${kind}`);
            expect(payload.text).toMatch(SENTENCE);
            expect(payload.deepLink).toMatch(PATH);
            expect(payload.title).toBe('DUDE-DevTools');
            expect(payload.publicText).toBe('DUDE-DevTools');
            for (const k of NOTIFY_KINDS) expect(payload.counts[k]).toBeGreaterThanOrEqual(0);
            for (const k of NOTIFY_KINDS) expect(payload.counts[k]).toBeLessThanOrEqual(NOTIFY_COUNT_MAX);
            expect(Object.keys(payload).sort()).toEqual(['channel', 'count', 'counts', 'deepLink', 'kind', 'publicText', 'text', 'title']);
          }
        }
      }
    }
    expect(built).toBeGreaterThan(500);
  });

  it('counts clamp to 0..9,999 per kind, whatever is handed in, and the combined text never exceeds four kinds of 9,999', () => {
    expect(normalizeNotifyCounts({ reminder: 1e12, task: -5, cards: Number.NaN, review: '7' })).toEqual({ reminder: 9999, task: 0, cards: 0, review: 0 });
    const huge = buildNotificationPayload({ channel: 'in-app', counts: { reminder: 1e9, task: 1e9, cards: 1e9, review: 1e9 } })!;
    expect(huge.text).toBe('39996 things need your attention');
    expect(huge.count).toBe(4 * NOTIFY_COUNT_MAX);
    expect(buildNotificationPayload({ channel: 'email-digest', counts: { cards: 12_345 } })!.text).toBe('9999 cards are due');
  });

  it('collectDueCounts clamps the delivered counts to 9,999 over 10,500 due reminders, and never counts the vault, the trash, archived, shared or unknown items', () => {
    const items: CollectItem[] = [{ id: 'live', type: 'note', archived: false, trashedAt: null }];
    const reminders: Reminder[] = Array.from({ length: 10_500 }, (_, n) => ({ id: `r${n}`, itemId: 'live', kind: 'custom', at: '2026-12-01T00:00:00.000Z', state: 'pending', updatedAt: '2026-12-01T00:00:00.000Z' }));
    const excluded: CollectItem[] = [
      { id: 'vault-type', type: 'secure-note', archived: false, trashedAt: null }, { id: 'vault-flag', type: 'note', archived: false, trashedAt: null, vault: true }, { id: 'trash', type: 'note', archived: false, trashedAt: 'x' },
      { id: 'arch', type: 'note', archived: true, trashedAt: null }, { id: 'shared', type: 'note', archived: false, trashedAt: null, shared: true },
    ];
    for (const e of [...excluded.map((i) => i.id), 'not-in-items']) reminders.push({ id: `x-${e}`, itemId: e, kind: 'custom', at: '2026-12-01T00:00:00.000Z', state: 'pending', updatedAt: '2026-12-01T00:00:00.000Z' });
    const result = collectDueCounts({ now: '2026-12-02T00:00:00.000Z', tz: 'UTC', items: [...items, ...excluded], reminders, tasks: [], cardState: [], resurfaceCandidates: [], prefs: defaultNotifyPreferences() });
    expect(result.raw.reminder).toBe(10_500);
    expect(result.counts.reminder).toBe(9999);
    expect(buildNotificationPayload({ channel: 'in-app', counts: result.counts })!.text).toBe('9999 reminders are due');
    // Without the live item, every reminder is on an item that must not notify: nothing at all.
    const none = collectDueCounts({ now: '2026-12-02T00:00:00.000Z', tz: 'UTC', items: excluded, reminders: reminders.slice(10_500), tasks: [], cardState: [], resurfaceCandidates: [], prefs: defaultNotifyPreferences() });
    expect(none.counts).toEqual({ reminder: 0, task: 0, cards: 0, review: 0 });
  });
});

describe('the Hub world, every outgoing path', () => {
  const world = createSendWorld(() => Date.now());
  let t: StructureHub;
  const seen: string[] = [];
  const prefsWith = (over: (p: NotifyPreferences) => void = () => undefined): NotifyPreferences => {
    const prefs = defaultNotifyPreferences();
    prefs.digest = { enabled: true, cadence: 'daily', time: '00:00', weekday: 1 };
    prefs.channels['email-digest'].enabled = true;
    over(prefs);
    return prefs;
  };

  beforeAll(async () => {
    t = await startStructureHub({ digest: ({ ctx, resurface, notify }) => createDigestService({ ctx, resurface, notify, ...world.deps({ imap: true }) }) });
    seedWorld(t.sdb.db, Date.now());
  });
  afterAll(async () => { await t.close(); });

  const baseline = (daysAgo: number): void => {
    const db = t.sdb.db;
    writeDigestState(db, { ...readDigestState(db), since: new Date(Date.now() - daysAgo * DAY).toISOString() }, new Date().toISOString());
  };

  it('counts the world by the rules on every channel, and the vault, trash, archive, conflict copy and a note moved into the vault stay out', () => {
    for (const channel of NOTIFY_CHANNELS) {
      const { counts } = t.resurface.dueCounts({ prefs: prefsWith(), channel, tz: 'UTC' });
      const expected = channel === 'desktop-toast' || channel === 'android-notification' ? { ...WORLD_COUNTS, cards: 0 } : WORLD_COUNTS;
      expect(counts, channel).toEqual(expected);
      const payload = buildNotificationPayload({ channel, counts, ids: { reminder: [WORLD_IDS.note], task: [WORLD_IDS.task], cards: [WORLD_IDS.card] } })!;
      seen.push(JSON.stringify(payload));
      expectClean(JSON.stringify(payload), channel);
      expect(payload.deepLink).toMatch(PATH);
    }
    // The reminders of the trashed, archived, conflict-copy and moved-into-the-vault items exist (four extra pending rows) and are NOT counted.
    expect((t.sdb.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE state = 'pending'").get() as { n: number }).n).toBe(5);
  });

  it('the Hub notification test route answers a count, a fixed sentence and a path for every channel and kind, and refuses every hostile body', async () => {
    for (const channel of NOTIFY_CHANNELS) {
      for (const kind of NOTIFY_KINDS) {
        for (const count of [1, 2, 9999]) {
          const res = await t.call('POST', '/savesphere/notifications/test', { channel, kind, count });
          expect(res.status).toBe(200);
          expect(res.json.payload.text).toMatch(SENTENCE);
          expect(res.json.payload.deepLink).toMatch(PATH);
          expect(res.json.payload.count).toBe(count);
          seen.push(res.raw.body);
        }
      }
    }
    const hostile: unknown[] = [
      { channel: 'in-app', title: S.title }, { channel: 'in-app', text: S.note }, { channel: 'in-app', ids: [S.tag] }, { channel: S.notebook }, { channel: 'in-app', kind: S.property }, { channel: 'in-app', count: 10_000 },
      { channel: 'in-app', count: -1 }, { channel: 'in-app', count: 1.5 }, { channel: 'in-app', count: S.title }, { channel: 'in-app', count: 0 },
    ];
    for (const body of hostile) {
      const res = await t.call('POST', '/savesphere/notifications/test', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      seen.push(res.raw.body);
    }
  });

  it('the scheduled digest through Gmail carries the three counts of the world and none of its text, in the headers, the plain part, the HTML part or the wire', async () => {
    world.grants.add('g1');
    t.digest!.update({ enabled: true, cadence: 'daily', time: '00:00', weekday: 1, accountId: 'g1' }, OWNER);
    baseline(3);
    expect(await t.digest!.runDue()).toEqual({ outcome: 'sent' });
    const [mime] = sentMimes(world);
    expect(mime).toBeDefined();
    expect(mime!.parts[0]).toContain('- 1 reminder is due');
    expect(mime!.parts[0]).toContain('- 1 task is due today');
    expect(mime!.parts[0]).toContain('- 1 card is due');
    expect(mime!.parts[0]).not.toContain('to review');
    expect(mime!.headers.find((h) => h.startsWith('Subject:'))).toBe('Subject: DUDE-DevTools digest: 3 things need your attention');
    expect(mime!.parts).toHaveLength(2);
    expectClean(everythingSent(world), 'the Gmail wire');
  });

  it('the scheduled digest through Microsoft Graph carries the same counts and none of the text, in the JSON body of sendMail', async () => {
    world.grants.add('m1');
    t.digest!.update({ enabled: true, cadence: 'daily', time: '00:00', weekday: 1, accountId: 'm1' }, OWNER);
    baseline(3);
    expect(await t.digest!.runDue()).toEqual({ outcome: 'sent' });
    const [body] = sentGraphBodies(world);
    expect(body!.message.subject).toBe('DUDE-DevTools digest: 3 things need your attention');
    expect(body!.message.body.content).toContain('1 reminder is due');
    expect(body!.message.toRecipients).toEqual([{ emailAddress: { address: 'owner@example.test' } }]);
    expect(Object.keys(body!.message).sort()).toEqual(['body', 'subject', 'toRecipients']);
    expectClean(everythingSent(world), 'the Graph wire');
    expectClean(world.graph.sent.map((s) => `${s.authorization}${s.body}`).join('\n'), 'the Graph fake');
  });

  it('the digest state, the digest test route and the preview carry no text of the world either', async () => {
    const state = await t.call('GET', '/savesphere/notifications/digest');
    expect(state.status).toBe(200);
    const test = await t.call('POST', '/savesphere/notifications/digest/test', {});
    expect(test.json).toMatchObject({ sent: true });
    seen.push(state.raw.body, test.raw.body);
    // The test send uses fixed example numbers: it is not the world's counts.
    const last = sentGraphBodies(world).at(-1)!;
    expect(last.message.subject).toBe('DUDE-DevTools digest (test)');
    expectClean(everythingSent(world), 'the wire after the test send');
  });

  it('the audit trail of the whole run (the Hub audit log and the SaveSphere outbox) is channels, counts, ids and closed words only', () => {
    const hubAudit = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 200 }));
    const outbox = JSON.stringify(t.rows('SELECT event, actor_kind, actor_id, payload_json FROM audit_outbox'));
    expectClean(hubAudit, 'the Hub audit log');
    expectClean(outbox, 'the audit outbox');
    expectClean(seen.join('\n'), 'every route answer');
    const digestRows = (listAudit(t.h.hub.hub.db, { limit: 200 }) as Array<{ event: string; detail: Record<string, unknown> }>).filter((r) => r.event === 'savesphere.email-digest-sent');
    expect(digestRows.length).toBeGreaterThanOrEqual(3);
    for (const row of digestRows) {
      expect(Object.keys(row.detail).filter((k) => !['outboxRef'].includes(k)).sort()).toEqual(expect.arrayContaining(['account', 'provider', 'review', 'reminder', 'task', 'cards', 'test', 'total']));
      expect(JSON.stringify(row.detail)).not.toContain('owner@example.test');
    }
  });
});

describe('the Android Kotlin golden tables', () => {
  const dir = fileURLToPath(new URL('../../../../../mobile/modules/dude-devtools-alarms/fixtures/', import.meta.url));
  const FILES = ['notify-payload-golden.json', 'deep-link-golden.json', 'planner-golden.json'];
  // `apps/mobile/src/savesphere/notify/alarm-golden.spec.ts` regenerates these tables from the portable code and fails on drift (and checks `title`). This gate adds the closed-vocabulary proof.
  const KEYS = new Set([
    'accept', 'reject', 'listPath', 'rows', 'count', 'idsName', 'ids', 'shownCount', 'title', 'text', 'publicText', 'deepLink', 'name', 'now', 'tz', 'prefs', 'id', 'itemId', 'itemType', 'kind', 'at', 'state', 'snoozedUntil',
    'trashedAt', 'archived', 'conflictOf', 'expected', 'arm', 'dueIds', 'dueItemIds', 'blocked', 'pauseAll', 'channels', 'android-notification', 'enabled', 'kinds', 'reminder', 'quietHours', 'start', 'end',
    // The per-kind and combined payload rows (Milestone 1109): a case label, and per-kind counts and ids. Their values are pinned below.
    'kindRows', 'counts', ...NOTIFY_KINDS,
  ]);
  const KIND_LABEL = /^((one|several) (task|cards|review)( without an id)?|(two|four) kinds)$/;
  const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const walk = (value: unknown, visit: (key: string, value: unknown) => void, key = ''): void => {
    if (Array.isArray(value)) { for (const v of value) walk(v, visit, key); return; }
    if (typeof value === 'object' && value !== null) { for (const [k, v] of Object.entries(value)) { visit(k, v); walk(v, visit, k); } return; }
  };

  it('has no key a title, a note, a tag, a property or a notebook name could travel in, and every free-text value is the fixed title, a closed sentence, a path or an id', () => {
    for (const file of FILES) {
      const json = JSON.parse(readFileSync(`${dir}${file}`, 'utf8')) as unknown;
      walk(json, (key, value) => {
        expect(KEYS.has(key), `${file} has an unexpected key "${key}"`).toBe(true);
        if (key === 'title' || key === 'publicText') expect(value, `${file}.${key}`).toBe('DUDE-DevTools');
        if (key === 'text') expect(String(value), `${file}.text`).toMatch(SENTENCE);
        if (key === 'deepLink') expect(String(value), `${file}.deepLink`).toMatch(PATH);
        if (key === 'itemId') expect(String(value), `${file}.itemId`).toMatch(/^[0-9a-f-]{36}$/i);
      });
      expectClean(readFileSync(`${dir}${file}`, 'utf8'), file);
    }
  });

  it('holds only a closed case label, numbers and ids as the input of every per-kind payload row', () => {
    const { kindRows } = JSON.parse(readFileSync(`${dir}notify-payload-golden.json`, 'utf8')) as { kindRows: Array<Record<string, Record<string, unknown>>> };
    expect(kindRows.length).toBeGreaterThan(8);
    for (const row of kindRows) {
      expect(Object.keys(row).sort()).toEqual(['counts', 'deepLink', 'ids', 'name', 'shownCount', 'text']);
      expect(String(row['name'])).toMatch(KIND_LABEL);
      expect(typeof row['shownCount']).toBe('number');
      for (const [kind, count] of Object.entries(row['counts']!)) {
        expect(NOTIFY_KINDS).toContain(kind);
        expect(Number.isInteger(count), `${kind} count`).toBe(true);
      }
      for (const [kind, ids] of Object.entries(row['ids']!)) {
        expect(NOTIFY_KINDS).toContain(kind);
        for (const id of ids as unknown[]) expect(String(id)).toMatch(UUID);
      }
    }
  });
});
