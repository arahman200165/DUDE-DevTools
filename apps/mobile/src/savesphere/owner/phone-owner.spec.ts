import { HubApiError, type HubClient } from '@dude-devtools/api-client';
import { describe, expect, it, vi } from 'vitest';
import type { MobileHubEnrollment } from '../../hub/types';
import { createPhoneOwnerController, PHONE_OWNER_MESSAGES, type PhoneOwnerNativeResult, type PhoneOwnerPort } from './phone-owner';

const T0 = Date.parse('2026-12-30T10:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const enrollment = { deviceId: 'device-1', hubUrl: 'https://hub.lan:8443', pins: ['pin'] } as unknown as MobileHubEnrollment;

function setup(overrides: Partial<PhoneOwnerPort> = {}) {
  const clock = { t: T0 };
  let minted = 0;
  const response = (extra: Record<string, unknown> = {}, stored = true): PhoneOwnerNativeResult => ({
    outcome: 'response', status: 200, stored,
    body: JSON.stringify({ accessToken: `dpt_${++minted}`, expiresAt: iso(clock.t + 15 * 60_000), credentialExpiresAt: iso(clock.t + 30 * 86_400_000), ...extra }),
  });
  const port: PhoneOwnerPort = {
    status: vi.fn(async () => ({ biometrics: true, stored: { deviceId: 'device-1', origin: enrollment.hubUrl, credentialExpiresAt: iso(T0 + 86_400_000) } })),
    signIn: vi.fn(async () => response({ steppedUpUntil: iso(clock.t + 5 * 60_000) })),
    exchange: vi.fn(async () => response()),
    forget: vi.fn(async () => undefined),
    ...overrides,
  };
  const client = {
    phoneOwnerStepUp: vi.fn(async () => ({ ok: true as const, steppedUpUntil: iso(clock.t + 5 * 60_000) })),
    phoneOwnerSignOut: vi.fn(async () => ({ ok: true as const })),
  } as unknown as HubClient;
  const session = { getEnrollment: () => enrollment, token: async () => 'ddt_device', client: () => client };
  const owner = createPhoneOwnerController({ port, session: () => session, now: () => clock.t });
  return { owner, port, client, clock };
}

describe('phone owner sign-in', () => {
  it('signs in with the password, holds a stepped-up token, and drops it in the background without losing the stored sign-in', async () => {
    const { owner, port } = setup();
    expect(await owner.signIn('secret password')).toBe(true);
    expect(port.signIn).toHaveBeenCalledWith({ hubUrl: enrollment.hubUrl, pins: ['pin'], publicCaDomain: null, deviceId: 'device-1', deviceToken: 'ddt_device' }, 'secret password');
    expect(owner.view()).toMatchObject({ state: 'signed-in', steppedUpUntil: T0 + 5 * 60_000 });
    expect(JSON.stringify(owner.view())).not.toContain('secret password');
    owner.drop();
    expect(owner.view()).toMatchObject({ state: 'stored', steppedUpUntil: null });
  });

  it('a biometric gives a token that is never stepped up; a password entry is what steps it up', async () => {
    const { owner, client, clock } = setup();
    await owner.refresh();
    expect(owner.view().state).toBe('stored');
    expect(await owner.unlock()).toBe(true);
    expect(owner.view()).toMatchObject({ state: 'signed-in', steppedUpUntil: null });
    expect(await owner.stepUp('pw')).toBe(true);
    expect(client.phoneOwnerStepUp).toHaveBeenCalledWith('dpt_1', 'pw');
    expect(owner.view().steppedUpUntil).toBe(T0 + 5 * 60_000);
    clock.t += 5 * 60_000;
    owner.drop();
    expect(owner.view().steppedUpUntil).toBeNull();
  });

  it('asks for the biometric only when no live token is held, and retries once on a 401', async () => {
    const { owner, port, clock } = setup();
    const tokens: string[] = [];
    await owner.withOwnerToken(async (_api, token) => { tokens.push(token); });
    await owner.withOwnerToken(async (_api, token) => { tokens.push(token); });
    expect(port.exchange).toHaveBeenCalledTimes(1);
    clock.t += 15 * 60_000;
    let failed = false;
    await owner.withOwnerToken(async (_api, token) => {
      tokens.push(token);
      if (!failed) { failed = true; throw new HubApiError(401, 'unauthorized', 'gone'); }
    });
    expect(tokens).toEqual(['dpt_1', 'dpt_1', 'dpt_2', 'dpt_3']);
  });

  it('goes back to the password when the stored sign-in is gone, refused or cancelled', async () => {
    for (const [result, state, message] of [
      [{ outcome: 'none' }, 'signed-out', PHONE_OWNER_MESSAGES.again],
      [{ outcome: 'response', status: 401, body: '{}', stored: false }, 'signed-out', PHONE_OWNER_MESSAGES.again],
      [{ outcome: 'cancelled' }, 'stored', PHONE_OWNER_MESSAGES.cancelled],
    ] as const) {
      const { owner } = setup({ exchange: async () => result });
      await owner.refresh();
      await expect(owner.withOwnerToken(async () => undefined)).rejects.toThrow(message);
      expect(owner.view()).toMatchObject({ state, message });
    }
  });

  it('words a wrong password, keeps nothing without a biometric, and is unavailable with no native port', async () => {
    const wrong = setup({ signIn: async () => ({ outcome: 'response', status: 403, body: '{}', stored: false }) });
    expect(await wrong.owner.signIn('nope')).toBe(false);
    expect(wrong.owner.view()).toMatchObject({ state: 'signed-out', message: PHONE_OWNER_MESSAGES.password });

    const bare = setup({ signIn: async () => ({ outcome: 'response', status: 200, stored: false, body: JSON.stringify({ accessToken: 'dpt_x', expiresAt: iso(T0 + 900_000) }) }) });
    expect(await bare.owner.signIn('pw')).toBe(true);
    expect(bare.owner.view()).toMatchObject({ state: 'signed-in', credentialExpiresAt: null, message: PHONE_OWNER_MESSAGES.notKept });
    bare.owner.drop();
    expect(bare.owner.view().state).toBe('signed-out');

    expect(createPhoneOwnerController({ port: undefined, session: () => null }).view().state).toBe('unavailable');
  });

  it('signs out on the Hub and on the phone, and does not keep an answer that arrives after a drop', async () => {
    const { owner, port, client } = setup();
    await owner.signIn('pw');
    await owner.signOut();
    expect(client.phoneOwnerSignOut).toHaveBeenCalledWith('ddt_device');
    expect(port.forget).toHaveBeenCalled();
    expect(owner.view().state).toBe('signed-out');

    const late = owner.unlock();
    owner.drop();
    expect(await late).toBe(false);
    expect(owner.view().state).not.toBe('signed-in');
  });
});
