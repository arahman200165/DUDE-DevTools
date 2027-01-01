import { describe, expect, it } from 'vitest';
import type { HubClient } from '@dude-devtools/api-client';
import { VAULT_AGENT_OPS, VAULT_FAILURE_MESSAGES } from '@dude-devtools/contracts';
import { VaultProxyError, createVaultProxy } from './vault-proxy.js';

/**
 * Milestone 1045 gate (32-SS5, PD-264): the Agent's vault transport under hostile `vault.mint` / `vault.call` parameters. Main already applies the strict grammar; the Agent applies it again, so a compromised or buggy
 * caller on the pipe still cannot send an unknown op, a malformed or header-injecting token, an extra key, a prototype-pollution key or an oversize value to the Hub. The Hub is a recorder that fails the test if it is called.
 */
const TOKEN = `dvt_${'A'.repeat(43)}`;
const PASSWORD = 'sentinel-password-1045';
const ID = '0197c9a0-0000-7000-8000-000000000001';
const FILE_ID = '0197c9a0-0000-7000-8000-000000000002';

function rig() {
  const hubCalls: string[] = [];
  // A chunk read answers bytes (the proxy turns them into base64); every other call answers an object.
  const client = new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => { hubCalls.push(`${name}:${JSON.stringify(args).slice(0, 60)}`); return Promise.resolve(name === 'saveSphereVaultGetFileChunk' ? new Uint8Array(3) : { ok: true }); } }) as unknown as HubClient;
  const proxy = createVaultProxy({ deviceCall: (fn) => fn(client, 'ddt_device'), call: (fn) => fn(client) });
  return { proxy, hubCalls };
}

const label = (v: unknown): string => { try { return typeof v === 'object' ? JSON.stringify(v)?.slice(0, 50) ?? 'object' : `${typeof v} ${String(v).slice(0, 30)}`; } catch { return typeof v; } };
const deep = (n: number): unknown => { let v: unknown = {}; for (let i = 0; i < n; i++) v = { a: v }; return v; };
const GOOD: Record<string, unknown> = { status: {}, unlock: {}, lock: { reason: 'idle' }, list: { trashed: true }, get: { id: ID }, create: { type: 'secure-note', title: 't' }, update: { id: ID, title: 't' }, trash: { id: ID }, restore: { id: ID }, copy: { id: ID, field: 'body' },
  listFiles: { id: ID }, beginFile: { id: ID, name: 'a.pdf', type: 'application/pdf', size: 3 }, putFileChunk: { id: ID, fileId: FILE_ID, index: 0, data: 'QUJD' }, completeFile: { id: ID, fileId: FILE_ID },
  getFileChunk: { id: ID, fileId: FILE_ID, index: 0 }, previewFileDelete: { id: ID, fileId: FILE_ID }, deleteFile: { id: ID, fileId: FILE_ID, confirmToken: 'confirm-token_1' },
  search: { q: 'bank' }, listRevisions: { id: ID }, getRevision: { id: ID, revision: 1 } };

/** Values of the generic bad list that are ordinary values for that one parameter, so the grammar accepts them (a long run of x is valid base64 well inside a chunk; the Hub checks a chunk's exact length). */
const VALID_ANYWAY: ReadonlyArray<[op: string, key: string, value: unknown]> = [
  ['create', 'title', '__proto__'], ['update', 'title', '__proto__'], ['beginFile', 'name', '__proto__'], ['putFileChunk', 'data', 'x'.repeat(300_000)], ['beginFile', 'type', '__proto__'], ['beginFile', 'size', 0],
  ['putFileChunk', 'index', 0], ['getFileChunk', 'index', 0], ['deleteFile', 'confirmToken', '__proto__'], ['search', 'q', '__proto__'],
];

/** The file ops' own limits (Milestone 1088): ids, names, types, sizes, chunk indexes, base64 and the delete token. */
const BAD_FILE_VALUES: ReadonlyArray<[keyof typeof GOOD, string, readonly unknown[]]> = [
  ['beginFile', 'name', ['', 'x'.repeat(256), '../x', 'a/b', 'a\\b', 'a\r\nX-Evil: 1', 'a\u0000', 'a\u007f', 1]],
  ['beginFile', 'type', ['x'.repeat(128), 'text/plain\r\nX-Evil: 1', 'a\u0000', 1]],
  ['beginFile', 'size', [-1, 1.5, 512 * 1024 * 1024 + 1, Number.MAX_SAFE_INTEGER, '3']],
  ['putFileChunk', 'index', [-1, 1.5, 128, Number.MAX_SAFE_INTEGER, '0']],
  ['putFileChunk', 'data', ['', 'QUJ', 'QU=D', 'A===', 'QUJD\n', 'QUJ-', 'QUJ_', 'QUJD'.repeat(2_000_000)]],
  ['getFileChunk', 'index', [-1, 1.5, 128, '0']],
  ['deleteFile', 'confirmToken', ['', 'x'.repeat(257), 'a b', 'a\r\nb', 'a/b', 1]],
  ['search', 'q', ['', 'x'.repeat(201), 1]],
  ['getRevision', 'revision', [-1, 1.5, 1e9, '1']],
];

function callCorpus(): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  const BAD_TOKENS = ['', 'dvt_', 'dvt_short', `${TOKEN}\r\nX-Evil: 1`, `${TOKEN}\n`, ` ${TOKEN}`, `${TOKEN} `, `${TOKEN}A`, TOKEN.slice(0, -1), `DVT_${'A'.repeat(43)}`, `ddt_${'A'.repeat(43)}`, `Bearer ${TOKEN}`, `dvt_${'A'.repeat(42)}!`, `dvt_${'A'.repeat(42)}\u200b`, 'dvt_' + 'Ａ'.repeat(43), '__proto__', 'x'.repeat(1_000_000), null, undefined, 0, NaN, true, [], {}, [TOKEN], { toString: () => TOKEN }];
  for (const token of BAD_TOKENS) out.push([`token ${label(token)}`, { token, op: 'status', params: {} }]);
  const BAD_OPS = ['', 'rotate', 'destroy', 'create-vault', 'unlockRecovery', 'recovery', 'password', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'Status', 'status ', 'status\n', 'list;drop', '../status', null, undefined, 1, [], ['status'], {}, { toString: () => 'status' }];
  for (const op of BAD_OPS) out.push([`op ${label(op)}`, { token: TOKEN, op, params: {} }]);
  for (const key of ['extra', '__proto__', 'constructor', 'prototype', 'deviceToken', 'url', 'headers']) out.push([`top-level extra ${key}`, JSON.parse(`{"token":"${TOKEN}","op":"status","params":{},"${key}":{"x":1}}`)]);
  for (const v of [null, undefined, 0, NaN, '', 'x', true, [], [{ token: TOKEN, op: 'status', params: {} }], 1n, Symbol('x'), () => 1, new Map(), Buffer.from('x')]) out.push([`non-plain ${label(v)}`, v]);
  out.push(['top-level depth bomb', deep(100_000)], ['params depth bomb', { token: TOKEN, op: 'create', params: { type: 'secure-note', title: 't', fields: deep(50_000) } }]);
  out.push(['missing token', { op: 'status', params: {} }], ['missing op', { token: TOKEN, params: {} }], ['missing params', { token: TOKEN, op: 'status' }]);
  for (const op of VAULT_AGENT_OPS) {
    const good = GOOD[op] as Record<string, unknown>;
    for (const key of ['__proto__', 'constructor', 'prototype', 'x']) out.push([`${op}: params extra ${key}`, { token: TOKEN, op, params: JSON.parse(`{${Object.entries(good).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')}${Object.keys(good).length ? ',' : ''}${JSON.stringify(key)}:1}`) }]);
    for (const v of [null, 0, NaN, '', 'x', true, [], [good]]) out.push([`${op}: params ${label(v)}`, { token: TOKEN, op, params: v }]);
    for (const key of Object.keys(good)) for (const bad of [null, 0, NaN, Infinity, true, [], {}, ['x'], 'x'.repeat(300_000), '__proto__']) if (!(op === 'list' && typeof bad === 'boolean') && !VALID_ANYWAY.some(([o, k, v]) => o === op && k === key && v === bad)) out.push([`${op}: ${key} = ${label(bad)}`, { token: TOKEN, op, params: { ...good, [key]: bad } }]);
  }
  for (const id of ['', 'x', `${ID}\n`, `${ID}/../x`, `${ID}\u200b`, ID.replaceAll('-', ''), `urn:uuid:${ID}`, 'x'.repeat(100_000)]) for (const op of ['get', 'trash', 'restore', 'copy', 'update']) out.push([`${op}: id ${label(id)}`, { token: TOKEN, op, params: { ...(GOOD[op] as object), id } }]);
  for (const [op, key, values] of BAD_FILE_VALUES) for (const bad of values) out.push([`${op}: ${key} = ${label(bad)}`, { token: TOKEN, op, params: { ...(GOOD[op] as object), [key]: bad } }]);
  for (const op of VAULT_AGENT_OPS) {
    const good = GOOD[op] as Record<string, unknown>;
    for (const key of ['id', 'fileId']) if (key in good) for (const id of ['', 'x', `${ID}\n`, `${ID}/../x`, `../${ID}`, ID.replaceAll('-', '')]) out.push([`${op}: ${key} ${label(id)}`, { token: TOKEN, op, params: { ...good, [key]: id } }]);
    for (const key of Object.keys(good)) if (op !== 'create' && op !== 'update' && op !== 'list') out.push([`${op}: missing ${key}`, { token: TOKEN, op, params: Object.fromEntries(Object.entries(good).filter(([k]) => k !== key)) }]);
  }
  return out;
}

describe('the Agent refuses hostile vault.call parameters before any Hub call', () => {
  it('a generated corpus: every case is a VaultProxyError "invalid" with the fixed sentence, and the Hub is never called', async () => {
    const cases = callCorpus();
    expect(cases.length).toBeGreaterThan(250);
    const { proxy, hubCalls } = rig();
    for (const [name, params] of cases) {
      const error = await proxy.call(params).then(() => null, (e: unknown) => e);
      expect(error, name).toBeInstanceOf(VaultProxyError);
      expect(error, name).toMatchObject({ code: 'invalid', message: VAULT_FAILURE_MESSAGES['invalid'] });
      expect(JSON.stringify(error)).not.toMatch(/dvt_|sentinel|X-Evil/);
    }
    expect(hubCalls).toEqual([]);
  });

  it('a hostile vault.mint (extra keys, pollution keys, non-strings, length bounds, nesting) never reaches the device-credential call and never echoes the password', async () => {
    const { proxy, hubCalls } = rig();
    const bad: unknown[] = [
      null, undefined, 0, '', PASSWORD, [PASSWORD], {}, { password: '' }, { password: 'x'.repeat(1025) }, { password: 1 }, { password: null }, { password: [PASSWORD] }, { password: { toString: () => PASSWORD } }, { password: PASSWORD, extra: 1 },
      { password: PASSWORD, token: TOKEN }, JSON.parse(`{"password":"${PASSWORD}","__proto__":{"x":1}}`), JSON.parse('{"__proto__":{"password":"x"}}'), { Password: PASSWORD }, { 'password ': PASSWORD }, deep(100_000),
      Object.assign(Object.create({ password: PASSWORD }), {}), new (class P { password = PASSWORD; extra = 1; })(), new Map([['password', PASSWORD]]),
    ];
    for (const params of bad) {
      const error = await proxy.mint(params).then(() => null, (e: unknown) => e);
      expect(error, label(params)).toMatchObject({ code: 'invalid', message: VAULT_FAILURE_MESSAGES['invalid'] });
      expect(`${(error as Error).message}${JSON.stringify(error)}`).not.toContain(PASSWORD);
    }
    expect(hubCalls).toEqual([]);
  });

  it('control: the values on the file limits are accepted (an empty file, the longest name, the last chunk index)', async () => {
    const { proxy, hubCalls } = rig();
    await proxy.call({ token: TOKEN, op: 'beginFile', params: { id: ID, name: 'x'.repeat(255), type: '', size: 0 } });
    await proxy.call({ token: TOKEN, op: 'beginFile', params: { id: ID, name: 'Über 1.pdf', type: 'application/pdf', size: 512 * 1024 * 1024 } });
    await proxy.call({ token: TOKEN, op: 'getFileChunk', params: { id: ID, fileId: FILE_ID, index: 127 } });
    expect(hubCalls).toHaveLength(3);
  });

  it('control: every op with its good parameters does reach the Hub exactly once (so the corpus above is not refused by a broken rig)', async () => {
    const { proxy, hubCalls } = rig();
    for (const op of VAULT_AGENT_OPS) await proxy.call({ token: TOKEN, op, params: GOOD[op] });
    expect(hubCalls).toHaveLength(VAULT_AGENT_OPS.length);
    await proxy.mint({ password: PASSWORD });
    expect(hubCalls).toHaveLength(VAULT_AGENT_OPS.length + 1);
  });
});
