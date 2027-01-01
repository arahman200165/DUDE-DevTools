import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import { OWNER_BRIDGE_OPS, OWNER_EXPORT_PIECE_BYTES } from '@dude-devtools/contracts';
import { createRpcServer } from '../rpc/server.js';
import { cleanupTemp, openReady, tempDir } from '../testing/test-utils.js';
import { HubManagerError } from './errors.js';
import type { HubRuntime } from './index.js';
import { OWNER_OP_RUNNERS, ownerFailureOf } from './owner-bridge.js';
import { HubTransportError } from './pinned-transport.js';

afterEach(cleanupTemp);

const ID = '0197c9a0-0000-7000-8000-000000000001';
const STATE = { enabled: true, paused: false, aiGuestDefault: 'read' };
const PASSWORD = 'sentinel-password-9f2c';

function server(api: Partial<Record<keyof HubClient, unknown>>, withOwnerImpl?: (fn: (client: HubClient, token: string) => Promise<unknown>) => Promise<unknown>) {
  const withOwner = vi.fn(withOwnerImpl ?? (async (fn: (client: HubClient, token: string) => Promise<unknown>) => fn(api as unknown as HubClient, 'owner-token')));
  const hub = { manager: { owner: { withOwner } } } as unknown as HubRuntime;
  const rpc = createRpcServer(openReady(tempDir()), { now: () => new Date('2026-12-30T12:00:00Z'), randomBytes: (n) => new Uint8Array(randomBytes(n)), hub });
  const call = (method: string, params: unknown) => rpc.handle({ id: 1, method, params: params as never } as never);
  return { call, withOwner };
}

describe('owner bridge on the Agent', () => {
  it('has a runner for every allowlisted op and nothing else', () => {
    expect(Object.keys(OWNER_OP_RUNNERS)).toEqual(Object.keys(OWNER_BRIDGE_OPS));
  });

  it('runs an op with the owner bearer and answers the checked result', async () => {
    const saveSphereSharingState = vi.fn(async () => STATE);
    const { call } = server({ saveSphereSharingState });
    expect(await call('hub.owner.call', { op: 'sharing.state', params: {} })).toMatchObject({ ok: true, result: STATE });
    expect(saveSphereSharingState).toHaveBeenCalledExactlyOnceWith('owner-token');
  });

  it('gives only a slow op (an invite that is emailed) a longer Hub timeout, below the one main waits', async () => {
    const { call, withOwner } = server({ saveSphereSharingState: async () => STATE });
    await call('hub.owner.call', { op: 'sharing.state', params: {} });
    await call('hub.owner.call', { op: 'guests.invite', params: { body: { email: 'a@b.co', shareId: ID } } });
    expect(withOwner.mock.calls.map((c) => (c as unknown[])[1])).toEqual([{}, { timeoutMs: 90_000 }]);
    expect(OWNER_BRIDGE_OPS['guests.invite'].timeoutMs).toBeGreaterThan(OWNER_BRIDGE_OPS['guests.invite'].hubTimeoutMs!);
  });

  it('refuses an unknown op or bad params before the owner session is touched', async () => {
    const { call, withOwner } = server({});
    for (const params of [{ op: 'devices.revoke', params: {} }, { op: 'shares.get', params: { shareId: '../x' } }, { op: 'sharing.state' }]) {
      expect(await call('hub.owner.call', params)).toMatchObject({ ok: false, error: { code: 'owner-bridge-invalid' } });
    }
    expect(withOwner).not.toHaveBeenCalled();
  });

  it('refuses an answer that is not the op shape', async () => {
    const { call } = server({ saveSphereSharingState: async () => ({ ...STATE, accessToken: 'x' }) });
    expect(await call('hub.owner.call', { op: 'sharing.state', params: {} })).toMatchObject({ ok: false, error: { code: 'owner-bridge-failed' } });
  });

  it('keeps signed-out, expired and offline explicit, and never forwards Hub text', async () => {
    const cases: Array<[Error, string]> = [
      [new HubManagerError('owner-not-signed-in', 'x'), 'signed-out'],
      [new HubManagerError('owner-session-expired', 'x'), 'session-expired'],
      [new HubManagerError('hub-unreachable', 'secret detail'), 'offline'],
      [new HubApiError(403, 'step-up-required', 'secret detail'), 'step-up-required'],
      [new HubApiError(409, 'conflict', 'secret detail', 'revision-conflict'), 'revision-conflict'],
    ];
    for (const [error, code] of cases) {
      const { call } = server({}, async () => { throw error; });
      const answer = await call('hub.owner.call', { op: 'sharing.state', params: {} });
      expect(answer).toMatchObject({ ok: false, error: { code: `owner-bridge-${code}` } });
      expect(JSON.stringify(answer)).not.toContain('secret detail');
    }
    const oversize = server({ saveSphereSharingState: async () => { throw new HubTransportError('too-large', 'x'); } }, async (fn) => {
      try { return await fn({ saveSphereSharingState: async () => { throw new HubTransportError('too-large', 'x'); } } as unknown as HubClient, 't'); } catch { throw new HubManagerError('hub-unreachable', 'x'); }
    });
    expect(await oversize.call('hub.owner.call', { op: 'sharing.state', params: {} })).toMatchObject({ ok: false, error: { code: 'owner-bridge-too-large' } });
  });

  it('answers step-up-required for every write the Hub wants the password for, so the screen can ask and repeat it', async () => {
    const refuse = async (): Promise<never> => { throw new HubApiError(403, 'step-up-required', 'secret detail'); };
    const { call } = server({ saveSphereUpdateSharingSettings: refuse, saveSphereSetSharingPaused: refuse, saveSphereCreateShare: refuse, saveSphereAddShareMembers: refuse, saveSphereTreatAsMine: refuse });
    for (const [op, params] of [
      ['sharing.update', { body: { enabled: true } }], ['sharing.pause', { paused: false }], ['shares.create', { body: { target: { kind: 'item', id: ID }, capabilities: [] } }],
      ['shares.addMembers', { shareId: ID, guestIds: [ID] }], ['sharing.treatAsMine', { body: { kind: 'item', itemId: ID } }],
    ] as const) {
      expect(await call('hub.owner.call', { op, params }), op).toMatchObject({ ok: false, error: { code: 'owner-bridge-step-up-required' } });
    }
  });

  it('steps up with the password only, and a wrong one is not an expired session and is never echoed', async () => {
    const stepUp = vi.fn(async () => ({ ok: true, csrfToken: null, steppedUpUntil: '2026-12-30T12:05:00.000Z' }));
    const ok = server({ stepUp });
    expect(await ok.call('hub.owner.stepUp', { password: PASSWORD })).toMatchObject({ ok: true, result: { ok: true, until: '2026-12-30T12:05:00.000Z' } });
    expect(stepUp).toHaveBeenCalledExactlyOnceWith('owner-token', PASSWORD);
    const wrong = server({ stepUp: async () => { throw new HubApiError(403, 'forbidden', PASSWORD); } });
    const answer = await wrong.call('hub.owner.stepUp', { password: PASSWORD });
    expect(answer).toMatchObject({ ok: false, error: { code: 'owner-bridge-wrong-password' } });
    expect(JSON.stringify(answer)).not.toContain(PASSWORD);
    for (const password of ['', 'x'.repeat(1025), 5]) expect(await ok.call('hub.owner.stepUp', { password })).toMatchObject({ ok: false, error: { code: 'owner-bridge-invalid' } });
  });

  it('maps the remaining refusals and keeps no file, store or log code', () => {
    expect(ownerFailureOf(new HubApiError(423, 'locked', 'x'))).toBe('locked-out');
    expect(ownerFailureOf(new HubApiError(404, 'not-found', 'x'))).toBe('not-found');
    expect(ownerFailureOf(new HubApiError(503, 'oidc-unavailable', 'x'))).toBe('google-unavailable');
    expect(ownerFailureOf(new HubProtocolError('x'))).toBe('failed');
    const source = readFileSync(new URL('./owner-bridge.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/console\.|node:fs|\.prepare\(|writeFile/);
  });
});

describe('export and import over the owner bridge', () => {
  it('answers a closed refusal reason as data and never the Hub text', async () => {
    const saveSphereImportPreview = vi.fn(async () => { throw new HubApiError(400, 'bad-request', 'secret detail (manifest-tampered)', 'import-refused'); });
    const saveSphereExportStart = vi.fn(async () => { throw new HubApiError(409, 'conflict', 'secret detail', 'export-limit'); });
    const { call } = server({ saveSphereImportPreview, saveSphereExportStart });
    expect(await call('hub.owner.call', { op: 'import.preview', params: { body: { uploadId: ID } } })).toMatchObject({ ok: true, result: { refused: 'manifest-tampered' } });
    expect(await call('hub.owner.call', { op: 'export.start', params: { body: { confirmToken: 'x' } } })).toMatchObject({ ok: true, result: { refused: 'export-limit' } });
  });

  it('keeps a step-up refusal a bridge failure, so the renderer can ask for the password', async () => {
    const saveSphereImportStart = vi.fn(async () => { throw new HubApiError(403, 'step-up-required', 'no', 'step-up-required'); });
    const { call } = server({ saveSphereImportStart });
    expect(await call('hub.owner.call', { op: 'import.start', params: { body: { uploadId: ID, mode: 'into-empty', confirmToken: 'x' } } })).toMatchObject({ ok: false, error: { code: 'owner-bridge-step-up-required' } });
  });

  it('reads one bounded range of an export with the owner bearer, and refuses a bad request', async () => {
    const saveSphereExportDownload = vi.fn(async () => ({ status: 206 as const, bytes: new Uint8Array([1, 2]), start: 4, end: 5, size: 6 }));
    const { call } = server({ saveSphereExportDownload });
    expect(await call('hub.owner.exportPiece', { id: 'exp_1', offset: 4 })).toMatchObject({ ok: true, result: { size: 6 } });
    expect(saveSphereExportDownload).toHaveBeenCalledWith('owner-token', 'exp_1', { range: { start: 4, end: 4 + OWNER_EXPORT_PIECE_BYTES - 1 } });
    for (const params of [{ id: '../x', offset: 0 }, { id: 'exp_1', offset: -1 }]) expect(await call('hub.owner.exportPiece', params)).toMatchObject({ ok: false, error: { code: 'owner-bridge-invalid' } });
  });
});

describe('the Copilot and suggestions over the owner bridge', () => {
  it('answers a refused Ask or accept as its closed reason only, and any other 409 as a failure', async () => {
    const saveSphereCopilotAsk = vi.fn(async () => { throw new HubApiError(409, 'conflict', 'secret detail', 'spend-cap'); });
    const saveSphereAcceptProposal = vi.fn(async () => { throw new HubApiError(409, 'conflict', 'secret detail', 'stale-proposal'); });
    const saveSphereSummarize = vi.fn(async () => { throw new HubApiError(409, 'conflict', 'secret detail', 'something-else'); });
    const { call } = server({ saveSphereCopilotAsk, saveSphereAcceptProposal, saveSphereSummarize });
    expect(await call('hub.owner.call', { op: 'copilot.ask', params: { question: 'q' } })).toMatchObject({ ok: true, result: { refused: 'spend-cap' } });
    expect(await call('hub.owner.call', { op: 'suggestions.accept', params: { id: ID, body: {} } })).toMatchObject({ ok: true, result: { refused: 'stale-proposal' } });
    const failed = await call('hub.owner.call', { op: 'summaries.create', params: { kind: 'item', id: ID } });
    expect(failed).toMatchObject({ ok: false, error: { code: 'owner-bridge-conflict' } });
    expect(JSON.stringify(failed)).not.toContain('secret detail');
  });
});

describe('library authoring over the owner bridge (Milestone 1100)', () => {
  it('merges tags only with the intent named, and passes the Hub ids', async () => {
    const saveSphereMergeTags = vi.fn(async () => ({ moved: 2, tag: { id: ID, name: 'b', itemCount: 2, createdAt: '2026-12-01T00:00:00.000Z' } }));
    const { call } = server({ saveSphereMergeTags });
    expect(await call('hub.owner.call', { op: 'tags.merge', params: { id: ID, body: { targetId: ID } } })).toMatchObject({ ok: false, error: { code: 'owner-bridge-invalid' } });
    expect(saveSphereMergeTags).not.toHaveBeenCalled();
    expect(await call('hub.owner.call', { op: 'tags.merge', params: { id: ID, body: { targetId: ID }, confirm: true } })).toMatchObject({ ok: true, result: { moved: 2 } });
    expect(saveSphereMergeTags).toHaveBeenCalledWith(expect.anything(), ID, ID);
  });
});

describe('deck export and remembered settings on the Agent (Milestone 1102)', () => {
  const partial = (): string => join(tempDir(), '.dude-deck-0123456789abcdef.partial');

  it('writes the deck into the new partial file and never onto one that is there', async () => {
    const saveSphereExportDeck = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), fileName: 'd.csv', mediaType: 'text/csv' }));
    const { call } = server({ saveSphereExportDeck });
    const path = partial();
    expect(await call('hub.owner.deckExport', { format: 'csv', deckId: ID, path })).toMatchObject({ ok: true, result: { written: 3 } });
    expect(saveSphereExportDeck).toHaveBeenCalledWith('owner-token', { format: 'csv', deckId: ID });
    expect(await call('hub.owner.deckExport', { format: 'csv', deckId: null, path })).toMatchObject({ ok: false, error: { code: 'owner-bridge-failed' } });
    expect([...readFileSync(path)]).toEqual([1, 2, 3]);
  });

  it('refuses any other path, format or deck id before the Hub is asked', async () => {
    const saveSphereExportDeck = vi.fn();
    const { call } = server({ saveSphereExportDeck });
    for (const params of [{ format: 'csv', deckId: null, path: join(tempDir(), 'notes.csv') }, { format: 'csv', deckId: null, path: '.dude-deck-0123456789abcdef.partial' },
      { format: 'exe', deckId: null, path: partial() }, { format: 'csv', deckId: '../x', path: partial() }]) {
      expect((await call('hub.owner.deckExport', params)).ok).toBe(false);
    }
    expect(saveSphereExportDeck).not.toHaveBeenCalled();
  });
});
