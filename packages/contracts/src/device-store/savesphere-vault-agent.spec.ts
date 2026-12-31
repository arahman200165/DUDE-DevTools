import { describe, expect, it } from 'vitest';
import { VAULT_AGENT_OPS, VAULT_FAILURE_CODES, VAULT_FAILURE_MESSAGES, VAULT_METHODS, VAULT_OP_PARSERS, vaultFailureOfRpcCode, vaultRpcCode } from './savesphere-vault-agent.js';
import { AGENT_METHODS } from './agent-protocol.js';

const ID = '0197c9a0-0000-7000-8000-000000000001';
const TOKEN = `dvt_${'x'.repeat(43)}`;

describe('the desktop vault Agent grammar', () => {
  it('the methods are in the Agent allowlist and the ops are the ten a vault token may use', () => {
    expect(AGENT_METHODS).toContain('vault.mint');
    expect(AGENT_METHODS).toContain('vault.call');
    expect([...VAULT_AGENT_OPS]).toEqual(['status', 'unlock', 'lock', 'list', 'get', 'create', 'update', 'trash', 'restore', 'copy']);
    for (const forbidden of ['create-vault', 'rotate', 'destroy', 'unlockRecovery', 'search', 'revisions']) expect((VAULT_AGENT_OPS as readonly string[]).includes(forbidden)).toBe(false);
  });

  it('accepts the good shapes and returns plain objects', () => {
    expect(VAULT_OP_PARSERS.create(JSON.parse('{"type":"credential","title":"Bank","fields":{"username":"u","password":"p"}}'))).toEqual({ ok: true, params: { type: 'credential', title: 'Bank', fields: { username: 'u', password: 'p' } } });
    expect(VAULT_OP_PARSERS.update({ id: ID, fields: { body: 'x' }, basedOnRevision: 3 })).toMatchObject({ ok: true });
    expect(VAULT_OP_PARSERS.list({})).toEqual({ ok: true, params: {} });
    expect(VAULT_METHODS['vault.call'].parse({ token: TOKEN, op: 'get', params: { id: ID } })).toEqual({ ok: true, params: { token: TOKEN, op: 'get', params: { id: ID } } });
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
