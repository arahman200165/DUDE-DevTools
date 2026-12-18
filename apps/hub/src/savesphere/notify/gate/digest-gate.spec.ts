import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY, HOUR, OWNER, S, SENTINELS, WORLD_COUNTS, openServiceRig, seedWorld, sentGraphBodies, sentMimes, everythingSent } from './notify-gate-fixture.js';
import type { ServiceRig } from './notify-gate-fixture.js';
import { readNotifyPreferences } from '../notify-service.js';
import { readDigestState, writeDigestState } from '../digest/digest-state.js';
import { writeReminderSettings } from '../../structure/reminder-settings.js';

/**
 * The digest SCHEDULE, PREFERENCES and RECIPIENT on the real digest service (32-SS5, Milestone 1045, PD-260): the tick of the queue kind `notify.email-digest` is driven over simulated days with a controllable clock, a
 * real `savesphere.db` and fake providers. Oracles are written from the PD text (a slot per local day at the chosen wall time; at most ONE catch-up after downtime; a paused Hub leaves the digest due; an empty day sends
 * nothing; the message goes to the connected account itself) and NOT from the schedule functions the service uses. The failure matrix is in `digest-failures-gate.spec.ts`.
 */
const iso = (rig: ServiceRig): string => new Date(rig.f.vault.now()).toISOString();
const setClock = (rig: ServiceRig, at: string): void => { rig.f.vault.advance(Date.parse(at) - rig.f.vault.now()); };
const setZone = (rig: ServiceRig, zone: string): void => { writeReminderSettings(rig.f.notes.ctx, { ownerTimeZone: zone }, OWNER); };

/** Runs the tick every `stepMs` for `spanMs` (the queue's own tick is 5 minutes); returns the instants at which a digest was sent. */
async function drive(rig: ServiceRig, spanMs: number, stepMs: number, skip: (nowMs: number) => boolean = () => false): Promise<{ sends: string[]; outcomes: Map<string, number>; ticks: number[] }> {
  const sends: string[] = [];
  const ticks: number[] = [];
  const outcomes = new Map<string, number>();
  for (let elapsed = 0; elapsed < spanMs; elapsed += stepMs) {
    rig.f.vault.advance(stepMs);
    if (skip(rig.f.vault.now())) continue;
    ticks.push(rig.f.vault.now());
    const result = await rig.service.runDue();
    outcomes.set(result.outcome, (outcomes.get(result.outcome) ?? 0) + 1);
    if (result.outcome === 'sent') sends.push(iso(rig));
  }
  return { sends, outcomes, ticks };
}

// Each case drives hundreds of ticks over a real SQLite database.
vi.setConfig({ testTimeout: 60_000 });

let rig: ServiceRig | undefined;
afterEach(() => { rig?.close(); rig = undefined; });

describe('the schedule on the real service', () => {
  it('daily at 08:00 UTC across 12 days with random downtimes: one send per slot at most, a catch-up is a single send, and no due slot waits past the first tick that sees it', async () => {
    rig = openServiceRig();
    rig.enable();
    rig.due();
    let seed = 1218;
    const rand = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    // The tick is down for stretches of up to 5 days (the Hub was off): no tick runs at all while it is down.
    const down: Array<[number, number]> = [];
    const start = rig.f.vault.now();
    for (let at = start + HOUR; at < start + 12 * DAY;) { const len = Math.floor(rand() * 5 * DAY); down.push([at, at + len]); at += len + Math.floor((4 + rand() * 30) * HOUR); }
    const { sends, ticks } = await drive(rig, 12 * DAY, HOUR, (now) => down.some(([a, b]) => now >= a && now < b));
    // The oracle: a slot is an instant 08:00:00Z of a day. A tick sends iff a slot lies in (last send or the start, tick]; then the baseline is that tick.
    const slotsBetween = (from: number, to: number): number => Math.floor((to - 8 * HOUR) / DAY) - Math.floor((from - 8 * HOUR) / DAY);
    const expected: string[] = [];
    let since = start;
    for (const tick of ticks) if (slotsBetween(since, tick) > 0) { expected.push(new Date(tick).toISOString()); since = tick; }
    expect(sends).toEqual(expected);
    expect(sends.length).toBeGreaterThan(3);
    // Never two sends inside one slot window, even when a downtime spanned many slots.
    const sendTimes = sends.map(Date.parse);
    sendTimes.forEach((time, n) => { if (n > 0) expect(slotsBetween(sendTimes[n - 1]!, time)).toBeGreaterThanOrEqual(1); });
    expect(rig.sent()).toBe(sends.length);
  });

  it('after a ten-day outage exactly ONE message goes out, at the first tick, and the next one waits for the next 08:00', async () => {
    rig = openServiceRig();
    rig.enable();
    rig.due();
    setClock(rig, '2026-12-11T12:00:00.000Z');
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    const rest = await drive(rig, 20 * HOUR, 5 * 60_000);
    expect(rest.sends).toEqual(['2026-12-12T08:00:00.000Z'].filter((s) => Date.parse(s) <= rig!.f.vault.now()));
    expect(rig.sent()).toBe(2);
    expect(readDigestState(rig.f.db).lastSentAt).toBe('2026-12-12T08:00:00.000Z');
  });

  it('weekly: a Wednesday 09:30 digest goes out on Wednesdays only, and a ten-day outage across a Wednesday still sends one', async () => {
    rig = openServiceRig();
    rig.enable({ cadence: 'weekly', time: '09:30', weekday: 3 });
    rig.due();
    // 2026-12-01 is a Tuesday: the slots are Dec 2, 9 and 16 at 09:30.
    const run = await drive(rig, 16 * DAY, 30 * 60_000);
    expect(run.sends).toEqual(['2026-12-02T09:30:00.000Z', '2026-12-09T09:30:00.000Z', '2026-12-16T09:30:00.000Z']);
    for (const at of run.sends) expect(new Date(at).getUTCDay()).toBe(3);
    const outage = openServiceRig();
    try {
      outage.enable({ cadence: 'weekly', time: '09:30', weekday: 3 });
      outage.due();
      setClock(outage, '2026-12-12T00:00:00.000Z');
      expect(await outage.service.runDue()).toEqual({ outcome: 'sent' });
      expect(await outage.service.runDue()).toEqual({ outcome: 'not-due' });
      setClock(outage, '2026-12-15T12:00:00.000Z');
      expect(await outage.service.runDue()).toEqual({ outcome: 'not-due' });
      setClock(outage, '2026-12-16T10:00:00.000Z');
      expect(await outage.service.runDue()).toEqual({ outcome: 'sent' });
      expect(outage.sent()).toBe(2);
    } finally { outage.close(); }
  });

  it('spring-forward day: a 02:30 slot that does not exist is sent once, at the first instant after the gap, and the days around it keep their own offsets', async () => {
    rig = openServiceRig();
    setClock(rig, '2027-03-12T12:00:00.000Z');
    setZone(rig, 'America/New_York');
    rig.enable({ time: '02:30' });
    rig.due();
    const run = await drive(rig, 3.5 * DAY, 15 * 60_000);
    // Mar 13 02:30 EST = 07:30Z; Mar 14 has no 02:30 (the clocks jump 02:00 to 03:00): the slot resolves AFTER the jump, the same way a reminder at a gap time does (reminder.spec: 03:30 EDT = 07:30Z); Mar 15 02:30 EDT = 06:30Z.
    expect(run.sends).toHaveLength(3);
    expect(run.sends[0]).toBe('2027-03-13T07:30:00.000Z');
    expect(Date.parse(run.sends[1]!)).toBeGreaterThanOrEqual(Date.parse('2027-03-14T07:00:00.000Z'));
    expect(Date.parse(run.sends[1]!)).toBeLessThan(Date.parse('2027-03-14T08:00:00.000Z'));
    expect(run.sends[2]).toBe('2027-03-15T06:30:00.000Z');
  });

  it('fall-back day: a 01:30 slot that happens twice is sent once, at its first occurrence', async () => {
    rig = openServiceRig();
    setClock(rig, '2027-11-05T12:00:00.000Z');
    setZone(rig, 'America/New_York');
    rig.enable({ time: '01:30' });
    rig.due();
    const run = await drive(rig, 3.5 * DAY, 15 * 60_000);
    // Nov 6 01:30 EDT = 05:30Z; Nov 7 01:30 EDT (first) = 05:30Z, and NOT again at the second 01:30 (EST) = 06:30Z; Nov 8 01:30 EST = 06:30Z.
    expect(run.sends).toEqual(['2027-11-06T05:30:00.000Z', '2027-11-07T05:30:00.000Z', '2027-11-08T06:30:00.000Z']);
  });

  it('a zone far from UTC with a half-hour offset keeps its wall time (Asia/Kolkata 08:00 is 02:30Z)', async () => {
    rig = openServiceRig();
    setZone(rig, 'Asia/Kolkata');
    rig.enable();
    rig.due();
    const run = await drive(rig, 2.5 * DAY, 15 * 60_000);
    expect(run.sends).toEqual(['2026-12-01T02:30:00.000Z', '2026-12-02T02:30:00.000Z', '2026-12-03T02:30:00.000Z']);
  });
});

describe('what the owner switched off', () => {
  const update = (r: ServiceRig, over: (p: ReturnType<typeof readNotifyPreferences>) => void): void => { const p = readNotifyPreferences(r.f.db); over(p); r.notify.updatePreferences(p, OWNER); };

  it('a pause spanning three slots sends nothing, then exactly one digest after it ends, and the next one is on schedule', async () => {
    rig = openServiceRig();
    rig.enable();
    rig.due();
    update(rig, (p) => { p.pauseAll = true; });
    const paused = await drive(rig, 3 * DAY, HOUR);
    expect(paused.sends).toEqual([]);
    expect(rig.sent()).toBe(0);
    update(rig, (p) => { p.pauseAll = false; });
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    expect(await rig.service.runDue()).toEqual({ outcome: 'not-due' });
    const after = await drive(rig, 2 * DAY, HOUR);
    expect(after.sends).toHaveLength(2);
    expect(rig.sent()).toBe(3);
  });

  it('the email channel switch off or the digest schedule off sends nothing at all, and neither error nor audit row is written for a day with nothing to send', async () => {
    rig = openServiceRig();
    rig.enable();
    rig.due();
    update(rig, (p) => { p.channels['email-digest'].enabled = false; });
    const off = await drive(rig, 3 * DAY, HOUR);
    expect(off.sends).toEqual([]);
    expect(rig.sent()).toBe(0);
    update(rig, (p) => { p.channels['email-digest'].enabled = true; p.digest.enabled = false; });
    expect((await drive(rig, 2 * DAY, HOUR)).sends).toEqual([]);
    expect(await rig.service.runDue()).toEqual({ outcome: 'off' });
    expect(rig.f.vault.outbox().filter((row) => row.event === 'savesphere.email-digest-sent')).toEqual([]);
  });

  it('a kind the owner turned off is absent from the message and its count is not in the subject', async () => {
    rig = openServiceRig();
    rig.enable();
    seedWorld(rig.f.db, rig.f.vault.now());
    update(rig, (p) => { p.channels['email-digest'].kinds.task = false; p.channels['email-digest'].kinds.cards = false; });
    rig.f.vault.advance(9 * HOUR);
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    const [mime] = sentMimes(rig.world);
    expect(mime!.parts[0]).toContain('1 reminder is due');
    expect(mime!.parts[0]).not.toMatch(/task|card/);
    expect(mime!.headers.find((h) => h.startsWith('Subject:'))).toBe('Subject: DUDE-DevTools digest: 1 thing needs your attention');
  });

  it('nothing due for a week: no message, one "nothing-to-send" outcome per slot and never a send', async () => {
    rig = openServiceRig();
    rig.enable();
    const run = await drive(rig, 7 * DAY, HOUR);
    expect(run.sends).toEqual([]);
    expect(run.outcomes.get('nothing-to-send')).toBe(7);
    expect(rig.sent()).toBe(0);
    expect(rig.f.vault.outbox().filter((row) => row.event === 'savesphere.email-digest-sent')).toEqual([]);
    // The moment something is due, the next slot sends.
    rig.due();
    const after = await drive(rig, 2 * DAY, HOUR);
    expect(after.sends).toHaveLength(2);
  });
});

describe('the recipient is always the connected account itself', () => {
  const addresses = (raw: string): string[] => raw.replace(/^Message-ID:.*$/gim, '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];

  it('Gmail and Graph, scheduled and test, even when the connection list shows another address: one To, equal to the From and to the provider-reported account, and no other address anywhere on the wire', async () => {
    rig = openServiceRig();
    rig.world.address.value = 'Real.Owner@Mail.Example.Test';
    rig.world.grants.add('m1');
    rig.enable();
    rig.due();
    expect(await rig.service.sendTest(OWNER)).toMatchObject({ sent: true, provider: 'gmail' });
    rig.f.vault.advance(9 * HOUR);
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    rig.service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'm1' }, OWNER);
    expect(await rig.service.sendTest(OWNER)).toMatchObject({ sent: true, provider: 'microsoft' });
    rig.f.vault.advance(DAY);
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    const mimes = sentMimes(rig.world);
    expect(mimes).toHaveLength(2);
    for (const mime of mimes) {
      expect(mime.headers.filter((h) => /^to:/i.test(h))).toEqual(['To: <Real.Owner@Mail.Example.Test>']);
      expect(mime.headers[0]).toBe('From: <Real.Owner@Mail.Example.Test>');
    }
    const graph = sentGraphBodies(rig.world);
    expect(graph).toHaveLength(2);
    for (const body of graph) expect(body.message.toRecipients).toEqual([{ emailAddress: { address: 'Real.Owner@Mail.Example.Test' } }]);
    const everything = everythingSent(rig.world);
    expect(new Set(addresses(everything))).toEqual(new Set(['Real.Owner@Mail.Example.Test']));
    expect(everything).not.toContain('o***@example.test');
  });

  it('an IMAP account stored as the sender (a damaged or old state row) is found by the tick and stops with imap-cannot-send, with no provider call', async () => {
    rig = openServiceRig({ imap: true });
    rig.enable();
    rig.due();
    writeDigestState(rig.f.db, { ...readDigestState(rig.f.db), accountId: 'i1' }, iso(rig));
    rig.f.vault.advance(9 * HOUR);
    expect(await rig.service.runDue()).toEqual({ outcome: 'failed', code: 'imap-cannot-send' });
    expect(await rig.service.runDue()).toEqual({ outcome: 'disabled', code: 'imap-cannot-send' });
    expect(await rig.service.sendTest(OWNER)).toEqual({ sent: false, code: 'imap-cannot-send', provider: null });
    expect(rig.world.wire).toEqual([]);
    expect(rig.service.state().disabledReason).toBe('imap-cannot-send');
  });

  it('a Hub with no public address cannot turn the digest on and leaves every stored setting as it was', () => {
    rig = openServiceRig();
    rig.world.grants.add('g1');
    rig.world.hub.url = undefined;
    const before = [JSON.stringify(readNotifyPreferences(rig.f.db)), JSON.stringify(readDigestState(rig.f.db)), rig.f.vault.outbox().length];
    expect(() => rig!.service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1' }, OWNER)).toThrowError(expect.objectContaining({ reason: 'no-hub-url' }));
    expect([JSON.stringify(readNotifyPreferences(rig.f.db)), JSON.stringify(readDigestState(rig.f.db)), rig.f.vault.outbox().length]).toEqual(before);
    expect(rig.service.state()).toMatchObject({ hubUrlConfigured: false, schedule: { enabled: false } });
  });
});

describe('what the digest leaves behind', () => {
  it('the audit rows, the stored state and the owner view of a whole life (set-up, send, failure, test, revoke) carry no text of the world', async () => {
    rig = openServiceRig();
    seedWorld(rig.f.db, rig.f.vault.now());
    rig.enable();
    rig.f.vault.advance(9 * HOUR);
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    const mime = sentMimes(rig.world)[0]!;
    expect(mime.parts[0]).toContain(`- ${WORLD_COUNTS.reminder} reminder is due`);
    rig.world.google.failures.set('/gmail/v1/users/me/messages/send', [{ status: 503 }]);
    rig.f.vault.advance(DAY);
    expect(await rig.service.runDue()).toEqual({ outcome: 'failed', code: 'unavailable' });
    await rig.service.sendTest(OWNER);
    await rig.service.revoke('g1', OWNER);
    const kept = JSON.stringify([rig.f.vault.outbox(), rig.f.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'notify%'").all(), rig.service.state(), everythingSent(rig.world)]);
    for (const sentinel of SENTINELS) expect(kept, sentinel).not.toContain(sentinel);
    expect(kept).not.toMatch(/SENT-[A-Z]+-/);
    expect(kept).not.toContain(S.title);
    const events = rig.f.vault.outbox().map((row) => row.event);
    expect(events).toEqual(expect.arrayContaining(['savesphere.email-digest-sent', 'savesphere.settings-changed']));
    for (const row of rig.f.vault.outbox().filter((r) => r.event === 'savesphere.email-digest-sent')) {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual(expect.arrayContaining(['account', 'cards', 'provider', 'reminder', 'review', 'task', 'test', 'total']));
      expect(JSON.stringify(payload)).not.toContain('@');
    }
  });
});
