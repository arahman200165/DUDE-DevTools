const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  power: new Map<string, Array<() => void>>(),
}));
vi.mock('electron', () => ({
  app: { on: () => undefined, removeListener: () => undefined },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => mock.handlers.set(channel, handler), removeHandler: (channel: string) => mock.handlers.delete(channel) },
  powerMonitor: { on: (event: string, cb: () => void) => mock.power.set(event, [...(mock.power.get(event) ?? []), cb]), removeListener: () => undefined },
  BrowserWindow: class {},
}));

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceStoreError } from './device-store/agent-host';
import type { DeviceStoreHost } from './device-store/agent-host';
import { VAULT_METHOD_NAMES, VAULT_REQUESTS, VAULT_REQUEST_MAX_BYTES, registerSaveSphereVaultHandlers } from './savesphere-vault-ipc';

/**
 * Milestone 1045 gate (32-SS5, PD-264): the vault IPC under HOSTILE input, through the REGISTERED handlers (the real sender check, limiter, size bound, grammar and session), for every channel of `VAULT_REQUESTS`.
 * Claims: (1) a hostile payload is refused with a closed fixed sentence and NEVER reaches `vault.mint` / `vault.call`; (2) every channel refuses a foreign sender, a subframe, a destroyed sender or window, a missing frame
 * and a wrong origin before anything else; (3) a sentinel password, token and secret value appear in no answer, pushed event, error or console / stdout / stderr output.
 */
const TOKEN = `dvt_${'S'.repeat(43)}`;
const PASSWORD = 'sentinel-owner-password-1045';
const SECRET = 'sentinel-secret-body-1045';
const ID = '0197c9a0-0000-7000-8000-000000000001';
const APP = 'dude-devtools-app://app/';
const mainFrame = { url: `${APP}savesphere/vault` };
const own = { isDestroyed: () => false, mainFrame, send: vi.fn(), on: vi.fn() };
const window = { isDestroyed: () => false, webContents: own, once: vi.fn(), on: vi.fn() } as any;
const good = { sender: own, senderFrame: mainFrame };

const FIXED: Record<string, string> = { 'bad-request': 'That request was not valid.', 'too-large': 'That is too large for the vault.' };

function fakeHost(handler?: (method: string, params: any) => unknown) {
  const calls: Array<{ method: string; params: any }> = [];
  const host = {
    call: async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === 'hub.status') return { state: 'online', enrollment: { hubUrl: 'https://hub' } };
      const out = handler?.(method, params);
      if (out !== undefined) { if (out instanceof Error) throw out; return out; }
      if (method === 'vault.mint') return { token: TOKEN, scope: 'vault', expiresAt: new Date(Date.now() + 900_000).toISOString(), unlockUntil: 'x' };
      if (params.op === 'unlock') return { state: 'unlocked', idleTimeoutMs: 300_000 };
      if (params.op === 'get') return { id: ID, type: 'secure-note', title: 't', revision: 1, createdAt: 't', updatedAt: 't', trashedAt: null, fields: { body: SECRET } };
      if (params.op === 'copy') return { value: SECRET };
      if (params.op === 'lock') return { wasUnlocked: true, status: {} };
      return { items: [] };
    },
    onEvent: () => () => undefined,
  } as unknown as DeviceStoreHost;
  return { host, calls, vaultCalls: () => calls.filter((c) => c.method.startsWith('vault.')) };
}

/** A fresh registration (fresh limiter, fresh session) so a corpus never meets the 40-per-10-seconds limit. */
function register(host: DeviceStoreHost | null) {
  mock.handlers.clear();
  own.send.mockClear();
  const reg = registerSaveSphereVaultHandlers(window, () => APP, () => host);
  const call = (method: string, event: unknown, ...args: unknown[]): any => (mock.handlers.get(VAULT_REQUESTS[method as 'status'].channel) as any)(event, ...args);
  return { reg, call };
}

// ---- The corpus -----------------------------------------------------------------------------------------------------------------------------------

const json = (text: string): unknown => JSON.parse(text);
const deep = (depth: number, leaf: unknown = 1): unknown => { let v: unknown = leaf; for (let i = 0; i < depth; i++) v = { a: v }; return v; };
const deepArray = (depth: number): unknown => { let v: unknown = []; for (let i = 0; i < depth; i++) v = [v]; return v; };
const nullProto = (o: Record<string, unknown>): unknown => Object.assign(Object.create(null), o);
const NOT_STRINGS = [null, 0, -0, NaN, Infinity, -Infinity, true, false, [], ['a'], {}, { toString: 'x' }, 1n, Symbol('s'), () => 'x'];
const STRING_LOOKALIKES = ['Symbol(id)', '[object Object]', 'undefined', 'null', 'NaN', 'Infinity', '__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty'];
const label = (v: unknown): string => { try { return typeof v === 'object' ? JSON.stringify(v) ?? "object" : typeof v === 'symbol' || typeof v === 'function' ? typeof v : `${typeof v} ${String(v)}`; } catch { return typeof v; } };
const BAD_IDS = [
  '', ' ', 'not-a-uuid', `${ID}\n`, ` ${ID}`, `${ID} `, `${ID}/../x`, `../${ID}`, `urn:uuid:${ID}`, `{${ID}}`, ID.replaceAll('-', ''), ID.slice(0, -1), `${ID}0`, ID.replace('0197', '０１９７'), `${ID}\u200b`,
  ID.replace('-8000-', '-zzzz-'), 'x'.repeat(100_000), `${ID}\0`, 'javascript:alert(1)', 'C:\\Windows\\win.ini',
];
const BASES: Record<string, Record<string, unknown>> = {
  unlock: { password: PASSWORD }, list: { trashed: true }, get: { id: ID }, create: { type: 'secure-note', title: 't' }, update: { id: ID, title: 't' }, trash: { id: ID }, restore: { id: ID }, copy: { id: ID, field: 'body' }, search: { q: 'bank' }, listRevisions: { id: ID }, getRevision: { id: ID, revision: 1 },
};
const WITH_ARG = Object.keys(BASES);

/** Hostile first arguments for one method. Every one is invalid for it; none may reach the Agent. */
function corpus(method: string): Array<[string, unknown]> {
  const base = BASES[method]!;
  const out: Array<[string, unknown]> = [];
  for (const v of [undefined, null, 0, NaN, Infinity, '', 'x', 'password', true, [], [base], [[]], 1n, Symbol('x'), () => base, new Map(), new Set(), new Date(), new (class Evil { id = ID; password = 'x'; })(), Buffer.from('x'), new Uint8Array(4)]) out.push([`non-plain ${String(typeof v)}:${Object.prototype.toString.call(v)}`, v]);
  out.push(['huge array', new Array(1_000_000).fill(1)], ['huge array of strings', Array.from({ length: 50_000 }, () => 'x'.repeat(40))], ['many keys', Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, i]))]);
  out.push(['object depth bomb', deep(100_000)], ['array depth bomb', deepArray(100_000)], ['depth bomb behind a valid body', { ...base, nested: deep(50_000) }]);
  out.push(['throwing getter', { get [Object.keys(base)[0]!]() { throw new Error(`boom ${PASSWORD}`); } }]);
  out.push(['throwing proxy', new Proxy({}, { ownKeys: () => { throw new Error(`proxy ${TOKEN}`); }, get: () => { throw new Error('get'); } })]);
  out.push(['toJSON own key', { ...base, toJSON: () => base }], ['own prototype-valued toString', { ...base, toString: () => 'x' }]);
  const cyclic: Record<string, unknown> = { ...base }; cyclic['self'] = cyclic; out.push(['cycle', cyclic]);
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'x', '']) {
    out.push([`extra own key ${key}`, json(`{${Object.entries(base).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')},${JSON.stringify(key)}:{"polluted":1}}`)]);
    out.push([`null-prototype extra key ${key}`, nullProto({ ...base, [key]: 1 })]);
  }
  out.push(['only a pollution key', json('{"__proto__":{"id":"' + ID + '","password":"x"}}')], ['__proto__ replacing the field', json('{"__proto__":"x"}')], ...(method === 'list' ? [] : [['empty', {}] as [string, unknown]]));
  for (const key of Object.keys(base)) {
    const without = { ...base }; delete without[key];
    if (method !== 'list' && method !== 'update') out.push([`missing ${key}`, without]);
    for (const v of NOT_STRINGS) {
      if (method === 'list' && typeof v === 'boolean') continue;
      out.push([`${key}: ${label(v)}`, { ...base, [key]: v }]);
    }
  }
  if (method === 'unlock') for (const password of ['', 'x'.repeat(1025), 'x'.repeat(VAULT_REQUEST_MAX_BYTES + 1), `${PASSWORD}\0`.repeat(300)]) out.push([`password length ${password.length}`, { password }]);
  if (['get', 'trash', 'restore', 'copy', 'update', 'listRevisions', 'getRevision'].includes(method)) for (const id of BAD_IDS) out.push([`id ${id.slice(0, 24)}`, { ...base, id }]);
  if (method === 'search') for (const q of ['', 'x'.repeat(201)]) out.push([`q length ${q.length}`, { q }]);
  if (method === 'getRevision') for (const revision of [-1, 1.5, 1e9, '1']) out.push([`revision ${String(revision)}`, { ...base, revision }]);
  if (method === 'copy') for (const field of [...STRING_LOOKALIKES, 'Body', ' body', 'body ', 'password\0', 'a'.repeat(5000)]) out.push([`field ${field.slice(0, 24)}`, { ...base, field }]);
  if (method === 'create') {
    for (const type of ['note', 'file', 'task', 'canvas', 'SECURE-NOTE', ' secure-note', ...STRING_LOOKALIKES]) out.push([`type ${type}`, { ...base, type }]);
    for (const title of ['', '   ', 'x'.repeat(201), 'x'.repeat(VAULT_REQUEST_MAX_BYTES + 1)]) out.push([`title length ${title.length}`, { ...base, title }]);
    for (const fields of [[], ['body'], 'body', json('{"__proto__":{"body":"x"}}'), json('{"__proto__":"x"}'), { constructor: 'x' }, { body: 'x'.repeat(1024 * 1024 + 1) }, { body: 'a', password: 'b' }, nullProto({ toString: 'x' }),
      Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, 'x'])), { body: { nested: 1 } }, { body: ['x'] }, { body: NaN }, { body: 1n }, deep(10_000), new Map([['body', 'x']])]) out.push([`fields ${label(fields).slice(0, 24)}`, { ...base, fields }]);
  }
  if (method === 'update') {
    for (const basedOnRevision of [NaN, Infinity, -Infinity, 0, -1, 1.5, 2 ** 53, 1_000_001, '1', null, true, [1], { n: 1 }]) out.push([`basedOnRevision ${String(basedOnRevision)}`, { ...base, basedOnRevision }]);
    out.push(['no change', { id: ID }]);
    for (const fields of [json('{"__proto__":{"body":"x"}}'), { constructor: 'x' }, { prototype: 'x' }, { body: 5 }, { nope: 'x' }, ['body']]) out.push([`update fields ${JSON.stringify(fields)}`, { id: ID, fields }]);
  }
  return out;
}

const captured: string[] = [];
const restoreCapture: Array<() => void> = [];
function captureOutput(): void {
  for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    const spy = vi.spyOn(console, name).mockImplementation((...args: unknown[]) => { captured.push(args.map(String).join(' ')); });
    restoreCapture.push(() => spy.mockRestore());
  }
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write;
    (stream as any).write = (chunk: unknown) => { captured.push(String(chunk)); return true; };
    restoreCapture.push(() => { (stream as any).write = original; });
  }
}
afterEach(() => { while (restoreCapture.length > 0) restoreCapture.pop()!(); captured.length = 0; });

const CLOSED = (answer: any): boolean => answer?.ok === false && Object.keys(answer).sort().join() === 'error,ok' && Object.keys(answer.error).every((k) => k === 'code' || k === 'message');

describe('every channel refuses a hostile payload with a fixed sentence and never reaches the Hub call', () => {
  for (const method of WITH_ARG) {
    it(`${method}: the generated corpus (unlocked session, so only the grammar stands in the way)`, async () => {
      const cases = corpus(method);
      expect(cases.length).toBeGreaterThan(60);
      const { host, calls, vaultCalls } = fakeHost();
      let registration = register(host);
      expect((await registration.call('unlock', good, { password: PASSWORD })).ok).toBe(true);
      const baseline = vaultCalls().length;
      const seen: unknown[] = [];
      for (const [index, [label, payload]] of cases.entries()) {
        if (index > 0 && index % 30 === 0) {
          // A new limiter per 30 requests; the session is carried by a new unlock (unlock itself is not part of the corpus).
          await registration.reg.session.lock('manual');
          registration = register(host);
          await registration.call('unlock', good, { password: PASSWORD });
        }
        const baselineNow = vaultCalls().length;
        const answer = await registration.call(method, good, payload);
        seen.push(answer);
        // A request that came out the other side is only acceptable if it is a verbatim valid base (none of the corpus is), so any vault call after a hostile payload is a failure.
        expect(vaultCalls().length, `${method}: ${label} reached the Agent`).toBe(baselineNow);
        expect(CLOSED(answer), `${method}: ${label} -> ${JSON.stringify(answer)}`).toBe(true);
        expect(FIXED[answer.error.code], `${method}: ${label} code ${answer.error.code}`).toBe(answer.error.message);
      }
      expect(vaultCalls().length).toBeGreaterThanOrEqual(baseline);
      expect(JSON.stringify(seen)).not.toMatch(/sentinel|dvt_|boom|proxy/);
      expect(calls.some((c) => c.method === 'vault.mint' && c.params.password !== PASSWORD)).toBe(false);
      await registration.reg.session.lock('manual');
    }, 120_000);
  }

  it('a hostile arity (extra or missing arguments) is bad-request on every channel, and never reaches the Agent', async () => {
    const { host, vaultCalls } = fakeHost();
    let registration = register(host);
    await registration.call('unlock', good, { password: PASSWORD });
    const before = vaultCalls().length;
    for (const method of VAULT_METHOD_NAMES) {
      // A new limiter per method, so the sweep never meets it.
      await registration.reg.session.lock('manual');
      registration = register(host);
      const arity = VAULT_REQUESTS[method].arity;
      for (const args of [Array.from({ length: arity + 1 }, () => ({})), Array.from({ length: arity + 5 }, () => 'x'), ...(arity === 1 ? [[]] : [])]) {
        expect(await registration.call(method, good, ...args), `${method} with ${args.length} arguments`).toEqual({ ok: false, error: { code: 'bad-request', message: FIXED['bad-request'] } });
      }
    }
    // Nothing but the lock of the first session reached the Agent.
    expect(vaultCalls().slice(before).filter((c) => c.params.op !== 'lock')).toEqual([]);
    await registration.reg.session.lock('manual');
  });

  it('a locked session never calls the Agent for any well-formed request but the mint, and a hostile unlock never reaches the mint', async () => {
    const { host, vaultCalls } = fakeHost();
    const { call } = register(host);
    for (const [label, payload] of corpus('unlock').slice(0, 29)) expect(CLOSED(await call('unlock', good, payload)), label).toBe(true);
    expect(vaultCalls()).toEqual([]);
    for (const method of ['list', 'get', 'create', 'update', 'trash', 'restore', 'copy', 'search', 'listRevisions', 'getRevision']) expect(await call(method, good, BASES[method])).toMatchObject({ ok: false, error: { code: 'vault-locked' } });
    expect(vaultCalls()).toEqual([]);
  });
});

describe('every channel refuses a bad sender before the limiter, the grammar or any Agent call', () => {
  const senders: Array<[string, () => unknown]> = [
    ['another window', () => ({ sender: { ...own }, senderFrame: mainFrame })],
    ['a subframe of the app window', () => ({ sender: own, senderFrame: { url: `${APP}savesphere/vault` } })],
    ['a missing frame (null)', () => ({ sender: own, senderFrame: null })],
    ['a missing frame (undefined)', () => ({ sender: own, senderFrame: undefined })],
    ['a destroyed sender', () => ({ sender: { ...own, isDestroyed: () => true }, senderFrame: mainFrame })],
    ['no sender', () => ({ sender: undefined, senderFrame: mainFrame })],
    ['a null sender', () => ({ sender: null, senderFrame: mainFrame })],
    ['the app window at a foreign origin', () => { const evil = { url: 'https://evil.example/' }; own.mainFrame = evil as never; return { sender: own, senderFrame: evil, restore: () => { own.mainFrame = mainFrame; } }; }],
    ['a frame with a non-string url', () => { const odd = { url: { toString: () => APP } }; own.mainFrame = odd as never; return { sender: own, senderFrame: odd, restore: () => { own.mainFrame = mainFrame; } }; }],
    ['a look-alike origin', () => { const f = { url: 'dude-devtools-app://app.evil.example/' }; own.mainFrame = f as never; return { sender: own, senderFrame: f, restore: () => { own.mainFrame = mainFrame; } }; }],
  ];

  it.each(senders)('%s: forbidden on all ten channels, nothing sent to the Agent, no push, the limiter untouched', async (_name, make) => {
    const { host, calls } = fakeHost();
    const { call, reg } = register(host);
    const event = make() as { restore?: () => void };
    try {
      for (let round = 0; round < 6; round++) {
        for (const method of VAULT_METHOD_NAMES) {
          const args = VAULT_REQUESTS[method].arity === 1 ? [{ ...BASES[method] }] : [];
          expect(await call(method, event, ...args)).toEqual({ ok: false, error: { code: 'forbidden', message: 'Not allowed.' } });
        }
      }
    } finally { event.restore?.(); }
    expect(calls).toEqual([]);
    expect(own.send).not.toHaveBeenCalled();
    // 60 forbidden calls consumed no quota: the real window still gets its full 40.
    for (let i = 0; i < 40; i++) expect((await call('status', good)).ok).toBe(true);
    expect(await call('status', good)).toMatchObject({ ok: false, error: { code: 'rate-limited' } });
    await reg.session.lock('manual');
  });

  it('a destroyed window refuses every channel too', async () => {
    const { host, calls } = fakeHost();
    const dead = { isDestroyed: () => true, webContents: own, once: vi.fn(), on: vi.fn() } as any;
    mock.handlers.clear();
    const gone = registerSaveSphereVaultHandlers(dead, () => APP, () => host);
    for (const method of VAULT_METHOD_NAMES) {
      const handler = mock.handlers.get(VAULT_REQUESTS[method].channel) as any;
      expect(await handler(good, ...(VAULT_REQUESTS[method].arity === 1 ? [BASES[method]] : []))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(calls).toEqual([]);
    await gone.session.lock('manual');
  });
});

describe('no secret appears in any answer, pushed event, error or output', () => {
  it('a full session (unlock, read, copy, edit, lock, idle and Agent failures of every shape) leaks neither the password nor the token', async () => {
    captureOutput();
    const answers: unknown[] = [];
    let mintMode: 'ok' | 'wrong' | 'weird' | 'thrown-string' | 'unknown-code' | 'object' = 'ok';
    const { host, calls } = fakeHost((method) => {
      if (method !== 'vault.mint') return undefined;
      if (mintMode === 'wrong') return new DeviceStoreError('vault-wrong-password', `Hub said ${PASSWORD} is wrong, token ${TOKEN}`);
      if (mintMode === 'weird') return new Error(`C:\\Users\\x\\${PASSWORD}\n    at secret (${TOKEN})`);
      if (mintMode === 'unknown-code') return new DeviceStoreError('vault-custom-' + PASSWORD, `${TOKEN}`);
      if (mintMode === 'thrown-string') throw `${PASSWORD} ${TOKEN}`;
      if (mintMode === 'object') throw { code: 'vault-wrong-password', message: PASSWORD, toString: () => TOKEN };
      return undefined;
    });
    const { call, reg } = register(host);
    for (const mode of ['wrong', 'weird', 'unknown-code', 'thrown-string', 'object'] as const) {
      mintMode = mode;
      answers.push(await call('unlock', good, { password: PASSWORD }));
    }
    mintMode = 'ok';
    // Hostile payloads that CONTAIN the secrets must not echo them in the refusal.
    for (const method of WITH_ARG.filter((m) => m !== 'unlock')) answers.push(await call(method, good, { ...BASES[method], [PASSWORD]: TOKEN, id: PASSWORD, extra: SECRET }));
    answers.push(await call('unlock', good, { password: PASSWORD, extra: PASSWORD }), await call('unlock', good, { password: 5, hint: PASSWORD }));
    answers.push(await call('unlock', good, { password: PASSWORD }), await call('list', good, {}), await call('status', good), await call('lock', good), await call('status', good));
    expect((await call('unlock', good, { password: PASSWORD })).ok).toBe(true);
    const item = await call('get', good, { id: ID });
    const copy = await call('copy', good, { id: ID, field: 'body' });
    // The plaintext is in exactly the two answers that carry it, and nowhere else.
    expect(item.result.fields.body).toBe(SECRET);
    expect(copy.result.value).toBe(SECRET);
    answers.push(await call('status', good), await call('lock', good));
    for (const cb of mock.power.get('suspend') ?? []) cb();
    answers.push(await call('status', good), reg.session.snapshot());

    const everything = JSON.stringify([answers, own.send.mock.calls, captured]);
    for (const secret of [PASSWORD, TOKEN, SECRET, 'sentinel']) expect(everything, secret).not.toContain(secret);
    expect(everything).not.toMatch(/dvt_|C:\\\\Users|at secret/);
    // Every failure above is a closed code with its fixed sentence; nothing the Agent said came through.
    for (const answer of answers.slice(0, 5) as any[]) expect(answer).toMatchObject({ ok: false, error: { code: expect.stringMatching(/^(wrong-password|unavailable|failed)$/) } });
    expect(own.send.mock.calls.every(([channel]) => channel === 'dude:savesphereVault:stateChanged')).toBe(true);
    // The password reached the Agent only inside vault.mint, the token only inside vault.call.
    expect(calls.filter((c) => JSON.stringify(c.params ?? '').includes(PASSWORD)).every((c) => c.method === 'vault.mint')).toBe(true);
    expect(calls.filter((c) => JSON.stringify(c.params ?? '').includes(TOKEN)).every((c) => c.method === 'vault.call')).toBe(true);
    expect(captured.join('')).toBe('');
    await reg.session.lock('manual');
  });
});
