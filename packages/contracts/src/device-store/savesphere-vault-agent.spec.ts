import { describe, expect, it } from 'vitest';
import { VAULT_AGENT_OPS, VAULT_FAILURE_CODES, VAULT_FAILURE_MESSAGES, VAULT_METHODS, VAULT_OP_PARSERS, vaultFailureOfRpcCode, vaultRpcCode } from './savesphere-vault-agent.js';
import { AGENT_METHODS } from './agent-protocol.js';

const ID = '0197c9a0-0000-7000-8000-000000000001';
const FILE_ID = '0197c9a0-0000-7000-8000-000000000002';
const TOKEN = `dvt_${'x'.repeat(43)}`;

describe('the desktop vault Agent grammar', () => {
  it('the methods are in the Agent allowlist and the ops are exactly the ones a vault token may use', () => {
    expect(AGENT_METHODS).toContain('vault.mint');
    expect(AGENT_METHODS).toContain('vault.call');
    expect([...VAULT_AGENT_OPS]).toEqual(['status', 'unlock', 'lock', 'list', 'get', 'create', 'update', 'trash', 'restore', 'copy',
      'listFiles', 'beginFile', 'putFileChunk', 'completeFile', 'getFileChunk', 'previewFileDelete', 'deleteFile', 'search', 'listRevisions', 'getRevision']);
    expect(Object.keys(VAULT_OP_PARSERS).sort()).toEqual([...VAULT_AGENT_OPS].sort());
    for (const forbidden of ['create-vault', 'rotate', 'destroy', 'previewDestroy', 'move', 'unlockRecovery']) expect((VAULT_AGENT_OPS as readonly string[]).includes(forbidden)).toBe(false);
  });

  it('accepts the good shapes and returns plain objects', () => {
    expect(VAULT_OP_PARSERS.create(JSON.parse('{"type":"credential","title":"Bank","fields":{"username":"u","password":"p"}}'))).toEqual({ ok: true, params: { type: 'credential', title: 'Bank', fields: { username: 'u', password: 'p' } } });
    expect(VAULT_OP_PARSERS.update({ id: ID, fields: { body: 'x' }, basedOnRevision: 3 })).toMatchObject({ ok: true });
    expect(VAULT_OP_PARSERS.list({})).toEqual({ ok: true, params: {} });
    expect(VAULT_METHODS['vault.call'].parse({ token: TOKEN, op: 'get', params: { id: ID } })).toEqual({ ok: true, params: { token: TOKEN, op: 'get', params: { id: ID } } });
  });

  it('accepts the good file shapes (Milestone 1088)', () => {
    const file = { id: ID, fileId: FILE_ID };
    const good: Array<[keyof typeof VAULT_OP_PARSERS, Record<string, unknown>]> = [
      ['listFiles', { id: ID }], ['beginFile', { id: ID, name: 'a.pdf', type: 'application/pdf', size: 3 }], ['putFileChunk', { ...file, index: 0, data: 'QUJD' }], ['completeFile', file],
      ['getFileChunk', { ...file, index: 0 }], ['previewFileDelete', file], ['deleteFile', { ...file, confirmToken: 'confirm-token_1' }],
    ];
    for (const [op, params] of good) expect(VAULT_OP_PARSERS[op](params), op).toEqual({ ok: true, params });
  });

  it('refuses hostile file payloads: ids, names, types, sizes, chunks, and a delete without its token', () => {
    const file = { id: ID, fileId: FILE_ID };
    const begin = { id: ID, name: 'a.pdf', type: 'application/pdf', size: 3 };
    const bad: Array<[keyof typeof VAULT_OP_PARSERS, unknown]> = [
      ['listFiles', {}], ['listFiles', { id: ID, fileId: FILE_ID }], ['completeFile', { id: ID }], ['completeFile', { id: ID, fileId: '../x' }], ['previewFileDelete', { ...file, x: 1 }],
      ['beginFile', { ...begin, name: '../a' }], ['beginFile', { ...begin, name: 'a\n' }], ['beginFile', { ...begin, type: 'a\r\nb' }], ['beginFile', { ...begin, size: 512 * 1024 * 1024 + 1 }],
      ['putFileChunk', { ...file, index: 128, data: 'QUJD' }], ['putFileChunk', { ...file, index: 0, data: '' }], ['putFileChunk', { ...file, index: 0, data: 'not base64!!' }],
      ['getFileChunk', { ...file, index: -1 }], ['deleteFile', file], ['deleteFile', { ...file, confirmToken: '' }], ['deleteFile', { ...file, confirmToken: 'a b' }],
    ];
    for (const [op, value] of bad) expect(VAULT_OP_PARSERS[op](value).ok, `${op} ${JSON.stringify(value)}`).toBe(false);
  });

  it('takes a bounded search query and positive revision numbers only (Milestone 1105)', () => {
    expect(VAULT_OP_PARSERS.search({ q: 'bank' })).toEqual({ ok: true, params: { q: 'bank' } });
    expect(VAULT_OP_PARSERS.listRevisions({ id: ID })).toEqual({ ok: true, params: { id: ID } });
    expect(VAULT_OP_PARSERS.getRevision({ id: ID, revision: 2 })).toEqual({ ok: true, params: { id: ID, revision: 2 } });
    for (const bad of [{}, { q: '' }, { q: 'x'.repeat(201) }, { q: 1 }, { q: 'a', trashed: true }]) expect(VAULT_OP_PARSERS.search(bad).ok, JSON.stringify(bad)).toBe(false);
    for (const revision of [0, -1, 1.5, '1', 1e9]) expect(VAULT_OP_PARSERS.getRevision({ id: ID, revision }).ok, String(revision)).toBe(false);
  });

  it('refuses hostile payloads', () => {
    const polluted = JSON.parse(`{"id":"${ID}","__proto__":{"admin":true}}`);
    const bad: Array<[keyof typeof VAULT_OP_PARSERS, unknown]> = [
      ['get', polluted], ['get', { id: 'x' }], ['get', { id: ID, a: 1 }], ['get', null], ['get', []], ['get', Object.create({ id: ID })],
      ['create', { type: 'secure-note', title: 't', fields: JSON.parse('{"__proto__":"x"}') }], ['create', { type: 'secure-note', title: 't', fields: { password: 'x' } }],
      ['create', { type: 'secure-note', title: 't', fields: { body: 'x'.repeat(1024 * 1024 + 1) } }], ['create', { type: 'credential', title: 't', fields: { username: 'x'.repeat(400_000), password: 'y'.repeat(400_000), notes: 'z'.repeat(400_000) } }],
      ['update', { id: ID }], ['update', { id: ID, title: 't', basedOnRevision: 1.5 }], ['update', { id: ID, fields: { toString: 'x' } }],
      ['copy', { id: ID, field: 'constructor' }], ['lock', { reason: 'bad' }], ['lock', {}], ['status', { x: 1 }], ['list', { trashed: 1 }],
    ];
    for (const [op, value] of bad) expect(VAULT_OP_PARSERS[op](value).ok, `${op} ${JSON.stringify(value)?.slice(0, 80)}`).toBe(false);
    expect(VAULT_METHODS['vault.mint'].parse({ password: 'p'.repeat(1025) }).ok).toBe(false);
    expect(VAULT_METHODS['vault.call'].parse({ token: 'dvt_x', op: 'get', params: { id: ID } }).ok).toBe(false);
  });

  it('every failure code has a fixed sentence and round-trips through the RPC code', () => {
    for (const code of VAULT_FAILURE_CODES) {
      expect(VAULT_FAILURE_MESSAGES[code].length).toBeGreaterThan(5);
      expect(vaultFailureOfRpcCode(vaultRpcCode(code))).toBe(code);
    }
    expect(vaultFailureOfRpcCode('hub-conflict')).toBeNull();
    expect(vaultFailureOfRpcCode('vault-made-up')).toBeNull();
  });
});
