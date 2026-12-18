import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIGEST_FAILURE_CODES } from '@dude-devtools/contracts/hub';
import { SEND_PATH } from '../../mail/gmail/fake-google.js';
import { DIGEST_BACKOFF_BASE_MS, DIGEST_BACKOFF_MAX_MS, DIGEST_BREAKER_FAILURES } from '../digest/digest-service.js';
import { readDigestState } from '../digest/digest-state.js';
import { ADDRESS, DAY, HOUR, OWNER, openServiceRig } from './notify-gate-fixture.js';
import type { ServiceRig } from './notify-gate-fixture.js';

/**
 * The digest's failure handling on the real service, both providers (32-SS5, Milestone 1045, PD-260): every closed outcome, bounded retries (four backoffs of 5 minutes x4 up to 6 hours), the stop after five in a
 * row, a success that resets the count, and the guarantee that no provider text, token or address ever reaches the state, the audit trail or the owner view. Oracles are from the PD text and the milestone entry.
 * (Sender-level status mapping is in `senders.spec.ts`; the single-case service paths are in `digest-service.spec.ts`.)
 */
vi.setConfig({ testTimeout: 60_000 });
const MIN = 60_000;
const PROVIDER_TEXT = 'Marker error text that must never be kept: subject Subject-MARKER';
type Provider = 'gmail' | 'microsoft';

/** Queues one provider answer for the next send (the Gmail fake and the Graph fake name their failures differently). */
function inject(rig: ServiceRig, provider: Provider, kind: 'scope' | 403 | 401 | 429 | 500 | 503 | 400 | 'network' | 'timeout', times = 1): void {
  if (kind === 'timeout') { rig.world.timeout.on = true; return; }
  const status = kind === 'scope' ? 403 : kind === 'network' ? 0 : kind;
  if (provider === 'gmail') {
    rig.world.google.failures.set(SEND_PATH, Array.from({ length: times }, () => ({ status, ...(kind === 'scope' ? { reason: 'insufficientPermissions' } : {}) })));
  } else {
    rig.world.graph.failures.set('/me/sendMail', Array.from({ length: times }, () => ({ status, body: { error: { code: kind === 'scope' ? 'ErrorAccessDenied' : 'fail', message: PROVIDER_TEXT } } })));
  }
}
const posts = (rig: ServiceRig): number => rig.world.wire.filter((c) => c.method === 'POST' && /messages\/send|sendMail/.test(c.url)).length;
const setup = (provider: Provider): ServiceRig => {
  const rig = openServiceRig();
  rig.world.grants.add('m1');
  rig.enable({ accountId: provider === 'gmail' ? 'g1' : 'm1' });
  rig.due();
  rig.f.vault.advance(9 * HOUR);
  return rig;
};

let rig: ServiceRig | undefined;
afterEach(() => { rig?.close(); rig = undefined; });

const MATRIX: Array<{ name: string; kind: Parameters<typeof inject>[2]; times: number; code: string; ownerAction: boolean; calls: number }> = [
  { name: '401 twice (the forced refresh does not help)', kind: 401, times: 2, code: 'reauthorize-needed', ownerAction: true, calls: 2 },
  { name: '403 with a scope reason', kind: 'scope', times: 1, code: 'send-scope-missing', ownerAction: true, calls: 1 },
  { name: '403 without one', kind: 403, times: 1, code: 'rejected', ownerAction: false, calls: 1 },
  { name: '400', kind: 400, times: 1, code: 'rejected', ownerAction: false, calls: 1 },
  { name: '429', kind: 429, times: 1, code: 'rate-limited', ownerAction: false, calls: 1 },
  { name: '500', kind: 500, times: 1, code: 'unavailable', ownerAction: false, calls: 1 },
  { name: '503', kind: 503, times: 1, code: 'unavailable', ownerAction: false, calls: 1 },
  { name: 'a network error', kind: 'network', times: 1, code: 'unavailable', ownerAction: false, calls: 1 },
  { name: 'a timeout', kind: 'timeout', times: 1, code: 'timeout', ownerAction: false, calls: 1 },
];

describe.each<Provider>(['gmail', 'microsoft'])('every closed outcome through %s', (provider) => {
  it.each(MATRIX)('$name -> $code', async ({ kind, times, code, ownerAction, calls }) => {
    rig = setup(provider);
    inject(rig, provider, kind, times);
    const at = rig.f.vault.now();
    expect(await rig.service.runDue()).toEqual({ outcome: 'failed', code });
    expect(DIGEST_FAILURE_CODES as readonly string[]).toContain(code);
    expect(posts(rig)).toBe(calls);
    const state = readDigestState(rig.f.db);
    if (ownerAction) {
      // A problem only the owner can fix stops at once, visibly, with no retry clock.
      expect(state).toMatchObject({ disabled: code, nextAttemptAt: null, failures: 0, lastOutcome: { outcome: 'failed', code } });
      expect(await rig.service.runDue()).toEqual({ outcome: 'disabled', code });
    } else {
      // A transient one backs off five minutes and counts once.
      expect(state).toMatchObject({ disabled: null, failures: 1, nextAttemptAt: new Date(at + DIGEST_BACKOFF_BASE_MS).toISOString(), lastOutcome: { outcome: 'failed', code } });
      expect(await rig.service.runDue()).toEqual({ outcome: 'backoff' });
    }
    expect(posts(rig)).toBe(calls);
    const audit = rig.f.vault.outbox().filter((row) => row.event === 'savesphere.email-digest-sent');
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.payload_json)).toMatchObject({ failure: code, provider, total: 1, test: false });
    // Closed words only: the provider's text, the token and the address are nowhere.
    const kept = JSON.stringify([audit, state, rig.service.state()]);
    expect(kept).not.toMatch(/Marker|Subject-MARKER|ya29|SEND-ACCESS|Bearer/);
    expect(kept).not.toContain(ADDRESS);
    expect(rig.sent()).toBe(0);
  });
});

describe('bounded retries and the breaker', () => {
  it.each<Provider>(['gmail', 'microsoft'])('a provider that keeps failing (%s) is tried five times in all, with waits of 5, 20, 80 and 320 minutes, then stopped for good', async (provider) => {
    rig = setup(provider);
    inject(rig, provider, 503, 100);
    const waits: number[] = [];
    let failures = 0;
    // The queue's own five-minute tick, for two days.
    for (let elapsed = 0; elapsed < 2 * DAY; elapsed += 5 * MIN) {
      const now = rig.f.vault.now();
      const result = await rig.service.runDue();
      if (result.outcome === 'failed') {
        failures += 1;
        const next = readDigestState(rig.f.db).nextAttemptAt;
        if (next !== null) waits.push((Date.parse(next) - now) / MIN);
      }
      rig.f.vault.advance(5 * MIN);
    }
    expect(failures).toBe(DIGEST_BREAKER_FAILURES);
    expect(posts(rig)).toBe(DIGEST_BREAKER_FAILURES);
    expect(waits).toEqual([5, 20, 80, 320]);
    for (const wait of waits) expect(wait * MIN).toBeLessThanOrEqual(DIGEST_BACKOFF_MAX_MS);
    expect(DIGEST_BACKOFF_MAX_MS).toBe(6 * HOUR);
    expect(readDigestState(rig.f.db)).toMatchObject({ disabled: 'too-many-failures', failures: 5, nextAttemptAt: null });
    expect(rig.service.state()).toMatchObject({ disabledReason: 'too-many-failures', nextAt: null });
    expect(rig.sent()).toBe(0);
  });

  it('five different transient failures in a row also trip it, and an owner-action code never counts toward it', async () => {
    rig = setup('gmail');
    const sequence: Array<Parameters<typeof inject>[2]> = [429, 'timeout', 500, 403, 'network'];
    for (const [n, kind] of sequence.entries()) {
      rig.world.timeout.on = false;
      inject(rig, 'gmail', kind);
      expect(await rig.service.runDue(), `failure ${n + 1}`).toMatchObject({ outcome: 'failed' });
      rig.f.vault.advance(7 * HOUR);
    }
    expect(readDigestState(rig.f.db)).toMatchObject({ disabled: 'too-many-failures', failures: 5 });
    expect(await rig.service.runDue()).toEqual({ outcome: 'disabled', code: 'too-many-failures' });
    expect(posts(rig)).toBe(5);
  });

  it('a success clears the count: four failures, a send, four more failures do not trip the breaker', async () => {
    rig = setup('gmail');
    for (let n = 0; n < 4; n += 1) {
      inject(rig, 'gmail', 503);
      expect(await rig.service.runDue()).toEqual({ outcome: 'failed', code: 'unavailable' });
      rig.f.vault.advance(7 * HOUR);
    }
    expect(readDigestState(rig.f.db).failures).toBe(4);
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    expect(readDigestState(rig.f.db)).toMatchObject({ failures: 0, nextAttemptAt: null, disabled: null });
    rig.f.vault.advance(DAY);
    for (let n = 0; n < 4; n += 1) {
      inject(rig, 'gmail', 429);
      expect(await rig.service.runDue()).toEqual({ outcome: 'failed', code: 'rate-limited' });
      rig.f.vault.advance(7 * HOUR);
    }
    expect(readDigestState(rig.f.db)).toMatchObject({ failures: 4, disabled: null });
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    expect(rig.sent()).toBe(2);
  });

  it('a failed attempt never moves the schedule baseline: the same slot is retried, not skipped, and after the recovery exactly one digest goes out', async () => {
    rig = setup('microsoft');
    const baseline = readDigestState(rig.f.db).since;
    inject(rig, 'microsoft', 503, 2);
    expect((await rig.service.runDue()).outcome).toBe('failed');
    expect(readDigestState(rig.f.db).since).toBe(baseline);
    rig.f.vault.advance(HOUR);
    expect((await rig.service.runDue()).outcome).toBe('failed');
    rig.f.vault.advance(2 * HOUR);
    expect(await rig.service.runDue()).toEqual({ outcome: 'sent' });
    expect(await rig.service.runDue()).toEqual({ outcome: 'not-due' });
    expect(rig.sent()).toBe(1);
  });

  it('a test send that fails reports the closed code with 200-style data, never provider text, and leaves the scheduled state alone', async () => {
    rig = setup('gmail');
    const before = JSON.stringify(readDigestState(rig.f.db));
    for (const kind of ['scope', 429, 503, 'timeout'] as const) {
      rig.world.timeout.on = false;
      inject(rig, 'gmail', kind);
      const result = await rig.service.sendTest(OWNER);
      expect(result.sent).toBe(false);
      expect(DIGEST_FAILURE_CODES as readonly (string | null)[]).toContain(result.code);
      expect(JSON.stringify(result)).not.toMatch(/Marker|ya29/);
    }
    expect(JSON.stringify(readDigestState(rig.f.db))).toBe(before);
  });
});
