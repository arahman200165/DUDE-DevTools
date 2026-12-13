import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE_AGENT_METHODS, SAVESPHERE_METHODS, type SaveSphereAgentMethod } from '@dude-devtools/contracts';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  windows: [] as Array<{ webContents: { id: number; mainFrame: object }; destroy(): void }>,
  nextId: 100,
  workbenchAgent: undefined as ((event: unknown) => unknown) | undefined,
}));

vi.mock('electron', () => {
  class FakeWindow {
    readonly webContents = {
      id: state.nextId++, mainFrame: {}, send: vi.fn(), setWindowOpenHandler: vi.fn(), on: vi.fn(), isDestroyed: () => this.destroyed,
    };
    private destroyed = false;
    private readonly listeners = new Map<string, Array<() => void>>();
    constructor() { state.windows.push(this); }
    once(event: string, listener: () => void): this { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
    loadURL = vi.fn(async () => undefined);
    show = vi.fn();
    focus = vi.fn();
    isDestroyed(): boolean { return this.destroyed; }
    destroy(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      for (const listener of this.listeners.get('closed') ?? []) listener();
    }
  }
  const partition = () => ({
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), on: vi.fn(), clearStorageData: vi.fn(async () => undefined),
    webRequest: { onBeforeRequest: vi.fn() }, protocol: { handle: vi.fn() },
  });
  return {
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => state.handlers.set(channel, handler) },
    session: { fromPartition: partition },
    app: {}, safeStorage: {},
  };
});
vi.mock('./app-protocol', () => ({ APP_SCHEME: 'dude-devtools-app', createAppProtocolHandler: () => vi.fn() }));
vi.mock('./device-store/agent-host', () => ({ DeviceStoreError: class DeviceStoreError extends Error { constructor(readonly code: string, message: string) { super(message); } } }));
vi.mock('@dude-devtools/sample-data', () => ({
  validateSampleRecipe: () => ({ valid: true, errors: [] }),
  estimateSampleRecipe: () => ({ counts: { workbench: 1, projects: 2, pipelines: 3 } }),
  generateSampleDataset: () => ({ records: {}, report: { warnings: [] } }),
}));
const hubMock = vi.hoisted(() => ({
  startSampleHub: vi.fn(), sweepStaleSampleDirectories: vi.fn(async () => ({ removed: 0, skipped: 0 })), sampleHubAvailability: vi.fn(async () => ({ available: true })),
}));
vi.mock('./sample-hub', () => hubMock);
const seedMock = vi.hoisted(() => ({
  seedSampleHub: vi.fn(async () => ({ report: { mode: 'hub', requested: {}, created: { notes: 1 }, warnings: [], failures: [], verification: [], mediaBytes: 0 }, documentTargets: [] })),
  seedSampleHubDocuments: vi.fn(),
}));
vi.mock('./sample-hub-seed', () => seedMock);
vi.mock('./sample-workbench-bridge', () => ({
  attachSampleWorkbenchEvents: vi.fn(() => () => undefined), syncSampleWorkbench: vi.fn(async () => undefined),
  registerSampleWorkbenchHandlers: (resolve: (event: unknown) => unknown) => { state.workbenchAgent = resolve; },
}));

import { registerSampleWindows } from './sample-windows';

const ID = '3f0b6c1e-7a52-4d2b-9a40-2b9e5c8d1a11';
const ID2 = '9a1d2c3b-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const RECIPE = JSON.stringify({ preset: 'new-user' });
const REPLICA = (method: SaveSphereAgentMethod): string => SAVESPHERE_METHODS[method].channel.replace('dude:savesphere', 'dude:sample:replica');

function frameOf(sender: { mainFrame: object }): { sender: typeof sender; senderFrame: object } { return { sender, senderFrame: sender.mainFrame }; }

function fakeHubSession() {
  return { origin: 'https://127.0.0.1:1', certificate: '', profileDir: '', owner: {}, agent: { call: vi.fn(async () => ({ id: 'item' })), onEvent: undefined }, authenticateBrowser: vi.fn(), dispose: vi.fn(async () => undefined) };
}

/** A hub start that stays pending until the launch signal aborts, like a slow real start. */
function pendingStart(): void {
  hubMock.startSampleHub.mockImplementation((signal: AbortSignal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
}

describe('stale sample directory sweep at startup', () => {
  it('is scheduled once, off the startup path (this suite runs first: the schedule is per process)', () => {
    vi.useFakeTimers();
    try {
      hubMock.sweepStaleSampleDirectories.mockClear();
      const parent = { webContents: { id: 1, mainFrame: {}, send: vi.fn(), isDestroyed: () => false }, isDestroyed: () => false };
      void registerSampleWindows(parent as never, 'dude-devtools-app://app/');
      void registerSampleWindows(parent as never, 'dude-devtools-app://app/');
      expect(hubMock.sweepStaleSampleDirectories).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10_000);
      expect(hubMock.sweepStaleSampleDirectories).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});

describe('sample window IPC', () => {
  const parent = { webContents: { id: 1, mainFrame: {}, send: vi.fn(), isDestroyed: () => false }, isDestroyed: () => false };
  let shutdown: () => Promise<void>;
  const call = (channel: string, event: unknown, ...args: unknown[]): unknown => {
    const handler = state.handlers.get(channel);
    if (!handler) throw new Error(`no handler ${channel}`);
    return handler(event, ...args);
  };
  const asParent = (): ReturnType<typeof frameOf> => frameOf(parent.webContents);

  beforeEach(() => {
    state.handlers.clear();
    state.windows.length = 0;
    hubMock.startSampleHub.mockReset();
    seedMock.seedSampleHub.mockClear();
    parent.webContents.send.mockClear();
    shutdown = registerSampleWindows(parent as never, 'dude-devtools-app://app/');
  });
  afterEach(async () => { await shutdown(); });

  it('answers only the parent window\'s own main frame', async () => {
    const stranger = frameOf({ mainFrame: {} });
    const subframe = { sender: parent.webContents, senderFrame: {} };
    for (const event of [stranger, subframe]) {
      expect(() => call('dude:sample:availability', event)).toThrow('unavailable');
      expect(() => call('dude:sample:launch', event, ID, 'hub', RECIPE)).toThrow('unavailable');
      expect(() => call('dude:sample:cancel', event, ID)).toThrow('unavailable');
    }
    await expect(call('dude:sample:availability', asParent())).resolves.toEqual({ available: true });
  });

  it('refuses malformed launches before starting anything', () => {
    expect(() => call('dude:sample:launch', asParent(), 'not-a-uuid', 'hub', RECIPE)).toThrow('Invalid sample launch');
    expect(() => call('dude:sample:launch', asParent(), ID, 'remote', RECIPE)).toThrow('Invalid sample launch');
    expect(() => call('dude:sample:launch', asParent(), ID, 'hub', 5)).toThrow();
    expect(hubMock.startSampleHub).not.toHaveBeenCalled();
  });

  it('allows one launch at a time and a cancel frees the slot', async () => {
    pendingStart();
    const first = call('dude:sample:launch', asParent(), ID, 'hub', RECIPE) as Promise<void>;
    const firstResult = first.then(() => 'ok', (error: Error) => error.message);
    expect(() => call('dude:sample:launch', asParent(), ID2, 'hub', RECIPE)).toThrow('already starting');
    expect(() => call('dude:sample:launch', asParent(), ID, 'hub', RECIPE)).toThrow('already starting');
    expect(parent.webContents.send).toHaveBeenCalledWith('dude:sample:progress', ID, expect.stringContaining('temporary Hub'));

    expect(() => call('dude:sample:cancel', frameOf({ mainFrame: {} }), ID)).toThrow('unavailable');
    await call('dude:sample:cancel', asParent(), ID);
    expect(await firstResult).toBe('Sample generation cancelled.');
    pendingStart();
    const next = (call('dude:sample:launch', asParent(), ID2, 'hub', RECIPE) as Promise<void>).then(() => 'started', () => 'aborted');
    await call('dude:sample:cancel', asParent(), ID2);
    expect(await next).toBe('aborted');
  });

  it('cancel from the parent aborts the launch', async () => {
    pendingStart();
    const first = (call('dude:sample:launch', asParent(), ID, 'hub', RECIPE) as Promise<void>).then(() => 'ok', (error: Error) => error.message);
    await call('dude:sample:cancel', asParent(), 'unknown-id');
    await call('dude:sample:cancel', asParent(), ID);
    expect(await first).toBe('Sample generation cancelled.');
    pendingStart();
    const second = (call('dude:sample:launch', asParent(), ID2, 'hub', RECIPE) as Promise<void>).then(() => 'ok', (error: Error) => error.message);
    await call('dude:sample:cancel', asParent(), ID2);
    expect(await second).toBe('Sample generation cancelled.');
  });

  it('shutdown aborts a pending launch and refuses later requests', async () => {
    pendingStart();
    const first = (call('dude:sample:launch', asParent(), ID, 'hub', RECIPE) as Promise<void>).then(() => 'ok', (error: Error) => error.message);
    await shutdown();
    expect(await first).toBe('DUDE is closing.');
    expect(() => call('dude:sample:launch', asParent(), ID2, 'hub', RECIPE)).toThrow('unavailable');
    expect(() => call('dude:sample:availability', asParent())).toThrow('unavailable');
  });

  describe('with a running Real Hub session', () => {
    async function openSession() {
      const hub = fakeHubSession();
      hubMock.startSampleHub.mockResolvedValue(hub);
      const launch = call('dude:sample:launch', asParent(), ID, 'hub', RECIPE) as Promise<void>;
      await vi.waitFor(() => expect(state.windows).toHaveLength(1));
      const desktop = frameOf(state.windows[0]!.webContents);
      await call('dude:sample:ready', desktop);
      await launch;
      return { hub, desktop, other: frameOf({ mainFrame: {} }) };
    }

    it('serves metadata to the session window only and completes startup on ready', async () => {
      const { desktop, other } = await openSession();
      expect(call('dude:sample:metadata', other)).toBeNull();
      expect(call('dude:sample:metadata', { sender: desktop.sender, senderFrame: {} })).toBeNull();
      expect(call('dude:sample:metadata', desktop)).toMatchObject({ role: 'desktop', documentTargets: [] });
    });

    it('refuses replica control methods even from the session window, and forwards reads', async () => {
      const { hub, desktop, other } = await openSession();
      const control: SaveSphereAgentMethod[] = (['savesphere.enable', 'savesphere.confirm', 'savesphere.disable', 'savesphere.wipe', 'savesphere.budget.set'] as const)
        .filter((method) => (SAVESPHERE_AGENT_METHODS as readonly string[]).includes(method));
      expect(control.length).toBeGreaterThanOrEqual(3);
      for (const method of control) {
        const channel = REPLICA(method);
        expect(state.handlers.has(channel), channel).toBe(true);
        await expect(call(channel, desktop, ...(SAVESPHERE_METHODS[method].arity === 0 ? [] : [{}]))).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }
      expect(hub.agent.call).not.toHaveBeenCalled();

      const read = REPLICA('savesphere.items.get');
      await expect(call(read, other, { itemId: 'item' })).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
      await expect(call(read, desktop)).resolves.toMatchObject({ ok: false, error: { code: 'bad-request' } });
      await expect(call(read, desktop, { itemId: 'item' })).resolves.toEqual({ ok: true, result: { id: 'item' } });
      expect(hub.agent.call).toHaveBeenCalledTimes(1);
      expect(hub.agent.call).toHaveBeenCalledWith('savesphere.items.get', { itemId: 'item' }, expect.any(Object));
      expect(state.workbenchAgent?.(desktop)).toBe(hub.agent);
      expect(state.workbenchAgent?.(other)).toBeUndefined();
    });

    it('discards the session on request and again on shutdown only once, ending replica access', async () => {
      const { hub, desktop } = await openSession();
      await call('dude:sample:discard', desktop);
      expect(hub.dispose).toHaveBeenCalledTimes(1);
      await expect(call(REPLICA('savesphere.items.get'), desktop, { itemId: 'item' })).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
      await shutdown();
      expect(hub.dispose).toHaveBeenCalledTimes(1);
    });

    it('closing the desktop window before startup finishes fails the launch and removes the hub', async () => {
      const hub = fakeHubSession();
      hubMock.startSampleHub.mockResolvedValue(hub);
      const launch = (call('dude:sample:launch', asParent(), ID, 'hub', RECIPE) as Promise<void>).then(() => 'ok', (error: Error) => error.message);
      await vi.waitFor(() => expect(state.windows).toHaveLength(1));
      state.windows[0]!.destroy();
      expect(await launch).toContain('closed before startup finished');
      expect(hub.dispose).toHaveBeenCalled();
    });

    it('shutdown disposes a live session', async () => {
      const { hub } = await openSession();
      await shutdown();
      expect(hub.dispose).toHaveBeenCalledTimes(1);
    });
  });
});
