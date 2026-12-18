import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_METHODS } from '@dude-devtools/contracts';
import { defaultNotifyPreferences, parseNotifyPreferences } from '@dude-devtools/savesphere';
import { cleanupTemp, openReady, tempDir } from '../../testing/test-utils.js';
import { createRpcServer } from '../../rpc/server.js';
import { cleanupReplicaDirs, makeRuntimeRig } from '../replica-runtime-fixtures.js';
import { readNotifyPreferences } from './notify-preferences.js';
import type { NotifySweeper } from './notify-sweeper.js';

afterEach(async () => { cleanupTemp(); await cleanupReplicaDirs(); });

const NOW = new Date('2026-12-18T10:00:00.000Z');

function sweeperDouble(): NotifySweeper & { reports: string[]; recomputes: number } {
  const state = { reports: [] as string[], recomputes: 0 };
  return Object.assign(state, {
    start: vi.fn(), stop: vi.fn(),
    recompute: () => { state.recomputes++; },
    report: (event: string) => { state.reports.push(event); },
    status: () => ({ desktopToast: { supported: false, deniedCount: 2 } }),
    sweep: vi.fn(),
  }) as never;
}

function server(notify?: NotifySweeper) {
  const store = openReady(tempDir());
  const rpc = createRpcServer(store, { now: () => NOW, randomBytes: (n) => new Uint8Array(randomBytes(n)), ...(notify === undefined ? {} : { notify }) });
  const call = (method: string, params: unknown) => rpc.handle({ id: 1, method, params: params as never } as never);
  return { call, store };
}

describe('the Agent side of desktop toasts (Milestone 1040)', () => {
  it('notify.report is in the closed method table and takes one closed event, re-validated by the Agent', async () => {
    expect(AGENT_METHODS).toContain('notify.report');
    expect(AGENT_METHODS).toContain('savesphere.notify.status');
    const notify = sweeperDouble();
    const { call } = server(notify);
    for (const event of ['shown', 'denied', 'resume']) expect(await call('notify.report', { event })).toMatchObject({ ok: true, result: { ok: true } });
    expect(notify.reports).toEqual(['shown', 'denied', 'resume']);
    for (const bad of [{}, { event: 'x' }, { event: 'shown', extra: 1 }, { event: ['shown'] }]) expect(await call('notify.report', bad)).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    expect(notify.reports).toHaveLength(3);
  });

  it('a settings write in the notification namespace nudges the sweeper, and nothing else does', async () => {
    const notify = sweeperDouble();
    const { call, store } = server(notify);
    await call('kv.commit', { mutations: [{ namespace: 'tool.a', key: 'k', value: 1, policy: 'local' }] });
    expect(notify.recomputes).toBe(0);
    const prefs = defaultNotifyPreferences();
    prefs.pauseAll = true;
    await call('kv.commit', { mutations: [{ namespace: 'savesphere.notify', key: 'preferences', value: prefs, policy: 'local' }] });
    expect(notify.recomputes).toBe(1);
    expect(readNotifyPreferences(store.db).pauseAll).toBe(true);
  });

  it('reads the preferences from the setting row, and a missing, damaged or hostile one is the defaults', async () => {
    const { call, store } = server();
    expect(readNotifyPreferences(store.db)).toEqual(defaultNotifyPreferences());
    const hostile = { pauseAll: 'yes', channels: 'x', quietHours: [], extra: 'Quarterly salary', snoozeDefaultMinutes: 'soon' };
    await call('kv.commit', { mutations: [{ namespace: 'savesphere.notify', key: 'preferences', value: hostile, policy: 'local' }] });
    expect(readNotifyPreferences(store.db)).toEqual(parseNotifyPreferences(hostile));
    expect(readNotifyPreferences(store.db).pauseAll).toBe(false);
    store.db.prepare('UPDATE kv SET value_json = ? WHERE namespace = ? AND key = ?').run('{not json', 'savesphere.notify', 'preferences');
    expect(readNotifyPreferences(store.db)).toEqual(defaultNotifyPreferences());
  });

  it('savesphere.notify.status answers the sweeper counters through the replica runtime', async () => {
    const status = { desktopToast: { supported: false, deniedCount: 2 } };
    const rig = makeRuntimeRig({ notifyStatus: () => status });
    rig.runtime.start();
    expect(await rig.runtime.call('savesphere.notify.status', {})).toEqual(status);
    const bare = makeRuntimeRig();
    expect(await bare.runtime.call('savesphere.notify.status', {})).toEqual({ desktopToast: { supported: true, deniedCount: 0 } });
    expect(await bare.runtime.call('savesphere.notify.status', { x: 1 }).catch((e: { code: string }) => e.code)).toBe('invalid-params');
  });

  it('the runtime reads for the sweeper only while SaveSphere is enabled on this device, and never opens or creates the file', async () => {
    const rig = makeRuntimeRig();
    expect(rig.runtime.read(() => 1)).toBeNull();
    rig.runtime.start();
    expect(rig.runtime.read(() => 1)).toBeNull();
    await rig.runtime.call('savesphere.enable', {});
    await rig.runtime.call('savesphere.confirm', {});
    expect(rig.runtime.read((db) => (db.prepare('SELECT 1 AS x').get() as { x: number }).x)).toBe(1);
  });
});
