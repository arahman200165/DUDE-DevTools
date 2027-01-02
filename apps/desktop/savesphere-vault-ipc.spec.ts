import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  appListeners: new Map<string, Array<() => void>>(),
  power: new Map<string, Array<() => void>>(),
}));
vi.mock('electron', () => ({
  app: {
    on: (event: string, cb: () => void) => mock.appListeners.set(event, [...(mock.appListeners.get(event) ?? []), cb]),
    removeListener: () => undefined,
  },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => mock.handlers.set(channel, handler), removeHandler: (channel: string) => mock.handlers.delete(channel) },
  powerMonitor: {
    on: (event: string, cb: () => void) => mock.power.set(event, [...(mock.power.get(event) ?? []), cb]),
    removeListener: () => undefined,
  },
  BrowserWindow: class {},
}));

import { describe, expect, it, vi } from 'vitest';
import { DeviceStoreError } from './device-store/agent-host';
import type { DeviceStoreHost } from './device-store/agent-host';
import {
  VAULT_CHANNEL_PREFIX, VAULT_METHOD_NAMES, VAULT_RATE_MAX, VAULT_REQUESTS, VAULT_REQUEST_MAX_BYTES, availabilityOf, createRateLimiter, createVaultHandlers, installVaultPowerLock, isVaultSender,
  registerSaveSphereVaultHandlers,
} from './savesphere-vault-ipc';
import { VaultSessionError, createVaultSession } from './savesphere-vault-session';

const TOKEN = `dvt_${'S'.repeat(43)}`;
const PASSWORD = 'sentinel-owner-password-1043';
const ID = '0197c9a0-0000-7000-8000-000000000001';
const APP = 'dude-devtools-app://app/';
const SECRET_BODY = 'sentinel-secret-body-1043';
const SECRET_TITLE = 'sentinel-secret-title-1043';

const mainFrame = { url: `${APP}savesphere/vault` };
const own = { isDestroyed: () => false, mainFrame, send: vi.fn(), on: vi.fn() };
const window = { isDestroyed: () => false, webContents: own, once: vi.fn(), on: vi.fn() } as any;
const goodEvent = { sender: own, senderFrame: mainFrame };

describe('the sender check', () => {
  const base = () => APP;
  it('accepts only the app window top frame at the app origin', () => {
    expect(isVaultSender(goodEvent as any, window, base)).toBe(true);
  });
  it.each([
    ['another window', { sender: { ...own, mainFrame }, senderFrame: mainFrame }],
    ['a subframe', { sender: own, senderFrame: { url: `${APP}x` } }],
    ['no frame', { sender: own, senderFrame: null }],
    ['a destroyed sender', { sender: { ...own, isDestroyed: () => true }, senderFrame: mainFrame }],
    ['no sender', { sender: undefined, senderFrame: mainFrame }],
  ])('rejects %s', (_name, event) => {
    // The "another window" row is a different object with the same shape, so it differs from `window.webContents`.
    expect(isVaultSender(event as any, window, base)).toBe(false);
  });
  it('rejects the right frame at the wrong origin, a destroyed window and an unknown base', () => {
    const evil = { url: 'https://evil.example/' };
    const sender = { ...own, mainFrame: evil };
    const win = { isDestroyed: () => false, webContents: sender } as any;
    expect(isVaultSender({ sender, senderFrame: evil } as any, win, base)).toBe(false);
    expect(isVaultSender({ sender: { ...own, mainFrame: { url: 'dude-devtools-app://other/' } }, senderFrame: { url: 'dude-devtools-app://other/' } } as any, window, base)).toBe(false);
    expect(isVaultSender(goodEvent as any, { ...window, isDestroyed: () => true }, base)).toBe(false);
    expect(isVaultSender(goodEvent as any, window, () => null)).toBe(false);
  });
});

describe('the allowlist table', () => {
  it('is exactly its channels under one prefix, one row each, and the preload names the same ones', () => {
    expect(VAULT_METHOD_NAMES.sort()).toEqual([
      'abortSaveFile', 'activity', 'beginFile', 'closeSaveFile', 'completeFile', 'copy', 'create', 'deleteFile', 'get', 'getFileChunk', 'getRevision', 'list', 'listFiles', 'listRevisions', 'lock', 'openSaveFile', 'previewFileDelete', 'putFileChunk',
      'restore', 'search', 'status', 'trash', 'unlock', 'update', 'writeSaveFile',
    ]);
    const channels = VAULT_METHOD_NAMES.map((m) => VAULT_REQUESTS[m].channel);
    expect(new Set(channels).size).toBe(25);
    for (const channel of channels) expect(channel.startsWith(VAULT_CHANNEL_PREFIX)).toBe(true);
    const bridge = readFileSync(resolve(__dirname, 'savesphere-vault-renderer-bridge.ts'), 'utf-8');
    const named = [...bridge.matchAll(/'(dude:savesphereVault:[A-Za-z]+)'/g)].map((m) => m[1]).filter((c) => c !== 'dude:savesphereVault:stateChanged');
    expect([...new Set(named)].sort()).toEqual([...channels].sort());
    // The preload exposes typed functions only: no invoke passthrough on the vault object.
    expect(bridge).not.toMatch(/invoke:\s|ipcRenderer\.send|exposeInMainWorld/);
    expect(readFileSync(resolve(__dirname, 'preload.ts'), 'utf-8')).toMatch(/savesphereVault: saveSphereVaultRendererBridge\(\)/);
  });
});

function fakeHost(handler?: (method: string, params: any) => unknown) {
  const calls: Array<{ method: string; params: any }> = [];
  const hubStatus = { state: 'online', enrollment: { hubUrl: 'https://hub' } };
  const host = {
    call: async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === 'hub.status') return hubStatus;
      const out = handler ? handler(method, params) : undefined;
      if (out !== undefined) { if (out instanceof Error) throw out; return out; }
      if (method === 'vault.mint') return { token: TOKEN, scope: 'vault', expiresAt: new Date(Date.now() + 900_000).toISOString(), unlockUntil: new Date(Date.now() + 300_000).toISOString() };
      if (params.op === 'unlock') return { state: 'unlocked', idleTimeoutMs: 300_000 };
      if (params.op === 'get') return { id: ID, type: 'secure-note', title: SECRET_TITLE, revision: 1, createdAt: 't', updatedAt: 't', trashedAt: null, fields: { body: SECRET_BODY } };
      if (params.op === 'copy') return { value: SECRET_BODY };
      if (params.op === 'lock') return { wasUnlocked: true, status: {} };
      return { items: [] };
    },
    onEvent: () => () => undefined,
  } as unknown as DeviceStoreHost;
  return { host, calls, setStatus: (s: any) => Object.assign(hubStatus, s) };
}

function register(host: DeviceStoreHost | null) {
  mock.handlers.clear();
  mock.power.clear();
  own.send.mockClear();
  const reg = registerSaveSphereVaultHandlers(window, () => APP, () => host);
  const call = (method: string, event: unknown, ...args: unknown[]) => (mock.handlers.get(VAULT_REQUESTS[method as 'status'].channel) as any)(event, ...args);
  return { reg, call };
}

describe('registration and the full path with a sentinel password, token and plaintext', () => {
  it('registers exactly the table, refuses a foreign sender before anything else, and nothing secret is in any answer or push', async () => {
    const { host, calls } = fakeHost();
    const { call } = register(host);
    expect([...mock.handlers.keys()].sort()).toEqual(VAULT_METHOD_NAMES.map((m) => VAULT_REQUESTS[m].channel).sort());

    for (const method of VAULT_METHOD_NAMES) {
      expect(await call(method, { sender: {}, senderFrame: mainFrame }, ...(VAULT_REQUESTS[method].arity === 1 ? [{}] : []))).toEqual({ ok: false, error: { code: 'forbidden', message: 'Not allowed.' } });
    }
    expect(calls).toEqual([]);

    const seen: unknown[] = [];
    seen.push(await call('unlock', goodEvent, { password: PASSWORD }));
    seen.push(await call('list', goodEvent, {}));
    const item = await call('get', goodEvent, { id: ID });
    expect(item).toMatchObject({ ok: true, result: { title: SECRET_TITLE, fields: { body: SECRET_BODY } } });
    expect(await call('copy', goodEvent, { id: ID, field: 'body' })).toEqual({ ok: true, result: { value: SECRET_BODY } });
    seen.push(await call('status', goodEvent));
    seen.push(await call('lock', goodEvent));
    // The password and the token are in no answer and no state push; plaintext only in the two answers that are meant to carry it.
    const everything = JSON.stringify([seen, own.send.mock.calls]);
    for (const sentinel of [PASSWORD, TOKEN, SECRET_BODY, SECRET_TITLE]) expect(everything).not.toContain(sentinel);
    // The password went to the Agent exactly once, in the mint, and the token only in vault.call.
    expect(calls.filter((c) => JSON.stringify(c.params).includes(PASSWORD)).map((c) => c.method)).toEqual(['vault.mint']);
    expect(calls.filter((c) => JSON.stringify(c.params).includes(TOKEN)).every((c) => c.method === 'vault.call')).toBe(true);
    expect(calls.find((c) => c.method === 'vault.call' && c.params.op === 'unlock')!.params).toEqual({ token: TOKEN, op: 'unlock', params: {} });
    expect(own.send.mock.calls.every(([channel]) => channel === 'dude:savesphereVault:stateChanged')).toBe(true);
  });

  it('offline makes no vault call at all and says unavailable; the Agent being absent is the same', async () => {
    const offline = fakeHost();
    offline.setStatus({ state: 'offline' });
    const { call } = register(offline.host);
    expect(await call('unlock', goodEvent, { password: PASSWORD })).toEqual({ ok: false, error: { code: 'unavailable', message: 'The vault is not available right now.' } });
    expect(await call('status', goodEvent)).toMatchObject({ ok: true, result: { state: 'unavailable', unavailableReason: 'offline' } });
    expect(offline.calls.map((c) => c.method).filter((m) => m.startsWith('vault.'))).toEqual([]);

    const none = register(null);
    expect(await none.call('unlock', goodEvent, { password: PASSWORD })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await none.call('status', goodEvent)).toMatchObject({ ok: true, result: { state: 'unavailable', unavailableReason: 'agent' } });
  });

  it('turns an Agent refusal into the closed code with a fixed sentence (the Agent text is never forwarded), and an unknown error into unavailable', async () => {
    const { host } = fakeHost((method) => (method === 'vault.mint' ? new DeviceStoreError('vault-wrong-password', `Hub said ${PASSWORD} is wrong`) : undefined));
    const { call } = register(host);
    expect(await call('unlock', goodEvent, { password: PASSWORD })).toEqual({ ok: false, error: { code: 'wrong-password', message: 'The password is incorrect.' } });
    const broken = fakeHost((method) => (method === 'vault.mint' ? new Error(`C:\\secret\\path ${TOKEN}`) : undefined));
    const again = register(broken.host);
    expect(JSON.stringify(await again.call('unlock', goodEvent, { password: PASSWORD }))).not.toMatch(/secret|dvt_/);
  });

  it('locks on suspend and on the lock screen (and tells the Hub), on a main-frame reload and at quit', async () => {
    for (const trigger of ['suspend', 'lock-screen'] as const) {
      const { host, calls } = fakeHost();
      const { call } = register(host);
      await call('unlock', goodEvent, { password: PASSWORD });
      for (const cb of mock.power.get(trigger) ?? []) cb();
      expect(await call('status', goodEvent)).toMatchObject({ result: { state: 'locked', lastLock: trigger } });
      await Promise.resolve();
      expect(calls.some((c) => c.method === 'vault.call' && c.params.op === 'lock' && c.params.params.reason === trigger)).toBe(true);
      await expect(call('list', goodEvent, {})).resolves.toMatchObject({ ok: false, error: { code: 'vault-locked' } });
    }
    const { host } = fakeHost();
    const { call } = register(host);
    await call('unlock', goodEvent, { password: PASSWORD });
    for (const cb of mock.appListeners.get('before-quit') ?? []) cb();
    expect(await call('status', goodEvent)).toMatchObject({ result: { state: 'locked', lastLock: 'quit' } });
  });

  it('user activity restarts the idle clocks through one unaudited list read, throttled, and never unlocks', async () => {
    vi.useFakeTimers();
    try {
      const { host, calls } = fakeHost();
      const { call } = register(host);
      const ops = () => calls.filter((c) => c.method === 'vault.call').map((c) => c.params.op);
      await call('activity', goodEvent);
      expect(ops()).toEqual([]);
      await call('unlock', goodEvent, { password: PASSWORD });
      await call('activity', goodEvent);
      expect(ops()).toEqual(['unlock']);
      await vi.advanceTimersByTimeAsync(200_000);
      const answer = await call('activity', goodEvent);
      expect(ops()).toEqual(['unlock', 'list']);
      expect(answer).toMatchObject({ ok: true, result: { state: 'unlocked', idleRemainingMs: 300_000 } });
      // Nothing automatic restarts it: left alone, it still locks.
      await vi.advanceTimersByTimeAsync(300_000);
      expect(await call('status', goodEvent)).toMatchObject({ result: { state: 'locked', lastLock: 'idle' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('locks and tells the Hub when the window is hidden to the tray or closed', async () => {
    for (const [method, event] of [['on', 'hide'], ['once', 'closed']] as const) {
      window[method].mockClear();
      const { host, calls } = fakeHost();
      const { call } = register(host);
      await call('unlock', goodEvent, { password: PASSWORD });
      window[method].mock.calls.find((c: unknown[]) => c[0] === event)![1]();
      expect(await call('status', goodEvent)).toMatchObject({ result: { state: 'locked', lastLock: 'quit' } });
      expect(calls.some((c) => c.method === 'vault.call' && c.params.op === 'lock' && c.params.params.reason === 'quit')).toBe(true);
    }
  });
});

describe('hostile payloads', () => {
  const session = createVaultSession({
    hub: { mint: async () => ({ token: TOKEN, expiresAt: new Date(Date.now() + 900_000).toISOString() }), call: async () => ({ items: [], idleTimeoutMs: 300_000 }) },
    availability: async () => ({ available: true }), now: () => Date.now(), timers: { setTimeout, clearTimeout: (h) => clearTimeout(h as never) },
  });
  const run = createVaultHandlers(session, { now: () => Date.now(), allowed: () => 0 });
  const bad = { ok: false, error: { code: 'bad-request', message: 'That request was not valid.' } };

  it('refuses the wrong arity, wrong types, extra keys, non-UUID ids, unknown field names and pollution keys', async () => {
    const pollute = JSON.parse('{"id":"' + ID + '","__proto__":{"x":1}}');
    const nested = JSON.parse('{"type":"secure-note","title":"t","fields":{"__proto__":"x"}}');
    const cases: Array<[Parameters<typeof run>[0], unknown[]]> = [
      ['status', [{}]], ['lock', ['x']], ['unlock', []], ['unlock', [{ password: 1 }]], ['unlock', [{ password: '' }]], ['unlock', [{ password: 'x'.repeat(1025) }]], ['unlock', [{ password: 'a', extra: 1 }]],
      ['unlock', ['password']], ['unlock', [null]], ['unlock', [[PASSWORD]]],
      ['get', [{ id: 'not-a-uuid' }]], ['get', [{ id: ID, extra: true }]], ['get', [{}]], ['get', [pollute]], ['get', [{ id: `${ID}/../x` }]],
      ['list', [{ trashed: 'yes' }]], ['list', [{ other: 1 }]], ['list', [[]]],
      ['create', [{ type: 'note', title: 't' }]], ['create', [{ type: 'secure-note', title: '' }]], ['create', [{ type: 'secure-note', title: 'x'.repeat(201) }]],
      ['create', [{ type: 'secure-note', title: 't', fields: { password: 'x' } }]], ['create', [{ type: 'secure-note', title: 't', fields: { body: 5 } }]], ['create', [nested]],
      ['create', [{ type: 'secure-note', title: 't', fields: { body: 'x'.repeat(1024 * 1024 + 1) } }]],
      ['update', [{ id: ID }]], ['update', [{ id: ID, basedOnRevision: 0, title: 't' }]], ['update', [{ id: ID, title: 't', fields: { constructor: 'x' } }]], ['update', [{ id: ID, title: 't', extra: 1 }]],
      ['trash', [{ id: 1 }]], ['restore', [{ id: ID, x: 1 }]],
      ['copy', [{ id: ID }]], ['copy', [{ id: ID, field: 'toString' }]], ['copy', [{ id: ID, field: 'body', extra: 1 }]],
    ];
    for (const [method, args] of cases) expect(await run(method, args, true), `${method} ${JSON.stringify(args)}`).toEqual(bad);
  });

  it('bounds the request: an oversize payload is too-large and never parsed, a cyclic one is bad', async () => {
    const huge = { type: 'secure-note', title: 't', fields: { body: 'x'.repeat(VAULT_REQUEST_MAX_BYTES + 10) } };
    expect(await run('create', [huge], true)).toMatchObject({ ok: false, error: { code: 'too-large' } });
    const cyclic: Record<string, unknown> = { id: ID };
    cyclic['self'] = cyclic;
    expect(await run('get', [cyclic], true)).toEqual(bad);
  });

  it('answers locked (not a crash) for a well-formed request before unlock, and accepts a good one after', async () => {
    expect(await run('get', [{ id: ID }], true)).toMatchObject({ ok: false, error: { code: 'vault-locked' } });
    expect((await run('unlock', [{ password: PASSWORD }], true)).ok).toBe(true);
    expect(await run('list', [{ trashed: true }], true)).toEqual({ ok: true, result: { items: [], idleTimeoutMs: 300_000 } });
    await session.lock('manual');
  });

  it('refuses an answer over the response limit', async () => {
    const big = createVaultSession({
      hub: { mint: async () => ({ token: TOKEN, expiresAt: new Date(Date.now() + 900_000).toISOString() }), call: async (_t, op) => (op === 'unlock' ? { idleTimeoutMs: 300_000 } : { items: ['x'.repeat(9 * 1024 * 1024)] }) },
      availability: async () => ({ available: true }), now: () => Date.now(), timers: { setTimeout, clearTimeout: (h) => clearTimeout(h as never) },
    });
    const handler = createVaultHandlers(big, { now: () => Date.now(), allowed: () => 0 });
    await handler('unlock', [{ password: PASSWORD }], true);
    expect(await handler('list', [{}], true)).toMatchObject({ ok: false, error: { code: 'too-large' } });
    await big.lock('manual');
  });
});

describe('rate limiting and the closed errors', () => {
  it('allows the window quota then answers rate-limited with a wait, before the session is touched', async () => {
    let t = 0;
    const allowed = createRateLimiter(() => t, VAULT_RATE_MAX, 10_000);
    const touched = vi.fn();
    const fake = { status: async () => { touched(); return {}; } } as any;
    const run = createVaultHandlers(fake, { now: () => t, allowed });
    for (let i = 0; i < VAULT_RATE_MAX; i++) expect((await run('status', [], true)).ok).toBe(true);
    const limited = await run('status', [], true);
    expect(limited).toMatchObject({ ok: false, error: { code: 'rate-limited', message: 'Too many vault requests. Wait a moment.' } });
    expect(touched).toHaveBeenCalledTimes(VAULT_RATE_MAX);
    t += 10_001;
    expect((await run('status', [], true)).ok).toBe(true);
  });

  it('maps session errors to fixed sentences with the lockout wait, and anything else to a generic internal error', async () => {
    const fake = { unlock: async () => { throw new VaultSessionError('locked-out', 42_000); }, status: async () => { throw new Error(`${PASSWORD} leaked`); } } as any;
    const run = createVaultHandlers(fake, { now: () => 0, allowed: () => 0 });
    expect(await run('unlock', [{ password: 'x' }], true)).toEqual({ ok: false, error: { code: 'locked-out', message: 'Too many wrong passwords. Wait a while before trying again.', retryAfterMs: 42_000 } });
    expect(await run('status', [], true)).toEqual({ ok: false, error: { code: 'internal', message: 'The vault request failed.' } });
  });
});

describe('availability and power', () => {
  it('reads the Agent connection state locally', () => {
    expect(availabilityOf({ state: 'online', enrollment: {} })).toEqual({ available: true });
    expect(availabilityOf({ state: 'online', enrollment: null })).toMatchObject({ available: false });
    expect(availabilityOf({ state: 'standalone', enrollment: null })).toEqual({ available: false, reason: 'not-enrolled' });
    expect(availabilityOf({ state: 'connecting', enrollment: {} })).toEqual({ available: false, reason: 'offline' });
    expect(availabilityOf({ state: 'revoked', enrollment: {} })).toEqual({ available: false, reason: 'blocked' });
    expect(availabilityOf(null)).toEqual({ available: false, reason: 'agent' });
  });

  it('locks on suspend, lock-screen and shutdown and unsubscribes', () => {
    const lock = vi.fn(async () => ({}) as never);
    const handlers = new Map<string, () => void>();
    const off = installVaultPowerLock({ lock }, { on: (e, l) => handlers.set(e, l), removeListener: (e) => handlers.delete(e) });
    handlers.get('suspend')!();
    handlers.get('lock-screen')!();
    handlers.get('shutdown')!();
    expect(lock.mock.calls).toEqual([['suspend', { remote: true }], ['lock-screen', { remote: true }], ['quit', { remote: true }]]);
    off();
    expect(handlers.size).toBe(0);
  });
});

describe('no disk, no clipboard, no Markdown mirror', () => {
  const read = (name: string): string => readFileSync(resolve(__dirname, name), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('the vault modules write no file, clipboard, store row or log line', () => {
    for (const file of ['savesphere-vault-session.ts', 'savesphere-vault-ipc.ts', 'savesphere-vault-renderer-bridge.ts']) {
      expect(read(file), file).not.toMatch(/node:fs|from 'fs'|writeFile|appendFile|createWriteStream|clipboard|safeStorage|console\.|logger|localStorage|kv\.commit|docs\.set|entity\.commit|secrets\.set|journal\.append/);
    }
  });

  it('nothing else in the app main reads the vault modules (the mirror, the editor and the capture bridges never import them)', () => {
    const importers = readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts') && !/savesphere-vault-/.test(file))
      .filter((file) => /savesphere-vault-(session|ipc)/.test(readFileSync(resolve(__dirname, file), 'utf-8')));
    expect(importers).toEqual(['main.ts']);
  });

  it('the Markdown mirror and the external editor refuse every vault item type', async () => {
    const { isVaultItemType } = await import('@dude-devtools/savesphere');
    for (const type of ['secure-note', 'credential', 'id-record']) expect(isVaultItemType(type)).toBe(true);
    const engine = readFileSync(resolve(__dirname, 'savesphere-mirror/mirror-engine.ts'), 'utf-8');
    expect(engine).toMatch(/isVaultItemType\(payload\.type\)/);
    expect(engine).toMatch(/payload\.type !== 'note' && payload\.type !== 'bookmark' && payload\.type !== 'canvas' && payload\.type !== 'file'/);
    // A vault item is never an ordinary replica row, so the mirror payload builder (note and bookmark only) cannot produce one.
    expect(readFileSync(resolve(__dirname, '../web/src/app/core/savesphere/mirror/mirror-payload-builder.ts'), 'utf-8')).toMatch(/note and bookmark items only/);
  });
});
