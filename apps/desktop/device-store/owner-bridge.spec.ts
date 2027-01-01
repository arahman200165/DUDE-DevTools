const mock = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => unknown>() }));
vi.mock('electron', () => ({
  app: { getPath: () => 'C:/ud', isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => mock.handlers.set(channel, handler) },
  BrowserWindow: class {},
}));

import { readFileSync } from 'node:fs';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import { registerOwnerBridgeHandlers } from './owner-bridge';

const own = { id: 'own' };
const foreign = { id: 'foreign' };
const window = { webContents: own } as any;
const CHANNELS = ['dude:owner:call', 'dude:owner:saveDeck', 'dude:owner:stepUp'];
const STATE = { enabled: true, paused: false, aiGuestDefault: 'read' };
const PASSWORD = 'sentinel-password-9f2c';

type Handler = (event: { sender: unknown }, ...args: unknown[]) => Promise<any>;
const call = (channel: string, sender: unknown, ...args: unknown[]) => (mock.handlers.get(channel) as Handler)({ sender }, ...args);

describe('owner bridge in main', () => {
  let calls: Array<{ method: string; params: unknown; timeoutMs?: number }>;
  let answer: unknown;
  beforeEach(() => {
    mock.handlers.clear();
    calls = [];
    answer = STATE;
    const host = {
      call: async (method: string, params: unknown, options?: { timeoutMs?: number }) => {
        calls.push({ method, params, timeoutMs: options?.timeoutMs });
        if (answer instanceof Error) throw answer;
        return answer;
      },
    } as unknown as DeviceStoreHost;
    registerOwnerBridgeHandlers(window, () => host);
  });

  it('registers exactly the two channels and the preload exposes exactly those', () => {
    expect([...mock.handlers.keys()].sort()).toEqual([...CHANNELS].sort());
    const preload = readFileSync(new URL('../preload.ts', import.meta.url), 'utf8');
    expect([...preload.matchAll(/'(dude:owner:[A-Za-z]+)'/g)].map((m) => m[1]).sort()).toEqual([...CHANNELS].sort());
  });

  it.each(CHANNELS)('rejects a foreign sender on %s before the agent', async (channel) => {
    expect(await call(channel, foreign, 'sharing.state', {})).toEqual({ ok: false, error: { code: 'forbidden', message: 'forbidden' } });
    expect(calls).toEqual([]);
  });

  it('forwards an allowlisted call with its parsed params', async () => {
    expect(await call('dude:owner:call', own, 'sharing.state', {})).toEqual({ ok: true, result: STATE });
    expect(calls).toEqual([{ method: 'hub.owner.call', params: { op: 'sharing.state', params: {} }, timeoutMs: 25_000 }]);
  });

  it('refuses a bad arity, an unknown op, bad params or an oversize payload before the agent', async () => {
    const bad: unknown[][] = [[], ['sharing.state'], ['sharing.state', {}, 1], ['devices.revoke', {}], ['shares.get', { shareId: '../x' }], ['sharing.state', { path: '/x' }]];
    for (const args of bad) expect(await call('dude:owner:call', own, ...args)).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    const id = '0197c9a0-0000-7000-8000-000000000001';
    expect(await call('dude:owner:call', own, 'comments.reply', { itemId: id, threadId: id, text: 'x'.repeat(300_000) })).toMatchObject({ ok: false, error: { code: 'too-large' } });
    expect(calls).toEqual([]);
  });

  it('refuses an answer that is not the op shape', async () => {
    answer = { ...STATE, accessToken: 'x' };
    const result = await call('dude:owner:call', own, 'sharing.state', {});
    expect(result).toMatchObject({ ok: false, error: { code: 'failed' } });
    expect(JSON.stringify(result)).not.toContain('accessToken');
  });

  it('passes the closed codes through with their fixed sentences and hides everything else', async () => {
    answer = new DeviceStoreError('owner-bridge-signed-out', 'whatever');
    expect(await call('dude:owner:call', own, 'sharing.state', {})).toEqual({ ok: false, error: { code: 'signed-out', message: 'Sign in as the Hub owner to do this.' } });
    answer = new DeviceStoreError('owner-bridge-offline', 'whatever');
    expect(await call('dude:owner:call', own, 'sharing.state', {})).toMatchObject({ ok: false, error: { code: 'offline' } });
    for (const error of [new DeviceStoreError('timeout', 'x'), new Error(PASSWORD)]) {
      answer = error;
      const result = await call('dude:owner:stepUp', own, PASSWORD);
      expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    }
  });

  it('steps up with exactly the password', async () => {
    answer = { ok: true, until: '2026-12-30T12:05:00.000Z' };
    expect(await call('dude:owner:stepUp', own, PASSWORD)).toEqual({ ok: true, result: { ok: true, until: '2026-12-30T12:05:00.000Z' } });
    expect(calls).toEqual([{ method: 'hub.owner.stepUp', params: { password: PASSWORD }, timeoutMs: 25_000 }]);
    for (const args of [[], [''], ['x'.repeat(1025)], [5], [PASSWORD, 1]]) expect(await call('dude:owner:stepUp', own, ...args)).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    expect(calls).toHaveLength(1);
  });
});
